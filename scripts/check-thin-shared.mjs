#!/usr/bin/env node
/**
 * check-thin-shared.mjs —— 薄索引在「多进程共用同一目录」下的一致性回归
 *
 * 守的是 2026-11-30 踩到的那个 bug：
 *   进程 B 的视图停在 6 条，此时 A 追加了第 7 条，B 关闭时写薄索引。
 *   旧实现里 nodeBytes 取 fs.statSync(磁盘实时大小)（= 7 条），
 *   而 nodes 来自 B 的内存（6 条）→ 薄索引「内容少、大小新」，
 *   下一个进程校验通过、只加载 6 条 → A 写的记录在重启后仍不可见。
 *
 * 修法：写薄索引用「本实例已知边界」（_nodeBytes），别人的追加会让大小对不上，
 *      从而触发全量重建。本脚本把三条不变量钉死：
 *   1. 外部追加后，新进程必须能看到追加的记录（走薄索引或重建都可以）
 *   2. 持有旧视图的进程关闭后，薄索引的 nodeBytes 必须 != 磁盘实际大小
 *   3. 正常单进程关闭后，薄索引仍然有效（不能为了安全把快路径废掉）
 *
 * 用法：node scripts/check-thin-shared.mjs   退出码 0=全过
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
const fileSize = (f) => { try { return fs.statSync(f).size } catch { return 0 } }
const thinOf = (dir) => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'index.thin.json'), 'utf8')) } catch { return null }
}
const SEED = ['部署脚本用 pnpm', '记忆库在用户目录', '面板端口 8898', '召回有四条臂', '压缩自动触发', '别名记忆星云']

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thin-shared-'))
const nodesFile = path.join(dir, 'nodes.jsonl')

// ── 准备：6 条基础记忆 + 一份有效薄索引 ────────────────────────────────
const seed = new NebulaMemory({ dir })
await seed.init()
for (const s of SEED) await seed.remember({ text: s, kind: 'fact' })
await seed.close()
ok(fs.existsSync(path.join(dir, 'index.thin.json')), '基础薄索引已生成')

// ── 不变量 3：单进程关闭后，薄索引仍然有效（快路径没被废掉）────────────
{
  const m = new NebulaMemory({ dir })
  await m.init()
  ok(m._thin === true, '单进程关闭后：新进程仍走薄索引（快路径有效）')
  await m.close()
}

// ── 场景：B 先定格（6 条），A 追加，B 关闭写薄索引 ──────────────────────
const MARK = 'ZZSHARED20261130'
const A = new NebulaMemory({ dir })
await A.init()
const B = new NebulaMemory({ dir })
await B.init()
await A.remember({ text: `A 追加的标记 ${MARK}`, kind: 'fact' })

ok(fs.readFileSync(nodesFile, 'utf8').includes(MARK), '磁盘上确实有 A 追加的记录')

const bView = await B.recall(MARK, { limit: 3, trackAccess: false })
ok(bView.length === 0, 'B 未重启：看不到（符合预期，内存视图旧）')

await B.close() // ← 这一步在旧实现里会写坏薄索引
const thin = thinOf(dir)
const actual = fileSize(nodesFile)
ok(
  thin && thin.nodeBytes !== actual,
  '不变量 2：旧视图进程关闭后，薄索引 nodeBytes ≠ 磁盘实际大小',
  thin ? `thin=${thin.nodeBytes} disk=${actual}` : '无薄索引'
)

// ── 不变量 1：之后的进程必须能看到追加记录 ─────────────────────────────
const C = new NebulaMemory({ dir })
await C.init()
const cView = await C.recall(MARK, { limit: 3, trackAccess: false })
ok(cView.length > 0 && String(cView[0].text).includes(MARK), '新进程（C）能看到 A 追加的记录', `命中 ${cView.length} 条`)
const thin2 = thinOf(dir)
ok(thin2 && thin2.nodeBytes === fileSize(nodesFile), '重建后的薄索引与实际大小一致（自愈）')

await A.close()
await C.close()
fs.rmSync(dir, { recursive: true, force: true })

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`)
process.exit(fail ? 1 : 0)
