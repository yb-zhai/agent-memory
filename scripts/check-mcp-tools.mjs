#!/usr/bin/env node
/**
 * check-mcp-tools.mjs — MCP 接口回归（零依赖，起一个真实 stdio MCP 进程）
 *
 * 钉住三件事：
 *   1. tools/list 暴露 remember / recall / explain_recall，且 recall 的 schema 带 strategy/explain；
 *   2. recall 的 strategy=lex/graph/hybrid 都能跑，explain=true 返回打分拆解与命中词；
 *   3. explain_recall 给出可读的「为什么被召回」；非法 strategy 返回 JSON-RPC 错误而不是静默降级。
 *
 * 用法：node scripts/check-mcp-tools.mjs
 * 退出码：0 全过 / 1 有失败
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SERVER = path.join(ROOT, 'mcp-server.mjs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-check-'))

let pass = 0
let fail = 0
const ok = (cond, label, detail = '') => {
  if (cond) { pass += 1; console.log(`  ✅ ${label}${detail ? '  → ' + detail : ''}`) }
  else { fail += 1; console.log(`  ❌ ${label}${detail ? '  → ' + detail : ''}`) }
}

const child = spawn(process.execPath, [SERVER], {
  cwd: ROOT,
  env: { ...process.env, NEBULA_DATA_DIR: tmp },
  stdio: ['pipe', 'pipe', 'pipe'],
})

let seq = 0
const pending = new Map()
const stderr = []
child.stderr.on('data', (d) => stderr.push(String(d)))
let buf = ''
child.stdout.on('data', (d) => {
  buf += String(d)
  let idx
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).replace(/\r$/, '')
    buf = buf.slice(idx + 1)
    if (!line.trim()) continue
    let msg
    try { msg = JSON.parse(line) } catch { continue }
    const p = pending.get(msg.id)
    if (p) { pending.delete(msg.id); p(msg) }
  }
})

const rpc = (method, params) => new Promise((resolve, reject) => {
  const id = ++seq
  const timer = setTimeout(() => reject(new Error(`timeout: ${method}`)), 8000)
  pending.set(id, (msg) => { clearTimeout(timer); resolve(msg) })
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
})

const call = async (name, args) => {
  const r = await rpc('tools/call', { name, arguments: args })
  if (r.error) throw new Error(r.error.message)
  return r.result.content[0].text
}

async function main() {
  console.log('[mcp] 接口回归（真实 stdio 进程）\n')

  const init = await rpc('initialize', {})
  ok(init.result?.serverInfo?.name === 'agent-memory', 'initialize 返回 serverInfo', init.result?.serverInfo?.version)
  ok(typeof init.result?.instructions === 'string' && init.result.instructions.includes('recall'), 'initialize 返回 instructions', init.result?.instructions?.slice(0, 40))

  const list = await rpc('tools/list', {})
  const tools = (list.result?.tools || []).map((t) => t.name)
  ok(tools.includes('remember') && tools.includes('recall'), 'tools/list 含 remember / recall', tools.join(', '))
  ok(tools.includes('explain_recall'), 'tools/list 含 explain_recall')

  const recallSchema = (list.result?.tools || []).find((t) => t.name === 'recall')?.inputSchema || {}
  const props = recallSchema.properties || {}
  ok(Array.isArray(props.strategy?.enum) && props.strategy.enum.join(',') === 'lex,graph,hybrid',
    'recall 暴露 strategy 枚举', (props.strategy?.enum || []).join(','))
  ok(props.explain?.type === 'boolean', 'recall 暴露 explain 开关')

  await call('remember', { text: '扫描版合同：甲方某某公司，金额 128000 元整', kind: 'fact', importance: 0.9 })
  await call('remember', { text: '合同模板下载链接在共享盘，金额字段要留空', kind: 'note' })

  const lex = await call('recall', { query: '合同 金额', strategy: 'lex', limit: 5 })
  ok(lex.startsWith('1. '), 'strategy=lex 正常返回', lex.split('\n')[0])

  const graph = await call('recall', { query: '合同 金额', strategy: 'graph', limit: 5 })
  ok(graph.startsWith('1. '), 'strategy=graph 正常返回', graph.split('\n')[0])

  const hybrid = await call('recall', { query: '合同 金额', strategy: 'hybrid', limit: 5 })
  ok(hybrid.startsWith('1. '), 'strategy=hybrid 正常返回', hybrid.split('\n')[0])

  const explained = JSON.parse(await call('recall', { query: '合同 金额', strategy: 'hybrid', limit: 5, explain: true }))
  ok(Array.isArray(explained) && explained.length > 0, 'explain=true 返回 JSON 数组', `hits=${explained.length}`)
  const first = explained[0] || {}
  ok(first.parts && typeof first.parts.lexical === 'number' && typeof first.parts.graph === 'number',
    '每条带打分拆解 parts（词法/衰减/重要性/图）', JSON.stringify(first.parts))
  ok(Array.isArray(first.matchedTerms) && first.matchedTerms.length > 0,
    '每条带命中词 matchedTerms', JSON.stringify((first.matchedTerms || []).slice(0, 2)))

  const why = await call('explain_recall', { query: '合同 金额', limit: 3 })
  ok(/命中词/.test(why) && /词法/.test(why) && /为什么|命中/.test(why), 'explain_recall 给出可读解释', why.split('\n')[0])

  let badStrategyErr = ''
  try {
    await call('recall', { query: '合同', strategy: 'bogus' })
  } catch (e) {
    badStrategyErr = e.message
  }
  ok(/invalid strategy/i.test(badStrategyErr), '非法 strategy 返回错误而不是静默降级', badStrategyErr.slice(0, 60))

  child.kill()
  await new Promise((r) => child.on('close', r))
  fs.rmSync(tmp, { recursive: true, force: true })

  if (fail === 0) {
    console.log(`\n[mcp] 通过 ${pass} 项`)
    return
  }
  console.log(`\n[mcp] 通过 ${pass} 项，失败 ${fail} 项`)
  if (stderr.length) console.log('stderr:', stderr.join('').slice(0, 500))
  process.exitCode = 1
}

main().catch((e) => {
  console.error('[mcp] 回归脚本出错：' + e.message)
  if (stderr.length) console.error(stderr.join('').slice(0, 500))
  process.exit(1)
})
