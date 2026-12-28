/**
 * 多选整体缩放（选区包围盒四角手柄）回归锁。
 *
 * 覆盖行业契约：旋转感知 AABB、统一倍率 + 全局限幅、对角/Alt 中心锚点、
 * 依附贴纸跳过（防双重放大）、预览与提交分离（一次 undo + 单趟模型写）、
 * Escape/pointercancel 无损取消、档位/选区显隐门禁、贴纸撤销快照与恢复。
 */
const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils.js');

const { SelectionScale } = loadModule('handlers/features/selectionScale.js', ['SelectionScale'], {});
const { TypewriterFeature: Typewriter } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], {});
const { CardViewManager } = loadModule('handlers/features/CardViewManager.js', ['CardViewManager'], {
  fitCardText: () => 1,
});
const { PersistenceCoordinator } = loadModule('handlers/features/PersistenceCoordinator.js', ['PersistenceCoordinator'], {});
global.ModePolicy = loadModule('handlers/features/modePolicy.js', ['ModePolicy']).ModePolicy;
global.ObjectSnap = loadModule('handlers/features/objectSnap.js', ['ObjectSnap']).ObjectSnap;
global.CanvasViewport = loadModule('services/CanvasViewport.js', ['CanvasViewport']).CanvasViewport;

const NOTES_CSS = fs.readFileSync(path.join(__dirname, '../../styles/notes.css'), 'utf8');
function ruleOf(selector) {
  const css = NOTES_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (css.match(new RegExp(escaped + '\\s*\\{([^}]*)\\}')) || [])[1] || '';
}
function pointer(type, { clientX = 0, clientY = 0, pointerId = 1 } = {}) {
  const e = new Event(type, { bubbles: true });
  Object.assign(e, { clientX, clientY, pointerId });
  return e;
}

function makeCard(id, x, y, w, h, rot = 0, zoom = 1) {
  const el = document.createElement('div');
  el.className = 'tw-card';
  el.dataset.id = id;
  el.dataset.rot = String(rot);
  el.dataset.zoom = String(zoom);
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  return el;
}
function makeSticker(x, y, w, h, parentId = null) {
  const el = document.createElement('div');
  el.className = 'bm-sticker';
  return { el, rec: { id: 's' + Math.random().toString(36).slice(2, 7), x, y, w, h, rot: 0, parentId, el } };
}

function makeCtrl(items, opts = {}) {
  const canvas = document.createElement('div');
  document.body.appendChild(canvas);
  const geo = new Map();
  const notes = [];
  const selected = new Set();
  items.forEach((it) => {
    if (it.kind === 'card') {
      selected.add(it.el);
      geo.set(it.el.dataset.id, { x: it.x, y: it.y, w: it.w, h: it.h, rot: it.rot || 0 });
      notes.push({ id: it.el.dataset.id, x: it.x, y: it.y, zoom: it.zoom == null ? 1 : it.zoom, rot: it.rot || 0, text: 'x' });
    } else {
      selected.add(it.rec.el);
    }
  });
  const mm = {
    recForEl: (el) => (items.find((it) => it.kind === 'sticker' && it.rec.el === el) || {}).rec || null,
    _applyStickerBox: jest.fn((rec) => {
      rec.el.style.left = rec.x + 'px'; rec.el.style.top = rec.y + 'px';
      rec.el.style.width = rec.w + 'px'; rec.el.style.height = rec.h + 'px';
    }),
    _saveStickers: jest.fn(),
    captureState: jest.fn(() => []),
    restoreState: jest.fn(),
  };
  const ctrl = {
    _canvas: canvas, _selected: selected, _geo: geo, _notes: notes,
    _materialMarket: mm, _mode: opts.mode || 'notes',
    _clampZoom: (z) => Math.min(2.4, Math.max(0.6, Number(z) || 1)),
    _applyZoomDom: jest.fn((el, z) => {
      const c = Math.min(2.4, Math.max(0.6, Number(z) || 1));
      el.dataset.zoom = c.toFixed(3);
      el.style.setProperty('--tw-card-zoom', c.toFixed(3));
      return c;
    }),
    _applyZoomDomBatch: jest.fn((entries) => entries.forEach(({ card, zoom }) => ctrl._applyZoomDom(card, zoom))),
    _undoStack: { push: jest.fn() },
    _flushSave: jest.fn(), _scheduleSave: jest.fn(), _scheduleRenderLinks: jest.fn(),
    _updateSelBoxAt: jest.fn(), _updateSelBox: jest.fn(),
    _linkLayer: { render: jest.fn() },
  };
  return { ctrl, canvas, geo, notes, selected, mm };
}

let rafSaved;
beforeEach(() => {
  rafSaved = global.requestAnimationFrame;
  global.requestAnimationFrame = (cb) => { cb(); return 1; };
  global.cancelAnimationFrame = () => {};
});
afterEach(() => {
  global.requestAnimationFrame = rafSaved;
  document.body.innerHTML = '';
  jest.restoreAllMocks();
});

describe('几何：旋转感知包围盒、锚点与倍率', () => {
  test('旋转 90° 的矩形展开为正确 AABB，未旋转时与原矩形一致', () => {
    expect(SelectionScale.rectBounds(0, 0, 100, 20, 90)).toMatchObject({
      minX: 40, maxX: 60, minY: -40, maxY: 60,
    });
    expect(SelectionScale.rectBounds(10, 20, 100, 50, 0)).toMatchObject({
      minX: 10, maxX: 110, minY: 20, maxY: 70,
    });
  });

  test('拖 se 角默认固定对角 nw；Alt 固定选区中心', () => {
    const b = { minX: 0, minY: 0, maxX: 100, maxY: 100, cx: 50, cy: 50 };
    expect(SelectionScale.anchorOf(b, 'se', false)).toEqual({ x: 0, y: 0 });
    expect(SelectionScale.anchorOf(b, 'se', true)).toEqual({ x: 50, y: 50 });
    const corner = SelectionScale.cornerOf(b, 'se');
    expect(SelectionScale.factorOf({ x: 0, y: 0 }, corner, { x: 150, y: 150 })).toBeCloseTo(1.5);
    expect(SelectionScale.factorOf({ x: 50, y: 50 }, corner, { x: 125, y: 125 })).toBeCloseTo(1.5);
  });

  test('全局限幅由最紧成员决定，整组共用同一个 f', () => {
    const c1 = makeCard('a', 0, 0, 340, 100, 0, 1);
    const c2 = makeCard('b', 400, 0, 340, 100, 0, 2.0);
    const s = makeSticker(800, 0, 100, 100);
    const { ctrl } = makeCtrl([
      { kind: 'card', el: c1, x: 0, y: 0, w: 340, h: 100, rot: 0, zoom: 1 },
      { kind: 'card', el: c2, x: 400, y: 0, w: 340, h: 100, rot: 0, zoom: 2.0 },
      { kind: 'sticker', rec: s.rec },
    ]);
    const snap = SelectionScale.collect({ state: {}, ctrl });
    expect(snap.items).toHaveLength(3);
    expect(snap.fMin).toBeCloseTo(Math.max(0.6, 0.6 / 2, 40 / 100));
    expect(snap.fMax).toBeCloseTo(1.2);   // 2.4 / 2.0 是最紧上界
    expect(SelectionScale.clampFactor(3, snap.fMin, snap.fMax)).toBe(1.2);
    expect(SelectionScale.clampFactor(0.01, snap.fMin, snap.fMax)).toBe(snap.fMin);
  });

  test('依附贴纸不进可缩放集合，防止随父卡双重放大', () => {
    const c1 = makeCard('a', 0, 0, 340, 100);
    const c2 = makeCard('b', 400, 0, 340, 100);
    const attached = makeSticker(10, 10, 80, 80, 'a');
    const free = makeSticker(800, 0, 120, 120, null);
    const { ctrl } = makeCtrl([
      { kind: 'card', el: c1, x: 0, y: 0, w: 340, h: 100, rot: 0, zoom: 1 },
      { kind: 'card', el: c2, x: 400, y: 0, w: 340, h: 100, rot: 0, zoom: 1 },
      { kind: 'sticker', rec: attached.rec },
      { kind: 'sticker', rec: free.rec },
    ]);
    const snap = SelectionScale.collect({ state: {}, ctrl });
    expect(snap.items.map((it) => it.kind + ':' + (it.id || it.rec.id)))
      .toEqual(['card:a', 'card:b', 'sticker:' + free.rec.id]);
  });
});

describe('四角手势：预览 / 提交 / 撤销 / 取消', () => {
  test('拖角只预览 DOM，松手一次 undo + 单趟模型写 + 落盘', () => {
    const c1 = makeCard('a', 0, 0, 100, 100, 0, 1);
    const c2 = makeCard('b', 200, 0, 100, 100, 0, 1);
    const { ctrl, notes, mm } = makeCtrl([
      { kind: 'card', el: c1, x: 0, y: 0, w: 100, h: 100, rot: 0, zoom: 1 },
      { kind: 'card', el: c2, x: 200, y: 0, w: 100, h: 100, rot: 0, zoom: 1 },
    ]);
    const ctx = { state: {}, ctrl };
    const down = { clientX: 300, clientY: 100, pointerId: 1, preventDefault: jest.fn(), stopPropagation: jest.fn() };
    expect(SelectionScale.startCornerScale(ctx, down, 'se')).toBe(true);

    document.dispatchEvent(pointer('pointermove', { clientX: 450, clientY: 150, pointerId: 1 }));
    // 预览已写 DOM，但模型与撤销栈未动
    expect(c1.dataset.zoom).not.toBe('1.000');
    expect(ctrl._notes[0].zoom).toBe(1);
    expect(ctrl._undoStack.push).not.toHaveBeenCalled();

    document.dispatchEvent(pointer('pointerup', { clientX: 450, clientY: 150, pointerId: 1 }));
    expect(ctrl._undoStack.push).toHaveBeenCalledTimes(1);
    expect(ctrl._flushSave).toHaveBeenCalledTimes(1);
    expect(ctrl._scheduleRenderLinks).toHaveBeenCalled();
    // 对角 nw (0,0) 固定，f = 1.5 → 卡片 b 从 x=200 移到 300，zoom=1.5
    expect(ctrl._notes[0]).toMatchObject({ x: 0, y: 0, zoom: 1.5 });
    expect(ctrl._notes[1]).toMatchObject({ x: 300, y: 0, zoom: 1.5 });
    expect(ctrl._applyZoomDom).toHaveBeenCalledTimes(2);
    expect(mm._saveStickers).not.toHaveBeenCalled();
  });

  test('多选缩放接入对齐物体参考线，命中显示、松手清空', () => {
    const c1 = makeCard('a', 0, 0, 100, 100, 0, 1);
    const c2 = makeCard('a2', 0, 0, 50, 50, 0, 1);
    const target = makeCard('b', 188, 0, 100, 100, 0, 1);
    const { ctrl } = makeCtrl([
      { kind: 'card', el: c1, x: 0, y: 0, w: 100, h: 100, rot: 0, zoom: 1 },
      { kind: 'card', el: c2, x: 0, y: 0, w: 50, h: 50, rot: 0, zoom: 1 },
    ]);
    ctrl._state = { mountedCards: new Map([['b', target]]) };
    ctrl._snapObjects = true;
    ctrl._showSnapGuides = jest.fn();
    ctrl._hideSnapGuides = jest.fn();
    const ctx = { state: {}, ctrl };
    SelectionScale.startCornerScale(ctx,
      { clientX: 100, clientY: 100, pointerId: 1, preventDefault: jest.fn(), stopPropagation: jest.fn() }, 'se');
    // 拖到右侧活动边 x≈188（目标 b 左边缘）→ 触发参考线
    document.dispatchEvent(pointer('pointermove', { clientX: 230, clientY: 150, pointerId: 1 }));
    expect(ctrl._showSnapGuides).toHaveBeenCalled();
    expect(ctrl._showSnapGuides.mock.calls[ctrl._showSnapGuides.mock.calls.length - 1][0][0].axis).toBe('x');
    document.dispatchEvent(pointer('pointerup', { clientX: 230, clientY: 150, pointerId: 1 }));
    expect(ctrl._hideSnapGuides).toHaveBeenCalled();
  });

  test('混合卡片 + 自由贴纸一起缩放，贴纸独立落盘且只保存一次', () => {
    const c1 = makeCard('a', 0, 0, 100, 100, 0, 1);
    const c2 = makeCard('b', 200, 0, 100, 100, 0, 1);
    const st = makeSticker(320, 0, 80, 80);
    const { ctrl, notes, mm } = makeCtrl([
      { kind: 'card', el: c1, x: 0, y: 0, w: 100, h: 100, rot: 0, zoom: 1 },
      { kind: 'card', el: c2, x: 200, y: 0, w: 100, h: 100, rot: 0, zoom: 1 },
      { kind: 'sticker', rec: st.rec },
    ]);
    SelectionScale.startCornerScale({ state: {}, ctrl },
      { clientX: 400, clientY: 100, pointerId: 1, preventDefault() {}, stopPropagation() {} }, 'se');
    document.dispatchEvent(pointer('pointermove', { clientX: 600, clientY: 150, pointerId: 1 }));
    document.dispatchEvent(pointer('pointerup', { clientX: 600, clientY: 150, pointerId: 1 }));
    expect(ctrl._notes[1].zoom).toBeCloseTo(1.5);
    expect(st.rec.w).toBe(120);
    expect(st.rec.h).toBe(120);
    expect(st.rec.x).toBeCloseTo(480);
    expect(mm._applyStickerBox).toHaveBeenCalledTimes(1);
    expect(mm._saveStickers).toHaveBeenCalledTimes(1);
  });

  test('Escape 取消：恢复起手 inline 样式，不动模型与撤销栈', () => {
    const c1 = makeCard('a', 0, 0, 100, 100, 0, 1);
    const c2 = makeCard('b', 200, 0, 100, 100, 0, 1);
    const { ctrl, notes } = makeCtrl([
      { kind: 'card', el: c1, x: 0, y: 0, w: 100, h: 100, rot: 0, zoom: 1 },
      { kind: 'card', el: c2, x: 200, y: 0, w: 100, h: 100, rot: 0, zoom: 1 },
    ]);
    SelectionScale.startCornerScale({ state: {}, ctrl },
      { clientX: 300, clientY: 100, pointerId: 1, preventDefault() {}, stopPropagation() {} }, 'se');
    document.dispatchEvent(pointer('pointermove', { clientX: 450, clientY: 250, pointerId: 1 }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(c1.style.getPropertyValue('--tw-card-zoom')).toBe('');
    expect(c2.style.left).toBe('200px');
    expect(notes[1].zoom).toBe(1);
    expect(ctrl._undoStack.push).not.toHaveBeenCalled();
    expect(ctrl._flushSave).not.toHaveBeenCalled();
  });

  test('pointercancel 同样无损取消，不留悬空监听', () => {
    const c1 = makeCard('a', 0, 0, 100, 100, 0, 1);
    const c2 = makeCard('b', 200, 0, 100, 100, 0, 1);
    const { ctrl, notes } = makeCtrl([
      { kind: 'card', el: c1, x: 0, y: 0, w: 100, h: 100, rot: 0, zoom: 1 },
      { kind: 'card', el: c2, x: 200, y: 0, w: 100, h: 100, rot: 0, zoom: 1 },
    ]);
    SelectionScale.startCornerScale({ state: {}, ctrl },
      { clientX: 300, clientY: 100, pointerId: 1, preventDefault() {}, stopPropagation() {} }, 'se');
    document.dispatchEvent(pointer('pointercancel', { pointerId: 1 }));
    document.dispatchEvent(pointer('pointerup', { clientX: 450, clientY: 250, pointerId: 1 }));
    expect(notes[0].zoom).toBe(1);
    expect(ctrl._undoStack.push).not.toHaveBeenCalled();
  });
});

describe('显隐门禁与 DOM 缩放原语', () => {
  test('_updateSelBox 仅便签档 + ≥2 项 + 有缩放空间时显示', () => {
    const c1 = makeCard('a', 0, 0, 100, 100, 0, 1);
    const c2 = makeCard('b', 200, 0, 100, 100, 0, 1);
    const { ctrl } = makeCtrl([
      { kind: 'card', el: c1, x: 0, y: 0, w: 100, h: 100, rot: 0, zoom: 1 },
      { kind: 'card', el: c2, x: 200, y: 0, w: 100, h: 100, rot: 0, zoom: 1 },
    ]);
    const canvas = ctrl._canvas;
    const ctx = { state: {}, ctrl };
    Object.assign(ctrl, {
      _selBoxEl: null, _switching: false, _editingId: null, _marquee: null,
      _ensureSelBox: Typewriter._ensureSelBox,
      _updateSelBoxAt: Typewriter._updateSelBoxAt,
      _updateSelBox: Typewriter._updateSelBox,
    });
    // 绑定手柄 pointerdown → 走 SelectionScale
    Typewriter._ensureSelBox.call(ctrl);
    expect(canvas.querySelectorAll('.tw-sel-handle')).toHaveLength(4);
    Typewriter._updateSelBox.call(ctrl);
    expect(ctrl._selBoxEl.classList.contains('is-on')).toBe(true);
    expect(ctrl._selBoxEl.style.width).toBe('300px');

    ctrl._mode = 'write';
    Typewriter._updateSelBox.call(ctrl);
    expect(ctrl._selBoxEl.classList.contains('is-on')).toBe(false);
    ctrl._mode = 'notes';
    ctrl._selected.delete(c2);
    Typewriter._updateSelBox.call(ctrl);
    expect(ctrl._selBoxEl.classList.contains('is-on')).toBe(false);
  });

  test('_updateSelBar 同步刷新选区框', () => {
    const c1 = makeCard('a', 0, 0, 100, 100);
    const c2 = makeCard('b', 200, 0, 100, 100);
    const { ctrl, canvas } = makeCtrl([
      { kind: 'card', el: c1, x: 0, y: 0, w: 100, h: 100 },
      { kind: 'card', el: c2, x: 200, y: 0, w: 100, h: 100 },
    ]);
    Object.assign(ctrl, {
      _selBoxEl: null, _selBarEl: null, _switching: false, _editingId: null, _marquee: null,
      _ensureSelBox: Typewriter._ensureSelBox,
      _updateSelBoxAt: Typewriter._updateSelBoxAt,
      _updateSelBox: Typewriter._updateSelBox,
      _ensureSelBar: () => ({ querySelector: () => null, classList: { add() {}, remove() {} } }),
      _syncPaperGlowSelection: jest.fn(), _scheduleSelBarTick: jest.fn(), _cancelSelBarTick: jest.fn(),
      _selBarGestureOn: jest.fn(), _selBarGestureOff: jest.fn(), _noteIndex: () => new Map(),
      _links: [],
    });
    Typewriter._updateSelBar.call(ctrl);
    expect(canvas.querySelector('.tw-sel-box').classList.contains('is-on')).toBe(true);
  });

  test('CardViewManager.applyZoomDom 只写呈现，不触碰模型', () => {
    const card = makeCard('a', 0, 0, 100, 100);
    const seen = [];
    card._twSyncResizePct = (z) => seen.push(z);
    const ctrl = {
      _clampZoom: (z) => Math.min(2.4, Math.max(0.6, Number(z) || 1)),
      _invalidateGeo: jest.fn(),
      _notes: [{ id: 'a', zoom: 1 }],
    };
    const z = CardViewManager.applyZoomDom({ state: {}, ctrl }, card, 1.5);
    expect(z).toBe(1.5);
    expect(card.dataset.zoom).toBe('1.500');
    expect(seen).toEqual([1.5]);
    expect(ctrl._invalidateGeo).toHaveBeenCalledWith('a');
    expect(ctrl._notes[0].zoom).toBe(1);   // 模型由外层 setTransforms 单趟提交
  });

  test('CardViewManager.applyZoomDomBatch 先集中写缩放，再统一 fitCardText（不逐卡回流）', () => {
    const order = [];
    const fitSpy = jest.spyOn(global, 'fitCardText').mockImplementation((card) => order.push('fit:' + card.dataset.id));
    const c1 = makeCard('a', 0, 0, 100, 100);
    const c2 = makeCard('b', 200, 0, 100, 100);
    const ctrl = {
      _clampZoom: (z) => Math.min(2.4, Math.max(0.6, Number(z) || 1)),
      _invalidateGeo: (id) => order.push('geo:' + id),
    };
    CardViewManager.applyZoomDomBatch({ state: {}, ctrl }, [
      { card: c1, zoom: 1.2 }, { card: c2, zoom: 1.4 },
    ]);
    expect(c1.dataset.zoom).toBe('1.200');
    expect(c2.dataset.zoom).toBe('1.400');
    // 两张卡的样式写入与失效标记都在任何 fit 读取之前
    expect(order.filter((x) => x.startsWith('fit'))).toEqual(['fit:a', 'fit:b']);
    expect(order.indexOf('fit:a')).toBeGreaterThan(order.indexOf('geo:b'));
    fitSpy.mockRestore();
  });

  test('缩放手势期间置 _selScaling，结束时复位（避免 _tickSelBar 覆写选区框）', () => {
    const c1 = makeCard('a', 0, 0, 100, 100, 0, 1);
    const c2 = makeCard('b', 200, 0, 100, 100, 0, 1);
    const { ctrl } = makeCtrl([
      { kind: 'card', el: c1, x: 0, y: 0, w: 100, h: 100, rot: 0, zoom: 1 },
      { kind: 'card', el: c2, x: 200, y: 0, w: 100, h: 100, rot: 0, zoom: 1 },
    ]);
    SelectionScale.startCornerScale({ state: {}, ctrl },
      { clientX: 300, clientY: 100, pointerId: 1, preventDefault() {}, stopPropagation() {} }, 'se');
    expect(ctrl._selScaling).toBe(true);
    document.dispatchEvent(pointer('pointermove', { clientX: 450, clientY: 150, pointerId: 1 }));
    document.dispatchEvent(pointer('pointerup', { clientX: 450, clientY: 150, pointerId: 1 }));
    expect(ctrl._selScaling).toBe(false);
  });

  test('整体拖拽期 _tickSelBar 强制走 BCR，不被旧 _geo 拖住', () => {
    const c1 = makeCard('a', 0, 0, 100, 100);
    const c2 = makeCard('b', 200, 0, 100, 100);
    const { ctrl, canvas } = makeCtrl([
      { kind: 'card', el: c1, x: 0, y: 0, w: 100, h: 100 },
      { kind: 'card', el: c2, x: 200, y: 0, w: 100, h: 100 },
    ]);
    const bar = document.createElement('div');
    bar.classList.add('is-on');
    canvas.appendChild(bar);
    const box = document.createElement('div');
    box.classList.add('is-on');
    canvas.appendChild(box);
    Object.assign(ctrl, {
      _selBarEl: bar, _selBoxEl: box, _selBarGesture: false, _selBarUntil: 0,
      _scheduleSelBarTick: jest.fn(), _updateSelBar: jest.fn(),
      _draggingSet: new Set(['a', 'b']),
      _updateSelBoxAt: jest.fn(),
    });
    const spy = jest.spyOn(c1, 'getBoundingClientRect').mockReturnValue(
      { left: 50, top: 0, right: 150, bottom: 100, width: 100, height: 100 });
    jest.spyOn(c2, 'getBoundingClientRect').mockReturnValue(
      { left: 250, top: 0, right: 350, bottom: 100, width: 100, height: 100 });
    Typewriter._tickSelBar.call(ctrl, true);
    expect(spy).toHaveBeenCalled();
    expect(ctrl._updateSelBoxAt).toHaveBeenCalledWith({ minX: 50, minY: 0, maxX: 350, maxY: 100 });
  });

  test('选区框/选区条层级随 _zTop 联动，长会话不会被卡片盖住', () => {
    const c1 = makeCard('a', 0, 0, 100, 100);
    const c2 = makeCard('b', 200, 0, 100, 100);
    const { ctrl, canvas } = makeCtrl([
      { kind: 'card', el: c1, x: 0, y: 0, w: 100, h: 100 },
      { kind: 'card', el: c2, x: 200, y: 0, w: 100, h: 100 },
    ]);
    c1.style.zIndex = '12000';
    Object.assign(ctrl, {
      _zTop: 12000, _selBoxEl: null, _selBarEl: null,
      _switching: false, _editingId: null, _marquee: null,
      _ensureSelBox: Typewriter._ensureSelBox,
      _updateSelBoxAt: Typewriter._updateSelBoxAt,
      _updateSelBox: Typewriter._updateSelBox,
      _selOverlayZ: Typewriter._selOverlayZ,
      _ensureSelBar: Typewriter._ensureSelBar,
      _syncPaperGlowSelection: jest.fn(), _scheduleSelBarTick: jest.fn(), _cancelSelBarTick: jest.fn(),
      _selBarGestureOn: jest.fn(), _selBarGestureOff: jest.fn(), _noteIndex: () => new Map(),
      _links: [],
    });
    Typewriter._updateSelBar.call(ctrl);
    const box = canvas.querySelector('.tw-sel-box');
    const bar = canvas.querySelector('.tw-sel-bar');
    expect(ctrl._selOverlayZ()).toBe(12100);
    expect(Number(box.style.zIndex)).toBe(12100);
    expect(Number(bar.style.zIndex)).toBe(12101);
    expect(Number(box.style.zIndex)).toBeGreaterThan(Number(c1.style.zIndex));
  });

  test('WritingDoc.setTransforms 单趟写位置 + 缩放并钳制 zoom', () => {
    const { WritingDoc } = loadModule('handlers/features/writingDoc.js', ['WritingDoc'], {});
    const notes = [{ id: 'a', x: 0, y: 0, zoom: 1 }, { id: 'b', x: 10, y: 10, zoom: 1 }, { id: 'c', x: 20, y: 20, zoom: 1 }];
    const out = WritingDoc.setTransforms(notes, new Map([
      ['a', { x: 12.6, y: -3.4, zoom: 5 }],
      ['b', { x: 40, y: 50, zoom: 0.2 }],
    ]));
    expect(out[0]).toMatchObject({ x: 13, y: -3, zoom: 2.4 });
    expect(out[1]).toMatchObject({ x: 40, y: 50, zoom: 0.6 });
    expect(out[2]).toBe(notes[2]);
  });
});

describe('撤销快照与 CSS 结构', () => {
  test('snapshot 采集贴纸状态；restoreSnapshot 对带 stickers 的快照恢复贴纸', () => {
    const ctrl = {
      _canvas: document.createElement('div'),
      _notes: [], _links: [], _canvasOffset: { x: 0, y: 0 },
      _collectNotes: () => [{ id: 'a', zoom: 1, x: 0, y: 0 }],
      _materialMarket: {
        captureState: jest.fn(() => [{ id: 's1', x: 10, y: 10 }]),
        restoreState: jest.fn(),
      },
      _applyCanvasTransform: jest.fn(), _buildCards: jest.fn(),
      _seedSpatial: jest.fn(), _scheduleRenderLinks: jest.fn(),
      _clearSelection: jest.fn(),
    };
    const snap = PersistenceCoordinator.snapshot({ state: {}, ctrl });
    expect(snap.stickers).toEqual([{ id: 's1', x: 10, y: 10 }]);
    PersistenceCoordinator.restoreSnapshot({ state: {}, ctrl }, { ...snap, notes: [{ id: 'a', zoom: 1, x: 5, y: 5 }] });
    expect(ctrl._materialMarket.restoreState).toHaveBeenCalledWith([{ id: 's1', x: 10, y: 10 }]);

    ctrl._materialMarket.restoreState.mockClear();
    PersistenceCoordinator.restoreSnapshot({ state: {}, ctrl }, { notes: [], links: [], offset: {} });
    expect(ctrl._materialMarket.restoreState).not.toHaveBeenCalled();   // 旧快照不得清空现存贴纸
  });

  test('选区手柄屏幕尺寸恒定且贴纸多选隐藏单贴纸旋钮', () => {
    expect(ruleOf('.tw-sel-box')).toMatch(/--tw-sel-hairline/);
    expect(ruleOf('.tw-sel-handle')).toMatch(/calc\(30 \* var\(--tw-sel-hairline, 1px\)\)/);
    expect(ruleOf('.tw-sel-handle[data-corner="se"]')).toMatch(/nwse-resize/);
    const multiStickerBlock = (NOTES_CSS.match(/\.bm-sticker\.is-multi-active[^{]*\{([^}]*)\}/) || [])[1] || '';
    expect(multiStickerBlock).toMatch(/pointer-events:\s*none/);
  });
});
