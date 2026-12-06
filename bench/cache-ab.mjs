#!/usr/bin/env node
/**
 * Prompt Cache A/B benchmark.
 *
 * 目标：用同一段静态前缀，对比「无动态记忆」「记忆追加末尾」「记忆插到前缀前」
 * 三种拼法的 cached_tokens，验证记忆召回应该放在消息尾部还是前缀里。
 *
 * 只使用 Node 内置 fetch，不依赖本项目引擎，也不会读写记忆库。
 *
 * 用法：
 *   DEEPSEEK_API_KEY=sk-... node bench/cache-ab.mjs
 *   DEEPSEEK_API_KEY=sk-... npm run bench:cache
 *   DEEPSEEK_API_KEY=sk-... node bench/cache-ab.mjs --json
 *   DEEPSEEK_API_KEY=sk-... node bench/cache-ab.mjs --fresh   # 加随机 nonce，强制冷缓存
 */

const key = process.env.DEEPSEEK_API_KEY || ''
if (!key) {
  console.error('缺少 DEEPSEEK_API_KEY 环境变量。不要把 key 写进脚本或提交到仓库。')
  process.exit(2)
}

const argv = process.argv.slice(2)
function arg(name, fallback) {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : fallback
}
const baseUrl = arg('--base-url', 'https://api.deepseek.com').replace(/\/+$/, '')
const model = arg('--model', 'deepseek-chat')
const prefixLines = Math.max(10, Math.min(1000, Number(arg('--prefix-lines', 180)) || 180))
const fresh = argv.includes('--fresh')
const json = argv.includes('--json')
const waitMs = Math.max(0, Number(arg('--wait-ms', 1200)) || 0)

const staticLines = []
if (fresh) staticLines.push(`运行标识 ${new Date().toISOString()}-${Math.random().toString(16).slice(2)}`)
for (let i = 0; i < prefixLines; i++) {
  staticLines.push(`静态规则 ${i}: 项目代号 NEBULA-${i}，路径 E:/demo/${i}，约束 K${i} 必须保持不变。`)
}
const prefix = staticLines.join('\n')
const question = '只回复 OK，不要解释。'
const memory = '项目代号是 NEBULA-42。'

function usageOf(j) {
  const u = j.usage || {}
  const cached = Number(u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens ?? 0)
  const prompt = Number(u.prompt_tokens || 0)
  const miss = Number(u.prompt_cache_miss_tokens ?? Math.max(0, prompt - cached))
  return {
    prompt_tokens: prompt,
    cached_tokens: cached,
    cache_miss_tokens: miss,
    completion_tokens: Number(u.completion_tokens || 0),
    cache_hit_rate: prompt ? Number((cached / prompt * 100).toFixed(1)) : 0,
  }
}

async function call(label, system, user) {
  const started = Date.now()
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      max_tokens: 1,
      temperature: 0,
    }),
    signal: AbortSignal.timeout(90000),
  })
  const body = await res.json()
  if (!res.ok) throw new Error(`${label}: HTTP ${res.status} ${JSON.stringify(body.error || body)}`)
  const usage = usageOf(body)
  return { label, ...usage, ms: Date.now() - started }
}

const rows = []
async function run(label, fn) {
  const row = await fn(label)
  rows.push(row)
  if (!json) {
    console.log(
      `${row.label.padEnd(22)} prompt=${String(row.prompt_tokens).padStart(5)} ` +
      `cached=${String(row.cached_tokens).padStart(5)} miss=${String(row.cache_miss_tokens).padStart(4)} ` +
      `hit=${String(row.cache_hit_rate).padStart(5)}% ${row.ms}ms`,
    )
  }
  if (waitMs) await new Promise((r) => setTimeout(r, waitMs))
  return row
}

async function main() {
  if (!json) console.log(`model=${model} base=${baseUrl} prefixLines=${prefixLines} fresh=${fresh}\n`)
  await run('cold', (label) => call(label, prefix, question))
  await run('off', (label) => call(label, prefix, question))
  await run('on-append', (label) => call(label, prefix, `${question}\n\n[记忆参考]\n${memory}`))
  await run('on-system-tail', (label) => call(label, `${prefix}\n\n[记忆参考]\n${memory}`, question))
  await run('on-prefix-before-static', (label) => call(label, `[记忆参考]\n${memory}\n\n${prefix}`, question))
  if (json) console.log(JSON.stringify({ model, baseUrl, prefixLines, fresh, rows }, null, 2))
}

main().catch((e) => {
  console.error(e.message)
  process.exit(1)
})
