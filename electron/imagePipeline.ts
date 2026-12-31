import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import sharp, { Sharp } from 'sharp';
import { readPsd } from 'ag-psd';

// 禁用 sharp 默认磁盘文件锁，避免在 Windows 上阻塞外部 Photoshop/Blender 覆盖保存原图（热更新关键！）
sharp.cache({ files: 0, memory: 128, items: 200 });
sharp.concurrency(Math.min(4, Math.max(2, require('os').cpus().length - 1)));

export const SUPPORTED_IMAGE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.bmp',
  '.gif',
  '.avif',
  '.svg',
  '.ico',
  '.tif',
  '.tiff',
  '.psd',
  '.hdr',
]);

// 浏览器原生直接支持的轻量格式
const BROWSER_NATIVE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.bmp',
  '.gif',
  '.avif',
  '.svg',
  '.ico',
]);

interface CacheEntry {
  buffer: Buffer;
  contentType: string;
}

class LRUCache<V> {
  private map = new Map<string, V>();
  constructor(private readonly maxEntries: number) {}

  get(key: string): V | undefined {
    const val = this.map.get(key);
    if (val !== undefined) {
      this.map.delete(key);
      this.map.set(key, val);
    }
    return val;
  }

  set(key: string, value: V) {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(key, value);
  }

  clear() {
    this.map.clear();
  }
}

// 简单并发限流器，保护海量缩略图并发生成时不卡顿主进程
class ConcurrencyLimiter {
  private active = 0;
  private queue: (() => void)[] = [];
  constructor(private readonly maxConcurrent: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

const thumbMemoryCache = new LRUCache<CacheEntry>(450);
const proxyMemoryCache = new LRUCache<CacheEntry>(24);
const inflightMap = new Map<string, Promise<CacheEntry>>();
const thumbLimiter = new ConcurrencyLimiter(4);
const proxyLimiter = new ConcurrencyLimiter(2);

let diskCacheDir: string | null = null;

const MAX_DISK_CACHE_BYTES = 500 * 1024 * 1024; // 500 MB 上限

export function initImagePipeline(userDataDir: string) {
  diskCacheDir = path.join(userDataDir, 'thumb-cache-v2');
  try {
    fs.mkdirSync(diskCacheDir, { recursive: true });
    // 启动后延迟在后台异步巡检并按 LRU 淘汰超出 500MB 的旧缓存，不阻塞启动速度
    setTimeout(() => {
      pruneDiskCacheAsync(MAX_DISK_CACHE_BYTES).catch(() => {});
    }, 3500);
  } catch {
    diskCacheDir = null;
  }
}

export async function pruneDiskCacheAsync(
  maxBytes = MAX_DISK_CACHE_BYTES
): Promise<{ removedFiles: number; freedBytes: number }> {
  if (!diskCacheDir || !fs.existsSync(diskCacheDir)) {
    return { removedFiles: 0, freedBytes: 0 };
  }
  const names = await fs.promises.readdir(diskCacheDir);
  const files: { fullPath: string; size: number; atimeMs: number }[] = [];
  let totalBytes = 0;

  for (const name of names) {
    const fullPath = path.join(diskCacheDir, name);
    try {
      const st = await fs.promises.stat(fullPath);
      if (st.isFile()) {
        totalBytes += st.size;
        files.push({
          fullPath,
          size: st.size,
          atimeMs: Math.max(st.atimeMs || 0, st.mtimeMs || 0),
        });
      }
    } catch {
      // ignore
    }
  }

  if (totalBytes <= maxBytes) {
    return { removedFiles: 0, freedBytes: 0 };
  }

  // 按最久未访问升序淘汰至 80% 水位，避免频繁触发
  files.sort((a, b) => a.atimeMs - b.atimeMs);
  const targetBytes = Math.floor(maxBytes * 0.8);
  let removedFiles = 0;
  let freedBytes = 0;

  for (const item of files) {
    if (totalBytes - freedBytes <= targetBytes) break;
    try {
      await fs.promises.unlink(item.fullPath);
      removedFiles++;
      freedBytes += item.size;
    } catch {
      // ignore
    }
  }

  return { removedFiles, freedBytes };
}

export async function clearAllThumbnailCache(): Promise<{
  removedFiles: number;
  freedBytes: number;
}> {
  thumbMemoryCache.clear();
  proxyMemoryCache.clear();
  if (!diskCacheDir || !fs.existsSync(diskCacheDir)) {
    return { removedFiles: 0, freedBytes: 0 };
  }
  const names = await fs.promises.readdir(diskCacheDir);
  let removedFiles = 0;
  let freedBytes = 0;
  for (const name of names) {
    const fullPath = path.join(diskCacheDir, name);
    try {
      const st = await fs.promises.stat(fullPath);
      if (st.isFile()) {
        await fs.promises.unlink(fullPath);
        removedFiles++;
        freedBytes += st.size;
      }
    } catch {
      // ignore
    }
  }
  return { removedFiles, freedBytes };
}

export function isSupportedImageFile(filePath: string): boolean {
  return SUPPORTED_IMAGE_EXTS.has(path.extname(filePath).toLowerCase());
}

export function getMimeType(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.bmp':
      return 'image/bmp';
    case '.avif':
      return 'image/avif';
    case '.svg':
      return 'image/svg+xml';
    case '.ico':
      return 'image/x-icon';
    default:
      return 'application/octet-stream';
  }
}

// ---------- Radiance .hdr (RGBE) 纯 TS 高速解码器 ----------
function decodeHdrToRgba(buffer: Buffer): {
  data: Buffer;
  width: number;
  height: number;
} {
  let offset = 0;
  const len = buffer.length;

  const readLine = (): string => {
    const start = offset;
    while (offset < len && buffer[offset] !== 0x0a) offset++;
    const line = buffer.subarray(start, offset).toString('ascii').replace(/\r$/, '');
    if (offset < len) offset++;
    return line;
  };

  let line = readLine();
  if (!line.startsWith('#?RADIANCE') && !line.startsWith('#?RGBE')) {
    throw new Error('无效的 Radiance HDR 文件头');
  }

  while (offset < len) {
    line = readLine();
    if (line.length === 0) break;
  }

  const dimLine = readLine();
  const match = dimLine.match(/-Y\s+(\d+)\s+\+X\s+(\d+)/);
  if (!match) {
    throw new Error(`不支持的 HDR 尺寸头: ${dimLine}`);
  }
  const height = parseInt(match[1], 10);
  const width = parseInt(match[2], 10);

  const rgba = Buffer.allocUnsafe(width * height * 4);
  const scanline = Buffer.allocUnsafe(width * 4);

  for (let y = 0; y < height; y++) {
    if (offset + 4 > len) break;
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const b2 = buffer[offset + 2];
    const b3 = buffer[offset + 3];

    if (b0 === 2 && b1 === 2 && (b2 & 0x80) === 0 && ((b2 << 8) | b3) === width) {
      // 新版 RLE 编码扫描线
      offset += 4;
      for (let ch = 0; ch < 4; ch++) {
        let x = 0;
        while (x < width && offset < len) {
          const code = buffer[offset++];
          if (code > 128) {
            const count = code - 128;
            const val = buffer[offset++];
            for (let i = 0; i < count && x < width; i++) {
              scanline[x * 4 + ch] = val;
              x++;
            }
          } else {
            const count = code;
            for (let i = 0; i < count && x < width; i++) {
              scanline[x * 4 + ch] = buffer[offset++];
              x++;
            }
          }
        }
      }
    } else {
      // 未压缩扫描线
      for (let x = 0; x < width * 4; x++) {
        scanline[x] = offset < len ? buffer[offset++] : 0;
      }
    }

    // RGBE -> 线性浮点 -> Reinhard 色调映射 + Gamma 2.2
    const rowOut = y * width * 4;
    for (let x = 0; x < width; x++) {
      const si = x * 4;
      const e = scanline[si + 3];
      const di = rowOut + si;
      if (e === 0) {
        rgba[di] = 0;
        rgba[di + 1] = 0;
        rgba[di + 2] = 0;
        rgba[di + 3] = 255;
      } else {
        const scale = Math.pow(2, e - 128) / 255;
        const r = scanline[si] * scale;
        const g = scanline[si + 1] * scale;
        const b = scanline[si + 2] * scale;
        const tmR = r / (1 + r);
        const tmG = g / (1 + g);
        const tmB = b / (1 + b);
        rgba[di] = Math.min(255, Math.max(0, Math.round(Math.pow(tmR, 1 / 2.2) * 255)));
        rgba[di + 1] = Math.min(255, Math.max(0, Math.round(Math.pow(tmG, 1 / 2.2) * 255)));
        rgba[di + 2] = Math.min(255, Math.max(0, Math.round(Math.pow(tmB, 1 / 2.2) * 255)));
        rgba[di + 3] = 255;
      }
    }
  }

  return { data: rgba, width, height };
}

// ---------- PSD 合成像素提取 ----------
function decodePsdToRgba(buffer: Buffer): {
  data: Buffer;
  width: number;
  height: number;
} {
  const psd = readPsd(buffer, {
    skipLayerImageData: true,
    skipThumbnail: true,
    useImageData: true,
  });
  if (!psd.imageData || !psd.imageData.data) {
    throw new Error('该 PSD 文件未包含兼容合成图像（请在 PS 中开启“最大兼容性”）');
  }
  const { width, height, data } = psd.imageData;
  return {
    data: Buffer.from(data.buffer, data.byteOffset, data.byteLength),
    width,
    height,
  };
}

// 统一创建 sharp 实例（自动透明兼容常规格式 + TIFF + PSD + HDR）
export async function createSharpSource(filePath: string): Promise<Sharp> {
  const ext = path.extname(filePath).toLowerCase();
  const rawBuf = await fs.promises.readFile(filePath);

  if (ext === '.psd') {
    const decoded = decodePsdToRgba(rawBuf);
    return sharp(decoded.data, {
      raw: { width: decoded.width, height: decoded.height, channels: 4 },
    });
  }

  if (ext === '.hdr') {
    const decoded = decodeHdrToRgba(rawBuf);
    return sharp(decoded.data, {
      raw: { width: decoded.width, height: decoded.height, channels: 4 },
    });
  }

  return sharp(rawBuf, { failOn: 'none', limitInputPixels: false });
}

function makeHashKey(parts: string[]): string {
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex');
}

// ---------- 获取极速缓存缩略图（供资产栏与历史记录使用） ----------
export async function getThumbnailBuffer(
  filePath: string,
  targetSize = 320
): Promise<CacheEntry> {
  const normalized = path.resolve(filePath);
  const stat = await fs.promises.stat(normalized);
  const ext = path.extname(normalized).toLowerCase();

  // SVG/ICO 极小文件直接原样输出
  if (ext === '.svg' || ext === '.ico') {
    const buf = await fs.promises.readFile(normalized);
    return { buffer: buf, contentType: getMimeType(ext) };
  }

  const key = makeHashKey(['thumb', normalized.toLowerCase(), String(stat.mtimeMs), String(stat.size), String(targetSize)]);

  const memHit = thumbMemoryCache.get(key);
  if (memHit) return memHit;

  const diskFile = diskCacheDir ? path.join(diskCacheDir, `${key}.webp`) : null;
  if (diskFile && fs.existsSync(diskFile)) {
    try {
      const buf = await fs.promises.readFile(diskFile);
      const entry = { buffer: buf, contentType: 'image/webp' };
      thumbMemoryCache.set(key, entry);
      return entry;
    } catch {
      // 忽略损坏缓存重新生成
    }
  }

  const existingPromise = inflightMap.get(key);
  if (existingPromise) return existingPromise;

  const task = thumbLimiter
    .run(async () => {
      const instance = await createSharpSource(normalized);
      const buf = await instance
        .rotate()
        .resize(targetSize, targetSize, {
          fit: 'inside',
          withoutEnlargement: true,
          fastShrinkOnLoad: true,
        })
        .webp({ quality: 80, effort: 2 })
        .toBuffer();

      const entry: CacheEntry = { buffer: buf, contentType: 'image/webp' };
      thumbMemoryCache.set(key, entry);

      if (diskFile) {
        fs.promises.writeFile(diskFile, buf).catch(() => {});
      }
      return entry;
    })
    .finally(() => {
      inflightMap.delete(key);
    });

  inflightMap.set(key, task);
  return task;
}

// ---------- 获取比对画布图像（支持智能大图代理加速 + 专业格式无损解码） ----------
export async function getViewportImageBuffer(
  filePath: string,
  mode: 'proxy' | 'full',
  maxEdge = 2560
): Promise<CacheEntry & { naturalWidth?: number; naturalHeight?: number }> {
  const normalized = path.resolve(filePath);
  const stat = await fs.promises.stat(normalized);
  const ext = path.extname(normalized).toLowerCase();

  // 浏览器原生格式且在 full 模式，或小体积常规图片：直接读文件流（零 CPU 编解码开销）
  if (BROWSER_NATIVE_EXTS.has(ext)) {
    if (mode === 'full' || ext === '.svg' || ext === '.gif' || ext === '.ico' || stat.size < 2.5 * 1024 * 1024) {
      const buf = await fs.promises.readFile(normalized);
      return { buffer: buf, contentType: getMimeType(ext) };
    }
  }

  const key = makeHashKey([
    'view',
    mode,
    String(maxEdge),
    normalized.toLowerCase(),
    String(stat.mtimeMs),
    String(stat.size),
  ]);

  const memHit = proxyMemoryCache.get(key);
  if (memHit) return memHit;

  const existingPromise = inflightMap.get(key);
  if (existingPromise) return existingPromise;

  const task = proxyLimiter
    .run(async () => {
      const instance = await createSharpSource(normalized);
      const meta = await instance.metadata();
      const origW = meta.width || 0;
      const origH = meta.height || 0;

      // 如果是 proxy 模式且原图本来就小于 maxEdge，且是原生格式，直接返回原图
      if (
        mode === 'proxy' &&
        BROWSER_NATIVE_EXTS.has(ext) &&
        origW > 0 &&
        origH > 0 &&
        Math.max(origW, origH) <= maxEdge
      ) {
        const raw = await fs.promises.readFile(normalized);
        const entry = { buffer: raw, contentType: getMimeType(ext) };
        proxyMemoryCache.set(key, entry);
        return entry;
      }

      let pipeline = instance.rotate();
      if (mode === 'proxy' && maxEdge > 0) {
        pipeline = pipeline.resize(maxEdge, maxEdge, {
          fit: 'inside',
          withoutEnlargement: true,
          fastShrinkOnLoad: true,
        });
      }

      // proxy 模式用高画质 WebP（体积小、解码比大 PNG 快 4~6 倍），full 模式用无损 PNG 保证逐像素精确比对
      const buf =
        mode === 'proxy'
          ? await pipeline.webp({ quality: 92, effort: 2 }).toBuffer()
          : await pipeline.png({ compressionLevel: 1 }).toBuffer();

      const entry: CacheEntry = {
        buffer: buf,
        contentType: mode === 'proxy' ? 'image/webp' : 'image/png',
      };
      proxyMemoryCache.set(key, entry);
      return entry;
    })
    .finally(() => {
      inflightMap.delete(key);
    });

  inflightMap.set(key, task);
  return task;
}

// 快速读取原图真实像素分辨率（用于 HUD 精准显示 4K/8K 真实尺寸，即使画布当前在代理图阶段）
export async function getImageDimensions(
  filePath: string
): Promise<{ width: number; height: number } | null> {
  try {
    const normalized = path.resolve(filePath);
    const ext = path.extname(normalized).toLowerCase();
    if (ext === '.psd') {
      const buf = await fs.promises.readFile(normalized);
      const psd = readPsd(buf, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
      return { width: psd.width || 0, height: psd.height || 0 };
    }
    if (ext === '.hdr') {
      const fd = await fs.promises.open(normalized, 'r');
      const head = Buffer.alloc(1024);
      await fd.read(head, 0, 1024, 0);
      await fd.close();
      const text = head.toString('ascii');
      const m = text.match(/-Y\s+(\d+)\s+\+X\s+(\d+)/);
      if (m) return { width: parseInt(m[2], 10), height: parseInt(m[1], 10) };
      return null;
    }
    const buf = await fs.promises.readFile(normalized);
    const meta = await sharp(buf, { failOn: 'none', limitInputPixels: false }).metadata();
    if (meta.width && meta.height) {
      return { width: meta.width, height: meta.height };
    }
    return null;
  } catch {
    return null;
  }
}
