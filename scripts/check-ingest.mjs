#!/usr/bin/env node
/**
 * check-ingest.mjs — scripts/ingest-doc.mjs 的回归。
 *
 * 两段：
 *   ① 必测（零依赖）：只走 `.md` 文本路径，不需要 pypdf / markitdown / poppler ——
 *      钉住 CLI 参数解析、分块、落盘、写库与错误码。
 *   ② 可选（有就测，没有就优雅跳过）：扫描版 PDF → OCR。
 *      需要 Windows + powershell + python(pypdfium2, Pillow) + 中文 OCR 语言包；
 *      任一缺失只打印「跳过（原因）」，**不计失败**，退出码仍为 0。
 *
 * 可用 NEBULA_PYTHON 指定 python（例如指向装了 pypdfium2 的 venv）。
 *
 * 用法：node scripts/check-ingest.mjs
 * 退出码：0 全过（含跳过）/ 1 必测项失败
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = path.join(ROOT, 'scripts', 'ingest-doc.mjs')
const OCR_PS1 = path.join(ROOT, 'scripts', 'ocr-win.ps1')

let pass = 0
let fail = 0
let skipped = 0
const ok = (cond, label, detail = '') => {
  if (cond) { pass += 1; console.log(`  ✅ ${label}${detail ? '  → ' + detail : ''}`) }
  else { fail += 1; console.log(`  ❌ ${label}${detail ? '  → ' + detail : ''}`) }
}
const skip = (reason) => {
  skipped += 1
  console.log(`  ⏭️  跳过 OCR 测试：${reason}`)
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-check-'))
const libDir = path.join(tmp, 'lib')
const src = path.join(tmp, 'note.md')
const outFile = path.join(tmp, 'out.md')
const longText = [
  '# 测试文档',
  '',
  '第一段：记忆星云是本地优先的记忆引擎，这一行用来验证分块与写库。'.repeat(3),
  '',
  '第二段：中文段落之间用空行分隔，转换器应按段落切分。'.repeat(3),
  '',
  '第三段：再补一段足够长的文字，让分块阈值被触发，确保 chunk 逻辑不是摆设。'.repeat(3),
].join('\n')
fs.writeFileSync(src, longText, 'utf8')

const run = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], {
  cwd: ROOT,
  encoding: 'utf8',
  env: { ...process.env, ...env },
})

function which(cmd) {
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' })
  if (probe.status !== 0) return null
  return (probe.stdout || '').split(/\r?\n/).find(Boolean) || cmd
}

function findPython() {
  const cands = [process.env.NEBULA_PYTHON, 'python', 'python3'].filter(Boolean)
  for (const c of cands) {
    if (path.isAbsolute(c) && fs.existsSync(c)) return c
    const p = which(c)
    if (p) return p
  }
  return null
}

/** 探测 OCR 是否可用；不可用时返回原因（用于优雅跳过） */
function detectOcr() {
  const isWin = process.platform === 'win32'
  const py = findPython()
  if (!py) return { ok: false, reason: '没找到 python（OCR 需要它渲染 PDF 页面）' }
  if (spawnSync(py, ['-c', 'import pypdfium2, PIL'], { encoding: 'utf8' }).status !== 0) {
    return { ok: false, reason: '未安装 pypdfium2 / Pillow（跑 npm run setup:ocr，或 pip install --user pypdfium2 Pillow）', py }
  }

  if (isWin) {
    if (!which('powershell')) return { ok: false, reason: '没找到 powershell', py }
    if (!fs.existsSync(OCR_PS1)) return { ok: false, reason: '缺少 scripts/ocr-win.ps1', py }
    const probe = path.join(tmp, 'probe.png')
    const gen = spawnSync(py, ['-c', `from PIL import Image; Image.new('RGB',(64,32),'white').save(r'${probe}')`], { encoding: 'utf8' })
    if (gen.status !== 0) return { ok: false, reason: '生成探测图失败（Pillow 不可用？）', py }
    const r = spawnSync('powershell', ['-NoProfile', '-Sta', '-ExecutionPolicy', 'Bypass', '-File', OCR_PS1, '-Path', probe], { encoding: 'utf8' })
    if (r.status !== 0) return { ok: false, reason: `OCR 探测进程失败：${(r.stderr || '').trim().slice(0, 120)}`, py }
    let obj = null
    try { obj = JSON.parse((r.stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '{}') } catch { obj = null }
    if (!obj || !obj.ok) return { ok: false, reason: `系统没有可用的 OCR 引擎（${obj && obj.error || 'unknown'}）`, py }
    const lang = String(obj.lang || '')
    if (!/^zh/i.test(lang)) return { ok: false, reason: `OCR 引擎没有中文语言包（当前 lang=${lang || '未知'}）`, py }
    return { ok: true, py, engine: 'win', detail: `Windows.Media.Ocr（${lang}）` }
  }

  // macOS / Linux：tesseract + chi_sim
  const bin = which('tesseract')
  if (!bin) return { ok: false, reason: '没装 tesseract（mac: brew install tesseract tesseract-lang；linux: apt install tesseract-ocr tesseract-ocr-chi-sim）', py }
  const r = spawnSync(bin, ['--list-langs'], { encoding: 'utf8' })
  if (r.status !== 0) return { ok: false, reason: `tesseract 无法运行：${(r.stderr || '').trim().slice(0, 120)}`, py }
  const langs = (r.stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  if (!langs.some((l) => l === 'chi_sim' || l === 'chi_sim_vert')) {
    return { ok: false, reason: 'tesseract 缺少中文语言包 chi_sim（mac: tesseract-lang；linux: tesseract-ocr-chi-sim）', py }
  }
  return { ok: true, py, engine: 'tesseract', detail: `tesseract（chi_sim，共 ${langs.length} 种语言）` }
}

/** 造一份「中文扫描件」PDF（纯图片、无文本层） */
function makeChineseScan(py, outPdf) {
  const pyFile = path.join(tmp, 'make_scan.py')
  const script = `# -*- coding: utf-8 -*-
import os, sys
from PIL import Image, ImageDraw, ImageFont
fonts = [
    r'C:\\Windows\\Fonts\\msyh.ttc', r'C:\\Windows\\Fonts\\simhei.ttf', r'C:\\Windows\\Fonts\\simsun.ttc',
    r'/System/Library/Fonts/PingFang.ttc', r'/System/Library/Fonts/Supplemental/Songti.ttc',
    r'/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    r'/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc', r'/usr/share/fonts/truetype/arphic/uming.ttc',
]
fp = next((f for f in fonts if os.path.exists(f)), None)
if not fp:
    print('no-font')
    sys.exit(3)
f = ImageFont.truetype(fp, 44)
img = Image.new('RGB', (1100, 480), 'white')
d = ImageDraw.Draw(img)
for i, line in enumerate(['扫描版合同：甲方某某公司', '乙方：记忆星云工作室', '金额：人民币 128000 元整']):
    d.text((60, 70 + i * 110), line, font=f, fill='black')
img.save(r'${outPdf}', 'PDF')
print('ok')
`
  fs.writeFileSync(pyFile, script, 'utf8')
  const r = spawnSync(py, [pyFile], { encoding: 'utf8' })
  if (r.status === 3) return { ok: false, reason: '系统没有中文字体（msyh/simhei/simsun）' }
  if (r.status !== 0) return { ok: false, reason: `生成扫描件失败：${(r.stderr || '').trim().slice(0, 120)}` }
  return { ok: true }
}

console.log('[ingest] 回归：① 必测（零依赖，文本路径）')

// 1) --list-tools
{
  const r = run(['--list-tools'])
  ok(r.status === 0 && /markitdown/.test(r.stdout), '--list-tools 正常输出', r.stdout.split('\n')[2]?.trim())
}

// 2) --dry-run
{
  const r = run([src, '--dry-run'])
  ok(r.status === 0, 'dry-run 退出码 0', String(r.status))
  ok(/字符 \d+/.test(r.stdout) && /分块 \d+/.test(r.stdout), 'dry-run 打印字符数与分块数')
  ok(r.stdout.includes('第一段'), 'dry-run 有正文预览')
  ok(!fs.existsSync(libDir), 'dry-run 没有创建记忆库目录')
}

// 3) --out
{
  const r = run([src, '--out', outFile])
  ok(r.status === 0 && fs.existsSync(outFile), '--out 落盘', fs.existsSync(outFile) ? `${fs.statSync(outFile).size} 字节` : '无文件')
  ok(fs.existsSync(outFile) && fs.readFileSync(outFile, 'utf8').includes('第三段'), '落盘内容完整')
}

// 4) --remember + 分块
{
  const r = run([src, '--remember', '--data-dir', libDir, '--chunk', '200'])
  ok(r.status === 0, '--remember 退出码 0', (r.stderr || '').slice(0, 120))
  ok(/写入 \d+ 条/.test(r.stdout), '--remember 打印写入条数', r.stdout.trim().split('\n').pop())
  const { NebulaMemory } = require(path.join(ROOT, 'memory', 'store.cjs'))
  const mem = new NebulaMemory({ dir: libDir, log: () => {} })
  await mem.init()
  const stats = await mem.stats()
  const nodes = mem.exportAll().nodes
  ok(stats.nodes >= 1, '库里确有节点', `nodes=${stats.nodes}`)
  ok(stats.nodes >= 2, '长文本被切成多块（--chunk 200 生效）', `chunks=${stats.nodes}`)
  ok(nodes.every((n) => n.kind === 'note'), '写入类型为 note')
  ok(nodes.every((n) => Array.isArray(n.tags) && n.tags.includes('doc')), '写入带 doc 标签')
  ok(nodes.every((n) => n.meta && n.meta.doc === 'note.md'), 'meta.doc 记录来源文件名')
  ok(nodes.every((n) => n.meta && Number.isInteger(n.meta.chunk) && n.meta.total === nodes.length),
    'meta.chunk / total 完整', `total=${nodes[0]?.meta?.total}`)
  const hits = await mem.recall('分块阈值', { limit: 3, trackAccess: false })
  ok(hits.length > 0, '写入后能召回', hits[0]?.text?.slice(0, 24))
  await mem.close()
}

// 5) 错误路径：文件不存在 → 退出码 1
{
  const r = run([path.join(tmp, 'nope.md')])
  ok(r.status === 1, '文件不存在时退出码 1', String(r.status))
}

// ── ② 可选：扫描版 PDF → OCR（没有依赖就跳过）────────────────────────────
console.log('\n[ingest] ② 可选（扫描件 OCR，缺依赖自动跳过）')
{
  const det = detectOcr()
  if (!det.ok) {
    skip(det.reason)
  } else {
    console.log(`  · OCR 引擎：${det.detail}  python: ${det.py}`)
    const scanPdf = path.join(tmp, 'scan-cn.pdf')
    const made = makeChineseScan(det.py, scanPdf)
    if (!made.ok) {
      skip(made.reason)
    } else {
      const r = run([scanPdf, '--python', det.py, '--ocr', '--dry-run'], { NEBULA_PYTHON: det.py })
      ok(r.status === 0, '扫描件 --ocr 退出码 0', (r.stderr || '').slice(0, 160))
      ok(/ocr\((Windows|tesseract)\)/.test(r.stdout), '输出标注确实走了 OCR（ocr(Windows|tesseract)）')
      const matched = ['合同', '记忆', '金额', '扫描'].filter((w) => r.stdout.includes(w)).length
      ok(matched >= 2, 'OCR 识别出中文关键词', `命中 ${matched}/4 个（合同/记忆/金额/扫描）`)
    }
  }
}

fs.rmSync(tmp, { recursive: true, force: true })

console.log(`\n[ingest] 通过 ${pass} 项，失败 ${fail} 项，跳过 ${skipped} 项`)
process.exit(fail ? 1 : 0)
