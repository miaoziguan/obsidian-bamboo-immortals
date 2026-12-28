/**
 * 磁吸网格（A）+ 一键对齐五项（C）回归锁。
 *
 * A：24px 世界格与底纹同相位、起手卡左上角单一锚点、多选整组共享同一 (dx,dy)、
 *    松手一次吸附（拖拽期不逐帧）、仅便签档、独立开关 + 持久化、无快捷键。
 * C：左对齐 / 右对齐 / 顶对齐 / 水平等距 / 垂直等距纯几何、单趟模型写 + 一次撤销、
 *    便签/写作两档开放、选区条菜单点击/Escape/点外部收起、贴纸不参与。
 */
const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils.js');

const { GridSnap } = loadModule('handlers/features/gridSnap.js', ['GridSnap'], {});
const { SelectionAlign } = loadModule('handlers/features/selectionAlign.js', ['SelectionAlign'], {});
const { ModePolicy } = loadModule('handlers/features/modePolicy.js', ['ModePolicy'], {});
const { CanvasZoomUI } = loadModule('services/CanvasZoomUI.js', ['CanvasZoomUI'], {
  CanvasViewport: { scaleOf: () => 1 },
});
const { TypewriterFeature: Typewriter } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], {});

const setPos = jest.fn((notes, id, x, y) => notes.map((n) => (n.id === id ? Object.assign({}, n, { x, y }) : n)));
const setTransforms = jest.fn((notes, tr) => notes.map((n) => {
  const t = tr && tr.get(n.id);
  return t ? Object.assign({}, n, t) : n;
}));
const { CardInteractions } = loadModule('handlers/features/CardInteractions.js', ['CardInteractions'], {
  WritingDoc: { setPos, setTransforms, setText: jest.fn(), setOrder: jest.fn(), orderIds: jest.fn(() => []), selectionChained: () => false },
  CanvasViewport: { getScale: () => 1, scaleOf: () => 1, getOffset: () => ({ x: 0, y: 0, scale: 1 }) },
  ModePolicy,
  fitCardText: jest.fn(),
  isFromTextEntry: () => false,
  deepActiveElement: () => document.activeElement,
  MAX_LEN: 1000,
});

const NOTES_CSS = fs.readFileSync(path.join(__dirname, '../../styles/notes.css'), 'utf8');
const PAGER_CSS = fs.readFileSync(path.join(__dirname, '../../styles/scroll-pager.css'), 'utf8');

function pointer(type, { clientX = 0, clientY = 0, pointerId = 1, bubbles = true } = {}) {
  const e = new Event(type, { bubbles });
  Object.assign(e, { clientX, clientY, pointerId });
  return e;
}

function makeCard(id, x, y) {
  const el = document.createElement('div');
  el.className = 'tw-card';
  el.dataset.id = id;
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  return el;
}

beforeEach(() => {
  global.requestAnimationFrame = (cb) => { cb(0); return 0; };
  global.cancelAnimationFrame = () => {};
  setPos.mockClear();
  setTransforms.mockClear();
});

afterEach(() => {
  document.body.innerHTML = '';
  delete window.storageManager;
});

// ============================ A · 网格吸附 ============================

describe('A · 磁吸网格', () => {
  test('24px 刻度与底纹 CSS 世界格严格一致', () => {
    expect(GridSnap.STEP).toBe(24);
    expect(PAGER_CSS).toMatch(/background-size:\s*calc\(24px \* var\(--tw-bg-s, 1\)\)/);
  });

  test('snap：就近取整到 24px 世界格（含负坐标与零）', () => {
    expect(GridSnap.snap(0)).toBe(0);
    expect(GridSnap.snap(11)).toBe(0);
    expect(GridSnap.snap(13)).toBe(24);
    expect(GridSnap.snap(-11)).toBe(0);
    expect(GridSnap.snap(-13)).toBe(-24);
    expect(GridSnap.snap(335)).toBe(336);
  });

  test('groupDelta：以起手卡左上角为锚点，返回整组共享位移', () => {
    // 起手卡 (10,20)，拖 (+105,+107) → 落点 (115,127) → 吸到 (120,120)
    expect(GridSnap.groupDelta(105, 107, 10, 20)).toEqual({ dx: 110, dy: 100 });
  });

  test('档位策略：便签/写作两档提供磁吸网格，导图档不开放', () => {
    expect(ModePolicy.snapGrid('notes')).toBe(true);
    expect(ModePolicy.snapGrid('write')).toBe(true);
    expect(ModePolicy.snapGrid('mindmap')).toBe(false);
  });

  test('CanvasZoomUI：提供 onSnapGrid 才生成独立键，sync 驱动高亮与 title/aria', () => {
    const host = document.createElement('div');
    const ui = CanvasZoomUI.mount(host, {
      getView: () => ({ x: 0, y: 0, scale: 1 }),
      onSnapGrid: jest.fn(),
      isSnapGridActive: () => true,
    });
    const btn = ui.el.querySelector('.tw-zoom-snap');
    expect(btn).not.toBeNull();
    expect(btn.dataset.act).toBe('snap-grid');
    expect(btn.classList.contains('active')).toBe(true);
    expect(btn.getAttribute('aria-label')).toContain('开启');
    expect(btn.title).toContain('已开启');
    btn.click();
    expect(ui.el.querySelector('.tw-zoom-snap').dataset.act).toBe('snap-grid');

    const host2 = document.createElement('div');
    const ui2 = CanvasZoomUI.mount(host2, { getView: () => ({ x: 0, y: 0, scale: 1 }) });
    expect(ui2.el.querySelector('.tw-zoom-snap')).toBeNull();
  });

  test('Typewriter：独立开关翻转 + 持久化 typewriter:snapGrid + 读回', async () => {
    const putSetting = jest.fn();
    const getSetting = jest.fn(async (k) => (k === 'typewriter:snapGrid' ? true : null));
    window.storageManager = { putSetting, getSetting };
    const ctrl = Object.create(Typewriter);
    ctrl._snapGrid = false;
    ctrl._zoomUI = { sync: jest.fn() };
    ctrl._showScreenMsg = jest.fn();

    ctrl._toggleSnapGrid();
    expect(ctrl._snapGrid).toBe(true);
    expect(ctrl._zoomUI.sync).toHaveBeenCalledTimes(1);
    expect(putSetting).toHaveBeenCalledWith('typewriter:snapGrid', true);
    expect(ctrl._showScreenMsg.mock.calls[0][0]).toContain('24px');

    ctrl._snapGrid = false;
    await ctrl._loadSnapGrid();
    expect(ctrl._snapGrid).toBe(true);
    expect(ctrl._zoomUI.sync).toHaveBeenCalledTimes(2);
  });

  function makeDragCtrl(cards, { snapGrid = true, mode = 'notes' } = {}) {
    const canvas = document.createElement('div');
    document.body.appendChild(canvas);
    const notes = cards.map((c) => ({ id: c.dataset.id, x: parseFloat(c.style.left), y: parseFloat(c.style.top), text: 'x' }));
    const ctrl = {
      _canvas: canvas,
      _selected: new Set(cards),
      _notes: notes,
      _mode: mode,
      _snapGrid: snapGrid,
      _zTop: 0,
      _materialMarket: null,
      _linkLayer: null,
      _undoStack: { push: jest.fn() },
      _scheduleRenderLinks: jest.fn(),
      _measureCard: jest.fn(),
      _flushSave: jest.fn(),
      _scheduleSave: jest.fn(),
      _scheduleCull: jest.fn(),
      _pinOnly: jest.fn(),
      _invalidateGeo: jest.fn(),
    };
    return ctrl;
  }

  test('实时卡格：拖拽期每帧预览按 24px 量化，整组共享同一位移，松手与预览一致', () => {
    const c1 = makeCard('n1', 10, 20);
    const c2 = makeCard('n2', 103, 57);
    const ctrl = makeDragCtrl([c1, c2]);
    CardInteractions.startGroupDrag({ state: {}, ctrl }, pointer('pointerdown', { clientX: 100, clientY: 100 }), c1);
    // 原始 (+105,+107) → 起手卡落点 (115,127) → 实时卡到 (120,120)，共享 (110,100)
    document.dispatchEvent(pointer('pointermove', { clientX: 205, clientY: 207 }));
    expect(c1.style.getPropertyValue('--tw-drag-x')).toBe('110px');
    expect(c1.style.getPropertyValue('--tw-drag-y')).toBe('100px');
    expect(c2.style.getPropertyValue('--tw-drag-x')).toBe('110px');
    expect(c2.style.getPropertyValue('--tw-drag-y')).toBe('100px');

    // 小幅继续拖（+8,+3）未越过下一格 → 预览不动，这就是「顿挫」的卡位感
    document.dispatchEvent(pointer('pointermove', { clientX: 213, clientY: 210 }));
    expect(c1.style.getPropertyValue('--tw-drag-x')).toBe('110px');
    expect(c1.style.getPropertyValue('--tw-drag-y')).toBe('100px');

    // 再跨过下一格 → 一次跳一格
    document.dispatchEvent(pointer('pointermove', { clientX: 230, clientY: 210 }));
    expect(c1.style.getPropertyValue('--tw-drag-x')).toBe('134px');   // (10+130)=140 → 144 → 134
    expect(c1.style.getPropertyValue('--tw-drag-y')).toBe('100px');   // (20+110)=130 → 120 → 100

    document.dispatchEvent(pointer('pointerup', { clientX: 230, clientY: 210 }));
    // 起手卡 (10,20) + (134,100) = (144,120) → 144 是 24 的整数倍
    expect(c1.style.left).toBe('144px');
    expect(c1.style.top).toBe('120px');
    expect(c2.style.left).toBe('237px');   // 103 + 134
    expect(c2.style.top).toBe('157px');    // 57 + 100
    expect(setPos).toHaveBeenCalledWith(expect.any(Array), 'n1', 144, 120);
    expect(setPos).toHaveBeenCalledWith(expect.any(Array), 'n2', 237, 157);
  });

  test('原始指针位移不被吸附值污染：分两步拖与一步拖落位一致', () => {
    const one = makeCard('n1', 10, 20);
    const ctrlOne = makeDragCtrl([one]);
    CardInteractions.startGroupDrag({ state: {}, ctrl: ctrlOne }, pointer('pointerdown', { clientX: 100, clientY: 100 }), one);
    document.dispatchEvent(pointer('pointermove', { clientX: 205, clientY: 207 }));
    document.dispatchEvent(pointer('pointerup', { clientX: 205, clientY: 207 }));

    const two = makeCard('n2', 10, 20);
    const ctrlTwo = makeDragCtrl([two]);
    CardInteractions.startGroupDrag({ state: {}, ctrl: ctrlTwo }, pointer('pointerdown', { clientX: 100, clientY: 100 }), two);
    document.dispatchEvent(pointer('pointermove', { clientX: 140, clientY: 130 }));
    // 中途卡到 (48,48)，但原始 delta 仍是 (40,30)
    expect(two.style.getPropertyValue('--tw-drag-x')).toBe('38px');
    expect(two.style.getPropertyValue('--tw-drag-y')).toBe('28px');
    document.dispatchEvent(pointer('pointermove', { clientX: 205, clientY: 207 }));
    document.dispatchEvent(pointer('pointerup', { clientX: 205, clientY: 207 }));
    expect(two.style.left).toBe(one.style.left);
    expect(two.style.top).toBe(one.style.top);
  });

  test('开关关：即使三档都支持也不吸附', () => {
    const c1 = makeCard('n1', 10, 20);
    const ctrlOff = makeDragCtrl([c1], { snapGrid: false });
    CardInteractions.startGroupDrag({ state: {}, ctrl: ctrlOff }, pointer('pointerdown', { clientX: 100, clientY: 100 }), c1);
    document.dispatchEvent(pointer('pointermove', { clientX: 205, clientY: 207 }));
    document.dispatchEvent(pointer('pointerup', { clientX: 205, clientY: 207 }));
    expect(c1.style.left).toBe('115px');
    expect(c1.style.top).toBe('127px');

    // 写作档同样生效：开启后吸附到 24px 世界格
    const c2 = makeCard('n2', 10, 20);
    const ctrlWrite = makeDragCtrl([c2], { snapGrid: true, mode: 'write' });
    CardInteractions.startGroupDrag({ state: {}, ctrl: ctrlWrite }, pointer('pointerdown', { clientX: 100, clientY: 100 }), c2);
    document.dispatchEvent(pointer('pointermove', { clientX: 205, clientY: 207 }));
    document.dispatchEvent(pointer('pointerup', { clientX: 205, clientY: 207 }));
    expect(c2.style.left).toBe('120px');
    expect(c2.style.top).toBe('120px');
  });

  test('无快捷键：文档 keydown 上不绑定 Alt 吸附临时切换', () => {
    const src = fs.readFileSync(path.join(__dirname, '../handlers/features/gridSnap.js'), 'utf8');
    const zoomSrc = fs.readFileSync(path.join(__dirname, '../services/CanvasZoomUI.js'), 'utf8');
    expect(src).not.toMatch(/altKey/);
    expect(zoomSrc).toMatch(/tw-zoom-snap/);
  });
});

// ============================ C · 五项对齐 ============================

describe('C · 一键对齐五项', () => {
  const sample = [
    { id: 'a', x: 10, y: 100 },
    { id: 'b', x: 130, y: 40 },
    { id: 'c', x: 310, y: 220 },
  ];

  test('compute：左对齐 / 顶对齐', () => {
    const left = SelectionAlign.compute(sample, 'left');
    expect(left.get('a')).toEqual({ x: 10, y: 100 });
    expect(left.get('b')).toEqual({ x: 10, y: 40 });
    expect(left.get('c')).toEqual({ x: 10, y: 220 });

    const top = SelectionAlign.compute(sample, 'top');
    expect(top.get('a')).toEqual({ x: 10, y: 40 });
    expect(top.get('b')).toEqual({ x: 130, y: 40 });
    expect(top.get('c')).toEqual({ x: 310, y: 40 });
  });

  test('compute：右对齐（按含缩放的卡片宽度，y 不变）', () => {
    const cards = [
      { id: 'a', x: 10, y: 100, w: 340 },
      { id: 'b', x: 130, y: 40, w: 510 },     // 缩放 1.5 倍：右边缘 640 为组内最右
      { id: 'c', x: 310, y: 220, w: 272 },    // 缩放 0.8 倍
    ];
    const right = SelectionAlign.compute(cards, 'right');
    expect(right.get('a')).toEqual({ x: 300, y: 100 });
    expect(right.get('b')).toEqual({ x: 130, y: 40 });
    expect(right.get('c')).toEqual({ x: 368, y: 220 });
    // 三张卡右边缘严格相等
    cards.forEach((c) => {
      const p = right.get(c.id);
      expect(p.x + c.w).toBe(640);
    });
  });

  test('compute：水平等距 / 垂直等距（两端不动，中间等分）', () => {
    const h = SelectionAlign.compute(sample, 'hdistribute');
    expect(h.get('a')).toEqual({ x: 10, y: 100 });
    expect(h.get('b')).toEqual({ x: 160, y: 40 });   // 10 + 300/2
    expect(h.get('c')).toEqual({ x: 310, y: 220 });

    const v = SelectionAlign.compute([...sample, { id: 'd', x: 50, y: 130 }], 'vdistribute');
    expect(v.get('b').y).toBe(40);
    expect(v.get('a').y).toBe(100);                  // 40 + 180/3
    expect(v.get('d').y).toBe(160);                  // 40 + 360/3
    expect(v.get('c').y).toBe(220);
  });

  test('compute：水平居中 / 垂直居中 / 底端对齐（OB 同款选区中线基准）', () => {
    const cards = [
      { id: 'a', x: 0, y: 10, w: 100, h: 80 },
      { id: 'b', x: 200, y: 50, w: 200, h: 40 },
    ];
    // 选区 x∈[0,400] 中线 200；y∈[10,90] 中线 50；底边 90
    const hc = SelectionAlign.compute(cards, 'hcenter');
    expect(hc.get('a').x).toBe(150);
    expect(hc.get('b').x).toBe(100);
    const vc = SelectionAlign.compute(cards, 'vcenter');
    expect(vc.get('a').y).toBe(10);
    expect(vc.get('b').y).toBe(30);
    const bt = SelectionAlign.compute(cards, 'bottom');
    expect(bt.get('a').y).toBe(10);
    expect(bt.get('b').y).toBe(50);
  });

  test('compute：横向分布 / 纵向分布按等分间隙（OB/Figma 口径），非等分坐标', () => {
    const cards = [
      { id: 'a', x: 0, y: 0, w: 100, h: 50 },
      { id: 'b', x: 100, y: 0, w: 200, h: 50 },
      { id: 'c', x: 600, y: 0, w: 100, h: 50 },
    ];
    const h = SelectionAlign.compute(cards, 'hdistribute');
    // 总跨度 700、卡宽和 400 → 两段间隙各 150；b 起点 = 100 + 150 = 250
    expect(h.get('a').x).toBe(0);
    expect(h.get('b').x).toBe(250);
    expect(h.get('c').x).toBe(600);
    const v = SelectionAlign.compute([
      { id: 'a', x: 0, y: 0, w: 100, h: 40 },
      { id: 'b', x: 0, y: 100, w: 100, h: 120 },
      { id: 'c', x: 0, y: 400, w: 100, h: 60 },
    ], 'vdistribute');
    // 总跨度 460、卡高和 220 → 间隙各 120；b 起点 = 40 + 120 = 160
    expect(v.get('a').y).toBe(0);
    expect(v.get('b').y).toBe(160);
    expect(v.get('c').y).toBe(400);
  });

  test('compute：按行/按列/按网格排列，只改位置不改尺寸，保留原有顺序', () => {
    const cards = [
      { id: 'a', x: 300, y: 0, w: 100, h: 60 },
      { id: 'b', x: 0, y: 200, w: 80, h: 80 },
      { id: 'c', x: 100, y: 100, w: 120, h: 50 },
    ];
    const row = SelectionAlign.compute(cards, 'row');
    expect(row.get('b')).toEqual({ x: 0, y: 0 });
    expect(row.get('c')).toEqual({ x: 104, y: 0 });
    expect(row.get('a')).toEqual({ x: 248, y: 0 });
    const col = SelectionAlign.compute(cards, 'col');
    expect(col.get('a')).toEqual({ x: 0, y: 0 });
    expect(col.get('c')).toEqual({ x: 0, y: 84 });
    expect(col.get('b')).toEqual({ x: 0, y: 158 });
    const grid = SelectionAlign.compute(cards, 'grid');
    expect(grid.size).toBe(3);
    // 列数 ceil(sqrt(3))=2，按 y 排序 [a(y=0), c(y=100), b(y=200)] → 第一行 a,c；第二行 b
    expect(grid.get('a')).toEqual({ x: 0, y: 0 });
    expect(grid.get('c')).toEqual({ x: 124, y: 0 });
    expect(grid.get('b')).toEqual({ x: 0, y: 84 });
  });

  test('compute：少于 2 项或未知动作返回空 Map', () => {
    expect(SelectionAlign.compute(sample.slice(0, 1), 'left').size).toBe(0);
    expect(SelectionAlign.compute(sample, 'center').size).toBe(0);
  });

  function makeAlignCtrl(mode = 'notes') {
    const c1 = makeCard('a', 10, 100);
    const c2 = makeCard('b', 130, 40);
    const c3 = makeCard('c', 310, 220);
    const sticker = document.createElement('div');
    sticker.className = 'bm-sticker';
    const ctrl = {
      _canvas: document.createElement('div'),
      _selected: new Set([c1, c2, c3, sticker]),
      _notes: sample.map((s) => Object.assign({}, s, { text: 'x' })),
      _mode: mode,
      _undoStack: { push: jest.fn() },
      _invalidateGeo: jest.fn(),
      _linkLayer: { render: jest.fn() },
      _flushSave: jest.fn(),
      _updateSelBar: jest.fn(),
      _updateSelBoxAt: jest.fn(),
    };
    return { ctrl, cards: [c1, c2, c3], sticker };
  }

  test('apply：一次撤销 + 单趟 setTransforms + 两趟 DOM + 贴纸不参与', () => {
    const { ctrl, cards } = makeAlignCtrl();
    const ok = SelectionAlign.apply({ state: {}, ctrl }, 'left');
    expect(ok).toBe(true);
    expect(ctrl._undoStack.push).toHaveBeenCalledTimes(1);
    expect(setTransforms).toHaveBeenCalledTimes(1);
    expect(cards.map((c) => c.style.left)).toEqual(['10px', '10px', '10px']);
    expect(cards.map((c) => c.style.top)).toEqual(['100px', '40px', '220px']);
    expect(ctrl._invalidateGeo).toHaveBeenCalledTimes(3);
    expect(ctrl._linkLayer.render).toHaveBeenCalledTimes(1);
    expect(ctrl._flushSave).toHaveBeenCalledTimes(1);
    expect(ctrl._updateSelBar).toHaveBeenCalledTimes(1);
    expect(ctrl._updateSelBoxAt).toHaveBeenCalledTimes(1);
    expect(ctrl._updateSelBoxAt.mock.calls[0][0].minX).toBe(10);
  });

  test('apply：右对齐取几何缓存宽度（含 zoom），只改 x/y 不动缩放', () => {
    const { ctrl, cards } = makeAlignCtrl();
    ctrl._notes = ctrl._notes.map((n) => (n.id === 'b' ? Object.assign({}, n, { zoom: 1.5 }) : n));
    // _geo.w = 340 * zoom（ViewportCuller.measureCard 的 offsetWidth 口径）
    ctrl._geo = new Map([
      ['a', { w: 340 }],
      ['b', { w: 510 }],
      ['c', { w: 272 }],
    ]);
    expect(SelectionAlign.apply({ state: {}, ctrl }, 'right')).toBe(true);
    expect(cards.map((c) => c.style.left)).toEqual(['300px', '130px', '368px']);
    expect(cards.map((c) => c.style.top)).toEqual(['100px', '40px', '220px']);
    const tr = setTransforms.mock.calls[0][1];
    expect(Array.from(tr.values()).every((t) => t.zoom === undefined)).toBe(true);
    expect(ctrl._notes.find((n) => n.id === 'b').zoom).toBe(1.5);
    // 选区框跟随到新的右边界 640
    expect(ctrl._updateSelBoxAt.mock.calls[0][0].maxX).toBe(640);
  });

  test('apply：已经对齐时是干净的 no-op（不入撤销栈）', () => {
    const { ctrl } = makeAlignCtrl();
    expect(SelectionAlign.apply({ state: {}, ctrl }, 'left')).toBe(true);
    ctrl._undoStack.push.mockClear();
    setTransforms.mockClear();
    expect(SelectionAlign.apply({ state: {}, ctrl }, 'left')).toBe(false);
    expect(ctrl._undoStack.push).not.toHaveBeenCalled();
    expect(setTransforms).not.toHaveBeenCalled();
  });

  test('选区条：五项菜单存在，便签/写作均显示，<2 张隐藏并收起菜单', () => {
    for (const mode of ['notes', 'write']) {
      const { ctrl, cards } = makeAlignCtrl(mode);
      const Type = Object.create(Typewriter);
      Type._state = {};
      Type._canvas = ctrl._canvas;
      Type._selected = ctrl._selected;
      Type._mode = mode;
      Type._notes = ctrl._notes;
      Type._undoStack = ctrl._undoStack;
      Type._invalidateGeo = ctrl._invalidateGeo;
      Type._linkLayer = ctrl._linkLayer;
      Type._flushSave = ctrl._flushSave;
      Type._showScreenMsg = jest.fn();
      Type._selOverlayZ = () => 9000;
      Type._updateSelBox = jest.fn();
      Type._noteIndex = () => null;
      ctrl._canvas.appendChild(Type._ensureSelBar());
      Type._updateSelBar();
      const bar = Type._selBarEl;
      const alignBtn = bar.querySelector('.tw-sel-align');
      const menu = bar.querySelector('.tw-sel-align-menu');
      expect(alignBtn.style.display).toBe('');
      expect(Array.from(menu.querySelectorAll('button[data-align]')).map((b) => b.dataset.align))
        .toEqual(['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom', 'row', 'col', 'grid', 'hdistribute', 'vdistribute']);
      expect(Array.from(menu.querySelectorAll('button[data-align]')).map((b) => b.textContent))
        .toEqual(['左对齐', '水平居中', '右对齐', '顶端对齐', '垂直居中', '底端对齐', '按行排列', '按列排列', '按网格排列', '横向分布', '纵向分布']);
      expect(menu.querySelectorAll('.tw-sel-align-sep')).toHaveLength(3);

      // 打开菜单、点「顶对齐」→ 执行并收起
      alignBtn.click();
      expect(menu.classList.contains('is-on')).toBe(true);
      menu.querySelector('[data-align="top"]').click();
      expect(menu.classList.contains('is-on')).toBe(false);
      expect(cards.map((c) => c.style.top)).toEqual(['40px', '40px', '40px']);

      // 菜单内「右对齐」同样直达 SelectionAlign.apply
      Type._geo = new Map([['a', { w: 340 }], ['b', { w: 510 }], ['c', { w: 272 }]]);
      menu.querySelector('[data-align="right"]').click();
      expect(cards.map((c) => c.style.left)).toEqual(['300px', '130px', '368px']);

      // 选中不足 2 张 → 隐藏
      Type._selected = new Set([cards[0]]);
      Type._updateSelBar();
      expect(alignBtn.style.display).toBe('none');
      Type._closeSelAlignMenu();
      if (Type._selAlignDocOff) Type._selAlignDocOff();
      if (Type._selAlignKeyOff) Type._selAlignKeyOff();
    }
  });

  test('Shadow DOM 回归：菜单内 composed pointerdown 不被 retarget 误关，点击照常生效', () => {
    // 本测试把画布挂进 shadow root（isConnected=true），同步 rAF 桩会在 _tickSelBar 收尾窗口内递归，
    // 这里用不立即回调的桩（真实浏览器是异步帧）。
    global.requestAnimationFrame = () => 0;
    global.cancelAnimationFrame = () => {};
    const { ctrl, cards } = makeAlignCtrl('notes');
    const host = document.createElement('div');
    host.id = 'bamboo-shadow-host';
    document.body.appendChild(host);
    const sr = host.attachShadow({ mode: 'open' });
    sr.appendChild(ctrl._canvas);
    const Type = Object.create(Typewriter);
    Object.assign(Type, {
      _state: {}, _canvas: ctrl._canvas, _selected: ctrl._selected, _mode: 'notes',
      _notes: ctrl._notes, _undoStack: ctrl._undoStack, _invalidateGeo: ctrl._invalidateGeo,
      _linkLayer: ctrl._linkLayer, _flushSave: ctrl._flushSave, _showScreenMsg: jest.fn(),
      _selOverlayZ: () => 9000, _updateSelBox: jest.fn(), _noteIndex: () => null,
    });
    ctrl._canvas.appendChild(Type._ensureSelBar());
    Type._updateSelBar();
    const bar = Type._selBarEl;
    const menu = bar.querySelector('.tw-sel-align-menu');
    const item = menu.querySelector('[data-align="left"]');
    // 打开菜单
    bar.querySelector('.tw-sel-align').click();
    expect(menu.classList.contains('is-on')).toBe(true);
    // document capture 阶段：shadow 内事件被 retarget 成 host，但 composedPath 仍含 bar
    const down = new Event('pointerdown', { bubbles: true, composed: true });
    Object.assign(down, { clientX: 0, clientY: 0, pointerId: 1 });
    item.dispatchEvent(down);
    expect(menu.classList.contains('is-on')).toBe(true);
    // 真实 click 能落到菜单项并执行对齐
    item.click();
    expect(cards.map((c) => c.style.left)).toEqual(['10px', '10px', '10px']);
    expect(menu.classList.contains('is-on')).toBe(false);
    // 点 shadow 外仍收起
    bar.querySelector('.tw-sel-align').click();
    document.body.dispatchEvent(pointer('pointerdown', { bubbles: true }));
    expect(menu.classList.contains('is-on')).toBe(false);
    Type._closeSelAlignMenu();
    if (Type._selAlignDocOff) Type._selAlignDocOff();
    if (Type._selAlignKeyOff) Type._selAlignKeyOff();
  });

  test('菜单收起：Escape 与点外部', () => {
    const { ctrl } = makeAlignCtrl('notes');
    const Type = Object.create(Typewriter);
    Type._state = {};
    Type._canvas = ctrl._canvas;
    Type._selected = ctrl._selected;
    Type._mode = 'notes';
    Type._notes = ctrl._notes;
    Type._undoStack = ctrl._undoStack;
    Type._invalidateGeo = ctrl._invalidateGeo;
    Type._linkLayer = ctrl._linkLayer;
    Type._flushSave = ctrl._flushSave;
    Type._showScreenMsg = jest.fn();
    Type._selOverlayZ = () => 9000;
    Type._updateSelBox = jest.fn();
    Type._noteIndex = () => null;
    ctrl._canvas.appendChild(Type._ensureSelBar());
    Type._updateSelBar();
    const menu = Type._selBarEl.querySelector('.tw-sel-align-menu');
    Type._selBarEl.querySelector('.tw-sel-align').click();
    expect(menu.classList.contains('is-on')).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menu.classList.contains('is-on')).toBe(false);
    Type._selBarEl.querySelector('.tw-sel-align').click();
    document.body.dispatchEvent(pointer('pointerdown', { clientX: 0, clientY: 0 }));
    expect(menu.classList.contains('is-on')).toBe(false);
    Type._closeSelAlignMenu();
    if (Type._selAlignDocOff) Type._selAlignDocOff();
    if (Type._selAlignKeyOff) Type._selAlignKeyOff();
  });

  test('菜单 CSS 使用已登记的选区条浮层语言', () => {
    expect(NOTES_CSS).toMatch(/\.tw-sel-align-menu\s*\{[^}]*position:\s*absolute/);
    expect(NOTES_CSS).toMatch(/\.tw-sel-align-menu\.is-on\s*\{\s*display:\s*flex/);
  });
});

describe('缩放条按钮按档位显隐（便签档专属）', () => {
  const { ModeController } = loadModule('handlers/features/ModeController.js', ['ModeController'], {
    ModePolicy,
    META_IDS: ['#twMetaNotes', '#twMetaWrite', '#twMetaMindmap'],
  });

  function makeChromeCtrl(mode) {
    const root = document.createElement('div');
    const zoomBar = document.createElement('div');
    zoomBar.className = 'tw-zoom-bar';
    ['tw-zoom-market', 'tw-zoom-goalplan', 'tw-zoom-snap', 'tw-zoom-snap-objects', 'tw-zoom-tint', 'tw-zoom-link-toggle', 'tw-zoom-order']
      .forEach((cls) => {
        const b = document.createElement('button');
        b.className = 'tw-zoom-btn ' + cls;
        zoomBar.appendChild(b);
      });
    root.appendChild(zoomBar);
    return {
      _el: root, _mode: mode, _draft: {}, _notes: [], _links: [],
      _ensureDocCorner: jest.fn(), _closeCardSearch: jest.fn(), _syncDecoLayer: jest.fn(),
      _refreshDocBtnLabel: jest.fn(), _refreshScreenMeta: jest.fn(),
    };
  }

  test('applyModeChrome：goalplan 仅便签档可见，snap 与 snap-objects 便签/写作可见、导图隐藏', () => {
    for (const mode of ['notes', 'write', 'mindmap']) {
      const ctrl = makeChromeCtrl(mode);
      ModeController.applyModeChrome({ state: {}, ctrl });
      expect(ctrl._el.querySelector('.tw-zoom-goalplan').hidden).toBe(mode !== 'notes');
      expect(ctrl._el.querySelector('.tw-zoom-snap').hidden).toBe(mode === 'mindmap');
      expect(ctrl._el.querySelector('.tw-zoom-snap-objects').hidden).toBe(mode === 'mindmap');
    }
  });

  test('CSS 显式兜底 [hidden]：压过 .tw-zoom-bar button 的 display:inline-flex', () => {
    const st = document.createElement('style');
    st.textContent = NOTES_CSS;
    document.head.appendChild(st);
    try {
      const bar = document.createElement('div');
      bar.className = 'tw-zoom-bar';
      ['tw-zoom-goalplan', 'tw-zoom-snap', 'tw-zoom-snap-objects'].forEach((cls) => {
        const b = document.createElement('button');
        b.className = 'tw-zoom-btn ' + cls;
        b.hidden = true;
        bar.appendChild(b);
      });
      document.body.appendChild(bar);
      expect(window.getComputedStyle(bar.querySelector('.tw-zoom-goalplan')).display).toBe('none');
      expect(window.getComputedStyle(bar.querySelector('.tw-zoom-snap')).display).toBe('none');
      expect(window.getComputedStyle(bar.querySelector('.tw-zoom-snap-objects')).display).toBe('none');
    } finally {
      st.remove();
      document.body.innerHTML = '';
    }
  });
});

describe('WritingDoc.setTransforms 可选字段契约', () => {
  test('只传 x/y 时保留卡片原有 zoom（一键对齐不得把缩放重置为 100%）', () => {
    const { WritingDoc } = loadModule('handlers/features/writingDoc.js', ['WritingDoc'], {});
    const notes = [{ id: 'a', x: 10, y: 20, zoom: 1.6 }, { id: 'b', x: 90, y: 40, zoom: 0.8 }];
    const tr = new Map([['a', { x: 10, y: 20 }], ['b', { x: 10, y: 40 }]]);
    const out = WritingDoc.setTransforms(notes, tr);
    expect(out.find((n) => n.id === 'a').zoom).toBe(1.6);
    expect(out.find((n) => n.id === 'b').zoom).toBe(0.8);
    expect(out.find((n) => n.id === 'b').x).toBe(10);
    // 传 zoom 时仍照常钳制
    const out2 = WritingDoc.setTransforms(notes, new Map([['a', { x: 0, y: 0, zoom: 99 }]]));
    expect(out2.find((n) => n.id === 'a').zoom).toBe(WritingDoc._clampZoom(99));
  });
});
