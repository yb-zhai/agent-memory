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

// 工具注册需要宿主 tools 服务。Cordis 在服务就绪后才会调用 apply；
// 没有这条声明时 ctx.tools 可能为 undefined。
export const inject = ['tools']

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
  let keepAliveMisses = 0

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
    // sidecar 同步写盘/压缩时会短暂阻塞：探活给足 3 秒，失败再重试一次，
    // 避免一次超时就判定「未就绪」。
    if (await probe(port, 3000)) { activePort = port; keepAliveMisses = 0; return port }
    await new Promise((resolve) => setTimeout(resolve, 300))
    if (await probe(port, 3000)) { activePort = port; keepAliveMisses = 0; return port }
    return null
  }

  let keepAliveTimer = null
  const startKeepAlive = () => {
    if (keepAliveTimer || (!contractOn && !recallOn)) return
    keepAliveTimer = setInterval(() => {
      const port = activePort
      if (!port) return
      // 单次超时不等于服务消失：连续 3 次失败才清缓存端口，避免忙时误判。
      probe(port, 3000).then((ok) => {
        if (ok) { keepAliveMisses = 0; return }
        keepAliveMisses += 1
        if (keepAliveMisses >= 3 && activePort === port) activePort = null
      })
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
        if (await probe(port, 3000)) { activePort = port; keepAliveMisses = 0; return }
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

  registerMemoryTools(ctx, { cfg, baseForHook, hookLog })
}

// agentId 缺省值：显式参数优先；不填时读环境变量。private 记忆仅同 agentId 可见。
function resolveAgentId(v) {
  if (v != null && String(v) !== '') return String(v)
  const fallback = process.env.NEBULA_AGENT_ID || process.env.MEMORY_NEBULA_AGENT_ID
  return fallback != null && String(fallback) !== '' ? String(fallback) : undefined
}

/**
 * 把记忆库注册成模型可调用的工具。
 *
 * 为什么必须走工具：面板只是给人看的可视化。在此之前插件只在 pre-step 里
 * 把召回内容追加成一条 role=user 的消息，模型既不知道有记忆库，也没有任何
 * 主动写入/检索的入口 —— 用户问「我的记忆库在哪」时，DSH 里找不到任何东西。
 *
 * 实现选择：
 *   - 走 sidecar 的 HTTP 路由，而不是 import ./lib/engine.mjs。
 *     sidecar 是长驻进程、持有真实记忆库（与面板同一份数据）；在 host 里再起
 *     一个引擎实例会和它抢同一个数据目录。
 *   - 直接传普通对象给 ctx.tools.register，不 import @deepseek-ai/dsh-tools。
 *     宿主只做结构校验（检查 output.schema / output.render），不需要 ToolDefinition
 *     的运行时身份。这样插件保持零宿主依赖，避免装出第二份 dsh-tools 实例
 *     （见 DSHN 工作区硬规则：插件不得 import @deepseek-ai/* 宿主包）。
 * @param ctx - cordis 上下文，需已注入 tools 服务。
 * @param hooks - 服务定位与日志依赖。
 */

function registerMemoryTools(ctx, { cfg, baseForHook, hookLog }) {
  if (cfg.tools === false) return
  if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') {
    console.warn('[memory-nebula] tools service unavailable; memory tools not registered')
    return
  }
  // 工具失败时给出可读原因，而不是把 undefined 交给模型。
  const call = async (route, { method = 'GET', body = null, timeoutMs = 5000 } = {}) => {
    const port = await baseForHook()
    if (!port) throw new Error('记忆服务未就绪（面板打不开时通常也是此原因）；请稍后重试')
    const res = await sidecarRequest(port, route, { method, body: body == null ? null : JSON.stringify(body), timeoutMs })
    if (!res.ok) {
      const detail = (res.json && res.json.error) || `HTTP ${res.status}`
      throw new Error(`记忆服务返回错误：${detail}`)
    }
    return res.json || {}
  }
  // 统一的失败兜底：工具抛错会让整个 step 报错，这里降级为可读文本。
  const guard = (fn) => async (args, exec) => {
    try {
      return await fn(args || {}, exec)
    } catch (error) {
      hookLog('tool-error', { error: error.message })
      throw error
    }
  }

  const objectParameters = (properties, required) => ({
    type: 'object',
    properties,
    ...(required === undefined ? {} : { required }),
  })

  const definitions = [
    {
      name: 'memory_remember',
      description: '写入一条长期记忆（本地记忆库，跨会话保留）。适合记录用户偏好、项目约定、重要事实；琐碎临时信息不要写。importance=1 表示永久置顶，不受时间衰减。scope=private 时仅同 agentId 可见（调试过程/临时结论用）；scope 缺省 shared。',
      parameters: objectParameters({
        text: { type: 'string', description: '要记住的内容' },
        kind: { type: 'string', enum: ['episode', 'fact', 'note', 'profile'], description: '记忆类型，默认 episode' },
        importance: { type: 'number', description: '重要性 0~1，1.0 = 永久置顶' },
        tags: { type: 'array', description: '标签', items: { type: 'string' } },
        scope: { type: 'string', enum: ['shared', 'private'], description: '可见性：shared（默认，所有端可见）或 private（仅同 agentId 可见）' },
        agentId: { type: 'string', description: '本端 agent 标识（如 dsh）。private 仅同 agentId 可见；不填时用环境变量 NEBULA_AGENT_ID（若已配置）' },
      }, ['text']),
      outputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string' },
          deduped: { type: 'boolean' },
        },
      },
      render: (value) => [{
        type: 'text',
        text: value.deduped ? `已存在相同记忆（未重复写入）：${value.id}` : `已记住：${value.id}`,
      }],
      execute: guard(async (args) => {
        const input = { text: String(args.text || '').trim() }
        if (!input.text) throw new Error('text 不能为空')
        if (args.kind) input.kind = String(args.kind)
        if (args.importance != null) input.importance = Number(args.importance)
        if (Array.isArray(args.tags)) input.tags = args.tags.map(String)
        const scope = args.scope ? String(args.scope) : undefined
        const agentId = resolveAgentId(args.agentId)
        if (scope === 'private' && !agentId) {
          throw new Error('scope=private 需要 agentId（可在参数中传入，或配置环境变量 NEBULA_AGENT_ID）')
        }
        if (scope) input.scope = scope
        if (agentId) input.agentId = agentId
        const r = await call('/remember', { method: 'POST', body: input })
        return { id: String(r.id || ''), deduped: r.deduped === true }
      }),
    },
    {
      name: 'memory_recall',
      description: '从长期记忆库召回与查询相关的记忆（本地四臂检索 + 可选 Hindsight 融合），返回按相关度排序的结果。需要回忆用户偏好、既往约定、历史结论时调用。带 agentId 可同时看到共享记忆和本端 private 记忆；不填时看不到 private（除非配置了 NEBULA_AGENT_ID）。',
      parameters: objectParameters({
        query: { type: 'string', description: '要检索的内容' },
        limit: { type: 'number', description: '最多返回条数，默认 6' },
        agentId: { type: 'string', description: '本端 agent 标识（如 dsh）；可看到同 agentId 的 private 记忆，不填看不到 private' },
      }, ['query']),
      outputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['count', 'items'],
        properties: {
          count: { type: 'integer' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string' },
                text: { type: 'string' },
                kind: { type: 'string' },
                source: { type: 'string' },
                score: { type: 'number' },
              },
            },
          },
        },
      },
      render: (value) => {
        if (!value.count) return [{ type: 'text', text: '(没有匹配的记忆)' }]
        const lines = value.items.map((h, i) => `${i + 1}. ${h.text}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
      execute: guard(async (args) => {
        const query = String(args.query || '').trim()
        if (!query) throw new Error('query 不能为空')
        const limit = Math.max(1, Math.min(20, Number(args.limit) || 6))
        const agentId = resolveAgentId(args.agentId)
        const r = await call(`/recall?q=${encodeURIComponent(query)}&topK=${limit}${agentId ? `&agentId=${encodeURIComponent(agentId)}` : ''}`)
        const items = (Array.isArray(r.results) ? r.results : []).slice(0, limit).map((h) => ({
          id: String(h.id || ''),
          text: String(h.text || '').slice(0, 500),
          kind: String(h.kind || ''),
          source: String(h.source || ''),
          score: Number(h.score) || 0,
        }))
        return { count: items.length, items }
      }),
    },
    {
      name: 'memory_forget',
      description: '按 id 删除一条记忆。只在用户明确要求忘记某事时使用；id 可先用 memory_recall 取得。',
      parameters: objectParameters({
        id: { type: 'string', description: '记忆 id' },
      }, ['id']),
      outputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['ok'],
        properties: {
          ok: { type: 'boolean' },
          id: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (value) => [{
        type: 'text',
        text: value.ok ? `已删除记忆：${value.id}` : `删除失败：${value.error || '未找到该记忆'}`,
      }],
      execute: guard(async (args) => {
        const id = String(args.id || '').trim()
        if (!id) throw new Error('id 不能为空')
        const r = await call('/forget', { method: 'POST', body: { id } })
        const out = { ok: r.ok === true, id: String(r.id || id) }
        if (r.error) out.error = String(r.error)
        return out
      }),
    },
    {
      name: 'memory_stats',
      description: '查看记忆库统计：节点数、连接数、当前模式（local/hybrid）。用于确认记忆库是否正常接入。',
      parameters: objectParameters({}),
      outputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          mode: { type: 'string' },
          units: { type: 'integer' },
          links: { type: 'integer' },
          bank: { type: 'string' },
          localUnits: { type: 'integer' },
          hindsightUnits: { type: 'integer' },
        },
      },
      render: (value) => [{
        type: 'text',
        text: `记忆库模式 ${value.mode || 'unknown'}：${value.units || 0} 个节点 / ${value.links || 0} 条连接`
          + `${value.bank ? `（bank ${value.bank}）` : ''}`
          + `；本地 ${value.localUnits || 0} / Hindsight ${value.hindsightUnits || 0}`,
      }],
      execute: guard(async () => {
        const r = await call('/state')
        const counts = r.counts || {}
        const bySource = counts.bySource || {}
        return {
          mode: String(r.mode || ''),
          units: Number(counts.units) || 0,
          links: Number(counts.links) || 0,
          bank: String(r.bank || ''),
          localUnits: Number(bySource.local) || 0,
          hindsightUnits: Number(bySource.hindsight) || 0,
        }
      }),
    },
  ]

  for (const def of definitions) {
    ctx.tools.register({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      output: {
        schema: def.outputSchema,
        render: (_args, value) => def.render(value),
      },
      execute: def.execute,
    })
  }
  hookLog('tools-registered', { count: definitions.length })
  console.log(`[memory-nebula] registered ${definitions.length} memory tools`)
}
