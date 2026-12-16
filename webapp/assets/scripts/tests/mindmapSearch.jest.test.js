/**
 * @jest-environment jsdom
 */
// P1-5 导图节点搜索：缩放条 onSearch 入口、浮层构建 / 过滤（文本+备注）/ 键盘 / 跳转居中选中高亮。
const { loadModule } = require('./__helpers__/testUtils');

const { rankNotes, excerpt } = loadModule('utils/cardSearch.js', ['rankNotes', 'excerpt']);
global.rankNotes = rankNotes;
global.excerpt = excerpt;

const { MindmapFeature } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature']);

const NODES = [
  { id: 'a', text: '开头一颗子弹', note: '' },
  { id: 'b', text: '表格编辑体验', note: '备注里有图片' },
  { id: 'c', text: '另一颗提到表格', note: '' },
];

function mkMM(nodes) {
  const root = document.createElement('div');
  root.className = 'tw-mm';
  document.body.appendChild(root);
  const bar = document.createElement('div');
  bar.className = 'tw-zoom-bar';
  root.appendChild(bar);
  root.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 });
  bar.getBoundingClientRect = () => ({ left: 100, top: 10, width: 300, height: 30, right: 400, bottom: 40 });
  const mm = Object.create(MindmapFeature);
  mm._el = root;
  mm._nodes = nodes || NODES.map((n) => ({ ...n }));
  mm._els = new Map();
  mm._focusNodes = jest.fn();
  mm._select = jest.fn();
  return mm;
}

afterEach(() => { document.body.innerHTML = ''; jest.useRealTimers(); });

describe('缩放条入口', () => {
  test('_mountZoomUI 的 adapter 传 onSearch / onSharePng，且回调转发正常', () => {
    const mm = mkMM();
    mm._canvas = document.createElement('div');
    mm._view = { x: 0, y: 0, scale: 1 };
    mm._ctrl = {};
    mm._openNodeSearch = jest.fn();
    mm._openPngPreview = jest.fn();
    mm._closePngPreview = jest.fn();
    mm._pngPreview = { hidden: true };
    let captured = null;
    const prev = global.CanvasZoomUI;
    global.CanvasZoomUI = { mount: (host, adapter) => { captured = adapter; return { el: document.createElement('div'), sync() {} }; } };
    try {
      MindmapFeature._mountZoomUI.call(mm);
      expect(typeof captured.onSearch).toBe('function');
      expect(typeof captured.onSharePng).toBe('function');
      captured.onSearch();
      expect(mm._openNodeSearch).toHaveBeenCalledTimes(1);
      captured.onSharePng();                          // 与搜索一致：点击即打开
      expect(mm._openPngPreview).toHaveBeenCalledTimes(1);
      mm._pngPreview.hidden = false;
      captured.onSharePng();                          // 已开再点 → 仍是 open（真实事件里 pointerdown 先关、click 再开）
      expect(mm._openPngPreview).toHaveBeenCalledTimes(2);
      expect(mm._closePngPreview).not.toHaveBeenCalled();
    } finally {
      if (prev === undefined) delete global.CanvasZoomUI; else global.CanvasZoomUI = prev;
    }
  });
});

describe('节点搜索浮层', () => {
  test('_openNodeSearch：打开浮层（.tw-card-search.tw-mm-search）、列出全部、输入聚焦', () => {
    const mm = mkMM();
    mm._openNodeSearch();
    const box = mm._nodeSearchEl;
    expect(box).toBeTruthy();
    expect(box.hidden).toBe(false);
    expect(box.classList.contains('tw-card-search')).toBe(true);
    expect(box.classList.contains('tw-mm-search')).toBe(true);
    const items = box.querySelectorAll('.tw-card-search-item');
    expect(items.length).toBe(3);
    expect(items[0].classList.contains('is-active')).toBe(true);
    expect(box.querySelector('.tw-card-search-input')).toBe(document.activeElement);
  });

  test('_openNodeSearch：空画布显示空态', () => {
    const mm = mkMM([]);
    mm._openNodeSearch();
    expect(mm._nodeSearchEl.querySelector('.tw-card-search-empty').textContent).toBe('还没有子弹');
  });

  test('输入过滤：同时匹配节点文本与备注，无匹配显示空态', () => {
    const mm = mkMM();
    mm._openNodeSearch();
    const input = mm._nodeSearchEl.querySelector('.tw-card-search-input');
    input.value = '表格';
    input.dispatchEvent(new Event('input'));
    let items = mm._nodeSearchEl.querySelectorAll('.tw-card-search-item');
    expect([...items].map((el) => el.dataset.id)).toEqual(['b', 'c']);
    expect(mm._nodeSearchIds).toEqual(['b', 'c']);

    input.value = '图片';                            // 只在 b 的节点备注里出现
    input.dispatchEvent(new Event('input'));
    items = mm._nodeSearchEl.querySelectorAll('.tw-card-search-item');
    expect([...items].map((el) => el.dataset.id)).toEqual(['b']);

    input.value = '不存在的词';
    input.dispatchEvent(new Event('input'));
    expect(mm._nodeSearchEl.querySelector('.tw-card-search-empty').textContent).toBe('没有匹配的子弹');
  });

  test('键盘：↓ 切换高亮，回车跳转当前项，Esc 关闭', () => {
    const mm = mkMM();
    mm._jumpToNode = jest.fn(() => true);
    mm._openNodeSearch();
    const input = mm._nodeSearchEl.querySelector('.tw-card-search-input');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(mm._nodeSearchActive).toBe(1);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(mm._jumpToNode).toHaveBeenCalledWith('b');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(mm._nodeSearchEl.hidden).toBe(true);
  });

  test('点击结果项跳转', () => {
    const mm = mkMM();
    mm._jumpToNode = jest.fn(() => true);
    mm._openNodeSearch();
    mm._nodeSearchEl.querySelector('.tw-card-search-item[data-id="c"]').click();
    expect(mm._jumpToNode).toHaveBeenCalledWith('c');
  });
});

describe('跳转定位', () => {
  test('_jumpToNode：关闭浮层、居中该节点、选中、短暂高亮', () => {
    jest.useFakeTimers();
    const mm = mkMM();
    mm._openNodeSearch();
    const el = document.createElement('div');
    mm._els.set('b', el);
    expect(mm._jumpToNode('b')).toBe(true);
    expect(mm._nodeSearchEl.hidden).toBe(true);
    expect(mm._focusNodes).toHaveBeenCalledWith(['b']);
    expect(mm._select).toHaveBeenCalledWith('b');
    expect(el.classList.contains('is-search-hit')).toBe(true);
    jest.advanceTimersByTime(1600);
    expect(el.classList.contains('is-search-hit')).toBe(false);
  });

  test('不存在的 id → 返回 false，不做任何跳转', () => {
    const mm = mkMM();
    expect(mm._jumpToNode('nope')).toBe(false);
    expect(mm._focusNodes).not.toHaveBeenCalled();
    expect(mm._select).not.toHaveBeenCalled();
  });
});
