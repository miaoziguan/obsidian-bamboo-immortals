/**
 * 连线悬浮控件的主题令牌契约。
 *
 * 背景（换色掉队的技术债）：
 *   .tw-link-mode / .tw-link-dash / .tw-link-del 原本把「蓝 / 红棕 / 墨」三个语义色
 *   在亮色规则与 :host(.dark) 规则里各写一遍。改一处漏一处就会掉队。
 *   现已收敛到 --tw-link-*-rgb 通道：亮暗各声明一次，rule 单份用 rgba(var(...), a)。
 *
 * 本测试从源文件文本断言这个结构不被回退（lint R13 拦的是"新增裸色"，
 * 这里锁的是"变量表齐全 + 成对硬编码确实清零"，两者互补）。
 */
const fs = require('fs');
const path = require('path');

const CSS = fs.readFileSync(
  path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8'
);

/** 取某个选择器块（含嵌套括号）的源码文本 */
function blockOf(selector) {
  const i = CSS.indexOf(selector);
  if (i < 0) return '';
  const start = CSS.indexOf('{', i);
  let depth = 0;
  for (let j = start; j < CSS.length; j++) {
    if (CSS[j] === '{') depth++;
    else if (CSS[j] === '}') { depth--; if (depth === 0) return CSS.slice(start, j + 1); }
  }
  return '';
}

const CHANNELS = [
  '--tw-link-ink-rgb',
  '--tw-link-accent-rgb',
  '--tw-link-accent-deep-rgb',
  '--tw-link-accent-hover-rgb',
  '--tw-link-danger-rgb',
  '--tw-link-ctl-bg-rgb',
  '--tw-link-ctl-ink-on-rgb',
];

describe('连线控件的语义色通道', () => {
  test('亮色令牌块声明全部 7 个通道', () => {
    const b = blockOf('.tw-links, .tw-links-ctl {');
    expect(b).not.toBe('');
    CHANNELS.forEach((name) => expect(b).toMatch(new RegExp(name + '\\s*:')));
  });

  test('暗色令牌块只覆写通道，声明同样齐全', () => {
    const b = blockOf(':host(.dark) .tw-links, :host(.dark) .tw-links-ctl {');
    expect(b).not.toBe('');
    CHANNELS.forEach((name) => expect(b).toMatch(new RegExp(name + '\\s*:')));
    // 暗色块不得出现颜色 rule（只许覆写变量）；只认行首属性声明，
    // 否则 --tw-link-stroke: 里的 "stroke" 会被误当成 CSS 属性。
    expect(b).not.toMatch(/^\s*(?:fill|stroke)\s*:\s*(?:rgba?\(|#)/m);
  });

  test('连线本体 stroke 走 ink 通道，非硬编码', () => {
    const b = blockOf('.tw-links, .tw-links-ctl {');
    expect(b).toMatch(/--tw-link-stroke:\s*rgba\(var\(--tw-link-ink-rgb\)/);
    expect(b).toMatch(/--tw-link-stroke-hi:\s*rgba\(var\(--tw-link-ink-rgb\)/);
  });

  test('控件 rule 单份：亮暗各写一遍的选择器已消失', () => {
    // 这四个选择器此前都有 :host(.dark) 版本；收敛后暗色不该再有对应 rule
    ['.tw-link-mode', '.tw-link-dash-bg', '.tw-link-dash.is-on', '.tw-link-del-bg', '.tw-link-del-x']
      .forEach((sel) => {
        expect(CSS).not.toMatch(new RegExp(':host\\(\\.dark\\)\\s+' + sel.replace(/\./g, '\\.')));
      });
  });

  test('控件 rule 里没有成对硬编码色', () => {
    // 只扫控件相关的规则行（不含变量定义行）
    const lines = CSS.split('\n').filter((l) =>
      /\.tw-link-(?:ctl|mode|dash|del)\b/.test(l) && !/^\s*--[\w-]+\s*:/.test(l.trim())
    );
    lines.forEach((l) => {
      expect(l).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(l).not.toMatch(/rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+/);
    });
  });

  test('三个语义色在亮暗两套里确实取值不同（否则暗色覆写没意义）', () => {
    const light = blockOf('.tw-links, .tw-links-ctl {');
    const dark = blockOf(':host(.dark) .tw-links, :host(.dark) .tw-links-ctl {');
    CHANNELS.forEach((name) => {
      const lv = (light.match(new RegExp(name + '\\s*:\\s*([^;]+);')) || [])[1];
      const dv = (dark.match(new RegExp(name + '\\s*:\\s*([^;]+);')) || [])[1];
      expect(lv).toBeDefined();
      expect(dv).toBeDefined();
      expect(dv.trim()).not.toBe(lv.trim());
    });
  });

  test('连线本体完全不透明：亮暗 stroke / 激活态 alpha 均为 1', () => {
    const light = blockOf('.tw-links, .tw-links-ctl {');
    const dark = blockOf(':host(.dark) .tw-links, :host(.dark) .tw-links-ctl {');
    [light, dark].forEach((block) => {
      const a = Number((block.match(/--tw-link-stroke:\s*rgba\(var\(--tw-link-ink-rgb\),\s*([\d.]+)\)/) || [])[1]);
      const hi = Number((block.match(/--tw-link-stroke-hi:\s*rgba\(var\(--tw-link-ink-rgb\),\s*([\d.]+)\)/) || [])[1]);
      expect(a).toBe(1);
      expect(hi).toBe(1);
    });
  });

  test('亮色墨线不能是近黑：ink 通道各分量 ≥ 80（柔和灰绿而非纯黑）', () => {
    const light = blockOf('.tw-links, .tw-links-ctl {');
    const m = (light.match(/--tw-link-ink-rgb:\s*([\d,\s]+);/) || [])[1] || '';
    const rgb = m.split(',').map((s) => Number(s.trim()));
    expect(rgb).toHaveLength(3);
    rgb.forEach((v) => expect(v).toBeGreaterThanOrEqual(80));
  });

  test('连线线身够细：.tw-link stroke-width ≤ 1', () => {
    const main = (CSS.match(/(?:^|\n)\.tw-link\s*\{[^}]*\}/) || [''])[0];   // 精确匹配行首主规则，不吃 .tw-link-group .tw-link
    const w = Number((main.match(/stroke-width:\s*([\d.]+)/) || [])[1]);
    expect(w).toBeLessThanOrEqual(1);
  });
});
