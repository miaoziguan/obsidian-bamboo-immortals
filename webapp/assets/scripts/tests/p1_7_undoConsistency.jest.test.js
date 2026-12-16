/**
 * @jest-environment jsdom
 */
// P1-7 撤销入栈一致性：
//  (b) 新建写作组 + 单块导入：push 一次（可与多块导入一致地 Cmd+Z 回到空组）；
//  (c) 导图 _snapshot 不含 view、_restoreSnapshot 不改 _view（撤销不跳视野）。
const { loadModule } = require('./__helpers__/testUtils');

const STORE = {
  loadMindmapGroupDoc: jest.fn(), saveMindmapGroupDoc: jest.fn(),
  ensureMindmapIndex: jest.fn(), createMindmapGroup: jest.fn(),
  setMindmapCurrent: jest.fn(), deleteMindmapGroup: jest.fn(), renameMindmapGroup: jest.fn(),
};
global.TypewriterStore = STORE;
global.MindmapFeature = { isActive: () => false, teardown: jest.fn() };

const _b1mod = (p, n) => { const m = loadModule(p, [n]); if (!global[n]) global[n] = m[n]; };
_b1mod('handlers/features/mindmapDoc.js', 'MindmapDoc');
_b1mod('services/SpatialIndex.js', 'SpatialIndex');
_b1mod('handlers/features/mindmapLayout.js', 'MindmapLayout');
_b1mod('handlers/features/mindmapImportOutline.js', 'MindmapImportOutline');

const { MindmapFeature } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature'], {
  TypewriterStore: STORE, SpatialIndex: global.SpatialIndex,
});
const { ModeController } = loadModule('handlers/features/ModeController.js', ['ModeController']);

describe('新建写作组 + 单块导入：入撤销栈一次', () => {
  function makeCtrl() {
    const order = [];
    return {
      order,
      _mode: 'write', _docBusy: false, _switching: false, _saveTimer: null, _pendingModeDir: 0,
      _undoStack: {
        reset: jest.fn(),
        push: jest.fn(() => order.push('push')),
      },
      _exitAllEdits() {},
      _persistDoc: async () => {},
      _loadDoc: async () => {},
      _refreshDocBtnLabel: async () => {},
      _renderDocPanel: async () => {},
      _showScreenMsg: jest.fn(),
      _spawn: jest.fn(() => order.push('spawn')),
      _importDraft: jest.fn(),
    };
  }
  beforeEach(() => {
    global.TypewriterStore = {
      createWritingGroup: jest.fn(async () => ({ id: 'g', title: 'x' })),
      invalidateWritingIndex: jest.fn(),
    };
  });

  test('单块导入：reset 后 push 一次，再 _spawn（撤销回到空组）', async () => {
    const ctrl = makeCtrl();
    const ok = await ModeController.createWritingGroup({ state: {}, ctrl }, {
      title: 't', chunks: [{ text: '- 根', level: 'ul' }],
    });
    expect(ok).toBe(true);
    expect(ctrl._undoStack.reset).toHaveBeenCalledTimes(1);
    expect(ctrl._undoStack.push).toHaveBeenCalledTimes(1);
    expect(ctrl._spawn).toHaveBeenCalledWith('- 根', 'ul');
    expect(ctrl.order).toEqual(['push', 'spawn']);
  });

  test('多块导入：走 _importDraft，不额外 push', async () => {
    const ctrl = makeCtrl();
    const ok = await ModeController.createWritingGroup({ state: {}, ctrl }, {
      chunks: [{ text: 'a', level: 'p' }, { text: 'b', level: 'p' }],
    });
    expect(ok).toBe(true);
    expect(ctrl._importDraft).toHaveBeenCalledTimes(1);
    expect(ctrl._undoStack.push).not.toHaveBeenCalled();
  });
});

describe('导图撤销不跳视野', () => {
  function makeMM(view) {
    const mm = Object.create(MindmapFeature);
    mm._active = true;
    mm._nodes = [{ id: 'a', text: '甲', x: 1, y: 2 }];
    mm._links = [];
    mm._view = view || { x: 30, y: 40, scale: 1 };
    mm._noteCards = new Map();
    mm._editId = null;
    mm._selSet = new Set();
    mm._closeAllNoteEditors = jest.fn();
    mm._commitEdit = jest.fn();
    mm._clearMultiSel = jest.fn();
    mm._scheduleSave = jest.fn();
    mm.render = jest.fn();
    mm._paintSelection = jest.fn();
    return mm;
  }

  test('_snapshot 不含 view，且 nodes/links 为克隆', () => {
    const mm = makeMM();
    const snap = mm._snapshot();
    expect(snap.view).toBeUndefined();
    expect(snap.nodes).toEqual([{ id: 'a', text: '甲', x: 1, y: 2 }]);
    expect(snap.nodes[0]).not.toBe(mm._nodes[0]);
    expect(snap.links).toEqual([]);
  });

  test('_restoreSnapshot 不改当前 _view（撤销不跳视野）', () => {
    const mm = makeMM({ x: 30, y: 40, scale: 1 });
    const snap = mm._snapshot();
    // 快照后用户平移/缩放视野，并做了编辑
    mm._view = { x: 300, y: 400, scale: 1.5 };
    mm._nodes = [{ id: 'b', text: '乙', x: 5, y: 6 }];
    mm._restoreSnapshot(snap);
    expect(mm._nodes).toEqual([{ id: 'a', text: '甲', x: 1, y: 2 }]);   // 内容回退
    expect(mm._view).toEqual({ x: 300, y: 400, scale: 1.5 });           // 视野保持当前值
  });
});
