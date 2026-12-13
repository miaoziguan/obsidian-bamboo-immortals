#!/usr/bin/env node
/**
 * 设计令牌守门员（零依赖）
 * ------------------------------------------------------------------
 * 拦截「新的」裸写硬编码，防止视觉规范回潮：
 *   R1  no-bare-radius         border-radius 出现裸 px（必须用 var(--radius-*)）
 *   R2  no-bare-font-size      font-size 出现裸 px（必须用 var(--type-*)/var(--font-size-*)）
 *   R3  no-hardcoded-white     #fff / #ffffff 等纯白十六进制（必须用 var(--white)）
 *   R4  no-hardcoded-black     #000 / #000000 等纯黑十六进制（必须用 var(--black)）
 *   R5  no-hardcoded-rgb       裸 rgba(255,255,255,...) / rgb(0,0,0,...) 通道（必须用 --white-rgb/--black-rgb）
 *   R6  no-hardcoded-shadow      box-shadow / drop-shadow() 里的裸白/黑/通道色（必须用 --white/--black/--white-rgb 等）
 *                              —— 注意：box-shadow 的裸 px 偏移/模糊不拦截（阴影无对应 --radius-* 令牌，强拦 ROI 低）
 *   R7  no-bare-white-kw      color/background 等属性出现裸 white 关键字（必须用 var(--white)）
 *   R8  no-bare-black-kw      color/background 等属性出现裸 black 关键字（必须用 var(--black)）
 *   R9  no-transition-all      transition 使用 all（必须声明具体属性，如 transform, opacity）
 *   R10 no-unprefixed-var      新增自定义属性定义未使用 --bm-* / --bamboo-* 前缀
 *                              （variables.css 整体豁免；已存在的旧名见 R10_ALLOWLIST 白名单）
 *   R13 no-bare-link-ctl-color 连线悬浮控件（.tw-link-mode/dash/del）内出现裸色值
 *                              这些控件已收敛到 --tw-link-*-rgb 通道，亮暗只覆写变量、
 *                              rule 单份；禁止再写回成对硬编码（换色掉队的技术债）。
 *
 * 设计：只校验「使用处」，令牌的「定义处」(variables.css) 整体豁免；
 *       装饰渐变色（如 #fff9e6）因含非 f/F 字符不会被误伤；
 *       var(--token, <兜底>) 整段视为令牌引用（含兜底里的 px/色），不误报。
 *       行内注释 lint-disable:R7 可豁免单行特定规则。
 *
 * 用法： node scripts/lint-css-tokens.mjs
 * 退出码 1 = 发现违规（可用于 CI / pre-commit 门禁）
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STYLES_DIR = join(__dirname, '..', 'webapp', 'assets', 'styles');
// variables.css 是令牌定义源，整体豁免；其余文件均为"使用处"，必须守规。
const EXEMPT_FILES = new Set(['variables.css']);

const files = readdirSync(STYLES_DIR).filter((f) => f.endsWith('.css'));
const violations = [];

// 把完整的 var(--x) 与 var(--x, 兜底) 整段剔除（含兜底里的 px / 色值，支持嵌套括号）
function stripVars(s) {
  let out = '';
  let i = 0;
  while (i < s.length) {
    if (s.startsWith('var(', i)) {
      let depth = 0;
      let j = i;
      for (; j < s.length; j++) {
        if (s[j] === '(') depth++;
        else if (s[j] === ')') { depth--; if (depth === 0) { j++; break; } }
      }
      out += ' VAR() ';
      i = j;
    } else {
      out += s[i];
      i++;
    }
  }
  return out;
}

// 解析行内豁免注释 /* lint-disable: R7 */ 或 /* lint-disable: R7,R8 */
function parseDisabledRules(rawLine) {
  const m = rawLine.match(/\/\*\s*lint-disable:\s*([^\*]+?)\s*\*\//);
  if (!m) return new Set();
  return new Set(m[1].split(',').map(r => r.trim().split(/[\s—\-]/)[0].toUpperCase()).filter(Boolean));
}

// 取出某一属性「自身的值段」（到 ; 或 { 或 } 为止），避免同行其它属性误伤
const propValue = (line, prop) => {
  const m = line.match(new RegExp(prop + '\\s*:\\s*([^;{}]+)'));
  return m ? m[1] : null;
};

// 值段里是否还有裸 px 长度（排除 var 残留后）
const hasBarePx = (s) => /(^|[^a-z0-9.])(-?\d*\.?\d+)px/.test(s);

// 纯白(#f) / 纯黑(#0)，3 或 6 位，且其后不紧跟十六进制字符
const WHITE_HEX = /#([fF]{6}(?![0-9a-fA-F])|[fF]{3}(?![0-9a-fA-F]))/;
const BLACK_HEX = /#([0]{6}(?![0-9a-fA-F])|[0]{3}(?![0-9a-fA-F]))/;

// 裸通道三元组，且仅在 rgb()/rgba() 颜色上下文（排除 clip: rect(0,0,0,0) 之类）
const WHITE_RGB = /rgba?\(\s*255\s*,\s*255\s*,\s*255/i;
const BLACK_RGB = /rgba?\(\s*0\s*,\s*0\s*,\s*0(?![\d])/i;

// R7/R8: 裸 white/black CSS 关键字（在属性值位置，排除 var() 后）
// 匹配模式：属性值以 "white" 或 "black" 关键词结尾（分号前）
const WHITE_KW_RE = /(?:color|background|background-color|border-color|outline-color)\s*:\s*white\b(?!\s*-)/i;
const BLACK_KW_RE = /(?:color|background|background-color|border-color|outline-color)\s*:\s*black\b(?!\s*-)/i;

// 需要检查裸色关键字的 CSS 属性列表（扩展版）
const COLOR_PROPS_RE = /(?:color|background|background-color|border-color|outline-color|fill|stroke)\s*:\s*(white|black)\b(?!\s*-)/i;

const RULE_ORDER = { R1: 1, R2: 2, R3: 3, R4: 4, R5: 5, R6: 6, R7: 7, R8: 8, R9: 9, R10: 10, R11: 11, R12: 12, R13: 13 };

// —— 视觉债务冻结（ratchet）——
// 决策记录见 docs/ui-debt-decisions.md：这些是「已知且有理由保留」的分歧，
// 不追求清零，但**不允许增长**。基线数值下降（说明有人顺手收敛了）是允许的。
const DEBT = JSON.parse(readFileSync(join(__dirname, 'css-debt-baseline.json'), 'utf8'));

// R10 白名单 — 已存在的无前缀自定义属性，予以 grandfather 放行。
// 新增自定义属性必须使用 --bm-* 或 --bamboo-* 前缀，否则被 R10 拦截。
const R10_ALLOWLIST = new Set([
  // Obsidian 宿主变量（从宿主环境读取，非插件定义，不可改名）
  '--interactive-accent',
  '--interactive-accent-hover',
  // 兼容别名（定义在 variables.css 内，新代码禁止使用）
  '--primary-rgb',
  '--primary-alt-rgb',
  '--bamboo-primary',
  '--bamboo-primary-light',
  '--bamboo-primary-dark',
  // 已有组件级局部变量（grandfather 放行）
  '--ring-pct',
  '--section-index',
  '--mist-1', '--mist-2', '--mist-3',
  '--mountain-mist',
  '--foreground-haze',
  '--theme-inner-radius',
  '--glow-width', '--glow-opacity', '--glow-duration',
  '--kpi-value-color', '--kpi-accent-bg',

  // === 组件私有命名空间（2026-09-26 治理后集体放行）===
  // 放行依据：这批变量并非散落的裸命名，而是各功能组件自成一体的局部命名空间——
  //   · 作用域收敛：每个前缀仅跨 1–3 个文件，无全局污染；
  //   · 语义清晰且有组织：fb- 火折子/香道、tw- 打字机、ash- 香灰、smoke- 青烟、
  //     lv-、cs-，以及 wisp-/burn-/goose- 等香道特效；
  //   · 实现方式正确：多走 hsl(calc(var(--accent-hue) …)) 做主题自适应，
  //     并在 :host(.dark) 下成对覆盖 —— 比硬编码更贴合设计系统。
  // 若强行改成 --bm-* 双前缀，会得到 --bm-fb-bamboo-1 这类丢失层次的长名，
  // 属「有规范却套错规范」，故按 grandfather 放行。
  // 另注：--bamboo / --ink / --jade（全仓零 var() 引用）以及 .scroll-screen 内对
  // --bamboo-deep / --ink-light 的同名遮蔽，已在本轮治理中直接删除，故不在此列。
  '--ash-1', '--ash-2', '--ash-3', '--ash-4', '--ash-tex-1', '--ash-tex-2',
  '--burn',
  // 香身全长：由 scrollManager 的 STICK_H 注入，是香道组件的私有尺寸（与 --burn 同族）
  '--tw-stick-h',
  '--cs-1', '--cs-2', '--cs-3', '--cs-4', '--cs-accent', '--cs-accent-2',
  '--cs-hole', '--cs-line', '--cs-pool-a', '--cs-pool-b', '--cs-rim',
  '--fb-bamboo-1', '--fb-bamboo-2', '--fb-bamboo-3', '--fb-bamboo-stroke',
  '--fb-bamboo-top', '--fb-cap-1', '--fb-cap-2', '--fb-cap-3', '--fb-cap-edge',
  '--fb-cap-knob', '--fb-cap-knob-stroke', '--fb-flame-inner', '--fb-flame-outer',
  '--fb-spark', '--goose-fill',
  // notes / 纸色组件的局部多主题（亮色 / 暗色 / 宣纸三套，成对覆盖）
  '--rice-paper', '--ink-dark', '--ink-light', '--ink-medium', '--ink-pale',
  '--lv-h1', '--lv-h2', '--lv-h3', '--lv-h4', '--lv-h5', '--lv-h6',
  '--lv-ol', '--lv-p', '--lv-quote',
  '--lv-src-1', '--lv-src-2', '--lv-src-3', '--lv-src-4', '--lv-src-5', '--lv-src-6',
  '--lv-task', '--lv-ul',
  '--smoke-a', '--smoke-b', '--smoke-c',
  '--tw-card-fs', '--tw-card-rot', '--tw-card-scale', '--tw-card-zoom',
  '--tw-font-classic', '--tw-font-global', '--tw-font-kai', '--tw-font-modern',
  '--tw-font-mono', '--tw-font-sans', '--tw-font-screen', '--tw-font-serif',
  '--tw-fs-base', '--tw-fs-floor', '--tw-fs-lg', '--tw-fs-sm', '--tw-fs-xl', '--tw-fs-xs',
  '--tw-grid', '--tw-line', '--tw-link-stroke', '--tw-link-stroke-hi', '--tw-rule-rgb',
  // 连线悬浮控件的语义色通道（亮暗各声明一次、rule 单份；替代原先的成对硬编码）
  '--tw-link-ink-rgb', '--tw-link-accent-rgb', '--tw-link-accent-deep-rgb',
  '--tw-link-accent-hover-rgb', '--tw-link-danger-rgb',
  '--tw-link-ctl-bg-rgb', '--tw-link-ctl-ink-on-rgb',
  '--tw-sp-1', '--tw-sp-2', '--tw-sp-3', '--tw-sp-4', '--tw-sp-6', '--tw-sp-8',
  '--tw-text-zoom', '--tw-tools-icon', '--tw-tools-size', '--tw-type-fs',
  '--tw-write-ink', '--tw-write-line',
  '--wisp-o',
]);

for (const file of files) {
  if (EXEMPT_FILES.has(file)) continue;
  const text = readFileSync(join(STYLES_DIR, file), 'utf8');
  text.split('\n').forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    const line = rawLine.trim();
    if (!line || line.startsWith('/*') || line.startsWith('*')) return;

    const disabled = parseDisabledRules(rawLine);
    const isRuleDisabled = (rule) => disabled.has(rule);

    const stripped = stripVars(rawLine);

    // R1 border-radius —— 仅检查该属性自身的值段
    const rVal = propValue(stripped, 'border-radius');
    if (rVal !== null && hasBarePx(rVal) && !isRuleDisabled('R1')) {
      violations.push({ file, lineNo, rule: 'R1 no-bare-radius', text: line });
    }

    // R2 font-size —— 仅检查该属性自身的值段
    const fVal = propValue(stripped, 'font-size');
    if (fVal !== null && hasBarePx(fVal) && !isRuleDisabled('R2')) {
      violations.push({ file, lineNo, rule: 'R2 no-bare-font-size', text: line });
    }

    // R3 纯白 hex
    if (WHITE_HEX.test(stripped) && !isRuleDisabled('R3')) {
      violations.push({ file, lineNo, rule: 'R3 no-hardcoded-white', text: line });
    }
    // R4 纯黑 hex
    if (BLACK_HEX.test(stripped) && !isRuleDisabled('R4')) {
      violations.push({ file, lineNo, rule: 'R4 no-hardcoded-black', text: line });
    }
    // R5 裸通道（仅 rgb/rgba 颜色上下文）
    if ((WHITE_RGB.test(stripped) || BLACK_RGB.test(stripped)) && !isRuleDisabled('R5')) {
      violations.push({ file, lineNo, rule: 'R5 no-hardcoded-rgb', text: line });
    }

    // R6 box-shadow / drop-shadow() 里的裸白/黑/通道色
    if (/box-shadow|drop-shadow\(/.test(stripped) && !isRuleDisabled('R6')) {
      if (WHITE_HEX.test(stripped) || BLACK_HEX.test(stripped) ||
          WHITE_RGB.test(stripped) || BLACK_RGB.test(stripped)) {
        violations.push({ file, lineNo, rule: 'R6 no-hardcoded-shadow', text: line });
      }
    }

    // R7 裸 white 关键字（color/background 等属性）
    const colorKw = stripped.match(COLOR_PROPS_RE);
    if (colorKw && !isRuleDisabled('R7') && !isRuleDisabled('R8')) {
      const kw = colorKw[1].toLowerCase();
      const rule = kw === 'white' ? 'R7 no-bare-white-kw' : 'R8 no-bare-black-kw';
      violations.push({ file, lineNo, rule, text: line });
    }

    // R9 transition: all（必须声明具体属性）
    const tVal = propValue(stripped, 'transition');
    if (tVal !== null && /\ball\b/.test(tVal) && !isRuleDisabled('R9')) {
      violations.push({ file, lineNo, rule: 'R9 no-transition-all', text: line });
    }

    // R10 新增自定义属性必须使用 --bm-* / --bamboo-* 前缀
    // 仅校验「定义处」（行首 --name: 模式），不校验 var() 引用；
    // variables.css 整体豁免（已在本文件 EXEMPT_FILES 中跳过）。
    const propDef = rawLine.match(/^\s*(--[a-zA-Z][\w-]*)\s*:/);
    if (propDef && !isRuleDisabled('R10')) {
      const propName = propDef[1];
      if (!propName.startsWith('--bm-') && !propName.startsWith('--bamboo-') && !R10_ALLOWLIST.has(propName)) {
        violations.push({ file, lineNo, rule: 'R10 no-unprefixed-var', text: line });
      }
    }
  });
}

// —— 以下两条跑在「所有文件遍历完之后」，只统计一次 ——
// （初版误插在上面的 for 循环内部，导致同一违规被重复上报 36 次/文件数。）

// R11 禁止新增「数字命名」圆角 token（--radius-3 / --radius-26 / --radius-2-5 这类）
// 语义名（2xs / 2xl / pill …）不受影响。variables.css 虽整体豁免其它规则，
// 但这里是针对「命名形态」的专项检查，故单独读该文件。
// 理由：数字名表达的是像素值而非设计意图，且与「值命名」体系冲突（见 ui-token-proposal §3.2）。
const varCss = readFileSync(join(STYLES_DIR, 'variables.css'), 'utf8');
const numericRadius = new Set(
  [...varCss.matchAll(/^\s*(--radius-\d+(?:-\d+)?)\s*:/gm)].map((m) => m[1])
);
for (const name of numericRadius) {
  if (!DEBT.radiusNumericNames.includes(name)) {
    violations.push({ file: 'variables.css', lineNo: 0, rule: 'R11 no-new-numeric-radius', text: name });
  }
}

// R12 已知「离群间距值」不得增加（每个值单独计数，允许下降）
const SPACING_PROP = /(?:padding|margin)(?:-[a-z]+)?|gap|row-gap|column-gap/;
const spacingCount = {};
for (const f of files) {
  if (EXEMPT_FILES.has(f)) continue;
  const text = readFileSync(join(STYLES_DIR, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of text.matchAll(new RegExp(`(?<![-\\w])(?:${SPACING_PROP.source})\\s*:\\s*([^;{}]+)`, 'g'))) {
    for (const pm of stripVars(m[1]).matchAll(/(?<![\w.-])(\d+(?:\.\d+)?)px/g)) {
      const key = `${pm[1]}px`;
      if (DEBT.spacingOutliers[key] === undefined) continue; // 只监管已登记的离群值
      spacingCount[key] = (spacingCount[key] || 0) + 1;
    }
  }
}
for (const [key, n] of Object.entries(spacingCount)) {
  if (n > DEBT.spacingOutliers[key]) {
    violations.push({
      file: '(styles 汇总)', lineNo: 0, rule: 'R12 spacing-outlier-growth',
      text: `${key} 现 ${n} 处 > 基线 ${DEBT.spacingOutliers[key]} 处`,
    });
  }
}

// R13 连线控件不得回退成裸色：只扫 notes.css 中 .tw-link-ctl / .tw-link-mode /
// .tw-link-dash / .tw-link-del 相关的选择器行。这些控件已收敛到 --tw-link-*-rgb
// 通道变量（亮暗各声明一次、rule 单份）；一旦有人写回 #xxxxxx 或 rgba(数字,…)，
// 就会重新变成「改一处漏一处」的换色掉队债，故在此窄口拦截。
{
  const notesCss = readFileSync(join(STYLES_DIR, 'notes.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const CTL_SEL_RE = /\.tw-link-(?:ctl|mode|dash|del)\b/;
  notesCss.split('\n').forEach((rawLine, idx) => {
    if (!CTL_SEL_RE.test(rawLine)) return;
    // 变量定义行（--x: ...）不算「使用处」，令牌值本身允许写通道数字
    if (/^\s*--[\w-]+\s*:/.test(rawLine.trim())) return;
    const afterVars = stripVars(rawLine);
    const bareHex = /#[0-9a-fA-F]{3,8}\b/.test(afterVars);
    const bareRgb = /rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+/.test(afterVars);
    if (bareHex || bareRgb) {
      violations.push({
        file: 'notes.css', lineNo: idx + 1, rule: 'R13 no-bare-link-ctl-color',
        text: rawLine.trim() + '  ← 连线控件颜色必须走 --tw-link-*-rgb 通道变量',
      });
    }
  });
}

if (violations.length === 0) {
  console.log('✅ CSS 令牌守门员：未发现裸写硬编码（圆角/字号/白黑/阴影色/关键字/transition: all/无前缀变量/连线控件裸色）。规范保持统一。');
  process.exit(0);
}

console.error('❌ CSS 令牌守门员：发现以下裸写硬编码，请改用对应设计令牌：\n');
violations
  .sort((a, b) => (RULE_ORDER[a.rule.slice(0,2)] || 99) - (RULE_ORDER[b.rule.slice(0,2)] || 99) || a.file.localeCompare(b.file) || a.lineNo - b.lineNo)
  .forEach((v) => {
    console.error('  [' + v.rule + '] ' + v.file + ':' + v.lineNo);
    console.error('      ' + v.text);
  });
console.error('\n共 ' + violations.length + ' 处违规。令牌映射见 variables.css（圆角 --radius-* / 字号 --type-* / 纯色 --white --black / 通道 --white-rgb --black-rgb）。阴影的裸 px 偏移/模糊不在拦截范围。');
console.error('提示：若某行为设计意图（如 tooltip 白色文字），在行尾添加 /* lint-disable: R7 */ 豁免。');
process.exit(1);
