#!/usr/bin/env node
/**
 * backfill-claims.mjs —— 一次性回填：给历史记忆补 claim，并按冲突规则裁决
 *
 * 背景：conflict.cjs 是**写入时**抽 claim 的，所以升级前写进去的老记忆没有 claim，
 * 它们之间已有的矛盾不会被自动解决。这个工具扫全库补一遍。
 *
 * 用法：
 *   node scripts/backfill-claims.mjs [数据目录] --dry-run   # 默认就是 dry-run，只报告
 *   node scripts/backfill-claims.mjs [数据目录] --apply     # 真的写回（会做一次压缩）
 *
 * 安全：
 *   - 默认 dry-run，不加 --apply 绝不写盘
 *   - 规则与运行时完全一致（复用 memory/conflict.cjs），不新增判定
 *   - 只补 meta.claim / 标 superseded / 降权，**不删除任何节点**
 *   - importance >= 0.9 的永固节点绝不被 supersede（但可以取代别人）
 *   - 建议在面板服务停止时跑（写回会触发压缩重写 JSONL）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const APPLY = process.argv.includes('--apply')
// 目录优先级：显式参数 > NEBULA_DATA_DIR > DSH 插件库 > MCP 默认库
const candidates = [
  args[0],
  process.env.NEBULA_DATA_DIR,
  path.join(os.homedir(), '.dsh', 'memory-nebula-data'),
  path.join(os.homedir(), '.agent-memory'),
].filter(Boolean)
const dir = path.resolve(candidates.find((p) => fs.existsSync(path.join(p, 'nodes.jsonl'))) || candidates[0])

const conflictMod = await import(pathToFileURL(path.join(ROOT, 'memory', 'conflict.cjs')).href)
const conflict = conflictMod.default || conflictMod
const { NebulaMemory } = await import(pathToFileURL(path.join(ROOT, 'memory', 'index.mjs')).href)

const mem = new NebulaMemory({ dir, options: { conflictResolve: false } })
await mem.init()

// ① 扫描：抽 claim，按 (谓词类, 归一化主体) 分组
const groups = new Map()
let scanned = 0
let withClaim = 0
let already = 0
for (const node of mem.nodes.values()) {
  scanned++
  if (node.deleted) continue
  const existing = node.meta && node.meta.claim
  if (existing) { already++; continue }
  const claim = conflict.parseClaim(String(node.text || ''))
  if (!claim) continue
  withClaim++
  const key = claim.p + '|' + conflict.norm(claim.s)
  if (!groups.has(key)) groups.set(key, [])
  groups.get(key).push({ node, claim })
}

// ② 每组内按时间排序，后来的极性陈述取代先前的
const conflicts = []
const claimWrites = [] // 只补 claim、不改状态的
for (const [, list] of groups) {
  list.sort((a, b) => (a.node.ts || 0) - (b.node.ts || 0))
  let current = null
  for (const item of list) {
    if (!current) { current = item; claimWrites.push(item); continue }
    if (current.claim.pol === item.claim.pol) {
      // 同极性：较新的继续作为 current（不用取代谁）
      current = item
      claimWrites.push(item)
      continue
    }
    // 极性相反：旧的被新的取代（永固节点豁免）
    const pinned = Number(current.node.importance || 0) >= 0.9
    if (!pinned) {
      conflicts.push({ old: current, new: item })
      item._supersedes = current.node.id
    }
    current = item
    claimWrites.push(item)
  }
}

// ③ 报告
const byType = {}
for (const g of groups) {
  const p = g[0][0].split('|')[0]
  byType[p] = (byType[p] || 0) + 1
}
console.log(JSON.stringify({
  dir,
  mode: APPLY ? 'apply' : 'dry-run',
  scanned,
  alreadyHaveClaim: already,
  claimsToBackfill: withClaim,
  groups: groups.size,
  groupsByPredicate: byType,
  conflictsFound: conflicts.length,
  sampleConflicts: conflicts.slice(0, 10).map((c) => ({
    subject: c.old.claim.s,
    old: `${c.old.claim.pol} @${new Date(c.old.node.ts).toISOString().slice(0, 10)} ${String(c.old.node.text).slice(0, 40)}`,
    newer: `${c.new.claim.pol} @${new Date(c.new.node.ts).toISOString().slice(0, 10)} ${String(c.new.node.text).slice(0, 40)}`,
  })),
}, null, 2))

if (!APPLY) {
  console.log('\n（dry-run：没有写入。确认无误后加 --apply 执行）')
  await mem.close()
  process.exit(0)
}

// ④ 写回：先补 claim（含 superseded 标记与降权），再压缩一次
const supersededById = new Map(conflicts.map((c) => [c.old.node.id, c.new.node.id]))
let written = 0
for (const item of claimWrites) {
  const n = item.node
  const patch = { ...(n.meta || {}), claim: item.claim }
  const newId = supersededById.get(n.id)
  if (newId) {
    patch.supersededBy = newId
    patch.supersededAt = Date.now()
    n.importance = Math.max(0.02, Number(n.importance || 0.5) * 0.3)
  }
  n.meta = patch
  mem._appendNode(n)
  written++
}
mem._flushPending()
await mem.compact()
await mem.close()

console.log(`\n已写回 ${written} 条（其中 ${conflicts.length} 条标 superseded 并降权），已压缩。`)
