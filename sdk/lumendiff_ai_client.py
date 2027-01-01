#!/usr/bin/env python3
"""
LumenDiff 零依赖 Python AI 控制客户端与命令行 CLI（无需 MCP、无需 pip 安装任何依赖）。

用法 1（作为 Python SDK 供大模型 / Agent / 脚本调用）：
    from sdk.lumendiff_ai_client import LumenDiffClient
    client = LumenDiffClient(auto_launch=True)
    client.compare(r"G:\a.png", r"G:\b.png", split_position=50)
    tools = client.get_tools()  # 直接传给 OpenAI / DeepSeek / Qwen / Gemini 的 tools=

用法 2（命令行一键调用）：
    python sdk/lumendiff_ai_client.py --auto-launch compare "G:\a.png" "G:\b.png" --split 50
    python sdk/lumendiff_ai_client.py state
    python sdk/lumendiff_ai_client.py split 35
    python sdk/lumendiff_ai_client.py capture "G:\shot.png"
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional


DEFAULT_BASE_URL = "http://127.0.0.1:17890"


def _find_runtime_file() -> Path:
    appdata = os.environ.get("APPDATA")
    if appdata:
        return Path(appdata) / "lumendiff-image-compare" / "api-runtime.json"
    return Path.home() / ".config" / "lumendiff-image-compare" / "api-runtime.json"


def _discover_base_url_and_exe() -> tuple[str, Optional[str]]:
    runtime_file = _find_runtime_file()
    if runtime_file.exists():
        try:
            data = json.loads(runtime_file.read_text(encoding="utf-8"))
            url = data.get("baseUrl") or DEFAULT_BASE_URL
            exe = data.get("exePath")
            return url.rstrip("/"), exe
        except Exception:
            pass
    # 尝试相对项目根目录寻找 LumenDiff.exe
    candidate_exe = Path(__file__).resolve().parent.parent / "LumenDiff.exe"
    return DEFAULT_BASE_URL, str(candidate_exe) if candidate_exe.exists() else None


class LumenDiffClient:
    """免 MCP、零第三方依赖的 LumenDiff 本地 HTTP API 客户端。"""

    def __init__(
        self,
        base_url: Optional[str] = None,
        token: Optional[str] = None,
        auto_launch: bool = False,
        timeout: float = 15.0,
    ) -> None:
        discovered_url, discovered_exe = _discover_base_url_and_exe()
        self.base_url = (base_url or discovered_url).rstrip("/")
        self.token = token or os.environ.get("LUMENDIFF_API_TOKEN")
        self.exe_path = discovered_exe
        self.timeout = timeout

        if auto_launch:
            self.ensure_running()

    def _headers(self) -> Dict[str, str]:
        headers = {"Content-Type": "application/json; charset=utf-8"}
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        return headers

    def _request(
        self, method: str, path: str, payload: Optional[Dict[str, Any]] = None
    ) -> Any:
        url = f"{self.base_url}{path}"
        data_bytes = (
            json.dumps(payload, ensure_ascii=False).encode("utf-8")
            if payload is not None
            else None
        )
        req = urllib.request.Request(
            url, data=data_bytes, headers=self._headers(), method=method
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8")
                ctype = resp.headers.get("Content-Type", "")
                if "application/json" in ctype:
                    return json.loads(raw)
                return raw
        except urllib.error.HTTPError as e:
            err_body = e.read().decode("utf-8", errors="replace")
            try:
                err_json = json.loads(err_body)
                msg = err_json.get("error") or err_body
            except Exception:
                msg = err_body
            raise RuntimeError(f"LumenDiff API HTTP {e.code}: {msg}") from e
        except urllib.error.URLError as e:
            raise ConnectionError(
                f"无法连接 LumenDiff 本地 API ({self.base_url})，请确认 LumenDiff.exe 已启动。"
            ) from e

    def health(self) -> Dict[str, Any]:
        return self._request("GET", "/api/v1/health")

    def ensure_running(self, wait_seconds: float = 10.0) -> Dict[str, Any]:
        try:
            return self.health()
        except Exception:
            pass

        if not self.exe_path or not Path(self.exe_path).exists():
            raise FileNotFoundError(
                "未检测到运行中的 LumenDiff，且未找到 LumenDiff.exe 路径。"
            )

        subprocess.Popen([self.exe_path], close_fds=True)
        deadline = time.time() + wait_seconds
        while time.time() < deadline:
            time.sleep(0.35)
            discovered_url, _ = _discover_base_url_and_exe()
            self.base_url = discovered_url.rstrip("/")
            try:
                return self.health()
            except Exception:
                continue
        raise TimeoutError(f"等待 LumenDiff.exe 启动超时（{wait_seconds}s）")

    # ---------- AI 自描述端点 ----------
    def get_tools(self) -> List[Dict[str, Any]]:
        """返回可直接传入 OpenAI / DeepSeek / Qwen / Gemini SDK 的 tools 列表。"""
        res = self._request("GET", "/api/v1/tools")
        return res.get("tools", [])

    def get_openapi(self) -> Dict[str, Any]:
        return self._request("GET", "/api/v1/openapi.json")

    def get_skill_markdown(self) -> str:
        return self._request("GET", "/api/v1/skill")

    def get_prompt(self) -> str:
        return self._request("GET", "/api/v1/prompt")

    def execute_tool_call(
        self, tool_name: str, arguments: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        """将大模型返回的任意 tool_call 一行透传给 LumenDiff 执行。"""
        return self._request(
            "POST",
            "/api/v1/action",
            {"tool": tool_name, "arguments": arguments or {}},
        )

    # ---------- 核心桌面控制方法 ----------
    def get_state(self) -> Dict[str, Any]:
        return self._request("GET", "/api/v1/state")

    def compare(
        self,
        left_image: Optional[str] = None,
        right_image: Optional[str] = None,
        split_position: Optional[float] = None,
        group_index: Optional[int] = None,
        focus_window: bool = True,
    ) -> Dict[str, Any]:
        body: Dict[str, Any] = {"focusWindow": focus_window}
        if left_image is not None:
            body["leftImage"] = str(Path(left_image).resolve())
        if right_image is not None:
            body["rightImage"] = str(Path(right_image).resolve())
        if split_position is not None:
            body["splitPosition"] = split_position
        if group_index is not None:
            body["groupIndex"] = group_index
        return self._request("POST", "/api/v1/compare", body)

    def set_split(self, split_position: float) -> Dict[str, Any]:
        return self._request(
            "POST", "/api/v1/compare/split", {"splitPosition": split_position}
        )

    def swap(self) -> Dict[str, Any]:
        return self._request("POST", "/api/v1/compare/swap", {})

    def import_assets(
        self, paths: List[str], auto_compare: bool = False
    ) -> Dict[str, Any]:
        resolved = [str(Path(p).resolve()) for p in paths]
        return self._request(
            "POST",
            "/api/v1/assets/import",
            {"paths": resolved, "autoCompare": auto_compare},
        )

    def set_groups(
        self, groups: List[Dict[str, Any]], active_index: int = 0
    ) -> Dict[str, Any]:
        return self._request(
            "POST",
            "/api/v1/groups",
            {"action": "set_all", "activeIndex": active_index, "groups": groups},
        )

    def set_layout(self, **kwargs: Any) -> Dict[str, Any]:
        return self._request("POST", "/api/v1/ui/layout", kwargs)

    def save_project(self, file_path: Optional[str] = None) -> Dict[str, Any]:
        body = {"filePath": str(Path(file_path).resolve())} if file_path else {}
        return self._request("POST", "/api/v1/project/save", body)

    def open_project(self, file_path: str) -> Dict[str, Any]:
        return self._request(
            "POST",
            "/api/v1/project/open",
            {"filePath": str(Path(file_path).resolve())},
        )

    def export_split_images(
        self,
        output_dir: str,
        split_mode: str = "current",
        draw_divider_line: bool = True,
    ) -> Dict[str, Any]:
        return self._request(
            "POST",
            "/api/v1/export/split-images",
            {
                "outputDir": str(Path(output_dir).resolve()),
                "splitMode": split_mode,
                "drawDividerLine": draw_divider_line,
            },
        )

    def export_portable_zip(self, output_path: str) -> Dict[str, Any]:
        return self._request(
            "POST",
            "/api/v1/project/export-zip",
            {"outputPath": str(Path(output_path).resolve())},
        )

    def capture(
        self, save_path: Optional[str] = None, include_base64: bool = False
    ) -> Dict[str, Any]:
        body: Dict[str, Any] = {"includeBase64": include_base64}
        if save_path:
            body["savePath"] = str(Path(save_path).resolve())
        return self._request("POST", "/api/v1/capture", body)

    def get_review(self, group_index: Optional[int] = None) -> Dict[str, Any]:
        q = f"?groupIndex={group_index}" if group_index is not None else ""
        return self._request("GET", f"/api/v1/review{q}")

    def set_review_status(
        self, status: str, group_index: Optional[int] = None
    ) -> Dict[str, Any]:
        body: Dict[str, Any] = {"status": status}
        if group_index is not None:
            body["groupIndex"] = group_index
        return self._request("POST", "/api/v1/review/status", body)

    def add_review_pins(
        self,
        pins: List[Dict[str, Any]],
        group_index: Optional[int] = None,
        open_drawer: bool = True,
    ) -> Dict[str, Any]:
        body: Dict[str, Any] = {
            "action": "batch_add",
            "pins": pins,
            "openDrawer": open_drawer,
        }
        if group_index is not None:
            body["groupIndex"] = group_index
        return self._request("POST", "/api/v1/review/pins", body)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="LumenDiff 免 MCP 本地 AI 控制命令行工具"
    )
    parser.add_argument("--url", help="自定义 API 地址（默认自动发现）")
    parser.add_argument("--token", help="可选 Bearer Token")
    parser.add_argument(
        "--auto-launch",
        action="store_true",
        help="若应用未运行则自动拉起 LumenDiff.exe",
    )

    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("health", help="健康检查")
    sub.add_parser("state", help="查看当前状态")
    sub.add_parser("tools", help="输出 Function Calling Tools JSON")
    sub.add_parser("skill", help="输出专属 SKILL.md 全文")
    sub.add_parser("swap", help="对调图 1 与图 2")

    p_cmp = sub.add_parser("compare", help="设置左右比对图片")
    p_cmp.add_argument("left", help="左侧图 1 路径")
    p_cmp.add_argument("right", help="右侧图 2 路径")
    p_cmp.add_argument("--split", type=float, default=50, help="中线位置 0~100")
    p_cmp.add_argument("--group", type=int, default=None, help="目标对比组索引")

    p_split = sub.add_parser("split", help="设置中心分割线百分比")
    p_split.add_argument("position", type=float, help="0~100")

    p_imp = sub.add_parser("import", help="导入图片或文件夹")
    p_imp.add_argument("paths", nargs="+", help="图片或目录路径")
    p_imp.add_argument("--auto-compare", action="store_true")

    p_cap = sub.add_parser("capture", help="截取当前对比界面为 PNG")
    p_cap.add_argument("save_path", help="输出 PNG 路径")

    p_exp = sub.add_parser("export-split", help="批量导出拼接对比图")
    p_exp.add_argument("output_dir", help="输出目录")
    p_exp.add_argument("--mode", choices=["current", "half"], default="current")

    p_save = sub.add_parser("save", help="保存 .imgcmp 工程")
    p_save.add_argument("file_path", nargs="?", default=None)

    args = parser.parse_args()
    client = LumenDiffClient(
        base_url=args.url, token=args.token, auto_launch=args.auto_launch
    )

    if args.cmd == "health":
        out = client.health()
    elif args.cmd == "state":
        out = client.get_state()
    elif args.cmd == "tools":
        out = client.get_tools()
    elif args.cmd == "skill":
        print(client.get_skill_markdown())
        return 0
    elif args.cmd == "swap":
        out = client.swap()
    elif args.cmd == "compare":
        out = client.compare(args.left, args.right, args.split, args.group)
    elif args.cmd == "split":
        out = client.set_split(args.position)
    elif args.cmd == "import":
        out = client.import_assets(args.paths, auto_compare=args.auto_compare)
    elif args.cmd == "capture":
        out = client.capture(args.save_path)
    elif args.cmd == "export-split":
        out = client.export_split_images(args.output_dir, split_mode=args.mode)
    elif args.cmd == "save":
        out = client.save_project(args.file_path)
    else:
        return 1

    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
