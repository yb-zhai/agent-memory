#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
pdf-render.py — 把 PDF 每页渲染成 PNG（供 OCR 用；可选工具，插件运行不依赖它）

依赖：pypdfium2（含 PDFium 二进制）+ Pillow（存 PNG）

    pip install --user pypdfium2 Pillow

用法：
    python pdf-render.py 文档.pdf --out-dir <dir> [--scale 2] [--max-pages N] [--json]

输出（stdout）：JSON 一行
    {"ok":true,"pages":[{"index":1,"path":"...png","width":1800,"height":1000}],"total":3}

退出码：0 成功；2 依赖缺失；1 其它错误。
"""
import argparse
import json
import os
import sys


def main():
    ap = argparse.ArgumentParser(add_help=False)
    ap.add_argument('file')
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--scale', type=float, default=2.0)
    ap.add_argument('--max-pages', type=int, default=0)
    ap.add_argument('--json', action='store_true')
    try:
        args = ap.parse_args()
    except SystemExit:
        print('用法: pdf-render.py <file.pdf> --out-dir <dir> [--scale 2] [--max-pages N] [--json]', file=sys.stderr)
        return 1

    try:
        import pypdfium2 as pdfium
    except ImportError:
        print('缺少依赖 pypdfium2。安装：pip install --user pypdfium2 Pillow', file=sys.stderr)
        return 2
    try:
        from PIL import Image  # noqa: F401  （pypdfium2 的 to_pil() 需要它）
    except ImportError:
        print('缺少依赖 Pillow。安装：pip install --user pypdfium2 Pillow', file=sys.stderr)
        return 2

    os.makedirs(args.out_dir, exist_ok=True)
    try:
        pdf = pdfium.PdfDocument(args.file)
    except Exception as e:
        print(f'打开 PDF 失败: {e}', file=sys.stderr)
        return 1

    n = len(pdf)
    limit = min(n, args.max_pages) if args.max_pages else n
    pages = []
    for i in range(limit):
        try:
            page = pdf[i]
            bitmap = page.render(scale=args.scale)
            img = bitmap.to_pil()
            out = os.path.join(args.out_dir, f'page-{i + 1:03d}.png')
            img.save(out, 'PNG')
            pages.append({'index': i + 1, 'path': out, 'width': img.width, 'height': img.height})
        except Exception as e:
            print(f'[warn] 第 {i + 1} 页渲染失败: {e}', file=sys.stderr)

    payload = {'ok': True, 'pages': pages, 'total': n}
    sys.stdout.write(json.dumps(payload, ensure_ascii=False))
    sys.stdout.write('\n')
    return 0


if __name__ == '__main__':
    sys.exit(main())
