#!/usr/bin/env node
/**
 * 拦「合法 UTF-8 但内容是乱码」的文档改动。
 *
 * 背景（2026-11-22，Issue #1「doc全都乱码了啊」）：
 *   commit 1161698 用 PowerShell 5.1 的 `Get-Content | Set-Content -Encoding UTF8`
 *   重写 README，UTF-8 中文被按 GBK 解码后又以 UTF-8 写回，得到「闆朵緷璧?路…」。
 *   文件本身仍是**合法 UTF-8**，所以 check-encoding（只查 BOM/行尾）和
 *   `node --check` 都发现不了，GitHub 照常渲染成一屏乱码。
 *
 * 做法：
 *   1. 严格 UTF-8 解码（非法字节直接报）；
 *   2. 扫常见 mojibake 片段（锟斤拷/闆朵/銆傝/鈥滃/鏄剧…）；
 *   3. 兜底密度：一行里可疑字符占比 > 25% 且数量 >= 6 也算乱码。
 *
 * 扫描范围：git 跟踪的文本文件 + 未忽略的新文件；也可以显式传文件路径
 * （CI 自证用）。本脚本自身排除，避免把规则里的示例字符当成乱码。
 *
 * 用法：
 *   node scripts/check-mojibake.mjs              # 全仓
 *   node scripts/check-mojibake.mjs a.md b.yml   # 指定文件
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SELF = path.resolve(fileURLToPath(import.meta.url))

const TEXT_EXT = /\.(md|txt|json|jsonc|ya?ml|js|cjs|mjs|html?|css|svg|ps1|cmd|bat|toml|ini|cfg)$/i

// 高置信 mojibake 片段：正常中文文档几乎不会自然出现这些组合
const BAD_SEQUENCES = [
  '锟斤拷', '锟斤', '闆朵', '銆傝', '鈥滃', '鏄剧', '鐨勬', '涓嶆',
  '杩欎釜', '鎴戜滑', '浣嗘槸', '鏂囦欢', '鏁版嵁', '绯荤粺', '鍙互',
  '鐨勬暟', '涓€涓', '杩欎簺', '涓嶄細', '涓婁竴', '鍚庡', '鏃堕棿',
]

// 单字兜底：这些字在正常中文里也罕见，连续出现基本就是编码转换坏掉
const SUSPECT_CHARS = new Set(
  [...BAD_SEQUENCES.join(''), '锟', '銆', '鈥', '鈧', '闆', '鍜', '鐨', '鏄', '涓', '浜', '鍙', '璇', '缁', '浣', '鎴', '鏂', '鏁', '绯', '�'].filter(Boolean)
)

function listFiles() {
  const args = process.argv.slice(2)
  if (args.length) return args.map((p) => path.resolve(p))

  const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: ROOT,
    encoding: 'buffer',
  })
  return out
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((p) => path.resolve(ROOT, p))
    .filter((p) => p !== SELF && TEXT_EXT.test(p) && fs.existsSync(p))
}

function scanFile(file) {
  const buf = fs.readFileSync(file)
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch (e) {
    return [{ line: 0, reason: `不是合法 UTF-8（${e.message}）`, text: '' }]
  }
  // BOM 不影响判断，去掉后按行扫
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)

  const hits = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line || line.includes('mojibake-check: ignore')) continue
    const compact = line.trim()
    if (compact.length < 6) continue

    const seq = BAD_SEQUENCES.find((s) => line.includes(s))
    if (seq) {
      hits.push({ line: i + 1, reason: `含 mojibake 片段「${seq}」`, text: compact })
      continue
    }
    let suspects = 0
    for (const ch of line) if (SUSPECT_CHARS.has(ch)) suspects += 1
    if (suspects >= 6 && suspects / Math.max(1, [...line].length) > 0.25) {
      hits.push({ line: i + 1, reason: `可疑字符占比过高（${suspects} 个）`, text: compact })
    }
  }
  return hits
}

const files = listFiles()
let badFiles = 0
for (const file of files) {
  const hits = scanFile(file)
  if (!hits.length) continue
  badFiles += 1
  const rel = path.relative(ROOT, file) || file
  console.error(`\n✗ ${rel}`)
  for (const h of hits.slice(0, 5)) {
    const where = h.line ? `${rel}:${h.line}` : rel
    console.error(`  ${where}  ${h.reason}`)
    if (h.text) console.error(`    ${h.text.length > 120 ? `${h.text.slice(0, 120)}…` : h.text}`)
  }
  if (hits.length > 5) console.error(`  …另有 ${hits.length - 5} 行`)
}

if (badFiles) {
  console.error(`\n[mojibake] 失败：${badFiles} 个文件疑似双重编码乱码。`)
  console.error('修复：从上一个正常版本恢复内容，或重新写入正确中文；')
  console.error('不要用 PowerShell 5.1 的 Get-Content | Set-Content 改中文文件。')
  process.exit(1)
}

console.log(`[mojibake] 通过：${files.length} 个文本文件，未发现乱码。`)
