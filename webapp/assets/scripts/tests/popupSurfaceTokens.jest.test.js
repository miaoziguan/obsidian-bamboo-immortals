/**
 * @jest-environment jsdom
 */
// 浮层底色契约：浮层/弹层必须用 --bamboo-popup-bg（不透明、跟随调色），
// 不能用页面级 --surface-solid ——「显示原色」(nativeBg) 会把它设成 transparent，
// 浮层变全透明、底下的画布内容透上来（搜索浮层曾因此不可读）。
const fs = require('fs');
const path = require('path');

const STYLES = path.join(__dirname, '..', '..', 'styles');
const read = (f) => fs.readFileSync(path.join(STYLES, f), 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

function ruleOf(css, selector) {
  const clean = stripComments(css);
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (clean.match(new RegExp('(?:^|\\n)\\s*' + escaped + '\\s*\\{([^}]*)\\}')) || [])[1] || '';
}

const CASES = [
  ['notes.css', '.tw-card-search', '搜索浮层'],
  ['notes.css', '.tw-table-picker', '表格行列选择器'],
  ['notes.css', '.tw-sel-bar', '多选浮动操作条'],
  ['scroll-pager.css', '.tw-preview-panel', '整篇预览面板'],
  ['forms.css', '.bs-popup', '下拉选择器选项弹层'],
  ['forms.css', ':host(.dark) .bs-popup', '下拉选择器选项弹层（暗色）'],
  ['goals-responsive.css', '.rw-460 .goal-row-actions-menu', '窄屏目标行操作菜单'],
  ['goals-map.css', '.goal-item-list:not(.collapsed)', '展开的子项目区域'],
];

describe('浮层底色统一用 --bamboo-popup-bg', () => {
  test.each(CASES)('%s %s 使用浮层令牌而非 --surface-solid', (file, selector) => {
    const rule = ruleOf(read(file), selector);
    expect(rule).toBeTruthy();
    expect(rule).toMatch(/background:\s*var\(--bamboo-popup-bg\)/);
    expect(rule).not.toMatch(/--surface-solid/);
  });

  test('浮层令牌不在 nativeBg 的透明变量表内', () => {
    const p = path.join(__dirname, '..', 'utils', 'nativeBg.js');
    const txt = fs.readFileSync(p, 'utf8');
    expect(txt).not.toContain("'--bamboo-popup-bg'");
    expect(txt).not.toContain("'--overlay-surface'");
  });
});
