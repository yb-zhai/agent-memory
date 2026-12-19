/**
 * DSH-memory-nebula — MemoryEngine 抽象层。
 * 仓库：https://github.com/yb-zhai/agent-memory
 *
 * 统一三后端为同一个数据面，供 server.js 和 panel 使用：
 *   - LocalBackend      — 纯文件 JSONL（NebulaMemory，零依赖，默认/兜底）
 *   - HindsightBackend  — Hindsight HTTP API（可选叠加：检索增强 + 可视化数据源）
 *   - （legacy live_server.py 代理已废弃，不进入本插件）
 *
 * 原则：
 *   - 核心引擎永远可独立运行（LocalBackend 永远可用）；
 *   - 探测到 Hindsight 才叠加其数据；不可用/未安装自动降级单机，不报错、不伪造。
 *
 * 统一模型 UnifiedMemory：
 *   node { id, text, kind, tags[], importance, ts, factType?, score? }
 *   edge { a, b, w, kind }
 *   stats { nodes, edges, documents }
 * kind 映射（Local 为主；Hindsight 层 factType 映射到 kind）：
 *   episode → experience；fact → observation/world；profile/note/summary → observation
 */

import { TraceWriter } from './trace-writer.mjs'

export const MODES = Object.freeze({
  LOCAL: 'local',       // 纯单机 JSONL（默认）
  HYBRID: 'hybrid',     // Local + Hindsight 叠加
  HINDSIGHT: 'hindsight', // 仅 Hindsight（当前不使用，保留语义）
})

// Hindsight fact_type → 本地 kind 的归并映射（用于统一面板展示）
export function factTypeToKind(factType) {
  const t = String(factType || '').toLowerCase()
  if (t === 'experience') return 'episode'
  if (t === 'observation' || t === 'world') return 'fact'
  return 'fact'
}

function clamp(n, lo, hi) {
  const v = Number(n)
  if (!Number.isFinite(v)) return lo
  return v < lo ? lo : v > hi ? hi : v
}

function num(v, fb) {
  const n = Number(v)
  return Number.isFinite(n) ? n : fb
}

export class LocalBackend {
  constructor(engine) {
    this.engine = engine
    this.mem = null
  }

  get id() { return 'local' }
  get label() { return '单机 JSONL' }

  async init() {
    const { NebulaMemory } = await import('../memory/index.mjs')
    const dir = this.engine.cfg.dataDir
    // 把日志接进 store：否则 init() 里的告警（如残留 tmp 清理）会被静默丢弃
    this.mem = new NebulaMemory({
      dir,
      // 可选存储后端（默认 file；cfg.backend='sqlite' 时走 sqlite 独立模式）
      backend: this.engine.cfg.backend === 'sqlite' ? 'sqlite' : 'file',
      log: (msg) => { try { this.engine.log(msg) } catch { /* 日志失败不影响主流程 */ } },
      // 内容清洗开关（默认开）：关掉后正文原样存储，便于用户保留完整原文
      options: {
        sanitizeContent: this.engine.cfg.sanitizeContent !== false,
        // 本地拼音检索默认关（薄索引 +~1.5KB/节点）；在 memory-nebula.json 里设 pinyinIndex: true 开启。
        pinyinIndex: this.engine.cfg.pinyinIndex === true,
        fuzzyPinyin: this.engine.cfg.fuzzyPinyin !== false,
      },
    })
    await this.mem.init()
    this.engine.log(`local backend ready dir=${dir}`)
  }

  async close() {
    if (this.mem) { try { await this.mem.close() } catch { /* ignore */ } this.mem = null }
  }

  async remember(input) {
    return this.mem.remember(input)
  }

  async observe(input) {
    return this.mem.observe(input)
  }

  async recallFragments(query, opts) {
    return this.mem.recallFragments(query, opts)
  }

  async recall(query, opts) {
    return this.mem.recall(query, opts)
  }

  async consolidate() {
    return this.mem.consolidate()
  }

  async tick(opts) {
    return this.mem.tick(opts)
  }

  async stats() {
    // close() 后 this.mem 为 null；后台探测任务（_connectHindsightBackground）可能
    // 在 close() 之后才跑 refreshStats，此时要安全返回而不是抛 null 读属性。
    return this.mem ? this.mem.stats() : { nodes: 0, edges: 0 }
  }

  async graph() {
    // Local 后端：从 exportAll 里取节点/边，拼成 panel 要的 graph 形状
    const all = this.mem.exportAll()
    const nodes = (all.nodes || []).map((n) => ({
      id: n.id,
      text: n.text,
      fact_type: n.kind,
      ts: n.ts,
      w: 1, // panel 权重占位，本地引擎用 score 表达
    }))
    const edges = (all.edges || []).map((e) => ({
      id: `${e.a}::${e.b}`,
      source: e.a,
      target: e.b,
      weight: e.w,
      kind: e.kind,
    }))
    return { nodes, edges, rev: Date.now() }
  }

  layerStats() {
    return this.mem.layerStats()
  }

  async forget(id) {
    return this.mem.forget(id)
  }
}

export class HindsightBackend {
  constructor(engine) {
    this.engine = engine
    this.base = ''
    this.bank = ''
    this.available = false
    this.statsCache = {}
  }

  get id() { return 'hindsight' }
  get label() { return 'Hindsight HTTP API' }

  bankPath(bank) {
    return `/v1/default/banks/${encodeURIComponent(bank)}`
  }

  async _fetchJson(url, opts = {}, timeoutMs = 8000) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(url, {
        ...opts,
        signal: controller.signal,
        headers: { accept: 'application/json', ...this._authHeaders(), ...(opts.headers || {}) },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`)
      return await res.json()
    } finally {
      clearTimeout(timer)
    }
  }

  /** API key 只从运行时配置读取，不进日志、不落盘。未配置时返回空对象。 */
  _authHeaders() {
    const key = String(this.engine.cfg.hindsightKey || '').trim()
    return key ? { authorization: `Bearer ${key}` } : {}
  }

  async _probe() {
    try {
      const res = await fetch(`${this.base}/health`, { signal: AbortSignal.timeout(1500), headers: { accept: 'application/json', ...this._authHeaders() } })
      if (!res.ok) return false
      const json = await res.json().catch(() => null)
      return json && (json.status === 'healthy' || json.status === 'ok' || json.database === 'connected')
    } catch {
      return false
    }
  }

  async init() {
    const base = String(this.engine.cfg.hindsightUrl || '').replace(/\/+$/, '')
    if (!base) { this.available = false; return false }
    this.base = base
    return this._tryConnect()
  }

  /**
   * 探测 + 建立连接（选 bank + 刷新 stats）。
   * 可重复调用：既是启动时的 init，也是周期重探测的核心。
   * @returns {boolean} 本次是否处于「已连接」状态
   */
  async _tryConnect() {
    if (!this.base) { this.available = false; return false }
    const up = await this._probe()
    if (!up) {
      if (this.available) this.engine.log('hindsight lost, downgrading to local-only')
      this.available = false
      return false
    }
    // 健康则选 bank + 刷新（幂等，重复调用安全）
    try {
      const banks = await this._fetchJson(`${this.base}/v1/default/banks`)
      const list = Array.isArray(banks) ? banks : (banks.banks || [])
      const cfgBank = this.engine.cfg.bank
      if (cfgBank) {
        this.bank = cfgBank
      } else if (list.length) {
        const profile = process.env.DSH_PROFILE || process.env.MEMORY_NEBULA_BANK || ''
        const preferred = list.find((b) => b.bank_id === `coding-agent::${profile}`)
        this.bank = (preferred || list.slice().sort((a, b) => (num(b.fact_count, 0) - num(a.fact_count, 0)))[0]).bank_id
      }
      if (!this.bank) { this.available = false; return false }
      await this._refreshStats()
      if (!this.available) this.engine.log(`hindsight overlay ready bank=${this.bank}`)
      this.available = true
      return true
    } catch (error) {
      if (this.available) this.engine.log(`hindsight overlay lost: ${error.message}`)
      this.available = false
      return false
    }
  }

  /** 周期重探测：返回是否发生了「可用性翻转」。由 MemoryEngine 驱动。 */
  async recheck() {
    const before = this.available
    const after = await this._tryConnect()
    return { before, after, flipped: before !== after }
  }

  async _refreshStats() {
    try {
      this.statsCache = await this._fetchJson(`${this.base}${this.bankPath(this.bank)}/stats`, {}, this.engine.cfg.requestTimeoutMs)
    } catch { /* keep cache */ }
  }

  async stats() {
    if (!this.available) return null
    await this._refreshStats().catch(() => {})
    return this.statsCache
  }

  async graph() {
    if (!this.available) return { nodes: [], edges: [], rev: Date.now() }
    const types = ['experience', 'observation', 'world']
    const results = await Promise.allSettled(
      types.map((t) => this._fetchJson(`${this.base}${this.bankPath(this.bank)}/graph?type=${encodeURIComponent(t)}&limit=${this.engine.cfg.graphNodes}`, {}, this.engine.cfg.requestTimeoutMs).catch(() => ({ nodes: [], edges: [] }))),
    )
    const nodes = new Map()
    const edges = new Map()
    results.forEach((res, idx) => {
      if (res.status !== 'fulfilled') return
      const type = types[idx]
      for (const raw of res.value.nodes || []) {
        const d = raw && raw.data
        if (!d || !d.id) continue
        nodes.set(d.id, { id: d.id, text: String(d.text || d.label || '').slice(0, 300), fact_type: type, ts: Date.parse(d.date || '') || 0, w: 1 })
      }
      for (const raw of res.value.edges || []) {
        const d = raw && raw.data
        if (!d || !d.source || !d.target) continue
        edges.set(d.id, [d.source, d.target, num(d.weight, 0)])
      }
    })
    const nodeIds = new Set(nodes.keys())
    const edgeList = [...edges.values()].filter(([s, t]) => nodeIds.has(s) && nodeIds.has(t)).map(([source, target, weight]) => ({ id: `${source}::${target}`, source, target, weight }))
    return { nodes: [...nodes.values()], edges: edgeList, rev: Date.now() }
  }

  async recall(query) {
    if (!this.available || !this.bank) return null
    try {
      return await this._fetchJson(
        `${this.base}${this.bankPath(this.bank)}/memories/recall`,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) },
        30000,
      )
    } catch {
      return null
    }
  }
}

/**
 * MemoryEngine：组合 Local + Hindsight，暴露统一接口。
 */
export class MemoryEngine {
  constructor(cfg, logger) {
    this.cfg = cfg
    this._log = logger || (() => {})
    this.local = new LocalBackend(this)
    this.hindsight = new HindsightBackend(this)
    this.mode = MODES.LOCAL
    this.lastStats = null
    this._lastRecheckAt = 0
    // Hindsight 迟滞：升级需 1 次探测成功，降级需连续 3 次失败。
    // 单次 /health 抖动不再触发 hybrid<->local 翻转（曾出现 2458 次翻转拖垮主循环）。
    this._hsFailStreak = 0
    // 把 Hindsight 召回写回 brain.recall_trace，喂给 brain_dynamics.py 的 hebb/prune。
    // legacy live_server 停用后该表断更，赫布链路空转（2026-11 排查结论）。写入失败不影响召回。
    this.traceWriter = new TraceWriter(this.cfg, (m) => this.log(m))
  }

  log(msg) {
    this._log(`[memory-nebula] ${msg}`)
  }

  async init() {
    // 本地是保底，必须就绪后才能算「可用」；Hindsight 是增强，探测放后台并发，
    // 不阻塞 ready。之前这里 await 本地 + await Hindsight（~2.4s + ~3.5s 串行），
    // 冷启动被 Hindsight 的 _probe 超时 + bank 列表 + stats 拖到 6 秒。
    // 现在：本地就绪即返回，Hindsight 探测完成后自动升/降级 mode（复用 recheck 路径）。
    await this.local.init()
    this.mode = MODES.LOCAL
    this.log(`engine mode=${this.mode} (hindsight probing in background)`)
    await this.refreshStats()
    // 后台并发探测 Hindsight：完成即切 hybrid，失败保持 local，全程不阻塞调用方。
    this._hindsightProbe = this._connectHindsightBackground()
  }

  /** 后台连接 Hindsight：探测 + 选 bank + 刷新 stats，完成后自动升/降级 mode。
   *  失败（未装 / 未起 / 超时）静默保持 local，不抛错、不阻塞。 */
  async _connectHindsightBackground() {
    try {
      const hs = await this.hindsight.init()
      if (hs) {
        this.mode = MODES.HYBRID
        this.log('hindsight overlay ready -> mode=hybrid')
      } else if (this.hindsight.base) {
        this.log('hindsight not ready, stay local (recheck will retry)')
      }
      await this.refreshStats()
    } catch (error) {
      this.log(`hindsight background probe failed, stay local: ${error.message}`)
    }
  }

  async close() {
    await this.local.close()
  }

  /**
   * 周期重探测 Hindsight，自动在 local / hybrid 之间升降级。
   * 通用化：覆盖「Hindsight 后启动」「分时段（夜晚才起 API）」「中途掉线重启」等场景，
   * 不依赖使用者的启动顺序。
   * @param {number} intervalMs 距上次重探测的最小间隔
   * @returns {boolean} 是否发生了模式翻转
   */
  async maybeRecheckHindsight(intervalMs = 30000) {
    const now = Date.now()
    if (now - this._lastRecheckAt < intervalMs) return false
    this._lastRecheckAt = now
    if (!this.hindsight.base) return false // 未配置 Hindsight，永远 local

    const res = await this.hindsight.recheck()
    // 迟滞判定：探测成功立刻清零失败计数并升 hybrid；
    // 探测失败累积到 3 次才降级，避免单次抖动造成 mode flip。
    if (res.after) {
      this._hsFailStreak = 0
    } else {
      this._hsFailStreak += 1
    }
    const wantDowngrade = this._hsFailStreak >= 3
    let newMode = this.mode
    if (res.after && this.mode !== MODES.HYBRID) newMode = MODES.HYBRID
    else if (wantDowngrade && this.mode !== MODES.LOCAL) newMode = MODES.LOCAL
    if (newMode !== this.mode) {
      const prev = this.mode
      this.mode = newMode
      this.log(`mode transition: ${prev} -> ${newMode} (failStreak=${this._hsFailStreak})`)
      await this.refreshStats()
      return true
    }
    if (res.after) {
      // 仍 hybrid：刷新一下 stats，保持叠加数据新鲜
      await this.refreshStats()
    }
    return false
  }

  async refreshStats() {
    const local = await this.local.stats()
    const hs = await this.hindsight.stats()
    this.lastStats = {
      local: {
        nodes: num(local && local.nodes, 0),
        edges: num(local && local.edges, 0),
      },
      hindsight: hs ? {
        nodes: num(hs.total_nodes, 0),
        links: num(hs.total_links, 0),
        documents: num(hs.total_documents, 0),
      } : null,
    }
    return this.lastStats
  }

  async remember(input) { return this.local.remember(input) }
  async observe(input) { return this.local.observe(input) }
  async consolidate() { return this.local.consolidate() }
  async tick(opts) { return this.local.tick(opts) }
  async forget(id) { return this.local.forget(id) }

  /**
   * 把「别的进程刚写进同一数据目录」的记忆吸收进本实例的内存索引。
   *
   * 为什么需要：面板是长驻进程，启动时一次性把 nodes.jsonl 全量读进内存，
   * 之后不再读盘；MCP/另一个 DSH 写入时只改磁盘，面板侧的 counts 与图仍是旧快照，
   * 表现就是「不刷新看不到新数据」。store 里早就有按字节边界做增量吸收的实现，
   * 但此前只有 MCP 侧通过 NEBULA_WATCH_EXTERNAL_WRITES 开启，面板从未调用。
   * @returns {{changed:boolean, reloaded?:boolean}} 是否有新增量或发生了整库重载。
   */
  syncExternal() {
    if (!this.local || !this.local.mem) return { changed: false }
    const r = this.local.mem._syncExternalAppends()
    // 镜像吸收了新节点 → id 桥必须重建，否则新节点的 hindsight_id 映射不到，
    // RRF 会把它们当成「没有本地身份」直接丢掉（长期运行的面板进程尤其明显）。
    if (r && (r.changed || r.reloaded)) this._hsBridge = null
    return r
  }

  /** 统一召回：Local 四臂为主；Hindsight 命中作为附加证据（可选叠加）。
   *  两侧**并发**请求（Promise.all），不再串行等待 —— 之前 Hindsight 慢时会把
   *  整体召回拖到它的超时（30s），本地明明 2460ms 就能出结果也得干等。
   *  现在整体耗时 = max(本地, Hindsight)，且 Hindsight 受 requestTimeoutMs 硬超时兜底。
   *
   *  ## rrfFuse（2026-12-10 加，默认关）
   *  此前两路只是并列返回（`{ ...local, hindsight }`），**排名从不合并** ——
   *  本地结果永远是最终顺序，Hindsight 只是挂在旁边的证据。
   *  实测（521 查询同一 gold）：真做 RRF 时 R@5 33.0→38.4、R@20 46.4→47.6，
   *  说明两路确实互补。所以加一个开关，默认关（不改变现有行为），
   *  打开后用 RRF 把两路排名合成一份。
   *
   *  ## 合并前必须先过 id 桥
   *  Hindsight 返回的是它自己的 UUID，本地是星云节点 id（mm…），
   *  直接按 id 合并等于两条平行世界各算各的。桥用两级（实测映射率 33.6%→70.2%）：
   *    ① 节点 meta.hindsight_id 精确匹配
   *    ② 同 document_id 内按正文 2-gram 重合度择优（至少共享 3 个 token）
   *  映射不上的 Hindsight 条目直接丢弃 —— 它没有本地身份，进不了本地排序。
   */
  async recall(query, opts = {}) {
    // 本地是保底，必须成功；Hindsight 是增强，失败/超时都不阻塞主链路。
    const t0 = Date.now()
    const fuseOn = opts.rrfFuse ?? this.cfg.rrfFuse === true
    // 开融合时给 Hindsight 更长的预算：它走 reranker，实测单次 4.0~7.2 秒
    // （"记忆星云 RRF 融合" 7.2s），而默认的 3s 硬超时会让它**几乎永远超时** ——
    // 那样 rrfFuse 打开也等于没开（实测 hindsightCount=0，融合退化成纯本地）。
    // 纯叠加模式（fuseOn=false）不需要这个数据改变排序，维持 3s 把首字延迟压住。
    const hsBudget = fuseOn
      ? num(opts.hindsightTimeoutMs, num(this.cfg.rrfHindsightTimeoutMs, 12000))
      : undefined
    const hindsightPromise = this.hindsight.available
      ? this._recallHindsightBounded(query, hsBudget)
      : Promise.resolve(null)

    const [local, hindsight] = await Promise.all([
      this.local.recallFragments(query, opts),
      hindsightPromise,
    ])
    // 补写 brain.recall_trace（fire-and-forget，失败静默）→ 恢复 hebb/prune 数据源
    try {
      this.traceWriter.write(query, hindsight, Date.now() - t0, local && local.fragments)
    } catch (e) {
      this.log(`[trace] write dispatch failed: ${e.message}`)
    }

    // 默认路径：保持原样（本地为主，Hindsight 并列返回），不改变现有行为
    if (!fuseOn) return { ...local, hindsight }

    const fused = this._rrfFuse(local, hindsight, opts)
    return { ...local, ...fused, hindsight }
  }

  /**
   * 把本地四臂结果与 Hindsight 结果按 RRF 合并成一份排名。
   * @returns {{fragments:Array, fused:true, fuseInfo:Object}} 覆盖用的字段
   */
  _rrfFuse(local, hindsight, opts = {}) {
    const k = num(opts.rrfK, num(this.cfg.rrfK, 60))
    const localList = Array.isArray(local && local.fragments) ? local.fragments : []
    const hsResults = (hindsight && (hindsight.results || hindsight.memories)) || []

    // 本地名次（按返回顺序）
    const score = new Map()
    const byId = new Map()
    localList.forEach((f, i) => {
      if (!f || !f.id) return
      score.set(f.id, (score.get(f.id) || 0) + 1 / (k + i + 1))
      byId.set(f.id, f)
    })

    // Hindsight 名次（先过 id 桥）
    const bridge = this._bridgeHindsightIds(hsResults)
    let hsUsed = 0
    for (const [i, mapped] of bridge.entries()) {
      if (!mapped) continue
      hsUsed++
      score.set(mapped, (score.get(mapped) || 0) + 1 / (k + i + 1))
      if (!byId.has(mapped)) {
        const raw = hsResults[i]
        byId.set(mapped, {
          id: mapped,
          layer: 'hindsight',
          kind: String((raw && raw.type) || 'fact'),
          text: String((raw && raw.text) || ''),
          score: 0,
          arm: 'hindsight',
          hop: 0,
          why: '外脑',
        })
      }
    }

    const ranked = [...score.entries()].sort((a, b) => b[1] - a[1])
    const fragments = ranked
      .map(([id, s]) => {
        const f = byId.get(id)
        return f ? { ...f, rrf: Number(s.toFixed(6)) } : null
      })
      .filter(Boolean)

    return {
      fragments,
      fused: true,
      fuseInfo: {
        k,
        localCount: localList.length,
        hindsightCount: hsResults.length,
        hindsightMapped: hsUsed,
        mergedCount: fragments.length,
      },
    }
  }

  /**
   * Hindsight UUID → 本地节点 id。两级桥：
   *   ① meta.hindsight_id 精确匹配
   *   ② 同 document_id 内按正文 2-gram 重合择优（>=3 个 token）
   * @returns {Array<string|null>} 与入参等长，映射不上为 null
   */
  _bridgeHindsightIds(results) {
    if (!results || !results.length) return []
    if (!this._hsBridge) this._hsBridge = this._buildHsBridge()
    const { hs2id, doc2ids } = this._hsBridge
    const out = []
    for (const r of results) {
      if (!r) { out.push(null); continue }
      const direct = hs2id.get(r.id)
      if (direct) { out.push(direct); continue }
      const ids = r.document_id ? doc2ids.get(r.document_id) : null
      if (!ids || !ids.length) { out.push(null); continue }
      if (ids.length === 1) { out.push(ids[0]); continue }
      out.push(this._pickByTextOverlap(r.text, ids))
    }
    return out
  }

  /** 懒建 id 桥：一次性扫 exportAll()，之后常驻内存 */
  _buildHsBridge() {
    const hs2id = new Map()
    const doc2ids = new Map()
    const texts = new Map()
    try {
      const all = this.local.mem.exportAll()
      for (const n of all.nodes || []) {
        if (!n || !n.id) continue
        const meta = n.meta || {}
        if (meta.hindsight_id && !hs2id.has(meta.hindsight_id)) hs2id.set(meta.hindsight_id, n.id)
        if (meta.document_id) {
          if (!doc2ids.has(meta.document_id)) doc2ids.set(meta.document_id, [])
          doc2ids.get(meta.document_id).push(n.id)
        }
        texts.set(n.id, String(n.text || ''))
      }
      this.log(`hindsight id bridge built: ${hs2id.size} ids, ${doc2ids.size} docs`)
    } catch (e) {
      this.log(`hindsight id bridge failed: ${e.message}`)
    }
    this._hsBridge = { hs2id, doc2ids, texts }
    return this._hsBridge
  }

  /** 同一 document 内按 2-gram 重合度选最像的一条（至少共享 3 个 token） */
  _pickByTextOverlap(text, ids) {
    const tok = (s) => {
      const t = String(s || '').toLowerCase()
      const set = new Set()
      const runs = t.match(/\p{Script=Han}+/gu) || []
      let used = 0
      for (const run of runs) {
        if (used >= 160) break
        const lim = Math.min(run.length, 160 - used)
        for (let i = 0; i + 2 <= lim; i++) set.add(run.slice(i, i + 2))
        used += lim
      }
      return set
    }
    const q = tok(text)
    if (!q.size) return null
    const texts = this._hsBridge.texts
    let best = null
    let bestN = 0
    for (const id of ids) {
      const t = tok(texts.get(id))
      let n = 0
      for (const x of q) if (t.has(x)) n++
      if (n > bestN) { bestN = n; best = id }
    }
    return bestN >= 3 ? best : null
  }

  /** Hindsight 召回 + 硬超时：用独立的 hindsightRecallTimeoutMs（默认 3s）兜底，
   *  比通用 requestTimeoutMs（8s）更严 —— 外脑 3s 没回就降级纯本地，
   *  把对话首字延迟压住；同时覆盖 HindsightBackend.recall 内部的 30s 超时。
   *
   *  @param {number} [budgetMs] 覆盖默认超时。开 RRF 融合时由调用方传入更长的预算
   *         （实测 Hindsight 单次 4.0~7.2s，3s 会几乎必然超时 → 融合失效）。 */
  async _recallHindsightBounded(query, budgetMs) {
    const ms = num(budgetMs, num(this.cfg.hindsightRecallTimeoutMs, 3000))
    let timer
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), ms)
      if (timer && timer.unref) timer.unref()
    })
    const task = this.hindsight.recall(query).catch(() => null)
    const winner = await Promise.race([task, timeout])
    clearTimeout(timer)
    return winner
  }

  async graph() {
    const local = await this.local.graph()
    const hindsight = this.hindsight.available ? await this.hindsight.graph() : { nodes: [], edges: [] }
    // 合并：本地在前，Hindsight 追加去重（Hindsight 层作为叠加数据源）
    const seen = new Set(local.nodes.map((n) => n.id))
    const hNodes = hindsight.nodes.filter((n) => !seen.has(n.id))
    const hEdges = hindsight.edges.filter((e) => e && e.source && e.target && !seen.has(e.id))
    return {
      nodes: [...local.nodes, ...hNodes],
      edges: [...local.edges, ...hEdges],
      rev: Date.now(),
      sources: { local: local.nodes.length, hindsight: hNodes.length },
    }
  }

  state() {
    return {
      mode: this.mode,
      hindsightAvailable: this.hindsight.available,
      bank: this.hindsight.bank || '',
      stats: this.lastStats,
      layerStats: this.local.layerStats(),
      version: this.cfg.version,
    }
  }
}

export default MemoryEngine
