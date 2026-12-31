// 共享画布键位(C2) / 共享手势(C3) 机制收敛的回归测试。
// 用 loadModule 加载（自动剥离 ES import，依赖经 globalThis 副作用解析）。
const { loadModule } = require('./__helpers__/testUtils');

let CanvasGestures, CanvasKeys;
beforeAll(() => {
  loadModule('services/CanvasViewport.js', []);
  loadModule('utils/domRef.js', []);
  ({ CanvasGestures } = loadModule('services/CanvasGestures.js', ['CanvasGestures']));
  ({ CanvasKeys } = loadModule('services/CanvasKeys.js', ['CanvasKeys']));
  if (typeof globalThis.isFromTextEntry !== 'function') globalThis.isFromTextEntry = () => false;
});

function fireKey(target, opts) {
  const e = new window.KeyboardEvent('keydown', Object.assign({ bubbles: true, cancelable: true }, opts));
  target.dispatchEvent(e);
  return e;
}
function fireKeyUp(target, opts) {
  const e = new window.KeyboardEvent('keyup', Object.assign({ bubbles: true, cancelable: true }, opts));
  target.dispatchEvent(e);
  return e;
}
function firePointer(target, type, opts) {
  const e = new window.MouseEvent(type, Object.assign({ bubbles: true, cancelable: true }, opts));
  Object.defineProperty(e, 'pointerId', { value: opts && opts.pointerId != null ? opts.pointerId : 1 });
  Object.defineProperty(e, 'pointerType', { value: (opts && opts.pointerType) || 'mouse' });
  target.dispatchEvent(e);
  return e;
}
const flushFrame = () => new Promise((r) => setTimeout(r, 30));

describe('CanvasKeys 共享键位（C2）', () => {
  test('⌘+= 触发 zoomByCenter(step) 且 stopImmediatePropagation 阻断同 target 后续监听', () => {
    const calls = [];
    const detach = CanvasKeys.bind({
      isActive: () => true,
      zoomByCenter: (f) => calls.push(['zoom', f]),
      zoomReset: () => calls.push(['reset']),
      fitView: () => calls.push(['fit']),
      fitSelection: () => calls.push(['fitSel']),
      toggleHand: () => calls.push(['hand']),
    });
    const blocker = jest.fn();
    document.addEventListener('keydown', blocker, true);
    fireKey(document, { code: 'Equal', key: '=', metaKey: true });
    expect(calls).toEqual([['zoom', 1.25]]);
    expect(blocker).not.toHaveBeenCalled();   // 阻断了后续监听器（双响根因）
    detach();
    document.removeEventListener('keydown', blocker, true);
  });

  test('非激活模式完全不响应', () => {
    const calls = [];
    CanvasKeys.bind({
      isActive: () => false,
      zoomByCenter: () => calls.push('zoom'),
      zoomReset: () => calls.push('reset'),
      fitView: () => calls.push('fit'),
      fitSelection: () => calls.push('fitSel'),
      toggleHand: () => calls.push('hand'),
    });
    fireKey(document, { code: 'Equal', key: '=', metaKey: true });
    expect(calls).toEqual([]);
  });

  test('Shift+2 → fitSelection；H → toggleHand；⌘0 → zoomReset', () => {
    const calls = [];
    const detach = CanvasKeys.bind({
      isActive: () => true,
      zoomByCenter: () => {},
      zoomReset: () => calls.push('reset'),
      fitView: () => calls.push('fit'),
      fitSelection: () => calls.push('fitSel'),
      toggleHand: () => calls.push('hand'),
    });
    fireKey(document, { code: 'Digit2', shiftKey: true });
    fireKey(document, { code: 'KeyH' });
    fireKey(document, { code: 'Digit0', metaKey: true });
    expect(calls).toEqual(['fitSel', 'hand', 'reset']);
    detach();
  });
});

describe('CanvasGestures 共享手势（C3）', () => {
  test('滚轮：⌘=缩放 / Shift=横移 / 普通=平移 / Alt=普通平移（单卡缩放快捷键已移除）', () => {
    const calls = [];
    const host = document.createElement('div');
    document.body.appendChild(host);
    CanvasGestures.installWheel(host, {
      isActive: () => true,
      getView: () => ({ x: 0, y: 0, scale: 1 }),
      zoomAt: (cx, cy, f) => calls.push(['zoom', cx, cy, f]),
      panBy: (dx, dy) => calls.push(['pan', dx, dy]),
    });
    const wheel = (opts) => host.dispatchEvent(new window.WheelEvent('wheel', Object.assign({ bubbles: true, cancelable: true }, opts)));
    wheel({ metaKey: true, clientX: 10, clientY: 20, deltaY: -100 });
    expect(calls[0][0]).toBe('zoom');
    expect(calls[0][1]).toBe(10); expect(calls[0][2]).toBe(20);
    expect(typeof calls[0][3]).toBe('number');
    wheel({ shiftKey: true, deltaY: 50 });
    expect(calls[1]).toEqual(['pan', -50, 0]);
    wheel({ deltaX: 30, deltaY: 40 });
    expect(calls[2]).toEqual(['pan', -30, -40]);
    calls.length = 0;
    wheel({ altKey: true, deltaY: 10 });
    expect(calls).toEqual([['pan', -0, -10]]);   // 单卡缩放快捷键已移除：Alt+滚轮按普通平移处理
  });

  test('滚轮：浮层/对话框内的滚轮不被画布平移劫持（回归：整篇预览窗滚不动）', () => {
    const calls = [];
    const host = document.createElement('div');
    const overlay = document.createElement('div');
    overlay.className = 'tw-preview-modal';
    const body = document.createElement('textarea');
    overlay.appendChild(body);
    host.appendChild(overlay);
    document.body.appendChild(host);
    CanvasGestures.installWheel(host, {
      isActive: () => true,
      getView: () => ({ x: 0, y: 0, scale: 1 }),
      zoomAt: () => calls.push(['zoom']),
      panBy: () => calls.push(['pan']),
    });
    const fire = (el) => el.dispatchEvent(new window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 40 }));
    fire(body);
    expect(calls).toEqual([]);            // 浮层内滚轮不驱动画布（交由只读框自身滚动）
    fire(host);
    expect(calls).toEqual([['pan']]);     // 画布自身的滚轮仍照常平移
  });

  test('空格抓手：state.spaceDown 随按键切换并加 is-hand', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const hand = CanvasGestures.installSpaceHand(host, { isActive: () => true });
    fireKey(document, { code: 'Space' });
    expect(hand.state.spaceDown).toBe(true);
    expect(host.classList.contains('is-hand')).toBe(true);
    fireKeyUp(document, { code: 'Space' });
    expect(hand.state.spaceDown).toBe(false);
    expect(host.classList.contains('is-hand')).toBe(false);
    hand.destroy();
    host.remove();
  });

  test('attach：左键空白→onEmptyPointerDown；空格+左键→平移（onBeforePan+setView+onPanEnd）', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const log = [];
    let view = { x: 0, y: 0, scale: 1 };
    const hand = CanvasGestures.installSpaceHand(host, { isActive: () => true });
    const detach = CanvasGestures.attach(host, {
      isActive: () => true,
      state: hand.state,
      getView: () => view,
      setView: (v) => { view = v; log.push(['setView', v.x, v.y]); },
      getScale: () => view.scale,
      zoomAt: () => {},
      panBy: () => {},
      onBeforePan: () => log.push('beforePan'),
      onPanStart: () => log.push('panStart'),
      onPanEnd: () => log.push('panEnd'),
      onEmptyPointerDown: () => log.push('empty'),
    });

    // 左键空白
    firePointer(host, 'pointerdown', { button: 0, clientX: 100, clientY: 100 });
    expect(log).toEqual(['empty']);

    // 空格 + 左键 → 平移
    log.length = 0;
    fireKey(document, { code: 'Space' });   // state.spaceDown = true
    firePointer(host, 'pointerdown', { button: 0, clientX: 100, clientY: 100 });
    expect(log).toContain('beforePan');
    expect(log).toContain('panStart');
    firePointer(window, 'pointermove', { clientX: 150, clientY: 120 });
    await flushFrame();   // startPan 已 rAF 合帧
    expect(log.some((l) => Array.isArray(l) && l[0] === 'setView' && l[1] === 50 && l[2] === 20)).toBe(true);
    firePointer(window, 'pointerup', { clientX: 150, clientY: 120 });
    expect(log).toContain('panEnd');

    fireKeyUp(document, { code: 'Space' });   // 复位
    detach();
    hand.destroy();
    host.remove();
  });

  test('attach：双指 → 进入捏合（onPinchWillStart，且不触发 empty/pan）', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const log = [];
    const hand = CanvasGestures.installSpaceHand(host, { isActive: () => true });
    const detach = CanvasGestures.attach(host, {
      isActive: () => true,
      state: hand.state,
      getView: () => ({ x: 0, y: 0, scale: 1 }),
      setView: () => {},
      getScale: () => 1,
      zoomAt: () => {},
      panBy: () => {},
      onPinchWillStart: () => log.push('pinchWillStart'),
      onEmptyPointerDown: () => log.push('empty'),
    });
    firePointer(host, 'pointerdown', { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    firePointer(host, 'pointerdown', { pointerId: 2, button: 0, clientX: 200, clientY: 200 });
    expect(log).toContain('pinchWillStart');
    detach();
    hand.destroy();
    host.remove();
  });

  test('三指落下不再叠加第二套捏合：一次移动只应用一次（缩放不被连乘）', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const log = [];
    let view = { x: 0, y: 0, scale: 1 };
    const hand = CanvasGestures.installSpaceHand(host, { isActive: () => true });
    const detach = CanvasGestures.attach(host, {
      isActive: () => true,
      state: hand.state,
      getView: () => view,
      setView: (v) => { view = v; log.push(['setView', v.x, v.y]); },
      getScale: () => view.scale,
      zoomAt: () => log.push(['zoom']),
      panBy: () => {},
    });

    firePointer(host, 'pointerdown', { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    firePointer(host, 'pointerdown', { pointerId: 2, button: 0, clientX: 200, clientY: 200 });
    // 第三根手指落下：原判断 `ptrs.size >= 2` 会在此再起一套 pinch（两套 window 监听）
    firePointer(host, 'pointerdown', { pointerId: 3, button: 0, clientX: 300, clientY: 300 });

    log.length = 0;
    firePointer(window, 'pointermove', { pointerId: 2, clientX: 240, clientY: 240 });
    firePointer(window, 'pointermove', { pointerId: 2, clientX: 260, clientY: 260 });

    // 只有一套监听 → 第二次移动产生且仅产生一次 zoom / setView
    expect(log.filter((x) => x[0] === 'zoom').length).toBe(1);
    expect(log.filter((x) => x[0] === 'setView').length).toBe(1);

    detach();
    hand.destroy();
    host.remove();
  });
});

describe('抓手/空格态下的平移优先级（对齐 Excalidraw 手工具）', () => {
  function makeHost() {
    const host = document.createElement('div');
    const card = document.createElement('div');
    card.className = 'tw-card';
    const resize = document.createElement('div');
    resize.className = 'tw-card-resize';
    card.appendChild(resize);
    host.appendChild(card);
    document.body.appendChild(host);
    return { host, card, resize };
  }

  function setup(host) {
    const log = [];
    let view = { x: 0, y: 0, scale: 1 };
    const hand = CanvasGestures.installSpaceHand(host, { isActive: () => true });
    const detach = CanvasGestures.attach(host, {
      isActive: () => true,
      state: hand.state,
      getView: () => view,
      setView: (v) => { view = v; log.push(['setView', v.x, v.y]); },
      getScale: () => view.scale,
      zoomAt: () => {},
      panBy: () => {},
      onBeforePan: () => log.push('beforePan'),
      onPanEnd: () => log.push('panEnd'),
      onEmptyPointerDown: () => log.push('empty'),
    });
    return { log, hand, detach };
  }

  test('handTool 开启：抓在卡片上 → 平移（不触发框选/清选）', async () => {
    const { host, card } = makeHost();
    const { log, hand, detach } = setup(host);
    hand.toggleHand();   // state.handTool = true
    firePointer(card, 'pointerdown', { pointerId: 1, pointerType: 'touch', button: 0, clientX: 100, clientY: 100 });
    expect(log).toContain('beforePan');
    expect(log).not.toContain('empty');
    log.length = 0;
    firePointer(window, 'pointermove', { pointerId: 1, clientX: 150, clientY: 120 });
    await flushFrame();
    expect(log.some((l) => Array.isArray(l) && l[0] === 'setView')).toBe(true);
    firePointer(window, 'pointerup', { pointerId: 1 });
    detach(); hand.destroy(); host.remove();
  });

  test('handTool 开启：抓在真控件（缩放手柄）上 → 仍交还自身，不平移', () => {
    const { host, resize } = makeHost();
    const { log, hand, detach } = setup(host);
    hand.toggleHand();
    firePointer(resize, 'pointerdown', { pointerId: 1, pointerType: 'touch', button: 0 });
    expect(log).not.toContain('beforePan');
    expect(log).not.toContain('empty');
    detach(); hand.destroy(); host.remove();
  });

  test('未开抓手：抓在卡片上 → 交还卡片自身（不平移、不框选）', () => {
    const { host, card } = makeHost();
    const { log, hand, detach } = setup(host);
    firePointer(card, 'pointerdown', { pointerId: 1, pointerType: 'touch', button: 0 });
    expect(log).not.toContain('beforePan');
    expect(log).not.toContain('empty');
    detach(); hand.destroy(); host.remove();
  });

  test('中键抓在卡片上 → 平移（不触发框选），无需开抓手', async () => {
    const { host, card } = makeHost();
    const { log, hand, detach } = setup(host);
    firePointer(card, 'pointerdown', { pointerId: 1, pointerType: 'mouse', button: 1, clientX: 100, clientY: 100 });
    expect(log).toContain('beforePan');
    expect(log).not.toContain('empty');
    firePointer(window, 'pointermove', { pointerId: 1, clientX: 150, clientY: 120 });
    await flushFrame();
    expect(log.some((l) => Array.isArray(l) && l[0] === 'setView')).toBe(true);
    firePointer(window, 'pointerup', { pointerId: 1 });
    expect(log).toContain('panEnd');
    detach(); hand.destroy(); host.remove();
  });

  test('平移中第二指落下 → 平移让位给捏合（不叠加）', () => {
    const { host } = makeHost();
    const { log, hand, detach } = setup(host);
    hand.toggleHand();
    firePointer(host, 'pointerdown', { pointerId: 1, pointerType: 'touch', button: 0, clientX: 100, clientY: 100 });
    expect(log).toContain('beforePan');
    log.length = 0;
    firePointer(host, 'pointerdown', { pointerId: 2, pointerType: 'touch', button: 0, clientX: 200, clientY: 200 });
    expect(log).toContain('panEnd');   // 起捏合时平移被结束
    detach(); hand.destroy(); host.remove();
  });

  test('startPan rAF 合帧：一帧内多次 pointermove 只应用一次，松手补终态不丢最后一帧', async () => {
    const { host, card } = makeHost();
    const { log, hand, detach } = setup(host);
    hand.toggleHand();
    firePointer(card, 'pointerdown', { pointerId: 1, pointerType: 'touch', button: 0, clientX: 100, clientY: 100 });
    log.length = 0;
    // 同一帧内 5 次高频 pointermove（模拟 120~240Hz 触控板）
    for (let i = 1; i <= 5; i++) {
      firePointer(window, 'pointermove', { pointerId: 1, clientX: 100 + i * 10, clientY: 100 + i * 5 });
    }
    expect(log.filter((l) => Array.isArray(l) && l[0] === 'setView')).toHaveLength(0);
    await flushFrame();
    const applied = log.filter((l) => Array.isArray(l) && l[0] === 'setView');
    expect(applied).toHaveLength(1);
    expect(applied[0]).toEqual(['setView', 50, 25]);   // 只取最新坐标
    // 松手前又来一帧未及渲染的位移 → 松手立即补一次终态
    log.length = 0;
    firePointer(window, 'pointermove', { pointerId: 1, clientX: 180, clientY: 140 });
    firePointer(window, 'pointerup', { pointerId: 1 });
    expect(log.filter((l) => Array.isArray(l) && l[0] === 'setView')).toEqual([['setView', 80, 40]]);
    expect(log).toContain('panEnd');
    detach(); hand.destroy(); host.remove();
  });
});
