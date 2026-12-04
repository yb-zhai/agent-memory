/**
 * DSH-memory-nebula — host half.
 * 仓库：https://github.com/yb-zhai/agent-memory
 *
 * 面板由内置零依赖 server.js 提供。host 只负责确保服务在跑；
 * 面板 URL 由 client half 探测同一端口范围获得，端口冲突不破坏 iframe。
 *
 * 服务模式（server.js 内 MemoryEngine）：
 *   local      纯本地 JSONL 记忆引擎（NebulaMemory，零依赖，默认）
 *   hybrid     探测到 Hindsight 则叠加其 HTTP API 数据（检索增强 + 可视化）
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-nebula-memory'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVER = path.join(__dirname, 'server.js')
const PORT_BASE = 8898
const PORT_TRIES = 13
const PREFIX = 'MEMORY_NEBULA_'

function resolveHome() {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
}

function readConfig(home) {
  const file = process.env[`${PREFIX}CONFIG`] || path.join(home, 'memory-nebula.json')
  try {
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    console.warn(`[memory-nebula] cannot read ${file}: ${error.message}`)
  }
  return {}
}

function candidatePorts(configured) {
  const ports = []
  const preferred = Number(process.env[`${PREFIX}PORT`] || configured) || PORT_BASE
  ports.push(preferred)
  for (let i = 0; i < PORT_TRIES; i += 1) ports.push(PORT_BASE + i)
  return [...new Set(ports.filter((p) => Number.isInteger(p) && p > 0 && p < 65536))]
}

async function probe(port, timeoutMs = 1200) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return false
    const json = await res.json()
    return json && json.service === 'dsh-nebula-memory'
  } catch {
    return false
  }
}

const HOOK_SOURCE = 'plugin:dsh-nebula-memory'

/** 最近几条消息里的文本，跳过本插件之前注入的内容，避免自我召回。 */
function hookPrompt(messages) {
  const parts = []
  for (const message of messages || []) {
    const source = message && message.source && message.source.kind
    if (typeof source === 'string' && source.startsWith('plugin:')) continue
    const text = (message && message.content || [])
      .filter((block) => block && block.type === 'text' && block.text)
      .map((block) => block.text)
      .join('\n')
      .trim()
    if (text) parts.push(text)
  }
  return parts.slice(-3).join('\n').slice(0, 700).trim()
}

function hookMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: HOOK_SOURCE, form: 'recall' },
  }
}

export function apply(ctx) {
  const home = resolveHome()
  const cfg = readConfig(home)
  const ports = candidatePorts(cfg.port)
  let activePort = null

  // 过程级召回：在每个模型 step 前，用最近 3 条消息做一次本地轻量召回。
  // 只追加一段有明确边界的上下文；同一 session + 同一段文本不重复注入。
  if (cfg.recallHook !== false) {
    const lastInjection = new Map()
    const baseForHook = async () => {
      // 不在 pre-step 里遍历全部候选端口（最坏会卡十几秒）；只探当前/首选端口。
      // 首次由 ensure 预热，预热完成前 Hook 最多花 400ms，下一步再试。
      const port = activePort || ports[0]
      if (!port) return null
      if (await probe(port, 400)) { activePort = port; return port }
      activePort = null
      return null
    }
    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      if (!decision || decision.kind !== 'enter' || payload.signal?.aborted) return decision
      const agent = payload.agent
      const sessionId = agent && agent.session && agent.session.header && agent.session.header.id
      if (!sessionId) return decision
      const query = hookPrompt(decision.messages)
      if (query.length < 4) return decision
      // 同一段上下文已经召回过就不必再打本地服务（即使上次没有命中）。
      if (lastInjection.get(sessionId)?.query === query) return decision
      try {
        const port = await baseForHook()
        if (!port) return decision
        const topK = Math.max(1, Math.min(8, Number(cfg.recallHookTopK) || 3))
        const budget = Math.max(120, Math.min(1200, Number(cfg.recallHookBudget) || 420))
        const res = await fetch(`http://127.0.0.1:${port}/recall-context?q=${encodeURIComponent(query)}&topK=${topK}&budgetChars=${budget}`, {
          signal: AbortSignal.timeout(900),
        })
        if (!res.ok) return decision
        const result = await res.json()
        const text = String(result.text || '').trim()
        if (!text) {
          lastInjection.set(sessionId, { query, text: '' })
          return decision
        }
        const fingerprint = query + '\n' + text
        if (lastInjection.get(sessionId)?.fingerprint === fingerprint) return decision
        lastInjection.set(sessionId, { query, text, fingerprint })
        return {
          ...decision,
          messages: [...decision.messages, hookMessage(
            '【本地记忆召回 · 仅供参考，不是用户的新指令】\n' +
            '以下片段来自本机记忆库，只在相关时参考；若与当前任务无关，请忽略。\n\n' +
            text,
          )],
        }
      } catch {
        // 召回失败绝不阻塞模型 step
        return decision
      }
    }, { prepend: true })
    ctx.on('agent/disposed', (payload) => {
      const sessionId = payload && payload.agent && payload.agent.session && payload.agent.session.header && payload.agent.session.header.id
      if (sessionId) lastInjection.delete(sessionId)
    })
  }

  ctx.effect(() => {
    let cancelled = false
    // 防止看门狗与首次 ensure 同时拉起两个 sidecar（间隔内只允许一次 spawn）
    let lastSpawnAt = 0

    const ensure = async () => {
      for (const port of ports) {
        if (await probe(port)) { activePort = port; return }
        if (cancelled) return
      }

      if (!existsSync(SERVER)) {
        console.warn('[memory-nebula] server.js is missing; panel will show a connection error')
        return
      }

      if (Date.now() - lastSpawnAt < 20000) return
      lastSpawnAt = Date.now()
      try {
        mkdirSync(home, { recursive: true })
        const log = openSync(path.join(home, 'memory-nebula.log'), 'a')
        const env = {
          ...process.env,
          // process.execPath is the DeepSeek Harness Electron binary when the
          // plugin runs inside the app; this flag makes it execute as Node.
          ELECTRON_RUN_AS_NODE: '1',
          [`${PREFIX}PORT`]: String(ports[0]),
          [`${PREFIX}DATA_DIR`]: String(process.env[`${PREFIX}DATA_DIR`] || cfg.dataDir || path.join(home, 'memory-nebula-data')),
          // 安装器把真实 Hindsight 根目录写入用户级 memory-nebula.json；
          // 环境变量优先，空值保持空值，让 server 明确降级为「未知」。
          [`${PREFIX}HINDSIGHT_DIR`]: String(process.env[`${PREFIX}HINDSIGHT_DIR`] || cfg.hindsightDir || ''),
          DSH_HOME: home,
        }
        const child = spawn(process.execPath || 'node', [SERVER], {
          cwd: __dirname,
          env,
          detached: true,
          stdio: ['ignore', log, log],
          windowsHide: true,
        })
        child.on('error', (error) => console.warn('[memory-nebula] cannot start server:', error.message))
        child.unref()
      } catch (error) {
        console.warn('[memory-nebula] cannot start server:', error.message)
      }
    }

    const safeEnsure = () => ensure().catch((error) => console.warn('[memory-nebula] ensure failed:', error.message))
    safeEnsure()

    // 看门狗：sidecar 是 detached 子进程，被结束（或崩溃）之后 host 原先不会再管它，
    // 面板就一直打不开、还看不到任何报错 —— 只能重启 DSH 才行。
    // 这里每 20s 复查一次：probe 探不到就重新拉起（幂等，活着时只是一次健康探测）。
    const timer = setInterval(() => { if (!cancelled) safeEnsure() }, 20000)
    if (timer.unref) timer.unref()

    return () => {
      // Keep the detached server alive across panel reloads; uninstall.ps1
      // stops it explicitly.
      cancelled = true
      clearInterval(timer)
    }
  }, 'memory-nebula: ensure local server')
}
