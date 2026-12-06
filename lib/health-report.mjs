/**
 * health-report.mjs —— 本地记忆健康报告（纯统计，零 LLM、零网络）。
 *
 * 只读：不改节点、不 touch、不写 trace。
 * 数据全部来自 NebulaMemory 内存索引；没有数据时返回零值而不是报错。
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const dyn = require('../memory/dynamics.cjs')

const DAY = 86400000
const KIND_LABEL = { episode: '对话', fact: '事实', profile: '画像', note: '记住', event: '事件', summary: '摘要' }

function normText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[，。！？、；：,.!?;:]+$/g, '')
    .trim()
}

function ratio(n, d) {
  return d > 0 ? Number((n / d).toFixed(4)) : 0
}

function short(text, n = 80) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length > n ? s.slice(0, n) + '…' : s
}

/** 真正被访问过：有 access 计数，或 lastAccessAt 晚于创建时间。 */
function wasAccessed(n) {
  const ts = Number(n.ts) || 0
  const last = Number(n.lastAccessAt) || 0
  return Number(n.access) > 0 || last > ts
}

function retentionBucket(r) {
  if (r < 0.05) return '<0.05'
  if (r < 0.15) return '0.05-0.15'
  if (r < 0.5) return '0.15-0.5'
  return '>=0.5'
}

/**
 * @param {any} mem NebulaMemory 实例
 * @param {{now?:number, topN?:number}} [opts]
 */
export function buildHealthReport(mem, opts = {}) {
  const now = Number.isFinite(opts.now) ? opts.now : Date.now()
  const topN = Math.max(3, Math.min(50, Number(opts.topN) || 10))
  const nodes = mem && mem.nodes instanceof Map ? [...mem.nodes.values()] : []
  const edges = mem && mem.edgeMap instanceof Map ? [...mem.edgeMap.values()] : []
  // 旧节点没有 stability 时，报告必须和 recall() 使用同一个回落值；
  // 否则报告会用 1 天衰减，低估实际可提取度。
  const fallbackStability = Math.max(0.5, Number(mem && mem.opts && mem.opts.halfLifeDays) || 30)
  const active = nodes.filter((n) => !n.deleted)
  const archived = active.filter((n) => n.archived)
  const dormant = active.filter((n) => n.dormant)
  const pinned = active.filter((n) => Number(n.importance) >= 1)
  const superseded = active.filter((n) => n.meta && n.meta.supersededBy)

  const byKind = {}
  const byLayer = {}
  const buckets = { '<0.05': 0, '0.05-0.15': 0, '0.15-0.5': 0, '>=0.5': 0 }
  const degree = new Map()
  let access7d = 0
  let access30d = 0
  let neverAccessed = 0
  let retentionSum = 0
  const topAccessed = []

  for (const n of active) {
    byKind[n.kind || 'unknown'] = (byKind[n.kind || 'unknown'] || 0) + 1
    byLayer[n.layer || 'unknown'] = (byLayer[n.layer || 'unknown'] || 0) + 1
    const r = dyn.retention(n, now, fallbackStability)
    retentionSum += r
    buckets[retentionBucket(r)] += 1
    const last = Number(n.lastAccessAt || n.ts || 0)
    const access = Number(n.access) || 0
    if (!n.archived) {
      if (wasAccessed(n)) {
        if (last >= now - 7 * DAY) access7d++
        if (last >= now - 30 * DAY) access30d++
      } else {
        neverAccessed++
      }
      topAccessed.push({
        id: n.id,
        text: short(n.text, 100),
        kind: n.kind || 'unknown',
        access,
        lastAccessAt: last || null,
        retention: Number(r.toFixed(4)),
      })
    }
  }

  for (const e of edges) {
    if (e.a != null) degree.set(e.a, (degree.get(e.a) || 0) + 1)
    if (e.b != null) degree.set(e.b, (degree.get(e.b) || 0) + 1)
  }
  const activeNodes = active.filter((n) => !n.archived)
  const orphanNodes = activeNodes.filter((n) => !degree.get(n.id))
  const cold30d = activeNodes.filter((n) => {
    const last = Number(n.lastAccessAt || n.ts || 0)
    return last < now - 30 * DAY
  })

  const groups = new Map()
  for (const n of activeNodes) {
    const key = normText(n.text)
    if (!key) continue
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(n.id)
  }
  const duplicateGroups = [...groups.values()].filter((ids) => ids.length > 1)

  topAccessed.sort((a, b) => b.access - a.access || (b.lastAccessAt || 0) - (a.lastAccessAt || 0))
  const total = active.length
  const totalEdges = edges.length
  const avgRetention = total ? Number((retentionSum / total).toFixed(4)) : 0

  const warnings = []
  if (total === 0) warnings.push('记忆库为空：先写入几条记忆，报告才有意义。')
  else {
    if (orphanNodes.length / total > 0.1) warnings.push(`孤立节点 ${orphanNodes.length} 个（${Math.round((orphanNodes.length / total) * 100)}%）：图扩散很难把它们带出来。`)
    if (cold30d.length / total > 0.5) warnings.push(`30 天未访问节点 ${cold30d.length} 个（${Math.round((cold30d.length / total) * 100)}%）：ACT 会持续降权，建议检查是否还有用。`)
    if (duplicateGroups.length > 0) warnings.push(`发现 ${duplicateGroups.length} 组完全重复文本：可考虑合并，避免召回重复片段。`)
    if (archived.length / total > 0.3) warnings.push(`归档节点 ${archived.length} 个（${Math.round((archived.length / total) * 100)}%）：可检查是否有误归档。`)
    if (totalEdges === 0 && total > 1) warnings.push('没有图边：当前只能靠词法/激活臂召回，联想能力为 0。')
  }

  return {
    ok: true,
    source: 'local',
    generatedAt: now,
    totals: {
      nodes: total,
      edges: totalEdges,
      archived: archived.length,
      dormant: dormant.length,
      pinned: pinned.length,
      superseded: superseded.length,
      recallTotal: Number(mem && mem._recallTotal) || 0,
      traceLines: Number(mem && mem._traceLines) || 0,
    },
    byKind,
    byLayer,
    retention: {
      avg: avgRetention,
      buckets: Object.entries(buckets).map(([key, count]) => ({ key, count, ratio: ratio(count, total) })),
    },
    activity: {
      last7d: access7d,
      last30d: access30d,
      cold30d: cold30d.length,
      neverAccessed,
      topAccessed: topAccessed.slice(0, topN),
    },
    graph: {
      edges: totalEdges,
      orphanNodes: orphanNodes.length,
      orphanRatio: ratio(orphanNodes.length, total),
    },
    duplicates: {
      groups: duplicateGroups.length,
      nodes: duplicateGroups.reduce((sum, ids) => sum + ids.length, 0),
      examples: duplicateGroups.slice(0, 5).map((ids) => ({ count: ids.length, ids: ids.slice(0, 5) })),
    },
    warnings,
  }
}

export { KIND_LABEL }
