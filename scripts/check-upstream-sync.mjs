#!/usr/bin/env node
/**
 * check-upstream-sync.mjs — 推送前必查：5 个 yb-zhai 仓库是否与 GitHub 远端同步对齐。
 *
 * 规则（用户硬要求）：每次改代码推送前，必须确认以下 5 个仓库状态已同步对齐：
 *   github.com/yb-zhai/agent-memory
 *   github.com/yb-zhai/awesome-mcp-servers
 *   github.com/yb-zhai/awesome-mcp-servers-1
 *   github.com/yb-zhai/awesome-dsh-plugin
 *   github.com/yb-zhai/nebula-workbuddy
 *
 * 检查基准：**GitHub 远端**为准（用户确认）。
 *   对每个仓库：git fetch 更新远端引用（只动 .git 引用、不改工作区/代码）→
 *   git ls-remote 读远端 HEAD → 与本地 clone 的 HEAD 比对 →
 *   再查本地工作区是否干净、remote 是否指向正确的 yb-zhai 仓库。
 *
 * 本机 clone 路径约定（可用环境变量覆盖）：
 *   agent-memory          → D:\DSHN\agent-memory
 *   其余四个              → D:\DSHN\upstream-repos\<repo>
 * 找不到 clone 时**不假绿**：报"无法检查"并 exit 1，需先 clone 到约定目录。
 *
 * 用法：node scripts/check-upstream-sync.mjs [--strict]
 *   默认与 --strict 都拦截（这是推送前门禁）；退出码 0=全部对齐，1=有未对齐/无法检查。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const HTTPS = 'https://github.com/yb-zhai/'
/** 一个仓库有多处约定位置时，按顺序取第一个存在 .git 的目录（env 覆盖优先）。 */
function pickRepoDir(envValue, candidates) {
  for (const p of [envValue, ...candidates]) {
    if (p && fs.existsSync(path.join(p, '.git'))) return p
  }
  return envValue || candidates[0]
}
const REPOS = [
  { name: 'agent-memory', local: pickRepoDir(process.env.AM_REPO_DIR, ['D:\\DSHN\\agent-memory', 'E:\\DSHN\\build\\DSH-memory-nebula']), branch: 'main' },
  { name: 'awesome-mcp-servers', local: pickRepoDir(process.env.AWESOME_REPO_DIR, ['D:\\DSHN\\upstream-repos\\awesome-mcp-servers']), branch: 'main' },
  { name: 'awesome-mcp-servers-1', local: pickRepoDir(process.env.AWESOME1_REPO_DIR, ['D:\\DSHN\\upstream-repos\\awesome-mcp-servers-1']), branch: 'main' },
  { name: 'awesome-dsh-plugin', local: pickRepoDir(process.env.DSH_PLUGIN_REPO_DIR, ['D:\\DSHN\\upstream-repos\\awesome-dsh-plugin']), branch: 'main' },
  { name: 'nebula-workbuddy', local: pickRepoDir(process.env.WORKBUDDY_REPO_DIR, ['D:\\DSHN\\upstream-repos\\nebula-workbuddy', 'E:\\DSHN\\build\\nebula-workbuddy-mcp']), branch: 'master' },
]

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }).trim()
  } catch (e) {
    return null
  }
}

/** 远端 HEAD：ls-remote 偶发冷启动网络抖动，重试 3 次再判失败（不假绿）。 */
function remoteHead(url, branch) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const out = git(['ls-remote', url, `refs/heads/${branch}`], process.cwd())
    if (out) {
      const m = out.match(/^([0-9a-f]{40})/)
      if (m) return m[1]
    }
  }
  return null
}

let problems = 0
console.log('推送前 5 仓库同步对齐检查（基准：GitHub 远端）\n')
for (const r of REPOS) {
  const hasGit = git(['rev-parse', '--git-dir'], r.local) !== null
  if (!hasGit) {
    console.log(`❌ ${r.name}: 本机无 git clone（${r.local}），请先 clone 到该目录`)
    problems++
    continue
  }
  const lHead = git(['rev-parse', 'HEAD'], r.local)
  const origin = git(['remote', 'get-url', 'origin'], r.local) || ''
  // 先 fetch 更新远端引用（只动 .git 引用，不改工作区/代码），确保 rHead 对象在本地可判定。
  if (git(['fetch', '--quiet', 'origin'], r.local) === null) {
    console.log(`❌ ${r.name}: git fetch 失败（网络/权限），无法确认同步`)
    problems++
    continue
  }
  // 用本地 origin 的地址读远端 HEAD：本机 git 走 SSH 可靠（HTTPS 偶发 443 超时）。
  // 先试 origin，失败再回退 HTTPS，二者都指向 GitHub 同一仓库。
  const originUrl = origin || (HTTPS + r.name + '.git')
  let rHead = remoteHead(originUrl, r.branch)
  if (!rHead && originUrl !== HTTPS + r.name + '.git') {
    rHead = remoteHead(HTTPS + r.name + '.git', r.branch)
  }
  if (!rHead) {
    console.log(`❌ ${r.name}: 无法读取远端 HEAD（git ls-remote 失败，SSH/HTTPS 都超时，检查网络）`)
    problems++
    continue
  }
  const dirty = git(['status', '--short'], r.local)
  const remoteOk = origin.includes(`yb-zhai/${r.name}`)
  const clean = dirty === ''
  const aligned = lHead === rHead
  // 真正"以 GitHub 远端为准"：远端 HEAD 必须是本地 HEAD 的祖先或相等
  // （本地 ahead=已提交未推，正常；远端 HEAD 不在本地历史=落后/分叉，禁止推送）。
  // 用 ls-remote 读到的 rHead 而非可能过期的 origin/<branch>，避免假绿。
  let ancestorOk = aligned
  if (!aligned) {
    try {
      execFileSync('git', ['cat-file', '-e', rHead], { cwd: r.local, stdio: 'ignore' })
      execFileSync('git', ['merge-base', '--is-ancestor', rHead, 'HEAD'], { cwd: r.local, stdio: 'ignore' })
      ancestorOk = true
    } catch { ancestorOk = false }
  }
  const ok = ancestorOk && clean && remoteOk
  console.log(`${ok ? '✅' : '❌'} ${r.name} [${r.branch}]`)
  console.log(`   remote HEAD : ${rHead}`)
  console.log(`   local  HEAD : ${lHead}${aligned ? '' : ancestorOk ? '  (本地领先远端，可推)' : '  (与远端不同步)'}`)
  console.log(`   worktree    : ${clean ? 'clean' : 'DIRTY'} | origin: ${origin}${remoteOk ? '' : '  ← 指向错误仓库'}`)
  if (!ancestorOk) { console.log('   → 本地落后远端/分叉：请先 git fetch && git pull --ff-only'); problems++ }
  if (!clean) { console.log('   → 工作区有未提交改动：先提交或暂存'); problems++ }
  if (!remoteOk) { console.log('   → origin 不指向 yb-zhai 对应仓库'); problems++ }
}
console.log('')
if (problems) {
  console.error(`❌ ${problems} 处未对齐/无法检查 —— 不允许推送，先处理再推。`)
  process.exit(1)
}
console.log('✅ 5 个仓库全部与 GitHub 远端同步对齐，可以推送。')
