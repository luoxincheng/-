---
name: lumendiff-control
description: Control the LumenDiff desktop image comparison application directly via its built-in local HTTP REST API (no MCP required). Use whenever you need to display two images side-by-side for visual comparison, orchestrate multi-group A/B image reviews, adjust the comparison split slider, import image folders, switch UI layout/theme, capture comparison screenshots for visual inspection, save/open `.imgcmp` projects, or batch-export split comparison PNGs and portable `.zip` packages. Do not use for headless pixel math without UI display or unrelated image editing.
---

# LumenDiff 桌面图像比对应用 · 专属 AI 控制指南（免 MCP）

LumenDiff 内置了本机回环 HTTP REST API（默认 `http://127.0.0.1:17890`），无需配置 MCP Server，任何大语言模型、Agent、Python 脚本或终端命令都可以直接通过标准 HTTP/JSON 或零依赖 CLI 操控整个桌面应用。

---

## 1. 服务发现与自动拉起

在调用前，按以下优先级确定 API 地址：

1. 检查运行时发现文件（推荐，端口自动适配）：
   - Windows: `%APPDATA%\lumendiff-image-compare\api-runtime.json`
   - 字段包含：`baseUrl`（如 `http://127.0.0.1:17890`）、`running`、`requireAuth`、`exePath`、`pid`。
2. 若未找到发现文件，默认请求 `GET http://127.0.0.1:17890/api/v1/health`。
3. 若连接被拒绝（应用尚未启动），启动 `LumenDiff.exe`（位于工程根目录或 `api-runtime.json` 中的 `exePath`），等待 1~3 秒直到 `/api/v1/health` 返回 `{"ok": true}`。
4. 若 `requireAuth` 为 `true`，在所有非 health 请求的 HTTP Header 中携带：
   ```http
   Authorization: Bearer <token>
   ```
   （Token 可在应用内「文件 -> AI 接口与专属 Skill (API)...」查看，或由用户提供。）

---

## 2. AI 自描述端点（零配置接入任意大模型框架）

| 方法与路径 | 用途 |
| :--- | :--- |
| `GET /api/v1/health` | 健康检查，返回版本、端口、是否开启鉴权 |
| `GET /api/v1/openapi.json` | OpenAPI 3.1.0 规范（可直接导入 ChatGPT Actions / Dify / Coze / FastGPT / OpenWebUI） |
| `GET /api/v1/tools` | OpenAI / DeepSeek / Qwen / Gemini 通用 Function Calling `tools` 数组 |
| `GET /api/v1/prompt` | 极简纯文本 AI 接入提示词 |
| `GET /api/v1/skill` | 获取本专属 `SKILL.md` 全文 |
| `POST /api/v1/action` | 统一 Function Calling 分发入口：`{"tool": "<name>", "arguments": {...}}` |

---

## 3. 核心控制 REST API 速查表

所有 `POST` 请求均使用 `Content-Type: application/json; charset=utf-8`，响应统一格式为：
```json
{ "ok": true, "data": { ... } }
```
失败时返回：
```json
{ "ok": false, "error": "清晰的可读错误原因" }
```

### 3.1 查询当前应用状态
- `GET /api/v1/state`
- 返回当前工程名/路径、激活对比组索引、全部对比组（图1、图2、中线百分比）、已导入目录和资产数量、排序方式、资产栏停靠方位/折叠状态、主题与透明格开关。

### 3.2 设置图 1 / 图 2 并立即比对
- `POST /api/v1/compare`
```json
{
  "leftImage": "G:\\renders\\v1.png",
  "rightImage": "G:\\renders\\v2.png",
  "splitPosition": 50,
  "groupIndex": 0,
  "focusWindow": true
}
```
- `leftImage` / `rightImage` 均可单独传入（只替换其中一侧），传入本地绝对路径后会自动加入资产池并开启实时热更新监听。
- `focusWindow: true` 会将桌面窗口唤起到前台供用户立即查看。

### 3.3 调整中线位置与对调左右图
- `POST /api/v1/compare/split` → `{"splitPosition": 35}`（范围 `0 ~ 100`）
- `POST /api/v1/compare/swap` → `{}`（一键对调当前组图 1 与图 2）

### 3.4 资产与目录管理
- 导入文件或文件夹：`POST /api/v1/assets/import`
  ```json
  {
    "paths": ["G:\\renders\\batch_dir", "G:\\renders\\extra.psd"],
    "autoCompare": true
  }
  ```
- 移除资产（仅移出工程，绝不删除磁盘原文件）：`POST /api/v1/assets/remove`
  ```json
  { "paths": ["G:\\renders\\old.png"] }
  ```
- 切换排序方式：`POST /api/v1/assets/sort`
  ```json
  { "mode": "name-asc" }
  ```
  支持的 `mode`：`custom` | `mtime-desc` | `mtime-asc` | `name-asc` | `name-desc` | `size-desc` | `size-asc` | `ext-asc`。

### 3.5 多组对比编排（最多 12 组）
- `POST /api/v1/groups`
  - 批量编排多组：`{"action": "set_all", "activeIndex": 0, "groups": [{"name": "角色材质", "leftImage": "a1.png", "rightImage": "a2.png", "splitPosition": 50}, {"name": "光照对比", "leftImage": "b1.png", "rightImage": "b2.png"}]}`
  - 新增空白组：`{"action": "add"}`
  - 切换指定组：`{"action": "select", "index": 1}`
  - 上一组 / 下一组：`{"action": "prev"}` / `{"action": "next"}`
  - 重命名组：`{"action": "rename", "index": 0, "name": "夜景版本"}`
  - 删除指定组：`{"action": "delete", "index": 1}`

### 3.6 工程文件管理（`.imgcmp` 与 `.zip`）
- 新建空白工程：`POST /api/v1/project/new` → `{}`
- 打开工程：`POST /api/v1/project/open` → `{"filePath": "G:\\projects\\review.imgcmp"}`
- 静默保存工程：`POST /api/v1/project/save` → `{"filePath": "G:\\projects\\review.imgcmp"}`（省略 `filePath` 则保存到当前工程路径）
- 静默导出便携压缩包（`.zip` 含全部原图与相对路径工程）：`POST /api/v1/project/export-zip`
  ```json
  { "outputPath": "G:\\exports\\review_portable.zip" }
  ```

### 3.7 批量导出 50/50 拼接审片图 PNG
- `POST /api/v1/export/split-images`
```json
{
  "outputDir": "G:\\exports\\split_pngs",
  "splitMode": "current",
  "drawDividerLine": true
}
```
- `splitMode`: `"current"`（按各组当前中线比例）或 `"half"`（强制全部 50/50 对半拼接）。

### 3.8 控制界面布局与主题
- `POST /api/v1/ui/layout`
```json
{
  "dockPosition": "bottom",
  "dockCollapsed": false,
  "theme": "dark",
  "showCheckerboard": true,
  "focusWindow": true
}
```

### 3.9 截取当前比对画面（多模态视觉模型闭环）
- `POST /api/v1/capture`
```json
{
  "savePath": "G:\\exports\\preview.png",
  "includeBase64": false
}
```
- 返回图片宽高、保存路径（如传入 `savePath`）及可选 `dataUrl`（如 `includeBase64: true`）。视觉大模型可直接读取截图继续分析图像差异。

### 3.10 美术审核反馈读写与 AI 预审草稿图钉（人机协同审图）
- 读取审核状态与反馈：`GET /api/v1/review`（可选 `?groupIndex=0`）
- 设置审核结论：`POST /api/v1/review/status`
  ```json
  { "groupIndex": 0, "status": "changes_requested" }
  ```
  `status` 可选：`approved`（通过）| `changes_requested`（需修改）| `pending`（待定）。
- 写入 AI 预审草稿图钉：`POST /api/v1/review/pins`
  ```json
  {
    "action": "batch_add",
    "groupIndex": 0,
    "openDrawer": true,
    "pins": [
      {
        "x": 0.48,
        "y": 0.36,
        "target": "right",
        "severity": "critical",
        "text": "右手手指关节结构透视略显僵硬，建议重绘",
        "tags": ["结构/透视", "穿模/AI瑕疵"],
        "aiGenerated": true
      }
    ]
  }
  ```
  - `target`：`"left"` 表示归属图 1，`"right"` 表示归属图 2（滑动中线时按归属图层实时遮罩覆盖/显隐）。
  - `aiGenerated: true` 会在桌面端显示「AI预审」标识，美术审核人员可一键点击「采纳」转为正式意见或删改。
  - `action` 同时支持 `"add"`、`"update"`（需 `pinId`）、`"delete"`（需 `pinId`）、`"clear"`。

---

## 4. 零依赖 Python CLI 快捷用法

在项目目录中直接使用标准库客户端 `sdk/lumendiff_ai_client.py`（无需安装任何 pip 包，且未启动时可加 `--auto-launch` 自动打开桌面应用）：

```powershell
# 查看状态
python sdk/lumendiff_ai_client.py state

# 一行命令让桌面端立即对比两张图并切到前台
python sdk/lumendiff_ai_client.py --auto-launch compare "G:\a.png" "G:\b.png" --split 50

# 拖动中线到 35%
python sdk/lumendiff_ai_client.py split 35

# 导入目录
python sdk/lumendiff_ai_client.py import "G:\renders" --auto-compare

# 批量导出拼接对比图
python sdk/lumendiff_ai_client.py export-split "G:\out_pngs" --mode half

# 截屏当前比对界面供视觉模型分析
python sdk/lumendiff_ai_client.py capture "G:\out_pngs\shot.png"
```

---

## 5. 推荐 AI 工作流最佳实践

1. **AI 生图 / 修图迭代对比**：每次生成新版本图片（或脚本覆写原图）后，调用 `POST /api/v1/compare` 将旧版放左侧、新版放右侧并设 `focusWindow: true`；若直接覆写同一路径磁盘文件，LumenDiff 会自动无闪烁热更新，无需重复调用 `compare`。
2. **批量多组审片**：当一次产出多对图片时，使用 `POST /api/v1/groups` 的 `set_all` 一次性编排所有对比组，再调用 `POST /api/v1/project/save` 存档 `.imgcmp`，方便用户双击随时复盘。
3. **跨机交付**：评审完成后调用 `POST /api/v1/project/export-zip` 直接产出含图便携包，零断链交付团队成员。
4. **路径规范**：在 Windows 下始终传完整绝对路径，JSON 中反斜杠需双写（如 `"G:\\img\\a.png"`）或改用正斜杠（`"G:/img/a.png"`）。
