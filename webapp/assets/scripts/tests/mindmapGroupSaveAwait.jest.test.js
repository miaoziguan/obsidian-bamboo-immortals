/**
 * @jest-environment jsdom
 */
// 回归锁：导图切组/建组/删组必须先 **await 落盘** 再改索引/删文件。
// 宿主 onMessage 不串行（void this.onMessage），_saveNow 是异步桥；不 await 时
// 删除当前组会出现「写晚于删 → 孤儿文件」或「写早于删 → 最后一笔随文件消失」的竞态。
const { loadModule } = require('./__helpers__/testUtils');

const STORE = {
  loadMindmapGroupDoc: jest.fn(), saveMindmapGroupDoc: jest.fn(),
  ensureMindmapIndex: jest.fn(), createMindmapGroup: jest.fn(),
  setMindmapCurrent: jest.fn(), deleteMindmapGroup: jest.fn(), renameMindmapGroup: jest.fn(),
};
global.TypewriterStore = STORE;

const _b1mod = (p, n) => { const m = loadModule(p, [n]); if (!global[n]) global[n] = m[n]; };
_b1mod('handlers/features/mindmapDoc.js', 'MindmapDoc');
_b1mod('services/SpatialIndex.js', 'SpatialIndex');
_b1mod('handlers/features/mindmapLayout.js', 'MindmapLayout');
_b1mod('handlers/features/mindmapImportOutline.js', 'MindmapImportOutline');
const { MindmapFeature: MM } = loadModule(
  'handlers/features/mindmapFeature.js', ['MindmapFeature'],
  { TypewriterStore: STORE, SpatialIndex: global.SpatialIndex }
);

function fixture(groupId = 'groupA') {
  MM._el = document.createElement('div');
  MM._nodes = [{ id: 'n1', text: 'A组节点', x: 0, y: 0, color: '' }];
  MM._links = [];
  MM._view = null;
  MM._style = 0;
  MM._groupId = groupId;
  MM._editId = null;
  MM._noteCards = new Map();
  MM._msg = () => {};
  MM._showSaveFailed = jest.fn();
  MM._scheduleSave = () => {};
  MM.load = jest.fn().mockResolvedValue(undefined);
  MM.render = jest.fn();
  MM._applyStyleClass = jest.fn();
  MM._commitEdit = jest.fn();
  MM._undoStack = { reset: jest.fn(), push: () => {}, undo: () => false, redo: () => false };
  return MM;
}

/** 可控的落盘 promise：先挂起，显式 resolve 后才完成 */
function deferSave() {
  let resolve;
  STORE.saveMindmapGroupDoc.mockImplementation(() => new Promise((r) => { resolve = r; }));
  return () => resolve(true);
}

describe('导图切组类操作先 await 落盘再动索引/文件', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    STORE.loadMindmapGroupDoc.mockResolvedValue({ nodes: [], links: [], view: null, style: 0 });
    STORE.setMindmapCurrent.mockResolvedValue(undefined);
    STORE.createMindmapGroup.mockResolvedValue({ id: 'groupB' });
    STORE.deleteMindmapGroup.mockResolvedValue({ current: 'groupC' });
  });

  test('deleteGroup：落盘未完成时不得调用 deleteMindmapGroup', async () => {
    const finishSave = deferSave();
    const mm = fixture('groupA');
    const p = mm.deleteGroup('groupA');
    await Promise.resolve();
    expect(STORE.deleteMindmapGroup).not.toHaveBeenCalled();   // 还在等落盘
    finishSave(true);
    await p;
    expect(STORE.deleteMindmapGroup).toHaveBeenCalledWith('groupA');
  });

  test('switchGroup：落盘未完成时不得 setMindmapCurrent', async () => {
    const finishSave = deferSave();
    const mm = fixture('groupA');
    const p = mm.switchGroup('groupB');
    await Promise.resolve();
    expect(STORE.setMindmapCurrent).not.toHaveBeenCalled();
    finishSave(true);
    await p;
    expect(STORE.setMindmapCurrent).toHaveBeenCalledWith('groupB');
  });

  test('newGroup：落盘未完成时不得 createMindmapGroup', async () => {
    const finishSave = deferSave();
    const mm = fixture('groupA');
    const p = mm.newGroup();
    await Promise.resolve();
    expect(STORE.createMindmapGroup).not.toHaveBeenCalled();
    finishSave(true);
    await p;
    expect(STORE.createMindmapGroup).toHaveBeenCalled();
  });

  test('importOutlineAsNewGroup：落盘未完成时不得 createMindmapGroup', async () => {
    const finishSave = deferSave();
    const mm = fixture('groupA');
    const p = mm.importOutlineAsNewGroup('- 根\n  - 子', 't');
    await Promise.resolve();
    expect(STORE.createMindmapGroup).not.toHaveBeenCalled();
    finishSave(true);
    await p;
    expect(STORE.createMindmapGroup).toHaveBeenCalled();
  });
});
