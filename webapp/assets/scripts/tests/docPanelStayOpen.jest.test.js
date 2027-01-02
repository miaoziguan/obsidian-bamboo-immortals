/**
 * @jest-environment jsdom
 */
// 便签 / 写作 / 思维导图的「组菜单」（现为右侧文件组抽屉）在切换组后必须保持打开。
// 旧实现切换前先 _hideDocPanel()，等于每切一次就把列表收起，用户要连切几组得反复重开。
const { loadModule } = require('./__helpers__/testUtils');
global.MindmapFeature = { isActive: () => false, stats: () => ({ count: 0, depth: 0 }), switchGroup: async () => {} };
loadModule('handlers/features/twConfig.js', []);
const { ModeController } = loadModule('handlers/features/ModeController.js', ['ModeController']);
const { TypewriterStore } = loadModule('services/TypewriterStore.js', ['TypewriterStore']);

const idx = {
  version: 1,
  current: 'g1',
  groups: {
    g1: { id: 'g1', title: '未命名便签', updatedAt: 1 },
    g2: { id: 'g2', title: '近期规划', updatedAt: 2 },
  },
};
global.window = global.window || {};
global.window.storageManager = {
  getSetting: async (k) => (k === 'typewriter:notes-index' ? JSON.parse(JSON.stringify(idx)) : null),
  putSetting: async () => {},
};

function makeCtrl() {
  const ctrl = {
    _mode: 'notes',
    _el: document.createElement('div'),
    _docPanel: null,
    _docBusy: false,
    _switching: false,
    _saveTimer: null,
    _pendingModeDir: 0,
    _undoStack: { reset() {} },
    // 依赖全部 no-op：本用例只关心「有没有主动收起菜单」
    _exitAllEdits() {},
    async _persistDoc() {},
    async _loadDoc() {},
    async _reloadStickers() {},
    _scheduleRenderLinks() {},
    _showScreenMsg() {},
    _getDocKind() { return ModeController.getDocKind({ state: {}, ctrl: this }); },
    _ensureDocPanel() { return ModeController.ensureDocPanel({ state: {}, ctrl: this }); },
    _showDocPanel() { return ModeController.showDocPanel({ state: {}, ctrl: this }); },
    _hideDocPanel() { return ModeController.hideDocPanel({ state: {}, ctrl: this }); },
    async _renderDocPanel() { return ModeController.renderDocPanel({ state: {}, ctrl: this }); },
    async _refreshDocBtnLabel() { return ModeController.refreshDocBtnLabel({ state: {}, ctrl: this }); },
    async _switchNotesGroup(id) { return ModeController.switchNotesGroup({ state: {}, ctrl: this }, id); },
  };
  return ctrl;
}

const isOpen = (ctrl) => !!(ctrl._docPanel && ctrl._docPanel.classList.contains('is-open'));

describe('文件组抽屉在切换后保持打开', () => {
  it('切换便签组：不调用 _hideDocPanel，抽屉仍展开', async () => {
    const ctrl = makeCtrl();
    const ctx = { state: {}, ctrl };

    document.body.appendChild(ctrl._el);
    ModeController.ensureDocPanel(ctx);
    await ModeController.showDocPanel(ctx);
    expect(isOpen(ctrl)).toBe(true);
    // 复用素材市场抽屉骨架 + 文件组标记
    expect(ctrl._docPanel.classList.contains('bm-market-drawer')).toBe(true);
    expect(ctrl._docPanel.classList.contains('tw-doc-drawer')).toBe(true);
    expect(ctrl._docPanel.querySelector('.bm-market-head')).not.toBeNull();

    // 监视「收起」动作：直接替换（不转发给真实实现——若有其它路径收起菜单，计数会如实暴露）
    let hideCalls = 0;
    ctrl._hideDocPanel = function () { hideCalls += 1; };

    await ctrl._switchNotesGroup('g2');   // 切到另一个组

    expect(hideCalls).toBe(0);                 // 没有主动收起
    expect(isOpen(ctrl)).toBe(true);           // 抽屉仍打开
  });

  it('点当前组（id 未变）也不会收起抽屉', async () => {
    const ctrl = makeCtrl();
    const ctx = { state: {}, ctrl };
    document.body.appendChild(ctrl._el);
    ModeController.ensureDocPanel(ctx);
    await ModeController.showDocPanel(ctx);

    let hideCalls = 0;
    ctrl._hideDocPanel = function () { hideCalls += 1; };

    await ctrl._switchNotesGroup('g1');   // 就是当前组

    expect(hideCalls).toBe(0);
    expect(isOpen(ctrl)).toBe(true);
  });

  it('关闭按钮 / hideDocPanel 收起抽屉并清除 is-open', async () => {
    const ctrl = makeCtrl();
    const ctx = { state: {}, ctrl };
    document.body.appendChild(ctrl._el);
    await ModeController.showDocPanel(ctx);
    const closeBtn = ctrl._docPanel.querySelector('.tw-doc-close');
    expect(closeBtn).not.toBeNull();
    closeBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(isOpen(ctrl)).toBe(false);

    await ModeController.showDocPanel(ctx);
    expect(isOpen(ctrl)).toBe(true);
    ModeController.hideDocPanel(ctx);
    expect(isOpen(ctrl)).toBe(false);
  });
});

// ── P2：切组锁前置（首个 await 前获取）──────────────────────────────────
// 背景（全量审计 P2）：锁在首个 await 之后才获取，桥接 I/O 偏慢时快速双击同一行「切组」，
// 两次调用都在对方置锁前通过入口守卫 → 两条流程交错 persistDoc/setWritingCurrent/loadDoc，
// A 组内存内容被写进 B 组文件。修复：锁前置到守卫之后、任何 await 之前，早退由 finally 解锁。
describe('P2：切组锁前置', () => {
  function mkLockedCtrl() {
    return {
      _mode: 'notes',
      _docBusy: false,
      _switching: false,
      _saveTimer: null,
      _pendingModeDir: 0,
      _undoStack: { reset: jest.fn() },
      _exitAllEdits: jest.fn(),
      _clearSaveTimers: jest.fn(),
      _persistDoc: jest.fn(async () => {}),
      _loadDoc: jest.fn(async () => {}),
      _reloadStickers: jest.fn(async () => {}),
      _recenterNotes: jest.fn(),
      _scheduleRenderLinks: jest.fn(),
      _showScreenMsg: jest.fn(),
      _refreshDocBtnLabel: jest.fn(async () => {}),
      _renderDocPanel: jest.fn(async () => {}),
    };
  }

  it('慢索引下连续两次 switchNotesGroup：第二次被锁挡，persistDoc/loadDoc 各只跑一次', async () => {
    const ctrl = mkLockedCtrl();
    let resolveCur;
    const orig = TypewriterStore.getCurrentNotesGroup;
    TypewriterStore.getCurrentNotesGroup = () => new Promise((r) => { resolveCur = r; });
    TypewriterStore.setNotesCurrent = jest.fn(async () => {});
    try {
      const p1 = ModeController.switchNotesGroup({ state: {}, ctrl }, 'g2');
      const p2 = ModeController.switchNotesGroup({ state: {}, ctrl }, 'g2');   // 第一次已持锁 → 同步 return
      expect(ctrl._docBusy).toBe(true);        // 【关键】锁在首个 await 前已获取
      resolveCur({ id: 'g1' });
      await p1;
      await new Promise((r) => setTimeout(r, 0));
      expect(ctrl._persistDoc).toHaveBeenCalledTimes(1);   // 旧实现（锁后置）= 2 次
      expect(ctrl._loadDoc).toHaveBeenCalledTimes(1);
      expect(ctrl._docBusy).toBe(false);
      expect(ctrl._switching).toBe(false);
    } finally {
      TypewriterStore.getCurrentNotesGroup = orig;
      delete TypewriterStore.setNotesCurrent;
    }
  });

  it('同组早退（锁前置后）也由 finally 解锁，不留死锁', async () => {
    const ctrl = mkLockedCtrl();
    const orig = TypewriterStore.getCurrentNotesGroup;
    TypewriterStore.getCurrentNotesGroup = async () => ({ id: 'g1' });
    TypewriterStore.setNotesCurrent = jest.fn(async () => {});
    try {
      await ModeController.switchNotesGroup({ state: {}, ctrl }, 'g1');   // 当前组即目标组 → 早退
      expect(ctrl._docBusy).toBe(false);
      expect(ctrl._switching).toBe(false);
      await ModeController.switchNotesGroup({ state: {}, ctrl }, 'g2');   // 解锁后可再次切换
      expect(ctrl._loadDoc).toHaveBeenCalledTimes(1);
    } finally {
      TypewriterStore.getCurrentNotesGroup = orig;
      delete TypewriterStore.setNotesCurrent;
    }
  });
});
