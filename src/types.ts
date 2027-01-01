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

export type ReviewStatus = 'pending' | 'approved' | 'changes_requested';
export type ReviewSeverity = 'critical' | 'major' | 'minor';
export type ReviewTarget = 'left' | 'right';
export type AnnotationTool = 'pan' | 'pin' | 'pen' | 'arrow' | 'rect' | 'ellipse';

export interface ReviewPin {
  id: string;
  number: number;
  x: number;
  y: number;
  target?: ReviewTarget;
  text: string;
  severity: ReviewSeverity;
  tags: string[];
  resolved: boolean;
  aiGenerated?: boolean;
  createdAt: number;
}

export interface RedlineStroke {
  id: string;
  tool: 'pen' | 'arrow' | 'rect' | 'ellipse';
  target?: ReviewTarget;
  color: string;
  width: number;
  points: { x: number; y: number; p?: number }[];
}

export interface GroupReviewData {
  status: ReviewStatus;
  pins: ReviewPin[];
  strokes: RedlineStroke[];
  updatedAt?: number;
}

export interface CompareGroup {
  id: string;
  name?: string;
  leftImage: string | null;
  rightImage: string | null;
  splitPosition: number;
  review?: GroupReviewData;
}

export interface RecentProject {
  path: string;
  name: string;
  lastOpenedAt: number;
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
  customReviewTags?: string[];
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

export interface ToastItem {
  id: string;
  text: string;
  type?: 'info' | 'success' | 'warning' | 'error';
}

export interface ApiRuntimeStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  baseUrl: string;
  requireAuth: boolean;
  token: string;
  runtimeFile: string;
  skillPath: string | null;
  error?: string;
}

declare global {
  interface Window {
    api: {
      minimizeWindow: () => Promise<void>;
      toggleMaximizeWindow: () => Promise<boolean>;
      closeWindow: () => Promise<void>;
      isWindowMaximized: () => Promise<boolean>;
      onMaximizedChanged: (cb: (maximized: boolean) => void) => () => void;
      getPathForFile: (file: File) => string;
      getImageDimensions: (
        filePath: string
      ) => Promise<{ width: number; height: number } | null>;
      openImagesDialog: () => Promise<ImageAsset[]>;
      openDirectoryDialog: () => Promise<{ dir: string; assets: ImageAsset[] } | null>;
      scanDirectory: (dirPath: string) => Promise<ImageAsset[]>;
      inspectPaths: (
        paths: string[]
      ) => Promise<{
        dirs: { dir: string; assets: ImageAsset[] }[];
        files: ImageAsset[];
        projects: string[];
      }>;
      statFiles: (paths: string[]) => Promise<ImageAsset[]>;
      revealInExplorer: (targetPath: string) => Promise<void>;
      syncWatchers: (directories: string[], files: string[]) => Promise<boolean>;
      onFileChanged: (cb: (event: FileChangeEvent) => void) => () => void;
      getInitialProject: () => Promise<string | null>;
      saveProject: (
        filePath: string | null,
        data: ProjectFileData,
        saveAs?: boolean
      ) => Promise<{
        canceled?: boolean;
        filePath?: string;
        name?: string;
        recent?: RecentProject[];
      }>;
      saveProjectDirect: (
        filePath: string,
        data: ProjectFileData
      ) => Promise<{
        canceled?: boolean;
        filePath?: string;
        name?: string;
        recent?: RecentProject[];
      }>;
      getApiStatus: () => Promise<ApiRuntimeStatus | null>;
      updateApiConfig: (patch: {
        enabled?: boolean;
        port?: number;
        requireAuth?: boolean;
        regenerateToken?: boolean;
      }) => Promise<ApiRuntimeStatus | null>;
      getApiPromptText: () => Promise<string>;
      getApiToolsJson: () => Promise<string>;
      getApiSkillMarkdown: () => Promise<string>;
      exportApiSkill: () => Promise<{
        canceled?: boolean;
        ok?: boolean;
        filePath?: string;
      }>;
      installLocalApiSkill: () => Promise<{
        ok: boolean;
        filePath?: string;
        message: string;
      }>;
      onApiCommand: (
        cb: (envelope: {
          requestId: string;
          command: string;
          args: Record<string, any>;
        }) => void
      ) => () => void;
      sendApiCommandResult: (payload: {
        requestId: string;
        ok: boolean;
        data?: any;
        error?: string;
      }) => void;
      exportPortableZip: (
        projectName: string,
        data: ProjectFileData,
        assetFilePaths: string[]
      ) => Promise<{
        canceled?: boolean;
        ok?: boolean;
        fileCount?: number;
        zipPath?: string;
        error?: string;
      }>;
      openProjectDialog: () => Promise<{
        canceled?: boolean;
        error?: string;
        filePath?: string;
        name?: string;
        data?: ProjectFileData;
        relinkedCount?: number;
        missingFiles?: string[];
        missingDirs?: string[];
        recent?: RecentProject[];
      }>;
      openProjectPath: (filePath: string) => Promise<{
        canceled?: boolean;
        error?: string;
        filePath?: string;
        name?: string;
        data?: ProjectFileData;
        relinkedCount?: number;
        missingFiles?: string[];
        missingDirs?: string[];
        recent?: RecentProject[];
      }>;
      getRecentProjects: () => Promise<RecentProject[]>;
      clearRecentProjects: () => Promise<RecentProject[]>;
      clearThumbnailCache: () => Promise<{
        removedFiles: number;
        freedBytes: number;
      }>;
      relinkMissingResources: (
        missingFiles: string[],
        missingDirs: string[]
      ) => Promise<{
        canceled?: boolean;
        searchDir?: string;
        fileMapping?: Record<string, string>;
        dirMapping?: Record<string, string>;
        matchedFileCount?: number;
        matchedDirCount?: number;
      }>;
      onRecentProjectsUpdated: (cb: (list: RecentProject[]) => void) => () => void;
      onOpenProjectExternal: (cb: (filePath: string) => void) => () => void;
      registerFileAssociation: () => Promise<{ ok: boolean; message: string }>;
      exportBatchSplitImages: (payload: {
        projectName: string;
        groups: {
          index: number;
          name: string;
          leftImage: string | null;
          rightImage: string | null;
          splitPosition: number;
        }[];
        splitMode: 'current' | 'half';
        drawDividerLine: boolean;
      }) => Promise<{
        canceled?: boolean;
        ok?: boolean;
        outputDir?: string;
        exportedCount?: number;
        error?: string;
      }>;
      exportReviewFeedbackPng: (payload: {
        projectName: string;
        scope: 'current' | 'all';
        groups: {
          index: number;
          name: string;
          leftImage: string | null;
          rightImage: string | null;
          splitPosition: number;
          review?: GroupReviewData;
        }[];
      }) => Promise<{
        canceled?: boolean;
        ok?: boolean;
        filePath?: string;
        outputDir?: string;
        exportedCount?: number;
        error?: string;
      }>;
      exportReviewHtmlReport: (payload: {
        projectName: string;
        activeGroupIndex: number;
        theme: 'dark' | 'light';
        showCheckerboard: boolean;
        showAnnotations: boolean;
        reviewDrawerOpen: boolean;
        dockPosition: DockPosition;
        dockSize: number;
        dockCollapsed: boolean;
        assetSortMode: AssetSortMode;
        directories: string[];
        assets: ImageAsset[];
        history: HistoryPair[];
        groups: {
          index: number;
          name: string;
          leftImage: string | null;
          rightImage: string | null;
          splitPosition: number;
          review?: GroupReviewData;
        }[];
      }) => Promise<{
        canceled?: boolean;
        ok?: boolean;
        filePath?: string;
        groupCount?: number;
        error?: string;
      }>;
      saveExportedVideo: (payload: {
        defaultFileName: string;
        ext: 'mp4' | 'webm';
        bytes: Uint8Array;
      }) => Promise<{
        canceled?: boolean;
        ok?: boolean;
        filePath?: string;
        error?: string;
      }>;
      openFolderPath: (dirPath: string) => Promise<void>;
    };
  }
}
