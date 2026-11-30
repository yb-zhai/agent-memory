#!/usr/bin/env node
/**
 * setup-ocr.mjs — 一键装扫描件 OCR 的依赖（可选，插件运行时不需要）。
 *
 * 装的是 `pypdfium2`（渲染 PDF 页面）+ `Pillow`（存 PNG），约 23 MB。
 * OCR 引擎按平台选：
 *   - Windows：系统自带 Windows.Media.Ocr（零安装；需中文语言包）
 *   - macOS / Linux：tesseract（`brew install tesseract tesseract-lang` /
 *     `apt install tesseract-ocr tesseract-ocr-chi-sim`）
 *
 * 用法：
 *   npm run setup:ocr                     # 安装并验证
 *   npm run setup:ocr -- --dry-run        # 只看它会执行什么，不动系统
 *   npm run setup:ocr -- --mirror https://mirrors.aliyun.com/pypi/simple/
 *   npm run setup:ocr -- --python /usr/bin/python3      # 指定解释器
 *   npm run setup:ocr -- --install-tesseract            # 尝试用 brew/apt 装 tesseract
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
const IS_WIN = process.platform === 'win32'
const IS_MAC = process.platform === 'darwin'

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
const installTesseract = flags.has('--install-tesseract')
const mirror = opts.get('--mirror')
const explicitPython = opts.get('--python') || process.env.NEBULA_PYTHON || null

const PKGS = ['pypdfium2', 'Pillow']

function which(cmd) {
  const probe = spawnSync(IS_WIN ? 'where' : 'which', [cmd], { encoding: 'utf8' })
  if (probe.status !== 0) return null
  return (probe.stdout || '').split(/\r?\n/).find(Boolean) || cmd
}

const run = (cmd, args, extra = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...extra })

function findPython() {
  if (explicitPython) return explicitPython
  const works = (p) => p && run(p, ['-c', 'import sys']).status === 0
  const cands = IS_WIN ? ['python', 'python3'] : ['python3', 'python']
  for (const cand of cands) {
    const p = which(cand)
    if (works(p)) return p
  }
  // Windows 上常见只有 py 启动器；它自己不是 python，问出真实解释器路径
  if (IS_WIN) {
    const launcher = which('py')
    if (launcher) {
      const r = run(launcher, ['-3', '-c', 'import sys;print(sys.executable)'])
      if (r.status === 0) {
        const real = (r.stdout || '').trim().split(/\r?\n/).pop()
        if (works(real)) return real
      }
    }
  }
  return null
}

const tesseractInstallHint = IS_MAC
  ? 'brew install tesseract tesseract-lang'
  : 'sudo apt-get install -y tesseract-ocr tesseract-ocr-chi-sim（Debian/Ubuntu；其它发行版换包名）'

function probeTesseract() {
  const bin = which('tesseract')
  if (!bin) return { ok: false, reason: `没装 tesseract（${tesseractInstallHint}）` }
  const r = run(bin, ['--list-langs'])
  if (r.status !== 0) return { ok: false, reason: `tesseract 无法运行：${(r.stderr || '').trim().slice(0, 160)}` }
  const langs = (r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  const hasZh = langs.some((l) => l === 'chi_sim' || l === 'chi_sim_vert')
  if (!hasZh) {
    return { ok: false, reason: `tesseract 已装，但缺少中文语言包 chi_sim（${tesseractInstallHint}）` }
  }
  return { ok: true, bin, langs }
}

function probeWindowsOcr(py) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-ocr-'))
  try {
    const png = path.join(tmp, 'probe.png')
    const gen = run(py, ['-c', `from PIL import Image; Image.new('RGB',(64,32),'white').save(r'${png}')`])
    if (gen.status !== 0) return { ok: false, reason: '生成探测图失败（Pillow 不可用？）' }
    const r = run('powershell', ['-NoProfile', '-Sta', '-ExecutionPolicy', 'Bypass', '-File', OCR_PS1, '-Path', png])
    let obj = null
    try { obj = JSON.parse((r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '{}') } catch { obj = null }
    if (!obj || !obj.ok) {
      return { ok: false, reason: `系统没有可用的 OCR 引擎（${obj && obj.error || 'unknown'}）；请在「设置 → 时间和语言 → 语言」装中文语言包` }
    }
    const lang = String(obj.lang || '')
    if (!/^zh/i.test(lang)) return { ok: false, reason: `OCR 引擎可用但语言是 ${lang}，没有中文包` }
    return { ok: true, lang }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

function main() {
  console.log(`[setup-ocr] 平台: ${process.platform}  渲染依赖: ${PKGS.join(' + ')}  引擎: ${IS_WIN ? 'Windows 自带' : 'tesseract'}`)

  const py = findPython()
  if (!py) {
    console.error(`[setup-ocr] 找不到 python${IS_WIN ? '' : '3'}。安装 Python 3.10+ 后重试，或用 --python 指定路径。`)
    return 1
  }
  console.log(`[setup-ocr] python: ${py}`)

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

  // 1) 渲染依赖
  if (run(py, ['-c', 'import pypdfium2, PIL']).status === 0) {
    console.log(`[setup-ocr] 渲染依赖已就绪（${PKGS.join(' + ')}），跳过安装。`)
  } else {
    const args = ['-m', 'pip', 'install']
    if (!inVenv) args.push('--user')
    args.push(...PKGS)
    if (mirror) args.push('-i', mirror, '--trusted-host', new URL(mirror).host)
    console.log(`[setup-ocr] 将执行：\n  "${py}" ${args.join(' ')}`)
    if (dryRun) {
      console.log('[setup-ocr] --dry-run：没有执行。确认无误后去掉 --dry-run 重跑。')
      return 0
    }
    const r = run(py, args, { stdio: 'inherit' })
    if (r.status !== 0) {
      console.error('[setup-ocr] pip 安装失败。常见原因：')
      console.error('  · 网络问题 → 加 --mirror（如 https://mirrors.aliyun.com/pypi/simple/）')
      console.error('  · 系统 python 受管（PEP 668，externally-managed-environment）→ 建个 venv：')
      console.error('      python3 -m venv ~/.nebula-ocr')
      console.error(`      npm run setup:ocr -- --python ${IS_WIN ? '%USERPROFILE%\\.nebula-ocr\\Scripts\\python.exe' : '~/.nebula-ocr/bin/python'}`)
      return 1
    }
    if (run(py, ['-c', 'import pypdfium2, PIL']).status !== 0) {
      console.error('[setup-ocr] 安装后仍无法 import pypdfium2 / PIL，请检查 pip 输出。')
      return 1
    }
    console.log('[setup-ocr] 渲染依赖安装完成。')
  }

  // 2) OCR 引擎
  if (IS_WIN) {
    const res = probeWindowsOcr(py)
    if (!res.ok) {
      console.error(`[setup-ocr] ${res.reason}`)
      return 1
    }
    console.log(`[setup-ocr] OCR 引擎就绪：Windows.Media.Ocr（${res.lang}）`)
  } else {
    let res = probeTesseract()
    if (!res.ok && installTesseract) {
      const cmd = IS_MAC ? ['brew', ['install', 'tesseract', 'tesseract-lang']] : ['sudo', ['apt-get', 'install', '-y', 'tesseract-ocr', 'tesseract-ocr-chi-sim']]
      console.log(`[setup-ocr] 尝试安装 tesseract：${cmd[0]} ${cmd[1].join(' ')}`)
      if (dryRun) {
        console.log('[setup-ocr] --dry-run：没有执行。')
        return 0
      }
      const r = run(cmd[0], cmd[1], { stdio: 'inherit' })
      if (r.status !== 0) {
        console.error(`[setup-ocr] 自动安装失败，请手动执行：${tesseractInstallHint}`)
        return 1
      }
      res = probeTesseract()
    }
    if (!res.ok) {
      console.error(`[setup-ocr] ${res.reason}`)
      console.error(`  手动安装：${tesseractInstallHint}`)
      console.error('  装完重跑本命令；或用 --install-tesseract 让脚本尝试（mac: brew；linux: sudo apt）。')
      return 1
    }
    console.log(`[setup-ocr] OCR 引擎就绪：tesseract（chi_sim 在列，语言数 ${res.langs.length}）`)
  }

  console.log('\n[setup-ocr] 完成。下一步：')
  const langArg = IS_WIN ? '' : ' --ocr-lang chi_sim+eng'
  console.log(`  node scripts/ingest-doc.mjs 某个扫描件.pdf --ocr${langArg} --dry-run --python "${py}"`)
  console.log(`  NEBULA_PYTHON="${py}" node scripts/check-ingest.mjs   # 让回归也覆盖 OCR`)
  return 0
}

process.exit(main())
