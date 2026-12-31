export type DockPosition = 'left' | 'right' | 'top' | 'bottom';

export type AssetSortMode =
  | 'custom'
  | 'mtime-desc'
  | 'mtime-asc'
  | 'name-asc'
  | 'name-desc'
  | 'size-desc'
  | 'size-asc'
  | 'ext-asc';

export interface ImageAsset {
  path: string;
  name: string;
  dir: string;
  size: number;
  mtimeMs: number;
  ext: string;
}

export interface HistoryPair {
  id: string;
  leftImage: string | null;
  rightImage: string | null;
  timestamp: number;
  label?: string;
}

export interface CompareGroup {
  id: string;
  name?: string;
  leftImage: string | null;
  rightImage: string | null;
  splitPosition: number;
}

export interface RecentProject {
  path: string;
  name: string;
  lastOpenedAt: number;
}

export interface RelativeProjectPaths {
  leftImage?: string | null;
  rightImage?: string | null;
  directories?: string[];
  pinnedFiles?: string[];
  customAssetOrder?: string[];
  compareGroups?: {
    id: string;
    leftImage: string | null;
    rightImage: string | null;
    splitPosition: number;
  }[];
  history?: {
    id: string;
    leftImage: string | null;
    rightImage: string | null;
    timestamp: number;
  }[];
  imageHistory?: string[];
}

export interface ProjectFileData {
  version: 2 | 1;
  name: string;
  updatedAt: string;
  leftImage: string | null;
  rightImage: string | null;
  splitPosition: number;
  compareGroups?: CompareGroup[];
  activeGroupIndex?: number;
  dockPosition: DockPosition;
  dockSize: number;
  dockCollapsed: boolean;
  directories: string[];
  pinnedFiles: string[];
  excludedFiles?: string[];
  assetSortMode?: AssetSortMode;
  customAssetOrder?: string[];
  history: HistoryPair[];
  imageHistory: string[];
  relativePaths?: RelativeProjectPaths;
  viewSettings?: {
    showCheckerboard: boolean;
    theme: 'dark' | 'light';
  };
}

export interface FileChangeEvent {
  path: string;
  event: 'change' | 'add' | 'unlink';
  mtimeMs: number;
  size: number;
  dir: string;
  name: string;
  ext: string;
}
