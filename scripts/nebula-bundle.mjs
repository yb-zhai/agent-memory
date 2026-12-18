#!/usr/bin/env node
/**
 * nebula-bundle.mjs — 记忆库开放格式（.nebula.zip）导出 / 导入。
 *
 * 设计依据：docs/记忆合并导入-SOP.md + agent-memory-优化方案 §2⑥。
 *
 * 关键约束（不要破坏）：
 *   1. 零运行时依赖：ZIP 用 node:zlib + 手写 minimal ZIP，绝不引入 jszip/adm-zip。
 *   2. export 只打事实源 nodes/edges.jsonl（可选 trace/task-contracts），
 *      **排除 index.json / index.thin.json** —— 它们含原机绝对路径与字节偏移，跨机必失配。
 *   3. import 走 mergeMemory（hindsight_id 精确 → 文本归一 → tf-idf 0.92 → 跳墓碑），
 *      导入前先备份目标库；版本不符拒导；zip 内条目路径必须相对且不得越界。
 *   4. manifest.json 写 bundleVersion=1 + app + INDEX/THIN 版本号，与 store.cjs 对齐。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { mergeMemory } from './merge-memory.mjs'

const require = createRequire(import.meta.url)
const { NebulaMemory } = require('../memory/index.mjs')

// 与 store.cjs:55-72 对齐（改版本号时两处同步）
const APP = 'dsh-companion-memory'
const INDEX_VERSION = 2
const THIN_VERSION = 1
const BUNDLE_VERSION = 1

const REQUIRED_FILES = ['nodes.jsonl', 'edges.jsonl']
const OPTIONAL_FILES = ['trace.jsonl', 'task-contracts.json']
const MANIFEST = 'manifest.json'

// ---------------------------------------------------------------------------
// CRC32（零依赖，标准 IEEE 多项式 0xEDB88320）
// ---------------------------------------------------------------------------
let _crcTable = null
function crcTable() {
  if (_crcTable) return _crcTable
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  _crcTable = t
  return t
}
export function crc32(buf) {
  let c = 0xffffffff
  const t = crcTable()
  for (let i = 0; i < buf.length; i++) c = t[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

// ---------------------------------------------------------------------------
// minimal ZIP 写入（ZIP64 不需要：单条记忆文件远小于 4GB）
// ---------------------------------------------------------------------------
function dosTimeDate(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  return { time: time & 0xffff, date: date & 0xffff }
}

/**
 * 写 ZIP：entries = [{ name, data:Buffer }]，method 8(deflateRaw)。
 * 固定 UTF-8 文件名标志位（bit 11），路径一律用 '/' 分隔。
 */
export function writeZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  const { time, date } = dosTimeDate()
  for (const e of entries) {
    const name = Buffer.from(e.name.replace(/\\/g, '/'), 'utf8')
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data == null ? '' : String(e.data))
    const comp = zlib.deflateRawSync(raw)
    const crc = crc32(raw)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0) // local file header signature
    lh.writeUInt16LE(20, 4) // version needed
    lh.writeUInt16LE(0x0800, 6) // flags: UTF-8
    lh.writeUInt16LE(8, 8) // method: deflate
    lh.writeUInt16LE(time, 10)
    lh.writeUInt16LE(date, 12)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(comp.length, 18)
    lh.writeUInt32LE(raw.length, 22)
    lh.writeUInt16LE(name.length, 26)
    lh.writeUInt16LE(0, 28) // extra length
    locals.push(lh, name, comp)

    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0) // central directory signature
    ch.writeUInt16LE(20, 4) // version made by
    ch.writeUInt16LE(20, 6) // version needed
    ch.writeUInt16LE(0x0800, 8) // flags: UTF-8
    ch.writeUInt16LE(8, 10) // method
    ch.writeUInt16LE(time, 12)
    ch.writeUInt16LE(date, 14)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(comp.length, 20)
    ch.writeUInt32LE(raw.length, 24)
    ch.writeUInt16LE(name.length, 28)
    ch.writeUInt16LE(0, 30) // extra
    ch.writeUInt16LE(0, 32) // comment
    ch.writeUInt16LE(0, 34) // disk number
    ch.writeUInt16LE(0, 36) // internal attrs
    ch.writeUInt32LE(0, 38) // external attrs
    ch.writeUInt32LE(offset, 42) // relative offset of local header
    centrals.push(ch, name)
    offset += lh.length + name.length + comp.length
  }
  const centralSize = centrals.reduce((s, b) => s + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4) // disk
  end.writeUInt16LE(0, 6) // disk with central dir
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20) // comment length
  return Buffer.concat([...locals, ...centrals, end])
}

/**
 * 读 ZIP：返回 Map<name, Buffer>。只取普通文件（method 0/8），拒绝加密标志。
 */
export function readZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('不是有效的 zip（太短）')
  // 找 EOCD（从尾部往前，最多 64KB+22）
  let eocd = -1
  const start = Math.max(0, buf.length - 65557)
  for (let i = buf.length - 22; i >= start; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('不是有效的 zip（找不到 EOCD）')
  const count = buf.readUInt16LE(eocd + 10)
  let pos = buf.readUInt32LE(eocd + 16)
  const out = new Map()
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) throw new Error(`zip 中央目录损坏（第 ${i} 项）`)
    const flags = buf.readUInt16LE(pos + 8)
    const method = buf.readUInt16LE(pos + 10)
    const compSize = buf.readUInt32LE(pos + 20)
    const nameLen = buf.readUInt16LE(pos + 28)
    const extraLen = buf.readUInt16LE(pos + 30)
    const commentLen = buf.readUInt16LE(pos + 32)
    const localOff = buf.readUInt32LE(pos + 42)
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen)
    if (flags & 0x0001) throw new Error(`zip 条目加密，不支持: ${name}`)
    if (method !== 0 && method !== 8) throw new Error(`zip 压缩方法 ${method} 不支持: ${name}`)
    if (buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error(`zip 本地头损坏: ${name}`)
    const lNameLen = buf.readUInt16LE(localOff + 26)
    const lExtraLen = buf.readUInt16LE(localOff + 28)
    const dataStart = localOff + 30 + lNameLen + lExtraLen
    const comp = buf.subarray(dataStart, dataStart + compSize)
    const raw = method === 8 ? zlib.inflateRawSync(comp) : Buffer.from(comp)
    out.set(name, raw)
    pos += 46 + nameLen + extraLen + commentLen
  }
  return out
}

/**
 * 校验 zip 内条目名：必须相对、不含盘符、不越界（拒 ../ 与绝对路径）。
 */
export function safeEntryName(name) {
  if (!name || typeof name !== 'string') throw new Error('zip 条目名为空')
  if (name.includes('\0')) throw new Error(`zip 条目名含 NUL: ${name}`)
  if (/^[a-zA-Z]:/.test(name) || name.startsWith('/') || name.startsWith('\\')) {
    throw new Error(`拒绝绝对路径的 zip 条目: ${name}`)
  }
  const parts = name.replace(/\\/g, '/').split('/')
  if (parts.some((p) => p === '..')) throw new Error(`拒绝越界路径的 zip 条目: ${name}`)
  return parts.join('/')
}

// ---------------------------------------------------------------------------
// export / import
// ---------------------------------------------------------------------------

/** 从源库导出 bundle。@returns {{file:string, entries:string[], nodes:number, edges:number}} */
export async function exportBundle({ srcDir, out, includeOptional = false }) {
  if (!srcDir || !fs.existsSync(path.join(srcDir, 'nodes.jsonl'))) {
    throw new Error(`源库缺 nodes.jsonl: ${srcDir}`)
  }
  const mem = new NebulaMemory({ dir: srcDir })
  let snapshot
  try {
    await mem.init()
    snapshot = mem.exportAll()
  } finally {
    await mem.close()
  }
  const manifest = {
    bundleVersion: BUNDLE_VERSION,
    app: APP,
    indexVersion: INDEX_VERSION,
    thinVersion: THIN_VERSION,
    builtAt: new Date().toISOString(),
    // 事实源统计（导入后用于对照）
    counts: { nodes: (snapshot.nodes || []).length, edges: (snapshot.edges || []).length },
    excludes: ['index.json', 'index.thin.json'],
  }
  const entries = [{ name: MANIFEST, data: Buffer.from(JSON.stringify(manifest, null, 2), 'utf8') }]
  // 事实源直接取磁盘原文件（append-only 含墓碑，导入端由 mergeMemory 排除）
  for (const f of REQUIRED_FILES) {
    const p = path.join(srcDir, f)
    if (fs.existsSync(p)) entries.push({ name: f, data: fs.readFileSync(p) })
    else throw new Error(`源库缺必需文件: ${f}`)
  }
  if (includeOptional) {
    for (const f of OPTIONAL_FILES) {
      const p = path.join(srcDir, f)
      if (fs.existsSync(p)) entries.push({ name: f, data: fs.readFileSync(p) })
    }
  }
  const file = path.resolve(out)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, writeZip(entries))
  return {
    file,
    entries: entries.map((e) => e.name),
    nodes: manifest.counts.nodes,
    edges: manifest.counts.edges,
  }
}

/**
 * 把 bundle 导入目标库（复用 mergeMemory）。
 * @returns {Promise<object>} mergeMemory 的统计 + manifest/entries
 */
export async function importBundle({ bundle, dataDir, dryRun = false, skipPortCheck = false, log }) {
  const buf = fs.readFileSync(bundle)
  const zip = readZip(buf)
  if (!zip.has(MANIFEST)) throw new Error('bundle 缺 manifest.json，拒绝导入')
  let manifest
  try { manifest = JSON.parse(zip.get(MANIFEST).toString('utf8')) } catch (e) {
    throw new Error(`bundle manifest.json 解析失败: ${e.message}`)
  }
  if (manifest.bundleVersion !== BUNDLE_VERSION) {
    throw new Error(`bundle 版本不符: ${manifest.bundleVersion}（支持 ${BUNDLE_VERSION}）`)
  }
  if (manifest.app !== APP) throw new Error(`bundle app 不符: ${manifest.app}（期望 ${APP}）`)
  if (manifest.indexVersion !== INDEX_VERSION || manifest.thinVersion !== THIN_VERSION) {
    throw new Error(`bundle 索引版本不符: index=${manifest.indexVersion} thin=${manifest.thinVersion}（期望 ${INDEX_VERSION}/${THIN_VERSION}）`)
  }
  for (const f of REQUIRED_FILES) {
    if (!zip.has(f)) throw new Error(`bundle 缺必需文件: ${f}`)
  }
  if (zip.has('index.json') || zip.has('index.thin.json')) {
    throw new Error('bundle 含跨机失配的 index/thin 索引，拒绝导入')
  }

  // 解包到临时目录：条目名先过安全校验，再 path.join(tmpDir)（拒 ../ 与绝对路径）
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-bundle-'))
  try {
    for (const [name, data] of zip) {
      const rel = safeEntryName(name)
      const target = path.join(stage, rel)
      // 二次校验：拼接后必须仍在 stage 内
      const resolved = path.resolve(target)
      if (resolved !== stage && !resolved.startsWith(stage + path.sep)) {
        throw new Error(`zip 条目越界: ${name} → ${resolved}`)
      }
      fs.mkdirSync(path.dirname(resolved), { recursive: true })
      fs.writeFileSync(resolved, data)
    }
    const stats = await mergeMemory({
      srcDir: stage,
      targetDir: dataDir,
      dryRun,
      skipPortCheck,
      log: log || (() => {}),
    })
    return { ...stats, manifest: { nodes: manifest.counts && manifest.counts.nodes, edges: manifest.counts && manifest.counts.edges }, entries: [...zip.keys()] }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
function getArg(argv, name, dflt) {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt
}

async function main() {
  const argv = process.argv.slice(2)
  const cmd = argv[0]
  if (cmd === 'export') {
    const srcDir = getArg(argv, '--src', null)
    const out = getArg(argv, '--out', null)
    if (!srcDir || !out) {
      console.error('用法: node scripts/nebula-bundle.mjs export --src <源库目录> --out <bundle.zip> [--include-optional]')
      process.exitCode = 2
      return
    }
    const r = await exportBundle({ srcDir, out, includeOptional: argv.includes('--include-optional') })
    console.log(`导出完成: ${r.file}`)
    console.log(`条目: ${r.entries.join(', ')}`)
    console.log(`统计: 活跃节点 ${r.nodes} · 边 ${r.edges}`)
    return
  }
  if (cmd === 'import') {
    const bundle = getArg(argv, '--bundle', null)
    const dataDir = getArg(argv, '--data-dir', null)
    if (!bundle || !dataDir) {
      console.error('用法: node scripts/nebula-bundle.mjs import --bundle <bundle.zip> --data-dir <目标库目录> [--dry-run] [--skip-port-check]')
      process.exitCode = 2
      return
    }
    const r = await importBundle({
      bundle,
      dataDir,
      dryRun: argv.includes('--dry-run'),
      skipPortCheck: argv.includes('--skip-port-check'),
      log: (m) => console.log('  ', m),
    })
    console.log(`结果: 新增 ${r.merged} · hindsight_id去重 ${r.dedupedHs} · 文本去重 ${r.dedupedTf} · 跳过墓碑 ${r.skippedTombstone} · 失败 ${r.failed}`)
    if (r.backup) console.log(`备份: ${r.backup}`)
    return
  }
  console.error('用法: node scripts/nebula-bundle.mjs <export|import> [选项]')
  process.exitCode = 2
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  main().catch((e) => { console.error('失败:', e.message); process.exitCode = 1 })
}
