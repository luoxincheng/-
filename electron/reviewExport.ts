import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { createSharpSource } from './imagePipeline';
import { GroupReviewData, RedlineStroke, ReviewPin, ReviewSeverity, ReviewStatus } from './types';

export interface ReviewExportGroupPayload {
  index: number;
  name: string;
  leftImage: string | null;
  rightImage: string | null;
  splitPosition: number;
  review?: GroupReviewData;
}

const SEVERITY_CONFIG: Record<ReviewSeverity, { label: string; color: string }> = {
  critical: { label: '必改', color: '#ef4444' },
  major: { label: '优化', color: '#f59e0b' },
  minor: { label: '微调', color: '#38bdf8' },
};

const STATUS_CONFIG: Record<ReviewStatus, { label: string; color: string; bg: string }> = {
  pending: { label: '待定', color: '#cbd5e1', bg: '#334155' },
  approved: { label: '审核通过', color: '#86efac', bg: '#14532d' },
  changes_requested: { label: '需修改', color: '#fca5a5', bg: '#7f1d1d' },
};

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeFileName(raw: string): string {
  return (raw || 'review')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
}

/**
 * 中英文混合字符宽度估算自动换行（用于 SVG 渲染右侧反馈意见栏）
 */
function wrapTextLines(text: string, maxCharsPerLine: number): string[] {
  const result: string[] = [];
  const paragraphs = String(text || '').split(/\r?\n/);
  for (const para of paragraphs) {
    if (!para) {
      result.push('');
      continue;
    }
    let current = '';
    let widthUnits = 0;
    for (const ch of para) {
      const charUnits = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 1.85 : 1;
      if (widthUnits + charUnits > maxCharsPerLine && current.length > 0) {
        result.push(current);
        current = ch;
        widthUnits = charUnits;
      } else {
        current += ch;
        widthUnits += charUnits;
      }
    }
    if (current) result.push(current);
  }
  return result.length > 0 ? result : [''];
}

/**
 * 将单个对比组渲染为底图 + 红笔矢量涂鸦 + 编号图钉 + 右侧意见清单栏的高清反馈 PNG
 */
async function renderAnnotatedFeedbackPng(
  group: ReviewExportGroupPayload
): Promise<Buffer> {
  const hasLeft = Boolean(group.leftImage && fs.existsSync(group.leftImage));
  const hasRight = Boolean(group.rightImage && fs.existsSync(group.rightImage));
  if (!hasLeft && !hasRight) {
    throw new Error(`对比组「${group.name}」没有有效图片`);
  }

  let leftW = 0;
  let leftH = 0;
  let rightW = 0;
  let rightH = 0;
  const leftSharp = hasLeft ? (await createSharpSource(group.leftImage!)).rotate() : null;
  const rightSharp = hasRight ? (await createSharpSource(group.rightImage!)).rotate() : null;

  if (leftSharp) {
    const m = await leftSharp.metadata();
    leftW = m.width || 0;
    leftH = m.height || 0;
  }
  if (rightSharp) {
    const m = await rightSharp.metadata();
    rightW = m.width || 0;
    rightH = m.height || 0;
  }

  // 控制导出画布最大边在 2400px 内，既保证文字与细节极度锐利，又适合微信/飞书快速传图
  let imgW = Math.max(leftW, rightW, 1);
  let imgH = Math.max(leftH, rightH, 1);
  const maxDim = Math.max(imgW, imgH);
  if (maxDim > 2400) {
    const ratio = 2400 / maxDim;
    imgW = Math.max(1, Math.round(imgW * ratio));
    imgH = Math.max(1, Math.round(imgH * ratio));
  }
  // 极小图也确保底图至少 720px 高，避免右侧文字栏比例失调
  if (imgH < 640 && imgW < 960) {
    const boost = Math.min(2, 720 / Math.max(imgH, 1));
    imgW = Math.round(imgW * boost);
    imgH = Math.round(imgH * boost);
  }

  const bg = { r: 15, g: 17, b: 22, alpha: 1 };
  const normalizeLayer = async (src: sharp.Sharp) =>
    src
      .resize(imgW, imgH, { fit: 'contain', background: bg })
      .ensureAlpha()
      .png({ compressionLevel: 3 })
      .toBuffer();

  let baseImgBuf: Buffer;
  if (leftSharp && rightSharp) {
    const [lBuf, rBuf] = await Promise.all([
      normalizeLayer(leftSharp),
      normalizeLayer(rightSharp),
    ]);
    const splitPct = Math.max(0, Math.min(100, group.splitPosition ?? 50));
    const splitX = Math.max(0, Math.min(imgW, Math.round((splitPct / 100) * imgW)));
    const layers: sharp.OverlayOptions[] = [];
    if (splitX > 0) {
      layers.push({
        input: await sharp(lBuf)
          .extract({ left: 0, top: 0, width: splitX, height: imgH })
          .toBuffer(),
        left: 0,
        top: 0,
      });
    }
    if (imgW - splitX > 0) {
      layers.push({
        input: await sharp(rBuf)
          .extract({ left: splitX, top: 0, width: imgW - splitX, height: imgH })
          .toBuffer(),
        left: splitX,
        top: 0,
      });
    }
    if (splitX > 0 && splitX < imgW) {
      const lineW = Math.max(2, Math.round(imgW / 800));
      layers.push({
        input: Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${lineW}" height="${imgH}"><rect width="${lineW}" height="${imgH}" fill="rgba(255,255,255,0.78)"/></svg>`
        ),
        left: Math.max(0, splitX - Math.floor(lineW / 2)),
        top: 0,
      });
    }
    baseImgBuf = await sharp({
      create: { width: imgW, height: imgH, channels: 4, background: bg },
    })
      .composite(layers)
      .png()
      .toBuffer();
  } else {
    baseImgBuf = await normalizeLayer((leftSharp || rightSharp)!);
  }

  // 生成叠加在图像上的红笔矢量涂鸦 + 编号图钉 SVG
  const review = group.review || { status: 'pending', pins: [], strokes: [] };
  const strokes: RedlineStroke[] = Array.isArray(review.strokes) ? review.strokes : [];
  const pins: ReviewPin[] = Array.isArray(review.pins) ? review.pins : [];

  const scaleFactor = Math.max(1, imgW / 900);
  const strokeSvgParts: string[] = [];

  for (const st of strokes) {
    if (!st.points || st.points.length === 0) continue;
    const sw = Math.max(2, (st.width || 3) * scaleFactor);
    const color = escapeXml(st.color || '#ef4444');

    if (st.tool === 'pen' && st.points.length >= 2) {
      const d = st.points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${(p.x * imgW).toFixed(1)} ${(p.y * imgH).toFixed(1)}`)
        .join(' ');
      strokeSvgParts.push(
        `<path d="${d}" fill="none" stroke="${color}" stroke-width="${sw.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round" filter="url(#shadow)"/>`
      );
    } else if (st.tool === 'arrow' && st.points.length >= 2) {
      const p0 = st.points[0];
      const p1 = st.points[st.points.length - 1];
      const x1 = p0.x * imgW;
      const y1 = p0.y * imgH;
      const x2 = p1.x * imgW;
      const y2 = p1.y * imgH;
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(16, sw * 4.5);
      const hx1 = x2 - headLen * Math.cos(angle - Math.PI / 6);
      const hy1 = y2 - headLen * Math.sin(angle - Math.PI / 6);
      const hx2 = x2 - headLen * Math.cos(angle + Math.PI / 6);
      const hy2 = y2 - headLen * Math.sin(angle + Math.PI / 6);
      strokeSvgParts.push(
        `<g filter="url(#shadow)">
          <line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="${sw.toFixed(1)}" stroke-linecap="round"/>
          <polygon points="${x2.toFixed(1)},${y2.toFixed(1)} ${hx1.toFixed(1)},${hy1.toFixed(1)} ${hx2.toFixed(1)},${hy2.toFixed(1)}" fill="${color}"/>
        </g>`
      );
    } else if (st.tool === 'rect' && st.points.length >= 2) {
      const p0 = st.points[0];
      const p1 = st.points[st.points.length - 1];
      const rx = Math.min(p0.x, p1.x) * imgW;
      const ry = Math.min(p0.y, p1.y) * imgH;
      const rw = Math.abs(p1.x - p0.x) * imgW;
      const rh = Math.abs(p1.y - p0.y) * imgH;
      strokeSvgParts.push(
        `<rect x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" rx="${(4 * scaleFactor).toFixed(1)}" fill="none" stroke="${color}" stroke-width="${sw.toFixed(1)}" filter="url(#shadow)"/>`
      );
    } else if (st.tool === 'ellipse' && st.points.length >= 2) {
      const p0 = st.points[0];
      const p1 = st.points[st.points.length - 1];
      const cx = ((p0.x + p1.x) / 2) * imgW;
      const cy = ((p0.y + p1.y) / 2) * imgH;
      const rx = (Math.abs(p1.x - p0.x) / 2) * imgW;
      const ry = (Math.abs(p1.y - p0.y) / 2) * imgH;
      strokeSvgParts.push(
        `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="none" stroke="${color}" stroke-width="${sw.toFixed(1)}" filter="url(#shadow)"/>`
      );
    }
  }

  const pinRadius = Math.max(15, Math.round(16 * scaleFactor));
  const pinFontSize = Math.max(13, Math.round(14 * scaleFactor));
  const pinSvgParts: string[] = [];
  for (const pin of pins) {
    const px = pin.x * imgW;
    const py = pin.y * imgH;
    const sev = SEVERITY_CONFIG[pin.severity] || SEVERITY_CONFIG.major;
    const fill = pin.resolved ? '#22c55e' : sev.color;
    pinSvgParts.push(
      `<g filter="url(#shadow)">
        <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${pinRadius}" fill="${fill}" stroke="#ffffff" stroke-width="${Math.max(2, Math.round(2.5 * scaleFactor))}"/>
        <text x="${px.toFixed(1)}" y="${(py + pinFontSize * 0.35).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="${pinFontSize}" font-weight="700">${pin.number}</text>
      </g>`
    );
  }

  const overlaySvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${imgW}" height="${imgH}">
      <defs>
        <filter id="shadow" x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="#000000" flood-opacity="0.65"/>
        </filter>
      </defs>
      ${strokeSvgParts.join('\n')}
      ${pinSvgParts.join('\n')}
    </svg>`
  );

  const annotatedImgBuf = await sharp(baseImgBuf)
    .composite([{ input: overlaySvg, left: 0, top: 0 }])
    .png()
    .toBuffer();

  // 生成右侧排版优雅的美术审核意见栏
  const panelW = 460;
  const padX = 24;
  let cursorY = 34;

  const statusMeta = STATUS_CONFIG[review.status || 'pending'] || STATUS_CONFIG.pending;
  const leftName = group.leftImage ? path.basename(group.leftImage) : '未指定';
  const rightName = group.rightImage ? path.basename(group.rightImage) : '未指定';

  const panelItemsSvg: string[] = [];

  // 标题 + 状态徽章
  panelItemsSvg.push(
    `<text x="${padX}" y="${cursorY}" fill="#f1f5f9" font-size="20" font-weight="700" font-family="Microsoft YaHei, Segoe UI, sans-serif">${escapeXml(group.name || `第 ${group.index + 1} 组`)}</text>`
  );
  panelItemsSvg.push(
    `<rect x="${panelW - padX - 96}" y="${cursorY - 20}" width="96" height="26" rx="13" fill="${statusMeta.bg}"/>` +
      `<text x="${panelW - padX - 48}" y="${cursorY - 3}" text-anchor="middle" fill="${statusMeta.color}" font-size="13" font-weight="700" font-family="Microsoft YaHei, Segoe UI, sans-serif">${escapeXml(statusMeta.label)}</text>`
  );
  cursorY += 26;

  panelItemsSvg.push(
    `<text x="${padX}" y="${cursorY}" fill="#94a3b8" font-size="12" font-family="Microsoft YaHei, Segoe UI, sans-serif">左(图1): ${escapeXml(leftName.slice(0, 34))}</text>`
  );
  cursorY += 18;
  panelItemsSvg.push(
    `<text x="${padX}" y="${cursorY}" fill="#94a3b8" font-size="12" font-family="Microsoft YaHei, Segoe UI, sans-serif">右(图2): ${escapeXml(rightName.slice(0, 34))}</text>`
  );
  cursorY += 16;
  panelItemsSvg.push(
    `<line x1="${padX}" y1="${cursorY}" x2="${panelW - padX}" y2="${cursorY}" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>`
  );
  cursorY += 24;

  if (pins.length === 0) {
    panelItemsSvg.push(
      `<text x="${padX}" y="${cursorY}" fill="#64748b" font-size="13" font-family="Microsoft YaHei, Segoe UI, sans-serif">${
        strokes.length > 0
          ? `本组包含 ${strokes.length} 处红笔涂鸦批注（详见左侧画面）`
          : '本组暂无图钉文字修改意见'
      }</text>`
    );
    cursorY += 32;
  } else {
    for (const pin of pins) {
      const sev = SEVERITY_CONFIG[pin.severity] || SEVERITY_CONFIG.major;
      const badgeColor = pin.resolved ? '#22c55e' : sev.color;
      const textLines = wrapTextLines(pin.text || '（未填写文字描述）', 38);
      const hasTags = pin.tags && pin.tags.length > 0;
      const cardH = 34 + textLines.length * 20 + (hasTags ? 24 : 8);

      panelItemsSvg.push(
        `<rect x="${padX}" y="${cursorY}" width="${panelW - padX * 2}" height="${cardH}" rx="10" fill="#1b202c" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>`
      );
      // 编号圆章
      panelItemsSvg.push(
        `<circle cx="${padX + 18}" cy="${cursorY + 20}" r="11" fill="${badgeColor}"/>` +
          `<text x="${padX + 18}" y="${cursorY + 24}" text-anchor="middle" fill="#ffffff" font-size="12" font-weight="700" font-family="Microsoft YaHei, Segoe UI, sans-serif">${pin.number}</text>`
      );
      // 严重度与解决态
      const headerLabel = `${sev.label}${pin.resolved ? ' · 已解决' : ''}`;
      panelItemsSvg.push(
        `<text x="${padX + 38}" y="${cursorY + 24}" fill="${badgeColor}" font-size="12.5" font-weight="600" font-family="Microsoft YaHei, Segoe UI, sans-serif">${escapeXml(headerLabel)}</text>`
      );

      let lineY = cursorY + 46;
      for (const line of textLines) {
        panelItemsSvg.push(
          `<text x="${padX + 14}" y="${lineY}" fill="${pin.resolved ? '#94a3b8' : '#e2e8f0'}" font-size="13" font-family="Microsoft YaHei, Segoe UI, sans-serif">${escapeXml(line)}</text>`
        );
        lineY += 20;
      }

      if (hasTags) {
        const tagSummary = pin.tags.map((t) => `#${t}`).join('  ');
        panelItemsSvg.push(
          `<text x="${padX + 14}" y="${lineY + 4}" fill="#818cf8" font-size="11.5" font-family="Microsoft YaHei, Segoe UI, sans-serif">${escapeXml(tagSummary.slice(0, 44))}</text>`
        );
      }

      cursorY += cardH + 12;
    }
  }

  const finalH = Math.max(imgH, cursorY + 24);
  const finalW = imgW + panelW;

  const sidePanelSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${panelW}" height="${finalH}">
      <rect width="${panelW}" height="${finalH}" fill="#131722"/>
      <line x1="0" y1="0" x2="0" y2="${finalH}" stroke="rgba(255,255,255,0.1)" stroke-width="1"/>
      ${panelItemsSvg.join('\n')}
    </svg>`
  );

  const imgTop = Math.floor((finalH - imgH) / 2);

  return sharp({
    create: { width: finalW, height: finalH, channels: 4, background: bg },
  })
    .composite([
      { input: annotatedImgBuf, left: 0, top: imgTop },
      { input: sidePanelSvg, left: imgW, top: 0 },
    ])
    .png({ compressionLevel: 6 })
    .toBuffer();
}

export async function exportSingleFeedbackPng(
  outputPath: string,
  group: ReviewExportGroupPayload
): Promise<{ filePath: string }> {
  const pngBuf = await renderAnnotatedFeedbackPng(group);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  await fs.promises.writeFile(outputPath, pngBuf);
  return { filePath: outputPath };
}

export async function exportBatchFeedbackPngs(
  outputDir: string,
  groups: ReviewExportGroupPayload[]
): Promise<{ outputDir: string; exportedCount: number }> {
  fs.mkdirSync(outputDir, { recursive: true });
  let exportedCount = 0;
  for (const g of groups) {
    const hasImg =
      Boolean(g.leftImage && fs.existsSync(g.leftImage)) ||
      Boolean(g.rightImage && fs.existsSync(g.rightImage));
    if (!hasImg) continue;
    const pngBuf = await renderAnnotatedFeedbackPng(g);
    const num = String(g.index + 1).padStart(2, '0');
    const name = sanitizeFileName(g.name || `第${g.index + 1}组`);
    const filePath = path.join(outputDir, `${num}_${name}_审核反馈.png`);
    await fs.promises.writeFile(filePath, pngBuf);
    exportedCount++;
  }
  return { outputDir, exportedCount };
}

/**
 * 导出完全离线、零外部 CDN 依赖的单文件交互式 HTML 审片报告
 * 画师无需安装任何软件，双击即可在浏览器拖动中线比对、切换多组、显隐红笔并点击图钉定位意见
 */
async function encodeImageForHtml(filePath: string | null): Promise<string | null> {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const inst = (await createSharpSource(filePath)).rotate();
    const buf = await inst
      .resize(2048, 2048, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 88, effort: 3 })
      .toBuffer();
    return `data:image/webp;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

export async function exportInteractiveHtmlReport(
  outputPath: string,
  projectName: string,
  groups: ReviewExportGroupPayload[]
): Promise<{ filePath: string; groupCount: number }> {
  const embeddedGroups = [];
  for (const g of groups) {
    const leftDataUrl = await encodeImageForHtml(g.leftImage);
    const rightDataUrl = await encodeImageForHtml(g.rightImage);
    if (!leftDataUrl && !rightDataUrl) continue;
    embeddedGroups.push({
      index: g.index,
      name: g.name || `第 ${g.index + 1} 组`,
      leftName: g.leftImage ? path.basename(g.leftImage) : '未指定',
      rightName: g.rightImage ? path.basename(g.rightImage) : '未指定',
      leftDataUrl,
      rightDataUrl,
      splitPosition: typeof g.splitPosition === 'number' ? g.splitPosition : 50,
      review: g.review || { status: 'pending', pins: [], strokes: [] },
    });
  }

  const reportPayload = {
    projectName: projectName || 'LumenDiff 美术审片报告',
    generatedAt: new Date().toLocaleString('zh-CN'),
    groups: embeddedGroups,
  };

  // 安全序列化 JSON 防止 </script> 闭合注入
  const safeJson = JSON.stringify(reportPayload).replace(/</g, '\\u003c');

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1.0" />
<title>${escapeXml(reportPayload.projectName)} - LumenDiff 交互式美术审片报告</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{height:100%;background:#0f1116;color:#eef1f7;font-family:'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;overflow:hidden}
  .app{display:flex;flex-direction:column;height:100%}
  .topbar{height:48px;background:#151821;border-bottom:1px solid rgba(255,255,255,.08);display:flex;align-items:center;justify-content:space-between;padding:0 16px;gap:12px;flex-shrink:0}
  .brand{font-size:14px;font-weight:700;display:flex;align-items:center;gap:10px}
  .badge{font-size:11px;padding:2px 8px;border-radius:99px;background:rgba(99,102,241,.2);color:#a5b4fc;font-weight:500}
  .tabs{display:flex;gap:6px;overflow-x:auto;padding:2px 0}
  .tab{border:1px solid rgba(255,255,255,.1);background:#1c202c;color:#cbd5e1;padding:5px 11px;border-radius:8px;font-size:12px;cursor:pointer;display:flex;align-items:center;gap:6px;white-space:nowrap}
  .tab.active{background:#312e81;border-color:#6366f1;color:#fff}
  .dot{width:7px;height:7px;border-radius:50%}
  .dot.approved{background:#22c55e}.dot.changes_requested{background:#ef4444}.dot.pending{background:#94a3b8}
  .main{flex:1;min-height:0;display:flex}
  .stage{position:relative;flex:1;background:#0b0d11;overflow:hidden;user-select:none}
  canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
  .split-bar{position:absolute;top:0;bottom:0;left:50%;width:24px;margin-left:-12px;cursor:ew-resize;z-index:10;display:flex;align-items:center;justify-content:center}
  .split-bar::before{content:'';position:absolute;top:0;bottom:0;width:1.5px;background:rgba(255,255,255,.92);box-shadow:0 0 8px rgba(0,0,0,.6)}
  .controls{position:absolute;bottom:14px;left:50%;transform:translateX(-50%);background:rgba(24,28,38,.92);border:1px solid rgba(255,255,255,.12);border-radius:99px;padding:5px 12px;display:flex;align-items:center;gap:8px;z-index:15}
  .ctrl-btn{border:none;background:transparent;color:#cbd5e1;font-size:12px;padding:4px 8px;border-radius:99px;cursor:pointer}
  .ctrl-btn:hover,.ctrl-btn.active{background:rgba(99,102,241,.24);color:#fff}
  .sidebar{width:330px;flex-shrink:0;background:#151821;border-left:1px solid rgba(255,255,255,.08);display:flex;flex-direction:column}
  .side-head{padding:14px 16px;border-bottom:1px solid rgba(255,255,255,.08)}
  .side-title{font-size:14px;font-weight:700;display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}
  .side-files{font-size:11px;color:#94a3b8;line-height:1.5;word-break:break-all}
  .pin-list{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px}
  .pin-card{background:#1c202c;border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:10px 12px;cursor:pointer;transition:border-color .15s,background .15s}
  .pin-card:hover,.pin-card.selected{border-color:#6366f1;background:#232838}
  .pin-head{display:flex;align-items:center;gap:8px;margin-bottom:6px;font-size:12px;font-weight:600}
  .pin-num{width:20px;height:20px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;color:#fff;font-size:11px;font-weight:700}
  .pin-text{font-size:12.5px;line-height:1.55;color:#e2e8f0;white-space:pre-wrap}
  .pin-tags{margin-top:6px;display:flex;flex-wrap:wrap;gap:4px}
  .tag{font-size:10.5px;padding:1px 6px;border-radius:4px;background:rgba(99,102,241,.18);color:#a5b4fc}
  .empty{color:#64748b;font-size:12.5px;text-align:center;padding:36px 12px}
</style>
</head>
<body>
<div class="app">
  <div class="topbar">
    <div class="brand">
      <span>LumenDiff 审片报告</span>
      <span class="badge" id="projName"></span>
    </div>
    <div class="tabs" id="groupTabs"></div>
    <div style="font-size:11px;color:#64748b" id="genTime"></div>
  </div>
  <div class="main">
    <div class="stage" id="stage">
      <canvas id="canvas"></canvas>
      <div class="split-bar" id="splitBar" title="左右拖动中线对比"></div>
      <div class="controls">
        <button class="ctrl-btn" id="btnReset">重置视角</button>
        <button class="ctrl-btn active" id="btnToggleAnno">显示红笔与图钉 (H)</button>
        <span style="font-size:11px;color:#94a3b8" id="zoomTxt">100%</span>
      </div>
    </div>
    <aside class="sidebar">
      <div class="side-head">
        <div class="side-title">
          <span id="curGroupName"></span>
          <span class="badge" id="curStatus"></span>
        </div>
        <div class="side-files" id="curFiles"></div>
      </div>
      <div class="pin-list" id="pinList"></div>
    </aside>
  </div>
</div>
<script>
const REPORT = ${safeJson};
const SEV = { critical:{label:'必改',color:'#ef4444'}, major:{label:'建议优化',color:'#f59e0b'}, minor:{label:'细节微调',color:'#38bdf8'} };
const ST = { pending:'⏳ 待定', approved:'✅ 通过', changes_requested:'🔁 需修改' };
let activeIdx = 0, showAnno = true, selectedPinId = null;
let scale = 1, panX = 0, panY = 0, splitPct = 50;
let leftImg = null, rightImg = null;
const stage = document.getElementById('stage'), canvas = document.getElementById('canvas'), ctx = canvas.getContext('2d'), splitBar = document.getElementById('splitBar');

document.getElementById('projName').textContent = REPORT.projectName;
document.getElementById('genTime').textContent = '导出于 ' + REPORT.generatedAt;

function loadImage(src){return new Promise(res=>{if(!src)return res(null);const img=new Image();img.onload=()=>res(img);img.onerror=()=>res(null);img.src=src;});}
function getDrawRect(w,h,img){const mW=w*0.92,mH=h*0.88,fs=Math.min(mW/img.width,mH/img.height);const dw=img.width*fs*scale,dh=img.height*fs*scale;return {x:w*0.5+panX-dw*0.5,y:h*0.5+panY-dh*0.5,w:dw,h:dh};}

function draw(){
  const dpr=window.devicePixelRatio||1, w=stage.clientWidth, h=stage.clientHeight;
  if(!w||!h) return;
  canvas.width=Math.round(w*dpr); canvas.height=Math.round(h*dpr);
  ctx.setTransform(dpr,0,0,dpr,0,0); ctx.clearRect(0,0,w,h);
  const splitX=(splitPct/100)*w;
  splitBar.style.left=splitX+'px';
  document.getElementById('zoomTxt').textContent=Math.round(scale*100)+'%';
  const refImg = leftImg || rightImg;
  if(rightImg){ctx.save();if(leftImg){ctx.beginPath();ctx.rect(splitX,0,w-splitX,h);ctx.clip();}const r=getDrawRect(w,h,rightImg);ctx.drawImage(rightImg,r.x,r.y,r.w,r.h);ctx.restore();}
  if(leftImg){ctx.save();if(rightImg){ctx.beginPath();ctx.rect(0,0,splitX,h);ctx.clip();}const r=getDrawRect(w,h,leftImg);ctx.drawImage(leftImg,r.x,r.y,r.w,r.h);ctx.restore();}
  if(showAnno && refImg && REPORT.groups[activeIdx]){
    const r=getDrawRect(w,h,refImg), rev=REPORT.groups[activeIdx].review||{pins:[],strokes:[]};
    for(const st of (rev.strokes||[])){
      if(!st.points||st.points.length<2)continue;
      ctx.save(); ctx.strokeStyle=st.color||'#ef4444'; ctx.fillStyle=st.color||'#ef4444'; ctx.lineWidth=st.width||3; ctx.lineCap='round'; ctx.lineJoin='round';
      if(st.tool==='pen'){ctx.beginPath();st.points.forEach((p,i)=>{const px=r.x+p.x*r.w,py=r.y+p.y*r.h;if(i===0)ctx.moveTo(px,py);else ctx.lineTo(px,py);});ctx.stroke();}
      else if(st.tool==='arrow'){const a=st.points[0],b=st.points[st.points.length-1],x1=r.x+a.x*r.w,y1=r.y+a.y*r.h,x2=r.x+b.x*r.w,y2=r.y+b.y*r.h,ang=Math.atan2(y2-y1,x2-x1),hl=14;ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();ctx.beginPath();ctx.moveTo(x2,y2);ctx.lineTo(x2-hl*Math.cos(ang-Math.PI/6),y2-hl*Math.sin(ang-Math.PI/6));ctx.lineTo(x2-hl*Math.cos(ang+Math.PI/6),y2-hl*Math.sin(ang+Math.PI/6));ctx.closePath();ctx.fill();}
      else if(st.tool==='rect'){const a=st.points[0],b=st.points[st.points.length-1];ctx.strokeRect(r.x+Math.min(a.x,b.x)*r.w,r.y+Math.min(a.y,b.y)*r.h,Math.abs(b.x-a.x)*r.w,Math.abs(b.y-a.y)*r.h);}
      else if(st.tool==='ellipse'){const a=st.points[0],b=st.points[st.points.length-1];ctx.beginPath();ctx.ellipse(r.x+((a.x+b.x)/2)*r.w,r.y+((a.y+b.y)/2)*r.h,Math.abs(b.x-a.x)*r.w/2,Math.abs(b.y-a.y)*r.h/2,0,0,Math.PI*2);ctx.stroke();}
      ctx.restore();
    }
    for(const pin of (rev.pins||[])){
      const px=r.x+pin.x*r.w, py=r.y+pin.y*r.h, isSel=pin.id===selectedPinId;
      const col=pin.resolved?'#22c55e':(SEV[pin.severity]?.color||'#f59e0b');
      ctx.save(); ctx.beginPath(); ctx.arc(px,py,isSel?15:12,0,Math.PI*2); ctx.fillStyle=col; ctx.fill(); ctx.lineWidth=2.2; ctx.strokeStyle='#fff'; ctx.stroke();
      ctx.fillStyle='#fff'; ctx.font='700 11px sans-serif'; ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.fillText(String(pin.number),px,py+0.5); ctx.restore();
    }
  }
}

async function selectGroup(idx){
  activeIdx=idx; selectedPinId=null; scale=1; panX=0; panY=0;
  const g=REPORT.groups[idx]; if(!g)return;
  splitPct=g.splitPosition??50;
  renderTabs(); renderSidebar();
  [leftImg, rightImg] = await Promise.all([loadImage(g.leftDataUrl), loadImage(g.rightDataUrl)]);
  draw();
}

function focusPin(pin){
  const refImg=leftImg||rightImg; if(!refImg)return;
  selectedPinId=pin.id; scale=2.2;
  const w=stage.clientWidth,h=stage.clientHeight,fs=Math.min((w*0.92)/refImg.width,(h*0.88)/refImg.height);
  const dw=refImg.width*fs*scale,dh=refImg.height*fs*scale;
  panX=(0.5-pin.x)*dw; panY=(0.5-pin.y)*dh;
  renderSidebar(); draw();
}

function renderTabs(){
  const wrap=document.getElementById('groupTabs'); wrap.innerHTML='';
  REPORT.groups.forEach((g,i)=>{
    const btn=document.createElement('button'); btn.className='tab'+(i===activeIdx?' active':'');
    const st=(g.review&&g.review.status)||'pending';
    btn.innerHTML='<span class="dot '+st+'"></span><span>'+g.name+'</span>';
    btn.onclick=()=>selectGroup(i); wrap.appendChild(btn);
  });
}

function renderSidebar(){
  const g=REPORT.groups[activeIdx]; if(!g)return;
  const rev=g.review||{status:'pending',pins:[],strokes:[]};
  document.getElementById('curGroupName').textContent=g.name;
  document.getElementById('curStatus').textContent=ST[rev.status||'pending']||'待定';
  document.getElementById('curFiles').textContent='左(图1): '+g.leftName+'\\n右(图2): '+g.rightName;
  const list=document.getElementById('pinList'); list.innerHTML='';
  if(!rev.pins||rev.pins.length===0){list.innerHTML='<div class="empty">本组暂无编号修改意见</div>';return;}
  rev.pins.forEach(pin=>{
    const sev=SEV[pin.severity]||SEV.major, col=pin.resolved?'#22c55e':sev.color;
    const card=document.createElement('div'); card.className='pin-card'+(pin.id===selectedPinId?' selected':'');
    card.onclick=()=>focusPin(pin);
    card.innerHTML='<div class="pin-head"><span class="pin-num" style="background:'+col+'">'+pin.number+'</span><span style="color:'+col+'">'+sev.label+(pin.resolved?' · 已解决':'')+'</span></div>'
      +'<div class="pin-text">'+(pin.text||'（无文字描述）').replace(/</g,'&lt;')+'</div>'
      +(pin.tags&&pin.tags.length?'<div class="pin-tags">'+pin.tags.map(t=>'<span class="tag">'+t+'</span>').join('')+'</div>':'');
    list.appendChild(card);
  });
}

let draggingSplit=false, panning=false, ps={x:0,y:0,px:0,py:0};
splitBar.onmousedown=e=>{e.stopPropagation();draggingSplit=true;};
stage.onmousedown=e=>{if(e.button===0){panning=true;ps={x:e.clientX,y:e.clientY,px:panX,py:panY};}};
window.onmousemove=e=>{
  if(draggingSplit){const r=stage.getBoundingClientRect();splitPct=Math.max(0,Math.min(100,((e.clientX-r.left)/r.width)*100));draw();}
  else if(panning){panX=ps.px+(e.clientX-ps.x);panY=ps.py+(e.clientY-ps.y);draw();}
};
window.onmouseup=()=>{draggingSplit=false;panning=false;};
stage.onwheel=e=>{e.preventDefault();const f=e.deltaY<0?1.15:1/1.15;scale=Math.max(0.2,Math.min(12,scale*f));if(scale<=1){panX=0;panY=0;}draw();};
document.getElementById('btnReset').onclick=()=>{scale=1;panX=0;panY=0;splitPct=50;draw();};
const btnAnno=document.getElementById('btnToggleAnno');
btnAnno.onclick=()=>{showAnno=!showAnno;btnAnno.classList.toggle('active',showAnno);draw();};
window.onkeydown=e=>{if(e.key.toLowerCase()==='h'){btnAnno.click();}};
window.onresize=draw;
if(REPORT.groups.length>0) selectGroup(0);
</script>
</body>
</html>`;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  await fs.promises.writeFile(outputPath, html, 'utf-8');
  return { filePath: outputPath, groupCount: embeddedGroups.length };
}
