# Agent 调优 · 抄作业模板（配合《Agent 调优保姆级指南》）

> 三关各给一份「改改就能用」的模板。你不用懂原理，照着抄、把 `xxx` 换成自己的项目即可。
> 来源：Anthropic 官方 CLAUDE.md 记忆文档、Claude Code 官方 Hooks 文档，以及社区校验过的
> [CLAUDE.md 通用最佳实践模板](https://github.com/sf1997-spec/state-of-claude-md)。

---

## 第一关 · System Prompt 到底写什么

### 放哪里（二选一）

| 文件 | 作用范围 | 适合写什么 |
|---|---|---|
| `~/.claude/CLAUDE.md` | 你这台电脑的所有项目 | 个人习惯：「我用 pnpm，不用 npm」「回答用中文」 |
| `<你的项目>/CLAUDE.md` 或 `AGENTS.md` | 只有这个项目 | 项目规矩：怎么跑、怎么测、哪些文件别动 |

> 项目根目录那份每次开会话自动读进上下文，不用你手动 @。

### 复制这份，把 xxx 换成你的

```markdown
# 项目规则

## 通用规矩（这几条基本通用，照抄）
- 先说计划再动手；不确定就问我，别自己瞎猜。
- 只做我要求的事，不要自作主张加功能、加抽象。
- 只改该改的文件，不顺手重构无关代码。
- 完成前必须跑验证命令，把结果贴出来，不许只说「好了」。

## 本项目信息（换成你自己的）
- 技术栈：Node.js 20 + React + PostgreSQL（示例）
- 启动命令：npm run dev
- 测试命令：npm test（每次改完必跑）
- 构建命令：npm run build
- 目录说明：src/ 源码，tests/ 测试，docs/ 文档
- 代码约定：文件名用短横线，变量用驼峰

## 红线（绝对别做）
- 不要改 .env 和任何密钥文件。
- 不要动 database/ 目录。
- 不要为了让构建通过就屏蔽报错。
```

### 为什么要这么写

- 这四条「通用规矩」来自官方模板的核心行为规则，覆盖 90% 新手痛点：
  乱猜需求、过度发挥、乱改文件、不验证就说完成。
- **别写太长**：官方建议控制在 200 行以内。每行都占 token，太长的文件模型会「忽略」。
- **只写长期规矩**：「这次别动数据库」这种一次性要求写进对话，不要写进文件。
- **同一个错误犯第二次，就往这里补一条** —— 这份文件是被真实踩坑喂大的。

---

## 第二关 · 上下文管理到底写什么

### 新建 `TODO.md`，让 AI 只盯当前的事

```markdown
# 本轮任务

## 目标
一句话说清要达成什么。

## 步骤
- [ ] 第一步：读 xxx 文件，弄清结构
- [ ] 第二步：修改 xxx 函数
- [x] 第三步：跑测试验证（已完成）

## 验收标准
npm test 全部通过，且新增用例覆盖 xxx 场景。

## 已完成事项的摘要
（每做完一块，把长结果压成一句话写这里，然后清掉原文）
- 已查阅 utils/ 目录，未发现解析错误。
- 已确认接口返回字段为 id/name/ts。
```

### 记住这 4 个动作（比写模板更重要）

| 动作 | 什么时候用 | 效果 |
|---|---|---|
| `/clear` | 话题完全换了 | 清空上下文，重新开始，别背着旧包袱 |
| `/compact Focus on [重点]` | 对话太长但还要继续 | 把历史压成摘要，可指定保留什么 |
| 大输出写成文件 | AI 读了几十万字代码后 | 原文存文件，对话里只留一句话摘要 |
| 需要时再读 | 后面真要用到细节 | 从文件里按需取，而不是一直堆在脑子里 |

> **滑动窗口的白话版**：话题变了就开新对话，别硬接。上下文是有限资源，不是越满越好。
> 快满时工具会自动压缩（Autocompact），看到提示别慌，那是保护机制。

---

## 第三关 · Hook 到底怎么写

### 在项目里建 `.claude/settings.json`

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "~/.claude/hooks/save-memory.sh"
          }
        ]
      }
    ],
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "if": "Bash(git *)",
            "command": "~/.claude/hooks/check-git.sh"
          }
        ]
      }
    ]
  }
}
```

### 这段配置在说什么（大白话）

| 字段 | 大白话 |
|---|---|
| `Stop` | AI 每次说完「做完了」的时候触发 —— 挂它就能强制记笔记 |
| `PreToolUse` | 工具执行**之前**触发 —— 挂它能拦住危险操作 |
| `matcher: "Bash"` | 只在跑命令行工具时触发 |
| `if: "Bash(git *)"` | 再筛一层：只管 git 相关命令 |
| `type: "command"` | 触发时执行一段你写的脚本 |

### 配套脚本例子：`~/.claude/hooks/save-memory.sh`

```bash
#!/bin/bash
# Stop 触发时，把本轮要点追加到笔记文件
echo "- $(date '+%Y-%m-%d %H:%M') 本轮完成记录" >> ~/agent-notes.md
```

记得给执行权限：`chmod +x ~/.claude/hooks/save-memory.sh`

### 最重要的认知

> **CLAUDE.md 是「建议」，settings.json 的 Hook 是「强制」。**
> 你写「记得保存」在提示词里，模型可能忘；
> 你把保存逻辑写进 Hook，代码每次都会执行，不经过模型同意。
> 这就是「大模型负责思考，代码负责考勤打卡」。

---

## 第四关 · 记忆库地址与访问方式（照着配）

### 项目地址与教程

- **GitHub**：https://github.com/yb-zhai/agent-memory （产品名 Nebula Memory）
- **小白保姆级教程**（不写代码，跟着做）：https://github.com/yb-zhai/agent-memory/blob/main/docs/快速上手.md
- **npm 包**：https://www.npmjs.com/package/nebula-memory-mcp

### 最省事的接入方式（一条命令，不用 clone 仓库）

在你的 MCP 客户端配置（如 Claude Desktop / Cursor 的 `mcp.json`）里粘贴：

```json
{
  "mcpServers": {
    "nebula-memory": {
      "command": "npx",
      "args": ["-y", "nebula-memory-mcp@latest"],
      "env": { "NEBULA_DATA_DIR": "/path/to/your/memory" }
    }
  }
}
```

- Windows 路径用双反斜杠，例如 `"C:\\Users\\你\\.nebula-memory"`。
- **更省事**：直接跑 `npx -y nebula-memory-mcp install`，它会自动检测并写入 Claude Desktop / Cursor / Windsurf / Cline 的配置（写入前备份）。
- Claude Desktop 用户也可下载 `.mcpb` 单文件扩展双击安装（见仓库 Releases）。
- 改完 MCP 配置后**重启客户端**（多数客户端不热加载）。

### 装完怎么用（关键！MCP 不会自动用）

- 直接说「**记住：xxx**」→ 存记忆（工具 `remember`）
- 说「**我之前说过 xxx 吗？**」→ 取记忆（工具 `recall`）
- 如果 AI 说没这工具，提醒它：「你有 nebula-memory 的 MCP 工具，用 remember/recall」
- 工具名可能带 `mcp__nebula-memory__` 前缀，按客户端实际显示的名称调用。

> 零依赖、零 API 费、断网可用；MCP 入口走本地四臂召回，毫秒级响应。

---

## 一句话收尾

- **第一关**：把长期规矩写进 `CLAUDE.md`，放最前面别乱动。
- **第二关**：用 `TODO.md` + `/clear` + `/compact`，别让上下文堆成浆糊。
- **第三关**：把「必须每次都做」的事写进 `settings.json` 的 Hook，别指望 AI 的记性。
- **第四关**：用 `npx nebula-memory-mcp` 挂上记忆库，说「记住 / 我之前说过」来存取。
