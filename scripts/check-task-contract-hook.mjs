#!/usr/bin/env node
/** P0 任务契约 Hook 的单元回归：不启动 DSH，mock ctx/fetch。 */
import { apply } from '../index.js'

const handlers = {}
const fakeCtx = {
  effect: () => () => {},
  on: (event, fn) => { handlers[event] = fn },
}
const posts = []
const contract = {
  sessionId: 'contract-hook-session',
  objective: '完成 P0 任务契约',
  currentTask: '实现 P0.1 任务契约拆分',
  constraints: ['必须保持静态前缀不变'],
  decisions: ['决定把契约追加到末尾'],
  version: 1,
  updatedAt: 1,
}
let liveContract = contract
const originalFetch = globalThis.fetch
globalThis.fetch = async (url, init = {}) => {
  const u = String(url)
  if (u.includes('/healthz')) {
    return new Response(JSON.stringify({ service: 'dsh-nebula-memory' }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (u.includes('/task-contract')) {
    if ((init.method || 'GET').toUpperCase() === 'POST') {
      const body = JSON.parse(init.body || '{}')
      posts.push(body)
      if (String(body.text || '').includes('RACE')) {
        await new Promise((r) => setTimeout(r, 80))
        liveContract = { ...contract, version: 2, currentTask: body.text }
      }
      return new Response(JSON.stringify({ ok: true, contract: liveContract }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({ ok: true, contract: liveContract }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (u.includes('/recall-context')) {
    return new Response(JSON.stringify({ ok: true, text: '' }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return new Response('not found', { status: 404 })
}

let pass = 0
let fail = 0
function ok(cond, label, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${label}${detail ? ` — ${detail}` : ''}`) }
  else { fail++; console.log(`  ❌ ${label}${detail ? ` — ${detail}` : ''}`) }
}

const agent = { session: { header: { id: 'contract-hook-session' } } }
const baseMessages = [{
  role: 'user',
  source: { kind: 'user' },
  content: [{ type: 'text', text: '按 P0 完成任务契约。' }],
}]

try {
  apply(fakeCtx)
  const preStep = handlers['agent/pre-step']
  const captured = handlers['agent/inbox/claimed']
  ok(typeof preStep === 'function', '注册了 agent/pre-step')
  ok(typeof captured === 'function', '注册了 agent/inbox/claimed')

  console.log('\n=== 1. 首步注入契约 ===')
  const first = await preStep({ agent, messages: baseMessages, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: baseMessages }))
  const contractMsg = first.messages.find((m) => m.source?.form === 'contract')
  ok(!!contractMsg, '追加契约消息')
  ok(contractMsg?.content?.[0]?.text.includes('【任务契约 · 必须遵守'), '契约带明确标记')
  ok(contractMsg?.content?.[0]?.text.includes('必须保持静态前缀不变'), '注入硬约束')
  ok(contractMsg?.content?.[0]?.text.includes('当前任务：实现 P0.1'), '注入 currentTask')
  ok(contractMsg?.content?.[0]?.text.length <= 360, '契约预算受控', String(contractMsg?.content?.[0]?.text.length))

  console.log('\n=== 2. 已存在时不重复 ===')
  const second = await preStep({ agent, messages: first.messages, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: first.messages }))
  ok(second.messages.filter((m) => m.source?.form === 'contract').length === 1, '不重复注入同版本契约')

  console.log('\n=== 3. 被剪切后重新注入 ===')
  const truncated = await preStep({ agent, messages: baseMessages, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: baseMessages }))
  ok(truncated.messages.some((m) => m.source?.form === 'contract'), 'surface 无契约时重新注入')

  console.log('\n=== 4. 用户消息写入契约 ===')
  await captured({ agent, turn: 9, message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '以后都用 pnpm。' }] } })
  ok(posts.some((p) => p.sessionId === 'contract-hook-session' && p.text.includes('pnpm')), 'inbox/claimed 写入契约')

  console.log('\n=== 5. pre-step 等待当前 capture，避免旧契约 ===')
  const raceCapture = captured({ agent, turn: 10, message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'RACE 新任务：先写契约再注入' }] } })
  const raceStep = await preStep({ agent, messages: baseMessages, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: baseMessages }))
  const raceMsg = raceStep.messages.find((m) => m.source?.form === 'contract')
  ok(raceMsg?.content?.[0]?.text.includes('RACE 新任务'), '首步就注入最新契约，不落后一轮')
  await raceCapture
} finally {
  globalThis.fetch = originalFetch
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`)
process.exit(fail ? 1 : 0)
