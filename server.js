/**
 * DSH-memory-nebula — 本地面板服务（零依赖，单目录可外发）。
 * 仓库：https://github.com/yb-zhai/agent-memory
 *
 * 数据面统一由 lib/engine.mjs 的 MemoryEngine 提供：
 *   - 默认纯本地 JSONL（NebulaMemory，零依赖，独立可运行）；
 *   - 探测到 Hindsight 则叠加其 HTTP API 数据（检索增强 + 可视化）；
 *   - Hindsight 不可用/未安装自动降级单机，面板如实显示模式，不伪造数据。
 *
 * 环境变量前缀统一为 MEMORY_NEBULA_*：
 *   MEMORY_NEBULA_PORT           面板端口（默认 8898）
 *   MEMORY_NEBULA_DATA_DIR       本地 JSONL 数据目录（默认 %DSH_HOME%/memory-nebula-data 或 ~/.memory-nebula）
 *   MEMORY_NEBULA_HINDSIGHT_URL  Hindsight HTTP API 地址（默认 http://127.0.0.1:8888，留空=禁用叠加）
 *   MEMORY_NEBULA_HINDSIGHT_DIR  Hindsight 根目录（默认空；安装器写入用户配置，留空则状态未知）
 *   MEMORY_NEBULA_BANK           指定 Hindsight bank（留空自动选）
 *   MEMORY_NEBULA_HINDSIGHT_KEY  Hindsight API key（可选，经 Authorization 头带上；插件不落盘）
 *   MEMORY_NEBULA_DISABLE_HINDSIGHT  设 1 强制禁用 Hindsight 叠加
 *   MEMORY_NEBULA_SANITIZE_CONTENT   设 0 关闭写入清洗（默认开：剔除思考标签、丢弃纯 JSON 工具输出）
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { MemoryEngine, MODES } from './lib/engine.mjs'
import { LegacyStats, recencyWeight } from './lib/legacy-stats.mjs'
import { buildHealthReport } from './lib/health-report.mjs'
import { readContracts, updateContract } from './lib/task-contract.mjs'
import * as keyVault from './lib/key-vault.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PANEL = path.join(__dirname, 'panel.html')
const ICON = path.join(__dirname, 'icon.svg')

// 版本号的唯一权威源是 package.json —— 发布工具（release-it）只改这一处，
// 避免再出现「package.json 改了、server.js 常量忘了改」导致的升级回滚（见 1.3.9/1.3.10）。
function readPackageVersion() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')
    const v = JSON.parse(raw).version
    if (typeof v === 'string' && v.trim()) return v.trim()
  } catch {
    /* 读不到时退化为 unknown，不阻断服务启动 */
  }
  return 'unknown'
}

export const VERSION = readPackageVersion()
const SERVICE = 'dsh-nebula-memory'
// 本进程启动时刻（epoch ms）：旧面板用它对比 state.ts 判断是否连到了旧进程
const STARTED_AT = Date.now()

const PREFIX = 'MEMORY_NEBULA_'

const DEFAULT_DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')

// 安装器写在 <DSH_HOME>/memory-nebula.json 里的 hindsightDir。
// 环境变量优先；环境变量为空时才回退读它 —— 这样「安装器写入的配置」和
// 「用户手工设的环境变量」两条路都能生效，手动重启也不会丢配置。
function readConfigHindsightDir() {
  try {
    const file = path.join(DEFAULT_DSH_HOME, 'memory-nebula.json')
    if (!fs.existsSync(file)) return ''
    const json = JSON.parse(fs.readFileSync(file, 'utf8'))
    const dir = String((json && json.hindsightDir) || '').trim()
    // 配置文件里允许写 ~ 或 %USERPROFILE%，统一展开成绝对路径后再用
    const expanded = dir
      .replace(/^~(?=[\\/]|$)/, os.homedir())
      .replace(/%([^%]+)%/g, (m, name) => process.env[name] ?? m)
    return expanded.replace(/[\\/]+$/, '')
  } catch {
    // 配置损坏/不可读时按未配置处理，不阻断服务启动
    return ''
  }
}

// Hindsight 侧文件路径——由 MEMORY_NEBULA_HINDSIGHT_DIR（环境变量）或配置文件派生。
// 两者都没有时不猜测本机路径：worker/额度状态显示「未知」，写设置会明确报错，
// 且绝不能把空目录交给 path.join 退化成当前工作目录下的相对路径。
const HINDSIGHT_DIR = String(process.env.MEMORY_NEBULA_HINDSIGHT_DIR || '').trim().replace(/[\\/]+$/, '') || readConfigHindsightDir()
const WORKER_WINDOW_JSON = HINDSIGHT_DIR ? path.join(HINDSIGHT_DIR, 'worker-window.json') : null
const WORKER_WINDOW_PS1 = HINDSIGHT_DIR ? path.join(HINDSIGHT_DIR, 'maintenance', 'worker-window.ps1') : null
const COST_GUARD_STATE = HINDSIGHT_DIR ? path.join(HINDSIGHT_DIR, 'logs', 'cost-guard.state.json') : null
const RUN_HINDSIGHT_PS1 = HINDSIGHT_DIR ? path.join(HINDSIGHT_DIR, 'run-hindsight.ps1') : null
const RUN_HINDSIGHT_VBS = HINDSIGHT_DIR ? path.join(HINDSIGHT_DIR, 'run-hindsight.vbs') : null

/**
 * worker 调度能不能用，取决于「这套 Hindsight 能不能被安全操作」，而不是「有没有 Hindsight」。
 *
 * worker-window.ps1 不是通过 Hindsight 的 API 控制 worker，而是从外部物理操作一套部署：
 * 改写 run-hindsight.ps1 里的 WORKER_ENABLED、杀掉 hindsight-api 进程、再用 run-hindsight.vbs 拉起来。
 * 所以这四样缺一不可，否则要么功能失效，要么杀完进程拉不回来（用户服务被停且不自愈）。
 *
 * 分发给用户的插件不带这几个文件——用户装 Hindsight 通常是 Docker 或 pip 直跑，
 * 没有这套 ps1/vbs。此时整个调度入口应当隐藏，而不是显示一个点了会报错的下拉。
 */
function canScheduleWorker() {
  if (!WORKER_WINDOW_JSON || !WORKER_WINDOW_PS1) return false
  try {
    return fs.existsSync(WORKER_WINDOW_PS1)
      && fs.existsSync(RUN_HINDSIGHT_PS1)
      && fs.existsSync(RUN_HINDSIGHT_VBS)
  } catch {
    return false
  }
}

/**
 * 读 run-hindsight.ps1 里 WORKER_ENABLED 的**实际值**。
 *
 * 为什么需要单独读：worker-window.json 的 schedulerEnabled 只表示「调度器开着」，
 * 不代表 worker 此刻在跑。调度器会在时段外（或积压低于阈值时）把
 * run-hindsight.ps1 里那行改成 false —— 这是**另一种**关闭，面板必须能区分。
 * 否则会出现「workers 明明关着，面板却显示待机（绿点）」的误呈现：
 * 用户以为记忆在写，实际 retain 全部堆在队列里。
 *
 * 只认 'true'/'false' 两种精确写法，与 maintenance/worker-window.ps1 的替换规则一致。
 * 读不到（文件缺失/格式变了）返回 null，让面板显示「未知」而不是猜。
 */
function readWorkerEnabledFlag() {
  if (!RUN_HINDSIGHT_PS1) return null
  try {
    const txt = fs.readFileSync(RUN_HINDSIGHT_PS1, 'utf8')
    const m = txt.match(/HINDSIGHT_API_WORKER_ENABLED\s*=\s*'(true|false)'/i)
    return m ? m[1].toLowerCase() === 'true' : null
  } catch {
    return null
  }
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'content-type,accept,authorization',
  'cache-control': 'no-store',
}

const FALLBACK_QUERIES = [
  '最近在做什么',
  '这个项目有哪些坑',
  '我叫什么',
  '我的偏好是什么',
  '今天有哪些进展',
]

export function loadConfig(overrides = {}) {
  const home = path.resolve(overrides.dataDir || process.env[`${PREFIX}DATA_DIR`] || path.join(DEFAULT_DSH_HOME, 'memory-nebula-data'))
  const env = (k) => process.env[`${PREFIX}${k}`]

  const cfg = {
    version: VERSION,
    port: Number(env('PORT') || overrides.port || 8898) || 8898,
    host: '127.0.0.1',
    dataDir: home,
    hindsightUrl: String(env('HINDSIGHT_URL') || overrides.hindsightUrl || 'http://127.0.0.1:8888').replace(/\/+$/, ''),
    hindsightKey: String(env('HINDSIGHT_KEY') || overrides.hindsightKey || ''),
    bank: String(env('BANK') || overrides.bank || '').trim(),
    disableHindsight: env('DISABLE_HINDSIGHT') === '1' || overrides.disableHindsight === true,
    // 旧全功能面板需要饱满星图：每类多拉节点（三类合计）、边上限相应提高。
    // 可用 MEMORY_NEBULA_GRAPH_NODES / MAX_EDGES 覆盖；轻量场景可调小。
    graphNodes: clampInt(env('GRAPH_NODES') || overrides.graphNodes, 6000, 10, 20000),
    maxEdges: clampInt(env('MAX_EDGES') || overrides.maxEdges, 12000, 500, 40000),
    refreshMs: clampInt(env('REFRESH_MS') || overrides.refreshMs, 1500, 700, 10000),
    graphRefreshMs: clampInt(env('GRAPH_REFRESH_MS') || overrides.graphRefreshMs, 60000, 10000, 3600000),
    requestTimeoutMs: clampInt(env('REQUEST_TIMEOUT_MS') || overrides.requestTimeoutMs, 8000, 1000, 60000),
    // Hindsight 召回的独立硬超时：比通用 requestTimeoutMs 更严（默认 3s），
    // 超过 3s 就放弃 Hindsight、纯本地出结果 —— 避免外脑慢时拖住对话首字延迟。
    hindsightRecallTimeoutMs: clampInt(env('HINDSIGHT_RECALL_TIMEOUT_MS') || overrides.hindsightRecallTimeoutMs, 3000, 500, 15000),
    recallTopK: clampInt(overrides.recallTopK, 8, 1, 24),
    budgetChars: clampInt(overrides.budgetChars, 1400, 200, 4000),
    // 写入时清洗正文（剔除思考标签、丢弃纯 JSON 工具输出）。默认开；
    // 设 MEMORY_NEBULA_SANITIZE_CONTENT=0 可关闭，让正文原样存储。
    sanitizeContent: env('SANITIZE_CONTENT') !== '0' && overrides.sanitizeContent !== false,
    // 外部写入的同步方式：
    //   stat  （默认）每个 tick 比对 nodes/edges 的大小与 mtime，变了才读文件。
    //   watch 用 fs.watch 监听文件变更事件，命中后立即同步，延迟更低。
    // watch 在 Windows 上对「追加写」有合并/漏事件的情况，网络盘与容器挂载盘
    // 也常常收不到事件，所以默认不用；无论选哪种，stat 轮询都保留为兜底，
    // 避免漏事件时数据永远不同步。
    externalSync: ['stat', 'watch'].includes(String(env('EXTERNAL_SYNC') || overrides.externalSync || '').toLowerCase())
      ? String(env('EXTERNAL_SYNC') || overrides.externalSync).toLowerCase()
      : 'stat',
    // 存储后端：file（默认，JSONL）或 sqlite（可选，需 Node>=22.5；独立模式，不与 JSONL 混跑）
    backend: ['file', 'sqlite'].includes(String(env('BACKEND') || overrides.backend || '').toLowerCase())
      ? String(env('BACKEND') || overrides.backend).toLowerCase()
      : 'file',
  }

  // Hindsight 叠加默认开，除非显式禁用
  if (cfg.disableHindsight) cfg.hindsightUrl = ''

  return cfg
}

function clampInt(v, fb, lo, hi) {
  const n = Number(v)
  if (!Number.isFinite(n)) return fb
  return Math.max(lo, Math.min(hi, n))
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    ...CORS,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

// ── 召回策略 / 解释（面板用；MCP 侧是严格校验，这里未知值回落 hybrid） ──
const STRATEGIES = ['lex', 'graph', 'hybrid']

function normalizeStrategy(raw) {
  const s = String(raw || '').trim().toLowerCase()
  // 默认走 lex（纯本地词法）：实测 hybrid 会等 Hindsight 合并，单次要 3s+；
  // 需要 Hindsight 叠加时显式传 strategy=hybrid。
  return STRATEGIES.includes(s) ? s : 'lex'
}

/** 把一条命中拼成人话解释：参与打分的因子 + 命中词 */
function buildStrategyWhy(hit, strategy) {
  const p = (hit && hit.parts) || {}
  const fmt = (x) => (Number.isFinite(Number(x)) ? Number(x).toFixed(3) : '—')
  const bits = []
  if (strategy === 'lex') bits.push(`词法 ${fmt(p.lexical ?? (hit && hit.score))}`)
  else if (strategy === 'graph') bits.push(`词法 ${fmt(p.lexical)} × 图权重 ${fmt(p.graph ?? 1)}`)
  else {
    bits.push(`词法 ${fmt(p.lexical)} × 衰减 ${fmt(p.decay ?? 1)} × 重要性 ${fmt(p.importance ?? 1)} × 图权重 ${fmt(p.graph ?? 1)}`)
  }
  const terms = ((hit && hit.matchedTerms) || []).map((t) => t.term).filter(Boolean).slice(0, 6)
  if (terms.length) bits.push(`命中词：${terms.join('、')}`)
  return bits.join('；')
}

export class MemoryNebulaServer {
  constructor(cfg) {
    this.cfg = cfg
    // API key 持久化：环境变量优先；否则尝试从 DPAPI 加密文件恢复（重启免重输）。
    this.keySource = 'none'
    if (String(cfg.hindsightKey || '').trim()) {
      this.keySource = 'env'
    } else {
      try {
        const restored = keyVault.loadKey(DEFAULT_DSH_HOME)
        if (restored) {
          cfg.hindsightKey = restored
          this.keySource = 'vault'
        }
      } catch { /* 解密失败按未配置处理 */ }
    }
    this.engine = new MemoryEngine(cfg, (m) => console.log(m))
    this.server = null
    this.ready = false
    this.port = cfg.port
    this.clients = new Set()
    // 上次观测到的数据文件「大小+mtime」指纹；tick 据此判断是否要吸收外部写入。
    this.lastExternalStamp = null
    // fs.watch 置脏标志：确认有事件时即使 stat 指纹未变也强制同步一次。
    this.externalDirty = false
    this.externalWatcher = null
    this.externalWatchTimer = null
    this.timer = null
    this.graph = { nodes: [], edges: [], rev: 0, sources: { local: 0, hindsight: 0 } }
    this.graphAt = 0
    this.graphBusy = false
    this.lastRecall = null
    this.lastLocalCounts = { nodes: 0, edges: 0 }
    this.sentGraphRev = 0
    this.recentQueries = []
    this.contractStats = { get: 0, post: 0, errors: 0, totalMs: 0, lastMs: 0 }
    // 旧全功能面板的数据兼容层：session 扫描 + Hindsight 额外字段。
    this.legacy = new LegacyStats({
      dshHome: process.env.DSH_HOME || path.join(os.homedir(), '.dsh'),
      hindsightUrl: cfg.hindsightUrl,
      bank: cfg.bank,
      statsProvider: () => this.engine.hindsight?.statsCache || {},
      localStatsProvider: () => ({ nodes: this.engine.lastStats?.local?.nodes || 0, edges: this.engine.lastStats?.local?.edges || 0 }),
      log: (m) => console.log(`[memory-nebula] ${m}`),
    })
    this.lastCountsLegacy = { units: 0, links: 0, traces: 0 }
  }

  async listen() {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this.handle(req, res).catch((error) => {
          console.error('[memory-nebula] request failed:', error)
          if (!res.headersSent) sendJson(res, 500, { error: error.message })
          else { try { res.end() } catch { /* ignore */ } }
        })
      })
      server.once('error', reject)
      server.listen(this.port, this.cfg.host, () => {
        this.server = server
        const address = server.address()
        if (address && typeof address === 'object') this.port = address.port
        resolve()
      })
    })
  }

  async init() {
    await this.engine.init()
    // engine 可能自动选了 bank，同步给 legacy 兼容层
    const eb = this.engine.hindsight?.bank
    if (eb) this.legacy.bank = eb
    this.currentUrl = this.cfg.hindsightUrl
    // legacy 铭牌/抽取层统计不是 ready 的必要条件，且其中的 Hindsight 元数据请求
    // （entitiesTotal/llm/llmStats/apiVersion）会同步等待 ~1.5s，拖慢冷启动。
    // 改成后台触发：本地会话扫描照跑，Hindsight 元数据等后台探测就绪后自然补上。
    this.legacy.maybeRefresh().catch(() => {})
    await this.refreshGraph()
    this.graphAt = Date.now()
  }

  async refreshGraph() {
    if (this.graphBusy) return
    this.graphBusy = true
    try {
      const g = await this.engine.graph()
      // 节点数受 cfg.graphNodes 限制：全量节点会让 /state 膨胀到数 MB，
      // 浏览器渲染星图时直接卡死白屏（实测 2.8 万节点 -> 8.5 MB）。
      //
      // 取样分两步，缺一不可：
      //   1) 沿时间轴等距抽样 —— 取「最近 N 个」会让星图只剩最近十几小时
      //      （实测 1500 个全落在 11-24 15:53 之后，前 20 天的记忆全被裁掉）；
      //   2) 补回已选节点的邻居 —— 抽样是独立随机的，两个相连节点同时被选中
      //      的概率只有 (1500/28269)²，实测 1500 个节点只剩 129 条边、
      //      仅 198 个节点有连接，星图变成一堆孤立点。
      const allNodes = Array.isArray(g.nodes) ? g.nodes : []
      const rawEdges = (g.edges || []).map((e) => {
        if (Array.isArray(e)) return e
        return [e.source ?? e.a, e.target ?? e.b, Number(e.weight ?? e.w) || 0]
      }).filter(([a, b]) => a && b)

      const limit = this.cfg.graphNodes
      let picked
      if (allNodes.length <= limit) {
        picked = allNodes
      } else {
        // 1) 按时间正序等距抽一半名额
        const sorted = allNodes
          .map((n) => ({ n, t: Number(n.ts) || 0 }))
          .sort((a, b) => a.t - b.t)
        const seedCount = Math.max(1, Math.floor(limit / 2))
        const step = sorted.length / seedCount
        const chosen = new Map()
        for (let i = 0; i < seedCount; i++) {
          const item = sorted[Math.min(Math.floor(i * step), sorted.length - 1)]
          chosen.set(item.n.id, item.n)
        }
        // 2) 建邻接表，把已选节点的邻居补进来，直到用满名额
        const adj = new Map()
        for (const [a, b] of rawEdges) {
          if (!adj.has(a)) adj.set(a, [])
          if (!adj.has(b)) adj.set(b, [])
          adj.get(a).push(b)
          adj.get(b).push(a)
        }
        const byId = new Map(sorted.map((it) => [it.n.id, it.n]))
        // 邻居也按时间顺序遍历，避免总是偏向某一段
        const queue = [...chosen.keys()]
        outer: while (queue.length && chosen.size < limit) {
          const cur = queue.shift()
          for (const nb of adj.get(cur) || []) {
            if (chosen.has(nb)) continue
            const node = byId.get(nb)
            if (!node) continue
            chosen.set(nb, node)
            queue.push(nb)
            if (chosen.size >= limit) break outer
          }
        }
        // 3) 名额还有剩（大量孤立节点时），按时间等距补齐
        if (chosen.size < limit) {
          const rest = sorted.filter((it) => !chosen.has(it.n.id))
          const need = limit - chosen.size
          const s2 = rest.length / Math.max(1, need)
          for (let i = 0; i < need && i * s2 < rest.length; i++) {
            chosen.set(rest[Math.floor(i * s2)].n.id, rest[Math.floor(i * s2)].n)
          }
        }
        picked = [...chosen.values()]
      }

      // 旧面板用节点 w 表示新旧程度（影响节点大小/亮度）；按 ts 补算真实权重。
      const nodes = picked.map((n) => ({ ...n, w: recencyWeight(Number(n.ts) || 0) }))
      const previousIds = new Set(this.graph.nodes.map((n) => n.id))
      const nextNodes = nodes.filter((n) => !previousIds.has(n.id)).slice(0, 30)
      // 抽样后节点变少了，指向未选中节点的边必须一并丢弃，否则星图上会出现
      // 悬空端点（面板画到不存在的位置）。
      const keptIds = new Set(nodes.map((n) => n.id))
      // 旧全功能面板的 buildGraph 期望边是 [a,b,w] 三元组。
      let edges = rawEdges
        .filter(([a, b]) => keptIds.has(a) && keptIds.has(b))
        .slice(0, this.cfg.maxEdges)
      this.graph = { nodes, edges, rev: Date.now(), sources: g.sources, newUnits: nextNodes }
      this.graphAt = Date.now()
    } catch (error) {
      console.warn('[memory-nebula] graph refresh failed:', error.message)
    } finally {
      this.graphBusy = false
    }
  }

  async currentState() {
    const engineState = this.engine.state()
    const ls = this.engine.lastStats || {}
    const localNodes = ls.local?.nodes || 0
    const localEdges = ls.local?.edges || 0
    const hsNodes = ls.hindsight?.nodes || 0
    const hsLinks = ls.hindsight?.links || 0
    // hybrid 时本地可能是 Hindsight 的镜像（同一批记忆），直接相加会重复计数。
    // 有 Hindsight 就以它的 stats 为权威；纯 local 才报本地引擎的数。
    const hybrid = engineState.mode === 'hybrid' && hsNodes > 0
    const counts = {
      units: hybrid ? hsNodes : localNodes || Number(this.legacy?.statsProvider()?.total_nodes) || 0,
      links: hybrid ? hsLinks : localEdges || Number(this.legacy?.statsProvider()?.total_links) || 0,
      traces: this.legacy ? this.legacy.recallCount : (this.lastRecall ? 1 : 0),
      bridges: Number(this.legacy?.statsProvider()?.links_by_link_type?.entity) || 0,
      // 来源拆分：面板可同时展示"本地 N / Hindsight M"，不做去重合并
      bySource: { local: localNodes, hindsight: hsNodes },
    }
    const state = {
      ok: true,
      ready: this.ready === true,
      service: SERVICE,
      version: VERSION,
      mode: engineState.mode,
      hindsightAvailable: engineState.hindsightAvailable,
      bank: engineState.bank,
      db: engineState.hindsightAvailable === true,
      counts,
      stats: this.engine.lastStats,
      layerStats: engineState.layerStats,
      graph: this.graph,
      recall: this.lastRecall,
      new_units: this.graph.newUnits || [],
      started_at: STARTED_AT,
      ts: Date.now() / 1000,
    }
    // 旧全功能面板的 layers 对象（兼容层产出，取自真实数据）
    if (this.legacy) {
      state.layers = this.legacy.layers(engineState.hindsightAvailable)
      state.activated = this.legacy.activated || []
      // 双引擎下的召回统计修正：
      // legacy.noteRecall() 由 server.js 在每次 /recall 时调用，它的计数
      // （retrieval.traces）统计的是**所有**召回，与 Hindsight 是否可用无关 ——
      // 名字叫 Hindsight 但口径其实是全量。
      //
      // 同时又给本地引擎加了 recallTotal（store._writeTrace 里 +1），
      // 两者统计的是同一次召回，直接相加会翻倍（实测 251 -> 253 每次 +2）。
      //
      // 所以这里取两边较大值作为总数（legacy 计数覆盖历史更长，本地计数
      // 从 trace 行数起始、可跨裁剪累计），并把两个来源的读数都透出去，
      // 便于面板排障时核对，不做相加。
      const local = engineState.layerStats || {}
      const ret = state.layers.retrieval || {}
      const legacyTraces = Number(ret.traces) || 0
      const localTraces = Number(local.recallTotal) || 0
      state.layers.retrieval = {
        ...ret,
        traces: Math.max(legacyTraces, localTraces),
        legacy_traces: legacyTraces,
        local_traces: localTraces,
      }
    }
    return state
  }

  async remember(input) {
    return this.engine.remember(input)
  }

  async observe(input) {
    return this.engine.observe(input)
  }

  async recall(query, opts) {
    return this.engine.recall(query, opts)
  }

  startTimers() {
    if (this.timer) clearInterval(this.timer)
    this.timer = setInterval(() => {
      this.tick().catch((e) => console.warn('[memory-nebula] tick failed:', e.message))
    }, this.cfg.refreshMs)
    this.timer.unref?.()
    // externalSync=watch 时额外挂事件监听；stat 轮询仍是兜底，两条路并存。
    this.startExternalWatch()
  }

  async tick() {
    // 外部写入同步：别的进程（MCP / 另一个 DSH / 手工导入）往同一个数据目录追加了
    // 记忆时，本进程的内存索引还停在启动时那一份，面板就会「怎么刷都不变」。
    // 这里只做廉价的 stat 比对（不读文件），真有变化才走引擎的增量吸收；
    // 不能无条件同步 —— nodes.jsonl 实测 20MB+，每 1.5s 重扫一遍会拖垮服务。
    await this.syncExternalWrites()
    // 周期重探测 Hindsight：自动 local <-> hybrid 升降级（通用化，不依赖启动顺序）
    await this.engine.maybeRecheckHindsight(30000).catch(() => {})
    await this.engine.refreshStats()
    if (!this.graphBusy && Date.now() - this.graphAt > this.cfg.graphRefreshMs) {
      this.refreshGraph().catch(() => {})
    }
    // 定期 tick 本地引擎（遗忘/归档/巩固节流）
    try { await this.engine.tick() } catch { /* ignore */ }

    // 兼容层：同步自动选出的 bank，刷新 session/Hindsight 额外数据
    if (this.legacy) {
      const eb = this.engine.hindsight?.bank
      if (eb) this.legacy.bank = eb
      await this.legacy.maybeRefresh().catch(() => {})
    }

    const state = await this.currentState()
    const delta = {
      units: state.counts.units - (this.lastCountsLegacy?.units || 0),
      links: state.counts.links - (this.lastCountsLegacy?.links || 0),
      traces: state.counts.traces - (this.lastCountsLegacy?.traces || 0),
    }
    this.lastCountsLegacy = state.counts
    const payload = {
      type: 'tick',
      counts: state.counts,
      delta,
      db: state.db,
      mode: state.mode,
      hindsightAvailable: state.hindsightAvailable,
      bank: state.bank,
      layers: state.layers,
      stats: state.stats,
      layerStats: state.layerStats,
      new_units: this.graph.newUnits || [],
    }
    if (this.graph.rev !== this.sentGraphRev) {
      payload.graph = this.graph
      this.sentGraphRev = this.graph.rev
    }
    this.broadcast(payload)
    this.graph.newUnits = []
  }

  broadcast(value) {
    const frame = `data: ${JSON.stringify(value)}\n\n`
    for (const client of this.clients) {
      try { client.write(frame) } catch { this.clients.delete(client) }
    }
  }

  servePanel(res) {
    let html
    let build = '0'
    try {
      html = fs.readFileSync(PANEL, 'utf8')
      build = String(Math.round(fs.statSync(PANEL).mtimeMs))
      html = html.split('__BUILD__').join(build)
    } catch (error) {
      sendJson(res, 500, { error: `panel.html missing: ${error.message}` })
      return
    }
    // 让页面知道自己这份 HTML 属于哪个 build，用于自更新检测
    html = html.replace('</head>', `<script>window.__PANEL_BUILD__=${JSON.stringify(build)};</script>\n</head>`)
    res.writeHead(200, { ...CORS, 'content-type': 'text/html; charset=utf-8' })
    res.end(html)
  }

  /** 当前面板 build（panel.html 的 mtime）。页面用它判断自己是否过期。 */
  panelBuild() {
    try { return String(Math.round(fs.statSync(PANEL).mtimeMs)) } catch { return '0' }
  }

  serveIcon(res) {
    try {
      const body = fs.readFileSync(ICON)
      res.writeHead(200, { ...CORS, 'content-type': 'image/svg+xml' })
      res.end(body)
    } catch {
      res.writeHead(204, CORS)
      res.end()
    }
  }

  serveEvents(res) {
    res.writeHead(200, { ...CORS, 'content-type': 'text/event-stream; charset=utf-8', connection: 'keep-alive', 'x-accel-buffering': 'no' })
    res.write(': connected\n\n')
    this.currentState().then((state) => {
      res.write(`data: ${JSON.stringify({ ...state, type: 'hello' })}\n\n`)
    })
    this.clients.add(res)
    const heartbeat = setInterval(() => { try { res.write(': ping\n\n') } catch { /* ignore */ } }, 15000)
    heartbeat.unref?.()
    const cleanup = () => { clearInterval(heartbeat); this.clients.delete(res) }
    req_on_close(res, cleanup)
  }

  /**
   * 检测并吸收「别的进程写进同一数据目录」的记忆。
   *
   * 默认走 stat 轮询：每个 tick 只做一次 stat（文件大小 + mtime），与上次记忆的值
   * 比对；没变化就直接返回，不做任何读取。只有真的变了才交给引擎按字节边界做增量吸收。
   * 不这么做的话，tick 每 1.5s 触发一次，面对 20MB+ 的 nodes.jsonl 会持续重扫。
   *
   * externalSync=watch 时额外挂 fs.watch：命中变化就立刻同步一次（不必等下一个 tick）。
   * 但 fs.watch 在 Windows 追加写下可能合并或漏事件，所以**无论哪种模式都保留
   * stat 轮询作为兜底**，保证漏事件时数据最终仍会同步。
   * @returns {Promise<boolean>} 本次是否发生了内存同步。
   */
  async syncExternalWrites() {
    try {
      const dir = this.engine.cfg && this.engine.cfg.dataDir
      if (!dir) return false
      const nodesPath = path.join(dir, 'nodes.jsonl')
      const edgesPath = path.join(dir, 'edges.jsonl')
      let stamp
      try {
        const ns = fs.statSync(nodesPath)
        const es = fs.statSync(edgesPath)
        stamp = `${ns.size}:${ns.mtimeMs}:${es.size}:${es.mtimeMs}`
      } catch {
        return false
      }
      // watch 已确认有变化时，即使 stat 指纹恰好相同也强制同步一次
      const forced = this.externalDirty === true
      if (!forced && stamp === this.lastExternalStamp) return false
      this.lastExternalStamp = stamp
      this.externalDirty = false
      return await this.absorbExternalWrites()
    } catch (error) {
      console.warn('[memory-nebula] external sync failed:', error.message)
      return false
    }
  }

  /**
   * 真正执行一次外部写入吸收，并在有变化时刷新统计与图。
   * 由 stat 轮询和 fs.watch 两条路径共用，避免重复逻辑。
   * @returns {Promise<boolean>} 是否发生了内存同步。
   */
  async absorbExternalWrites() {
    const result = this.engine.syncExternal()
    if (!result || !result.changed) return false
    console.log(`[memory-nebula] external writes absorbed: reloaded=${result.reloaded === true}`)
    // 外部改动不经过本进程的 remember()，图缓存与统计需要立刻重算，
    // 否则面板即使收到 tick 也还是旧节点。
    await this.engine.refreshStats().catch(() => {})
    this.refreshGraph().catch(() => {})
    return true
  }

  /**
   * 挂上 fs.watch（仅 externalSync=watch 时）。监听数据目录而非单个文件：
   * 有的编辑器/进程会先 rename 再重建文件，盯 inode 的 watcher 会失效。
   * 事件只置脏标记并尽快触发一次同步，不做重活，避免阻塞事件循环。
   */
  startExternalWatch() {
    if (this.cfg.externalSync !== 'watch' || this.externalWatcher) return
    const dir = this.engine.cfg && this.engine.cfg.dataDir
    if (!dir) return
    try {
      this.externalWatcher = fs.watch(dir, { persistent: false }, (_event, filename) => {
        const name = String(filename || '')
        if (name && !/^(nodes|edges)\.jsonl$/.test(name)) return
        this.externalDirty = true
        // 合并短时间内的一批写入事件，避免一次追加触发多次吸收
        if (this.externalWatchTimer) return
        this.externalWatchTimer = setTimeout(() => {
          this.externalWatchTimer = null
          this.syncExternalWrites().catch(() => {})
        }, 120)
        this.externalWatchTimer.unref?.()
      })
      this.externalWatcher.on('error', (error) => {
        console.warn('[memory-nebula] external watch failed, stat polling continues:', error.message)
        this.stopExternalWatch()
      })
      console.log(`[memory-nebula] external watch enabled on ${dir}`)
    } catch (error) {
      console.warn('[memory-nebula] cannot start external watch, stat polling continues:', error.message)
      this.externalWatcher = null
    }
  }

  /** 释放 fs.watch 与待触发的同步定时器。 */
  stopExternalWatch() {
    if (this.externalWatchTimer) { clearTimeout(this.externalWatchTimer); this.externalWatchTimer = null }
    if (this.externalWatcher) {
      try { this.externalWatcher.close() } catch { /* ignore */ }
      this.externalWatcher = null
    }
  }

  async handleRecall(url, res) {
    const query = String(url.searchParams.get('q') || '').trim()
    if (!query) { sendJson(res, 400, { error: 'missing q' }); return }
    const strategy = normalizeStrategy(url.searchParams.get('strategy'))
    // scope 隔离：调用方可传 ?agentId= 以看到自己的 private 记忆（默认看不到任何 private）
    const agentId = String(url.searchParams.get('agentId') || '') || undefined
    // hybrid 是默认的四臂融合路径（fragments + Hindsight + RRF），保持原样；
    // lex / graph 走本地引擎的单臂策略，结果形状对齐 fragments 的字段。
    if (strategy !== 'hybrid') { await this.handleStrategyRecall(query, strategy, res, agentId); return }
    const started = Date.now()
    // ?limit= 与 MCP recall 的 limit 对齐（默认沿用 cfg.recallTopK）
    const topK = Math.max(1, Math.min(50, Number(url.searchParams.get('topK') || url.searchParams.get('limit')) || this.cfg.recallTopK))
    const result = await this.recall(query, { topK, budgetChars: this.cfg.budgetChars, agentId })
    const latency = Date.now() - started

    // 按真实数据链归一化：每条片段保留来源、召回臂、分层、类型与真实分数，
    // 不再随机轮播的示意卡。分数用 RRF 融合（见下），本地与 Hindsight 同列但标明来源。
    const localItems = []
    const hsItems = []
    const seen = new Set()
    const seenKey = (obj) => String(obj.id || obj.text || '').slice(0, 80)
    // 本地四臂召回片段（真实字段来自 fragments.cjs buildFragment）
    for (const f of (result.fragments || [])) {
      const obj = {
        source: 'local',
        id: String(f.id || ''),
        text: String(f.text || f.content || '').slice(0, 500),
        arm: f.arm || 'activation',
        why: f.why || '',
        layer: f.layer || '',
        kind: f.kind || '',
        hop: Number(f.hop) || 0,
        score: Number(f.score) || 0,
        importance: Number(f.importance) || 0,
        retention: Number(f.retention) || 0,
      }
      const key = seenKey(obj)
      if (!key || seen.has(key)) continue
      seen.add(key)
      localItems.push(obj)
    }
    // Hindsight 命中（experience/observation/world，带语义/关键词/重排分）
    const hs = result.hindsight || {}
    for (const h of (hs.results || [])) {
      const sc = h.scores || {}
      const obj = {
        source: 'hindsight',
        id: String(h.id || ''),
        text: String(h.text || '').slice(0, 500),
        arm: 'hindsight',
        why: String(h.type || ''),
        layer: '',
        kind: String(h.type || ''),
        hop: 0,
        score: Number(sc.final ?? h.score) || 0,
        scores: { semantic: Number(sc.semantic) || 0, keyword: Number(sc.keyword) || 0, reranker: Number(sc.reranker) || 0 },
      }
      const key = seenKey(obj)
      if (!key || seen.has(key)) continue
      seen.add(key)
      hsItems.push(obj)
    }

    // ---- RRF 融合（Reciprocal Rank Fusion）------------------------------
    // 本地四臂的 score 是 0~1 的加权融合分（0.55·lexNorm+0.30·actNorm+0.15·recency），
    // Hindsight 的 score 是语义/关键词/重排分，两者不在同一个分数空间，直接混排
    // 会因某侧天然偏高/偏低而淹没另一侧的精准匹配。
    // 改为按「来源」各取排名，score = Σ 1/(k + rank)，k=60：
    // 跨来源可比、组内相对顺序保留，且对各自 Top-K 大小不敏感。
    const RRF_K = 60
    const assignRrf = (items) => {
      // 组内按原始 score 降序排，rank 从 0 起
      const sorted = items.slice().sort((a, b) => b.score - a.score)
      const rrfByKey = new Map()
      sorted.forEach((it, idx) => rrfByKey.set(seenKey(it), 1 / (RRF_K + idx)))
      for (const it of items) {
        it.rawScore = it.score
        it.rrfRank = sorted.indexOf(it)
        it.score = rrfByKey.get(seenKey(it)) || 0
      }
    }
    assignRrf(localItems)
    assignRrf(hsItems)
    // 合并后按 RRF 分降序；同分时本地优先（保底语义靠本地），再按 id 稳定排序
    const results = localItems.concat(hsItems)
    results.sort((a, b) => (b.score - a.score) || ((a.source === 'local' ? 0 : 1) - (b.source === 'local' ? 0 : 1)) || String(a.id || '').localeCompare(String(b.id || '')))

    // 种子全量透传（不截断）：引擎侧已按 graphSeeds=18 产出，
    // 这里再 slice(0,8) 会让面板看到的种子数少于实际点亮数，星云与统计对不上。
    //
    // 注意：引擎返回的 seed 只有 { id, score }（见 memory/recall.cjs），
    // 没有 text。过去这里直接读 s.text，导致面板拿到的种子正文恒为空。
    // 现在按 id 回查本地库补上文本。
    const seedLocal = this.engine?.local?.mem
    const seeds = (result.seeds || []).map((s) => {
      if (typeof s === 'string') {
        const node = seedLocal?.nodes?.get(s)
        return { id: s, text: String(node?.text || '').slice(0, 120) }
      }
      let text = String(s.text || '')
      if (!text && seedLocal?.nodes && s.id) {
        const node = seedLocal.nodes.get(s.id)
        if (node) text = String(node.text || '')
      }
      return { id: s.id, text: text.slice(0, 120) }
    })
    // 真实统计：四臂命中数 / 候选 / tokensUsed / dropped
    const stats = result.stats || {}
    const arms = stats.arms || {}
    const meta = {
      source: this.engine.mode,
      n_candidates: Number(stats.candidates) || results.length,
      tokensUsed: Number(stats.tokensUsed) || 0,
      dropped: Number(stats.dropped) || 0,
      arms: { lexical: Number(arms.lexical) || 0, activation: Number(arms.activation) || 0, graph: Number(arms.graph) || 0, profile: Number(arms.profile) || 0 },
      hindsightCount: (hs.results || []).length,
      expanded: 0,
    }
    this.lastRecall = {
      type: 'recall',
      query,
      strategy,
      seeds,
      fragments: result.fragments || [],
      text: result.text || '',
      hindsight: result.hindsight,
      results,
      activated: result.activated || [],
      meta,
      latency_ms: latency,
      fresh: true,
      ts: Date.now() / 1000,
    }
    // 记录真实召回次数（旧面板⑥卡需要）
    if (this.legacy) {
      this.legacy.noteRecall(latency)
      this.legacy.activated = result.activated || []
    }
    this.recentQueries = [query, ...this.recentQueries.filter((q) => q !== query)].slice(0, 60)
    this.broadcast(this.lastRecall)
    sendJson(res, 200, {
      query,
      strategy,
      latency_ms: latency,
      fragments: result.fragments || [],
      text: result.text || '',
      seeds,
      hindsight: result.hindsight,
      results,
      activated: result.activated || [],
      meta,
      fresh: true,
      mode: this.engine.mode,
    })
  }

  /**
   * 流式召回（专用路由，不动 /recall 与面板）：SSE 分批推送 fragments。
   *
   * 与 /recall 的区别：/recall 一次性 JSON + broadcast 给面板；这里先发首批 Top3
   * 降低 TTFT，再分批把剩余片段推出去。纯新增，不触碰 lastRecall/broadcast，
   * 因此非流式客户端与面板行为完全不变。
   *
   * 事件流（text/event-stream）：
   *   data: {"type":"meta","query":...,"total":N,"ttft_ms":X}
   *   data: {"type":"batch","index":0,"items":[...]}   // 首批含最多 3 条
   *   data: {"type":"batch","index":1,"items":[...]}
   *   data: {"type":"done","total":N,"latency_ms":X}
   */
  async handleRecallStream(url, res) {
    const query = String(url.searchParams.get('q') || '').trim()
    if (!query) { sendJson(res, 400, { error: 'missing q' }); return }
    const mem = this.engine?.local?.mem
    if (!mem) { sendJson(res, 503, { error: '本地引擎未就绪' }); return }
    const topK = Math.max(1, Math.min(30, Number(url.searchParams.get('topK')) || 8))
    const budgetChars = Math.max(200, Math.min(4000, Number(url.searchParams.get('budgetChars')) || 1400))
    const started = Date.now()

    res.writeHead(200, {
      ...CORS,
      'content-type': 'text/event-stream; charset=utf-8',
      'connection': 'keep-alive',
      'cache-control': 'no-cache',
      'x-accel-buffering': 'no',
    })
    const emit = (obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`) } catch { /* 客户端断开 */ } }
    let closed = false
    req_on_close(res, () => { closed = true })

    try {
      const agentId = String(url.searchParams.get('agentId') || '') || undefined
      const result = await mem.recallFragments(query, { topK, budgetChars, trackAccess: true, agentId })
      const frags = (result.fragments || []).map((f) => ({
        id: f.id,
        text: String(f.text || ''),
        kind: f.kind || '',
        layer: f.layer || '',
        score: Number(f.score) || 0,
      }))
      const ttft = Date.now() - started
      emit({ type: 'meta', query, total: frags.length, ttft_ms: ttft })

      // 首批最多 3 条尽快推出；其余每批 3 条，批间让出事件循环。
      const BATCH = 3
      for (let i = 0; i < frags.length && !closed; i += BATCH) {
        emit({ type: 'batch', index: i / BATCH, items: frags.slice(i, i + BATCH) })
        if (i + BATCH < frags.length) await new Promise((r) => setImmediate(r))
      }
      if (!closed) {
        emit({ type: 'done', total: frags.length, latency_ms: Date.now() - started, text: String(result.text || '') })
      }
    } catch (error) {
      emit({ type: 'error', error: error.message })
    } finally {
      try { res.end() } catch { /* ignore */ }
    }
  }

  /** 按单臂策略召回（lex / graph）：结果形状对齐 fragments，供面板直接消费。 */
  async handleStrategyRecall(query, strategy, res, agentId) {
    const local = this.engine && this.engine.local
    if (!local || !local.mem) { sendJson(res, 503, { error: '本地引擎不可用，无法按策略召回' }); return }
    const started = Date.now()
    let hits = []
    try {
      hits = await local.recall(query, {
        strategy,
        limit: Math.max(1, Math.min(50, this.cfg.recallTopK * 3)),
        debug: true,
        agentId,
      })
    } catch (e) {
      sendJson(res, 500, { error: e.message || String(e) })
      return
    }
    const latency = Date.now() - started
    const results = hits.map((h) => ({
      source: 'local',
      id: String(h.id || ''),
      text: String(h.text || '').slice(0, 500),
      arm: strategy,
      why: buildStrategyWhy(h, strategy),
      layer: 'strategy',
      kind: h.kind || '',
      hop: 0,
      score: Number(h.score) || 0,
      importance: Number(h.importance) || 0,
      retention: (h.parts && Number(h.parts.decay)) || 0,
      parts: h.parts || null,
      matchedTerms: h.matchedTerms || [],
    }))
    const seeds = hits.slice(0, 18).map((h) => ({ id: h.id, text: String(h.text || '').slice(0, 120) }))
    const payload = {
      type: 'recall',
      query,
      strategy,
      seeds,
      fragments: [],
      text: '',
      hindsight: null,
      results,
      activated: [],
      meta: {
        source: this.engine.mode,
        strategy,
        n_candidates: hits.length,
        tokensUsed: 0,
        dropped: 0,
        arms: {
          lexical: strategy === 'lex' ? hits.length : 0,
          activation: 0,
          graph: strategy === 'graph' ? hits.length : 0,
          profile: 0,
        },
        hindsightCount: 0,
        expanded: 0,
      },
      latency_ms: latency,
      fresh: true,
      ts: Date.now() / 1000,
    }
    this.lastRecall = payload
    this.recentQueries = [query, ...this.recentQueries.filter((q) => q !== query)].slice(0, 60)
    this.broadcast(payload)
    sendJson(res, 200, {
      query,
      strategy,
      latency_ms: latency,
      results,
      seeds,
      fragments: [],
      text: '',
      hindsight: null,
      activated: [],
      meta: payload.meta,
      fresh: true,
      mode: this.engine.mode,
    })
  }

  /** GET /task-contract?sessionId=...；POST /task-contract {sessionId,text,turn}。 */
  async handleTaskContract(req, res, url) {
    const started = Date.now()
    const method = req.method
    let sessionId = '-'
    if (method === 'GET') this.contractStats.get += 1
    else if (method === 'POST') this.contractStats.post += 1
    else this.contractStats.errors += 1
    res.once('finish', () => {
      if (res.statusCode >= 400) this.contractStats.errors += 1
      const ms = Date.now() - started
      this.contractStats.lastMs = ms
      this.contractStats.totalMs += ms
      console.log(`[memory-nebula] [task-contract] ${method} session=${sessionId} status=${res.statusCode} ${ms}ms`)
    })

    if (method === 'GET') {
      sessionId = String(url.searchParams.get('sessionId') || '').trim()
      if (!sessionId) { sendJson(res, 400, { ok: false, error: 'missing sessionId' }); return }
      const all = readContracts(this.cfg.dataDir)
      sendJson(res, 200, { ok: true, contract: all[sessionId] || null })
      return
    }
    if (method === 'POST') {
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 65536) { sendJson(res, 413, { ok: false, error: 'body too large' }); return }
      }
      let input
      try { input = JSON.parse(body || '{}') } catch { sendJson(res, 400, { ok: false, error: 'invalid json' }); return }
      sessionId = String(input.sessionId || '').trim()
      if (!sessionId) { sendJson(res, 400, { ok: false, error: 'missing sessionId' }); return }
      if (typeof input.text !== 'string' || !input.text.trim()) { sendJson(res, 400, { ok: false, error: 'missing text' }); return }
      try {
        const contract = updateContract(this.cfg.dataDir, { sessionId, text: input.text, turn: input.turn })
        sendJson(res, 200, { ok: true, contract })
      } catch (error) {
        sendJson(res, 500, { ok: false, error: error.message })
      }
      return
    }
    sendJson(res, 405, { ok: false, error: 'method not allowed' })
  }

  /** 解释某条记忆为什么被召回：对这个 query 重算一遍打分拆解，按 id 取。 */
  async handleExplain(url, res) {
    const query = String(url.searchParams.get('q') || '').trim()
    const id = String(url.searchParams.get('id') || '').trim()
    if (!query || !id) { sendJson(res, 400, { error: 'missing q or id' }); return }
    const strategy = normalizeStrategy(url.searchParams.get('strategy'))
    const agentId = String(url.searchParams.get('agentId') || '') || undefined
    const local = this.engine && this.engine.local
    if (!local || !local.mem) { sendJson(res, 503, { error: '本地引擎不可用' }); return }
    let hits = []
    try {
      hits = await local.recall(query, { strategy, limit: 50, debug: true, trackAccess: false, agentId })
    } catch (e) {
      sendJson(res, 500, { error: e.message || String(e) })
      return
    }
    const hit = hits.find((h) => String(h.id) === id)
    if (!hit) {
      // 混合路径的片段可能由「图/激活」臂召回，压根不在词法候选集里：
      // 直接读节点给一个诚实的解释，而不是说“找不到”。
      const node = local.mem && local.mem.nodes && local.mem.nodes.get(id)
      if (node) {
        sendJson(res, 200, {
          found: true,
          id,
          query,
          strategy,
          kind: node.kind,
          text: String(node.text || '').slice(0, 300),
          score: null,
          parts: null,
          matchedTerms: [],
          why: `与 query 没有词面重叠 → 未进入词法候选集；这类片段通常由图扩散/激活臂召回。类型 ${node.kind}，重要性 ${Number(node.importance || 0).toFixed(2)}`,
        })
        return
      }
      sendJson(res, 200, {
        found: false,
        id,
        query,
        strategy,
        reason: '这条不在候选集里：可能和 query 没有共同词，或因为 dormant / archived / 被新陈述取代 / 低于 minScore 被过滤',
      })
      return
    }
    sendJson(res, 200, {
      found: true,
      id,
      query,
      strategy,
      kind: hit.kind,
      text: hit.text,
      score: hit.score,
      parts: hit.parts || null,
      matchedTerms: hit.matchedTerms || [],
      why: buildStrategyWhy(hit, strategy),
    })
  }

  /** 读当前 worker 调度设置（worker-window.json） */
  async readWorkerSettings() {
    // available=false 时面板隐藏整个调度入口，所以这里不能只看 json 是否存在。
    if (!canScheduleWorker()) {
      return { available: false, schedulerEnabled: null, mode: 'manual', on: '23:00', off: '08:00', autoThreshold: 20 }
    }
    try {
      if (fs.existsSync(WORKER_WINDOW_JSON)) {
        return { available: true, ...JSON.parse(fs.readFileSync(WORKER_WINDOW_JSON, 'utf8')) }
      }
    } catch { /* fallthrough to unavailable */ }
    return { available: false, schedulerEnabled: null, mode: 'manual', on: '23:00', off: '08:00', autoThreshold: 20 }
  }

  /**
   * 读 worker 实时运行状态（2026-11-24 加）
   *
   * 面板需要区分「自动待机」与「运行中」：旧逻辑把 auto 模式一律判为运行中（绿闪），
   * 因为拿不到 worker 是否真的在处理任务。Hindsight 自带 operations 端点支持
   * status=processing 过滤，这就是精确信号：
   *   processing > 0 → worker 真的在干活
   *   processing = 0 且 pending > 0 → 开启但空闲
   * 端点调用超时 2 秒，失败时 available=false，面板回退为「未知」，不阻塞。
   */
  async readWorkerRuntime() {
    const settings = await this.readWorkerSettings()
    // workerEnabled：run-hindsight.ps1 里 WORKER_ENABLED 的实际值（true/false/null）。
    // 与 settings.schedulerEnabled 是两回事：后者是「调度器开不开」，前者是「worker 此刻跑不跑」。
    // 所有返回路径都带上，面板才能在「调度器开着但 worker 被时段关掉」时显示「已关」。
    const workerEnabled = readWorkerEnabledFlag()
    const out = { available: false, active: false, processing: 0, pending: 0, workerEnabled, error: null }
    if (settings.schedulerEnabled === false) return { ...out, settings }

    const base = this.cfg.hindsightUrl
    const bank = this.engine?.hindsight?.bank || this.cfg.bank
    if (!base || !bank) return { ...out, settings, error: 'hindsight 未连接' }

    try {
      const root = `${base}/v1/default/banks/${encodeURIComponent(bank)}/operations`
      const fetchOps = async (status) => {
        const ctl = new AbortController()
        const timer = setTimeout(() => ctl.abort(), 2000)
        try {
          const r = await fetch(`${root}?status=${status}&limit=1`, {
            signal: ctl.signal, headers: { accept: 'application/json' },
          })
          if (!r.ok) throw new Error(`HTTP ${r.status}`)
          const j = await r.json()
          return Number(j.total) || 0
        } finally { clearTimeout(timer) }
      }
      const [processing, pending] = await Promise.all([fetchOps('processing'), fetchOps('pending')])
      return { available: true, active: processing > 0, processing, pending, workerEnabled, settings, error: null }
    } catch (e) {
      return { ...out, settings, error: e.message }
    }
  }

  /**
   * 读 Hindsight 额度/凭证状态（来自 cost-guard.state.json，零成本）。
   * 返回 { ok:boolean, quotaExhausted:boolean, errorsFreeHour:number, tripped:boolean,
   *        checkedAt:string|null, available:boolean }
   * available=false 表示本机没有 cost-guard 状态文件（如异机/未部署 cost-guard），前端显示「未知」。
   */
  async readQuotaStatus() {
    try {
      if (!COST_GUARD_STATE || !fs.existsSync(COST_GUARD_STATE)) {
        return { available: false, quotaExhausted: false, errorsFreeHour: 0, tripped: false, checkedAt: null }
      }
      let raw = fs.readFileSync(COST_GUARD_STATE, 'utf8')
      // cost-guard 用 PowerShell 写文件，可能带 UTF-8 BOM；JSON.parse 会因 BOM 报错，先剥掉
      if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1)
      const st = JSON.parse(raw)
      const errorsFreeHour = Number(st.errorsFreeHour) || 0
      const tripped = st.tripped === true
      const quotaExhausted = errorsFreeHour > 0 || tripped
      // kind：把两种原因分开，面板据此显示不同文案
      //   'quota' = 上游拒付/限流（额度或 key 有问题，充值/换 key 才会好）
      //   'trip'  = 本地用量超过自设上限（不是额度问题，不需要充值）
      const kind = errorsFreeHour >= 3 ? 'quota' : (tripped ? 'trip' : null)
      return {
        available: true,
        quotaExhausted,
        kind,
        errorsFreeHour,
        tripped,
        checkedAt: st.checkedAt || null,
        callsToday: Number(st.callsToday) || 0,
        tokensToday: Number(st.tokensToday) || 0,
      }
    } catch {
      return { available: false, quotaExhausted: false, errorsFreeHour: 0, tripped: false, checkedAt: null }
    }
  }

  /** 写 worker 调度设置 + 触发一次 worker-window.ps1 */
  async writeWorkerSettings(input) {
    // 与 readWorkerSettings 同一判据：这套部署操作不了就明确拒绝，
    // 不要写出一份「设置存下来了但永远不会生效」的 json 让人误解。
    if (!canScheduleWorker()) {
      throw new Error('未检测到可操作的 Hindsight 部署（需要 worker-window.ps1 与 run-hindsight.ps1/.vbs），无法修改 worker 调度')
    }
    const cur = await this.readWorkerSettings()
    const next = {
      // schedulerEnabled：缺省 true（只在显式传 false 时停用）
      schedulerEnabled: input.schedulerEnabled === false ? false : true,
      mode: input.mode === 'auto' ? 'auto' : 'manual',
      on: /^\d{1,2}:\d{2}$/.test(String(input.on || '')) ? String(input.on) : (cur.on || '23:00'),
      off: /^\d{1,2}:\d{2}$/.test(String(input.off || '')) ? String(input.off) : (cur.off || '08:00'),
      autoThreshold: Number.isInteger(Number(input.autoThreshold)) && Number(input.autoThreshold) > 0 ? Number(input.autoThreshold) : (cur.autoThreshold || 20),
    }
    // 写设置文件（UTF-8 无 BOM，worker-window.ps1 读它）
    fs.writeFileSync(WORKER_WINDOW_JSON, JSON.stringify(next, null, 2) + '\n', 'utf8')

    // 触发：停用 → -Mode Off（关掉 worker 一次，之后早退冻结）；启用 → -Mode Auto（重新进入调度）
    if (next.schedulerEnabled === false) {
      this._triggerWorker('Off')
    } else {
      this._triggerWorker('Auto')
    }
    return next
  }

  _triggerWorker(mode = 'Auto') {
    if (!WORKER_WINDOW_PS1 || !fs.existsSync(WORKER_WINDOW_PS1)) {
      console.warn('[memory-nebula] worker-window.ps1 missing, skip triggering:', WORKER_WINDOW_PS1)
      return
    }
    try {
      const child = spawn('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', WORKER_WINDOW_PS1, '-Mode', mode,
      ], { stdio: 'ignore', windowsHide: true })
      child.on('error', (e) => console.warn('[memory-nebula] trigger worker-window failed:', e.message))
      child.on('exit', (code) => console.log(`[memory-nebula] trigger worker-window -Mode ${mode} exited code=${code}`))
      child.unref()
      console.log(`[memory-nebula] triggered worker-window -Mode ${mode}`)
    } catch (error) {
      console.warn('[memory-nebula] trigger worker-window error:', error.message)
    }
  }

  async handle(req, res) {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return }

    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname

    if (pathname === '/icon.svg') { this.serveIcon(res); return }
    if (pathname === '/' || pathname === '/index.html') { this.servePanel(res); return }
    if (pathname === '/ping') {
      // 轻量探活：不构建 full state，供 Host 的每次 capture/pre-step 探测。
      sendJson(res, 200, { ok: true, ready: this.ready === true, service: SERVICE, version: VERSION })
      return
    }
    if (pathname === '/healthz') {
      sendJson(res, 200, await this.currentState())
      return
    }
    // 面板自更新检查：返回当前 panel.html 的 build，页面拿它和自己启动时的比对
    if (pathname === '/version') {
      sendJson(res, 200, { service: SERVICE, version: VERSION, panelBuild: this.panelBuild() })
      return
    }
    if (pathname === '/state') { sendJson(res, 200, await this.currentState()); return }
    if (pathname === '/report') {
      const mem = this.engine?.local?.mem
      if (!mem) { sendJson(res, 503, { ok: false, error: 'local memory not ready' }); return }
      try { sendJson(res, 200, buildHealthReport(mem)) }
      catch (error) { sendJson(res, 500, { ok: false, error: error.message }) }
      return
    }
    if (pathname === '/events') { this.serveEvents(res); return }
    if (pathname === '/recall-stream') { await this.handleRecallStream(url, res); return }
    if (pathname === '/recall') { await this.handleRecall(url, res); return }
    if (pathname === '/recall-context') {
      // 过程级 Hook 用的轻量本地召回：不叠加 Hindsight，不返回面板轨迹。
      const query = String(url.searchParams.get('q') || '').trim()
      if (!query) { sendJson(res, 400, { ok: false, error: 'missing q' }); return }
      const mem = this.engine?.local?.mem
      if (!mem) { sendJson(res, 503, { ok: false, error: 'local memory not ready' }); return }
      try {
        const topK = Math.max(1, Math.min(8, Number(url.searchParams.get('topK')) || 3))
        const budgetChars = Math.max(120, Math.min(1200, Number(url.searchParams.get('budgetChars')) || 420))
        const agentId = String(url.searchParams.get('agentId') || '') || undefined
        const result = await mem.recallFragments(query, { topK, budgetChars, trackAccess: true, agentId })
        sendJson(res, 200, {
          ok: true,
          text: String(result.text || ''),
          fragments: (result.fragments || []).map((f) => ({
            id: f.id, text: String(f.text || f.content || '').slice(0, 240), kind: f.kind || '', layer: f.layer || '',
          })),
        })
      } catch (error) { sendJson(res, 500, { ok: false, error: error.message }) }
      return
    }
    if (pathname === '/task-contract/stats') {
      sendJson(res, 200, { ok: true, stats: this.contractStats })
      return
    }
    if (pathname === '/task-contract') { await this.handleTaskContract(req, res, url); return }
    if (pathname === '/explain') { await this.handleExplain(url, res); return }
    if (pathname === '/queries') {
      const queries = this.recentQueries.length ? this.recentQueries : FALLBACK_QUERIES
      sendJson(res, 200, { queries, history: this.recentQueries.length })
      return
    }
    if (pathname === '/worker-settings') {
      if (req.method === 'GET') {
        sendJson(res, 200, await this.readWorkerSettings())
        return
      }
      if (req.method === 'POST') {
        let body = ''
        for await (const chunk of req) body += chunk
        try {
          const input = JSON.parse(body || '{}')
          const next = await this.writeWorkerSettings(input)
          sendJson(res, 200, { ok: true, settings: next })
        } catch (error) {
          sendJson(res, 400, { error: error.message })
        }
        return
      }
    }
    if (pathname === '/worker-status') {
      sendJson(res, 200, await this.readWorkerRuntime())
      return
    }
    if (pathname === '/quota-status') {
      sendJson(res, 200, await this.readQuotaStatus())
      return
    }
    if (pathname === '/remember' && req.method === 'POST') {
      let body = ''
      for await (const chunk of req) body += chunk
      try {
        const input = JSON.parse(body || '{}')
        const r = await this.remember(input)
        sendJson(res, 200, r)
      } catch (error) {
        sendJson(res, 400, { error: error.message })
      }
      return
    }
    if (pathname === '/forget' && req.method === 'POST') {
      // DSH 工具侧的记忆删除入口。engine.forget 早已存在（memory/store.cjs 写 tombstone），
      // 这里补上 HTTP 路由，让插件工具与面板共用同一个记忆库。
      let body = ''
      for await (const chunk of req) body += chunk
      try {
        const input = JSON.parse(body || '{}')
        const id = String(input.id || '').trim()
        if (!id) { sendJson(res, 400, { error: 'missing id' }); return }
        sendJson(res, 200, await this.engine.forget(id))
      } catch (error) {
        sendJson(res, 400, { error: error.message })
      }
      return
    }
    if (pathname === '/compact' && req.method === 'POST') {
      // 手动压缩本地库：清理追加历史（磁盘变小、下次启动变快）。实例保持可用。
      if (this._compacting) { sendJson(res, 409, { error: '已有一次压缩在进行中' }); return }
      const mem = this.engine?.local?.mem
      if (!mem) { sendJson(res, 503, { error: '本地引擎未就绪' }); return }
      this._compacting = true
      try {
        sendJson(res, 200, await mem.compact())
      } catch (error) {
        sendJson(res, 500, { error: error.message })
      } finally {
        this._compacting = false
      }
      return
    }
    // 配置向导：分三步探测 Hindsight 是否真的能用。
    // 为什么要有第③步：Hindsight 没有配 LLM 时服务照样能起、banks 列表照样能拉，
    // 但 retain 会失败 —— 面板一片绿，记忆却一条也写不进去，用户根本无从察觉。
    // 第③步用官方 dry-run-extract 端点做一次最小抽取（不落库），
    // 是唯一能证明「LLM 现在真的可用」的判据。实测 1.2.0 上 health/llm
    // 端点 feature flag 为 false（404），不能依赖它。
    if (pathname === '/hindsight-probe') {
      const base = String(this.cfg.hindsightUrl || '').replace(/\/+$/, '')
      // 可选：本次探测用的临时 key。只作用于这一次请求，不写 cfg、不落盘。
      // 用途是让面板的「检测」成为纯只读操作 —— 用户想测一下手里的 key 能不能用，
      // 不该顺带把明文存到磁盘。缺省时回落到已保存的 cfg.hindsightKey。
      let probeKey = this.cfg.hindsightKey
      if (req.method === 'POST') {
        let probeBody = ''
        for await (const chunk of req) probeBody += chunk
        try {
          const tmpKey = (JSON.parse(probeBody || '{}').hindsightKey || '').trim()
          if (tmpKey) probeKey = tmpKey
        } catch { /* body 非法就当没传，继续用已保存的 key */ }
      }
      const out = {
        url: base,
        ok: false,
        steps: {
          port: { ok: false, detail: '' },
          api: { ok: false, detail: '', banks: [], version: null },
          llm: { ok: false, detail: '', skipped: false, usage: null },
        },
      }
      if (!base) {
        out.steps.port.detail = '未配置 Hindsight 地址'
        sendJson(res, 200, out)
        return
      }
      const getJson = async (pathname2, ms) => {
        const ctl = new AbortController()
        const timer = setTimeout(() => ctl.abort(), ms)
        try {
          const r = await fetch(`${base}${pathname2}`, { signal: ctl.signal, headers: { accept: 'application/json', ...(probeKey ? { authorization: `Bearer ${probeKey}` } : {}) } })
          if (!r.ok) throw new Error(`HTTP ${r.status}`)
          return await r.json()
        } finally { clearTimeout(timer) }
      }

      // ① 端口可达 + API 健康
      try {
        const h = await getJson('/health', 3000)
        out.steps.port.ok = true
        out.steps.port.detail = `数据库 ${h.database || '未知'}，连接 ${h.db_acquire_ms != null ? h.db_acquire_ms + 'ms' : '未知'}`
      } catch (error) {
        out.steps.port.detail = /abort/i.test(error.message)
          ? `连接超时（${base} 无响应）`
          : `连不上（${error.message}）`
        sendJson(res, 200, out)
        return
      }

      // ② 拉 banks 列表 + 版本，顺便确认 bank 是否存在
      let chosenBank = ''
      try {
        const [banksRes, verRes] = await Promise.all([
          getJson('/v1/default/banks', 5000),
          getJson('/version', 5000).catch(() => null),
        ])
        const list = Array.isArray(banksRes) ? banksRes : (banksRes.banks || [])
        out.steps.api.banks = list.map((b) => ({
          bank_id: b.bank_id,
          fact_count: Number(b.fact_count) || 0,
          last_write_at: b.last_write_at || null,
        })).sort((a, b) => b.fact_count - a.fact_count).slice(0, 50)
        out.steps.api.version = verRes && verRes.api_version ? verRes.api_version : null
        out.steps.api.ok = true
        out.steps.api.detail = `发现 ${list.length} 个 bank` + (out.steps.api.version ? `，API ${out.steps.api.version}` : '')

        // 选 bank：显式配置优先，其次当前引擎已选的，最后 fact_count 最大的
        const cfgBank = String(this.cfg.bank || '').trim()
        const curBank = this.engine?.hindsight?.bank || ''
        const ids = out.steps.api.banks.map((b) => b.bank_id)
        if (cfgBank && ids.includes(cfgBank)) chosenBank = cfgBank
        else if (curBank && ids.includes(curBank)) chosenBank = curBank
        else chosenBank = out.steps.api.banks[0]?.bank_id || ''
        out.steps.api.chosen = chosenBank
        if (cfgBank && !ids.includes(cfgBank)) {
          out.steps.api.detail += `；配置的 bank「${cfgBank}」不存在，将回退到 ${chosenBank || '（无）'}`
          out.steps.api.configBankMissing = true
        }
      } catch (error) {
        out.steps.api.detail = `banks 列表取不到（${error.message}）`
        sendJson(res, 200, out)
        return
      }

      // ③ LLM 可用性：用 dry-run-extract 做一次最小抽取（不落库）
      if (!chosenBank) {
        out.steps.llm.skipped = true
        out.steps.llm.detail = '没有可用 bank，跳过 LLM 检测'
        sendJson(res, 200, out.steps.api.ok ? { ...out, ok: false } : out)
        return
      }
      const t0 = Date.now()
      try {
        const ctl = new AbortController()
        const timer = setTimeout(() => ctl.abort(), 30000)
        let body
        try {
          const r = await fetch(`${base}/v1/default/banks/${encodeURIComponent(chosenBank)}/memories/dry-run-extract`, {
            method: 'POST',
            signal: ctl.signal,
            headers: { 'content-type': 'application/json', accept: 'application/json', ...(probeKey ? { authorization: `Bearer ${probeKey}` } : {}) },
            body: JSON.stringify({ content: 'connectivity probe', context: 'memory nebula setup wizard' }),
          })
          if (!r.ok) {
            const text = await r.text().catch(() => '')
            throw new Error(`HTTP ${r.status}${text ? ' ' + text.slice(0, 160) : ''}`)
          }
          body = await r.json()
        } finally { clearTimeout(timer) }
        out.steps.llm.ok = true
        out.steps.llm.usage = body && body.usage ? body.usage : null
        out.steps.llm.detail = `LLM 可用（${Date.now() - t0}ms` + (out.steps.llm.usage && out.steps.llm.usage.total_tokens ? `，本次探测 ${out.steps.llm.usage.total_tokens} tokens` : '') + '）'
      } catch (error) {
        out.steps.llm.detail = /abort/i.test(error.message)
          ? 'LLM 调用超时（>30s），可能是 provider 不可达或模型响应过慢'
          : `LLM 不可用：${error.message}`
      }

      out.ok = out.steps.port.ok && out.steps.api.ok && out.steps.llm.ok
      sendJson(res, 200, out)
      return
    }
    if (pathname === '/connection-settings') {
      if (req.method === 'GET') {
        // 只回显是否已配置与脱敏预览，绝不返回明文 key
        const key = String(this.cfg.hindsightKey || '')
        sendJson(res, 200, {
          hindsightUrl: this.cfg.hindsightUrl || '',
          hasKey: Boolean(key),
          keyHint: key ? `${key.slice(0, 3)}***${key.slice(-3)}` : '',
          source: this.keySource || 'none',
          vaultSupported: keyVault.supported,
          // 是否已持久化（重启后会自动恢复），面板据此提示"已保存"
          persisted: this.keySource === 'vault' || this.keySource === 'env',
        })
        return
      }
      if (req.method === 'POST') {
        let body = ''
        for await (const chunk of req) body += chunk
        try {
          const input = JSON.parse(body || '{}')
          if (typeof input.hindsightUrl === 'string' && input.hindsightUrl.trim()) {
            this.cfg.hindsightUrl = input.hindsightUrl.trim().replace(/\/+$/, '')
          }
          if (typeof input.hindsightKey === 'string') {
            const nextKey = input.hindsightKey.trim()
            this.cfg.hindsightKey = nextKey
            this.keySource = nextKey ? 'panel' : 'none'
            if (this.engine.hindsight) this.engine.hindsight.base = this.cfg.hindsightUrl
            // 持久化：用 Windows DPAPI（当前用户作用域）加密写入，重启后自动恢复。
            // 空值表示清除已保存的 key。
            try {
              const persisted = keyVault.saveKey(DEFAULT_DSH_HOME, nextKey)
              if (persisted) this.keySource = nextKey ? 'vault' : 'none'
              this.keyPersisted = persisted
            } catch (e) {
              this.keyPersisted = false
              this.keyPersistError = e.message
            }
          }
          // 立即重连验证
          let ok = false
          try {
            if (this.engine.hindsight) ok = await this.engine.hindsight.recheck().then((r) => r.after)
          } catch { /* ignore */ }
          sendJson(res, 200, {
            ok: true,
            connected: ok,
            hindsightUrl: this.cfg.hindsightUrl,
            hasKey: Boolean(this.cfg.hindsightKey),
            persisted: this.keyPersisted === true,
            persistError: this.keyPersistError || '',
            note: this.keyPersisted
              ? 'API key 已用 Windows DPAPI（当前用户）加密保存，重启后自动恢复'
              : 'API key 仅保存在本进程内存，重启后需重新设置（DPAPI 不可用或保存失败）',
          })
        } catch (error) {
          sendJson(res, 400, { error: error.message })
        }
        return
      }
    }
    if (pathname === '/observe' && req.method === 'POST') {
      let body = ''
      for await (const chunk of req) body += chunk
      try {
        const input = JSON.parse(body || '{}')
        const r = await this.observe(input)
        sendJson(res, 200, r)
      } catch (error) {
        sendJson(res, 400, { error: error.message })
      }
      return
    }
    if (pathname === '/consolidate' && req.method === 'POST') {
      try { sendJson(res, 200, await this.engine.consolidate()) } catch (error) { sendJson(res, 500, { error: error.message }) }
      return
    }

    sendJson(res, 404, { error: 'not found', path: pathname })
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.stopExternalWatch()
    for (const client of this.clients) { try { client.end() } catch { /* ignore */ } }
    this.clients.clear()
    if (this.server) { try { this.server.close() } catch { /* ignore */ } this.server = null }
    this.engine.close().catch(() => {})
  }
}

// req.on('close') 的辅助（避免 close 时再写）
function req_on_close(res, fn) {
  res.rawReq?.on?.('close', fn)
  res.on('close', fn)
  res.on('error', fn)
}

export async function start(overrides = {}) {
  const cfg = loadConfig(overrides)
  const firstPort = cfg.port

  // 2026-11-24：不再盲试 12 个端口，改为「先探复用，探不通就退出」。
  //
  // 历史 bug：旧逻辑对每个端口先 probeService（超时仅 600ms），
  // 探不到就 listen，EADDRINUSE 再 continue 到下一个端口。
  // 已有实例在忙（索引回写 24MB 时 /healthz 会超过 600ms）时探测超时，
  // 被误判为「端口空闲」，listen 又撞 EADDRINUSE，于是换到 +1 端口起新实例。
  // 实测一天内积累出 12 个实例（8898~8909），各占 ~500MB 内存、持续空转 CPU，
  // 且并发写同一个 index.json，留下大量 20MB 的 .tmp 残留。
  //
  // 现在：只认第一个端口（配置端口）。探到本服务就复用；探不到就说明
  // 端口被占用或已有实例不健康——两种情况下**都不该再起新实例**，直接退出，
  // 交给插件宿主（DSH）决定是否重启。一个插件只应有一个实例。
  const existing = await probeService(firstPort, 3000)
  if (existing && existing.service === SERVICE) {
    console.log(`[memory-nebula] reusing server on 127.0.0.1:${firstPort} (${existing.mode})`)
    return { port: firstPort, mode: existing.mode, reused: true, stop() {} }
  }

  const instance = new MemoryNebulaServer({ ...cfg, port: firstPort })
  try {
    await instance.listen()
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      // 端口被占但没有健康的本服务应答：多半是上一个实例还在启动或已失联。
      // 再起一个只会加剧问题（多实例写同一份数据），因此退出而不是换端口。
      throw new Error(
        `port ${firstPort} is in use but no healthy memory-nebula responded; ` +
        `refusing to start a second instance (previous instance may still be shutting down)`
      )
    }
    throw error
  }
  try {
    await instance.init()
    instance.ready = true
    instance.startTimers()
    console.log(`[memory-nebula] http://127.0.0.1:${instance.port}/ (${instance.engine.mode})`)
    return instance
  } catch (error) {
    instance.stop()
    throw error
  }
}

async function probeService(port, timeoutMs = 600) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } })
    if (!res.ok) return null
    const json = await res.json()
    return json && json.service ? json : null
  } catch {
    return null
  }
}

const invokedDirectly = (() => {
  try {
    if (!process.argv[1]) return false
    return path.resolve(process.argv[1]).toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase()
  } catch {
    return false
  }
})()

if (invokedDirectly) {
  start()
    .then((instance) => {
      if (instance.reused) process.exit(0)
      const shutdown = () => { instance.stop(); process.exit(0) }
      process.on('SIGINT', shutdown)
      process.on('SIGTERM', shutdown)
    })
    .catch((error) => {
      console.error('[memory-nebula] failed to start:', error)
      process.exit(1)
    })
}
