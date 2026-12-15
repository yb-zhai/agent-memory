# 本地记忆合并导入 SOP（跨机定期同步）

把原电脑（有 Hindsight）的本地记忆定期并入这台机器（无 Hindsight），幂等去重、保留本机记忆。
脚本：`scripts/merge-memory.mjs`；设计见 `docs/superpowers/specs/2026-12-14-memory-merge-import-design.md`。

## 关键前提

- `nodes.jsonl` 是追加写日志（含历史行/墓碑），脚本用引擎 `exportAll()` 只取活跃节点，**不要手工按行编辑**。
- 合并时**面板服务必须停止**（8898 端口不通），否则会与写入冲突。
- 本机 node 不在 PATH，用 DSH 内置：
  `C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`

## 步骤

### 1. 停服务

停掉 DSH 里的星云记忆服务（8898）。验证已停：
```powershell
Get-NetTCPConnection -LocalPort 8898 -State Listen -ErrorAction SilentlyContinue
# 无输出 = 已停
```

### 2. 拷贝原机器数据到 staging

在原机器上，从其 `%DSH_HOME%\memory-nebula-data`（通常是
`C:\Users\Administrator\.dsh\memory-nebula-data`）拷贝以下文件到本机的 staging 目录
`D:\DSHN\memory-import-staging`：

- **必须**：`nodes.jsonl`、`edges.jsonl`
- **可选**：`trace.jsonl`、`task-contracts.json`
- **不要拷**：`index.json`、`index.thin.json`（记录原机器绝对路径与字节校验，跨机会失配）

```powershell
$src = "<原机器记忆目录>"; $dst = "D:\DSHN\memory-import-staging"
New-Item -ItemType Directory -Force $dst | Out-Null
Copy-Item "$src\nodes.jsonl", "$src\edges.jsonl" -Destination $dst
```

### 3. 先 dry-run 看统计（不写库）

```powershell
$node = "C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe"
cd D:\DSHN\agent-memory
& $node scripts/merge-memory.mjs --src D:\DSHN\memory-import-staging --dry-run
```
输出会显示"新增 N / hindsight_id去重 / 文本去重 / 跳过墓碑 / 失败"。确认 N 合理、失败为 0。

### 4. 正式合并

```powershell
& $node scripts/merge-memory.mjs --src D:\DSHN\memory-import-staging
```
脚本会先自动备份本机库到 `C:\Users\Administrator\.dsh\memory-nebula-data.bak-<时间戳>`，
再合并，并在 staging 写一份 `merge-report-<时间戳>.txt`。

### 5. 重启服务并验证

重启 DSH 星云记忆服务，然后：
```powershell
Invoke-RestMethod http://127.0.0.1:8898/healthz | Select-Object -ExpandProperty counts
```
`units`（活跃节点数）应约为 本机原有 + 步骤3的"新增 N"。`mode:local`、`hindsightAvailable:false` 正常。

### 6. 幂等复查（可选但推荐）

重复步骤 3（dry-run），"新增"应为 0 —— 证明反复拷不会重复导入。

## 回滚

合并前脚本已备份。如需回滚：停服务 → 删除当前 `C:\Users\Administrator\.dsh\memory-nebula-data`
→ 把 `.bak-<时间戳>` 目录改回 `memory-nebula-data` → 重启服务。

## 去重规则（脚本内部）

1. 有 `meta.hindsight_id` 且本机已有 → 直接跳过（精确幂等）。
2. 文本归一化后与本机某节点完全相同 → 视为重复，跳过。
3. 其余走引擎 `remember()` 的 tf-idf 余弦 0.92 判重：命中则合并元数据不新增，否则新增。
4. 墓碑/历史行由引擎 `exportAll()` 自动排除。

## 注意事项

- 命中 `hindsight_id` 时脚本默认**跳过**（不改本机已有记录的时间/重要性）。
- 边会按"源 id → 本机 id"映射重建，权重钳制在 0.01–10。
- 定期同步是快照合并，不是实时；新写入的原机器记忆需重新拷贝再合并。
- 脚本只增不删，不会归档/删除本机记忆；日常维护由引擎 sleepCycle 负责。
