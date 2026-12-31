#!/usr/bin/env node
/**
 * check-css-braces —— CSS 拼接前花括号配对闸门
 *
 * 【为什么需要它】bundle-webapp.mjs 把多个 CSS 文件内联进自包含 HTML，
 * exportPng.js 又会把运行时所有 <style> 拼成单份 CSS 送进 SVG foreignObject。
 * 只要其中一段花括号不配对，其后所有规则都会被解析器吞掉；而 esbuild 压缩
 * 失败时只回退原始样式、不阻断构建，缺口会静默带进产物。
 * 本闸门在拼接前逐段做花括号配对体检，并复查 4 个产物解包后的内联样式块
 * 与 BEGIN/END 分界注释；不配对即 fail-fast。
 *
 * 【判定规则】按字符扫描，跳过块注释与单/双引号字符串（含转义），
 * 只统计真实规则花括号：多余 }、未闭合 {、未闭合注释/字符串一律报错。
 *
 * 用法：
 *   node scripts/check-css-braces.mjs           # 闸门模式，有违例则 exit 1
 *   node scripts/check-css-braces.mjs --self-test  # 已知样本自检（AGENTS.md §2）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const STYLES_DIR = path.join(ROOT, 'webapp', 'assets', 'styles');
const HTML_SOURCES = [
  'webapp/index.html',
  'webapp/archive-src.html',
  'webapp/scroll-src.html',
  'webapp/module-src.html',
];
const PRODUCT_HTMLS = [
  'webapp/app.html',
  'webapp/archive.html',
  'webapp/scroll.html',
  'webapp/module.html',
];

/** 产物 HTML 若经 R1 gzip 包装，先解出 __bamboo_gz 载荷再检内联样式块 */
export function unpackProductHtml(raw) {
  const m = raw.match(/<script id="__bamboo_gz"[^>]*>([^<]+)<\/script>/);
  return m ? zlib.gunzipSync(Buffer.from(m[1], 'base64')).toString('utf-8') : raw;
}

/**
 * 检查单段 CSS 的花括号配对，返回问题列表（空数组 = 通过）。
 * 注释内的括号/引号、字符串内的括号都不计入配对。
 */
export function checkCssBraces(css) {
  const issues = [];
  const stack = [];
  let line = 1;
  let inComment = false;
  let inString = null;

  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    const next = css[i + 1];
    if (c === '\n') line++;

    if (inComment) {
      if (c === '*' && next === '/') { inComment = false; i++; }
      continue;
    }
    if (inString) {
      if (c === '\\') { i++; if (next === '\n') line++; continue; }
      if (c === inString) inString = null;
      continue;
    }
    if (c === '/' && next === '*') { inComment = true; i++; continue; }
    if (c === '"' || c === "'") { inString = c; continue; }

    if (c === '{') {
      stack.push(line);
    } else if (c === '}') {
      if (stack.length === 0) issues.push(`多余的 }（第 ${line} 行）`);
      else stack.pop();
    }
  }
  if (inComment) issues.push('未闭合的 /* 注释 */');
  if (inString) issues.push(`未闭合的字符串 ${inString}`);
  if (stack.length > 0) {
    issues.push(`未闭合的 {（起始行 ${stack.join(', ')}，剩 ${stack.length} 个）`);
  }
  return issues;
}

/** 拼接前断言：不配对即抛错，由调用方 fail-fast */
export function assertCssBraces(css, label) {
  const issues = checkCssBraces(css);
  if (issues.length > 0) {
    throw new Error(`[css-braces] ${label} 花括号不配对：${issues.join('；')}`);
  }
}

function walkCss(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walkCss(full) : (entry.name.endsWith('.css') ? [full] : []);
  });
}

/** 已知样本自检：正例必须过，反例必须拦；防扫描器自身假绿（AGENTS.md §2） */
function selfTest() {
  const cases = [
    { name: '普通规则 + 嵌套 @media', css: '.a{color:red}@media(min-width:1px){.b{color:blue}}', ok: true },
    { name: '注释里的花括号与引号', css: '/* { " } */ .a{content:"}"}', ok: true },
    { name: '字符串里的花括号与转义', css: '.a::after{content:"\\"{}"}', ok: true },
    { name: '多余闭合 }', css: '.a{color:red}}', ok: false },
    { name: '未闭合 {', css: '.a{color:red', ok: false },
    { name: '未闭合注释', css: '/* .a{color:red}', ok: false },
    { name: '未闭合字符串', css: '.a{content:"unclosed}', ok: false },
    { name: '空样式', css: '', ok: true },
  ];
  const failures = [];
  for (const c of cases) {
    const issues = checkCssBraces(c.css);
    if (c.ok ? issues.length > 0 : issues.length === 0) {
      failures.push(`${c.name}（期望 ${c.ok ? '通过' : '拦截'}，实际 ${issues.join('；') || '通过'}）`);
    }
  }
  // 解包器自检：gzip 包装的产物必须先还原成真实 HTML 才能扫到样式块
  const gzSample = '<script id="__bamboo_gz" type="application/octet-stream">' +
    zlib.gzipSync(Buffer.from('<style data-src="a.css">.a{color:red}</style>')).toString('base64') +
    '</script>';
  if (unpackProductHtml(gzSample) !== '<style data-src="a.css">.a{color:red}</style>') {
    failures.push('gzip 产物解包与预期不符');
  }

  if (failures.length) {
    console.error('[css-braces] ❌ 自检失败：\n  ' + failures.join('\n  '));
    process.exit(1);
  }
  console.log(`[css-braces] ✅ 已知样本自检通过（${cases.length} 例 + 产物解包 1 例）`);
}

function main() {
  if (process.argv.includes('--self-test')) {
    selfTest();
    return;
  }

  const targets = [];
  for (const file of walkCss(STYLES_DIR)) {
    targets.push({ label: path.relative(ROOT, file), css: fs.readFileSync(file, 'utf-8') });
  }
  for (const rel of HTML_SOURCES) {
    const html = fs.readFileSync(path.join(ROOT, rel), 'utf-8');
    const blocks = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)];
    blocks.forEach((m, i) => targets.push({ label: `${rel} <style>#${i + 1}`, css: m[1] }));
  }

  // 产物复查：解包 gzip 后逐块核对花括号与 BEGIN/END 分界注释
  const delimiterIssues = [];
  for (const rel of PRODUCT_HTMLS) {
    const html = unpackProductHtml(fs.readFileSync(path.join(ROOT, rel), 'utf-8'));
    const blocks = [...html.matchAll(/<style\b[^>]*data-src="([^"]+)"[^>]*>([\s\S]*?)<\/style>/gi)];
    blocks.forEach((m) => {
      const label = `${rel} <style data-src="${m[1]}">`;
      targets.push({ label, css: m[2] });
      if (!m[2].includes(`/* === BEGIN ${m[1]} === */`) || !m[2].includes(`/* === END ${m[1]} === */`)) {
        delimiterIssues.push(`${label} 缺 BEGIN/END 分界注释`);
      }
    });
  }

  const violations = [];
  let pairs = 0;
  for (const t of targets) {
    const issues = checkCssBraces(t.css);
    if (issues.length) violations.push({ label: t.label, issues });
    pairs += (t.css.match(/\{/g) || []).length;
  }
  if (violations.length || delimiterIssues.length) {
    if (violations.length) {
      console.error(`[css-braces] ❌ ${violations.length} 段 CSS 花括号不配对：`);
      for (const v of violations) console.error(`  · ${v.label}: ${v.issues.join('；')}`);
    }
    if (delimiterIssues.length) {
      console.error(`[css-braces] ❌ ${delimiterIssues.length} 处产物分界注释缺失：`);
      for (const d of delimiterIssues) console.error(`  · ${d}`);
    }
    console.error('[css-braces] 校验失败，请重新构建（npm run build:webapp / ./sync.sh）后再提交。');
    process.exit(1);
  }
  console.log(`[css-braces] ✅ ${targets.length} 段 CSS（含 4 个产物解包）花括号全部配对（${pairs} 对），分界注释齐全。`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
