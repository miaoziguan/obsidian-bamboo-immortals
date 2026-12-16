/**
 * @jest-environment jsdom
 */
// 回归锁：删除「当前」便签组后必须按新组重建贴纸层（与切组/建组同一处理）。
// 贴纸 key 取当前组（notesStickers:<groupId>），不重建的话旧组贴纸残留（pid 指向已删卡），
// 下次保存会把旧贴纸写进新组 key → 跨组污染。
const { loadModule } = require('./__helpers__/testUtils');

global.MindmapFeature = { isActive: () => false };
const { ModeController } = loadModule('handlers/features/ModeController.js', ['ModeController']);

function makeCtrl() {
  const order = [];
  return {
    order,
    _mode: 'notes',
    _docBusy: false,
    _switching: false,
    _saveTimer: null,
    _pendingModeDir: 0,
    _exitAllEdits() {},
    _persistDoc: async () => {},
    _loadDoc: async () => { order.push('loadDoc'); },
    _refreshDocBtnLabel: async () => {},
    _renderDocPanel: async () => {},
    _showScreenMsg() {},
    _undoStack: { reset() {} },
    _reloadStickers: async () => { order.push('reloadStickers'); },
  };
}

function stubStore(currentId, deleteId) {
  global.TypewriterStore = {
    ensureNotesIndex: async () => ({ groups: { [deleteId]: { id: deleteId } }, current: currentId }),
    getCurrentNotesGroup: async () => ({ id: currentId }),
    deleteNotesGroup: async () => ({ ok: true }),
  };
}

describe('删除便签组后贴纸层处理', () => {
  beforeEach(() => {
    window.confirm = jest.fn(() => true);
  });

  test('删除当前组：载入新组后重建贴纸（且顺序在 _loadDoc 之后）', async () => {
    stubStore('cur', 'cur');
    const ctrl = makeCtrl();
    await ModeController.deleteNotesGroup({ state: {}, ctrl }, 'cur', '我的便签');
    expect(ctrl.order).toEqual(['loadDoc', 'reloadStickers']);
  });

  test('删除非当前组：当前组未变，不重建贴纸', async () => {
    stubStore('cur', 'other');
    const ctrl = makeCtrl();
    await ModeController.deleteNotesGroup({ state: {}, ctrl }, 'other', '别的便签');
    expect(ctrl.order).toEqual([]);
  });
});
