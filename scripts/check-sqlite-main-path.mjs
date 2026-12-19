#!/usr/bin/env node
/**
 * check-sqlite-main-path.mjs — SQLite 后端接入主路径回归
 * 钉住：
 *   1. 默认 backend=file：行为零变化（不产生 storage.sqlite，走薄索引）
 *   2. backend=sqlite：remember→recall→close→reopen→recall 读写一致
 *   3. 硬拦截：非空 nodes.jsonl 的目录开 sqlite → 抛错（拒绝混跑）
 *   4. 硬拦截：未知 backend → 抛错（不静默降级）
 *   5. sqlite 模式的写入不产生 nodes.jsonl（避免下次混跑误判）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { NebulaMemory } = require(path.join(ROOT, 'memory', 'store.cjs'))
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p))
let pass = 0, fail = 0
const ok = (c, l, d = '') => { c ? pass++ : fail++; console.log(`  ${c ? '✅' : '❌'} ${l}${d ? '  → ' + d : ''}`) }

async function main() {
  const sqliteAvail = await import('node:sqlite').then(() => true).catch(() => false)

  // 1) 默认 file 零回归
  {
    const d = tmp('sq-file-')
    const m = new NebulaMemory({ dir: d })
    await m.init()
    await m.remember({ text: 'file 后端测试记忆 唯一内容', kind: 'fact' })
    await m.close()
    ok(!fs.existsSync(path.join(d, 'storage.sqlite')), '默认 file 不产生 storage.sqlite')
    ok(fs.existsSync(path.join(d, 'nodes.jsonl')), '默认 file 仍写 nodes.jsonl')
    const m2 = new NebulaMemory({ dir: d }); await m2.init()
    ok(m2._thin === true, '默认 file 仍走薄索引（零回归）')
    await m2.close()
    fs.rmSync(d, { recursive: true, force: true })
  }

  // 2) sqlite 读写一致 + 重开
  if (sqliteAvail) {
    const d = tmp('sq-main-')
    const m = new NebulaMemory({ dir: d, backend: 'sqlite' })
    await m.init()
    ok(m._backend === 'sqlite' && fs.existsSync(path.join(d, 'storage.sqlite')), 'sqlite 后端启用并落盘')
    await m.remember({ text: 'sqlite 记忆甲：部署脚本用 pnpm', kind: 'fact' })
    await m.remember({ text: 'sqlite 记忆乙：数据库端口 5434', kind: 'fact' })
    const hits1 = await m.recall('数据库端口', { limit: 5, trackAccess: false })
    ok(hits1.length > 0, 'sqlite 内存写入后召回命中', `${hits1.length} 条`)
    await m.close()
    ok(!fs.existsSync(path.join(d, 'nodes.jsonl')), 'sqlite 模式不产生 nodes.jsonl（避免混跑误判）')

    const m2 = new NebulaMemory({ dir: d, backend: 'sqlite' })
    await m2.init()
    ok(m2.nodes.size === 2, 'sqlite 重开节点数一致', `${m2.nodes.size}`)
    const hits2 = await m2.recall('数据库端口', { limit: 5, trackAccess: false })
    ok(hits2.length > 0, 'sqlite 重开后召回仍命中', `${hits2.length} 条`)
    // forget 墓碑
    const id = [...m2.nodes.keys()][0]
    await m2.forget(id)
    await m2.close()
    const m3 = new NebulaMemory({ dir: d, backend: 'sqlite' })
    await m3.init()
    ok(m3.nodes.size === 1, 'sqlite forget 墓碑生效', `${m3.nodes.size}`)
    await m3.close()
    fs.rmSync(d, { recursive: true, force: true })
  } else {
    console.log('  ⏭️  node:sqlite 不可用，跳过 sqlite 读写测试')
  }

  // 3) 硬拦截：混跑
  {
    const d = tmp('sq-mix-')
    fs.writeFileSync(path.join(d, 'nodes.jsonl'), '{"id":"x","text":"已有文件数据"}\n')
    const m = new NebulaMemory({ dir: d, backend: 'sqlite' })
    let threw = false
    try { await m.init() } catch (e) { threw = /混跑|nodes\.jsonl/.test(e.message) }
    ok(threw, '非空 nodes.jsonl 目录开 sqlite → 拒绝混跑')
    fs.rmSync(d, { recursive: true, force: true })
  }

  // 3b) 反向硬拦截：已有 sqlite 数据的目录用默认 file 打开 → 拒绝（否则读到空 JSONL）
  if (sqliteAvail) {
    const d = tmp('sq-rev-')
    const ms = new NebulaMemory({ dir: d, backend: 'sqlite' })
    await ms.init()
    await ms.remember({ text: 'sqlite 数据：反向混跑应被拦', kind: 'fact' })
    await ms.close()
    const mf = new NebulaMemory({ dir: d })
    let threw = false
    try { await mf.init() } catch (e) { threw = /sqlite|混跑/.test(e.message) }
    ok(threw, '已有 sqlite 数据的目录用 file 打开 → 拒绝混跑')
    fs.rmSync(d, { recursive: true, force: true })
  }

  // 3c) sqlite 模式 compactAsync 不写 JSONL（走 compact，不产生 nodes.jsonl）
  if (sqliteAvail) {
    const d = tmp('sq-compact-')
    const m = new NebulaMemory({ dir: d, backend: 'sqlite' })
    await m.init()
    await m.remember({ text: 'sqlite compactAsync 测试记忆', kind: 'fact' })
    const r = await m.compactAsync()
    ok(r && r.ok === true, 'sqlite compactAsync 返回 ok')
    ok(!fs.existsSync(path.join(d, 'nodes.jsonl')), 'sqlite compactAsync 不产生 nodes.jsonl')
    await m.close()
    fs.rmSync(d, { recursive: true, force: true })
  }

  // 4) 未知 backend 抛错
  {
    let threw = false
    try { new NebulaMemory({ dir: tmp('sq-bad-'), backend: 'mongodb' }) } catch (e) { threw = /未知 backend/.test(e.message) }
    ok(threw, '未知 backend 抛错（不静默降级）')
  }

  console.log(`\nSQLite 主路径验证：${pass} 通过 / ${fail} 失败`)
  process.exitCode = fail ? 1 : 0
}
main().catch((e) => { console.error('失败:', e); process.exitCode = 1 })
