#!/usr/bin/env node
/**
 * check-recall-hook.mjs —— 过程级 recall Hook 的单元回归。
 *
 * 不启动 DSH，用本地 HTTP server 模拟 sidecar：
 *   1. pre-step 返回 enter 时追加一条明确标记的 user 消息
 *   2. 同一 session、同一段召回不重复注入
 *   3. 召回为空 / 非 enter / 查询太短时不注入
 *
 * 用法：node scripts/check-recall-hook.mjs
 */
import http from 'node:http'
import { apply } from '../index.js'

const handlers = {}
const fakeCtx = {
  effect: () => () => {},
  on: (event, fn) => { handlers[event] = fn },
}

const calls = []
const server = http.createServer((req, res) => {
  const send = (status, payload) => {
    const text = JSON.stringify(payload)
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) })
    res.end(text)
  }
  if (req.url.startsWith('/ping') || req.url.startsWith('/healthz')) { send(200, { service: 'dsh-nebula-memory' }); return }
  if (req.url.startsWith('/task-contract')) { send(200, { ok: true, contract: null }); return }
  if (req.url.startsWith('/recall-context')) {
    calls.push(req.url)
    send(200, { ok: true, text: '部署脚本用 pnpm，不要用 npm。' })
    return
  }
  send(404, { ok: false })
})
await new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', resolve)
})
const oldPort = process.env.MEMORY_NEBULA_PORT
process.env.MEMORY_NEBULA_PORT = String(server.address().port)

let pass = 0
let fail = 0
const ok = (c, l, d) => {
  if (c) { pass++; console.log(`  ✅ ${l}${d ? ' — ' + d : ''}`) }
  else { fail++; console.log(`  ❌ ${l}${d ? ' — ' + d : ''}`) }
}

const messages = [{
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text: '帮我部署这个项目，注意包管理器。' }],
}]
const agent = { session: { header: { id: 'hook-test-session' } } }

try {
  apply(fakeCtx)
  const preStep = handlers['agent/pre-step']
  ok(typeof preStep === 'function', '注册了 agent/pre-step')

  console.log('\n=== 1. 命中时注入 ===')
  const first = await preStep({ agent, messages, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))
  ok(first.kind === 'enter', '保持 enter')
  ok(first.messages.length === messages.length + 1, '追加一条记忆消息', String(first.messages.length))
  const injected = first.messages[first.messages.length - 1]
  ok(injected.source.kind === 'plugin:dsh-nebula-memory', '来源标记正确', injected.source.kind)
  ok(injected.content[0].text.includes('本地记忆召回') && injected.content[0].text.includes('pnpm'), '注入内容带边界和片段')

  console.log('\n=== 2. 去重 ===')
  const second = await preStep({ agent, messages: first.messages, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: first.messages }))
  ok(second.messages.length === first.messages.length, '同一指纹不重复注入', String(second.messages.length))
  ok(calls.length === 1, '第二次没有重复请求 recall', String(calls.length))

  console.log('\n=== 3. 不注入的情况 ===')
  const reject = await preStep({ agent, messages, signal: new AbortController().signal }, async () => ({ kind: 'reject', reason: 'test' }))
  ok(reject.kind === 'reject' && reject.messages === undefined, '非 enter 不注入')
  const short = await preStep({ agent, messages: [{ role: 'user', content: [{ type: 'text', text: '嗯' }] }], signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] }))
  ok(short.messages.length === 0, '短查询不注入')
} finally {
  if (oldPort == null) delete process.env.MEMORY_NEBULA_PORT
  else process.env.MEMORY_NEBULA_PORT = oldPort
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`)
process.exit(fail ? 1 : 0)
