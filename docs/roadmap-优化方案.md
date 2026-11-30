# Roadmap：四项增强优化方案

> 留档时间：2026-11-29。来源：社区/外部建议（Desktop `p.txt`）经代码现状校准后的落地方案。
> 原则不变：**零运行时依赖、纯本地、不破坏极简架构**。四项全部是纯规则/正则实现，不引入 LLM。

## 现状校准（先看这个，避免重复造轮子）

| # | 建议项 | 代码现状 | 真实差距 |
|---|---|---|---|
| 1 | Namespace 多项目隔离 | MCP 层**已实现**：`DATA_DIR/__ns__/<name>` 物理分库 + `memCache`（`mcp-server.mjs` L52-56）；插件侧已有 bank 映射（`lib/` 的 `deriveBankId`） | 只缺「自动推导 + 面板/工具对齐」 |
| 2 | PII 脱敏 | **零**（全库搜 `redact` / `sk-` / `Bearer` 无命中） | 全新，纯正则 |
| 3 | 冲突裁决 | 只有 **0.92 相似度去重**（`dedupeThreshold`，合并同义近似），**无** supersede | 缺谓词级检测 |
| 4 | Sleep Cycle | `consolidate()` 已有（相似 episode→摘要、importance 衰减、`dormantDays:60` 只标记不删）、`_maybeCompact()` 已有（物理压实） | 缺「统一调度 + 规则清理 + Hindsight 安全栅栏」 |

## 推荐落地顺序

| 顺序 | 项目 | 工期 | 理由 |
|---|---|---|---|
| 1️⃣ | **PII 脱敏** | 1 天 | 零基础但收益明确、风险最低、不碰召回逻辑（2026-11-29 实施） |
| 2️⃣ | Namespace 显式化 | 0.5 天 | ✅ **已完成**（MCP 1.3.0：`NEBULA_DEFAULT_NAMESPACE` / `NEBULA_AUTO_NAMESPACE=1` / `list_namespaces`） |
| 3️⃣ | Sleep Cycle | 2 天 | ✅ **已完成**（引擎 2.4.0：`sleepCycle()` + close 调度 + `npm run sleep`） |
| 4️⃣ | 冲突裁决 | 2–3 天 | ✅ **已完成**（引擎 2.5.0：`conflict.cjs` + 写入时 supersede + 召回过滤，线上库 0 误判） |

---

## 1. PII 脱敏（P0，已实施）

### 目标

写入前把高置信度的凭据/隐私**原地替换为占位符**，并且在**任何持久化面**（`nodes.jsonl`、`index.thin.json`、trace）都不留原文。

### 关键设计

1. **脱敏必须在算词频之前** —— 否则原文 token 会进倒排索引，`index.thin.json` 就成了泄漏面。
   因此顺序是：`cleanText → redactText → splitText(长文分块) → 词频 → 落盘`。
2. **长文分块前脱敏** —— 私钥块这类跨行结构如果先切块会被切断，正则就匹配不到了。
3. **只做高置信模式**，宁可漏判不可误判（误改会让记忆失真）。
4. **留审计痕迹**：节点 `meta.redacted = ['api_key', ...]`（只存类型，不存原值）。
5. **可关**：`opts.redact = 'on'（默认）| 'off' | 'report'`；`report` 只统计不修改。

### 规则集（`memory/pii.cjs`）

| 类型 key | 匹配 | 说明 |
|---|---|---|
| `api_key` | `sk-[A-Za-z0-9_-]{20,}`、`sk-ant-…`、`AIza[0-9A-Za-z_-]{35}` | OpenAI / Anthropic / Google |
| `token` | `Bearer\s+[A-Za-z0-9._-]{20,}` | HTTP 鉴权头 |
| `credential` | `AKIA[0-9A-Z]{16}`、`gh[pous]_[A-Za-z0-9]{30,}`、`xox[baprs]-…` | AWS / GitHub / Slack |
| `private_key` | `-----BEGIN … PRIVATE KEY-----[\s\S]*?-----END …-----` | 整块替换（跨行） |
| `phone` | `(?<!\d)1[3-9]\d{9}(?!\d)` | 中国大陆手机号 |
| `id_card` | `(?<!\d)\d{17}[\dXx](?!\d)` | 18 位身份证 |
| `email` | `[\w.+-]+@[\w-]+\.[\w.-]+` | 可选，默认开 |

### 验收口径

- 8 类样本写入后，`nodes.jsonl` 与 `index.thin.json` **全文搜不到原值**
- 占位符周围语义仍可召回（例：「我的 OpenAI key 放在环境变量」→ 查「OpenAI key」能命中）
- `redact: 'off'` 时行为与改动前完全一致（向后兼容）
- LongMemEval 500 题回归不掉点

### 风险

- 手机号/身份证正则可能误伤长数字串（订单号）。缓解：身份证要求 18 位且通过校验位；手机号要求 1[3-9] 开头。
- 一旦脱敏工作，就无法从记忆里取回原文 —— 这是产品选择（安全优先），文档里要讲明。

---

## 2. Namespace 显式化（P0，已实施）

### 为什么不按建议「在节点上加 namespace 字段」

加字段要同时改 6 处（`remember` / `_loadNodes` / `_adopt` / 薄索引序列化 / `recall` 过滤 / 图边跨 ns 语义），
而**物理分库**已经解决 90%：不同 ns 就是不同目录，JSONL、倒排、图边天然隔离，零风险。

### 方案

- MCP 层（已有 `__ns__`）：补两点
  - 不传 `namespace` 时，自动用 `sha1(cwd)` 前 8 位 → Cursor 写 Java、Cline 写 Python 自动分家
  - 新增 `list_namespaces` 工具（列目录 + 各自 nodes/edges 数）
- 插件层：已有 bank，面板顶部显示当前 bank 名
- 兼容：`__ns__` 不存在时视为 `default`，不迁移任何数据

### 验收

两个 ns 写同名 query 互不召回；老库不传 ns 行为不变。

---

## 3. Sleep Cycle（P1，已实施）

### 定位（与 Hindsight 的分工）

- **本地 Sleep Cycle = 保洁员**：纯规则/统计，0 Token。合并重复行、归档低价值碎片、裁剪无效图边、物理压实 + 薄索引重建。
- **Hindsight Worker = 架构师**：LLM 语义抽取与实体冲突裁决，有延迟有成本。
- 两者**时序错开**：Worker 是写入时异步；Sleep Cycle 只在低峰/`close()` 触发。
- **安全栅栏**：`meta.hindsightSynced` / `layer==='summary'` / `importance>=0.9` / Hindsight 侧
  `experience`·`observation` 标记的节点，一律不清理。本地只清理「长期未召回 + 未语义提升 + 极低 importance」的边缘孤立文本。

### 四步

| 步 | 动作 | 规则 |
|---|---|---|
| ① 断边裁剪 | 删 weight<0.05 且 `fireCount===0` 且 90 天未触发的边 | 只删边不删点 |
| ② 重复行合并 | 同 id 多行留最后一条；同文本去重 | 物理压实 |
| ③ 垃圾归档 | 寒暄白名单（嗯/好的/谢谢）+ 30 天未召回 + `importance<0.05` → `archived=true` | **不删除**，可恢复 |
| ④ 物理压实 | `_maybeCompact()` + 重写薄索引 | 复用现有 |

### 调度

`close()` 时若距上次 >24h 且 nodes>5000 则跑；另暴露 `npm run sleep`（含 `dryRun` 预览）。

### 验收

造 200 条垃圾 + 20 条重要：跑一次后垃圾 `archived`、重要全留、`stats()` 前后对比清晰、薄索引与全量重建等价。

---

## 4. 冲突裁决（P1，已实施）

### 复用点

`extract.cjs` 已能做主语/主题抽取（`topicTags`、`cleanValue`），不必新写 NLP。

### 方案（纯规则）

1. 抽三元组 `(主体, 谓词类, 值)`，极性词表两两成对：
   - `喜欢/偏爱/习惯/常用` ↔ `讨厌/不喜欢/别用/不要`
   - `改成/换成/现在用`（表示更新）
2. 同 `(主体, 谓词类)` 且极性相反 → 旧节点 `meta.supersededBy = newId`，`importance *= 0.3`
3. `recall()` 默认过滤 superseded；`includeSuperseded: true` 可查历史
4. **铁律：只降权不删除**；`importance=1.0` 永固节点豁免

### 风险

中文否定有坑（「我不是不喜欢」）→ 只处理**显式极性句**，模糊的一律不动，宁可漏判。

### 验收

`昨天说喜欢 TS / 今天说讨厌 TS` → 问「我对 TS 的看法」只出新的；`includeSuperseded` 能看到旧的且已降权；200 条随机样本无误伤。

---

## 不做的事（边界）

- 多模态（会破坏「纯文本 + 零依赖」的极简边界；当前引擎 memory/ 383 KB + lib/ 43 KB，面板 165 KB，再加模型层就不是这个体量了）
- 跨语言词典（等真有中英混杂的正确率数据再说）
- Markdown/Obsidian 导出（`exportAll()` 已能拿到全量节点，属于上层功能，不在引擎内做）
