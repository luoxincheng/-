# LumenDiff AI 接口与专属 Skill 接入指南（免 MCP）

LumenDiff 内置了本机回环 HTTP REST API（默认地址 `http://127.0.0.1:17890`），无需安装或配置任何 MCP Server，即可让 **OpenAI / Claude / Gemini / DeepSeek / Qwen / Ollama / Dify / Coze / FastGPT / 任意 Agent** 直接控制桌面比对应用。

> 在软件顶部菜单点击 **「文件 -> AI 接口与专属 Skill (API)...」**，可以一键开关服务、开启可选 Token 鉴权、复制接入提示词 / OpenAPI / Function Calling Schema，或一键安装本应用专属 Skill。

---

## 一、四种零门槛接入方式

### 方式 1：ChatGPT Actions / Dify / Coze / FastGPT / OpenWebUI（OpenAPI 自动导入）
直接填入 OpenAPI 3.1 地址：
```text
http://127.0.0.1:17890/api/v1/openapi.json
```

### 方式 2：OpenAI / DeepSeek / Qwen / Gemini Function Calling（5 行代码全自动接入）
通过 `GET /api/v1/tools` 拉取标准 `tools` 列表，把模型返回的 `tool_call` 直接转发给 `POST /api/v1/action`：

```python
import json
from openai import OpenAI
from sdk.lumendiff_ai_client import LumenDiffClient

ld = LumenDiffClient(auto_launch=True)
ai = OpenAI()  # 也完全兼容 DeepSeek / Qwen / 本地 Ollama 的 OpenAI 协议

resp = ai.chat.completions.create(
    model="gpt-4o",
    messages=[{"role": "user", "content": r"帮我把 G:\a.png 和 G:\b.png 放到 LumenDiff 里对比，中线拉到 40%"}],
    tools=ld.get_tools(),
)

for call in resp.choices[0].message.tool_calls or []:
    result = ld.execute_tool_call(call.function.name, json.loads(call.function.arguments))
    print("执行结果：", result)
```

### 方式 3：Agent 专属使用指南 Skill（Claude Code / Cursor / Antigravity / Codex）
本应用已内置专属 Skill：[skills/lumendiff-control/SKILL.md](skills/lumendiff-control/SKILL.md)
- 在应用内点击 **「文件 -> AI 接口与专属 Skill (API)... -> 专属使用指南 Skill -> 一键安装到本机 AI Skills」** 即可自动安装。
- 任意 AI 也可以直接请求 `GET http://127.0.0.1:17890/api/v1/skill` 实时在线读取完整 Skill 文档。

### 方式 4：命令行 / Shell / curl 直接调用
```powershell
# 1. 查看状态
curl.exe http://127.0.0.1:17890/api/v1/state

# 2. 让桌面应用对比两张图并置顶显示
curl.exe -X POST http://127.0.0.1:17890/api/v1/compare `
  -H "Content-Type: application/json" `
  -d "{\"leftImage\":\"G:/a.png\",\"rightImage\":\"G:/b.png\",\"splitPosition\":50,\"focusWindow\":true}"

# 3. 使用零依赖 Python CLI（未启动时可自动拉起 LumenDiff.exe）
python sdk/lumendiff_ai_client.py --auto-launch compare "G:\a.png" "G:\b.png" --split 40
```

---

## 二、安全与服务发现机制

- **仅限本机访问**：HTTP 服务严格绑定在 `127.0.0.1`，不对外网/局域网暴露。
- **可选鉴权**：在软件内可随时开启 `Bearer Token` 鉴权，开启后所有控制请求携带 `Authorization: Bearer <token>` 即可。
- **动态端口发现**：若默认 `17890` 被占用，应用自动顺延寻找可用端口，并实时写入：
  `%APPDATA%\lumendiff-image-compare\api-runtime.json`
