import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AnnotationTool,
  AssetSortMode,
  CompareGroup,
  DockPosition,
  GroupReviewData,
  HistoryPair,
  ImageAsset,
  ProjectFileData,
  RecentProject,
  RedlineStroke,
  ReviewPin,
  ReviewSeverity,
  ReviewStatus,
  ReviewTarget,
  ToastItem,
} from './types';
import { formatBytes, getBaseName, normalizeKey, samePath } from './utils';
import {
  buildReviewChecklistText,
  getGroupReview,
  loadSavedReviewTags,
  saveReviewTags,
} from './reviewConstants';
import { TitleBar } from './components/TitleBar';
import { CompareViewport } from './components/CompareViewport';
import { AssetDock } from './components/AssetDock';
import { DockDropOverlay } from './components/DockDropOverlay';
import { MissingResourcesModal } from './components/MissingResourcesModal';
import { ExportModal } from './components/ExportModal';
import { ApiModal } from './components/ApiModal';
import { ReviewDrawer } from './components/ReviewDrawer';

const MAX_HISTORY_PAIRS = 40;
const MAX_IMAGE_HISTORY = 30;
const MAX_COMPARE_GROUPS = 12;

function createEmptyCompareGroup(
  leftImage: string | null = null,
  rightImage: string | null = null,
  splitPosition = 50
): CompareGroup {
  return {
    id: `grp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    leftImage,
    rightImage,
    splitPosition,
  };
}

function defaultSizeForDock(pos: DockPosition): number {
  return pos === 'left' || pos === 'right' ? 304 : 226;
}

export default function App() {
  // 工程元数据
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [projectName, setProjectName] = useState<string>('未命名比对工程');
  const [isDirty, setIsDirty] = useState(false);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);

  // 核心比对状态（最多支持 12 组图片对比，每组独立保存图1/图2/中线位置）
  const [compareGroups, setCompareGroups] = useState<CompareGroup[]>(() => [
    createEmptyCompareGroup(),
  ]);
  const [activeGroupIndex, setActiveGroupIndex] = useState<number>(0);
  const [showCheckerboard, setShowCheckerboard] = useState<boolean>(false);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');

  const safeActiveIndex = Math.max(
    0,
    Math.min(activeGroupIndex, compareGroups.length - 1)
  );
  const currentGroup = compareGroups[safeActiveIndex] || compareGroups[0];
  const leftImage = currentGroup?.leftImage ?? null;
  const rightImage = currentGroup?.rightImage ?? null;
  const splitPosition =
    typeof currentGroup?.splitPosition === 'number'
      ? currentGroup.splitPosition
      : 50;

  // 资产、目录、排序与多图历史记录
  const [directories, setDirectories] = useState<string[]>([]);
  const [pinnedFiles, setPinnedFiles] = useState<string[]>([]);
  const [excludedFiles, setExcludedFiles] = useState<string[]>([]);
  const [assetSortMode, setAssetSortMode] = useState<AssetSortMode>('mtime-desc');
  const [customAssetOrder, setCustomAssetOrder] = useState<string[]>([]);
  const [assetsMap, setAssetsMap] = useState<Record<string, ImageAsset>>({});
  const [history, setHistory] = useState<HistoryPair[]>([]);
  const [imageHistory, setImageHistory] = useState<string[]>([]);

  // 热更新版本号与闪烁反馈
  const [fileVersions, setFileVersions] = useState<Record<string, number>>({});
  const [recentHotReloadSide, setRecentHotReloadSide] = useState<
    'left' | 'right' | 'both' | null
  >(null);

  // 资产栏四边停靠布局
  const [dockPosition, setDockPosition] = useState<DockPosition>('right');
  const [dockSize, setDockSize] = useState<number>(304);
  const [dockCollapsed, setDockCollapsed] = useState<boolean>(false);
  const [isResizingDock, setIsResizingDock] = useState<boolean>(false);
  const [isAssetDraggingGlobal, setIsAssetDraggingGlobal] = useState(false);

  // 自由拖拽停靠状态
  const [dockDragState, setDockDragState] = useState<{
    active: boolean;
    target: DockPosition;
    pointer: { x: number; y: number };
  } | null>(null);

  // 缺失资源重连弹窗状态
  const [missingResources, setMissingResources] = useState<{
    files: string[];
    dirs: string[];
  }>({ files: [], dirs: [] });

  // 导出审片拼接图与滑块视频弹窗
  const [exportModalState, setExportModalState] = useState<{
    open: boolean;
    tab: 'images' | 'video';
  }>({ open: false, tab: 'images' });

  // 本地免 MCP AI API 与专属 Skill 管理弹窗
  const [apiModalOpen, setApiModalOpen] = useState(false);

  // P0 美术审核批注与反馈抽屉状态
  const [annotationBarOpen, setAnnotationBarOpen] = useState(false);
  const [activeTool, setActiveTool] = useState<AnnotationTool>('pin');
  const [annotationTarget, setAnnotationTarget] = useState<ReviewTarget>('left');
  const [customReviewTags, setCustomReviewTags] = useState<string[]>(() =>
    loadSavedReviewTags()
  );
  const [showAnnotations, setShowAnnotations] = useState(true);
  const [reviewDrawerOpen, setReviewDrawerOpen] = useState(false);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [focusPinSignal, setFocusPinSignal] = useState<{
    pin: ReviewPin;
    nonce: number;
  } | null>(null);

  const hasBothImages = Boolean(leftImage && rightImage);

  const handleChangeCustomReviewTags = useCallback((nextTags: string[]) => {
    setCustomReviewTags(nextTags);
    saveReviewTags(nextTags);
    setIsDirty(true);
  }, []);

  const currentReview = useMemo(
    () => getGroupReview(currentGroup),
    [currentGroup]
  );

  // Toast 通知
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const prevDockRectRef = useRef<DOMRect | null>(null);
  const leftImageRef = useRef<string | null>(leftImage);
  const rightImageRef = useRef<string | null>(rightImage);
  const activeGroupIndexRef = useRef<number>(safeActiveIndex);
  const excludedFilesRef = useRef<string[]>(excludedFiles);
  const assetsListRef = useRef<ImageAsset[]>([]);
  const hotFlashTimerRef = useRef<number | null>(null);

  useEffect(() => {
    leftImageRef.current = leftImage;
  }, [leftImage]);

  useEffect(() => {
    rightImageRef.current = rightImage;
  }, [rightImage]);

  useEffect(() => {
    activeGroupIndexRef.current = safeActiveIndex;
  }, [safeActiveIndex]);

  useEffect(() => {
    excludedFilesRef.current = excludedFiles;
  }, [excludedFiles]);

  const pushToast = useCallback(
    (text: string, type: ToastItem['type'] = 'info') => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, text, type }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 2800);
    },
    []
  );

  // 更新当前激活对比组的字段（保证单源同步）
  const updateActiveGroup = useCallback(
    (updater: (group: CompareGroup) => CompareGroup) => {
      const idx = activeGroupIndexRef.current;
      setCompareGroups((prev) =>
        prev.map((g, i) => (i === idx ? updater(g) : g))
      );
    },
    []
  );

  const setLeftImage = useCallback(
    (next: string | null) => {
      updateActiveGroup((g) => ({ ...g, leftImage: next }));
    },
    [updateActiveGroup]
  );

  const setRightImage = useCallback(
    (next: string | null) => {
      updateActiveGroup((g) => ({ ...g, rightImage: next }));
    },
    [updateActiveGroup]
  );

  const setSplitPosition = useCallback(
    (next: number) => {
      updateActiveGroup((g) => ({ ...g, splitPosition: next }));
      setIsDirty(true);
    },
    [updateActiveGroup]
  );

  // ---------- P0 美术审核反馈数据操作 ----------
  const updateActiveReview = useCallback(
    (updater: (rev: GroupReviewData) => GroupReviewData) => {
      updateActiveGroup((g) => {
        const cur = getGroupReview(g);
        return {
          ...g,
          review: {
            ...updater(cur),
            updatedAt: Date.now(),
          },
        };
      });
      setIsDirty(true);
    },
    [updateActiveGroup]
  );

  const handleChangeReviewStatus = useCallback(
    (status: ReviewStatus) => {
      updateActiveReview((rev) => ({ ...rev, status }));
    },
    [updateActiveReview]
  );

  const handleCreatePin = useCallback(
    (x: number, y: number, target: ReviewTarget = 'left'): ReviewPin => {
      const existingPins = getGroupReview(compareGroups[activeGroupIndexRef.current]).pins;
      const nextNumber =
        existingPins.reduce((max, p) => Math.max(max, p.number || 0), 0) + 1;
      const created: ReviewPin = {
        id: `pin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        number: nextNumber,
        x,
        y,
        target,
        text: '',
        severity: 'major',
        tags: [],
        resolved: false,
        createdAt: Date.now(),
      };
      updateActiveReview((rev) => ({
        ...rev,
        status: rev.status === 'pending' ? 'changes_requested' : rev.status,
        pins: [...rev.pins, created],
      }));
      setSelectedPinId(created.id);
      return created;
    },
    [compareGroups, updateActiveReview]
  );

  const handleUpdatePin = useCallback(
    (
      pinId: string,
      patch: Partial<
        Pick<
          ReviewPin,
          'text' | 'severity' | 'tags' | 'resolved' | 'x' | 'y' | 'target' | 'aiGenerated'
        >
      >
    ) => {
      updateActiveReview((rev) => ({
        ...rev,
        pins: rev.pins.map((p) => (p.id === pinId ? { ...p, ...patch } : p)),
      }));
    },
    [updateActiveReview]
  );

  const handleToggleResolvePin = useCallback(
    (pinId: string) => {
      updateActiveReview((rev) => ({
        ...rev,
        pins: rev.pins.map((p) =>
          p.id === pinId ? { ...p, resolved: !p.resolved } : p
        ),
      }));
    },
    [updateActiveReview]
  );

  const handleDeletePin = useCallback(
    (pinId: string) => {
      updateActiveReview((rev) => ({
        ...rev,
        pins: rev.pins.filter((p) => p.id !== pinId),
      }));
      setSelectedPinId((prev) => (prev === pinId ? null : prev));
    },
    [updateActiveReview]
  );

  const handleAddStroke = useCallback(
    (stroke: RedlineStroke) => {
      updateActiveReview((rev) => ({
        ...rev,
        strokes: [...rev.strokes, stroke],
      }));
    },
    [updateActiveReview]
  );

  const handleUndoStroke = useCallback(() => {
    updateActiveReview((rev) => {
      if (rev.strokes.length === 0) return rev;
      return {
        ...rev,
        strokes: rev.strokes.slice(0, -1),
      };
    });
  }, [updateActiveReview]);

  const handleClearStrokes = useCallback(() => {
    updateActiveReview((rev) => ({ ...rev, strokes: [] }));
    pushToast('已清空当前组红笔涂鸦', 'info');
  }, [pushToast, updateActiveReview]);

  const handleFocusPin = useCallback((pin: ReviewPin) => {
    setSelectedPinId(pin.id);
    setShowAnnotations(true);
    setFocusPinSignal({ pin, nonce: Date.now() });
  }, []);

  const handleCopyReviewChecklist = useCallback(
    async (scope: 'current' | 'all') => {
      const text = buildReviewChecklistText(
        projectName,
        compareGroups,
        scope === 'current' ? safeActiveIndex : undefined
      );
      try {
        await navigator.clipboard.writeText(text);
        pushToast('已复制结构化美术反馈清单到剪贴板', 'success');
      } catch {
        pushToast('复制失败，请重试', 'error');
      }
    },
    [compareGroups, projectName, pushToast, safeActiveIndex]
  );

  const handleExportReviewFeedbackPng = useCallback(
    async (scope: 'current' | 'all') => {
      const targetGroups =
        scope === 'current'
          ? [
              {
                index: safeActiveIndex,
                name: currentGroup?.name?.trim() || `第 ${safeActiveIndex + 1} 组`,
                leftImage: currentGroup?.leftImage ?? null,
                rightImage: currentGroup?.rightImage ?? null,
                splitPosition,
                review: currentReview,
              },
            ]
          : compareGroups
              .map((g, idx) => ({
                index: idx,
                name: g.name?.trim() || `第 ${idx + 1} 组`,
                leftImage: g.leftImage,
                rightImage: g.rightImage,
                splitPosition: g.splitPosition,
                review: getGroupReview(g),
              }))
              .filter((g) => g.leftImage || g.rightImage);

      if (targetGroups.length === 0) {
        pushToast('没有可导出的对比图', 'warning');
        return;
      }

      pushToast('正在渲染高清带批注反馈图 (PNG)...', 'info');
      const res = await window.api.exportReviewFeedbackPng({
        projectName,
        scope,
        groups: targetGroups,
      });
      if (res.canceled) return;
      if (res.ok) {
        pushToast(
          res.outputDir
            ? `已批量导出 ${res.exportedCount || 0} 张审核反馈图`
            : `已导出审核反馈图：${res.filePath ? getBaseName(res.filePath) : ''}`,
          'success'
        );
        if (res.filePath) {
          window.api.revealInExplorer(res.filePath);
        } else if (res.outputDir) {
          window.api.openFolderPath(res.outputDir);
        }
      } else if (res.error) {
        pushToast(res.error, 'error');
      }
    },
    [compareGroups, currentGroup, currentReview, projectName, pushToast, safeActiveIndex, splitPosition]
  );

  const handleExportReviewHtmlReport = useCallback(async () => {
    const validGroups = compareGroups
      .map((g, idx) => ({
        index: idx,
        name: g.name?.trim() || `第 ${idx + 1} 组`,
        leftImage: g.leftImage,
        rightImage: g.rightImage,
        splitPosition: g.splitPosition,
        review: getGroupReview(g),
      }))
      .filter((g) => g.leftImage || g.rightImage);

    if (validGroups.length === 0) {
      pushToast('当前没有可导出的对比组', 'warning');
      return;
    }

    pushToast('正在打包与当前界面一致的只读交互式 HTML...', 'info');
    const res = await window.api.exportReviewHtmlReport({
      projectName,
      activeGroupIndex: safeActiveIndex,
      theme,
      showCheckerboard,
      showAnnotations,
      reviewDrawerOpen,
      dockPosition,
      dockSize,
      dockCollapsed,
      assetSortMode,
      directories,
      assets: assetsListRef.current,
      history,
      groups: validGroups,
    });
    if (res.canceled) return;
    if (res.ok) {
      pushToast(`交互式审片报告已导出（含 ${res.groupCount || 0} 组）`, 'success');
      if (res.filePath) window.api.revealInExplorer(res.filePath);
    } else if (res.error) {
      pushToast(res.error, 'error');
    }
  }, [
    assetSortMode,
    compareGroups,
    directories,
    dockCollapsed,
    dockPosition,
    dockSize,
    history,
    projectName,
    pushToast,
    reviewDrawerOpen,
    safeActiveIndex,
    showAnnotations,
    showCheckerboard,
    theme,
  ]);

  // 切换到上一组对比（自动清理离开的末尾空组）
  const handlePrevGroup = useCallback(() => {
    if (safeActiveIndex <= 0) return;
    const prevIdx = safeActiveIndex - 1;
    setCompareGroups((prev) => {
      const next = [...prev];
      while (
        next.length > prevIdx + 1 &&
        !next[next.length - 1].leftImage &&
        !next[next.length - 1].rightImage
      ) {
        next.pop();
      }
      return next;
    });
    setActiveGroupIndex(prevIdx);
    setIsDirty(true);
  }, [safeActiveIndex]);

  // 切换到下一组对比（若在末尾且当前组已有图片、且未达 12 组上限则自动新建下一组）
  const handleNextGroup = useCallback(() => {
    if (safeActiveIndex < compareGroups.length - 1) {
      setActiveGroupIndex(safeActiveIndex + 1);
      setIsDirty(true);
      return;
    }
    const hasCurrentImage = Boolean(currentGroup?.leftImage || currentGroup?.rightImage);
    if (!hasCurrentImage || compareGroups.length >= MAX_COMPARE_GROUPS) {
      return;
    }
    setCompareGroups((prev) => {
      if (prev.length >= MAX_COMPARE_GROUPS) return prev;
      return [...prev, createEmptyCompareGroup()];
    });
    setActiveGroupIndex(safeActiveIndex + 1);
    setIsDirty(true);
  }, [compareGroups.length, currentGroup, safeActiveIndex]);

  const canGoPrevGroup = safeActiveIndex > 0;
  const canGoNextGroup =
    safeActiveIndex < compareGroups.length - 1 ||
    (Boolean(leftImage || rightImage) && compareGroups.length < MAX_COMPARE_GROUPS);

  // 直接跳转到指定对比组
  const handleSelectGroup = useCallback(
    (index: number) => {
      if (index < 0 || index >= compareGroups.length) return;
      setActiveGroupIndex(index);
      setIsDirty(true);
    },
    [compareGroups.length]
  );

  // 手动新建一组空白对比（最多 12 组）
  const handleAddGroup = useCallback(() => {
    if (compareGroups.length >= MAX_COMPARE_GROUPS) return;
    const nextIdx = compareGroups.length;
    setCompareGroups((prev) =>
      prev.length >= MAX_COMPARE_GROUPS ? prev : [...prev, createEmptyCompareGroup()]
    );
    setActiveGroupIndex(nextIdx);
    setIsDirty(true);
  }, [compareGroups.length]);

  // 删除任意指定对比组（支持删中间组；若仅剩 1 组则清空该组）
  const handleDeleteGroup = useCallback(
    (index: number) => {
      if (index < 0 || index >= compareGroups.length) return;
      if (compareGroups.length <= 1) {
        setCompareGroups([createEmptyCompareGroup()]);
        setActiveGroupIndex(0);
        setIsDirty(true);
        return;
      }
      setCompareGroups((prev) => prev.filter((_, i) => i !== index));
      setActiveGroupIndex((prevIdx) => {
        if (index < prevIdx) return prevIdx - 1;
        if (index === prevIdx) return Math.max(0, Math.min(prevIdx, compareGroups.length - 2));
        return prevIdx;
      });
      setIsDirty(true);
    },
    [compareGroups.length]
  );

  // 重命名对比组
  const handleRenameGroup = useCallback((index: number, name: string) => {
    setCompareGroups((prev) =>
      prev.map((g, i) =>
        i === index ? { ...g, name: name || undefined } : g
      )
    );
    setIsDirty(true);
  }, []);

  // 拖拽调整对比组顺序（同步保持当前激活组内容不跳变）
  const handleReorderGroup = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (fromIndex === toIndex) return;
      setCompareGroups((prev) => {
        if (
          fromIndex < 0 ||
          fromIndex >= prev.length ||
          toIndex < 0 ||
          toIndex >= prev.length
        ) {
          return prev;
        }
        const activeId = prev[activeGroupIndexRef.current]?.id;
        const next = [...prev];
        const [moved] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, moved);
        if (activeId) {
          const newActiveIdx = next.findIndex((g) => g.id === activeId);
          if (newActiveIdx >= 0) {
            setActiveGroupIndex(newActiveIdx);
          }
        }
        return next;
      });
      setIsDirty(true);
    },
    []
  );

  // 主题同步
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // 资产列表（支持手动拖拽排序 + 修改时间 / 自然文件名 / 文件大小 / 格式等多种排序）
  const assetsList = useMemo(() => {
    const items = Object.values(assetsMap);
    const nameCollator = new Intl.Collator('zh-CN', {
      numeric: true,
      sensitivity: 'base',
    });

    if (assetSortMode === 'custom') {
      const orderIndex = new Map<string, number>();
      customAssetOrder.forEach((p, i) => {
        orderIndex.set(normalizeKey(p), i);
      });
      return items.sort((a, b) => {
        const ia = orderIndex.get(normalizeKey(a.path));
        const ib = orderIndex.get(normalizeKey(b.path));
        if (ia !== undefined && ib !== undefined) return ia - ib;
        if (ia !== undefined) return -1;
        if (ib !== undefined) return 1;
        return b.mtimeMs - a.mtimeMs;
      });
    }

    return items.sort((a, b) => {
      switch (assetSortMode) {
        case 'mtime-asc':
          return a.mtimeMs - b.mtimeMs || nameCollator.compare(a.name, b.name);
        case 'name-asc':
          return nameCollator.compare(a.name, b.name);
        case 'name-desc':
          return nameCollator.compare(b.name, a.name);
        case 'size-desc':
          return b.size - a.size || nameCollator.compare(a.name, b.name);
        case 'size-asc':
          return a.size - b.size || nameCollator.compare(a.name, b.name);
        case 'ext-asc': {
          const extCmp = a.ext.localeCompare(b.ext);
          return extCmp !== 0 ? extCmp : nameCollator.compare(a.name, b.name);
        }
        case 'mtime-desc':
        default:
          return b.mtimeMs - a.mtimeMs || nameCollator.compare(a.name, b.name);
      }
    });
  }, [assetsMap, assetSortMode, customAssetOrder]);

  assetsListRef.current = assetsList;

  // 切换资产排序方式
  const handleChangeAssetSortMode = useCallback(
    (mode: AssetSortMode) => {
      if (mode === 'custom' && customAssetOrder.length === 0) {
        setCustomAssetOrder(assetsList.map((a) => a.path));
      }
      setAssetSortMode(mode);
      setIsDirty(true);
    },
    [assetsList, customAssetOrder.length]
  );

  // 鼠标拖拽资产卡片进行位置插入重排（自动切入手动排序并固化顺序）
  const handleReorderAssets = useCallback(
    (
      draggedPaths: string[],
      targetPath: string,
      placement: 'before' | 'after'
    ) => {
      if (!draggedPaths.length || !targetPath) return;
      const draggedKeySet = new Set(draggedPaths.map((p) => normalizeKey(p)));
      const targetKey = normalizeKey(targetPath);
      if (draggedKeySet.has(targetKey)) return;

      const currentOrdered = assetsList.map((a) => a.path);
      const movingItems = currentOrdered.filter((p) =>
        draggedKeySet.has(normalizeKey(p))
      );
      if (movingItems.length === 0) return;

      const remaining = currentOrdered.filter(
        (p) => !draggedKeySet.has(normalizeKey(p))
      );
      const targetIdx = remaining.findIndex(
        (p) => normalizeKey(p) === targetKey
      );
      if (targetIdx < 0) return;

      const insertIdx = placement === 'before' ? targetIdx : targetIdx + 1;
      remaining.splice(insertIdx, 0, ...movingItems);

      setCustomAssetOrder(remaining);
      setAssetSortMode('custom');
      setIsDirty(true);
    },
    [assetsList]
  );

  // 添加资产到内存字典
  const mergeAssets = useCallback((items: ImageAsset[]) => {
    if (!items.length) return;
    setAssetsMap((prev) => {
      const next = { ...prev };
      for (const item of items) {
        next[normalizeKey(item.path)] = item;
      }
      return next;
    });
  }, []);

  // 记录比对组和单图历史
  const recordHistory = useCallback(
    (nextLeft: string | null, nextRight: string | null) => {
      const touched = [nextLeft, nextRight].filter((x): x is string => Boolean(x));
      if (touched.length > 0) {
        setImageHistory((prev) => {
          let list = [...prev];
          for (const p of touched) {
            list = [p, ...list.filter((item) => !samePath(item, p))];
          }
          return list.slice(0, MAX_IMAGE_HISTORY);
        });
      }

      if (nextLeft || nextRight) {
        setHistory((prev) => {
          const top = prev[0];
          if (
            top &&
            samePath(top.leftImage, nextLeft) &&
            samePath(top.rightImage, nextRight)
          ) {
            return prev;
          }
          const entry: HistoryPair = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            leftImage: nextLeft,
            rightImage: nextRight,
            timestamp: Date.now(),
          };
          return [entry, ...prev].slice(0, MAX_HISTORY_PAIRS);
        });
      }
    },
    []
  );

  // 资产栏偶数多选一键按顺序自动拆分为多组对比（上限 12 组）
  const handleAutoPairGroups = useCallback(
    (filePaths: string[]) => {
      const pairCount = Math.floor(filePaths.length / 2);
      if (pairCount <= 0) return;

      const createdPairs: CompareGroup[] = [];
      for (let i = 0; i < pairCount; i++) {
        createdPairs.push(
          createEmptyCompareGroup(filePaths[i * 2], filePaths[i * 2 + 1], 50)
        );
      }

      const isSingleEmpty =
        compareGroups.length === 1 &&
        !compareGroups[0].leftImage &&
        !compareGroups[0].rightImage;

      const baseGroups = isSingleEmpty ? [] : [...compareGroups];
      const availableSlots = MAX_COMPARE_GROUPS - baseGroups.length;
      if (availableSlots <= 0) {
        pushToast(`已达最大 ${MAX_COMPARE_GROUPS} 组上限，请先删除部分对比组`, 'warning');
        return;
      }

      const toAppend = createdPairs.slice(0, availableSlots);
      const startIndex = baseGroups.length;
      setCompareGroups([...baseGroups, ...toAppend]);
      setActiveGroupIndex(startIndex);
      setIsDirty(true);

      for (const pair of toAppend) {
        recordHistory(pair.leftImage, pair.rightImage);
      }

      pushToast(
        toAppend.length < createdPairs.length
          ? `已按顺序创建 ${toAppend.length} 组对比（达到 ${MAX_COMPARE_GROUPS} 组上限）`
          : `已按顺序自动拆分为 ${toAppend.length} 组对比`,
        'success'
      );
    },
    [compareGroups, pushToast, recordHistory]
  );

  // 分配左侧图1 / 右侧图2
  const assignSlot = useCallback(
    async (side: 'left' | 'right', filePath: string) => {
      setIsAssetDraggingGlobal(false);
      const nextLeft = side === 'left' ? filePath : leftImageRef.current;
      const nextRight = side === 'right' ? filePath : rightImageRef.current;

      if (side === 'left') {
        setLeftImage(filePath);
      } else {
        setRightImage(filePath);
      }
      setIsDirty(true);
      recordHistory(nextLeft, nextRight);

      // 确保该文件也在资产池中有记录，若此前被项目排除则恢复显示
      setExcludedFiles((prev) =>
        prev.some((p) => samePath(p, filePath))
          ? prev.filter((p) => !samePath(p, filePath))
          : prev
      );
      const key = normalizeKey(filePath);
      if (!assetsMap[key]) {
        const stats = await window.api.statFiles([filePath]);
        if (stats.length > 0) {
          mergeAssets(stats);
          setPinnedFiles((prev) =>
            prev.some((p) => samePath(p, filePath)) ? prev : [...prev, filePath]
          );
        }
      }
    },
    [assetsMap, mergeAssets, recordHistory]
  );

  const swapImages = useCallback(() => {
    const l = leftImageRef.current;
    const r = rightImageRef.current;
    updateActiveGroup((g) => {
      const rev = g.review;
      const swappedReview = rev
        ? {
            ...rev,
            pins: (rev.pins || []).map((p) => ({
              ...p,
              target: (p.target === 'right' ? 'left' : 'right') as ReviewTarget,
            })),
            strokes: (rev.strokes || []).map((s) => ({
              ...s,
              target: (s.target === 'right' ? 'left' : 'right') as ReviewTarget,
            })),
          }
        : undefined;
      return {
        ...g,
        leftImage: r,
        rightImage: l,
        ...(swappedReview ? { review: swappedReview } : {}),
      };
    });
    setIsDirty(true);
    recordHistory(r, l);
    pushToast('已对调图 1 与图 2（对应批注已同步跟随）', 'info');
  }, [pushToast, recordHistory, updateActiveGroup]);

  // 清空当前对比组画布中的图片（仅清画布槽位并复位中线，绝不删除磁盘原图与资产栏）
  const handleClearCurrentGroup = useCallback(() => {
    if (!leftImageRef.current && !rightImageRef.current) return;
    updateActiveGroup((g) => ({
      ...g,
      leftImage: null,
      rightImage: null,
      splitPosition: 50,
    }));
    setSelectedPinId(null);
    setIsDirty(true);
    pushToast('已清空当前组画布图片（磁盘原图与资产已保留）', 'info');
  }, [pushToast, updateActiveGroup]);

  const restoreHistoryPair = useCallback(
    (pair: HistoryPair) => {
      setLeftImage(pair.leftImage);
      setRightImage(pair.rightImage);
      setIsDirty(true);
      pushToast('已恢复历史比对组合', 'info');
    },
    [pushToast]
  );

  // 添加图片目录
  const handleAddDirectory = useCallback(async () => {
    const res = await window.api.openDirectoryDialog();
    if (!res) return;
    setDirectories((prev) =>
      prev.some((d) => samePath(d, res.dir)) ? prev : [...prev, res.dir]
    );
    mergeAssets(res.assets);
    setIsDirty(true);

    // 若当前画布为空，顺手加载目录前两张图片方便直接开始
    if (!leftImageRef.current && !rightImageRef.current && res.assets.length > 0) {
      const first = res.assets[0]?.path || null;
      const second = res.assets[1]?.path || null;
      setLeftImage(first);
      if (second) setRightImage(second);
      recordHistory(first, second);
    }

    pushToast(`已导入目录「${getBaseName(res.dir)}」（${res.assets.length} 张图片）`, 'success');
  }, [mergeAssets, pushToast, recordHistory]);

  const handleRemoveDirectory = useCallback((dir: string) => {
    setDirectories((prev) => prev.filter((d) => !samePath(d, dir)));
    setAssetsMap((prev) => {
      const next: Record<string, ImageAsset> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (!samePath(v.dir, dir)) {
          next[k] = v;
        }
      }
      return next;
    });
    setIsDirty(true);
  }, []);

  // 仅从当前项目资产栏批量移除选中图片（绝对不删除磁盘源图片文件）
  const handleRemoveAssets = useCallback(
    (filePaths: string[]) => {
      if (!filePaths.length) return;
      const removeKeySet = new Set(filePaths.map((p) => normalizeKey(p)));

      // 记录来自监听目录的图片，加入项目排除列表，避免重载或热更新时复活
      const toExclude: string[] = [];
      for (const fp of filePaths) {
        const asset = assetsMap[normalizeKey(fp)];
        const assetDir = asset?.dir || '';
        if (assetDir && directories.some((d) => samePath(d, assetDir))) {
          toExclude.push(fp);
        }
      }

      setAssetsMap((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const k of removeKeySet) {
          if (next[k]) {
            delete next[k];
            changed = true;
          }
        }
        return changed ? next : prev;
      });

      setPinnedFiles((prev) =>
        prev.filter((p) => !removeKeySet.has(normalizeKey(p)))
      );

      setCustomAssetOrder((prev) =>
        prev.length > 0
          ? prev.filter((p) => !removeKeySet.has(normalizeKey(p)))
          : prev
      );

      if (toExclude.length > 0) {
        setExcludedFiles((prev) => {
          const next = [...prev];
          for (const fp of toExclude) {
            if (!next.some((p) => samePath(p, fp))) {
              next.push(fp);
            }
          }
          return next;
        });
      }

      // 若任意对比组槽位正显示被移除图片，同步清出槽位保持项目一致
      setCompareGroups((prev) => {
        let changed = false;
        const next = prev.map((g) => {
          const hitL = g.leftImage && removeKeySet.has(normalizeKey(g.leftImage));
          const hitR = g.rightImage && removeKeySet.has(normalizeKey(g.rightImage));
          if (!hitL && !hitR) return g;
          changed = true;
          return {
            ...g,
            leftImage: hitL ? null : g.leftImage,
            rightImage: hitR ? null : g.rightImage,
          };
        });
        return changed ? next : prev;
      });

      setIsDirty(true);
    },
    [assetsMap, directories]
  );

  // 添加单张/多张图片
  const handleAddImages = useCallback(async () => {
    const items = await window.api.openImagesDialog();
    if (!items.length) return;
    mergeAssets(items);
    setExcludedFiles((prev) =>
      prev.filter((p) => !items.some((item) => samePath(item.path, p)))
    );
    setPinnedFiles((prev) => {
      const next = [...prev];
      for (const item of items) {
        if (!next.some((p) => samePath(p, item.path))) {
          next.push(item.path);
        }
      }
      return next;
    });
    setIsDirty(true);

    // 智能填充图1/图2空槽位
    let nextL = leftImageRef.current;
    let nextR = rightImageRef.current;
    if (!nextL && items[0]) {
      nextL = items[0].path;
      setLeftImage(nextL);
      if (!nextR && items[1]) {
        nextR = items[1].path;
        setRightImage(nextR);
      }
    } else if (!nextR && items[0]) {
      nextR = items[0].path;
      setRightImage(nextR);
    }
    recordHistory(nextL, nextR);
    pushToast(`已导入 ${items.length} 张图片`, 'success');
  }, [mergeAssets, pushToast, recordHistory]);

  // 组装工程序列化数据（完整持久化最多 12 组对比及当前激活组状态）
  const buildProjectPayload = useCallback((): ProjectFileData => {
    return {
      version: 2,
      name: projectName,
      updatedAt: new Date().toISOString(),
      leftImage,
      rightImage,
      splitPosition,
      compareGroups: compareGroups.slice(0, MAX_COMPARE_GROUPS),
      activeGroupIndex: safeActiveIndex,
      dockPosition,
      dockSize,
      dockCollapsed,
      directories,
      pinnedFiles,
      ...(excludedFiles.length > 0 ? { excludedFiles } : {}),
      assetSortMode,
      ...(customAssetOrder.length > 0 ? { customAssetOrder } : {}),
      history,
      imageHistory,
      customReviewTags,
      viewSettings: {
        showCheckerboard,
        theme,
      },
    };
  }, [
    projectName,
    leftImage,
    rightImage,
    splitPosition,
    compareGroups,
    safeActiveIndex,
    dockPosition,
    dockSize,
    dockCollapsed,
    directories,
    pinnedFiles,
    excludedFiles,
    assetSortMode,
    customAssetOrder,
    history,
    imageHistory,
    customReviewTags,
    showCheckerboard,
    theme,
  ]);

  // 加载工程数据到状态
  const applyLoadedProject = useCallback(
    async (
      filePath: string,
      name: string,
      data: ProjectFileData,
      relinkedCount = 0,
      missingFiles: string[] = [],
      missingDirs: string[] = []
    ) => {
      setProjectPath(filePath);
      setProjectName(name || data.name || '比对工程');

      // 恢复多组对比状态（兼容旧版单组 .imgcmp 文件）
      const loadedGroups: CompareGroup[] =
        Array.isArray(data.compareGroups) && data.compareGroups.length > 0
          ? data.compareGroups.slice(0, MAX_COMPARE_GROUPS).map((g, idx) => ({
              id: g.id || `grp-${idx + 1}`,
              ...(g.name ? { name: g.name } : {}),
              leftImage: g.leftImage || null,
              rightImage: g.rightImage || null,
              splitPosition:
                typeof g.splitPosition === 'number' ? g.splitPosition : 50,
              ...(g.review ? { review: g.review } : {}),
            }))
          : [
              createEmptyCompareGroup(
                data.leftImage || null,
                data.rightImage || null,
                typeof data.splitPosition === 'number' ? data.splitPosition : 50
              ),
            ];
      const loadedActiveIdx =
        typeof data.activeGroupIndex === 'number'
          ? Math.max(0, Math.min(data.activeGroupIndex, loadedGroups.length - 1))
          : 0;
      setCompareGroups(loadedGroups);
      setActiveGroupIndex(loadedActiveIdx);
      const nextDockPos: DockPosition = data.dockPosition || 'right';
      setDockPosition(nextDockPos);
      if (typeof data.dockSize === 'number') {
        const isHoriz = nextDockPos === 'top' || nextDockPos === 'bottom';
        const minSize = isHoriz ? 172 : 296;
        const maxSize = isHoriz ? 420 : 560;
        setDockSize(Math.max(minSize, Math.min(maxSize, data.dockSize)));
      }
      if (typeof data.dockCollapsed === 'boolean')
        setDockCollapsed(data.dockCollapsed);
      if (data.viewSettings) {
        if (typeof data.viewSettings.showCheckerboard === 'boolean') {
          setShowCheckerboard(data.viewSettings.showCheckerboard);
        }
        if (data.viewSettings.theme === 'dark' || data.viewSettings.theme === 'light') {
          setTheme(data.viewSettings.theme);
        }
      }

      const dirs = Array.isArray(data.directories) ? data.directories : [];
      const pinned = Array.isArray(data.pinnedFiles) ? data.pinnedFiles : [];
      const excluded = Array.isArray(data.excludedFiles) ? data.excludedFiles : [];
      const excludedKeys = new Set(excluded.map((p) => normalizeKey(p)));
      setDirectories(dirs);
      setPinnedFiles(pinned);
      setExcludedFiles(excluded);
      setAssetSortMode(data.assetSortMode || 'mtime-desc');
      setCustomAssetOrder(
        Array.isArray(data.customAssetOrder) ? data.customAssetOrder : []
      );
      setHistory(Array.isArray(data.history) ? data.history : []);
      setImageHistory(Array.isArray(data.imageHistory) ? data.imageHistory : []);
      if (Array.isArray(data.customReviewTags) && data.customReviewTags.length > 0) {
        setCustomReviewTags(data.customReviewTags);
      }

      // 重新扫描工程里保存的目录和独立文件（自动跳过已从项目排除的图片）
      const nextMap: Record<string, ImageAsset> = {};
      for (const dir of dirs) {
        const scanned = await window.api.scanDirectory(dir);
        for (const item of scanned) {
          const k = normalizeKey(item.path);
          if (!excludedKeys.has(k)) {
            nextMap[k] = item;
          }
        }
      }
      const groupPaths: string[] = [];
      for (const g of loadedGroups) {
        if (g.leftImage) groupPaths.push(g.leftImage);
        if (g.rightImage) groupPaths.push(g.rightImage);
      }
      const extraPaths = [
        ...pinned,
        ...groupPaths,
      ];
      if (extraPaths.length > 0) {
        const statted = await window.api.statFiles(extraPaths);
        for (const item of statted) {
          nextMap[normalizeKey(item.path)] = item;
        }
      }
      setAssetsMap(nextMap);
      setIsDirty(false);
      setMissingResources({ files: missingFiles, dirs: missingDirs });
      pushToast(
        relinkedCount > 0
          ? `已打开工程：${name}.imgcmp（相对路径自动重连 ${relinkedCount} 项资源）`
          : `已打开工程：${name}.imgcmp`,
        'success'
      );
    },
    [pushToast]
  );

  // 打开指定路径工程
  const openProjectByPath = useCallback(
    async (filePath: string) => {
      const res = await window.api.openProjectPath(filePath);
      if (res.error) {
        pushToast(res.error, 'error');
        return;
      }
      if (!res.canceled && res.filePath && res.data) {
        if (res.recent) setRecentProjects(res.recent);
        await applyLoadedProject(
          res.filePath,
          res.name || '比对工程',
          res.data,
          res.relinkedCount || 0,
          res.missingFiles || [],
          res.missingDirs || []
        );
      }
    },
    [applyLoadedProject, pushToast]
  );

  const handleOpenProjectDialog = useCallback(async () => {
    const res = await window.api.openProjectDialog();
    if (res.error) {
      pushToast(res.error, 'error');
      return;
    }
    if (!res.canceled && res.filePath && res.data) {
      if (res.recent) setRecentProjects(res.recent);
      await applyLoadedProject(
        res.filePath,
        res.name || '比对工程',
        res.data,
        res.relinkedCount || 0,
        res.missingFiles || [],
        res.missingDirs || []
      );
    }
  }, [applyLoadedProject, pushToast]);

  // 缺失资源按新文件夹批量找回
  const handleRelinkMissingByFolder = useCallback(async () => {
    const res = await window.api.relinkMissingResources(
      missingResources.files,
      missingResources.dirs
    );
    if (res.canceled) return;
    const fMap = res.fileMapping || {};
    const dMap = res.dirMapping || {};
    const totalMatched = (res.matchedFileCount || 0) + (res.matchedDirCount || 0);

    if (totalMatched === 0) {
      pushToast('所选文件夹中未找到同名图片或目录', 'warning');
      return;
    }

    const replaceFile = (p: string | null): string | null => {
      if (!p) return null;
      return fMap[p] || p;
    };

    const nextGroups = compareGroups.map((g) => ({
      ...g,
      leftImage: replaceFile(g.leftImage),
      rightImage: replaceFile(g.rightImage),
    }));
    const nextDirs = directories.map((d) => dMap[d] || d);
    const nextPinned = pinnedFiles.map((p) => fMap[p] || p);
    const nextHistory = history.map((h) => ({
      ...h,
      leftImage: replaceFile(h.leftImage),
      rightImage: replaceFile(h.rightImage),
    }));
    const nextImgHistory = imageHistory.map((p) => fMap[p] || p);

    setCompareGroups(nextGroups);
    setDirectories(nextDirs);
    setPinnedFiles(nextPinned);
    setHistory(nextHistory);
    setImageHistory(nextImgHistory);
    setIsDirty(true);

    // 重新扫描修复后的目录和文件
    const nextMap: Record<string, ImageAsset> = { ...assetsMap };
    for (const dir of nextDirs) {
      const scanned = await window.api.scanDirectory(dir);
      for (const item of scanned) {
        nextMap[normalizeKey(item.path)] = item;
      }
    }
    const groupPaths: string[] = [];
    for (const g of nextGroups) {
      if (g.leftImage) groupPaths.push(g.leftImage);
      if (g.rightImage) groupPaths.push(g.rightImage);
    }
    const extraPaths = [
      ...nextPinned,
      ...groupPaths,
    ];
    if (extraPaths.length > 0) {
      const statted = await window.api.statFiles(extraPaths);
      for (const item of statted) {
        nextMap[normalizeKey(item.path)] = item;
      }
    }
    setAssetsMap(nextMap);

    const remainingFiles = missingResources.files.filter((f) => !fMap[f]);
    const remainingDirs = missingResources.dirs.filter((d) => !dMap[d]);
    setMissingResources({ files: remainingFiles, dirs: remainingDirs });
    pushToast(
      `已成功批量重连 ${totalMatched} 项资源${
        remainingFiles.length + remainingDirs.length > 0
          ? `（仍缺 ${remainingFiles.length + remainingDirs.length} 项）`
          : '，所有断链已修复！'
      }`,
      'success'
    );
  }, [
    assetsMap,
    compareGroups,
    directories,
    history,
    imageHistory,
    missingResources,
    pinnedFiles,
    pushToast,
  ]);

  const handleClearThumbCache = useCallback(async () => {
    const res = await window.api.clearThumbnailCache();
    pushToast(
      res.removedFiles > 0
        ? `已清理 ${res.removedFiles} 个缓存缩略图，释放 ${formatBytes(res.freedBytes)}`
        : '缩略图缓存已是空的',
      'success'
    );
  }, [pushToast]);

  const handleExportPortableZip = useCallback(async () => {
    pushToast('正在打包便携工程 (.zip)...', 'info');
    const res = await window.api.exportPortableZip(
      projectName,
      buildProjectPayload(),
      assetsList.map((a) => a.path)
    );
    if (res.canceled) return;
    if (res.ok) {
      pushToast(`便携工程导出成功（含 ${res.fileCount || 0} 张图片）`, 'success');
    } else if (res.error) {
      pushToast(res.error, 'error');
    }
  }, [assetsList, buildProjectPayload, projectName, pushToast]);

  const handleSaveProject = useCallback(
    async (saveAs = false) => {
      const res = await window.api.saveProject(
        projectPath,
        buildProjectPayload(),
        saveAs
      );
      if (res.canceled) return;
      if (res.filePath) {
        setProjectPath(res.filePath);
        if (res.name) setProjectName(res.name);
        if (res.recent) setRecentProjects(res.recent);
        setIsDirty(false);
        pushToast(
          saveAs
            ? `已另存为：${res.name}.imgcmp`
            : `已保存工程：${res.name}.imgcmp`,
          'success'
        );
      }
    },
    [buildProjectPayload, projectPath, pushToast]
  );

  const handleNewProject = useCallback(() => {
    setProjectPath(null);
    setProjectName('未命名比对工程');
    setCompareGroups([createEmptyCompareGroup()]);
    setActiveGroupIndex(0);
    setDirectories([]);
    setPinnedFiles([]);
    setExcludedFiles([]);
    setAssetSortMode('mtime-desc');
    setCustomAssetOrder([]);
    setAssetsMap({});
    setHistory([]);
    setImageHistory([]);
    setIsDirty(false);
    pushToast('已创建新的空白比对工程', 'info');
  }, [pushToast]);

  // 拖入外部文件/目录/工程文件
  const handleDropExternalFiles = useCallback(
    async (paths: string[], targetSide?: 'left' | 'right') => {
      const inspected = await window.api.inspectPaths(paths);

      // 若拖入的是 .imgcmp 工程文件，直接打开工程
      if (inspected.projects.length > 0) {
        await openProjectByPath(inspected.projects[0]);
        return;
      }

      const addedAssets: ImageAsset[] = [];

      if (inspected.dirs.length > 0) {
        setDirectories((prev) => {
          const next = [...prev];
          for (const d of inspected.dirs) {
            if (!next.some((existing) => samePath(existing, d.dir))) {
              next.push(d.dir);
            }
          }
          return next;
        });
        for (const d of inspected.dirs) {
          addedAssets.push(...d.assets);
        }
      }

      if (inspected.files.length > 0) {
        addedAssets.push(...inspected.files);
        setExcludedFiles((prev) =>
          prev.filter((p) => !inspected.files.some((f) => samePath(f.path, p)))
        );
        setPinnedFiles((prev) => {
          const next = [...prev];
          for (const f of inspected.files) {
            if (!next.some((p) => samePath(p, f.path))) {
              next.push(f.path);
            }
          }
          return next;
        });
      }

      if (addedAssets.length === 0) {
        pushToast('未检测到支持的图片格式', 'warning');
        return;
      }

      // 对路径去重，避免同时拖入目录与同目录下文件时重复计数
      const uniqueMap = new Map<string, ImageAsset>();
      for (const item of addedAssets) {
        uniqueMap.set(normalizeKey(item.path), item);
      }
      const uniqueAdded = Array.from(uniqueMap.values());

      // 若重新拖入此前在项目中移除过的图片，自动移出排除清单使其恢复
      setExcludedFiles((prev) =>
        prev.filter((p) => !uniqueMap.has(normalizeKey(p)))
      );

      mergeAssets(uniqueAdded);
      setIsDirty(true);

      if (targetSide) {
        const firstPath = uniqueAdded[0].path;
        const secondPath = uniqueAdded[1]?.path;
        let nextL = leftImageRef.current;
        let nextR = rightImageRef.current;

        if (targetSide === 'left') {
          nextL = firstPath;
          setLeftImage(nextL);
          if (secondPath && !nextR) {
            nextR = secondPath;
            setRightImage(nextR);
          }
        } else {
          nextR = firstPath;
          setRightImage(nextR);
          if (secondPath && !nextL) {
            nextL = secondPath;
            setLeftImage(nextL);
          }
        }
        recordHistory(nextL, nextR);
      } else {
        pushToast(
          uniqueAdded.length > 1
            ? `已批量添加 ${uniqueAdded.length} 张图片至资产栏`
            : `已向资产栏添加：${uniqueAdded[0].name}`,
          'success'
        );
      }
    },
    [mergeAssets, openProjectByPath, pushToast, recordHistory]
  );

  // 切换资产栏停靠方位（配合 FLIP 动画过渡）
  const changeDockPosition = useCallback(
    (nextPos: DockPosition) => {
      if (dockRef.current) {
        prevDockRectRef.current = dockRef.current.getBoundingClientRect();
      }
      setDockCollapsed(false);
      setDockPosition((prevPos) => {
        const wasHorizontal = prevPos === 'top' || prevPos === 'bottom';
        const willBeHorizontal = nextPos === 'top' || nextPos === 'bottom';
        if (wasHorizontal !== willBeHorizontal) {
          setDockSize(defaultSizeForDock(nextPos));
        }
        return nextPos;
      });
      setIsDirty(true);
    },
    []
  );

  // FLIP 布局切换自然动画
  useLayoutEffect(() => {
    const prevRect = prevDockRectRef.current;
    const el = dockRef.current;
    if (!prevRect || !el) return;
    prevDockRectRef.current = null;

    const nextRect = el.getBoundingClientRect();
    if (nextRect.width === 0 || nextRect.height === 0) return;

    const dx = prevRect.left - nextRect.left;
    const dy = prevRect.top - nextRect.top;

    el.animate(
      [
        {
          transform: `translate3d(${dx * 0.25}px, ${dy * 0.25}px, 0) scale(0.96)`,
          opacity: 0.72,
        },
        {
          transform: 'translate3d(0, 0, 0) scale(1)',
          opacity: 1,
        },
      ],
      {
        duration: 320,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      }
    );
  }, [dockPosition]);

  // 资产栏自由拖拽至上下左右四边
  const handleStartDockDrag = useCallback(
    (startEvent: React.MouseEvent) => {
      if (startEvent.button !== 0) return;
      startEvent.preventDefault();
      const startX = startEvent.clientX;
      const startY = startEvent.clientY;
      let dragging = false;
      let latestTarget: DockPosition = dockPosition;

      const computeTarget = (x: number, y: number): DockPosition => {
        const ws = workspaceRef.current;
        if (!ws) return dockPosition;
        const rect = ws.getBoundingClientRect();
        const relX = Math.max(0, Math.min(1, (x - rect.left) / rect.width));
        const relY = Math.max(0, Math.min(1, (y - rect.top) / rect.height));
        const distances: { pos: DockPosition; dist: number }[] = [
          { pos: 'left', dist: relX },
          { pos: 'right', dist: 1 - relX },
          { pos: 'top', dist: relY },
          { pos: 'bottom', dist: 1 - relY },
        ];
        distances.sort((a, b) => a.dist - b.dist);
        return distances[0].pos;
      };

      const onMove = (e: MouseEvent) => {
        const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
        if (!dragging && dist < 8) return;
        dragging = true;
        latestTarget = computeTarget(e.clientX, e.clientY);
        setDockDragState({
          active: true,
          target: latestTarget,
          pointer: { x: e.clientX, y: e.clientY },
        });
      };

      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        if (dragging) {
          setDockDragState(null);
          if (latestTarget !== dockPosition) {
            changeDockPosition(latestTarget);
          }
        }
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [changeDockPosition, dockPosition]
  );

  // 资产栏边缘尺寸调节
  const handleStartResize = useCallback(
    (startEvent: React.MouseEvent) => {
      startEvent.preventDefault();
      setIsResizingDock(true);
      const startX = startEvent.clientX;
      const startY = startEvent.clientY;
      const startSize = dockSize;

      const onMove = (e: MouseEvent) => {
        let next = startSize;
        if (dockPosition === 'right') {
          next = startSize + (startX - e.clientX);
        } else if (dockPosition === 'left') {
          next = startSize + (e.clientX - startX);
        } else if (dockPosition === 'bottom') {
          next = startSize + (startY - e.clientY);
        } else if (dockPosition === 'top') {
          next = startSize + (e.clientY - startY);
        }
        const isHoriz = dockPosition === 'top' || dockPosition === 'bottom';
        const clamped = isHoriz
          ? Math.max(172, Math.min(420, next))
          : Math.max(296, Math.min(560, next));
        setDockSize(Math.round(clamped));
      };

      const onUp = () => {
        setIsResizingDock(false);
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [dockPosition, dockSize]
  );

  // 同步热更新文件监听目标（覆盖全部对比组中引用的图片）
  useEffect(() => {
    const groupFiles: string[] = [];
    for (const g of compareGroups) {
      if (g.leftImage) groupFiles.push(g.leftImage);
      if (g.rightImage) groupFiles.push(g.rightImage);
    }
    const watchFiles = [...pinnedFiles, ...groupFiles];
    window.api.syncWatchers(directories, watchFiles).catch(() => {});
  }, [directories, pinnedFiles, compareGroups]);

  // 接收主进程推送的实时文件变更事件（热更新）
  useEffect(() => {
    const unsub = window.api.onFileChanged((ev) => {
      const key = normalizeKey(ev.path);
      const now = Date.now();

      if (ev.event === 'unlink') {
        setAssetsMap((prev) => {
          if (!prev[key]) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
        return;
      }

      // 新增或修改：若在项目排除清单中则忽略，否则更新版本号驱动无闪烁重绘
      if (excludedFilesRef.current.some((p) => samePath(p, ev.path))) {
        return;
      }
      setFileVersions((prev) => ({ ...prev, [key]: now }));
      setAssetsMap((prev) => {
        const existing = prev[key];
        const inWatchedDir = directories.some((d) => samePath(d, ev.dir));
        if (!existing && !inWatchedDir && ev.event === 'add') {
          return prev;
        }
        return {
          ...prev,
          [key]: {
            path: ev.path,
            name: ev.name,
            dir: ev.dir,
            size: ev.size,
            mtimeMs: ev.mtimeMs,
            ext: ev.ext,
          },
        };
      });

      // 检查是否命中当前图 1 或图 2
      const hitLeft = samePath(leftImageRef.current, ev.path);
      const hitRight = samePath(rightImageRef.current, ev.path);
      if (hitLeft || hitRight) {
        const side: 'left' | 'right' | 'both' =
          hitLeft && hitRight ? 'both' : hitLeft ? 'left' : 'right';
        setRecentHotReloadSide(side);
        if (hotFlashTimerRef.current) {
          window.clearTimeout(hotFlashTimerRef.current);
        }
        hotFlashTimerRef.current = window.setTimeout(() => {
          setRecentHotReloadSide(null);
        }, 1200);

        const label =
          side === 'both' ? '图 1 & 图 2' : side === 'left' ? '图 1' : '图 2';
        pushToast(`${label} 已热更新：${ev.name}`, 'success');
      }
    });

    return unsub;
  }, [directories, pushToast]);

  // 初始化：读取最近 5 次工程 + 检查双击冷启动工程 + 订阅热启动工程打开
  useEffect(() => {
    window.api.getRecentProjects().then(setRecentProjects).catch(() => {});
    const unsubRecent = window.api.onRecentProjectsUpdated(setRecentProjects);
    const unsubExternal = window.api.onOpenProjectExternal((filePath) => {
      openProjectByPath(filePath);
    });

    window.api.getInitialProject().then((initialPath) => {
      if (initialPath) {
        openProjectByPath(initialPath);
      }
    });

    return () => {
      unsubRecent();
      unsubExternal();
    };
  }, [openProjectByPath]);

  // 防止外部文件拖偏落到窗口空白/标题栏时触发 Electron 默认页面跳转
  useEffect(() => {
    const preventWindowDrop = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
      }
    };
    window.addEventListener('dragover', preventWindowDrop);
    window.addEventListener('drop', preventWindowDrop);
    return () => {
      window.removeEventListener('dragover', preventWindowDrop);
      window.removeEventListener('drop', preventWindowDrop);
    };
  }, []);

  // 全局快捷键：Ctrl+S 保存，Ctrl+Alt+S 另存为，Ctrl+O 打开，Ctrl+N 新建，Ctrl+B 折叠资产栏，Alt+←/→ 或 PageUp/PageDown 切换对比组
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 's') {
        e.preventDefault();
        if (e.altKey) {
          handleSaveProject(true);
        } else {
          handleSaveProject(false);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && key === 'o') {
        e.preventDefault();
        handleOpenProjectDialog();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && key === 'n') {
        e.preventDefault();
        handleNewProject();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && key === 'b') {
        e.preventDefault();
        setDockCollapsed((prev) => !prev);
        return;
      }

      // 焦点处于输入框或导出弹窗打开时不拦截翻页快捷键
      const activeEl = document.activeElement as HTMLElement | null;
      const inInput = Boolean(
        activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.tagName === 'SELECT' ||
            activeEl.isContentEditable)
      );
      if (inInput || exportModalState.open || apiModalOpen) return;

      // H 键一键显隐全部批注与图钉
      if (!e.ctrlKey && !e.metaKey && !e.altKey && key === 'h') {
        e.preventDefault();
        setShowAnnotations((prev) => !prev);
        return;
      }

      // Ctrl+Z 撤销上一笔无损红笔涂鸦
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === 'z') {
        if (annotationBarOpen && currentReview.strokes.length > 0) {
          e.preventDefault();
          handleUndoStroke();
          return;
        }
      }

      if (
        (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowLeft') ||
        (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'PageUp')
      ) {
        if (canGoPrevGroup) {
          e.preventDefault();
          handlePrevGroup();
        }
        return;
      }
      if (
        (e.altKey && !e.ctrlKey && !e.metaKey && e.key === 'ArrowRight') ||
        (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'PageDown')
      ) {
        if (canGoNextGroup) {
          e.preventDefault();
          handleNextGroup();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    annotationBarOpen,
    apiModalOpen,
    canGoNextGroup,
    canGoPrevGroup,
    currentReview.strokes.length,
    exportModalState.open,
    handleNewProject,
    handleNextGroup,
    handleOpenProjectDialog,
    handlePrevGroup,
    handleSaveProject,
    handleUndoStroke,
  ]);

  // 一键注册 .imgcmp 文件关联（支持双击直接打开）
  const handleRegisterFileAssoc = useCallback(async () => {
    const res = await window.api.registerFileAssociation();
    pushToast(res.message, res.ok ? 'success' : 'error');
  }, [pushToast]);

  // ---------- 本地免 MCP AI HTTP API 双向控制处理器 ----------
  const handleApiCommand = useCallback(
    async (command: string, args: Record<string, any>) => {
      const getSnapshot = () => ({
        projectName,
        projectPath,
        isDirty,
        activeGroupIndex: safeActiveIndex,
        totalGroups: compareGroups.length,
        leftImage,
        rightImage,
        splitPosition,
        compareGroups: compareGroups.map((g, i) => ({
          index: i,
          id: g.id,
          name: g.name || `对比组 ${i + 1}`,
          leftImage: g.leftImage,
          rightImage: g.rightImage,
          splitPosition: g.splitPosition,
        })),
        directories,
        assetCount: assetsList.length,
        assets: assetsList.slice(0, 200).map((a) => ({
          path: a.path,
          name: a.name,
          size: a.size,
          ext: a.ext,
        })),
        assetSortMode,
        layout: {
          dockPosition,
          dockSize,
          dockCollapsed,
          theme,
          showCheckerboard,
        },
      });

      switch (command) {
        case 'get_state':
          return getSnapshot();

        case 'get_export_payload':
          return {
            projectName,
            compareGroups,
            data: buildProjectPayload(),
            assetFilePaths: assetsList.map((a) => a.path),
          };

        case 'compare': {
          const targetIdx =
            typeof args.groupIndex === 'number' &&
            args.groupIndex >= 0 &&
            args.groupIndex < MAX_COMPARE_GROUPS
              ? Math.floor(args.groupIndex)
              : safeActiveIndex;

          const leftArg =
            typeof args.leftImage === 'string' && args.leftImage.trim()
              ? args.leftImage.trim()
              : undefined;
          const rightArg =
            typeof args.rightImage === 'string' && args.rightImage.trim()
              ? args.rightImage.trim()
              : undefined;
          const splitArg =
            typeof args.splitPosition === 'number'
              ? Math.max(0, Math.min(100, args.splitPosition))
              : undefined;

          const toStat: string[] = [];
          if (leftArg) toStat.push(leftArg);
          if (rightArg) toStat.push(rightArg);

          let resolvedLeft = leftArg;
          let resolvedRight = rightArg;

          if (toStat.length > 0) {
            const statted = await window.api.statFiles(toStat);
            if (leftArg && !statted.some((s) => samePath(s.path, leftArg))) {
              throw new Error(`找不到或不支持左侧图 1：${leftArg}`);
            }
            if (rightArg && !statted.some((s) => samePath(s.path, rightArg))) {
              throw new Error(`找不到或不支持右侧图 2：${rightArg}`);
            }
            for (const s of statted) {
              if (leftArg && samePath(s.path, leftArg)) resolvedLeft = s.path;
              if (rightArg && samePath(s.path, rightArg)) resolvedRight = s.path;
            }
            mergeAssets(statted);
            setPinnedFiles((prev) => {
              const next = [...prev];
              for (const s of statted) {
                if (!next.some((p) => samePath(p, s.path))) next.push(s.path);
              }
              return next;
            });
          }

          let finalLeft = leftImage;
          let finalRight = rightImage;
          let finalSplit = splitPosition;

          setCompareGroups((prev) => {
            const next = [...prev];
            while (next.length <= targetIdx) {
              next.push(createEmptyCompareGroup());
            }
            const cur = next[targetIdx];
            finalLeft = resolvedLeft !== undefined ? resolvedLeft : cur.leftImage;
            finalRight = resolvedRight !== undefined ? resolvedRight : cur.rightImage;
            finalSplit = splitArg !== undefined ? splitArg : cur.splitPosition;
            next[targetIdx] = {
              ...cur,
              leftImage: finalLeft,
              rightImage: finalRight,
              splitPosition: finalSplit,
            };
            return next;
          });

          if (targetIdx !== safeActiveIndex) {
            setActiveGroupIndex(targetIdx);
          }
          setIsDirty(true);
          recordHistory(finalLeft, finalRight);
          pushToast('AI 已更新当前比对图像', 'info');

          return {
            groupIndex: targetIdx,
            leftImage: finalLeft,
            rightImage: finalRight,
            splitPosition: finalSplit,
          };
        }

        case 'split': {
          const val = Number(args.splitPosition);
          if (Number.isNaN(val)) {
            throw new Error('splitPosition 必须是 0~100 的数字');
          }
          const clamped = Math.max(0, Math.min(100, val));
          setSplitPosition(clamped);
          return { splitPosition: clamped, activeGroupIndex: safeActiveIndex };
        }

        case 'swap': {
          swapImages();
          return {
            leftImage: rightImage,
            rightImage: leftImage,
            activeGroupIndex: safeActiveIndex,
          };
        }

        case 'assets_import': {
          const rawPaths = Array.isArray(args.paths)
            ? args.paths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
            : [];
          if (rawPaths.length === 0) {
            throw new Error('paths 不能为空数组');
          }
          const inspected = await window.api.inspectPaths(rawPaths);
          const addedAssets: ImageAsset[] = [];

          if (inspected.dirs.length > 0) {
            setDirectories((prev) => {
              const next = [...prev];
              for (const d of inspected.dirs) {
                if (!next.some((existing) => samePath(existing, d.dir))) {
                  next.push(d.dir);
                }
              }
              return next;
            });
            for (const d of inspected.dirs) {
              addedAssets.push(...d.assets);
            }
          }
          if (inspected.files.length > 0) {
            addedAssets.push(...inspected.files);
            setPinnedFiles((prev) => {
              const next = [...prev];
              for (const f of inspected.files) {
                if (!next.some((p) => samePath(p, f.path))) next.push(f.path);
              }
              return next;
            });
          }

          mergeAssets(addedAssets);
          setIsDirty(true);

          if (args.autoCompare && addedAssets.length > 0) {
            const l = addedAssets[0]?.path || null;
            const r = addedAssets[1]?.path || rightImage;
            setCompareGroups((prev) =>
              prev.map((g, i) =>
                i === safeActiveIndex
                  ? { ...g, leftImage: l || g.leftImage, rightImage: r || g.rightImage }
                  : g
              )
            );
            recordHistory(l, r);
          }

          pushToast(`AI 已导入 ${addedAssets.length} 张图片资产`, 'success');
          return {
            importedCount: addedAssets.length,
            importedDirs: inspected.dirs.map((d) => d.dir),
            importedFiles: addedAssets.slice(0, 50).map((a) => a.path),
          };
        }

        case 'assets_remove': {
          const rawPaths = Array.isArray(args.paths)
            ? args.paths.filter((p): p is string => typeof p === 'string')
            : [];
          if (rawPaths.length === 0) throw new Error('paths 不能为空');
          handleRemoveAssets(rawPaths);
          return { removedCount: rawPaths.length };
        }

        case 'assets_sort': {
          const validModes: AssetSortMode[] = [
            'custom',
            'mtime-desc',
            'mtime-asc',
            'name-asc',
            'name-desc',
            'size-desc',
            'size-asc',
            'ext-asc',
          ];
          const mode = args.mode as AssetSortMode;
          if (!validModes.includes(mode)) {
            throw new Error(`不支持的排序模式：${String(args.mode)}`);
          }
          handleChangeAssetSortMode(mode);
          return { assetSortMode: mode };
        }

        case 'groups': {
          const action = String(args.action || '');
          if (action === 'add') {
            handleAddGroup();
            return { totalGroups: Math.min(MAX_COMPARE_GROUPS, compareGroups.length + 1) };
          }
          if (action === 'prev') {
            handlePrevGroup();
            return { activeGroupIndex: Math.max(0, safeActiveIndex - 1) };
          }
          if (action === 'next') {
            handleNextGroup();
            return { activeGroupIndex: Math.min(MAX_COMPARE_GROUPS - 1, safeActiveIndex + 1) };
          }
          if (action === 'select') {
            const idx = Number(args.index);
            if (Number.isNaN(idx) || idx < 0 || idx >= compareGroups.length) {
              throw new Error(`无效的对比组索引：${args.index}`);
            }
            handleSelectGroup(idx);
            return { activeGroupIndex: idx };
          }
          if (action === 'rename') {
            const idx = Number(args.index);
            if (Number.isNaN(idx) || idx < 0 || idx >= compareGroups.length) {
              throw new Error(`无效的对比组索引：${args.index}`);
            }
            handleRenameGroup(idx, String(args.name || ''));
            return { index: idx, name: String(args.name || '') };
          }
          if (action === 'delete') {
            const idx = Number(args.index);
            if (Number.isNaN(idx) || idx < 0 || idx >= compareGroups.length) {
              throw new Error(`无效的对比组索引：${args.index}`);
            }
            handleDeleteGroup(idx);
            return { deletedIndex: idx };
          }
          if (action === 'set_all') {
            const rawGroups = Array.isArray(args.groups) ? args.groups : [];
            if (rawGroups.length === 0) {
              throw new Error('groups 至少需要包含 1 组');
            }
            const sliced = rawGroups.slice(0, MAX_COMPARE_GROUPS);
            const allPaths: string[] = [];
            for (const item of sliced) {
              if (typeof item?.leftImage === 'string' && item.leftImage) {
                allPaths.push(item.leftImage);
              }
              if (typeof item?.rightImage === 'string' && item.rightImage) {
                allPaths.push(item.rightImage);
              }
            }
            const statted = allPaths.length > 0 ? await window.api.statFiles(allPaths) : [];
            if (statted.length > 0) {
              mergeAssets(statted);
              setPinnedFiles((prev) => {
                const next = [...prev];
                for (const s of statted) {
                  if (!next.some((p) => samePath(p, s.path))) next.push(s.path);
                }
                return next;
              });
            }

            const builtGroups: CompareGroup[] = sliced.map((item: any, idx: number) => ({
              id: `grp-api-${Date.now()}-${idx}`,
              name: typeof item?.name === 'string' && item.name ? item.name : undefined,
              leftImage: typeof item?.leftImage === 'string' ? item.leftImage : null,
              rightImage: typeof item?.rightImage === 'string' ? item.rightImage : null,
              splitPosition:
                typeof item?.splitPosition === 'number'
                  ? Math.max(0, Math.min(100, item.splitPosition))
                  : 50,
            }));

            const nextActive =
              typeof args.activeIndex === 'number'
                ? Math.max(0, Math.min(builtGroups.length - 1, Math.floor(args.activeIndex)))
                : 0;

            setCompareGroups(builtGroups);
            setActiveGroupIndex(nextActive);
            setIsDirty(true);
            pushToast(`AI 已编排 ${builtGroups.length} 组对比画面`, 'success');
            return {
              totalGroups: builtGroups.length,
              activeGroupIndex: nextActive,
              compareGroups: builtGroups,
            };
          }
          throw new Error(`未知的对比组操作：${action}`);
        }

        case 'project_new': {
          handleNewProject();
          return { projectName: '未命名比对工程', projectPath: null };
        }

        case 'project_open': {
          if (!args.filePath || typeof args.filePath !== 'string') {
            throw new Error('缺少必填参数 filePath');
          }
          const res = await window.api.openProjectPath(args.filePath);
          if (res.error) throw new Error(res.error);
          if (!res.filePath || !res.data) throw new Error('未能打开工程文件');
          if (res.recent) setRecentProjects(res.recent);
          await applyLoadedProject(
            res.filePath,
            res.name || '比对工程',
            res.data,
            res.relinkedCount || 0,
            res.missingFiles || [],
            res.missingDirs || []
          );
          return {
            filePath: res.filePath,
            name: res.name,
            relinkedCount: res.relinkedCount || 0,
            missingFiles: res.missingFiles || [],
          };
        }

        case 'project_save': {
          const targetPath =
            typeof args.filePath === 'string' && args.filePath.trim()
              ? args.filePath.trim()
              : projectPath;
          if (!targetPath) {
            throw new Error('当前工程尚未命名，请传入 filePath 指定保存路径');
          }
          const res = await window.api.saveProjectDirect(
            targetPath,
            buildProjectPayload()
          );
          if (res.filePath) {
            setProjectPath(res.filePath);
            if (res.name) setProjectName(res.name);
            if (res.recent) setRecentProjects(res.recent);
            setIsDirty(false);
            pushToast(`AI 已保存工程：${res.name}.imgcmp`, 'success');
          }
          return { filePath: res.filePath, name: res.name };
        }

        case 'ui_layout': {
          if (
            args.dockPosition === 'left' ||
            args.dockPosition === 'right' ||
            args.dockPosition === 'top' ||
            args.dockPosition === 'bottom'
          ) {
            changeDockPosition(args.dockPosition);
          }
          if (typeof args.dockCollapsed === 'boolean') {
            setDockCollapsed(args.dockCollapsed);
          }
          if (typeof args.dockSize === 'number') {
            const pos = (args.dockPosition || dockPosition) as DockPosition;
            const isHoriz = pos === 'top' || pos === 'bottom';
            const clamped = isHoriz
              ? Math.max(172, Math.min(420, args.dockSize))
              : Math.max(296, Math.min(560, args.dockSize));
            setDockSize(Math.round(clamped));
          }
          if (args.theme === 'dark' || args.theme === 'light') {
            setTheme(args.theme);
          }
          if (typeof args.showCheckerboard === 'boolean') {
            setShowCheckerboard(args.showCheckerboard);
          }
          return {
            dockPosition: args.dockPosition || dockPosition,
            dockCollapsed:
              typeof args.dockCollapsed === 'boolean'
                ? args.dockCollapsed
                : dockCollapsed,
            theme: args.theme || theme,
            showCheckerboard:
              typeof args.showCheckerboard === 'boolean'
                ? args.showCheckerboard
                : showCheckerboard,
          };
        }

        case 'review_get': {
          if (typeof args.groupIndex === 'number') {
            const idx = Math.floor(args.groupIndex);
            const g = compareGroups[idx];
            if (!g) throw new Error(`找不到对比组索引 ${idx}`);
            const rev = getGroupReview(g);
            return {
              groupIndex: idx,
              name: g.name || `第 ${idx + 1} 组`,
              status: rev.status,
              pins: rev.pins,
              strokeCount: rev.strokes.length,
            };
          }
          return {
            activeGroupIndex: safeActiveIndex,
            customReviewTags,
            groups: compareGroups.map((g, idx) => {
              const rev = getGroupReview(g);
              return {
                groupIndex: idx,
                name: g.name || `第 ${idx + 1} 组`,
                status: rev.status,
                pins: rev.pins,
                strokeCount: rev.strokes.length,
              };
            }),
          };
        }

        case 'review_status': {
          const valid: ReviewStatus[] = ['approved', 'changes_requested', 'pending'];
          const st = args.status as ReviewStatus;
          if (!valid.includes(st)) {
            throw new Error(`无效的审核结论：${String(args.status)}`);
          }
          const targetIdx =
            typeof args.groupIndex === 'number'
              ? Math.floor(args.groupIndex)
              : safeActiveIndex;
          if (targetIdx < 0 || targetIdx >= compareGroups.length) {
            throw new Error(`无效的对比组索引：${targetIdx}`);
          }
          setCompareGroups((prev) =>
            prev.map((g, i) =>
              i === targetIdx
                ? {
                    ...g,
                    review: { ...getGroupReview(g), status: st, updatedAt: Date.now() },
                  }
                : g
            )
          );
          setIsDirty(true);
          pushToast('AI 已更新审核结论', 'info');
          return { groupIndex: targetIdx, status: st };
        }

        case 'review_pins': {
          const action = String(args.action || 'add');
          const targetIdx =
            typeof args.groupIndex === 'number'
              ? Math.floor(args.groupIndex)
              : safeActiveIndex;
          if (targetIdx < 0 || targetIdx >= compareGroups.length) {
            throw new Error(`无效的对比组索引：${targetIdx}`);
          }
          const targetGroup = compareGroups[targetIdx];
          const curRev = getGroupReview(targetGroup);

          const buildPinFromInput = (raw: any, num: number): ReviewPin => {
            const sev: ReviewSeverity =
              raw.severity === 'critical' || raw.severity === 'minor'
                ? raw.severity
                : 'major';
            const tgt: ReviewTarget = raw.target === 'right' ? 'right' : 'left';
            return {
              id: `pin-ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              number: num,
              x: Math.max(0, Math.min(1, Number(raw.x ?? 0.5))),
              y: Math.max(0, Math.min(1, Number(raw.y ?? 0.5))),
              target: tgt,
              text: String(raw.text || ''),
              severity: sev,
              tags: Array.isArray(raw.tags)
                ? raw.tags.filter((t: unknown): t is string => typeof t === 'string')
                : [],
              resolved: Boolean(raw.resolved),
              aiGenerated: raw.aiGenerated !== false,
              createdAt: Date.now(),
            };
          };

          let nextPins = [...curRev.pins];
          let addedPins: ReviewPin[] = [];

          if (action === 'add') {
            const nextNum =
              nextPins.reduce((m, p) => Math.max(m, p.number || 0), 0) + 1;
            const created = buildPinFromInput(args, nextNum);
            nextPins.push(created);
            addedPins = [created];
          } else if (action === 'batch_add') {
            const list = Array.isArray(args.pins) ? args.pins : [];
            if (list.length === 0) throw new Error('batch_add 时 pins 不能为空');
            let num = nextPins.reduce((m, p) => Math.max(m, p.number || 0), 0);
            for (const raw of list) {
              num += 1;
              const created = buildPinFromInput(raw, num);
              nextPins.push(created);
              addedPins.push(created);
            }
          } else if (action === 'update') {
            const id = String(args.pinId || '');
            if (!id) throw new Error('update 需要提供 pinId');
            nextPins = nextPins.map((p) => {
              if (p.id !== id) return p;
              return {
                ...p,
                ...(typeof args.text === 'string' ? { text: args.text } : {}),
                ...(args.severity === 'critical' ||
                args.severity === 'major' ||
                args.severity === 'minor'
                  ? { severity: args.severity }
                  : {}),
                ...(args.target === 'left' || args.target === 'right'
                  ? { target: args.target }
                  : {}),
                ...(Array.isArray(args.tags) ? { tags: args.tags } : {}),
                ...(typeof args.resolved === 'boolean' ? { resolved: args.resolved } : {}),
                ...(typeof args.aiGenerated === 'boolean'
                  ? { aiGenerated: args.aiGenerated }
                  : {}),
              };
            });
          } else if (action === 'delete') {
            const id = String(args.pinId || '');
            nextPins = nextPins.filter((p) => p.id !== id);
          } else if (action === 'clear') {
            nextPins = [];
          } else {
            throw new Error(`不支持的 review_pins action: ${action}`);
          }

          setCompareGroups((prev) =>
            prev.map((g, i) =>
              i === targetIdx
                ? {
                    ...g,
                    review: {
                      ...getGroupReview(g),
                      status:
                        addedPins.length > 0 && getGroupReview(g).status === 'pending'
                          ? 'changes_requested'
                          : getGroupReview(g).status,
                      pins: nextPins,
                      updatedAt: Date.now(),
                    },
                  }
                : g
            )
          );
          setIsDirty(true);
          if (addedPins.length > 0) {
            setShowAnnotations(true);
            if (args.openDrawer !== false) setReviewDrawerOpen(true);
            if (args.openAnnotationBar === true) setAnnotationBarOpen(true);
            pushToast(`AI 已写入 ${addedPins.length} 条预审反馈图钉`, 'success');
          } else if (typeof args.openAnnotationBar === 'boolean') {
            setAnnotationBarOpen(args.openAnnotationBar);
          }
          return {
            groupIndex: targetIdx,
            totalPins: nextPins.length,
            addedPins,
          };
        }

        default:
          throw new Error(`未支持的渲染层指令：${command}`);
      }
    },
    [
      applyLoadedProject,
      assetSortMode,
      assetsList,
      buildProjectPayload,
      changeDockPosition,
      compareGroups,
      directories,
      dockCollapsed,
      dockPosition,
      dockSize,
      handleAddGroup,
      handleChangeAssetSortMode,
      handleDeleteGroup,
      handleNewProject,
      handleNextGroup,
      handlePrevGroup,
      handleRemoveAssets,
      handleRenameGroup,
      handleSelectGroup,
      isDirty,
      leftImage,
      mergeAssets,
      projectName,
      projectPath,
      pushToast,
      recordHistory,
      rightImage,
      safeActiveIndex,
      setSplitPosition,
      showCheckerboard,
      splitPosition,
      swapImages,
      theme,
    ]
  );

  const apiCommandHandlerRef = useRef(handleApiCommand);
  apiCommandHandlerRef.current = handleApiCommand;

  useEffect(() => {
    const unsub = window.api.onApiCommand(async ({ requestId, command, args }) => {
      try {
        const data = await apiCommandHandlerRef.current(command, args || {});
        window.api.sendApiCommandResult({ requestId, ok: true, data });
      } catch (err: any) {
        window.api.sendApiCommandResult({
          requestId,
          ok: false,
          error: err?.message || String(err),
        });
      }
    });
    return unsub;
  }, []);

  return (
    <div className="app-shell">
      <TitleBar
        projectName={projectName}
        projectPath={projectPath}
        isDirty={isDirty}
        recentProjects={recentProjects}
        theme={theme}
        dockPosition={dockPosition}
        dockCollapsed={dockCollapsed}
        onNewProject={handleNewProject}
        onOpenProject={handleOpenProjectDialog}
        onOpenRecentProject={openProjectByPath}
        onClearRecentProjects={async () => {
          const list = await window.api.clearRecentProjects();
          setRecentProjects(list);
          pushToast('已清空最近工程记录', 'info');
        }}
        onSaveProject={() => handleSaveProject(false)}
        onSaveProjectAs={() => handleSaveProject(true)}
        onExportPortableZip={handleExportPortableZip}
        onOpenExportModal={(tab) => setExportModalState({ open: true, tab })}
        onOpenApiModal={() => setApiModalOpen(true)}
        onClearThumbCache={handleClearThumbCache}
        onAddDirectory={handleAddDirectory}
        onAddImages={handleAddImages}
        onRegisterFileAssoc={handleRegisterFileAssoc}
        onToggleTheme={() =>
          setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
        }
        onChangeDockPosition={changeDockPosition}
        onToggleDockCollapsed={() => setDockCollapsed((prev) => !prev)}
      />

      <main
        ref={workspaceRef}
        className={`workspace-area dock-${dockPosition}`}
      >
        <div className="viewport-shell">
          <CompareViewport
            leftImage={leftImage}
            rightImage={rightImage}
            fileVersions={fileVersions}
            recentHotReloadSide={recentHotReloadSide}
            splitPosition={splitPosition}
            onSplitPositionChange={setSplitPosition}
            compareGroups={compareGroups}
            activeGroupIndex={safeActiveIndex}
            totalGroups={compareGroups.length}
            maxGroups={MAX_COMPARE_GROUPS}
            canGoPrevGroup={canGoPrevGroup}
            canGoNextGroup={canGoNextGroup}
            onPrevGroup={handlePrevGroup}
            onNextGroup={handleNextGroup}
            onSelectGroup={handleSelectGroup}
            onAddGroup={handleAddGroup}
            onDeleteGroup={handleDeleteGroup}
            onRenameGroup={handleRenameGroup}
            onReorderGroup={handleReorderGroup}
            onOpenExportModal={(tab) => setExportModalState({ open: true, tab })}
            showCheckerboard={showCheckerboard}
            onToggleCheckerboard={() => setShowCheckerboard((prev) => !prev)}
            onSwapImages={swapImages}
            onClearCurrentGroup={handleClearCurrentGroup}
            onAssignSlot={assignSlot}
            onDropExternalFiles={handleDropExternalFiles}
            onOpenImagesDialog={handleAddImages}
            onOpenDirectoryDialog={handleAddDirectory}
            recentProjects={recentProjects}
            onOpenRecentProject={openProjectByPath}
            isAssetDraggingGlobal={isAssetDraggingGlobal}
            currentReview={currentReview}
            annotationBarOpen={annotationBarOpen}
            activeTool={activeTool}
            annotationTarget={annotationTarget}
            customTags={customReviewTags}
            showAnnotations={showAnnotations}
            reviewDrawerOpen={reviewDrawerOpen}
            selectedPinId={selectedPinId}
            focusPinSignal={focusPinSignal}
            onToggleAnnotationBar={() =>
              setAnnotationBarOpen((prev) => {
                const next = !prev;
                if (next) setShowAnnotations(true);
                return next;
              })
            }
            onChangeActiveTool={(tool) => {
              setActiveTool(tool);
              if (tool !== 'pan') setShowAnnotations(true);
            }}
            onChangeAnnotationTarget={setAnnotationTarget}
            onToggleShowAnnotations={() => setShowAnnotations((prev) => !prev)}
            onToggleReviewDrawer={() => setReviewDrawerOpen((prev) => !prev)}
            onSelectPin={setSelectedPinId}
            onCreatePin={handleCreatePin}
            onUpdatePin={handleUpdatePin}
            onDeletePin={handleDeletePin}
            onAddStroke={handleAddStroke}
            onUndoStroke={handleUndoStroke}
            onClearStrokes={handleClearStrokes}
          />

          {/* P0 美术审核反馈侧边栏（紧贴视口左右边框，智能避让资产栏） */}
          <ReviewDrawer
            open={reviewDrawerOpen}
            dockPosition={dockPosition}
            group={currentGroup}
            groupIndex={safeActiveIndex}
            totalGroups={compareGroups.length}
            hasBothImages={hasBothImages}
            annotationTarget={annotationTarget}
            customTags={customReviewTags}
            selectedPinId={selectedPinId}
            onClose={() => setReviewDrawerOpen(false)}
            onChangeAnnotationTarget={setAnnotationTarget}
            onChangeCustomTags={handleChangeCustomReviewTags}
            onChangeStatus={handleChangeReviewStatus}
            onFocusPin={handleFocusPin}
            onToggleResolvePin={handleToggleResolvePin}
            onUpdatePin={handleUpdatePin}
            onDeletePin={handleDeletePin}
            onCopyChecklist={handleCopyReviewChecklist}
            onExportFeedbackPng={handleExportReviewFeedbackPng}
            onExportHtmlReport={handleExportReviewHtmlReport}
          />
        </div>

        <AssetDock
          dockRef={dockRef}
          position={dockPosition}
          size={dockSize}
          collapsed={dockCollapsed}
          isResizing={isResizingDock}
          onStartDockDrag={handleStartDockDrag}
          onStartResize={handleStartResize}
          onChangePosition={changeDockPosition}
          onToggleCollapsed={() => setDockCollapsed((prev) => !prev)}
          directories={directories}
          assets={assetsList}
          assetSortMode={assetSortMode}
          onChangeAssetSortMode={handleChangeAssetSortMode}
          onReorderAssets={handleReorderAssets}
          fileVersions={fileVersions}
          leftImage={leftImage}
          rightImage={rightImage}
          history={history}
          imageHistory={imageHistory}
          onAssignSlot={assignSlot}
          onRestoreHistoryPair={restoreHistoryPair}
          onClearHistory={() => {
            setHistory([]);
            setImageHistory([]);
            setIsDirty(true);
            pushToast('已清空多图历史记录', 'info');
          }}
          onAddDirectory={handleAddDirectory}
          onRemoveDirectory={handleRemoveDirectory}
          onAddImages={handleAddImages}
          onRemoveAssets={handleRemoveAssets}
          onAutoPairGroups={handleAutoPairGroups}
          onAssetDragStateChange={setIsAssetDraggingGlobal}
          onDropExternalToDock={(paths) => handleDropExternalFiles(paths)}
        />

        {/* 资产栏收起时的边缘中心极简三角展开把手 */}
        {dockCollapsed && (
          <button
            type="button"
            className={`dock-reopen-triangle pos-${dockPosition}`}
            onClick={() => setDockCollapsed(false)}
            title="展开资产栏 (Ctrl+B)"
            aria-label="展开资产栏"
          >
            <svg width="10" height="10" viewBox="0 0 10 10">
              {dockPosition === 'left' && <polygon points="7.5,5 2.5,1.5 2.5,8.5" />}
              {dockPosition === 'right' && <polygon points="2.5,5 7.5,1.5 7.5,8.5" />}
              {dockPosition === 'top' && <polygon points="5,7.5 1.5,2.5 8.5,2.5" />}
              {dockPosition === 'bottom' && <polygon points="5,2.5 1.5,7.5 8.5,7.5" />}
            </svg>
          </button>
        )}

        {/* 拖动资产栏时显示四边磁吸停靠预览层 */}
        {dockDragState?.active && (
          <DockDropOverlay
            activeTarget={dockDragState.target}
            pointerPos={dockDragState.pointer}
          />
        )}
      </main>

      {/* 缺失资源批量重连向导弹窗 */}
      <MissingResourcesModal
        missingFiles={missingResources.files}
        missingDirs={missingResources.dirs}
        onRelinkByFolder={handleRelinkMissingByFolder}
        onClose={() => setMissingResources({ files: [], dirs: [] })}
      />

      {/* 多组拼接图与自动滑块演示视频导出弹窗 */}
      <ExportModal
        open={exportModalState.open}
        initialTab={exportModalState.tab}
        projectName={projectName}
        compareGroups={compareGroups}
        activeGroupIndex={safeActiveIndex}
        fileVersions={fileVersions}
        onClose={() => setExportModalState((prev) => ({ ...prev, open: false }))}
        onNotify={pushToast}
      />

      {/* 本地免 MCP AI 接口与专属 Skill 管理弹窗 */}
      <ApiModal
        open={apiModalOpen}
        onClose={() => setApiModalOpen(false)}
        onNotify={pushToast}
      />

      {/* 极简微提示栈 */}
      <div className="toast-stack">
        {toasts.map((t) => (
          <div key={t.id} className={`toast-item ${t.type || 'info'}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
