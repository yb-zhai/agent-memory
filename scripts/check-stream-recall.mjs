#!/usr/bin/env node
/**
 * check-stream-recall.mjs — 流式召回回归（HTTP SSE + MCP progress）
 *
 * 钉住：
 *   1. /recall-stream 依次发 meta → batch(首批≤3) → ... → done；ttft_ms ≤ latency_ms
 *   2. /recall 非流式客户端行为不变（仍是单个 JSON，字段齐全）
 *   3. MCP tools/call 无 progressToken：不产生 notifications/progress（行为与旧版一致）
 *   4. MCP tools/call 带 _meta.progressToken：先发若干 notifications/progress，再发结果
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-recall-'))
const PORT = 19000 + Math.floor(Math.random() * 500)
const base = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const ok = (c, l, d = '') => { c ? pass++ : fail++; console.log(`  ${c ? '✅' : '❌'} ${l}${d ? '  → ' + d : ''}`) }

const server = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  cwd: ROOT,
  env: { ...process.env, MEMORY_NEBULA_PORT: String(PORT), MEMORY_NEBULA_DATA_DIR: tmp, MEMORY_NEBULA_DISABLE_HINDSIGHT: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverErr = ''
server.stderr.on('data', (d) => { serverErr += String(d) })

async function waitReady() {
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(base + '/healthz'); if (r.ok) return true } catch { /* wait */ }
    await sleep(200)
  }
  return false
}

// ── MCP 子进程（独立数据目录，避免与 HTTP server 抢锁）────────────────────
const mcpDir = path.join(tmp, 'mcp')
fs.mkdirSync(mcpDir, { recursive: true })
const mcp = spawn(process.execPath, [path.join(ROOT, 'mcp-server.mjs')], {
  cwd: ROOT,
  env: { ...process.env, NEBULA_DATA_DIR: mcpDir },
  stdio: ['pipe', 'pipe', 'pipe'],
})
let mcpBuf = ''
const pending = new Map()
mcp.stdout.setEncoding('utf8')
mcp.stdout.on('data', (chunk) => {
  mcpBuf += chunk
  let i
  while ((i = mcpBuf.indexOf('\n')) >= 0) {
    const line = mcpBuf.slice(0, i).trim(); mcpBuf = mcpBuf.slice(i + 1)
    if (!line) continue
    let msg
    try { msg = JSON.parse(line) } catch { continue }
    if (msg.id != null && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
    else if (msg.method === 'notifications/progress') {
      progressMsgs.push(msg.params)
    }
  }
})
const progressMsgs = []
let mcpId = 0
function rpc(method, params) {
  const id = ++mcpId
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('MCP 响应超时')), 15000)
    pending.set(id, (m) => { clearTimeout(timer); resolve(m) })
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
}

async function main() {
  ok(await waitReady(), 'HTTP server 启动', serverErr.slice(-200))

  // 写入若干条记忆（走 HTTP /remember，备选样本足够触发多批）
  for (let i = 0; i < 7; i++) {
    const r = await fetch(base + '/remember', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: `流式召回测试记忆 ${i}：关键词 stream-${i} 数据库 recalled-context` , kind: 'fact' }),
    })
    if (!r.ok) throw new Error('remember failed: ' + r.status)
  }
  ok(true, '写入 7 条测试记忆')

  // 1) 非流式 /recall 行为不变
  const rr = await fetch(base + '/recall?q=' + encodeURIComponent('流式召回测试记忆'))
  const rj = await rr.json()
  ok(rr.ok && Array.isArray(rj.fragments) && typeof rj.text === 'string',
    '/recall 仍是单次 JSON 且字段齐全', `fragments=${rj.fragments?.length}`)
  ok(typeof rj.latency_ms === 'number', '/recall 含 latency_ms')

  // 2) 流式 /recall-stream
  const sr = await fetch(base + '/recall-stream?q=' + encodeURIComponent('流式召回测试记忆') + '&topK=8')
  ok(sr.ok && (sr.headers.get('content-type') || '').includes('text/event-stream'), '/recall-stream 返回 SSE')
  const text = await sr.text()
  const events = text.split('\n\n').map((b) => b.replace(/^data: /, '').trim()).filter((b) => b.startsWith('{')).map((b) => JSON.parse(b))
  const meta = events.find((e) => e.type === 'meta')
  const batches = events.filter((e) => e.type === 'batch')
  const done = events.find((e) => e.type === 'done')
  ok(!!meta && !!done, 'SSE 含 meta 与 done', events.map((e) => e.type).join('→'))
  ok(batches.length >= 1 && batches[0].items.length <= 3, '首批 batch ≤3 条', `batches=${batches.length} first=${batches[0]?.items.length}`)
  const totalItems = batches.reduce((s, b) => s + b.items.length, 0)
  ok(totalItems === (meta?.total ?? -1), '各批总数与 meta.total 一致', `total=${totalItems}/${meta?.total}`)
  ok(meta?.ttft_ms <= done?.latency_ms, 'TTFT ≤ 总延迟', `ttft=${meta?.ttft_ms}ms total=${done?.latency_ms}ms`)
  console.log(`  ℹ️  TTFT=${meta?.ttft_ms}ms, 总延迟=${done?.latency_ms}ms, 批次数=${batches.length}`)

  // 3) MCP：无 progressToken
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  await rpc('tools/call', { name: 'remember', arguments: { text: 'MCP 侧测试记忆 stream-alpha', kind: 'fact' } })
  progressMsgs.length = 0
  const noTok = await rpc('tools/call', { name: 'recall', arguments: { query: 'MCP 侧测试记忆', limit: 5 } })
  ok(noTok.result && noTok.result.content && !progressMsgs.length,
    'MCP 无 progressToken：无 progress 通知，结果正常', `progress=${progressMsgs.length}`)

  // 4) MCP：带 progressToken
  progressMsgs.length = 0
  const withTok = await rpc('tools/call', {
    name: 'recall', arguments: { query: 'MCP 侧测试记忆', limit: 5 }, _meta: { progressToken: 'tok-1' },
  })
  ok(withTok.result && withTok.result.content, 'MCP 带 progressToken：结果正常')
  ok(progressMsgs.length >= 1 && progressMsgs.every((p) => p.progressToken === 'tok-1'),
    'MCP progress 通知带正确 token', `count=${progressMsgs.length}`)
  ok(progressMsgs.every((p) => p.progress <= p.total), 'progress ≤ total')

  console.log(`\n流式召回验证：${pass} 通过 / ${fail} 失败`)
  process.exitCode = fail ? 1 : 0
}

main().catch((e) => { console.error('失败:', e.message, serverErr.slice(-400)); process.exitCode = 1 })
  .finally(() => {
    try { server.kill() } catch { /* ignore */ }
    try { mcp.stdin.end(); mcp.kill() } catch { /* ignore */ }
    setTimeout(() => { fs.rmSync(tmp, { recursive: true, force: true }); process.exit(process.exitCode || 0) }, 300)
  })
