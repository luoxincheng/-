import { useEffect, useRef, useState } from 'react';
import { buildImageUrl, normalizeKey } from '../utils';

export interface GpuImageResource {
  bitmap: ImageBitmap | null;
  naturalWidth: number;
  naturalHeight: number;
  quality: 'none' | 'proxy' | 'full';
  isLoading: boolean;
  error: boolean;
}

interface CachedGpuEntry {
  key: string;
  bitmap: ImageBitmap;
  naturalWidth: number;
  naturalHeight: number;
  quality: 'proxy' | 'full';
  pinned: number;
}

// 严格限容 GPU 纹理 LRU 缓存池（覆盖当前组 2 张 + 相邻前后组各 2 张 = 6 张），
// 实现 12 组 4K/8K 超大图翻页“0 毫秒瞬切”的同时将显存占用稳控在极低水位。
const MAX_CACHED_BITMAPS = 6;
const gpuBitmapCache = new Map<string, CachedGpuEntry>();
const prefetchInflight = new Map<string, Promise<CachedGpuEntry | null>>();

function makeCacheKey(filePath: string, version: number): string {
  return `${normalizeKey(filePath)}|${version}`;
}

function safeCloseBitmapNextFrame(bmp: ImageBitmap) {
  requestAnimationFrame(() => {
    try {
      bmp.close();
    } catch {
      // ignore
    }
  });
}

function touchCacheEntry(entry: CachedGpuEntry) {
  gpuBitmapCache.delete(entry.key);
  gpuBitmapCache.set(entry.key, entry);
}

function evictOverflowCache() {
  if (gpuBitmapCache.size <= MAX_CACHED_BITMAPS) return;
  for (const [key, entry] of gpuBitmapCache.entries()) {
    if (gpuBitmapCache.size <= MAX_CACHED_BITMAPS) break;
    if (entry.pinned > 0) continue;
    gpuBitmapCache.delete(key);
    safeCloseBitmapNextFrame(entry.bitmap);
  }
}

function putCacheEntry(
  key: string,
  bitmap: ImageBitmap,
  naturalWidth: number,
  naturalHeight: number,
  quality: 'proxy' | 'full',
  initialPin = 0
): CachedGpuEntry {
  const existing = gpuBitmapCache.get(key);
  if (existing) {
    const oldBmp = existing.bitmap;
    existing.bitmap = bitmap;
    existing.naturalWidth = naturalWidth || bitmap.width;
    existing.naturalHeight = naturalHeight || bitmap.height;
    existing.quality = quality;
    existing.pinned += initialPin;
    touchCacheEntry(existing);
    if (oldBmp !== bitmap) {
      safeCloseBitmapNextFrame(oldBmp);
    }
    return existing;
  }

  const entry: CachedGpuEntry = {
    key,
    bitmap,
    naturalWidth: naturalWidth || bitmap.width,
    naturalHeight: naturalHeight || bitmap.height,
    quality,
    pinned: initialPin,
  };
  gpuBitmapCache.set(key, entry);
  evictOverflowCache();
  return entry;
}

/**
 * 后台轻量预热相邻对比组的 GPU 代理纹理，让 12 组翻页实现零延迟瞬切
 */
export function prefetchGpuBitmaps(
  targets: { path: string; version: number }[]
): void {
  const uniqueTargets: { path: string; version: number; key: string }[] = [];
  const seen = new Set<string>();
  for (const t of targets) {
    if (!t.path) continue;
    const key = makeCacheKey(t.path, t.version);
    if (seen.has(key)) continue;
    seen.add(key);
    const cached = gpuBitmapCache.get(key);
    if (cached) {
      touchCacheEntry(cached);
      continue;
    }
    if (prefetchInflight.has(key)) continue;
    uniqueTargets.push({ ...t, key });
  }

  // 最多并发预热 4 张（前一组 2 张 + 后一组 2 张）
  for (const target of uniqueTargets.slice(0, 4)) {
    const proxyUrl = buildImageUrl(target.path, target.version, 'proxy', 2560);
    if (!proxyUrl) continue;

    const promise = Promise.all([
      fetch(proxyUrl)
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.blob();
        })
        .then((blob) => createImageBitmap(blob)),
      window.api.getImageDimensions(target.path).catch(() => null),
    ])
      .then(([bmp, dims]) => {
        // 若期间已被主视口直接加载，释放多余纹理避免泄漏
        const existing = gpuBitmapCache.get(target.key);
        if (existing) {
          safeCloseBitmapNextFrame(bmp);
          return existing;
        }
        const natW = dims?.width || bmp.width;
        const natH = dims?.height || bmp.height;
        const alreadyFull = bmp.width >= natW && bmp.height >= natH;
        return putCacheEntry(
          target.key,
          bmp,
          natW,
          natH,
          alreadyFull ? 'full' : 'proxy',
          0
        );
      })
      .catch(() => null)
      .finally(() => {
        prefetchInflight.delete(target.key);
      });

    prefetchInflight.set(target.key, promise);
  }
}

/**
 * 性能优先的 GPU ImageBitmap 双级渐进加载 + 相邻组 LRU 预热管线：
 * 1. 命中预热缓存时同步 0 毫秒上屏，彻底消除多组翻页延迟；
 * 2. 后台线程通过 createImageBitmap 解码，零主线程阻塞；
 * 3. 超大图先以 2560px 代理图瞬间呈现，空闲或放大时无缝升级为全分辨率无损纹理；
 * 4. 引用计数 + 下一帧显存回收，零闪烁零显存泄漏。
 */
export function useGpuImageBitmap(
  filePath: string | null,
  version: number,
  needFullRes: boolean
): GpuImageResource {
  const initialHit = filePath
    ? gpuBitmapCache.get(makeCacheKey(filePath, version)) || null
    : null;

  const [state, setState] = useState<GpuImageResource>(() =>
    initialHit
      ? {
          bitmap: initialHit.bitmap,
          naturalWidth: initialHit.naturalWidth,
          naturalHeight: initialHit.naturalHeight,
          quality: initialHit.quality,
          isLoading: false,
          error: false,
        }
      : {
          bitmap: null,
          naturalWidth: 0,
          naturalHeight: 0,
          quality: 'none',
          isLoading: false,
          error: false,
        }
  );

  const pinnedKeyRef = useRef<string | null>(null);
  const lastPathRef = useRef<string | null>(null);

  const releasePin = () => {
    const prevKey = pinnedKeyRef.current;
    if (!prevKey) return;
    pinnedKeyRef.current = null;
    const prevEntry = gpuBitmapCache.get(prevKey);
    if (prevEntry) {
      prevEntry.pinned = Math.max(0, prevEntry.pinned - 1);
      evictOverflowCache();
    }
  };

  const commitEntry = (entry: CachedGpuEntry) => {
    if (pinnedKeyRef.current !== entry.key) {
      releasePin();
      entry.pinned += 1;
      pinnedKeyRef.current = entry.key;
    }
    touchCacheEntry(entry);
    evictOverflowCache();
    setState({
      bitmap: entry.bitmap,
      naturalWidth: entry.naturalWidth,
      naturalHeight: entry.naturalHeight,
      quality: entry.quality,
      isLoading: false,
      error: false,
    });
  };

  // 组件卸载时释放引用计数
  useEffect(() => {
    return () => {
      releasePin();
    };
  }, []);

  // 阶段 1：优先命中预热缓存 0ms 瞬切，未命中则加载代理图
  useEffect(() => {
    if (!filePath) {
      lastPathRef.current = null;
      releasePin();
      setState({
        bitmap: null,
        naturalWidth: 0,
        naturalHeight: 0,
        quality: 'none',
        isLoading: false,
        error: false,
      });
      return;
    }

    const cacheKey = makeCacheKey(filePath, version);
    const isHotReload = lastPathRef.current === filePath;
    lastPathRef.current = filePath;

    const cached = gpuBitmapCache.get(cacheKey);
    if (cached) {
      commitEntry(cached);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    // 若后台正在预热同一张图，直接复用其 Promise
    const inflight = prefetchInflight.get(cacheKey);
    if (inflight) {
      setState((prev) => ({ ...prev, isLoading: true, error: false }));
      inflight.then((entry) => {
        if (cancelled) return;
        if (entry) {
          commitEntry(entry);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    setState((prev) => ({
      ...prev,
      isLoading: true,
      error: false,
    }));

    const proxyUrl = buildImageUrl(filePath, version, 'proxy', 2560)!;

    Promise.all([
      fetch(proxyUrl, { signal: controller.signal })
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.blob();
        })
        .then((blob) => createImageBitmap(blob)),
      window.api.getImageDimensions(filePath).catch(() => null),
    ])
      .then(([bmp, dims]) => {
        if (cancelled) {
          bmp.close();
          return;
        }
        const natW = dims?.width || bmp.width;
        const natH = dims?.height || bmp.height;
        const alreadyFull = bmp.width >= natW && bmp.height >= natH;
        const entry = putCacheEntry(
          cacheKey,
          bmp,
          natW,
          natH,
          alreadyFull ? 'full' : 'proxy',
          0
        );
        commitEntry(entry);
      })
      .catch((err) => {
        if (cancelled || err?.name === 'AbortError') return;
        setState((prev) => ({
          ...prev,
          isLoading: false,
          error: !isHotReload,
        }));
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [filePath, version]);

  // 阶段 2：当代理图就绪且原图分辨率更高时，按需（放大查看或空闲后）无缝升级为全分辨率无损纹理
  useEffect(() => {
    if (!filePath) return;
    if (state.quality !== 'proxy') return;
    const cacheKey = makeCacheKey(filePath, version);
    const cached = gpuBitmapCache.get(cacheKey);
    if (cached && cached.quality === 'full') {
      commitEntry(cached);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    const delayMs = needFullRes ? 30 : 280;

    const timer = window.setTimeout(() => {
      const fullUrl = buildImageUrl(filePath, version, 'full', 0)!;
      fetch(fullUrl, { signal: controller.signal })
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.blob();
        })
        .then((blob) => createImageBitmap(blob))
        .then((fullBmp) => {
          if (cancelled) {
            fullBmp.close();
            return;
          }
          const entry = putCacheEntry(
            cacheKey,
            fullBmp,
            state.naturalWidth || fullBmp.width,
            state.naturalHeight || fullBmp.height,
            'full',
            0
          );
          commitEntry(entry);
        })
        .catch(() => {
          // 保持流畅的代理图显示，不打断用户
        });
    }, delayMs);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [filePath, version, state.quality, state.naturalWidth, state.naturalHeight, needFullRes]);

  return state;
}
