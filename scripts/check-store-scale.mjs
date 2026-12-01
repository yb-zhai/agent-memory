#!/usr/bin/env node
/**
 * 蒸馏压测回归：高频词写入 + 多进程并发。
 *
 * 背景（2026-12-01）：
 *   1) dedupe 原先按所有 token 的倒排并集建候选集，高频词场景写入 O(N²)
 *      （2000 条共享 “API 密钥” 的记忆要 6 秒，1 万条约 2 分钟）；
 *   2) 多进程并发时 index.json 快照 rename 撞 EPERM，异常冒到 remember，
 *      写者进程直接退出并丢数据（20 进程压测里复现过 1 次丢 1000 条）。
 *
 * 本脚本是这两条的回归门槛：
 *   - 2000 条高频词写入必须远快于旧的 O(N²)（阈值 5s，修复后约 1s）；
 *   - 多进程并发写后行数必须等于期望、坏行 0、进程失败 0。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { NebulaMemory } = require(path.join(ROOT, 'memory', 'store.cjs'))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-scale-'))
let failed = 0
const ok = (name, cond, detail = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${detail ? `  → ${detail}` : ''}`)
  if (!cond) failed += 1
}

try {
  // ── 1. 高频词写入（旧实现 O(N²)）──────────────────────────────────────
  {
    const dir = path.join(tmp, 'hot')
    fs.mkdirSync(dir, { recursive: true })
    const mem = new NebulaMemory({ dir, log: () => {} })
    await mem.init()
    const t0 = performance.now()
    for (let i = 0; i < 2000; i += 1) {
      await mem.remember({ text: `API 密钥 配置项 ${i} 项目${i} 服务器地址与访问令牌说明` })
    }
    const elapsed = performance.now() - t0
    ok('2000 条高频词写入 < 5s（旧实现约 6s）', elapsed < 5000, `${elapsed.toFixed(0)}ms`)
    const dup = await mem.remember({ text: 'API 密钥 配置项 1999 项目1999 服务器地址与访问令牌说明' })
    ok('精确重复仍被去重', dup.deduped === true, `deduped=${dup.deduped}`)
    await mem.close()
  }

  // ── 2. 多进程并发写（旧实现会因 index.json rename EPERM 退出）──────────
  {
    const dir = path.join(tmp, 'conc')
    fs.mkdirSync(dir, { recursive: true })
    const worker = path.join(tmp, 'writer.mjs')
    fs.writeFileSync(worker, `import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { NebulaMemory } = require(${JSON.stringify(path.join(ROOT, 'memory', 'store.cjs'))})
const [dir, n, tag] = process.argv.slice(2)
const mem = new NebulaMemory({ dir, log: () => {} })
await mem.init()
for (let i = 0; i < Number(n); i += 1) {
  await mem.remember({ text: \`\${tag}-\${process.pid}-\${i} 并发写入回归 唯一标记\${tag}\${i}\` })
}
await mem.close()
`, 'utf8')
    const K = 4
    const N = 300
    const results = await Promise.all(Array.from({ length: K }, (_, k) => new Promise((resolve) => {
      const p = spawn(process.execPath, [worker, dir, String(N), `c${k}`], { stdio: ['ignore', 'pipe', 'pipe'] })
      let err = ''
      p.stderr.on('data', (d) => { err += d })
      p.on('close', (code) => resolve({ code, err }))
    })))
    const bad = results.filter((r) => r.code !== 0)
    ok('并发写进程全部正常退出', bad.length === 0, bad.map((r) => r.err.slice(0, 120)).join(' | '))
    const text = fs.readFileSync(path.join(dir, 'nodes.jsonl'), 'utf8')
    const lines = text.split('\n').filter((l) => l.trim())
    let badJson = 0
    const ids = new Set()
    for (const line of lines) {
      try { ids.add(JSON.parse(line).id) } catch { badJson += 1 }
    }
    ok('并发写无丢行/无撕裂', lines.length === K * N && badJson === 0, `lines=${lines.length}/${K * N} bad=${badJson}`)
    const mem = new NebulaMemory({ dir, log: () => {} })
    await mem.init()
    const st = await mem.stats()
    ok('并发写重启后可完整加载', st.nodes === K * N, `nodes=${st.nodes}`)
    await mem.close()
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failed ? `\n[store-scale] 失败 ${failed} 项` : '\n[store-scale] 全部通过')
process.exit(failed ? 1 : 0)
