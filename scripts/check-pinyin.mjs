#!/usr/bin/env node
/**
 * 本地拼音检索回归：
 *   1) 模糊音规则（zh/z、sh/s、n/l、in/ing、an/ang…）双向生成有界变体；
 *   2) 中文记忆可用全拼 / 声母缩写 / 模糊音命中；
 *   3) 关闭 fuzzyPinyin 后不再做拼音扩展（但中文查询不受影响）；
 *   4) 薄索引重开后拼音检索仍然可用。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { NebulaMemory } = require(path.join(ROOT, 'memory', 'store.cjs'))
const pinyin = require(path.join(ROOT, 'memory', 'pinyin.cjs'))

let failed = 0
const ok = (name, cond, detail = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${detail ? `  → ${detail}` : ''}`)
  if (!cond) failed += 1
}

const variants = (w) => new Set(pinyin.fuzzyVariants(w))

// ── 1. 规则 ───────────────────────────────────────────────────────────────
ok('sh→s：suju 可扩展出 shuju', variants('suju').has('shuju'))
ok('zh→z：zongguo 可扩展出 zhongguo', variants('zongguo').has('zhongguo'))
ok('n↔l：nan 可扩展出 lan', variants('nan').has('lan') || variants('lan').has('nan'))
ok('in↔ing：yin 可扩展出 ying', variants('yin').has('ying') || variants('ying').has('yin'))
ok('an↔ang：fan 可扩展出 fang', variants('fan').has('fang') || variants('fang').has('fan'))
ok('f↔h：fu 可扩展出 hu', variants('fu').has('hu') || variants('hu').has('fu'))
ok('变体数量有界（≤40）', pinyin.fuzzyVariants('zhongguo').length <= 40, `${pinyin.fuzzyVariants('zhongguo').length}`)
ok('中文不当作拼音', pinyin.isLatinWord('服务器') === false)
ok('纯英文才进入拼音扩展', pinyin.isLatinWord('fuwuqi') && !pinyin.isLatinWord('foo-bar'))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-pinyin-'))
try {
  const dir = path.join(tmp, 'db')
  fs.mkdirSync(dir, { recursive: true })
  let mem = new NebulaMemory({ dir, log: () => {}, options: { pinyinIndex: true } })
  await mem.init()
  await mem.remember({ text: '服务器配置与密钥管理：生产环境使用双活部署' })
  await mem.remember({ text: '数据库备份策略：每天凌晨全量，保留七天' })

  const hit = async (q, m = mem) => (await m.recall(q, { limit: 1, trackAccess: false })).length > 0
  ok('全拼 fuwuqi 命中「服务器」', await hit('fuwuqi'))
  ok('声母缩写 fwq 命中「服务器」', await hit('fwq'))
  ok('全拼 peizhi 命中「配置」', await hit('peizhi'))
  ok('模糊音 suju 命中「数据」', await hit('suju'))
  ok('全拼 shujuku 命中「数据库」', await hit('shujuku'))
  ok('中文查询「服务器」仍正常', await hit('服务器'))

  const noFuzzy = new NebulaMemory({ dir, log: () => {}, options: { pinyinIndex: true, fuzzyPinyin: false } })
  await noFuzzy.init()
  ok('关闭 fuzzyPinyin 后 suju 不再命中', !(await hit('suju', noFuzzy)))
  ok('关闭 fuzzyPinyin 后中文查询仍正常', await hit('服务器', noFuzzy))
  await noFuzzy.close()

  await mem.close()
  // ── 薄索引重开 ─────────────────────────────────────────────────────────
  mem = new NebulaMemory({ dir, log: () => {} })
  await mem.init()
  ok('重开（薄索引）后 fuwuqi 仍命中', await hit('fuwuqi'))
  ok('重开后 fwq 仍命中', await hit('fwq'))
  await mem.close()
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failed ? `\n[pinyin] 失败 ${failed} 项` : '\n[pinyin] 全部通过')
process.exit(failed ? 1 : 0)
