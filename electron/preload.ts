import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { FileChangeEvent, ProjectFileData, RecentProject } from './types';

const api = {
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggle-maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  isWindowMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  onMaximizedChanged: (cb: (maximized: boolean) => void) => {
    const listener = (_e: unknown, maximized: boolean) => cb(maximized);
    ipcRenderer.on('window-maximized-changed', listener);
    return () => ipcRenderer.removeListener('window-maximized-changed', listener);
  },

  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return (file as any).path || '';
    }
  },

  getImageDimensions: (filePath: string) =>
    ipcRenderer.invoke('image:get-dimensions', filePath) as Promise<{
      width: number;
      height: number;
    } | null>,

  openImagesDialog: () => ipcRenderer.invoke('dialog:open-images'),
  openDirectoryDialog: () => ipcRenderer.invoke('dialog:open-directory'),
  scanDirectory: (dirPath: string) => ipcRenderer.invoke('fs:scan-directory', dirPath),
  inspectPaths: (paths: string[]) => ipcRenderer.invoke('fs:inspect-paths', paths),
  statFiles: (paths: string[]) => ipcRenderer.invoke('fs:stat-files', paths),
  revealInExplorer: (targetPath: string) => ipcRenderer.invoke('fs:reveal-in-explorer', targetPath),

  syncWatchers: (directories: string[], files: string[]) =>
    ipcRenderer.invoke('watcher:sync', { directories, files }),
  onFileChanged: (cb: (event: FileChangeEvent) => void) => {
    const listener = (_e: unknown, payload: FileChangeEvent) => cb(payload);
    ipcRenderer.on('file-changed', listener);
    return () => ipcRenderer.removeListener('file-changed', listener);
  },

  getInitialProject: () => ipcRenderer.invoke('project:get-initial') as Promise<string | null>,
  saveProject: (filePath: string | null, data: ProjectFileData, saveAs = false) =>
    ipcRenderer.invoke('project:save', { filePath, saveAs, data }),
  saveProjectDirect: (filePath: string, data: ProjectFileData) =>
    ipcRenderer.invoke('project:save-direct', { filePath, data }),
  // 本地 AI API 管理与双向控制桥
  getApiStatus: () => ipcRenderer.invoke('api:get-status'),
  updateApiConfig: (patch: {
    enabled?: boolean;
    port?: number;
    requireAuth?: boolean;
    regenerateToken?: boolean;
  }) => ipcRenderer.invoke('api:update-config', patch),
  getApiPromptText: () => ipcRenderer.invoke('api:get-prompt') as Promise<string>,
  getApiToolsJson: () => ipcRenderer.invoke('api:get-tools-json') as Promise<string>,
  getApiSkillMarkdown: () => ipcRenderer.invoke('api:get-skill-md') as Promise<string>,
  exportApiSkill: () => ipcRenderer.invoke('api:export-skill'),
  installLocalApiSkill: () => ipcRenderer.invoke('api:install-local-skill'),
  onApiCommand: (
    cb: (envelope: {
      requestId: string;
      command: string;
      args: Record<string, any>;
    }) => void
  ) => {
    const listener = (
      _e: unknown,
      envelope: { requestId: string; command: string; args: Record<string, any> }
    ) => cb(envelope);
    ipcRenderer.on('api:command', listener);
    return () => ipcRenderer.removeListener('api:command', listener);
  },
  sendApiCommandResult: (payload: {
    requestId: string;
    ok: boolean;
    data?: any;
    error?: string;
  }) => {
    ipcRenderer.send('api:command-result', payload);
  },
  exportPortableZip: (
    projectName: string,
    data: ProjectFileData,
    assetFilePaths: string[]
  ) =>
    ipcRenderer.invoke('project:export-portable-zip', {
      projectName,
      data,
      assetFilePaths,
    }) as Promise<{
      canceled?: boolean;
      ok?: boolean;
      fileCount?: number;
      zipPath?: string;
      error?: string;
    }>,
  openProjectDialog: () => ipcRenderer.invoke('project:open-dialog'),
  openProjectPath: (filePath: string) => ipcRenderer.invoke('project:open-path', filePath),
  getRecentProjects: () => ipcRenderer.invoke('project:get-recent') as Promise<RecentProject[]>,
  clearRecentProjects: () => ipcRenderer.invoke('project:clear-recent') as Promise<RecentProject[]>,
  clearThumbnailCache: () =>
    ipcRenderer.invoke('cache:clear-thumbnails') as Promise<{
      removedFiles: number;
      freedBytes: number;
    }>,
  relinkMissingResources: (missingFiles: string[], missingDirs: string[]) =>
    ipcRenderer.invoke('project:relink-missing', {
      missingFiles,
      missingDirs,
    }) as Promise<{
      canceled?: boolean;
      searchDir?: string;
      fileMapping?: Record<string, string>;
      dirMapping?: Record<string, string>;
      matchedFileCount?: number;
      matchedDirCount?: number;
    }>,
  onRecentProjectsUpdated: (cb: (list: RecentProject[]) => void) => {
    const listener = (_e: unknown, list: RecentProject[]) => cb(list);
    ipcRenderer.on('recent-projects-updated', listener);
    return () => ipcRenderer.removeListener('recent-projects-updated', listener);
  },
  onOpenProjectExternal: (cb: (filePath: string) => void) => {
    const listener = (_e: unknown, filePath: string) => cb(filePath);
    ipcRenderer.on('open-project-external', listener);
    return () => ipcRenderer.removeListener('open-project-external', listener);
  },

  registerFileAssociation: () =>
    ipcRenderer.invoke('system:register-file-association') as Promise<{
      ok: boolean;
      message: string;
    }>,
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
  }) => ipcRenderer.invoke('export:batch-split-images', payload),
  exportReviewFeedbackPng: (payload: {
    projectName: string;
    scope: 'current' | 'all';
    groups: any[];
  }) => ipcRenderer.invoke('export:review-feedback-png', payload),
  exportReviewHtmlReport: (payload: {
    projectName: string;
    groups: any[];
  }) => ipcRenderer.invoke('export:review-html-report', payload),
  saveExportedVideo: (payload: {
    defaultFileName: string;
    ext: 'mp4' | 'webm';
    bytes: Uint8Array;
  }) => ipcRenderer.invoke('export:save-video', payload),
  openFolderPath: (dirPath: string) => ipcRenderer.invoke('fs:open-folder', dirPath),
};

contextBridge.exposeInMainWorld('api', api);

export type ElectronAPI = typeof api;
