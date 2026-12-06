/**
 * P0 任务契约：与 JSONL 记忆库同目录的轻量持久化，不参与召回/衰减。
 *
 * 目标：在上下文被滑窗剪掉之前，至少保留任务目标、硬约束和已定决策；
 * pre-step 每次检查契约是否还在 surface 中，不在就重新注入。
 *
 * 只做规则抽取，不调用 LLM。
 */
import fs from 'node:fs'
import path from 'node:path'

const FILE = 'task-contracts.json'
const MAX_ITEMS = 8
const MAX_TEXT = 180
const MAX_CONTRACTS = 500

export function contractFile(dataDir) {
  return path.join(dataDir, FILE)
}

export function readContracts(dataDir) {
  try {
    const value = JSON.parse(fs.readFileSync(contractFile(dataDir), 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

export function writeContracts(dataDir, all) {
  fs.mkdirSync(dataDir, { recursive: true })
  const target = contractFile(dataDir)
  const tmp = `${target}.tmp-${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n', 'utf8')
  fs.renameSync(tmp, target)
}

function clean(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)
}

function pushUnique(list, value) {
  const text = clean(value)
  if (!text || list.includes(text)) return
  list.push(text)
  if (list.length > MAX_ITEMS) list.splice(0, list.length - MAX_ITEMS)
}

function emptyContract(sessionId) {
  return {
    sessionId,
    objective: '',
    currentTask: '',
    constraints: [],
    decisions: [],
    turn: 0,
    version: 0,
    updatedAt: 0,
  }
}

/** 过短、纯确认/继续语不算新任务，避免把“继续”写成 currentTask。 */
function isFollowUp(text) {
  const s = clean(text)
  if (!s) return true
  if (s.length > 24) return false
  return /^(好|好的|可以|行|嗯|继续|接着|下一步|然后|再|确认一下|确认|收到|对|ok|okay|go on|yes)/i.test(s)
}

/** 判断一条用户消息是否值得成为“当前任务”。 */
function isTaskText(text) {
  const s = clean(text)
  if (!s) return false
  if (s.length > 24) return true
  if (isFollowUp(s)) return false
  return /实现|修复|添加|新增|拉取|检查|确认|看看|做|改|写|排查|分析|优化|部署|运行|测试|帮我|请|需要|开始|完成|加|删|清理|同步|发布|上传|下载|处理/.test(s)
}

/** 合并一条用户消息，返回最新契约；不写盘（便于测试）。 */
export function mergeContract(current, { sessionId, text, turn }) {
  const c = current && typeof current === 'object'
    ? {
        ...emptyContract(sessionId),
        ...current,
        constraints: [...(current.constraints || [])],
        decisions: [...(current.decisions || [])],
      }
    : emptyContract(sessionId)
  const before = JSON.stringify([c.objective, c.currentTask, c.constraints, c.decisions])
  const cleanText = clean(text)
  if (!c.objective) c.objective = cleanText
  if (!c.currentTask) c.currentTask = isTaskText(cleanText) ? cleanText : c.objective
  else if (isTaskText(cleanText) && c.currentTask !== cleanText) c.currentTask = cleanText

  const sentences = String(text || '').split(/[。！？\n；;]/).map(clean).filter(Boolean)
  for (const sentence of sentences) {
    if (/以后都|决定|采用|统一|保留|只准|只能/.test(sentence)) pushUnique(c.decisions, sentence)
    else if (/必须|不要|不能|禁止|不准|务必|约束|要求/.test(sentence)) pushUnique(c.constraints, sentence)
  }
  c.turn = Number(turn) || c.turn
  c.updatedAt = Date.now()
  // 只有展示内容变化时才 bump version；避免每条普通用户消息都重复注入。
  if (JSON.stringify([c.objective, c.currentTask, c.constraints, c.decisions]) !== before) {
    c.version = (Number(c.version) || 0) + 1
  }
  return c
}

/** 写入一条用户消息，返回最新契约。旧 session 超过上限时按 updatedAt 淘汰。 */
export function updateContract(dataDir, input) {
  const all = readContracts(dataDir)
  const contract = mergeContract(all[input.sessionId], input)
  all[input.sessionId] = contract
  const ids = Object.keys(all)
  if (ids.length > MAX_CONTRACTS) {
    ids.sort((a, b) => (Number(all[a].updatedAt) || 0) - (Number(all[b].updatedAt) || 0))
    for (const id of ids.slice(0, ids.length - MAX_CONTRACTS)) delete all[id]
  }
  writeContracts(dataDir, all)
  return contract
}
