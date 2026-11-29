#!/usr/bin/env node
/**
 * 下游引擎漂移检查。
 *
 * 为什么需要它：本仓库的 memory/ 与 shared/ 是「引擎真源」，另外三个项目各有一份副本
 * （nebula-memory-mcp、nebula-workbuddy-mcp、desktop-agent）。上游改了引擎，
 * 下游不会自动跟进，也不会有任何报错——只会在很久以后以「某个项目行为不对」的形式暴露。
 *
 * 这个脚本只做一件事：把每个副本的每个文件与上游逐个比 sha256，把差异列出来。
 * 默认不阻断（只报告）；加 --strict 时有任何漂移就 exit 1，用于发版前拦截。
 *
 *   node scripts/check-downstream.mjs
 *   node scripts/check-downstream.mjs --strict
 *
 * 注意：副本路径是**本机目录约定**（四个仓库是平级目录），不是公开约定。
 * 找不到某个副本时只告警、不失败——别的机器上不一定四个仓库都克隆了。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const HERE = path.resolve(__dirname, '..')
const PARENT = path.resolve(HERE, '..')
const strict = process.argv.includes('--strict')

/** 参与比对的目录（相对各仓库根） */
const DIRS = ['memory', 'shared']

/**
 * 下游预期独有的文件（不算漂移）。
 * `index.mjs` 是两个 MCP 包自己的入口（上游是 `memory/index.mjs` 之外的形态），
 * 它本来就不该与上游一致。
 */
const KNOWN_DOWNSTREAM_ONLY = new Set(['memory/index.mjs'])

/** 下游清单：name / 根目录 / 需要额外说明 */
const DOWNSTREAMS = [
  { name: 'nebula-memory-mcp', root: path.join(PARENT, 'nebula-memory-mcp'), mode: '人工对齐' },
  { name: 'nebula-workbuddy-mcp', root: path.join(PARENT, 'nebula-workbuddy-mcp'), mode: 'sync-engine 同步' },
  {
    name: 'desktop-agent',
    root: path.join(PARENT, 'desktop-agent'),
    mode: '按需移植（.js 独立分支）',
    jsBranch: true,
    // .js 分支与上游 .cjs 永远不可能哈希相等（不同扩展名、不同文件头、只保留需要的模块），
    // 所以它只报「覆盖情况」，不计入 --strict 的漂移数 —— 否则 --strict 永远失败，
    // 检查就失去了意义。是否跟移植需人判断，规则见 docs/下游同步规则.md。
    informational: true,
  },
]

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function listFiles(dir) {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name)
    .sort()
}

/** 上游文件集合 */
function upstreamFiles() {
  const out = new Map() // 'memory/x.cjs' -> abs path
  for (const dir of DIRS) {
    const abs = path.join(HERE, dir)
    for (const name of listFiles(abs)) {
      // 跳过手工备份（`store.cjs.bak-20261125-000144` 这类）：
      // 它们是开发期残留，不是引擎模块，不该参与漂移比对
      if (/\.bak/i.test(name)) continue
      out.set(`${dir}/${name}`, path.join(abs, name))
    }
  }
  return out
}

const up = upstreamFiles()
const missingDownstreams = []
const driftByProject = new Map()

for (const ds of DOWNSTREAMS) {
  if (!fs.existsSync(ds.root)) {
    missingDownstreams.push(ds.name)
    continue
  }
  // desktop-agent 是 .js 分支，目录也不同，单独处理
  // desktop-agent 是 .js 独立分支：按「同名主干」比对（store.cjs ↔ store.js），
  // 因为它本来就是移植版，扩展名不同不构成漂移；内容是否同步仍需人判断。
  const dirMap = ds.jsBranch
    ? { memory: path.join(ds.root, 'src', 'memory') }
    : { memory: path.join(ds.root, 'memory'), shared: path.join(ds.root, 'shared') }
  const rows = []
  for (const dir of Object.keys(dirMap)) {
    const dstDir = dirMap[dir]
    const dstFiles = new Set(listFiles(dstDir))
    // 建一个「主干名 → 下游实际文件名」映射，供 .js 分支按干名匹配
    const stemIndex = new Map()
    for (const f of dstFiles) stemIndex.set(f.replace(/\.(c|m)?js$/, ''), f)
    for (const [rel, srcAbs] of up) {
      const [d, name] = rel.split('/')
      if (d !== dir) continue
      // .js 分支只移植 .cjs 引擎模块；上游的 index.mjs（入口）在那边没有对应物
      if (ds.jsBranch) {
        if (path.extname(name) !== '.cjs') continue
      } else if (path.extname(name) !== '.cjs') {
        continue
      }
      const stem = name.replace(/\.(c|m)?js$/, '')
      // 非 .js 分支必须确认文件真存在；jsBranch 走主干名映射
      const actualName = ds.jsBranch ? stemIndex.get(stem) : dstFiles.has(name) ? name : null
      if (!actualName) {
        rows.push({ file: rel, status: '缺失' })
        continue
      }
      const same = sha256(srcAbs) === sha256(path.join(dstDir, actualName))
      rows.push({ file: ds.jsBranch ? `${dir}/${actualName}` : rel, status: same ? '一致' : '漂移' })
      dstFiles.delete(actualName)
      stemIndex.delete(stem)
    }
    for (const extra of dstFiles) {
      const rel = `${dir}/${extra}`
      if (KNOWN_DOWNSTREAM_ONLY.has(rel)) continue
      rows.push({ file: rel, status: '下游独有' })
    }
  }
  driftByProject.set(ds, rows)
}

// ── 输出 ──
console.log(`上游引擎：${HERE}`)
console.log(`  比对目录：${DIRS.join(' / ')}，共 ${up.size} 个文件\n`)

let driftTotal = 0
for (const [ds, rows] of driftByProject) {
  const drift = rows.filter((r) => r.status !== '一致')
  // informational 分支（.js 独立分支）只报覆盖，不计入阻断
  if (!ds.informational) driftTotal += drift.length
  const mark = ds.informational ? '·' : drift.length ? '≠' : '='
  console.log(`${mark} ${ds.name}（${ds.mode}）`)
  if (!rows.length) {
    console.log('    （没有可对比的同后缀文件）')
  } else if (ds.informational) {
    const missing = rows.filter((r) => r.status === '缺失')
    const ported = rows.length - missing.length
    console.log(`    已移植 ${ported} / 上游 ${rows.length} 个模块（仅信息，不阻断）`)
    if (missing.length) console.log(`    未移植：${missing.map((r) => r.file).join(', ')}`)
  } else if (!drift.length) {
    console.log(`    全部 ${rows.length} 个文件一致`)
  } else {
    for (const r of drift) console.log(`    ${r.status.padEnd(5)} ${r.file}`)
    console.log(`    → 共 ${drift.length} 处需要同步`)
  }
  console.log('')
}

if (missingDownstreams.length) {
  console.log(`跳过（本机未找到目录）：${missingDownstreams.join(', ')}`)
  console.log('  这些副本不在本机时无法比对，属正常。\n')
}

if (driftTotal > 0) {
  console.log('同步规则见 docs/下游同步规则.md。')
  if (strict) {
    console.error(`\n❌ --strict：检测到 ${driftTotal} 处下游漂移`)
    process.exit(1)
  }
} else {
  console.log('✅ 所有下游都与上游一致')
}
