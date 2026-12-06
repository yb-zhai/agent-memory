#!/usr/bin/env node
/**
 * check-health-report.mjs —— 健康报告的纯统计回归。
 *
 * 钉住：
 *   1. totals / byKind / archived / pinned 计数
 *   2. ACT retention 分桶（用固定 now，不依赖真实时间）
 *   3. 7 天/30 天活跃、从未访问、topAccessed
 *   4. 孤立节点、重复文本组
 *   5. 只读：不修改节点
 *
 * 用法：node scripts/check-health-report.mjs
 */
import { buildHealthReport } from '../lib/health-report.mjs'

const DAY = 86400000
const now = Date.parse('2026-12-04T12:00:00+08:00')
const old = now - 90 * DAY
const recent = now - 1 * DAY

const n = (id, text, extra = {}) => ({
  id, text, kind: 'fact', ts: old, lastAccessAt: old, stability: 30, importance: 0.5, access: 0,
  ...extra,
})

const nodes = new Map([
  ['a', n('a', '部署用 pnpm', { lastAccessAt: recent, access: 3, importance: 1 })],
  ['b', n('b', '部署用 pnpm', { lastAccessAt: recent, access: 1 })],
  ['c', n('c', '孤立节点', { access: 0 })],
  ['d', n('d', '已归档', { archived: true, importance: 0.01 })],
  ['e', n('e', '最近事实', { lastAccessAt: recent, access: 2, kind: 'note' })],
])
const edgeMap = new Map([['e1', { a: 'a', b: 'b', w: 0.9 }]])
const mem = { nodes, edgeMap, _recallTotal: 12, _traceLines: 4 }

let pass = 0
let fail = 0
const ok = (c, l, d) => {
  if (c) { pass++; console.log(`  ✅ ${l}${d ? ' — ' + d : ''}`) }
  else { fail++; console.log(`  ❌ ${l}${d ? ' — ' + d : ''}`) }
}

console.log('\n=== 1. 总量与分类 ===')
const r = buildHealthReport(mem, { now, topN: 3 })
ok(r.totals.nodes === 5, '节点总数 5', String(r.totals.nodes))
ok(r.totals.edges === 1, '边总数 1', String(r.totals.edges))
ok(r.totals.archived === 1, '归档 1', String(r.totals.archived))
ok(r.totals.pinned === 1, '置顶 1', String(r.totals.pinned))
ok(r.byKind.fact === 4 && r.byKind.note === 1, '按 kind 分类', JSON.stringify(r.byKind))

console.log('\n=== 2. ACT 分桶 ===')
const total = r.retention.buckets.reduce((s, b) => s + b.count, 0)
ok(total === 5, '分桶总数 = 5', String(total))
ok(r.retention.buckets.some((b) => b.key === '<0.05' && b.count >= 2), '90 天旧节点落在 <0.05')
ok(r.retention.buckets.some((b) => b.key === '>=0.5' && b.count >= 2), '近期节点落在 >=0.5')

console.log('\n=== 3. 活跃度 ===')
ok(r.activity.last7d === 3, '最近 7 天访问 3', String(r.activity.last7d))
ok(r.activity.neverAccessed === 1, '从未访问 1', String(r.activity.neverAccessed))
ok(r.activity.topAccessed[0].id === 'a' && r.activity.topAccessed[0].access === 3, 'topAccessed 按 access 排序')

console.log('\n=== 4. 图与重复 ===')
ok(r.graph.orphanNodes === 2, '孤立节点 2（c/e）', String(r.graph.orphanNodes))
ok(r.duplicates.groups === 1 && r.duplicates.nodes === 2, '重复文本 1 组 2 条', JSON.stringify(r.duplicates))
ok(r.warnings.length > 0, '产生健康提示', String(r.warnings.length))

console.log('\n=== 5. 只读 ===')
ok(nodes.get('a').access === 3 && nodes.get('a').lastAccessAt === recent, '报告未修改节点')
ok(r.totals.recallTotal === 12, 'recallTotal 透传', String(r.totals.recallTotal))

console.log('\n=== 6. lastAccessAt 口径 ===')
const legacy = n('f', '旧数据只有 lastAccessAt', { lastAccessAt: recent, access: 0 })
const r2 = buildHealthReport({ nodes: new Map([['f', legacy]]), edgeMap: new Map() }, { now })
ok(r2.activity.neverAccessed === 0, 'lastAccessAt 晚于 ts 时不算从未访问', String(r2.activity.neverAccessed))
ok(r2.activity.last7d === 1, '计入最近 7 天访问', String(r2.activity.last7d))
const untouched = n('g', '只有创建时间', { lastAccessAt: old, access: 0 })
const r3 = buildHealthReport({ nodes: new Map([['g', untouched]]), edgeMap: new Map() }, { now })
ok(r3.activity.neverAccessed === 1, 'lastAccessAt 等于 ts 算从未访问', String(r3.activity.neverAccessed))

console.log('\n=== 7. 缺 stability 的旧节点 ===')
const legacyNoS = { id: 'h', text: '旧节点', kind: 'fact', ts: now - 30 * DAY, lastAccessAt: now - 30 * DAY, importance: 0.5, access: 0 }
const r4 = buildHealthReport({ nodes: new Map([['h', legacyNoS]]), edgeMap: new Map(), opts: { halfLifeDays: 30 } }, { now })
ok(Math.abs(r4.retention.avg - Math.exp(-1)) < 1e-3, '报告用 halfLifeDays 回落，不是 1 天', String(r4.retention.avg))

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`)
process.exit(fail ? 1 : 0)
