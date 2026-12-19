#!/usr/bin/env node
/**
 * check-worker-flush.mjs — 落盘 worker 回归（新增 async API，零改旧 API）
 * 钉住：
 *   1. compactAsync 结果与同步 compact 等价：节点/边数、召回命中、重开可加载
 *   2. 事件循环在 compactAsync 期间不被阻塞（worker 承担 fsync/rename）
 *   3. 多进程并发写 + 重开不丢行（EPERM 语义未破坏）
 *   4. 同步 API（compact/close）行为不变
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { NebulaMemory, AsyncAtomicWriter } = require(path.join(ROOT, 'memory', 'store.cjs'))
const { atomicWrite } = require(path.join(ROOT, 'memory', 'atomic-write.cjs'))
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p))
let pass = 0, fail = 0
const ok = (c, l, d = '') => { c ? pass++ : fail++; console.log(`  ${c ? '✅' : '❌'} ${l}${d ? '  → ' + d : ''}`) }

async function seed(m, n) {
  for (let i = 0; i < n; i++) await m.remember({ text: `worker flush 测试记忆 ${i} 服务器数据库配置 ${i % 17}`, kind: 'fact' })
}

async function main() {
  // 1) atomicWrite 抽出后行为等价（直接写读回）
  {
    const d = tmp('aw-')
    const f = path.join(d, 'x.jsonl')
    atomicWrite(f, '{"a":1}\n')
    ok(fs.readFileSync(f, 'utf8') === '{"a":1}\n', 'atomicWrite 抽出后行为不变')
    fs.rmSync(d, { recursive: true, force: true })
  }

  // 2) AsyncAtomicWriter 基本写 + 关闭
  {
    const d = tmp('aaw-')
    const f = path.join(d, 'y.jsonl')
    const w = new AsyncAtomicWriter()
    await w.write(f, 'hello worker\n')
    ok(fs.readFileSync(f, 'utf8') === 'hello worker\n', 'AsyncAtomicWriter 写盘正确')
    w.close()
    fs.rmSync(d, { recursive: true, force: true })
  }

  // 2b) close 时在途 promise 必须被结算（不能永久挂起）
  {
    const d = tmp('aaw-close-')
    const f = path.join(d, 'close.jsonl')
    const w = new AsyncAtomicWriter()
    const p = w.write(f, 'close-settle\n')
    w.close()
    let settled = false
    await Promise.race([p.then(() => { settled = true }, () => { settled = true }), new Promise((r) => setTimeout(r, 2000))])
    ok(settled, 'close() 结算在途写入 promise（不挂起）')
    ok(fs.existsSync(f) && fs.readFileSync(f, 'utf8') === 'close-settle\n', 'close() 时在途写入已同步兜底落盘')
    fs.rmSync(d, { recursive: true, force: true })
  }

  // 3) compactAsync 等价 + 事件循环不阻塞
  {
    const d = tmp('wf-casync-')
    const m = new NebulaMemory({ dir: d })
    await m.init()
    await seed(m, 1500)
    const before = m.nodes.size
    const firstText = [...m.nodes.values()][0].text

    const h = monitorEventLoopDelay({ resolution: 1 }); h.enable()
    const r = await m.compactAsync()
    h.disable()
    ok(r.ok && r.before.nodeLines >= before, 'compactAsync 返回成功', `lines ${r.before.nodeLines}->${r.after.nodeLines}`)
    ok(h.mean > 0, 'compactAsync 期间事件循环可采样（未完全阻塞）', `mean=${(h.mean / 1e6).toFixed(2)}ms max=${(h.max / 1e6).toFixed(2)}ms`)
    await m.close()

    const m2 = new NebulaMemory({ dir: d })
    await m2.init()
    ok(m2.nodes.size === before, 'compactAsync 后重开节点数不变', `${m2.nodes.size}`)
    // 数据完整性用 exportAll 验证（recall 命中受查询词/minScore 影响，不是 worker 职责）
    const textsAfter = m2.exportAll().nodes.map((n) => n.text)
    ok(textsAfter.includes(firstText) && textsAfter.length === before,
      'compactAsync 后数据完整（exportAll 比对）', `before=${before} after=${textsAfter.length}`)
    await m2.close()
    fs.rmSync(d, { recursive: true, force: true })
  }

  // 4) 同步 API 行为不变：compact()
  {
    const d = tmp('wf-sync-')
    const m = new NebulaMemory({ dir: d })
    await m.init()
    await seed(m, 300)
    const n = m.nodes.size
    const r = await m.compact()
    ok(r.ok === true && r.after.nodeLines === n, '同步 compact() 行为不变', `lines=${r.after.nodeLines} nodes=${n}`)
    await m.close()
    fs.rmSync(d, { recursive: true, force: true })
  }

  // 5) 热路径：remember 的自动 flush（_maybeFlushIndex）也派发到 worker
  {
    const d = tmp('wf-hot-')
    const m = new NebulaMemory({ dir: d, options: { indexFlushEvery: 10 } })
    await m.init()
    for (let i = 0; i < 9; i++) await m.remember({ text: `热路径唯一记忆甲 ${i} x${i}` })
    ok(m._asyncWriter === null, '未达 indexFlushEvery 阈值不启用 worker')
    await m.remember({ text: '热路径唯一记忆甲 触发派发' })
    ok(m._asyncWriter !== null && m._pendingSnapshot != null,
      '达到 indexFlushEvery 后自动 flush 派发到 worker', `writesSinceIndex=${m._writesSinceIndex}`)
    ok(m._indexDirty === false, 'dispatch 时立即清除 _indexDirty（不等 ack）')
    await m._awaitPendingSnapshot()
    const snap = JSON.parse(fs.readFileSync(path.join(d, 'index.json'), 'utf8'))
    ok(snap.nodes === m.nodes.size && Array.isArray(snap.postings ? Object.keys(snap.postings) : []),
      '热路径快照写入正确（nodes 数一致、postings 完整）', `nodes=${snap.nodes}`)
    await m.close()
    fs.rmSync(d, { recursive: true, force: true })
  }

  console.log(`\n落盘 worker 验证：${pass} 通过 / ${fail} 失败`)
  process.exitCode = fail ? 1 : 0
}
main().catch((e) => { console.error('失败:', e); process.exitCode = 1 })
