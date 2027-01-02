/**
 * @jest-environment jsdom
 */
// 回归锁：重启后已安装素材必须被恢复 —— 读宿主权威键 materialInstalled（对象）、
// 过沙箱审计、把 css() 注入 shadowRoot、并 registerMarketPaper。
// 历史 bug：_restoreInstalled 读 installedMaterials(数组)，而宿主 AppAPI 写 materialInstalled(对象)
//          → 永远读空 → 素材不恢复 → MARKET_PAPERS 空 + CSS 不注入 → 市场皮肤重启后显示默认。
const { loadModule } = require('./__helpers__/testUtils');

const FAKE_PAPER = 'window.__bamboo_material_测试皮肤 = { type: "paper", name: "测试皮肤",' +
  ' preview: "<svg width=\\"100%\\" height=\\"100%\\" viewBox=\\"0 0 10 10\\"></svg>",' +
  ' css() { return ".tw-card[data-paper=\\"测试皮肤\\"]{--rice-paper:#fff}"; },' +
  ' render() { return ""; }, init() {}, destroy() {} };';

function setup(settings, codeById) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const sr = host.attachShadow({ mode: 'open' });
  const prevShadow = window.__bambooShadowRoot;
  window.__bambooShadowRoot = sr;
  const domref = loadModule('utils/domRef.js', ['getStyleMount', 'byId']);
  loadModule('handlers/features/twConfig.js', []);
  const semver = loadModule('utils/semver.js', ['meetsMinVersion']);
  const wd = loadModule('handlers/features/writingDoc.js', ['WritingDoc']);
  const { MaterialMarket } = loadModule('handlers/features/materialMarket.js', ['MaterialMarket'], {
    getStyleMount: domref.getStyleMount, byId: domref.byId,
    meetsMinVersion: semver.meetsMinVersion, WritingDoc: wd.WritingDoc,
  });
  window.storageManager = {
    getSetting: async (k) => (k in settings ? settings[k] : null),
    loadMarketMaterialCode: async (id) => (codeById && codeById[id]) || null,
  };
  return {
    sr,
    host,
    MaterialMarket,
    cleanup() { delete window.__bambooShadowRoot; window.__bambooShadowRoot = prevShadow; delete window.storageManager; host.remove(); },
  };
}

describe('素材市场重启恢复', () => {
  test('init 暴露样式恢复 promise 给宿主，贴纸恢复不抢在建卡前', () => {
    const { host, MaterialMarket, cleanup } = setup({}, {});
    try {
      const ready = Promise.resolve();
      MaterialMarket._ensureDrawer = jest.fn();
      MaterialMarket._ensureShelf = jest.fn();
      MaterialMarket._bindCanvasDrop = jest.fn();
      MaterialMarket._restoreInstalled = jest.fn(() => ready);
      MaterialMarket._restoreStickers = jest.fn(async () => {});
      const ctrl = { _mode: 'notes', _canvas: document.createElement('div') };
      expect(MaterialMarket.init(ctrl, host)).toBe(ready);
      expect(ctrl._materialsReady).toBe(ready);
      expect(MaterialMarket._restoreStickers).not.toHaveBeenCalled();
    } finally { cleanup(); }
  });

  test('读宿主权威键 materialInstalled(对象)：注册纸样 + CSS 注入 shadowRoot', async () => {
    const { sr, MaterialMarket, cleanup } = setup(
      { materialInstalled: { '测试皮肤': { version: '1.0.0', installedAt: 123 } } },
      { '测试皮肤': FAKE_PAPER },
    );
    try {
      await MaterialMarket._restoreInstalled();
      const style = sr.getElementById('bm-paper-测试皮肤');
      expect(style).not.toBeNull();
      expect(style.textContent).toContain('data-paper="测试皮肤"');
      expect(global.MARKET_PAPERS).toContain('测试皮肤');
      // 恢复后 _persist 不应把 version 写丢
      MaterialMarket._persistedMeta = { '测试皮肤': { version: '1.0.0', installedAt: 123 } };
    } finally { cleanup(); }
  });

  test('兼容历史键 installedMaterials(数组)', async () => {
    const { sr, MaterialMarket, cleanup } = setup(
      { installedMaterials: [{ id: '测试皮肤', code: FAKE_PAPER, version: '1.0.0' }] },
      null,
    );
    try {
      await MaterialMarket._restoreInstalled();
      expect(sr.getElementById('bm-paper-测试皮肤')).not.toBeNull();
    } finally { cleanup(); }
  });

  test('卸载后 _persist 从权威键移除条目（否则卸载的素材重启会复活）', async () => {
    const { MaterialMarket, cleanup } = setup(
      { materialInstalled: { '测试皮肤': { version: '1.0.0', installedAt: 123 } } },
      { '测试皮肤': FAKE_PAPER },
    );
    try {
      await MaterialMarket._restoreInstalled();
      let written = null;
      window.storageManager.putSetting = async (k, v) => { written = { k, v }; };
      await MaterialMarket._uninstall('测试皮肤');
      expect(written.k).toBe('materialInstalled');
      expect(written.v['测试皮肤']).toBeUndefined();
    } finally { cleanup(); }
  });

  test('套用到已有卡片：写回模型并触发落盘（否则重启丢失）', () => {
    const { MaterialMarket, cleanup } = setup({}, {});
    try {
      global.registerMarketPaper('测试皮肤');   // 模拟「已安装注册」状态
      const ctrl = {
        _notes: [{ id: 'c1', paper: 'plain', text: '', x: 0, y: 0 }],
        _invalidateGeo: () => {},
        _scheduleSave: () => {},
      };
      MaterialMarket._ctrl = ctrl;
      const card = document.createElement('div');
      card.className = 'tw-card';
      card.dataset.id = 'c1';
      MaterialMarket._applyMaterialToCard(card, { paper: '测试皮肤' });
      expect(card.dataset.paper).toBe('测试皮肤');
      expect(ctrl._notes[0].paper).toBe('测试皮肤');   // 关键：市场纸样必须原值写回模型（旧 setPaper 会转成 plain）
    } finally { cleanup(); }
  });

  test('套用市场纸样时即使尚未注册(MARKET_PAPERS 空)也不回落 plain、原值落盘', () => {
    const { MaterialMarket, cleanup } = setup({}, {});
    try {
      // 注意：未调用 registerMarketPaper —— 模拟「启动竞态/恢复未完成」时 MARKET_PAPERS 为空，
      // 旧代码 setPaper 会把梦珑这类纸样静默转成 plain 并写回模型 → 持久化丢。
      const ctrl = {
        _notes: [{ id: 'c1', paper: 'plain', text: '', x: 0, y: 0 }],
        _invalidateGeo: () => {},
        _scheduleSave: () => {},
      };
      MaterialMarket._ctrl = ctrl;
      const card = document.createElement('div');
      card.className = 'tw-card';
      card.dataset.id = 'c1';
      MaterialMarket._applyMaterialToCard(card, { paper: '测试皮肤' });
      expect(card.dataset.paper).toBe('测试皮肤');
      expect(ctrl._notes[0].paper).toBe('测试皮肤');   // 关键：未注册时也不回落 plain
    } finally { cleanup(); }
  });

  test('中键按下贴纸：不吞事件、不启动拖拽（让位画布平移）', () => {
    const { MaterialMarket, cleanup } = setup({}, {});
    try {
      const sticker = document.createElement('div');
      sticker.className = 'bm-sticker';
      document.body.appendChild(sticker);
      const ctrl = {
        _hand: null,
        _selected: new Set(),
        _selectOnly: jest.fn(),
        _toggleSelect: jest.fn(),
        _startGroupDrag: jest.fn(),
      };
      MaterialMarket._makeStickerDraggable(ctrl, sticker, { parentId: null });
      const e = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 1 });
      Object.defineProperty(e, 'pointerId', { value: 1 });
      Object.defineProperty(e, 'pointerType', { value: 'mouse' });
      sticker.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(false);
      expect(ctrl._startGroupDrag).not.toHaveBeenCalled();
      expect(ctrl._selectOnly).not.toHaveBeenCalled();
      sticker.remove();
    } finally { cleanup(); }
  });
});

// ── P2 第三批：卸载软删除三件套 + 预览隔离缓存 ─────────────────────────
describe('P2：素材卸载软删除与预览缓存', () => {
  test('重建遇缺失素材：渲染灰色占位（数据保留 + 计数），不再静默丢弃', () => {
    const { MaterialMarket, cleanup } = setup({}, {});
    try {
      const canvas = document.createElement('div');
      const ctrl = { _mode: 'notes', _canvas: canvas };
      MaterialMarket._ensureDecoLayer = jest.fn(() => canvas);
      MaterialMarket._cardElById = jest.fn(() => null);
      MaterialMarket._canvasStickers = [];
      MaterialMarket._rebuildStickersFromArray([
        { id: 's1', material: 'gone', x: 10, y: 20, w: 80, h: 80 },
        { id: 's2', material: 'ink', x: 0, y: 0 },
      ], ctrl);
      // 占位：缺失素材的贴纸保留记录（软删除核心）并渲染占位
      expect(MaterialMarket._canvasStickers).toHaveLength(2);
      expect(MaterialMarket._missingStickerCount).toBe(2);   // fixture 未预置任何素材：两条都占位
      const rec = MaterialMarket._canvasStickers[0];
      expect(rec.material).toBe('gone');                       // 数据保留：重装即恢复
      expect(rec.el.classList.contains('bm-sticker-missing')).toBe(true);
      expect(rec.el.title).toContain('素材已卸载');
      expect(rec.el.style.left).toBe('10px');                  // 坐标保留
      const second = MaterialMarket._canvasStickers[1];
      expect(second.material).toBe('ink');
      expect(second.el.classList.contains('bm-sticker-missing')).toBe(true);  // fixture 未装素材：同样占位
    } finally { cleanup(); }
  });

  test('_isolatedPreview 缓存：同键只隔离一次；键区分视图/安装态/version', () => {
    const { MaterialMarket, cleanup } = setup({}, {});
    try {
      MaterialMarket._previewIsolateCache = null;
      const calls = [];
      const fakeIso = (svg, prefix) => { calls.push(prefix); return '<svg>' + prefix + '</svg>'; };
      const prev = global.SvgIsolate;
      global.SvgIsolate = { isolate: fakeIso };
      try {
        const m = { id: 'mat1', version: '1.0.0' };
        const a = MaterialMarket._isolatedPreview(m, '<svg/>', true, true);
        const b = MaterialMarket._isolatedPreview(m, '<svg/>', true, true);
        expect(b).toBe(a);                       // 命中缓存
        expect(calls).toHaveLength(1);
        expect(calls[0]).toBe('ms-mat1-');
        MaterialMarket._isolatedPreview(m, '<svg/>', true, false);   // 视图不同 → 新键
        expect(calls).toHaveLength(2);
        expect(calls[1]).toBe('mt-mat1-');
      } finally { if (prev === undefined) delete global.SvgIsolate; else global.SvgIsolate = prev; }
    } finally { cleanup(); }
  });
});
