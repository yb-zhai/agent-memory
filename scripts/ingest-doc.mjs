#!/usr/bin/env node
/**
 * ingest-doc.mjs — 把文档（主要是 PDF）转成文本 / Markdown，并可选写入记忆库。
 *
 * 背景：本插件运行时是 **零依赖 Node**，不内置 PDF 解析。PDF 文本提取需要一个外部小工具，
 * 按「能用的优先」依次尝试（都不装也能跑，只是会提示怎么装）：
 *
 *   1. `markitdown`（Python，输出最漂亮：标题/列表/表格都保留；要装 markitdown[pdf,docx,pptx]，实测装完约 260 MB）
 *   2. `pdftotext`（Poppler，命令行，纯文本）
 *   3. `python scripts/pdf-text.py`（依赖 pypdf：`pip install --user pypdf`，轮子 418 KB，
 *      装完约 3.8 MB —— 本机实测的「最小可用」方案）
 *
 * **扫描件（没有文本层的 PDF）**：加 `--ocr`。此时把 PDF 每页渲染成 PNG，再交给本机 OCR：
 *   - Windows：**系统自带** Windows.Media.Ocr（零安装、离线；需系统已装中文语言包）
 *   - macOS / Linux：**tesseract**（`brew install tesseract tesseract-lang` /
 *     `apt install tesseract-ocr tesseract-ocr-chi-sim`）
 * 渲染依赖 `pypdfium2 + Pillow`（约 23 MB）：`npm run setup:ocr` 一键装。
 * 可用 `--ocr-engine win|tesseract` 强制指定引擎，`--ocr-lang` 指定 tesseract 语言（默认 chi_sim+eng）。
 *
 * 用法：
 *   node scripts/ingest-doc.mjs 某报告.pdf --list-tools          # 先看本机有哪些转换器
 *   node scripts/ingest-doc.mjs 某报告.pdf --dry-run             # 预览前 30 行 + 字数，不写任何东西
 *   node scripts/ingest-doc.mjs 某报告.pdf --out 某报告.md       # 转成文本落盘
 *   node scripts/ingest-doc.mjs 某报告.pdf --remember            # 分块写进记忆库
 *   node scripts/ingest-doc.mjs 某报告.pdf --remember --namespace projectA
 *   node scripts/ingest-doc.mjs 扫描件.pdf --ocr --dry-run        # 扫描版 PDF 走 OCR
 *   node scripts/ingest-doc.mjs 扫描件.pdf --ocr --ocr-engine tesseract   # 指定引擎
 *
 * 退出码：0 成功；2 找不到可用转换器（会打印安装命令）；1 其它错误。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

const argv = process.argv.slice(2)
const flags = new Set()
const opts = new Map()
const files = []
for (let i = 0; i < argv.length; i += 1) {
  const a = argv[i]
  if (a.startsWith('--')) {
    const next = argv[i + 1]
    if (next && !next.startsWith('--')) {
      opts.set(a, next)
      i += 1
    } else {
      flags.add(a)
    }
  } else {
    files.push(a)
  }
}

const opt = (name, fallback = undefined) => (opts.has(name) ? opts.get(name) : fallback)

const dryRun = flags.has('--dry-run')
const listTools = flags.has('--list-tools')
const remember = flags.has('--remember')
const outPath = opt('--out')
const namespace = opt('--namespace')
const chunkSize = Math.max(200, Number.parseInt(opt('--chunk', '1200'), 10) || 1200)
const maxChars = Math.max(1000, Number.parseInt(opt('--max-chars', '200000'), 10) || 200000)
const explicitPython = opt('--python') || process.env.NEBULA_PYTHON || null
const useOcr = flags.has('--ocr')
const ocrMinChars = Math.max(0, Number.parseInt(opt('--ocr-min-chars', '40'), 10) || 40)
const ocrScale = Math.min(4, Math.max(1, Number.parseFloat(opt('--ocr-scale', '2')) || 2))
const ocrMaxPages = Math.max(0, Number.parseInt(opt('--ocr-max-pages', '0'), 10) || 0)
const ocrEngineOpt = opt('--ocr-engine') // win | tesseract（不填按平台自动选）
const ocrLang = opt('--ocr-lang') || 'chi_sim+eng'

// ── 工具探测 ────────────────────────────────────────────────────────────
function which(cmd) {
  const probe = process.platform === 'win32'
    ? spawnSync('where', [cmd], { encoding: 'utf8' })
    : spawnSync('which', [cmd], { encoding: 'utf8' })
  if (probe.status === 0) return (probe.stdout || '').split(/\r?\n/).find(Boolean) || cmd
  return null
}

function findPython() {
  if (explicitPython) return explicitPython
  for (const cand of ['python', 'python3']) {
    const p = which(cand)
    if (p) return p
  }
  return null
}

const py = findPython()
const pyHasPypdf = (() => {
  if (!py) return false
  const r = spawnSync(py, ['-c', 'import pypdf'], { encoding: 'utf8' })
  return r.status === 0
})()
const hasMarkitdown = !!which('markitdown')
const hasPdftotext = !!which('pdftotext')
const tesseractBin = which('tesseract')
const winOcrReady = process.platform === 'win32' && !!which('powershell') && fs.existsSync(path.join(HERE, 'ocr-win.ps1'))
const ocrEngine = ocrEngineOpt === 'win' || ocrEngineOpt === 'tesseract'
  ? ocrEngineOpt
  : (winOcrReady ? 'win' : (tesseractBin ? 'tesseract' : null))
const pyHasPdfium = (() => {
  if (!py) return false
  const r = spawnSync(py, ['-c', 'import pypdfium2, PIL'], { encoding: 'utf8' })
  return r.status === 0
})()
const hasOcr = !!ocrEngine && pyHasPdfium

const tesseractHint = '装 tesseract + 中文语言包：mac `brew install tesseract tesseract-lang`；' +
  'linux `apt install tesseract-ocr tesseract-ocr-chi-sim`（Windows 可用自带 OCR，无需安装）'

const tools = [
  ['markitdown', hasMarkitdown, "pip install 'markitdown[pdf,docx,pptx]'（实测装完约 260 MB，输出带标题/表格结构）"],
  ['pdftotext (poppler)', hasPdftotext, '装 poppler 后把 bin 加进 PATH（纯文本，最轻）'],
  [`python + pypdf${py ? '' : '（未找到 python）'}`, pyHasPypdf, 'pip install --user pypdf（轮子 418 KB，装完约 3.8 MB）'],
  [`扫描件 OCR 引擎（${ocrEngine || '无'}）`, !!ocrEngine, ocrEngine === 'win' ? 'Windows 自带 OCR（零安装，需中文语言包）' : tesseractHint],
  ['OCR 渲染依赖（pypdfium2 + Pillow）', pyHasPdfium, 'pip install --user pypdfium2 Pillow（约 23 MB）'],
]

if (listTools) {
  console.log('文档转换器探测：\n')
  for (const [name, ok, hint] of tools) {
    console.log(`  ${ok ? '✅' : '❌'} ${name.padEnd(24)} ${ok ? '' : '→ ' + hint}`)
  }
  if (py) console.log(`\n  python: ${py}`)
  process.exit(0)
}

if (!files.length) {
  console.error('用法: node scripts/ingest-doc.mjs <file...> [--dry-run] [--out f] [--remember] [--namespace ns] [--ocr] [--list-tools]')
  process.exit(1)
}

// ── 转换 ────────────────────────────────────────────────────────────────
const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.csv', '.json', '.log'])

function convertWithMarkitdown(file) {
  const r = spawnSync('markitdown', [file], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(`markitdown 失败: ${(r.stderr || '').trim().slice(0, 300)}`)
  return r.stdout || ''
}

function convertWithPypdf(file) {
  if (!py) throw new Error('没有可用的 python（可用 --python 指定，或装 pdftotext / markitdown）')
  const r = spawnSync(py, [path.join(HERE, 'pdf-text.py'), file], {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  })
  if (r.status === 2) throw new Error((r.stderr || '').trim() || '缺少 pypdf')
  if (r.status !== 0) throw new Error((r.stderr || '').trim().slice(0, 300) || 'pdf-text.py 失败')
  return r.stdout || ''
}

function convertWithPdftotext(file) {
  const r = spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })
  if (r.status !== 0) throw new Error((r.stderr || '').trim().slice(0, 300) || 'pdftotext 失败')
  return r.stdout || ''
}

// ── 扫描件 OCR（Windows.Media.Ocr；先渲染页面再识别）─────────────────────
function ocrImage(imgPath) {
  if (ocrEngine === 'win') {
    const r = spawnSync(
      'powershell',
      ['-NoProfile', '-Sta', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'ocr-win.ps1'), '-Path', imgPath],
      { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
    )
    if (r.status !== 0) throw new Error(`OCR 进程失败: ${(r.stderr || '').trim().slice(0, 200)}`)
    const line = (r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || ''
    let obj
    try {
      obj = JSON.parse(line)
    } catch {
      throw new Error(`OCR 输出不是 JSON: ${line.slice(0, 120)}`)
    }
    if (!obj.ok) {
      if (obj.error === 'no ocr engine') {
        throw new Error('系统没有可用的 OCR 引擎：请在 Windows「设置 → 时间和语言 → 语言」里安装中文语言包')
      }
      throw new Error(`OCR 失败: ${obj.error || 'unknown'}`)
    }
    return obj.lines || []
  }

  if (ocrEngine === 'tesseract') {
    if (!tesseractBin) {
      throw new Error(`没找到 tesseract：${tesseractHint}`)
    }
    // 跨平台：macOS / Linux 用 tesseract；-l 取 --ocr-lang（默认中西混排）
    const r = spawnSync('tesseract', [imgPath, 'stdout', '-l', ocrLang], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    })
    if (r.status !== 0) {
      const err = (r.stderr || '').trim()
      if (/Failed loading language|Error opening data file/i.test(err)) {
        throw new Error(`tesseract 缺少语言包 ${ocrLang}：${tesseractHint}`)
      }
      throw new Error(`tesseract 失败: ${err.slice(0, 240) || 'unknown'}`)
    }
    return (r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  }

  throw new Error(`没有可用的 OCR 引擎（可用 --ocr-engine win|tesseract 指定）：${tesseractHint}`)
}

/** Windows OCR 会在汉字之间插空格；去掉它，并清理中文标点前后与数字之间的空格 */
function cleanOcrText(text) {
  return text
    .replace(/(?<=[\u4e00-\u9fa5])[ \t]+(?=[\u4e00-\u9fa5])/g, '')
    .replace(/(?<=\d)[ \t]+(?=\d)/g, '')
    .replace(/[ \t]+([，。、；：！？）】》”’])/g, '$1')
    .replace(/([（【《“‘])[ \t]+/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

function ocrPdf(file) {
  if (!py) throw new Error('OCR 需要 python 渲染页面：pip install --user pypdfium2 Pillow')
  if (!pyHasPdfium) throw new Error('缺少 pypdfium2 / Pillow：pip install --user pypdfium2 Pillow')
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nebula-ocr-'))
  try {
    const args = [path.join(HERE, 'pdf-render.py'), file, '--out-dir', outDir, '--scale', String(ocrScale)]
    if (ocrMaxPages) args.push('--max-pages', String(ocrMaxPages))
    const r = spawnSync(py, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (r.status === 2) throw new Error((r.stderr || '').trim() || '缺少 pypdfium2 / Pillow')
    if (r.status !== 0) throw new Error((r.stderr || '').trim().slice(0, 300) || 'PDF 渲染失败')
    let payload
    try {
      payload = JSON.parse((r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '{}')
    } catch {
      throw new Error('PDF 渲染输出不是 JSON')
    }
    const pages = payload.pages || []
    if (!pages.length) throw new Error('没有渲染出任何页面')
    const parts = []
    for (const p of pages) {
      const lines = ocrImage(p.path)
      if (lines.length) parts.push(lines.join('\n'))
    }
    return cleanOcrText(parts.join('\n\n'))
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true })
  }
}

function convert(file) {
  const ext = path.extname(file).toLowerCase()
  if (TEXT_EXT.has(ext)) return { text: fs.readFileSync(file, 'utf8'), via: '直接读取' }

  const isPdf = ext === '.pdf'
  const attempts = []
  if (hasMarkitdown) attempts.push(['markitdown', convertWithMarkitdown])
  if (isPdf && hasPdftotext) attempts.push(['pdftotext', convertWithPdftotext])
  if (isPdf && pyHasPypdf) attempts.push(['python+pypdf', convertWithPypdf])
  if (!attempts.length && !(isPdf && useOcr)) {
    const hint = isPdf
      ? '装一个即可：pip install --user pypdf（最小）／装 poppler 用 pdftotext／pip install \'markitdown[pdf]\'；扫描件加 --ocr'
      : `这个格式（${ext}）需要 markitdown：pip install 'markitdown[docx,pptx,xlsx,pdf]'`
    const err = new Error(`找不到可用转换器。${hint}`)
    err.code = 2
    throw err
  }

  let text = ''
  let via = ''
  let lastErr = null
  for (const [name, fn] of attempts) {
    try {
      text = fn(file)
      via = name
      lastErr = null
      break
    } catch (e) {
      lastErr = e
      console.error(`[warn] ${name} 转换失败，尝试下一个：${e.message}`)
    }
  }
  if (!via && !(isPdf && useOcr)) throw lastErr || new Error('转换失败')

  // 扫描件兜底：文本层太薄（或压根没有）时走 OCR
  const thin = text.replace(/\s/g, '').length < ocrMinChars
  if (isPdf && useOcr && thin) {
    const engineLabel = ocrEngine === 'win' ? 'Windows 自带' : `tesseract (${ocrLang})`
    console.error(`[info] 文本层只有 ${text.replace(/\s/g, '').length} 字，改用 OCR（${engineLabel}）…`)
    const ocrText = ocrPdf(file)
    const viaOcr = ocrEngine === 'win' ? 'ocr(Windows)' : 'ocr(tesseract)'
    if (ocrText) return { text: ocrText, via: viaOcr }
    if (text) return { text, via: `${via}(ocr-empty)` }
    return { text: '', via: viaOcr }
  }
  if (!via) throw lastErr || new Error('转换失败')
  return { text, via }
}

// ── 分块 ────────────────────────────────────────────────────────────────
function splitChunks(text, size) {
  const paras = text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)
  const chunks = []
  let buf = ''
  for (const p of paras) {
    if (buf && buf.length + p.length + 2 > size) {
      chunks.push(buf)
      buf = ''
    }
    if (p.length > size) {
      // 单段过长：硬切
      if (buf) { chunks.push(buf); buf = '' }
      for (let i = 0; i < p.length; i += size) chunks.push(p.slice(i, i + size))
      continue
    }
    buf = buf ? buf + '\n\n' + p : p
  }
  if (buf) chunks.push(buf)
  return chunks
}

// ── 主流程 ──────────────────────────────────────────────────────────────
const resolvedDataDir = (() => {
  if (!remember) return null
  const explicit = opt('--data-dir')
  const base = explicit || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'memory-nebula-data')
  return namespace ? path.join(base, '__ns__', namespace) : base
})()

const results = []
for (const file of files) {
  if (!fs.existsSync(file)) {
    console.error(`[error] 文件不存在：${file}`)
    process.exitCode = 1
    continue
  }
  let conv
  try {
    conv = convert(file)
  } catch (e) {
    console.error(`[error] ${file}: ${e.message}`)
    process.exitCode = e.code === 2 ? 2 : 1
    continue
  }
  let text = conv.text.replace(/\r\n/g, '\n').trim()
  const rawChars = text.length
  if (rawChars > maxChars) text = text.slice(0, maxChars)
  const chunks = text ? splitChunks(text, chunkSize) : []

  if (dryRun) {
    console.log(`\n=== ${path.basename(file)}（${conv.via}）字符 ${rawChars}${rawChars > maxChars ? `，截断到 ${maxChars}` : ''}，分块 ${chunks.length} ===`)
    const preview = text.split('\n').slice(0, 30).join('\n')
    console.log(preview || '（空文本：可能是扫描件，需要 OCR）')
    if (text.split('\n').length > 30) console.log(`…（还有 ${text.split('\n').length - 30} 行）`)
  } else if (outPath) {
    fs.writeFileSync(outPath, text + (text ? '\n' : ''), 'utf8')
    console.log(`[ok] ${file} → ${outPath}（${conv.via}，${text.length} 字符）`)
  } else if (!remember) {
    process.stdout.write(text + (text ? '\n' : ''))
  }

  results.push({ file, via: conv.via, chars: rawChars, chunks, text })
}

if (remember && results.length) {
  const { NebulaMemory } = require(path.join(ROOT, 'memory', 'store.cjs'))
  const mem = new NebulaMemory({ dir: resolvedDataDir, log: () => {} })
  await mem.init()
  let written = 0
  for (const r of results) {
    for (let i = 0; i < r.chunks.length; i += 1) {
      const res = await mem.remember({
        kind: 'note',
        text: r.chunks[i],
        tags: ['doc', path.extname(r.file).replace('.', '') || 'text'],
        importance: 0.6,
        meta: { doc: path.basename(r.file), chunk: i + 1, total: r.chunks.length, via: r.via },
      })
      if (res && res.id) written += 1
    }
  }
  await mem.close()
  console.log(`[ok] ${results.length} 个文件 / ${results.reduce((a, r) => a + r.chunks.length, 0)} 块 → 写入 ${written} 条，库：${resolvedDataDir}`)
}
