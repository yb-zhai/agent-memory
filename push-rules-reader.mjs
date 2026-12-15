#!/usr/bin/env node
/**
 * push-rules-reader.mjs — 读取推送规则（本地配置版，零 MCP 依赖）
 *
 * 背景：旧版通过 MCP 从 agent-memory 的 `private` namespace 读规则，但该 namespace
 * 已在 2.11.x 移除（见 CHANGELOG「移除 private，允许发布到 npm」），且本机 MCP server
 * （mcp-server.mjs）只暴露 remember/recall/explain_recall/stats/forget/compact 六个
 * 记忆工具，无「读推送规则」能力。故本版改为从本地配置 + 环境变量读规则。
 *
 * 读取优先级（高 → 低）：
 *   1. 环境变量 PUSH_OWNER / PUSH_PREFER_SSH
 *   2. 本文件同目录的 push-rules.json（{ "owner": "...", "preferSSH": true|false }）
 *   3. 兜底：owner=yb-zhai, preferSSH=true
 *
 * 输出（stdout）：单行 JSON { owner, preferSSH, source }
 *   source = env | file | fallback
 * 退出码：恒 0（配置缺失/损坏时静默回退兜底，不视为错误）
 */

'use strict';

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CONFIG_PATH = path.join(__dirname, 'push-rules.json')

const FALLBACK = { owner: 'yb-zhai', preferSSH: true }

function fromEnv() {
  const owner = process.env.PUSH_OWNER
  const prefer = process.env.PUSH_PREFER_SSH
  if (!owner && prefer == null) return null
  return {
    owner: owner || FALLBACK.owner,
    preferSSH: prefer == null ? FALLBACK.preferSSH : String(prefer).toLowerCase() === 'true',
  }
}

function fromFile() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8')
    const cfg = JSON.parse(raw)
    if (typeof cfg !== 'object' || cfg === null) return null
    const owner = typeof cfg.owner === 'string' && cfg.owner.trim() ? cfg.owner.trim() : null
    const preferSSH = typeof cfg.preferSSH === 'boolean' ? cfg.preferSSH : null
    if (!owner && preferSSH == null) return null
    return {
      owner: owner || FALLBACK.owner,
      preferSSH: preferSSH == null ? FALLBACK.preferSSH : preferSSH,
    }
  } catch {
    return null
  }
}

function main() {
  let source = 'fallback'
  let result = { ...FALLBACK }

  const env = fromEnv()
  if (env) {
    result = env
    source = 'env'
  } else {
    const file = fromFile()
    if (file) {
      result = file
      source = 'file'
    }
  }

  console.log(JSON.stringify({ ...result, source }))
  process.exit(0)
}

main()
