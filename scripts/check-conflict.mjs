#!/usr/bin/env node
/**
 * check-conflict.mjs —— 冲突裁决（谓词级 supersede）的回归
 *
 * 钉住：
 *   1. 同主体极性相反 → 旧的被标 superseded 且降权（只降权不删）
 *   2. 召回默认过滤 superseded；includeSuperseded=true 能查到历史
 *   3. 否定套否定（「我不是不喜欢」）不解析、不误判
 *   4. 不同主体 / 不同谓词类 / 同极性 都不冲突
 *   5. importance>=0.9 的永固节点豁免
 *   6. 持久化（重开走薄索引仍在）
 *   7. 中性语料不产生 claim（误伤率 0）
 *
 * 用法：node scripts/check-conflict.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { NebulaMemory } = await import(pathToFileURL(path.join(ROOT, 'memory', 'index.mjs')).href)
const conflict = (await import(pathToFileURL(path.join(ROOT, 'memory', 'conflict.cjs')).href)).default

let pass = 0
let fail = 0
const ok = (c, l, d) => {
  if (c) { pass++; console.log(`  ✅ ${l}${d ? ' — ' + d : ''}`) }
  else { fail++; console.log(`  ❌ ${l}${d ? ' — ' + d : ''}`) }
}

console.log('\n=== 0. parseClaim 单元 ===')
{
  const cases = [
    ['我喜欢 TypeScript', { p: 'preference', pol: '+' }],
    ['我讨厌 TypeScript', { p: 'preference', pol: '-' }],
    ['我不是不喜欢 TypeScript', null],
    ['我喜欢它', null],
    ['我用了三天才搞定', null],
    ['部署脚本要用 pnpm 而不是 npm', null],
    ['我改用 pnpm', null],
    ['我把 Docker 改成 Podman', { p: 'usage', pol: 'upd' }],
    ['现在用官方 VBS 启动后，端口变成 8898', null],
    ['CPU 设备计算音色相似度', null],
    ['我平时喜欢喝什么咖啡」仍能答出', null],
    ['我喜欢 TypeScript 的类型系统', { p: 'preference', pol: '+' }],
    ['我不用 npm 了', { p: 'usage', pol: '-' }],
    ['这个功能不错', null],
  ]
  for (const [text, want] of cases) {
    const c = conflict.parseClaim(text)
    const good = want == null ? c == null : !!c && c.p === want.p && c.pol === want.pol
    ok(good, `解析「${text}」`, c ? `${c.s}/${c.p}/${c.pol}` : 'null')
  }
}

console.log('\n=== 1. TypeScript 案例 ===')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conflict-'))
const mem = new NebulaMemory({ dir })
await mem.init()
{
  const like = await mem.remember({ text: '我喜欢 TypeScript', kind: 'fact' })
  ok(like.superseded.length === 0, '第一条（喜欢）没有取代谁')
  const hate = await mem.remember({ text: '我讨厌 TypeScript', kind: 'fact' })
  ok(hate.superseded.includes(like.id), '第二条（讨厌）把旧的标为 superseded', JSON.stringify(hate.superseded))
  const oldNode = mem.nodes.get(like.id)
  ok(!!oldNode.meta.supersededBy, '旧节点 meta.supersededBy 已写', oldNode.meta.supersededBy)
  ok(oldNode.importance < 0.5, '旧节点 importance 被降权', String(oldNode.importance))
  ok(mem.nodes.size === 2, '只降权不删除（两条都在）')
}
{
  const hits = await mem.recall('我对 TypeScript 的看法', { limit: 5, trackAccess: false })
  ok(hits.length > 0 && hits.every((h) => !h.text.includes('喜欢')), '默认召回只出新的（讨厌）', hits.map((h) => h.text).join(' | '))
  const withOld = await mem.recall('我对 TypeScript 的看法', { limit: 5, includeSuperseded: true, trackAccess: false })
  ok(withOld.some((h) => h.text.includes('喜欢')), 'includeSuperseded=true 能查到旧的')
}

console.log('\n=== 2. 各类不该冲突的场景 ===')
{
  const py = await mem.remember({ text: '我喜欢 Python', kind: 'fact' })
  ok(py.superseded.length === 0, '不同主体不冲突（Python vs TypeScript）')
  const same = await mem.remember({ text: '我讨厌 TypeScript', kind: 'fact' })
  ok(same.superseded.length === 0, '同极性不冲突')
  const usage = await mem.remember({ text: '我用 Docker', kind: 'fact' })
  const usageNo = await mem.remember({ text: '我不用 Docker', kind: 'fact' })
  ok(usageNo.superseded.includes(usage.id), 'usage 类极性相反也冲突（用/不用）')
  const trap = await mem.remember({ text: '我不是不喜欢 TypeScript', kind: 'fact' })
  ok(trap.superseded.length === 0, '否定套否定不触发')
}

console.log('\n=== 3. 永固节点豁免 ===')
{
  const pinned = await mem.remember({ text: '我喜欢 Rust', importance: 1.0, kind: 'fact' })
  const later = await mem.remember({ text: '我讨厌 Rust', kind: 'fact' })
  ok(!later.superseded.includes(pinned.id), 'importance=1.0 的旧节点不被取代')
  ok(!mem.nodes.get(pinned.id).meta.supersededBy, '永固节点没有 supersededBy')
}

console.log('\n=== 4. 持久化 ===')
await mem.close()
{
  const m2 = new NebulaMemory({ dir })
  await m2.init()
  ok(m2._thin === true, '重开走薄索引')
  const oldTs = [...m2.nodes.values()].find((n) => String(n.text).includes('我喜欢 TypeScript'))
  ok(!!(oldTs && oldTs.meta.supersededBy), 'superseded 标记持久化')
  const hits = await m2.recall('我对 TypeScript 的看法', { limit: 5, trackAccess: false })
  ok(hits.every((h) => !h.text.includes('我喜欢')), '重开后默认召回仍过滤旧的')
  await m2.close()
}
fs.rmSync(dir, { recursive: true, force: true })

console.log('\n=== 5. 中性语料误伤率（200 条）===')
{
  const subjects = ['部署脚本', '面板服务', '召回链路', '薄索引', '压缩任务', '端口配置', '日志目录', '代理设置']
  const templates = [
    (s) => `${s}已经修好了`,
    (s) => `${s}跑得比之前快`,
    (s) => `今天检查了${s}`,
    (s) => `${s}的问题还没定位`,
    (s) => `把${s}重跑了一遍`,
    (s) => `${s}需要再确认`,
    (s) => `关于${s}，结论是等下一版`,
    (s) => `${s}这次没有改动`,
    (s) => `先记录一下${s}的状态`,
    (s) => `${s}和另一个模块有关联`,
    (s) => `${s}不能直接改`,
    (s) => `${s}有没有副作用待验证`,
    (s) => `我觉得${s}还行`,
    (s) => `${s}先放一放`,
    (s) => `回头再看${s}`,
    (s) => `${s}已经回滚了`,
    (s) => `${s}留给明天`,
    (s) => `这次${s}没有报错`,
    (s) => `${s}要不要一起做`,
    (s) => `${s}的日志我贴在上面了`,
    (s) => `${s}暂时不动`,
    (s) => `检查完毕，${s}正常`,
    (s) => `${s}还是要看真实数据`,
    (s) => `${s}可以等`,
    (s) => `${s}先按原方案`,
  ]
  const corpus = []
  for (const s of subjects) for (const tpl of templates) corpus.push(tpl(s))
  let claims = 0
  const bad = []
  for (const text of corpus) {
    if (conflict.parseClaim(text)) { claims++; bad.push(text) }
  }
  ok(corpus.length >= 200, `语料规模 ${corpus.length} 条`)
  ok(claims === 0, '中性语料零 claim', claims ? bad.slice(0, 3).join(' | ') : '')
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`)
process.exit(fail ? 1 : 0)
