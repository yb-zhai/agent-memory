#!/usr/bin/env node
/**
 * check-act-retention.mjs —— ACT / FSRS 衰减的单元回归
 *
 * 钉住：
 *   1. R = exp(-Δt/S)：刚访问为 1，30 天（S=30）≈ e^-1
 *   2. 越久没访问 R 越低；S 越大衰减越慢
 *   3. 没有 lastAccessAt 时回落到 ts
 *   4. importance=1 的置顶记忆永固（R=1）
 *   5. touchNode 命中后更新 lastAccessAt / access，并提高 stability
 *
 * 用法：node scripts/check-act-retention.mjs
 */
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const dyn = require(path.join(ROOT, 'memory', 'dynamics.cjs'))
const { NebulaMemory } = require(path.join(ROOT, 'memory', 'store.cjs'))

const DAY = 86400000
const now = Date.now()
let pass = 0
let fail = 0
const ok = (c, l, d) => {
  if (c) { pass++; console.log(`  ✅ ${l}${d ? ' — ' + d : ''}`) }
  else { fail++; console.log(`  ❌ ${l}${d ? ' — ' + d : ''}`) }
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps
const nodeAt = (days, extra = {}) => ({
  ts: now - days * DAY,
  lastAccessAt: now - days * DAY,
  stability: 30,
  importance: 0.5,
  ...extra,
})

console.log('\n=== 1. FSRS 曲线 ===')
const fresh = dyn.retention(nodeAt(0), now)
const month = dyn.retention(nodeAt(30), now)
const quarter = dyn.retention(nodeAt(90), now)
ok(near(fresh, 1), '刚访问 R=1', String(fresh))
ok(near(month, Math.exp(-1), 1e-6), '30 天 / S=30 → e^-1', month.toFixed(6))
ok(month > quarter && quarter > 0, '越久没访问 R 越低', `${month.toFixed(4)} > ${quarter.toFixed(4)}`)

console.log('\n=== 2. stability 影响衰减速度 ===')
const slow = dyn.retention(nodeAt(90, { stability: 90 }), now)
ok(slow > quarter, 'S 越大，同一时间点 R 越高', `${slow.toFixed(4)} > ${quarter.toFixed(4)}`)

console.log('\n=== 3. lastAccessAt 回落 ===')
const noAccess = { ts: now - 30 * DAY, stability: 30, importance: 0.5 }
ok(near(dyn.retention(noAccess, now), Math.exp(-1), 1e-6), '没有 lastAccessAt 时用 ts 计算', dyn.retention(noAccess, now).toFixed(6))

console.log('\n=== 4. 置顶永固 ===')
const pinned = nodeAt(3650, { importance: 1 })
ok(dyn.retention(pinned, now) === 1, 'importance=1 十年后 R 仍为 1')

console.log('\n=== 5. touchNode 反哺 ===')
const mem = { _queuePersist: () => {} }
const n = nodeAt(30, { stability: 10, access: 0 })
const beforeS = n.stability
const touched = dyn.touchNode(mem, n, { now, act: 0.5, persist: false })
ok(n.lastAccessAt === now, 'lastAccessAt 更新为 now')
ok(n.access === 1, 'access +1', String(n.access))
ok(n.stability > beforeS, 'stability 提高', `${beforeS} → ${n.stability}`)
ok(near(touched.retention, Math.exp(-3), 1e-4), 'touch 前 R 为 e^-3（30/10 天）', touched.retention.toFixed(6))

console.log('\n=== 6. recall() 排序接入 FSRS ===')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-act-recall-'))
const recallMem = new NebulaMemory({ dir, log: () => {} })
try {
  await recallMem.init()
  const old = await recallMem.remember({ text: '缓存 策略 旧记忆 甲', kind: 'fact', importance: 0.5, stability: 1 })
  const fresh = await recallMem.remember({ text: '缓存 策略 新记忆 乙', kind: 'fact', importance: 0.5, stability: 90 })
  const pinned = await recallMem.remember({ text: '缓存 策略 永固记忆 丙', kind: 'fact', importance: 1, stability: 0.05 })
  const oldNode = recallMem.nodes.get(old.id)
  const freshNode = recallMem.nodes.get(fresh.id)
  const pinnedNode = recallMem.nodes.get(pinned.id)
  oldNode.lastAccessAt = now - 90 * DAY
  oldNode.ts = oldNode.lastAccessAt
  freshNode.lastAccessAt = now
  pinnedNode.lastAccessAt = now - 3650 * DAY
  pinnedNode.ts = pinnedNode.lastAccessAt
  const hits = await recallMem.recall('缓存 策略', { limit: 3, minScore: 0, debug: true })
  const byId = new Map(hits.map((h) => [h.id, h]))
  ok(byId.has(fresh.id) && byId.has(old.id), '旧/新记忆都进入召回')
  ok(byId.get(fresh.id).score > byId.get(old.id).score, '高 stability 新记忆排在旧记忆前', `${byId.get(fresh.id).score} > ${byId.get(old.id).score}`)
  ok(byId.get(pinned.id).score > byId.get(old.id).score, 'importance=1 永固记忆不受十年衰减', `${byId.get(pinned.id).score} > ${byId.get(old.id).score}`)
  ok(byId.get(old.id).parts.decay < 0.001, '旧记忆 decay 接近 0', String(byId.get(old.id).parts.decay))
} finally {
  await recallMem.close().catch(() => {})
  fs.rmSync(dir, { recursive: true, force: true })
}

console.log('\n=== 7. 缺 stability 的旧节点 touch 回落 ===')
const legacy = { ts: now - 30 * DAY, lastAccessAt: now - 30 * DAY, importance: 0.5, access: 0 }
const legacyTouch = dyn.touchNode({ opts: { halfLifeDays: 30 }, _queuePersist: () => {} }, legacy, { now, persist: false })
ok(legacyTouch.stability > 30, '旧节点 touch 后 S 从 halfLifeDays 起算', String(legacyTouch.stability))

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`)
process.exit(fail ? 1 : 0)
