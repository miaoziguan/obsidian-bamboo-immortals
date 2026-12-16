/**
 * @jest-environment jsdom
 */
// 导图三块浮层（节点搜索 / Mermaid 导入 / 分享卡 PNG）打开交互统一：
//  - 定位一致：都贴缩放条下方、以整条缩放条为锚（_positionBelowZoomBar）
//  - 点浮层外任何位置（含缩放条）关闭
//  - 按钮点击即打开（不再 toggle 收起；真实事件里 pointerdown 先关、click 再开 = 重开）
//  - Esc 关闭
const { loadModule } = require('./__helpers__/testUtils');

const { rankNotes, excerpt } = loadModule('utils/cardSearch.js', ['rankNotes', 'excerpt']);
global.rankNotes = rankNotes;
global.excerpt = excerpt;

const { MindmapFeature } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature']);

function makeMM() {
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
  mm._zoomUI = { el: bar };
  mm._nodes = [{ id: 'a', text: '甲', note: '' }, { id: 'b', text: '乙', note: '' }];
  mm._links = [];
  mm._els = new Map();
  mm._selId = null;
  mm._selSet = new Set();
  mm._noteCards = new Map();
  mm._ctrl = { _renderMindmapPngPreview: jest.fn(async () => 'data:image/png;base64,QUJD') };
  mm._msg = jest.fn();
  mm._renderPngPreview = jest.fn();
  return mm;
}

function firePointerDown(target) {
  const ev = typeof PointerEvent === 'function'
    ? new PointerEvent('pointerdown', { bubbles: true, composed: true })
    : new Event('pointerdown', { bubbles: true, composed: true });
  target.dispatchEvent(ev);
}

afterEach(() => { document.body.replaceChildren(); });

describe('三块浮层定位统一：贴缩放条下方', () => {
  function expectedTop() { return 10 + 30 + 8; }   // bar.bottom - root.top + 8

  test('节点搜索：贴缩放条下方居中', () => {
    const mm = makeMM();
    mm._openNodeSearch();
    expect(mm._nodeSearchEl.style.top).toBe(expectedTop() + 'px');
  });

  test('Mermaid 导入：贴缩放条下方居中（不再是画布正中）', () => {
    const mm = makeMM();
    mm._openMermaidImport();
    expect(mm._mmImport.hidden).toBe(false);
    expect(mm._mmImport.style.top).toBe(expectedTop() + 'px');
    mm._closeMermaidImport();
  });

  test('分享卡 PNG：贴缩放条下方居中（不再锚选区工具条 / 顶部）', () => {
    const mm = makeMM();
    mm._toolbar = document.createElement('div');
    mm._toolbar.hidden = false;
    mm._toolbar.getBoundingClientRect = () => ({ left: 0, top: 200, width: 100, height: 20, right: 100, bottom: 220 });
    mm._openPngPreview();
    expect(mm._pngPreview.hidden).toBe(false);
    expect(mm._pngPreview.style.top).toBe(expectedTop() + 'px');
    mm._closePngPreview();
  });
});

describe('三块浮层外部点击统一：点缩放条也关闭（与搜索一致）', () => {
  function barOf(mm) { return mm._el.querySelector('.tw-zoom-bar'); }

  test('节点搜索：点缩放条关闭', () => {
    const mm = makeMM();
    mm._openNodeSearch();
    firePointerDown(barOf(mm));
    expect(mm._nodeSearchEl.hidden).toBe(true);
  });

  test('Mermaid 导入：点缩放条关闭', () => {
    const mm = makeMM();
    mm._openMermaidImport();
    firePointerDown(barOf(mm));
    expect(mm._mmImport.hidden).toBe(true);
  });

  test('分享卡 PNG：点缩放条与工具条都关闭', () => {
    const mm = makeMM();
    mm._toolbar = document.createElement('div');
    document.body.appendChild(mm._toolbar);
    mm._openPngPreview();
    firePointerDown(barOf(mm));
    expect(mm._pngPreview.hidden).toBe(true);
    mm._openPngPreview();
    firePointerDown(mm._toolbar);
    expect(mm._pngPreview.hidden).toBe(true);
  });

  test('点浮层自身内部不关闭', () => {
    const mm = makeMM();
    mm._openMermaidImport();
    firePointerDown(mm._mmImport);
    expect(mm._mmImport.hidden).toBe(false);
    mm._closeMermaidImport();
    mm._openPngPreview();
    firePointerDown(mm._pngPreview);
    expect(mm._pngPreview.hidden).toBe(false);
  });
});

describe('按钮点击语义统一：点开即打开（不再 toggle 收起）', () => {
  test('onImport：已开再点仍调用 _openMermaidImport（重开/重置）', () => {
    const mm = makeMM();
    mm._openMermaidImport = jest.fn();
    mm._openPngPreview = jest.fn();
    mm._openNodeSearch = jest.fn();
    let captured = null;
    const prev = global.CanvasZoomUI;
    global.CanvasZoomUI = { mount: (host, adapter) => { captured = adapter; return { el: document.createElement('div'), sync() {} }; } };
    mm._canvas = document.createElement('div');
    mm._view = { x: 0, y: 0, scale: 1 };
    mm._ctrl._renderMindmapPngPreview = jest.fn();
    try {
      MindmapFeature._mountZoomUI.call(mm);
      captured.onImport();
      captured.onImport();
      expect(mm._openMermaidImport).toHaveBeenCalledTimes(2);
      captured.onSharePng();
      captured.onSharePng();
      expect(mm._openPngPreview).toHaveBeenCalledTimes(2);
    } finally {
      if (prev === undefined) delete global.CanvasZoomUI; else global.CanvasZoomUI = prev;
    }
  });

  test('工具条 PNG 键：点击即调用 _openPngPreview（原 toggle 已移除）', () => {
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const mm = makeMM();
    mm._el = layer;
    mm._openPngPreview = jest.fn();
    mm._closePngPreview = jest.fn();
    mm._initToolbar(layer);
    const btn = layer.querySelector('button[data-act="png"]');
    btn.click();
    btn.click();
    expect(mm._openPngPreview).toHaveBeenCalledTimes(2);
    expect(mm._closePngPreview).not.toHaveBeenCalled();
  });
});
