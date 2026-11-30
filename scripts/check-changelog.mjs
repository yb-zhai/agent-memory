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
 *   B. 版本节严格递减、无重复
 *   C. 每个版本节都有对应 tag（vX.Y.Z），每个 tag 都有节
 *   D. 1.3.14 起的自动生成节：区间内的非 chore(release) 提交必须都被引用，
 *      且引用的提交必须落在本节区间内
 *   E. 节日期与 tag 提交日期相差 > 1 天时告警（不阻断）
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

// 1.3.13 及更早是「回溯整理」的手写节，本来就不带提交链接，不参与 D 项
const RETROSPECTIVE_MAX = '1.3.13'

const problems = []
const warnings = []
const bad = (msg) => problems.push(msg)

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
  sections.push({ version: m[1], date: dateM ? dateM[1] : null, line: i + 1, hashes: [] })
}
if (sections.length === 0) {
  bad('没有解析到任何 `## [x.y.z]` 版本节。')
}

for (let s = 0; s < sections.length; s++) {
  const start = sections[s].line
  const end = s + 1 < sections.length ? sections[s + 1].line - 1 : lines.length
  for (const ln of lines.slice(start, end)) {
    for (const m of ln.matchAll(/commit\/([0-9a-f]{7,40})/g)) sections[s].hashes.push(m[1].slice(0, 7))
  }
}

// ── B. 顺序与重复 ───────────────────────────────────────────
const cmp = (a, b) => {
  const pa = a.split('.').map(Number); const pb = b.split('.').map(Number)
  return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2]
}
for (let i = 1; i < sections.length; i++) {
  if (cmp(sections[i - 1].version, sections[i].version) <= 0) {
    bad(`版本节顺序/重复有问题：第 ${sections[i].line} 行 ${sections[i].version} 没有小于上一节 ${sections[i - 1].version}。`)
  }
}

// ── C. tag 对齐 ────────────────────────────────────────────
let tags = []
try {
  tags = git('tag', '--sort=v:refname').split('\n').filter(Boolean)
} catch {
  console.log('[changelog] 不在 git 仓库里（或没有 tag），跳过 C/D/E 项')
}
const tagSet = new Set(tags)
for (const sec of sections) {
  if (tags.length && !tagSet.has(`v${sec.version}`)) bad(`版本节 ${sec.version} 没有对应的 tag v${sec.version}。`)
}
for (const t of tags) {
  const v = t.replace(/^v/, '')
  if (!sections.find((s) => s.version === v)) bad(`tag ${t} 在 CHANGELOG 里没有对应版本节。`)
}

// ── D. 区间提交 vs 引用（1.3.14 起）─────────────────────────
for (const sec of sections) {
  if (!tags.length || cmp(sec.version, RETROSPECTIVE_MAX) <= 0) continue
  const tag = `v${sec.version}`
  const idx = tags.indexOf(tag)
  if (idx < 0) continue
  const prev = idx > 0 ? tags[idx - 1] : null
  if (!prev) continue
  let commits = []
  try {
    commits = git('log', '--format=%h\t%s', `${prev}..${tag}`).split('\n').filter(Boolean).map((l) => {
      const [h, ...rest] = l.split('\t')
      return { h, subject: rest.join('\t') }
    })
  } catch {
    continue
  }
  const expected = commits.filter((c) => !/^chore\(release\):/.test(c.subject))
  const listed = new Set(sec.hashes)
  const rangeHashes = new Set(commits.map((c) => c.h))
  const missing = expected.filter((c) => !listed.has(c.h))
  const outside = [...listed].filter((h) => !rangeHashes.has(h))
  if (missing.length) {
    bad(`${sec.version} 漏记 ${missing.length} 条（${prev}..${tag}）：\n` +
      missing.map((c) => `      ${c.h}  ${c.subject}`).join('\n'))
  }
  if (outside.length) {
    bad(`${sec.version} 引用了不在本节区间的提交：${outside.join(', ')}（版本归属或哈希写错）`)
  }
}

// ── E. 日期偏差（只告警）───────────────────────────────────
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
const summary = `[changelog] ${sections.length} 个版本节，${tags.length} 个 tag，${problems.length} 个问题`
console.log(summary)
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
