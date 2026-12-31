import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Circle,
  Eraser,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  Grid,
  GripVertical,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  MapPin,
  Maximize2,
  MessageSquareText,
  MousePointer2,
  PenTool,
  Pencil,
  Plus,
  RotateCcw,
  SplitSquareHorizontal,
  Square,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  AnnotationTool,
  CompareGroup,
  GroupReviewData,
  RecentProject,
  RedlineStroke,
  ReviewPin,
  ReviewSeverity,
} from '../types';
import {
  getGroupReview,
  PRESET_ART_TAGS,
  REDLINE_COLORS,
  SEVERITY_META,
  STATUS_META,
} from '../reviewConstants';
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
  // P0 美术审核批注与反馈控制
  currentReview: GroupReviewData;
  annotationBarOpen: boolean;
  activeTool: AnnotationTool;
  showAnnotations: boolean;
  reviewDrawerOpen: boolean;
  selectedPinId: string | null;
  focusPinSignal: { pin: ReviewPin; nonce: number } | null;
  onToggleAnnotationBar: () => void;
  onChangeActiveTool: (tool: AnnotationTool) => void;
  onToggleShowAnnotations: () => void;
  onToggleReviewDrawer: () => void;
  onSelectPin: (pinId: string | null) => void;
  onCreatePin: (x: number, y: number) => ReviewPin;
  onUpdatePin: (
    pinId: string,
    patch: Partial<
      Pick<ReviewPin, 'text' | 'severity' | 'tags' | 'resolved' | 'x' | 'y'>
    >
  ) => void;
  onDeletePin: (pinId: string) => void;
  onAddStroke: (stroke: RedlineStroke) => void;
  onUndoStroke: () => void;
  onClearStrokes: () => void;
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
  currentReview,
  annotationBarOpen,
  activeTool,
  showAnnotations,
  reviewDrawerOpen,
  selectedPinId,
  focusPinSignal,
  onToggleAnnotationBar,
  onChangeActiveTool,
  onToggleShowAnnotations,
  onToggleReviewDrawer,
  onSelectPin,
  onCreatePin,
  onUpdatePin,
  onDeletePin,
  onAddStroke,
  onUndoStroke,
  onClearStrokes,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const splitLineDomRef = useRef<HTMLDivElement | null>(null);
  const zoomLabelDomRef = useRef<HTMLSpanElement | null>(null);
  const pinDomMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const pinPopoverDomRef = useRef<HTMLDivElement | null>(null);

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

  // 批注笔刷状态与实时绘制缓冲
  const [redlineColor, setRedlineColor] = useState<string>('#ef4444');
  const [redlineWidth, setRedlineWidth] = useState<number>(3.5);
  const [openPinPopoverId, setOpenPinPopoverId] = useState<string | null>(null);
  const [pulsePinId, setPulsePinId] = useState<string | null>(null);
  const [popoverDraftText, setPopoverDraftText] = useState('');
  const [popoverDraftSeverity, setPopoverDraftSeverity] =
    useState<ReviewSeverity>('major');
  const [popoverDraftTags, setPopoverDraftTags] = useState<string[]>([]);

  const reviewRef = useRef<GroupReviewData>(currentReview);
  reviewRef.current = currentReview;
  const showAnnotationsRef = useRef<boolean>(showAnnotations);
  showAnnotationsRef.current = showAnnotations;
  const draftStrokeRef = useRef<RedlineStroke | null>(null);
  const draggingPinRef = useRef<{
    pinId: string;
    moved: boolean;
    startClientX: number;
    startClientY: number;
  } | null>(null);
  const focusAnimRef = useRef<number | null>(null);
  const openPinPopoverIdRef = useRef<string | null>(openPinPopoverId);
  openPinPopoverIdRef.current = openPinPopoverId;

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

  // 计算主参照图像在当前视口中的绘制矩形（供红笔矢量、图钉坐标、聚焦动画共享，保证 0 漂移）
  const getReferenceImageRect = () => {
    const v = viewRef.current;
    const refBmp = leftBitmapRef.current || rightBitmapRef.current;
    if (!refBmp || v.width <= 0 || v.height <= 0) return null;
    const marginW = v.width * 0.92;
    const marginH = v.height * 0.88;
    const fitScale = Math.min(marginW / refBmp.width, marginH / refBmp.height);
    const drawW = refBmp.width * fitScale * v.scale;
    const drawH = refBmp.height * fitScale * v.scale;
    const x = v.width * 0.5 + v.panX - drawW * 0.5;
    const y = v.height * 0.5 + v.panY - drawH * 0.5;
    return { x, y, w: drawW, h: drawH };
  };

  const clientToNormalizedImagePoint = (
    clientX: number,
    clientY: number
  ): { x: number; y: number } | null => {
    const stage = stageRef.current;
    const imgRect = getReferenceImageRect();
    if (!stage || !imgRect || imgRect.w <= 0 || imgRect.h <= 0) return null;
    const stageRect = stage.getBoundingClientRect();
    const sx = clientX - stageRect.left;
    const sy = clientY - stageRect.top;
    const nx = (sx - imgRect.x) / imgRect.w;
    const ny = (sy - imgRect.y) / imgRect.h;
    return {
      x: Math.max(0, Math.min(1, nx)),
      y: Math.max(0, Math.min(1, ny)),
    };
  };

  // 同步分割线 DOM、缩放标签、编号图钉与图钉气泡坐标（全部直接驱动 GPU translate3d，零 React 重渲染）
  const syncDomOverlays = () => {
    const v = viewRef.current;
    const splitX = Math.round(((v.splitPct / 100) * v.width) * v.dpr) / v.dpr;
    if (splitLineDomRef.current) {
      splitLineDomRef.current.style.transform = `translate3d(${splitX}px, 0, 0)`;
    }
    if (zoomLabelDomRef.current) {
      zoomLabelDomRef.current.textContent = `${Math.round(v.scale * 100)}%`;
    }

    const imgRect = getReferenceImageRect();
    if (!imgRect) return;

    for (const pin of reviewRef.current.pins) {
      const el = pinDomMapRef.current.get(pin.id);
      if (el) {
        const px = imgRect.x + pin.x * imgRect.w;
        const py = imgRect.y + pin.y * imgRect.h;
        el.style.transform = `translate3d(${px}px, ${py}px, 0)`;
      }
    }

    if (openPinPopoverIdRef.current && pinPopoverDomRef.current) {
      const activePin = reviewRef.current.pins.find(
        (p) => p.id === openPinPopoverIdRef.current
      );
      if (activePin) {
        const px = imgRect.x + activePin.x * imgRect.w;
        const py = imgRect.y + activePin.y * imgRect.h;
        const popW = 286;
        const popH = 264;
        const placeLeft = px + popW + 24 > v.width;
        const left = Math.max(
          14,
          Math.min(v.width - popW - 14, placeLeft ? px - popW - 18 : px + 18)
        );
        const top = Math.max(58, Math.min(v.height - popH - 64, py - 24));
        pinPopoverDomRef.current.style.transform = `translate3d(${left}px, ${top}px, 0)`;
      }
    }
  };

  // 绘制单条无损红笔矢量笔画（在 GPU Canvas 同帧直出）
  const drawSingleStroke = (
    ctx: CanvasRenderingContext2D,
    st: RedlineStroke,
    imgRect: { x: number; y: number; w: number; h: number }
  ) => {
    if (!st.points || st.points.length === 0) return;
    const scaleRatio = Math.max(0.75, Math.min(2.4, Math.sqrt(viewRef.current.scale)));
    const lw = (st.width || 3.5) * scaleRatio;

    ctx.save();
    ctx.strokeStyle = st.color || '#ef4444';
    ctx.fillStyle = st.color || '#ef4444';
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1;

    if (st.tool === 'pen') {
      if (st.points.length === 1) {
        const p0 = st.points[0];
        ctx.beginPath();
        ctx.arc(imgRect.x + p0.x * imgRect.w, imgRect.y + p0.y * imgRect.h, lw * 0.5, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        const p0 = st.points[0];
        ctx.moveTo(imgRect.x + p0.x * imgRect.w, imgRect.y + p0.y * imgRect.h);
        for (let i = 1; i < st.points.length - 1; i++) {
          const cur = st.points[i];
          const nxt = st.points[i + 1];
          const cx = imgRect.x + cur.x * imgRect.w;
          const cy = imgRect.y + cur.y * imgRect.h;
          const mx = imgRect.x + ((cur.x + nxt.x) * 0.5) * imgRect.w;
          const my = imgRect.y + ((cur.y + nxt.y) * 0.5) * imgRect.h;
          ctx.quadraticCurveTo(cx, cy, mx, my);
        }
        const last = st.points[st.points.length - 1];
        ctx.lineTo(imgRect.x + last.x * imgRect.w, imgRect.y + last.y * imgRect.h);
        ctx.stroke();
      }
    } else if (st.tool === 'arrow' && st.points.length >= 2) {
      const a = st.points[0];
      const b = st.points[st.points.length - 1];
      const x1 = imgRect.x + a.x * imgRect.w;
      const y1 = imgRect.y + a.y * imgRect.h;
      const x2 = imgRect.x + b.x * imgRect.w;
      const y2 = imgRect.y + b.y * imgRect.h;
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(13, lw * 3.8);

      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(
        x2 - headLen * Math.cos(angle - Math.PI / 6),
        y2 - headLen * Math.sin(angle - Math.PI / 6)
      );
      ctx.lineTo(
        x2 - headLen * Math.cos(angle + Math.PI / 6),
        y2 - headLen * Math.sin(angle + Math.PI / 6)
      );
      ctx.closePath();
      ctx.fill();
    } else if (st.tool === 'rect' && st.points.length >= 2) {
      const a = st.points[0];
      const b = st.points[st.points.length - 1];
      const rx = imgRect.x + Math.min(a.x, b.x) * imgRect.w;
      const ry = imgRect.y + Math.min(a.y, b.y) * imgRect.h;
      const rw = Math.abs(b.x - a.x) * imgRect.w;
      const rh = Math.abs(b.y - a.y) * imgRect.h;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(rx, ry, rw, rh, 4);
      } else {
        ctx.rect(rx, ry, rw, rh);
      }
      ctx.stroke();
    } else if (st.tool === 'ellipse' && st.points.length >= 2) {
      const a = st.points[0];
      const b = st.points[st.points.length - 1];
      const cx = imgRect.x + ((a.x + b.x) * 0.5) * imgRect.w;
      const cy = imgRect.y + ((a.y + b.y) * 0.5) * imgRect.h;
      const rx = Math.max(1, Math.abs(b.x - a.x) * imgRect.w * 0.5);
      const ry = Math.max(1, Math.abs(b.y - a.y) * imgRect.h * 0.5);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.restore();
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

    // 3. 叠加无损红笔矢量批注层（与画面同帧绘制，缩放平移零漂移）
    if (showAnnotationsRef.current) {
      const imgRect = getReferenceImageRect();
      if (imgRect) {
        for (const st of reviewRef.current.strokes) {
          drawSingleStroke(ctx, st, imgRect);
        }
        if (draftStrokeRef.current) {
          drawSingleStroke(ctx, draftStrokeRef.current, imgRect);
        }
      }
    }

    // 4. 按住鼠标左键期间：直接在物理像素坐标系绘制严格 1 物理像素极细线（稳态不散、零闪烁）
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

  // 切换对比组时自动复位缩放、平移并关闭图钉编辑气泡
  useEffect(() => {
    setOpenPinPopoverId(null);
    viewRef.current.scale = 1;
    viewRef.current.panX = 0;
    viewRef.current.panY = 0;
    viewRef.current.splitPct = splitPosition;
    scheduleDraw();
  }, [activeGroupIndex, scheduleDraw]);

  // 纹理更新、红笔/图钉变更或显隐切换时立即重绘并同步图钉坐标
  useEffect(() => {
    scheduleDraw();
  }, [
    leftGpu.bitmap,
    rightGpu.bitmap,
    hasAnyImage,
    currentReview,
    showAnnotations,
    openPinPopoverId,
    scheduleDraw,
  ]);

  // 从反馈面板点击编号图钉时，丝滑平滑缩放并聚焦居中定位到该局部细节
  useEffect(() => {
    if (!focusPinSignal) return;
    const { pin } = focusPinSignal;
    const refBmp = leftBitmapRef.current || rightBitmapRef.current;
    const v = viewRef.current;
    if (!refBmp || v.width <= 0 || v.height <= 0) return;

    if (focusAnimRef.current !== null) {
      cancelAnimationFrame(focusAnimRef.current);
      focusAnimRef.current = null;
    }

    const targetScale = Math.max(v.scale, 2.2);
    const fitScale = Math.min((v.width * 0.92) / refBmp.width, (v.height * 0.88) / refBmp.height);
    const targetDrawW = refBmp.width * fitScale * targetScale;
    const targetDrawH = refBmp.height * fitScale * targetScale;
    const targetPanX = (0.5 - pin.x) * targetDrawW;
    const targetPanY = (0.5 - pin.y) * targetDrawH;

    const startScale = v.scale;
    const startPanX = v.panX;
    const startPanY = v.panY;
    const startTime = performance.now();
    const duration = 280;

    setIsZoomedForFullRes(true);
    setPulsePinId(pin.id);
    const pulseTimer = window.setTimeout(() => setPulsePinId(null), 1200);

    const step = (now: number) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      v.scale = startScale + (targetScale - startScale) * eased;
      v.panX = startPanX + (targetPanX - startPanX) * eased;
      v.panY = startPanY + (targetPanY - startPanY) * eased;
      scheduleDraw();
      if (t < 1) {
        focusAnimRef.current = requestAnimationFrame(step);
      } else {
        focusAnimRef.current = null;
      }
    };
    focusAnimRef.current = requestAnimationFrame(step);

    return () => {
      window.clearTimeout(pulseTimer);
      if (focusAnimRef.current !== null) {
        cancelAnimationFrame(focusAnimRef.current);
        focusAnimRef.current = null;
      }
    };
  }, [focusPinSignal, scheduleDraw]);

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

  const openPinPopover = (pin: ReviewPin) => {
    onSelectPin(pin.id);
    setOpenPinPopoverId(pin.id);
    setPopoverDraftText(pin.text);
    setPopoverDraftSeverity(pin.severity);
    setPopoverDraftTags([...pin.tags]);
  };

  const commitPinPopover = () => {
    if (!openPinPopoverId) return;
    onUpdatePin(openPinPopoverId, {
      text: popoverDraftText.trim(),
      severity: popoverDraftSeverity,
      tags: popoverDraftTags,
    });
    setOpenPinPopoverId(null);
  };

  const handleStageMouseDown = (e: React.MouseEvent) => {
    if (!hasAnyImage) return;

    // 如果点在图钉气泡外，先收起气泡
    if (
      openPinPopoverId &&
      pinPopoverDomRef.current &&
      !pinPopoverDomRef.current.contains(e.target as Node)
    ) {
      commitPinPopover();
    }

    // 中键或按住 Shift 始终支持画布平移
    if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
      e.preventDefault();
      panStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        panX: viewRef.current.panX,
        panY: viewRef.current.panY,
      };
      setIsPanning(true);
      return;
    }

    if (e.button !== 0) return;

    // 处于批注模式时响应图钉/红笔绘制
    if (annotationBarOpen && activeTool !== 'pan') {
      const pt = clientToNormalizedImagePoint(e.clientX, e.clientY);
      if (!pt) return;

      if (activeTool === 'pin') {
        e.preventDefault();
        if (!showAnnotations) onToggleShowAnnotations();
        const created = onCreatePin(pt.x, pt.y);
        openPinPopover(created);
        return;
      }

      if (
        activeTool === 'pen' ||
        activeTool === 'arrow' ||
        activeTool === 'rect' ||
        activeTool === 'ellipse'
      ) {
        e.preventDefault();
        if (!showAnnotations) onToggleShowAnnotations();
        const newStroke: RedlineStroke = {
          id: `st-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          tool: activeTool,
          color: redlineColor,
          width: redlineWidth,
          points: [pt, pt],
        };
        draftStrokeRef.current = newStroke;
        scheduleDraw();

        const onDrawMove = (ev: MouseEvent) => {
          const curPt = clientToNormalizedImagePoint(ev.clientX, ev.clientY);
          if (!curPt || !draftStrokeRef.current) return;
          if (draftStrokeRef.current.tool === 'pen') {
            const pts = draftStrokeRef.current.points;
            const prev = pts[pts.length - 1];
            const dist = Math.hypot(curPt.x - prev.x, curPt.y - prev.y);
            if (dist >= 0.0018) {
              pts.push(curPt);
              scheduleDraw();
            }
          } else {
            draftStrokeRef.current.points = [
              draftStrokeRef.current.points[0],
              curPt,
            ];
            scheduleDraw();
          }
        };

        const onDrawUp = () => {
          window.removeEventListener('mousemove', onDrawMove);
          window.removeEventListener('mouseup', onDrawUp);
          const finished = draftStrokeRef.current;
          draftStrokeRef.current = null;
          if (finished && finished.points.length >= 2) {
            const a = finished.points[0];
            const b = finished.points[finished.points.length - 1];
            const span = Math.hypot(b.x - a.x, b.y - a.y);
            if (finished.tool === 'pen' || span >= 0.005) {
              onAddStroke(finished);
            }
          }
          scheduleDraw();
        };

        window.addEventListener('mousemove', onDrawMove, { passive: true });
        window.addEventListener('mouseup', onDrawUp);
        return;
      }
    }

    if (viewRef.current.scale > 1) {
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

  // 拖拽微调已有图钉坐标
  const handlePinMouseDown = (e: React.MouseEvent, pin: ReviewPin) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();

    draggingPinRef.current = {
      pinId: pin.id,
      moved: false,
      startClientX: e.clientX,
      startClientY: e.clientY,
    };

    const onMove = (ev: MouseEvent) => {
      const state = draggingPinRef.current;
      if (!state) return;
      if (
        !state.moved &&
        Math.hypot(ev.clientX - state.startClientX, ev.clientY - state.startClientY) < 4
      ) {
        return;
      }
      state.moved = true;
      const pt = clientToNormalizedImagePoint(ev.clientX, ev.clientY);
      if (pt) {
        onUpdatePin(pin.id, { x: pt.x, y: pt.y });
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const state = draggingPinRef.current;
      draggingPinRef.current = null;
      if (state && !state.moved) {
        if (openPinPopoverId === pin.id) {
          commitPinPopover();
        } else {
          openPinPopover(pin);
        }
      }
    };

    window.addEventListener('mousemove', onMove, { passive: true });
    window.addEventListener('mouseup', onUp);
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
        } ${isDraggingSplit ? 'dragging-split' : ''} ${
          annotationBarOpen && activeTool !== 'pan' ? `tool-${activeTool}` : ''
        }`}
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

            {/* 顶部悬浮极简红笔批注工具条（仅开启批注模式时优雅浮现，非批注态画布 100% 纯净） */}
            {annotationBarOpen && (
              <div
                className="annotation-floating-bar"
                onMouseDown={(e) => e.stopPropagation()}
                onWheel={(e) => e.stopPropagation()}
              >
                <div className="anno-tool-group">
                  {(
                    [
                      { id: 'pan', label: '浏览', icon: MousePointer2 },
                      { id: 'pin', label: '图钉', icon: MapPin },
                      { id: 'pen', label: '红笔', icon: PenTool },
                      { id: 'arrow', label: '箭头', icon: ArrowUpRight },
                      { id: 'rect', label: '框选', icon: Square },
                      { id: 'ellipse', label: '圈选', icon: Circle },
                    ] as const
                  ).map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      className={`anno-tool-btn ${activeTool === id ? 'active' : ''}`}
                      onClick={() => onChangeActiveTool(id)}
                      title={label}
                    >
                      <Icon size={13} />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>

                <div className="toolbar-divider" />

                {/* 颜色选择 */}
                <div className="anno-color-group">
                  {REDLINE_COLORS.map((c) => (
                    <button
                      key={c.value}
                      type="button"
                      className={`anno-color-dot ${
                        redlineColor === c.value ? 'active' : ''
                      }`}
                      style={{ background: c.value }}
                      onClick={() => setRedlineColor(c.value)}
                      title={c.label}
                    />
                  ))}
                </div>

                {/* 线宽选择 */}
                <div className="anno-width-group">
                  {[
                    { w: 2.2, label: '细' },
                    { w: 3.8, label: '中' },
                    { w: 6, label: '粗' },
                  ].map((item) => (
                    <button
                      key={item.w}
                      type="button"
                      className={`anno-width-btn ${
                        redlineWidth === item.w ? 'active' : ''
                      }`}
                      onClick={() => setRedlineWidth(item.w)}
                      title={`笔触${item.label}`}
                    >
                      <span
                        style={{
                          width: item.w + 2,
                          height: item.w + 2,
                          borderRadius: '50%',
                          background: 'currentColor',
                          display: 'block',
                        }}
                      />
                    </button>
                  ))}
                </div>

                <div className="toolbar-divider" />

                <button
                  type="button"
                  className="anno-icon-btn"
                  disabled={currentReview.strokes.length === 0}
                  onClick={onUndoStroke}
                  title="撤销上一笔涂鸦 (Ctrl+Z)"
                >
                  <Undo2 size={13} />
                </button>
                <button
                  type="button"
                  className={`anno-icon-btn ${!showAnnotations ? 'active' : ''}`}
                  onClick={onToggleShowAnnotations}
                  title={showAnnotations ? '隐藏全部批注与图钉 (H)' : '显示全部批注与图钉 (H)'}
                >
                  {showAnnotations ? <Eye size={13} /> : <EyeOff size={13} />}
                </button>
                <button
                  type="button"
                  className="anno-icon-btn danger"
                  disabled={currentReview.strokes.length === 0}
                  onClick={onClearStrokes}
                  title="清空本组红笔涂鸦"
                >
                  <Eraser size={13} />
                </button>
              </div>
            )}

            {/* 画布编号图钉层（由 rAF translate3d 零重渲染精准定位） */}
            {showAnnotations && currentReview.pins.length > 0 && (
              <div className="canvas-pins-layer">
                {currentReview.pins.map((pin) => {
                  const sev = SEVERITY_META[pin.severity] || SEVERITY_META.major;
                  const isSel = pin.id === selectedPinId || pin.id === openPinPopoverId;
                  const isPulse = pin.id === pulsePinId;
                  const bg = pin.resolved ? 'var(--accent-green)' : sev.color;
                  return (
                    <div
                      key={pin.id}
                      ref={(el) => {
                        if (el) pinDomMapRef.current.set(pin.id, el);
                        else pinDomMapRef.current.delete(pin.id);
                      }}
                      className={`canvas-pin-marker ${isSel ? 'selected' : ''} ${
                        pin.resolved ? 'resolved' : ''
                      } ${isPulse ? 'pulse' : ''}`}
                      style={{ background: bg }}
                      onMouseDown={(e) => handlePinMouseDown(e, pin)}
                      title={`#${pin.number} [${sev.label}] ${pin.text || '点击编辑意见 · 拖拽微调位置'}`}
                    >
                      {pin.resolved ? (
                        <Check size={12} strokeWidth={3} />
                      ) : (
                        <span>{pin.number}</span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* 贴靠选中图钉的极简玻璃态意见编辑气泡 */}
            {showAnnotations &&
              openPinPopoverId &&
              (() => {
                const activePin = currentReview.pins.find(
                  (p) => p.id === openPinPopoverId
                );
                if (!activePin) return null;
                return (
                  <div
                    ref={pinPopoverDomRef}
                    className="pin-floating-popover"
                    onMouseDown={(e) => e.stopPropagation()}
                    onWheel={(e) => e.stopPropagation()}
                  >
                    <div className="pin-popover-head">
                      <span className="pin-popover-title">
                        意见 #{activePin.number}
                      </span>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <button
                          type="button"
                          className="review-card-icon-btn danger"
                          title="删除图钉"
                          onClick={() => {
                            onDeletePin(activePin.id);
                            setOpenPinPopoverId(null);
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                        <button
                          type="button"
                          className="review-card-icon-btn"
                          title="关闭"
                          onClick={commitPinPopover}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    </div>

                    <textarea
                      className="review-textarea"
                      rows={3}
                      autoFocus
                      value={popoverDraftText}
                      placeholder="写下此处的美术修改意见（Ctrl+Enter 保存）..."
                      onChange={(e) => setPopoverDraftText(e.target.value)}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                          e.preventDefault();
                          commitPinPopover();
                        } else if (e.key === 'Escape') {
                          setOpenPinPopoverId(null);
                        }
                      }}
                    />

                    <div className="review-sev-row">
                      {(['critical', 'major', 'minor'] as ReviewSeverity[]).map(
                        (sv) => {
                          const m = SEVERITY_META[sv];
                          const active = popoverDraftSeverity === sv;
                          return (
                            <button
                              key={sv}
                              type="button"
                              className={`sev-choice-btn ${active ? 'active' : ''}`}
                              style={
                                active
                                  ? {
                                      borderColor: m.color,
                                      color: m.color,
                                      background: m.bg,
                                    }
                                  : undefined
                              }
                              onClick={() => setPopoverDraftSeverity(sv)}
                            >
                              {m.label}
                            </button>
                          );
                        }
                      )}
                    </div>

                    <div className="review-tags-picker">
                      {PRESET_ART_TAGS.map((tag) => {
                        const active = popoverDraftTags.includes(tag);
                        return (
                          <button
                            key={tag}
                            type="button"
                            className={`review-tag-chip ${active ? 'active' : ''}`}
                            onClick={() =>
                              setPopoverDraftTags((prev) =>
                                prev.includes(tag)
                                  ? prev.filter((t) => t !== tag)
                                  : [...prev, tag]
                              )
                            }
                          >
                            {tag}
                          </button>
                        );
                      })}
                    </div>

                    <div className="review-editor-btns">
                      <button
                        type="button"
                        className="mini-action-btn"
                        onClick={() => {
                          onUpdatePin(activePin.id, {
                            resolved: !activePin.resolved,
                          });
                        }}
                      >
                        {activePin.resolved ? '标为待改' : '标为已解'}
                      </button>
                      <button
                        type="button"
                        className="review-save-mini-btn"
                        onClick={commitPinPopover}
                      >
                        确定
                      </button>
                    </div>
                  </div>
                );
              })()}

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
                className={`toolbar-btn ${annotationBarOpen ? 'active' : ''}`}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleAnnotationBar();
                }}
                title="开启/关闭红笔涂鸦与图钉批注工具条（快捷键 H 显隐批注）"
              >
                <PenTool size={13} />
                批注
              </button>

              <button
                type="button"
                className={`toolbar-btn ${reviewDrawerOpen ? 'active' : ''}`}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleReviewDrawer();
                }}
                title="展开/收起美术审核反馈清单与导出面板"
              >
                <span
                  className="verdict-mini-dot"
                  style={{
                    background:
                      STATUS_META[currentReview.status || 'pending'].color,
                  }}
                />
                <MessageSquareText size={13} />
                <span>反馈</span>
                {currentReview.pins.filter((p) => !p.resolved).length > 0 && (
                  <span className="toolbar-count-pill">
                    {currentReview.pins.filter((p) => !p.resolved).length}
                  </span>
                )}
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
                const gReview = getGroupReview(g);
                const gStatusMeta = STATUS_META[gReview.status];
                const gOpenPins = gReview.pins.filter((p) => !p.resolved).length;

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

                    <span
                      className="verdict-mini-dot"
                      style={{ background: gStatusMeta.color }}
                      title={`审核状态：${gStatusMeta.label}${
                        gOpenPins > 0 ? `（${gOpenPins} 条待改）` : ''
                      }`}
                    />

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
