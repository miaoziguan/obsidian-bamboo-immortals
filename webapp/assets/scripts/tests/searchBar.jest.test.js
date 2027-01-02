/**
 * @jest-environment jsdom
 */
// 【统一搜索表达】横货架与文件画廊：头部 ⌕ 按钮 → 下方流内展开搜索条；
// 竖素材抽屉与文件抽屉：搜索条常驻无 ⌕。两处共用同一套绑定逻辑。
const { loadModule } = require('./__helpers__/testUtils');
const { SearchBar } = loadModule('utils/searchBar.js', ['SearchBar']);

function fixture() {
  document.body.innerHTML = '';
  const host = document.createElement('div');
  host.innerHTML = '<div class="bm-market-head">' + SearchBar.buttonHtml() + '</div>' +
    SearchBar.barHtml({ label: '搜索素材', placeholder: '搜索…', showCount: true });
  document.body.appendChild(host);
  return {
    host,
    btn: host.querySelector('.bm-market-search-toggle'),
    bar: host.querySelector('.bm-market-searchbar'),
    input: host.querySelector('.bm-market-search'),
    clear: host.querySelector('.bm-market-search-clear'),
  };
}

afterEach(() => { document.body.innerHTML = ''; });

describe('SearchBar 统一搜索条', () => {
  test('默认收起；点 ⌕ 展开并聚焦；再点 ⌕ 收起并清空', () => {
    const { btn, bar, input, clear } = fixture();
    const onQuery = jest.fn();
    SearchBar.bind({ host: document.body, btn, onQuery });
    expect(bar.hidden).toBe(true);
    expect(btn.getAttribute('aria-expanded')).toBe('false');
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(bar.hidden).toBe(false);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(input);
    input.value = '测试';
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(bar.hidden).toBe(true);
    expect(input.value).toBe('');
    expect(onQuery).toHaveBeenLastCalledWith('');
    expect(clear.hidden).toBe(true);
  });

  test('120ms 防抖提交、Escape 清空收起、× 清空保持展开', () => {
    jest.useFakeTimers();
    try {
      const { btn, bar, input, clear } = fixture();
      const onQuery = jest.fn();
      SearchBar.bind({ host: document.body, btn, onQuery });
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      input.value = '规划';
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
      expect(clear.hidden).toBe(false);
      expect(onQuery).not.toHaveBeenCalled();
      jest.advanceTimersByTime(120);
      expect(onQuery).toHaveBeenCalledWith('规划');

      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      expect(bar.hidden).toBe(true);
      expect(onQuery).toHaveBeenLastCalledWith('');

      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      input.value = 'abc';
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
      jest.advanceTimersByTime(120);
      clear.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(input.value).toBe('');
      expect(bar.hidden).toBe(false);       // × 清空保持展开，方便继续输入
    } finally { jest.useRealTimers(); }
  });

  test('onDraft 在输入瞬间同步触发（trim 后查询词），完整重绘仍走 120ms 防抖', () => {
    jest.useFakeTimers();
    try {
      const f = fixture();
      const btn = f.btn;
      const onQuery = jest.fn();
      const draft = jest.fn();
      SearchBar.bind({ host: document.body, btn, onDraft: draft, onQuery });
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const input = document.body.querySelector('.bm-market-search');
      input.value = '  竹叶  ';
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
      expect(draft).toHaveBeenCalledWith('竹叶');
      expect(onQuery).not.toHaveBeenCalled();
      jest.advanceTimersByTime(120);
      expect(onQuery).toHaveBeenCalledWith('竹叶');
    } finally { jest.useRealTimers(); }
  });

  test('已有查询词时 bind 自动展开搜索条（重渲恢复展开态）', () => {
    const { btn, bar, input } = fixture();
    SearchBar.bind({ host: document.body, btn, query: () => '旧查询', onQuery() {} });
    expect(bar.hidden).toBe(false);
    expect(input.value).toBe('旧查询');
  });

  test('恢复展开态不抢焦点（画廊重渲时用户可能在点改色/排序）', () => {
    const { btn, bar, input } = fixture();
    const other = document.createElement('button');
    document.body.appendChild(other);
    other.focus();
    SearchBar.bind({ host: document.body, btn, query: () => '旧查询', onQuery() {} });
    expect(bar.hidden).toBe(false);
    expect(input.value).toBe('旧查询');
    expect(document.activeElement).toBe(other);
  });
});

test('真实指针序列：空输入时再点 ⌕ 能收起（focusout setTimeout(0) 不抢 click toggle）', async () => {
  const { btn, bar, input } = fixture();
  SearchBar.bind({ host: document.body, btn, onQuery() {} });
  btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));   // 展开并聚焦
  expect(bar.hidden).toBe(false);
  // 模拟真实鼠标：pointerdown → input 失焦(focusout 排队 setTimeout 0) → click
  btn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
  input.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));   // focusout 的 setTimeout(0) 先跑
  btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  expect(bar.hidden).toBe(true);                // 收起而非被重新展开
  expect(btn.getAttribute('aria-expanded')).toBe('false');
});

test('常驻模式（无 ⌕）：搜索条始终显示，Escape/失焦只清空查询不隐藏', async () => {
  document.body.innerHTML = SearchBar.barHtml({ label: '搜索', alwaysVisible: true });
  const host = document.body;
  const bar = host.querySelector('.bm-market-searchbar');
  const input = host.querySelector('.bm-market-search');
  expect(bar.hidden).toBe(false);
  const onQuery = jest.fn();
  SearchBar.bind({ host, alwaysVisible: true, onQuery });
  input.value = '规划';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  await new Promise((r) => setTimeout(r, 130));
  expect(onQuery).toHaveBeenLastCalledWith('规划');
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  expect(bar.hidden).toBe(false);                 // 常驻：不隐藏
  expect(input.value).toBe('');
  expect(onQuery).toHaveBeenLastCalledWith('');
});
