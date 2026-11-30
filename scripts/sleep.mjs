#!/usr/bin/env node
/**
 * sleep.mjs —— 手动跑一次睡眠整理（Sleep Cycle）
 *
 *   node scripts/sleep.mjs [数据目录] [--dry-run]
 *
 * 不给目录时依次取 NEBULA_DATA_DIR / ~/.agent-memory。
 * --dry-run 只统计不落盘。
 */
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const dryRun = process.argv.includes('--dry-run')
const dir = path.resolve(
  args[0] || process.env.NEBULA_DATA_DIR || path.join(os.homedir(), '.agent-memory')
)

const { NebulaMemory } = await import(pathToFileURL(path.join(ROOT, 'memory', 'index.mjs')).href)
const mem = new NebulaMemory({ dir })
await mem.init()
const r = await mem.sleepCycle({ dryRun })
await mem.close()

console.log(JSON.stringify({ dir, ...r }, null, 2))
