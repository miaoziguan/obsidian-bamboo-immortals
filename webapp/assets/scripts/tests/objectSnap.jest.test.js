/**
 * 对齐物体（OB Canvas 同款智能参考线，默认关）回归锁。
 *
 * 覆盖：15 屏幕 px 阈值、四角+中心吸附点、双轴独立最近匹配、按轴与磁吸网格互补、
 * 默认关不影响既有拖拽、独立开关与持久化、参考线 SVG 绘制与清理、两档显隐与 CSS [hidden] 兜底。
 */
const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils.js');

const { ObjectSnap } = loadModule('handlers/features/objectSnap.js', ['ObjectSnap'], {});
const { GridSnap } = loadModule('handlers/features/gridSnap.js', ['GridSnap'], {});
const { ModePolicy } = loadModule('handlers/features/modePolicy.js', ['ModePolicy'], {});
const { CanvasZoomUI } = loadModule('services/CanvasZoomUI.js', ['CanvasZoomUI'], {
  CanvasViewport: { scaleOf: () => 1 },
});
const { TypewriterFeature: Typewriter } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], {});
const { ModeController } = loadModule('handlers/features/ModeController.js', ['ModeController'], {});

const setPos = jest.fn((notes, id, x, y) => notes.map((n) => (n.id === id ? Object.assign({}, n, { x, y }) : n)));
const { CardInteractions } = loadModule('handlers/features/CardInteractions.js', ['CardInteractions'], {
  WritingDoc: { setPos, setText: jest.fn(), setOrder: jest.fn(), orderIds: jest.fn(() => []), selectionChained: () => false },
  CanvasViewport: { getScale: () => 1, scaleOf: () => 1, getOffset: () => ({ x: 0, y: 0, scale: 1 }) },
  ModePolicy,
  fitCardText: jest.fn(),
  isFromTextEntry: () => false,
  deepActiveElement: () => document.activeElement,
  MAX_LEN: 1000,
});

const NOTES_CSS = fs.readFileSync(path.join(__dirname, '../../styles/notes.css'), 'utf8');

function pointer(type, { clientX = 0, clientY = 0, pointerId = 1 } = {}) {
  const e = new Event(type, { bubbles: true });
  Object.assign(e, { clientX, clientY, pointerId });
  return e;
}

function makeCard(id, x, y, w = 250, h = 100) {
  const el = document.createElement('div');
  el.className = 'tw-card';
  el.dataset.id = id;
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  el.offsetWidth = w;
  el.offsetHeight = h;
  return el;
}

beforeEach(() => {
  global.requestAnimationFrame = (cb) => { cb(0); return 0; };
  global.cancelAnimationFrame = () => {};
  setPos.mockClear();
});

afterEach(() => {
  document.body.innerHTML = '';
  delete window.storageManager;
});

describe('对齐物体 · 纯几何（OB Canvas 同款）', () => {
  test('阈值 15 屏幕 px，按画布缩放折算世界坐标', () => {
    expect(ObjectSnap.DISTANCE).toBe(15);
    expect(ObjectSnap.threshold(1)).toBe(15);
    expect(ObjectSnap.threshold(0.5)).toBe(30);
    expect(ObjectSnap.threshold(2)).toBe(8);
  });

  test('pointsOf：包围盒四角 + 中心 5 点；collect 去重', () => {
    const pts = ObjectSnap.pointsOf({ x: 10, y: 20, w: 250, h: 100 });
    expect(pts).toEqual([
      { x: 10, y: 20 }, { x: 10, y: 120 }, { x: 260, y: 20 }, { x: 260, y: 120 }, { x: 135, y: 70 },
    ]);
    expect(ObjectSnap.collect([{ x: 10, y: 20, w: 250, h: 100 }])).toHaveLength(5);
    expect(ObjectSnap.collect([
      { x: 10, y: 20, w: 250, h: 100 },
      { x: 10, y: 20, w: 250, h: 100 },
    ])).toHaveLength(5);
  });

  test('compute：单轴吸附到最近边，并给出只覆盖命中范围的参考线', () => {
    const moving = [{ x: 160, y: 0, w: 250, h: 100 }];   // 右边缘 410，离 B 左 420 仅 10px
    const targets = [{ x: 420, y: 190, w: 250, h: 100 }];
    const r = ObjectSnap.compute(moving, targets, 15, true, true);
    // y 轴最近差 90（A 底 100 ↔ B 顶 190）→ 超 15 不吸；x 轴 A 右 410 ↔ B 左 420 = 10
    expect(r.snappedX).toBe(true);
    expect(r.dx).toBe(10);          // 410 + 10 = 420
    expect(r.snappedY).toBe(false);
    expect(r.dy).toBe(0);
    expect(r.guides).toHaveLength(1);
    // 匹配组含 A 右边缘全部点（y=0/50/100）+ B 左边两点（y=190/290），线覆盖这些点范围
    expect(r.guides[0]).toMatchObject({ axis: 'x', coord: 420, from: 0, to: 290 });
  });

  test('compute：阈值内双轴同时吸附，中心可吸边（roles: any）', () => {
    const moving = [{ x: 160, y: 0, w: 250, h: 100 }];
    const targets = [{ x: 420, y: 40, w: 250, h: 100 }];
    const r = ObjectSnap.compute(moving, targets, 45, true, true);
    expect(r.snappedX).toBe(true);
    expect(r.snappedY).toBe(true);
    expect(r.guides.length).toBeGreaterThanOrEqual(2);
    expect(r.guides.some((g) => g.axis === 'x' && g.coord === 420)).toBe(true);
    expect(r.guides.some((g) => g.axis === 'y' && g.coord === 40)).toBe(true);
  });

  test('compute：超出阈值 / 无候选 / 禁止轴时均不吸附', () => {
    const moving = [{ x: 0, y: 0, w: 250, h: 100 }];
    const targets = [{ x: 900, y: 900, w: 250, h: 100 }];
    expect(ObjectSnap.compute(moving, targets, 15, true, true).guides).toEqual([]);
    expect(ObjectSnap.compute(moving, [], 15, true, true).dx).toBe(0);
    const near = ObjectSnap.compute(moving, [{ x: 420, y: 40, w: 250, h: 100 }], 15, false, false);
    expect(near.snappedX).toBe(false);
    expect(near.snappedY).toBe(false);
    expect(near.dx).toBe(0);
  });

  test('多选时每个选中对象的吸附点都参与（OB Tu 口径，非选区并集单点）', () => {
    const moving = [
      { x: 0, y: 0, w: 100, h: 100 },
      { x: 300, y: 0, w: 100, h: 100 },
    ];
    const targets = [{ x: 412, y: 0, w: 100, h: 100 }];
    const r = ObjectSnap.compute(moving, targets, 15, true, false);
    // 第二张卡右边缘 400 → 412，delta +12；第一张卡最右 100 无邻近目标
    expect(r.snappedX).toBe(true);
    expect(r.dx).toBe(12);
  });

  test('snapResize：缩放活动边吸附到目标点并输出参考线，固定锚点不移动', () => {
    const box = { x: 0, y: 0, w: 188, h: 80 };
    const targets = [{ x: 200, y: 0, w: 100, h: 100 }];
    const r = ObjectSnap.snapResize(box, targets, 15, { anchorX: 'left', anchorY: 'top' });
    expect(r.snappedX).toBe(true);
    expect(r.snappedY).toBe(false);
    expect(r.dx).toBe(12);
    expect(r.w).toBe(200);
    expect(r.h).toBe(80);
    expect(r.guides).toHaveLength(1);
    expect(r.guides[0]).toMatchObject({ axis: 'x', coord: 200 });
    expect(r.guides[0].points.length).toBeGreaterThan(0);
  });

  test('snapResize：固定右下角时向左上缩放，等比只取偏差更小的单轴', () => {
    const targets = [{ x: 0, y: 0, w: 100, h: 100 }];
    const r = ObjectSnap.snapResize({ x: 8, y: 0, w: 100, h: 104 }, targets, 15,
      { anchorX: 'right', anchorY: 'bottom', ratioLocked: true });
    // 活动左边缘距目标 x=0 差 8，活动上边缘距目标 y=0 差 0 → 等比只取 Y 轴
    expect(r.snappedY).toBe(true);
    expect(r.snappedX).toBe(false);
    expect(r.h).toBe(104);
    expect(r.guides).toHaveLength(1);
    expect(r.guides[0].axis).toBe('y');
  });

  test('targetsOf：排除操作对象与依附贴纸，包含自由贴纸', () => {
    const elA = makeCard('a', 0, 0);
    const elB = makeCard('b', 300, 0);
    const free = { el: { style: {} }, parentId: null, x: 500, y: 10, w: 80, h: 80 };
    const attached = { el: { style: {} }, parentId: 'a', x: 5, y: 5, w: 20, h: 20 };
    const ctrl = {
      _state: { mountedCards: new Map([['a', elA], ['b', elB]]) },
      _geo: { get: (id) => ({ x: id === 'a' ? 0 : 300, y: 0, w: 100, h: 100 }) },
      _materialMarket: { _canvasStickers: [free, attached] },
    };
    const out = ObjectSnap.targetsOf(ctrl, new Set(['a']));
    expect(out).toHaveLength(2);
    expect(out.map((b) => b.x).sort((a, b) => a - b)).toEqual([300, 500]);
  });

  test('targetsOf：带 region 时补入离屏近邻卡片（SpatialIndex 限缩），排除远处卡片', () => {
    const elB = makeCard('b', 300, 0);
    const ctrl = {
      _state: { mountedCards: new Map([['b', elB]]) },
      _geo: {
        get: (id) => ({ a: { x: 0, y: 0, w: 100, h: 100 }, b: { x: 300, y: 0, w: 100, h: 100 },
          offNear: { x: 500, y: 0, w: 100, h: 100 }, offFar: { x: 9000, y: 0, w: 100, h: 100 } })[id] || null,
        forEach: (fn) => Object.entries({ a: { x: 0, y: 0, w: 100, h: 100 }, b: { x: 300, y: 0, w: 100, h: 100 },
          offNear: { x: 500, y: 0, w: 100, h: 100 }, offFar: { x: 9000, y: 0, w: 100, h: 100 } })
          .forEach(([id, g]) => fn(g, id)),
      },
      _spatial: { queryRect: (x0, y0, x1, y1) => new Set(
        ['b', 'offNear', 'offFar'].filter((id) => {
          const g = ctrl._geo.get(id);
          return g.x + g.w >= x0 && g.x <= x1 && g.y + g.h >= y0 && g.y <= y1;
        })
      ) },
    };
    const out = ObjectSnap.targetsOf(ctrl, new Set(['a']), null, ObjectSnap.regionOf({ x: 0, y: 0, w: 100, h: 100 }, 600));
    expect(out.map((b) => b.x).sort((a, b) => a - b)).toEqual([300, 500]);
  });
});

describe('对齐物体 · 拖拽接入与按轴互补', () => {
  function makeDragCtrl({ snapObjects = false, snapGrid = false, mode = 'notes' } = {}) {
    const c1 = makeCard('a', 10, 100);
    const c2 = makeCard('b', 430, 40);
    const ctrl = {
      _canvas: document.createElement('div'),
      _selected: new Set([c1]),
      _notes: [
        { id: 'a', x: 10, y: 100, w: 250, h: 100, text: 'A' },
        { id: 'b', x: 430, y: 40, w: 250, h: 100, text: 'B' },
      ],
      _geo: new Map([
        ['a', { x: 10, y: 100, w: 250, h: 100, rot: 0 }],
        ['b', { x: 430, y: 40, w: 250, h: 100, rot: 0 }],
      ]),
      _state: { mountedCards: new Map([['a', c1], ['b', c2]]) },
      _mode: mode,
      _snapObjects: snapObjects,
      _snapGrid: snapGrid,
      _undoStack: { push: jest.fn() },
      _linkLayer: { render: jest.fn() },
      _showSnapGuides: jest.fn(),
      _hideSnapGuides: jest.fn(),
      _scheduleRenderLinks: jest.fn(),
      _scheduleSave: jest.fn(),
      _scheduleCull: jest.fn(),
      _measureCard: jest.fn(),
      _cardGestureCancel: null,
    };
    document.body.appendChild(ctrl._canvas);
    ctrl._canvas.append(c1, c2);
    return { ctrl, c1, c2 };
  }

  function dragCard(ctrl, c, dx, dy, type = 'pointerup') {
    CardInteractions.startGroupDrag({ state: ctrl._state, ctrl }, pointer('pointerdown', { clientX: 0, clientY: 0 }), c);
    document.dispatchEvent(pointer('pointermove', { clientX: dx, clientY: dy }));
    document.dispatchEvent(pointer(type, { clientX: dx, clientY: dy }));
  }

  test('默认关：靠近另一张卡也不吸附、不画参考线，不影响既有拖拽手感', () => {
    const { ctrl, c1 } = makeDragCtrl();
    // a 右 260，b 左 430；拖 162 → 右 422（离 b 左 8px，阈值内）
    dragCard(ctrl, c1, 162, -60);
    expect(ctrl._notes.find((n) => n.id === 'a').x).toBe(172);
    expect(ctrl._showSnapGuides).not.toHaveBeenCalled();
  });

  test('开对齐物体：15px 内吸附到另一张卡的边并逐帧画参考线，松手清理', () => {
    const { ctrl, c1 } = makeDragCtrl({ snapObjects: true });
    CardInteractions.startGroupDrag({ state: ctrl._state, ctrl }, pointer('pointerdown', { clientX: 0, clientY: 0 }), c1);
    document.dispatchEvent(pointer('pointermove', { clientX: 162, clientY: -60 }));
    expect(ctrl._showSnapGuides).toHaveBeenCalled();
    expect(ctrl._showSnapGuides.mock.calls[0][0].length).toBeGreaterThan(0);
    expect(c1.style.getPropertyValue('--tw-drag-x')).toBe('170px');   // 260+170 = 430 = b 左
    document.dispatchEvent(pointer('pointerup', { clientX: 162, clientY: -60 }));
    expect(ctrl._notes.find((n) => n.id === 'a').x).toBe(180);
    expect(ctrl._hideSnapGuides).toHaveBeenCalledTimes(1);
  });

  test('纯垂直拖动时另一轴（X）仍可吸附到邻近物体（OB 双轴独立口径）', () => {
    const { ctrl, c1 } = makeDragCtrl({ snapObjects: true });
    // 把 b 挪到 x=270：a 右缘 260 距其左缘 10px（阈值 15 内）
    ctrl._notes[1].x = 270;
    ctrl._geo.get('b').x = 270;
    dragCard(ctrl, c1, 0, 20);   // dx=0 纯垂直拖动
    expect(ctrl._showSnapGuides).toHaveBeenCalled();
    expect(ctrl._notes.find((n) => n.id === 'a').x).toBe(20);  // 260+10=270 对齐
    expect(ctrl._notes.find((n) => n.id === 'a').y).toBe(120); // Y 不吸附，按原始位移
  });

  test('pointercancel 也清参考线，避免残留', () => {
    const { ctrl, c1 } = makeDragCtrl({ snapObjects: true });
    dragCard(ctrl, c1, 162, -60, 'pointercancel');
    expect(ctrl._hideSnapGuides).toHaveBeenCalled();
  });

  test('按轴互补：X 吸附到物体，Y 未命中物体时仍落 24px 网格', () => {
    const { ctrl, c1 } = makeDragCtrl({ snapObjects: true, snapGrid: true });
    dragCard(ctrl, c1, 162, 13);   // y: 100+13=113 → 网格 120；无物体 y 在阈值内
    const a = ctrl._notes.find((n) => n.id === 'a');
    expect(a.x).toBe(180);         // 260+170 = 430 = b 左（物体吸附）
    expect(a.y).toBe(120);         // 113 → 120（24px 网格兜底）
  });

  test('仅便签/写作两档开放：导图档不提供对齐物体', () => {
    expect(ModePolicy.snapObjects('notes')).toBe(true);
    expect(ModePolicy.snapObjects('write')).toBe(true);
    expect(ModePolicy.snapObjects('mindmap')).toBe(false);
  });
});

describe('对齐物体 · 独立开关、参考线 DOM 与按钮显隐', () => {
  test('默认关 + 开关翻转 + 持久化 typewriter:snapObjects + 读回', async () => {
    const putSetting = jest.fn(async () => {});
    const getSetting = jest.fn(async (k) => (k === 'typewriter:snapObjects' ? true : null));
    window.storageManager = { putSetting, getSetting };
    const Type = Object.create(Typewriter);
    Type._snapObjects = false;
    Type._showScreenMsg = jest.fn();
    Type._hideSnapGuides = jest.fn();
    Type._zoomUI = { sync: jest.fn() };
    expect(Type._snapObjects).toBe(false);
    Type._toggleSnapObjects();
    expect(Type._snapObjects).toBe(true);
    expect(putSetting).toHaveBeenCalledWith('typewriter:snapObjects', true);
    await Type._loadSnapObjects();
    expect(Type._snapObjects).toBe(true);
    Type._toggleSnapObjects();
    expect(Type._snapObjects).toBe(false);
    expect(Type._hideSnapGuides).toHaveBeenCalled();
  });

  test('参考线 SVG：只画命中范围与端点圆点，隐藏时摘除', () => {
    const Type = Object.create(Typewriter);
    Type._canvas = document.createElement('div');
    Type._selOverlayZ = () => 9500;
    Type._snapGuidesEl = null;
    Type._showSnapGuides([{ axis: 'x', coord: 420, from: 40, to: 140, points: [{ x: 420, y: 40 }, { x: 420, y: 140 }] }]);
    const svg = Type._snapGuidesEl;
    expect(svg.tagName.toLowerCase()).toBe('svg');
    expect(svg.getAttribute('class')).toBe('tw-snap-guides');
    expect(svg.style.zIndex).toBe('9500');
    const line = svg.querySelector('line');
    expect([line.getAttribute('x1'), line.getAttribute('x2'), line.getAttribute('y1'), line.getAttribute('y2')])
      .toEqual(['420', '420', '40', '140']);
    expect(svg.querySelectorAll('circle')).toHaveLength(2);
    Type._hideSnapGuides();
    expect(Type._snapGuidesEl).toBeNull();
    expect(svg.parentNode).toBeNull();
  });

  test('CanvasZoomUI：提供 onSnapObjects 才生成第二枚独立开关，sync 驱动高亮与文案', () => {
    const onSnapObjects = jest.fn();
    let active = false;
    const { el } = CanvasZoomUI.mount(document.createElement('div'), {
      getView: () => ({}),
      onSnapObjects,
      isSnapObjectsActive: () => active,
    });
    const btn = el.querySelector('.tw-zoom-snap-objects');
    expect(btn).toBeTruthy();
    expect(btn.dataset.act).toBe('snap-objects');
    expect(btn.classList.contains('active')).toBe(false);
    expect(document.querySelector('.tw-zoom-snap')).toBeNull();  // 未提供 onSnapGrid 则不生成
    btn.click();
    expect(onSnapObjects).toHaveBeenCalledTimes(1);
    active = true;
    const host2 = document.createElement('div');
    const ui2 = CanvasZoomUI.mount(host2, { getView: () => ({}), onSnapObjects, isSnapObjectsActive: () => active });
    expect(ui2.el.querySelector('.tw-zoom-snap-objects').classList.contains('active')).toBe(true);
    expect(ui2.el.querySelector('.tw-zoom-snap-objects').title).toContain('已开启');
  });

  test('applyModeChrome：对齐物体键在便签/写作档可见，导图档 hidden', () => {
    for (const mode of ['notes', 'write', 'mindmap']) {
      const root = document.createElement('div');
      const zoomBar = document.createElement('div');
      zoomBar.className = 'tw-zoom-bar';
      const btn = document.createElement('button');
      btn.className = 'tw-zoom-btn tw-zoom-snap-objects';
      zoomBar.appendChild(btn);
      root.appendChild(zoomBar);
      const ctrl = {
        _el: root, _mode: mode, _draft: {}, _notes: [], _links: [],
        _ensureDocCorner: jest.fn(), _closeCardSearch: jest.fn(), _syncDecoLayer: jest.fn(),
        _refreshDocBtnLabel: jest.fn(), _refreshScreenMeta: jest.fn(),
      };
      ModeController.applyModeChrome({ state: {}, ctrl });
      expect(btn.hidden).toBe(mode === 'mindmap');
    }
  });

  test('CSS：参考线样式与三枚按档位隐藏按钮的 [hidden] 显式兜底', () => {
    expect(NOTES_CSS).toMatch(/\.tw-snap-guides\s*\{[^}]*pointer-events:\s*none/);
    expect(NOTES_CSS).toMatch(/\.tw-snap-guides line\s*\{[^}]*stroke:\s*rgb\(var\(--primary-rgb/);
    expect(NOTES_CSS).toMatch(/\.tw-zoom-bar \.tw-zoom-goalplan\[hidden\],\s*\.tw-zoom-bar \.tw-zoom-snap\[hidden\],\s*\.tw-zoom-bar \.tw-zoom-snap-objects\[hidden\]\s*\{\s*display:\s*none/);
  });
});
