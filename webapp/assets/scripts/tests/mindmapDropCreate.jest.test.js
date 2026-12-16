/**
 * @jest-environment jsdom
 */
// 思维子弹：拖出连线到空白处松手 → 自动新建一颗子弹并连上（便签/写作档仍落空作废）。
const { loadModule } = require('./__helpers__/testUtils');

// ===== 1. LinkLayer 侧：onCreateFromDrop 协议 =====
const { LinkLayer } = loadModule('services/LinkLayer.js', ['LinkLayer']);

function makeLayer(extra = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
  Object.defineProperty(container, 'offsetWidth', { configurable: true, get: () => 800 });
  const mk = (id, left) => {
    const el = document.createElement('div');
    el.className = 'tw-card';
    el.dataset.id = id;
    Object.defineProperty(el, 'offsetWidth', { configurable: true, get: () => 100 });
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => 60 });
    Object.defineProperty(el, 'offsetLeft', { configurable: true, get: () => left });
    Object.defineProperty(el, 'offsetTop', { configurable: true, get: () => 100 });
    container.appendChild(el);
    return el;
  };
  const from = mk('a', 100);
  const to = mk('b', 400);
  const addLink = jest.fn(() => true);
  const layer = new LinkLayer({
    container, nodeSelector: '.tw-card',
    getLinks: () => [], setLinks: () => {},
    addLink, removeLink: () => {}, removeLinksOf: () => {}, onChange: () => {},
    ...extra,
  });
  return { layer, container, from, to, addLink };
}

function firePointer(type, x, y) {
  const ev = new Event(type, { bubbles: true });
  Object.defineProperty(ev, 'clientX', { value: x });
  Object.defineProperty(ev, 'clientY', { value: y });
  document.dispatchEvent(ev);
}

describe('LinkLayer.startConnect：拖到空白松开触发 onCreateFromDrop', () => {
  beforeEach(() => {
    global.requestAnimationFrame = (cb) => { cb(0); return 1; };
    global.cancelAnimationFrame = () => {};
  });
  afterEach(() => { document.body.replaceChildren(); });

  test('拖出足够距离落空 → 调用 onCreateFromDrop(fromId, clientX, clientY)，不调 addLink', () => {
    const onCreateFromDrop = jest.fn();
    const { layer, from, addLink } = makeLayer({ onCreateFromDrop });
    layer.nodeAtPoint = jest.fn(() => null);
    layer.startConnect(from, { clientX: 150, clientY: 130 });
    firePointer('pointermove', 320, 300);
    firePointer('pointerup', 320, 300);
    expect(onCreateFromDrop).toHaveBeenCalledTimes(1);
    expect(onCreateFromDrop).toHaveBeenCalledWith('a', 320, 300);
    expect(addLink).not.toHaveBeenCalled();
  });

  test('拖出过程中预览线变 is-valid（提示松手会新建并向鼠标延伸）', () => {
    const onCreateFromDrop = jest.fn();
    const { layer, from } = makeLayer({ onCreateFromDrop });
    layer.nodeAtPoint = jest.fn(() => null);
    layer.startConnect(from, { clientX: 150, clientY: 130 });
    firePointer('pointermove', 320, 300);
    expect(layer._ctlSvg.querySelector('.tw-link.is-temp').classList.contains('is-valid')).toBe(true);
    // 吸附点只在命中真实目标时出现：新建路径不显示
    expect(layer._ctlSvg.querySelector('.tw-link-snap').classList.contains('is-on')).toBe(false);
    firePointer('pointerup', 320, 300);
  });

  test('只点一下锚点（拖出距离不足门槛）→ 不新建', () => {
    const onCreateFromDrop = jest.fn();
    const { layer, from } = makeLayer({ onCreateFromDrop });
    layer.nodeAtPoint = jest.fn(() => null);
    layer.startConnect(from, { clientX: 150, clientY: 130 });
    firePointer('pointermove', 156, 134);   // 距离 ≈ 7.2px < 24
    firePointer('pointerup', 156, 134);
    expect(onCreateFromDrop).not.toHaveBeenCalled();
  });

  test('未提供 onCreateFromDrop（便签/写作档）→ 落空仍作废', () => {
    const { layer, from, addLink } = makeLayer();
    layer.nodeAtPoint = jest.fn(() => null);
    layer.startConnect(from, { clientX: 150, clientY: 130 });
    firePointer('pointermove', 320, 300);
    firePointer('pointerup', 320, 300);
    expect(addLink).not.toHaveBeenCalled();
  });

  test('命中已有节点 → 仍走 addLink，不走新建', () => {
    const onCreateFromDrop = jest.fn();
    const { layer, from, to, addLink } = makeLayer({ onCreateFromDrop });
    layer.nodeAtPoint = jest.fn(() => to);
    layer.startConnect(from, { clientX: 150, clientY: 130 });
    firePointer('pointermove', 420, 130);
    firePointer('pointerup', 420, 130);
    expect(addLink).toHaveBeenCalledWith('a', 'b');
    expect(onCreateFromDrop).not.toHaveBeenCalled();
  });
});

// ===== 2. 导图宿主侧：_createBulletFromDrop =====
const STORE = {
  loadMindmapGroupDoc: jest.fn(), saveMindmapGroupDoc: jest.fn(),
  ensureMindmapIndex: jest.fn(), createMindmapGroup: jest.fn(),
  setMindmapCurrent: jest.fn(), deleteMindmapGroup: jest.fn(), renameMindmapGroup: jest.fn(),
};
global.TypewriterStore = STORE;
const _b1mod = (p, n) => { const m = loadModule(p, [n]); if (!global[n]) global[n] = m[n]; };
_b1mod('handlers/features/mindmapDoc.js', 'MindmapDoc');
_b1mod('services/SpatialIndex.js', 'SpatialIndex');
const { MindmapFeature: MM } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature'], {
  TypewriterStore: STORE, SpatialIndex: global.SpatialIndex,
});

function makeMM() {
  const mm = Object.create(MM);
  mm.NODE_CAP = 500;
  mm._nodes = [{ id: 'a', text: '源', x: 0, y: 0, color: '', note: '' }];
  mm._links = [];
  mm._els = new Map();
  // 源节点 DOM：200x40（坐标 0,0）
  const srcEl = document.createElement('div');
  Object.defineProperty(srcEl, 'offsetWidth', { configurable: true, get: () => 200 });
  Object.defineProperty(srcEl, 'offsetHeight', { configurable: true, get: () => 40 });
  mm._els.set('a', srcEl);
  mm._clientToCanvas = (x, y) => ({ x, y });   // 测试直接以 client 当画布坐标
  // 保留真实 _mutate：其内部先 push 撤销栈再执行变更（验证一次撤销）
  mm._mountNode = jest.fn();
  mm._refreshEmpty = jest.fn();
  mm._scheduleSave = jest.fn();
  mm._select = jest.fn();
  mm._enterEdit = jest.fn();
  mm._msg = jest.fn();
  mm._linkLayer = { render: jest.fn() };
  mm._undoStack = { push: jest.fn() };
  return mm;
}

describe('MindmapFeature._createBulletFromDrop：落点新建并连线', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); document.body.replaceChildren(); });

  test('在落点新建子弹 + 连到源子弹 + 选中并进入编辑（一次撤销）', () => {
    const mm = makeMM();
    const id = mm._createBulletFromDrop('a', 500, 300);
    expect(id).toBeTruthy();
    expect(mm._nodes).toHaveLength(2);
    const n = mm._nodes.find((x) => x.id === id);
    expect(n.text).toBe('');
    // 落点居中：EST_W=132, EST_H=40 由 MindmapDoc 给出
    expect(n.x).toBe(Math.round(500 - global.MindmapDoc.EST_W / 2));
    expect(n.y).toBe(Math.round(300 - global.MindmapDoc.EST_H / 2));
    expect(mm._links).toHaveLength(1);
    expect(mm._links[0]).toMatchObject({ from: 'a', to: id });
    expect(mm._undoStack.push).toHaveBeenCalledTimes(1); // 新建 + 连线同一撤销步（只留档一次）
    expect(mm._mountNode).toHaveBeenCalledTimes(1);
    expect(mm._refreshEmpty).toHaveBeenCalledTimes(1);
    expect(mm._scheduleSave).toHaveBeenCalled();
    expect(mm._select).toHaveBeenCalledWith(id);
    expect(mm._linkLayer.render).toHaveBeenCalledTimes(1);
    jest.runAllTimers();
    expect(mm._enterEdit).toHaveBeenCalledWith(id);
  });

  test('落回源子弹自身范围 → 取消（不新建、不连线）', () => {
    const mm = makeMM();
    expect(mm._createBulletFromDrop('a', 100, 20)).toBeNull();
    expect(mm._nodes).toHaveLength(1);
    expect(mm._links).toHaveLength(0);
    expect(mm._undoStack.push).not.toHaveBeenCalled();
    expect(mm._select).not.toHaveBeenCalled();
  });

  test('源节点不存在 → 返回 null，不做任何事', () => {
    const mm = makeMM();
    expect(mm._createBulletFromDrop('missing', 500, 300)).toBeNull();
    expect(mm._nodes).toHaveLength(1);
    expect(mm._undoStack.push).not.toHaveBeenCalled();
  });

  test('达到 NODE_CAP 时提示软上限（但仍新建）', () => {
    const mm = makeMM();
    mm.NODE_CAP = 1;
    mm._createBulletFromDrop('a', 500, 300);
    expect(mm._msg).toHaveBeenCalledWith(expect.stringContaining('软上限'));
    expect(mm._nodes).toHaveLength(2);
  });
});
