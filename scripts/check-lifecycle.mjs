#!/usr/bin/env node
/**
 * 资源生命周期闸门（零依赖；CI 闸门 + `--update` 生成基线）
 * ==================================================================
 * 背景（2027-01-01 全量审计的教训）：39 项缺陷里近半是同一族病 ——
 * 监听/手势/mount 续体靠「人肉对称清理」，漏一处就是泄漏、僵尸实例或过期副作用。
 * 审计修完 5 处 pointercancel 缺失、多处 document 监听残留后，把「审计发现」
 * 固化成两条可静态判定的规则，防止回归：
 *
 * 规则 A｜监听三元组对称性（document / window / activeDocument 级）
 *   提取每条 `(target).(add|remove)EventListener('event', handler, capture)`，
 *   handler 仅收可静态配对的标识符（onMove / this._x / this._a.b；匿名箭头与
 *   function 表达式无法按引用移除，跳过但计数）。按「文件 | target | event |
 *   handler | capture」做文件级集合比对：
 *     add 有而 remove 无 → 未解绑监听（泄漏候选）；
 *     remove 有而 add 无 → 幽灵移除（跨文件注册/条件注册等，人工复核）。
 *   基线制（同 dead-methods）：现存积压进 docs/lifecycle.md，**新增即拦截**。
 *
 * 规则 B｜手势三通道完整
 *   文件内若同时有 pointermove 与 pointerup 的 add（= 一个拖拽手势），则必须同时
 *   有 pointercancel 的 add 与 remove（系统接管指针时取消收尾）。hover 类只有
 *   pointermove、没有 pointerup，不触发本规则。
 *
 * 已知局限（诚实声明）：
 *   - 匿名 handler 无法静态配对（跳过，只计数）；
 *   - 跨文件「A 处 add / B 处 remove」会被规则 A 记为幽灵移除（基线化人工确认）；
 *   - 不解析条件分支（if (cond) add），保守按「出现过」计。
 *
 * 用法：
 *   node scripts/check-lifecycle.mjs            # 校验漂移
 *   node scripts/check-lifecycle.mjs --update   # 重新生成 docs/lifecycle.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS_DIR = path.join(ROOT, 'webapp/assets/scripts');
const SRC_DIR = path.join(ROOT, 'src');
const DOC = path.join(ROOT, 'docs/lifecycle.md');
const START = '<!-- AUTO-GENERATED:lifecycle START -->';
const END = '<!-- AUTO-GENERATED:lifecycle END -->';

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'tests' || e.name === '__tests__' || e.name === 'node_modules') continue;
      walk(full, out);
    } else if (e.name.endsWith('.js') || e.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

/** 剥掉注释（行注释 + 块注释），避免注释里的示例文本被当成调用。近似实现：
 *  不处理字符串里的 //（会把 URL 后半截剥掉），但监听调用不会出现在 URL 里，安全。 */
function stripComments(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '/' && c2 === '/') {
      while (i < n && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && c2 === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

// 监听调用：target 限定 document / window / activeDocument（可静态判定的全局目标）。
// handler 仅收纯标识符（含 this._x 链）；箭头函数 / function 表达式跳过。
const LISTEN_RE = /(\bdocument|\bwindow|\bactiveDocument)\.(add|remove)EventListener\(\s*(['"])([a-zA-Z:-]+)\3\s*,\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*(?:,\s*(true|false|\{[^{}]*\}))?\s*\)/g;

/** 归一 capture：true 或 {capture:true} → 'cap'，其余（false/{passive}/{once} 缺省）→ 'bub' */
function capOf(raw) {
  if (raw === 'true') return 'cap';
  if (raw && raw.includes('capture') && /capture\s*:\s*true/.test(raw)) return 'cap';
  return 'bub';
}

function scanFile(abs) {
  const rel = path.relative(ROOT, abs).split(path.sep).join('/');
  const code = stripComments(fs.readFileSync(abs, 'utf8'));
  const adds = new Map();     // key → true
  const removes = new Map();
  const events = new Set();   // 该文件出现过的 add 事件名（供规则 B）
  let anonymous = 0;
  let total = 0;
  let m;
  LISTEN_RE.lastIndex = 0;
  while ((m = LISTEN_RE.exec(code))) {
    total += 1;
    const [, target, dir, , event, handler, rawCap] = m;
    const cap = capOf(rawCap || '');
    const key = `${target}|${event}|${handler}|${cap}`;
    if (dir === 'add') {
      adds.set(key, true);
      events.add(event);
    } else {
      removes.set(key, true);
    }
  }
  // 匿名 handler 计数（同目标的 add/remove 里出现箭头或 function 的）：
  // 只作信息输出，不参与对称判定（无法按引用静态配对）。
  const anonRe = /\b(document|window|activeDocument)\.addEventListener\(\s*(['"])([a-zA-Z:-]+)\2\s*,\s*(?:\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>|function\b)/g;
  while ((m = anonRe.exec(code))) anonymous += 1;
  return { rel, adds, removes, events, anonymous, total };
}

function analyze() {
  const files = [...walk(SCRIPTS_DIR), ...walk(SRC_DIR)].map(scanFile);
  const unbound = [];   // [file] key（add 有 remove 无）
  const ghosts = [];    // [file] key（remove 有 add 无）
  const gestureBad = []; // file（有 move+up 但缺 cancel 的 add 或 remove）
  let total = 0;
  let anonymous = 0;
  for (const f of files) {
    total += f.total;
    anonymous += f.anonymous;
    for (const key of f.adds.keys()) {
      if (!f.removes.has(key)) unbound.push(`${f.rel} :: ${key}`);
    }
    for (const key of f.removes.keys()) {
      if (!f.adds.has(key)) ghosts.push(`${f.rel} :: ${key}`);
    }
    // 规则 B：手势三通道
    if (f.events.has('pointermove') && f.events.has('pointerup')) {
      const hasCancelAdd = f.events.has('pointercancel');
      const hasCancelRemove = Array.from(f.removes.keys()).some((k) => k.includes('|pointercancel|'));
      if (!hasCancelAdd || !hasCancelRemove) gestureBad.push(f.rel);
    }
  }
  unbound.sort();
  ghosts.sort();
  gestureBad.sort();
  return { files: files.length, total, anonymous, unbound, ghosts, gestureBad };
}

function renderDoc(res) {
  const lines = [];
  lines.push(START);
  lines.push('');
  lines.push('### 基线：未解绑的 document/window 级监听（add 有而 remove 无）');
  lines.push('');
  lines.push('> 规则 A：新增即 preflight 失败。清理后 `node scripts/check-lifecycle.mjs --update` 收紧基线。');
  lines.push('');
  if (res.unbound.length === 0) lines.push('（空）');
  else res.unbound.forEach((x) => lines.push('- ' + x));
  lines.push('');
  lines.push('### 基线：幽灵移除（remove 有而 add 无；跨文件/条件注册，人工复核）');
  lines.push('');
  if (res.ghosts.length === 0) lines.push('（空）');
  else res.ghosts.forEach((x) => lines.push('- ' + x));
  lines.push('');
  lines.push('### 基线：手势三通道不完整（有 pointermove+pointerup 但缺 pointercancel）');
  lines.push('');
  lines.push('> 规则 B：新增即 preflight 失败。');
  lines.push('');
  if (res.gestureBad.length === 0) lines.push('（空）');
  else res.gestureBad.forEach((x) => lines.push('- ' + x));
  lines.push('');
  lines.push(END);
  return lines.join('\n');
}

function readBaseline() {
  if (!fs.existsSync(DOC)) return null;
  const raw = fs.readFileSync(DOC, 'utf8');
  const s = raw.indexOf(START);
  const e = raw.indexOf(END);
  if (s < 0 || e < 0) return null;
  const body = raw.slice(s + START.length, e);
  const grab = (heading) => {
    const i = body.indexOf(heading);
    if (i < 0) return [];
    const rest = body.slice(i + heading.length);
    const next = rest.indexOf('\n### ');
    const seg = next >= 0 ? rest.slice(0, next) : rest;
    return seg.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
  };
  return {
    unbound: grab('未解绑的 document/window 级监听'),
    ghosts: grab('幽灵移除'),
    gestureBad: grab('手势三通道不完整'),
  };
}

const diff = (cur, base) => ({
  added: cur.filter((x) => !base.includes(x)),
  removed: base.filter((x) => !cur.includes(x)),
});

const res = analyze();
const update = process.argv.includes('--update');

if (update) {
  const docBody = renderDoc(res);
  const existing = fs.existsSync(DOC) ? fs.readFileSync(DOC, 'utf8') : '';
  const s = existing.indexOf(START);
  const e = existing.indexOf(END);
  let next;
  if (s >= 0 && e >= 0) next = existing.slice(0, s) + docBody + existing.slice(e + END.length);
  else {
    next = `# 资源生命周期闸门基线（check-lifecycle.mjs 生成）\n\n` +
      `两条规则（监听三元组对称性 / 手势三通道）的静态基线。\n` +
      `运行 \`node scripts/check-lifecycle.mjs\` 校验；\`--update\` 重新生成本块。\n\n` + docBody + '\n';
  }
  fs.writeFileSync(DOC, next);
  console.log(`[lifecycle] 基线已更新 → docs/lifecycle.md（未解绑 ${res.unbound.length} / 幽灵 ${res.ghosts.length} / 手势缺 cancel ${res.gestureBad.length}）`);
  process.exit(0);
}

const base = readBaseline();
if (!base) {
  console.error('[lifecycle] ❌ 缺少基线（docs/lifecycle.md）。运行 node scripts/check-lifecycle.mjs --update 生成。');
  process.exit(1);
}

const dUnbound = diff(res.unbound, base.unbound);
const dGhosts = diff(res.ghosts, base.ghosts);
const dGesture = diff(res.gestureBad, base.gestureBad);
const bad = dUnbound.added.length || dUnbound.removed.length
  || dGhosts.added.length || dGhosts.removed.length
  || dGesture.added.length || dGesture.removed.length;

if (bad) {
  console.error('[lifecycle] ❌ 生命周期基线漂移（新增或消失均需评审）：');
  if (dUnbound.added.length) console.error('  新增未解绑监听：\n' + dUnbound.added.map((x) => '    + ' + x).join('\n'));
  if (dUnbound.removed.length) console.error('  已消失的未解绑监听（可收紧基线）：\n' + dUnbound.removed.map((x) => '    - ' + x).join('\n'));
  if (dGhosts.added.length) console.error('  新增幽灵移除：\n' + dGhosts.added.map((x) => '    + ' + x).join('\n'));
  if (dGhosts.removed.length) console.error('  已消失的幽灵移除：\n' + dGhosts.removed.map((x) => '    - ' + x).join('\n'));
  if (dGesture.added.length) console.error('  新增手势缺 pointercancel：\n' + dGesture.added.map((x) => '    + ' + x).join('\n'));
  if (dGesture.removed.length) console.error('  已修复的手势缺 pointercancel（可收紧基线）：\n' + dGesture.removed.map((x) => '    - ' + x).join('\n'));
  console.error('  评审后执行 node scripts/check-lifecycle.mjs --update 更新基线。');
  process.exit(1);
}

console.log(`[lifecycle] ✅ 监听对称性与手势三通道与基线一致（扫 ${res.files} 文件 / 监听调用 ${res.total} 条，匿名 ${res.anonymous} 条不参与配对；基线：未解绑 ${res.unbound.length} / 幽灵 ${res.ghosts.length} / 手势缺 cancel ${res.gestureBad.length}）`);
