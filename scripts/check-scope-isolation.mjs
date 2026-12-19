#!/usr/bin/env node
/**
 * check-scope-isolation.mjs — scope/agentId 隔离回归。
 *
 * 钉住审查发现的跨 scope 泄漏面：
 *   1. recall / recallFragments：private 只对同 agentId 可见
 *   2. 去重：不跨 scope 合并（shared≠private，private 不同 agent 不合并）
 *   3. L3 画像摘要：private 事实/画像不汇入 shared 摘要
 *   4. 冲突裁决：private 陈述不能取代 shared 陈述（反之亦然）
 *   5. consolidate：跨 scope 的 episode 不聚簇；fact 继承 scope/agentId
 *   6. merge-memory：文本去重 key 按可见性分桶，导入保留 scope/agentId
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { NebulaMemory } = require(path.join(ROOT, 'memory', 'store.cjs'))
const dynamics = require(path.join(ROOT, 'memory', 'dynamics.cjs'))
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p))
let pass = 0, fail = 0
const ok = (c, l, d = '') => { c ? pass++ : fail++; console.log(`  ${c ? '✅' : '❌'} ${l}${d ? '  → ' + d : ''}`) }

async function main() {
  const d = tmp('scope-')
  const m = new NebulaMemory({ dir: d, log: () => {} })
  await m.init()

  // 1) 召回可见性
  const privA = await m.remember({ text: '私密偏好：我的门禁密码是 ALPHA-7788 仅 A 可见', kind: 'fact', scope: 'private', agentId: 'agentA' })
  const shared = await m.remember({ text: '共享事实：项目代号是 NEBULA 公开', kind: 'fact' })
  const hitA = await m.recall('门禁密码 ALPHA-7788', { agentId: 'agentA' })
  const hitB = await m.recall('门禁密码 ALPHA-7788', { agentId: 'agentB' })
  const hitNone = await m.recall('门禁密码 ALPHA-7788')
  ok(hitA && hitA.some((h) => h.id === privA.id), 'private 对同 agentId 可见')
  ok(!(hitB || []).some((h) => h.id === privA.id), 'private 对其它 agentId 不可见')
  ok(!(hitNone || []).some((h) => h.id === privA.id), 'private 对匿名召回不可见')
  const hitShared = await m.recall('项目代号 NEBULA', {})
  ok((hitShared || []).some((h) => h.id === shared.id), 'shared 对所有人可见')
  const fragB = await m.recallFragments('门禁密码 ALPHA-7788', { agentId: 'agentB', topK: 8 })
  ok(!(fragB.fragments || []).some((f) => String(f.text || '').includes('ALPHA-7788')), 'recallFragments 不泄漏 private 正文')

  // 2) 去重不跨 scope
  const text = '跨作用域去重测试：同一句文本不得跨可见性合并'
  const s1 = await m.remember({ text, kind: 'fact' })
  const p1 = await m.remember({ text, kind: 'fact', scope: 'private', agentId: 'agentA' })
  const p2 = await m.remember({ text, kind: 'fact', scope: 'private', agentId: 'agentB' })
  ok(!s1.deduped && !p1.deduped && !p2.deduped && new Set([s1.id, p1.id, p2.id]).size === 3,
    'shared 与 private / 不同 agentId 的 private 不互相去重')
  const p1again = await m.remember({ text, kind: 'fact', scope: 'private', agentId: 'agentA' })
  ok(p1again.deduped === true && p1again.id === p1.id, '同 agentId 的 private 之间仍正常去重')

  // 3) 摘要不得汇入 private
  await m.remember({ text: '名字是张三丰的私密画像', kind: 'profile', scope: 'private', agentId: 'agentA', importance: 0.98 })
  await m.remember({ text: '名字是李公开的共享画像', kind: 'profile', importance: 0.9 })
  const built = dynamics.collectSummary(m)
  const summaryText = built ? built.text : ''
  ok(!summaryText.includes('张三丰'), 'shared 摘要不包含 private 画像内容', summaryText.slice(0, 40))
  ok(summaryText.includes('李公开'), 'shared 摘要仍包含 shared 画像内容')
  dynamics.refreshSummary(m, { now: Date.now() })
  const summaryNode = [...m.nodes.values()].find((n) => n.kind === dynamics.SUMMARY_KIND && n.meta && n.meta['l3-profile'])
  ok(!summaryNode || !String(summaryNode.text).includes('张三丰'), '落盘的摘要节点不含 private 内容')

  // 4) 冲突裁决不跨 scope
  const base = await m.remember({ text: '我喜欢 TypeScript', kind: 'fact', importance: 0.6 })
  await m.remember({ text: '我讨厌 TypeScript', kind: 'fact', scope: 'private', agentId: 'agentA' })
  const baseNode = m.nodes.get(base.id)
  ok(!(baseNode.meta && baseNode.meta.supersededBy), 'private 陈述不能把 shared 旧陈述标为已取代')
  // 反向：shared 新陈述不能取代 private 旧陈述
  await m.remember({ text: '我喜欢 Rust', kind: 'fact', scope: 'private', agentId: 'agentA', importance: 0.6 })
  const privRust = [...m.nodes.values()].find((n) => n.text === '我喜欢 Rust' && n.scope === 'private')
  await m.remember({ text: '我讨厌 Rust', kind: 'fact' })
  ok(!(privRust.meta && privRust.meta.supersededBy), 'shared 陈述不能把 private 旧陈述标为已取代')

  // 5) consolidate 不跨 scope 聚簇
  const c = tmp('scope-cons-')
  const mc = new NebulaMemory({ dir: c, log: () => {}, options: { consolidateThreshold: 0.5, consolidateMinCluster: 2 } })
  await mc.init()
  const epText = '昨天下午三点在上海总部会议室讨论了产品发布计划与市场推广方案'
  const eA = await mc.remember({ text: epText, kind: 'episode', scope: 'private', agentId: 'agentA', importance: 0.5 })
  const eS = await mc.remember({ text: epText + '，补充了渠道细节', kind: 'episode', importance: 0.5 })
  await mc.consolidate()
  const facts = [...mc.nodes.values()].filter((n) => n.kind === 'fact' && n.source === 'consolidate')
  const crossFact = facts.find((f) => {
    const from = Array.isArray(f.meta && f.meta.from) ? f.meta.from : []
    return from.includes(eA.id) && from.includes(eS.id)
  })
  ok(!crossFact, '共享与 private 的 episode 不会被聚成同一条 fact')
  for (const f of facts) {
    const from = Array.isArray(f.meta && f.meta.from) ? f.meta.from : []
    if (from.includes(eA.id)) ok(f.scope === 'private' && f.agentId === 'agentA', '由 private 聚出的 fact 继承 scope/agentId')
  }
  await mc.close()
  fs.rmSync(c, { recursive: true, force: true })

  await m.close()
  fs.rmSync(d, { recursive: true, force: true })

  // 6) merge-memory 文本去重 key 按可见性分桶
  {
    const mod = await import(pathToFileURL(path.join(ROOT, 'scripts', 'merge-memory.mjs')).href)
    const shared = { text: 'Same Text', scope: 'shared' }
    const pa = { text: 'Same Text', scope: 'private', agentId: 'agentA' }
    const pb = { text: 'Same Text', scope: 'private', agentId: 'agentB' }
    const keys = new Set([mod.textDedupeKey(shared), mod.textDedupeKey(pa), mod.textDedupeKey(pb)])
    ok(keys.size === 3, 'merge-memory 文本去重 key 按可见性分桶')
    ok(shared.text && mod.normalizeTextKey(shared.text) === mod.textDedupeKey(shared), 'shared 的 key 与老格式一致（不破坏兼容）')
  }

  console.log(`\nscope 隔离验证：${pass} 通过 / ${fail} 失败`)
  process.exitCode = fail ? 1 : 0
}

main().catch((e) => { console.error('失败:', e); process.exitCode = 1 })
