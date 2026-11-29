'use strict';

/**
 * pii.cjs — 敏感信息脱敏（零依赖，纯正则）
 *
 * 为什么需要：用户很容易把 API Key、Token、手机号、身份证贴进对话，本地引擎会原样落盘。
 * 本地存储 ≠ 安全存储（共享电脑、备份、以后接 Hindsight 上云都会成为泄漏面）。
 *
 * 设计原则（2026-11-29）：
 *   1. **只做高置信模式** —— 宁可漏判，不可误改。误改会让记忆失真，比漏判更糟。
 *      （所以不做「password=xxx」这类宽泛匹配，那会把正常文本改坏）
 *   2. **替换而非删除** —— 换成长度无关的占位符 `[REDACTED:type]`，
 *      保留句子结构，周边语义仍能被检索到。
 *   3. **类型可审计** —— 返回命中的类型列表，调用方写进 meta.redacted（只存类型不存原值）。
 *   4. **幂等** —— 占位符本身不会匹配任何规则，重复调用安全。
 *
 * 调用时机（重要）：必须在**算词频之前**、且在**长文分块之前**。
 *   - 之前算词频 → 否则原文 token 进倒排索引，index.thin.json 就成了泄漏面
 *   - 分块之前 → 私钥块这类跨行结构先切块就匹配不到了
 */

/** 占位符：保留类型名，便于人读与审计 */
const placeholder = (type) => `[REDACTED:${type}]`;

/**
 * 规则表。顺序敏感：越具体的越靠前（私钥整块 > 各家 key > 通用 token > 号码）。
 * 每条：type（进 meta.redacted）、re（global）、why（说明）
 */
const RULES = [
  {
    type: 'private_key',
    // 整块 PEM：跨行匹配，必须先于其他规则
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    why: 'PEM 私钥块',
  },
  {
    type: 'api_key',
    // OpenAI / Anthropic / 类似 sk- 前缀
    re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/g,
    why: 'sk- 前缀的模型 API Key',
  },
  {
    type: 'api_key',
    re: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    why: 'Google API Key',
  },
  {
    type: 'credential',
    re: /\bAKIA[0-9A-Z]{16}\b/g,
    why: 'AWS Access Key ID',
  },
  {
    type: 'credential',
    re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
    why: 'GitHub token',
  },
  {
    type: 'credential',
    re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    why: 'Slack token',
  },
  {
    type: 'token',
    re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*\b/g,
    why: 'HTTP Bearer token',
  },
  {
    type: 'id_card',
    // 18 位：17 位数字 + 校验位（数字或 X），前后不能紧邻数字
    re: /(?<!\d)\d{17}[\dXx](?!\d)/g,
    why: '中国大陆 18 位身份证',
  },
  {
    type: 'phone',
    // 中国大陆手机号：1[3-9] 开头 11 位，前后不能紧邻数字
    re: /(?<!\d)1[3-9]\d{9}(?!\d)/g,
    why: '中国大陆手机号',
  },
  {
    type: 'email',
    re: /\b[\w.+-]+@[\w-]+\.[\w.-]{2,}\b/g,
    why: '邮箱地址',
  },
];

/** 允许单独关闭某类（默认全开） */
const DEFAULT_ENABLED = new Set(RULES.map((r) => r.type));

/**
 * 脱敏文本。
 * @param {string} text
 * @param {{mode?:'on'|'off'|'report', enabledTypes?:string[]|Set<string>, disabledTypes?:string[]|Set<string>}} [opts]
 * @returns {{text:string, types:string[], hits:number}}
 *   - mode='on'（默认）：替换
 *   - mode='report'：只统计不修改（text 原样返回）
 *   - mode='off'：直接返回原文，零开销
 */
function redact(text, opts = {}) {
  const src = typeof text === 'string' ? text : String(text == null ? '' : text);
  const mode = opts.mode === 'off' ? 'off' : opts.mode === 'report' ? 'report' : 'on';
  if (mode === 'off' || !src) return { text: src, types: [], hits: 0 };

  const enabled = (() => {
    if (opts.enabledTypes) return new Set(opts.enabledTypes);
    const s = new Set(DEFAULT_ENABLED);
    if (opts.disabledTypes) for (const t of opts.disabledTypes) s.delete(t);
    return s;
  })();

  let out = src;
  const types = [];
  let hits = 0;

  for (const rule of RULES) {
    if (!enabled.has(rule.type)) continue;
    // 每次都重置 lastIndex，避免 /g 的状态在多次调用间残留
    rule.re.lastIndex = 0;
    const found = out.match(rule.re);
    if (!found || !found.length) continue;
    hits += found.length;
    if (!types.includes(rule.type)) types.push(rule.type);
    if (mode === 'on') {
      out = out.replace(rule.re, placeholder(rule.type));
    }
  }

  return { text: mode === 'on' ? out : src, types, hits };
}

/**
 * 只检测，不修改。用于「想先看看库里有没有敏感信息」。
 * @param {string} text
 * @returns {{types:string[], hits:number}}
 */
function scan(text) {
  const r = redact(text, { mode: 'report' });
  return { types: r.types, hits: r.hits };
}

module.exports = { redact, scan, RULES, PLACEHOLDER_PREFIX: '[REDACTED:' };
