import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { createSharpSource } from './imagePipeline';
import {
  DockPosition,
  GroupReviewData,
  HistoryPair,
  ImageAsset,
  RedlineStroke,
  ReviewPin,
  ReviewSeverity,
  ReviewStatus,
  ReviewTarget,
} from './types';

export interface ReviewExportGroupPayload {
  index: number;
  name: string;
  leftImage: string | null;
  rightImage: string | null;
  splitPosition: number;
  review?: GroupReviewData;
}

export interface FullHtmlReportPayload {
  projectName: string;
  activeGroupIndex: number;
  theme: 'dark' | 'light';
  showCheckerboard: boolean;
  showAnnotations: boolean;
  reviewDrawerOpen: boolean;
  dockPosition: DockPosition;
  dockSize: number;
  dockCollapsed: boolean;
  assetSortMode?: string;
  directories: string[];
  assets: ImageAsset[];
  history: HistoryPair[];
  groups: ReviewExportGroupPayload[];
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

function buildStrokeSvg(
  st: RedlineStroke,
  imgW: number,
  imgH: number,
  scaleFactor: number
): string {
  if (!st.points || st.points.length === 0) return '';
  const sw = Math.max(2, (st.width || 3.5) * scaleFactor);
  const color = escapeXml(st.color || '#ef4444');

  if (st.tool === 'pen' && st.points.length >= 2) {
    const hasPressure = st.points.some(
      (pt) => typeof pt.p === 'number' && Math.abs(pt.p - 0.5) > 0.04
    );
    if (hasPressure) {
      const segs: string[] = [];
      for (let i = 1; i < st.points.length; i++) {
        const a = st.points[i - 1];
        const b = st.points[i];
        const pAvg = ((a.p ?? 0.5) + (b.p ?? 0.5)) * 0.5;
        const w = Math.max(1.5, sw * (0.35 + pAvg * 1.2));
        segs.push(
          `<line x1="${(a.x * imgW).toFixed(1)}" y1="${(a.y * imgH).toFixed(1)}" x2="${(b.x * imgW).toFixed(1)}" y2="${(b.y * imgH).toFixed(1)}" stroke="${color}" stroke-width="${w.toFixed(1)}" stroke-linecap="round"/>`
        );
      }
      return `<g filter="url(#shadow)">${segs.join('')}</g>`;
    }
    const d = st.points
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${(p.x * imgW).toFixed(1)} ${(p.y * imgH).toFixed(1)}`)
      .join(' ');
    return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${sw.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round" filter="url(#shadow)"/>`;
  }

  if (st.tool === 'arrow' && st.points.length >= 2) {
    const p0 = st.points[0];
    const p1 = st.points[st.points.length - 1];
    const x1 = p0.x * imgW;
    const y1 = p0.y * imgH;
    const x2 = p1.x * imgW;
    const y2 = p1.y * imgH;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = Math.max(16, sw * 4.2);
    const hx1 = x2 - headLen * Math.cos(angle - Math.PI / 6);
    const hy1 = y2 - headLen * Math.sin(angle - Math.PI / 6);
    const hx2 = x2 - headLen * Math.cos(angle + Math.PI / 6);
    const hy2 = y2 - headLen * Math.sin(angle + Math.PI / 6);
    return `<g filter="url(#shadow)">
      <line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${color}" stroke-width="${sw.toFixed(1)}" stroke-linecap="round"/>
      <polygon points="${x2.toFixed(1)},${y2.toFixed(1)} ${hx1.toFixed(1)},${hy1.toFixed(1)} ${hx2.toFixed(1)},${hy2.toFixed(1)}" fill="${color}"/>
    </g>`;
  }

  if (st.tool === 'rect' && st.points.length >= 2) {
    const p0 = st.points[0];
    const p1 = st.points[st.points.length - 1];
    const rx = Math.min(p0.x, p1.x) * imgW;
    const ry = Math.min(p0.y, p1.y) * imgH;
    const rw = Math.abs(p1.x - p0.x) * imgW;
    const rh = Math.abs(p1.y - p0.y) * imgH;
    return `<rect x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" rx="${(4 * scaleFactor).toFixed(1)}" fill="none" stroke="${color}" stroke-width="${sw.toFixed(1)}" filter="url(#shadow)"/>`;
  }

  if (st.tool === 'ellipse' && st.points.length >= 2) {
    const p0 = st.points[0];
    const p1 = st.points[st.points.length - 1];
    const cx = ((p0.x + p1.x) / 2) * imgW;
    const cy = ((p0.y + p1.y) / 2) * imgH;
    const rx = (Math.abs(p1.x - p0.x) / 2) * imgW;
    const ry = (Math.abs(p1.y - p0.y) / 2) * imgH;
    return `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(1)}" fill="none" stroke="${color}" stroke-width="${sw.toFixed(1)}" filter="url(#shadow)"/>`;
  }

  return '';
}

/**
 * 将单个对比组渲染为底图 + 按图1/图2中线裁切的红笔矢量 + 编号图钉 + 右侧意见清单栏的高清反馈 PNG
 */
async function renderAnnotatedFeedbackPng(
  group: ReviewExportGroupPayload
): Promise<Buffer> {
  const hasLeft = Boolean(group.leftImage && fs.existsSync(group.leftImage));
  const hasRight = Boolean(group.rightImage && fs.existsSync(group.rightImage));
  if (!hasLeft && !hasRight) {
    throw new Error(`对比组「${group.name}」没有有效图片`);
  }
  const hasBoth = hasLeft && hasRight;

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

  let imgW = Math.max(leftW, rightW, 1);
  let imgH = Math.max(leftH, rightH, 1);
  const maxDim = Math.max(imgW, imgH);
  if (maxDim > 2400) {
    const ratio = 2400 / maxDim;
    imgW = Math.max(1, Math.round(imgW * ratio));
    imgH = Math.max(1, Math.round(imgH * ratio));
  }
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

  const splitPct = Math.max(0, Math.min(100, group.splitPosition ?? 50));
  const splitX = Math.max(0, Math.min(imgW, Math.round((splitPct / 100) * imgW)));

  let baseImgBuf: Buffer;
  if (hasBoth) {
    const [lBuf, rBuf] = await Promise.all([
      normalizeLayer(leftSharp!),
      normalizeLayer(rightSharp!),
    ]);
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

  const review = group.review || { status: 'pending', pins: [], strokes: [] };
  const strokes: RedlineStroke[] = Array.isArray(review.strokes) ? review.strokes : [];
  const pins: ReviewPin[] = Array.isArray(review.pins) ? review.pins : [];

  const scaleFactor = Math.max(1, imgW / 900);
  const pinRadius = Math.max(15, Math.round(16 * scaleFactor));
  const pinFontSize = Math.max(13, Math.round(14 * scaleFactor));

  const buildPinSvg = (pin: ReviewPin) => {
    const px = pin.x * imgW;
    const py = pin.y * imgH;
    const sev = SEVERITY_CONFIG[pin.severity] || SEVERITY_CONFIG.major;
    const fill = pin.resolved ? '#22c55e' : sev.color;
    return `<g filter="url(#shadow)">
      <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${pinRadius}" fill="${fill}" stroke="#ffffff" stroke-width="${Math.max(2, Math.round(2.5 * scaleFactor))}"/>
      <text x="${px.toFixed(1)}" y="${(py + pinFontSize * 0.35).toFixed(1)}" text-anchor="middle" fill="#ffffff" font-family="Microsoft YaHei, Segoe UI, sans-serif" font-size="${pinFontSize}" font-weight="700">${pin.number}</text>
    </g>`;
  };

  let overlayBody = '';
  if (hasBoth) {
    const leftStrokes = strokes
      .filter((s) => (s.target || 'left') === 'left')
      .map((s) => buildStrokeSvg(s, imgW, imgH, scaleFactor))
      .join('\n');
    const rightStrokes = strokes
      .filter((s) => s.target === 'right')
      .map((s) => buildStrokeSvg(s, imgW, imgH, scaleFactor))
      .join('\n');
    const leftPins = pins
      .filter((p) => (p.target || 'left') === 'left')
      .map(buildPinSvg)
      .join('\n');
    const rightPins = pins
      .filter((p) => p.target === 'right')
      .map(buildPinSvg)
      .join('\n');

    overlayBody = `
      <clipPath id="clipLeft"><rect x="0" y="0" width="${splitX}" height="${imgH}"/></clipPath>
      <clipPath id="clipRight"><rect x="${splitX}" y="0" width="${imgW - splitX}" height="${imgH}"/></clipPath>
      <g clip-path="url(#clipRight)">${rightStrokes}${rightPins}</g>
      <g clip-path="url(#clipLeft)">${leftStrokes}${leftPins}</g>
    `;
  } else {
    overlayBody =
      strokes.map((s) => buildStrokeSvg(s, imgW, imgH, scaleFactor)).join('\n') +
      pins.map(buildPinSvg).join('\n');
  }

  const overlaySvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${imgW}" height="${imgH}">
      <defs>
        <filter id="shadow" x="-30%" y="-30%" width="160%" height="160%">
          <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="#000000" flood-opacity="0.65"/>
        </filter>
      </defs>
      ${overlayBody}
    </svg>`
  );

  const annotatedImgBuf = await sharp(baseImgBuf)
    .composite([{ input: overlaySvg, left: 0, top: 0 }])
    .png()
    .toBuffer();

  // 右侧意见栏
  const panelW = 460;
  const padX = 24;
  let cursorY = 34;

  const statusMeta = STATUS_CONFIG[review.status || 'pending'] || STATUS_CONFIG.pending;
  const leftName = group.leftImage ? path.basename(group.leftImage) : '未指定';
  const rightName = group.rightImage ? path.basename(group.rightImage) : '未指定';

  const panelItemsSvg: string[] = [];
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
  if (hasRight) {
    panelItemsSvg.push(
      `<text x="${padX}" y="${cursorY}" fill="#94a3b8" font-size="12" font-family="Microsoft YaHei, Segoe UI, sans-serif">右(图2): ${escapeXml(rightName.slice(0, 34))}</text>`
    );
    cursorY += 16;
  }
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
      panelItemsSvg.push(
        `<circle cx="${padX + 18}" cy="${cursorY + 20}" r="11" fill="${badgeColor}"/>` +
          `<text x="${padX + 18}" y="${cursorY + 24}" text-anchor="middle" fill="#ffffff" font-size="12" font-weight="700" font-family="Microsoft YaHei, Segoe UI, sans-serif">${pin.number}</text>`
      );
      const targetStr = hasBoth ? (pin.target === 'right' ? '[图2] ' : '[图1] ') : '';
      const aiStr = pin.aiGenerated ? '[AI预审] ' : '';
      const headerLabel = `${targetStr}${aiStr}${sev.label}${pin.resolved ? ' · 已解决' : ''}`;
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

async function encodeImageForHtml(
  filePath: string | null,
  maxEdge = 2048,
  quality = 88
): Promise<string | null> {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const inst = (await createSharpSource(filePath)).rotate();
    const buf = await inst
      .resize(maxEdge, maxEdge, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality, effort: 3 })
      .toBuffer();
    return `data:image/webp;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

function formatBytesText(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/**
 * 导出 1:1 还原当前 LumenDiff 桌面界面的完全离线只读交互式 HTML：
 * - 去掉最上方菜单标题栏，其余一切与当前应用完全一致（主题、资产栏位置/大小/折叠/全部图片资产与历史、
 *   画布棋盘格/缩放/中线/单图无中线/双图按中线裁切图1图2独立反馈、全部对比组与反馈抽屉内容）。
 * - 全局只读，仅支持交互式查看（拖中线、缩放平移、切换对比组、收展资产栏、点图钉聚焦、显隐批注），禁止一切删改。
 */
export async function exportInteractiveHtmlReport(
  outputPath: string,
  payload: FullHtmlReportPayload
): Promise<{ filePath: string; groupCount: number }> {
  const fullCache = new Map<string, string | null>();
  const thumbCache = new Map<string, string | null>();

  const getFullUrl = async (p: string | null) => {
    if (!p) return null;
    const key = path.resolve(p).toLowerCase();
    if (!fullCache.has(key)) {
      fullCache.set(key, await encodeImageForHtml(p, 2048, 88));
    }
    return fullCache.get(key) || null;
  };

  const getThumbUrl = async (p: string | null) => {
    if (!p) return null;
    const key = path.resolve(p).toLowerCase();
    if (!thumbCache.has(key)) {
      thumbCache.set(key, await encodeImageForHtml(p, 320, 78));
    }
    return thumbCache.get(key) || null;
  };

  // 1. 编码所有对比组高清图与缩略图
  const embeddedGroups = [];
  for (const g of payload.groups || []) {
    const leftDataUrl = await getFullUrl(g.leftImage);
    const rightDataUrl = await getFullUrl(g.rightImage);
    const leftThumb = await getThumbUrl(g.leftImage);
    const rightThumb = await getThumbUrl(g.rightImage);
    if (!leftDataUrl && !rightDataUrl) continue;
    embeddedGroups.push({
      index: g.index,
      name: g.name || `第 ${g.index + 1} 组`,
      leftName: g.leftImage ? path.basename(g.leftImage) : '',
      rightName: g.rightImage ? path.basename(g.rightImage) : '',
      leftDataUrl,
      rightDataUrl,
      leftThumb,
      rightThumb,
      splitPosition: typeof g.splitPosition === 'number' ? g.splitPosition : 50,
      review: g.review || { status: 'pending', pins: [], strokes: [] },
    });
  }

  // 2. 编码资产栏全部图片资产（上限 240 张防止超大文件夹 HTML 过胖）
  const embeddedAssets = [];
  for (const a of (payload.assets || []).slice(0, 240)) {
    const thumb = await getThumbUrl(a.path);
    if (!thumb) continue;
    embeddedAssets.push({
      name: a.name,
      dirName: a.dir ? path.basename(a.dir) : '',
      ext: (a.ext || '').replace('.', '').toUpperCase(),
      sizeText: formatBytesText(a.size),
      thumb,
    });
  }

  // 3. 编码历史记录缩略图
  const embeddedHistory = [];
  for (const h of (payload.history || []).slice(0, 30)) {
    const lThumb = await getThumbUrl(h.leftImage);
    const rThumb = await getThumbUrl(h.rightImage);
    if (!lThumb && !rThumb) continue;
    embeddedHistory.push({
      leftName: h.leftImage ? path.basename(h.leftImage) : '-',
      rightName: h.rightImage ? path.basename(h.rightImage) : '-',
      leftThumb: lThumb,
      rightThumb: rThumb,
      timeText: new Date(h.timestamp).toLocaleTimeString('zh-CN', { hour12: false }),
    });
  }

  const uniqueDirs = Array.from(
    new Set((payload.directories || []).map((d) => path.basename(d)).filter(Boolean))
  );

  const safeActiveIdx = Math.max(
    0,
    Math.min(
      typeof payload.activeGroupIndex === 'number' ? payload.activeGroupIndex : 0,
      Math.max(0, embeddedGroups.length - 1)
    )
  );

  const snapshot = {
    projectName: payload.projectName || 'LumenDiff 审片报告',
    theme: payload.theme === 'light' ? 'light' : 'dark',
    showCheckerboard: Boolean(payload.showCheckerboard),
    showAnnotations: payload.showAnnotations !== false,
    reviewDrawerOpen: Boolean(payload.reviewDrawerOpen),
    dockPosition: payload.dockPosition || 'right',
    dockSize:
      typeof payload.dockSize === 'number'
        ? payload.dockSize
        : payload.dockPosition === 'top' || payload.dockPosition === 'bottom'
        ? 226
        : 304,
    dockCollapsed: Boolean(payload.dockCollapsed),
    activeGroupIndex: safeActiveIdx,
    directories: uniqueDirs,
    assets: embeddedAssets,
    history: embeddedHistory,
    groups: embeddedGroups,
  };

  const safeJson = JSON.stringify(snapshot).replace(/</g, '\\u003c');

  const html = `<!doctype html>
<html lang="zh-CN" data-theme="${snapshot.theme}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1.0" />
<title>${escapeXml(snapshot.projectName)} · 交互式只读审片</title>
<style>
:root{
  --font-sans:'Segoe UI Variable','Segoe UI','PingFang SC','Microsoft YaHei UI',system-ui,sans-serif;
  --font-mono:'Cascadia Code',Consolas,monospace;
  --bg-app:#0f1116;--bg-surface:#151821;--bg-elevated:#1c202c;--bg-hover:#252a39;--bg-active:#2c3346;--bg-canvas:#0b0d11;
  --bg-glass-strong:rgba(24,28,38,.94);
  --border-subtle:rgba(255,255,255,.07);--border-default:rgba(255,255,255,.12);--border-strong:rgba(255,255,255,.22);
  --text-primary:#eef1f7;--text-secondary:#a1a9bc;--text-muted:#6c7489;
  --accent-left:#3b82f6;--accent-right:#f59e0b;--accent-primary:#6366f1;--accent-primary-soft:rgba(99,102,241,.18);
  --accent-green:#22c55e;--accent-danger:#ef4444;
  --checker-a:#181b22;--checker-b:#101218;
  --shadow-sm:0 2px 8px rgba(0,0,0,.26);--shadow-md:0 8px 24px rgba(0,0,0,.42);--shadow-lg:0 18px 48px rgba(0,0,0,.56);
}
[data-theme='light']{
  --bg-app:#f3f5f9;--bg-surface:#ffffff;--bg-elevated:#f8f9fc;--bg-hover:#eef1f7;--bg-active:#e4e9f4;--bg-canvas:#e9edf4;
  --bg-glass-strong:rgba(255,255,255,.96);
  --border-subtle:rgba(15,23,42,.08);--border-default:rgba(15,23,42,.13);--border-strong:rgba(15,23,42,.22);
  --text-primary:#111827;--text-secondary:#4b5563;--text-muted:#7c8597;
  --checker-a:#e2e6ef;--checker-b:#f3f5fa;
  --shadow-sm:0 2px 8px rgba(15,23,42,.08);--shadow-md:0 8px 24px rgba(15,23,42,.12);--shadow-lg:0 16px 40px rgba(15,23,42,.16);
}
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:100%;height:100%;overflow:hidden;font-family:var(--font-sans);background:var(--bg-app);color:var(--text-primary);user-select:none;-webkit-font-smoothing:antialiased}
::-webkit-scrollbar{width:6px;height:6px}::-webkit-scrollbar-thumb{background:rgba(148,163,184,.28);border-radius:99px}
.workspace{position:relative;width:100%;height:100%;display:flex;overflow:hidden}
.workspace.dock-right{flex-direction:row}.workspace.dock-left{flex-direction:row-reverse}.workspace.dock-bottom{flex-direction:column}.workspace.dock-top{flex-direction:column-reverse}

/* 主视口与侧边反馈栏并行容器（确保反馈栏永不遮挡画布与上下贴边栏） */
.viewport-shell{position:relative;flex:1;min-width:0;min-height:0;display:flex;overflow:hidden;background:var(--bg-canvas)}
.viewport{position:relative;flex:1;min-width:0;min-height:0;background:var(--bg-canvas);overflow:hidden}
.viewport.checkerboard{background-image:linear-gradient(45deg,var(--checker-a) 25%,transparent 25%),linear-gradient(-45deg,var(--checker-a) 25%,transparent 25%),linear-gradient(45deg,transparent 75%,var(--checker-a) 75%),linear-gradient(-45deg,transparent 75%,var(--checker-a) 75%);background-size:20px 20px;background-position:0 0,0 10px,10px -10px,-10px 0;background-color:var(--checker-b)}
.viewport.panning{cursor:grabbing}
#gpuCanvas{position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none}

/* 中线分割器（纯净竖线 + 等腰钝角双三角） */
.split-line{position:absolute;top:0;bottom:0;left:0;width:0;z-index:20;pointer-events:none;will-change:transform}
.split-hit{position:absolute;top:0;bottom:0;left:-14px;width:28px;cursor:ew-resize;pointer-events:auto;display:flex;align-items:center;justify-content:center}
.split-bar{position:absolute;top:0;bottom:0;width:1.5px;background:rgba(255,255,255,.94);box-shadow:0 0 0 1px rgba(0,0,0,.42),0 0 10px rgba(0,0,0,.5)}
.split-tris{position:relative;display:flex;align-items:center;gap:8px;pointer-events:none;transition:gap .15s,opacity .1s}
.split-tris polygon{fill:rgba(255,255,255,.96);stroke:rgba(15,18,26,.72);stroke-width:1.1;stroke-linejoin:round}
.split-hit.dragging .split-tris,.split-hit.dragging .split-bar{opacity:0}

/* 图钉层（按中线实时 clip-path 裁切） */
.pins-layer{position:absolute;inset:0;pointer-events:none;z-index:23;overflow:hidden}
.pin-dot{position:absolute;top:0;left:0;width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:50%;border:2px solid #fff;color:#fff;font-size:11.5px;font-weight:700;display:flex;align-items:center;justify-content:center;cursor:pointer;pointer-events:auto;box-shadow:0 3px 12px rgba(0,0,0,.45);will-change:transform}
.pin-dot.selected{box-shadow:0 0 0 3px rgba(99,102,241,.6),0 4px 16px rgba(0,0,0,.55);z-index:2}
.pin-dot.resolved{opacity:.82}

/* 只读图钉气泡 */
.pin-pop{position:absolute;top:0;left:0;width:268px;z-index:35;padding:10px 12px;border-radius:10px;background:var(--bg-glass-strong);backdrop-filter:blur(16px);border:1px solid var(--border-default);box-shadow:var(--shadow-lg);display:none;flex-direction:column;gap:6px}
.pin-pop.show{display:flex}
.pin-pop-head{display:flex;align-items:center;justify-content:space-between;font-size:12px;font-weight:700}
.pin-pop-text{font-size:12px;line-height:1.55;color:var(--text-primary);white-space:pre-wrap;word-break:break-word}

/* 上下贴边可收起抽屉（与桌面端 v1.4.0 风格 1:1 统一，非贴边圆角矩形） */
.top-dock-wrap{position:absolute;top:0;left:50%;transform:translateX(-50%);z-index:32;display:flex;flex-direction:column;align-items:center;pointer-events:none}
.top-dock-wrap>*{pointer-events:auto}
.top-dock-bar{display:flex;align-items:center;white-space:nowrap;gap:4px;padding:5px 10px 6px;border-radius:0 0 14px 14px;background:var(--bg-glass-strong);backdrop-filter:blur(16px);border:1px solid var(--border-default);border-top:none;box-shadow:var(--shadow-md)}
.top-dock-bar.hidden{display:none}
.bottom-dock-wrap{position:absolute;bottom:0;left:50%;transform:translateX(-50%);z-index:26;display:flex;flex-direction:column;align-items:center;pointer-events:none}
.bottom-dock-wrap>*{pointer-events:auto}
.toolbar{display:flex;align-items:center;white-space:nowrap;gap:3px;padding:5px 10px 6px;border-radius:14px 14px 0 0;background:var(--bg-glass-strong);backdrop-filter:blur(16px);border:1px solid var(--border-default);border-bottom:none;box-shadow:var(--shadow-md)}
.toolbar.hidden{display:none}
.dock-tab-handle{width:52px;height:16px;border:1px solid var(--border-strong);background:var(--bg-glass-strong);backdrop-filter:blur(14px);color:var(--text-primary);display:inline-flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:var(--shadow-sm);transition:background .15s,color .15s,border-color .15s,width .15s}
.dock-tab-handle svg{fill:currentColor;opacity:.85;display:block}
.dock-tab-handle:hover{background:var(--bg-hover);color:var(--text-primary);border-color:var(--accent-primary);width:60px}
.dock-tab-handle.top{border-top:none;border-radius:0 0 9px 9px;margin-top:-1px}
.dock-tab-handle.bottom{border-bottom:none;border-radius:9px 9px 0 0;margin-bottom:-1px}
.tb-btn{height:28px;padding:0 8px;border:none;background:transparent;color:var(--text-secondary);border-radius:8px;font-size:12px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;white-space:nowrap;transition:background .13s,color .13s}
.tb-btn:hover{background:var(--bg-hover);color:var(--text-primary)}
.tb-btn.active{background:var(--accent-primary-soft);color:var(--accent-primary)}
.tb-div{width:1px;height:16px;background:var(--border-default);margin:0 3px}
.zoom-lbl{min-width:46px;text-align:center;font-size:11.5px;font-family:var(--font-mono);color:var(--text-primary)}
.mini-dot{width:7px;height:7px;border-radius:50%;display:inline-block;flex-shrink:0}
.cnt-pill{min-width:16px;height:16px;padding:0 5px;border-radius:99px;background:var(--accent-danger);color:#fff;font-size:10px;font-weight:700;display:inline-flex;align-items:center;justify-content:center}

/* 左右切组大箭头 */
.nav-arrow{position:absolute;top:50%;transform:translateY(-50%);z-index:24;width:38px;height:54px;border-radius:14px;border:1px solid var(--border-default);background:var(--bg-glass-strong);backdrop-filter:blur(14px);box-shadow:var(--shadow-md);color:var(--text-secondary);display:flex;align-items:center;justify-content:center;cursor:pointer;font-size:18px}
.nav-arrow.left{left:20px}.nav-arrow.right{right:20px}
.nav-arrow:hover:not(:disabled){background:var(--bg-hover);color:var(--text-primary)}
.nav-arrow:disabled{opacity:.28;cursor:not-allowed}

/* 对比组只读导航浮层 */
.group-pop{position:absolute;bottom:64px;left:50%;transform:translateX(-50%);width:320px;max-height:360px;z-index:38;border-radius:12px;background:var(--bg-glass-strong);backdrop-filter:blur(18px);border:1px solid var(--border-default);box-shadow:var(--shadow-lg);display:none;flex-direction:column;overflow:hidden}
.group-pop.show{display:flex}
.group-pop-head{padding:10px 12px;border-bottom:1px solid var(--border-subtle);font-size:12px;font-weight:600;display:flex;justify-content:space-between;color:var(--text-primary)}
.group-pop-list{overflow-y:auto;padding:6px;display:flex;flex-direction:column;gap:4px}
.group-row{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;cursor:pointer;border:1px solid transparent;font-size:12px}
.group-row:hover{background:var(--bg-hover)}.group-row.active{background:var(--accent-primary-soft);border-color:rgba(99,102,241,.45)}
.g-thumbs{display:flex;gap:3px}.g-thumbs img{width:28px;height:20px;object-fit:cover;border-radius:4px;background:var(--bg-canvas)}

/* 反馈只读侧边栏（紧贴左右边框的弹性侧边栏，不遮挡画布/上下菜单，非贴边圆角矩形 + 侧边收起把手） */
.review-drawer{position:relative;flex-shrink:0;width:304px;height:100%;z-index:34;background:var(--bg-surface);border:1px solid var(--border-default);border-top:none;border-bottom:none;box-shadow:var(--shadow-md);display:none;flex-direction:column;overflow:visible}
.review-drawer.show{display:flex}
.review-drawer.side-left{order:-1;border-left:none;border-radius:0 14px 14px 0}
.review-drawer.side-right{order:1;border-right:none;border-radius:14px 0 0 14px}
.rd-inner{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;border-radius:inherit}
.rd-edge-btn{position:absolute;top:50%;transform:translateY(-50%);width:16px;height:46px;border:1px solid var(--border-default);background:var(--bg-elevated);color:var(--text-secondary);display:flex;align-items:center;justify-content:center;cursor:pointer;z-index:36;box-shadow:var(--shadow-sm)}
.rd-edge-btn:hover{background:var(--bg-hover);color:var(--text-primary);border-color:var(--accent-primary)}
.rd-edge-btn.side-left{right:-16px;border-left:none;border-radius:0 8px 8px 0}
.rd-edge-btn.side-right{left:-16px;border-right:none;border-radius:8px 0 0 8px}
.rd-head{padding:10px 12px;border-bottom:1px solid var(--border-subtle);background:var(--bg-elevated);display:flex;align-items:center;justify-content:space-between}
.rd-title{font-size:12.5px;font-weight:600}.rd-stat{font-size:10.5px;color:var(--text-muted);margin-top:2px}
.rd-status-bar{padding:10px 12px;border-bottom:1px solid var(--border-subtle);display:flex;flex-direction:column;gap:8px}
.verdict-ro{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:8px;font-size:12px;font-weight:600;width:fit-content}
.rd-filters{display:flex;gap:4px;flex-wrap:wrap}
.rf-btn{border:1px solid var(--border-subtle);background:var(--bg-elevated);color:var(--text-secondary);padding:3px 8px;border-radius:99px;font-size:11px;cursor:pointer}
.rf-btn.active{background:var(--accent-primary-soft);border-color:rgba(99,102,241,.5);color:var(--accent-primary);font-weight:600}
.rd-list{flex:1;overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:8px}
.rd-card{padding:9px 10px;border-radius:10px;border:1px solid var(--border-subtle);background:var(--bg-elevated);cursor:pointer;display:flex;flex-direction:column;gap:5px}
.rd-card:hover{border-color:var(--border-strong);background:var(--bg-hover)}.rd-card.selected{border-color:var(--accent-primary)}
.rd-card.resolved{opacity:.72}.rd-card.resolved .rd-text{text-decoration:line-through;color:var(--text-muted)}
.rd-card-head{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:600}
.rd-num{width:20px;height:20px;border-radius:50%;color:#fff;display:inline-flex;align-items:center;justify-content:center;font-size:11px}
.rd-text{font-size:12px;line-height:1.55;white-space:pre-wrap;word-break:break-word}
.rd-tags{display:flex;flex-wrap:wrap;gap:4px}
.rd-tag{font-size:10px;padding:1px 6px;border-radius:4px;background:var(--accent-primary-soft);color:var(--accent-primary)}
.t-badge{font-size:10px;padding:1px 5px;border-radius:4px;font-weight:600}
.t-badge.left{background:rgba(59,130,246,.18);color:#3b82f6}.t-badge.right{background:rgba(245,158,11,.18);color:#f59e0b}
.rd-ro-foot{padding:8px 12px;border-top:1px solid var(--border-subtle);background:var(--bg-elevated);font-size:11px;color:var(--text-muted);text-align:center}

/* 只读资产栏（1:1 保留桌面端停靠方位、尺寸、折叠与资产内容） */
.asset-dock{position:relative;flex-shrink:0;background:var(--bg-surface);display:flex;flex-direction:column;z-index:30}
.asset-dock.pos-right{border-left:1px solid var(--border-subtle)}.asset-dock.pos-left{border-right:1px solid var(--border-subtle)}
.asset-dock.pos-bottom{border-top:1px solid var(--border-subtle)}.asset-dock.pos-top{border-bottom:1px solid var(--border-subtle)}
.asset-dock.collapsed{width:0!important;height:0!important;min-width:0!important;min-height:0!important;overflow:hidden;border:none;opacity:0;pointer-events:none}
.dock-head{height:40px;flex-shrink:0;display:flex;align-items:center;justify-content:space-between;padding:0 10px;border-bottom:1px solid var(--border-subtle);background:var(--bg-elevated)}
.dock-head-left{display:flex;align-items:center;gap:6px}
.dock-grip{display:inline-flex;align-items:center;justify-content:center;width:22px;height:24px;border-radius:5px;color:var(--text-secondary);cursor:grab;font-size:13px;letter-spacing:-1px}
.dock-grip:hover{background:var(--bg-hover);color:var(--text-primary)}
.dock-grip:active{cursor:grabbing}
.dock-resizer{position:absolute;z-index:35;background:transparent;transition:background .15s}
.dock-resizer:hover,.dock-resizer.active{background:rgba(99,102,241,.5)}
.dock-resizer.pos-right{top:0;bottom:0;left:0;width:5px;cursor:ew-resize}
.dock-resizer.pos-left{top:0;bottom:0;right:0;width:5px;cursor:ew-resize}
.dock-resizer.pos-bottom{left:0;right:0;top:0;height:5px;cursor:ns-resize}
.dock-resizer.pos-top{left:0;right:0;bottom:0;height:5px;cursor:ns-resize}
.dock-overlay{position:absolute;inset:0;z-index:90;pointer-events:none;background:rgba(8,10,15,.28);backdrop-filter:blur(2px);display:none}
.dock-overlay.show{display:block}
.dock-zone{position:absolute;border-radius:14px;border:2px dashed rgba(99,102,241,.38);background:rgba(99,102,241,.08);display:flex;align-items:center;justify-content:center;color:var(--text-secondary);font-size:12.5px;font-weight:600;transition:all .2s}
.dock-zone.active{border-style:solid;border-color:var(--accent-primary);background:rgba(99,102,241,.22);color:#fff}
.dock-zone.z-left{top:14px;bottom:14px;left:14px;width:110px}.dock-zone.z-left.active{width:240px}
.dock-zone.z-right{top:14px;bottom:14px;right:14px;width:110px}.dock-zone.z-right.active{width:240px}
.dock-zone.z-top{left:14px;right:14px;top:14px;height:76px}.dock-zone.z-top.active{height:170px}
.dock-zone.z-bottom{left:14px;right:14px;bottom:14px;height:76px}.dock-zone.z-bottom.active{height:170px}
.dock-tabs{display:flex;gap:2px;background:var(--bg-surface);padding:2px;border-radius:6px;border:1px solid var(--border-subtle)}
.dock-tab{border:none;background:transparent;padding:4px 9px;border-radius:5px;font-size:12px;color:var(--text-secondary);cursor:pointer;white-space:nowrap}
.dock-tab.active{background:var(--bg-active);color:var(--text-primary);font-weight:500}
.dock-ro-tag{font-size:10.5px;color:var(--text-muted);padding:2px 7px;border-radius:99px;background:var(--bg-surface);border:1px solid var(--border-subtle)}
.dock-search{padding:8px 10px;border-bottom:1px solid var(--border-subtle)}
.dock-search input{width:100%;height:28px;padding:0 9px;border-radius:6px;border:1px solid var(--border-subtle);background:var(--bg-app);color:var(--text-primary);font-size:12px;outline:none}
.dock-dirs{display:flex;gap:6px;padding:6px 10px;border-bottom:1px solid var(--border-subtle);overflow-x:auto}
.dir-pill{height:22px;padding:0 8px;border-radius:99px;border:1px solid var(--border-subtle);background:var(--bg-elevated);color:var(--text-secondary);font-size:11px;cursor:pointer;white-space:nowrap}
.dir-pill.active{background:var(--accent-primary-soft);border-color:rgba(99,102,241,.45);color:var(--text-primary)}
.dock-body{flex:1;min-height:0;overflow:auto;padding:10px}
.asset-grid.vertical{display:grid;grid-template-columns:repeat(auto-fill,minmax(118px,1fr));gap:10px}
.asset-grid.horizontal{display:flex;flex-direction:row;gap:10px;height:100%;overflow-x:auto}
.asset-card{border-radius:10px;border:1px solid var(--border-subtle);background:var(--bg-elevated);overflow:hidden;display:flex;flex-direction:column}
.asset-grid.horizontal .asset-card{width:146px;flex-shrink:0}
.asset-thumb{width:100%;aspect-ratio:16/10;object-fit:cover;background:var(--bg-canvas);display:block}
.asset-grid.horizontal .asset-thumb{flex:1;aspect-ratio:auto;min-height:0}
.asset-info{padding:6px 8px}.asset-name{font-size:11.5px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.asset-meta{font-size:10px;color:var(--text-muted);display:flex;justify-content:space-between;margin-top:2px}
.hist-card{border-radius:10px;border:1px solid var(--border-subtle);background:var(--bg-elevated);padding:8px;margin-bottom:8px}
.hist-thumbs{display:grid;grid-template-columns:1fr 1fr;gap:4px;height:56px;margin-bottom:5px}
.hist-thumbs img{width:100%;height:100%;object-fit:cover;border-radius:5px;background:var(--bg-canvas)}
.hist-foot{font-size:10.5px;color:var(--text-secondary);display:flex;justify-content:space-between;gap:6px}
.edge-btn{position:absolute;z-index:40;border:1px solid var(--border-default);background:var(--bg-elevated);color:var(--text-secondary);display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:var(--shadow-sm)}
.edge-btn:hover{background:var(--bg-hover);color:var(--text-primary);border-color:var(--accent-primary)}
.edge-btn.pos-right{top:50%;left:-16px;transform:translateY(-50%);width:16px;height:46px;border-right:none;border-radius:7px 0 0 7px}
.edge-btn.pos-left{top:50%;right:-16px;transform:translateY(-50%);width:16px;height:46px;border-left:none;border-radius:0 7px 7px 0}
.edge-btn.pos-top{left:50%;bottom:-16px;transform:translateX(-50%);width:46px;height:16px;border-top:none;border-radius:0 0 7px 7px}
.edge-btn.pos-bottom{left:50%;top:-16px;transform:translateX(-50%);width:46px;height:16px;border-bottom:none;border-radius:7px 7px 0 0}
.reopen-btn{position:absolute;z-index:38;border:1px solid var(--border-default);background:var(--bg-glass-strong);color:var(--text-secondary);display:none;align-items:center;justify-content:center;cursor:pointer}
.reopen-btn.show{display:flex}
.reopen-btn.pos-right{right:0;top:50%;transform:translateY(-50%);width:16px;height:46px;border-right:none;border-radius:7px 0 0 7px}
.reopen-btn.pos-left{left:0;top:50%;transform:translateY(-50%);width:16px;height:46px;border-left:none;border-radius:0 7px 7px 0}
.reopen-btn.pos-bottom{bottom:0;left:50%;transform:translateX(-50%);width:46px;height:16px;border-bottom:none;border-radius:7px 7px 0 0}
.reopen-btn.pos-top{top:0;left:50%;transform:translateX(-50%);width:46px;height:16px;border-top:none;border-radius:0 0 7px 7px}
</style>
</head>
<body>
<div id="workspace" class="workspace">
  <div class="viewport-shell">
  <div id="viewport" class="viewport">
    <canvas id="gpuCanvas"></canvas>
    <div id="splitLine" class="split-line">
      <div id="splitHit" class="split-hit" title="按住左键左右拖动比对，双击居中 (50%)">
        <div class="split-bar"></div>
        <div class="split-tris">
          <svg width="8" height="22" viewBox="0 0 8 22"><polygon points="1,11 7.5,1.5 7.5,20.5"/></svg>
          <svg width="8" height="22" viewBox="0 0 8 22"><polygon points="7,11 0.5,1.5 0.5,20.5"/></svg>
        </div>
      </div>
    </div>
    <div id="pinsLeft" class="pins-layer"></div>
    <div id="pinsRight" class="pins-layer"></div>
    <div id="pinPop" class="pin-pop">
      <div class="pin-pop-head"><span id="pinPopTitle"></span><button class="tb-btn" id="pinPopClose" style="height:22px;padding:0 6px">✕</button></div>
      <div id="pinPopText" class="pin-pop-text"></div>
      <div id="pinPopTags" class="rd-tags"></div>
    </div>

    <button id="btnPrevGrp" class="nav-arrow left" title="上一组对比">‹</button>
    <button id="btnNextGrp" class="nav-arrow right" title="下一组对比">›</button>

    <div id="groupPop" class="group-pop">
      <div class="group-pop-head"><span id="groupPopTitle">对比组</span><span style="color:var(--text-muted);font-weight:400">只读查看</span></div>
      <div id="groupPopList" class="group-pop-list"></div>
    </div>

    <div class="top-dock-wrap">
      <div id="topDockBar" class="top-dock-bar">
        <button class="tb-btn" id="btnToggleAnno" title="显隐红笔与图钉 (H)">显隐批注</button>
        <div class="tb-div"></div>
        <button class="tb-btn" id="btnReview">
          <span id="tbStatusDot" class="mini-dot"></span>
          <span>反馈</span>
          <span id="tbPinCnt" class="cnt-pill" style="display:none">0</span>
        </button>
        <div class="tb-div"></div>
        <button class="tb-btn" id="btnTheme" title="切换深/浅主题">主题</button>
      </div>
      <button id="btnToggleTopDock" class="dock-tab-handle top" title="收起/展开顶部批注与反馈栏"></button>
    </div>

    <div class="bottom-dock-wrap">
      <button id="btnToggleBottomDock" class="dock-tab-handle bottom" title="收起/展开底部画布操作栏"></button>
      <div id="bottomToolbar" class="toolbar">
        <button class="tb-btn" id="btnZoomOut" title="缩小">－</button>
        <span id="zoomLbl" class="zoom-lbl">100%</span>
        <button class="tb-btn" id="btnZoomIn" title="放大">＋</button>
        <button class="tb-btn" id="btnFit">适应</button>
        <div class="tb-div"></div>
        <button class="tb-btn" id="btnSwap" title="临时对调左右图查看">对调</button>
        <button class="tb-btn" id="btnReset">归中</button>
        <button class="tb-btn" id="btnChecker">透明格</button>
        <div class="tb-div"></div>
        <button class="tb-btn" id="btnGroupPop"><span id="grpCounter">1 / 1</span> ▴</button>
      </div>
    </div>
  </div>

  <aside id="reviewDrawer" class="review-drawer">
      <button id="btnDrawerEdgeClose" class="rd-edge-btn" title="收起反馈侧边栏"></button>
      <div class="rd-inner">
        <div class="rd-head">
          <div>
            <div id="rdTitle" class="rd-title"></div>
            <div id="rdStat" class="rd-stat"></div>
          </div>
          <button class="tb-btn" id="btnCloseDrawer" style="padding:0 6px">✕</button>
        </div>
        <div class="rd-status-bar">
          <div id="rdVerdict" class="verdict-ro"></div>
          <div id="rdFilters" class="rd-filters"></div>
        </div>
        <div id="rdList" class="rd-list"></div>
        <div class="rd-ro-foot">交互式只读审片报告 · 仅支持查看与定位</div>
      </div>
    </aside>
  </div>

  <aside id="assetDock" class="asset-dock">
    <div id="dockResizer" class="dock-resizer" title="拖拽调整资产栏尺寸"></div>
    <button id="btnDockCollapse" class="edge-btn" title="收起资产栏"></button>
    <div class="dock-head">
      <div class="dock-head-left">
        <span id="dockGrip" class="dock-grip" title="按住拖拽可自由停靠至窗口上下左右四条边框">⋮⋮</span>
        <div class="dock-tabs">
          <button id="tabAssets" class="dock-tab active">资产</button>
          <button id="tabHistory" class="dock-tab">历史</button>
        </div>
      </div>
      <span class="dock-ro-tag">只读</span>
    </div>
    <div id="dockSearchWrap" class="dock-search"><input id="dockSearch" placeholder="筛选文件名..." /></div>
    <div id="dockDirs" class="dock-dirs" style="display:none"></div>
    <div id="dockBody" class="dock-body"></div>
  </aside>

  <button id="btnDockReopen" class="reopen-btn" title="展开资产栏"></button>

  <div id="dockOverlay" class="dock-overlay">
    <div id="zLeft" class="dock-zone z-left">停靠左侧</div>
    <div id="zRight" class="dock-zone z-right">停靠右侧</div>
    <div id="zTop" class="dock-zone z-top">停靠顶部</div>
    <div id="zBottom" class="dock-zone z-bottom">停靠底部</div>
  </div>
</div>
<script>
const SNAP = ${safeJson};
const SEV = { critical:{label:'必改',color:'#ef4444'}, major:{label:'建议优化',color:'#f59e0b'}, minor:{label:'细节微调',color:'#38bdf8'} };
const ST = { pending:{label:'⏳ 待定',color:'#94a3b8',bg:'rgba(148,163,184,.16)'}, approved:{label:'✅ 通过',color:'#22c55e',bg:'rgba(34,197,94,.16)'}, changes_requested:{label:'🔁 需修改',color:'#ef4444',bg:'rgba(239,68,68,.16)'} };

let activeIdx = SNAP.activeGroupIndex || 0;
let showChecker = Boolean(SNAP.showCheckerboard);
let showAnno = SNAP.showAnnotations !== false;
let drawerOpen = Boolean(SNAP.reviewDrawerOpen);
let dockCollapsed = Boolean(SNAP.dockCollapsed);
let dockTab = 'assets', selectedDir = 'ALL', searchQuery = '';
let targetFilter = 'all', selectedPinId = null, openPopPinId = null;
let scale = 1, panX = 0, panY = 0, splitPct = 50;
let leftImg = null, rightImg = null;
let draggingSplit = false, panning = false, panStart = {x:0,y:0,px:0,py:0};

const ws = document.getElementById('workspace');
const vp = document.getElementById('viewport');
const canvas = document.getElementById('gpuCanvas');
const ctx = canvas.getContext('2d');
const splitLine = document.getElementById('splitLine');
const splitHit = document.getElementById('splitHit');
const pinsLeftEl = document.getElementById('pinsLeft');
const pinsRightEl = document.getElementById('pinsRight');
const pinPop = document.getElementById('pinPop');
const dockEl = document.getElementById('assetDock');
const dockResizer = document.getElementById('dockResizer');
const dockGrip = document.getElementById('dockGrip');
const dockOverlay = document.getElementById('dockOverlay');
const btnCollapse = document.getElementById('btnDockCollapse');
const btnReopen = document.getElementById('btnDockReopen');
const drawerEl = document.getElementById('reviewDrawer');
const btnDrawerEdgeClose = document.getElementById('btnDrawerEdgeClose');
const topDockBar = document.getElementById('topDockBar');
const btnToggleTopDock = document.getElementById('btnToggleTopDock');
const bottomToolbar = document.getElementById('bottomToolbar');
const btnToggleBottomDock = document.getElementById('btnToggleBottomDock');
const groupPop = document.getElementById('groupPop');

let topDockOpen = true;
let bottomDockOpen = true;

function syncEdgeHandles(){
  topDockBar.classList.toggle('hidden', !topDockOpen);
  btnToggleTopDock.innerHTML = topDockOpen
    ? '<svg width="10" height="7" viewBox="0 0 10 7"><polygon points="5,1 1,6 9,6"/></svg>'
    : '<svg width="10" height="7" viewBox="0 0 10 7"><polygon points="5,6 1,1 9,1"/></svg>';
  bottomToolbar.classList.toggle('hidden', !bottomDockOpen);
  btnToggleBottomDock.innerHTML = bottomDockOpen
    ? '<svg width="10" height="7" viewBox="0 0 10 7"><polygon points="5,6 1,1 9,1"/></svg>'
    : '<svg width="10" height="7" viewBox="0 0 10 7"><polygon points="5,1 1,6 9,6"/></svg>';
}

let dockPos = SNAP.dockPosition || 'right';
let dockSize = SNAP.dockSize || ((dockPos === 'top' || dockPos === 'bottom') ? 226 : 304);
let curTheme = SNAP.theme || 'dark';
const opp = {left:'right',right:'left',top:'bottom',bottom:'top'};

function arrowSvg(dir){
  if(dir==='left')return '<svg width="10" height="10" viewBox="0 0 10 10"><polygon fill="currentColor" points="2.5,5 7.5,1.5 7.5,8.5"/></svg>';
  if(dir==='right')return '<svg width="10" height="10" viewBox="0 0 10 10"><polygon fill="currentColor" points="7.5,5 2.5,1.5 2.5,8.5"/></svg>';
  if(dir==='top')return '<svg width="10" height="10" viewBox="0 0 10 10"><polygon fill="currentColor" points="5,2.5 1.5,7.5 8.5,7.5"/></svg>';
  return '<svg width="10" height="10" viewBox="0 0 10 10"><polygon fill="currentColor" points="5,7.5 1.5,2.5 8.5,2.5"/></svg>';
}

function isHorizDock(){ return dockPos === 'top' || dockPos === 'bottom'; }

function applyDockStyle(){
  ws.className = 'workspace dock-' + dockPos;
  dockEl.className = 'asset-dock pos-' + dockPos + (dockCollapsed ? ' collapsed' : '');
  dockResizer.className = 'dock-resizer pos-' + dockPos;
  btnCollapse.className = 'edge-btn pos-' + dockPos;
  btnReopen.className = 'reopen-btn pos-' + dockPos + (dockCollapsed ? ' show' : '');
  const dSide = dockPos === 'right' ? 'side-left' : 'side-right';
  drawerEl.className = 'review-drawer ' + dSide + (drawerOpen ? ' show' : '');
  btnDrawerEdgeClose.className = 'rd-edge-btn ' + dSide;
  btnDrawerEdgeClose.innerHTML = arrowSvg(dockPos === 'right' ? 'left' : 'right');
  btnCollapse.innerHTML = arrowSvg(dockPos);
  btnReopen.innerHTML = arrowSvg(opp[dockPos]);
  if(isHorizDock()){ dockEl.style.height = dockCollapsed ? '0px' : dockSize + 'px'; dockEl.style.width = '100%'; }
  else { dockEl.style.width = dockCollapsed ? '0px' : Math.max(296, dockSize) + 'px'; dockEl.style.height = '100%'; }
  renderDock();
  requestAnimationFrame(draw);
}

// 资产栏自由拖拽停靠至四边（与桌面应用一致）
dockGrip.onmousedown = e => {
  if(e.button !== 0) return;
  e.preventDefault();
  const sx = e.clientX, sy = e.clientY;
  let dragging = false, target = dockPos;
  const zMap = {left:document.getElementById('zLeft'),right:document.getElementById('zRight'),top:document.getElementById('zTop'),bottom:document.getElementById('zBottom')};
  const onM = ev => {
    if(!dragging && Math.hypot(ev.clientX-sx, ev.clientY-sy) < 8) return;
    dragging = true;
    dockOverlay.classList.add('show');
    const r = ws.getBoundingClientRect();
    const rx = Math.max(0,Math.min(1,(ev.clientX-r.left)/r.width)), ry = Math.max(0,Math.min(1,(ev.clientY-r.top)/r.height));
    const arr = [{p:'left',d:rx},{p:'right',d:1-rx},{p:'top',d:ry},{p:'bottom',d:1-ry}].sort((a,b)=>a.d-b.d);
    target = arr[0].p;
    Object.keys(zMap).forEach(k => zMap[k].classList.toggle('active', k === target));
  };
  const onU = () => {
    window.removeEventListener('mousemove', onM);
    window.removeEventListener('mouseup', onU);
    dockOverlay.classList.remove('show');
    if(dragging && target !== dockPos){
      const wasH = isHorizDock();
      dockPos = target;
      dockCollapsed = false;
      if(wasH !== isHorizDock()) dockSize = isHorizDock() ? 226 : 304;
      applyDockStyle();
    }
  };
  window.addEventListener('mousemove', onM);
  window.addEventListener('mouseup', onU);
};

// 资产栏边线拖拽调尺寸
dockResizer.onmousedown = e => {
  e.preventDefault();
  const sx = e.clientX, sy = e.clientY, startS = dockSize;
  dockResizer.classList.add('active');
  const onM = ev => {
    let next = startS;
    if(dockPos==='right') next = startS + (sx - ev.clientX);
    else if(dockPos==='left') next = startS + (ev.clientX - sx);
    else if(dockPos==='bottom') next = startS + (sy - ev.clientY);
    else next = startS + (ev.clientY - sy);
    dockSize = Math.round(isHorizDock() ? Math.max(172, Math.min(420, next)) : Math.max(296, Math.min(560, next)));
    applyDockStyle();
  };
  const onU = () => {
    dockResizer.classList.remove('active');
    window.removeEventListener('mousemove', onM);
    window.removeEventListener('mouseup', onU);
  };
  window.addEventListener('mousemove', onM);
  window.addEventListener('mouseup', onU);
};

function loadImg(src){return new Promise(r=>{if(!src)return r(null);const i=new Image();i.onload=()=>r(i);i.onerror=()=>r(null);i.src=src;});}
function getRefRect(w,h){const img=leftImg||rightImg;if(!img)return null;const fs=Math.min((w*0.92)/img.width,(h*0.88)/img.height);const dw=img.width*fs*scale,dh=img.height*fs*scale;return {x:w*0.5+panX-dw*0.5,y:h*0.5+panY-dh*0.5,w:dw,h:dh};}

function drawStroke(st, r){
  if(!st.points||!st.points.length)return;
  const sr=Math.max(0.75,Math.min(2.4,Math.sqrt(scale))), lw=(st.width||3.5)*sr;
  ctx.save(); ctx.strokeStyle=st.color||'#ef4444'; ctx.fillStyle=st.color||'#ef4444'; ctx.lineWidth=lw; ctx.lineCap='round'; ctx.lineJoin='round';
  ctx.shadowColor='rgba(0,0,0,.55)'; ctx.shadowBlur=4;
  if(st.tool==='pen'){
    const hasP=st.points.some(pt=>typeof pt.p==='number'&&Math.abs(pt.p-0.5)>0.04);
    if(hasP){
      for(let i=1;i<st.points.length;i++){const a=st.points[i-1],b=st.points[i],p=((a.p??0.5)+(b.p??0.5))*0.5;ctx.lineWidth=Math.max(1,lw*(0.35+p*1.2));ctx.beginPath();ctx.moveTo(r.x+a.x*r.w,r.y+a.y*r.h);ctx.lineTo(r.x+b.x*r.w,r.y+b.y*r.h);ctx.stroke();}
    }else{
      ctx.beginPath();st.points.forEach((p,i)=>{const px=r.x+p.x*r.w,py=r.y+p.y*r.h;if(i===0)ctx.moveTo(px,py);else ctx.lineTo(px,py);});ctx.stroke();
    }
  }else if(st.tool==='arrow'&&st.points.length>=2){
    const a=st.points[0],b=st.points[st.points.length-1],x1=r.x+a.x*r.w,y1=r.y+a.y*r.h,x2=r.x+b.x*r.w,y2=r.y+b.y*r.h,ang=Math.atan2(y2-y1,x2-x1),hl=Math.max(13,lw*3.8);
    ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();
    ctx.beginPath();ctx.moveTo(x2,y2);ctx.lineTo(x2-hl*Math.cos(ang-Math.PI/6),y2-hl*Math.sin(ang-Math.PI/6));ctx.lineTo(x2-hl*Math.cos(ang+Math.PI/6),y2-hl*Math.sin(ang+Math.PI/6));ctx.closePath();ctx.fill();
  }else if(st.tool==='rect'&&st.points.length>=2){
    const a=st.points[0],b=st.points[st.points.length-1];ctx.strokeRect(r.x+Math.min(a.x,b.x)*r.w,r.y+Math.min(a.y,b.y)*r.h,Math.abs(b.x-a.x)*r.w,Math.abs(b.y-a.y)*r.h);
  }else if(st.tool==='ellipse'&&st.points.length>=2){
    const a=st.points[0],b=st.points[st.points.length-1];ctx.beginPath();ctx.ellipse(r.x+((a.x+b.x)/2)*r.w,r.y+((a.y+b.y)/2)*r.h,Math.max(1,Math.abs(b.x-a.x)*r.w/2),Math.max(1,Math.abs(b.y-a.y)*r.h/2),0,0,Math.PI*2);ctx.stroke();
  }
  ctx.restore();
}

function draw(){
  const dpr=window.devicePixelRatio||1, w=vp.clientWidth, h=vp.clientHeight;
  if(!w||!h)return;
  const pw=Math.round(w*dpr), ph=Math.round(h*dpr);
  if(canvas.width!==pw||canvas.height!==ph){canvas.width=pw;canvas.height=ph;}
  ctx.setTransform(dpr,0,0,dpr,0,0); ctx.clearRect(0,0,w,h);
  document.getElementById('zoomLbl').textContent=Math.round(scale*100)+'%';
  const both=Boolean(leftImg&&rightImg);
  splitLine.style.display=both?'block':'none';
  const splitPx=Math.max(0,Math.min(pw-1,Math.round(((splitPct/100)*w)*dpr)));
  const splitX=splitPx/dpr;
  splitLine.style.transform='translate3d('+splitX+'px,0,0)';

  const g=SNAP.groups[activeIdx], rev=(g&&g.review)||{pins:[],strokes:[]};
  const r=getRefRect(w,h);

  const drawSideImg=(img,side)=>{
    const fs=Math.min((w*0.92)/img.width,(h*0.88)/img.height), dw=img.width*fs*scale, dh=img.height*fs*scale;
    ctx.imageSmoothingEnabled=scale<3; if(scale<3)ctx.imageSmoothingQuality='high';
    ctx.drawImage(img,w*0.5+panX-dw*0.5,h*0.5+panY-dh*0.5,dw,dh);
    if(showAnno&&r){
      for(const st of (rev.strokes||[])){
        const stSide=st.target||'left';
        if(both&&stSide!==side)continue;
        drawStroke(st,r);
      }
    }
  };

  if(rightImg){ctx.save();if(leftImg){ctx.beginPath();ctx.rect(splitX,0,w-splitX,h);ctx.clip();}drawSideImg(rightImg,'right');ctx.restore();}
  if(leftImg){ctx.save();if(rightImg){ctx.beginPath();ctx.rect(0,0,splitX,h);ctx.clip();}drawSideImg(leftImg,'left');ctx.restore();}
  if(both&&draggingSplit){ctx.save();ctx.setTransform(1,0,0,1,0,0);ctx.fillStyle='rgba(226,232,240,.5)';ctx.fillRect(splitPx,0,1,ph);ctx.restore();}

  // 同步图 1 / 图 2 图钉层位置与中线遮罩
  pinsLeftEl.style.display=showAnno?'block':'none';
  pinsRightEl.style.display=(showAnno&&both)?'block':'none';
  if(both){
    pinsLeftEl.style.clipPath='inset(0px '+Math.max(0,w-splitX)+'px 0px 0px)';
    pinsRightEl.style.clipPath='inset(0px 0px 0px '+splitX+'px)';
  }else{
    pinsLeftEl.style.clipPath='none'; pinsRightEl.style.clipPath='none';
  }
  if(r){
    document.querySelectorAll('.pin-dot').forEach(el=>{
      const px=r.x+parseFloat(el.dataset.x)*r.w, py=r.y+parseFloat(el.dataset.y)*r.h;
      el.style.transform='translate3d('+px+'px,'+py+'px,0)';
    });
    if(openPopPinId){
      const pin=(rev.pins||[]).find(p=>p.id===openPopPinId);
      if(pin){
        const px=r.x+pin.x*r.w, py=r.y+pin.y*r.h;
        const left=Math.max(12,Math.min(w-280,px+280>w?px-284:px+16));
        const top=Math.max(16,Math.min(h-180,py-20));
        pinPop.style.transform='translate3d('+left+'px,'+top+'px,0)';
      }
    }
  }
}

function renderPinsDom(){
  pinsLeftEl.innerHTML=''; pinsRightEl.innerHTML='';
  const g=SNAP.groups[activeIdx]; if(!g)return;
  const both=Boolean(g.leftDataUrl&&g.rightDataUrl);
  const pins=(g.review&&g.review.pins)||[];
  pins.forEach(pin=>{
    const sev=SEV[pin.severity]||SEV.major, col=pin.resolved?'#22c55e':sev.color;
    const el=document.createElement('div');
    el.className='pin-dot'+(pin.id===selectedPinId?' selected':'')+(pin.resolved?' resolved':'');
    el.style.background=col; el.dataset.x=pin.x; el.dataset.y=pin.y;
    el.textContent=pin.resolved?'✓':String(pin.number);
    el.onclick=e=>{e.stopPropagation();selectedPinId=pin.id;openPopPinId=pin.id;showPinPop(pin);renderPinsDom();renderDrawer();draw();};
    const isRight=both&&pin.target==='right';
    (isRight?pinsRightEl:pinsLeftEl).appendChild(el);
  });
}

function showPinPop(pin){
  const g=SNAP.groups[activeIdx], both=Boolean(g&&g.leftDataUrl&&g.rightDataUrl);
  const sev=SEV[pin.severity]||SEV.major;
  document.getElementById('pinPopTitle').textContent='#'+pin.number+(both?(pin.target==='right'?' [图2]':' [图1]'):'')+' · '+sev.label+(pin.resolved?' (已解)':'');
  document.getElementById('pinPopText').textContent=pin.text||'（无文字描述）';
  const tagsEl=document.getElementById('pinPopTags'); tagsEl.innerHTML='';
  (pin.tags||[]).forEach(t=>{const s=document.createElement('span');s.className='rd-tag';s.textContent=t;tagsEl.appendChild(s);});
  pinPop.classList.add('show');
}

function focusPin(pin){
  const ref=leftImg||rightImg; if(!ref)return;
  selectedPinId=pin.id; openPopPinId=pin.id; showPinPop(pin);
  scale=Math.max(scale,2.2);
  const w=vp.clientWidth,h=vp.clientHeight,fs=Math.min((w*0.92)/ref.width,(h*0.88)/ref.height);
  panX=(0.5-pin.x)*(ref.width*fs*scale); panY=(0.5-pin.y)*(ref.height*fs*scale);
  if(leftImg&&rightImg){
    if((pin.target||'left')==='left'&&splitPct<62)splitPct=72;
    if(pin.target==='right'&&splitPct>38)splitPct=28;
  }
  showAnno=true; updateToolbarState(); renderPinsDom(); renderDrawer(); draw();
}

function renderDrawer(){
  drawerEl.classList.toggle('show',drawerOpen);
  const g=SNAP.groups[activeIdx]; if(!g)return;
  const both=Boolean(g.leftDataUrl&&g.rightDataUrl);
  const rev=g.review||{status:'pending',pins:[],strokes:[]}, pins=rev.pins||[];
  const openCnt=pins.filter(p=>!p.resolved).length;
  document.getElementById('rdTitle').textContent=g.name+' · 美术反馈';
  document.getElementById('rdStat').textContent=openCnt+' 待改 / '+pins.length+' 总计';
  const st=ST[rev.status||'pending']||ST.pending;
  const vEl=document.getElementById('rdVerdict'); vEl.textContent=st.label; vEl.style.color=st.color; vEl.style.background=st.bg;
  document.getElementById('tbStatusDot').style.background=st.color;
  const cntEl=document.getElementById('tbPinCnt'); cntEl.textContent=String(openCnt); cntEl.style.display=openCnt>0?'inline-flex':'none';

  const fEl=document.getElementById('rdFilters'); fEl.innerHTML='';
  if(both){
    [['all','全部 ('+pins.length+')'],['left','图1 ('+pins.filter(p=>(p.target||'left')==='left').length+')'],['right','图2 ('+pins.filter(p=>p.target==='right').length+')']].forEach(([k,lbl])=>{
      const b=document.createElement('button'); b.className='rf-btn'+(targetFilter===k?' active':''); b.textContent=lbl;
      b.onclick=()=>{targetFilter=k;renderDrawer();}; fEl.appendChild(b);
    });
  }
  const list=document.getElementById('rdList'); list.innerHTML='';
  const shown=pins.filter(p=>!both||targetFilter==='all'||(p.target||'left')===targetFilter);
  if(!shown.length){list.innerHTML='<div style="text-align:center;color:var(--text-muted);font-size:12px;padding:30px 10px">暂无反馈意见</div>';return;}
  shown.forEach(pin=>{
    const sev=SEV[pin.severity]||SEV.major, col=pin.resolved?'#22c55e':sev.color;
    const card=document.createElement('div'); card.className='rd-card'+(pin.id===selectedPinId?' selected':'')+(pin.resolved?' resolved':'');
    card.onclick=()=>focusPin(pin);
    card.innerHTML='<div class="rd-card-head"><span class="rd-num" style="background:'+col+'">'+(pin.resolved?'✓':pin.number)+'</span>'
      +(both?'<span class="t-badge '+(pin.target||'left')+'">'+(pin.target==='right'?'图2':'图1')+'</span>':'')
      +'<span style="color:'+col+'">'+(pin.resolved?'已解决':sev.label)+'</span>'
      +(pin.aiGenerated?'<span class="rd-tag">AI预审</span>':'')+'</div>'
      +'<div class="rd-text">'+(pin.text||'（无文字描述）').replace(/</g,'&lt;')+'</div>'
      +(pin.tags&&pin.tags.length?'<div class="rd-tags">'+pin.tags.map(t=>'<span class="rd-tag">'+t+'</span>').join('')+'</div>':'');
    list.appendChild(card);
  });
}

function renderDock(){
  document.getElementById('tabAssets').classList.toggle('active',dockTab==='assets');
  document.getElementById('tabHistory').classList.toggle('active',dockTab==='history');
  document.getElementById('dockSearchWrap').style.display=dockTab==='assets'?'block':'none';
  const dirsEl=document.getElementById('dockDirs');
  if(dockTab==='assets'&&SNAP.directories.length>0){
    dirsEl.style.display='flex'; dirsEl.innerHTML='';
    ['ALL',...SNAP.directories].forEach(d=>{
      const b=document.createElement('button'); b.className='dir-pill'+(selectedDir===d?' active':'');
      b.textContent=d==='ALL'?'全部 ('+SNAP.assets.length+')':d;
      b.onclick=()=>{selectedDir=d;renderDock();}; dirsEl.appendChild(b);
    });
  }else{dirsEl.style.display='none';}

  const body=document.getElementById('dockBody'); body.innerHTML='';
  if(dockTab==='assets'){
    const q=searchQuery.trim().toLowerCase();
    const list=SNAP.assets.filter(a=>(selectedDir==='ALL'||a.dirName===selectedDir)&&(!q||a.name.toLowerCase().includes(q)));
    const grid=document.createElement('div'); grid.className='asset-grid '+(isHorizDock()?'horizontal':'vertical');
    list.forEach(a=>{
      const c=document.createElement('div'); c.className='asset-card';
      c.innerHTML='<img class="asset-thumb" src="'+a.thumb+'" alt=""/><div class="asset-info"><div class="asset-name" title="'+a.name+'">'+a.name+'</div><div class="asset-meta"><span>'+a.ext+'</span><span>'+a.sizeText+'</span></div></div>';
      grid.appendChild(c);
    });
    body.appendChild(grid);
  }else{
    SNAP.history.forEach(h=>{
      const c=document.createElement('div'); c.className='hist-card';
      c.innerHTML='<div class="hist-thumbs">'+(h.leftThumb?'<img src="'+h.leftThumb+'"/>':'<div></div>')+(h.rightThumb?'<img src="'+h.rightThumb+'"/>':'<div></div>')+'</div><div class="hist-foot"><span>'+h.leftName+' ⇄ '+h.rightName+'</span><span>'+h.timeText+'</span></div>';
      body.appendChild(c);
    });
  }
}

function renderGroupPopover(){
  document.getElementById('grpCounter').textContent=(activeIdx+1)+' / '+SNAP.groups.length;
  document.getElementById('btnPrevGrp').disabled=activeIdx<=0;
  document.getElementById('btnNextGrp').disabled=activeIdx>=SNAP.groups.length-1;
  document.getElementById('groupPopTitle').textContent='对比组导航 ('+SNAP.groups.length+')';
  const list=document.getElementById('groupPopList'); list.innerHTML='';
  SNAP.groups.forEach((g,i)=>{
    const st=ST[(g.review&&g.review.status)||'pending']||ST.pending;
    const row=document.createElement('div'); row.className='group-row'+(i===activeIdx?' active':'');
    row.onclick=()=>{selectGroup(i);groupPop.classList.remove('show');};
    row.innerHTML='<span style="font-family:var(--font-mono);color:var(--text-muted)">'+String(i+1).padStart(2,'0')+'</span>'
      +'<span class="mini-dot" style="background:'+st.color+'"></span>'
      +'<div class="g-thumbs">'+(g.leftThumb?'<img src="'+g.leftThumb+'"/>':'')+(g.rightThumb?'<img src="'+g.rightThumb+'"/>':'')+'</div>'
      +'<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+g.name+'</span>';
    list.appendChild(row);
  });
}

function updateToolbarState(){
  vp.classList.toggle('checkerboard',showChecker);
  document.getElementById('btnChecker').classList.toggle('active',showChecker);
  document.getElementById('btnToggleAnno').classList.toggle('active',showAnno);
  document.getElementById('btnReview').classList.toggle('active',drawerOpen);
}

async function selectGroup(idx){
  if(idx<0||idx>=SNAP.groups.length)return;
  activeIdx=idx; selectedPinId=null; openPopPinId=null; pinPop.classList.remove('show');
  scale=1; panX=0; panY=0;
  const g=SNAP.groups[idx]; splitPct=g.splitPosition??50;
  renderGroupPopover(); renderPinsDom(); renderDrawer();
  [leftImg,rightImg]=await Promise.all([loadImg(g.leftDataUrl),loadImg(g.rightDataUrl)]);
  draw();
}

function stopAllDrag(){
  if(draggingSplit){draggingSplit=false;splitHit.classList.remove('dragging');draw();}
  if(panning){panning=false;vp.classList.remove('panning');}
}
splitHit.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();e.stopPropagation();try{splitHit.setPointerCapture(e.pointerId);}catch(_){}draggingSplit=true;splitHit.classList.add('dragging');};
splitHit.ondblclick=e=>{e.stopPropagation();splitPct=50;draw();};
vp.onpointerdown=e=>{
  if(e.target&&e.target.closest('button,input,textarea,.top-dock-wrap,.bottom-dock-wrap,.review-drawer,.group-pop,.pin-pop,.split-hit,.nav-arrow,.pin-dot'))return;
  openPopPinId=null;pinPop.classList.remove('show');groupPop.classList.remove('show');
  if(e.button===1||e.button===0){e.preventDefault();try{vp.setPointerCapture(e.pointerId);}catch(_){}panning=true;vp.classList.add('panning');panStart={x:e.clientX,y:e.clientY,px:panX,py:panY};}
};
vp.ondragstart=e=>e.preventDefault();
window.addEventListener('pointermove',e=>{
  if(draggingSplit){if((e.buttons&1)===0){stopAllDrag();return;}const r=vp.getBoundingClientRect();splitPct=Math.max(0,Math.min(100,((e.clientX-r.left)/r.width)*100));draw();}
  else if(panning){if((e.buttons&1)===0&&(e.buttons&4)===0){stopAllDrag();return;}panX=panStart.px+(e.clientX-panStart.x);panY=panStart.py+(e.clientY-panStart.y);draw();}
},{passive:true});
window.addEventListener('pointerup',stopAllDrag);
window.addEventListener('pointercancel',stopAllDrag);
window.addEventListener('mouseup',stopAllDrag);
window.addEventListener('blur',stopAllDrag);
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopAllDrag();});
vp.onwheel=e=>{e.preventDefault();const r=vp.getBoundingClientRect(),cx=e.clientX-r.left-vp.clientWidth*0.5,cy=e.clientY-r.top-vp.clientHeight*0.5,old=scale,f=e.deltaY<0?1.15:1/1.15,nxt=Math.max(0.15,Math.min(16,old*f)),rat=nxt/old;if(nxt<=1&&old>1){panX=0;panY=0;}else{panX=cx-(cx-panX)*rat;panY=cy-(cy-panY)*rat;}scale=nxt;draw();};

document.getElementById('btnZoomIn').onclick=()=>{scale=Math.min(16,scale*1.25);draw();};
document.getElementById('btnZoomOut').onclick=()=>{scale=Math.max(0.15,scale*0.8);if(scale<=1){panX=0;panY=0;}draw();};
document.getElementById('btnFit').onclick=()=>{scale=1;panX=0;panY=0;draw();};
document.getElementById('btnSwap').onclick=()=>{
  const g=SNAP.groups[activeIdx]; if(!g||!g.leftDataUrl||!g.rightDataUrl)return;
  const tmp=leftImg; leftImg=rightImg; rightImg=tmp;
  const tmpUrl=g.leftDataUrl; g.leftDataUrl=g.rightDataUrl; g.rightDataUrl=tmpUrl;
  const tmpName=g.leftName; g.leftName=g.rightName; g.rightName=tmpName;
  if(g.review){
    (g.review.pins||[]).forEach(p=>{p.target=p.target==='right'?'left':'right';});
    (g.review.strokes||[]).forEach(s=>{s.target=s.target==='right'?'left':'right';});
  }
  renderPinsDom(); renderDrawer(); draw();
};
document.getElementById('btnReset').onclick=()=>{scale=1;panX=0;panY=0;splitPct=50;draw();};
document.getElementById('btnChecker').onclick=()=>{showChecker=!showChecker;updateToolbarState();};
document.getElementById('btnTheme').onclick=()=>{curTheme=curTheme==='dark'?'light':'dark';document.documentElement.setAttribute('data-theme',curTheme);};
document.getElementById('btnToggleAnno').onclick=()=>{showAnno=!showAnno;updateToolbarState();draw();};
document.getElementById('btnReview').onclick=()=>{drawerOpen=!drawerOpen;updateToolbarState();renderDrawer();requestAnimationFrame(draw);};
document.getElementById('btnCloseDrawer').onclick=()=>{drawerOpen=false;updateToolbarState();renderDrawer();requestAnimationFrame(draw);};
btnDrawerEdgeClose.onclick=()=>{drawerOpen=false;updateToolbarState();renderDrawer();requestAnimationFrame(draw);};
btnToggleTopDock.onclick=()=>{topDockOpen=!topDockOpen;syncEdgeHandles();};
btnToggleBottomDock.onclick=()=>{bottomDockOpen=!bottomDockOpen;syncEdgeHandles();};
document.getElementById('pinPopClose').onclick=()=>{openPopPinId=null;pinPop.classList.remove('show');};
document.getElementById('btnGroupPop').onclick=e=>{e.stopPropagation();groupPop.classList.toggle('show');};
document.getElementById('btnPrevGrp').onclick=()=>selectGroup(activeIdx-1);
document.getElementById('btnNextGrp').onclick=()=>selectGroup(activeIdx+1);
btnCollapse.onclick=()=>{dockCollapsed=true;applyDockStyle();};
btnReopen.onclick=()=>{dockCollapsed=false;applyDockStyle();};
document.getElementById('tabAssets').onclick=()=>{dockTab='assets';renderDock();};
document.getElementById('tabHistory').onclick=()=>{dockTab='history';renderDock();};
document.getElementById('dockSearch').oninput=e=>{searchQuery=e.target.value;renderDock();};
window.onkeydown=e=>{if(e.target.tagName==='INPUT')return;if(e.key.toLowerCase()==='h'){showAnno=!showAnno;updateToolbarState();draw();}else if(e.key==='PageUp'){selectGroup(activeIdx-1);}else if(e.key==='PageDown'){selectGroup(activeIdx+1);}};
window.onresize=draw;

syncEdgeHandles(); updateToolbarState(); applyDockStyle(); renderDock();
if(SNAP.groups.length>0) selectGroup(activeIdx);
</script>
</body>
</html>`;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  await fs.promises.writeFile(outputPath, html, 'utf-8');
  return { filePath: outputPath, groupCount: embeddedGroups.length };
}
