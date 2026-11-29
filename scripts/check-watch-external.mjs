#!/usr/bin/env node
/**
 * check-watch-external.mjs —— 验证 watchExternalWrites 开关
 *
 * 背景：多进程共用同一目录时，各进程各持一份内存视图；默认要重启才能看到别人新写的。
 * 打开 watchExternalWrites 后，recall 前会检查 jsonl 是否变长，增量吸收。
 *
 * 钉住：
 *   1. 开关关闭（默认）→ 不重启看不到（行为不变，不偷偷改性能特征）
 *   2. 开关打开 → 不重启也能看到
 *   3. 单进程场景一直能看（对照组：内读写本来实时）
 *   4. 开关打开时，别人压缩重写（字节变少）也能正确全量重载
 *
 * 用法：node scripts/check-watch-external.mjs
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
const SEED = ['部署脚本用 pnpm', '记忆库在用户目录', '面板端口 8898', '召回有四条臂', '压缩自动触发', '别名记忆星云']

async function makeDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-ext-'))
  const seed = new NebulaMemory({ dir })
  await seed.init()
  for (const s of SEED) await seed.remember({ text: s, kind: 'fact' })
  await seed.close()
  return dir
}

// ── 1. 默认关：不重启看不到（对照组，证明开关是「可选项」）───────────────
{
  const dir = await makeDir()
  const A = new NebulaMemory({ dir })
  await A.init()
  const B = new NebulaMemory({ dir })
  await B.init()
  await A.remember({ text: 'A 写入的开关测试 AAAMARK', kind: 'fact' })
  const r = await B.recall('AAAMARK', { limit: 3, trackAccess: false })
  ok(r.length === 0, '开关关闭：B 不重启看不到（默认行为不变）')
  ok(B.opts.watchExternalWrites === false, '默认值就是 false')
  await A.close()
  await B.close()
  fs.rmSync(dir, { recursive: true, force: true })
}

// ── 2. 打开开关：不重启也能看到 ─────────────────────────────────────────
{
  const dir = await makeDir()
  const A = new NebulaMemory({ dir })
  await A.init()
  const B = new NebulaMemory({ dir, options: { watchExternalWrites: true } })
  await B.init()
  await A.remember({ text: 'A 写入的开关测试 BBBMARK', kind: 'fact' })
  const r = await B.recall('BBBMARK', { limit: 3, trackAccess: false })
  ok(r.length > 0 && String(r[0].text).includes('BBBMARK'), '开关打开：B 不重启也能看到', `命中 ${r.length} 条`)
  ok(B._nodeBytes === fs.statSync(path.join(dir, 'nodes.jsonl')).size, '增量吸收后字节边界对齐')
  await A.close()
  await B.close()
  fs.rmSync(dir, { recursive: true, force: true })
}

// ── 3. 单进程：无论开关如何，读写本来就实时 ──────────────────────────────
{
  const dir = await makeDir()
  const M = new NebulaMemory({ dir, options: { watchExternalWrites: true } })
  await M.init()
  await M.remember({ text: '同进程写入的 CCCMARK', kind: 'fact' })
  const r = await M.recall('CCCMARK', { limit: 3, trackAccess: false })
  ok(r.length > 0, '单进程内写入后立刻可召回（本来就是实时）')
  await M.close()
  fs.rmSync(dir, { recursive: true, force: true })
}

// ── 4. 别人压缩重写（文件变小）→ 全量重载，不丢数据 ──────────────────────
{
  const dir = await makeDir()
  const A = new NebulaMemory({ dir })
  await A.init()
  const B = new NebulaMemory({ dir, options: { watchExternalWrites: true } })
  await B.init()
  await A.remember({ text: '压缩前写入的 DDDMARK', kind: 'fact' })
  // A 压缩会把 jsonl 重写成更小的文件（去重 + 截断）
  await A.compact()
  const r = await B.recall('DDDMARK', { limit: 3, trackAccess: false })
  ok(r.length > 0 && String(r[0].text).includes('DDDMARK'), '别人压缩后：全量重载仍能看到')
  ok(B._nodeBytes === fs.statSync(path.join(dir, 'nodes.jsonl')).size, '重载后字节边界对齐')
  await A.close()
  await B.close()
  fs.rmSync(dir, { recursive: true, force: true })
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`)
process.exit(fail ? 1 : 0)
