/**
 * @jest-environment jsdom
 */
// 一键全屏期间机身宽度锁定：全屏只放大画布，机身保持进全屏前像素宽，
// 避免 _observeScale 把 --tw-scale 抬到 1 导致卡片字号/内容位置漂移。
const { loadModule } = require('./__helpers__/testUtils');

loadModule('handlers/features/twConfig.js', []);
const { TypewriterFeature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], {});

function mkCase(cls, width) {
  const c = document.createElement('div');
  c.className = cls;
  if (width != null) c.style.width = width;
  return c;
}
function setWidth(el, w) {
  Object.defineProperty(el, 'getBoundingClientRect', { value: () => ({ width: w, height: 400 }), configurable: true });
}

describe('一键全屏：机身宽度锁定', () => {
  test('lock 记住当前像素宽并内联固定；容器变宽后重复 lock 不重测；unlock 恢复自适应', () => {
    const c = mkCase('tw-case');
    setWidth(c, 280);
    const ctrl = Object.create(TypewriterFeature);
    Object.assign(ctrl, { _case: c, _zenLockedWidth: null, _applyScale: jest.fn() });

    ctrl._setZenFrameLock(true);
    expect(c.style.width).toBe('280px');
    expect(ctrl._zenLockedWidth).toBe('280px');

    setWidth(c, 420);   // 全屏容器变宽
    ctrl._setZenFrameLock(true);
    expect(c.style.width).toBe('280px');   // 不随容器放大

    ctrl._setZenFrameLock(false);
    expect(c.style.width).toBe('');
    expect(ctrl._zenLockedWidth).toBeNull();
    expect(ctrl._applyScale).toHaveBeenCalledTimes(1);
  });

  test('手动塑形机身（.tw-free-form）尺寸归用户掌控，不被锁定覆写', () => {
    const c = mkCase('tw-case tw-free-form', '360px');
    setWidth(c, 360);
    const ctrl = Object.create(TypewriterFeature);
    Object.assign(ctrl, { _case: c, _zenLockedWidth: null, _applyScale: jest.fn() });

    ctrl._setZenFrameLock(true);
    expect(c.style.width).toBe('360px');
    expect(ctrl._zenLockedWidth).toBeNull();
  });
});

describe('一键全屏：世界中心点守恒（解冻后按新视口尺寸重算视野）', () => {
  loadModule('services/CanvasViewport.js', ['CanvasViewport']);
  loadModule('handlers/features/CardInteractions.js', ['CardInteractions'], {
    byId: () => null,
    WritingDoc: { setPos: (n) => n, setText: (n) => n, setOrder: (n) => n, orderIds: () => [] },
    ModePolicy: { usesCardInteractions: () => true, snapObjects: () => false, cardMaxLen: () => 1000 },
    ObjectSnap: { targetsOf: () => [], regionOf: () => ({ x: 0, y: 0, w: 0, h: 0 }) },
    SnapResolver: { resolveMove: ({ dx, dy }) => ({ dx, dy }) },
    fitCardText: () => {}, isFromTextEntry: () => false, deepActiveElement: () => document.activeElement, MAX_LEN: 1000,
  });

  function mkCtrl(w, h, offset) {
    const el = document.createElement('div');
    const canvas = document.createElement('div');
    const c = document.createElement('div');
    c.className = 'tw-case';
    Object.defineProperty(el, 'clientWidth', { value: w, configurable: true });
    Object.defineProperty(el, 'clientHeight', { value: h, configurable: true });
    Object.defineProperty(c, 'getBoundingClientRect', { value: () => ({ width: 420 }), configurable: true });
    const ctrl = Object.create(TypewriterFeature);
    Object.assign(ctrl, {
      _state: {}, _el: el, _canvas: canvas, _case: c,
      _canvasOffset: { ...offset },
      _zenLockedWidth: null, _zenWorldCenter: null,
      _applyScale: jest.fn(),
      _setCanvasOffset(x, y) { this._canvasOffset = { x, y, scale: 1 }; },
      _scheduleCull: jest.fn(), _syncZoomUI: jest.fn(), _scheduleSave: jest.fn(),
    });
    return ctrl;
  }

  test('冻结前记录视口中心世界点；解冻后新宽 705→1470 时 offset.x 补偿 +382.5，世界点守恒', () => {
    const ctrl = mkCtrl(705, 800, { x: 516, y: 1910, scale: 1 });
    const wc = ctrl._viewportWorldCenter();
    expect(wc.x).toBeCloseTo(352.5 - 516);
    expect(wc.y).toBeCloseTo(400 - 1910);
    ctrl._setZenFrameLock(true);
    expect(ctrl._zenWorldCenter).toEqual(wc);

    Object.defineProperty(ctrl._el, 'clientWidth', { value: 1470, configurable: true });
    ctrl._restoreZenWorldCenter();
    expect(ctrl._canvasOffset.x).toBeCloseTo(516 + (1470 - 705) / 2);
    expect(ctrl._canvasOffset.y).toBeCloseTo(1910);
    expect(ctrl._canvasOffset.scale).toBe(1);
    // 恢复后同一世界点仍在新视口中心
    const wc2 = ctrl._viewportWorldCenter();
    expect(wc2.x).toBeCloseTo(wc.x);
    expect(wc2.y).toBeCloseTo(wc.y);
    expect(ctrl._zenWorldCenter).toBeNull();
  });

  test('源码契约：解冻后以 scroll:zen-recenter 触发，直接读新布局尺寸计算', () => {
    const fs = require('fs');
    const path = require('path');
    const sm = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'scrollManager.js'), 'utf8');
    expect(sm).toMatch(/type === 'scroll:zen-recenter'/);
    expect(sm).toMatch(/clientWidth\/clientHeight[\s\S]*?_restoreZenWorldCenter\(\)/);
    const sv = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', 'src', 'views', 'ScrollView.ts'), 'utf8');
    expect(sv).toMatch(/scroll:zen-recenter/);
  });

  test('单栏折叠：冻结期 capture 记录锚点，解冻后不锁机身宽仍守恒世界中心并清空锚点', () => {
    global.ScrollManager = { _zenFrameLock: false };
    try {
      const ctrl = mkCtrl(280, 800, { x: 516, y: 1910, scale: 1 });
      ctrl._captureZenWorldCenter();
      const wc0 = ctrl._viewportWorldCenter();
      expect(ctrl._zenWorldCenter).toEqual(wc0);

      Object.defineProperty(ctrl._el, 'clientWidth', { value: 980, configurable: true });
      ctrl._setZenFrameLock(false);   // 解冻后一次性 _applyScale（不锁机身宽）
      expect(ctrl._case.style.width).toBe('');
      expect(ctrl._applyScale).toHaveBeenCalledTimes(1);
      ctrl._restoreZenWorldCenter();
      expect(ctrl._viewportWorldCenter().x).toBeCloseTo(wc0.x);
      expect(ctrl._viewportWorldCenter().y).toBeCloseTo(wc0.y);
      expect(ctrl._zenWorldCenter).toBeNull();
    } finally {
      delete global.ScrollManager;
    }
  });

  test('退出解冻时布局已缩回但 offset 未补偿，不得重新采样错误中心；进出全屏世界点全程守恒', () => {
    global.ScrollManager = { _zenFrameLock: true };
    try {
      const ctrl = mkCtrl(260, 728, { x: 516, y: 1910, scale: 1 });
      const wc0 = ctrl._viewportWorldCenter();
      ctrl._setZenFrameLock(true);
      expect(ctrl._zenWorldCenter).toEqual(wc0);

      // 进入解冻：容器变宽 260 → 1024，仍处全屏态
      Object.defineProperty(ctrl._el, 'clientWidth', { value: 1024, configurable: true });
      ctrl._restoreZenWorldCenter();
      expect(ctrl._viewportWorldCenter().x).toBeCloseTo(wc0.x);
      expect(ctrl._zenWorldCenter).not.toBeNull();   // 锚点保留供退出使用

      // 退出解冻：postMessage 到达时 iframe 已缩回 260，offset 仍是全屏态
      global.ScrollManager._zenFrameLock = false;
      Object.defineProperty(ctrl._el, 'clientWidth', { value: 260, configurable: true });
      ctrl._setZenFrameLock(false);
      expect(ctrl._zenWorldCenter).toEqual(wc0);     // 未被漂移后的视口重新采样
      ctrl._restoreZenWorldCenter();
      expect(ctrl._viewportWorldCenter().x).toBeCloseTo(wc0.x);
      expect(ctrl._viewportWorldCenter().y).toBeCloseTo(wc0.y);
      expect(ctrl._canvasOffset.x).toBeCloseTo(516);
      expect(ctrl._zenWorldCenter).toBeNull();
    } finally {
      delete global.ScrollManager;
    }
  });
});
