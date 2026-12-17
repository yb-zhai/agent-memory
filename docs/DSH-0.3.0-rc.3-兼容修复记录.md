# DSH 0.3.0-rc.3 升级后插件加载异常：原因与修复记录

> 记录时间：2026-12-17 · 环境：Windows 10 / DSH Desktop · DSH 内核 0.2.2-rc.2 → 0.3.0-rc.3
> 涉及版本：`dsh-nebula-memory` 2.11.6

## 现象

DSH 升级到 0.3.0-rc.3 后，`dsh-nebula-memory` 没有加载：

- `plugin_manager` 的 `list_bundles` 返回 `error.code = incompatible-version`：
  - `runtimeVersion`: `0.3.0-rc.3`
  - `requirements`: `{ "engines.dsh": ">=0.2.0-0 <0.3.0-0" }`
- `list_plugins` 里看不到插件的任何行，`memory_recall` / `memory_remember` / `memory_stats` / `memory_forget` 工具全部消失。

## 根因

**不是代码坏了，是 `engines.dsh` 的版本声明挡住了。**

`package.json` 的这一行（2.10.1 起）：

```json
"dsh": ">=0.2.0-0 <0.3.0-0"
```

上界 `<0.3.0-0` 把 0.3.0 的预发布线（含 0.3.0-rc.3）明确排除。

DSH 的兼容性规则是：`engines.dsh` 存在时**它单独决定**（DSH peer 依赖不再参与判断，见 DSH 的 `dsh-version.md`）。不满足时，DSH 在安装/启动检查阶段返回 `incompatible-version` 并跳过该 bundle。

## 代码是不是真的兼容 0.3.0-rc.3？——逐项核对

0.3.0 有破坏性变更，逐项对照了本插件实际用到的 surface：

| 用到的 surface | 0.3.0-rc.3 核对结果 |
|---|---|
| 插件源码不 import 任何 `@deepseek-ai/*` 包（host 侧 `inject: ['tools']`） | 无包级依赖面 |
| `ctx.tools.register({ name, description, parameters, output: {...}, execute })` | 0.3.0 中仍存在，签名一致 |
| 事件 `agent/inbox/claimed`、`agent/pre-step`、`agent/disposed` | 0.3.0 源码中仍存在 |
| 工具 `outputSchema` 的 `required`（父级数组写法） | 已符合 0.3.0 的 JSON Schema 校验 |

结论：**陈旧声明（stale declaration）**，不是 API 破坏。

## 修复

只放宽上界，代码不动：

```diff
-    "dsh": ">=0.2.0-0 <0.3.0-0"
+    "dsh": ">=0.2.0-0 <0.4.0-0"
```

本机 DSH Desktop 的验证做法（未改 DSH 安装目录）：

1. 把已安装的 `dsh-nebula-memory@2.11.6` 复制到 `~/.dsh/local-bundles/dsh-nebula-memory`
2. 改副本 `package.json` 的 `engines.dsh` 为 `>=0.2.0-0 <0.4.0-0`
3. `plugin_manager remove_bundle dsh-nebula-memory`
   → `plugin_manager install_bundle file:C:/Users/Administrator/.dsh/local-bundles/dsh-nebula-memory`
4. 重新加载后验收

## 验收

- `list_bundles`：`dsh-nebula-memory` v2.11.6，enabled=true，**error 无**
- `list_plugins`：`include:memory-nebula` → **fiberPhase: active**
- 工具清单出现 `memory_recall` / `memory_remember` / `memory_stats` / `memory_forget`
- `memory_stats` 返回「记忆库模式 local：23736 个节点 / 41347 条连接」（本机数据，仅作冒烟参考）
- 记忆数据目录 `~/.dsh/memory-nebula-data/`（`index.json` 约 19 MB）未被替换，仍可读

## 备注

- npm 上的 latest 仍是 2.11.6（`engines.dsh` 仍锁 `<0.3.0-0`）；本仓库 main 的 engines 已随本次提交放宽。
- `~/.dsh/memory-nebula-data` 在插件包外，重装或升级插件不会丢数据。
- 同批 DSH 升级中还遇到过一个**不同根因**的插件运行期失败（`dsh-smart-compact` 缺 `sessionProjections` inject），与本插件无关，未写入本文。
