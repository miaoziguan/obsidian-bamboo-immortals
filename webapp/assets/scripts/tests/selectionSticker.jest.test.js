/**
 * @jest-environment jsdom
 */
// 回归锁：便签模式「统一选区」——卡片与贴纸进同一个 ctrl._selected，框选 / Delete / 拖动一视同仁。
// 验证：① 框选矩形相交的贴纸被纳入选区；② 未相交的贴纸不纳入；③ Delete 删除被选贴纸（DOM + 记录一起移除）；
//       ④ 整体拖动混合选区时，贴纸随动且 rec.x/rec.y 落盘（分型落盘路径）。
const { loadModule } = require('./__helpers__/testUtils');
const fs = require('fs');
const path = require('path');

global.MindmapFeature = { isActive: () => false, stats: () => ({ count: 0, depth: 0 }) };
const { WritingDoc } = loadModule('handlers/features/writingDoc.js', ['WritingDoc']);
global.WritingDoc = WritingDoc;
const { SpatialIndex } = loadModule('services/SpatialIndex.js', ['SpatialIndex']);
const { GeoCache } = loadModule('services/GeoCache.js', ['GeoCache']);
global.SpatialIndex = SpatialIndex; global.GeoCache = GeoCache;
const { ViewportCuller } = loadModule('services/ViewportCuller.js', ['ViewportCuller']);
global.ViewportCuller = ViewportCuller;
const { CanvasViewport } = loadModule('services/CanvasViewport.js', ['CanvasViewport']);
global.CanvasViewport = CanvasViewport;
loadModule('handlers/features/twConfig.js', []); // 副作用：FONT_SCALES / PAPERS 等挂 globalThis
const _b1mod = (p, n) => { const m = loadModule(p, [n]); if (!global[n]) global[n] = m[n]; };
_b1mod('handlers/features/CardInteractions.js', 'CardInteractions');

// 不加载真实 MaterialMarket：统一选区只用到 _canvasStickers / recForEl / removeStickerEl / _saveStickers，用桩接管即可。
function buildCtrl(notes) {
  const { CardInteractions } = global;
  const state = {};
  const canvas = document.createElement('div');
  const mm = {
    _canvasStickers: [],
    recForEl(el) { return this._canvasStickers.find((s) => s.el === el) || null; },
    removeStickerEl(el) {
      const rec = this.recForEl(el);
      if (!rec) return false;
      const i = this._canvasStickers.indexOf(rec);
      if (i >= 0) this._canvasStickers.splice(i, 1);
      if (el && el.parentNode) el.parentNode.removeChild(el);
      return true;
    },
    _saveStickers() {},
  };
  let ctrl;
  ctrl = {
    _notes: notes,
    _selected: new Set(),
    _spatial: { queryRect: () => [] },   // 本测试不挂真实卡片，框选只验贴纸收集
    _geo: new Map(),
    _mountedCards: new Map(),
    _canvas: canvas,
    _state: state,
    _zTop: 0,
    _undoStack: null,
    _materialMarket: mm,
    _scheduleSave: () => {},
    _scheduleRenderLinks: () => {},
    _scheduleCull: () => {},
    _measureCard: () => {},
    _pinOnly: () => {},
    _removeCard: (el) => {
      const id = el.dataset && el.dataset.id;
      if (id) ctrl._notes = ctrl._notes.filter((n) => n.id !== id);
      if (el.parentNode) el.parentNode.removeChild(el);
      ctrl._selected.delete(el);
    },
    _selectOnly: (el) => {
      ctrl._selected.clear();
      Array.from(document.querySelectorAll('.selected')).forEach((n) => n.classList.remove('selected'));
      ctrl._selected.add(el);
      el.classList.add('selected');
    },
    _toggleSelect: (el) => {
      if (ctrl._selected.has(el)) { ctrl._selected.delete(el); el.classList.remove('selected'); }
      else { ctrl._selected.add(el); el.classList.add('selected'); }
    },
    _clearSelection: () => { ctrl._selected.forEach((el) => el.classList.remove('selected')); ctrl._selected.clear(); },
    _updateSelBar: () => {},
  };
  return ctrl;
}

function buildSticker(x, y, w, h) {
  const el = document.createElement('div');
  el.className = 'bm-sticker';
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  return { el, x, y, w, h, z: 0 };
}

describe('便签模式统一选区：贴纸纳入', () => {
  test('框选矩形相交的贴纸被纳入选区（.selected + Set）', () => {
    const ctrl = buildCtrl([]);
    const rec = buildSticker(50, 50, 30, 30);
    ctrl._materialMarket._canvasStickers.push(rec);
    CardInteractions.selectInRect({ state: {}, ctrl }, { x: 0, y: 0, w: 200, h: 200 });
    expect(ctrl._selected.has(rec.el)).toBe(true);
    expect(rec.el.classList.contains('selected')).toBe(true);
  });

  test('框选未相交的贴纸不被纳入', () => {
    const ctrl = buildCtrl([]);
    const rec = buildSticker(500, 500, 30, 30);
    ctrl._materialMarket._canvasStickers.push(rec);
    CardInteractions.selectInRect({ state: {}, ctrl }, { x: 0, y: 0, w: 100, h: 100 });
    expect(ctrl._selected.has(rec.el)).toBe(false);
  });

  test('Delete 删除被选贴纸：DOM 摘除 + 记录移除', () => {
    const ctrl = buildCtrl([]);
    const rec = buildSticker(50, 50, 30, 30);
    ctrl._materialMarket._canvasStickers.push(rec);
    document.body.appendChild(rec.el);
    ctrl._selected.add(rec.el);
    rec.el.classList.add('selected');
    const removed = CardInteractions.deleteSelected({ state: {}, ctrl });
    expect(removed).toBe(true);
    expect(ctrl._materialMarket._canvasStickers.length).toBe(0);
    expect(rec.el.parentNode).toBeNull();
    expect(ctrl._selected.has(rec.el)).toBe(false);
  });

  test('整体拖动混合选区：贴纸随动且 rec 落盘', () => {
    const ctrl = buildCtrl([]);
    const rec = buildSticker(50, 50, 30, 30);
    ctrl._materialMarket._canvasStickers.push(rec);
    document.body.appendChild(rec.el);
    ctrl._selected.add(rec.el);
    rec.el.classList.add('selected');
    const rAF = global.requestAnimationFrame;
    global.requestAnimationFrame = (cb) => { cb(); return 0; };   // 同步执行 apply，便于断言
    // 本用例只验坐标落盘：同步 rAF 会让帧间隔探针在同一栈内无限重排，这里用空桩隔离
    const realDragPerf = global.DragPerf;
    global.DragPerf = { begin() {}, end() {} };
    try {
      CardInteractions.startGroupDrag({ state: {}, ctrl }, new MouseEvent('pointerdown', { clientX: 100, clientY: 100 }), rec.el);
      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 160, clientY: 120 }));  // 位移 (60,20)
      document.dispatchEvent(new MouseEvent('pointerup', { clientX: 160, clientY: 120 }));
    } finally {
      global.requestAnimationFrame = rAF;
      global.DragPerf = realDragPerf;
    }
    // 缩放比为 1：贴纸 left/top = 起点(50,50) + 位移(60,20)
    expect(parseFloat(rec.el.style.left)).toBeCloseTo(110);
    expect(parseFloat(rec.el.style.top)).toBeCloseTo(70);
    expect(rec.x).toBeCloseTo(110);
    expect(rec.y).toBeCloseTo(70);
  });

  // 现场诊断：拖拽起止必须驱动帧间隔探针，否则「跑一阵就卡」永远拿不到数字。
  // 卡片与贴纸共用 startGroupDrag —— 这里用贴纸路径验证接线即可覆盖两者。
  test('拖拽起止驱动帧间隔探针（DragPerf.begin / end 各一次）', () => {
    const ctrl = buildCtrl([]);
    const rec = buildSticker(50, 50, 30, 30);
    ctrl._materialMarket._canvasStickers.push(rec);
    document.body.appendChild(rec.el);
    ctrl._selected.add(rec.el);
    const begin = jest.fn();
    const end = jest.fn();
    global.DragPerf = { begin, end };
    try {
      CardInteractions.startGroupDrag({ state: {}, ctrl }, new MouseEvent('pointerdown', { clientX: 100, clientY: 100 }), rec.el);
      expect(begin).toHaveBeenCalledTimes(1);
      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 160, clientY: 120 }));
      expect(end).not.toHaveBeenCalled();          // 手势未结束不汇总
      document.dispatchEvent(new MouseEvent('pointerup', { clientX: 160, clientY: 120 }));
      expect(end).toHaveBeenCalledTimes(1);
    } finally {
      delete global.DragPerf;
      document.body.innerHTML = '';
    }
  });
});

// 实测 bug：便签档多选后移动卡片，挂在卡上的贴纸在松手瞬间弹到别处。
// 根因：框选把依附贴纸也收进统一选区（用挂载前的旧 rec.x/rec.y 判相交），
// 而 startGroupDrag 的 onUp 按自由贴纸的 px 口径写回 parseFloat('60%')=60 → '60px'，
// 覆写了依附态的 % / em 定位。修复在选区入口与拖动提交两道边界上同时拦截。
describe('依附贴纸：不进统一选区，也不按 px 覆写 %/em', () => {
  test('框选卡片时，依附贴纸不入 _selected（自由贴纸仍正常入）', () => {
    const ctrl = buildCtrl([]);
    const attached = buildSticker(50, 50, 30, 30);
    attached.parentId = 'c1';
    attached.el.style.left = '60%';
    attached.el.style.top = '2em';
    const loose = buildSticker(70, 70, 30, 30);
    ctrl._materialMarket._canvasStickers.push(attached, loose);
    CardInteractions.selectInRect({ state: {}, ctrl }, { x: 0, y: 0, w: 200, h: 200 });
    expect(ctrl._selected.has(attached.el)).toBe(false);
    expect(ctrl._selected.has(loose.el)).toBe(true);
  });

  test('即使 _selected 残留依附贴纸，多选拖动松手也不覆写其 %/em 与 rec.x/y', () => {
    const ctrl = buildCtrl([{ id: 'c1', x: 0, y: 0 }]);
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'c1';
    card.style.left = '0px';
    card.style.top = '0px';
    const attached = buildSticker(50, 50, 30, 30);
    attached.parentId = 'c1';
    attached.rx = 60; attached.ry = 2; attached.rw = 35; attached.rh = 8;
    attached.el.style.left = '60%';
    attached.el.style.top = '2em';
    card.appendChild(attached.el);
    ctrl._canvas.appendChild(card);
    ctrl._materialMarket._canvasStickers.push(attached);
    ctrl._selected.add(card);
    ctrl._selected.add(attached.el);   // 模拟历史残留的误选，验证提交边界仍兜得住

    const rAF = global.requestAnimationFrame;
    const realDragPerf = global.DragPerf;
    global.requestAnimationFrame = (cb) => { cb(); return 0; };
    global.DragPerf = { begin() {}, end() {} };
    try {
      CardInteractions.startGroupDrag({ state: {}, ctrl }, new MouseEvent('pointerdown', { clientX: 100, clientY: 100 }), card);
      document.dispatchEvent(new MouseEvent('pointermove', { clientX: 160, clientY: 120 }));
      document.dispatchEvent(new MouseEvent('pointerup', { clientX: 160, clientY: 120 }));
    } finally {
      global.requestAnimationFrame = rAF;
      global.DragPerf = realDragPerf;
    }
    // 卡片位移如常；依附贴纸随父卡走，自身定位样式与相对坐标一字未动
    expect(card.style.left).toBe('60px');
    expect(card.style.top).toBe('20px');
    expect(attached.el.style.left).toBe('60%');
    expect(attached.el.style.top).toBe('2em');
    expect(attached.x).toBe(50);
    expect(attached.y).toBe(50);
    expect(attached.rx).toBe(60);
    expect(attached.ry).toBe(2);
    expect(ctrl._selected.has(attached.el)).toBe(false);
  });

  test('Shift 点依附贴纸：先走 _startAttachedDrag，不进 _toggleSelect', () => {
    const mmSrc = fs.readFileSync(path.join(__dirname, '../handlers/features/materialMarket.js'), 'utf8');
    const start = mmSrc.indexOf('  _makeStickerDraggable(');
    const fn = mmSrc.slice(start, mmSrc.indexOf('  _makeStickerPeelable(', start));
    const guard = fn.indexOf('if (rec.parentId)');
    const toggle = fn.indexOf('if (e.shiftKey)');
    expect(guard).toBeGreaterThan(0);
    expect(toggle).toBeGreaterThan(guard);
  });
});
