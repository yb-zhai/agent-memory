# 多 Agent 共享记忆：DSH ↔ WorkBuddy 本机实测

> 验证日期：2026-12-24（Asia/Shanghai）
> 验证环境：Windows 10 · DSH Desktop · `dsh-nebula-memory` 2.12.0 · WorkBuddy 的 `nebula-workbuddy-mcp` 1.2.0（引擎与上游 2.12.0 一致）
> 适用范围：**同一台机器、同一个人**的多个 AI 客户端共用一份本地记忆。不是多机 / 多人共享。

## 结论

DSH 的 `dsh-nebula-memory`（面板插件）和 WorkBuddy 的 `nebula-workbuddy-mcp` 可以通过**同一个 `NEBULA_DATA_DIR`** 共用一份 JSONL 记忆库。2026-12-24 在本机验证通过：

- WorkBuddy MCP 能读到 DSH 的共享库并返回一致计数；
- WorkBuddy → DSH：WorkBuddy 写入的测试记忆可在共享库中看到、计数变化；删除后墓碑同步；
- DSH → WorkBuddy：DSH 写入的自检节点在共享库中可见（WorkBuddy 侧开启 `NEBULA_WATCH_EXTERNAL_WRITES=1` 后可在下次 `recall` 前增量吸收）；
- WorkBuddy 导入的 20 个会话记忆，DSH 侧 `/recall` 可以直接召回。

## 共享配置

### 1. DSH 侧（无需改）

DSH 插件默认就把记忆库放在 `%DSH_HOME%\memory-nebula-data`（本机：`C:\Users\Administrator\.dsh\memory-nebula-data`），面板服务在 `127.0.0.1:8898`。保持默认 **JSONL** 后端（不要设 `NEBULA_BACKEND=sqlite`——SQLite 只是可选存储扩展；两边后端不一致没法共享）。

### 2. WorkBuddy 侧：`~/.workbuddy/mcp.json`

本机实际配置（`C:\Users\Administrator\.workbuddy\mcp.json`）：

```json
{
  "mcpServers": {
    "nebula-memory": {
      "command": "C:\\Users\\Administrator\\.workbuddy\\binaries\\node\\versions\\22.23.4-6\\node.exe",
      "args": [
        "C:\\Users\\Administrator\\.workbuddy\\mcp-servers\\nebula-workbuddy-mcp\\mcp-server.mjs"
      ],
      "env": {
        "NEBULA_DATA_DIR": "C:\\Users\\Administrator\\.dsh\\memory-nebula-data",
        "NEBULA_WATCH_EXTERNAL_WRITES": "1"
      }
    }
  }
}
```

要点：

- `NEBULA_DATA_DIR` 必须**指向 DSH 的实际数据目录**（上例即 DSH 默认库）；这是共享的关键。
- `NEBULA_WATCH_EXTERNAL_WRITES=1`：WorkBuddy MCP 每次 `recall` 前增量吸收别的进程新追加的行。DSH 侧默认的 `stat` 轮询也会看到 WorkBuddy 的写入。
- `command` 用 WorkBuddy 自带的 node.exe；`args` 指向 `nebula-workbuddy-mcp` 的 `mcp-server.mjs`。
- 改完 `mcp.json` 后要**重新加载 MCP / 重启 WorkBuddy**，新配置才会生效。旧默认目录 `~/.workbuddy/nebula-memory` 仅作遗留空目录，不参与共享。

## 验证结果

验证时间：2026-12-24 09:37 ~ 10:26（Asia/Shanghai）。共享库文件：`C:\Users\Administrator\.dsh\memory-nebula-data\`。

| 检查项 | 结果 |
|---|---|
| `mcp.json` 的 `NEBULA_DATA_DIR` | `C:\Users\Administrator\.dsh\memory-nebula-data`（与 DSH 插件同一个目录） |
| 两端引擎一致性 | `memory/store.cjs`、`memory/recall.cjs`、`memory/storage-adapter.cjs` 与上游 2.12.0 源码哈希一致 |
| WorkBuddy MCP 握手 | 成功：`serverInfo = { name: nebula-workbuddy-mcp, version: 1.2.0 }`，**9 个工具**（含 `import_workbuddy` / `workbuddy_info` / `recall_context`） |
| DSH 面板 healthz（10:26 快照） | `units = 24,018`、`links = 41,609`、`stats.local.nodes = 24,018` |
| `nodes.jsonl` 去重统计（10:26） | 原始 26,246 行 → 去重 alive **24,018**、墓碑 7、`badLines = 0`；healthz 与去重 alive 一致 |
| 导入水位 `.workbuddy-import.json` | 2026-12-24 09:34:21 更新，`transcripts` 20 条 |
| 导入新增节点 | 09:37 快照：最近 1 小时 alive 新节点 **277 条**（`sources: unknown` 为主；10:26 为 279 条/24,018 节点） |
| DSH 召回导入内容 | `GET /recall?q=WorkBuddy%20安装%20记忆库%20多agent%20共享` 返回刚导入的 WorkBuddy 会话记忆，`source = local` |
| WorkBuddy 读取 DSH 计数 | 09:42 握手 `stats.nodes = 24,016`，与当时 DSH healthz 一致（10:26 已增长到 24,018） |
| 双向写入 / 删除 | 写入的测试节点在共享 `nodes.jsonl` 中可见；删除后该 id 记为 `deleted:true`（`tombstones = 7`），healthz 计数回到一致 |

> `nodes.jsonl` 是追加写的，同一 id 可能有多次追加；**不要用行数当节点数**。去重 alive 与 healthz 才是口径。

## ⚠️ 冷启动慢：WorkBuddy MCP 首次握手可能要十几秒

`nebula-workbuddy-mcp` 的 `main()` 会**先 `await defaultMem.init()` 再读 stdin**，大库下握手会被推迟。本机实测（共享库 24k 节点 / ~20MB 索引）：

| 操作 | 实测耗时 |
|---|---|
| MCP `initialize` 响应（stdio 实测） | **约 14.9 秒** |
| 导入刚完成后第一次引擎 `init` | **25.2 秒**（close 6.2 秒） |
| 之后的 `init`（watch 关 / 开） | 5.4 秒 / 9.4 秒（两次独立测量） |

**不是故障**：最终能正常握手、工具列表与 stats 均正常，stderr 无报错。但要注意：

- 如果 WorkBuddy（或其它 MCP 客户端）的启动超时设得比这短，可能表现为「MCP 连接失败 / 一直没响应」——**等一会或放宽超时 / 重试**，不要连续重启多个进程。
- 刚导入完（索引重建）后的第一次最慢；后续会快一些。若库继续增长，耗时也会继续增加。
- 本次未做专门 profile。WorkBuddy 侧文档记录：薄索引可被直接命中、未触发全量重建，并提供了只读预热脚本 [`scripts/prewarm.mjs`](https://github.com/yb-zhai/nebula-workbuddy/blob/master/scripts/prewarm.mjs)（把 `index.thin.json` / `nodes.jsonl` / `edges.jsonl` 读入 OS 文件缓存）。更多数据见 [nebula-workbuddy 的共享文档](https://github.com/yb-zhai/nebula-workbuddy/blob/master/docs/DSH-WORKBUDDY-SHARED-MEMORY.md)。

## 其它注意点

1. **不要同时 `compact`**：压缩会重写 JSONL，令其它进程的字节偏移失效；要压实先停掉写者。
2. **不要一侧切 SQLite**：默认 JSONL 才能共享；SQLite 只是可选存储扩展（不承诺性能提升）。
3. **导入来源标记**：这次导入的 277 条节点 `source` 是 `unknown`（不是 `workbuddy`），不影响读写/召回，只是按来源筛选不完全准确。
4. **旧目录残留**：`C:\Users\Administrator\.workbuddy\nebula-memory` 里有几份空 JSONL（旧默认路径）；共享后不要误用它。
5. **隐私**：共享库是明文本地 JSONL，不要把 MCP 配置或库路径暴露到公开仓库以外的位置；本机路径仅作示例。

## 复现 / 自检命令

```powershell
# 1) DSH 面板计数
Invoke-RestMethod http://127.0.0.1:8898/healthz | Select-Object -ExpandProperty counts

# 2) 统计去重 alive 节点（与 healthz 核对）
$lines = [System.IO.File]::ReadAllLines('C:\Users\Administrator\.dsh\memory-nebula-data\nodes.jsonl')
$byId = @{}
foreach ($l in $lines) { try { $o = $l | ConvertFrom-Json; $byId[$o.id] = $o } catch {} }
($byId.Values | Where-Object { -not $_.deleted }).Count

# 3) 确认 WorkBuddy 配置
Get-Content "$env:USERPROFILE\.workbuddy\mcp.json" -Raw
```

WorkBuddy MCP 的标准握手流程：启动 `mcp-server.mjs` → 发 `initialize` → `tools/list` → `tools/call` `stats`；首次响应要预留十几秒等待。

---

相关：主 README「多个 Agent 共用一份记忆（单机多客户端）」一节；通用机制与边界见 [README](../README.md#多个-agent-共用一份记忆单机多客户端)。

WorkBuddy 侧的共享文档（含更完整的互通验证表、薄索引兼容实测与 `prewarm.mjs` 预热脚本）：[docs/DSH-WORKBUDDY-SHARED-MEMORY.md](https://github.com/yb-zhai/nebula-workbuddy/blob/master/docs/DSH-WORKBUDDY-SHARED-MEMORY.md)。
