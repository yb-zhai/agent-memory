#!/usr/bin/env node
/**
 * check-ingest.mjs — scripts/ingest-doc.mjs 的零依赖回归。
 *
 * 只走「文本文件」路径（.md），所以**不需要 pypdf / markitdown / poppler**，
 * 在 CI 或没装任何转换器的机器上也能跑，用来钉住 CLI 参数解析、分块、落盘、写库与错误码。
 *
 * 用法：node scripts/check-ingest.mjs
 * 退出码：0 全过 / 1 有失败
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = path.join(ROOT, 'scripts', 'ingest-doc.mjs')

let pass = 0
let fail = 0
const ok = (cond, label, detail = '') => {
  if (cond) { pass += 1; console.log(`  ✅ ${label}${detail ? '  → ' + detail : ''}`) }
  else { fail += 1; console.log(`  ❌ ${label}${detail ? '  → ' + detail : ''}`) }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-check-'))
const libDir = path.join(tmp, 'lib')
const src = path.join(tmp, 'note.md')
const outFile = path.join(tmp, 'out.md')
const longText = [
  '# 测试文档',
  '',
  '第一段：记忆星云是本地优先的记忆引擎，这一行用来验证分块与写库。'.repeat(3),
  '',
  '第二段：中文段落之间用空行分隔，转换器应按段落切分。'.repeat(3),
  '',
  '第三段：再补一段足够长的文字，让分块阈值被触发，确保 chunk 逻辑不是摆设。'.repeat(3),
].join('\n')
fs.writeFileSync(src, longText, 'utf8')

const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8' })

console.log('[ingest] 零依赖回归（只测文本路径）\n')

// 1) --list-tools
{
  const r = run(['--list-tools'])
  ok(r.status === 0 && /markitdown/.test(r.stdout), '--list-tools 正常输出', r.stdout.split('\n')[2]?.trim())
}

// 2) --dry-run
{
  const r = run([src, '--dry-run'])
  ok(r.status === 0, 'dry-run 退出码 0', String(r.status))
  ok(/字符 \d+/.test(r.stdout) && /分块 \d+/.test(r.stdout), 'dry-run 打印字符数与分块数')
  ok(r.stdout.includes('第一段'), 'dry-run 有正文预览')
  ok(!fs.existsSync(libDir), 'dry-run 没有创建记忆库目录')
}

// 3) --out
{
  const r = run([src, '--out', outFile])
  ok(r.status === 0 && fs.existsSync(outFile), '--out 落盘', fs.existsSync(outFile) ? `${fs.statSync(outFile).size} 字节` : '无文件')
  ok(fs.existsSync(outFile) && fs.readFileSync(outFile, 'utf8').includes('第三段'), '落盘内容完整')
}

// 4) --remember + 分块
{
  const r = run([src, '--remember', '--data-dir', libDir, '--chunk', '200'])
  ok(r.status === 0, '--remember 退出码 0', (r.stderr || '').slice(0, 120))
  ok(/写入 \d+ 条/.test(r.stdout), '--remember 打印写入条数', r.stdout.trim().split('\n').pop())
  const { NebulaMemory } = require(path.join(ROOT, 'memory', 'store.cjs'))
  const mem = new NebulaMemory({ dir: libDir, log: () => {} })
  await mem.init()
  const stats = await mem.stats()
  const nodes = mem.exportAll().nodes
  ok(stats.nodes >= 1, '库里确有节点', `nodes=${stats.nodes}`)
  ok(stats.nodes >= 2, '长文本被切成多块（--chunk 200 生效）', `chunks=${stats.nodes}`)
  ok(nodes.every((n) => n.kind === 'note'), '写入类型为 note')
  ok(nodes.every((n) => Array.isArray(n.tags) && n.tags.includes('doc')), '写入带 doc 标签')
  ok(nodes.every((n) => n.meta && n.meta.doc === 'note.md'), 'meta.doc 记录来源文件名')
  ok(nodes.every((n) => n.meta && Number.isInteger(n.meta.chunk) && n.meta.total === nodes.length),
    'meta.chunk / total 完整', `total=${nodes[0]?.meta?.total}`)
  const hits = await mem.recall('分块阈值', { limit: 3, trackAccess: false })
  ok(hits.length > 0, '写入后能召回', hits[0]?.text?.slice(0, 24))
  await mem.close()
}

// 5) 错误路径：文件不存在 → 退出码 1
{
  const r = run([path.join(tmp, 'nope.md')])
  ok(r.status === 1, '文件不存在时退出码 1', String(r.status))
}

fs.rmSync(tmp, { recursive: true, force: true })

console.log(`\n[ingest] 通过 ${pass} 项，失败 ${fail} 项`)
process.exit(fail ? 1 : 0)
