import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { createSharpSource } from './imagePipeline';

export interface ExportSplitGroupItem {
  index: number;
  name: string;
  leftImage: string | null;
  rightImage: string | null;
  splitPosition: number;
}

export interface BatchExportSplitOptions {
  projectName: string;
  groups: ExportSplitGroupItem[];
  splitMode: 'current' | 'half';
  drawDividerLine: boolean;
}

function sanitizeFileName(raw: string): string {
  return (raw || 'group')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
}

/**
 * 将单个对比组渲染为全分辨率无损 PNG 拼接图（支持 PNG/JPG/WebP/PSD/HDR/TIFF 全格式）
 */
async function renderSplitPairToPng(
  leftPath: string | null,
  rightPath: string | null,
  splitPct: number,
  drawDividerLine: boolean
): Promise<Buffer> {
  const hasLeft = Boolean(leftPath && fs.existsSync(leftPath));
  const hasRight = Boolean(rightPath && fs.existsSync(rightPath));
  if (!hasLeft && !hasRight) {
    throw new Error('该组未包含有效图片文件');
  }

  let leftW = 0;
  let leftH = 0;
  let rightW = 0;
  let rightH = 0;

  let leftSharp = hasLeft ? (await createSharpSource(leftPath!)).rotate() : null;
  let rightSharp = hasRight ? (await createSharpSource(rightPath!)).rotate() : null;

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

  // 统一输出画布尺寸（取两图最大边界，避免任何裁切损失；上限 4096 保护导出速度与内存）
  let outW = Math.max(leftW, rightW, 1);
  let outH = Math.max(leftH, rightH, 1);
  const maxDim = Math.max(outW, outH);
  if (maxDim > 4096) {
    const ratio = 4096 / maxDim;
    outW = Math.max(1, Math.round(outW * ratio));
    outH = Math.max(1, Math.round(outH * ratio));
  }

  const normalizedBg = { r: 15, g: 17, b: 22, alpha: 1 };

  const normalizeLayer = async (src: sharp.Sharp): Promise<Buffer> => {
    return src
      .resize(outW, outH, {
        fit: 'contain',
        background: normalizedBg,
      })
      .ensureAlpha()
      .png({ compressionLevel: 3 })
      .toBuffer();
  };

  if (leftSharp && !rightSharp) {
    return normalizeLayer(leftSharp);
  }
  if (!leftSharp && rightSharp) {
    return normalizeLayer(rightSharp);
  }

  const [leftNormBuf, rightNormBuf] = await Promise.all([
    normalizeLayer(leftSharp!),
    normalizeLayer(rightSharp!),
  ]);

  const clampedPct = Math.max(0, Math.min(100, splitPct));
  const splitX = Math.max(0, Math.min(outW, Math.round((clampedPct / 100) * outW)));

  const composites: sharp.OverlayOptions[] = [];

  if (splitX > 0) {
    const leftCrop = await sharp(leftNormBuf)
      .extract({ left: 0, top: 0, width: splitX, height: outH })
      .toBuffer();
    composites.push({ input: leftCrop, left: 0, top: 0 });
  }

  if (outW - splitX > 0) {
    const rightCrop = await sharp(rightNormBuf)
      .extract({ left: splitX, top: 0, width: outW - splitX, height: outH })
      .toBuffer();
    composites.push({ input: rightCrop, left: splitX, top: 0 });
  }

  if (drawDividerLine && splitX > 0 && splitX < outW) {
    const lineW = Math.max(1, Math.round(outW / 960));
    const lineX = Math.max(0, Math.min(outW - lineW, splitX - Math.floor(lineW / 2)));
    const dividerSvg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${lineW}" height="${outH}"><rect x="0" y="0" width="${lineW}" height="${outH}" fill="rgba(255,255,255,0.72)"/></svg>`
    );
    composites.push({ input: dividerSvg, left: lineX, top: 0 });
  }

  return sharp({
    create: {
      width: outW,
      height: outH,
      channels: 4,
      background: normalizedBg,
    },
  })
    .composite(composites)
    .png({ compressionLevel: 6 })
    .toBuffer();
}

/**
 * 批量导出最多 12 组对比拼接 PNG 图片到指定文件夹
 */
export async function exportBatchSplitImagesToDir(
  outputDir: string,
  options: BatchExportSplitOptions
): Promise<{ exportedCount: number; outputDir: string }> {
  fs.mkdirSync(outputDir, { recursive: true });
  let exportedCount = 0;

  for (const g of options.groups.slice(0, 12)) {
    const hasLeft = Boolean(g.leftImage && fs.existsSync(g.leftImage));
    const hasRight = Boolean(g.rightImage && fs.existsSync(g.rightImage));
    if (!hasLeft && !hasRight) continue;

    const pct = options.splitMode === 'half' ? 50 : g.splitPosition;
    const pngBuf = await renderSplitPairToPng(
      hasLeft ? g.leftImage : null,
      hasRight ? g.rightImage : null,
      pct,
      options.drawDividerLine
    );

    const numPrefix = String(g.index + 1).padStart(2, '0');
    const safeLabel = sanitizeFileName(g.name || `第${g.index + 1}组`);
    const fileName = `${numPrefix}_${safeLabel}.png`;
    const fullPath = path.join(outputDir, fileName);
    await fs.promises.writeFile(fullPath, pngBuf);
    exportedCount++;
  }

  return { exportedCount, outputDir };
}
