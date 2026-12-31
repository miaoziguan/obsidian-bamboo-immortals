/**
 * @jest-environment jsdom
 */
// CanvasViewport 单元测试：画布视口（平移 + 缩放）的坐标换算与焦点缩放。
//
// 契约（改动这些用例前请先确认是有意变更）：
//  · 变换为 translate(tx,ty) scale(s) + transform-origin:0 0
//  · screenToCanvas = (clientX - rect.left) / s   —— rect 已含变换
//  · zoomAt 必须让「光标/双指中点下方的画布内容」保持不动（否则手感是坏的）
//  · 平移量 tx 作用在 scale 之前，故 panBy 用屏幕像素、无需除以 s
const { loadModule } = require('./__helpers__/testUtils');

const LAYOUT_W = 800, LAYOUT_H = 600;

/** 搭一个带画布的 ctrl；rect 按当前 offset/scale 模拟 transform 后的结果（布局原点 0,0）。 */
function setup(initial) {
  const canvas = document.createElement('div');
  document.body.appendChild(canvas);
  const ctrl = {
    _canvas: canvas,
    _canvasOffset: initial || { x: 0, y: 0, scale: 1 },
    _scheduleCull: () => {},
    _scheduleSave: () => {},
  };
  canvas.getBoundingClientRect = () => {
    const o = ctrl._canvasOffset || {};
    const s = o.scale || 1;
    return { left: o.x || 0, top: o.y || 0, width: LAYOUT_W * s, height: LAYOUT_H * s };
  };
  const { CanvasViewport } = loadModule('services/CanvasViewport.js', ['CanvasViewport']);
  return { ctrl, canvas, CanvasViewport, ctx: { state: {}, ctrl } };
}

test('clamp：上下限生效，非法值一律回退 1', () => {
  const { CanvasViewport } = setup();
  expect(CanvasViewport.clamp(1.5)).toBeCloseTo(1.5, 6);
  expect(CanvasViewport.clamp(0.01)).toBe(CanvasViewport.MIN);
  expect(CanvasViewport.clamp(999)).toBe(CanvasViewport.MAX);
  expect(CanvasViewport.clamp(0)).toBe(1);
  expect(CanvasViewport.clamp(-2)).toBe(1);
  expect(CanvasViewport.clamp(NaN)).toBe(1);
  expect(CanvasViewport.clamp(Infinity)).toBe(1);
});


test('apply 反写线宽变量：缩放后选中轮廓仍是屏幕 1px', () => {
  const { CanvasViewport, ctx, canvas, ctrl } = setup({ x: 0, y: 0, scale: 1 });
  CanvasViewport.apply(ctx);
  expect(canvas.style.getPropertyValue('--tw-sel-hairline')).toBe('1px');
  CanvasViewport.set(ctx, 0, 0, 0.5);
  expect(canvas.style.getPropertyValue('--tw-sel-hairline')).toBe('2px');
  CanvasViewport.set(ctx, 0, 0, 2);
  expect(ctrl._canvas.style.getPropertyValue('--tw-sel-hairline')).toBe('0.5px');
});

test('screenToCanvas 按缩放比换算：屏幕走 200px 在 2x 下等于 100 画布 px', () => {
  const { CanvasViewport, ctx } = setup({ x: 0, y: 0, scale: 2 });
  const a = CanvasViewport.screenToCanvas(ctx, 0, 0);
  const b = CanvasViewport.screenToCanvas(ctx, 200, 200);
  expect(b.x - a.x).toBeCloseTo(100, 6);
  expect(b.y - a.y).toBeCloseTo(100, 6);
});

test('zoomAt：光标下方的画布内容保持不动（焦点缩放，非中心缩放）', () => {
  const { CanvasViewport, ctx, ctrl } = setup({ x: 30, y: 20, scale: 1 });
  const ax = 500, ay = 400;
  const before = CanvasViewport.screenToCanvas(ctx, ax, ay);
  CanvasViewport.zoomAt(ctx, ax, ay, 2);
  expect(CanvasViewport.getScale(ctrl)).toBeCloseTo(2, 6);
  const after = CanvasViewport.screenToCanvas(ctx, ax, ay);
  expect(after.x).toBeCloseTo(before.x, 6);
  expect(after.y).toBeCloseTo(before.y, 6);
});

test('zoomAt 连续缩放后锚点依旧不动（累积不漂移）', () => {
  const { CanvasViewport, ctx } = setup({ x: 10, y: 10, scale: 1 });
  const ax = 300, ay = 250;
  const before = CanvasViewport.screenToCanvas(ctx, ax, ay);
  CanvasViewport.zoomAt(ctx, ax, ay, 1.3);
  CanvasViewport.zoomAt(ctx, ax, ay, 1.3);
  CanvasViewport.zoomAt(ctx, ax, ay, 0.7);
  const after = CanvasViewport.screenToCanvas(ctx, ax, ay);
  expect(after.x).toBeCloseTo(before.x, 6);
  expect(after.y).toBeCloseTo(before.y, 6);
});

test('zoomAt 受上下限钳制', () => {
  const { CanvasViewport, ctx, ctrl } = setup({ x: 0, y: 0, scale: 1 });
  CanvasViewport.zoomAt(ctx, 100, 100, 100);      // 远超上限
  expect(CanvasViewport.getScale(ctrl)).toBe(CanvasViewport.MAX);
  CanvasViewport.zoomAt(ctx, 100, 100, 0.001);    // 远低于下限
  expect(CanvasViewport.getScale(ctrl)).toBe(CanvasViewport.MIN);
});

// 回归：「放大即跑位」——按钮/键盘缩放必须锚定「可见视口中心」，
// 而可见视口中心 = 画布布局盒中心，与当前平移/缩放无关（不能用 getBoundingClientRect 的中心）。
test('viewportCenter：始终返回画布布局盒中心，不随平移/缩放漂移', () => {
  [{ x: 0, y: 0, scale: 1 }, { x: -370, y: 210, scale: 1.25 }, { x: 900, y: -640, scale: 0.4 }]
    .forEach((o) => {
      const { CanvasViewport, canvas, ctrl } = setup(o);
      const c = CanvasViewport.viewportCenter(canvas, ctrl._canvasOffset);
      expect(c.x).toBeCloseTo(LAYOUT_W / 2, 6);
      expect(c.y).toBeCloseTo(LAYOUT_H / 2, 6);
    });
  // canvas 缺失时安全返回 null（不得抛错）
  expect(CanvasViewport.viewportCenter(null, { x: 0, y: 0, scale: 1 })).toBe(null);
});

test('以 viewportCenter 为焦点缩放：可见视口中心的内容保持不动（原地放大）', () => {
  const { CanvasViewport, canvas, ctx, ctrl } = setup({ x: -370, y: 210, scale: 1 });
  const p = CanvasViewport.viewportCenter(canvas, ctrl._canvasOffset);
  expect(p.x).toBeCloseTo(LAYOUT_W / 2, 6);       // 焦点即可见视口中心
  const before = CanvasViewport.screenToCanvas(ctx, p.x, p.y);
  CanvasViewport.zoomAt(ctx, p.x, p.y, 1.25);
  const after = CanvasViewport.screenToCanvas(ctx, p.x, p.y);
  expect(after.x).toBeCloseTo(before.x, 6);
  expect(after.y).toBeCloseTo(before.y, 6);
  // getScale 也确认确实放大了（而非因上下限原地不动）
  expect(CanvasViewport.getScale(ctrl)).toBeCloseTo(1.25, 6);
});

test('panBy 保留缩放比；平移量按屏幕像素累加', () => {
  const { CanvasViewport, ctx, ctrl } = setup({ x: 10, y: 10, scale: 1.5 });
  CanvasViewport.panBy(ctx, 50, -20);
  expect(CanvasViewport.getScale(ctrl)).toBeCloseTo(1.5, 6);
  expect(CanvasViewport.getOffset(ctrl)).toEqual({ x: 60, y: -10 });
});

test('apply 写出的 transform 含 scale 与 translate', () => {
  const { CanvasViewport, ctx, canvas } = setup({ x: 5, y: 6, scale: 2 });
  CanvasViewport.apply(ctx);
  expect(canvas.style.transform).toBe('translate(5px, 6px) scale(2)');
});

test('通用 toCanvas / zoomedView：思维子弹复用同一套数学（view 为普通对象）', () => {
  const { CanvasViewport } = setup();
  const canvas = document.createElement('div');
  document.body.appendChild(canvas);
  // 导图侧 view 是普通对象 {x,y,scale}，不经过 ctrl
  let view = { x: 40, y: -10, scale: 1.5 };
  canvas.getBoundingClientRect = () => ({
    left: view.x, top: view.y, width: 800 * view.scale, height: 600 * view.scale,
  });

  const p = CanvasViewport.toCanvas(canvas, view, 400, 300);
  expect(p.x).toBeCloseTo((400 - 40) / 1.5, 6);
  expect(p.y).toBeCloseTo((300 - (-10)) / 1.5, 6);

  // 焦点缩放：锚点下方内容不动
  const before = CanvasViewport.toCanvas(canvas, view, 400, 300);
  view = CanvasViewport.zoomedView(canvas, view, 400, 300, 2);
  expect(CanvasViewport.scaleOf(view)).toBeCloseTo(3, 6);
  const after = CanvasViewport.toCanvas(canvas, view, 400, 300);
  expect(after.x).toBeCloseTo(before.x, 6);
  expect(after.y).toBeCloseTo(before.y, 6);
});

test('fitView：大内容缩小以适配视口，小内容不放大超过 100%', () => {
  const { CanvasViewport } = setup();
  const canvas = document.createElement('div');
  document.body.appendChild(canvas);
  Object.defineProperty(canvas, 'clientWidth', { value: 800, configurable: true });
  Object.defineProperty(canvas, 'clientHeight', { value: 600, configurable: true });

  // 大内容 → 必须缩小到能装进视口
  const v = CanvasViewport.fitView(canvas, { minX: 0, minY: 0, maxX: 2000, maxY: 1500 });
  expect(v.scale).toBeLessThan(1);
  expect(v.scale).toBeGreaterThanOrEqual(CanvasViewport.MIN);
  expect(2000 * v.scale).toBeLessThanOrEqual(800);
  expect(1500 * v.scale).toBeLessThanOrEqual(600);

  // 小内容 → 不放大（否则一两颗子弹会被放到很怪的大尺寸）
  const v2 = CanvasViewport.fitView(canvas, { minX: 0, minY: 0, maxX: 100, maxY: 80 });
  expect(v2.scale).toBe(1);
});

test('CanvasZoomUI：+/−/重置/适应 经 adapter 生效，百分比同步', () => {
  const { CanvasViewport } = setup();
  const { CanvasZoomUI } = loadModule('services/CanvasZoomUI.js', ['CanvasZoomUI']);
  const host = document.createElement('div');
  document.body.appendChild(host);
  let view = { x: 0, y: 0, scale: 1 };
  const calls = [];
  const ui = CanvasZoomUI.mount(host, {
    getCanvas: () => null,
    getView: () => view,
    setView: (v) => { view = v; },
    zoomAtCenter: (f) => { calls.push(f); view = Object.assign({}, view, { scale: CanvasViewport.clamp(view.scale * f) }); },
    reset: () => { calls.push('reset'); view = Object.assign({}, view, { scale: 1 }); },
    fit: () => { calls.push('fit'); },
  });
  expect(ui).toBeTruthy();
  const bar = host.querySelector('.tw-zoom-bar');
  expect(bar.querySelector('.tw-zoom-val').textContent).toBe('100%');

  bar.querySelector('[data-act="in"]').click();
  expect(calls[0]).toBe(CanvasZoomUI.STEP);
  ui.sync();
  expect(bar.querySelector('.tw-zoom-val').textContent).toBe('125%');

  bar.querySelector('[data-act="reset"]').click();
  expect(view.scale).toBe(1);
  bar.querySelector('[data-act="fit"]').click();
  expect(calls).toContain('fit');
});

test('CanvasZoomUI：宿主后代里已有缩放条时仍要创建自己的（便签 wrap 内含导图层）', () => {
  const { CanvasViewport } = setup();
  const { CanvasZoomUI } = loadModule('services/CanvasZoomUI.js', ['CanvasZoomUI']);
  const wrap = document.createElement('div');
  const layer = document.createElement('div');       // 模拟挂在 wrap 里的 .tw-mm 导图层
  wrap.appendChild(layer);
  document.body.appendChild(wrap);

  const mkAdapter = () => ({
    getCanvas: () => null,
    getView: () => ({ x: 0, y: 0, scale: 1 }),
    setView: () => {}, zoomAtCenter: () => {}, reset: () => {}, fit: () => {},
  });

  // 导图先挂载：缩放条落在 layer 内，即 wrap 的后代
  expect(CanvasZoomUI.mount(layer, mkAdapter())).toBeTruthy();
  expect(layer.querySelector('.tw-zoom-bar')).toBeTruthy();

  // 便签后挂载到 wrap：不能因为「后代里能搜到缩放条」就跳过
  // （历史 bug：守卫用 querySelector 搜后代 → 便签侧永远不创建 → 只有导图模式看得到控件）
  const ui = CanvasZoomUI.mount(wrap, mkAdapter());
  expect(ui).toBeTruthy();
  const own = Array.prototype.filter.call(wrap.children, (c) => c.classList.contains('tw-zoom-bar'));
  expect(own.length).toBe(1);
});

test('viewToStore/viewFromStore：scale 往返保留（思维子弹 P0-2 回归）', () => {
  const { CanvasViewport } = setup();
  const v = { x: 12, y: -3, scale: 2.5 };
  const s = CanvasViewport.viewToStore(v);
  expect(s).toEqual({ x: 12, y: -3, scale: 2.5 });
  // 再经存储层读回，scale 不丢
  expect(CanvasViewport.viewFromStore(s)).toEqual({ x: 12, y: -3, scale: 2.5 });
  // 空视野（无位移且 100%）回退为 null，避免写入无意义的占位
  expect(CanvasViewport.viewToStore({ x: 0, y: 0, scale: 1 })).toBe(null);
  // 读档侧非法 scale 回退到 1
  expect(CanvasViewport.viewFromStore({ x: 1, y: 2, scale: 'x' })).toEqual({ x: 1, y: 2, scale: 1 });
});

test('读取缺失/损坏的 offset 时安全回退（缩放=1、平移=0）', () => {
  const { CanvasViewport, ctrl } = setup(null);
  ctrl._canvasOffset = null;
  expect(CanvasViewport.getScale(ctrl)).toBe(1);
  expect(CanvasViewport.getOffset(ctrl)).toEqual({ x: 0, y: 0 });
  ctrl._canvasOffset = { x: 'x', y: NaN, scale: 'bad' };
  expect(CanvasViewport.getScale(ctrl)).toBe(1);
  expect(CanvasViewport.getOffset(ctrl)).toEqual({ x: 0, y: 0 });
});

// 平移高频帧：silent 跳过 _scheduleSave；_syncZoomUI 只在 scale 变化时调用，transform / 底纹 / 剔除照常
test('set 的 silent 跳过 _scheduleSave，_syncZoomUI 仅在 scale 变化时调用', () => {
  const { CanvasViewport, ctx, ctrl, canvas } = setup({ x: -1937, y: -2589, scale: 1 });
  const syncUI = jest.fn(), save = jest.fn(), cull = jest.fn();
  ctrl._syncZoomUI = syncUI;
  ctrl._scheduleSave = save;
  ctrl._scheduleCull = cull;
  ctrl._el = document.createElement('div');
  document.body.appendChild(ctrl._el);

  CanvasViewport.set(ctx, -1900, -2580, 1, { silent: true });
  expect(ctrl._canvasOffset).toEqual({ x: -1900, y: -2580, scale: 1 });
  expect(canvas.style.transform).toBe('translate(-1900px, -2580px) scale(1)');
  expect(ctrl._el.style.getPropertyValue('--tw-bg-x')).toBe('-1900px');
  expect(cull).toHaveBeenCalledTimes(1);
  expect(syncUI).toHaveBeenCalledTimes(1);   // 首帧初始化缩放 UI
  expect(save).not.toHaveBeenCalled();

  CanvasViewport.set(ctx, -1880, -2560, 1);
  expect(syncUI).toHaveBeenCalledTimes(1);   // scale 未变，不重复刷
  expect(save).toHaveBeenCalledTimes(1);

  CanvasViewport.set(ctx, -1880, -2560, 1.25);
  expect(syncUI).toHaveBeenCalledTimes(2);   // scale 变化才刷
  expect(save).toHaveBeenCalledTimes(2);
});

// 底纹相位变量每帧写，必须注册为「非继承」：否则继承型变量会失效层根下 16k 后代的样式
test('syncGridBg 把 --tw-bg-x/y/s 注册为 inherits:false，且只注册一次', () => {
  const saved = global.CSS;
  const registerProperty = jest.fn();
  global.CSS = { registerProperty };
  try {
    const { CanvasViewport, ctx, ctrl } = setup({ x: 0, y: 0, scale: 1 });
    ctrl._el = document.createElement('div');
    document.body.appendChild(ctrl._el);
    CanvasViewport._bgPropsRegistered = false;
    CanvasViewport.set(ctx, -100, -200, 1, { silent: true });
    CanvasViewport.set(ctx, -120, -220, 1, { silent: true });
    expect(registerProperty).toHaveBeenCalledTimes(3);
    const names = registerProperty.mock.calls.map(([d]) => d.name);
    expect(names).toEqual(['--tw-bg-x', '--tw-bg-y', '--tw-bg-s']);
    registerProperty.mock.calls.forEach(([d]) => expect(d.inherits).toBe(false));
  } finally {
    global.CSS = saved;
  }
});

test('viewportCenter 传 root 时返回窗口几何中心，不随平移/缩放漂移', () => {
  [{ x: 0, y: 0, scale: 1 }, { x: -370, y: 210, scale: 1.25 }, { x: 900, y: -640, scale: 0.4 }]
    .forEach((o) => {
      const { CanvasViewport, canvas, ctrl } = setup(o);
      const root = document.createElement('div');
      Object.defineProperty(root, 'clientWidth', { value: 1000, configurable: true });
      Object.defineProperty(root, 'clientHeight', { value: 900, configurable: true });
      root.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 900 });
      const c = CanvasViewport.viewportCenter(canvas, ctrl._canvasOffset, root);
      expect(c.x).toBeCloseTo(500, 6);
      expect(c.y).toBeCloseTo(450, 6);
    });
});

test('fitView 传 root 时把内容居中到窗口几何中心（仍按画布可用区算缩放）', () => {
  const { CanvasViewport } = setup();
  const canvas = document.createElement('div');
  Object.defineProperty(canvas, 'clientWidth', { value: 900, configurable: true });
  Object.defineProperty(canvas, 'clientHeight', { value: 600, configurable: true });
  Object.defineProperty(canvas, 'offsetLeft', { value: 50, configurable: true });
  Object.defineProperty(canvas, 'offsetTop', { value: 0, configurable: true });
  const root = { clientWidth: 1000, clientHeight: 900 };
  const v = CanvasViewport.fitView(canvas, { minX: 100, minY: 100, maxX: 300, maxY: 200 }, { root });
  expect(50 + v.x + 200).toBe(500);  // 窗口水平中心
  expect(0 + v.y + 150).toBe(450);   // 窗口垂直中心
});
