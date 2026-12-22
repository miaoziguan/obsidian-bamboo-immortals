/**
 * @jest-environment jsdom
 */
// 实证「切便签组是否重建画布节点 / 是否让 drop 监听失效」这一事实（决定修复方案范围）。
// 关键结论预期：当前代码中切组既不重建 .tw-canvas，也不重跑 MaterialMarket.init，
// drop 监听在 switch 前后挂在同一个 canvas 节点上、_installed 永不清空 → drop 始终有效。
const { loadModule } = require('./__helpers__/testUtils');

const StoreMock = {
  loadDoc: jest.fn().mockResolvedValue({ notes: [], links: [], canvasOffset: { x: 0, y: 0 }, version: 2 }),
  loadNotes: jest.fn().mockResolvedValue({ notes: [], canvasOffset: null, links: [] }),
  save: jest.fn().mockResolvedValue(undefined),
  getCurrentNotesGroup: jest.fn().mockResolvedValue({ id: 'g1' }),
  setNotesCurrent: jest.fn().mockResolvedValue(undefined),
};
global.TypewriterStore = StoreMock;
loadModule('handlers/features/twConfig.js', []); // 副作用：共享常量挂 globalThis
const _b1mod = (p, n) => { const m = loadModule(p, [n]); if (!global[n]) global[n] = m[n]; };
_b1mod('handlers/features/CardViewManager.js', 'CardViewManager');
_b1mod('handlers/features/CardInteractions.js', 'CardInteractions');
_b1mod('handlers/features/ModeController.js', 'ModeController');
_b1mod('handlers/features/PersistenceCoordinator.js', 'PersistenceCoordinator');
_b1mod('services/TypewriterStore.js', 'TypewriterStore');
_b1mod('services/SpatialIndex.js', 'SpatialIndex');
_b1mod('services/GeoCache.js', 'GeoCache');
_b1mod('services/undoStack.js', 'UndoStack');
_b1mod('handlers/features/writingDoc.js', 'WritingDoc');
_b1mod('handlers/features/mindmapFeature.js', 'MindmapFeature');
_b1mod('services/LinkLayer.js', 'LinkLayer');
_b1mod('services/ViewportCuller.js', 'ViewportCuller');
_b1mod('utils/domRef.js', 'isFromTextEntry');

// materialMarket 依赖
global.CanvasViewport = { scaleOf: () => 1, getScale: () => 1 };
global.SvgIsolate = { isolate: (s) => s };
// materialMarket 现走带缓存的隔离（stickerIsolateCache），loadModule 会剥离其 import：
const _sic2 = loadModule('utils/stickerIsolateCache.js', ['isolateStickerHtml', 'evictStickerIsolate']);
global.isolateStickerHtml = _sic2.isolateStickerHtml;
global.evictStickerIsolate = _sic2.evictStickerIsolate;
global.LinkLayer = class { constructor() {} clear() {} render() {} };
global.MindmapFeature = { mount: jest.fn() };
const { MaterialMarket } = loadModule('handlers/features/materialMarket.js', ['MaterialMarket']);
global.MaterialMarket = MaterialMarket;

const Tw = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], { TypewriterStore: StoreMock }).TypewriterFeature;

// 切组路径会触碰的 feature 方法 —— 与「画布是否重建 / drop 是否失效」无关，全部桩掉
Tw._mode = 'notes';
Tw._docBusy = false;
Tw._switching = false;
Tw._state = { notesGroupId: 'g1' };
Tw._timers = [];
Tw._canvasOffset = { x: 0, y: 0 };
Tw._clearSelection = jest.fn();
Tw._applyCanvasTransform = jest.fn();
Tw._buildCards = jest.fn();
Tw._renderLinks = jest.fn();
Tw._ensureNotesVisible = jest.fn();
Tw._scheduleSave = jest.fn();
Tw._seedSpatial = jest.fn();
Tw._observeScale = jest.fn();
Tw._mountZoomUI = jest.fn();
Tw._applyModeChrome = jest.fn();
Tw._exitAllEdits = jest.fn();
Tw._hideDocPanel = jest.fn();
Tw._persistDoc = jest.fn().mockResolvedValue(undefined);
Tw._scheduleRenderLinks = jest.fn();
Tw._refreshDocBtnLabel = jest.fn().mockResolvedValue(undefined);
Tw._renderDocPanel = jest.fn().mockResolvedValue(undefined);
Tw._showScreenMsg = jest.fn();
Tw._undoStack = { reset: jest.fn() };
// _initMaterialMarket 在 _ensureDom 中被调：改为真实 MaterialMarket.init，便于观察只绑一次
Tw._initMaterialMarket = () => MaterialMarket.init(Tw, Tw._el);

function setup() {
  const stage = document.createElement('div');
  document.body.appendChild(stage);
  Tw._ensureDom(stage); // 真实挂载：仅此处创建一次 .tw-canvas
  return stage;
}

function dropOnCanvas(canvas, payloadId) {
  const before = canvas.querySelectorAll('.bm-sticker').length;
  const ev = new Event('drop', { bubbles: true });
  ev.dataTransfer = { getData: () => JSON.stringify({ id: payloadId }), types: ['text/plain'] };
  ev.clientX = 10; ev.clientY = 10; ev.preventDefault = () => {};
  canvas.dispatchEvent(ev);
  return canvas.querySelectorAll('.bm-sticker').length - before;
}

test('切便签组不重建画布节点、drop 监听前后均有效且不累加', async () => {
  setup();
  const c0 = Tw._canvas;
  expect(c0).toBeTruthy();
  expect(c0.className).toContain('tw-canvas');

  // 模拟「已从市场下载」了一个贴纸素材
  MaterialMarket._installed['st1'] = { type: 'sticker', name: 'test-sticker', __code: '' };
  // 等 _restoreAll（init 内异步）落定，避免与手动注入竞争
  await new Promise((r) => setTimeout(r, 0));

  // —— 切组前 drop 一次 ——
  const before = dropOnCanvas(c0, 'st1');
  expect(before).toBe(1); // 生效，生成 1 个贴纸

  // —— 真实切组路径（ModeController.switchNotesGroup）——
  await ModeController.switchNotesGroup({ state: Tw._state, ctrl: Tw }, 'g2');

  // 关键事实①：画布节点未被重建（同一引用）
  expect(Tw._canvas).toBe(c0);
  expect(Tw._canvas.isConnected).toBe(true);

  // 关键事实②：切组后 drop 仍生效，且因 init 只绑一次、未累加 → 仍是 1 个
  const after = dropOnCanvas(Tw._canvas, 'st1');
  expect(after).toBe(1);
});

test('挂载顺序：_mountZoomUI 先于 _applyModeChrome（否则写作专属缩放条按钮漏露在便签档）', () => {
  Tw._mountZoomUI.mockClear();
  Tw._applyModeChrome.mockClear();
  Tw._el = null;   // 上一测试已挂载过；_ensureDom 有 `if (this._el) return` 重入守卫，清掉才能重走首挂路径
  setup();
  expect(Tw._mountZoomUI).toHaveBeenCalled();
  expect(Tw._applyModeChrome).toHaveBeenCalled();
  // 回归：applyModeChrome 按档位隐藏缩放条按钮；若先于缩放条创建调用，
  // querySelector 全落空 → 重启且在便签档时写作档工具条按钮(层级配色/连线/数字徽章)
  // 会一直露在便签工具条上，直到手动切一次档才被纠正。
  expect(Tw._mountZoomUI.mock.invocationCallOrder[0])
    .toBeLessThan(Tw._applyModeChrome.mock.invocationCallOrder[0]);
});

test('规划卡宽度手柄：createCardEl 阶段就设 data-tw-goalplan，手柄必须挂上（回归）', () => {
  Tw._el = null;
  Tw._notes = [];
  Tw._links = [];
  global.fitCardText = global.fitCardText || (() => {});
  setup();
  Tw._linkLayer = {   // setup 的 _ensureDom 会用 global.LinkLayer 桩重造，须在其后覆盖
    makeLinkable: () => {}, watchSize: () => {}, highlightFor: () => {},
    clearControls: () => {}, render: () => {}, scheduleRender: () => {},
    removeLinksOf: () => {}, unwatchSize: () => {},
  };
  Tw._mode = 'notes';
  Tw._zTop = 100;
  const mk = (text) => ({
    id: 'gp1', font: 'classic', paper: 'plain', date: '', zoom: 1, fontScale: 1, level: 'p', rot: 0, paperW: 1, text,
  });
  // 规划卡：note.text 以规划标记开头 → createCardEl 就要认出来（renderCardText 是之后才调）
  const planCard = CardViewManager.createCardEl({ state: Tw._state, ctrl: Tw }, mk('⟦BAMBOO_GOAL_PLAN⟧{"v":1,"title":"x","items":[]}'));
  expect(planCard.getAttribute('data-tw-goalplan')).toBe('1');
  expect(planCard.querySelector('.tw-card-width')).not.toBeNull();
  // 普通便签仍不挂宽度手柄
  const plainCard = CardViewManager.createCardEl({ state: Tw._state, ctrl: Tw }, mk('随便写点字'));
  expect(plainCard.getAttribute('data-tw-goalplan')).toBeNull();
  expect(plainCard.querySelector('.tw-card-width')).toBeNull();
});

test('专属便签：graduated 的规划卡在 createCardEl 阶段就定为 data-tw-goalnote，不挂规划卡宽度手柄', () => {
  Tw._el = null;
  Tw._notes = [];
  Tw._links = [];
  global.fitCardText = global.fitCardText || (() => {});
  setup();
  Tw._linkLayer = {
    makeLinkable: () => {}, watchSize: () => {}, highlightFor: () => {},
    clearControls: () => {}, render: () => {}, scheduleRender: () => {},
    removeLinksOf: () => {}, unwatchSize: () => {},
  };
  Tw._mode = 'notes';
  Tw._zTop = 100;
  const note = (text) => ({
    id: 'gn1', font: 'classic', paper: 'plain', date: '', zoom: 1, fontScale: 1, level: 'p', rot: 0, paperW: 1, text,
  });
  const grad = CardViewManager.createCardEl({ state: Tw._state, ctrl: Tw },
    note('⟦BAMBOO_GOAL_PLAN⟧{"v":1,"title":"x","items":[],"graduated":true}'));
  expect(grad.getAttribute('data-tw-goalnote')).toBe('1');
  expect(grad.getAttribute('data-tw-goalplan')).toBeNull();
  expect(grad.querySelector('.tw-card-width')).toBeNull();
  // 未 graduate 的规划卡仍是规划卡（挂宽度手柄）
  const plan = CardViewManager.createCardEl({ state: Tw._state, ctrl: Tw },
    note('⟦BAMBOO_GOAL_PLAN⟧{"v":1,"title":"x","items":[]}'));
  expect(plan.getAttribute('data-tw-goalplan')).toBe('1');
  expect(plan.querySelector('.tw-card-width')).not.toBeNull();
});

test('restore 等素材样式就绪后再建卡，避免重启闪基础便签', async () => {
  let releaseMaterials;
  const materialsReady = new Promise((r) => { releaseMaterials = r; });
  const ctrl = {
    _restored: false,
    _canvas: { getBoundingClientRect: () => ({ width: 800, height: 600 }) },
    _materialsReady: materialsReady,
    _seedSpatial: jest.fn(),
    _buildCards: jest.fn(),
    _applyCanvasTransform: jest.fn(),
    _renderLinks: jest.fn(),
    _ensureNotesVisible: jest.fn(),
    _scheduleSave: jest.fn(),
    _setMode: jest.fn(async () => {}),
  };
  const oldLoadNotes = StoreMock.loadNotes;
  const oldGetMode = StoreMock.getMode;
  StoreMock.loadNotes = jest.fn(async () => ({
    notes: [{ id: 'c1', text: '带市场纸样的便签', paper: '测试皮肤', x: 0, y: 0, level: 'p' }],
    links: [], canvasOffset: { x: 0, y: 0 }, version: 2,
  }));
  StoreMock.getMode = jest.fn(async () => 'notes');
  try {
    const p = PersistenceCoordinator.restore({ state: {}, ctrl });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(ctrl._buildCards).not.toHaveBeenCalled();
    releaseMaterials();
    await p;
    expect(ctrl._buildCards).toHaveBeenCalledTimes(1);
  } finally {
    StoreMock.loadNotes = oldLoadNotes;
    StoreMock.getMode = oldGetMode;
  }
});

test('专属便签重开不降级：createCardEl 初始化纸样不触发 rerenderCardText', () => {
  Tw._el = null;
  Tw._links = [];
  global.fitCardText = global.fitCardText || (() => {});
  setup();
  Tw._linkLayer = {
    makeLinkable: () => {}, watchSize: () => {}, highlightFor: () => {},
    clearControls: () => {}, render: () => {}, scheduleRender: () => {},
    removeLinksOf: () => {}, unwatchSize: () => {},
  };
  Tw._mode = 'notes';
  Tw._zTop = 100;
  const raw = '⟦BAMBOO_GOAL_PLAN⟧{"v":1,"title":"开发《竹林修仙传》","category":"兴趣","priority":"medium","startDate":"2026-12-21","endDate":"2027-12-20","items":[{"name":"ob官方审核过审版本","targetValue":"300","dailyMin":"1","origin":"manual"}],"synced":true,"graduated":true}';
  const noteModel = { id: 'gn2', font: 'classic', paper: 'plain', date: '', zoom: 1, fontScale: 1, level: 'p', rot: 0, paperW: 1, text: raw };
  Tw._notes = [noteModel];   // 真实重开场景：模型里有这张卡
  const card = CardViewManager.createCardEl({ state: Tw._state, ctrl: Tw }, noteModel);
  expect(card.getAttribute('data-tw-goalnote')).toBe('1');
  expect(Tw._notes[0].text).toBe(raw);   // 结构标记仍在，未被降级成纯文本摘要

  // 对照：用户主动换纸样仍按既有规则降级
  CardViewManager.applyPaper({ state: Tw._state, ctrl: Tw }, card, 'night');
  expect(card.getAttribute('data-tw-goalnote')).toBeNull();
  expect(Tw._notes[0].text).not.toContain('⟦BAMBOO_GOAL_PLAN⟧');
  expect(Tw._notes[0].text).toContain('开发《竹林修仙传》');
});
