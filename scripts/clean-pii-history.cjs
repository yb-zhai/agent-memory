/**
 * clean-pii-history.cjs — 一次性清洗「已经落盘」的敏感信息
 *
 * 背景：pii.cjs 只对**新写入**生效。2026-11-29 扫描发现现有库已有真实凭据
 * （API Key、账号+明文密码、身份证、手机号），本脚本负责把历史数据也洗掉。
 *
 * 安全约束（顺序不能反）：
 *   1. 先备份：两个库的 nodes/edges/index/index.thin/trace 全量复制到
 *      E:\DSHN\dist\momerybackup\pii-clean-<时间戳>\
 *   2. 再改写：nodes.jsonl 逐行 parse → 只替换 text 字段 → 保持其它字段原样
 *   3. 删索引：index.json 与 index.thin.json 删除，让引擎下次启动全量重建
 *      （否则倒排里仍有原文 token —— 那才是真正的泄漏面）
 *   4. 复核：重新扫描必须 0 命中；行数、id 数不变
 *
 * 用法：
 *   node scripts/clean-pii-history.cjs            # 预演（只报告，不写）
 *   node scripts/clean-pii-history.cjs --apply    # 执行
 */
const fs = require('fs')
const path = require('path')
const { createRequire } = require('node:module')
const require2 = createRequire(__filename)

const pii = require2('E:/DSHN/build/DSH-memory-nebula/memory/pii.cjs')

const APPLY = process.argv.includes('--apply')
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const BK_ROOT = path.join('E:\\DSHN\\dist\\momerybackup', `pii-clean-${STAMP}`)

const LIBS = [
  { name: 'DSH 主记忆库', dir: 'C:\\Users\\Administrator\\.dsh\\memory-nebula-data' },
  { name: 'AgentGirl 库', dir: 'E:\\DSHN\\dist\\AgentGirl-0.2.7\\core\\resources\\app\\.data\\roles\\whale\\memory' },
]

const FILES = ['nodes.jsonl', 'edges.jsonl', 'index.json', 'index.thin.json', 'trace.jsonl']
const mask = (s) => (s.length <= 12 ? s : s.slice(0, 6) + '…' + s.slice(-4))

let totalChanged = 0

for (const lib of LIBS) {
  console.log(`\n=== ${lib.name} ===`)
  console.log(`  ${lib.dir}`)
  if (!fs.existsSync(lib.dir)) { console.log('  （目录不存在，跳过）'); continue }

  // ── 1. 备份 ──────────────────────────────────────────────────────────────
  const bkDir = path.join(BK_ROOT, lib.name.replace(/[\\/:*?"<>|\s]/g, '_'))
  let backed = 0
  if (APPLY) {
    fs.mkdirSync(bkDir, { recursive: true })
    for (const f of FILES) {
      const src = path.join(lib.dir, f)
      if (!fs.existsSync(src)) continue
      fs.copyFileSync(src, path.join(bkDir, f))
      backed++
    }
    console.log(`  ✅ 已备份 ${backed} 个文件 → ${bkDir}`)
  } else {
    console.log('  （预演：跳过备份）')
  }

  // ── 2. 逐行脱敏 ──────────────────────────────────────────────────────────
  const nodesPath = path.join(lib.dir, 'nodes.jsonl')
  if (!fs.existsSync(nodesPath)) { console.log('  无 nodes.jsonl，跳过'); continue }
  const raw = fs.readFileSync(nodesPath, 'utf8')
  const lines = raw.split('\n')
  const out = []
  const changes = []
  let bad = 0
  for (const line of lines) {
    if (!line.trim()) { out.push(line); continue }
    let o
    try { o = JSON.parse(line) } catch { bad++; out.push(line); continue }
    const text = typeof o.text === 'string' ? o.text : ''
    const r = pii.redact(text)
    if (r.hits > 0) {
      changes.push({ id: o.id, types: r.types, before: text.slice(0, 90), after: r.text.slice(0, 90) })
      o.text = r.text
      o.meta = { ...(o.meta || {}), redacted: [...new Set([...((o.meta && o.meta.redacted) || []), ...r.types])] }
      out.push(JSON.stringify(o))
    } else {
      out.push(line)
    }
  }

  console.log(`  行数 ${lines.length}，命中 ${changes.length} 条，坏行 ${bad}`)
  for (const c of changes) {
    console.log(`   • [${c.id}] ${c.types.join('+')}`)
    console.log(`       前: ${mask(c.before).replace(/\n/g, ' ')}`)
    console.log(`       后: ${c.after.replace(/\n/g, ' ')}`)
  }

  // ── 3. trace.jsonl 也洗（里面存的是召回 query 片段）─────────────────────
  const tracePath = path.join(lib.dir, 'trace.jsonl')
  let traceHits = 0
  let traceOut = null
  if (fs.existsSync(tracePath)) {
    const tl = fs.readFileSync(tracePath, 'utf8').split('\n')
    traceOut = tl.map((l) => {
      if (!l.trim()) return l
      const r = pii.redact(l)
      if (r.hits > 0) { traceHits++; return r.text }
      return l
    })
    console.log(`  trace.jsonl 命中 ${traceHits} 行`)
  }

  if (!APPLY) {
    console.log(`  （预演：未写入）`)
    continue
  }

  // ── 4. 落盘 + 删索引 ─────────────────────────────────────────────────────
  fs.writeFileSync(nodesPath, out.join('\n'), 'utf8')
  if (traceOut) fs.writeFileSync(tracePath, traceOut.join('\n'), 'utf8')
  let removed = 0
  for (const f of ['index.json', 'index.thin.json']) {
    const p = path.join(lib.dir, f)
    if (fs.existsSync(p)) { fs.rmSync(p); removed++ }
  }
  console.log(`  ✅ 已写入（删掉 ${removed} 个索引文件，下次启动全量重建）`)
  totalChanged += changes.length

  // ── 5. 复核 ──────────────────────────────────────────────────────────────
  const after = fs.readFileSync(nodesPath, 'utf8')
  let still = 0
  for (const line of after.split('\n')) {
    if (!line.trim()) continue
    try {
      const o = JSON.parse(line)
      if (o && typeof o.text === 'string' && pii.scan(o.text).hits > 0) still++
    } catch {}
  }
  const ids = new Set()
  for (const line of after.split('\n')) {
    if (!line.trim()) continue
    try { const o = JSON.parse(line); if (o && o.id != null) ids.add(String(o.id)) } catch {}
  }
  console.log(`  🔍 复核：仍有命中 ${still} 行；唯一 id ${ids.size}；文件 ${(after.length / 1024 / 1024).toFixed(2)} MB`)
}

console.log(`\n${APPLY ? '已清洗' : '预演'}：共 ${totalChanged} 条记录被脱敏`)
if (APPLY) console.log(`备份位置：${BK_ROOT}`)
