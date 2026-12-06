# Prompt Cache A/B bench

这个目录只做一件事：用**同一段静态前缀**，量出「记忆召回放哪里」对 `cached_tokens` 的影响。

它不是记忆库吞吐测试，也不读写 `nodes.jsonl`；只测宿主/服务商的 Prompt Cache 行为。

## 实测结论（2026-12-06，DeepSeek `deepseek-chat`）

约 5,052 token 静态前缀 + 13 token 合成记忆块，`max_tokens=1`，第一次请求预热：

| 场景 | prompt_tokens | cached_tokens | cache_miss | 缓存率 |
|---|---:|---:|---:|---:|
| 冷缓存（首次） | 5,052 | 0 | 5,052 | 0% |
| 无动态记忆（off） | 5,052 | 4,864 | 188 | 96.3% |
| 记忆追加到末尾（on，推荐） | 5,065 | 4,864 | 201 | 96.0% |
| 记忆插到静态前缀之前（on，错误） | 5,065 | 0 | 5,065 | 0% |

结论不是「记忆库让缓存变成 96%」，而是：

- 动态记忆**追加在末尾**，原前缀的 4,864 个 cached token 仍然命中；
- 动态记忆**插到静态前缀之前**，整段前缀失效，cached token 归零；
- 所以记忆库的正确拼法是「静态前缀不动，动态召回后置」，并控制召回预算。

## 前置条件

- Node.js >= 18（需要内置 `fetch`）；
- 一个支持 Prompt Cache 的 DeepSeek API key；
- 不需要安装本项目依赖。

## 复现

### PowerShell

```powershell
$env:DEEPSEEK_API_KEY = "sk-..."   # 只放当前进程，不要写进文件
node bench/cache-ab.mjs
```

或者：

```powershell
npm run bench:cache
```

### bash / zsh

```bash
export DEEPSEEK_API_KEY=sk-...
node bench/cache-ab.mjs
```

### 强制冷缓存

服务商会缓存同一前缀一段时间；想每次都从 0 开始，加 `--fresh`（会在前缀里加一个随机运行标识，token 数会略有变化）：

```bash
node bench/cache-ab.mjs --fresh
```

### 机器可读输出

```bash
node bench/cache-ab.mjs --json
```

### 离线模式（CI 用，不调用 API）

CI 只跑离线 fixture，不需要 key，也不会发任何网络请求：

```bash
npm run bench:cache -- --offline
```

它校验三条规则：

- `off` 有缓存命中；
- `on-append` 不丢失前缀缓存；
- `on-prefix-before-static` 缓存归零。

对应 workflow：`.github/workflows/bench-cache.yml`。

可选参数：

```text
--model <name>        默认 deepseek-chat
--base-url <url>      默认 https://api.deepseek.com
--prefix-lines <n>    静态前缀行数，默认 180
--fresh               加随机 nonce，强制冷缓存
--json                JSON 输出
--wait-ms <n>         请求间隔，默认 1200
```

## 输出怎么看

每次请求打印：

```text
off                    prompt= 5052 cached= 4864 miss= 188 hit= 96.3% 216ms
```

重点看 `cached_tokens`：

- 冷缓存应该是 `0`；
- 第二次相同前缀应该明显 >0；
- `on-append` 的 `cached_tokens` 应该与 `off` 基本相同；
- `on-prefix-before-static` 应该掉到 `0` 或接近 `0`。

不同服务商字段名不同：DeepSeek 用 `prompt_cache_hit_tokens` / `prompt_tokens_details.cached_tokens`，脚本两者都兼容。

## 排障

| 现象 | 原因 |
|---|---|
| 所有请求 `cached_tokens=0` | 服务商不支持/未开启缓存，或前缀太短没到缓存块 |
| 第二次也没有命中 | 两次请求的前缀字符不完全一致（空白、换行、动态 nonce） |
| `401` | key 无效或没有放对环境变量 |
| `429` | 请求过快；加大 `--wait-ms` |
| 数字和上表不同 | 服务商缓存块大小、模型、前缀 token 数不同；看趋势，不要死认绝对值 |

## 安全

- 脚本只从 `DEEPSEEK_API_KEY` 读取 key，不打印、不写文件；
- 不访问本仓库的记忆库；
- 不要把 key 提交到 git，也不要把带 key 的命令贴进 issue。
