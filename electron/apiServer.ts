import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import {
  buildAiPromptText,
  buildFunctionCallingTools,
  buildOpenApiSpec,
  readBundledSkillMarkdown,
  resolveBundledSkillPath,
} from './apiSchema';

export interface ApiConfig {
  enabled: boolean;
  port: number;
  requireAuth: boolean;
  token: string;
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

export interface ApiCommandEnvelope {
  requestId: string;
  command: string;
  args: Record<string, any>;
}

export interface ApiServerHooks {
  userDataDir: string;
  exePath: string;
  dispatchRendererCommand: (
    command: string,
    args: Record<string, any>,
    timeoutMs?: number
  ) => Promise<any>;
  captureWindowPng: (options: {
    savePath?: string;
    includeBase64?: boolean;
  }) => Promise<{
    width: number;
    height: number;
    savePath?: string;
    dataUrl?: string;
  }>;
  exportSplitImagesDirect: (options: {
    outputDir: string;
    splitMode?: 'current' | 'half';
    drawDividerLine?: boolean;
  }) => Promise<{ outputDir: string; exportedCount: number }>;
  exportPortableZipDirect: (options: {
    outputPath: string;
  }) => Promise<{ fileCount: number; zipPath: string }>;
  focusMainWindow: () => void;
}

const DEFAULT_PORT = 17890;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

function generateToken(): string {
  return `ld_${crypto.randomBytes(18).toString('hex')}`;
}

export class LocalAiApiServer {
  private server: http.Server | null = null;
  private config: ApiConfig;
  private activePort: number = DEFAULT_PORT;
  private lastError: string | undefined;
  private readonly configPath: string;
  private readonly runtimeFilePath: string;

  constructor(private readonly hooks: ApiServerHooks) {
    this.configPath = path.join(hooks.userDataDir, 'api-config.json');
    this.runtimeFilePath = path.join(hooks.userDataDir, 'api-runtime.json');
    this.config = this.loadConfig();
  }

  private loadConfig(): ApiConfig {
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = JSON.parse(fs.readFileSync(this.configPath, 'utf-8'));
        return {
          enabled: raw.enabled !== false,
          port:
            typeof raw.port === 'number' && raw.port >= 1024 && raw.port <= 65535
              ? Math.round(raw.port)
              : DEFAULT_PORT,
          requireAuth: Boolean(raw.requireAuth),
          token:
            typeof raw.token === 'string' && raw.token.length >= 8
              ? raw.token
              : generateToken(),
        };
      }
    } catch {
      // use default
    }
    const created: ApiConfig = {
      enabled: true,
      port: DEFAULT_PORT,
      requireAuth: false,
      token: generateToken(),
    };
    this.saveConfig(created);
    return created;
  }

  private saveConfig(cfg: ApiConfig) {
    try {
      fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(cfg, null, 2), 'utf-8');
    } catch (err) {
      console.error('Failed to save API config:', err);
    }
  }

  private writeRuntimeFile(running: boolean) {
    try {
      fs.mkdirSync(path.dirname(this.runtimeFilePath), { recursive: true });
      const payload = {
        app: 'LumenDiff',
        version: '1.1.0',
        running,
        port: this.activePort,
        baseUrl: `http://127.0.0.1:${this.activePort}`,
        requireAuth: this.config.requireAuth,
        pid: process.pid,
        exePath: this.hooks.exePath,
        skillPath: resolveBundledSkillPath(),
        updatedAt: new Date().toISOString(),
      };
      fs.writeFileSync(
        this.runtimeFilePath,
        JSON.stringify(payload, null, 2),
        'utf-8'
      );
    } catch {
      // ignore
    }
  }

  getStatus(): ApiRuntimeStatus {
    const running = Boolean(this.server && this.server.listening);
    const port = running ? this.activePort : this.config.port;
    return {
      enabled: this.config.enabled,
      running,
      port,
      baseUrl: `http://127.0.0.1:${port}`,
      requireAuth: this.config.requireAuth,
      token: this.config.token,
      runtimeFile: this.runtimeFilePath,
      skillPath: resolveBundledSkillPath(),
      error: this.lastError,
    };
  }

  getPromptText(): string {
    const st = this.getStatus();
    return buildAiPromptText(st.baseUrl, st.requireAuth, st.token);
  }

  getToolsJson(): string {
    return JSON.stringify(buildFunctionCallingTools(), null, 2);
  }

  getSkillMarkdown(): string {
    return readBundledSkillMarkdown();
  }

  async start(): Promise<ApiRuntimeStatus> {
    if (!this.config.enabled) {
      await this.stop();
      return this.getStatus();
    }
    if (this.server && this.server.listening) {
      return this.getStatus();
    }

    this.lastError = undefined;
    const basePort = this.config.port || DEFAULT_PORT;

    for (let offset = 0; offset <= 20; offset++) {
      const candidatePort = basePort + offset;
      const ok = await this.tryListen(candidatePort);
      if (ok) {
        this.activePort = candidatePort;
        this.writeRuntimeFile(true);
        return this.getStatus();
      }
    }

    this.lastError = `端口 ${basePort}~${basePort + 20} 均被占用，本地 AI API 启动失败`;
    this.writeRuntimeFile(false);
    return this.getStatus();
  }

  private tryListen(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        this.handleRequest(req, res).catch((err) => {
          this.sendJson(res, 500, {
            ok: false,
            error: err?.message || String(err),
          });
        });
      });

      srv.once('error', () => {
        resolve(false);
      });

      srv.listen(port, '127.0.0.1', () => {
        this.server = srv;
        resolve(true);
      });
    });
  }

  async stop(): Promise<ApiRuntimeStatus> {
    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
    this.writeRuntimeFile(false);
    return this.getStatus();
  }

  async updateConfig(
    patch: Partial<Pick<ApiConfig, 'enabled' | 'port' | 'requireAuth'>> & {
      regenerateToken?: boolean;
    }
  ): Promise<ApiRuntimeStatus> {
    const needRestart =
      patch.enabled !== undefined ||
      (patch.port !== undefined && patch.port !== this.config.port);

    if (patch.enabled !== undefined) this.config.enabled = Boolean(patch.enabled);
    if (
      typeof patch.port === 'number' &&
      patch.port >= 1024 &&
      patch.port <= 65535
    ) {
      this.config.port = Math.round(patch.port);
    }
    if (patch.requireAuth !== undefined) {
      this.config.requireAuth = Boolean(patch.requireAuth);
    }
    if (patch.regenerateToken) {
      this.config.token = generateToken();
    }

    this.saveConfig(this.config);

    if (needRestart) {
      await this.stop();
      if (this.config.enabled) {
        await this.start();
      }
    } else {
      this.writeRuntimeFile(Boolean(this.server && this.server.listening));
    }
    return this.getStatus();
  }

  private setCorsHeaders(res: http.ServerResponse) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-API-Key'
    );
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown) {
    this.setCorsHeaders(res);
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body, null, 2));
  }

  private sendText(
    res: http.ServerResponse,
    status: number,
    text: string,
    contentType = 'text/plain; charset=utf-8'
  ) {
    this.setCorsHeaders(res);
    res.statusCode = status;
    res.setHeader('Content-Type', contentType);
    res.end(text);
  }

  private readJsonBody(req: http.IncomingMessage): Promise<Record<string, any>> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;

      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_BODY_BYTES) {
          reject(new Error('请求体超过 2MB 上限'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });

      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf-8').trim();
        if (!text) {
          resolve({});
          return;
        }
        try {
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === 'object') {
            resolve(parsed);
          } else {
            reject(new Error('JSON 请求体必须是对象'));
          }
        } catch (err: any) {
          reject(new Error(`无效的 JSON 请求体：${err?.message || ''}`));
        }
      });

      req.on('error', reject);
    });
  }

  private isAuthorized(req: http.IncomingMessage): boolean {
    if (!this.config.requireAuth) return true;
    const authHeader = String(req.headers['authorization'] || '');
    const apiKeyHeader = String(req.headers['x-api-key'] || '');
    const bearer = authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
    return bearer === this.config.token || apiKeyHeader === this.config.token;
  }

  private async executeUnifiedAction(
    toolName: string,
    args: Record<string, any> = {}
  ): Promise<any> {
    switch (toolName) {
      case 'get_app_state':
        return this.hooks.dispatchRendererCommand('get_state', {});

      case 'compare_images': {
        if (args.focusWindow !== false) {
          this.hooks.focusMainWindow();
        }
        return this.hooks.dispatchRendererCommand('compare', args);
      }

      case 'set_split_position':
        return this.hooks.dispatchRendererCommand('split', args);

      case 'swap_compare_images':
        return this.hooks.dispatchRendererCommand('swap', {});

      case 'import_assets':
        return this.hooks.dispatchRendererCommand('assets_import', args);

      case 'remove_assets':
        return this.hooks.dispatchRendererCommand('assets_remove', args);

      case 'set_asset_sort':
        return this.hooks.dispatchRendererCommand('assets_sort', args);

      case 'manage_compare_groups':
        return this.hooks.dispatchRendererCommand('groups', args);

      case 'manage_project': {
        const action = String(args.action || '');
        if (action === 'new') {
          return this.hooks.dispatchRendererCommand('project_new', {});
        }
        if (action === 'open') {
          return this.hooks.dispatchRendererCommand('project_open', {
            filePath: args.filePath,
          });
        }
        if (action === 'save') {
          return this.hooks.dispatchRendererCommand('project_save', {
            filePath: args.filePath,
          });
        }
        throw new Error(`不支持的 project action: ${action}`);
      }

      case 'set_ui_layout': {
        if (args.focusWindow) {
          this.hooks.focusMainWindow();
        }
        return this.hooks.dispatchRendererCommand('ui_layout', args);
      }

      case 'export_split_images': {
        if (!args.outputDir || typeof args.outputDir !== 'string') {
          throw new Error('缺少必填参数 outputDir');
        }
        return this.hooks.exportSplitImagesDirect({
          outputDir: args.outputDir,
          splitMode: args.splitMode === 'half' ? 'half' : 'current',
          drawDividerLine: args.drawDividerLine !== false,
        });
      }

      case 'export_portable_zip': {
        if (!args.outputPath || typeof args.outputPath !== 'string') {
          throw new Error('缺少必填参数 outputPath');
        }
        return this.hooks.exportPortableZipDirect({
          outputPath: args.outputPath,
        });
      }

      case 'capture_window':
        return this.hooks.captureWindowPng({
          savePath: typeof args.savePath === 'string' ? args.savePath : undefined,
          includeBase64: Boolean(args.includeBase64),
        });

      case 'get_review_feedback':
        return this.hooks.dispatchRendererCommand('review_get', args);

      case 'set_review_status':
        return this.hooks.dispatchRendererCommand('review_status', args);

      case 'manage_review_pins':
        return this.hooks.dispatchRendererCommand('review_pins', args);

      default:
        throw new Error(`未知的 AI 动作名：${toolName}`);
    }
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ) {
    const method = (req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', `http://127.0.0.1:${this.activePort}`);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (method === 'OPTIONS') {
      this.setCorsHeaders(res);
      res.statusCode = 204;
      res.end();
      return;
    }

    // 公开只读发现接口
    if (method === 'GET' && (pathname === '/' || pathname === '/api/v1/health')) {
      const st = this.getStatus();
      this.sendJson(res, 200, {
        ok: true,
        app: 'LumenDiff',
        version: '1.1.0',
        baseUrl: st.baseUrl,
        port: st.port,
        requireAuth: st.requireAuth,
        endpoints: {
          openapi: `${st.baseUrl}/api/v1/openapi.json`,
          tools: `${st.baseUrl}/api/v1/tools`,
          skill: `${st.baseUrl}/api/v1/skill`,
          prompt: `${st.baseUrl}/api/v1/prompt`,
          action: `${st.baseUrl}/api/v1/action`,
          state: `${st.baseUrl}/api/v1/state`,
        },
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/v1/openapi.json') {
      const st = this.getStatus();
      this.sendJson(res, 200, buildOpenApiSpec(st.baseUrl, st.requireAuth));
      return;
    }

    if (method === 'GET' && pathname === '/api/v1/tools') {
      this.sendJson(res, 200, {
        ok: true,
        actionEndpoint: `${this.getStatus().baseUrl}/api/v1/action`,
        tools: buildFunctionCallingTools(),
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/v1/skill') {
      this.sendText(res, 200, readBundledSkillMarkdown(), 'text/markdown; charset=utf-8');
      return;
    }

    if (method === 'GET' && pathname === '/api/v1/prompt') {
      const st = this.getStatus();
      this.sendText(
        res,
        200,
        buildAiPromptText(
          st.baseUrl,
          st.requireAuth,
          st.requireAuth ? '<请在应用内查看Token>' : ''
        )
      );
      return;
    }

    // 以下控制接口需要校验可选 Token
    if (!this.isAuthorized(req)) {
      this.sendJson(res, 401, {
        ok: false,
        error: '未授权：请在 Header 中携带 Authorization: Bearer <token>',
      });
      return;
    }

    // GET /api/v1/state
    if (method === 'GET' && pathname === '/api/v1/state') {
      const data = await this.executeUnifiedAction('get_app_state', {});
      this.sendJson(res, 200, { ok: true, data });
      return;
    }

    // GET /api/v1/review
    if (method === 'GET' && pathname === '/api/v1/review') {
      const groupIdxParam = url.searchParams.get('groupIndex');
      const args: Record<string, any> = {};
      if (groupIdxParam !== null && groupIdxParam !== '') {
        const parsedIdx = parseInt(groupIdxParam, 10);
        if (!Number.isNaN(parsedIdx)) args.groupIndex = parsedIdx;
      }
      const data = await this.executeUnifiedAction('get_review_feedback', args);
      this.sendJson(res, 200, { ok: true, data });
      return;
    }

    if (method !== 'POST') {
      this.sendJson(res, 404, {
        ok: false,
        error: `未找到接口：${method} ${pathname}（可访问 GET /api/v1/openapi.json 查看所有接口）`,
      });
      return;
    }

    let body: Record<string, any>;
    try {
      body = await this.readJsonBody(req);
    } catch (err: any) {
      this.sendJson(res, 400, { ok: false, error: err?.message || 'JSON 解析失败' });
      return;
    }

    let result: any;
    try {
      switch (pathname) {
        case '/api/v1/action': {
          const tool = String(body.tool || body.name || '');
          const args =
            body.arguments && typeof body.arguments === 'object'
              ? body.arguments
              : body.args && typeof body.args === 'object'
              ? body.args
              : {};
          if (!tool) {
            this.sendJson(res, 400, {
              ok: false,
              error: '缺少 tool 字段，请参考 GET /api/v1/tools',
            });
            return;
          }
          result = await this.executeUnifiedAction(tool, args);
          break;
        }
        case '/api/v1/compare':
          result = await this.executeUnifiedAction('compare_images', body);
          break;
        case '/api/v1/compare/split':
          result = await this.executeUnifiedAction('set_split_position', body);
          break;
        case '/api/v1/compare/swap':
          result = await this.executeUnifiedAction('swap_compare_images', {});
          break;
        case '/api/v1/assets/import':
          result = await this.executeUnifiedAction('import_assets', body);
          break;
        case '/api/v1/assets/remove':
          result = await this.executeUnifiedAction('remove_assets', body);
          break;
        case '/api/v1/assets/sort':
          result = await this.executeUnifiedAction('set_asset_sort', body);
          break;
        case '/api/v1/groups':
          result = await this.executeUnifiedAction('manage_compare_groups', body);
          break;
        case '/api/v1/project/new':
          result = await this.executeUnifiedAction('manage_project', {
            action: 'new',
          });
          break;
        case '/api/v1/project/open':
          result = await this.executeUnifiedAction('manage_project', {
            action: 'open',
            filePath: body.filePath,
          });
          break;
        case '/api/v1/project/save':
          result = await this.executeUnifiedAction('manage_project', {
            action: 'save',
            filePath: body.filePath,
          });
          break;
        case '/api/v1/project/export-zip':
          result = await this.executeUnifiedAction('export_portable_zip', body);
          break;
        case '/api/v1/export/split-images':
          result = await this.executeUnifiedAction('export_split_images', body);
          break;
        case '/api/v1/ui/layout':
          result = await this.executeUnifiedAction('set_ui_layout', body);
          break;
        case '/api/v1/capture':
          result = await this.executeUnifiedAction('capture_window', body);
          break;
        case '/api/v1/review/status':
          result = await this.executeUnifiedAction('set_review_status', body);
          break;
        case '/api/v1/review/pins':
          result = await this.executeUnifiedAction('manage_review_pins', body);
          break;
        default:
          this.sendJson(res, 404, {
            ok: false,
            error: `未知接口：POST ${pathname}`,
          });
          return;
      }

      this.sendJson(res, 200, { ok: true, data: result });
    } catch (err: any) {
      this.sendJson(res, 400, {
        ok: false,
        error: err?.message || String(err),
      });
    }
  }
}
