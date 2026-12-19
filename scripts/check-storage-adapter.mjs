#!/usr/bin/env node
/**
 * check-storage-adapter.mjs — 存储适配器回归（零依赖）
 * 钉住：
 *   1. 默认 backend=file；FileStorageAdapter 读写 JSONL、同 id 后写覆盖、readTextAt 位点
 *   2. FileStorageAdapter 能读 store.cjs 写的真实 nodes.jsonl（格式兼容）
 *   3. sqlite 后端（Node>=22.5）读写一致：append/read/thin/snapshot
 *   4. 工厂回落：未知 backend 抛错；sqlite 不可用自动回落 file（用 __noSqlite 探针）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createStorage, FileStorageAdapter, SqliteStorageAdapter } from '../memory/storage-adapter.cjs'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { NebulaMemory } = require(path.join(ROOT, 'memory', 'store.cjs'))
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p))
let pass = 0, fail = 0
const ok = (c, l, d = '') => { c ? pass++ : fail++; console.log(`  ${c ? '✅' : '❌'} ${l}${d ? '  → ' + d : ''}`) }

async function main() {
  // 1) 默认 file
  const d1 = tmp('sa-file-')
  const f = await createStorage(d1)
  ok(f.backend === 'file' && f.storage instanceof FileStorageAdapter, 'createStorage 默认 backend=file')
  const pos = f.storage.appendNode({ id: 'n1', text: '第一条记忆', kind: 'fact' })
  ok(pos.off >= 0 && pos.len > 0 && pos.end > 0, 'appendNode 返回真实字节位点', JSON.stringify(pos))
  f.storage.appendNode({ id: 'n2', text: '第二条记忆', kind: 'note' })
  f.storage.appendNode({ id: 'n1', text: '第一条记忆（更新）', kind: 'fact' }) // 同 id 覆盖
  const nodes = f.storage.readNodes()
  ok(nodes.length === 2, '同 id 后写覆盖先写', `count=${nodes.length}`)
  ok(nodes.find((n) => n.id === 'n1').text.includes('更新'), '保留最后一次写入的值')
  const readBack = f.storage.readTextAt(pos.off, pos.len)
  ok(readBack === '第一条记忆', 'readTextAt 按位点读原文', readBack)
  f.storage.writeThinIndex({ v: 1, nodes: [] })
  ok(f.storage.readThinIndex().v === 1, 'thin index 读写')
  f.storage.writeSnapshot({ app: 'x' })
  ok(JSON.parse(fs.readFileSync(path.join(d1, 'index.json'), 'utf8')).app === 'x', 'snapshot 写 index.json')
  f.storage.close()

  // 2) 与 store.cjs 真实文件兼容
  const d2 = tmp('sa-store-')
  const m = new NebulaMemory({ dir: d2 })
  await m.init()
  await m.remember({ text: '引擎真实写入的记忆', kind: 'fact' })
  await m.close()
  const compat = new FileStorageAdapter(d2)
  const compatNodes = compat.readNodes()
  ok(compatNodes.length >= 1 && compatNodes.some((n) => n.text.includes('引擎真实写入')),
    'FileStorageAdapter 能读 store.cjs 写的 nodes.jsonl', `count=${compatNodes.length}`)

  // 3) sqlite 后端
  const d3 = tmp('sa-sqlite-')
  const s = await createStorage(d3, { backend: 'sqlite' })
  ok(s.backend === 'sqlite' && s.storage instanceof SqliteStorageAdapter, 'sqlite 后端可用（node:sqlite）', s.fallbackReason || '')
  if (s.backend === 'sqlite') {
    s.storage.appendNode({ id: 'q1', text: 'sqlite 记忆甲', kind: 'fact' })
    s.storage.appendNode({ id: 'q2', text: 'sqlite 记忆乙', kind: 'note' })
    const sn = s.storage.readNodes()
    ok(sn.length === 2 && sn.some((n) => n.text === 'sqlite 记忆甲'), 'sqlite 读写一致', JSON.stringify(sn.map((n) => n.text)))
    s.storage.writeThinIndex({ v: 2 })
    ok(s.storage.readThinIndex().v === 2, 'sqlite thin index 读写')
    s.storage.writeSnapshot({ app: 'sq' })
    ok(fs.existsSync(path.join(d3, 'storage.sqlite')), 'sqlite 落盘文件存在')
    s.storage.close()
  }

  // 4) 工厂回落：未知 backend 抛错
  let threw = false
  try { await createStorage(tmp('sa-bad-'), { backend: 'bogus' }) } catch { threw = true }
  ok(threw, '未知 backend 抛错而不是静默降级')

  // 5) 工厂回落：sqlite 不可用时回落 file（把动态 import 文档化为可失败路径）
  // 通过传一个强制失败的标记触发回落分支（模拟 Node<22.5 无 node:sqlite）
  const d5 = tmp('sa-fallback-')
  const fb = await createStorage(d5, { backend: 'sqlite', __forceFallback: true })
  ok(fb.backend === 'file' && fb.storage instanceof FileStorageAdapter, 'sqlite 不可用自动回落 file', fb.fallbackReason || '')

  for (const d of [d1, d2, d3, d5]) fs.rmSync(d, { recursive: true, force: true })
  console.log(`\n存储适配器验证：${pass} 通过 / ${fail} 失败`)
  process.exitCode = fail ? 1 : 0
}
main().catch((e) => { console.error('失败:', e); process.exitCode = 1 })
