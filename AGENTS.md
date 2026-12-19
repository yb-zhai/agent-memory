# AGENTS.md — 给 AI 协作者的项目须知

> 本文件面向「新开一个会话、对本仓库一无所知」的 AI 助手。
> 目的是让你在**动手之前**就知道这个项目有哪些不可协商的约定，而不是等你踩坑之后再回来补。

## 这个项目是什么

`dsh-nebula-memory` —— 一个**零运行时依赖、纯本地**的 DSH Agent 记忆插件：
本地四臂召回引擎（词法 / 激活 / 图扩散 / 画像，JSONL 存储）+ 可视化面板 + 可选 Hindsight 双引擎。

- 主入口：`server.js`（面板服务，端口 `8898`）、`panel.html`（前端）、`lib/engine.mjs`（引擎）
- 规则文档：`CONTRIBUTING.md`（硬性约束、代码风格、提交规范、发布流程）
- **`package.json` 的 `dependencies` 必须永远为空** —— 这是硬性要求，不是风格偏好

## ⚠️ 提交前必须知道的三道自动拦截

这个仓库对**文件编码**有强制检查。`*.ps1` 丢失 UTF-8 BOM 会导致 PowerShell 5.1 按 GBK
解析中文注释、报出与注释无关的语法错误，而 `PSParser` 却显示 0 错误 —— **语法检查发现不了**。

因此设了三道拦截，改动后请确认都能过：

| 时机 | 机制 | 怎么跑 |
|---|---|---|
| 本地提交前 | `.githooks/pre-commit` | 一次性启用：`git config core.hooksPath .githooks` |
| CI | `.github/workflows/encoding-check.yml` | 自动；且会故意破坏 `install.ps1` 验证检查器没坏 |
| 发版前 | `.release-it.json` 的 `before:init` | 自动 |

**本地自查命令**（改完任何文件都可以跑）：

```bash
npm run check:encoding          # 只查 BOM
npm run check:encoding:all      # BOM + 仓库内行尾（严格）
```

### 编码约定（判断标准是文件首字节，不是语法检查）

| 文件类型 | BOM | 行尾（仓库内） |
|---|---|---|
| `*.ps1`（`install.ps1` / `uninstall.ps1`） | **必须有** UTF-8 BOM | LF |
| `*.mjs` / `*.cjs` / `*.js` / `*.html` / `*.cmd` / `*.json` | 无 | LF |
| `*.md` | 无 | 不强制 |

> **编辑器会去掉 BOM。** 改完 `*.ps1` 一定要重跑 `npm run check:encoding`。
> 本仓库设了 `core.autocrlf=true`，所以**工作区是 CRLF、仓库里是 LF**，两者都正常。
> 不要手动把工作区改成 LF —— 那会让 `git diff` 变成整文件重写。判断依据是
> `git diff --numstat` 的行数，不是文件的实际行尾。

## 提交与发布

- 提交信息遵循 **Conventional Commits**，前缀决定 CHANGELOG 归类与版本号。
- **SemVer 纪律**：README / 注释 / CI 配置 / 内部重构**不升版本**；加开关和配置项属于 Patch（用 `fix:`）。
- 发布用 `release-it`：`npm run release:minor` 等。它会自动跑语法检查、提交前缀检查、编码检查。
- 推送前请逐项过一遍 `CONTRIBUTING.md` 的「推送前先自检」。**发现问题先停下修好，不要先推。**

### 推送前必跑：5 仓库同步对齐检查（用户硬规则）

**每次改代码推送前，必须先确认以下 5 个仓库都与 GitHub 远端同步对齐**，任何一个未对齐/无法检查都不许推：

- `github.com/yb-zhai/agent-memory`
- `github.com/yb-zhai/awesome-mcp-servers`
- `github.com/yb-zhai/awesome-mcp-servers-1`
- `github.com/yb-zhai/awesome-dsh-plugin`
- `github.com/yb-zhai/nebula-workbuddy`

检查脚本（以 GitHub 远端为准，比对本地 clone 的 HEAD / 工作区 / origin；会对每个 clone 做 git fetch 更新远端引用，不改工作区/代码）：

```bash
node scripts/check-upstream-sync.mjs    # 退出码 0=全对齐可推，1=有未对齐/无法检查
```

本机 clone 路径约定（脚本有候选默认值，环境变量仍可覆盖）：`agent-memory` 先找 `D:\DSHN\agent-memory`、再找 `E:\DSHN\build\DSH-memory-nebula`；`nebula-workbuddy` 先找 `D:\DSHN\upstream-repos\nebula-workbuddy`、再找 `E:\DSHN\build\nebula-workbuddy-mcp`；其余三个在 `D:\DSHN\upstream-repos\<repo>`。脚本按候选顺序取第一个存在 `.git` 的目录。
仓库不在本机 → 脚本报"无法检查"并 exit 1（不假绿），先 clone 到约定目录再跑。
`ls-remote` 偶发冷启动网络抖动，脚本已内置 3 次重试；真实网络故障仍会拦截。

## 验证习惯（这条很重要）

在这个仓库里，「语法检查通过」和「改对了」是两件不同的事。已经踩过的坑：

1. 面板改动用了未定义变量，`node --check` 能过，浏览器一打开就 `ReferenceError`；
2. `install.ps1` 丢 BOM，`PSParser` 报 0 错误，但 `-DryRun` 直接语法崩溃；
3. 编码脚本第一版写成查 `git show HEAD:`，注入故障时**完全没抓到** —— 因为仓库里还有 BOM。
4. **移植外部项目的"技巧"时，代码看起来对、语法检查也过，但在真实数据上根本没有作用对象**
   （2026-12-06 误触闸门 `fpGated` 全 0、话题切分时间窗因同轮共用 `ts` 永不成立）。

所以：

- 改了面板，**一定要在浏览器里实际打开看**；
- 改了 `install.ps1`，跑一次 `-DryRun` 确认能执行；
- 写了检查脚本，**先注入一个故障确认它能抓到**，再相信它报的「通过」；
- **从外部项目移植任何召回/检索技巧，先写只读探针在真实规模数据上证明"作用对象存在"，
  再动生产代码。证伪就如实记录并停止，不交付死开关、不硬上。**
  另外 A/B 对照只能切被测变量一个——同一实例/同一数据集，否则节点 id 变了会报假阳性。

## 改完代码要让运行中的面板生效（Windows 本机部署）

这个仓库的改动**不会自动进入运行中的面板**。本机有三层路径，别搞混：

1. **开发仓库**：`D:\DSHN\agent-memory`（你改代码的地方）。
2. **运行副本（权威源）**：`C:\Users\Administrator\.dsh\local-bundles\dsh-nebula-memory`
   —— `profile/package.json` 用 `file:` 指向它。
3. **pnpm 副本**：`C:\Users\Administrator\.dsh\profiles\desktop\node_modules\dsh-nebula-memory`
   —— `file:` 硬链接，覆盖已有文件会自动同步，但**新增文件不会**，需 `robocopy /E /XC /XN /XO` 补齐。

记住两条铁律（血泪教训，详见 `docs/工程经验记录.md` 末两条）：

- **重启 DSH 界面 ≠ 重启面板服务**。8898 是独立常驻子进程；旧进程可能成孤儿占着端口，
  导致你改了代码、重启了界面，面板却一直显示旧版本。
  判据：查 `Get-NetTCPConnection -LocalPort 8898` 的 `OwningProcess` 的
  `CreationDate`，必须**晚于**你同步代码的时间。只有端口有响应不算数。
  旧进程父进程已死（孤儿）时可安全 `Stop-Process`，DSH 看门狗会用新代码重生。
- **别用文档/记忆里的旧路径瞎改**。任何部署路径先在本机 `Test-Path` 核实；
  文档里 `E:/DSHN/build/...`、SOP 里的 node 路径都不是本机实际路径。

## 改动范围

- 只改用户要求的部分，不顺手重构无关代码。
- 文档类改动（README / CONTRIBUTING）如果改动较大，先把内容给用户看再提交。
- 涉及 Windows 路径、编码、行尾的改动要格外小心，`CONTRIBUTING.md` 里都有记录。

## 更详细的信息在哪

| 想了解 | 看这里 |
|---|---|
| 硬性约束、代码风格、自检清单、发布流程 | `CONTRIBUTING.md` |
| 使用方式、架构、双引擎、FAQ | `README.md` |
| 历史踩坑与正确做法 | `docs/工程经验记录.md` |
| 具体某个版本的改动 | `CHANGELOG.md` |
