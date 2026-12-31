#!/usr/bin/env node
/**
 * check-boundaries —— 待提交文件边界闸门
 *
 * 把「不追踪密钥 / 不追踪用户 vault 内容 / 顺序闸」写成可执行规则，
 * 不依赖提交前自觉。与「未经明确许可不 commit/push」硬规则配套。
 *
 * 默认模式：只扫 git 暂存区（待提交文件），从 `git show :<path>` 读内容，
 * 命中真实形态的 sk- / BRI- 密钥、用户 vault 绝对路径、*.token / .env、
 * 或 `git push --tags`（镜像/备用通道抢先转正的顺序闸违例）即 exit 1。
 * 测试桩 `BRI-SECRET` / `sk-secret` 只允许在 tests/，且长度不命中真实形态。
 *
 * --markets：可选外部依赖姿态——三个市场仓存在时核对其极简 .gitignore，
 * 找不到目录就静默跳过，绝不报错（主仓不硬依赖市场仓）。
 *
 * 用法：
 *   node scripts/check-boundaries.mjs             # 暂存区扫描
 *   node scripts/check-boundaries.mjs --markets   # 附带可选市场仓核对
 *   node scripts/check-boundaries.mjs --self-test # 已知样本自检（AGENTS.md §2）
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { forbiddenPath, scanBoundaryText } from './boundary-patterns.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MARKET_REPOS = ['bamboo-material-market', 'bamboo-module-market', 'bamboo-theme-market'];
const MARKET_IGNORE_MARKERS = ['*.token', '.env', 'obsidian-vault/'];

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

function stagedFiles() {
  const out = git(['diff', '--cached', '--name-only', '-z']);
  return out.split('\0').filter(Boolean);
}

function stagedContent(rel) {
  try {
    return git(['show', `:${rel}`]);
  } catch {
    return null; // 二进制或无法读取的暂存对象，跳过文本扫描
  }
}

/** 可选市场仓核对：目录不存在即跳过（找不到可选外部依赖不报错） */
export function checkMarketIgnores(parentDir = path.join(ROOT, '..')) {
  const skipped = [];
  const problems = [];
  for (const name of MARKET_REPOS) {
    const dir = path.join(parentDir, name);
    if (!fs.existsSync(dir) || !fs.existsSync(path.join(dir, '.git'))) {
      skipped.push(name);
      continue;
    }
    const ignorePath = path.join(dir, '.gitignore');
    const text = fs.existsSync(ignorePath) ? fs.readFileSync(ignorePath, 'utf8') : '';
    const missing = MARKET_IGNORE_MARKERS.filter((m) => !text.includes(m));
    if (missing.length) problems.push(`${name}/.gitignore 缺 ${missing.join(', ')}`);
  }
  return { problems, skipped };
}

function selfTest() {
  const cases = [
    { name: '真实 sk- 密钥', text: 'const k = "sk-AbCdEfGhIjKlMnOpQrStUvWxYz0123";', ok: false },
    { name: '真实 BRI- 激活码', text: 'BRI-A1B2-C3D4-E5F6-0718-293A-B4C5', ok: false },
    { name: '用户 vault 绝对路径', text: 'sync to /Users/' + 'pokerhu/Downloads/CJ/obsidian-vault/.obsidian', ok: false },
    { name: '顺序闸违例 git push --tags', text: 'git push origin main --tags', ok: false },
    { name: '测试桩 BRI-SECRET', text: "licenseKey: 'BRI-SECRET'", ok: true },
    { name: '测试桩 sk-secret', text: "aiApiKey: 'sk-secret'", ok: true },
    { name: 'BRI-XXXX 占位模板', text: 'BRI-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX', ok: true },
    { name: '相对路径提及 obsidian-vault', text: '# 只部署仓库同级的 obsidian-vault', ok: true },
    { name: '普通代码', text: 'const a = 1; // 常规提交', ok: true },
  ];
  const failures = [];
  for (const c of cases) {
    const hits = scanBoundaryText(c.text);
    if (c.ok ? hits.length > 0 : hits.length === 0) {
      failures.push(`${c.name}（期望 ${c.ok ? '通过' : '拦截'}，实际 ${hits.join('；') || '通过'}）`);
    }
  }
  const pathCases = [
    { name: '*.token', p: 'config/api.token', ok: false },
    { name: '.env', p: '.env', ok: false },
    { name: '.env.local', p: 'sub/.env.local', ok: false },
    { name: '.env.example', p: '.env.example', ok: true },
    { name: 'vault 内容', p: 'obsidian-vault/.obsidian/plugins/x/main.js', ok: false },
    { name: '普通源码', p: 'src/host/AppAPI.ts', ok: true },
  ];
  for (const c of pathCases) {
    const err = forbiddenPath(c.p);
    if (c.ok ? err : !err) failures.push(`${c.name}（期望 ${c.ok ? '通过' : '拦截'}，实际 ${err || '通过'}）`);
  }
  // 可选外部依赖姿态自检：三个市场仓都不存在时必须静默跳过、不报错
  const opt = checkMarketIgnores('/tmp/__bamboo_no_markets__');
  if (opt.skipped.length !== MARKET_REPOS.length || opt.problems.length !== 0) {
    failures.push('可选市场仓缺失时未静默跳过');
  }
  if (failures.length) {
    console.error('[boundaries] ❌ 自检失败：\n  ' + failures.join('\n  '));
    process.exit(1);
  }
  console.log(`[boundaries] ✅ 已知样本自检通过（${cases.length} 例文本 + ${pathCases.length} 例路径 + 可选依赖跳过）`);
}

/**
 * 2026-12-31：首次提交本闸门时，自身的正则定义/自检样本与禁令文档字面引用了
 * `sk-`/`BRI-`/`git push --tags`，被自己拦下（事故现象：pre-commit 8 处误报、提交失败）。
 * 自我纠错：只豁免「闸门定义/自检源码」的文本模式与「禁令文档」的顺序闸字面引用，
 * 真实密钥与用户 vault 路径在任何文件（含豁免文件）仍照常拦截。
 */
function exemptHits(rel, hits) {
  if (rel === 'scripts/check-boundaries.mjs' || rel === 'scripts/boundary-patterns.mjs') {
    return hits.filter((h) => !h.startsWith('sk- 密钥') && !h.startsWith('BRI- 激活码') && !h.startsWith('顺序闸违例'));
  }
  if (rel === '.husky/pre-commit' || rel === 'AGENTS.md') {
    return hits.filter((h) => !h.startsWith('顺序闸违例'));
  }
  return hits;
}

function main() {
  if (process.argv.includes('--self-test')) {
    selfTest();
    return;
  }
  const violations = [];
  const files = stagedFiles();
  for (const rel of files) {
    const pathErr = forbiddenPath(rel);
    if (pathErr) violations.push(`${rel} —— ${pathErr}`);
    const content = stagedContent(rel);
    if (content == null) continue;
    for (const hit of exemptHits(rel, scanBoundaryText(content))) violations.push(`${rel} —— ${hit}`);
  }
  if (process.argv.includes('--markets')) {
    const { problems, skipped } = checkMarketIgnores();
    violations.push(...problems);
    if (skipped.length) console.log(`[boundaries] 可选市场仓未就位，已跳过：${skipped.join(', ')}`);
  }
  if (violations.length) {
    console.error(`[boundaries] ❌ 待提交内容命中边界禁区（${violations.length} 处）：`);
    for (const v of violations) console.error('  · ' + v);
    console.error('[boundaries] 提交已拒绝；请清除密钥 / vault 路径 / token 文件 / 顺序闸违例。');
    process.exit(1);
  }
  console.log(`[boundaries] ✅ 暂存区 ${files.length} 个文件通过边界扫描。`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
