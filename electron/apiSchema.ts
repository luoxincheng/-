import * as fs from 'fs';
import * as path from 'path';

export interface OpenAIToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/**
 * 兼容 OpenAI / DeepSeek / Qwen / Gemini / Claude 转换的标准 Function Calling 工具清单
 * 任何大模型拿到 tools 触发 tool_call 后，直接把 { tool, arguments } 发给 POST /api/v1/action 即可执行。
 */
export function buildFunctionCallingTools(): OpenAIToolDefinition[] {
  return [
    {
      type: 'function',
      function: {
        name: 'get_app_state',
        description:
          '获取 LumenDiff 当前完整状态，包括当前工程信息、激活对比组、全部对比组(图1/图2/中线位置)、已导入资产和目录列表、排序方式、资产栏布局与主题。',
        parameters: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'compare_images',
        description:
          '设置左侧图 1 和/或右侧图 2 进行实时比对，可选同时指定中线百分比、目标对比组索引并唤起桌面窗口到前台。',
        parameters: {
          type: 'object',
          properties: {
            leftImage: {
              type: 'string',
              description: '左侧图 1 的本地绝对文件路径（支持 PNG/JPG/WebP/TIFF/PSD/HDR 等）',
            },
            rightImage: {
              type: 'string',
              description: '右侧图 2 的本地绝对文件路径',
            },
            splitPosition: {
              type: 'number',
              minimum: 0,
              maximum: 100,
              description: '中心分割线百分比（0~100，默认 50）',
            },
            groupIndex: {
              type: 'integer',
              minimum: 0,
              maximum: 11,
              description: '可选，写入指定对比组索引（0 开始）',
            },
            focusWindow: {
              type: 'boolean',
              description: '是否将 LumenDiff 窗口置顶聚焦到前台，默认 true',
            },
          },
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'set_split_position',
        description: '精确设置当前比对画布的中心分割线位置（0~100 百分比）。',
        parameters: {
          type: 'object',
          properties: {
            splitPosition: {
              type: 'number',
              minimum: 0,
              maximum: 100,
              description: '分割线水平位置百分比，0 表示全看图 2，100 表示全看图 1，50 为居中',
            },
          },
          required: ['splitPosition'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'swap_compare_images',
        description: '一键对调当前对比组的左侧图 1 与右侧图 2。',
        parameters: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'import_assets',
        description: '向 LumenDiff 资产栏导入单张/多张图片文件或整个图片文件夹（自动开启热更新监听）。',
        parameters: {
          type: 'object',
          properties: {
            paths: {
              type: 'array',
              items: { type: 'string' },
              description: '要导入的本地图片文件或文件夹的绝对路径列表',
            },
            autoCompare: {
              type: 'boolean',
              description: '若画布为空，是否自动用导入的前两张图填充图 1 和图 2',
            },
          },
          required: ['paths'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'remove_assets',
        description: '从当前工程资产栏中移除指定图片（绝不删除磁盘原文件）。',
        parameters: {
          type: 'object',
          properties: {
            paths: {
              type: 'array',
              items: { type: 'string' },
              description: '要从工程中移除的图片绝对路径列表',
            },
          },
          required: ['paths'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'set_asset_sort',
        description: '切换资产栏的图片排序方式。',
        parameters: {
          type: 'object',
          properties: {
            mode: {
              type: 'string',
              enum: [
                'custom',
                'mtime-desc',
                'mtime-asc',
                'name-asc',
                'name-desc',
                'size-desc',
                'size-asc',
                'ext-asc',
              ],
              description: '排序模式',
            },
          },
          required: ['mode'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'manage_compare_groups',
        description:
          '管理多组图片对比（最多 12 组）：支持批量设置全部对比组(set_all)、新建(add)、切换(select/prev/next)、重命名(rename)和删除(delete)。',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['set_all', 'add', 'select', 'prev', 'next', 'rename', 'delete'],
              description: '对比组操作类型',
            },
            index: {
              type: 'integer',
              minimum: 0,
              maximum: 11,
              description: '目标组索引（select / rename / delete 时使用）',
            },
            activeIndex: {
              type: 'integer',
              minimum: 0,
              maximum: 11,
              description: 'set_all 后激活的组索引，默认 0',
            },
            name: {
              type: 'string',
              description: '组名称（rename 时使用）',
            },
            groups: {
              type: 'array',
              description: 'set_all 时的对比组数组（最多 12 组）',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  leftImage: { type: ['string', 'null'] },
                  rightImage: { type: ['string', 'null'] },
                  splitPosition: { type: 'number', minimum: 0, maximum: 100 },
                },
              },
            },
          },
          required: ['action'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'manage_project',
        description: '新建空白工程、打开指定 .imgcmp 工程或静默保存工程到磁盘。',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['new', 'open', 'save'],
              description: '工程操作类型',
            },
            filePath: {
              type: 'string',
              description: 'open 必填；save 时可选，传入则直接保存至该路径（自动补 .imgcmp）',
            },
          },
          required: ['action'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'set_ui_layout',
        description: '调整资产栏停靠方位、折叠状态、尺寸、深浅主题、透明棋盘格或唤起窗口。',
        parameters: {
          type: 'object',
          properties: {
            dockPosition: {
              type: 'string',
              enum: ['left', 'right', 'top', 'bottom'],
              description: '资产栏停靠边框位置',
            },
            dockCollapsed: {
              type: 'boolean',
              description: '是否收起资产栏',
            },
            dockSize: {
              type: 'number',
              description: '资产栏宽度或高度（像素）',
            },
            theme: {
              type: 'string',
              enum: ['dark', 'light'],
              description: '界面主题',
            },
            showCheckerboard: {
              type: 'boolean',
              description: '是否开启透明棋盘格背景',
            },
            focusWindow: {
              type: 'boolean',
              description: '是否将窗口唤起到前台',
            },
          },
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'export_split_images',
        description: '将当前工程所有有效对比组批量导出为 50/50 或按当前中线拼接的高清 PNG 对比图到指定目录。',
        parameters: {
          type: 'object',
          properties: {
            outputDir: {
              type: 'string',
              description: '导出目录的本地绝对路径（不存在会自动创建）',
            },
            splitMode: {
              type: 'string',
              enum: ['current', 'half'],
              description: 'current 按各组当前中线比例拼接，half 强制 50/50 对半拼接',
            },
            drawDividerLine: {
              type: 'boolean',
              description: '是否在拼接处绘制细白分割线，默认 true',
            },
          },
          required: ['outputDir'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'export_portable_zip',
        description: '将当前工程及全部关联图片打包导出为跨设备免断链便携压缩包 (.zip)。',
        parameters: {
          type: 'object',
          properties: {
            outputPath: {
              type: 'string',
              description: '输出 .zip 文件的本地绝对路径',
            },
          },
          required: ['outputPath'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'capture_window',
        description: '截取当前 LumenDiff 桌面窗口的高清比对画面，可保存到 PNG 文件或返回 Base64 DataURL 供多模态视觉大模型分析。',
        parameters: {
          type: 'object',
          properties: {
            savePath: {
              type: 'string',
              description: '可选，保存截图 PNG 的本地绝对路径',
            },
            includeBase64: {
              type: 'boolean',
              description: '是否在响应中返回 data:image/png;base64,... 字符串，默认 false',
            },
          },
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_review_feedback',
        description:
          '读取当前组或全部对比组的美术审核结论、全部编号图钉意见（含图1/图2归属、AI预审标记、标签与已解决状态）及红笔涂鸦计数。',
        parameters: {
          type: 'object',
          properties: {
            groupIndex: {
              type: 'integer',
              minimum: 0,
              maximum: 11,
              description: '可选，仅查询指定对比组；省略则返回全部对比组的审核信息',
            },
          },
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'set_review_status',
        description: '设置指定对比组的美术审核结论（approved 通过 / changes_requested 需修改 / pending 待定）。',
        parameters: {
          type: 'object',
          properties: {
            status: {
              type: 'string',
              enum: ['approved', 'changes_requested', 'pending'],
              description: '审核结论状态',
            },
            groupIndex: {
              type: 'integer',
              minimum: 0,
              maximum: 11,
              description: '目标对比组索引，默认当前激活组',
            },
          },
          required: ['status'],
          additionalProperties: false,
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'manage_review_pins',
        description:
          '向对比画布新增、批量写入、更新或删除美术审核图钉意见（支持指定 target: left/right 归属图1或图2，以及 aiGenerated: true 标记为 AI 预审草稿供人工复核采纳）。',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['add', 'batch_add', 'update', 'delete', 'clear'],
              description: '操作类型，默认 add',
            },
            groupIndex: {
              type: 'integer',
              minimum: 0,
              maximum: 11,
              description: '目标对比组索引，默认当前激活组',
            },
            openDrawer: {
              type: 'boolean',
              description: '写入后是否自动展开右侧反馈面板供审核员复核，默认 true',
            },
            pinId: { type: 'string', description: 'update / delete 时的图钉 ID' },
            x: { type: 'number', minimum: 0, maximum: 1, description: '相对图像宽度归一化 X 坐标 (0~1)' },
            y: { type: 'number', minimum: 0, maximum: 1, description: '相对图像高度归一化 Y 坐标 (0~1)' },
            target: { type: 'string', enum: ['left', 'right'], description: '归属图 1 (left) 还是图 2 (right)' },
            text: { type: 'string', description: '具体美术修改意见' },
            severity: { type: 'string', enum: ['critical', 'major', 'minor'], description: '严重程度' },
            tags: { type: 'array', items: { type: 'string' }, description: '审核标签数组' },
            resolved: { type: 'boolean', description: '是否已解决' },
            aiGenerated: { type: 'boolean', description: '是否标记为 AI 预审草稿（默认 true）' },
            pins: {
              type: 'array',
              description: 'batch_add 时的批量图钉对象数组',
              items: {
                type: 'object',
                properties: {
                  x: { type: 'number', minimum: 0, maximum: 1 },
                  y: { type: 'number', minimum: 0, maximum: 1 },
                  target: { type: 'string', enum: ['left', 'right'] },
                  text: { type: 'string' },
                  severity: { type: 'string', enum: ['critical', 'major', 'minor'] },
                  tags: { type: 'array', items: { type: 'string' } },
                  aiGenerated: { type: 'boolean' },
                },
                required: ['x', 'y', 'text'],
              },
            },
          },
          additionalProperties: false,
        },
      },
    },
  ];
}

/**
 * 生成标准 OpenAPI 3.1.0 规范 JSON（ChatGPT Actions / Dify / Coze / FastGPT / LangChain 直接导入）
 */
export function buildOpenApiSpec(baseUrl: string, requireAuth: boolean) {
  const securitySection = requireAuth
    ? {
        components: {
          securitySchemes: {
            bearerAuth: {
              type: 'http',
              scheme: 'bearer',
            },
          },
        },
        security: [{ bearerAuth: [] }],
      }
    : {};

  return {
    openapi: '3.1.0',
    info: {
      title: 'LumenDiff Local AI Automation API',
      version: '1.1.0',
      description:
        '免 MCP 的本地桌面图像比对应用控制接口。支持任意大语言模型通过标准 REST HTTP 或 Function Calling 实时操作 LumenDiff 画布、对比组、资产、工程与导出。',
    },
    servers: [{ url: baseUrl, description: 'LumenDiff Localhost API' }],
    ...securitySection,
    paths: {
      '/api/v1/health': {
        get: {
          operationId: 'getHealth',
          summary: '健康检查与服务信息',
          responses: { '200': { description: 'OK' } },
        },
      },
      '/api/v1/state': {
        get: {
          operationId: 'getAppState',
          summary: '获取当前应用完整状态',
          responses: { '200': { description: '当前状态 JSON' } },
        },
      },
      '/api/v1/tools': {
        get: {
          operationId: 'getTools',
          summary: '获取大模型 Function Calling Tools Schema 数组',
          responses: { '200': { description: 'OpenAI/DeepSeek/Qwen/Gemini 兼容 tools 数组' } },
        },
      },
      '/api/v1/skill': {
        get: {
          operationId: 'getSkillMarkdown',
          summary: '获取 LumenDiff 专属 AI 使用指南 SKILL.md',
          responses: { '200': { description: 'Markdown 文本' } },
        },
      },
      '/api/v1/action': {
        post: {
          operationId: 'executeAction',
          summary: '统一 Function Calling 动作分发入口',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    tool: { type: 'string', description: '来自 /api/v1/tools 的函数名' },
                    arguments: { type: 'object', description: '对应函数参数对象' },
                  },
                  required: ['tool'],
                },
              },
            },
          },
          responses: { '200': { description: '执行结果' } },
        },
      },
      '/api/v1/compare': {
        post: {
          operationId: 'compareImages',
          summary: '设置图 1 / 图 2 并立即比对',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: buildFunctionCallingTools().find(
                  (t) => t.function.name === 'compare_images'
                )!.function.parameters,
              },
            },
          },
          responses: { '200': { description: '已更新比对画布' } },
        },
      },
      '/api/v1/compare/split': {
        post: {
          operationId: 'setSplitPosition',
          summary: '设置中心比对分割线位置 (0~100)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: buildFunctionCallingTools().find(
                  (t) => t.function.name === 'set_split_position'
                )!.function.parameters,
              },
            },
          },
          responses: { '200': { description: '已更新分割线' } },
        },
      },
      '/api/v1/compare/swap': {
        post: {
          operationId: 'swapCompareImages',
          summary: '对调图 1 与图 2',
          responses: { '200': { description: '已对调' } },
        },
      },
      '/api/v1/assets/import': {
        post: {
          operationId: 'importAssets',
          summary: '导入本地图片或目录',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: buildFunctionCallingTools().find(
                  (t) => t.function.name === 'import_assets'
                )!.function.parameters,
              },
            },
          },
          responses: { '200': { description: '导入结果' } },
        },
      },
      '/api/v1/assets/remove': {
        post: {
          operationId: 'removeAssets',
          summary: '从工程移除资产（不删原文件）',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: buildFunctionCallingTools().find(
                  (t) => t.function.name === 'remove_assets'
                )!.function.parameters,
              },
            },
          },
          responses: { '200': { description: '移除结果' } },
        },
      },
      '/api/v1/assets/sort': {
        post: {
          operationId: 'setAssetSort',
          summary: '切换资产排序方式',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: buildFunctionCallingTools().find(
                  (t) => t.function.name === 'set_asset_sort'
                )!.function.parameters,
              },
            },
          },
          responses: { '200': { description: '排序已更新' } },
        },
      },
      '/api/v1/groups': {
        post: {
          operationId: 'manageCompareGroups',
          summary: '管理与编排多组对比（最多 12 组）',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: buildFunctionCallingTools().find(
                  (t) => t.function.name === 'manage_compare_groups'
                )!.function.parameters,
              },
            },
          },
          responses: { '200': { description: '对比组状态' } },
        },
      },
      '/api/v1/project/new': {
        post: {
          operationId: 'newProject',
          summary: '新建空白比对工程',
          responses: { '200': { description: 'OK' } },
        },
      },
      '/api/v1/project/open': {
        post: {
          operationId: 'openProject',
          summary: '打开指定 .imgcmp 工程文件',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { filePath: { type: 'string' } },
                  required: ['filePath'],
                },
              },
            },
          },
          responses: { '200': { description: '已打开工程' } },
        },
      },
      '/api/v1/project/save': {
        post: {
          operationId: 'saveProject',
          summary: '静默保存工程到当前或指定路径',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { filePath: { type: 'string' } },
                },
              },
            },
          },
          responses: { '200': { description: '保存成功' } },
        },
      },
      '/api/v1/project/export-zip': {
        post: {
          operationId: 'exportPortableZip',
          summary: '静默导出含图便携工程包 (.zip)',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: buildFunctionCallingTools().find(
                  (t) => t.function.name === 'export_portable_zip'
                )!.function.parameters,
              },
            },
          },
          responses: { '200': { description: '导出成功' } },
        },
      },
      '/api/v1/export/split-images': {
        post: {
          operationId: 'exportSplitImages',
          summary: '批量导出拼接对比图 PNG',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: buildFunctionCallingTools().find(
                  (t) => t.function.name === 'export_split_images'
                )!.function.parameters,
              },
            },
          },
          responses: { '200': { description: '导出成功' } },
        },
      },
      '/api/v1/ui/layout': {
        post: {
          operationId: 'setUiLayout',
          summary: '控制界面布局、主题与窗口唤起',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: buildFunctionCallingTools().find(
                  (t) => t.function.name === 'set_ui_layout'
                )!.function.parameters,
              },
            },
          },
          responses: { '200': { description: '布局已更新' } },
        },
      },
      '/api/v1/capture': {
        post: {
          operationId: 'captureWindow',
          summary: '截取当前桌面比对画面供视觉模型查看',
          requestBody: {
            content: {
              'application/json': {
                schema: buildFunctionCallingTools().find(
                  (t) => t.function.name === 'capture_window'
                )!.function.parameters,
              },
            },
          },
          responses: { '200': { description: '截图信息' } },
        },
      },
      '/api/v1/review': {
        get: {
          operationId: 'getReviewFeedback',
          summary: '获取对比组美术审核结论与图钉反馈清单',
          responses: { '200': { description: '审核反馈 JSON' } },
        },
      },
      '/api/v1/review/status': {
        post: {
          operationId: 'setReviewStatus',
          summary: '设置对比组审核结论（通过 / 需修改 / 待定）',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: buildFunctionCallingTools().find(
                  (t) => t.function.name === 'set_review_status'
                )!.function.parameters,
              },
            },
          },
          responses: { '200': { description: '结论已更新' } },
        },
      },
      '/api/v1/review/pins': {
        post: {
          operationId: 'manageReviewPins',
          summary: '新增/批量写入/更新/删除图钉反馈（支持图1/图2归属与AI预审草稿）',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: buildFunctionCallingTools().find(
                  (t) => t.function.name === 'manage_review_pins'
                )!.function.parameters,
              },
            },
          },
          responses: { '200': { description: '图钉已更新' } },
        },
      },
    },
  };
}

/**
 * 极简 AI 接入提示词（用户一键复制贴给任何大语言模型即可立刻操控本应用）
 */
export function buildAiPromptText(
  baseUrl: string,
  requireAuth: boolean,
  token: string
): string {
  const authNote = requireAuth
    ? `\n鉴权 Header：Authorization: Bearer ${token}\n`
    : '\n鉴权：本地回环免密调用（仅限 127.0.0.1 本机）\n';

  return `你现在可以通过本地 HTTP REST API 直接操控我电脑上的图像比对桌面应用 LumenDiff（无需 MCP）：
API 根地址：${baseUrl}${authNote}
常用接口（全部为 JSON）：
1. 查看当前状态：GET ${baseUrl}/api/v1/state
2. 对比两张图：POST ${baseUrl}/api/v1/compare  Body: {"leftImage":"绝对路径1","rightImage":"绝对路径2","splitPosition":50,"focusWindow":true}
3. 拖动比对中线：POST ${baseUrl}/api/v1/compare/split  Body: {"splitPosition":35}
4. 对调左右图：POST ${baseUrl}/api/v1/compare/swap
5. 导入图片/目录：POST ${baseUrl}/api/v1/assets/import  Body: {"paths":["路径1"],"autoCompare":true}
6. 编排多组对比：POST ${baseUrl}/api/v1/groups  Body: {"action":"set_all","groups":[{"name":"组1","leftImage":"a.png","rightImage":"b.png"}]}
7. 切换布局/主题：POST ${baseUrl}/api/v1/ui/layout  Body: {"dockPosition":"right","theme":"dark","showCheckerboard":false}
8. 保存/打开工程：POST ${baseUrl}/api/v1/project/save 或 /api/v1/project/open  Body: {"filePath":"...imgcmp"}
9. 批量导出拼接图：POST ${baseUrl}/api/v1/export/split-images  Body: {"outputDir":"输出目录","splitMode":"half"}
10. 截取当前对比画面：POST ${baseUrl}/api/v1/capture  Body: {"savePath":"截图.png","includeBase64":false}
11. 读写美术审核反馈（AI 预审图钉）：GET ${baseUrl}/api/v1/review、POST ${baseUrl}/api/v1/review/status、POST ${baseUrl}/api/v1/review/pins  Body: {"action":"batch_add","pins":[{"x":0.45,"y":0.32,"target":"right","severity":"critical","text":"手部透视异常","tags":["结构/透视"],"aiGenerated":true}]}
12. 获取完整专属 Skill 或 Function Calling 定义：GET ${baseUrl}/api/v1/skill 或 GET ${baseUrl}/api/v1/tools

当你需要帮我展示图像对比效果、批量编排 A/B 对比图或检查画面差异时，请直接调用上述接口。`;
}

/**
 * 读取内置的专属 SKILL.md 路径与全文
 */
export function resolveBundledSkillPath(): string | null {
  const candidates = [
    path.join(process.resourcesPath || '', 'skills', 'lumendiff-control', 'SKILL.md'),
    path.join(__dirname, '../skills/lumendiff-control/SKILL.md'),
    path.join(process.cwd(), 'skills', 'lumendiff-control', 'SKILL.md'),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

export function readBundledSkillMarkdown(): string {
  const p = resolveBundledSkillPath();
  if (p) {
    try {
      return fs.readFileSync(p, 'utf-8');
    } catch {
      // fallback below
    }
  }
  return buildAiPromptText('http://127.0.0.1:17890', false, '');
}
