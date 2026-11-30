#!/usr/bin/env node
/**
 * check-sleep-cycle.mjs —— 睡眠整理（Sleep Cycle）的回归
 *
 * 钉住：
 *   1. 干跑只统计、不落盘
 *   2. 寒暄垃圾被归档（archived=true，**节点不删除**）
 *   3. 护栏生效：importance>=0.9 / profile / Hindsight 同步过的 / 近期寒暄 都不动
 *   4. 断边只裁「低权重 + 从未触发 + 长期未动」，触发过的边保留
 *   5. 归档能持久化（重开走薄索引仍在）；再跑一次是幂等的（0 改动）
 *   6. close() 的自动调度在阈值内会触发
 *
 * 用法：node scripts/check-sleep-cycle.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { NebulaMemory } = await import(pathToFileURL(path.join(ROOT, 'memory', 'index.mjs')).href)

let pass = 0
let fail = 0
const ok = (c, l, d) => {
  if (c) { pass++; console.log(`  ✅ ${l}${d ? ' — ' + d : ''}`) }
  else { fail++; console.log(`  ❌ ${l}${d ? ' — ' + d : ''}`) }
}
const DAY = 86400000
const now = Date.now()
const OLD = now - 40 * DAY

;(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-'))
  const mem = new NebulaMemory({ dir })
  await mem.init()

  // 造样本
  const junk = await mem.remember({ text: '嗯', importance: 0.01, ts: OLD })
  const junk2 = await mem.remember({ text: '好的', importance: 0.01, ts: OLD })
  const pinned = await mem.remember({ text: '谢谢', importance: 1.0, ts: OLD })
  const recent = await mem.remember({ text: '收到', importance: 0.01, ts: now })
  const synced = await mem.remember({ text: '了解', importance: 0.01, ts: OLD, meta: { hindsightSynced: true } })
  const normal = await mem.remember({ text: '部署脚本要用 pnpm 而不是 npm，这一点反复确认过', importance: 0.5, ts: OLD })
  const profile = await mem.remember({ text: '嗯', kind: 'profile', importance: 0.01, ts: OLD })

  // 两条边：一条该裁（低权重/未触发/久未动），一条该留（触发过）
  await mem.link(junk.id, junk2.id, 0.01)
  await mem.link(normal.id, pinned.id, 0.5)
  const edges = [...mem.edgeMap.values()]
  const weak = edges.find((e) => e.w <= 0.02)
  const strong = edges.find((e) => e.w > 0.02)
  weak.fireCount = 0
  weak.lastFired = now - 100 * DAY; // 边阈值是 90 天，用的是 OLD(40天) 会裁不掉
  strong.fireCount = 3

  console.log('\n=== 1. 干跑：只统计不落盘 ===')
  const dry = await mem.sleepCycle({ now, dryRun: true })
  ok(dry.edgesPruned === 1, '干跑报告 1 条该裁的边', String(dry.edgesPruned))
  ok(dry.junkArchived === 2, '干跑报告 2 条该归档的寒暄', String(dry.junkArchived))
  ok(mem.nodes.get(junk.id).archived === false, '干跑没有改节点')
  ok(mem.edgeMap.size === 2, '干跑没有删边')

  console.log('\n=== 2. 真跑：归档 + 断边 ===')
  const r = await mem.sleepCycle({ now })
  ok(r.junkArchived === 2, '归档 2 条', String(r.junkArchived))
  ok(mem.nodes.get(junk.id).archived === true, '「嗯」已归档')
  ok(mem.nodes.get(junk2.id).archived === true, '「好的」已归档')
  ok(mem.nodes.size === 7, '归档不删除节点（总数不变）', String(mem.nodes.size))
  ok(r.edgesPruned === 1 && mem.edgeMap.size === 1, '裁掉 1 条边，留下触发过的那条', `edges=${mem.edgeMap.size}`)
  ok(r.compacted === true, '有改动时做了物理压实')

  console.log('\n=== 3. 护栏 ===')
  ok(mem.nodes.get(pinned.id).archived === false, 'importance=1.0 不动')
  ok(mem.nodes.get(synced.id).archived === false, 'Hindsight 同步过的不动')
  ok(mem.nodes.get(recent.id).archived === false, '近期寒暄不动（未满 30 天）')
  ok(mem.nodes.get(profile.id).archived === false, 'profile 类型不动')
  ok(mem.nodes.get(normal.id).archived === false, '正文节点不动（不是寒暄）')

  console.log('\n=== 4. 幂等：再跑一次 0 改动 ===')
  const r2 = await mem.sleepCycle({ now })
  ok(r2.junkArchived === 0 && r2.edgesPruned === 0, '第二次没有新改动', JSON.stringify({ e: r2.edgesPruned, j: r2.junkArchived }))

  console.log('\n=== 5. 持久化：重开仍在 ===')
  await mem.close()
  const mem2 = new NebulaMemory({ dir })
  await mem2.init()
  ok(mem2._thin === true, '重开走薄索引')
  ok(mem2.nodes.get(junk.id).archived === true, 'archived 标记被持久化')
  ok(mem2._lastSleepAt > 0, 'lastSleepAt 被持久化', String(mem2._lastSleepAt))
  const hits = await mem2.recall('嗯', { limit: 5, trackAccess: false })
  ok(!hits.some((h) => h.id === junk.id), '归档节点默认不参与召回')
  await mem2.close()

  console.log('\n=== 6. close() 自动调度（阈值内会触发）===')
  {
    const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sleep-auto-'))
    const m = new NebulaMemory({ dir: d2, options: { sleepMinNodes: 0, sleepIntervalHours: 0 } })
    await m.init()
    const j = await m.remember({ text: '嗯', importance: 0.01, ts: OLD })
    await m.close()
    const m2 = new NebulaMemory({ dir: d2 })
    await m2.init()
    ok(m2.nodes.get(j.id).archived === true, 'close() 触发了 sleepCycle 并归档了寒暄')
    await m2.close()
    fs.rmSync(d2, { recursive: true, force: true })
  }

  fs.rmSync(dir, { recursive: true, force: true })
  console.log(`\n通过 ${pass} 项，失败 ${fail} 项`)
  process.exit(fail ? 1 : 0)
})()
