#!/usr/bin/env node
/**
 * setup-ocr.mjs — 一键装扫描件 OCR 的 Python 依赖（可选，插件运行时不需要）。
 *
 * 装的是 `pypdfium2`（渲染 PDF 页面）+ `Pillow`（存 PNG），约 23 MB；OCR 引擎用 Windows 自带，
 * 不需要装模型。装完会顺手探测一次 OCR 引擎，告诉你有没有中文语言包。
 *
 * 用法：
 *   npm run setup:ocr                     # 安装并验证
 *   npm run setup:ocr -- --dry-run        # 只看它会执行什么，不动系统
 *   npm run setup:ocr -- --mirror https://mirrors.aliyun.com/pypi/simple/
 *   npm run setup:ocr -- --python "D:\some\venv\Scripts\python.exe"
 *
 * 退出码：0 已就绪/安装成功；1 失败（会打印原因与下一步）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OCR_PS1 = path.join(HERE, 'ocr-win.ps1')

const argv = process.argv.slice(2)
const flags = new Set()
const opts = new Map()
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i]
  if (a.startsWith('--')) {
    const next = argv[i + 1]
    if (next && !next.startsWith('--')) { opts.set(a, next); i += 1 } else flags.add(a)
  }
}
const dryRun = flags.has('--dry-run')
const mirror = opts.get('--mirror')
const explicitPython = opts.get('--python') || process.env.NEBULA_PYTHON || null

const PKGS = ['pypdfium2', 'Pillow']

function which(cmd) {
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' })
  if (probe.status !== 0) return null
  return (probe.stdout || '').split(/\r?\n/).find(Boolean) || cmd
}

function findPython() {
  if (explicitPython) return explicitPython
  const works = (p) => p && run(p, ['-c', 'import sys']).status === 0
  for (const cand of ['python', 'python3']) {
    const p = which(cand)
    if (works(p)) return p
  }
  // Windows 上常见只有 py 启动器；它自己不是 python，问出真实解释器路径
  const launcher = which('py')
  if (launcher) {
    const r = run(launcher, ['-3', '-c', 'import sys;print(sys.executable)'])
    if (r.status === 0) {
      const real = (r.stdout || '').trim().split(/\r?\n/).pop()
      if (works(real)) return real
    }
  }
  return null
}

const run = (cmd, args, opts2 = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts2 })

function main() {
  if (process.platform !== 'win32') {
    console.error('[setup-ocr] 只在 Windows 上有意义（OCR 引擎是 Windows.Media.Ocr）。')
    return 1
  }
  const py = findPython()
  if (!py) {
    console.error('[setup-ocr] 找不到 python。安装 Python 3.10+ 后重试，或用 --python 指定路径。')
    return 1
  }
  console.log(`[setup-ocr] python: ${py}`)

  // venv 里不能 --user（pip 会直接报错），先问一下
  const probe = run(py, ['-c', 'import sys,json;print(json.dumps({"venv":sys.prefix!=sys.base_prefix}))'])
  let inVenv = false
  try { inVenv = !!JSON.parse((probe.stdout || '{}').trim()).venv } catch { inVenv = false }
  console.log(`[setup-ocr] 虚拟环境: ${inVenv ? '是（不加 --user）' : '否（用 --user，避免污染系统包）'}`)

  const pip = run(py, ['-m', 'pip', '--version'])
  if (pip.status !== 0) {
    console.error('[setup-ocr] 这个 python 没有 pip。先修好：')
    console.error(`  "${py}" -m ensurepip --upgrade`)
    return 1
  }
  console.log(`[setup-ocr] ${(pip.stdout || '').trim().split('\n')[0]}`)

  // 已就绪就不用装
  const hasDeps = run(py, ['-c', 'import pypdfium2, PIL']).status === 0
  if (hasDeps) {
    console.log(`[setup-ocr] 依赖已就绪（${PKGS.join(' + ')}），跳过安装。`)
  } else {
    const args = ['-m', 'pip', 'install']
    if (!inVenv) args.push('--user')
    args.push(...PKGS)
    if (mirror) args.push('-i', mirror, '--trusted-host', new URL(mirror).host)
    const shown = `"${py}" ${args.join(' ')}`
    console.log(`[setup-ocr] 将执行：\n  ${shown}`)
    if (dryRun) {
      console.log('[setup-ocr] --dry-run：没有执行。确认无误后去掉 --dry-run 重跑。')
      return 0
    }
    const r = run(py, args, { stdio: 'inherit' })
    if (r.status !== 0) {
      console.error('[setup-ocr] pip 安装失败。常见原因：网络（可加 --mirror）或权限（避免系统目录）。')
      return 1
    }
    const okNow = run(py, ['-c', 'import pypdfium2, PIL']).status === 0
    if (!okNow) {
      console.error('[setup-ocr] 安装后仍无法 import pypdfium2 / PIL，请检查 pip 输出。')
      return 1
    }
    console.log('[setup-ocr] 依赖安装完成。')
  }

  // 探测 OCR 引擎（含中文语言包）
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-ocr-'))
  try {
    const png = path.join(tmp, 'probe.png')
    const gen = run(py, ['-c', `from PIL import Image; Image.new('RGB',(64,32),'white').save(r'${png}')`])
    if (gen.status !== 0) {
      console.error('[setup-ocr] 生成探测图失败（Pillow 不可用）。')
      return 1
    }
    const r = run('powershell', ['-NoProfile', '-Sta', '-ExecutionPolicy', 'Bypass', '-File', OCR_PS1, '-Path', png])
    let obj = null
    try { obj = JSON.parse((r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '{}') } catch { obj = null }
    if (!obj || !obj.ok) {
      console.error(`[setup-ocr] 系统没有可用的 OCR 引擎：${obj && obj.error || 'unknown'}`)
      console.error('  请在 Windows「设置 → 时间和语言 → 语言」里安装中文语言包。')
      return 1
    }
    const lang = String(obj.lang || '')
    if (/^zh/i.test(lang)) {
      console.log(`[setup-ocr] OCR 引擎就绪：Windows.Media.Ocr（${lang}）`)
    } else {
      console.warn(`[setup-ocr] OCR 引擎可用，但当前语言是 ${lang}，没有中文包——中文扫描件会识别得很差。`)
      console.warn('  去「设置 → 时间和语言 → 语言」安装中文（简体）语言包，再重跑本命令。')
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  console.log('\n[setup-ocr] 完成。下一步：')
  console.log(`  node scripts/ingest-doc.mjs 某个扫描件.pdf --ocr --dry-run --python "${py}"`)
  console.log(`  NEBULA_PYTHON="${py}" node scripts/check-ingest.mjs   # 让回归也覆盖 OCR`)
  return 0
}

process.exit(main())
