import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import {
  crc32,
  writeZip,
  readZip,
  safeEntryName,
  exportBundle,
  importBundle,
} from './nebula-bundle.mjs'

const require = createRequire(import.meta.url)
const { NebulaMemory } = require('../memory/index.mjs')

function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }
function cleanup(dirs) {
  for (const d of dirs) {
    fs.rmSync(d, { recursive: true, force: true })
    // mergeMemory 生成的备份目录
    try {
      for (const x of fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith(path.basename(d)) && n.includes('.bak-'))) {
        fs.rmSync(path.join(os.tmpdir(), x), { recursive: true, force: true })
      }
    } catch { /* ignore */ }
  }
}

test('crc32 标准向量 "123456789" = 0xCBF43926', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926)
})

test('writeZip / readZip 往返（含中文与子目录）', () => {
  const buf = writeZip([
    { name: 'a.txt', data: Buffer.from('hello 世界', 'utf8') },
    { name: 'sub/b.json', data: Buffer.from('{"x":1}', 'utf8') },
  ])
  const out = readZip(buf)
  assert.deepEqual([...out.keys()], ['a.txt', 'sub/b.json'])
  assert.equal(out.get('a.txt').toString('utf8'), 'hello 世界')
  assert.equal(out.get('sub/b.json').toString('utf8'), '{"x":1}')
})

test('safeEntryName 拒绝越界与绝对路径', () => {
  assert.equal(safeEntryName('sub/a.txt'), 'sub/a.txt')
  assert.throws(() => safeEntryName('../evil.txt'), /越界/)
  assert.throws(() => safeEntryName('a/../../b'), /越界/)
  assert.throws(() => safeEntryName('/abs.txt'), /绝对路径/)
  assert.throws(() => safeEntryName('C:\\win\\abs'), /绝对路径/)
  assert.throws(() => safeEntryName('a\0b'), /NUL/)
})

test('exportBundle 不含 index/thin；manifest 版本正确', async () => {
  const src = tmpDir('bundle-src-')
  const outFile = path.join(src, 'out.nebula.zip')
  try {
    const m = new NebulaMemory({ dir: src })
    await m.init()
    await m.remember({ text: 'bundle 测试事实 alpha', kind: 'fact', meta: { hindsight_id: 'hs-b1' } })
    await m.remember({ text: 'bundle 测试笔记 beta', kind: 'note' })
    await m.close()

    const r = await exportBundle({ srcDir: src, out: outFile })
    assert.equal(r.nodes, 2)
    const zip = readZip(fs.readFileSync(outFile))
    assert.ok(zip.has('nodes.jsonl') && zip.has('edges.jsonl'))
    assert.ok(zip.has('manifest.json'))
    assert.ok(!zip.has('index.json') && !zip.has('index.thin.json'), '索引跨机失配，不得入包')
    const manifest = JSON.parse(zip.get('manifest.json').toString('utf8'))
    assert.equal(manifest.bundleVersion, 1)
    assert.equal(manifest.app, 'dsh-companion-memory')
    assert.equal(manifest.indexVersion, 2)
    assert.equal(manifest.thinVersion, 1)
  } finally {
    cleanup([src])
  }
})

test('export → import 后召回一致；二次导入幂等', async () => {
  const src = tmpDir('bundle2-src-')
  const target = tmpDir('bundle2-target-')
  const outFile = path.join(src, 'out.nebula.zip')
  try {
    const m = new NebulaMemory({ dir: src })
    await m.init()
    await m.remember({ text: '唯一性测试：服务器部署在杭州机房', kind: 'fact', meta: { hindsight_id: 'hs-x1' } })
    await m.remember({ text: '唯一性测试：手冲水温 92 度', kind: 'fact' })
    await m.close()

    await exportBundle({ srcDir: src, out: outFile })
    const r1 = await importBundle({ bundle: outFile, dataDir: target, skipPortCheck: true })
    assert.equal(r1.failed, 0)
    assert.equal(r1.merged, 2)

    const check = new NebulaMemory({ dir: target })
    await check.init()
    const texts = check.exportAll().nodes.map((n) => n.text)
    const hit = await check.recall('服务器部署在杭州机房', { limit: 3, fixTypos: false, expandSynonyms: false })
    await check.close()
    assert.ok(texts.includes('唯一性测试：服务器部署在杭州机房'))
    assert.ok(hit.some((h) => h.text.includes('杭州')), '导入后召回命中')

    // 幂等：二次导入新增 0
    const r2 = await importBundle({ bundle: outFile, dataDir: target, skipPortCheck: true })
    assert.equal(r2.merged, 0, '二次导入不重复')
  } finally {
    cleanup([src, target])
  }
})

test('importBundle 版本不符 / 含索引 / 恶意路径 → 拒导', async () => {
  const src = tmpDir('bundle3-src-')
  const outFile = path.join(src, 'bad.nebula.zip')
  try {
    // 版本不符
    fs.writeFileSync(outFile, writeZip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify({
        bundleVersion: 99, app: 'dsh-companion-memory', indexVersion: 2, thinVersion: 1,
        counts: { nodes: 0, edges: 0 },
      })) },
      { name: 'nodes.jsonl', data: Buffer.from('') },
      { name: 'edges.jsonl', data: Buffer.from('') },
    ]))
    await assert.rejects(() => importBundle({ bundle: outFile, dataDir: tmpDir('bundle3-t1-'), skipPortCheck: true }), /版本不符/)

    // 含跨机失配索引
    fs.writeFileSync(outFile, writeZip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify({
        bundleVersion: 1, app: 'dsh-companion-memory', indexVersion: 2, thinVersion: 1,
        counts: { nodes: 0, edges: 0 },
      })) },
      { name: 'nodes.jsonl', data: Buffer.from('') },
      { name: 'edges.jsonl', data: Buffer.from('') },
      { name: 'index.thin.json', data: Buffer.from('{}') },
    ]))
    await assert.rejects(() => importBundle({ bundle: outFile, dataDir: tmpDir('bundle3-t2-'), skipPortCheck: true }), /index\/thin/)

    // 恶意路径：zip 内含 ../escape.txt，readZip 后解包必须被 safeEntryName 拦下
    fs.writeFileSync(outFile, writeZip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify({
        bundleVersion: 1, app: 'dsh-companion-memory', indexVersion: 2, thinVersion: 1,
        counts: { nodes: 0, edges: 0 },
      })) },
      { name: 'nodes.jsonl', data: Buffer.from('') },
      { name: 'edges.jsonl', data: Buffer.from('') },
      { name: '../escape.txt', data: Buffer.from('evil') },
    ]))
    await assert.rejects(() => importBundle({ bundle: outFile, dataDir: tmpDir('bundle3-t3-'), skipPortCheck: true }), /越界/)
  } finally {
    cleanup([src])
  }
})
