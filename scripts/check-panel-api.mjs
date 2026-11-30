#!/usr/bin/env node
/**
 * check-panel-api.mjs — 面板召回策略 / 解释接口回归（零依赖，起一个真实 server.js）
 *
 * 钉住：
 *   1. /recall?strategy=lex|graph|hybrid 三种策略都能出结果，且 why 文案里能看到对应因子；
 *   2. /explain 对词法命中返回 parts + matchedTerms（词法/衰减/重要性/图 + 命中词权重）；
 *   3. /explain 对「图/激活臂召回、没有词面重叠」的片段，回退解释节点本身而不是报找不到。
 *
 * 用法：node scripts/check-panel-api.mjs
 * 退出码：0 全过 / 1 有失败
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-api-'))
const PORT = 18000 + Math.floor(Math.random() * 900)

let pass = 0
let fail = 0
const ok = (cond, label, detail = '') => {
  if (cond) { pass += 1; console.log(`  ✅ ${label}${detail ? '  → ' + detail : ''}`) }
  else { fail += 1; console.log(`  ❌ ${label}${detail ? '  → ' + detail : ''}`) }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
  cwd: ROOT,
  env: {
    ...process.env,
    MEMORY_NEBULA_PORT: String(PORT),
    MEMORY_NEBULA_DATA_DIR: tmp,
    MEMORY_NEBULA_DISABLE_HINDSIGHT: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let stderr = ''
child.stderr.on('data', (d) => { stderr += String(d) })

const base = `http://127.0.0.1:${PORT}`

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(base + '/healthz')
      if (r.ok) return true
    } catch { /* 还没起来 */ }
    await sleep(250)
  }
  return false
}

async function postJson(url, body) {
  const r = await fetch(base + url, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: Buffer.from(JSON.stringify(body), 'utf8'),
  })
  return r.json()
}

async function getJson(url) {
  const r = await fetch(base + url)
  const j = await r.json()
  return { status: r.status, ...j }
}

const q = encodeURIComponent('合同 金额')

async function main() {
  console.log('[panel-api] 召回策略 / 解释接口回归（真实 server.js）\n')
  const ready = await waitReady()
  if (!ready) throw new Error('server 没起来：' + stderr.slice(0, 300))

  for (const text of [
    '扫描版合同：甲方某某公司，金额 128000 元整，期限 2026-12-01 至 2027-05-31',
    '合同模板下载链接在共享盘，金额字段要留空',
    '记忆星云面板端口 8898，数据目录在 ~/.dsh/memory-nebula-data',
  ]) {
    const r = await postJson('/remember', { text })
    if (!r.id) throw new Error('remember 失败: ' + JSON.stringify(r).slice(0, 200))
  }

  const lex = await getJson(`/recall?q=${q}&strategy=lex`)
  ok(lex.status === 200 && lex.strategy === 'lex', 'strategy=lex 返回策略字段', `n=${(lex.results || []).length}`)
  ok((lex.results || []).length > 0, 'lex 有结果')
  ok((lex.results || []).every((r) => r.arm === 'lex'), 'lex 结果的 arm 标为 lex')
  ok(/词法/.test(lex.results?.[0]?.why || ''), 'lex 的 why 含词法因子', lex.results?.[0]?.why)

  const graph = await getJson(`/recall?q=${q}&strategy=graph`)
  ok(graph.strategy === 'graph' && (graph.results || []).length > 0, 'strategy=graph 有结果', `n=${(graph.results || []).length}`)
  ok(/图权重/.test(graph.results?.[0]?.why || ''), 'graph 的 why 含图权重因子', graph.results?.[0]?.why)
  ok(graph.meta?.arms?.graph > 0, 'graph 的 arms 统计被点亮', JSON.stringify(graph.meta?.arms))

  const hybrid = await getJson(`/recall?q=${q}&strategy=hybrid`)
  ok(hybrid.strategy === 'hybrid' && (hybrid.results || []).length > 0, 'strategy=hybrid 有结果', `n=${(hybrid.results || []).length}`)

  const lexId = lex.results[0].id
  const ex = await getJson(`/explain?q=${q}&id=${encodeURIComponent(lexId)}&strategy=lex`)
  ok(ex.found === true && ex.parts && typeof ex.parts.lexical === 'number', '/explain 返回打分拆解', JSON.stringify(ex.parts))
  ok(Array.isArray(ex.matchedTerms) && ex.matchedTerms.length > 0, '/explain 返回命中词', JSON.stringify((ex.matchedTerms || []).slice(0, 2)))
  ok(/命中词/.test(ex.why || ''), '/explain 的 why 可读', ex.why)

  // hybrid 片段如果是图/激活臂召回、与 query 无词面重叠 → 回退解释节点本身
  const hybridId = hybrid.results[0].id
  const ex2 = await getJson(`/explain?q=${q}&id=${encodeURIComponent(hybridId)}&strategy=hybrid`)
  ok(ex2.found === true, 'hybrid 片段也能解释（词法命中或节点回退）', ex2.found ? 'found' : ex2.reason)

  const miss = await getJson(`/explain?q=${q}&id=nope&strategy=lex`)
  ok(miss.found === false && /候选集/.test(miss.reason || ''), '不存在的 id 返回 found=false + 原因', String(miss.reason || '').slice(0, 40))

  child.kill()
  await new Promise((r) => child.on('close', r))
  fs.rmSync(tmp, { recursive: true, force: true })

  if (fail === 0) { console.log(`\n[panel-api] 通过 ${pass} 项`); return }
  console.log(`\n[panel-api] 通过 ${pass} 项，失败 ${fail} 项`)
  if (stderr) console.log('stderr:', stderr.slice(0, 400))
  process.exitCode = 1
}

main().catch(async (e) => {
  console.error('[panel-api] 回归脚本出错：' + e.message)
  if (stderr) console.error(stderr.slice(0, 400))
  try { child.kill() } catch { /* ignore */ }
  fs.rmSync(tmp, { recursive: true, force: true })
  process.exit(1)
})
