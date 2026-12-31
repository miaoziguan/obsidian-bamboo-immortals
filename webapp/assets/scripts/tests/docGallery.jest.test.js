/**
 * @jest-environment jsdom
 */
// 【画布级文件组画廊】回归锁：响应式 5 列网格 + 矢量缩略图 + 画布层隐藏/恢复 +
// 画廊 ↔ 列表视图切换 + 偏好持久化 + 与素材市场抽屉互斥 + SVG 不插用户文本。
const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils');

loadModule('handlers/features/twConfig.js', []);
const { DocGallery } = loadModule('handlers/features/docGallery.js', ['DocGallery']);
global.DocGallery = DocGallery;
const { ModeController } = loadModule('handlers/features/ModeController.js', ['ModeController']);
const { TypewriterFeature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], {});

const NOW = Date.parse('2026-12-28T12:00:00Z');
const DAY = 86400000;
const idx = {
  version: 1,
  current: 'g1',
  groups: {
    g1: { id: 'g1', title: '便签甲', updatedAt: NOW - 14 * DAY },
    g2: { id: 'g2', title: '便签乙', updatedAt: NOW - 35 * DAY },
  },
};
const puts = [];
global.window = global.window || {};
global.window.storageManager = {
  getSetting: async (k) => {
    if (k === 'typewriter:notes-index') return JSON.parse(JSON.stringify(idx));
    if (k === 'typewriter:docGroupView') return 'gallery';
    return null;
  },
  putSetting: async (k, v) => { puts.push([k, v]); },
};

function makeCtrl(mode = 'notes') {
  document.body.innerHTML = '';
  const el = document.createElement('div');
  document.body.appendChild(el);
  const canvas = document.createElement('div');
  canvas.className = 'tw-canvas';
  el.appendChild(canvas);
  const beeper = document.createElement('div');
  beeper.className = 'tw-beeper';
  el.appendChild(beeper);
  const ctrl = Object.create(TypewriterFeature);
  ctrl._state = { mode };
  ctrl._el = el;
  ctrl._canvas = canvas;
  ctrl._docPanel = null;
  ctrl._docGalleryEl = null;
  ctrl._docGalleryView = 'gallery';
  ctrl._canvasLayersHidden = [];
  ctrl._docGroupOrder = {};
  ctrl._docGroupColors = {};
  ctrl._docGalleryScroll = {};
  ctrl._zoomUI = null;
  ctrl._materialMarket = null;
  ctrl._linkLayer = { render: jest.fn() };
  ctrl._scheduleCull = jest.fn();
  ctrl._switchDocGroup = jest.fn();
  ctrl._createDocGroup = jest.fn();
  ctrl._deleteDocGroup = jest.fn();
  ctrl._beginRenameDoc = jest.fn();
  ctrl._syncDocGroupButton = jest.fn();
  ctrl._getDocKind = () => ModeController.getDocKind({ state: {}, ctrl });
  ctrl._ensureDocPanel = () => ModeController.ensureDocPanel({ state: {}, ctrl });
  ctrl._renderDocPanel = () => ModeController.renderDocPanel({ state: {}, ctrl });
  ctrl._showDocPanel = () => ModeController.showDocPanel({ state: {}, ctrl });
  ctrl._hideDocPanel = () => ModeController.hideDocPanel({ state: {}, ctrl });
  return ctrl;
}

describe('矢量缩略图与相对时间', () => {
  test('底色按 id 稳定；相对时间覆盖刚刚/天前/上个月', () => {
    expect(DocGallery.paletteFor('g1')).toEqual(DocGallery.paletteFor('g1'));
    expect(DocGallery.relativeTime(NOW - 1000, NOW)).toBe('刚刚');
    expect(DocGallery.relativeTime(NOW - 14 * DAY, NOW)).toBe('14 天前');
    expect(DocGallery.relativeTime(NOW - 35 * DAY, NOW)).toBe('上个月');
    expect(DocGallery.relativeTime(0, NOW)).toBe('');
  });

  test('缩略图含背景/卡片/连线/占位条，且不插入用户文本（XSS 守卫）', () => {
    const doc = {
      notes: [
        { id: 'a', x: 0, y: 0, text: '<script>alert(1)</script>', paperW: 1 },
        { id: 'b', x: 500, y: 300, text: '正常内容' },
      ],
      links: [{ from: 'a', to: 'b' }],
    };
    const svg = DocGallery.thumbSvg('notes', doc, DocGallery.paletteFor('g1'));
    const html = svg.outerHTML;
    expect(html).toContain('<svg');
    expect(html).toContain('<line');
    expect(html).toContain('<rect');
    expect(html).not.toContain('script');
    expect(html).not.toContain('正常内容');
    expect(svg.querySelector('text')).toBeNull();
    expect(svg.getAttribute('viewBox')).toBe('0 0 160 110');
  });

  test('导图档缩略图按节点与连线渲染占位条', () => {
    const svg = DocGallery.thumbSvg('mindmap', {
      nodes: [{ id: 'n1', x: 0, y: 0, text: '根节点' }, { id: 'n2', x: 300, y: 100, text: '子节点' }],
      links: [{ from: 'n1', to: 'n2' }],
    });
    expect(svg.querySelectorAll('rect').length).toBeGreaterThan(2);
    expect(svg.querySelectorAll('line')).toHaveLength(1);
    expect(svg.querySelector('text')).toBeNull();
  });
});

describe('画廊 DOM 与画布级开合', () => {
  test('网格渲染 N+1 格（含末尾「新项目」），当前组高亮，回调齐全', () => {
    const cbs = {
      onSwitchGroup: jest.fn(), onCreate: jest.fn(), onRename: jest.fn(),
      onDelete: jest.fn(), onView: jest.fn(), onClose: jest.fn(),
    };
    const built = DocGallery.buildGallery({
      groups: [{ id: 'g1', title: '甲', updatedAt: NOW - 14 * DAY }, { id: 'g2', title: '乙', updatedAt: NOW - 35 * DAY }],
      curId: 'g1', kind: 'notes', headText: '便签组', fallback: '未命名便签', view: 'gallery',
      docs: new Map([['g1', { notes: [{ id: 'a', x: 0, y: 0, text: '甲' }], links: [] }]]),
      ...cbs,
    });
    const cards = built.el.querySelectorAll('.tw-doc-card');
    expect(cards).toHaveLength(2);
    expect(built.el.querySelector('.tw-doc-card.is-on').dataset.id).toBe('g1');
    expect(built.el.querySelector('.tw-doc-card[data-id="g2"] .tw-doc-card-time').textContent).toBe('上个月');
    expect(built.el.querySelector('.tw-doc-card-new').textContent).toContain('新项目');
    cards[1].querySelector('.tw-doc-card-name').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(cbs.onSwitchGroup).toHaveBeenCalledWith('notes', 'g2');
    // 视图按钮图标是描边 SVG（网格 / 列表），不再是 ▦ / ☰ 字符
    const galBtn = built.el.querySelector('.tw-doc-view-btn[data-view="gallery"]');
    const lstBtn = built.el.querySelector('.tw-doc-view-btn[data-view="list"]');
    expect(galBtn.querySelector('svg')).not.toBeNull();
    expect(lstBtn.querySelector('svg')).not.toBeNull();
    expect(galBtn.textContent).toBe('');
    expect(lstBtn.textContent).toBe('');
    // 关闭钮也走同一族描边 SVG，不再是「×」字符
    const closeBtn = built.el.querySelector('.tw-doc-close');
    expect(closeBtn.querySelector('svg')).not.toBeNull();
    expect(closeBtn.querySelector('svg').getAttribute('viewBox')).toBe('0 0 24 24');
    expect((closeBtn.textContent || '').trim()).toBe('');
    lstBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(cbs.onView).toHaveBeenCalledWith('list');
    built.el.querySelector('.tw-doc-close').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(cbs.onClose).toHaveBeenCalledTimes(1);
    built.el.querySelector('.tw-doc-card-new').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(cbs.onCreate).toHaveBeenCalledWith('notes');
  });

  test('CSS：画廊定位压过网格底纹、透明底铺满、卡片实底、固定 5 列不可横移，且 .tw-beeper[hidden] 可真正隐藏', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');
    const pagerCss = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'scroll-pager.css'), 'utf8');
    expect(css).toMatch(/\.tw-doc-gallery\.is-open\s*\{\s*display:\s*flex/);
    expect(css).toMatch(/\.tw-doc-gallery\s*\{[^}]*position:\s*absolute/);
    expect(css).toMatch(/\.tw-doc-gallery\s*\{[^}]*background:\s*transparent/);
    // 卡片实底：与画布底纹隔离，预览内容不被背景网格干扰
    expect(css).toMatch(/\.tw-doc-card\s*\{[^}]*background:\s*var\(--surface-solid\)/);
    expect(css).toMatch(/\.tw-doc-thumb\s*\{[^}]*background:\s*var\(--bm-gd-bg,\s*var\(--surface-solid\)\)/);
    // 预览底色 6 档由主题色相 --accent-hue 派生（JS 不存色值，只存档位号），暗色有独立阶梯
    expect(css).toMatch(/\.tw-doc-thumb\[data-tier="1"\],\s*\.tw-doc-thumb-svg\[data-tier="1"\]\s*\{[^}]*--bm-gd-h:\s*calc\(var\(--accent-hue\) - 30\)/);
    expect(css).toMatch(/\.tw-doc-thumb\[data-tier\],\s*\.tw-doc-thumb-svg\[data-tier\]\s*\{[^}]*--bm-gd-hue:\s*var\(--bm-gd-user-h,\s*var\(--bm-gd-h,\s*var\(--accent-hue\)\)\)/);
    // 亮色降饱和（莫兰迪式克制）：34% / 38% / 22% / 30%，不得再回到 62% / 66% 的艳色
    expect(css).toMatch(/--bm-gd-bg:\s*hsl\(var\(--bm-gd-hue\),\s*34%/);
    expect(css).toMatch(/--bm-gd-card:\s*hsl\(var\(--bm-gd-hue\),\s*38%/);
    expect(css).toMatch(/--bm-gd-ink:\s*hsl\(var\(--bm-gd-hue\),\s*22%/);
    expect(css).toMatch(/--bm-gd-line:\s*hsl\(var\(--bm-gd-hue\),\s*30%/);
    expect(css).not.toMatch(/--bm-gd-bg:\s*hsl\([^)]*\b6[26]%/);
    expect(css).toMatch(/:host\(\.dark\) \.tw-doc-thumb\[data-tier\],\s*:host\(\.dark\) \.tw-doc-thumb-svg\[data-tier\]\s*\{/);
    expect(css).toMatch(/:host\(\.dark\) \.tw-doc-thumb\[data-tier\][^}]*--bm-gd-bg:\s*hsl\(var\(--bm-gd-hue\)/);
    // 用户自选色高/中/低：只覆写色相（朱砂红 / 鎏金 / 竹青主题色），沿用同一套克制饱和
    expect(css).toMatch(/\.tw-doc-card\[data-doc-color="high"\]\s*\{\s*--bm-gd-user-h:\s*6;/);
    expect(css).toMatch(/\.tw-doc-card\[data-doc-color="medium"\]\s*\{\s*--bm-gd-user-h:\s*46;/);
    expect(css).toMatch(/\.tw-doc-card\[data-doc-color="low"\]\s*\{\s*--bm-gd-user-h:\s*var\(--accent-hue\);/);
    // 三色快捷常驻色点：复用目标优先级三色 token，且不靠 hover 才显形
    expect(css).toMatch(/\.tw-doc-color-btn\.is-high\s*\{\s*--bm-dc:\s*var\(--cinnabar\)/);
    expect(css).toMatch(/\.tw-doc-color-btn\.is-medium\s*\{\s*--bm-dc:\s*var\(--gold\)/);
    expect(css).toMatch(/\.tw-doc-color-btn\.is-low\s*\{\s*--bm-dc:\s*var\(--bm-primary\)/);
    expect(css).toMatch(/\.tw-doc-colors\s*\{[^}]*position:\s*absolute/);
    const gallerySrc = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'docGallery.js'), 'utf8');
    // JS 里不得再出现硬编码预览色（#cfe3fa 等旧 PALETTE）
    expect(gallerySrc).not.toMatch(/#cfe3fa|#d3efee|#fbd2de/);
    expect(gallerySrc).toMatch(/thumb\.dataset\.tier = String\(tier\)/);
    // 固定 5 列、禁横向滚动（不随宽度增减列、不可横向移动）
    expect(css).toMatch(/\.tw-doc-gallery-grid\s*\{[^}]*grid-template-columns:\s*repeat\(5,\s*minmax\(0,\s*1fr\)\)/);
    expect(css).toMatch(/\.tw-doc-gallery-body\s*\{[^}]*overflow-x:\s*hidden/);
    // .tw-beeper 自带 display:flex 会盖过 UA [hidden]，必须显式声明 display:none
    expect(pagerCss).toMatch(/\.tw-beeper\[hidden\]\s*\{\s*display:\s*none/);
  });

  test('画廊点卡片 / 新项目会先收起画廊回到画布，再切组或新建', async () => {
    const ctrl = makeCtrl('notes');
    await ctrl._showDocGallery();
    expect(ctrl._canvas.hidden).toBe(true);

    // 点「便签乙」卡片 → 回画布并切到 g2
    const card = ctrl._docGalleryEl.querySelector('.tw-doc-card[data-id="g2"]');
    card.querySelector('.tw-doc-card-name').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(ctrl._docGalleryEl.classList.contains('is-open')).toBe(false);
    expect(ctrl._canvas.hidden).toBe(false);
    expect(ctrl._switchDocGroup).toHaveBeenCalledWith('notes', 'g2');

    // 再开画廊点「＋ 新项目」→ 回画布并新建组
    await ctrl._showDocGallery();
    ctrl._docGalleryEl.querySelector('.tw-doc-card-new').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(ctrl._docGalleryEl.classList.contains('is-open')).toBe(false);
    expect(ctrl._canvas.hidden).toBe(false);
    expect(ctrl._createDocGroup).toHaveBeenCalledWith('notes');
  });

  test('打开画廊只暂隐画布层、机身在下方保持可见（不摘出去），关闭对称恢复并补剔除与连线重绘', async () => {
    const ctrl = makeCtrl('notes');
    const beeper = ctrl._el.querySelector('.tw-beeper');
    await ctrl._showDocGallery();
    expect(ctrl._docGalleryEl.classList.contains('is-open')).toBe(true);
    expect(ctrl._canvas.hidden).toBe(true);
    // 机身不再被摘出去：画廊绝对定位铺满整个层根，机身浮在其上保持可见
    expect(beeper.hidden).toBe(false);
    // 铺满：绝对定位 inset:0（不是 flex:1 只占机身上方一截）
    const notesCss = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');
    expect(notesCss).toMatch(/\.tw-doc-gallery\s*\{[^}]*position:\s*absolute[^}]*inset:\s*0/);
    expect(notesCss).toMatch(/\.tw-doc-gallery \.tw-doc-gallery-body\s*\{[^}]*padding-bottom:\s*calc\(var\(--space-12\) \+ var\(--tw-gallery-beeper-h/);
    expect(ctrl._canvasLayersHidden).toEqual([ctrl._canvas]);
    expect(ctrl._docGalleryEl.querySelectorAll('.tw-doc-card')).toHaveLength(2);
    expect(ctrl._docGalleryEl.querySelectorAll('.tw-doc-thumb-svg')).toHaveLength(2);
    expect(puts).toContainEqual(['typewriter:docGroupView', 'gallery']);
    ctrl._hideDocGallery();
    expect(ctrl._canvas.hidden).toBe(false);
    expect(beeper.hidden).toBe(false);
    expect(ctrl._canvasLayersHidden).toEqual([]);
    expect(ctrl._scheduleCull).toHaveBeenCalled();
    expect(ctrl._linkLayer.render).toHaveBeenCalled();
  });

  test('思维子弹档打开画廊：不 hidden .tw-mm（否则本档缩放工具栏一并消失），用 class 只隐画布内容', async () => {
    const ctrl = makeCtrl('mindmap');
    const mm = document.createElement('div');
    mm.className = 'tw-mm';
    const bar = document.createElement('div');
    bar.className = 'tw-zoom-bar';
    mm.appendChild(bar);
    ctrl._el.insertBefore(mm, ctrl._el.querySelector('.tw-beeper'));
    ctrl._canvas.hidden = true;                     // 思维子弹档：便签画布本就隐藏
    const prev = global.TypewriterStore;
    global.TypewriterStore = {
      listMindmapGroups: async () => [],
      getCurrentMindmapGroup: async () => null,
      loadMindmapGroupDoc: async () => null,
    };
    try {
      await ctrl._showDocGallery();
      expect(ctrl._docGalleryEl.classList.contains('is-open')).toBe(true);
      // 导图层不整层 hidden：工具栏挂在其内部，hidden 会连工具栏一起消失
      expect(mm.hidden).toBe(false);
      expect(mm.classList.contains('tw-mm-gallery-open')).toBe(true);
      expect(mm.querySelector('.tw-zoom-bar')).toBe(bar);
      ctrl._hideDocGallery();
      expect(mm.hidden).toBe(false);
      expect(mm.classList.contains('tw-mm-gallery-open')).toBe(false);
    } finally {
      global.TypewriterStore = prev;
    }
  });

  test('画廊打开期互不干扰：层根挂 tw-gallery-open（机壳不吃点击）、导图层挂 tw-mm-gallery-open；关闭对称撤掉', async () => {
    const ctrl = makeCtrl('mindmap');
    const mm = document.createElement('div');
    mm.className = 'tw-mm';
    ctrl._el.insertBefore(mm, ctrl._el.querySelector('.tw-beeper'));
    const prev = global.TypewriterStore;
    global.TypewriterStore = {
      listMindmapGroups: async () => [],
      getCurrentMindmapGroup: async () => null,
      loadMindmapGroupDoc: async () => null,
    };
    try {
      await ctrl._showDocGallery();
      expect(ctrl._el.classList.contains('tw-gallery-open')).toBe(true);
      expect(mm.classList.contains('tw-mm-gallery-open')).toBe(true);
      ctrl._hideDocGallery();
      expect(ctrl._el.classList.contains('tw-gallery-open')).toBe(false);
      expect(mm.classList.contains('tw-mm-gallery-open')).toBe(false);
    } finally { global.TypewriterStore = prev; }
  });

  test('画廊开着时切档再关闭：画布可见性按当前档位恢复（导图档不露出便签画布）', async () => {
    const ctrl = makeCtrl('notes');
    await ctrl._showDocGallery();
    expect(ctrl._canvas.hidden).toBe(true);
    // 模拟切到思维子弹档（setMode 会把画布置 hidden）
    ctrl._state.mode = 'mindmap';
    ctrl._canvas.hidden = true;
    ctrl._hideDocGallery();
    expect(ctrl._canvas.hidden).toBe(true);       // 导图档下画布必须保持隐藏
  });

  test('画廊开着时切档（setMode）画布必须保持隐藏，否则透明画廊底下透出画布内容', () => {
    const mcSrc = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'ModeController.js'), 'utf8');
    expect(mcSrc).toMatch(/ctrl\._canvas\.hidden = ctrl\._mode === 'mindmap'\s*\n?\s*\|\| !!\(ctrl\._docGalleryEl && ctrl\._docGalleryEl\.classList\.contains\('is-open'\)\)/);
    // 机壳照常可点（不再有「画廊期机壳 pointer-events:none」限制）
    const pagerCss = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'scroll-pager.css'), 'utf8');
    expect(pagerCss).not.toMatch(/\.tw-gallery-open \.tw-beeper \.tw-case\s*\{\s*pointer-events:\s*none/);
  });

  test('画廊 ↔ 列表视图切换：切到列表收画廊开抽屉，切回画廊反之，偏好持久化', async () => {
    const ctrl = makeCtrl('notes');
    await ctrl._showDocGallery();
    ctrl._setDocGroupView('list');
    await new Promise((r) => setTimeout(r, 0));
    expect(ctrl._docGalleryEl.classList.contains('is-open')).toBe(false);
    expect(ctrl._docPanel.classList.contains('is-open')).toBe(true);
    expect(ctrl._canvas.hidden).toBe(false);
    expect(puts).toContainEqual(['typewriter:docGroupView', 'list']);

    // 从列表头部的 ▦ 按钮切回画廊（偏好记住 list 后也必须有入口）
    const galleryBtn = ctrl._docPanel.querySelector('.tw-doc-view-btn[data-view="gallery"]');
    expect(galleryBtn).not.toBeNull();
    expect(ctrl._docPanel.querySelector('.tw-doc-view-btn[data-view="list"]').classList.contains('is-on')).toBe(true);
    galleryBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(ctrl._docPanel.classList.contains('is-open')).toBe(false);
    expect(ctrl._docGalleryEl.classList.contains('is-open')).toBe(true);
    expect(ctrl._canvas.hidden).toBe(true);
  });

  test('与素材市场抽屉互斥：打开画廊先收起市场抽屉', async () => {
    const ctrl = makeCtrl('notes');
    const close = jest.fn();
    ctrl._materialMarket = { close };
    await ctrl._showDocGallery();
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('文件组：自定义排序 / 恢复默认 / 滚动记忆', () => {
  test('画廊拖拽排序：拖到另一张卡上回调给出新顺序；有自定义顺序才出现恢复默认', () => {
    const onReorder = jest.fn();
    const onResetOrder = jest.fn();
    const groups = [
      { id: 'g1', title: '甲', updatedAt: NOW - DAY },
      { id: 'g2', title: '乙', updatedAt: NOW - 2 * DAY },
      { id: 'g3', title: '丙', updatedAt: NOW - 3 * DAY },
    ];
    const built = DocGallery.buildGallery({
      groups, curId: 'g1', kind: 'notes', headText: '便签组', fallback: '', view: 'gallery',
      docs: new Map(), hasCustomOrder: true, onReorder, onResetOrder,
    });
    const cards = built.el.querySelectorAll('.tw-doc-card');
    expect(built.el.querySelector('.tw-doc-order-reset')).not.toBeNull();
    built.el.querySelector('.tw-doc-order-reset').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onResetOrder).toHaveBeenCalledWith('notes');

    // 拖 g1 到 g3 上 → 落在 g3 之后：[g2, g3, g1]
    const drag = (type, target) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      if (type !== 'dragleave') ev.dataTransfer = { setData: () => {}, dropEffect: '', effectAllowed: '' };
      target.dispatchEvent(ev);
    };
    drag('dragstart', cards[0]);
    drag('dragover', cards[2]);
    drag('drop', cards[2]);
    expect(onReorder).toHaveBeenCalledWith('notes', ['g2', 'g3', 'g1']);

    // 无自定义顺序时不显示恢复默认
    const plain = DocGallery.buildGallery({
      groups, curId: 'g1', kind: 'notes', headText: '便签组', fallback: '', view: 'gallery',
      docs: new Map(), hasCustomOrder: false, onReorder, onResetOrder,
    });
    expect(plain.el.querySelector('.tw-doc-order-reset')).toBeNull();
  });

  test('自定义顺序排序：按持久化顺序排、未知组接末尾；拖拽落库；恢复默认清空', async () => {
    const ctrl = makeCtrl('notes');
    ctrl._renderDocGallery = jest.fn();
    ctrl._renderDocPanel = jest.fn();
    ctrl._docGroupOrder = { notes: ['g2', 'g1'] };
    const sorted = ctrl._sortDocGroups('notes', [{ id: 'g1' }, { id: 'g2' }, { id: 'g3' }]);
    expect(sorted.map((g) => g.id)).toEqual(['g2', 'g1', 'g3']);
    expect(ctrl._hasDocGroupOrder('notes')).toBe(true);
    expect(ctrl._hasDocGroupOrder('write')).toBe(false);

    await ctrl._reorderDocGroups('notes', ['g3', 'g1', 'g2']);
    expect(puts).toContainEqual(['typewriter:docGroupOrder', { notes: ['g3', 'g1', 'g2'] }]);
    expect(ctrl._docGroupOrder.notes).toEqual(['g3', 'g1', 'g2']);

    await ctrl._resetDocGroupOrder('notes');
    expect(ctrl._hasDocGroupOrder('notes')).toBe(false);
    expect(puts[puts.length - 1]).toEqual(['typewriter:docGroupOrder', {}]);
  });

  test('画廊滚动记忆：打开画廊恢复上次滚动位置；滚动防抖落盘；关闭时立即落盘', async () => {
    jest.useFakeTimers();
    try {
      const ctrl = makeCtrl('notes');
      ctrl._docGalleryScroll = { notes: 240 };
      await ctrl._showDocGallery();
      const body = ctrl._docGalleryEl.querySelector('.tw-doc-gallery-body');
      expect(body.scrollTop).toBe(240);

      body.scrollTop = 320;
      body.dispatchEvent(new Event('scroll'));
      jest.advanceTimersByTime(320);
      expect(puts).toContainEqual(['typewriter:docGalleryScroll', { notes: 320 }]);

      body.scrollTop = 400;
      ctrl._hideDocGallery();
      expect(puts[puts.length - 1]).toEqual(['typewriter:docGalleryScroll', { notes: 400 }]);
    } finally { jest.useRealTimers(); }
  });
});

describe('画廊排序不受素材市场拖放兜底干扰', () => {
  test('素材市场 isDropZone 排除画廊（否则 dropEffect=copy 与 effectAllowed=move 冲突导致 drop 不触发）', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'materialMarket.js'), 'utf8');
    expect(src).toMatch(/t\.closest\('\.tw-doc-gallery'\)\)\s*return false/);
  });
});

describe('用户自选卡片色：高 / 中 / 低三色常驻色点', () => {
  test('卡片常驻三枚色点，当前色选中；点击回调 high/medium/low，再点当前色传空串取消；不触发切组', () => {
    const onSetColor = jest.fn();
    const onSwitchGroup = jest.fn();
    const built = DocGallery.buildGallery({
      groups: [{ id: 'g1', title: '甲', updatedAt: NOW }],
      curId: 'g1', kind: 'notes', headText: '便签组', fallback: '', view: 'gallery',
      docs: new Map(), colors: { g1: 'high' }, onSetColor, onSwitchGroup,
    });
    const card = built.el.querySelector('.tw-doc-card');
    expect(card.dataset.docColor).toBe('high');
    const dots = card.querySelectorAll('.tw-doc-color-btn');
    expect(dots).toHaveLength(3);
    expect(Array.from(dots).map((d) => d.dataset.color)).toEqual(['high', 'medium', 'low']);
    expect(card.querySelector('.tw-doc-color-btn.is-on').dataset.color).toBe('high');
    expect(dots[0].getAttribute('aria-pressed')).toBe('true');

    dots[1].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onSetColor).toHaveBeenCalledWith('notes', 'g1', 'medium');
    dots[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onSetColor).toHaveBeenLastCalledWith('notes', 'g1', '');
    expect(onSwitchGroup).not.toHaveBeenCalled();

    // 无自选色：卡片不带 data-doc-color，三枚色点仍常驻且均未选中
    const plain = DocGallery.buildGallery({
      groups: [{ id: 'g2', title: '乙', updatedAt: NOW }],
      curId: '', kind: 'notes', headText: '便签组', fallback: '', view: 'gallery',
      docs: new Map(), onSetColor,
    });
    const pcard = plain.el.querySelector('.tw-doc-card');
    expect(pcard.dataset.docColor).toBeUndefined();
    expect(pcard.querySelectorAll('.tw-doc-color-btn')).toHaveLength(3);
    expect(pcard.querySelector('.tw-doc-color-btn.is-on')).toBeNull();
  });

  test('自选色落库与刷新：写入 typewriter:docGroupColors，取消即清掉空档，画廊打开时重渲', async () => {
    const ctrl = makeCtrl('notes');
    await ctrl._showDocGallery();
    ctrl._renderDocGallery = jest.fn();
    ctrl._renderDocPanel = jest.fn();

    await ctrl._setDocGroupColor('notes', 'g1', 'high');
    expect(ctrl._docGroupColors).toEqual({ notes: { g1: 'high' } });
    expect(puts).toContainEqual(['typewriter:docGroupColors', { notes: { g1: 'high' } }]);
    expect(ctrl._renderDocGallery).toHaveBeenCalledTimes(1);
    expect(ctrl._renderDocPanel).not.toHaveBeenCalled();

    // 取消（空串或非法值）→ 删除该组记录，空 kind 一并清除
    await ctrl._setDocGroupColor('notes', 'g1', '');
    expect(ctrl._docGroupColors).toEqual({});
    expect(puts[puts.length - 1]).toEqual(['typewriter:docGroupColors', {}]);
    ctrl._hideDocGallery();
  });

  test('持久化读取：mount 前加载 typewriter:docGroupColors；画廊卡片带出已存色', async () => {
    const prev = global.window.storageManager.getSetting;
    global.window.storageManager.getSetting = async (k) => {
      if (k === 'typewriter:notes-index') return JSON.parse(JSON.stringify(idx));
      if (k === 'typewriter:docGroupColors') return { notes: { g1: 'low' } };
      return null;
    };
    try {
      const ctrl = makeCtrl('notes');
      await ctrl._loadDocGroupState();
      expect(ctrl._docGroupColors).toEqual({ notes: { g1: 'low' } });
      await ctrl._showDocGallery();
      expect(ctrl._docGalleryEl.querySelector('.tw-doc-card[data-id="g1"]').dataset.docColor).toBe('low');
      expect(ctrl._docGalleryEl.querySelector('.tw-doc-card[data-id="g2"]').dataset.docColor).toBeUndefined();
    } finally {
      global.window.storageManager.getSetting = prev;
    }
  });
});

describe('文件组入口激活态：单一真源 _isDocGroupsOpen（抽屉或画廊任一开即亮）', () => {
  test('画廊打开 → 开；关闭 → 关；列表抽屉打开同样算开', async () => {
    const ctrl = makeCtrl('notes');
    ctrl._zoomUI = { sync: jest.fn() };
    expect(ctrl._isDocGroupsOpen()).toBe(false);
    await ctrl._showDocGallery();
    expect(ctrl._isDocGroupsOpen()).toBe(true);
    ctrl._hideDocGallery();
    expect(ctrl._isDocGroupsOpen()).toBe(false);

    // 列表抽屉打开时也算开（旧逻辑只认这个分支，画廊那支漏了）
    const panel = document.createElement('div');
    panel.className = 'bm-market-drawer tw-doc-drawer';
    ctrl._el.appendChild(panel);
    ctrl._docPanel = panel;
    panel.classList.add('is-open');
    expect(ctrl._isDocGroupsOpen()).toBe(true);
  });

  test('canvas 侧 adapter 的 isDocGroupsActive 与导图侧同源：画廊开着也亮（否则 CanvasZoomUI.sync 会重置成灭）', () => {
    const tf = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'typewriterFeature.js'), 'utf8');
    expect(tf).toMatch(/isDocGroupsActive: \(\) => !!\(typeof ctrl\._isDocGroupsOpen === 'function' \? ctrl\._isDocGroupsOpen\(\)/);
    expect(tf).toMatch(/_isDocGroupsOpen\(\) \{[\s\S]*?galleryOpen[\s\S]*?panelOpen \|\| galleryOpen/);
    const mm = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'mindmapFeature.js'), 'utf8');
    expect(mm).toMatch(/isDocGroupsActive: \(\) => !!\(mm\._ctrl && \(typeof mm\._ctrl\._isDocGroupsOpen === 'function'/);
  });
});

describe('从文件画廊/列表切组后：换文档即居中（不被 _fitDone 挡住）', () => {
  const order = [];
  beforeEach(() => { order.length = 0; });

  function mkSwitchCtrl(mode) {
    const c = Object.create(TypewriterFeature);
    c._state = { mode };
    c._mode = mode;
    c._exitAllEdits = () => order.push('exitEdits');
    c._clearSaveTimers = () => {};
    c._persistDoc = async () => { order.push('persistDoc'); };
    c._loadDoc = async () => { order.push('loadDoc'); };
    c._recenterNotes = () => { order.push('recenterNotes'); };
    c._scheduleRenderLinks = () => {};
    c._refreshDocBtnLabel = async () => {};
    c._renderDocPanel = async () => {};
    c._showScreenMsg = () => {};
    return c;
  }

  test('便签切组：载入目标组后按新组内容居中（_loadDoc → _recenterNotes）', async () => {
    global.TypewriterStore = {
      getCurrentNotesGroup: async () => ({ id: 'g1' }),
      setNotesCurrent: async () => {},
    };
    try {
      await ModeController.switchNotesGroup({ state: {}, ctrl: mkSwitchCtrl('notes') }, 'g2');
      expect(order.indexOf('loadDoc')).toBeGreaterThan(-1);
      expect(order.indexOf('recenterNotes')).toBe(order.indexOf('loadDoc') + 1);
    } finally { delete global.TypewriterStore; }
  });

  test('写作切组：载入目标组后按新组内容居中（_loadDoc → _recenterNotes）', async () => {
    global.TypewriterStore = {
      getCurrentWritingGroup: async () => ({ id: 'g1' }),
      setWritingCurrent: async () => {},
    };
    try {
      await ModeController.switchWritingGroup({ state: {}, ctrl: mkSwitchCtrl('write') }, 'g2');
      expect(order.indexOf('loadDoc')).toBeGreaterThan(-1);
      expect(order.indexOf('recenterNotes')).toBe(order.indexOf('loadDoc') + 1);
    } finally { delete global.TypewriterStore; }
  });

  test('导图切组：render 后按新组节点包围盒居中，不沿用旧 view', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'mindmapFeature.js'), 'utf8');
    const sw = src.slice(src.indexOf('async switchGroup(id) {'), src.indexOf('/** 新建空白组并切换过去 */'));
    expect(sw).toMatch(/this\.render\(\);[\s\S]*?this\._centerView\(\);/);
    expect(sw.indexOf('this.render()')).toBeLessThan(sw.indexOf('this._centerView()'));
    // _fitDone 仍保护运行中手动平移，不被切组居中改动破坏
    const ci = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'CardInteractions.js'), 'utf8');
    expect(ci).toMatch(/if \(!canvas \|\| ctrl\._fitDone\) return;/);
  });
});
