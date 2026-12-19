#!/usr/bin/env node
/**
 * merge-memory.mjs — 把原机器的本地记忆库增量合并进本机运行库。
 *
 * 设计见 docs/superpowers/specs/2026-12-14-memory-merge-import-design.md
 * 去重：meta.hindsight_id 精确判重优先，文本 tf-idf(0.92) 兜底（走 remember）。
 * 数据以引擎 exportAll() 还原的活跃节点为准（nodes.jsonl 是追加写日志，含墓碑）。
 */

/** 文本归一化：trim + 空白折叠 + 小写（仅用于精确排除的快路径 key）。 */
export function normalizeTextKey(text) {
  return String(text == null ? '' : text).trim().replace(/\s+/g, ' ').toLowerCase()
}

/** 文本去重 key：shared 用原文 key；private 额外带 agentId 分桶（不跨可见性去重）。 */
export function textDedupeKey(n) {
  const k = normalizeTextKey(n.text)
  if (!k) return ''
  return n.scope === 'private' ? `private\u0000${n.agentId || ''}\u0000${k}` : k
}

/** 从目标库活跃节点建两套判重索引。 */
export function buildIndex(mem) {
  const byHsId = new Map()
  const byText = new Map()
  for (const n of mem.exportAll().nodes || []) {
    const hs = n.meta && n.meta.hindsight_id
    if (hs && !byHsId.has(hs)) byHsId.set(hs, n.id)
    const k = textDedupeKey(n)
    if (k && !byText.has(k)) byText.set(k, n.id)
  }
  return { byHsId, byText }
}

/** 分类：有 hindsight_id 且已存在 → skip-hs；否则 → fallback（走 tf-idf）。 */
export function classify(node, byHsId) {
  const hs = node.meta && node.meta.hindsight_id
  if (hs && byHsId.has(hs)) return 'skip-hs'
  return 'fallback'
}

import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const { NebulaMemory } = require('../memory/index.mjs')

const PANEL_PORT = 8898
const DEFAULT_TARGET = path.join(process.env.DSH_HOME || path.join(process.env.USERPROFILE || '', '.dsh'), 'memory-nebula-data')

/** 端口是否有人监听（用于阻止热合并）。 */
function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    const done = (v) => { socket.destroy(); resolve(v) }
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
    socket.setTimeout(800, () => done(false))
  })
}

/** 备份目标库文件到 target.bak-<ts>。 */
function backupTarget(targetDir) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const bak = `${targetDir}.bak-${stamp}`
  fs.mkdirSync(bak, { recursive: true })
  let n = 0
  if (fs.existsSync(targetDir)) {
    for (const f of fs.readdirSync(targetDir)) {
      const src = path.join(targetDir, f)
      if (fs.statSync(src).isFile()) { fs.copyFileSync(src, path.join(bak, f)); n++ }
    }
  }
  return { dir: bak, files: n }
}

/**
 * 增量合并：src 活跃节点 → target 运行库。
 * @param {{srcDir:string,targetDir?:string,dryRun?:boolean,skipPortCheck?:boolean,log?:(s:string)=>void}} opts
 * @returns {Promise<{merged:number,dedupedHs:number,dedupedTf:number,failed:number,skippedTombstone:number,backup?:string}>}
 */
export async function mergeMemory(opts) {
  const srcDir = opts.srcDir
  const targetDir = opts.targetDir || DEFAULT_TARGET
  const dryRun = opts.dryRun === true
  const log = opts.log || (() => {})
  if (!srcDir || !fs.existsSync(path.join(srcDir, 'nodes.jsonl'))) {
    throw new Error(`源库缺 nodes.jsonl: ${srcDir}`)
  }
  if (!opts.skipPortCheck && await portInUse(PANEL_PORT)) {
    throw new Error(`端口 ${PANEL_PORT} 仍在监听，请先停止面板服务再合并`)
  }

  let workTarget = targetDir
  let tmpTarget = null
  if (dryRun) {
    // dry-run：在临时克隆上跑，绝不碰真实目标库
    tmpTarget = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'merge-dry-'))
    if (fs.existsSync(targetDir)) {
      for (const f of fs.readdirSync(targetDir)) {
        const s = path.join(targetDir, f)
        if (fs.statSync(s).isFile()) fs.copyFileSync(s, path.join(tmpTarget, f))
      }
    }
    workTarget = tmpTarget
  }

  const stats = { merged: 0, dedupedHs: 0, dedupedTf: 0, failed: 0, skippedTombstone: 0 }
  let backup = null
  let srcMem = null
  let dst = null
  try {
    if (!dryRun) {
      const b = backupTarget(targetDir)
      backup = b.dir
      log(`备份: ${b.dir} (${b.files} files)`)
    }

    srcMem = new NebulaMemory({ dir: srcDir })
    await srcMem.init()
    const src = srcMem.exportAll() // 默认排除墓碑 → 引擎已还原活跃节点
    const allRaw = srcMem.exportAll({ includeDeleted: true })
    stats.skippedTombstone = (allRaw.nodes || []).length - (src.nodes || []).length

    dst = new NebulaMemory({ dir: workTarget })
    await dst.init()
    const idx = buildIndex(dst)
    const idMap = {} // 源 id → 本机 id（供边重建）

    for (const node of src.nodes || []) {
      try {
        if (classify(node, idx.byHsId) === 'skip-hs') {
          const hs = node.meta.hindsight_id
          idMap[node.id] = idx.byHsId.get(hs)
          stats.dedupedHs++
          continue
        }
        // 文本快路径：本机已有完全相同的归一化文本 → 直接视为重复（private 按 scope 分桶比较）
        const key = textDedupeKey(node)
        if (key && idx.byText.has(key)) {
          idMap[node.id] = idx.byText.get(key)
          stats.dedupedTf++
          continue
        }
        const r = await dst.remember({
          text: node.text,
          kind: node.kind,
          tags: node.tags,
          importance: node.importance,
          source: node.source,
          meta: node.meta,
          ts: node.ts,
          // scope 隔离：private 记忆导入后必须保持 private + 原 agentId，否则会泄露给所有 agent
          scope: node.scope,
          agentId: node.agentId,
        })
        idMap[node.id] = r.id
        if (r.deduped) stats.dedupedTf++
        else {
          stats.merged++
          if (key) idx.byText.set(key, r.id)
          const hs = node.meta && node.meta.hindsight_id
          if (hs) idx.byHsId.set(hs, r.id)
        }
      } catch (e) {
        stats.failed++
        if (stats.failed <= 5) log(`  跳过 ${node.id}: ${e.message}`)
      }
    }

    // 边重建（Task 3 会扩展权重/元数据；此处先用基础映射）
    for (const e of src.edges || []) {
      const a = idMap[e.a]
      const b = idMap[e.b]
      if (a && b && a !== b) {
        try { dst._addEdge(a, b, e.w || 1, { kind: e.kind, source: e.source }) } catch { /* 边失败不影响节点 */ }
      }
    }
  } finally {
    // 无论成功或异常，都确保引擎落盘并释放句柄
    if (dst) { try { await dst.close() } catch { /* ignore */ } }
    if (srcMem) { try { await srcMem.close() } catch { /* ignore */ } }
    if (tmpTarget) {
      // dry-run 仅统计，删临时目录
      try { fs.rmSync(tmpTarget, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  }
  if (backup) stats.backup = backup
  return stats
}

async function main() {
  const argv = process.argv.slice(2)
  const getArg = (name, dflt) => {
    const i = argv.indexOf(name)
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt
  }
  const srcDir = getArg('--src', null)
  if (!srcDir) {
    console.error('用法: node scripts/merge-memory.mjs --src <源库目录> [--target <本机库目录>] [--dry-run] [--skip-port-check]')
    process.exitCode = 2
    return
  }
  const targetDir = getArg('--target', DEFAULT_TARGET)
  const dryRun = argv.includes('--dry-run')
  const skipPortCheck = argv.includes('--skip-port-check')
  console.log('=== 本地记忆合并导入 ===')
  console.log(`源: ${srcDir}`)
  console.log(`目标: ${targetDir}`)
  console.log(`模式: ${dryRun ? 'DRY-RUN（不写目标库）' : '正式合并'}`)
  const stats = await mergeMemory({ srcDir, targetDir, dryRun, skipPortCheck, log: (m) => console.log('  ', m) })
  console.log(`结果: 新增 ${stats.merged} · hindsight_id去重 ${stats.dedupedHs} · 文本去重 ${stats.dedupedTf} · 跳过墓碑 ${stats.skippedTombstone} · 失败 ${stats.failed}`)
  if (stats.backup) console.log(`备份: ${stats.backup}`)
  if (!dryRun) {
    const report = path.join(srcDir, `merge-report-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`)
    fs.writeFileSync(report, JSON.stringify({ srcDir, targetDir, at: new Date().toISOString(), ...stats }, null, 2), 'utf8')
    console.log(`报告: ${report}`)
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  main().catch((e) => { console.error('失败:', e.message); process.exitCode = 1 })
}

