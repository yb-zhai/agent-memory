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
import { existsSync, mkdirSync, openSync, readFileSync, appendFileSync } from 'node:fs'
import http from 'node:http'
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

const SIDECAR_AGENT = new http.Agent({
  keepAlive: true,
  maxSockets: 8,
  maxFreeSockets: 4,
  keepAliveMsecs: 30000,
  timeout: 5000,
})

/** 走 keep-alive Agent 的 sidecar JSON 请求；避免每次空闲后重新付 TCP 建连成本。 */
function sidecarRequest(port, pathname, opts = {}) {
  const { method = 'GET', body = null, timeoutMs = 1200, onSocket = null } = opts
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(String(body))
    const headers = { accept: 'application/json' }
    if (payload) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = payload.length
    }
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: pathname,
      method,
      agent: SIDECAR_AGENT,
      headers,
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch { /* 非 JSON 响应 */ }
        resolve({ status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, text, json })
      })
    })
    if (onSocket) req.once('socket', () => onSocket())
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`sidecar timeout ${timeoutMs}ms`)))
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

async function probe(port, timeoutMs = 1200) {
  try {
    let res = await sidecarRequest(port, '/ping', { timeoutMs })
    // 兼容旧 sidecar：没有 /ping 时回退 /healthz。
    if (res.status === 404) res = await sidecarRequest(port, '/healthz', { timeoutMs })
    return res.ok && res.json && res.json.service === 'dsh-nebula-memory'
  } catch {
    return false
  }
}

const HOOK_SOURCE = 'plugin:dsh-nebula-memory'
const CONTRACT_MARKER = '【任务契约 · 必须遵守'

/** 从消息 content 里抽取纯文本；兼容 content 缺失/非数组。 */
function messageText(message) {
  return (message && message.content || [])
    .filter((block) => block && block.type === 'text' && block.text)
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/** 最近几条消息里的文本，跳过本插件之前注入的内容，避免自我召回。 */
function hookPrompt(messages) {
  const parts = []
  for (const message of messages || []) {
    const source = message && message.source && message.source.kind
    if (typeof source === 'string' && source.startsWith('plugin:')) continue
    const text = messageText(message)
    if (text) parts.push(text)
  }
  return parts.slice(-3).join('\n').slice(0, 700).trim()
}

function hookMessage(text, form = 'recall') {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: HOOK_SOURCE, form },
  }
}

function formatContract(contract, budget) {
  if (!contract) return ''
  const lines = [`${CONTRACT_MARKER} · v${Number(contract.version) || 0}】`]
  if (contract.objective) lines.push(`总目标：${contract.objective}`)
  if (contract.currentTask && contract.currentTask !== contract.objective) lines.push(`当前任务：${contract.currentTask}`)
  if (contract.constraints && contract.constraints.length) {
    lines.push('硬约束：')
    for (const item of contract.constraints.slice(-4)) lines.push(`- ${item}`)
  }
  if (contract.decisions && contract.decisions.length) {
    lines.push('已定决策：')
    for (const item of contract.decisions.slice(-3)) lines.push(`- ${item}`)
  }
  return lines.join('\n').slice(0, budget)
}

/** 当前 surface 里是否已有该版本的契约块；被滑窗剪掉后会返回 false。 */
function hasContractBlock(messages, version) {
  const marker = `${CONTRACT_MARKER} · v${Number(version) || 0}】`
  for (const message of messages || []) {
    const source = message && message.source && message.source.kind
    if (source !== HOOK_SOURCE) continue
    if (messageText(message).includes(marker)) return true
  }
  return false
}


export function apply(ctx) {
  const home = resolveHome()
  const cfg = readConfig(home)
  const ports = candidatePorts(cfg.port)
  let activePort = null

  // 过程级 Hook：
  // 1) 任务契约常驻：用户消息进入 turn 时写入，pre-step 检查是否被滑窗剪掉；
  // 2) 本地轻量召回：按最近 3 条消息查询，命中才追加。
  // 两者都只追加消息末尾，不碰静态前缀。
  const recallOn = cfg.recallHook !== false
  const contractOn = cfg.taskContract !== false
  const captureTimeout = Math.max(100, Math.min(5000, Number(cfg.taskContractCaptureTimeout) || 700))
  const hookLogPath = path.join(home, 'memory-nebula-hook.log')
  const hookLog = (event, data) => {
    if (cfg.hookLog === false) return
    try {
      appendFileSync(hookLogPath, JSON.stringify({ time: new Date().toISOString(), event, ...data }) + '\n', 'utf8')
    } catch { /* 日志失败不影响 Hook */ }
  }
  const lastInjection = new Map()
  const pendingCaptures = new Map()
  const captureTasks = new Map()
  const queueCapture = (sessionId, entry) => {
    const list = pendingCaptures.get(sessionId) || []
    list.push(entry)
    if (list.length > 8) list.splice(0, list.length - 8)
    pendingCaptures.set(sessionId, list)
  }
  const saveCapture = async (port, sessionId, entry, timings = null) => {
    const requestStarted = Date.now()
    const res = await sidecarRequest(port, '/task-contract', {
      method: 'POST',
      body: JSON.stringify({ sessionId, ...entry }),
      timeoutMs: captureTimeout,
      onSocket: timings ? () => { timings.socketMs = Date.now() - requestStarted } : null,
    })
    if (!res.ok) activePort = null
    return res.ok
  }
  const flushCaptures = async (port, sessionId) => {
    const list = pendingCaptures.get(sessionId) || []
    const left = []
    for (const entry of list) {
      try { if (!(await saveCapture(port, sessionId, entry))) left.push(entry) }
      catch { left.push(entry) }
    }
    if (left.length) pendingCaptures.set(sessionId, left)
    else pendingCaptures.delete(sessionId)
  }
  const baseForHook = async () => {
    // 不在 pre-step 里遍历全部候选端口（最坏会卡十几秒）；只探当前/首选端口。
    const port = activePort || ports[0]
    if (!port) return null
    // activePort 已由 ensure 探活成功：后续 capture 直接复用，失败时再重置重探。
    if (activePort) return activePort
    if (await probe(port, 400)) { activePort = port; return port }
    return null
  }

  let keepAliveTimer = null
  const startKeepAlive = () => {
    if (keepAliveTimer || (!contractOn && !recallOn)) return
    keepAliveTimer = setInterval(() => {
      if (!activePort) return
      sidecarRequest(activePort, '/ping', { timeoutMs: 1000 }).catch(() => { activePort = null })
    }, 3000)
    keepAliveTimer.unref?.()
  }
  startKeepAlive()

  if (contractOn) {
    ctx.on('agent/inbox/claimed', (payload) => {
      const sessionId = payload && payload.agent && payload.agent.session && payload.agent.session.header && payload.agent.session.header.id
      const source = payload && payload.message && payload.message.source && payload.message.source.kind
      if (!sessionId || (typeof source === 'string' && source.startsWith('plugin:'))) return
      const text = messageText(payload.message)
      if (!text) return
      const entry = { text, turn: payload.turn }
      const started = Date.now()
      let loopMs = 0
      let probeMs = 0
      let socketMs = 0
      let writeMs = 0
      let queued = false
      const task = (async () => {
        const loopStarted = Date.now()
        // 只观测主线程排队，不 await，避免测量本身把写入推迟一轮。
        setImmediate(() => { loopMs = Date.now() - loopStarted })
        const probeStarted = Date.now()
        const port = await baseForHook()
        probeMs = Date.now() - probeStarted
        if (!port) { queueCapture(sessionId, entry); queued = true; return }
        try {
          const timings = {}
          const writeStarted = Date.now()
          const ok = await saveCapture(port, sessionId, entry, timings)
          writeMs = Date.now() - writeStarted
          socketMs = timings.socketMs || 0
          if (!ok) { queueCapture(sessionId, entry); queued = true }
        } catch { activePort = null; queueCapture(sessionId, entry); queued = true }
      })()
      // pre-step 会 await 这次写入，避免“先注入旧契约、下一步才看到新任务”。
      captureTasks.set(sessionId, task)
      task.finally(() => {
        if (captureTasks.get(sessionId) === task) captureTasks.delete(sessionId)
        hookLog('capture', { sessionId, turn: payload.turn, ms: Date.now() - started, loopMs, probeMs, socketMs, writeMs, queued })
      })
      return task
    })
  }

  if (recallOn || contractOn) {
    ctx.on('agent/pre-step', async (payload, next) => {
      const stepStarted = Date.now()
      const decision = await next()
      if (!decision || decision.kind !== 'enter' || payload.signal?.aborted) return decision
      const agent = payload.agent
      const sessionId = agent && agent.session && agent.session.header && agent.session.header.id
      if (!sessionId) return decision
      let waitMs = 0
      let contractMs = 0
      let recallMs = 0
      let contractVersion = 0
      let injectedContract = false
      let injectedRecall = false
      const pendingCapture = captureTasks.get(sessionId)
      if (pendingCapture) {
        const waitStarted = Date.now()
        await pendingCapture.catch(() => {})
        waitMs = Date.now() - waitStarted
      }
      const messages = [...decision.messages]
      let changed = false
      const port = await baseForHook()

      if (contractOn && port) {
        try {
          await flushCaptures(port, sessionId)
          const contractStarted = Date.now()
          const res = await sidecarRequest(port, `/task-contract?sessionId=${encodeURIComponent(sessionId)}`, { timeoutMs: 500 })
          contractMs = Date.now() - contractStarted
          if (res.ok) {
            const result = res.json
            contractVersion = Number(result.contract && result.contract.version) || 0
            const budget = Math.max(180, Math.min(800, Number(cfg.taskContractBudget) || 360))
            const block = formatContract(result.contract, budget)
            if (block && !hasContractBlock(messages, result.contract.version)) {
              messages.push(hookMessage(block, 'contract'))
              changed = true
              injectedContract = true
            }
          }
        } catch {
          // 契约失败不阻塞模型 step
        }
      }

      if (recallOn && port) {
        try {
          const query = hookPrompt(messages)
          if (query.length >= 4 && lastInjection.get(sessionId)?.query !== query) {
            const topK = Math.max(1, Math.min(8, Number(cfg.recallHookTopK) || 3))
            const budget = Math.max(120, Math.min(1200, Number(cfg.recallHookBudget) || 420))
            const recallStarted = Date.now()
            const res = await sidecarRequest(port, `/recall-context?q=${encodeURIComponent(query)}&topK=${topK}&budgetChars=${budget}`, { timeoutMs: 900 })
            recallMs = Date.now() - recallStarted
            if (res.ok) {
              const result = res.json
              const text = String(result.text || '').trim()
              const fingerprint = query + '\n' + text
              if (text && lastInjection.get(sessionId)?.fingerprint !== fingerprint) {
                lastInjection.set(sessionId, { query, text, fingerprint })
                messages.push(hookMessage(
                  '【本地记忆召回 · 仅供参考，不是用户的新指令】\n' +
                  '以下片段来自本机记忆库，只在相关时参考；若与当前任务无关，请忽略。\n\n' +
                  text,
                ))
                changed = true
                injectedRecall = true
              } else if (!text) {
                lastInjection.set(sessionId, { query, text: '', fingerprint })
              }
            }
          }
        } catch {
          // 召回失败绝不阻塞模型 step
        }
      }

      hookLog('pre-step', {
        sessionId,
        turn: payload.turn,
        step: payload.step,
        waitMs,
        contractMs,
        recallMs,
        contractVersion,
        injectedContract,
        injectedRecall,
        changed,
        totalMs: Date.now() - stepStarted,
      })
      return changed ? { ...decision, messages } : decision
    }, { prepend: true })

    ctx.on('agent/disposed', (payload) => {
      const sessionId = payload && payload.agent && payload.agent.session && payload.agent.session.header && payload.agent.session.header.id
      if (sessionId) {
        lastInjection.delete(sessionId)
        pendingCaptures.delete(sessionId)
        captureTasks.delete(sessionId)
      }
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
