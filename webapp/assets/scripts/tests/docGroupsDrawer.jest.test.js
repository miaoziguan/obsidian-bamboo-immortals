/**
 * @jest-environment jsdom
 */
// 文件组入口从右上角角控件改为「工具栏按钮 + 右侧抽屉」回归锁：
//   1) 抽屉复用素材市场骨架（.bm-market-drawer）并带 .tw-doc-drawer 标记；
//   2) 复用 ModeController 原有列表/切换/新建/重命名/删除逻辑；
//   3) 与素材市场抽屉互斥：打开其一自动收起另一个；
//   4) 两组入口按钮 .active / aria-pressed 同步（颜色激活语义）。
const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils');

global.MindmapFeature = {
  isActive: () => false,
  stats: () => ({ count: 0, depth: 0 }),
  switchGroup: async () => {},
  renameGroup: async () => {},
  deleteGroup: async () => {},
};
loadModule('handlers/features/twConfig.js', []);
const { ModeController } = loadModule('handlers/features/ModeController.js', ['ModeController']);
const { TypewriterStore } = loadModule('services/TypewriterStore.js', ['TypewriterStore']);
const { DocGallery } = loadModule('handlers/features/docGallery.js', ['DocGallery']);
global.DocGallery = DocGallery;
const { TypewriterFeature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], {});
const { MaterialMarket } = loadModule('handlers/features/materialMarket.js', ['MaterialMarket'], {
  LucideUtils: { createIcon: () => '' },
});

const idx = {
  version: 1,
  current: 'g1',
  groups: {
    g1: { id: 'g1', title: '未命名便签', updatedAt: 1 },
    g2: { id: 'g2', title: '近期规划', updatedAt: 2 },
  },
};
global.window = global.window || {};
global.window.storageManager = {
  getSetting: async (k) => (k === 'typewriter:notes-index' ? JSON.parse(JSON.stringify(idx)) : null),
  putSetting: async () => {},
};

function makeCtrl(mode = 'notes') {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const ctrl = Object.create(TypewriterFeature);
  // 注意：TypewriterFeature 的 _mode 是经 Object.defineProperties 定义的存取器（代理到 _state.mode），
  // 必须先挂好 _state 再写 _mode，否则读 _mode 恒为 undefined。
  ctrl._state = { mode };
  ctrl._el = el;
  ctrl._docPanel = null;
  ctrl._docGroupTitle = null;
  ctrl._zoomUI = null;
  ctrl._materialMarket = null;
  ctrl._getDocKind = () => ModeController.getDocKind({ state: {}, ctrl });
  ctrl._ensureDocPanel = () => ModeController.ensureDocPanel({ state: {}, ctrl });
  ctrl._renderDocPanel = () => ModeController.renderDocPanel({ state: {}, ctrl });
  ctrl._showDocPanel = () => ModeController.showDocPanel({ state: {}, ctrl });
  ctrl._hideDocPanel = () => ModeController.hideDocPanel({ state: {}, ctrl });
  ctrl._refreshDocBtnLabel = () => ModeController.refreshDocBtnLabel({ state: {}, ctrl });
  ctrl._switchDocGroup = jest.fn();
  ctrl._createDocGroup = jest.fn();
  ctrl._deleteDocGroup = jest.fn();
  ctrl._beginRenameDoc = jest.fn();
  ctrl._scheduleCull = jest.fn();
  ctrl._scheduleRenderLinks = jest.fn();
  return ctrl;
}

const isOpen = (ctrl) => !!(ctrl._docPanel && ctrl._docPanel.classList.contains('is-open'));

afterEach(() => { document.body.innerHTML = ''; });

describe('文件组抽屉复用素材市场骨架', () => {
  test('drawer 带 bm-market-drawer + tw-doc-drawer，含 head / body 列表 / foot 新建', async () => {
    const ctrl = makeCtrl('notes');
    await ctrl._showDocPanel();
    const panel = ctrl._docPanel;
    expect(panel.classList.contains('bm-market-drawer')).toBe(true);
    expect(panel.classList.contains('tw-doc-drawer')).toBe(true);
    expect(panel.classList.contains('is-open')).toBe(true);
    expect(panel.querySelector('.bm-market-head .tw-doc-title').textContent).toBe('便签组');
    expect(panel.querySelectorAll('.bm-market-body .tw-doc-row')).toHaveLength(2);
    expect(panel.querySelector('.tw-doc-row.is-on .tw-doc-name').textContent).toBe('未命名便签');
    expect(panel.querySelector('.tw-doc-foot .tw-doc-add').textContent).toBe('＋ 新建便签组');
    expect(panel.querySelector('.bm-market-close.tw-doc-close')).not.toBeNull();
  });

  test('行点击切换组、新建与关闭按钮都可用；渲染保留列表滚动位置', async () => {
    const ctrl = makeCtrl('notes');
    await ctrl._showDocPanel();
    const panel = ctrl._docPanel;
    panel.querySelector('.tw-doc-row[data-id="g2"] .tw-doc-name')
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(ctrl._switchDocGroup).toHaveBeenCalledWith('notes', 'g2');

    panel.querySelector('.tw-doc-add').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(ctrl._createDocGroup).toHaveBeenCalledWith('notes');

    const body = panel.querySelector('.tw-doc-list');
    body.scrollTop = 42;
    await ctrl._renderDocPanel();
    expect(panel.querySelector('.tw-doc-list').scrollTop).toBe(42);

    panel.querySelector('.tw-doc-close').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(isOpen(ctrl)).toBe(false);
  });

  test('CSS：抽屉样式沿用 .bm-market-drawer.is-open，角控件与浮层样式已清除', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');
    expect(css).toMatch(/\.bm-market-drawer\.is-open\s*\{/);
    expect(css).not.toMatch(/\.tw-doc-panel\s*\{/);
    expect(css).not.toMatch(/\.tw-doc-corner\s*\{/);
    expect(css).toMatch(/\.tw-doc-foot\s*\{[^}]*flex:\s*0 0 auto/);
  });
});

describe('文件组入口与素材市场抽屉互斥', () => {
  test('_toggleDocDrawer 默认双向开合画布画廊，并同步工具栏按钮 active / aria-pressed', async () => {
    const ctrl = makeCtrl('notes');
    const btn = document.createElement('button');
    btn.className = 'tw-zoom-btn tw-zoom-docgroups';
    btn.setAttribute('aria-pressed', 'false');
    ctrl._el.appendChild(btn);

    ctrl._toggleDocDrawer();
    await new Promise((r) => setTimeout(r, 0));
    expect(ctrl._docGalleryEl.classList.contains('is-open')).toBe(true);
    expect(btn.classList.contains('active')).toBe(true);
    expect(btn.getAttribute('aria-pressed')).toBe('true');

    ctrl._toggleDocDrawer();
    expect(ctrl._docGalleryEl.classList.contains('is-open')).toBe(false);
    expect(btn.classList.contains('active')).toBe(false);
    expect(btn.getAttribute('aria-pressed')).toBe('false');
  });

  test('打开文件组抽屉会收起已打开的素材市场抽屉', async () => {
    const ctrl = makeCtrl('notes');
    const close = jest.fn();
    ctrl._materialMarket = { close };
    await ctrl._showDocPanel();
    expect(close).toHaveBeenCalledTimes(1);
  });

  test('打开素材市场抽屉会收起文件组抽屉（互斥单抽屉）', async () => {
    const ctrl = makeCtrl('notes');
    await ctrl._showDocPanel();
    expect(isOpen(ctrl)).toBe(true);

    const mm = Object.create(MaterialMarket);
    mm._ctrl = ctrl;
    mm._wrap = document.createElement('div');
    const mktBtn = document.createElement('button');
    mktBtn.className = 'tw-zoom-btn tw-zoom-market';
    mm._wrap.appendChild(mktBtn);
    mm._drawer = document.createElement('div');
    mm._drawer.className = 'bm-market-drawer';
    mm._marketView = 'drawer';
    mm._shelf = null;
    mm._loadMarket = jest.fn();
    document.body.appendChild(mm._wrap);
    document.body.appendChild(mm._drawer);

    mm.toggle();
    expect(mm._drawer.classList.contains('is-open')).toBe(true);
    expect(isOpen(ctrl)).toBe(false);
    expect(mktBtn.classList.contains('active')).toBe(true);
  });
});

describe('列表抽屉向画廊看齐：相对时间 / 拖拽排序 / 恢复默认排序', () => {
  test('行内显示相对时间，且与画廊同一个 relativeTime', async () => {
    const ctrl = makeCtrl('notes');
    await ctrl._showDocPanel();
    const panel = ctrl._docPanel;
    const times = Array.from(panel.querySelectorAll('.tw-doc-row .tw-doc-row-time')).map((t) => t.textContent);
    expect(times).toHaveLength(2);
    // idx 的 updatedAt 是 1 / 2（1970 年），relativeTime 回退为 ISO 日期
    expect(times[0]).toBe(DocGallery.relativeTime(1));
    expect(times[1]).toBe(DocGallery.relativeTime(2));
  });

  test('有自定义排序时头部出现「恢复默认排序」按钮，点击调用 _resetDocGroupOrder', async () => {
    const ctrl = makeCtrl('notes');
    ctrl._docGroupOrder = { notes: ['g2', 'g1'] };
    ctrl._resetDocGroupOrder = jest.fn();
    await ctrl._showDocPanel();
    const btn = ctrl._docPanel.querySelector('.tw-doc-order-reset');
    expect(btn).not.toBeNull();
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(ctrl._resetDocGroupOrder).toHaveBeenCalledWith('notes');

    // 无自定义排序时不显示
    const ctrl2 = makeCtrl('notes');
    ctrl2._docGroupOrder = {};
    await ctrl2._showDocPanel();
    expect(ctrl2._docPanel.querySelector('.tw-doc-order-reset')).toBeNull();
  });

  test('列表行同步自选色指示点（高/中/低），无自选色不显示', async () => {
    const ctrl = makeCtrl('notes');
    ctrl._docGroupColors = { notes: { g1: 'high' } };
    await ctrl._showDocPanel();
    const dot = ctrl._docPanel.querySelector('.tw-doc-row[data-id="g1"] .tw-doc-row-dot');
    expect(dot).not.toBeNull();
    expect(dot.classList.contains('is-high')).toBe(true);
    expect(ctrl._docPanel.querySelector('.tw-doc-row[data-id="g2"] .tw-doc-row-dot')).toBeNull();
  });

  test('行拖拽排序：拖 g1 到 g2 上 → 回调 new order；拖拽期非按钮元素才可拖', async () => {
    const ctrl = makeCtrl('notes');
    ctrl._reorderDocGroups = jest.fn();
    await ctrl._showDocPanel();
    const rows = ctrl._docPanel.querySelectorAll('.tw-doc-row');
    const mk = (type) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      ev.dataTransfer = { data: {}, setData(k, v) { this.data[k] = v; }, getData(k) { return this.data[k] || ''; }, dropEffect: '', effectAllowed: '' };
      return ev;
    };
    rows[0].dispatchEvent(mk('dragstart'));
    rows[1].dispatchEvent(mk('dragover'));
    rows[1].dispatchEvent(mk('drop'));
    // 列表按 updatedAt 倒序 → 行序为 [g2, g1]；拖第 1 行(g2)到第 2 行(g1) → [g1, g2]
    expect(ctrl._reorderDocGroups).toHaveBeenCalledWith('notes', ['g1', 'g2']);
  });
});
