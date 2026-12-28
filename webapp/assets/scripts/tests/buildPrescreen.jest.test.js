/**
 * @jest-environment jsdom
 */
// 【预筛建卡】回归锁（复盘 P1-1，2026-12-28）：千卡文档恢复/撤销/切档只建视口内(+剔除边距)的卡，
// 视口外交给剔除按空间索引进屏挂载（自愈），消除「先建满 N 张再全拆」的 O(N²) 一次性长任务。
// 同时锁住：估算种子 ≥ 真实卡口径下的「不漏挂」（预筛与剔除共用同一份空间索引）；
// 小文档 / 画布不可测回退全量建（与旧版行为一致）；建卡的 O(1) 规范化不改写模型外观值。
const { loadModule } = require('./__helpers__/testUtils');
globalThis.fitCardText = loadModule('utils/cardTextFit.js', ['fitCardText']).fitCardText;
global.MindmapFeature = { isActive: () => false, stats: () => ({ count: 0, depth: 0 }) };

const { TypewriterFeature: feature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature']);
const { WritingDoc } = loadModule('handlers/features/writingDoc.js', ['WritingDoc']);
const { SpatialIndex } = loadModule('services/SpatialIndex.js', ['SpatialIndex']);
const { GeoCache } = loadModule('services/GeoCache.js', ['GeoCache']);
const { ModePolicy } = loadModule('handlers/features/modePolicy.js', ['ModePolicy']);
global.WritingDoc = WritingDoc;
global.SpatialIndex = SpatialIndex;
global.GeoCache = GeoCache;
global.ModePolicy = ModePolicy;
const { ViewportCuller } = loadModule('services/ViewportCuller.js', ['ViewportCuller']);
global.ViewportCuller = ViewportCuller;
loadModule('handlers/features/twConfig.js', []);   // 副作用：共享常量挂 globalThis
const _b1mod = (p, n) => { const m = loadModule(p, [n]); if (!global[n]) global[n] = m[n]; };
_b1mod('handlers/features/CardViewManager.js', 'CardViewManager');
_b1mod('handlers/features/CardInteractions.js', 'CardInteractions');
_b1mod('handlers/features/ModeController.js', 'ModeController');
_b1mod('handlers/features/PersistenceCoordinator.js', 'PersistenceCoordinator');
_b1mod('services/TypewriterStore.js', 'TypewriterStore');
_b1mod('handlers/features/writingDoc.js', 'WritingDoc');
_b1mod('handlers/features/mindmapFeature.js', 'MindmapFeature');
_b1mod('services/LinkLayer.js', 'LinkLayer');
_b1mod('utils/domRef.js', 'isFromTextEntry');

const N = 1000;
const COLS = 40;        // 卡间距 400×300
const VW = 800, VH = 600;
const MARGIN = 240;
const SEED_W = globalThis.CULL_SEED_W;
const SEED_H = globalThis.CULL_SEED_H;

function setup(n) {
  document.body.innerHTML = '';
  const canvas = document.createElement('div');
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: VW, height: VH });
  document.body.appendChild(canvas);
  feature._canvas = canvas;
  feature._el = document.createElement('div');
  feature._restored = true;
  feature._switching = false;
  feature._CULL_MARGIN = MARGIN;
  feature._zTop = 0;
  feature._notes = [];
  for (let i = 0; i < n; i++) {
    feature._notes.push({
      id: 'n' + i,
      x: (i % COLS) * 400,
      y: Math.floor(i / COLS) * 300,
      text: '预筛便签 ' + i,
      level: 'p', paper: 'plain', zoom: 1, fontScale: 1, rot: 0, font: '', date: '',
    });
  }
  feature._seedSpatial();
  feature._scheduleRenderLinks = () => {};
  feature._scheduleSave = () => {};
  feature._scheduleCull = jest.fn();
  feature._refreshWriteOrder = () => {};
  feature._applyLod = () => {};
  feature._refreshToMindmap = () => {};
  feature._linkLayer = new Proxy({}, { get: () => () => {} });
  feature._setPerf(true);
  feature._perfReset();
}

// 与 seedSpatial/cull 同一份几何口径独立复算：估算矩形 [x, x+SEED_W]×[y, y+SEED_H] 与
// 视口+边距矩形是否相交（rot=0，无旋转外扩）。
function expectedVisible(notes, off, m) {
  const vx0 = -off.x - m, vy0 = -off.y - m, vx1 = VW + m - off.x, vy1 = VH + m - off.y;
  const ids = new Set();
  notes.forEach((n) => {
    if (n.x < vx1 && n.x + SEED_W > vx0 && n.y < vy1 && n.y + SEED_H > vy0) ids.add(n.id);
  });
  return ids;
}

test('千卡恢复：恰好只建视口内(+边距)的卡（不漏挂、不多建）', () => {
  setup(N);
  feature._buildCards(feature._notes, false, VW, VH);
  const plan = expectedVisible(feature._notes, { x: 0, y: 0 }, MARGIN);
  expect(feature._mountedCards.size).toBe(plan.size);
  expect(feature._mountedCards.size).toBeGreaterThan(0);
  expect(feature._mountedCards.size).toBeLessThan(N * 0.2);   // 全量建是 N=1000，预筛后远小于总量
  // 已挂载的卡 = 平面上的视口内卡：逐个核对 id
  feature._mountedCards.forEach((_card, id) => expect(plan.has(id)).toBe(true));
});

test('平移进屏的卡由剔除补挂（自愈），且不整档重挂', () => {
  setup(N);
  feature._buildCards(feature._notes, false, VW, VH);
  const plan1 = expectedVisible(feature._notes, { x: 0, y: 0 }, MARGIN);
  expect(feature._mountedCards.size).toBe(plan1.size);
  // 平移约 2 屏 → 原视口外卡片进屏
  feature._canvasOffset = { x: -1600, y: -1200 };
  feature._updateCulling();
  const after = feature._mountedCards.size;
  expect(after).toBeGreaterThan(plan1.size);
  expect(after).toBeLessThan(N * 0.2);   // 仍是「视口内」口径，不是全量
  // 已建卡经测量后空间索引入格为 jsdom 回退尺寸 340×200（真实环境为精确尺寸），
  // 未建卡仍是保守估算 900×1800——按各自当前入格尺寸复算期望挂载集。
  const off = { x: -1600, y: -1200 };
  const rect = { x0: -off.x - MARGIN, y0: -off.y - MARGIN, x1: VW + MARGIN - off.x, y1: VH + MARGIN - off.y };
  let expected = 0;
  feature._notes.forEach((n) => {
    const w = plan1.has(n.id) ? 340 : SEED_W;
    const h = plan1.has(n.id) ? 200 : SEED_H;
    if (n.x < rect.x1 && n.x + w > rect.x0 && n.y < rect.y1 && n.y + h > rect.y0) expected++;
  });
  expect(after).toBe(expected);
});

test('小文档（≤ CULL_PRESCREEN_MIN）全量建，行为与旧版一致', () => {
  setup(50);
  expect(feature._prescreenBuildPlan()).toBeNull();   // 不适用预筛
  feature._buildCards(feature._notes, false, VW, VH);
  expect(feature._mountedCards.size).toBe(50);
});

test('画布不可测（0×2）时回退全量建（jsdom/隐藏态安全）', () => {
  setup(N);
  feature._canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 });
  expect(feature._prescreenBuildPlan()).toBeNull();
  feature._buildCards(feature._notes, false, 0, 0);
  expect(feature._mountedCards.size).toBe(N);
});

test('建卡 O(1) 规范化：不改写模型外观值（zoom/rot/paper 原样保留）', () => {
  setup(3);
  const before = feature._notes.map((n) => ({ zoom: n.zoom, rot: n.rot, paper: n.paper }));
  feature._buildCards(feature._notes, false, VW, VH);
  feature._notes.forEach((n, i) => {
    expect(n.zoom).toBe(before[i].zoom);
    expect(n.rot).toBe(before[i].rot);
    expect(n.paper).toBe(before[i].paper);
  });
});
