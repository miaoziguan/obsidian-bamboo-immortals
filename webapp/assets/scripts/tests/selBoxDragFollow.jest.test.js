/**
 * @jest-environment jsdom
 */
// 【选区框拖动跟随】回归锁（2026-12-28 用户报告：多选整体移动时选框停在原地）。
// 实证三段链路：①框选松手后选框（tw-sel-box）置亮；②拖动中 _tickSelBar 走 BCR
// 路径逐帧跟随（拖拽位移在 --tw-drag-* 上，_geo 停在起手坐标，必须走 BCR）；
// ③松手提交后选框刷新到落位（_geo 已重测 → collect 新 bounds）。
const { loadModule } = require('./__helpers__/testUtils');

globalThis.fitCardText = loadModule('utils/cardTextFit.js', ['fitCardText']).fitCardText;
global.MindmapFeature = { isActive: () => false, stats: () => ({ count: 0, depth: 0 }) };
loadModule('handlers/features/twConfig.js', []);   // 副作用：共享常量挂 globalThis

const { TypewriterFeature: feature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature']);
const { WritingDoc } = loadModule('handlers/features/writingDoc.js', ['WritingDoc']);
const { GeoCache } = loadModule('services/GeoCache.js', ['GeoCache']);
const { SpatialIndex } = loadModule('services/SpatialIndex.js', ['SpatialIndex']);
global.WritingDoc = WritingDoc;
global.GeoCache = GeoCache;
global.SpatialIndex = SpatialIndex;
const _b1mod = (p, n) => { const m = loadModule(p, [n]); if (!global[n]) global[n] = m[n]; };
_b1mod('handlers/features/CardViewManager.js', 'CardViewManager');
_b1mod('handlers/features/CardInteractions.js', 'CardInteractions');
_b1mod('handlers/features/ModeController.js', 'ModeController');
_b1mod('handlers/features/PersistenceCoordinator.js', 'PersistenceCoordinator');
_b1mod('handlers/features/selectionScale.js', 'SelectionScale');
_b1mod('handlers/features/objectSnap.js', 'ObjectSnap');
_b1mod('handlers/features/modePolicy.js', 'ModePolicy');
_b1mod('services/CanvasViewport.js', 'CanvasViewport');
_b1mod('services/TypewriterStore.js', 'TypewriterStore');
_b1mod('services/undoStack.js', 'UndoStack');
_b1mod('services/LinkLayer.js', 'LinkLayer');
_b1mod('services/ViewportCuller.js', 'ViewportCuller');
_b1mod('utils/domRef.js', 'isFromTextEntry');

function bcrOf(left, top, w, h) {
  return () => ({ left, top, right: left + w, bottom: top + h, width: w, height: h });
}

function makeCard(id, x, y, w, h) {
  const el = document.createElement('div');
  el.className = 'tw-card';
  el.dataset.id = id;
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  el.style.width = w + 'px';
  el.style.height = h + 'px';
  return el;
}
function makeSticker(x, y, w, h) {
  const el = document.createElement('div');
  el.className = 'bm-sticker';
  const rec = { id: 'st1', x, y, w, h, rot: 0, parentId: null, el };
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  el.style.width = w + 'px';
  el.style.height = h + 'px';
  return { el, rec };
}

function setupMixedSelection() {
  document.body.innerHTML = '';
  const canvas = document.createElement('div');
  canvas.getBoundingClientRect = bcrOf(0, 0, 800, 600);   // scale=1、无平移
  document.body.appendChild(canvas);
  feature._canvas = canvas;
  feature._el = document.createElement('div');
  feature._el.getBoundingClientRect = bcrOf(0, 0, 800, 600);
  feature._restored = true;
  feature._mode = 'notes';
  feature._switching = false;
  feature._editingId = null;
  feature._marquee = null;
  feature._selScaling = false;
  feature._selected = new Set();
  feature._geo = new GeoCache();
  feature._zTop = 0;
  feature._scheduleRenderLinks = () => {};
  feature._scheduleSave = () => {};
  feature._refreshWriteOrder = () => {};
  feature._linkLayer = new Proxy({}, { get: () => () => {} });
  feature._materialMarket = null;
  feature._selBoxEl = null;
  feature._selBarEl = null;
  feature._selBarGestureBound = false;

  const ca = makeCard('a', 100, 50, 340, 200);
  const cb = makeCard('b', 500, 300, 340, 200);
  const st = makeSticker(200, 400, 80, 80);
  feature._notes = [
    { id: 'a', x: 100, y: 50, w: 340, h: 200, text: '', zoom: 1, rot: 0, paper: 'plain', fontScale: 1, font: '', level: 'p', date: '' },
    { id: 'b', x: 500, y: 300, w: 340, h: 200, text: '', zoom: 1, rot: 0, paper: 'plain', fontScale: 1, font: '', level: 'p', date: '' },
  ];
  feature._geo.set('a', { x: 100, y: 50, w: 340, h: 200, rot: 0 });
  feature._geo.set('b', { x: 500, y: 300, w: 340, h: 200, rot: 0 });
  feature._materialMarket = {
    recForEl: (el) => (el === st.el ? st.rec : null),
    _saveStickers: jest.fn(),
    _applyStickerBox: jest.fn((rec) => {}),
    captureState: jest.fn(() => []),
    restoreState: jest.fn(),
  };
  feature._selected.add(ca);
  feature._selected.add(cb);
  feature._selected.add(st.el);
  return { canvas, ca, cb, st };
}

afterEach(() => {
  document.body.innerHTML = '';
  feature._cancelSelBarTick();
  feature._selBarRAF = 0;
  feature._selBoxEl = null;
  feature._selBarEl = null;
  feature._selBarGestureBound = false;
  feature._selBarGesture = false;
  feature._selBarUntil = 0;
  feature._draggingSet = null;
  if (feature._selBarGestureOff) feature._selBarGestureOff();
});

test('框选松手（_updateSelBar）后混合选区（2 卡 + 自由贴纸）选框置亮', () => {
  setupMixedSelection();
  feature._updateSelBar();
  expect(feature._selBoxEl).toBeTruthy();
  expect(feature._selBoxEl.classList.contains('is-on')).toBe(true);
});

test('拖动中（_draggingSet 非空 + --tw-drag-* 位移）_tickSelBar 走 BCR 路径，选框逐帧跟随', () => {
  const { ca, cb, st } = setupMixedSelection();
  feature._updateSelBar();                     // 框选松手后的置亮态
  expect(feature._selBoxEl.classList.contains('is-on')).toBe(true);
  const leftBefore = feature._selBoxEl.style.left;

  // 模拟拖拽：_draggingSet 建立 + 卡片/贴纸写 --tw-drag-x/y（真实拖拽期只写变量不提交 left/top）
  feature._draggingSet = new Set(['a', 'b']);
  const dx = 40, dy = 30;
  [ca, cb, st.el].forEach((el) => {
    el.style.setProperty('--tw-drag-x', dx + 'px');
    el.style.setProperty('--tw-drag-y', dy + 'px');
    // BCR 反映视觉位移（jsdom 不算 transform，按线上 transform: translate(var(--tw-drag-x)...) 口径模拟）
    const x = parseFloat(el.style.left) + dx;
    const y = parseFloat(el.style.top) + dy;
    const w = parseFloat(el.style.width), h = parseFloat(el.style.height);
    el.getBoundingClientRect = bcrOf(x, y, w, h);
  });

  feature._tickSelBar(true);
  expect(feature._selBoxEl.style.left).not.toBe(leftBefore);
  // 包围盒 = 卡 a(140,80) ∪ 卡 b(540,330) ∪ 贴纸(240,430,80,80)
  expect(feature._selBoxEl.style.left).toBe('140px');
  expect(feature._selBoxEl.style.top).toBe('80px');
  expect(feature._selBoxEl.style.width).toBe('740px');   // 540+340-140
  expect(feature._selBoxEl.style.height).toBe('450px');  // 330+200-80
});

test('松手提交（_draggingSet 清空、_geo 重测）后选框刷新到落位', () => {
  const { ca, cb, st } = setupMixedSelection();
  feature._updateSelBar();
  feature._draggingSet = new Set(['a', 'b']);
  const dx = 40, dy = 30;
  [ca, cb, st.el].forEach((el) => {
    el.style.setProperty('--tw-drag-x', dx + 'px');
    el.style.setProperty('--tw-drag-y', dy + 'px');
    const x = parseFloat(el.style.left) + dx;
    const y = parseFloat(el.style.top) + dy;
    el.getBoundingClientRect = bcrOf(x, y, parseFloat(el.style.width), parseFloat(el.style.height));
  });
  feature._tickSelBar(true);

  // 松手：提交 left/top、清变量、_measureCard 重测 _geo、清 _draggingSet（CardInteractions.onUp 口径）
  [ca, cb].forEach((el) => {
    el.style.left = (parseFloat(el.style.left) + dx) + 'px';
    el.style.top = (parseFloat(el.style.top) + dy) + 'px';
    el.style.removeProperty('--tw-drag-x');
    el.style.removeProperty('--tw-drag-y');
    const w = parseFloat(el.style.width), h = parseFloat(el.style.height);
    el.getBoundingClientRect = bcrOf(parseFloat(el.style.left), parseFloat(el.style.top), w, h);
  });
  st.rec.x += dx; st.rec.y += dy;
  st.el.style.left = st.rec.x + 'px';
  st.el.style.top = st.rec.y + 'px';
  feature._geo.set('a', { x: 140, y: 80, w: 340, h: 200, rot: 0 });
  feature._geo.set('b', { x: 540, y: 330, w: 340, h: 200, rot: 0 });
  feature._draggingSet = null;

  feature._tickSelBar(true);
  expect(feature._selBoxEl.style.left).toBe('140px');
  expect(feature._selBoxEl.style.top).toBe('80px');
});

test('手势循环驱动：pointerdown 置位 _selBarGesture、pointerup 收尾窗口', () => {
  setupMixedSelection();
  feature._selBarGestureOn();
  expect(feature._selBarGestureBound).toBe(true);
  document.dispatchEvent(new Event('pointerdown'));
  expect(feature._selBarGesture).toBe(true);
  document.dispatchEvent(new Event('pointerup'));
  expect(feature._selBarGesture).toBe(false);
  expect(feature._selBarUntil).toBeGreaterThan(Date.now() - 1);
});

test('多数便签（30 张）+ 多帧 rAF 循环：选框每帧跟随，不因选区规模停摆', () => {
  const savedRaf = global.requestAnimationFrame;
  const savedCancel = global.cancelAnimationFrame;
  const queue = [];
  global.requestAnimationFrame = (cb) => { queue.push(cb); return queue.length; };
  global.cancelAnimationFrame = () => {};
  try {
    setupMixedSelection();
    // 追加 30 张卡进同一选区（覆盖「选择多数便签」场景）
    const ids = [];
    feature._selected.clear();
    feature._geo.clear();
    feature._notes = [];
    for (let i = 0; i < 30; i++) {
      const id = 'm' + i;
      const x = (i % 6) * 400 + 100, y = Math.floor(i / 6) * 300 + 50;
      const el = makeCard(id, x, y, 340, 200);
      feature._canvas.appendChild(el);
      feature._selected.add(el);
      feature._geo.set(id, { x, y, w: 340, h: 200, rot: 0 });
      feature._notes.push({ id, x, y, w: 340, h: 200, text: '', zoom: 1, rot: 0, paper: 'plain', fontScale: 1, font: '', level: 'p', date: '' });
      ids.push({ el, x, y });
    }
    feature._updateSelBar();
    feature._selBarGestureOn();
    document.dispatchEvent(new Event('pointerdown'));
    feature._draggingSet = new Set(feature._notes.map((n) => n.id));
    expect(feature._selBoxEl.classList.contains('is-on')).toBe(true);
    feature._scheduleSelBarTick();

    let step = 0;
    for (let frame = 1; frame <= 6; frame++) {
      step = frame * 20;
      ids.forEach(({ el, x, y }) => {
        el.style.setProperty('--tw-drag-x', step + 'px');
        el.style.setProperty('--tw-drag-y', step + 'px');
        el.getBoundingClientRect = bcrOf(x + step, y + step, 340, 200);
      });
      const pending = queue.splice(0);
      pending.forEach((cb) => cb());
      expect(feature._selBoxEl.style.left).toBe((100 + step) + 'px');
      expect(feature._selBoxEl.style.top).toBe((50 + step) + 'px');
      expect(queue.length).toBe(1);   // 手势中循环持续排帧，未提前停摆
    }
  } finally {
    global.requestAnimationFrame = savedRaf;
    global.cancelAnimationFrame = savedCancel;
    feature._selBarGestureOff();
    feature._draggingSet = null;
  }
});

test('次指抬手不得掐断主指拖拽的跟随循环（偶发「条与框同时钉住」根因）', () => {
  const savedRaf = global.requestAnimationFrame;
  const savedCancel = global.cancelAnimationFrame;
  const queue = [];
  global.requestAnimationFrame = (cb) => { queue.push(cb); return queue.length; };
  global.cancelAnimationFrame = () => {};
  try {
    const { ca, cb, st } = setupMixedSelection();
    feature._updateSelBar();
    feature._selBarGestureOn();
    const fire = (type, pointerId) => {
      const e = new Event(type);
      Object.assign(e, { pointerId });
      document.dispatchEvent(e);
    };
    fire('pointerdown', 1);                  // 主指按下
    feature._draggingSet = new Set(['a', 'b']);
    feature._scheduleSelBarTick();
    queue.splice(0).forEach((cb0) => cb0());

    // 拖动中第二指按下并抬起（触控板/多指误触），主指仍按住继续拖
    fire('pointerdown', 2);
    fire('pointerup', 2);
    feature._selBarUntil = Date.now() - 1;   // 已过 onUp 的 300ms 收尾窗口

    const dx = 60, dy = 40;
    [ca, cb, st.el].forEach((el) => {
      el.style.setProperty('--tw-drag-x', dx + 'px');
      el.style.setProperty('--tw-drag-y', dy + 'px');
      const x = parseFloat(el.style.left) + dx, y = parseFloat(el.style.top) + dy;
      el.getBoundingClientRect = bcrOf(x, y, parseFloat(el.style.width), parseFloat(el.style.height));
    });
    queue.splice(0).forEach((cb0) => cb0());
    expect(feature._selBoxEl.style.left).toBe('160px');   // 100 + 60
    expect(feature._selBoxEl.style.top).toBe('90px');     // 50 + 40
    expect(feature._selBarEl.style.left).toBeTruthy();
    expect(queue.length).toBe(1);                         // 循环未停摆
  } finally {
    global.requestAnimationFrame = savedRaf;
    global.cancelAnimationFrame = savedCancel;
    feature._selBarGestureOff();
    feature._draggingSet = null;
  }
});
