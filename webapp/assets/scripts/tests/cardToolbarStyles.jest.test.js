/**
 * @jest-environment jsdom
 */
// 便签卡片工具条「五态」纪律锁。
//
// 背景（真实缺陷，已复发 3 次：split → merge → export）：工具条里的按钮从裸 <button> 起步，
// 浏览器默认会给它白底 + 边框，所以每加一个按钮都必须显式「纳入样式组」，并在**暗色**下成对
// 覆盖颜色。漏掉的后果有二：
//   · 常规态：白底白框，与同排裸图标钮格格不入（split / merge 都踩过，见 8914fdf / e2f0073）；
//   · 暗色态：仍沿用浅色模式的 #5b6257（深色画布上的暗橄榄灰）→ 肉眼发黯（export 踩过）。
// 这三次都靠人眼事后发现，故在此把它变成可静态检测的断言，杜绝第 4 次：
//   1) 凡渲染进 .tw-card-tools 的按钮，其语义类必须有一条 :host(.dark) 颜色规则；
//   2) 工具条按钮的 hover 只可变色，不可铺底（system = 裸图标，del 即范例）。
const fs = require('fs');
const path = require('path');

const SCRIPT = path.join(__dirname, '..', 'handlers', 'features', 'CardViewManager.js');
const CSS = path.join(__dirname, '..', '..', 'styles', 'notes.css');
const PAGER_CSS = path.join(__dirname, '..', '..', 'styles', 'scroll-pager.css');

/** 从建卡模板里取出 .tw-card-tools 内每个按钮的语义类（class 列表首项，如 tw-card-move-up → tw-card-move） */
function toolButtonClasses(src) {
  const start = src.indexOf('<div class="tw-card-tools">');
  const end = src.indexOf('</div>', start);   // 块内无嵌套 div，取下一个闭合标签即止
  if (start < 0 || end < 0) return [];
  const block = src.slice(start, end);
  const out = [];
  const re = /<button[^>]*\bclass="([^"]+)"/g;
  let m;
  while ((m = re.exec(block))) out.push(m[1].trim().split(/\s+/)[0]);
  return out;
}

/** 把 CSS 拆成 { selector, body } 规则块（本文件无 @media 嵌套，扁平切分足够） */
function rules(css) {
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) out.push({
    selector: m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim(),
    body: m[2].replace(/\/\*[\s\S]*?\*\//g, ''),
  });
  return out;
}

const src = fs.readFileSync(SCRIPT, 'utf8');
const css = fs.readFileSync(CSS, 'utf8');
const classes = toolButtonClasses(src);
const allRules = rules(css);

test('模板解析出工具条按钮（防解析失配导致后续断言空转）', () => {
  expect(classes).toEqual(expect.arrayContaining(['tw-card-export', 'tw-card-split', 'tw-card-del', 'tw-card-paper']));
  expect(classes.length).toBeGreaterThanOrEqual(8);
});

test('每个工具条按钮都有暗色态颜色规则（R: export 曾被漏掉 → 暗色发黯）', () => {
  const missing = classes.filter((cls) => !allRules.some(
    (r) => r.selector.includes(':host(.dark)')
      && new RegExp('\\.' + cls + '(?![\\w-])').test(r.selector)
      && /(^|;)\s*color\s*:/.test(r.body)
  ));
  expect(missing).toEqual([]);
});

test('工具条按钮 hover 只变色、不铺底（保持裸图标体系；R: export 曾是唯一带底色的）', () => {
  const offenders = classes.filter((cls) => allRules.some(
    (r) => !r.selector.includes(':host(.dark)')
      && new RegExp('\\.' + cls + ':hover(?![\\w-])').test(r.selector)
      && /(^|;)\s*background(-color)?\s*:/.test(r.body)
  ));
  expect(offenders).toEqual([]);
});

// 「殿影」写作档 237 卡框选闪烁抖动的绘制树修复锁：
// 仅 opacity:0 时 3081 个工具条 SVG 图标仍参与整层重绘（实测 TaskOther 750~860ms → 367ms），
// 必须用 visibility:hidden 把隐藏工具条子树从绘制树摘掉，并在选中时立即显形。
describe('工具条隐藏态不参与绘制树', () => {
  const base = allRules.find((r) => r.selector === '.tw-card-tools');
  const editing = allRules.find((r) => r.selector === '.tw-card.editing .tw-card-tools');
  const selected = allRules.filter((r) => r.selector.includes('.tw-card.selected:not(.is-multi-active):not(.editing) .tw-card-tools')
    && /(tw-mode-write|tw-mode-notes)/.test(r.selector));

  test('基态 visibility:hidden，且 visibility 延迟到淡出结束', () => {
    expect(base).toBeDefined();
    expect(base.body).toMatch(/(^|;)\s*visibility:\s*hidden\s*;/);
    expect(base.body).toMatch(/visibility\s+0s\s+linear\s+var\(--duration-fast\)/);
  });

  test('两档单选态都立即 visibility:visible，淡入不受基态延迟影响', () => {
    const sels = selected.flatMap((r) => r.selector.split(',').map((s) => s.trim()));
    expect(sels).toHaveLength(2);
    expect(sels.some((s) => s.includes('tw-mode-write'))).toBe(true);
    expect(sels.some((s) => s.includes('tw-mode-notes'))).toBe(true);
    for (const r of selected) {
      expect(r.body).toMatch(/(^|;)\s*visibility:\s*visible\s*;/);
      expect(r.body).toMatch(/visibility\s+0s\s+linear\s+0s/);
    }
  });

  test('编辑态同样摘除工具条，避免让位给格式条时仍参与绘制', () => {
    expect(editing).toBeDefined();
    expect(editing.body).toMatch(/(^|;)\s*visibility:\s*hidden\s*;/);
  });

  test('画布不常驻 will-change:transform（巨型合成层会让整页闪烁）', () => {
    const pager = rules(fs.readFileSync(PAGER_CSS, 'utf8'));
    expect(pager.find((r) => r.selector === '.tw-canvas').body).not.toMatch(/will-change\s*:/);
  });
});
