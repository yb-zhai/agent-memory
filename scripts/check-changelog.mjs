#!/usr/bin/env node
/**
 * 发版前检查：CHANGELOG.md 的结构与内容是否和 git 里的 tag / 提交对得上。
 *
 * 背景（2026-11-30 逐版核对时发现）：
 *   1. 文件里有 **3 份** `# Changelog` 前言重复——release-it 每次重新生成都会把 header
 *      再插一份，旧的那份留在原处，没人发现，读起来像三个文件拼起来。
 *   2. 1.3.9 / 1.3.10 两节写的内容与 tag 实际包含的不一致：1.3.9 记的「长文本分块」
 *      首个出现在 v1.3.10，1.3.10 记的「查询扩展 / 错别字词表 / 端口冲突」首个出现在 v1.3.11。
 *   3. 2.0.0 节的 Docs 漏了 4 条 docs 提交（前言写着 Docs 类也会列出）。
 *   这些都不报错，只能靠人翻 —— 所以做成检查。
 *
 * 检查项：
 *   A. `# Changelog` 只能出现 1 次
 *   B. 版本节严格递减、无重复、都不为空节
 *   C. 每个版本节都有对应 tag（vX.Y.Z），每个 tag 都有节
 *   D. 引用的提交必须落在本节区间（抓「记到隔壁版本」/哈希写错）
 *   E. 自动生成节（1.3.14 起）：区间内除发版提交外必须全被引用
 *   F. 回溯整理节（1.3.13 及更早）：区间内每个 feat/fix 类提交（按 subject 去重，
 *      同样跳过发版提交）至少被引用一次 —— 手写节不必列 docs/chore，但不能整块漏掉某个功能
 *      E 与 F 共用 RELEASE_RE 这一个排除口径，避免两边判断不一致
 *   G. 同一条 bullet 文本不得出现在两个节里（抓「一行抄进两节」）
 *   H. 节日期与 tag 提交日期相差 > 1 天时告警（不阻断）
 *   I. 最早的 tag 节（没有上一版可比，查不了覆盖）：至少引用一笔属于该 tag 历史的提交，
 *      否则这一节没有任何可核对的锚点
 *
 * 用法：
 *   node scripts/check-changelog.mjs          只提示（默认，不阻断）
 *   node scripts/check-changelog.mjs --strict 有问题即非零退出（阻断发版）
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const STRICT = process.argv.includes('--strict')
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 1.3.13 及更早是手写的「回溯整理」节，不带逐条链接；自 1.3.14 起由 release-it 生成
const RETROSPECTIVE_MAX = '1.3.13'
// 发版提交（`chore(release): 2.6.0`）不是功能，所有「要求被引用」的规则都跳过它。
// E 与 F 共用这一个排除口径，避免两边判断不一致。
// **必须带版本号**才算发版提交：2.0.3 里有一笔 `chore(release): 发版前检查 README 版本表…`，
// 它其实是「加检查脚本」这个真实改动，只是标签写错；只按前缀排除的话，这笔改动会被静默漏掉。
// （另一半原因见 check-commit-prefix.mjs 的同名规则：提交时就先拦一道。）
// 另：1.3.x 时期的版本号是折在功能提交里的（如 4ce8e97 同时是「压缩」功能与 1.3.8→1.3.9 的升版），
// 所以那几段没有独立的 chore(release) 提交 —— 这不影响覆盖检查，F 本来就要求那些功能提交被引用。
const RELEASE_RE = /^chore\(release\)!?:\s*v?\d+\.\d+\.\d+/
// 手写节也要覆盖的功能类提交（docs / chore / test / ci 不强制）
const FEATURE_RE = /^(feat|fix|perf|revert|refactor)(\(|!|:)/

const problems = []
const warnings = []
const bad = (msg) => problems.push(msg)

const cmp = (a, b) => {
  const pa = a.split('.').map(Number); const pb = b.split('.').map(Number)
  return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2]
}

function git(...args) {
  return execFileSync('git', ['-C', REPO_ROOT, ...args], { encoding: 'utf8' }).trim()
}

let text
try {
  text = readFileSync(path.join(REPO_ROOT, 'CHANGELOG.md'), 'utf8')
} catch {
  console.log('[changelog] 找不到 CHANGELOG.md，跳过')
  process.exit(0)
}

const lines = text.split(/\r?\n/)

// ── A. 前言重复 ─────────────────────────────────────────────
const headerLines = []
lines.forEach((ln, i) => { if (/^# Changelog\s*$/.test(ln)) headerLines.push(i + 1) })
if (headerLines.length !== 1) {
  bad(`\`# Changelog\` 出现 ${headerLines.length} 次（第 ${headerLines.join(' / ')} 行），应为 1 次。` +
    ' 多半是 release-it 重新生成时又插了一份 header，旧的那份还在原处。')
}

// ── 解析版本节 ──────────────────────────────────────────────
const sections = []
for (let i = 0; i < lines.length; i++) {
  const m = lines[i].match(/^## \[(\d+\.\d+\.\d+)\]/)
  if (!m) continue
  const dateM = lines[i].match(/\((\d{4}-\d{2}-\d{2})\)/) || lines[i].match(/- (\d{4}-\d{2}-\d{2})/)
  sections.push({ version: m[1], date: dateM ? dateM[1] : null, line: i + 1, hashes: [], body: [], bullets: [] })
}
if (sections.length === 0) bad('没有解析到任何 `## [x.y.z]` 版本节。')

for (let s = 0; s < sections.length; s++) {
  const start = sections[s].line
  const end = s + 1 < sections.length ? sections[s + 1].line - 1 : lines.length
  for (const ln of lines.slice(start, end)) {
    sections[s].body.push(ln)
    for (const m of ln.matchAll(/commit\/([0-9a-f]{7,40})/g)) sections[s].hashes.push(m[1].slice(0, 7))
    if (/^\s*[-*]\s+/.test(ln)) sections[s].bullets.push(ln)
  }
}

// ── B. 顺序、重复、空节 ─────────────────────────────────────
for (let i = 1; i < sections.length; i++) {
  if (cmp(sections[i - 1].version, sections[i].version) <= 0) {
    bad(`版本节顺序/重复有问题：第 ${sections[i].line} 行 ${sections[i].version} 没有小于上一节 ${sections[i - 1].version}。`)
  }
}
for (const sec of sections) {
  const hasContent = sec.body.some((l) => l.trim() && !/^#{1,6}\s/.test(l))
  if (!hasContent) bad(`${sec.version}（第 ${sec.line} 行）是空节：只有标题，没有条目或说明。`)
}

// ── C. tag 对齐 ────────────────────────────────────────────
let tags = []
try {
  tags = git('tag', '--sort=v:refname').split('\n').filter(Boolean)
} catch {
  console.log('[changelog] 不在 git 仓库里（或没有 tag），跳过 C~H 项')
}
const tagSet = new Set(tags)
for (const sec of sections) {
  if (tags.length && !tagSet.has(`v${sec.version}`)) bad(`版本节 ${sec.version} 没有对应的 tag v${sec.version}。`)
}
for (const t of tags) {
  const v = t.replace(/^v/, '')
  if (!sections.find((s) => s.version === v)) bad(`tag ${t} 在 CHANGELOG 里没有对应版本节。`)
}

// ── D/E/F. 区间提交 vs 引用 ────────────────────────────────
for (const sec of sections) {
  if (!tags.length) continue
  const tag = `v${sec.version}`
  const idx = tags.indexOf(tag)
  if (idx < 0) continue
  const prev = idx > 0 ? tags[idx - 1] : null
  const listed = new Set(sec.hashes)

  if (!prev) {
    // I. 最早的 tag 没有上一版可比，查不了覆盖；但要求它至少有一笔锚点，
    //    且锚点确实属于该 tag 的历史 —— 否则这一节没有任何可核对的依据。
    //    （本项目 v1.3.8 是根提交，「首个公开版本」引它即代表整个初版。）
    //
    // ⚠️ 这条 merge-base 只用于「最早那个 tag」，不要套到中间节上：
    //    ancestry 判定对**所有更晚的 tag** 都成立，用它判中间节会放行跨版本引用 ——
    //    实测 4ce8e97（1.3.9 的功能提交）对 v1.3.10 / v1.3.13 / v2.6.0 全是「是祖先」，
    //    但它不在 v1.3.9..v1.3.10 区间里。中间节用 D 的区间归属判定，那一版更严
    //    （是 tag 的祖先 **且** 不是上一个 tag 的祖先）。
    if (listed.size === 0) {
      bad(`${sec.version} 是最早的 tag，却没有任何提交引用：这一节没有可核对的锚点，` +
        `至少引用一笔属于 ${tag} 历史的提交。`)
    }
    for (const h of listed) {
      let inHistory = false
      // 附注 tag 先解引用到提交再比（仓库约定：见 CONTRIBUTING「校验 tag 指向」）
      try { git('merge-base', '--is-ancestor', h, `${tag}^{commit}`); inHistory = true } catch { inHistory = false }
      if (!inHistory) bad(`${sec.version} 引用的 ${h} 不在 ${tag} 的历史里（哈希抄错，或来自别的仓库）。`)
    }
    continue
  }

  let commits = []
  try {
    commits = git('log', '--format=%h\t%s', `${prev}..${tag}`).split('\n').filter(Boolean).map((l) => {
      const [h, ...rest] = l.split('\t')
      return { h, subject: rest.join('\t') }
    })
  } catch {
    continue
  }
  const rangeHashes = new Set(commits.map((c) => c.h))
  // 发版提交不参与覆盖要求（E / F 共用这一个口径）
  const relevant = commits.filter((c) => !RELEASE_RE.test(c.subject))

  // D. 引用必须在本区间
  const outside = [...listed].filter((h) => !rangeHashes.has(h))
  if (outside.length) {
    bad(`${sec.version} 引用了不在本节区间（${prev}..${tag}）的提交：${outside.join(', ')}` +
      '（版本归属写错，或哈希抄错）')
  }

  if (cmp(sec.version, RETROSPECTIVE_MAX) <= 0) {
    // F. 手写节：每个 feat/fix 类提交（按 subject 去重）至少被引用一次。
    // 去重键去掉 subject 末尾的括号说明 —— 历史上一条功能会按文件拆成多笔提交，
    // 例如「namespace multi-bank support (server.json) / (mcp-server.mjs)」是同一件事。
    const groupKey = (subject) => subject.replace(/\s*\([^)]*\)\s*$/, '').trim()
    const groups = new Map()
    for (const c of relevant) {
      if (!FEATURE_RE.test(c.subject)) continue
      const k = groupKey(c.subject)
      if (!groups.has(k)) groups.set(k, [])
      groups.get(k).push(c)
    }
    const uncovered = [...groups].filter(([, cs]) => !cs.some((c) => listed.has(c.h)))
    if (uncovered.length) {
      bad(`${sec.version}（手写回溯节）有 ${uncovered.length} 个功能提交没被本节引用（${prev}..${tag}），` +
        '可能是漏记，也可能记到了别的版本：\n' +
        uncovered.map(([, cs]) => `      ${cs[0].h}  ${cs[0].subject}`).join('\n'))
    }
  } else {
    // E. 自动生成节：区间内除发版提交外都要被列出
    const missing = relevant.filter((c) => !listed.has(c.h))
    if (missing.length) {
      bad(`${sec.version} 漏记 ${missing.length} 条（${prev}..${tag}）：\n` +
        missing.map((c) => `      ${c.h}  ${c.subject}`).join('\n'))
    }
  }
}

// ── G. 条目跨节重复 ────────────────────────────────────────
const normalize = (ln) => ln
  .replace(/\[[^\]]*\]\([^)]*\)/g, '') // 去 markdown 链接
  .replace(/[*`_]/g, '')
  .replace(/[\s，。、；：,.;:!?！？（）()「」《》—\-/]/g, '')
  .toLowerCase()
const seenBullet = new Map()
for (const sec of sections) {
  for (const ln of sec.bullets) {
    const key = normalize(ln)
    if (!key) continue
    if (seenBullet.has(key) && seenBullet.get(key) !== sec.version) {
      bad(`同一条条目出现在两个版本节：${seenBullet.get(key)} 与 ${sec.version} ——「${ln.trim().slice(0, 60)}」` +
        '（多半是把内容抄到了隔壁版本）')
    } else {
      seenBullet.set(key, sec.version)
    }
  }
}

// ── H. 日期偏差（只告警）───────────────────────────────────
if (tags.length) {
  for (const sec of sections) {
    if (!sec.date) continue
    const tag = `v${sec.version}`
    if (!tagSet.has(tag)) continue
    let tagDate = ''
    try { tagDate = git('log', '-1', '--format=%ad', '--date=short', tag) } catch { continue }
    if (!tagDate) continue
    const diffDays = Math.abs((Date.parse(sec.date) - Date.parse(tagDate)) / 86400000)
    if (diffDays > 1) warnings.push(`${sec.version}：节写 ${sec.date}，tag 提交日 ${tagDate}（差 ${diffDays} 天）`)
  }
}

// ── 输出 ───────────────────────────────────────────────────
console.log(`[changelog] ${sections.length} 个版本节，${tags.length} 个 tag，${problems.length} 个问题`)
if (warnings.length) {
  console.log('\n告警（不阻断）：')
  for (const w of warnings) console.log('  - ' + w)
}
if (!problems.length) {
  console.log('[changelog] 结构与版本归属检查通过')
  process.exit(0)
}
console.log('\n问题：')
for (const p of problems) console.log('  - ' + p)
if (STRICT) {
  console.error('[changelog] --strict 模式下阻断。')
  process.exit(1)
}
console.log('[changelog] 仅提示，不阻断。')
