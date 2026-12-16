/**
 * @jest-environment jsdom
 */
// 连线拖拽的「吸附与反馈」：命中目标时预览线终点吸附到目标边缘锚点、
// 吸附点显现、已连过的两端显示 is-dup；松手后吸附点清理。
const { loadModule } = require('./__helpers__/testUtils');

const { LinkLayer } = loadModule('services/LinkLayer.js', ['LinkLayer']);

function makeLayer(links) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
  Object.defineProperty(container, 'offsetWidth', { configurable: true, get: () => 800 });
  const from = document.createElement('div');
  from.className = 'tw-card';
  from.dataset.id = 'a';
  Object.defineProperty(from, 'offsetWidth', { configurable: true, get: () => 100 });
  Object.defineProperty(from, 'offsetHeight', { configurable: true, get: () => 60 });
  Object.defineProperty(from, 'offsetLeft', { configurable: true, get: () => 100 });
  Object.defineProperty(from, 'offsetTop', { configurable: true, get: () => 100 });
  container.appendChild(from);
  const to = document.createElement('div');
  to.className = 'tw-card';
  to.dataset.id = 'b';
  Object.defineProperty(to, 'offsetWidth', { configurable: true, get: () => 100 });
  Object.defineProperty(to, 'offsetHeight', { configurable: true, get: () => 60 });
  Object.defineProperty(to, 'offsetLeft', { configurable: true, get: () => 400 });
  Object.defineProperty(to, 'offsetTop', { configurable: true, get: () => 100 });
  container.appendChild(to);
  const addLink = jest.fn(() => true);
  const layer = new LinkLayer({
    container, nodeSelector: '.tw-card',
    getLinks: () => links, setLinks: () => {},
    addLink, removeLink: () => {}, removeLinksOf: () => {}, onChange: () => {},
  });
  return { layer, container, from, to, addLink };
}

function firePointer(type, x, y) {
  const ev = new Event(type, { bubbles: true });
  Object.defineProperty(ev, 'clientX', { value: x });
  Object.defineProperty(ev, 'clientY', { value: y });
  document.dispatchEvent(ev);
}

describe('startConnect 吸附与反馈', () => {
  beforeEach(() => { global.requestAnimationFrame = (cb) => { cb(0); return 1; }; });

  test('命中目标：预览终点吸附到目标左边缘，吸附点显现', () => {
    const { layer, from, to } = makeLayer([]);
    layer.nodeAtPoint = jest.fn(() => to);
    layer.startConnect(from, { clientX: 150, clientY: 130 });
    firePointer('pointermove', 420, 130);   // 指针在 b 内部
    const ctrl = layer._ctlSvg;
    const snap = ctrl.querySelector('.tw-link-snap');
    const temp = ctrl.querySelector('.tw-link.is-temp');
    expect(snap.classList.contains('is-on')).toBe(true);
    expect(temp.classList.contains('is-valid')).toBe(true);
    // 终点 x 应吸附到 b 左边缘 400（而非指针 420）
    const nums = temp.getAttribute('d').match(/[-+]?\d*\.?\d+/g).map(Number);
    expect(nums[nums.length - 2]).toBeCloseTo(400, 0);
    expect(Number(snap.getAttribute('cx'))).toBeCloseTo(400, 0);
    firePointer('pointerup', 420, 130);
    expect(ctrl.querySelector('.tw-link-snap')).toBeNull();   // 清理
  });

  test('未命中目标：吸附点隐藏、预览线不 is-valid', () => {
    const { layer, from, to } = makeLayer([]);
    layer.nodeAtPoint = jest.fn(() => null);
    layer.startConnect(from, { clientX: 150, clientY: 130 });
    firePointer('pointermove', 300, 300);   // 空白处
    const ctrl = layer._ctlSvg;
    expect(ctrl.querySelector('.tw-link-snap').classList.contains('is-on')).toBe(false);
    expect(ctrl.querySelector('.tw-link.is-temp').classList.contains('is-valid')).toBe(false);
    firePointer('pointerup', 300, 300);
  });

  test('已连过的两端：预览线加 is-dup，松手仍不重复建线（宿主去重）', () => {
    const links = [{ from: 'a', to: 'b' }];
    const { layer, from, to, addLink } = makeLayer(links);
    layer.nodeAtPoint = jest.fn(() => to);
    layer.startConnect(from, { clientX: 150, clientY: 130 });
    firePointer('pointermove', 420, 130);
    const temp = layer._ctlSvg.querySelector('.tw-link.is-temp');
    expect(temp.classList.contains('is-dup')).toBe(true);
    firePointer('pointerup', 420, 130);
    expect(addLink).toHaveBeenCalledWith('a', 'b');   // 委托仍调用，宿主 addLink 去重
  });
});
