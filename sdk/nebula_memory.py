"""nebula_memory — dsh-nebula-memory 的零依赖 Python 客户端。

仅使用 Python 标准库；同时支持两种本地传输：
  * stdio : 启动 node mcp-server.mjs，走换行分隔的 JSON-RPC 2.0
  * http  : 连接面板服务 http://127.0.0.1:8898

设计对齐 mcp-server.mjs / server.js 的真实实现，而不是文档里可能过时的版本号：
  - 6 个 MCP 工具：remember / recall / explain_recall / stats / forget / compact
  - 每个工具结果的 content[0].text 可能是 JSON 字符串，客户端会尝试二次解析
  - MCP 的 serverInfo.version 硬编码为 1.3.0，**不要**用它判断兼容；
    版本一律以 HTTP /version（或 SDK 自身 VERSION）为准。
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional

# 与仓库 package.json 对齐；不要使用 MCP 里硬编码的 1.3.0。
VERSION = "2.12.0"
TOOLS = ("remember", "recall", "explain_recall", "stats", "forget", "compact")

_DEFAULT_HTTP_HOST = "127.0.0.1"
_DEFAULT_HTTP_PORT = 8898
_DEFAULT_SERVICE = "dsh-nebula-memory"


class NebulaMemoryError(RuntimeError):
    """SDK 层错误（传输失败、协议错误、版本不兼容等）。"""


# ---------------------------------------------------------------------------
# stdio 传输：Popen(node, mcp-server.mjs) + 换行 JSON-RPC
# ---------------------------------------------------------------------------


class _StdioTransport:
    def __init__(self, node: str, server_script: str, data_dir: Optional[str] = None,
                 env: Optional[Dict[str, str]] = None, timeout: float = 30.0):
        self.node = node
        self.server_script = str(Path(server_script).resolve())
        self.timeout = timeout
        self._id = 0
        child_env = os.environ.copy()
        if data_dir:
            child_env["NEBULA_DATA_DIR"] = str(Path(data_dir).resolve())
        if env:
            child_env.update({str(k): str(v) for k, v in env.items()})
        # 确保子进程 stdout 是纯 JSON 行，不被 Python 缓冲干扰
        child_env["PYTHONIOENCODING"] = "utf-8"
        try:
            self._proc = subprocess.Popen(
                [node, self.server_script],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=child_env,
                text=True,
                encoding="utf-8",
                bufsize=1,
            )
        except FileNotFoundError as exc:
            raise NebulaMemoryError(
                "找不到 node 可执行文件；请用 node 参数指定绝对路径。"
            ) from exc
        self.initialize()

    def _next_id(self) -> int:
        self._id += 1
        return self._id

    def _send(self, method: str, params: Optional[Dict[str, Any]] = None,
              expect_response: bool = True) -> Optional[Dict[str, Any]]:
        msg: Dict[str, Any] = {"jsonrpc": "2.0", "method": method}
        if expect_response:
            msg["id"] = self._next_id()
        if params is not None:
            msg["params"] = params
        assert self._proc.stdin is not None
        self._proc.stdin.write(json.dumps(msg, ensure_ascii=False) + "\n")
        self._proc.stdin.flush()
        if not expect_response:
            return None
        while True:
            line = self._proc.stdout.readline()  # type: ignore[union-attr]
            if line == "":
                stderr = ""
                if self._proc.stderr is not None:
                    try:
                        stderr = self._proc.stderr.read()
                    except Exception:
                        pass
                raise NebulaMemoryError(
                    "mcp-server 提前退出（stdout 结束）。stderr: " + stderr[:500]
                )
            line = line.strip()
            if not line:
                continue
            try:
                payload = json.loads(line)
            except json.JSONDecodeError:
                continue  # 忽略非 JSON 行
            if payload.get("id") != msg["id"]:
                continue  # 跳过其它通知/响应
            if "error" in payload:
                err = payload["error"]
                raise NebulaMemoryError(f"MCP 错误 {err.get('code')}: {err.get('message')}")
            return payload.get("result")

    def initialize(self) -> Dict[str, Any]:
        return self._send("initialize", {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": {"name": "nebula-memory-python", "version": VERSION},
        }) or {}

    def call_tool(self, name: str, arguments: Dict[str, Any]) -> Any:
        if name not in TOOLS:
            raise NebulaMemoryError(f"未知工具: {name}（可用: {', '.join(TOOLS)}）")
        result = self._send("tools/call", {"name": name, "arguments": arguments})
        return _unwrap_tool_result(result)

    def close(self) -> None:
        proc = getattr(self, "_proc", None)
        if proc is None:
            return
        try:
            if proc.stdin is not None and not proc.stdin.closed:
                proc.stdin.close()
        except Exception:
            pass
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        self._proc = None  # type: ignore[assignment]

    def __enter__(self) -> "_StdioTransport":
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()


def _unwrap_tool_result(result: Optional[Dict[str, Any]]) -> Any:
    """把 MCP tools/call 的 content[0].text 拆出来，并尝试二次 JSON 解析。"""
    if not isinstance(result, dict):
        return result
    content = result.get("content")
    if not isinstance(content, list) or not content:
        return result
    first = content[0]
    text = first.get("text") if isinstance(first, dict) else None
    if not isinstance(text, str):
        return result
    stripped = text.strip()
    if not stripped:
        return ""
    try:
        return json.loads(stripped)  # remember/stats/forget/compact 返回 JSON 文本
    except json.JSONDecodeError:
        return text  # recall/explain_recall 返回人类可读文本


# ---------------------------------------------------------------------------
# HTTP 传输：urllib 连面板服务
# ---------------------------------------------------------------------------


class _HttpTransport:
    def __init__(self, host: str = _DEFAULT_HTTP_HOST, port: int = _DEFAULT_HTTP_PORT,
                 timeout: float = 10.0, service: str = _DEFAULT_SERVICE):
        self.base = f"http://{host}:{port}".rstrip("/")
        self.timeout = timeout
        self.service = service
        ping = self._request("GET", "/ping")
        if ping.get("service") != self.service:
            raise NebulaMemoryError(
                f"目标不是 {self.service}（/ping 返回 service={ping.get('service')}）"
            )

    def _request(self, method: str, route: str,
                 payload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        url = self.base + route
        data = None
        headers = {"Accept": "application/json"}
        if payload is not None:
            data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8")
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", "replace")
            raise NebulaMemoryError(f"HTTP {exc.code} {route}: {body[:300]}") from exc
        except urllib.error.URLError as exc:
            raise NebulaMemoryError(
                f"无法连接 {url}（面板服务是否已启动？）: {exc.reason}"
            ) from exc
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise NebulaMemoryError(f"{route} 返回非 JSON: {raw[:200]}") from exc
        if not isinstance(parsed, dict):
            return {"data": parsed}
        return parsed

    def version(self) -> Dict[str, Any]:
        return self._request("GET", "/version")

    def call_tool(self, name: str, arguments: Dict[str, Any]) -> Any:
        if name not in TOOLS:
            raise NebulaMemoryError(f"未知工具: {name}")
        if name == "remember":
            return self._request("POST", "/remember", arguments)
        if name == "forget":
            return self._request("POST", "/forget", arguments)
        if name == "compact":
            return self._request("POST", "/compact", arguments)
        if name in ("recall", "explain_recall"):
            query = str(arguments.get("query") or "")
            params: Dict[str, str] = {"q": query}
            if arguments.get("strategy"):
                params["strategy"] = str(arguments["strategy"])
            if arguments.get("limit"):
                params["topK"] = str(int(arguments["limit"]))
            if arguments.get("agentId"):
                params["agentId"] = str(arguments["agentId"])
            if name == "explain_recall" and arguments.get("id"):
                # 单条解释走 /explain（q + id + strategy），返回 found/parts/matchedTerms/why
                params["id"] = str(arguments["id"])
                return self._request("GET", "/explain?" + urllib.parse.urlencode(params))
            return self._request("GET", "/recall?" + urllib.parse.urlencode(params))
        if name == "stats":
            return self._request("GET", "/healthz")
        raise NebulaMemoryError(f"HTTP 模式不支持工具: {name}")

    def close(self) -> None:
        return  # urllib 无持久连接


# ---------------------------------------------------------------------------
# 公共客户端
# ---------------------------------------------------------------------------


class MemoryClient:
    """统一客户端。

    >>> with MemoryClient(mode="stdio", node="/path/to/node",
    ...                   server_script="/path/to/mcp-server.mjs") as c:
    ...     c.remember("用户偏好：用 VS Code")
    ...     hits = c.recall("编辑器")

    >>> with MemoryClient(mode="http") as c:   # 需面板服务在 8898 运行
    ...     c.stats()
    """

    def __init__(self, mode: str = "http", *, node: Optional[str] = None,
                 server_script: Optional[str] = None, data_dir: Optional[str] = None,
                 host: str = _DEFAULT_HTTP_HOST, port: int = _DEFAULT_HTTP_PORT,
                 env: Optional[Dict[str, str]] = None, timeout: float = 30.0,
                 check_version: bool = True):
        self.mode = mode
        self.version = VERSION
        if mode == "stdio":
            if not node or not server_script:
                raise NebulaMemoryError("stdio 模式需要 node 与 server_script 参数")
            self._transport: Any = _StdioTransport(node, server_script, data_dir, env, timeout)
            if check_version:
                # 不依赖 MCP 硬编码的 1.3.0；这里只做 SDK 自身版本声明。
                self.remote_version = None
        elif mode == "http":
            self._transport = _HttpTransport(host, port, timeout)
            self.remote_version = None
            if check_version:
                info = self._transport.version()
                self.remote_version = info.get("version")
                # 只解析 major.minor，patch 差异给警告不拒绝（语义兼容）。
                if self.remote_version and self._major_minor(self.remote_version) != self._major_minor(VERSION):
                    print(
                        f"[nebula-memory] 警告: SDK {VERSION} 与服务 {self.remote_version} "
                        "minor 版本不同，兼容性未经验证。",
                        file=sys.stderr,
                    )
        else:
            raise NebulaMemoryError("mode 必须是 'stdio' 或 'http'")

    @staticmethod
    def _major_minor(v: str) -> str:
        parts = str(v).split(".")
        return ".".join(parts[:2]) if len(parts) >= 2 else str(v)

    # -- 6 个工具 -----------------------------------------------------------
    def remember(self, text: str, kind: str = "episode", importance: Optional[float] = None,
                 tags: Optional[list] = None, namespace: Optional[str] = None) -> Any:
        args: Dict[str, Any] = {"text": text, "kind": kind}
        if importance is not None:
            args["importance"] = importance
        if tags is not None:
            args["tags"] = tags
        if namespace:
            args["namespace"] = namespace
        return self._transport.call_tool("remember", args)

    def recall(self, query: str, limit: int = 6, strategy: str = "hybrid",
               explain: bool = False, namespace: Optional[str] = None) -> Any:
        args: Dict[str, Any] = {"query": query, "limit": limit, "strategy": strategy, "explain": explain}
        if namespace:
            args["namespace"] = namespace
        return self._transport.call_tool("recall", args)

    def explain_recall(self, query: str, id: Optional[str] = None, limit: int = 6,
                       strategy: str = "hybrid", namespace: Optional[str] = None) -> Any:
        args: Dict[str, Any] = {"query": query, "limit": limit, "strategy": strategy}
        if id:
            args["id"] = id
        if namespace:
            args["namespace"] = namespace
        return self._transport.call_tool("explain_recall", args)

    def stats(self, namespace: Optional[str] = None) -> Any:
        return self._transport.call_tool("stats", {"namespace": namespace} if namespace else {})

    def forget(self, id: str, namespace: Optional[str] = None) -> Any:
        args: Dict[str, Any] = {"id": id}
        if namespace:
            args["namespace"] = namespace
        return self._transport.call_tool("forget", args)

    def compact(self, namespace: Optional[str] = None) -> Any:
        return self._transport.call_tool("compact", {"namespace": namespace} if namespace else {})

    # -- 生命周期 -----------------------------------------------------------
    def close(self) -> None:
        self._transport.close()

    def __enter__(self) -> "MemoryClient":
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()


def find_node() -> Optional[str]:
    """尽力查找本机 node 可执行文件（返回绝对路径或 None）。"""
    from shutil import which
    return which("node")
