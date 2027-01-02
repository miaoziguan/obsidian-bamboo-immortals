/**
 * @jest-environment jsdom
 */
// 三模式抓手平移流畅度回归锁（2026-12-30）：
// 1) 平移期 silent 跳过每帧 _scheduleSave，松手/捏合结束统一落盘；
// 2) 平移不改 scale → 跳过缩放控件同步；
// 3) 导图备注卡定位复用一次层根 rect，避免逐卡重复读同一元素触发同步布局。
const { loadModule } = require('./__helpers__/testUtils');

global.CanvasViewport = {
  scaleOf: (v) => (v && v.scale != null ? v.scale : 1),
  clamp: (s) => Math.min(3, Math.max(0.25, s)),
  syncGridBg: jest.fn(),
};
const { MindmapFeature } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature']);

function setup(noteCount) {
  const el = document.createElement('div');
  const canvas = document.createElement('div');
  const rootRect = { left: 10, top: 20, width: 800, height: 600 };
  el.getBoundingClientRect = jest.fn(() => rootRect);
  const noteCards = new Map();
  for (let i = 0; i < noteCount; i++) {
    const nodeEl = document.createElement('div');
    noteCards.set('n' + i, { box: document.createElement('div'), open: true });
    const spy = jest.fn();
    nodeEl.getBoundingClientRect = spy;
    canvas.appendChild(nodeEl);
    noteCards.get('n' + i).nodeEl = nodeEl;
    noteCards.get('n' + i).getRect = spy;
  }
  const mm = Object.create(MindmapFeature);
  Object.assign(mm, {
    _el: el, _canvas: canvas, _view: { x: 0, y: 0, scale: 1 },
    _noteCards: noteCards,
    _els: new Map(Array.from(noteCards).map(([id, c]) => [id, c.nodeEl])),
    _zoomUI: { sync: jest.fn() },
    _scheduleSave: jest.fn(),
    _scheduleCull: jest.fn(),
    _updateToolbar: jest.fn(),
    _positionNoteCard: jest.fn(),
  });
  return { mm, rootRect };
}

describe('三模式平移流畅度：静默落盘与冗余 UI 门控', () => {
  test('导图和视图写入 silent 时跳过每帧 _scheduleSave，默认仍落盘', () => {
    const { mm } = setup(0);
    mm._setView(10, 20, 1, { silent: true });
    expect(mm._scheduleSave).not.toHaveBeenCalled();
    mm._setView(30, 40, 1);
    expect(mm._scheduleSave).toHaveBeenCalledTimes(1);
  });

  test('导图 _applyView：scale 未变不刷缩放控件，变化时刷一次', () => {
    const { mm } = setup(0);
    mm._applyView();
    expect(mm._zoomUI.sync).toHaveBeenCalledTimes(1);
    mm._applyView();
    expect(mm._zoomUI.sync).toHaveBeenCalledTimes(1);
    mm._setView(0, 0, 1.5, { silent: true });
    expect(mm._zoomUI.sync).toHaveBeenCalledTimes(2);
  });

  test('导图 _applyView 全程零 DOM 布局读取，备注卡纯数学定位', () => {
    const { mm } = setup(3);
    mm._el.getBoundingClientRect.mockImplementation(() => { throw new Error('不应读层根 rect'); });
    mm._applyView();
    expect(mm._el.getBoundingClientRect).not.toHaveBeenCalled();
    expect(mm._positionNoteCard).toHaveBeenCalledTimes(3);

    // 真实 _nodeScreenRect：模型几何 + view 换算，含缩放与旋转
    const mm2 = Object.create(MindmapFeature);
    mm2._nodeGeo = new Map([['a', { cx: 100, cy: 50, hw: 50, hh: 20, rot: 0 }]]);
    mm2._view = { x: 20, y: -10, scale: 1.5 };
    expect(mm2._nodeScreenRect('a')).toEqual({ left: 95, top: 35, width: 150, height: 60 });
    mm2._nodeGeo.get('a').rot = 90;   // 旋转后轴对齐包围盒互换宽高
    expect(mm2._nodeScreenRect('a')).toEqual({ left: 140, top: -10, width: 60, height: 150 });
  });

  test('导图 _cullView 纯平移快速路径：可见集无变化不重测/不重画，有变化才补测新节点并重画', () => {
    const mm = Object.create(MindmapFeature);
    const mounted = new Map([['a', document.createElement('div')], ['b', document.createElement('div')]]);
    const canvas = document.createElement('div');
    Object.defineProperty(canvas, 'clientWidth', { value: 800 });
    Object.defineProperty(canvas, 'clientHeight', { value: 600 });
    Object.assign(mm, {
      _active: true,
      _canvas: canvas,
      _view: { x: 0, y: 0, scale: 1 },
      _CULL_MARGIN: 200, _CULL_MIN_NODES: 100,
      _nodes: [{ id: 'a', x: 100, y: 100 }, { id: 'b', x: 200, y: 200 }],
      _links: [{ from: 'a', to: 'b' }],
      _els: mounted, _selId: null, _selSet: null, _editId: null, _dragSet: null,
      _noteCards: new Map(), _nodeGeo: new Map(), _spatialDirty: false,
      // 【P2 新契约】mount 闭包不再逐节点写 geo，改为有新挂载时 _batchMeasure 合帧补测一次；
      // mock 按真实语义为已挂载节点写几何（供新节点 geo 断言）。
      _batchMeasure: jest.fn(function () { for (const [id] of mounted) this._nodeGeo.set(id, { cx: 10, cy: 10, hw: 20, hh: 20 }); }),
      _linkLayer: { render: jest.fn() },
      _paintSelection: jest.fn(),
      _geoOf: jest.fn(() => ({ cx: 10, cy: 10, hw: 20, hh: 20 })),
      _mountNode: jest.fn((n) => { const el = document.createElement('div'); mounted.set(n.id, el); return el; }),
      _unmountNode: jest.fn((id) => mounted.delete(id)),
    });
    mm._cullView({ panning: true });
    expect(mm._batchMeasure).not.toHaveBeenCalled();
    expect(mm._linkLayer.render).not.toHaveBeenCalled();
    expect(mm._paintSelection).not.toHaveBeenCalled();

    // 平移使一颗新节点进入可见区 → 合帧补测一次（mount 闭包已不再逐节点读 offset*）+ 重画一次
    mm._nodes.push({ id: 'c', x: 150, y: 150 });
    mm._cullView({ panning: true });
    expect(mm._batchMeasure).toHaveBeenCalledTimes(1);   // 【P2】有新挂载才补测，且只 1 次重排
    expect(mm._nodeGeo.has('c')).toBe(true);
    expect(mm._linkLayer.render).toHaveBeenCalledTimes(1);
    expect(mm._paintSelection).toHaveBeenCalledTimes(1);

    // 非平移（结构变更 / 缩放）仍走全量路径
    mm._cullView();
    expect(mm._batchMeasure).toHaveBeenCalledTimes(2);
    expect(mm._linkLayer.render).toHaveBeenCalledTimes(2);
  });

  test('CSS 契约：导图平移期 LOD 关装饰、跳过连线 hover 命中（不隐藏流内成员）', () => {
    const css = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'styles', 'mindmap.css'), 'utf8');
    const lod = css.match(/\.tw-mm\.is-panning \.tw-mm-node\s*\{([^}]*)\}/);
    expect(lod).not.toBeNull();
    expect(lod[1]).toMatch(/box-shadow:\s*none/);
    expect(lod[1]).not.toMatch(/display:\s*none/);
    const hit = css.match(/\.tw-mm\.is-panning \.tw-link-hit,\s*\.tw-mm\.is-panning \.tw-link-anchor\s*\{([^}]*)\}/);
    expect(hit).not.toBeNull();
    expect(hit[1]).toMatch(/pointer-events:\s*none/);
  });

  test('源码契约：三档平移/捏合期间 silent 跳过落盘，松手统一落盘', () => {
    const fs = require('fs');
    const path = require('path');
    const gestures = fs.readFileSync(path.join(__dirname, '..', 'services', 'CanvasGestures.js'), 'utf8');
    expect(gestures).toMatch(/requestAnimationFrame\(apply\)/);
    const ci = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'CardInteractions.js'), 'utf8');
    expect(ci).toMatch(/CanvasViewport\.set\(ctx, v\.x, v\.y, v\.scale, \{ silent: panning \}\)/);
    const mm = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'mindmapFeature.js'), 'utf8');
    expect(mm).toMatch(/this\._setView\(v\.x, v\.y, v\.scale, \{ silent: panning \}\)/);
    // 视野契约：导图 _applyView / _positionNoteCard 不在渲染路径读 DOM 布局
    const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const applyView = stripComments(mm.slice(mm.indexOf('_applyView() {'), mm.indexOf('_setView(x, y, scale')));
    expect(applyView).not.toMatch(/getBoundingClientRect|offsetWidth|offsetHeight/);
    const posCard = stripComments(mm.slice(mm.indexOf('_positionNoteCard(id) {'), mm.indexOf('_openNoteEditor(id)')));
    expect(posCard).not.toMatch(/getBoundingClientRect/);
    expect(posCard).toMatch(/card\.h \|\| \(card\.h = box\.offsetHeight \|\| 150\)/);   // 卡高仅缓存失效时读一次
    expect(posCard).toMatch(/this\._vpW \|\|/);   // 视口尺寸优先取 _cullView 每帧缓存
  });
});

describe('思维子弹节点拖动：transform 预览、纯数学连线与命中节流（A+B+C）', () => {
  const pd = (target, type, pid, x, y) => {
    const ev = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(ev, 'pointerId', { value: pid });
    target.dispatchEvent(ev);
    return ev;
  };
  function mkMM(nodeEl) {
    const mm = Object.create(MindmapFeature);
    Object.assign(mm, {
      _view: { x: 0, y: 0, scale: 1 },
      _els: new Map([['a', nodeEl]]),
      _nodeGeo: new Map([['a', { cx: 160, cy: 100, hw: 60, hh: 20, rot: 0 }]]),
      _geoOf: jest.fn(() => { throw new Error('拖动期不应读 DOM 几何'); }),
      _nodes: [{ id: 'a', x: 100, y: 80 }],
      _links: [],
      _selId: 'a', _selSet: null, _editId: null, _dragSet: null, _noteDragKeep: false,
      _noteCards: new Map(), _toolbar: null, _lastDown: null,
      _linkLayer: { render: jest.fn() },
      _mutate: (fn) => fn(), _scheduleSave: jest.fn(), _updateToolbar: jest.fn(),
      renderNodes: jest.fn(), _isNoteOpen: () => false, _msg: jest.fn(),
      _elementFromPoint: jest.fn(() => null),
    });
    return mm;
  }

  const flushFrame = () => new Promise((r) => setTimeout(r, 30));

  test('拖动期只写 inline transform，不写 left/top；连线端点全走 _nodeGeo 缓存 + 位移', async () => {
    const nodeEl = document.createElement('div');
    nodeEl.dataset.id = 'a';
    nodeEl.style.left = '100px'; nodeEl.style.top = '80px';
    const mm = mkMM(nodeEl);
    // 模拟 _bindLayer 注入的 getGeom：只对被拖节点走 _nodeGeo + 位移，其余读实时 DOM
    mm._linkLayer.opts = {
      getGeom: (id) => {
        const off = mm._dragOffsets && mm._dragOffsets.get(id);
        if (off) {
          const g = mm._nodeGeo.get(id);
          if (g) return { cx: g.cx + off.dx, cy: g.cy + off.dy, hw: g.hw, hh: g.hh, rot: g.rot };
        }
        return mm._geoOf(nodeEl);
      },
    };
    MindmapFeature._beginMoveDrag.call(mm, pd(nodeEl, 'pointerdown', 1, 100, 80), nodeEl);
    expect(nodeEl.style.willChange).toBe('transform');   // pointerdown 即预提升合成层
    pd(document, 'pointermove', 1, 140, 110);
    // 零帧延迟：pointermove 内同步写合成层 transform，不等 rAF
    expect(nodeEl.style.transform).toBe('translate(40px, 30px)');
    expect(nodeEl.style.left).toBe('100px');
    await flushFrame();
    expect(mm._dragOffsets.get('a')).toEqual({ dx: 40, dy: 30 });
    expect(mm._linkLayer.opts.getGeom('a').cx).toBe(200);   // 160 + 40，纯数学
    expect(mm._linkLayer.render).toHaveBeenCalled();
    pd(document, 'pointerup', 1, 140, 110);
    expect(nodeEl.style.left).toBe('140px');
    expect(nodeEl.style.top).toBe('110px');
    expect(nodeEl.style.transform).toBe('');
    expect(nodeEl.style.willChange).toBe('');
    expect(mm._dragOffsets).toBeNull();
    expect(mm._nodes[0]).toMatchObject({ x: 140, y: 110 });
    // 落位后几何缓存同步更新，下一次拖动不会让相连线跳回旧坐标
    expect(mm._nodeGeo.get('a').cx).toBe(200);
    expect(mm._nodeGeo.get('a').cy).toBe(130);
  });

  test('_placeNode 同步几何缓存，避免撤销/重排后连线端点陈旧', () => {
    const nodeEl = document.createElement('div');
    nodeEl.dataset.id = 'a';
    const mm = mkMM(nodeEl);
    mm._nodes = [{ id: 'a', x: 300, y: 250 }];
    MindmapFeature._placeNode.call(mm, 'a');
    expect(mm._nodeGeo.get('a').cx).toBe(360);
    expect(mm._nodeGeo.get('a').cy).toBe(270);
  });

  test('drop 命中 60ms 节流：连续两帧 pointermove 只做一次 elementFromPoint', async () => {
    const nodeEl = document.createElement('div');
    nodeEl.dataset.id = 'a';
    nodeEl.style.left = '100px'; nodeEl.style.top = '80px';
    const mm = mkMM(nodeEl);
    const now = jest.spyOn(performance, 'now').mockReturnValue(1000);
    try {
      MindmapFeature._beginMoveDrag.call(mm, pd(nodeEl, 'pointerdown', 1, 100, 80), nodeEl);
      pd(document, 'pointermove', 1, 140, 110);
      await flushFrame();
      pd(document, 'pointermove', 1, 160, 130);   // 同 60ms 内
      await flushFrame();
      expect(mm._elementFromPoint).toHaveBeenCalledTimes(1);
      now.mockReturnValue(1070);
      pd(document, 'pointermove', 1, 180, 150);
      await flushFrame();
      expect(mm._elementFromPoint).toHaveBeenCalledTimes(2);
      pd(document, 'pointerup', 1, 180, 150);
    } finally { now.mockRestore(); }
  });

  test('LinkLayer.render 拖动期跳过 O(L²) 跳线求交，松手恢复', () => {
    const { LinkLayer } = loadModule('services/LinkLayer.js', ['LinkLayer']);
    const { jumpover } = loadModule('handlers/features/linkRouting.js', ['LinkRouting']);
    const spy = jest.fn(() => new Map());
    const prev = global.LinkRouting;
    global.LinkRouting = { jumpover: spy };
    try {
      const ll = Object.create(LinkLayer.prototype);
      const container = document.createElement('div');
      Object.assign(ll, {
        _container: container, _linkEls: [], _linkSigCache: '', _byPair: new Map(), _hoverLink: null,
        opts: {
          getGeom: (id) => ({ cx: id === 'a' ? 50 : 200, cy: 50, hw: 20, hh: 20, rot: 0 }),
          isDragging: () => dragging,
          linkMode: () => 'straight',
        },
        getLinks: () => [{ from: 'a', to: 'b' }],
      });
      let dragging = true;
      ll.render();
      expect(spy).not.toHaveBeenCalled();
      dragging = false;
      ll.render();
      expect(spy).toHaveBeenCalledTimes(1);
    } finally { global.LinkRouting = prev; }
  });

  test('CSS 契约：is-dragging 用 transform + will-change、关投影与过渡', () => {
    const css = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'styles', 'mindmap.css'), 'utf8');
    const rule = css.match(/\.tw-mm-node\.is-dragging\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule[1]).toMatch(/will-change:\s*transform/);
    expect(rule[1]).toMatch(/box-shadow:\s*none/);
    expect(rule[1]).toMatch(/transition:\s*none/);
  });
});

describe('节点滞后光标：合并事件取最新采样 + passive 输入 + 收窄起拖死区', () => {
  const pd = (target, pid, x, y, coalesced) => {
    const ev = new window.MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(ev, 'pointerId', { value: pid });
    Object.defineProperty(ev, 'clientX', { value: x });   // jsdom MouseEvent 会截断小数，这里保留原始精度
    Object.defineProperty(ev, 'clientY', { value: y });
    if (coalesced) Object.defineProperty(ev, 'getCoalescedEvents', { value: () => coalesced });
    target.dispatchEvent(ev);
    return ev;
  };
  const pu = (pid, x, y) => {
    const ev = new window.MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(ev, 'pointerId', { value: pid });
    Object.defineProperty(ev, 'clientX', { value: x });
    Object.defineProperty(ev, 'clientY', { value: y });
    document.dispatchEvent(ev);
  };
  function mkMM(scale) {
    const nodeEl = document.createElement('div');
    nodeEl.dataset.id = 'a';
    nodeEl.style.left = '100px'; nodeEl.style.top = '80px';
    const mm = Object.create(MindmapFeature);
    Object.assign(mm, {
      _view: { x: 0, y: 0, scale },
      _els: new Map([['a', nodeEl]]),
      _nodeGeo: new Map([['a', { cx: 160, cy: 100, hw: 60, hh: 20, rot: 0 }]]),
      _nodes: [{ id: 'a', x: 100, y: 80 }], _links: [],
      _selId: 'a', _selSet: null, _editId: null, _dragSet: null, _noteDragKeep: false,
      _noteCards: new Map(), _toolbar: null, _lastDown: null,
      _linkLayer: { render: jest.fn() },
      _select: jest.fn(),
      _mutate: (fn) => fn(), _scheduleSave: jest.fn(), _updateToolbar: jest.fn(),
      renderNodes: jest.fn(), _isNoteOpen: () => false, _elementFromPoint: jest.fn(() => null),
    });
    return { mm, nodeEl };
  }

  test('合并 pointermove 取最后一个原始采样，节点贴到最新光标（而非合并点）', () => {
    const { mm, nodeEl } = mkMM(1);
    const down = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, clientY: 80 });
    Object.defineProperty(down, 'pointerId', { value: 1 });
    MindmapFeature._beginMoveDrag.call(mm, down, nodeEl);
    const raw = [
      { clientX: 120, clientY: 90 },
      { clientX: 140, clientY: 105 },
      { clientX: 160, clientY: 120 },   // 最新原始采样
    ];
    pd(document, 1, 160, 120, raw);
    expect(nodeEl.style.transform).toBe('translate(60px, 40px)');
    pu(1, 160, 120);
    expect(mm._nodes[0].x).toBe(160);
  });

  test('起拖阈值按屏幕 px（2px），缩小视口不再放大死区', () => {
    const { mm, nodeEl } = mkMM(0.5);   // 50% 缩放：2.5px 屏幕位移 = 1.25 画布 px
    const down = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, clientY: 80 });
    Object.defineProperty(down, 'pointerId', { value: 1 });
    MindmapFeature._beginMoveDrag.call(mm, down, nodeEl);
    pd(document, 1, 102.5, 80);
    expect(nodeEl.style.transform).toBe('translate(5px, 0px)');
    pu(1, 102.5, 80);
    expect(mm._nodes[0].x).toBe(105);
  });

  test('源码契约：节点拖动与共享平移监听均为 passive，且取 getCoalescedEvents 最新采样', () => {
    const fs = require('fs');
    const path = require('path');
    const mm = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'mindmapFeature.js'), 'utf8');
    expect(mm).toMatch(/document\.addEventListener\('pointermove', move, \{ passive: true \}\)/);
    expect(mm).toMatch(/ev\.getCoalescedEvents\(\)/);
    const g = fs.readFileSync(path.join(__dirname, '..', 'services', 'CanvasGestures.js'), 'utf8');
    expect(g).toMatch(/window\.addEventListener\('pointermove', move, \{ passive: true \}\)/);
    expect(g).toMatch(/ev\.getCoalescedEvents\(\)/);
  });
});

describe('真实宿主毛玻璃降级：画布交互期临时关 backdrop-filter', () => {
  const { CanvasViewport } = loadModule('services/CanvasViewport.js', ['CanvasViewport']);

  test('setInteracting 在层根切换 .tw-interacting，松手即恢复', () => {
    const el = document.createElement('div');
    CanvasViewport.setInteracting({ ctrl: { _el: el } }, true);
    expect(el.classList.contains('tw-interacting')).toBe(true);
    CanvasViewport.setInteracting({ ctrl: { _el: el } }, false);
    expect(el.classList.contains('tw-interacting')).toBe(false);
  });

  test('节点拖动期间挂 .tw-interacting，结束/取消后摘除', () => {
    const layer = document.createElement('div');
    const nodeEl = document.createElement('div');
    nodeEl.dataset.id = 'a';
    nodeEl.style.left = '100px'; nodeEl.style.top = '80px';
    const mm = Object.create(MindmapFeature);
    Object.assign(mm, {
      _ctrl: { _el: layer }, _view: { x: 0, y: 0, scale: 1 },
      _els: new Map([['a', nodeEl]]),
      _nodeGeo: new Map([['a', { cx: 160, cy: 100, hw: 60, hh: 20, rot: 0 }]]),
      _nodes: [{ id: 'a', x: 100, y: 80 }], _links: [],
      _selId: 'a', _selSet: null, _editId: null, _dragSet: null, _noteDragKeep: false,
      _noteCards: new Map(), _toolbar: null, _lastDown: null,
      _linkLayer: { render: jest.fn() }, _select: jest.fn(),
      _mutate: (fn) => fn(), _scheduleSave: jest.fn(), _updateToolbar: jest.fn(),
      renderNodes: jest.fn(), _isNoteOpen: () => false, _elementFromPoint: () => null,
    });
    const down = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, clientY: 80 });
    Object.defineProperty(down, 'pointerId', { value: 1 });
    MindmapFeature._beginMoveDrag.call(mm, down, nodeEl);
    expect(layer.classList.contains('tw-interacting')).toBe(true);
    const up = new window.MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: 130, clientY: 100 });
    Object.defineProperty(up, 'pointerId', { value: 1 });
    document.dispatchEvent(up);
    expect(layer.classList.contains('tw-interacting')).toBe(false);
  });

  test('CSS 契约：交互期以高特异性关闭层根内所有 backdrop-filter（零 !important）', () => {
    const css = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'styles', 'scroll-pager.css'), 'utf8');
    const rule = css.match(/\.tw-interacting\.tw-interacting,\s*\.tw-interacting\.tw-interacting \*,\s*:host\(\.dark\) \.tw-interacting\.tw-interacting \*\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule[1]).toMatch(/backdrop-filter:\s*none/);
    expect(rule[1]).toMatch(/animation:\s*none/);
    expect(rule[1]).toMatch(/transition:\s*none/);
    expect(rule[1]).not.toMatch(/!important/);
  });
});

describe('连线增量渲染：拖动期只更新受影响边', () => {
  const { LinkLayer } = loadModule('services/LinkLayer.js', ['LinkLayer']);
  const { LinkRouting } = loadModule('handlers/features/linkRouting.js', ['LinkRouting']);

  test('dirtyIds 命中时只重算/重写关联连线，其余连线 DOM 零写入；松手全量恢复跳线', () => {
    const geo = {
      a: { cx: 50, cy: 50, hw: 20, hh: 20, rot: 0 },
      b: { cx: 200, cy: 50, hw: 20, hh: 20, rot: 0 },
      c: { cx: 200, cy: 200, hw: 20, hh: 20, rot: 0 },
      d: { cx: 400, cy: 50, hw: 20, hh: 20, rot: 0 },
      e: { cx: 400, cy: 200, hw: 20, hh: 20, rot: 0 },
    };
    const links = [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'd' }, { from: 'c', to: 'e' }, { from: 'd', to: 'e' }];
    let dragging = false;
    const getGeom = jest.fn((id) => geo[id]);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const ll = Object.create(LinkLayer.prototype);
    Object.assign(ll, {
      _container: container, _linkEls: [], _linkSigCache: '',
      _byPair: new Map(), _hoverLink: null,
      opts: { getGeom, isDragging: () => dragging, linkMode: () => 'straight' },
      getLinks: () => links,
      applyGeom: jest.fn(),
      linkGeom: jest.fn((it) => ({ d: 'M0 0 L1 1', p1: { x: 0, y: 0 }, p2: { x: 1, y: 1 }, straight: true, from: it.ga, to: it.gb })),
      buildLink: jest.fn((svg) => {
        const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        const hit = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        svg.appendChild(group);
        return { group, hit };
      }),
    });
    const prevRouting = global.LinkRouting;
    const jumpover = jest.fn(() => new Map());
    global.LinkRouting = { jumpover };
    try {
      ll.render();   // 建出 5 条连线，缓存 sig
      expect(ll._linkEls).toHaveLength(5);
      ll.applyGeom.mockClear(); getGeom.mockClear();
      dragging = true;
      geo.a.cx += 30;
      ll.render({ dirtyIds: new Set(['a']) });
      // 只触及 a-b / a-c 两条边，且只读 a/b/c 的几何
      expect(ll.applyGeom).toHaveBeenCalledTimes(2);
      expect(getGeom.mock.calls.map((c) => c[0]).every((id) => ['a', 'b', 'c'].includes(id))).toBe(true);
      expect(jumpover).toHaveBeenCalledTimes(1);   // 首帧全量
      ll.applyGeom.mockClear();
      dragging = false;
      ll.render();   // 松手全量 + 恢复跳线
      expect(ll.applyGeom).toHaveBeenCalledTimes(5);
      expect(jumpover).toHaveBeenCalledTimes(2);
    } finally { global.LinkRouting = prevRouting; }
  });
});
