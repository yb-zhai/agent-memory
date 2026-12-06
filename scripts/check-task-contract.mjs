#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readContracts, updateContract, mergeContract } from '../lib/task-contract.mjs'

let pass = 0
let fail = 0
function ok(cond, label, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${label}`) } else { fail++; console.log(`  ❌ ${label}${detail ? ` — ${detail}` : ''}`) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-contract-'))
try {
  console.log('=== 1. 首条消息建立目标 ===')
  const a = updateContract(dir, { sessionId: 's1', text: '完成任务契约 P0。必须保持静态前缀不变。', turn: 1 })
  ok(a.objective.length > 0, 'objective 已写入', a.objective)
  ok(a.version === 1, 'version=1', String(a.version))
  ok(a.constraints.includes('必须保持静态前缀不变'), 'constraint 已提取', JSON.stringify(a.constraints))

  console.log('\n=== 2. 追加决策 ===')
  const b = updateContract(dir, { sessionId: 's1', text: '决定把契约放在消息末尾。', turn: 2 })
  ok(b.version === 2, '内容变化 bump version', String(b.version))
  ok(b.decisions.includes('决定把契约放在消息末尾'), 'decision 已提取', JSON.stringify(b.decisions))

  console.log('\n=== 3. 普通消息不重复 bump ===')
  const c = updateContract(dir, { sessionId: 's1', text: '继续跑测试。', turn: 3 })
  ok(c.version === 2, '无新约束不 bump', String(c.version))
  ok(c.turn === 3, 'turn 更新', String(c.turn))

  console.log('\n=== 4. 持久化读取 ===')
  const all = readContracts(dir)
  ok(all.s1 && all.s1.objective === a.objective, '文件可重新读取')
  ok(all.s1.constraints.length === 1, 'constraints 数量正确', String(all.s1.constraints.length))

  console.log('\n=== 5. 纯函数不写盘 ===')
  const before = JSON.stringify(readContracts(dir))
  mergeContract(all.s1, { sessionId: 's1', text: '不能删除历史。', turn: 4 })
  ok(JSON.stringify(readContracts(dir)) === before, 'mergeContract 不落盘')

  console.log('\n=== 6. 超长文本裁剪 ===')
  const long = updateContract(dir, { sessionId: 's2', text: '必须 ' + 'x'.repeat(500), turn: 1 })
  ok(long.objective.length <= 180, 'objective 长度受限', String(long.objective.length))
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`)
process.exit(fail ? 1 : 0)
