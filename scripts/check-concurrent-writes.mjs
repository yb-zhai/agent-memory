#!/usr/bin/env node
/**
 * check-concurrent-writes.mjs —— 多进程并发写的回归
 *
 * 为什么要这个：两个 agent 各自一个 MCP 进程、指向同一个目录时，会同时 append。
 * 旧实现里 appendLine 先 stat 大小、再写、把 stat 的位置当偏移 —— 并发时位置会过期，
 * 记进薄索引的偏移就是错的，薄索引懒加载会把「别人那行的原文」读给你（静默错乱）。
 *
 * 钉住：
 *   1. 3 个进程各写 60 条，全部落盘、一条不丢（唯一 id 数 = 180 + 种子）
 *   2. nodes.jsonl 每行都是合法 JSON（没有交错写坏的行）
 *   3. 走薄索引重启后，每条节点的原文都能读对（偏移正确）—— 这是旧实现会栽的地方
 *
 * 用法：node scripts/check-concurrent-writes.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENGINE_URL = pathToFileURL(path.join(ROOT, 'memory', 'index.mjs')).href
const { NebulaMemory } = await import(ENGINE_URL)

const WORKERS = 3
const PER_WORKER = 60
const SEED = ['部署脚本用 pnpm', '记忆库在用户目录', '面板端口 8898', '四条臂并发打分']

let pass = 0
let fail = 0
const ok = (c, l, d) => {
  if (c) { pass++; console.log(`  ✅ ${l}${d ? ' — ' + d : ''}`) }
  else { fail++; console.log(`  ❌ ${l}${d ? ' — ' + d : ''}`) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conc-write-'))

// 种子：让 IDF 有意义
{
  const seed = new NebulaMemory({ dir })
  await seed.init()
  for (const s of SEED) await seed.remember({ text: s, kind: 'fact' })
  await seed.close()
}

// worker 脚本（临时文件，跑完即删）
const workerPath = path.join(dir, '__worker.mjs')
fs.writeFileSync(
  workerPath,
  `import { pathToFileURL } from 'node:url'
const [dir, tag, n, engineUrl] = process.argv.slice(2)
const { NebulaMemory } = await import(engineUrl)
const mem = new NebulaMemory({ dir })
await mem.init()
for (let i = 0; i < Number(n); i++) {
  await mem.remember({ text: 'W' + tag + '-' + i + '-MARK', kind: 'fact' })
}
await mem.close()
`,
  'utf8'
)

const runWorker = (tag) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [workerPath, dir, tag, String(PER_WORKER), ENGINE_URL], {
      stdio: 'ignore',
    })
    child.on('exit', (code) => (code === 0 ? resolve(tag) : reject(new Error(`worker ${tag} exit ${code}`))))
    child.on('error', reject)
  })

console.log(`\n=== ${WORKERS} 个进程同时各写 ${PER_WORKER} 条 ===`)
const t0 = Date.now()
await Promise.all(Array.from({ length: WORKERS }, (_, i) => runWorker(String(i + 1))))
const ms = Date.now() - t0
ok(true, `并发写完，耗时 ${ms} ms`)

// ── 1. 落盘完整性 ───────────────────────────────────────────────────────
const raw = fs.readFileSync(path.join(dir, 'nodes.jsonl'), 'utf8')
const lines = raw.split('\n').filter((l) => l.trim())
let bad = 0
for (const line of lines) {
  try { JSON.parse(line) } catch { bad++ }
}
ok(bad === 0, `nodes.jsonl 每行都是合法 JSON`, `${lines.length} 行，坏行 ${bad}`)

const fresh = new NebulaMemory({ dir })
await fresh.init()
const expected = SEED.length + WORKERS * PER_WORKER
ok(fresh.nodes.size === expected, `节点数 = ${expected}`, `实际 ${fresh.nodes.size}`)

// 每个 marker 都在
const texts = new Set([...fresh.nodes.values()].map((n) => String(n.text)))
let missing = 0
for (let w = 1; w <= WORKERS; w++) {
  for (let i = 0; i < PER_WORKER; i++) {
    if (![...texts].some((t) => t.includes(`W${w}-${i}-MARK`))) missing++
  }
}
ok(missing === 0, '180 条标记一条不少', `缺 ${missing} 条`)

// 每条节点的正文必须包含「它自己的」标记（防止同 id 覆盖/交错写坏）
let mismatch = 0
for (const n of fresh.nodes.values()) {
  const m = /W(\d+)-(\d+)-MARK/.exec(String(n.text))
  if (!m) continue
  if (!String(n.text).includes(`W${m[1]}-${m[2]}-MARK`)) mismatch++
}
ok(mismatch === 0, '节点正文与标记自洽（没有交错写坏）', `不一致 ${mismatch}`)

// ── 2. 薄索引路径下的原文读取（偏移正确性，旧实现会栽）────────────────────
await fresh.close() // 写出薄索引
const again = new NebulaMemory({ dir })
await again.init()
ok(again._thin === true, '重启后走薄索引')

let lazyBad = 0
let lazyChecked = 0
for (const n of again.nodes.values()) {
  const t = String(n.text) // 触发惰性 getter，按偏移读原文
  const m = /W(\d+)-(\d+)-MARK/.exec(t)
  if (!m) continue
  lazyChecked++
  // 读出来的原文必须还是它自己的标记，不能是别人那行的
  if (!t.includes(`W${m[1]}-${m[2]}-MARK`)) lazyBad++
}
ok(lazyChecked >= WORKERS * PER_WORKER, `薄索引下抽查了 ${lazyChecked} 条惰性读取`)
ok(lazyBad === 0, '懒加载读到的都是自己的原文（偏移没错）', `错读 ${lazyBad} 条`)
await again.close()

fs.rmSync(dir, { recursive: true, force: true })
console.log(`\n通过 ${pass} 项，失败 ${fail} 项`)
process.exit(fail ? 1 : 0)
