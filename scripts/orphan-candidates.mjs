#!/usr/bin/env node
/**
 * orphan-candidates.mjs —— 孤立节点补边候选报告（只读，不写记忆）。
 *
 * 对 importance >= 0.05 的孤立节点，用本地词法相似度找 Top-3 候选邻居；
 * 只输出建议边，绝不调用 link()，也不修改 nodes.jsonl / edges.jsonl。
 *
 * 用法：node scripts/orphan-candidates.mjs [--min-importance 0.05] [--top 3]
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tok = require(path.join(ROOT, 'memory', 'tokenize.cjs'))

const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] != null ? Number(argv[i + 1]) : fallback
}
const minImportance = arg('--min-importance', 0.05)
const topN = Math.max(1, Math.min(10, arg('--top', 3)))
const dataDir = process.env.MEMORY_NEBULA_DATA_DIR || path.join(os.homedir(), '.dsh', 'memory-nebula-data')

// 这些词来自 Hindsight 的结构化尾巴或高频壳词，不代表内容相似。
const IGNORE_TOKENS = new Set([
  'when', 'where', 'involving', 'agent', '代理', '用户', '说明', '作为',
  '2024', '2025', '2026', '2027', '年', '月', '日',
  '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '19',
  'e', 'dshn', 'dsh',
])

function contentOf(text) {
  // 去掉 ` | When: ... | Where: ... | Involving: ...` 这类结构化尾巴。
  return String(text || '').split(/\s*\|\s*/)[0].trim()
}

function contentFreq(text) {
  const tf = tok.termFreq(contentOf(text))
  for (const t of [...tf.keys()]) if (IGNORE_TOKENS.has(t)) tf.delete(t)
  return tf
}

const nodes = new Map()
for (const line of fs.readFileSync(path.join(dataDir, 'nodes.jsonl'), 'utf8').split(/\r?\n/)) {
  if (!line.trim()) continue
  let n
  try { n = JSON.parse(line) } catch { continue }
  if (n && n.id && !n.deleted) nodes.set(n.id, n)
}
const degree = new Map()
for (const line of fs.readFileSync(path.join(dataDir, 'edges.jsonl'), 'utf8').split(/\r?\n/)) {
  if (!line.trim()) continue
  let e
  try { e = JSON.parse(line) } catch { continue }
  if (!e || !e.a || !e.b) continue
  degree.set(e.a, (degree.get(e.a) || 0) + 1)
  degree.set(e.b, (degree.get(e.b) || 0) + 1)
}

const all = [...nodes.values()].filter((n) => !n.archived)
const orphans = all.filter((n) => !degree.get(n.id))
const target = orphans.filter((n) => Number(n.importance || 0) >= minImportance)

// 只建一次 token → 节点 id 倒排；词频缓存用于 cosine。
const freqs = new Map()
const inverted = new Map()
const df = new Map()
for (const n of all) {
  const tf = contentFreq(n.text)
  freqs.set(n.id, tf)
  for (const t of tf.keys()) {
    if (!inverted.has(t)) inverted.set(t, [])
    inverted.get(t).push(n.id)
    df.set(t, (df.get(t) || 0) + 1)
  }
}
const total = all.length
const shared = (a, b) => {
  const out = []
  for (const t of a.keys()) if (b.has(t)) out.push(t)
  return out
}

const suggestions = []
for (const n of target) {
  const tf = freqs.get(n.id)
  if (!tf || !tf.size) continue
  const words = [...tf.keys()].sort((a, b) => (df.get(a) || total) - (df.get(b) || total)).slice(0, 12)
  const pool = new Set()
  for (const w of words) for (const id of inverted.get(w) || []) if (id !== n.id) pool.add(id)
  const scored = []
  for (const id of pool) {
    const other = nodes.get(id)
    if (!other) continue
    // 只连到已经在图里的节点；孤立对孤立不会把组件接回主图。
    if (!degree.get(id)) continue
    const otherTf = freqs.get(id)
    const s = tok.cosine(tf, otherTf)
    if (s <= 0) continue
    const common = shared(tf, otherTf).slice(0, 6)
    if (common.length < 2) continue
    scored.push({ to: id, score: Number(s.toFixed(4)), commonTokens: common, kind: other.kind, toOrphan: false })
  }
  scored.sort((a, b) => b.score - a.score || String(a.to).localeCompare(String(b.to)))
  const top = scored.slice(0, topN).filter((x) => x.score >= 0.12)
  if (top.length) suggestions.push({ from: n.id, text: String(n.text || '').slice(0, 100), kind: n.kind, importance: Number(n.importance) || 0, candidates: top })
}
const outDir = path.join(process.env.TEMP, 'nebula-orphan-candidates')
fs.mkdirSync(outDir, { recursive: true })
fs.writeFileSync(path.join(outDir, 'suggestions.json'), JSON.stringify({ dataDir, minImportance, topN, total: all.length, orphan: orphans.length, target: target.length, suggestions }, null, 2), 'utf8')
const lines = []
lines.push('# 孤立节点补边候选（只读）')
lines.push('')
lines.push(`数据目录：${dataDir}`)
lines.push(`孤立节点：${orphans.length} / ${all.length}`)
lines.push(`importance >= ${minImportance} 的候选源：${target.length}`)
lines.push('')
for (const [i, s] of suggestions.slice(0, 80).entries()) {
  lines.push(`## ${i + 1}. ${s.text}`)
  lines.push('')
  lines.push(`from: \`${s.from}\`  importance=${s.importance}  kind=${s.kind}`)
  for (const c of s.candidates) {
    lines.push(`- → \`${c.to}\` score=${c.score} kind=${c.kind}${c.toOrphan ? '（也是孤立节点）' : ''} common=${c.commonTokens.join(', ')}`)
  }
  lines.push('')
}
lines.push('---')
lines.push('只读报告：未写 nodes.jsonl / edges.jsonl，也未调用 link()。')
fs.writeFileSync(path.join(outDir, 'suggestions.md'), lines.join('\n'), 'utf8')
console.log(JSON.stringify({ outDir, total: all.length, orphan: orphans.length, target: target.length, withSuggestions: suggestions.length, edges: suggestions.reduce((s, x) => s + x.candidates.length, 0) }, null, 2))
