import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Film,
  FolderOpen,
  Grid,
  GripVertical,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Maximize2,
  Pencil,
  Plus,
  RotateCcw,
  SplitSquareHorizontal,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { CompareGroup, RecentProject } from '../types';
import {
  buildThumbUrl,
  formatDateTime,
  INTERNAL_DRAG_MIME,
  normalizeKey,
} from '../utils';
import {
  prefetchGpuBitmaps,
  useGpuImageBitmap,
} from '../hooks/useGpuImageBitmap';

interface CompareViewportProps {
  leftImage: string | null;
  rightImage: string | null;
  fileVersions: Record<string, number>;
  recentHotReloadSide: 'left' | 'right' | 'both' | null;
  splitPosition: number;
  onSplitPositionChange: (pos: number) => void;
  compareGroups: CompareGroup[];
  activeGroupIndex: number;
  totalGroups: number;
  maxGroups: number;
  canGoPrevGroup: boolean;
  canGoNextGroup: boolean;
  onPrevGroup: () => void;
  onNextGroup: () => void;
  onSelectGroup: (index: number) => void;
  onAddGroup: () => void;
  onDeleteGroup: (index: number) => void;
  onRenameGroup: (index: number, name: string) => void;
  onReorderGroup: (fromIndex: number, toIndex: number) => void;
  onOpenExportModal: (tab: 'images' | 'video') => void;
  showCheckerboard: boolean;
  onToggleCheckerboard: () => void;
  onSwapImages: () => void;
  onAssignSlot: (side: 'left' | 'right', filePath: string) => void;
  onDropExternalFiles: (paths: string[], targetSide?: 'left' | 'right') => void;
  onOpenImagesDialog: () => void;
  onOpenDirectoryDialog: () => void;
  recentProjects: RecentProject[];
  onOpenRecentProject: (filePath: string) => void;
  isAssetDraggingGlobal: boolean;
}

/**
 * 极致性能 GPU Canvas 比对视口：
 * - 所有拖动中线、光标锚点滚轮缩放、画布平移全部在 requestAnimationFrame + Canvas2D GPU 通道中直出
 * - 拖动/缩放期间零 React setState，零 DOM 重排，4K/8K/12K 大图亦可满帧丝滑比对
 */
export const CompareViewport: React.FC<CompareViewportProps> = ({
  leftImage,
  rightImage,
  fileVersions,
  recentHotReloadSide,
  splitPosition,
  onSplitPositionChange,
  compareGroups,
  activeGroupIndex,
  totalGroups,
  maxGroups,
  canGoPrevGroup,
  canGoNextGroup,
  onPrevGroup,
  onNextGroup,
  onSelectGroup,
  onAddGroup,
  onDeleteGroup,
  onRenameGroup,
  onReorderGroup,
  onOpenExportModal,
  showCheckerboard,
  onToggleCheckerboard,
  onSwapImages,
  onAssignSlot,
  onDropExternalFiles,
  onOpenImagesDialog,
  onOpenDirectoryDialog,
  recentProjects,
  onOpenRecentProject,
  isAssetDraggingGlobal,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const splitLineDomRef = useRef<HTMLDivElement | null>(null);
  const zoomLabelDomRef = useRef<HTMLSpanElement | null>(null);

  // 高频交互可变状态全部放进 Ref，避免高频触发 React 渲染
  const viewRef = useRef({
    scale: 1,
    panX: 0,
    panY: 0,
    splitPct: splitPosition,
    width: 0,
    height: 0,
    dpr: window.devicePixelRatio || 1,
  });

  const [isZoomedForFullRes, setIsZoomedForFullRes] = useState(false);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [isDragOverStage, setIsDragOverStage] = useState(false);
  const [hoveredDropSide, setHoveredDropSide] = useState<'left' | 'right' | null>(null);
  const [isGroupPopoverOpen, setIsGroupPopoverOpen] = useState(false);
  const [editingGroupIdx, setEditingGroupIdx] = useState<number | null>(null);
  const [editingGroupName, setEditingGroupName] = useState('');
  const [draggingGroupIdx, setDraggingGroupIdx] = useState<number | null>(null);
  const [dragOverGroupIdx, setDragOverGroupIdx] = useState<number | null>(null);
  const groupPopoverRef = useRef<HTMLDivElement | null>(null);

  const panStartRef = useRef({ x: 0, y: 0, panX: 0, panY: 0 });
  const dragEnterCounterRef = useRef(0);
  const rafIdRef = useRef<number | null>(null);
  const isDraggingSplitRef = useRef(false);

  const leftVer = leftImage ? fileVersions[normalizeKey(leftImage)] || 0 : 0;
  const rightVer = rightImage ? fileVersions[normalizeKey(rightImage)] || 0 : 0;

  const leftGpu = useGpuImageBitmap(leftImage, leftVer, isZoomedForFullRes);
  const rightGpu = useGpuImageBitmap(rightImage, rightVer, isZoomedForFullRes);

  const leftBitmapRef = useRef<ImageBitmap | null>(null);
  const rightBitmapRef = useRef<ImageBitmap | null>(null);
  leftBitmapRef.current = leftGpu.bitmap;
  rightBitmapRef.current = rightGpu.bitmap;

  const hasAnyImage = Boolean(leftImage || rightImage);

  // 后台轻量预热相邻对比组（activeGroupIndex - 1 与 + 1）的 GPU 代理纹理，实现 0 毫秒瞬切
  useEffect(() => {
    const neighbors = [
      compareGroups[activeGroupIndex - 1],
      compareGroups[activeGroupIndex + 1],
    ].filter((g): g is CompareGroup => Boolean(g));
    if (neighbors.length === 0) return;

    const timer = window.setTimeout(() => {
      const targets: { path: string; version: number }[] = [];
      for (const g of neighbors) {
        if (g.leftImage) {
          targets.push({
            path: g.leftImage,
            version: fileVersions[normalizeKey(g.leftImage)] || 0,
          });
        }
        if (g.rightImage) {
          targets.push({
            path: g.rightImage,
            version: fileVersions[normalizeKey(g.rightImage)] || 0,
          });
        }
      }
      if (targets.length > 0) {
        prefetchGpuBitmaps(targets);
      }
    }, 150);

    return () => window.clearTimeout(timer);
  }, [activeGroupIndex, compareGroups, fileVersions]);

  // 点击浮层外或按 Esc 关闭 12 组导航浮层
  useEffect(() => {
    if (!isGroupPopoverOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        groupPopoverRef.current &&
        !groupPopoverRef.current.contains(e.target as Node)
      ) {
        setIsGroupPopoverOpen(false);
        setEditingGroupIdx(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsGroupPopoverOpen(false);
        setEditingGroupIdx(null);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [isGroupPopoverOpen]);

  const commitGroupRename = (idx: number) => {
    onRenameGroup(idx, editingGroupName.trim());
    setEditingGroupIdx(null);
  };

  // 同步分割线 DOM 位置与缩放标签（严格对齐物理像素网格，消除亚像素闪烁）
  const syncDomOverlays = () => {
    const v = viewRef.current;
    const splitX = Math.round(((v.splitPct / 100) * v.width) * v.dpr) / v.dpr;
    if (splitLineDomRef.current) {
      splitLineDomRef.current.style.transform = `translate3d(${splitX}px, 0, 0)`;
    }
    if (zoomLabelDomRef.current) {
      zoomLabelDomRef.current.textContent = `${Math.round(v.scale * 100)}%`;
    }
  };

  // 核心 GPU Canvas 绘制函数
  const drawFrame = useCallback(() => {
    rafIdRef.current = null;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', {
      alpha: true,
    });
    if (!ctx) return;

    const v = viewRef.current;
    const { width, height, dpr, scale, panX, panY, splitPct } = v;
    if (width <= 0 || height <= 0) return;

    const pixelW = Math.round(width * dpr);
    const pixelH = Math.round(height * dpr);
    if (canvas.width !== pixelW || canvas.height !== pixelH) {
      canvas.width = pixelW;
      canvas.height = pixelH;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const leftBmp = leftBitmapRef.current;
    const rightBmp = rightBitmapRef.current;

    const drawCenteredImage = (bmp: ImageBitmap) => {
      const marginW = width * 0.92;
      const marginH = height * 0.88;
      const fitScale = Math.min(marginW / bmp.width, marginH / bmp.height);
      const drawW = bmp.width * fitScale * scale;
      const drawH = bmp.height * fitScale * scale;
      const cx = width * 0.5 + panX - drawW * 0.5;
      const cy = height * 0.5 + panY - drawH * 0.5;

      // 放大 300% 以上自动切换最近邻像素清晰模式，适合逐像素质检
      const pixelated = scale >= 3;
      ctx.imageSmoothingEnabled = !pixelated;
      if (!pixelated) {
        ctx.imageSmoothingQuality = 'high';
      }
      ctx.drawImage(bmp, cx, cy, drawW, drawH);
    };

    // 严格对齐物理像素坐标，确保左右图裁切边界与中线零错位、零闪烁
    const splitPixelX = Math.max(0, Math.min(pixelW - 1, Math.round(((splitPct / 100) * width) * dpr)));
    const splitX = splitPixelX / dpr;

    // 1. 绘制右侧 图2（右半裁切区）
    if (rightBmp) {
      ctx.save();
      if (leftBmp) {
        ctx.beginPath();
        ctx.rect(splitX, 0, width - splitX, height);
        ctx.clip();
      }
      drawCenteredImage(rightBmp);
      ctx.restore();
    }

    // 2. 绘制左侧 图1（左半裁切区）
    if (leftBmp) {
      ctx.save();
      if (rightBmp) {
        ctx.beginPath();
        ctx.rect(0, 0, splitX, height);
        ctx.clip();
      }
      drawCenteredImage(leftBmp);
      ctx.restore();
    }

    // 3. 按住鼠标左键期间：直接在物理像素坐标系绘制严格 1 物理像素极细线（稳态不散、零闪烁）
    if (isDraggingSplitRef.current) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = 'rgba(226, 232, 240, 0.5)';
      ctx.fillRect(splitPixelX, 0, 1, pixelH);
      ctx.restore();
    }

    syncDomOverlays();
  }, []);

  const scheduleDraw = useCallback(() => {
    if (rafIdRef.current !== null) return;
    rafIdRef.current = requestAnimationFrame(drawFrame);
  }, [drawFrame]);

  // 同步外部受控 splitPosition（例如加载工程、切组或重置归中）
  useEffect(() => {
    viewRef.current.splitPct = splitPosition;
    scheduleDraw();
  }, [splitPosition, scheduleDraw]);

  // 切换对比组时自动复位缩放与平移并重绘，保证每组切入即居中呈现
  useEffect(() => {
    viewRef.current.scale = 1;
    viewRef.current.panX = 0;
    viewRef.current.panY = 0;
    viewRef.current.splitPct = splitPosition;
    scheduleDraw();
  }, [activeGroupIndex, scheduleDraw]);

  // 纹理更新（加载完成 / 热更新完成 / 切换工程）立即重绘
  useEffect(() => {
    scheduleDraw();
  }, [leftGpu.bitmap, rightGpu.bitmap, hasAnyImage, scheduleDraw]);

  // 监听视口尺寸变化（窗口缩放、资产栏四边切换或拖拽调尺寸）
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const updateSize = () => {
      const rect = stage.getBoundingClientRect();
      viewRef.current.width = rect.width;
      viewRef.current.height = rect.height;
      viewRef.current.dpr = window.devicePixelRatio || 1;
      scheduleDraw();
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(stage);
    return () => {
      ro.disconnect();
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, [scheduleDraw]);

  // 中线拖动逻辑（零 React 重渲染）
  const updateSplitByClientX = useCallback(
    (clientX: number) => {
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((clientX - rect.left) / rect.width) * 100;
      viewRef.current.splitPct = Math.max(0, Math.min(100, pct));
      scheduleDraw();
    },
    [scheduleDraw]
  );

  useEffect(() => {
    if (!isDraggingSplit) return;
    const handleMove = (e: MouseEvent) => {
      // 若系统外松开了左键（e.buttons 第 0 位为 0），兜底结束拖拽态
      if ((e.buttons & 1) === 0) {
        handleUp();
        return;
      }
      updateSplitByClientX(e.clientX);
    };
    const handleUp = () => {
      if (!isDraggingSplitRef.current) return;
      isDraggingSplitRef.current = false;
      setIsDraggingSplit(false);
      scheduleDraw();
      // 仅在松手时持久化回写 React 状态，保证拖动过程 0 重渲染
      onSplitPositionChange(viewRef.current.splitPct);
    };
    window.addEventListener('mousemove', handleMove, { passive: true });
    window.addEventListener('mouseup', handleUp);
    window.addEventListener('blur', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      window.removeEventListener('blur', handleUp);
    };
  }, [isDraggingSplit, onSplitPositionChange, scheduleDraw, updateSplitByClientX]);

  // 画布平移逻辑（零 React 重渲染）
  useEffect(() => {
    if (!isPanning) return;
    const handleMove = (e: MouseEvent) => {
      viewRef.current.panX = panStartRef.current.panX + (e.clientX - panStartRef.current.x);
      viewRef.current.panY = panStartRef.current.panY + (e.clientY - panStartRef.current.y);
      scheduleDraw();
    };
    const handleUp = () => setIsPanning(false);
    window.addEventListener('mousemove', handleMove, { passive: true });
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [isPanning, scheduleDraw]);

  const handleStageMouseDown = (e: React.MouseEvent) => {
    if (!hasAnyImage) return;
    if (e.button === 1 || (e.button === 0 && (viewRef.current.scale > 1 || e.shiftKey))) {
      e.preventDefault();
      panStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        panX: viewRef.current.panX,
        panY: viewRef.current.panY,
      };
      setIsPanning(true);
    }
  };

  // 以光标位置为锚点的丝滑滚轮缩放（零 React 重渲染）
  const handleWheel = (e: React.WheelEvent) => {
    if (!hasAnyImage) return;
    e.preventDefault();
    const stage = stageRef.current;
    if (!stage) return;

    const v = viewRef.current;
    const rect = stage.getBoundingClientRect();
    const cursorX = e.clientX - rect.left - v.width * 0.5;
    const cursorY = e.clientY - rect.top - v.height * 0.5;

    const oldScale = v.scale;
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nextScale = Math.max(0.15, Math.min(16, oldScale * factor));
    const ratio = nextScale / oldScale;

    if (nextScale <= 1 && oldScale > 1) {
      v.panX = 0;
      v.panY = 0;
    } else {
      v.panX = cursorX - (cursorX - v.panX) * ratio;
      v.panY = cursorY - (cursorY - v.panY) * ratio;
    }
    v.scale = nextScale;

    if (nextScale > 1.25 && !isZoomedForFullRes) {
      setIsZoomedForFullRes(true);
    }

    scheduleDraw();
  };

  const resetView = () => {
    viewRef.current.scale = 1;
    viewRef.current.panX = 0;
    viewRef.current.panY = 0;
    viewRef.current.splitPct = 50;
    onSplitPositionChange(50);
    scheduleDraw();
  };

  const zoomStep = (dir: 1 | -1) => {
    const v = viewRef.current;
    const nextScale = Math.max(0.15, Math.min(16, v.scale * (dir > 0 ? 1.25 : 0.8)));
    v.scale = nextScale;
    if (nextScale <= 1) {
      v.panX = 0;
      v.panY = 0;
    }
    if (nextScale > 1.25 && !isZoomedForFullRes) {
      setIsZoomedForFullRes(true);
    }
    scheduleDraw();
  };

  // 拖拽接收
  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragEnterCounterRef.current += 1;
    setIsDragOverStage(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragEnterCounterRef.current = Math.max(0, dragEnterCounterRef.current - 1);
    if (dragEnterCounterRef.current === 0) {
      setIsDragOverStage(false);
      setHoveredDropSide(null);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDropOnSide = (side: 'left' | 'right', e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragEnterCounterRef.current = 0;
    setIsDragOverStage(false);
    setHoveredDropSide(null);

    const internalPath = e.dataTransfer.getData(INTERNAL_DRAG_MIME);
    if (internalPath) {
      onAssignSlot(side, internalPath);
      return;
    }

    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) {
      const paths = files
        .map((f) => window.api.getPathForFile(f))
        .filter((p): p is string => Boolean(p));
      if (paths.length > 0) {
        onDropExternalFiles(paths, side);
      }
    }
  };

  const showDropOverlay = isDragOverStage || isAssetDraggingGlobal;

  return (
    <div
      className="viewport-container"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
    >
      <div
        ref={stageRef}
        className={`viewport-stage ${showCheckerboard ? 'checkerboard' : ''} ${
          isPanning ? 'panning' : ''
        } ${isDraggingSplit ? 'dragging-split' : ''}`}
        onMouseDown={handleStageMouseDown}
        onWheel={handleWheel}
      >
        {/* 空态引导 */}
        {!hasAnyImage && (
          <div className="empty-viewport">
            <div className="empty-hero">
              <div className="empty-icon-ring">
                <SplitSquareHorizontal size={28} strokeWidth={1.7} />
              </div>
              <div className="empty-title">拖入图片或导入目录，即刻开始比对</div>
              <div className="empty-subtitle">
                GPU 硬件加速渲染引擎，支持 4K/8K 超大图、PSD / HDR / TIFF 无卡顿丝滑比对。
                <br />
                磁盘上的图片修改后将自动无闪烁热更新呈现。
              </div>
              <div className="empty-action-row">
                <button className="primary-btn" onClick={onOpenImagesDialog}>
                  <ImagePlus size={16} />
                  选择图片导入
                </button>
                <button className="secondary-btn" onClick={onOpenDirectoryDialog}>
                  <FolderOpen size={16} />
                  导入图片目录
                </button>
              </div>
            </div>

            {recentProjects.length > 0 && (
              <div className="recent-cards-wrap">
                <div className="recent-cards-title">最近打开的工程（最多 5 项）</div>
                <div className="recent-cards-list">
                  {recentProjects.slice(0, 5).map((item) => (
                    <button
                      key={item.path}
                      className="recent-card"
                      onClick={() => onOpenRecentProject(item.path)}
                      title={item.path}
                    >
                      <div style={{ minWidth: 0, textAlign: 'left' }}>
                        <div className="menu-recent-name">{item.name}.imgcmp</div>
                        <div className="menu-recent-path">{item.path}</div>
                      </div>
                      <span className="menu-shortcut">
                        {formatDateTime(item.lastOpenedAt)}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 有图时的 GPU 全屏比对 Canvas */}
        {hasAnyImage && (
          <>
            <canvas ref={canvasRef} className="compare-gpu-canvas" />

            {/* 单侧空缺时的柔和提示 */}
            {!leftImage && (
              <div className="side-empty-hint left">拖入图片至左侧作为 图1</div>
            )}
            {!rightImage && (
              <div className="side-empty-hint right">拖入图片至右侧作为 图2</div>
            )}

            {/* GPU transform 驱动的中线分割器：不拖拽时清晰显示，按住左键时交由 Canvas 同帧 1 物理像素极细线接管、三角彻底隐藏 */}
            <div ref={splitLineDomRef} className="split-line-container">
              <div
                className={`split-hit-area ${isDraggingSplit ? 'dragging' : ''}`}
                onMouseDown={(e) => {
                  // 仅响应鼠标左键持续按住
                  if (e.button !== 0) return;
                  e.preventDefault();
                  e.stopPropagation();
                  isDraggingSplitRef.current = true;
                  setIsDraggingSplit(true);
                  updateSplitByClientX(e.clientX);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  viewRef.current.splitPct = 50;
                  onSplitPositionChange(50);
                  scheduleDraw();
                }}
                title="按住左键左右拖动比对，双击居中 (50%)"
              >
                <div className="split-line-bar" />
                <div className="split-triangles" aria-hidden="true">
                  {/* 左侧等腰钝角三角形（与上一版尺寸一致） */}
                  <svg
                    className="split-tri left"
                    width="8"
                    height="22"
                    viewBox="0 0 8 22"
                  >
                    <polygon points="1,11 7.5,1.5 7.5,20.5" />
                  </svg>
                  {/* 右侧等腰钝角三角形（与上一版尺寸一致） */}
                  <svg
                    className="split-tri right"
                    width="8"
                    height="22"
                    viewBox="0 0 8 22"
                  >
                    <polygon points="7,11 0.5,1.5 0.5,20.5" />
                  </svg>
                </div>
              </div>
            </div>

            {/* 底部悬浮极简控制胶囊 */}
            <div className="viewport-toolbar">
              <button
                className="toolbar-btn"
                onClick={() => zoomStep(-1)}
                title="缩小"
              >
                <ZoomOut size={14} />
              </button>
              <span ref={zoomLabelDomRef} className="zoom-label">
                100%
              </span>
              <button
                className="toolbar-btn"
                onClick={() => zoomStep(1)}
                title="放大"
              >
                <ZoomIn size={14} />
              </button>
              <button
                className="toolbar-btn"
                onClick={() => {
                  viewRef.current.scale = 1;
                  viewRef.current.panX = 0;
                  viewRef.current.panY = 0;
                  scheduleDraw();
                }}
                title="适应窗口"
              >
                <Maximize2 size={13} />
                适应
              </button>

              <div className="toolbar-divider" />

              <button
                className="toolbar-btn"
                onClick={onSwapImages}
                title="对调图 1 与图 2"
              >
                <ArrowLeftRight size={14} />
                对调
              </button>
              <button
                className="toolbar-btn"
                onClick={resetView}
                title="重置中线与缩放视图"
              >
                <RotateCcw size={13} />
                归中
              </button>
              <button
                className={`toolbar-btn ${showCheckerboard ? 'active' : ''}`}
                onClick={onToggleCheckerboard}
                title="切换透明棋盘格背景"
              >
                <Grid size={13} />
                透明格
              </button>

              <div className="toolbar-divider" />

              <button
                type="button"
                className={`group-counter-btn ${isGroupPopoverOpen ? 'active' : ''}`}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  setIsGroupPopoverOpen((prev) => !prev);
                }}
                title={`点击展开全部对比组导航（支持重命名、拖拽排序、删组与导出 · 快捷键 Alt+←/→ 或 PageUp/PageDown）`}
              >
                <Layers size={12} />
                <span>
                  {activeGroupIndex + 1} / {maxGroups}
                </span>
                <ChevronUp
                  size={12}
                  style={{
                    transform: isGroupPopoverOpen ? 'rotate(180deg)' : 'none',
                    transition: 'transform 0.16s ease',
                  }}
                />
              </button>
            </div>
          </>
        )}

        {/* 空组但处于多组状态时，底部轻巧显示可点击组导航按钮 */}
        {!hasAnyImage && totalGroups > 1 && (
          <div className="viewport-toolbar empty-group-bar">
            <button
              type="button"
              className={`group-counter-btn ${isGroupPopoverOpen ? 'active' : ''}`}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setIsGroupPopoverOpen((prev) => !prev);
              }}
              title="点击管理全部对比组"
            >
              <Layers size={12} />
              <span>
                第 {activeGroupIndex + 1} / {maxGroups} 组 · 点击管理分组
              </span>
              <ChevronUp
                size={12}
                style={{
                  transform: isGroupPopoverOpen ? 'rotate(180deg)' : 'none',
                  transition: 'transform 0.16s ease',
                }}
              />
            </button>
          </div>
        )}

        {/* 12 组对比快速导航浮层（双图缩略图直达 + 重命名 + 拖拽排序 + 删除中间组 + 快捷导出） */}
        {isGroupPopoverOpen && (
          <div
            ref={groupPopoverRef}
            className="group-manager-popover"
            onMouseDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
          >
            <div className="group-popover-header">
              <div className="group-popover-title">
                <Layers size={13} />
                <span>对比组导航 ({totalGroups} / {maxGroups})</span>
              </div>
              <span className="group-popover-hint">Alt+←/→ 翻页 · 拖拽调序</span>
            </div>

            <div className="group-popover-list">
              {compareGroups.map((g, idx) => {
                const isActive = idx === activeGroupIndex;
                const lUrl = g.leftImage
                  ? buildThumbUrl(
                      g.leftImage,
                      fileVersions[normalizeKey(g.leftImage)] || 0,
                      160
                    )
                  : null;
                const rUrl = g.rightImage
                  ? buildThumbUrl(
                      g.rightImage,
                      fileVersions[normalizeKey(g.rightImage)] || 0,
                      160
                    )
                  : null;
                const displayName = g.name?.trim() || `第 ${idx + 1} 组`;

                return (
                  <div
                    key={g.id}
                    className={`group-popover-row ${isActive ? 'active' : ''} ${
                      draggingGroupIdx === idx ? 'dragging' : ''
                    } ${dragOverGroupIdx === idx ? 'drag-over' : ''}`}
                    draggable={editingGroupIdx !== idx}
                    onDragStart={(e) => {
                      setDraggingGroupIdx(idx);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', String(idx));
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (draggingGroupIdx !== null && draggingGroupIdx !== idx) {
                        setDragOverGroupIdx(idx);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverGroupIdx === idx) setDragOverGroupIdx(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (draggingGroupIdx !== null && draggingGroupIdx !== idx) {
                        onReorderGroup(draggingGroupIdx, idx);
                      }
                      setDraggingGroupIdx(null);
                      setDragOverGroupIdx(null);
                    }}
                    onDragEnd={() => {
                      setDraggingGroupIdx(null);
                      setDragOverGroupIdx(null);
                    }}
                    onClick={() => {
                      if (editingGroupIdx === idx) return;
                      onSelectGroup(idx);
                    }}
                  >
                    <span
                      className="group-row-grip"
                      title="按住拖拽调整对比组顺序"
                    >
                      <GripVertical size={12} />
                    </span>

                    <span className="group-row-index">
                      {String(idx + 1).padStart(2, '0')}
                    </span>

                    <div className="group-row-thumbs">
                      <div className="group-mini-slot">
                        {lUrl ? (
                          <img src={lUrl} alt="图1" />
                        ) : (
                          <span>1</span>
                        )}
                      </div>
                      <div className="group-mini-slot">
                        {rUrl ? (
                          <img src={rUrl} alt="图2" />
                        ) : (
                          <span>2</span>
                        )}
                      </div>
                    </div>

                    <div className="group-row-name-wrap">
                      {editingGroupIdx === idx ? (
                        <input
                          className="group-rename-input"
                          value={editingGroupName}
                          autoFocus
                          maxLength={32}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setEditingGroupName(e.target.value)}
                          onBlur={() => commitGroupRename(idx)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitGroupRename(idx);
                            } else if (e.key === 'Escape') {
                              e.stopPropagation();
                              setEditingGroupIdx(null);
                            }
                          }}
                        />
                      ) : (
                        <span
                          className="group-row-name"
                          title="双击重命名该对比组"
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setEditingGroupIdx(idx);
                            setEditingGroupName(g.name || '');
                          }}
                        >
                          {displayName}
                        </span>
                      )}
                    </div>

                    <div className="group-row-actions">
                      {editingGroupIdx === idx ? (
                        <button
                          type="button"
                          className="group-row-icon-btn"
                          title="保存名称"
                          onClick={(e) => {
                            e.stopPropagation();
                            commitGroupRename(idx);
                          }}
                        >
                          <Check size={12} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="group-row-icon-btn"
                          title="重命名对比组"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingGroupIdx(idx);
                            setEditingGroupName(g.name || '');
                          }}
                        >
                          <Pencil size={12} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="group-row-icon-btn danger"
                        title={
                          totalGroups > 1
                            ? '删除此对比组'
                            : '清空当前组槽位'
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteGroup(idx);
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="group-popover-footer">
              <button
                type="button"
                className="group-footer-btn"
                disabled={totalGroups >= maxGroups}
                onClick={() => {
                  onAddGroup();
                }}
                title={
                  totalGroups >= maxGroups
                    ? `已达最大 ${maxGroups} 组上限`
                    : '新建一组空白对比'
                }
              >
                <Plus size={13} />
                新建对比组
              </button>

              <div className="group-footer-exports">
                <button
                  type="button"
                  className="group-footer-btn"
                  onClick={() => {
                    setIsGroupPopoverOpen(false);
                    onOpenExportModal('images');
                  }}
                  title="批量导出全部对比组拼接图 (PNG)"
                >
                  <ImageIcon size={12} />
                  拼接图
                </button>
                <button
                  type="button"
                  className="group-footer-btn primary"
                  onClick={() => {
                    setIsGroupPopoverOpen(false);
                    onOpenExportModal('video');
                  }}
                  title="生成自动扫过滑块对比演示视频"
                >
                  <Film size={12} />
                  滑块视频
                </button>
              </div>
            </div>
          </div>
        )}

        {/* 中央画布左右两侧对比组切换箭头按钮（玻璃态风格，最多支持 12 组） */}
        <button
          type="button"
          className={`viewport-group-nav-btn left ${
            isDraggingSplit ? 'dim-during-drag' : ''
          }`}
          disabled={!canGoPrevGroup}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onPrevGroup();
          }}
          title={
            canGoPrevGroup
              ? `切换到上一组对比（第 ${activeGroupIndex} / ${maxGroups} 组）`
              : `当前已在第 1 / ${maxGroups} 组`
          }
          aria-label="上一组图片对比"
        >
          <ChevronLeft size={20} strokeWidth={2} />
        </button>

        <button
          type="button"
          className={`viewport-group-nav-btn right ${
            isDraggingSplit ? 'dim-during-drag' : ''
          }`}
          disabled={!canGoNextGroup}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onNextGroup();
          }}
          title={
            canGoNextGroup
              ? activeGroupIndex + 1 < totalGroups
                ? `切换到下一组对比（第 ${activeGroupIndex + 2} / ${maxGroups} 组）`
                : `新建并切换到第 ${activeGroupIndex + 2} / ${maxGroups} 组对比`
              : activeGroupIndex + 1 >= maxGroups
              ? `已达最大 ${maxGroups} 组对比上限`
              : `请先为当前组拖入图片后再切换下一组（最多 ${maxGroups} 组）`
          }
          aria-label="下一组图片对比"
        >
          <ChevronRight size={20} strokeWidth={2} />
        </button>

        {/* 拖入图片时的左/右投放热区提示层 */}
        {showDropOverlay && (
          <div className="drop-zones-overlay">
            <div
              className={`drop-zone-half left ${
                hoveredDropSide === 'left' ? 'hovered' : ''
              }`}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                if (hoveredDropSide !== 'left') setHoveredDropSide('left');
              }}
              onDragLeave={() => {
                if (hoveredDropSide === 'left') setHoveredDropSide(null);
              }}
              onDrop={(e) => handleDropOnSide('left', e)}
            >
              <div className="drop-zone-badge">释放到 左侧 · 图 1</div>
              <div className="drop-zone-desc">更新或替换图 1 进行比对</div>
            </div>

            <div
              className={`drop-zone-half right ${
                hoveredDropSide === 'right' ? 'hovered' : ''
              }`}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
                if (hoveredDropSide !== 'right') setHoveredDropSide('right');
              }}
              onDragLeave={() => {
                if (hoveredDropSide === 'right') setHoveredDropSide(null);
              }}
              onDrop={(e) => handleDropOnSide('right', e)}
            >
              <div className="drop-zone-badge">释放到 右侧 · 图 2</div>
              <div className="drop-zone-desc">更新或替换图 2 进行比对</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
