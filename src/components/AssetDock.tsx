import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  Clock,
  FolderOpen,
  FolderPlus,
  GripVertical,
  ImagePlus,
  Images,
  Layers,
  Search,
  SplitSquareHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { AssetSortMode, DockPosition, HistoryPair, ImageAsset } from '../types';
import {
  buildThumbUrl,
  formatBytes,
  formatTime,
  getBaseName,
  INTERNAL_DRAG_MIME,
  normalizeKey,
  samePath,
} from '../utils';

interface AssetDockProps {
  dockRef: React.RefObject<HTMLDivElement | null>;
  position: DockPosition;
  size: number;
  collapsed: boolean;
  isResizing: boolean;
  onStartDockDrag: (e: React.MouseEvent) => void;
  onStartResize: (e: React.MouseEvent) => void;
  onChangePosition: (pos: DockPosition) => void;
  onToggleCollapsed: () => void;
  directories: string[];
  assets: ImageAsset[];
  assetSortMode: AssetSortMode;
  onChangeAssetSortMode: (mode: AssetSortMode) => void;
  onReorderAssets: (
    draggedPaths: string[],
    targetPath: string,
    placement: 'before' | 'after'
  ) => void;
  fileVersions: Record<string, number>;
  leftImage: string | null;
  rightImage: string | null;
  history: HistoryPair[];
  imageHistory: string[];
  onAssignSlot: (side: 'left' | 'right', filePath: string) => void;
  onRestoreHistoryPair: (pair: HistoryPair) => void;
  onClearHistory: () => void;
  onAddDirectory: () => void;
  onRemoveDirectory: (dir: string) => void;
  onAddImages: () => void;
  onRemoveAssets: (filePaths: string[]) => void;
  onAutoPairGroups: (filePaths: string[]) => void;
  onAssetDragStateChange: (dragging: boolean) => void;
  onDropExternalToDock: (paths: string[]) => void;
}

const GAP = 10;
const HORIZ_CARD_W = 148;

const SORT_OPTIONS: {
  mode: AssetSortMode;
  shortLabel: string;
  label: string;
}[] = [
  { mode: 'custom', shortLabel: '手动', label: '手动排序（拖拽插入）' },
  { mode: 'mtime-desc', shortLabel: '最新', label: '修改时间 · 最新优先' },
  { mode: 'mtime-asc', shortLabel: '最早', label: '修改时间 · 最早优先' },
  { mode: 'name-asc', shortLabel: '名称', label: '文件名 · A → Z（自然序）' },
  { mode: 'name-desc', shortLabel: '逆名', label: '文件名 · Z → A' },
  { mode: 'size-desc', shortLabel: '大小', label: '文件大小 · 从大到小' },
  { mode: 'size-asc', shortLabel: '小图', label: '文件大小 · 从小到大' },
  { mode: 'ext-asc', shortLabel: '格式', label: '文件格式 · 类型分组' },
];

export const AssetDock: React.FC<AssetDockProps> = ({
  dockRef,
  position,
  size,
  collapsed,
  isResizing,
  onStartDockDrag,
  onStartResize,
  onChangePosition,
  onToggleCollapsed,
  directories,
  assets,
  assetSortMode,
  onChangeAssetSortMode,
  onReorderAssets,
  fileVersions,
  leftImage,
  rightImage,
  history,
  imageHistory,
  onAssignSlot,
  onRestoreHistoryPair,
  onClearHistory,
  onAddDirectory,
  onRemoveDirectory,
  onAddImages,
  onRemoveAssets,
  onAutoPairGroups,
  onAssetDragStateChange,
  onDropExternalToDock,
}) => {
  const [activeTab, setActiveTab] = useState<'assets' | 'history'>('assets');
  const [selectedDir, setSelectedDir] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  // 虚拟滚动容器观测状态 + 资产多选状态（点击选中 / Shift 连续区间选 / Ctrl 加减选）
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const anchorKeyRef = useRef<string | null>(null);
  const [isExternalDragOverDock, setIsExternalDragOverDock] = useState(false);
  const externalDragCounterRef = useRef(0);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const sortMenuRef = useRef<HTMLDivElement | null>(null);
  const draggingAssetPathsRef = useRef<string[]>([]);
  const [draggingKeySet, setDraggingKeySet] = useState<Set<string>>(() => new Set());
  const [reorderHint, setReorderHint] = useState<{
    targetPath: string;
    placement: 'before' | 'after';
    axis: 'x' | 'y';
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    targetPath: string;
  } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const [scrollPos, setScrollPos] = useState({ top: 0, left: 0 });
  const [bodySize, setBodySize] = useState({ width: 280, height: 500 });

  const isHorizontal = position === 'top' || position === 'bottom';

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const update = () => {
      setBodySize({ width: el.clientWidth, height: el.clientHeight });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [position, collapsed, activeTab]);

  const filteredAssets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return assets.filter((item) => {
      if (selectedDir !== 'ALL' && !samePath(item.dir, selectedDir)) {
        return false;
      }
      if (q && !item.name.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [assets, selectedDir, searchQuery]);

  // 当筛选条件或资产列表变动时，自动剔除不可见的旧选区，避免隐藏项被误删
  useEffect(() => {
    if (selectedKeys.size === 0) return;
    const visibleKeys = new Set(filteredAssets.map((item) => normalizeKey(item.path)));
    let needUpdate = false;
    for (const k of selectedKeys) {
      if (!visibleKeys.has(k)) {
        needUpdate = true;
        break;
      }
    }
    if (needUpdate) {
      setSelectedKeys((prev) => {
        const next = new Set<string>();
        for (const k of prev) {
          if (visibleKeys.has(k)) next.add(k);
        }
        return next;
      });
    }
  }, [filteredAssets, selectedKeys]);

  // 仅在点击选中资产后，按 Delete 键批量从项目移除（纯鼠标悬停不会删除；绝不删除磁盘原文件）
  useEffect(() => {
    if (collapsed || activeTab !== 'assets') return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // 焦点处于输入框（如搜索筛选框）时不拦截快捷键
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable)
      ) {
        return;
      }

      // Ctrl+A / Cmd+A：全选当前资产栏图片
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'a') {
        if (filteredAssets.length === 0) return;
        e.preventDefault();
        setSelectedKeys(new Set(filteredAssets.map((item) => normalizeKey(item.path))));
        anchorKeyRef.current = normalizeKey(filteredAssets[0].path);
        return;
      }

      if (e.key === 'Escape' && selectedKeys.size > 0) {
        e.preventDefault();
        setSelectedKeys(new Set());
        anchorKeyRef.current = null;
        return;
      }

      if (e.key !== 'Delete' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (selectedKeys.size === 0) return;

      const targets = filteredAssets
        .filter((item) => selectedKeys.has(normalizeKey(item.path)))
        .map((item) => item.path);

      if (targets.length === 0) return;

      e.preventDefault();
      setSelectedKeys(new Set());
      anchorKeyRef.current = null;
      onRemoveAssets(targets);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTab, collapsed, filteredAssets, onRemoveAssets, selectedKeys]);

  // 点击外部或按 Esc 关闭资产栏右键上下文菜单
  useEffect(() => {
    if (!contextMenu) return;
    const handleClose = (e: MouseEvent) => {
      if (
        contextMenuRef.current &&
        !contextMenuRef.current.contains(e.target as Node)
      ) {
        setContextMenu(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('mousedown', handleClose);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleClose);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [contextMenu]);

  // 点击外部或按 Esc 关闭排序下拉菜单
  useEffect(() => {
    if (!sortMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        sortMenuRef.current &&
        !sortMenuRef.current.contains(e.target as Node)
      ) {
        setSortMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSortMenuOpen(false);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [sortMenuOpen]);

  const currentSortOption =
    SORT_OPTIONS.find((opt) => opt.mode === assetSortMode) || SORT_OPTIONS[1];

  // 获取当前选中的有序资产路径列表（按列表展示顺序）
  const selectedOrderedPaths = useMemo(() => {
    if (selectedKeys.size === 0) return [];
    return filteredAssets
      .filter((item) => selectedKeys.has(normalizeKey(item.path)))
      .map((item) => item.path);
  }, [filteredAssets, selectedKeys]);

  // 资产卡片点击：普通单选 / Shift 首尾连续区间选 / Ctrl(Cmd) 加减选
  const handleCardClick = (
    e: React.MouseEvent,
    item: ImageAsset,
    idx: number
  ) => {
    e.stopPropagation();
    const key = normalizeKey(item.path);

    if (e.shiftKey) {
      const anchorKey = anchorKeyRef.current;
      const anchorIdx = anchorKey
        ? filteredAssets.findIndex((a) => normalizeKey(a.path) === anchorKey)
        : -1;
      const fromIdx = anchorIdx >= 0 ? anchorIdx : idx;
      const start = Math.min(fromIdx, idx);
      const end = Math.max(fromIdx, idx);

      setSelectedKeys((prev) => {
        const next = e.ctrlKey || e.metaKey ? new Set(prev) : new Set<string>();
        for (let i = start; i <= end; i++) {
          next.add(normalizeKey(filteredAssets[i].path));
        }
        return next;
      });
      if (anchorIdx < 0) {
        anchorKeyRef.current = key;
      }
      return;
    }

    if (e.ctrlKey || e.metaKey) {
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        if (next.has(key)) {
          next.delete(key);
        } else {
          next.add(key);
        }
        return next;
      });
      anchorKeyRef.current = key;
      return;
    }

    setSelectedKeys(new Set([key]));
    anchorKeyRef.current = key;
  };

  // 计算虚拟网格 / 虚拟横向胶片条的可视区间（支持数千张图零卡顿）
  const virtualCalc = useMemo(() => {
    const total = filteredAssets.length;
    const pad = 20;
    const innerW = Math.max(120, bodySize.width - pad);
    const innerH = Math.max(100, bodySize.height - pad);

    if (isHorizontal) {
      const stride = HORIZ_CARD_W + GAP;
      const totalWidth = Math.max(0, total * stride - GAP);
      const startIndex = Math.max(0, Math.floor(scrollPos.left / stride) - 4);
      const visibleCount = Math.ceil(innerW / stride) + 9;
      const endIndex = Math.min(total, startIndex + visibleCount);
      return {
        mode: 'horizontal' as const,
        totalWidth,
        totalHeight: innerH,
        cols: 1,
        cardW: HORIZ_CARD_W,
        cardH: innerH,
        startIndex,
        endIndex,
      };
    }

    const cols = Math.max(1, Math.floor((innerW + GAP) / (122 + GAP)));
    const cardW = (innerW - (cols - 1) * GAP) / cols;
    const cardH = Math.round(cardW * 0.625 + 46);
    const rowStride = cardH + GAP;
    const totalRows = Math.ceil(total / cols);
    const totalHeight = Math.max(0, totalRows * rowStride - GAP);

    const startRow = Math.max(0, Math.floor(scrollPos.top / rowStride) - 2);
    const visibleRows = Math.ceil(innerH / rowStride) + 5;
    const endRow = Math.min(totalRows, startRow + visibleRows);

    return {
      mode: 'vertical' as const,
      totalWidth: innerW,
      totalHeight,
      cols,
      cardW,
      cardH,
      startIndex: startRow * cols,
      endIndex: Math.min(total, endRow * cols),
    };
  }, [filteredAssets.length, bodySize.width, bodySize.height, isHorizontal, scrollPos.left, scrollPos.top]);

  const historyImagesAssets = useMemo(() => {
    const map = new Map<string, ImageAsset>();
    for (const a of assets) {
      map.set(normalizeKey(a.path), a);
    }
    return imageHistory.map((p) => {
      const hit = map.get(normalizeKey(p));
      return (
        hit || {
          path: p,
          name: getBaseName(p),
          dir: '',
          size: 0,
          mtimeMs: 0,
          ext: '',
        }
      );
    });
  }, [assets, imageHistory]);

  const sizeStyle: React.CSSProperties = isHorizontal
    ? {
        height: collapsed ? 0 : size,
        minHeight: collapsed ? 0 : 172,
        width: '100%',
      }
    : {
        width: collapsed ? 0 : size,
        minWidth: collapsed ? 0 : 296,
        height: '100%',
      };

  const handleCardDragStart = (
    e: React.DragEvent,
    filePath: string,
    allowReorder = false
  ) => {
    e.dataTransfer.setData(INTERNAL_DRAG_MIME, filePath);
    e.dataTransfer.setData('text/plain', filePath);
    e.dataTransfer.effectAllowed = 'copyMove';
    onAssetDragStateChange(true);

    if (allowReorder) {
      const k = normalizeKey(filePath);
      const batchPaths =
        selectedKeys.has(k) && selectedOrderedPaths.length > 0
          ? selectedOrderedPaths
          : [filePath];
      draggingAssetPathsRef.current = batchPaths;
      setDraggingKeySet(new Set(batchPaths.map((p) => normalizeKey(p))));
    } else {
      draggingAssetPathsRef.current = [];
      setDraggingKeySet(new Set());
    }
  };

  const handleCardDragEnd = () => {
    onAssetDragStateChange(false);
    draggingAssetPathsRef.current = [];
    setDraggingKeySet(new Set());
    setReorderHint(null);
  };

  // 资产卡片内部拖拽插入排序：根据网格方向精准计算前插 / 后插指示线
  const handleAssetCardDragOver = (
    e: React.DragEvent<HTMLDivElement>,
    targetPath: string
  ) => {
    const draggingPaths = draggingAssetPathsRef.current;
    if (draggingPaths.length === 0) return;
    if (draggingPaths.some((p) => samePath(p, targetPath))) {
      if (reorderHint) setReorderHint(null);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';

    const rect = e.currentTarget.getBoundingClientRect();
    const axis: 'x' | 'y' =
      !isHorizontal && virtualCalc.cols === 1 ? 'y' : 'x';
    const placement: 'before' | 'after' =
      axis === 'y'
        ? e.clientY < rect.top + rect.height * 0.5
          ? 'before'
          : 'after'
        : e.clientX < rect.left + rect.width * 0.5
        ? 'before'
        : 'after';

    if (
      !reorderHint ||
      !samePath(reorderHint.targetPath, targetPath) ||
      reorderHint.placement !== placement ||
      reorderHint.axis !== axis
    ) {
      setReorderHint({ targetPath, placement, axis });
    }
  };

  const handleAssetCardDrop = (
    e: React.DragEvent<HTMLDivElement>,
    targetPath: string
  ) => {
    const draggingPaths = draggingAssetPathsRef.current;
    if (draggingPaths.length === 0) return;
    e.preventDefault();
    e.stopPropagation();

    const rect = e.currentTarget.getBoundingClientRect();
    const axis: 'x' | 'y' =
      !isHorizontal && virtualCalc.cols === 1 ? 'y' : 'x';
    const placement: 'before' | 'after' =
      axis === 'y'
        ? e.clientY < rect.top + rect.height * 0.5
          ? 'before'
          : 'after'
        : e.clientX < rect.left + rect.width * 0.5
        ? 'before'
        : 'after';

    const pathsCopy = [...draggingPaths];
    draggingAssetPathsRef.current = [];
    setDraggingKeySet(new Set());
    setReorderHint(null);
    onAssetDragStateChange(false);

    onReorderAssets(pathsCopy, targetPath, placement);
  };

  const isExternalFileDrag = (e: React.DragEvent): boolean => {
    const types = Array.from(e.dataTransfer.types || []);
    return types.includes('Files') && !types.includes(INTERNAL_DRAG_MIME);
  };

  const handleDockDragEnter = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    externalDragCounterRef.current += 1;
    setIsExternalDragOverDock(true);
  };

  const handleDockDragOver = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDockDragLeave = (e: React.DragEvent) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    externalDragCounterRef.current = Math.max(0, externalDragCounterRef.current - 1);
    if (externalDragCounterRef.current === 0) {
      setIsExternalDragOverDock(false);
    }
  };

  const handleDockDrop = (e: React.DragEvent) => {
    if (e.dataTransfer.getData(INTERNAL_DRAG_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    externalDragCounterRef.current = 0;
    setIsExternalDragOverDock(false);

    // 提取全部被多选拖入的本地文件/文件夹路径
    const rawFiles: File[] = [];
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      rawFiles.push(...Array.from(e.dataTransfer.files));
    } else if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      for (const item of Array.from(e.dataTransfer.items)) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) rawFiles.push(f);
        }
      }
    }

    const paths = Array.from(
      new Set(
        rawFiles
          .map((f) => window.api.getPathForFile(f))
          .filter((p): p is string => Boolean(p))
      )
    );

    if (paths.length > 0) {
      // 拖入多张图片时自动展示全部资产视图，确保新导入图片立即可见
      setActiveTab('assets');
      setSelectedDir('ALL');
      onDropExternalToDock(paths);
    }
  };

  return (
    <aside
      ref={dockRef}
      className={`asset-dock pos-${position} ${collapsed ? 'collapsed' : ''} ${
        isResizing ? 'resizing' : ''
      } ${isExternalDragOverDock ? 'external-drag-over' : ''}`}
      style={sizeStyle}
      onDragEnter={handleDockDragEnter}
      onDragOver={handleDockDragOver}
      onDragLeave={handleDockDragLeave}
      onDrop={handleDockDrop}
    >
      {!collapsed && (
        <div
          className={`dock-resizer pos-${position} ${isResizing ? 'active' : ''}`}
          onMouseDown={onStartResize}
          title="拖拽调整资产栏尺寸"
        >
          <button
            type="button"
            className={`dock-edge-collapse-btn pos-${position}`}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onToggleCollapsed();
            }}
            title="收起资产栏 (Ctrl+B)"
            aria-label="收起资产栏"
          >
            <svg width="10" height="10" viewBox="0 0 10 10">
              {position === 'left' && <polygon points="2.5,5 7.5,1.5 7.5,8.5" />}
              {position === 'right' && <polygon points="7.5,5 2.5,1.5 2.5,8.5" />}
              {position === 'top' && <polygon points="5,2.5 1.5,7.5 8.5,7.5" />}
              {position === 'bottom' && <polygon points="5,7.5 1.5,2.5 8.5,2.5" />}
            </svg>
          </button>
        </div>
      )}

      {/* 资产栏头部：拖拽抓手、资产/历史切换与资产排序下拉菜单 */}
      <div className="dock-header">
        <div className="dock-header-main">
          <div
            className="dock-drag-handle"
            onMouseDown={onStartDockDrag}
            title="按住拖拽可自由停靠至窗口上下左右四条边框"
          >
            <GripVertical size={15} />
          </div>

          <div className="dock-tabs">
            <button
              className={`dock-tab ${activeTab === 'assets' ? 'active' : ''}`}
              onClick={() => setActiveTab('assets')}
            >
              <Images size={13} />
              <span>资产</span>
              <span className="dock-count-badge">{assets.length}</span>
            </button>
            <button
              className={`dock-tab ${activeTab === 'history' ? 'active' : ''}`}
              onClick={() => setActiveTab('history')}
            >
              <Clock size={13} />
              <span>历史</span>
              <span className="dock-count-badge">{history.length}</span>
            </button>
          </div>
        </div>

        {activeTab === 'assets' && (
          <div className="sort-dropdown-wrap" ref={sortMenuRef}>
            <button
              type="button"
              className={`sort-trigger-btn ${sortMenuOpen ? 'active' : ''}`}
              onClick={() => setSortMenuOpen((prev) => !prev)}
              title={`当前排序：${currentSortOption.label}（点击切换排序类型）`}
            >
              <ArrowUpDown size={12} />
              <span>{currentSortOption.shortLabel}</span>
              <ChevronDown
                size={11}
                style={{
                  transform: sortMenuOpen ? 'rotate(180deg)' : 'none',
                  transition: 'transform 0.14s ease',
                }}
              />
            </button>

            {sortMenuOpen && (
              <div className="sort-dropdown-menu">
                <div className="sort-dropdown-title">图片排序方式</div>
                {SORT_OPTIONS.map((opt) => {
                  const active = opt.mode === assetSortMode;
                  return (
                    <button
                      key={opt.mode}
                      type="button"
                      className={`sort-dropdown-item ${active ? 'active' : ''}`}
                      onClick={() => {
                        onChangeAssetSortMode(opt.mode);
                        setSortMenuOpen(false);
                      }}
                    >
                      <span>{opt.label}</span>
                      {active && <Check size={13} className="sort-check-icon" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 资产视图（带虚拟滚动 + sharp 极速缩略图缓存） */}
      {activeTab === 'assets' && (
        <>
          <div className="dock-subbar">
            <div className="search-box">
              <Search size={13} color="var(--text-muted)" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="筛选文件名..."
              />
              {searchQuery && (
                <button
                  className="dir-chip-remove"
                  onClick={() => setSearchQuery('')}
                >
                  <X size={11} />
                </button>
              )}
            </div>

            <button
              className="mini-action-btn"
              onClick={onAddDirectory}
              title="添加并实时热监听文件夹"
            >
              <FolderPlus size={13} />
              目录
            </button>
            <button
              className="mini-action-btn"
              onClick={onAddImages}
              title="导入一张或多张图片（支持 PNG/JPG/WebP/TIFF/PSD/HDR）"
            >
              <ImagePlus size={13} />
              图片
            </button>
          </div>

          {directories.length > 0 && (
            <div className="dir-chips-bar">
              <button
                className={`dir-chip ${selectedDir === 'ALL' ? 'active' : ''}`}
                onClick={() => setSelectedDir('ALL')}
              >
                全部 ({assets.length})
              </button>
              {directories.map((dir) => {
                const count = assets.filter((a) => samePath(a.dir, dir)).length;
                return (
                  <div
                    key={dir}
                    className={`dir-chip ${samePath(selectedDir, dir) ? 'active' : ''}`}
                    onClick={() => setSelectedDir(dir)}
                    title={dir}
                  >
                    <FolderOpen size={11} />
                    <span>
                      {getBaseName(dir)} ({count})
                    </span>
                    <button
                      className="dir-chip-remove"
                      title="移除此目录"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (samePath(selectedDir, dir)) setSelectedDir('ALL');
                        onRemoveDirectory(dir);
                      }}
                    >
                      <X size={10} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {selectedKeys.size > 0 && (
            <div className="asset-selection-bar">
              <span>
                已选 <strong>{selectedKeys.size}</strong> 项 · <kbd>Delete</kbd> 移除
              </span>
              <div className="asset-selection-actions">
                {selectedOrderedPaths.length >= 2 &&
                  selectedOrderedPaths.length % 2 === 0 && (
                    <button
                      type="button"
                      className="asset-selection-pair-btn"
                      onClick={() => {
                        onAutoPairGroups(selectedOrderedPaths);
                        setSelectedKeys(new Set());
                        anchorKeyRef.current = null;
                      }}
                      title={`按顺序自动拆分为 ${selectedOrderedPaths.length / 2} 组对比`}
                    >
                      <Layers size={11} />
                      拆为 {selectedOrderedPaths.length / 2} 组
                    </button>
                  )}
                <button
                  type="button"
                  className="asset-selection-clear"
                  onClick={() => {
                    setSelectedKeys(new Set());
                    anchorKeyRef.current = null;
                  }}
                  title="取消选中 (Esc)"
                >
                  <X size={11} />
                </button>
              </div>
            </div>
          )}

          <div
            ref={bodyRef}
            className="dock-body"
            onClick={() => {
              if (selectedKeys.size > 0) {
                setSelectedKeys(new Set());
                anchorKeyRef.current = null;
              }
            }}
            onScroll={(e) => {
              const t = e.currentTarget;
              setScrollPos({ top: t.scrollTop, left: t.scrollLeft });
            }}
          >
            {filteredAssets.length === 0 ? (
              <div className="empty-dock-hint">
                <Images size={24} strokeWidth={1.5} />
                <div>
                  {assets.length === 0
                    ? '暂无资产图片，点击上方“目录/图片”添加，或直接拖入文件'
                    : '没有匹配的搜索结果'}
                </div>
              </div>
            ) : (
              <div
                className="virtual-canvas-stage"
                style={{
                  position: 'relative',
                  width:
                    virtualCalc.mode === 'horizontal'
                      ? virtualCalc.totalWidth
                      : '100%',
                  height:
                    virtualCalc.mode === 'vertical'
                      ? virtualCalc.totalHeight
                      : '100%',
                }}
              >
                {filteredAssets
                  .slice(virtualCalc.startIndex, virtualCalc.endIndex)
                  .map((item, localIdx) => {
                    const idx = virtualCalc.startIndex + localIdx;
                    const ver = fileVersions[normalizeKey(item.path)] || 0;
                    const thumbUrl = buildThumbUrl(item.path, ver, 320);
                    const isLeft = samePath(leftImage, item.path);
                    const isRight = samePath(rightImage, item.path);
                    const itemKey = normalizeKey(item.path);
                    const isSelected = selectedKeys.has(itemKey);
                    const isBeingDragged = draggingKeySet.has(itemKey);
                    const dropClass =
                      reorderHint && samePath(reorderHint.targetPath, item.path)
                        ? `drop-${reorderHint.placement}-${reorderHint.axis}`
                        : '';

                    const cardStyle: React.CSSProperties =
                      virtualCalc.mode === 'horizontal'
                        ? {
                            position: 'absolute',
                            top: 0,
                            left: idx * (HORIZ_CARD_W + GAP),
                            width: HORIZ_CARD_W,
                            height: '100%',
                          }
                        : {
                            position: 'absolute',
                            top:
                              Math.floor(idx / virtualCalc.cols) *
                              (virtualCalc.cardH + GAP),
                            left:
                              (idx % virtualCalc.cols) *
                              (virtualCalc.cardW + GAP),
                            width: virtualCalc.cardW,
                            height: virtualCalc.cardH,
                          };

                    return (
                      <div
                        key={item.path}
                        data-asset-path={item.path}
                        style={cardStyle}
                        className={`asset-card ${isLeft ? 'is-left' : ''} ${
                          isRight ? 'is-right' : ''
                        } ${isSelected ? 'is-selected' : ''} ${
                          isBeingDragged ? 'is-reordering' : ''
                        } ${dropClass}`}
                        draggable
                        onClick={(e) => handleCardClick(e, item, idx)}
                        onDragStart={(e) => handleCardDragStart(e, item.path, true)}
                        onDragOver={(e) => handleAssetCardDragOver(e, item.path)}
                        onDragLeave={() => {
                          if (
                            reorderHint &&
                            samePath(reorderHint.targetPath, item.path)
                          ) {
                            setReorderHint(null);
                          }
                        }}
                        onDrop={(e) => handleAssetCardDrop(e, item.path)}
                        onDragEnd={handleCardDragEnd}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          const k = normalizeKey(item.path);
                          if (!selectedKeys.has(k)) {
                            setSelectedKeys(new Set([k]));
                            anchorKeyRef.current = k;
                          }
                          const menuW = 246;
                          const menuH = 196;
                          const x = Math.min(e.clientX, window.innerWidth - menuW - 8);
                          const y = Math.min(e.clientY, window.innerHeight - menuH - 8);
                          setContextMenu({
                            x: Math.max(8, x),
                            y: Math.max(8, y),
                            targetPath: item.path,
                          });
                        }}
                        title={`${item.path}\n单击选中 · Shift 连选 · Ctrl 加减选 · Ctrl+A 全选 · 按 Delete 移除\n在资产栏内拖拽可插队重新排序 · 拖至画布左/右区直接对比`}
                      >
                        <div className="asset-thumb-box" style={{ flex: 1, minHeight: 0, aspectRatio: 'auto' }}>
                          {thumbUrl && (
                            <img
                              src={thumbUrl}
                              alt={item.name}
                              className="asset-thumb"
                              decoding="async"
                              loading="lazy"
                            />
                          )}
                          {(isLeft || isRight) && (
                            <div className="asset-slot-badges">
                              {isLeft && <span className="asset-slot-pill left">图1</span>}
                              {isRight && (
                                <span className="asset-slot-pill right">图2</span>
                              )}
                            </div>
                          )}
                          {isSelected && (
                            <div className="asset-selected-check" aria-hidden="true">
                              <Check size={11} strokeWidth={3} />
                            </div>
                          )}
                          <div className="asset-hover-actions">
                            <button
                              className="slot-assign-btn left"
                              onClick={(e) => {
                                e.stopPropagation();
                                onAssignSlot('left', item.path);
                              }}
                            >
                              设为图1
                            </button>
                            <button
                              className="slot-assign-btn right"
                              onClick={(e) => {
                                e.stopPropagation();
                                onAssignSlot('right', item.path);
                              }}
                            >
                              设为图2
                            </button>
                          </div>
                        </div>
                        <div className="asset-info">
                          <div className="asset-name">{item.name}</div>
                          <div className="asset-meta-line">
                            <span>{item.ext.replace('.', '').toUpperCase()}</span>
                            <span>{formatBytes(item.size)}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
        </>
      )}

      {/* 多图历史记录视图 */}
      {activeTab === 'history' && (
        <>
          <div className="dock-subbar" style={{ justifyContent: 'space-between' }}>
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              点击比对组可一键恢复，或拖拽单图替换
            </span>
            {history.length > 0 && (
              <button
                className="mini-action-btn"
                onClick={onClearHistory}
                title="清空比对历史"
              >
                <Trash2 size={12} />
                清空
              </button>
            )}
          </div>

          <div className="dock-body">
            {history.length === 0 && historyImagesAssets.length === 0 ? (
              <div className="empty-dock-hint">
                <Clock size={24} strokeWidth={1.5} />
                <div>比对过的图片与组合会自动记录在这里</div>
              </div>
            ) : (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14,
                  height: isHorizontal ? '100%' : 'auto',
                }}
              >
                {history.length > 0 && (
                  <div
                    className={`history-list ${isHorizontal ? 'horizontal' : 'vertical'}`}
                  >
                    {history.map((pair) => {
                      const lUrl = pair.leftImage
                        ? buildThumbUrl(
                            pair.leftImage,
                            fileVersions[normalizeKey(pair.leftImage)] || 0,
                            240
                          )
                        : null;
                      const rUrl = pair.rightImage
                        ? buildThumbUrl(
                            pair.rightImage,
                            fileVersions[normalizeKey(pair.rightImage)] || 0,
                            240
                          )
                        : null;
                      return (
                        <div
                          key={pair.id}
                          className="history-pair-card"
                          onClick={() => onRestoreHistoryPair(pair)}
                          title="点击立即恢复此组图 1 / 图 2 比对"
                        >
                          <div className="history-pair-thumbs">
                            <div
                              className="history-thumb-slot"
                              draggable={Boolean(pair.leftImage)}
                              onDragStart={(e) => {
                                if (pair.leftImage) {
                                  e.stopPropagation();
                                  handleCardDragStart(e, pair.leftImage);
                                }
                              }}
                              onDragEnd={handleCardDragEnd}
                            >
                              {lUrl ? (
                                <img src={lUrl} alt="图1" decoding="async" loading="lazy" />
                              ) : (
                                <div className="history-thumb-empty">空图1</div>
                              )}
                            </div>
                            <div
                              className="history-thumb-slot"
                              draggable={Boolean(pair.rightImage)}
                              onDragStart={(e) => {
                                if (pair.rightImage) {
                                  e.stopPropagation();
                                  handleCardDragStart(e, pair.rightImage);
                                }
                              }}
                              onDragEnd={handleCardDragEnd}
                            >
                              {rUrl ? (
                                <img src={rUrl} alt="图2" decoding="async" loading="lazy" />
                              ) : (
                                <div className="history-thumb-empty">空图2</div>
                              )}
                            </div>
                          </div>
                          <div className="history-pair-footer">
                            <span className="history-pair-names">
                              {pair.leftImage ? getBaseName(pair.leftImage) : '-'} ⇄{' '}
                              {pair.rightImage ? getBaseName(pair.rightImage) : '-'}
                            </span>
                            <span style={{ color: 'var(--text-muted)', flexShrink: 0 }}>
                              {formatTime(pair.timestamp)}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {!isHorizontal && historyImagesAssets.length > 0 && (
                  <div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--text-muted)',
                        marginBottom: 8,
                        fontWeight: 500,
                      }}
                    >
                      最近使用过的单图（可拖拽或一键切换）
                    </div>
                    <div className="asset-grid vertical">
                      {historyImagesAssets.map((item) => {
                        const ver = fileVersions[normalizeKey(item.path)] || 0;
                        const thumbUrl = buildThumbUrl(item.path, ver, 240);
                        return (
                          <div
                            key={item.path}
                            className="asset-card"
                            draggable
                            onDragStart={(e) => handleCardDragStart(e, item.path)}
                            onDragEnd={handleCardDragEnd}
                          >
                            <div className="asset-thumb-box">
                              {thumbUrl && (
                                <img
                                  src={thumbUrl}
                                  alt={item.name}
                                  className="asset-thumb"
                                  decoding="async"
                                  loading="lazy"
                                />
                              )}
                              <div className="asset-hover-actions">
                                <button
                                  className="slot-assign-btn left"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onAssignSlot('left', item.path);
                                  }}
                                >
                                  图1
                                </button>
                                <button
                                  className="slot-assign-btn right"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onAssignSlot('right', item.path);
                                  }}
                                >
                                  图2
                                </button>
                              </div>
                            </div>
                            <div className="asset-info">
                              <div className="asset-name">{item.name}</div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
      {/* 资产栏右键上下文菜单（支持偶数多选一键拆分为多组对比） */}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          className="asset-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {selectedOrderedPaths.length >= 2 &&
            selectedOrderedPaths.length % 2 === 0 && (
              <>
                <button
                  type="button"
                  className="menu-item context-highlight-item"
                  onClick={() => {
                    const list = [...selectedOrderedPaths];
                    setContextMenu(null);
                    setSelectedKeys(new Set());
                    anchorKeyRef.current = null;
                    onAutoPairGroups(list);
                  }}
                >
                  <span className="menu-item-left">
                    <Layers size={14} />
                    按顺序自动拆分为 {selectedOrderedPaths.length / 2} 组对比
                  </span>
                </button>
                <div className="menu-divider" />
              </>
            )}

          {selectedOrderedPaths.length <= 1 && (
            <>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  const p = contextMenu.targetPath;
                  setContextMenu(null);
                  onAssignSlot('left', p);
                }}
              >
                <span className="menu-item-left">
                  <SplitSquareHorizontal size={14} />
                  设为当前组 图 1
                </span>
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  const p = contextMenu.targetPath;
                  setContextMenu(null);
                  onAssignSlot('right', p);
                }}
              >
                <span className="menu-item-left">
                  <SplitSquareHorizontal size={14} />
                  设为当前组 图 2
                </span>
              </button>
              <div className="menu-divider" />
            </>
          )}

          <button
            type="button"
            className="menu-item"
            onClick={() => {
              const p = contextMenu.targetPath;
              setContextMenu(null);
              window.api.revealInExplorer(p);
            }}
          >
            <span className="menu-item-left">
              <FolderOpen size={14} />
              在文件资源管理器中显示
            </span>
          </button>

          <button
            type="button"
            className="menu-item context-danger-item"
            onClick={() => {
              const targets =
                selectedOrderedPaths.length > 0
                  ? [...selectedOrderedPaths]
                  : [contextMenu.targetPath];
              setContextMenu(null);
              setSelectedKeys(new Set());
              anchorKeyRef.current = null;
              onRemoveAssets(targets);
            }}
          >
            <span className="menu-item-left">
              <Trash2 size={14} />
              {selectedOrderedPaths.length > 1
                ? `从项目移除选中的 ${selectedOrderedPaths.length} 张图`
                : '从项目资产栏移除（不删原图）'}
            </span>
          </button>
        </div>
      )}

      {/* 外部多选文件拖入资产栏时的投放提示层 */}
      {!collapsed && isExternalDragOverDock && (
        <div className="dock-external-drop-overlay">
          <div className="dock-external-drop-card">
            <ImagePlus size={22} strokeWidth={1.8} />
            <div className="dock-external-drop-title">释放以批量添加到资产栏</div>
            <div className="dock-external-drop-sub">支持同时拖入多张图片或文件夹</div>
          </div>
        </div>
      )}
    </aside>
  );
};
