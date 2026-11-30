#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
pdf-text.py — 从 PDF 里抽文本（可选工具，插件运行不依赖它）

为什么单独一个文件：DSH 插件本身是 Node + 零依赖，不能把 Python 塞进运行时；
这个脚本只在「用户主动把文档喂进记忆库」时由 scripts/ingest-doc.mjs 调用。
依赖只有 pypdf（纯 Python，轮子约 418 KB）：

    pip install --user pypdf

用法：
    python pdf-text.py 某文档.pdf              # 输出纯文本到 stdout
    python pdf-text.py 某文档.pdf --max-pages 50
    python pdf-text.py 某文档.pdf --json       # {"pages": N, "chars": M, "emptyPages": [...]}

退出码：0 成功（可能是空文本，说明是扫描件）；2 依赖缺失；1 其它错误。
"""
import sys
import json


def main(argv):
    args = [a for a in argv[1:] if not a.startswith('--')]
    flags = {a for a in argv[1:] if a.startswith('--')}
    if not args:
        print('用法: pdf-text.py <file.pdf> [--max-pages N] [--json]', file=sys.stderr)
        return 1
    path = args[0]
    max_pages = None
    if '--max-pages' in argv:
        i = argv.index('--max-pages')
        try:
            max_pages = int(argv[i + 1])
        except (IndexError, ValueError):
            print('--max-pages 需要一个整数', file=sys.stderr)
            return 1

    try:
        from pypdf import PdfReader
    except ImportError:
        print('缺少依赖 pypdf。安装：pip install --user pypdf', file=sys.stderr)
        return 2

    try:
        reader = PdfReader(path)
        pages = reader.pages
        if max_pages:
            pages = pages[:max_pages]
        chunks = []
        empty = []
        for idx, page in enumerate(pages, 1):
            try:
                text = page.extract_text() or ''
            except Exception as e:  # 单页解析失败不该让整份文档失败
                text = ''
                print(f'[warn] 第 {idx} 页解析失败: {e}', file=sys.stderr)
            text = text.strip()
            if not text:
                empty.append(idx)
            else:
                chunks.append(text)
    except Exception as e:
        print(f'读取 PDF 失败: {e}', file=sys.stderr)
        return 1

    body = '\n\n'.join(chunks)
    if '--json' in flags:
        print(json.dumps({
            'pages': len(pages) if max_pages is None else min(len(pages), max_pages),
            'chars': len(body),
            'emptyPages': empty,
        }, ensure_ascii=False))
    else:
        sys.stdout.write(body)
        if body:
            sys.stdout.write('\n')
        if empty:
            print(f'[warn] {len(empty)} 页没有文本层（可能是扫描件）：第 {",".join(map(str, empty[:20]))} 页', file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
