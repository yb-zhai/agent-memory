# nebula-memory Python SDK

`dsh-nebula-memory` 的**零依赖** Python 客户端（仅标准库），支持两种本地传输：

- `stdio`：启动 `node mcp-server.mjs`，走换行分隔的 JSON-RPC 2.0（6 个工具）。
- `http`：连接面板服务 `http://127.0.0.1:8898`。

## 安装

```bash
pip install -e .
# 或仅把 nebula_memory.py 拷进项目 PYTHONPATH，无需安装
```

## 用法

```python
from nebula_memory import MemoryClient, find_node

# stdio：需要 node 绝对路径与 mcp-server.mjs 绝对路径
with MemoryClient(
    mode="stdio",
    node=find_node(),
    server_script=r"C:\path\to\agent-memory\mcp-server.mjs",
    data_dir=r"C:\path\to\memory-nebula-data",
) as c:
    c.remember("用户偏好：用 VS Code 当主力编辑器", kind="fact", importance=0.9)
    hits = c.recall("编辑器")
    print(hits)
    print(c.stats())

# http：需面板服务已在 8898 运行
with MemoryClient(mode="http") as c:
    print(c.version if hasattr(c, "remote_version") else c.recall("测试"))
```

## 六个工具

`remember` / `recall` / `explain_recall` / `stats` / `forget` / `compact`，与 MCP 工具一一对应。

- stdio 模式下 `tools/call` 结果的 `content[0].text` 若为 JSON（如 `remember`/`stats` 的返回），
  SDK 会自动二次 `json.loads` 成 Python 对象；`recall`/`explain_recall` 的纯文本原样返回。
- HTTP 模式下 `recall` 走 `/recall?q=`（`limit` 映射为 `topK`，`strategy`/`agentId` 一并透传；
  `explain=True` 的逐条拆分是 MCP/stdio 专属，HTTP 只有面板字段 `why`/`arm`）；
  `explain_recall` 带 `id` 时走 `/explain?q=&id=`，不带 `id` 时走 `/recall`；
  `remember`/`forget`/`compact` 走对应 POST 路由；`stats` 走 `/healthz`，返回的是面板状态对象
  （含 `counts`/`stats`/`layerStats` 等），与 stdio 的 `mem.stats()` 结构不同。HTTP 模式不支持 namespace 概念（面板服务本身是单库）。

## 版本说明

SDK 自身版本 `2.12.0`，与仓库 `package.json` 对齐。初始化时：

- HTTP 模式读取 `/version` 的 `version` / `panelBuild`，minor 版本不同会打印警告（不拒绝）；
- **不信任** MCP `initialize` 返回的 `serverInfo.version`（`mcp-server.mjs` 里硬编码为 `1.3.0`，与真实版本不符）。

## 验证状态

开发机 `python` 是 Windows Store 占位别名，但 DSH 内置了可用 Python 3.12（`dsh-runtimes/.../python/python.exe`），
已用它完成验证：

- AST 语法检查：`nebula_memory.py` / `setup.py` 均通过；
- stdio 真实往返 7/7：initialize → remember → recall（命中写入内容）→ stats → forget → close；
- HTTP 只读验证 4/4：连接 + `/ping` service 校验、`/version` 版本读取（实测运行中实例为 2.11.6，
  证实 SDK 读的是 `/version` 而非 MCP 硬编码的 1.3.0）、recall、close。

未验证项：`pip install -e .`（开发机无 pip，setuptools 未确认），需在有 pip 的环境验证打包安装。
