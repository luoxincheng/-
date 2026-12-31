import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  protocol,
  shell,
} from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import chokidar, { FSWatcher } from 'chokidar';
import {
  FileChangeEvent,
  ImageAsset,
  ProjectFileData,
  RecentProject,
} from './types';
import {
  clearAllThumbnailCache,
  getImageDimensions,
  getThumbnailBuffer,
  getViewportImageBuffer,
  initImagePipeline,
  isSupportedImageFile,
} from './imagePipeline';
import {
  attachRelativePaths,
  batchRelinkMissingResources,
  exportPortableProjectZip,
  resolveProjectPathsOnLoad,
} from './projectIO';
import {
  BatchExportSplitOptions,
  exportBatchSplitImagesToDir,
} from './exportTools';
import {
  exportBatchFeedbackPngs,
  exportInteractiveHtmlReport,
  exportSingleFeedbackPng,
  ReviewExportGroupPayload,
} from './reviewExport';
import { ApiRuntimeStatus, LocalAiApiServer } from './apiServer';
import * as os from 'os';
import * as crypto from 'crypto';

const execFileAsync = promisify(execFile);

const PROJECT_EXT = '.imgcmp';
const MAX_RECENT_PROJECTS = 5;

let mainWindow: BrowserWindow | null = null;
let pendingProjectPath: string | null = null;
let apiServer: LocalAiApiServer | null = null;

// 主进程 -> 渲染进程双向 API 调用挂起队列
const pendingApiCalls = new Map<
  string,
  {
    resolve: (data: any) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  }
>();

function dispatchRendererCommand(
  command: string,
  args: Record<string, any>,
  timeoutMs = 15000
): Promise<any> {
  return new Promise((resolve, reject) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      reject(new Error('LumenDiff 窗口尚未就绪'));
      return;
    }
    const requestId = `req_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const timer = setTimeout(() => {
      pendingApiCalls.delete(requestId);
      reject(new Error(`执行动作 ${command} 超时（${timeoutMs}ms）`));
    }, timeoutMs);

    pendingApiCalls.set(requestId, { resolve, reject, timer });
    mainWindow.webContents.send('api:command', { requestId, command, args });
  });
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function captureWindowPng(options: {
  savePath?: string;
  includeBase64?: boolean;
}) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    throw new Error('LumenDiff 窗口尚未就绪');
  }
  const image = await mainWindow.webContents.capturePage();
  const size = image.getSize();
  const pngBuffer = image.toPNG();
  let savedPath: string | undefined;

  if (options.savePath) {
    const resolved = path.resolve(options.savePath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    await fs.promises.writeFile(resolved, pngBuffer);
    savedPath = resolved;
  }

  return {
    width: size.width,
    height: size.height,
    savePath: savedPath,
    dataUrl: options.includeBase64
      ? `data:image/png;base64,${pngBuffer.toString('base64')}`
      : undefined,
  };
}

// 文件热更新监听器
const dirWatchers = new Map<string, FSWatcher>();
const fileWatchers = new Map<string, FSWatcher>();

function normalizePath(p: string): string {
  return path.resolve(p);
}

function extractProjectArg(argv: string[]): string | null {
  for (const arg of argv.slice(1)) {
    if (!arg || arg.startsWith('-')) continue;
    const cleaned = arg.replace(/^"|"$/g, '');
    if (cleaned.toLowerCase().endsWith(PROJECT_EXT)) {
      const resolved = path.resolve(cleaned);
      if (fs.existsSync(resolved)) {
        return resolved;
      }
    }
  }
  return null;
}

function getAppIconPath(): string | undefined {
  const candidates = [
    path.join(process.resourcesPath || '', 'icon.ico'),
    path.join(process.resourcesPath || '', 'icon.png'),
    path.join(__dirname, '../build/icon.ico'),
    path.join(__dirname, '../build/icon.png'),
    path.join(__dirname, '../dist/icon.png'),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return undefined;
}

// ---------- 最近工程存储 ----------
function getRecentProjectsFilePath(): string {
  return path.join(app.getPath('userData'), 'recent-projects.json');
}

function readRecentProjects(): RecentProject[] {
  try {
    const file = getRecentProjectsFilePath();
    if (!fs.existsSync(file)) return [];
    const raw = fs.readFileSync(file, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item.path === 'string')
      .slice(0, MAX_RECENT_PROJECTS);
  } catch {
    return [];
  }
}

function writeRecentProjects(list: RecentProject[]): RecentProject[] {
  const trimmed = list.slice(0, MAX_RECENT_PROJECTS);
  try {
    const file = getRecentProjectsFilePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(trimmed, null, 2), 'utf-8');
  } catch (err) {
    console.error('Failed to write recent projects:', err);
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('recent-projects-updated', trimmed);
  }
  return trimmed;
}

function pushRecentProject(filePath: string): RecentProject[] {
  const normalized = normalizePath(filePath);
  const current = readRecentProjects().filter(
    (item) => normalizePath(item.path).toLowerCase() !== normalized.toLowerCase()
  );
  const next: RecentProject[] = [
    {
      path: normalized,
      name: path.basename(normalized, PROJECT_EXT),
      lastOpenedAt: Date.now(),
    },
    ...current,
  ].slice(0, MAX_RECENT_PROJECTS);
  return writeRecentProjects(next);
}

// ---------- 资产读取与扫描 ----------
function statToImageAsset(filePath: string): ImageAsset | null {
  try {
    const normalized = normalizePath(filePath);
    if (!isSupportedImageFile(normalized)) return null;
    const stat = fs.statSync(normalized);
    if (!stat.isFile()) return null;
    return {
      path: normalized,
      name: path.basename(normalized),
      dir: path.dirname(normalized),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ext: path.extname(normalized).toLowerCase(),
    };
  } catch {
    return null;
  }
}

function scanDirectoryImages(dirPath: string): ImageAsset[] {
  const results: ImageAsset[] = [];
  try {
    const normalizedDir = normalizePath(dirPath);
    if (!fs.existsSync(normalizedDir)) return results;
    const entries = fs.readdirSync(normalizedDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile()) {
        const fullPath = path.join(normalizedDir, entry.name);
        const asset = statToImageAsset(fullPath);
        if (asset) results.push(asset);
      }
    }
    results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  } catch (err) {
    console.error('Failed to scan directory:', dirPath, err);
  }
  return results;
}

// ---------- 文件热更新监听 ----------
function notifyFileChange(
  filePath: string,
  event: 'change' | 'add' | 'unlink'
) {
  const normalized = normalizePath(filePath);
  if (!isSupportedImageFile(normalized)) return;

  let mtimeMs = Date.now();
  let size = 0;
  if (event !== 'unlink') {
    try {
      const st = fs.statSync(normalized);
      mtimeMs = st.mtimeMs;
      size = st.size;
    } catch {
      return;
    }
  }

  const payload: FileChangeEvent = {
    path: normalized,
    event,
    mtimeMs,
    size,
    dir: path.dirname(normalized),
    name: path.basename(normalized),
    ext: path.extname(normalized).toLowerCase(),
  };

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('file-changed', payload);
  }
}

async function syncWatchTargets(directories: string[], files: string[]) {
  const nextDirs = new Set(
    directories
      .filter((d) => typeof d === 'string' && fs.existsSync(d))
      .map(normalizePath)
  );
  const nextFiles = new Set(
    files
      .filter((f) => typeof f === 'string' && fs.existsSync(f))
      .map(normalizePath)
  );

  for (const [dir, watcher] of dirWatchers.entries()) {
    if (!nextDirs.has(dir)) {
      await watcher.close().catch(() => {});
      dirWatchers.delete(dir);
    }
  }

  for (const dir of nextDirs) {
    if (!dirWatchers.has(dir)) {
      const watcher = chokidar.watch(dir, {
        depth: 0,
        ignoreInitial: true,
        awaitWriteFinish: {
          stabilityThreshold: 120,
          pollInterval: 40,
        },
      });
      watcher.on('add', (p) => notifyFileChange(p, 'add'));
      watcher.on('change', (p) => notifyFileChange(p, 'change'));
      watcher.on('unlink', (p) => notifyFileChange(p, 'unlink'));
      watcher.on('error', (err) => console.error('Dir watcher error:', err));
      dirWatchers.set(dir, watcher);
    }
  }

  for (const [file, watcher] of fileWatchers.entries()) {
    if (!nextFiles.has(file)) {
      await watcher.close().catch(() => {});
      fileWatchers.delete(file);
    }
  }

  for (const file of nextFiles) {
    const parentDir = path.dirname(file);
    if (nextDirs.has(parentDir)) continue;
    if (!fileWatchers.has(file)) {
      const watcher = chokidar.watch(file, {
        ignoreInitial: true,
        awaitWriteFinish: {
          stabilityThreshold: 100,
          pollInterval: 35,
        },
      });
      watcher.on('change', (p) => notifyFileChange(p, 'change'));
      watcher.on('add', (p) => notifyFileChange(p, 'change'));
      watcher.on('unlink', (p) => notifyFileChange(p, 'unlink'));
      watcher.on('error', (err) => console.error('File watcher error:', err));
      fileWatchers.set(file, watcher);
    }
  }
}

async function closeAllWatchers() {
  const tasks: Promise<void>[] = [];
  for (const watcher of dirWatchers.values()) {
    tasks.push(watcher.close().catch(() => {}));
  }
  for (const watcher of fileWatchers.values()) {
    tasks.push(watcher.close().catch(() => {}));
  }
  dirWatchers.clear();
  fileWatchers.clear();
  await Promise.all(tasks);
}

// ---------- Windows .imgcmp 文件关联注册（免管理员权限 HKCU） ----------
async function registerWindowsFileAssociation(): Promise<{
  ok: boolean;
  message: string;
}> {
  if (process.platform !== 'win32') {
    return { ok: false, message: '当前系统非 Windows，无需注册 Windows 注册表关联。' };
  }
  try {
    const progId = 'LumenDiff.Project.1';
    const exePath = process.execPath;
    const iconPath = getAppIconPath();
    let commandValue: string;
    if (app.isPackaged) {
      commandValue = `"${exePath}" "%1"`;
    } else {
      const appRoot = path.resolve(__dirname, '..');
      commandValue = `"${exePath}" "${appRoot}" "%1"`;
    }

    const iconRegVal =
      iconPath && iconPath.toLowerCase().endsWith('.ico')
        ? `"${iconPath}"`
        : `"${exePath}",0`;

    const regCommands: string[][] = [
      ['add', `HKCU\\Software\\Classes\\${PROJECT_EXT}`, '/ve', '/d', progId, '/f'],
      [
        'add',
        `HKCU\\Software\\Classes\\${progId}`,
        '/ve',
        '/d',
        'LumenDiff 图像比对工程文件',
        '/f',
      ],
      [
        'add',
        `HKCU\\Software\\Classes\\${progId}\\DefaultIcon`,
        '/ve',
        '/d',
        iconRegVal,
        '/f',
      ],
      [
        'add',
        `HKCU\\Software\\Classes\\${progId}\\shell\\open\\command`,
        '/ve',
        '/d',
        commandValue,
        '/f',
      ],
    ];

    for (const args of regCommands) {
      await execFileAsync('reg.exe', args);
    }

    return {
      ok: true,
      message: '已成功关联 .imgcmp 工程文件，现在可在资源管理器中双击直接打开！',
    };
  } catch (err: any) {
    return {
      ok: false,
      message: `文件关联注册失败：${err?.message || String(err)}`,
    };
  }
}

// ---------- 创建桌面窗口 ----------
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 900,
    minWidth: 920,
    minHeight: 600,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#0f1116',
    icon: getAppIconPath(),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window-maximized-changed', true);
  });
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window-maximized-changed', false);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
  const distHtml = path.join(__dirname, '../dist/index.html');
  if (!app.isPackaged && process.env.NODE_ENV === 'development') {
    mainWindow.loadURL(devServerUrl);
  } else if (!app.isPackaged && !fs.existsSync(distHtml)) {
    mainWindow.loadURL(devServerUrl);
  } else {
    mainWindow.loadFile(distHtml);
  }
}

// ---------- 硬件加速性能调优开关 ----------
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('ignore-gpu-blocklist');

// ---------- 单实例锁定与双击打开支持 ----------
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  pendingProjectPath = extractProjectArg(process.argv);

  app.on('second-instance', (_event, commandLine) => {
    const projectPath = extractProjectArg(commandLine);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      if (projectPath) {
        mainWindow.webContents.send('open-project-external', projectPath);
      }
    } else if (projectPath) {
      pendingProjectPath = projectPath;
    }
  });

  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'imgfile',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        bypassCSP: false,
        stream: true,
      },
    },
    {
      scheme: 'imgthumb',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        bypassCSP: false,
        stream: true,
      },
    },
  ]);

  app.whenReady().then(() => {
    initImagePipeline(app.getPath('userData'));

    // 比对视图图像协议：支持智能代理降采样与专业格式无损转换
    protocol.handle('imgfile', async (request) => {
      try {
        const url = new URL(request.url);
        const filePath = url.searchParams.get('path');
        const mode = url.searchParams.get('mode') === 'proxy' ? 'proxy' : 'full';
        const maxEdge = parseInt(url.searchParams.get('max') || '2560', 10) || 2560;

        if (!filePath) return new Response('Missing path', { status: 400 });
        const normalized = normalizePath(filePath);
        if (!fs.existsSync(normalized)) return new Response('Not found', { status: 404 });

        const entry = await getViewportImageBuffer(normalized, mode, maxEdge);
        return new Response(new Uint8Array(entry.buffer), {
          status: 200,
          headers: {
            'Content-Type': entry.contentType,
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'Pragma': 'no-cache',
          },
        });
      } catch (err) {
        return new Response(String(err), { status: 500 });
      }
    });

    // 资产栏缩略图极速缓存协议（sharp 内存 LRU + 磁盘持久化）
    protocol.handle('imgthumb', async (request) => {
      try {
        const url = new URL(request.url);
        const filePath = url.searchParams.get('path');
        const w = Math.min(640, Math.max(96, parseInt(url.searchParams.get('w') || '320', 10) || 320));
        if (!filePath) return new Response('Missing path', { status: 400 });
        const normalized = normalizePath(filePath);
        if (!fs.existsSync(normalized)) return new Response('Not found', { status: 404 });

        const entry = await getThumbnailBuffer(normalized, w);
        return new Response(new Uint8Array(entry.buffer), {
          status: 200,
          headers: {
            'Content-Type': entry.contentType,
            'Cache-Control': 'no-store',
          },
        });
      } catch (err) {
        return new Response(String(err), { status: 500 });
      }
    });

    registerIpcHandlers();
    createMainWindow();

    // 启动内置免 MCP 本地 AI HTTP REST API 服务（默认 127.0.0.1:17890）
    apiServer = new LocalAiApiServer({
      userDataDir: app.getPath('userData'),
      exePath: process.execPath,
      dispatchRendererCommand,
      captureWindowPng,
      focusMainWindow,
      exportSplitImagesDirect: async (opts) => {
        const snap = await dispatchRendererCommand('get_export_payload', {});
        const groups = Array.isArray(snap.compareGroups) ? snap.compareGroups : [];
        const validGroups = groups
          .map((g: any, idx: number) => ({
            index: idx,
            name: g.name || `对比组 ${idx + 1}`,
            leftImage: g.leftImage || null,
            rightImage: g.rightImage || null,
            splitPosition:
              typeof g.splitPosition === 'number' ? g.splitPosition : 50,
          }))
          .filter((g: any) => g.leftImage || g.rightImage);
        if (validGroups.length === 0) {
          throw new Error('当前工程没有任何可导出的对比图');
        }
        const outDir = path.resolve(opts.outputDir);
        fs.mkdirSync(outDir, { recursive: true });
        return exportBatchSplitImagesToDir(outDir, {
          projectName: snap.projectName || 'LumenDiff',
          groups: validGroups,
          splitMode: opts.splitMode === 'half' ? 'half' : 'current',
          drawDividerLine: opts.drawDividerLine !== false,
        });
      },
      exportPortableZipDirect: async (opts) => {
        const snap = await dispatchRendererCommand('get_export_payload', {});
        const outZip = path.resolve(
          opts.outputPath.toLowerCase().endsWith('.zip')
            ? opts.outputPath
            : `${opts.outputPath}.zip`
        );
        fs.mkdirSync(path.dirname(outZip), { recursive: true });
        return exportPortableProjectZip(
          outZip,
          snap.projectName || 'LumenDiff工程',
          snap.data,
          snap.assetFilePaths || []
        );
      },
    });
    apiServer.start().catch((err) => {
      console.error('Failed to start local AI API server:', err);
    });
  });

  app.on('window-all-closed', async () => {
    await closeAllWatchers();
    await apiServer?.stop().catch(() => {});
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}

// ---------- IPC 通道注册 ----------
function registerIpcHandlers() {
  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:toggle-maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });
  ipcMain.handle('window:close', () => mainWindow?.close());
  ipcMain.handle('window:is-maximized', () => mainWindow?.isMaximized() ?? false);

  ipcMain.handle('project:get-initial', () => {
    const p = pendingProjectPath;
    pendingProjectPath = null;
    return p;
  });

  ipcMain.handle('image:get-dimensions', async (_e, filePath: string) => {
    return getImageDimensions(filePath);
  });

  ipcMain.handle('dialog:open-images', async () => {
    if (!mainWindow) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择图片文件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '图像文件（含 PSD / HDR / TIFF）',
          extensions: [
            'png',
            'jpg',
            'jpeg',
            'webp',
            'bmp',
            'gif',
            'avif',
            'svg',
            'tif',
            'tiff',
            'psd',
            'hdr',
          ],
        },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (res.canceled) return [];
    return res.filePaths.map(statToImageAsset).filter((x): x is ImageAsset => x !== null);
  });

  ipcMain.handle('dialog:open-directory', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择图片目录',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const dir = normalizePath(res.filePaths[0]);
    const assets = scanDirectoryImages(dir);
    return { dir, assets };
  });

  ipcMain.handle('fs:scan-directory', (_e, dirPath: string) => {
    return scanDirectoryImages(dirPath);
  });

  ipcMain.handle('fs:inspect-paths', (_e, paths: string[]) => {
    const dirs: { dir: string; assets: ImageAsset[] }[] = [];
    const files: ImageAsset[] = [];
    const projects: string[] = [];

    for (const p of paths) {
      if (!p) continue;
      const normalized = normalizePath(p);
      if (!fs.existsSync(normalized)) continue;
      const st = fs.statSync(normalized);
      if (st.isDirectory()) {
        dirs.push({ dir: normalized, assets: scanDirectoryImages(normalized) });
      } else if (st.isFile()) {
        if (normalized.toLowerCase().endsWith(PROJECT_EXT)) {
          projects.push(normalized);
        } else {
          const asset = statToImageAsset(normalized);
          if (asset) files.push(asset);
        }
      }
    }
    return { dirs, files, projects };
  });

  ipcMain.handle('fs:stat-files', (_e, paths: string[]) => {
    return paths.map(statToImageAsset).filter((x): x is ImageAsset => x !== null);
  });

  ipcMain.handle('fs:reveal-in-explorer', (_e, targetPath: string) => {
    if (targetPath && fs.existsSync(targetPath)) {
      shell.showItemInFolder(targetPath);
    }
  });

  ipcMain.handle('fs:open-folder', async (_e, dirPath: string) => {
    if (dirPath && fs.existsSync(dirPath)) {
      await shell.openPath(dirPath);
    }
  });

  ipcMain.handle(
    'watcher:sync',
    async (_e, payload: { directories: string[]; files: string[] }) => {
      await syncWatchTargets(payload.directories || [], payload.files || []);
      return true;
    }
  );

  // 接收渲染进程回传的 AI API 执行结果
  ipcMain.on(
    'api:command-result',
    (
      _e,
      payload: { requestId: string; ok: boolean; data?: any; error?: string }
    ) => {
      const pending = pendingApiCalls.get(payload.requestId);
      if (!pending) return;
      clearTimeout(pending.timer);
      pendingApiCalls.delete(payload.requestId);
      if (payload.ok) {
        pending.resolve(payload.data);
      } else {
        pending.reject(new Error(payload.error || '命令执行失败'));
      }
    }
  );

  // 本地 AI API 状态与配置管理
  ipcMain.handle('api:get-status', (): ApiRuntimeStatus | null => {
    return apiServer ? apiServer.getStatus() : null;
  });

  ipcMain.handle(
    'api:update-config',
    async (
      _e,
      patch: {
        enabled?: boolean;
        port?: number;
        requireAuth?: boolean;
        regenerateToken?: boolean;
      }
    ) => {
      if (!apiServer) return null;
      return apiServer.updateConfig(patch);
    }
  );

  ipcMain.handle('api:get-prompt', () => {
    return apiServer ? apiServer.getPromptText() : '';
  });

  ipcMain.handle('api:get-tools-json', () => {
    return apiServer ? apiServer.getToolsJson() : '[]';
  });

  ipcMain.handle('api:get-skill-md', () => {
    return apiServer ? apiServer.getSkillMarkdown() : '';
  });

  ipcMain.handle('api:export-skill', async () => {
    if (!mainWindow || !apiServer) return { canceled: true };
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '导出 LumenDiff 专属 AI Skill (SKILL.md)',
      defaultPath: 'SKILL.md',
      filters: [{ name: 'Agent Skill Markdown (*.md)', extensions: ['md'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    await fs.promises.writeFile(res.filePath, apiServer.getSkillMarkdown(), 'utf-8');
    return { canceled: false, ok: true, filePath: res.filePath };
  });

  // 一键安装专属 Skill 到本机通用 AI Skills 目录（~/.gemini/config/skills/lumendiff-control/SKILL.md）
  ipcMain.handle('api:install-local-skill', async () => {
    if (!apiServer) return { ok: false, message: 'API 服务未初始化' };
    try {
      const targetDir = path.join(
        os.homedir(),
        '.gemini',
        'config',
        'skills',
        'lumendiff-control'
      );
      fs.mkdirSync(targetDir, { recursive: true });
      const targetFile = path.join(targetDir, 'SKILL.md');
      await fs.promises.writeFile(targetFile, apiServer.getSkillMarkdown(), 'utf-8');
      return {
        ok: true,
        filePath: targetFile,
        message: `已安装专属 Skill 至：${targetFile}`,
      };
    } catch (err: any) {
      return {
        ok: false,
        message: `安装 Skill 失败：${err?.message || String(err)}`,
      };
    }
  });

  // 静默直接保存工程到指定路径（供 AI API 调用，避免弹窗阻塞）
  ipcMain.handle(
    'project:save-direct',
    async (_e, payload: { filePath: string; data: ProjectFileData }) => {
      const rawTarget = payload.filePath;
      const targetPath = rawTarget.toLowerCase().endsWith(PROJECT_EXT)
        ? rawTarget
        : `${rawTarget}${PROJECT_EXT}`;
      const normalized = normalizePath(targetPath);
      fs.mkdirSync(path.dirname(normalized), { recursive: true });
      const projectName = path.basename(normalized, PROJECT_EXT);
      const finalData = attachRelativePaths(normalized, {
        ...payload.data,
        version: 2,
        name: projectName,
        updatedAt: new Date().toISOString(),
      });
      await fs.promises.writeFile(
        normalized,
        JSON.stringify(finalData, null, 2),
        'utf-8'
      );
      const recent = pushRecentProject(normalized);
      return {
        canceled: false,
        filePath: normalized,
        name: projectName,
        recent,
      };
    }
  );

  // 保存 / 另存为工程（自动附带相对路径兜底）
  ipcMain.handle(
    'project:save',
    async (
      _e,
      payload: {
        filePath: string | null;
        saveAs?: boolean;
        data: ProjectFileData;
      }
    ) => {
      if (!mainWindow) return { canceled: true };
      let targetPath = payload.saveAs ? null : payload.filePath;

      if (!targetPath) {
        const defaultName = payload.data.name
          ? `${payload.data.name.replace(/[\\/:*?"<>|]/g, '_')}${PROJECT_EXT}`
          : `未命名比对工程${PROJECT_EXT}`;
        const res = await dialog.showSaveDialog(mainWindow, {
          title: payload.saveAs ? '另存为比对工程' : '保存比对工程',
          defaultPath: targetPath || defaultName,
          filters: [{ name: 'LumenDiff 比对工程 (*.imgcmp)', extensions: ['imgcmp'] }],
        });
        if (res.canceled || !res.filePath) {
          return { canceled: true };
        }
        targetPath = res.filePath.toLowerCase().endsWith(PROJECT_EXT)
          ? res.filePath
          : `${res.filePath}${PROJECT_EXT}`;
      }

      const normalized = normalizePath(targetPath);
      const projectName = path.basename(normalized, PROJECT_EXT);
      const finalData = attachRelativePaths(normalized, {
        ...payload.data,
        version: 2,
        name: projectName,
        updatedAt: new Date().toISOString(),
      });

      fs.writeFileSync(normalized, JSON.stringify(finalData, null, 2), 'utf-8');
      const recent = pushRecentProject(normalized);
      return {
        canceled: false,
        filePath: normalized,
        name: projectName,
        recent,
      };
    }
  );

  // 导出便携工程包 (.zip 含图)
  ipcMain.handle(
    'project:export-portable-zip',
    async (
      _e,
      payload: {
        projectName: string;
        data: ProjectFileData;
        assetFilePaths: string[];
      }
    ) => {
      if (!mainWindow) return { canceled: true };
      const safeName = (payload.projectName || 'LumenDiff便携工程').replace(
        /[\\/:*?"<>|]/g,
        '_'
      );
      const res = await dialog.showSaveDialog(mainWindow, {
        title: '导出便携工程包 (.zip 含全部图片)',
        defaultPath: `${safeName}_portable.zip`,
        filters: [{ name: '便携工程压缩包 (*.zip)', extensions: ['zip'] }],
      });
      if (res.canceled || !res.filePath) return { canceled: true };

      try {
        const outPath = res.filePath.toLowerCase().endsWith('.zip')
          ? res.filePath
          : `${res.filePath}.zip`;
        const result = await exportPortableProjectZip(
          outPath,
          payload.projectName,
          payload.data,
          payload.assetFilePaths
        );
        return { canceled: false, ok: true, ...result };
      } catch (err: any) {
        return {
          canceled: false,
          ok: false,
          error: `导出便携工程失败：${err?.message || String(err)}`,
        };
      }
    }
  );

  ipcMain.handle('project:open-dialog', async () => {
    if (!mainWindow) return { canceled: true };
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '打开比对工程',
      properties: ['openFile'],
      filters: [{ name: 'LumenDiff 比对工程 (*.imgcmp)', extensions: ['imgcmp'] }],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true };
    }
    return loadProjectFromDisk(res.filePaths[0]);
  });

  ipcMain.handle('project:open-path', async (_e, filePath: string) => {
    return loadProjectFromDisk(filePath);
  });

  ipcMain.handle('project:get-recent', () => readRecentProjects());
  ipcMain.handle('project:clear-recent', () => writeRecentProjects([]));
  ipcMain.handle('cache:clear-thumbnails', async () => {
    return clearAllThumbnailCache();
  });
  ipcMain.handle(
    'project:relink-missing',
    async (
      _e,
      payload: { missingFiles: string[]; missingDirs: string[] }
    ) => {
      if (!mainWindow) return { canceled: true };
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '选择包含缺失图片的新父文件夹',
        properties: ['openDirectory'],
      });
      if (res.canceled || res.filePaths.length === 0) {
        return { canceled: true };
      }
      const matched = batchRelinkMissingResources(
        res.filePaths[0],
        payload.missingFiles || [],
        payload.missingDirs || []
      );
      return {
        canceled: false,
        searchDir: res.filePaths[0],
        ...matched,
      };
    }
  );
  ipcMain.handle('system:register-file-association', () =>
    registerWindowsFileAssociation()
  );

  // 导出带红笔涂鸦、编号图钉与右侧修改意见栏的高清审图反馈 PNG
  ipcMain.handle(
    'export:review-feedback-png',
    async (
      _e,
      payload: {
        projectName: string;
        scope: 'current' | 'all';
        groups: ReviewExportGroupPayload[];
      }
    ) => {
      if (!mainWindow) return { canceled: true };
      const groups = Array.isArray(payload.groups) ? payload.groups : [];
      if (groups.length === 0) {
        return { canceled: false, ok: false, error: '没有可导出的对比组' };
      }

      if (payload.scope === 'current' || groups.length === 1) {
        const target = groups[0];
        const safeName = (target.name || `第${target.index + 1}组`).replace(
          /[\\/:*?"<>|]/g,
          '_'
        );
        const res = await dialog.showSaveDialog(mainWindow, {
          title: '导出美术审核反馈图 (PNG)',
          defaultPath: `${safeName}_审核反馈.png`,
          filters: [{ name: 'PNG 审核反馈图 (*.png)', extensions: ['png'] }],
        });
        if (res.canceled || !res.filePath) return { canceled: true };
        try {
          const outPath = res.filePath.toLowerCase().endsWith('.png')
            ? res.filePath
            : `${res.filePath}.png`;
          const out = await exportSingleFeedbackPng(outPath, target);
          return { canceled: false, ok: true, filePath: out.filePath, exportedCount: 1 };
        } catch (err: any) {
          return {
            canceled: false,
            ok: false,
            error: `导出反馈图失败：${err?.message || String(err)}`,
          };
        }
      }

      const res = await dialog.showOpenDialog(mainWindow, {
        title: '选择批量审核反馈图导出目录',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (res.canceled || res.filePaths.length === 0) return { canceled: true };
      try {
        const out = await exportBatchFeedbackPngs(res.filePaths[0], groups);
        return {
          canceled: false,
          ok: true,
          outputDir: out.outputDir,
          exportedCount: out.exportedCount,
        };
      } catch (err: any) {
        return {
          canceled: false,
          ok: false,
          error: `批量导出反馈图失败：${err?.message || String(err)}`,
        };
      }
    }
  );

  // 导出零依赖单文件交互式 HTML 审片报告
  ipcMain.handle(
    'export:review-html-report',
    async (
      _e,
      payload: {
        projectName: string;
        groups: ReviewExportGroupPayload[];
      }
    ) => {
      if (!mainWindow) return { canceled: true };
      const safeProj = (payload.projectName || 'LumenDiff审片报告').replace(
        /[\\/:*?"<>|]/g,
        '_'
      );
      const res = await dialog.showSaveDialog(mainWindow, {
        title: '导出交互式审片报告 (.html)',
        defaultPath: `${safeProj}_审片报告.html`,
        filters: [{ name: '单文件交互式 HTML 审片报告 (*.html)', extensions: ['html'] }],
      });
      if (res.canceled || !res.filePath) return { canceled: true };
      try {
        const outPath = res.filePath.toLowerCase().endsWith('.html')
          ? res.filePath
          : `${res.filePath}.html`;
        const out = await exportInteractiveHtmlReport(
          outPath,
          payload.projectName,
          payload.groups || []
        );
        return {
          canceled: false,
          ok: true,
          filePath: out.filePath,
          groupCount: out.groupCount,
        };
      } catch (err: any) {
        return {
          canceled: false,
          ok: false,
          error: `导出交互式报告失败：${err?.message || String(err)}`,
        };
      }
    }
  );

  // 一键批量导出多组 50/50 或当前中线拼接对比 PNG 图
  ipcMain.handle(
    'export:batch-split-images',
    async (_e, payload: BatchExportSplitOptions) => {
      if (!mainWindow) return { canceled: true };
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '选择批量对比拼接图导出文件夹',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (res.canceled || res.filePaths.length === 0) {
        return { canceled: true };
      }
      try {
        const result = await exportBatchSplitImagesToDir(res.filePaths[0], payload);
        return {
          canceled: false,
          ok: true,
          outputDir: result.outputDir,
          exportedCount: result.exportedCount,
        };
      } catch (err: any) {
        return {
          canceled: false,
          ok: false,
          error: `导出拼接图失败：${err?.message || String(err)}`,
        };
      }
    }
  );

  // 保存前端离屏 GPU 录制的自动扫过滑块演示视频 (.mp4 / .webm)
  ipcMain.handle(
    'export:save-video',
    async (
      _e,
      payload: {
        defaultFileName: string;
        ext: 'mp4' | 'webm';
        bytes: Uint8Array;
      }
    ) => {
      if (!mainWindow) return { canceled: true };
      const ext = payload.ext === 'mp4' ? 'mp4' : 'webm';
      const safeBase = (payload.defaultFileName || 'LumenDiff对比演示').replace(
        /[\\/:*?"<>|]/g,
        '_'
      );
      const res = await dialog.showSaveDialog(mainWindow, {
        title: '保存自动滑块对比演示视频',
        defaultPath: `${safeBase}.${ext}`,
        filters: [
          ext === 'mp4'
            ? { name: 'MP4 视频 (*.mp4)', extensions: ['mp4'] }
            : { name: 'WebM 高清视频 (*.webm)', extensions: ['webm'] },
        ],
      });
      if (res.canceled || !res.filePath) {
        return { canceled: true };
      }
      try {
        const target = res.filePath.toLowerCase().endsWith(`.${ext}`)
          ? res.filePath
          : `${res.filePath}.${ext}`;
        await fs.promises.writeFile(target, Buffer.from(payload.bytes));
        return { canceled: false, ok: true, filePath: target };
      } catch (err: any) {
        return {
          canceled: false,
          ok: false,
          error: `保存演示视频失败：${err?.message || String(err)}`,
        };
      }
    }
  );
}

function loadProjectFromDisk(filePath: string) {
  try {
    const normalized = normalizePath(filePath);
    if (!fs.existsSync(normalized)) {
      return {
        canceled: false,
        error: `工程文件不存在或已被移动：${normalized}`,
      };
    }
    const raw = fs.readFileSync(normalized, 'utf-8');
    const parsed = JSON.parse(raw) as ProjectFileData;
    const { data, relinkedCount, missingFiles, missingDirs } =
      resolveProjectPathsOnLoad(normalized, parsed);
    const recent = pushRecentProject(normalized);
    return {
      canceled: false,
      filePath: normalized,
      name: path.basename(normalized, PROJECT_EXT),
      data,
      relinkedCount,
      missingFiles,
      missingDirs,
      recent,
    };
  } catch (err: any) {
    return {
      canceled: false,
      error: `无法解析工程文件：${err?.message || String(err)}`,
    };
  }
}
