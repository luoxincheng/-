import { useEffect, useRef, useState } from 'react';

interface PreloadedImageState {
  displaySrc: string | null;
  naturalWidth: number;
  naturalHeight: number;
  isUpdating: boolean;
  error: boolean;
}

/**
 * 双缓冲图像预加载 Hook：
 * 当图片路径不变、仅版本号递增（热更新）时，先在后台完整解码新图片，
 * 解码成功后原子替换 displaySrc，彻底杜绝热更新时的白屏或黑屏闪烁。
 */
export function usePreloadedImage(
  filePath: string | null,
  src: string | null
): PreloadedImageState {
  const [state, setState] = useState<PreloadedImageState>({
    displaySrc: src,
    naturalWidth: 0,
    naturalHeight: 0,
    isUpdating: false,
    error: false,
  });

  const lastPathRef = useRef<string | null>(filePath);

  useEffect(() => {
    if (!src || !filePath) {
      lastPathRef.current = null;
      setState({
        displaySrc: null,
        naturalWidth: 0,
        naturalHeight: 0,
        isUpdating: false,
        error: false,
      });
      return;
    }

    const isSameFileHotReload = lastPathRef.current === filePath;
    lastPathRef.current = filePath;

    let cancelled = false;
    setState((prev) => ({
      ...prev,
      isUpdating: true,
      error: false,
      ...(isSameFileHotReload ? {} : { displaySrc: prev.displaySrc }),
    }));

    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (cancelled) return;
      const commit = () => {
        if (cancelled) return;
        setState({
          displaySrc: src,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          isUpdating: false,
          error: false,
        });
      };
      if (typeof img.decode === 'function') {
        img.decode().then(commit).catch(commit);
      } else {
        commit();
      }
    };
    img.onerror = () => {
      if (cancelled) return;
      setState((prev) => ({
        ...prev,
        isUpdating: false,
        error: !isSameFileHotReload,
      }));
    };
    img.src = src;

    return () => {
      cancelled = true;
    };
  }, [filePath, src]);

  return state;
}
