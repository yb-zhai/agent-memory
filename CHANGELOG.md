# Changelog

本项目遵循 [Semantic Versioning 2.0.0](https://semver.org/lang/zh-CN/)。
版本变更由 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 自动推导，按以下三类呈现对使用者有影响的变更：

- **Added** — 向下兼容的新功能（升 Minor）
- **Fixed** — 向下兼容的缺陷修复（升 Patch）
- **Changed / Breaking Changes** — 行为变化或不兼容的接口变更（升 Major）

Docs / Chore / Test / Build / CI 类提交也会列出，便于追溯改动来源。


## [2.12.3](https://github.com/yb-zhai/agent-memory/compare/v2.12.2...v2.12.3) (2026-12-26)

### Fixed

* **memory:** 透传 scope/agentId 并支持 NEBULA_AGENT_ID 缺省 ([d8354b0](https://github.com/yb-zhai/agent-memory/commit/d8354b0edd43912d27dc0520e761ec37910cd10e))
* **memory:** 外部追加未吸收时先同步再落盘，修复偏移量吞没导致跨端写入丢失 ([bdffb3e](https://github.com/yb-zhai/agent-memory/commit/bdffb3efaeae46daf03f3744e6b20b1f3718d5a2))

### Docs

* 新增 DSH × WorkBuddy 多 Agent 共享记忆实测与配置说明 ([1c1a767](https://github.com/yb-zhai/agent-memory/commit/1c1a767a20bc646e870628be5dbcf0b28bcce77a))
* 新增五端共享记忆互通验证报告 ([3095dc6](https://github.com/yb-zhai/agent-memory/commit/3095dc626659e96f160c953773f549c14df4d5cd))
* record 2.12.2 npm release outcome and leftover staged 2.12.1 ([f6f1eaa](https://github.com/yb-zhai/agent-memory/commit/f6f1eaa04d4e71550baf0bd7b8c4fcac7671cb6c))
* sync downstream versions (memory-mcp 1.4.8, workbuddy 1.2.0); MCP Registry 1.6.0 ([67697f7](https://github.com/yb-zhai/agent-memory/commit/67697f76d314c9a1cfd5c1af237c6cdd9cb5c493))
* sync README version table and market-index for 2.12.2 ([5862126](https://github.com/yb-zhai/agent-memory/commit/5862126e5829beafb2adecc7ba3fac4e6fb7a688))

## [2.12.2](https://github.com/yb-zhai/agent-memory/compare/v2.12.0...v2.12.2) (2026-12-22)

### Fixed

* 移除 engines.dsh 限制，改为不受 DSH 版本约束 ([163e6c0](https://github.com/yb-zhai/agent-memory/commit/163e6c0b7e8a636175c27b5a4f42d73bc3c9fd08))
* **scripts:** sync gate 自动探测本机 clone 候选目录（免设两个环境变量） ([435594e](https://github.com/yb-zhai/agent-memory/commit/435594ed5355251be73e373212030948401d95a4))

### Docs

* 补充 nebula-memory-mcp 无独立 GitHub 仓与缺目录跳过说明 ([e853d14](https://github.com/yb-zhai/agent-memory/commit/e853d144094381d60f5ecba0e7570f01313fcc89))
* 补发版与市场上架验证操作文档 ([bec6a7a](https://github.com/yb-zhai/agent-memory/commit/bec6a7a46d65166fdb7261928fd7d477b6879b1d))
* add 2.12.0 usage section (SQLite backend, Python SDK, role-aware compression) ([d5362cf](https://github.com/yb-zhai/agent-memory/commit/d5362cf7be98e7b7b553efb50d8508abefc9f51c))
* **changelog:** clarify 2.12.0 SQLite backend, Python SDK, nebula-bundle and role-aware compression ([20ee594](https://github.com/yb-zhai/agent-memory/commit/20ee59489afd819b8e76f31277ffa3e5e9cd3f67))
* **changelog:** shorten 2.12.0 lead bullet for release title ([7744595](https://github.com/yb-zhai/agent-memory/commit/7744595c94692e97051bfea572b12b2c972f2983))

### Chore

* **ci:** sync 2.12.0 Release notes ([b90f082](https://github.com/yb-zhai/agent-memory/commit/b90f082114021e311701e8d2cb902e2eb5ae5b67))

## [2.12.0](https://github.com/yb-zhai/agent-memory/compare/v2.11.7...v2.12.0) (2026-12-19)

### Added

* **memory:** SQLite 可选存储扩展（非默认，默认仍 JSONL；不承诺性能提升）接入主路径；init 双向硬拦截 JSONL/SQLite 混跑 ([691cd5e](https://github.com/yb-zhai/agent-memory/commit/691cd5e22e1ccdc215d04ac0653b88b308fc21a8))
* **storage:** 可选存储适配器（file / SQLite）——可选存储扩展，默认 JSONL、不承诺性能提升；统一 IStorage 抽象：FileStorageAdapter + SqliteStorageAdapter ([979856e](https://github.com/yb-zhai/agent-memory/commit/979856ead58c76c88e4d4c7cc2301e2184f246d2))
* **recall:** 流式召回 —— 新增 `/recall-stream`（SSE 分批推送）与 MCP progress 通知 ([4f50dbe](https://github.com/yb-zhai/agent-memory/commit/4f50dbe9ebe9b8697fe2f6b2dabf361c77539936))
* **sdk:** 官方 Python SDK（零依赖，`sdk/nebula_memory.py`，stdio + http 两种模式） ([82ed438](https://github.com/yb-zhai/agent-memory/commit/82ed43859a661077074f8fc341c138384302031e))
* **scripts:** nebula-bundle 整库导出/导入格式（manifest bundleVersion=1，复用 mergeMemory + backupTarget） ([0def02f](https://github.com/yb-zhai/agent-memory/commit/0def02fb3dfcd803a2368ecb2e30cedc06727f54))
* **memory:** private 记忆 scope 隔离（scope/agentId；默认 shared 兼容老数据） ([de9bbc6](https://github.com/yb-zhai/agent-memory/commit/de9bbc649ed968241802f862d60b550f50327386))

### Fixed

* **memory:** isolate private scope leaks and harden worker/sqlite edge cases ([8430c42](https://github.com/yb-zhai/agent-memory/commit/8430c42906bf9185de4304db7b910ebecf310978))

### Changed

* **memory:** 落盘 Worker：index.json 快照热路径异步化（remember/observe/tick 自动 flush 走 worker，dispatch 时立即更新状态） ([d646955](https://github.com/yb-zhai/agent-memory/commit/d646955798abbbcc5f21e028fae148fdb17fe206))
* **memory:** 落盘 Worker：atomicWrite 移入 worker 线程，新增异步 compactAsync API ([2de76f1](https://github.com/yb-zhai/agent-memory/commit/2de76f1258fc5327fded62663fb60ee0bcac5f65))
* **memory:** 按角色的上下文压缩 —— code / table / text 三类分别采用保真抽取策略（1400 字符预算与分桶不变） ([6e7c331](https://github.com/yb-zhai/agent-memory/commit/6e7c331b529e33aef5a440658437052825c9e361))
* **memory:** 懒加载文本 20MB LRU 缓存 ([22741dd](https://github.com/yb-zhai/agent-memory/commit/22741dd0bdac7823bdbaa23b7f6af900b834bdcd))

### Docs

* mark WorkBuddy 1.1.3 as published in README ([e9d6044](https://github.com/yb-zhai/agent-memory/commit/e9d60442a5494b6c024315f75c28f29b00831ce2))
* sync README WorkBuddy version to 1.1.3 (pending publish) ([3f420e9](https://github.com/yb-zhai/agent-memory/commit/3f420e9edbb0ade693582f57ec53ea49f4f25754))
* sync README downstream version rows (mcp 1.4.6, workbuddy 1.1.2) ([5c7e67a](https://github.com/yb-zhai/agent-memory/commit/5c7e67a64ce195c271a2de3cfd101907c8ef8398))
* record panel-service restart and file: hardlink pitfalls ([9aa4ca2](https://github.com/yb-zhai/agent-memory/commit/9aa4ca26e060b551ca0939c109f1691b45172248))
* sync README version table to 2.11.7 ([05c5972](https://github.com/yb-zhai/agent-memory/commit/05c59728e425628f8e0b65996a04c0b307cd306e))

### CI

* **ci:** sync release notes from CHANGELOG on existing release ([e6c345e](https://github.com/yb-zhai/agent-memory/commit/e6c345e2240e5ad319c6112052c18cb361cbf937))
* **ci:** trigger Release for v2.11.7 ([2ccfcc8](https://github.com/yb-zhai/agent-memory/commit/2ccfcc8a61076d56d9ffc10a34fb50032f864892))

### Chore

* add pre-push 5-repo sync check ([a6b89a8](https://github.com/yb-zhai/agent-memory/commit/a6b89a88dc4ede46f42018feefb035b4b3d3c82b))
* **market:** add 2.11.7 to self-hosted index ([ac1a5ae](https://github.com/yb-zhai/agent-memory/commit/ac1a5aefc3ed3c0d39a8fffdbd43911f277781c8))

## [2.11.7](https://github.com/yb-zhai/agent-memory/compare/v2.11.6...v2.11.7) (2026-12-17)

### Added

* add cross-machine memory merge import script with idempotent dedup ([35aa22d](https://github.com/yb-zhai/agent-memory/commit/35aa22d106c348b27539d226ff9cfad84ef22e0e))

### Fixed

* **dsh:** 放宽 engines.dsh 上界以兼容 DSH 0.3.0-rc.3 ([b6ae3c0](https://github.com/yb-zhai/agent-memory/commit/b6ae3c01d0fa7eb6c5220e80d9520c86df6ad042))
* **memory:** tick 仅在索引变脏时写入 index.json 快照 ([c1c57d5](https://github.com/yb-zhai/agent-memory/commit/c1c57d5ef7261e044acb0d84334523c3a7a224bd))
* **memory:** 探活超时加固，忙时不再误报未就绪 ([e74e78c](https://github.com/yb-zhai/agent-memory/commit/e74e78cdb478b0620781f41919d0f81623d00f58))
* avoid EAP=Stop turning successful git push into exit 1 ([a0472b8](https://github.com/yb-zhai/agent-memory/commit/a0472b8a888553fb8bef3a5dfce8d038b2bdcfbf))

### Docs

* sync README version table to 2.11.6 ([020e804](https://github.com/yb-zhai/agent-memory/commit/020e80466f328e81351019f7a7f32b3ac6a8dbae))
* 增加面板底部本地召回（断网可用）说明与截图 ([96da2fe](https://github.com/yb-zhai/agent-memory/commit/96da2fe0a150a1dabcac9e9c4c01b8f792388749))

### Chore

* add push-to-yb-zhai helper scripts ([d70d99a](https://github.com/yb-zhai/agent-memory/commit/d70d99a015dfb096000d5cec02567bc04ca50f6a))
* **ci:** trigger Release for v2.11.6 ([0e58c47](https://github.com/yb-zhai/agent-memory/commit/0e58c470af8170e59cdb140f128a8a868df9c0b2))
* **market:** add 2.11.6 to self-hosted index ([3cbc242](https://github.com/yb-zhai/agent-memory/commit/3cbc2426b4e3f791bddc05891f6017840dd7552c))

## [2.11.6](https://github.com/yb-zhai/agent-memory/compare/v2.11.5...v2.11.6) (2026-12-13)

### Fixed

* **panel:** 默认召回走 lex，新增底部独立本地召回窗，移除心跳线 ([948b7e8](https://github.com/yb-zhai/agent-memory/commit/948b7e8d91efb8234b5e603484f6f9e3c54c4435))

### Docs

* sync README version table to 2.11.5 ([3feadbf](https://github.com/yb-zhai/agent-memory/commit/3feadbf0604e6d4b7d031637868bd390125ed55f))

### Chore

* **market:** add 2.11.4 and 2.11.5 to self-hosted index ([411212b](https://github.com/yb-zhai/agent-memory/commit/411212b040a7da778bb37a9721285ba7cd4a783e))
* **release:** add nebula-memory-mcp 1.4.6 mcpb asset ([5e2ef4c](https://github.com/yb-zhai/agent-memory/commit/5e2ef4cddff57cf139e5d123edcd9d06a15f23b7))

## [2.11.5](https://github.com/yb-zhai/agent-memory/compare/v2.11.4...v2.11.5) (2026-12-10)

### Fixed

* 加 rrfFuse 开关 —— 把本地四臂与 Hindsight 真做排名合并（默认关） ([85e0035](https://github.com/yb-zhai/agent-memory/commit/85e0035932530eb272885fb5396a47a34d1410ab))

### Docs

* drop duplicated legacy diagrams, keep compact versions ([3e8703b](https://github.com/yb-zhai/agent-memory/commit/3e8703ba01bbf1e11f2868c293d338fb2d885dc4))
* place compact architecture and data-link diagrams side by side ([c92d1e4](https://github.com/yb-zhai/agent-memory/commit/c92d1e4d19e0a28b1e18b5e8bf2bef6a9e845bb8))
* sync README version table to 2.11.4 ([33f3d41](https://github.com/yb-zhai/agent-memory/commit/33f3d41f7c7176f9bb8f45b6d88ffb01951acdd7))

## [2.11.4](https://github.com/yb-zhai/agent-memory/compare/v2.11.3...v2.11.4) (2026-12-08)

### Added

* add self-hosted DSH market index ([8157f8f](https://github.com/yb-zhai/agent-memory/commit/8157f8fdd66c9d96bf7b709ca8944ab5796e98d3))

### Fixed

* correct tool outputSchema required and keep seeds inside nebula ([4098d4b](https://github.com/yb-zhai/agent-memory/commit/4098d4b99fdfba9c9faa85ff5b8842e3a2cf1063))
* use reachable mirror for market index icon ([4eef44c](https://github.com/yb-zhai/agent-memory/commit/4eef44c00c340b82cd556e49655b5b2655637b95))

### Docs

* sync README version table to 2.11.3 ([9fd6e0e](https://github.com/yb-zhai/agent-memory/commit/9fd6e0e0d6e794b4297dc2df2b6ce8ad1cdd7c92))

## [2.11.3](https://github.com/yb-zhai/agent-memory/compare/v2.11.2...v2.11.3) (2026-12-07)

### Docs

* backfill changelog commit links ([76b3a6b](https://github.com/yb-zhai/agent-memory/commit/76b3a6b40158bec8f0033563dac4a688fef07ecb))

## [2.11.2](https://github.com/yb-zhai/agent-memory/compare/v2.11.1...v2.11.2) (2026-12-07)

### Added

* 新增 `externalSync` 配置项（`MEMORY_NEBULA_EXTERNAL_SYNC` 或 `memory-nebula.json`）：`stat`（默认）保持 tick 轮询，`watch` 额外挂 `fs.watch` 事件监听，实测感知延迟由 1500ms 降到约 80ms。无论哪种模式，stat 轮询都保留兜底，watch 漏事件时下一个 tick 仍会同步 ([9ace58a](https://github.com/yb-zhai/agent-memory/commit/9ace58a8d84e5bef2d6774ecd52db7fe44047d45))
* `.env.example` 与 `config.example.json` 补充该项说明

### Chore

* 移除 `private`，允许发布到 npm ([55c9a8a](https://github.com/yb-zhai/agent-memory/commit/55c9a8a7f7256ef0f6a20fc137d614a0c205474e))

## [2.11.1](https://github.com/yb-zhai/agent-memory/compare/v2.11.0...v2.11.1) (2026-12-07)

### Fixed

* 面板不再「刷新或重开才看到新数据」：进程启动时把 `nodes.jsonl` 全量读进内存后就不再读盘，别的进程写入的记忆因此看不见。tick 现在先用 `stat` 比对大小与 mtime，有变化才按字节边界增量吸收（文件变小则全量重载），并立刻重算统计与图；空闲时不读盘，不会周期性重扫数十 MB 数据文件 ([bfc2e98](https://github.com/yb-zhai/agent-memory/commit/bfc2e98d924f97622644db58c37070a4ff1b8e62))
* README「架构」补充「工作原理」小节：被动注入 / 主动召回 / 物理归档三层，以及面板实时性的处理方式

### Docs

* 去掉重复的 Changelog 前言 ([d1d211d](https://github.com/yb-zhai/agent-memory/commit/d1d211dd021d9c571401adea63d8ea5e42c63f88))

## [2.11.0](https://github.com/yb-zhai/agent-memory/compare/v2.10.1...v2.11.0) (2026-12-07)

### Added

* 插件把记忆库注册为模型可调用工具：`memory_remember` / `memory_recall` / `memory_forget` / `memory_stats`。此前插件只有可视化面板 —— 模型既不知道存在记忆库，也没有任何主动读写入口 ([66f53f9](https://github.com/yb-zhai/agent-memory/commit/66f53f94af898164d097b5012f02cea6f67d81a4))
* 内置服务新增 `POST /forget`，让工具与面板共用同一份记忆数据

## [2.10.1](https://github.com/yb-zhai/agent-memory/compare/v2.10.0...v2.10.1) (2026-12-07)

### Fixed

* 放宽 `engines.dsh` 到 `>=0.2.0-0 <0.3.0-0`：原先下界钉在 `0.2.2-rc.3`，会把同一 rc 系列的 `0.2.2-rc.1` / `-rc.2` 一起挡在安装之外；上界改为正式拒绝 `0.3.0-rc.*` ([fa26b45](https://github.com/yb-zhai/agent-memory/commit/fa26b45f47bb5af997cf6dbdeb877f8aded60b4f))
* 放宽 `engines.node` 到 `>=18`（sidecar 实际由 DSH 自带运行时启动，代码未使用 Node 20 专有 API）

### Docs

* 同步 README 版本表到 2.10.0 ([b7059f6](https://github.com/yb-zhai/agent-memory/commit/b7059f65dbbcbbe354ba40200fedd3573eb9487d))

## [2.10.0](https://github.com/yb-zhai/agent-memory/compare/v2.9.1...v2.10.0) (2026-12-07)

### Added

* add orphan link candidate report ([2da597c](https://github.com/yb-zhai/agent-memory/commit/2da597ca15615cb862c65c6de391e476c6a9784a))
* add persistent task contract hook ([1a83d23](https://github.com/yb-zhai/agent-memory/commit/1a83d23806c29322ffa7202d1c45428b83624a50))
* add prompt cache benchmark ([a72d459](https://github.com/yb-zhai/agent-memory/commit/a72d45987a31adbe50114f6b6c70815be0141f1c))
* expose MCP usage instructions and prompt guide ([774f8cc](https://github.com/yb-zhai/agent-memory/commit/774f8ccfcc24d39820566b28dcfde1bc9ff7f059))
* log task contract and pre-step timings ([7102338](https://github.com/yb-zhai/agent-memory/commit/7102338650d4855522fefe4d38777fb4395cac56))
* make task capture timeout configurable ([2cb5824](https://github.com/yb-zhai/agent-memory/commit/2cb582423403a884b1cda6b6f221ea857046f5e9))
* split capture probe and write timings ([3105a3d](https://github.com/yb-zhai/agent-memory/commit/3105a3dd7bf82ced8456af150c9b26149274c08d))
* split task contract objective and current task ([4bfe5d1](https://github.com/yb-zhai/agent-memory/commit/4bfe5d12a6cba420a59ccb44e7b1200b27e7b401))
* use FSRS retention in recall ranking ([27102fd](https://github.com/yb-zhai/agent-memory/commit/27102fd363e6e4af378a67fe57c003fdf8778be6))

### Fixed

* add hysteresis to hindsight mode flips ([2fa2afa](https://github.com/yb-zhai/agent-memory/commit/2fa2afaab9ba53b6c73cf1141da20e1a492fc55b))
* align retention fallback for legacy nodes ([4a3a540](https://github.com/yb-zhai/agent-memory/commit/4a3a540dfd0efd6c4dc812c30c499025875fd275))
* await contract capture before pre-step injection ([2ac31e6](https://github.com/yb-zhai/agent-memory/commit/2ac31e688ea27edf12bc01852b4cc7e32e1f1714))
* declare dsh engines requirement ([50d320a](https://github.com/yb-zhai/agent-memory/commit/50d320a61d1a9637ce583604d858785f342089d5))
* do not await loop probe before capture write ([ad18b46](https://github.com/yb-zhai/agent-memory/commit/ad18b460af74b6bf5374f1a8a89b56b784f9b271))
* load legacy nodes with halfLife stability fallback ([45ade83](https://github.com/yb-zhai/agent-memory/commit/45ade83b92b2546ff00ed477bf77ff91f2ea51c0))

### Changed

* keep sidecar connections alive over http ([466927b](https://github.com/yb-zhai/agent-memory/commit/466927b168eb66e29395d0a184584aea91d29ccb))
* reuse active sidecar port without re-probing ([5244330](https://github.com/yb-zhai/agent-memory/commit/52443309063b7dd0ec6ee1cc64b1bb5ce907ab4c))
* use lightweight ping for hook probes ([dea3184](https://github.com/yb-zhai/agent-memory/commit/dea318455a23f6305b2acaf2fac933549ceed9ef))

### Docs

* add agent tuning cheat sheet and link from README ([d1c9dff](https://github.com/yb-zhai/agent-memory/commit/d1c9dffe0f0c6d544077ab3762e3b50c53e4dff3))
* add Bench Cache badge ([1c5561f](https://github.com/yb-zhai/agent-memory/commit/1c5561fad77f54f138281967c64d7596b4256169))
* add bench:cache quick verification ([8ba23d9](https://github.com/yb-zhai/agent-memory/commit/8ba23d95c5b11bb6a23447db59df5ca30839ff23))
* add cached_tokens A/B measurements ([190884f](https://github.com/yb-zhai/agent-memory/commit/190884fd744fedc580e63a68060763a3cd17a5bd))
* add ghproxy backup MCPB link ([12802bb](https://github.com/yb-zhai/agent-memory/commit/12802bb6899de0f1ad1048d6a4cf7136be74f572))
* add prompt cache and recall guidance ([4a8a64e](https://github.com/yb-zhai/agent-memory/commit/4a8a64ecc89a2d5d4732b6a5193388d1b2ee184f))
* clarify memory value vs prompt cache ([f9909a5](https://github.com/yb-zhai/agent-memory/commit/f9909a55e63e7e2f932516c718115af6d713da9a))
* document pre-step waitMs timing ([6c0aa7f](https://github.com/yb-zhai/agent-memory/commit/6c0aa7f955e927ede72d72fa3a9d55a502077935))
* link MCPB release asset ([91a1d9f](https://github.com/yb-zhai/agent-memory/commit/91a1d9f294d772f3562696d5e2ee6af957790969))
* mention MCP installer and MCPB packaging ([685e3ab](https://github.com/yb-zhai/agent-memory/commit/685e3abd1cd2a87b04e52c1e25fb10a06deff54a))
* publish nebula-memory-mcp 1.4.2 ([9f4938b](https://github.com/yb-zhai/agent-memory/commit/9f4938b31dae8a585db5f8cdb6c8209bb068a970))
* sync npm 1.4.4 version ([341b9ff](https://github.com/yb-zhai/agent-memory/commit/341b9ff21ead114f8b1ddfb1370d6118242994d6))
* sync npm 1.4.5 version ([9e938e2](https://github.com/yb-zhai/agent-memory/commit/9e938e26427549f8d9cce13b9c7d6980778bb06f))

### Chore

* log capture loop and socket wait ([06446f3](https://github.com/yb-zhai/agent-memory/commit/06446f384c29d647656ebbe921abcd1588d0414a))

### CI

* add offline cache bench ([9c5dcd6](https://github.com/yb-zhai/agent-memory/commit/9c5dcd6d70d0fab83ba2d256ebfeeeae3a4cf01c))
* upload MCPB release asset ([41333e3](https://github.com/yb-zhai/agent-memory/commit/41333e3e8e59f0a3ef797267a664dc9df6a00fa6))

## [2.9.1](https://github.com/yb-zhai/agent-memory/compare/v2.9.0...v2.9.1) (2026-12-05)

### Fixed

* 健康报告 `neverAccessed` / `last7d` / `last30d` 改按 `lastAccessAt` 判断，不再把创建时间误算成访问 ([1e81f75](https://github.com/yb-zhai/agent-memory/commit/1e81f751943558377b50c4c1502f68936b4a580c))

## [2.9.0](https://github.com/yb-zhai/agent-memory/compare/v2.8.1...v2.9.0) (2026-12-04)

### Added

* 本地记忆健康报告：面板「健康报告」+ 只读 `GET /report`，统计 ACT 分桶、活跃度、孤立/重复与规则告警 ([ca0897b](https://github.com/yb-zhai/agent-memory/commit/ca0897b26e26cc7c459cd3f77772b27bf4a0d4e3))
* 过程级 recall Hook：`agent/pre-step` 用最近 3 条消息做本地轻量召回，命中才注入，同一上下文不重复 ([0f6696c](https://github.com/yb-zhai/agent-memory/commit/0f6696cfc2be9d1084a278d9b150e04a66e9adfc))

### Fixed

* `package.json` 的 `files` 加入 `screenshots.json`，确保发布包包含截图清单 ([6ee3a86](https://github.com/yb-zhai/agent-memory/commit/6ee3a862e4981ad244425cbf68a7b30c596255a0))

### Docs

* 澄清 ACT 实时衰减与 Sleep Cycle 离线休眠的分工 ([7cd0501](https://github.com/yb-zhai/agent-memory/commit/7cd0501d97adae22c03b5ae7a91282eced1e8b26))
* README 增加 Glama 徽章 ([6efa9ea](https://github.com/yb-zhai/agent-memory/commit/6efa9ea))
* README 增加 ACT / Encoding Check workflow 状态徽章 ([765a4e7](https://github.com/yb-zhai/agent-memory/commit/765a4e724ad023ad3c9406da577c5eaab6cc66b4))
* 记录 recall Hook 配置项 `recallHook` / `recallHookTopK` / `recallHookBudget` ([74cbfba](https://github.com/yb-zhai/agent-memory/commit/74cbfba7168bd6f325887997a9c83681df306cfe))
* 同步下游 npm 版本（mcp 1.4.1 / workbuddy 1.1.1） ([319e211](https://github.com/yb-zhai/agent-memory/commit/319e211))
* README 更新到 2.8.1（拼音索引瘦身）并同步下游源码版本 ([7f81ea2](https://github.com/yb-zhai/agent-memory/commit/7f81ea2))

### Test

* 新增 ACT retention 回归测试 ([4f94afc](https://github.com/yb-zhai/agent-memory/commit/4f94afc2696a4a91ad7836443ed2c087aa425ba2))

### CI

* ACT retention 测试接入 GitHub Actions ([d69ca6d](https://github.com/yb-zhai/agent-memory/commit/d69ca6d59d6c13ac9c4acd042f2f73f6a65e8713))

## [2.8.1](https://github.com/yb-zhai/agent-memory/compare/v2.8.0...v2.8.1) (2026-12-01)

### Changed

* 拼音索引体积与长文本预算优化 ([9be8c36](https://github.com/yb-zhai/agent-memory/commit/9be8c3632b510139e89de0d474f630cb4a9ef473))

### Docs

* README 更新到 2.8.0（本地拼音检索）并同步下游源码版本 ([e615f8a](https://github.com/yb-zhai/agent-memory/commit/e615f8a5ce4642314e735efaf31408117f747131))

## [2.8.0](https://github.com/yb-zhai/agent-memory/compare/v2.7.1...v2.8.0) (2026-12-01)

### Added

* 本地拼音检索（可选）：全拼/声母/模糊音命中中文记忆 ([a926ae4](https://github.com/yb-zhai/agent-memory/commit/a926ae4f197955c5fea134ad0d3ff3258b77eec9))

### Docs

* 版本线同步下游源码版本（mcp 1.3.4 / workbuddy 1.0.13） ([8b07b26](https://github.com/yb-zhai/agent-memory/commit/8b07b26fc6d3fbfb552fd1606e7ab30cb7a131b9))
* 报告补充修复后重测验证，移除 Issue 草稿（改发 GitHub Issue） ([b3cbea3](https://github.com/yb-zhai/agent-memory/commit/b3cbea3b64e468424b261ef7ea1c290f592e86e9))
* README 更新到 2.7.1（蒸馏压测修复） ([a49c383](https://github.com/yb-zhai/agent-memory/commit/a49c383fe9b3ebd7646607a97f397da4efbdb816))

### Test

* 新增 mojibake 检查并接入 CI 与 pre-commit ([b9c0a30](https://github.com/yb-zhai/agent-memory/commit/b9c0a30f9da9c4cc8b519fae8465931e386d237e))

### CI

* 触发 Release 工作流以同步 v2.7.1 标题 ([18b0c4d](https://github.com/yb-zhai/agent-memory/commit/18b0c4d8d67254e8de6d7447d710f02653d186b3))
* 简化 Issue workflow（去掉不可靠的中文去重检查） ([2dd25ae](https://github.com/yb-zhai/agent-memory/commit/2dd25aee3e8d08a79e7221a0ba27832e8c1f70b6))
* 一次性 workflow 创建蒸馏压测 Issue ([7b46c67](https://github.com/yb-zhai/agent-memory/commit/7b46c670de40c533703917008d16b89dcddf390f))
* 一次性回复并关闭 Issue [#1](https://github.com/yb-zhai/agent-memory/issues/1) ([5db5a7f](https://github.com/yb-zhai/agent-memory/commit/5db5a7f9cd73bc705c7bc5f626c06649bf845ece))
* 一次性清理 Issue draft run ([ef39929](https://github.com/yb-zhai/agent-memory/commit/ef39929c454f6244b8ae5972226f3073093f3922))
* 移除一次性 Issue 工作流（Issue [#2](https://github.com/yb-zhai/agent-memory/issues/2) 已创建） ([2843c8d](https://github.com/yb-zhai/agent-memory/commit/2843c8deac24783d44b110cf9af1b67ddf53cb35))
* 移除一次性 Issue 回复 workflow（[#1](https://github.com/yb-zhai/agent-memory/issues/1) 已回复并关闭） ([38b62c1](https://github.com/yb-zhai/agent-memory/commit/38b62c15807147ed13269cdbf2a69c8149b60538))
* 移除一次性清理 workflow（4 条 Issue draft run 已删） ([2adab40](https://github.com/yb-zhai/agent-memory/commit/2adab40ec70699b06d5621dbc877d9d39f294e19))
* Issue 去重改为按标题精确匹配（中文搜索不可靠） ([b8606ca](https://github.com/yb-zhai/agent-memory/commit/b8606ca56446d23138bb651185f8d91223782fab))
* Issue workflow 增加 checkout 并显式传 repo，修复 gh 无法推断仓库 ([f66cb21](https://github.com/yb-zhai/agent-memory/commit/f66cb21fcd656e6e9abdf9b902fbab9b460be606))
* Release 标题取本版本节首条列表项，修复被 Docs 条目抢占 ([5140dd8](https://github.com/yb-zhai/agent-memory/commit/5140dd838db54bc5672bc8f0d459be002f0ecc21))

## [2.7.1](https://github.com/yb-zhai/agent-memory/compare/v2.7.0...v2.7.1) (2026-12-01)

### Fixed

* 蒸馏压测修复：去重候选集裁剪 + 并发快照写入容错 ([a73fe54](https://github.com/yb-zhai/agent-memory/commit/a73fe5441a202dbc7b7e94f1e4ab1d210e8d79c6))

### Docs

* 新增蒸馏压测报告（并发/高频词/长文本/超级节点/kill-9） ([cff9f8b](https://github.com/yb-zhai/agent-memory/commit/cff9f8b88d7fd2adf9287ba806bbcd0ba27bb5b5))
* **readme:** 版本表同步到 2.7.0，补「可解释召回」更新说明 ([8b6d269](https://github.com/yb-zhai/agent-memory/commit/8b6d269d14b194781753b223d7c39d8585e73302))
* **readme:** 版本线表区分「已发布」与「源码待发」——npm 仍 1.3.2/1.0.11 ([0cdc513](https://github.com/yb-zhai/agent-memory/commit/0cdc5139e16ef05bfbe9e2c43130ed439a37d14b))
* **readme:** 版本线表同步下游——npm 包 1.3.3 / 自报 1.3.3 / WorkBuddy 1.0.12 ([88518ea](https://github.com/yb-zhai/agent-memory/commit/88518ea988a9f87412e73eca94377f1a1a2523ad))

### CI

* 标题已同步，移除 Release workflow 的临时标题步骤 ([033ee84](https://github.com/yb-zhai/agent-memory/commit/033ee843179efda6baa1265200570352cb09f7d7))
* 临时 run 已清理，移除 Encoding workflow 的临时步骤与 actions:write ([aef8595](https://github.com/yb-zhai/agent-memory/commit/aef8595d2024b1892449b8a39237331d4c1484e4))
* 清理完成，移除 Encoding workflow 的临时清理步骤 ([245115d](https://github.com/yb-zhai/agent-memory/commit/245115db292133fb729a5b23c60c1d0557d938ec))
* 清理完成，移除 Encoding workflow 的临时清理步骤 ([7a56b7d](https://github.com/yb-zhai/agent-memory/commit/7a56b7d1f5285ee4011bb8480cb7e17940488fdd))
* 清理完成，Release workflow 去掉临时 purge 步骤与 actions:write ([538cddc](https://github.com/yb-zhai/agent-memory/commit/538cddc7c99287bdf7b9a01561839ffe86133b3b))
* 实验 run 已清理，移除临时步骤与 actions:write ([e81f832](https://github.com/yb-zhai/agent-memory/commit/e81f8327425a6807e9c9949708066d0ab39997ad))
* 移除一次性 Release Edit workflow，并借 Release run 清理其定义与 run ([e2241e6](https://github.com/yb-zhai/agent-memory/commit/e2241e61c16f82918066033416253f5694a5452a))
* dispatch 验证完成，移除临时步骤与 actions:write ([04300f3](https://github.com/yb-zhai/agent-memory/commit/04300f3e17b0c09aa16f467fba912f4748d2a641))
* **release:** 标题改为动态生成——显式输入 > CHANGELOG 首条条目摘要 > 只用 tag ([f9c1e79](https://github.com/yb-zhai/agent-memory/commit/f9c1e7927448a0cc6a98f591d6b262e6f5257ac4))
* **release:** 恢复 title 输入（临时验证标题已还原为派生值） ([a7f6744](https://github.com/yb-zhai/agent-memory/commit/a7f6744e60ae9e4b47b52049847aff5c1467b1ac))
* **release:** 精简 v2.7.0 Release 正文——去掉 CI 段与历史维护块引用 ([03bae90](https://github.com/yb-zhai/agent-memory/commit/03bae901012ba25bb991b7c4706a0f63674ad472))
* **release:** 已存在不再跳过——只同步标题（正文保持不动） ([2648e9f](https://github.com/yb-zhai/agent-memory/commit/2648e9fca8d1c1d71468e6cd4a710837f4172003))
* **release:** 用仓库 GITHUB_TOKEN 创建 GitHub Release（说明取 CHANGELOG 对应节） ([79688d2](https://github.com/yb-zhai/agent-memory/commit/79688d2d3061182151d20ff689662a552fbd0b69))
* **temp:** 按 id 删除遗留的 Release Edit run 46475553211 ([055d688](https://github.com/yb-zhai/agent-memory/commit/055d688d171d409a43f787444d52c2f655c4db3a))
* **temp:** 把 v2.7.0 Release 标题同步为派生标题（gh release edit） ([32e3d09](https://github.com/yb-zhai/agent-memory/commit/32e3d09bbe730e7b5db6e6bfdd7420c5a03b8cec))
* **temp:** 借 Encoding run 清理 3 条临时提交的 push run ([7232941](https://github.com/yb-zhai/agent-memory/commit/72329419654a052b859af9ab0f2fe42140df8f67))
* **temp:** 清理 10 条 Release 实验 run，保留真正发布那条 ([941dc67](https://github.com/yb-zhai/agent-memory/commit/941dc67bbc92db7777e13b200a8812a037dfa995))
* **temp:** 清理 6 条实验 dispatch run ([6961aec](https://github.com/yb-zhai/agent-memory/commit/6961aeccd8f3bd5b97c5163cdf5bf3280af0f6e0))
* **temp:** 清理旧 Encoding Check run，只留本次+最近1条 ([01120a9](https://github.com/yb-zhai/agent-memory/commit/01120a9446e497e237170786f8f4cc3937a6f3f5))
* **temp:** 验证 actions token 能否 dispatch release.yml ([7db0dcd](https://github.com/yb-zhai/agent-memory/commit/7db0dcd638cda20355871fc13afa29c65b89fc3b))
* **temp:** 用临时标题验证已存在 Release 的标题同步路径 ([98b3dc5](https://github.com/yb-zhai/agent-memory/commit/98b3dc5142c7128ee83f9ebafa1bbf2dc1078191))

## [2.7.0](https://github.com/yb-zhai/agent-memory/compare/v2.6.0...v2.7.0) (2026-11-30)

### Added

* **mcp:** recall 支持 strategy（lex/graph/hybrid）+ 新增 explain_recall 工具 ([80e21b7](https://github.com/yb-zhai/agent-memory/commit/80e21b7981d7009e675c102b6e7e5d3907a33c36))
* **panel:** 召回策略下拉 + 解释气泡（可解释性上到面板） ([c277933](https://github.com/yb-zhai/agent-memory/commit/c27793303c901308d67b4e16f6a7c42207efed06))
* **scripts:** 新增 setup:ocr 一键装 OCR 依赖，并探测系统语言包 ([593e3ea](https://github.com/yb-zhai/agent-memory/commit/593e3eadf9a6aad2b13cdfe81f0b512bdb4a22e9))
* **scripts:** ingest-doc 支持扫描版 PDF（--ocr，用 Windows 自带 OCR） ([f3aed5c](https://github.com/yb-zhai/agent-memory/commit/f3aed5c5fb5a57b6078bf861e8b19dc886e6c12b))
* **scripts:** OCR 跨平台——mac/Linux 走 tesseract，setup:ocr 按平台选引擎 ([45e4438](https://github.com/yb-zhai/agent-memory/commit/45e4438c06c9f24182ad4d5849a3d9c8e1857b32))

### Fixed

* **release:** 白名单写法改成 docs/* + -export-ignore（整目录剪掉后反悔无效） ([af403ed](https://github.com/yb-zhai/agent-memory/commit/af403ed2817301e0939cd78adb28131b1ab6f7f6))
* **scripts:** 回填报告的 groupsByPredicate 键取错 ([118caf8](https://github.com/yb-zhai/agent-memory/commit/118caf8dffdd9b24016db8c80789d77a416fb2ad))

### Docs

* 版本表同步到 2.6.0 ([e0bd061](https://github.com/yb-zhai/agent-memory/commit/e0bd06181bc28c5194df492f5253f584f286aa84))
* **changelog:** 1.3.8 初版说明补根提交锚点，并加规则 I 校验「最早节必须有锚点」 ([ed427a2](https://github.com/yb-zhai/agent-memory/commit/ed427a2d9a5a3cc030a87bcb82fa67eb2037066e))
* **changelog:** 逐版核对——去掉 3 份重复前言、修 3 处版本归属、补 4 条漏记 ([b917c8a](https://github.com/yb-zhai/agent-memory/commit/b917c8aee4c65722ddd157b365a112d8a19a312b))
* **readme:** 安装章节补体积口径——代码本体约 0.5 MB / 下载约 1.3 MB ([717c76c](https://github.com/yb-zhai/agent-memory/commit/717c76c20e51629838aac89ebc952ec0aa6cf516))
* **readme:** 顶部加「最近更新」，把四项能力写进 README ([a3a30a2](https://github.com/yb-zhai/agent-memory/commit/a3a30a20f1715e44c6e1f7e43187b7dae8b47bd8))
* **readme:** 指向 docs/ 的相对链接改成 GitHub 绝对地址（安装包已不含 docs/） ([b87cc6e](https://github.com/yb-zhai/agent-memory/commit/b87cc6e878f9ee58ccd8454427e0d1d4c9f5173d))

### Chore

* **check:** 不加「引用条数下限」；改为要求发版提交必须带版本号 ([522b6f7](https://github.com/yb-zhai/agent-memory/commit/522b6f7d4df80dcf8d385b0126cf54bb26fd3daa))
* **check:** 规则 I 的 merge-base 只用于最早 tag，并写明为什么不能套到中间节 ([fc4a8b8](https://github.com/yb-zhai/agent-memory/commit/fc4a8b85ed108b9394c9a022c82e74027d171bcd))
* **check:** 回溯整理节也纳入校验——按 feat/fix 覆盖 + 条目跨节重复 ([dcbe6cc](https://github.com/yb-zhai/agent-memory/commit/dcbe6cc3cae51524738963585a494cc148a8a9b2))
* **check:** 全库扫描「发版标签不带版本号」并前移到提交时拦截 ([8b7a8c0](https://github.com/yb-zhai/agent-memory/commit/8b7a8c02361dc82f38affbe15df12d15b12176af))
* **check:** 新增 check:changelog，把「前言重复 / 版本归属 / 漏记」做成机器检查 ([ac6de31](https://github.com/yb-zhai/agent-memory/commit/ac6de3118fd16468c9e33d689b4e24b0d24911e5))
* **check:** E/F 共用 RELEASE_RE 排除口径，补上 chore(release)! 形式 ([e63e332](https://github.com/yb-zhai/agent-memory/commit/e63e332afa2271be827069c0a8290df02d875288))
* **release:** 发布物排除 docs/（export-ignore）—— 下载从 6.07 MB 降到约 0.2 MB ([d2a2683](https://github.com/yb-zhai/agent-memory/commit/d2a268339e565baaebf934108a56860663734222))
* **release:** README 里直接嵌入的 3 张展示图随包发布（docs/ 白名单） ([199c7c6](https://github.com/yb-zhai/agent-memory/commit/199c7c627bacf1757e01d26e428ac412a8eb8b51))
* **scripts:** 新增 ingest-doc——把 PDF/文档喂进记忆库（可选外部转换器，零硬依赖） ([c15b830](https://github.com/yb-zhai/agent-memory/commit/c15b8309afdc523cffc4846f93635cec26fee70d))

### Test

* **ingest:** check:ingest 增加 OCR 可选检测——缺依赖/无中文语言包时优雅跳过 ([01111d4](https://github.com/yb-zhai/agent-memory/commit/01111d43b35c394f66859fa2d69b95644a57431e))

### CI

* 加一次性清理 workflow，用 GITHUB_TOKEN 删除失败的旧 run 46454268523 ([ab68260](https://github.com/yb-zhai/agent-memory/commit/ab682600e4c3231ba766da01a89642dcf7ed88f8))
* 清理完成，移除 OCR workflow 里的临时清理步骤 ([c1dfa63](https://github.com/yb-zhai/agent-memory/commit/c1dfa630b3c571bb4458d04f9012d7312289e4ad))
* 清理完成，移除一次性 cleanup workflow ([b69a2ee](https://github.com/yb-zhai/agent-memory/commit/b69a2ee7f545b10cef59e426eeeaff259f0b4263))
* 一次性清理绿色 cleanup run（含自删） ([4da0e32](https://github.com/yb-zhai/agent-memory/commit/4da0e328371726d8ec378e922675f5ff632607f4))
* 移除 cleanup workflow 文件（其定义与 run 由下一步 API 清理） ([eb76bf7](https://github.com/yb-zhai/agent-memory/commit/eb76bf78b4fee64a26e0fc22990586e4e8d29b84))
* cleanup 删除 workflow 定义本身（连带清掉它自己的 run） ([42df99e](https://github.com/yb-zhai/agent-memory/commit/42df99ed8f2582c3b0c75ffc0e8f1d3808167a69))
* cleanup 再删两条被取消的实验 run（46456351943 / 46458733130） ([bb47b8d](https://github.com/yb-zhai/agent-memory/commit/bb47b8de588c6bdcf664eacecd58dbef47daebe5))
* **ocr:** 拆成 Linux 自动 / macOS 手动两个 workflow ([1e753e5](https://github.com/yb-zhai/agent-memory/commit/1e753e5e026ef85bc67a8d4a67608f1e0b218c6f))
* **ocr:** 改为 macOS + Linux 矩阵；macOS 用 macos-14 显式镜像 ([230ea22](https://github.com/yb-zhai/agent-memory/commit/230ea2287ce4f7710a41cd740e30bceb13d43a30))
* **ocr:** 加 macOS workflow——brew tesseract + chi_sim + venv 渲染依赖，实跑 setup:ocr 与 check:ingest ([e6bed0a](https://github.com/yb-zhai/agent-memory/commit/e6bed0a4b9b8b64d9cd89f827dac1a359b3c2e15))
* **ocr:** macOS job 改为仅 workflow_dispatch——本仓库分配不到 macOS runner ([86f0755](https://github.com/yb-zhai/agent-memory/commit/86f0755007c28abef527ddc14c46b776cf96303c))
* **temp:** 借 OCR run 的 actions:write 删除 Cleanup workflow 定义与遗留 run ([6ac5445](https://github.com/yb-zhai/agent-memory/commit/6ac5445160d96bcac1f08adef5b0ca1697ae8fcf))
* **temp:** 删除两条遗留的 Cleanup run（46460964022 / 46460723516） ([ab408c2](https://github.com/yb-zhai/agent-memory/commit/ab408c2b02712a575668fc8ae9ad1459db151b18))

> 从 1.3.14 起，以下条目由 `npm run release` 自动生成，不再手工维护；
> 1.3.13 及更早版本为回溯整理，内容已按各 tag 实际包含的提交核对（2026-11-30），
> 每个功能至少附一笔代表提交的链接，方便核对归属。
> 结构由 `node scripts/check-changelog.mjs` 校验（`--strict` 阻断发版）。


## [2.6.0](https://github.com/yb-zhai/agent-memory/compare/v2.5.0...v2.6.0) (2026-11-30)

### Added

* **scripts:** 一次性回填工具 —— 给历史记忆补 claim 并按冲突规则裁决 ([f3f87c5](https://github.com/yb-zhai/agent-memory/commit/f3f87c558d3a3249712bd33ceb1b7ebac18cd1b6))

### Docs

* 版本表同步到 2.5.0 ([3433f97](https://github.com/yb-zhai/agent-memory/commit/3433f970859a19f4eaf09c1a83072b28e725d34a))

## [2.5.0](https://github.com/yb-zhai/agent-memory/compare/v2.4.0...v2.5.0) (2026-11-30)

### Added

* **memory:** 冲突裁决 —— 谓词级 supersede（只降权不删除） ([937bd79](https://github.com/yb-zhai/agent-memory/commit/937bd793a13152430d44e81c6594ca111b4bfa73))

### Docs

* 版本表同步到 2.4.0 ([14a6d95](https://github.com/yb-zhai/agent-memory/commit/14a6d955263a12232a94523fc0f1688610ae07e5))

## [2.4.0](https://github.com/yb-zhai/agent-memory/compare/v2.3.0...v2.4.0) (2026-11-30)

### Added

* **memory:** Sleep Cycle —— 低峰期纯规则保洁（0 token） ([c219c14](https://github.com/yb-zhai/agent-memory/commit/c219c1455a52c668d9f6d185b4993e065238d6f7))

### Docs

* 版本表同步到 2.3.0 ([9275b4f](https://github.com/yb-zhai/agent-memory/commit/9275b4fe3d423ff335766adf4d9b004ec8af00e3))
* 修主 README 版本表漂移 + 同步 MCP 1.3.0 命名空间能力 ([ce967e8](https://github.com/yb-zhai/agent-memory/commit/ce967e836e598474b7e2c42de29b8f4eaf96258d))
* **readme:** 把共享方式边界表移到开关子节之前并统一措辞 ([340641d](https://github.com/yb-zhai/agent-memory/commit/340641dae52e6ac324042e5725a70d72a0a79e8e))
* **readme:** 定位表与共享对照表补上 watchExternalWrites ([fc037e1](https://github.com/yb-zhai/agent-memory/commit/fc037e1298796753674da277377eb78b2d8c0db0))
* **readme:** watchExternalWrites 与并发注意点并入「多 Agent 共用」章节 ([6b5b331](https://github.com/yb-zhai/agent-memory/commit/6b5b331275bd40172a1490d199eab85bc75fb906))

## [2.3.0](https://github.com/yb-zhai/agent-memory/compare/v2.2.1...v2.3.0) (2026-11-29)

### Added

* **memory:** watchExternalWrites 开关 + 并发写安全修复 ([1c7890e](https://github.com/yb-zhai/agent-memory/commit/1c7890e3a8abb25e40b6137868233a4659728c05))

### Docs

* 把「重启后一致」写成可执行的判断口径 ([1da2254](https://github.com/yb-zhai/agent-memory/commit/1da2254bdab4ccb9af993a0b111c6e02f5ba8de0))
* 发版同步，版本号 2.2.0 → 2.2.1 ([e146f9d](https://github.com/yb-zhai/agent-memory/commit/e146f9d7f7e35e4608d9cfb2a01a62cb8b427ca6))

## [2.2.1](https://github.com/yb-zhai/agent-memory/compare/v2.2.0...v2.2.1) (2026-11-29)

### Fixed

* **store:** 薄索引被旧视图进程写坏，导致重启后看不到别人新写的记忆 ([a96e9b0](https://github.com/yb-zhai/agent-memory/commit/a96e9b062e50d9d4a020a9ecbdec7bf3db84e28a))

### Docs

* 版本表同步到 2.2.0 ([a09e565](https://github.com/yb-zhai/agent-memory/commit/a09e565e40497154c24bf2d101b2d256916a514c))
* 分清「同机多客户端共用」与「多人/多机共享」两种含义 ([9b83636](https://github.com/yb-zhai/agent-memory/commit/9b8363623134ec72444e56064a1edab51b0d0f79))
* 给 2026-11-21 的旧架构分析加「历史文档」横幅 ([2d0250d](https://github.com/yb-zhai/agent-memory/commit/2d0250da919e57319e60359b2798e41688a8768a))
* 新增「10 条图文说明」一页海报，替换截图章节的 TODO ([859b0a5](https://github.com/yb-zhai/agent-memory/commit/859b0a5a725f911024894e056a69c9346d6273e0))
* **readme:** 合并重复的版本说明，统一多 Agent 共享与产品定位的措辞 ([bd73968](https://github.com/yb-zhai/agent-memory/commit/bd739688e53eaa382f2be95c2a458aabea351041))
* **readme:** 头部加产品定位章节，修正与实现不符的旧描述 ([737b5e4](https://github.com/yb-zhai/agent-memory/commit/737b5e48ad991b78d35d91408e2139b93dbf337e))
* **roadmap:** 修掉「168 KB 极简架构」这个过期数字 ([f8ae1fd](https://github.com/yb-zhai/agent-memory/commit/f8ae1fdf27540d254f8f9e3a52a7c778b653594a))

## [2.2.0](https://github.com/yb-zhai/agent-memory/compare/v2.1.1...v2.2.0) (2026-11-29)

### Added

* **memory:** 写入前 PII 脱敏（零依赖正则，可关可报告） ([5417dc6](https://github.com/yb-zhai/agent-memory/commit/5417dc6b6bb93670f9a300da17db93e40579fc08))

### Fixed

* **pii:** 按真实库误报校准邮箱与密码规则 ([07db834](https://github.com/yb-zhai/agent-memory/commit/07db834b815140c5f1ca4478d67174fd6c35f343))
* **pii:** 修正密码规则的三处误报与幂等漏洞，并加历史清洗脚本 ([e57c17d](https://github.com/yb-zhai/agent-memory/commit/e57c17d6e52a019f1ac1d899b9f3cea970e23e8c))

### Docs

* 版本表补到 2.1.1（上一版发版时漏更新） ([521642a](https://github.com/yb-zhai/agent-memory/commit/521642a29fb38cc5a57cfb0c1a5fa1da2985ebb1))

### Test

* LongMemEval 回归重跑（500 题），与 11-23 基线完全一致 ([4166ba3](https://github.com/yb-zhai/agent-memory/commit/4166ba319c5752b0427fb90e3c6f09f57696f028))

## [2.1.1](https://github.com/yb-zhai/agent-memory/compare/v2.1.0...v2.1.1) (2026-11-29)

### Fixed

* 画像反哺加相关性闸门，避免身份节点污染无关查询 ([5b5172b](https://github.com/yb-zhai/agent-memory/commit/5b5172b35ccfd0da03d91af09b52b9a8a258bb2b))

### Docs

* 版本表同步到 2.1.0 ([ff9da7e](https://github.com/yb-zhai/agent-memory/commit/ff9da7e9dee720ee604af4d7216f567b44610d21))
* 补两条工程经验（面板就绪判定 / DSH 托管面板进程） ([17ed698](https://github.com/yb-zhai/agent-memory/commit/17ed69852a9de35108f77c3598b5e284cd2a8999))
* 记录「改引擎必须同步下游」规则，并加漂移检查脚本 ([7be4789](https://github.com/yb-zhai/agent-memory/commit/7be4789cc9979dbabdac7d5d3fbdeb4ce76dd1c1))
* 漂移检查区分「独立分支」为信息项，并记录首次全链同步结果 ([ce33b6c](https://github.com/yb-zhai/agent-memory/commit/ce33b6c8101e48e3827b1c503690e4f10aeeaf0f))

## [2.1.0](https://github.com/yb-zhai/agent-memory/compare/v2.0.4...v2.1.0) (2026-11-29)

### Added

* **memory:** 薄索引 index.thin.json，冷启动 2.4s → 0.8s ([ebfaa76](https://github.com/yb-zhai/agent-memory/commit/ebfaa7671fdfdf9ac41ac767298ba1a0b9555f5c))

### Changed

* 移除误提交到本仓库的 WorkBuddy 封面与评测 PPT ([a657d7d](https://github.com/yb-zhai/agent-memory/commit/a657d7d9ad834ea3b5bd5ba45cd606afca2bccbb))

### Docs

* 版本表同步到 2.0.4 ([63e787f](https://github.com/yb-zhai/agent-memory/commit/63e787f22b175437dfa6fb7117ba0740efa62780))
* 版本线 4→5，WorkBuddy 版 MCP 正式入表 ([b0d4347](https://github.com/yb-zhai/agent-memory/commit/b0d4347109f2128d06ea5243419639e360c4f58e))
* 补齐署名与仓库地址，并把规范写进 CONTRIBUTING ([0c8dc77](https://github.com/yb-zhai/agent-memory/commit/0c8dc7721ed434dc141f715ac0f95a13959e898a))
* 接入方式补 WorkBuddy 版 MCP 一条 ([35788c4](https://github.com/yb-zhai/agent-memory/commit/35788c4c8bc66dbd463c9dfec30ead2548ffe27f))
* 修正评测 PPT 中「导入水位为 0」的事实错误 ([6f3c426](https://github.com/yb-zhai/agent-memory/commit/6f3c4260d10e22c0b235a68994da8c55006a8d2b))
* 增加 WorkBuddy 连接器封面图与 15 页客户端评测 PPT ([da70787](https://github.com/yb-zhai/agent-memory/commit/da7078721a9dd8ac7e5eb70d906fe6d6058585d3))
* README 移除 WorkBuddy 详细说明，只留版本线一行与链接 ([d4ee372](https://github.com/yb-zhai/agent-memory/commit/d4ee3725171ed8d7f20eb226020dfb4886cb8a62))

## [2.0.4](https://github.com/yb-zhai/agent-memory/compare/v2.0.3...v2.0.4) (2026-11-26)

### Fixed

* worker 入口瞬时失败不再消失，并说明「已关」的具体原因 ([228d4c8](https://github.com/yb-zhai/agent-memory/commit/228d4c8f69102a08a2c7fa8cf3e88cf298ac81d3))

### Docs

* 版本表同步到 2.0.3 ([25adc44](https://github.com/yb-zhai/agent-memory/commit/25adc44cb9926f1931822b3c7d868072d3c0bf60))

## [2.0.3](https://github.com/yb-zhai/agent-memory/compare/v2.0.2...v2.0.3) (2026-11-26)

### Fixed

* worker 状态灯补「已关」态，不再把关闭中的 worker 显示成待机 ([19711a0](https://github.com/yb-zhai/agent-memory/commit/19711a0cd50e0aeb4a5089f3406bf41e841957f9))

### Docs

* 版本表里的 DSH 插件版本更新到 2.0.2 ([671ba4b](https://github.com/yb-zhai/agent-memory/commit/671ba4b3b5ea7b69a1aa5cdd567263edcd290aaf))
* 补 tag 固定版本的安装写法（已实测） ([8201e26](https://github.com/yb-zhai/agent-memory/commit/8201e26d9e5cdca0f62deab67f037df1cca671b2)), references [yb-zhai/agent-memory#v2](https://github.com/yb-zhai/agent-memory/issues/v2)
* 区分「插件市场」与「发现」两个入口，修正搜不到的表述 ([f3bee38](https://github.com/yb-zhai/agent-memory/commit/f3bee385b6e7d4783bda0bf667a166048caa291e))
* **contributing:** 发版必须同步 README 版本表 ([4422c80](https://github.com/yb-zhai/agent-memory/commit/4422c80d6c3d32edd803cdfcbc8c9a524c1eed4f))

### Chore

* **release:** 发版前检查 README 版本表是否与 package.json 一致 ([da9c522](https://github.com/yb-zhai/agent-memory/commit/da9c5222d830586dd46d46a24a6e31077b60e270))

## [2.0.2](https://github.com/yb-zhai/agent-memory/compare/v2.0.1...v2.0.2) (2026-11-25)

### Fixed

* worker 调度入口按部署能力显示，不再对用户误呈现 ([1b9c3fe](https://github.com/yb-zhai/agent-memory/commit/1b9c3fe2da06ceede950f9aa11a8555553cec670))

## [2.0.1](https://github.com/yb-zhai/agent-memory/compare/v2.0.0...v2.0.1) (2026-11-25)

### Fixed

* 面板检测改为只读，不再把 key 落盘 ([d1e1259](https://github.com/yb-zhai/agent-memory/commit/d1e1259f6c73dad5b5f1a3a75cd1e7911a3dfba0))

### Changed

* 许可回到标准 MIT，署名要求改为 README 约定 ([e380dbd](https://github.com/yb-zhai/agent-memory/commit/e380dbd80f95c56cb446a9d50e9ee2facdcf61b0))

### Docs

* 补 NOTICE.md，package.json 补 license/author，README 扩充许可章节 ([9cb7b14](https://github.com/yb-zhai/agent-memory/commit/9cb7b145bca214e70d6816e3b32d60c894dbc5a9))
* 澄清插件对 Hindsight 是只读的，不产生 retain 费用 ([90c669c](https://github.com/yb-zhai/agent-memory/commit/90c669c4313be7618d249c204f2d8d096225298b))
* 二创要求写明确 —— 署名 + 仓库链接 + 注明修改 ([d43196c](https://github.com/yb-zhai/agent-memory/commit/d43196ccba02538e8d414626ff23b11b8814bb76))
* 更新顶部面板动画到 v2.0.0 实测画面 ([78df649](https://github.com/yb-zhai/agent-memory/commit/78df649b879cb771abecb807a40297e658a0e827))
* 加入 66 秒安装教程视频 ([68b363b](https://github.com/yb-zhai/agent-memory/commit/68b363b1595706ef898b5c4ef2cad1eefa9c1c38))
* 视频入口改用播放器样式缩略图 ([180be17](https://github.com/yb-zhai/agent-memory/commit/180be170856f8952e51345424cd530b74a858506))
* 新增 AGENTS.md，让新会话自动带上项目约定 ([c9f9685](https://github.com/yb-zhai/agent-memory/commit/c9f96852b34eafa37a605ba1612d3737be7de45b))
* 许可改为 MIT + 附加署名条款（自定义许可） ([ab1a4be](https://github.com/yb-zhai/agent-memory/commit/ab1a4be53b14e1145015be687b37b8f3b7512b38))
* 许可章节改成 dsh-pet 的项目符号格式 ([6aefb7f](https://github.com/yb-zhai/agent-memory/commit/6aefb7fff233ae7e58bcf944bc9a681627d780c4))
* 在 README 与 CONTRIBUTING 补充钩子安装提示 ([9972b86](https://github.com/yb-zhai/agent-memory/commit/9972b86ef6ecfd40f262d319fa493e447d84bb03))
* 自检条目补上附注 tag 要用 ^{commit} 解引用 ([924a651](https://github.com/yb-zhai/agent-memory/commit/924a65122fe1afecd4c36b22c5cc7fee13158d4b))
* **chart:** 成本图补上价格免责声明 ([b0e7f24](https://github.com/yb-zhai/agent-memory/commit/b0e7f24dc7d8305a3f590dfdb78f83748fdd3a16))
* **contributing:** 补 autocrlf 行尾自检条目 ([f375ffe](https://github.com/yb-zhai/agent-memory/commit/f375ffe2c341b7b96831e5184e98ba393a593e7b))
* **install:** 注释里写明不能只拷文件夹安装 ([d128034](https://github.com/yb-zhai/agent-memory/commit/d128034eeff3b519a9730f6889414660f271ce6d))
* README 加两行许可摘要，照常见开源项目格式 ([048fcc7](https://github.com/yb-zhai/agent-memory/commit/048fcc7f7c57b57c1d174f49b41a939e0fd30db4))
* **readme:** 「上面三步装完」改为「整体安装完」 ([20befee](https://github.com/yb-zhai/agent-memory/commit/20befeef70046f3c379a3a418c261d651019deb2))
* **readme:** 安装命令改成 dsh plugin add github:... ([6ab8888](https://github.com/yb-zhai/agent-memory/commit/6ab888884256c64689268cd51000a99cd6e0c468))
* **readme:** 版本说明扩到四条，集成包补全内容说明 ([91c23db](https://github.com/yb-zhai/agent-memory/commit/91c23dbc6ba654c78282caad8bc23dc7520deee5))
* **readme:** 版本说明前置到开头，并区分两个维度 ([e7d4c22](https://github.com/yb-zhai/agent-memory/commit/e7d4c22ca808af378f7bfec402770f79f3442843))
* **readme:** 补上 install.ps1 这条带面板的装法 ([fbeab81](https://github.com/yb-zhai/agent-memory/commit/fbeab81c5a6dc03cc16ff57ecf971654f23470f4))
* **readme:** 集成包章节加小播放器标签 ([e60658b](https://github.com/yb-zhai/agent-memory/commit/e60658bc77af5fbb8af428c7df45119090e4f7b5))
* **readme:** 教程视频链接移到「DSH 集成包」章节 ([7a4117b](https://github.com/yb-zhai/agent-memory/commit/7a4117bff9c828350aa2fa1a0b76f2e3c642a838))
* **readme:** 修正接入方式表的错误与误导 ([f342181](https://github.com/yb-zhai/agent-memory/commit/f342181a349e40b7e6d81b5db63b9f1fb8502315))
* **readme:** Quick Start 前置，集成包补写两部分说明 ([fb0898e](https://github.com/yb-zhai/agent-memory/commit/fb0898e046767f51a5a3c10f7a53212cb723e9f0))

### Test

* 新增编码自检脚本，CONTRIBUTING 补 *.ps1 必须带 BOM ([7e4b38c](https://github.com/yb-zhai/agent-memory/commit/7e4b38c553ea5d7be4be16c24de3a7694612891b))

### CI

* 编码检查接入 pre-commit / CI / 发版前 ([7185023](https://github.com/yb-zhai/agent-memory/commit/71850231be598d7dc4cc0c1a09aff9097e654c40))

## [2.0.0](https://github.com/yb-zhai/agent-memory/compare/v1.5.0...v2.0.0) (2026-11-25)

### ⚠ BREAKING CHANGES

* 包标识改名为 dsh-nebula-memory（避开市场重名）

### Added

* 包标识改名为 dsh-nebula-memory（避开市场重名） ([7ce5416](https://github.com/yb-zhai/agent-memory/commit/7ce5416375f4efd38e0b1a8bf123f20ec3e61809))
* 面板显示 RRF 融合过程，并区分全库量与单次召回量 ([ee4d014](https://github.com/yb-zhai/agent-memory/commit/ee4d014ee1d8d7aa126ba562db19b5f6aae8de56))
* 面板增加「检测 Hindsight」三步向导按钮 ([6126a13](https://github.com/yb-zhai/agent-memory/commit/6126a13bb78965f5b6e8c24d15bbc2e124cf374b))
* 增加 /hindsight-probe 三步探测端点 ([6551348](https://github.com/yb-zhai/agent-memory/commit/65513482474e6d63b7df49586da15ce1e352ed11))
* 增加 check:hindsight 相关的 npm 脚本 ([58f897e](https://github.com/yb-zhai/agent-memory/commit/58f897eaa998cd48b2833058ccf2abece130771c))
* 增加 Hindsight 上游 API 兼容性检查脚本 ([e9102ed](https://github.com/yb-zhai/agent-memory/commit/e9102ed517a2d80d0c4b68a32c8655d3a78060c1))

### Fixed

* 环境变量为空时回退读取配置文件的 hindsightDir ([a8fff9f](https://github.com/yb-zhai/agent-memory/commit/a8fff9f448a3c834f5b60bd5a46936bc11608767))
* **server:** 星图取样改为「时间等距 + 补邻居」，修复上一版只剩近期记忆且断连 ([cc87e6b](https://github.com/yb-zhai/agent-memory/commit/cc87e6b62bdfbdf0218530b63c0298e43b6bf057))
* **server:** 召回种子文本恒为空，面板拿不到种子正文 ([8904a72](https://github.com/yb-zhai/agent-memory/commit/8904a72964c2981fa870d5606f0a0d09fa389a14))
* **server:** graphNodes 配置项从未生效，星图节点无上限导致面板卡死 ([5c7b9c5](https://github.com/yb-zhai/agent-memory/commit/5c7b9c5cd209921626b05956e4db608e90068220))
* **stats:** 双引擎下召回统计口径修正，补本地计数并消除重复计数 ([3bb0c43](https://github.com/yb-zhai/agent-memory/commit/3bb0c431747d4566e9008024f7dc318e3feaf665))

### Changed

* 压缩 demo.gif 从 1320KB 到 761KB（-42%） ([d43ffa7](https://github.com/yb-zhai/agent-memory/commit/d43ffa7c4cbab402cfc54203e93c3097cd5787c0))

### Docs

* 按双引擎定位重写 README，新增 DSH 集成包章节 ([b7e268b](https://github.com/yb-zhai/agent-memory/commit/b7e268b64533ad743aa85f38c5ed5b14581bbde4))
* 补充 check:hindsight 兼容性检查的用法说明 ([b5286d9](https://github.com/yb-zhai/agent-memory/commit/b5286d9c08fa98e597b4736a2bd9f103093d6a5e))
* 补降级行为说明，并修正配套资源归属与体积表述 ([8a647fc](https://github.com/yb-zhai/agent-memory/commit/8a647fc5a6925fd5b6c99daa0465f09be8235320))
* 对比表的体积行改为定性描述，去掉不准的 ~160 KB ([a44b53c](https://github.com/yb-zhai/agent-memory/commit/a44b53c88ca7915ca9077b2285542777869853dd))
* 改为双引擎平级架构的措辞，并说清「未开源」指本机配套资源 ([3090723](https://github.com/yb-zhai/agent-memory/commit/309072303d8fa037b4ec02cb1ec846833660dce4))
* 回退体积表改动并重写体积段 ([243b424](https://github.com/yb-zhai/agent-memory/commit/243b4241e906389d4a5e2721161d999c80e894e0))
* 删掉体积段里关于自研代码量的表述 ([b3b7731](https://github.com/yb-zhai/agent-memory/commit/b3b7731d04574c63c68ce1d46639a49bfb369e75))
* 体积表按性质分项并补合计，修正 reranker 归属 ([7360ada](https://github.com/yb-zhai/agent-memory/commit/7360adacb6ff5bdf31dbb82b5ada9fc02f153c7b))
* 体积表改为默认配置口径，避免误导成默认就要 3.7 GB ([7cdffca](https://github.com/yb-zhai/agent-memory/commit/7cdffca6d867ea8386097a1fb8b8b442f2f965fe))
* 修复 2 处失效的文档内锚点 ([6da91cd](https://github.com/yb-zhai/agent-memory/commit/6da91cd7ff40d9bc4d8727e4b8cba59a27ebb516))
* 修正 Hindsight 章节，说明它是第三方开源项目并给出自助安装指引 ([4a01783](https://github.com/yb-zhai/agent-memory/commit/4a017834e07caad2aca6434834b45af62ef90efa))
* 修正 Hindsight 章节措辞，明确「未开源」指未打包而非闭源 ([b1ee9c9](https://github.com/yb-zhai/agent-memory/commit/b1ee9c997fa4d19978602cbc6e0eb8347266e0f7))
* 修正「Hindsight 后续跟进」的说法，避免误以为语义增强不可用 ([2f375ee](https://github.com/yb-zhai/agent-memory/commit/2f375eed1cfc33d4a3aa4ae1858f39c61a7c53a8))
* 在 CONTRACT 上方注明与业务代码的对应位置 ([054664b](https://github.com/yb-zhai/agent-memory/commit/054664b5b7aa5127150cd6b12fc3c51ab4b5a6b3))
* CONTRIBUTING 加「推送前先自检，发现问题就停下」 ([17f3f55](https://github.com/yb-zhai/agent-memory/commit/17f3f55f5340e563e1acedec2f0b7691e64c7371))
* CONTRIBUTING 补一条提交信息里色值要包反引号 ([effe947](https://github.com/yb-zhai/agent-memory/commit/effe94716a65287cedd9c3b310bdfa6b327f755c))
* 标明反引号写法尚未验证，推荐直接不写 # ([9b32c63](https://github.com/yb-zhai/agent-memory/commit/9b32c636466bf1f4814b6e3170d06613c54bc88d))
* 修正 CHANGELOG 中被误判为 issue 的十六进制色值 ([5774c11](https://github.com/yb-zhai/agent-memory/commit/5774c11115a476824d2288c52e15921d5ab68b5f))

### Chore

* 把本机 bank 名与模型名换成通用占位符 ([227e623](https://github.com/yb-zhai/agent-memory/commit/227e623ead0bf0c7e317d161b038037436ee9a7a))
* 发布包排除基准测试的结果数据文件 ([7d3e9e3](https://github.com/yb-zhai/agent-memory/commit/7d3e9e3ddfdebc4874a03a00afb6ff6922355512))
* 更新宣传图（去掉包名文字），精简市场截图清单 ([eeaf28c](https://github.com/yb-zhai/agent-memory/commit/eeaf28c9498588bd8111b175484c47312d9472cb))
* 加入市场截图声明与宣传图 ([2e965ab](https://github.com/yb-zhai/agent-memory/commit/2e965ab415a1af8e584498c5a6c0d6181873ddd6))
* 生成 PNG 图标，为插件市场上架做准备 ([a882733](https://github.com/yb-zhai/agent-memory/commit/a882733256b43062101402b0eadf480c1d75ca24))

### CI

* 在 PR 上验证 Hindsight 兼容性检查器自身的可靠性 ([40ee021](https://github.com/yb-zhai/agent-memory/commit/40ee02104ca27c12d2d16e5636ca304efe0d6f11))

## [1.5.0](https://github.com/yb-zhai/agent-memory/compare/v1.4.1...v1.5.0) (2026-11-24)

### Added

* **release:** 发版前检查提交前缀，拦截「开关当新功能」的误用 ([7e3cd67](https://github.com/yb-zhai/agent-memory/commit/7e3cd674df25dbf12ff6fbae042cf0362e92a51a))

### Docs

* 补充规则 —— 仓库内部工具类改动用 chore: 前缀，不升 Minor ([74f7eed](https://github.com/yb-zhai/agent-memory/commit/74f7eedd3a98bba504666569f185a8fc2fafc49e))
* CONTRIBUTING 补充例外规则 —— 给已有功能加开关算 Patch ([ae541cf](https://github.com/yb-zhai/agent-memory/commit/ae541cf104b2e8e1323a0b05debbcb213e293f6c))

## [1.4.1](https://github.com/yb-zhai/agent-memory/compare/v1.4.0...v1.4.1) (2026-11-24)

### Added

* **memory:** 内容清洗增加开关，用户可自行关闭 ([9a32558](https://github.com/yb-zhai/agent-memory/commit/9a32558164f3c3a2a6a231a196996f271f22501d))

### Fixed

* **memory:** 写入入口增加内容清洗，防止思考过程与工具原始输出污染记忆库 ([955d3dc](https://github.com/yb-zhai/agent-memory/commit/955d3dced3a4a351bdbfed8bec22f45e77e310fa))

## [1.4.0](https://github.com/yb-zhai/agent-memory/compare/v1.3.13...v1.4.0) (2026-11-24)

### Added

* **release:** 引入 SemVer 2.0.0 规范与自动化发版工具链 ([c9e7c93](https://github.com/yb-zhai/agent-memory/commit/c9e7c9342c8c1b83450ca28f3c51775f7bb1d279))

## [1.3.13] - 2026-11-24

### Added

- **install:** 安装器自更新 —— 在动任何文件之前检查脚本自身是否落后于仓库，`-SelfUpdate` 可自动拉取并用新版重新执行；工作区脏、分叉、非 git 目录或连不上远程时一律跳过，绝不覆盖用户改动。 ([73069be](https://github.com/yb-zhai/agent-memory/commit/73069be9422644a0d18750e18158cd62f107924e))

### Fixed

- 旧版用户无法用上新校验的问题：`install.ps1` 此前不会自更新，停在旧版的用户无论下载多新的包都跑旧安装器。 ([73069be](https://github.com/yb-zhai/agent-memory/commit/73069be9422644a0d18750e18158cd62f107924e))

> **注意**：自更新逻辑需要脚本本身更新过一次才生效。1.3.12 及更早的用户请先手动 `git pull` 一次。

## [1.3.12] - 2026-11-24

### Added

- **install:** 升级前校验包内版本号自洽，版本不一致时在**修改任何文件之前**中止安装，并给出可操作的处理办法。 ([b6a772e](https://github.com/yb-zhai/agent-memory/commit/b6a772e8d438a4d2ea4985480edf6cb12a002fdd))

### Fixed

- **memory:** 启动时清理残留的原子写临时文件（`index.json.tmp-<pid>-<hex>`）。只删属于本进程或所属进程已退出的，多实例并存时保留其他进程正在写的文件。 ([ec4eda0](https://github.com/yb-zhai/agent-memory/commit/ec4eda0847a9ba81f8e8a9429ba829ab96604eb6))
- 引擎层告警此前被静默丢弃：`lib/engine.mjs` 构造本地引擎时未注入日志函数，导致 `_log()` 全部空操作。现已接上。 ([ec4eda0](https://github.com/yb-zhai/agent-memory/commit/ec4eda0847a9ba81f8e8a9429ba829ab96604eb6))

## [1.3.11] - 2026-11-24

### Added

- **memory:** 查询扩展三路补偿 + 召回效果实测报告与评测工具链 ([47df88a](https://github.com/yb-zhai/agent-memory/commit/47df88a5616e5372d5cb30425cdb41c069acc9a0))
- **memory:** 错别字词表修正，支持 `user-dict.json` 外置词表 ([336a2fe](https://github.com/yb-zhai/agent-memory/commit/336a2fe4cc9e4c241bbb275d0eec3d1ba3f3bfa4))
- **panel:** worker 状态灯改为六态（绿 / 粉区分 auto / manual），额度灯改为三态闪烁；manual 待机标签改为「定时」 ([851a417](https://github.com/yb-zhai/agent-memory/commit/851a417ad46a6a5cd691c8645d9d343663a01dfa), [67d7ddf](https://github.com/yb-zhai/agent-memory/commit/67d7ddfa12e0c02c97edf249865264dc61499e36), [ba090d3](https://github.com/yb-zhai/agent-memory/commit/ba090d326bb4ddb6a69a76fcee23e9d439d01fed), [cf8ddff](https://github.com/yb-zhai/agent-memory/commit/cf8ddff81545ecac335df528131dfabd725569c2))

### Fixed

- **memory:** 画像摘要重复写入 —— `refreshSummary` 在内容未变时仍无条件 `_rewriteNode`，而服务每 1.5 秒 tick 一次，**运行一天可累积数万行**。现改为内容未变即跳过，并给摘要刷新加 5 分钟节流。该缺陷自首版起即存在。 ([9acc75b](https://github.com/yb-zhai/agent-memory/commit/9acc75bd781809fb7fbb58985bc99393533774f7))
- **server:** 端口冲突时不再递增换端口，杜绝多实例并存 ([80691f4](https://github.com/yb-zhai/agent-memory/commit/80691f475a827417a98fa23155b7ff60b4f3d383))
- 对齐 `server.js` 的 `VERSION` 与 `package.json`（此前停在 1.3.8） ([4c4281e](https://github.com/yb-zhai/agent-memory/commit/4c4281e28da4a8552408d45e2313b8550b031f30))

## [1.3.10] - 2026-11-23

### Fixed

- 长文本分块 + 超级节点度数上限 ([d16c5e1](https://github.com/yb-zhai/agent-memory/commit/d16c5e190d8b991504e0986d4337f54f6c23dee2))

### Changed

- 自动 / 手动压缩的收尾修补（功能主体在 1.3.9） ([3c95d74](https://github.com/yb-zhai/agent-memory/commit/3c95d74d80db279e04fed9d7ddd5b9b1ee0d32a7))

## [1.3.9] - 2026-11-23

### Added

- 自动 / 手动压缩（engine / MCP / HTTP / 面板 / CLI 全覆盖） ([4ce8e97](https://github.com/yb-zhai/agent-memory/commit/4ce8e97d1c8fe406a29eda848ab6e1b1a118f7e4))
- 命名空间（namespace）多库支持 ([fdb5507](https://github.com/yb-zhai/agent-memory/commit/fdb55079b5b19d9de5dffdad4812a76a4c6e111e))
- 零依赖本地 MCP server ([4157ebd](https://github.com/yb-zhai/agent-memory/commit/4157ebde373945791c9bf3e03ce5ae2e74dbd3ba))
- 面板召回按钮防抖（in-flight 守卫 + 2 秒冷却） ([1fa9772](https://github.com/yb-zhai/agent-memory/commit/1fa97722a0318f8536c85bb5781512d4da95c59f))

## [1.3.8] - 2026-11-21

首个公开版本：零依赖本地 JSONL 记忆引擎（四臂召回）+ 可视化面板 + 可选 Hindsight 语义增强。 ([7a03344](https://github.com/yb-zhai/agent-memory/commit/7a033446b9fcd6a20baf833f63da49622a6f968c))
