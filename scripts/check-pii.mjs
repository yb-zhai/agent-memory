#!/usr/bin/env node
/**
 * check-pii.mjs — 敏感信息脱敏的回归检查
 *
 * 为什么需要：脱敏是「一旦漏判就泄漏、一旦误判就改坏记忆」的双向风险，
 * 必须有可重复的检查，而不是靠一次手工试。
 *
 * 用法：node scripts/check-pii.mjs
 * 退出码：0 = 全部通过；1 = 有失败
 */
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
const pii = require(path.join(ROOT, 'memory', 'pii.cjs'))

let pass = 0
let fail = 0
const ok = (cond, label, detail) => {
  if (cond) {
    pass++
    console.log(`  ✅ ${label}${detail ? ' — ' + detail : ''}`)
  } else {
    fail++
    console.log(`  ❌ ${label}${detail ? ' — ' + detail : ''}`)
  }
}

// Google key 需要 AIza + 35 个字符，这里按长度构造，避免手写错
const googleKey = 'AIza' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'.slice(0, 35)

const CASES = [
  { name: 'OpenAI Key', text: '我的 key 是 sk-proj-AbCdEf1234567890XyZabcdefgh 别外传', secret: 'sk-proj-AbCdEf1234567890XyZabcdefgh', type: 'api_key' },
  { name: 'Anthropic Key', text: '用 sk-ant-api03-abcdefghijklmnopqrstuvwxyz 调用', secret: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz', type: 'api_key' },
  { name: 'Google Key', text: `配置了 ${googleKey}`, secret: googleKey, type: 'api_key' },
  { name: 'AWS AKIA', text: 'AKIAIOSFODNN7EXAMPLE', secret: 'AKIAIOSFODNN7EXAMPLE', type: 'credential' },
  { name: 'GitHub token', text: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', secret: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', type: 'credential' },
  { name: 'Slack token', text: 'xoxb-1234567890-abcdefghij', secret: 'xoxb-1234567890-abcdefghij', type: 'credential' },
  { name: 'Bearer token', text: 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456', secret: 'abcdefghijklmnopqrstuvwxyz123456', type: 'token' },
  { name: '手机号', text: '我的手机 13812345678 随时联系', secret: '13812345678', type: 'phone' },
  { name: '身份证', text: '身份证 110101199003071234 已核验', secret: '110101199003071234', type: 'id_card' },
  { name: '邮箱', text: '发到 zhangsan.test@example.com', secret: 'zhangsan.test@example.com', type: 'email' },
  {
    name: '密码（真实写法，无「是/冒号」）',
    text: '帐号yb0758@139.com 密码 ybzhai102058',
    secret: 'ybzhai102058',
    type: 'password',
  },
  { name: '密码（英文冒号）', text: 'password: hunter2', secret: 'hunter2', type: 'password' },
  {
    name: 'PEM 私钥',
    text: '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nabc\n-----END RSA PRIVATE KEY-----',
    secret: 'MIIEowIBAAKCAQEA',
    type: 'private_key',
  },
]

console.log('【1】该脱敏的都脱敏（10 类）')
for (const c of CASES) {
  const r = pii.redact(c.text)
  const leaked = r.text.includes(c.secret)
  const typed = r.types.includes(c.type)
  const hasPlaceholder = r.text.includes(`[REDACTED:${c.type}]`)
  ok(
    !leaked && typed && hasPlaceholder,
    c.name,
    leaked ? '原文仍在输出里' : `类型=${r.types.join('+')}`
  )
}

console.log('\n【2】不该误伤的（8 条）')
for (const s of [
  'npm 版本 1.2.3 已发布',
  '订单号 202611290001',
  '端口 13800',
  '这是 12 位数字 123456789012',
  '普通文本：我今天部署了脚本，跑通了 3 个测试',
  // 真实库里踩到的误报：npm 包名@版本
  'dsh-local-memory@1.3.8 已发布',
  // git remote 不是 PII
  'git@github.com:yb-zhai/agent-memory.git',
  // 英文短语里出现 password 但不是密码
  'password resetting flow',
]) {
  const r = pii.redact(s)
  ok(r.hits === 0 && r.text === s, `未改：${s}`, r.hits ? `误伤 ${r.hits} 处 → ${r.text}` : '')
}

console.log('\n【3】三种模式')
{
  const s = 'sk-proj-AbCdEf1234567890XyZabcdefgh'
  ok(pii.redact(s).text !== s, "mode='on' 默认替换")
  const rep = pii.redact(s, { mode: 'report' })
  ok(rep.text === s && rep.hits === 1, "mode='report' 只统计不改", `hits=${rep.hits}`)
  const off = pii.redact(s, { mode: 'off' })
  ok(off.text === s && off.hits === 0, "mode='off' 完全不处理")
}

console.log('\n【4】幂等（重复脱敏不会二次改坏）')
{
  const once = pii.redact('key=sk-proj-AbCdEf1234567890XyZabcdefgh').text
  const twice = pii.redact(once).text
  ok(once === twice, 'api_key 二次调用结果不变', once)
}
{
  // 密码规则是「保留前缀」式的，替换后的占位符本身可能再次被当成密码值 —— 这里守住
  for (const s of ['密码 ybzhai102058', '新密码：`Zhai@2026`（已改）', 'password: hunter2，然后']) {
    const once = pii.redact(s).text
    const twice = pii.redact(once).text
    ok(once === twice, `password 幂等：${s}`, once)
  }
}
console.log('\n【4b】容易误伤的相邻场景')
{
  for (const s of [
    '密码）、hs-abc.js、ar-test/、ver-x.py（见附件）', // 密码后是文件列表
    'LimitBlankPasswordUse=0',
    'PasswordNeverExpires=1',
  ]) {
    const r = pii.redact(s)
    ok(r.hits === 0, `未改：${s}`, r.hits ? `误改 → ${r.text}` : '')
  }
}

console.log('\n【5】可选择性关闭某类')
{
  const s = '手机 13812345678，key sk-proj-AbCdEf1234567890XyZabcdefgh'
  const r = pii.redact(s, { disabledTypes: ['phone'] })
  ok(r.text.includes('13812345678') && !r.text.includes('sk-proj-'), 'disabledTypes 关闭 phone 后仅替换 key')
}

console.log('\n【6】长文本里的跨行私钥（分块前必须整体匹配）')
{
  const big = '前言'.repeat(500) + '\n-----BEGIN PRIVATE KEY-----\nAAAABBBBCCCC\n-----END PRIVATE KEY-----\n' + '后记'.repeat(500)
  const r = pii.redact(big)
  ok(!r.text.includes('AAAABBBBCCCC') && r.types.includes('private_key'), '整块被替换', `${r.text.length} 字`)
}

console.log('\n' + '='.repeat(56))
if (fail) {
  console.error(`❌ 失败 ${fail} 项 / 通过 ${pass} 项`)
  process.exit(1)
}
console.log(`✅ 全部通过：${pass} 项`)
