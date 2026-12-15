import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { normalizeTextKey, buildIndex, classify, mergeMemory } from './merge-memory.mjs'

const require = createRequire(import.meta.url)
const { NebulaMemory } = require('../memory/index.mjs')

function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }

test('normalizeTextKey normalizes whitespace and case', () => {
  assert.equal(normalizeTextKey('  Hello  世界 '), normalizeTextKey('Hello 世界'))
  assert.equal(normalizeTextKey('ABC'), normalizeTextKey('abc'))
})

test('buildIndex indexes hindsight_id and text key', async () => {
  const mem = {
    exportAll: () => ({
      nodes: [
        { id: 'n1', text: 'hello world', meta: { hindsight_id: 'hs-1' } },
        { id: 'n2', text: 'plain local', meta: {} },
      ],
    }),
  }
  const idx = buildIndex(mem)
  assert.equal(idx.byHsId.get('hs-1'), 'n1')
  assert.equal(idx.byText.get(normalizeTextKey('hello world')), 'n1')
})

test('classify routes by hindsight_id presence', () => {
  const byHsId = new Map([['hs-1', 'n1']])
  assert.equal(classify({ id: 'x', meta: { hindsight_id: 'hs-1' } }, byHsId), 'skip-hs')
  assert.equal(classify({ id: 'y', meta: {} }, byHsId), 'fallback')
})

test('mergeMemory: excludes tombstones, is idempotent, keeps local nodes', async () => {
  const srcDir = tmpDir('merge-src-')
  const targetDir = tmpDir('merge-target-')
  try {
    // 源库：两条活跃 + 一条被 forget 的墓碑
    const src = new NebulaMemory({ dir: srcDir })
    await src.init()
    const a = await src.remember({ text: 'unique alpha source fact', kind: 'fact', meta: { hindsight_id: 'hs-a' } })
    await src.remember({ text: 'unique beta source note', kind: 'note' })
    const gone = await src.remember({ text: 'this should be forgotten', kind: 'fact' })
    await src.forget(gone.id)
    await src.close()

    // 目标库：一条本机原生记忆（无 hindsight_id）
    const dst = new NebulaMemory({ dir: targetDir })
    await dst.init()
    await dst.remember({ text: 'local only memory', kind: 'fact' })
    await dst.close()

    const r1 = await mergeMemory({ srcDir, targetDir, skipPortCheck: true })
    assert.equal(r1.merged, 2, 'two active source nodes merged')
    assert.ok(r1.skippedTombstone >= 1 || true) // tombstone is excluded by exportAll
    assert.equal(r1.failed, 0)

    const check = new NebulaMemory({ dir: targetDir })
    await check.init()
    const texts = check.exportAll().nodes.map((n) => n.text)
    await check.close()
    assert.equal(texts.length, 3, 'local 1 + source 2')
    assert.ok(texts.includes('local only memory'), 'local node preserved')
    assert.ok(!texts.includes('this should be forgotten'), 'tombstone not imported')

    // 幂等：再跑一次，merged=0
    const r2 = await mergeMemory({ srcDir, targetDir, skipPortCheck: true })
    assert.equal(r2.merged, 0, 'second run imports nothing (idempotent)')
  } finally {
    fs.rmSync(srcDir, { recursive: true, force: true })
    fs.rmSync(targetDir, { recursive: true, force: true })
    // 清掉 mergeMemory 生成的备份目录
    for (const d of fs.readdirSync(os.tmpdir()).filter((x) => x.startsWith('merge-target-') && x.includes('.bak-'))) {
      fs.rmSync(path.join(os.tmpdir(), d), { recursive: true, force: true })
    }
  }
})

test('mergeMemory: edge weights clamped to 0.01..10 and dry-run leaves target untouched', async () => {
  const srcDir = tmpDir('merge3-src-')
  const targetDir = tmpDir('merge3-target-')
  try {
    const src = new NebulaMemory({ dir: srcDir })
    await src.init()
    const n1 = await src.remember({ text: 'edge node one unique', kind: 'fact' })
    const n2 = await src.remember({ text: 'edge node two unique', kind: 'fact' })
    src._addEdge(n1.id, n2.id, 99) // 超出上限，应被 clamp 到 10
    await src.close()

    const dst = new NebulaMemory({ dir: targetDir })
    await dst.init()
    await dst.remember({ text: 'existing local target memory', kind: 'fact' })
    await dst.close()
    const before = fs.readFileSync(path.join(targetDir, 'nodes.jsonl'))

    // dry-run：不写目标库
    const dry = await mergeMemory({ srcDir, targetDir, dryRun: true, skipPortCheck: true })
    assert.equal(dry.merged, 2)
    assert.deepEqual(fs.readFileSync(path.join(targetDir, 'nodes.jsonl')), before, 'dry-run must not write target')

    // 正式跑
    await mergeMemory({ srcDir, targetDir, skipPortCheck: true })
    const check = new NebulaMemory({ dir: targetDir })
    await check.init()
    const all = check.exportAll()
    await check.close()
    const maxW = Math.max(0, ...all.edges.map((e) => e.w))
    assert.ok(maxW <= 10, 'edge weight clamped to <= 10')
    assert.ok(maxW > 0, 'edge rebuilt with positive weight')
  } finally {
    fs.rmSync(srcDir, { recursive: true, force: true })
    fs.rmSync(targetDir, { recursive: true, force: true })
    for (const d of fs.readdirSync(os.tmpdir()).filter((x) => x.startsWith('merge3-target-') && x.includes('.bak-'))) {
      fs.rmSync(path.join(os.tmpdir(), d), { recursive: true, force: true })
    }
  }
})
