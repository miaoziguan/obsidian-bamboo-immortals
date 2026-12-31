#!/usr/bin/env node
/**
 * check-comment-discipline —— 关键决策注释纪律闸门
 *
 * 【为什么需要它】本仓多次靠「注释里写清踩过的坑」避免重犯，但历史注释只写结论，
 * 不写日期、不写当时到底看到了什么现象、也不写我原先错在哪——后来者（包括我自己）
 * 无法分辨「这是实测结论」还是「这是某次臆断」，容易把过时取舍当铁律反复推翻或复发。
 * 纪律：凡标记关键决策的注释块，必须同时写齐三要素：
 *   1. 日期（YYYY-MM-DD，补记须标「补记」）
 *   2. 事故现象（事故现象：…… —— 当时实际观测到的失效/错判）
 *   3. 自我纠错（自我纠错：…… —— 我原以为 X，实测 Y，故改为 Z）
 *
 * 推荐模板：
 *   // 【关键决策】2026-12-30
 *   // 事故现象：……
 *   // 自我纠错：……
 *
 * 触发标记：块内含 `【关键决策】` / `【决策】` / `【设计决策】` / `【根因】` / `关键决策：`。
 * 逃生阀：确无事故可写（首次实现的白地决策）时，块内加 `comment-discipline-allow: <理由>`
 * 并仍应写明日期，由评审确认。
 *
 * 用法：
 *   node scripts/check-comment-discipline.mjs             # 闸门模式，违例 exit 1
 *   node scripts/check-comment-discipline.mjs --self-test # 已知样本自检（AGENTS.md §2）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCAN_ROOTS = [path.join(ROOT, 'src'), path.join(ROOT, 'webapp', 'assets', 'scripts')];
const ROOT_FILES = [path.join(ROOT, 'main.ts')];

const TRIGGER = /【(?:关键决策|决策|设计决策|根因)】|关键决策[:：]/;
const DATE = /\b20\d{2}-\d{2}-\d{2}\b/;
const SYMPTOM = /(?:事故现象|现象)[:：]/;
const CORRECTION = /(?:自我纠错|纠错)[:：]/;
const ALLOW = /comment-discipline-allow:\s*\S+/;

/** 体检单个注释块，返回缺失项列表（空数组 = 通过）。豁免只免事故现象/自我纠错，日期仍必填 */
export function checkCommentBlock(text) {
  if (!TRIGGER.test(text)) return [];
  const missing = [];
  if (!DATE.test(text)) missing.push('日期（YYYY-MM-DD）');
  if (!ALLOW.test(text)) {
    if (!SYMPTOM.test(text)) missing.push('事故现象（事故现象：…）');
    if (!CORRECTION.test(text)) missing.push('自我纠错（自我纠错：…）');
  }
  return missing;
}

/**
 * 按字符扫描提取 // 行注释与 /* ... *\/ 块注释（含行尾内联块注释，跳过字符串字面量），
 * 连续行注释合并为同一块，附起始行号。
 */
export function extractCommentBlocks(source) {
  const tokens = [];
  let line = 1;
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const n = source[i + 1];
    if (c === '\n') { line++; i++; continue; }

    // 字符串/模板字面量内的 // 与 /* 不是注释
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      i++;
      while (i < source.length) {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === '\n') line++;
        if (source[i] === quote) { i++; break; }
        i++;
      }
      continue;
    }
    if (c === '/' && n === '/') {
      let end = i + 2;
      while (end < source.length && source[end] !== '\n') end++;
      tokens.push({ type: 'line', line, text: source.slice(i, end).trim() });
      i = end;
      continue;
    }
    if (c === '/' && n === '*') {
      const startLine = line;
      let end = i + 2;
      while (end < source.length && !(source[end] === '*' && source[end + 1] === '/')) {
        if (source[end] === '\n') line++;
        end++;
      }
      const hasClose = end < source.length;
      tokens.push({ type: 'block', line: startLine, text: source.slice(i, hasClose ? end + 2 : end) });
      i = hasClose ? end + 2 : end;
      continue;
    }
    i++;
  }

  const blocks = [];
  for (const t of tokens) {
    const last = blocks[blocks.length - 1];
    if (t.type === 'line' && last && last.type === 'line' && t.line === last.line + last.count) {
      last.text += '\n' + t.text;
      last.count++;
    } else {
      blocks.push({ line: t.line, text: t.text, type: t.type, count: 1 });
    }
  }
  return blocks.map((b) => ({ line: b.line, text: b.text }));
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === '__tests__' || e.name === 'node_modules' || e.name === 'tests') continue;
      walk(full, out);
    } else if (/\.(ts|js)$/.test(e.name) && !/\.(test|spec)\.(ts|js)$/.test(e.name)) {
      out.push(full);
    }
  }
  return out;
}

function selfTest() {
  const good = '【关键决策】2026-12-30\n事故现象：写盘中断留下 0 字节文件\n自我纠错：我原以为 adapter.write 天然原子，改为 rename 原子替换';
  const cases = [
    { name: '三要素齐全（行注释）', text: good, ok: true },
    { name: '三要素齐全（块注释）', text: '/**\n * 【根因】2026-12-30 补记\n * 事故现象：RO 观察列表无界增长\n * 自我纠错：原先只 observe 不 unobserve\n */', ok: true },
    { name: '缺日期', text: good.replace('2026-12-30\n', ''), ok: false },
    { name: '缺事故现象', text: good.replace('事故现象：写盘中断留下 0 字节文件\n', ''), ok: false },
    { name: '缺自我纠错', text: good.replace('自我纠错：我原以为 adapter.write 天然原子，改为 rename 原子替换', ''), ok: false },
    { name: '非决策注释不受约束', text: '普通说明：这里做一次空值兜底', ok: true },
    { name: '登记豁免但含日期', text: good.replace('事故现象：写盘中断留下 0 字节文件', 'comment-discipline-allow: 白地首次实现，无事故'), ok: true },
    { name: '登记豁免却缺日期', text: good.replace('2026-12-30\n', '').replace('事故现象：写盘中断留下 0 字节文件', 'comment-discipline-allow: 白地首次实现，无事故'), ok: false },
    { name: '无标记但带事故二字不误伤', text: '事故复盘见 docs，不在此处决策', ok: true },
  ];
  const failures = [];
  for (const c of cases) {
    const missing = checkCommentBlock(c.text);
    if (c.ok ? missing.length > 0 : missing.length === 0) {
      failures.push(`${c.name}（期望 ${c.ok ? '通过' : '拦截'}，实际 ${missing.join('、') || '通过'}）`);
    }
  }
  // 抽取器自检：行尾块注释必须被抓到，字符串里的 // 不能误判成注释
  const inline = extractCommentBlocks('const x = 1; /* 【关键决策】2026-12-30\n事故现象：内联块注释漏检\n自我纠错：原先只认行首 /* */');
  if (!inline.some((b) => b.text.includes('【关键决策】'))) failures.push('行尾块注释未被抽取');
  const strOnly = extractCommentBlocks('const url = "https://example.com";');
  if (strOnly.length !== 0) failures.push('字符串中的 // 被误判为注释');
  if (failures.length) {
    console.error('[comment-discipline] ❌ 自检失败：\n  ' + failures.join('\n  '));
    process.exit(1);
  }
  console.log(`[comment-discipline] ✅ 已知样本自检通过（${cases.length} 例 + 抽取器 2 例）`);
}

function main() {
  if (process.argv.includes('--self-test')) {
    selfTest();
    return;
  }
  const files = [...walk(SCAN_ROOTS[0]), ...walk(SCAN_ROOTS[1]), ...ROOT_FILES.filter((f) => fs.existsSync(f))];
  const violations = [];
  let decisions = 0;
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    for (const block of extractCommentBlocks(fs.readFileSync(file, 'utf8'))) {
      if (!TRIGGER.test(block.text)) continue;
      decisions++;
      const missing = checkCommentBlock(block.text);
      if (missing.length) violations.push(`${rel}:${block.line} 缺 ${missing.join('、')}`);
    }
  }
  if (violations.length) {
    console.error(`[comment-discipline] ❌ ${violations.length} 处关键决策注释缺三要素（日期 + 事故现象 + 自我纠错）：`);
    for (const v of violations) console.error('  · ' + v);
    console.error('[comment-discipline] 请按模板补齐，或登记 comment-discipline-allow: <理由>。');
    process.exit(1);
  }
  console.log(`[comment-discipline] ✅ ${files.length} 个源文件、${decisions} 处关键决策注释三要素齐全。`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
