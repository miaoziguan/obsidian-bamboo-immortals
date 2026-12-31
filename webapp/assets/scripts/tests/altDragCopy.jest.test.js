/**
 * @jest-environment jsdom
 */
// 三模式「按住 Alt 拖动复制」回归锁（2026-12-30）：
// 便签/写作：卡片 + 自由贴纸就地克隆后拖副本，原件不动；
// 思维子弹：Alt+拖节点 = 复制（Shift+拖 / 连线锚点仍连线）；
// 复制+移动合并为一步撤销，避免一次 Alt 拖动要按两次 Cmd+Z。
const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils');

const { TypewriterFeature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature']);
const { CardInteractions } = loadModule('handlers/features/CardInteractions.js', ['CardInteractions'], {
  byId: (id) => document.getElementById(id),
  WritingDoc: { setPos: (n) => n, setText: (n) => n, setOrder: (n) => n, orderIds: () => [] },
  CanvasViewport: { getScale: () => 1, getOffset: () => ({ x: 0, y: 0, scale: 1 }), set: () => {}, screenToCanvas: (c, x, y) => ({ x, y }) },
  ModePolicy: { manualCardSize: () => false, linksDefineOrder: () => false, cardMaxLen: () => 1000, usesCardInteractions: () => true, snapObjects: () => false },
  ObjectSnap: { targetsOf: () => [], regionOf: () => ({ x: 0, y: 0, w: 0, h: 0 }) },
  SnapResolver: { resolveMove: ({ dx, dy }) => ({ dx, dy }) },
  fitCardText: () => {},
  isFromTextEntry: () => false,
  deepActiveElement: () => document.activeElement,
  MAX_LEN: 1000,
});
const cs = loadModule('utils/cardSearch.js', ['fuzzyScore']);
loadModule('handlers/features/twConfig.js', []);
const domref = loadModule('utils/domRef.js', ['getStyleMount', 'byId']);
const semver = loadModule('utils/semver.js', ['meetsMinVersion']);
const wd = loadModule('handlers/features/writingDoc.js', ['WritingDoc']);
const { MaterialMarket } = loadModule('handlers/features/materialMarket.js', ['MaterialMarket'], {
  fuzzyScore: cs.fuzzyScore,
  LucideUtils: { createIcon: () => '' },
  getStyleMount: domref.getStyleMount, byId: domref.byId,
  meetsMinVersion: semver.meetsMinVersion, WritingDoc: wd.WritingDoc,
});

global.requestAnimationFrame = (cb) => { cb(0); return 1; };
global.cancelAnimationFrame = () => {};
global.CanvasViewport = { scaleOf: (v) => (v && v.scale != null ? v.scale : 1) };
let mmSeq = 0;
global.MindmapDoc = {
  setPos: (nodes, id, x, y) => nodes.map((n) => (n.id === id ? Object.assign({}, n, { x, y }) : n)),
  addNode: (nodes, text, x, y, color, note) => nodes.concat([{ id: 'n' + (++mmSeq), text, x, y, color, note }]),
  addLink: (nodes, links, from, to) => (from === to ? null : links.concat([{ from, to }])),
};
const { MindmapFeature } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature']);

const pd = (el, opts = {}) => {
  const e = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, ...opts });
  Object.defineProperty(e, 'pointerId', { value: 1 });
  el.dispatchEvent(e);
  return e;
};

describe('便签 / 写作档：Alt 拖动复制', () => {
  function mkCard(id, x, y, text) {
    const el = document.createElement('div');
    el.className = 'tw-card';
    el.dataset.id = id;
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    return el;
  }

  test('_altDragClone 就地克隆选中卡片（同坐标、新 id），原件不动且只压一次撤销栈', () => {
    const card = mkCard('n1', 120, 80);
    const clone = mkCard('n2', 120, 80);
    const ctrl = Object.create(TypewriterFeature);
    Object.assign(ctrl, {
      _notes: [{ id: 'n1', text: '原卡', level: 'p', font: 'classic', paper: 'plain', fontScale: 1, rot: 0, zoom: 1, paperW: 1, x: 120, y: 80 }],
      _selected: new Set([card]),
      _spawn: jest.fn(() => clone),
      _pasteStickersInPlace: jest.fn(() => []),
      _flushSave: jest.fn(),
      _refreshWriteOrder: jest.fn(),
      _mode: 'write',
      _undoStack: { push: jest.fn() },
      _selectOnly: jest.fn(),
      _clearSelection() { this._selected.clear(); },
      _syncPaperGlowSelection: jest.fn(),
      _updateSelBar: jest.fn(),
    });
    const got = ctrl._altDragClone(card);
    expect(got).toBe(clone);
    expect(ctrl._spawn).toHaveBeenCalledWith('原卡', 'p', expect.objectContaining({
      font: 'classic', paper: 'plain', inPlace: true, x: 120, y: 80,
      skipEnsureVisible: true, skipWriteOrder: true, skipFlush: true,
    }));
    expect(ctrl._flushSave).toHaveBeenCalledTimes(1);
    expect(ctrl._refreshWriteOrder).toHaveBeenCalledTimes(1);
    expect(ctrl._undoStack.push).toHaveBeenCalledTimes(1);
    expect(ctrl._selected.has(clone)).toBe(true);
    expect(ctrl._selected.has(card)).toBe(false);
    expect(ctrl._notes).toHaveLength(1);   // 原件模型未被改写
  });

  test('_altDragClone 同步克隆自由贴纸，过滤依附贴纸，位移为 0', () => {
    const card = mkCard('n1', 10, 20);
    const sticker = document.createElement('div');
    sticker.className = 'bm-sticker';
    const freeRec = { id: 's1', material: 'm1', x: 40, y: 50, w: 100, h: 100, rot: 0, flipX: false, flipY: false, parentId: null };
    const attachedRec = { id: 's2', material: 'm1', x: 0, y: 0, w: 100, h: 100, parentId: 'n1', rx: 0.5, ry: 0.5 };
    const clone = mkCard('n2', 10, 20);
    const stickerClone = document.createElement('div');
    const ctrl = Object.create(TypewriterFeature);
    Object.assign(ctrl, {
      _notes: [{ id: 'n1', text: '原卡', x: 10, y: 20 }],
      _selected: new Set([card, sticker]),
      _spawn: jest.fn(() => clone),
      _pasteStickersInPlace: jest.fn(() => [stickerClone]),
      _flushSave: jest.fn(), _refreshWriteOrder: jest.fn(), _mode: 'write',
      _materialMarket: { recForEl: (el) => (el === sticker ? freeRec : attachedRec) },
      _undoStack: { push: jest.fn() },
      _selectOnly: jest.fn(), _clearSelection: jest.fn(),
      _syncPaperGlowSelection: jest.fn(), _updateSelBar: jest.fn(),
    });
    const got = ctrl._altDragClone(card);
    expect(got).toBe(clone);
    expect(ctrl._pasteStickersInPlace).toHaveBeenCalledTimes(1);
    const [list, idMap, dx, dy] = ctrl._pasteStickersInPlace.mock.calls[0];
    expect(list).toHaveLength(1);
    expect(list[0].srcId).toBe('s1');
    expect(idMap.get('n1')).toBe('n2');
    expect([dx, dy]).toEqual([0, 0]);
    expect(ctrl._selected.has(stickerClone)).toBe(true);
  });

  test('Alt+单击不克隆；真正拖动超过阈值后才克隆并以按下点坐标连续起拖', () => {
    const card = mkCard('n1', 10, 20);
    const clone = mkCard('n2', 10, 20);
    const ctrl = { _hand: null, _selected: new Set([card]), _altDragClone: jest.fn(() => clone), _enterEdit: jest.fn() };
    CardInteractions.makeDraggable({ state: {}, ctrl }, card);
    const drag = jest.spyOn(CardInteractions, 'startGroupDrag').mockImplementation(() => {});
    const down = pd(card, { altKey: true, clientX: 100, clientY: 200 });
    expect(ctrl._altDragClone).not.toHaveBeenCalled();      // 按下即出结果 = 旧割裂行为，已禁
    document.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 200 }));
    expect(ctrl._altDragClone).not.toHaveBeenCalled();      // Alt+单击不产生副本

    ctrl._lastCardTap = null;
    pd(card, { altKey: true, clientX: 100, clientY: 200 });
    const move = new window.MouseEvent('pointermove', { bubbles: true, clientX: 140, clientY: 230 });
    Object.defineProperty(move, 'pointerId', { value: 1 });
    document.dispatchEvent(move);
    expect(ctrl._altDragClone).toHaveBeenCalledWith(card, { skipFlush: true });
    expect(drag).toHaveBeenCalledWith(expect.anything(), move, clone, { skipUndo: true, startX: 100, startY: 200 });
    document.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true }));
    drag.mockRestore();
    expect(down.defaultPrevented).toBe(true);
  });

  test('自由贴纸 Alt 走待命拖动；依附贴纸保持卡片内微调不走克隆', () => {
    const make = (rec) => {
      const el = document.createElement('div');
      el.className = 'bm-sticker';
      const ctrl = { _altCopyDrag: jest.fn() };
      Object.create(MaterialMarket)._makeStickerDraggable(ctrl, el, rec);
      pd(el, { altKey: true });
      return ctrl;
    };
    const free = make({ id: 's1', material: 'm1', parentId: null });
    expect(free._altCopyDrag).toHaveBeenCalledTimes(1);
    const attached = make({ id: 's2', material: 'm1', parentId: 'n1' });
    expect(attached._altCopyDrag).not.toHaveBeenCalled();
  });

  test('startGroupDrag 源码契约：skipUndo 时不重复压撤销栈', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'CardInteractions.js'), 'utf8');
    expect(src).toMatch(/if\s*\(ctrl\._undoStack && !skipUndo\) ctrl\._undoStack\.push\(\)/);
  });
});

describe('思维子弹档：Alt 拖动复制', () => {
  function mkMM(ids) {
    const els = new Map();
    const nodes = ids.map((id, i) => {
      const el = document.createElement('div');
      el.className = 'tw-mm-node';
      el.dataset.id = id;
      el.style.left = (100 + i * 50) + 'px';
      el.style.top = (50 + i * 30) + 'px';
      els.set(id, el);
      return { id, text: '节点' + id, x: 100 + i * 50, y: 50 + i * 30, color: '', note: '' };
    });
    const mm = Object.create(MindmapFeature);
    Object.assign(mm, {
      _els: els, _nodes: nodes, _links: [], _selSet: null, _selId: null, _editId: null,
      _view: { x: 0, y: 0, scale: 1 }, _canvas: document.createElement('div'),
      _linkLayer: { render: jest.fn(), startConnect: jest.fn() },
      _undoStack: { push: jest.fn() },
      _mutate(fn) { if (this._undoStack && !this._altCopySkipUndo) this._undoStack.push(); fn(); },
      _mountNode(n) {
        const el = document.createElement('div');
        el.className = 'tw-mm-node';
        el.dataset.id = n.id;
        el.style.left = n.x + 'px';
        el.style.top = n.y + 'px';
        this._els.set(n.id, el);
        return el;
      },
      _refreshEmpty: jest.fn(), _scheduleSave: jest.fn(), _updateToolbar: jest.fn(),
      _select: jest.fn((id) => { mm._selId = id; }),
      _beginMoveDrag: jest.fn(),
    });
    return mm;
  }

  const pdMove = (clientX, clientY) => {
    const e = new window.MouseEvent('pointermove', { bubbles: true, clientX, clientY });
    Object.defineProperty(e, 'pointerId', { value: 1 });
    document.dispatchEvent(e);
    return e;
  };

  test('Alt+拖节点 = 同坐标克隆 + 拖副本，Shift 仍连线，复制+移动一步撤销', () => {
    const mm = mkMM(['a']);
    const nodeEl = mm._els.get('a');
    mm._onEmptyPointerDown(pd(nodeEl, { altKey: true, clientX: 100, clientY: 50 }));
    expect(mm._nodes).toHaveLength(1);   // 按下不克隆，等真实拖动
    const move = pdMove(130, 80);
    expect(mm._linkLayer.startConnect).not.toHaveBeenCalled();
    expect(mm._undoStack.push).toHaveBeenCalledTimes(1);
    expect(mm._nodes).toHaveLength(2);
    const copy = mm._nodes[1];
    expect([copy.x, copy.y, copy.text]).toEqual([100, 50, '节点a']);
    expect(mm._beginMoveDrag).toHaveBeenCalledWith(move, mm._els.get(copy.id), { skipUndo: true, noDropLink: true, startX: 100, startY: 50 });
    document.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true }));
    expect(mm._select).toHaveBeenCalledWith(copy.id);

    // Shift 仍走连线（Alt 不再兼作连线键）
    mm._linkLayer.startConnect.mockClear();
    mm._lastDown = null;   // 跳过 450ms 双击检测
    mm._onEmptyPointerDown(pd(nodeEl, { shiftKey: true, altKey: true }));
    expect(mm._linkLayer.startConnect).toHaveBeenCalledWith(nodeEl, expect.anything());
  });

  test('多选 Alt 复制：整组同坐标克隆、内部连线一并复制', () => {
    const mm = mkMM(['a', 'b']);
    mm._links = [{ from: 'a', to: 'b' }];
    mm._selSet = new Set(['a', 'b']);
    mm._onEmptyPointerDown(pd(mm._els.get('a'), { altKey: true, clientX: 100, clientY: 50 }));
    pdMove(140, 90);
    expect(mm._nodes).toHaveLength(4);
    const copies = mm._nodes.slice(2);
    expect(copies.map((n) => [n.x, n.y])).toEqual([[100, 50], [150, 80]]);
    expect(mm._links.some((l) => l.from === copies[0].id && l.to === copies[1].id)).toBe(true);
    expect(mm._selSet).toEqual(new Set(copies.map((n) => n.id)));
    expect(mm._undoStack.push).toHaveBeenCalledTimes(1);
    expect(mm._beginMoveDrag).toHaveBeenCalledWith(expect.anything(), mm._els.get(copies[0].id), { skipUndo: true, noDropLink: true, startX: 100, startY: 50 });
    document.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true }));
  });

  test('Alt+单击空白/节点不复制：未超过阈值抬手即取消待命', () => {
    const mm = mkMM(['a']);
    mm._onEmptyPointerDown(pd(mm._els.get('a'), { altKey: true, clientX: 100, clientY: 50 }));
    pdMove(102, 51);   // 2px 抖动，未达 3px 阈值
    document.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true }));
    expect(mm._nodes).toHaveLength(1);
    expect(mm._beginMoveDrag).not.toHaveBeenCalled();
    expect(mm._undoStack.push).not.toHaveBeenCalled();
  });
});
