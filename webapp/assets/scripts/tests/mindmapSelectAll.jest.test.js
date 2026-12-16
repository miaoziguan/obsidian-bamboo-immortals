/**
 * @jest-environment jsdom
 */
// P1 补：导图档 Cmd/Ctrl+A 全选子弹（与便签/写作档 selectAll 同口径：只选已挂载节点）。
const { loadModule } = require('./__helpers__/testUtils');

global.isFromTextEntry = () => false;
const STORE = {
  loadMindmapGroupDoc: jest.fn(), saveMindmapGroupDoc: jest.fn(),
  ensureMindmapIndex: jest.fn(), createMindmapGroup: jest.fn(),
  setMindmapCurrent: jest.fn(), deleteMindmapGroup: jest.fn(), renameMindmapGroup: jest.fn(),
};
global.TypewriterStore = STORE;
const { MindmapDoc } = loadModule('handlers/features/mindmapDoc.js', ['MindmapDoc']);
const { MindmapFeature } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature'], {
  TypewriterStore: STORE, MindmapDoc,
});

function mkNodeEl(id) {
  const el = document.createElement('div');
  el.className = 'tw-mm-node';
  el.dataset.id = id;
  document.body.appendChild(el);
  return el;
}

function mkMM({ nodes = ['a', 'b', 'c'], mounted = null } = {}) {
  const mm = Object.create(MindmapFeature);
  mm._active = true;
  mm._editId = null;
  mm._selId = null;
  mm._selSet = new Set();
  mm._nodes = nodes.map((id) => ({ id, text: 'T' + id, x: 0, y: 0 }));
  mm._links = [];
  mm._els = new Map();
  (mounted || nodes).forEach((id) => mm._els.set(id, mkNodeEl(id)));
  mm._toolbar = null;
  mm._ctrl = { _showScreenMsg: jest.fn() };
  mm._linkLayer = { clearSelection: jest.fn() };
  mm._paintSelection = jest.fn();
  mm._updateToolbar = jest.fn();
  mm._clearMultiSel = MindmapFeature._clearMultiSel;
  return mm;
}

function fireKey(mm, init) {
  const e = {
    metaKey: false, ctrlKey: false, shiftKey: false,
    key: 'a',
    preventDefault: jest.fn(),
    stopPropagation: jest.fn(),
    ...init,
  };
  mm._onKeyDown(e);
  return e;
}

afterEach(() => { document.body.innerHTML = ''; });

describe('导图 Cmd/Ctrl+A 全选', () => {
  test('Cmd+A 选中全部已挂载子弹，进入多选态（is-multi-sel）', () => {
    const mm = mkMM();
    const e = fireKey(mm, { metaKey: true, key: 'a' });
    expect(e.preventDefault).toHaveBeenCalled();
    expect(Array.from(mm._selSet).sort()).toEqual(['a', 'b', 'c']);
    ['a', 'b', 'c'].forEach((id) => {
      expect(mm._els.get(id).classList.contains('is-multi-sel')).toBe(true);
    });
    expect(mm._selId).toBeNull();
    expect(mm._updateToolbar).toHaveBeenCalledTimes(1);
    expect(mm._paintSelection).toHaveBeenCalledTimes(1);
  });

  test('Ctrl+A 同效（非 macOS）', () => {
    const mm = mkMM();
    fireKey(mm, { ctrlKey: true, key: 'a' });
    expect(mm._selSet.size).toBe(3);
  });

  test('先单选一颗再 Cmd+A：清掉单选态，转为多选全选', () => {
    const mm = mkMM();
    mm._selId = 'a';
    const el = mm._els.get('a');
    el.classList.add('is-sel');
    // 真实 _paintSelection 会按 _selId 清 is-sel；这里 stub 后手工模拟该语义的输入状态即可
    fireKey(mm, { metaKey: true, key: 'a' });
    expect(mm._selId).toBeNull();
    expect(mm._selSet.size).toBe(3);
    expect(mm._updateToolbar).toHaveBeenCalledTimes(1);
  });

  test('只选已挂载节点，未挂载（被剔除）的不拉进选区', () => {
    const mm = mkMM({ nodes: ['a', 'b', 'c'], mounted: ['a', 'b'] });
    fireKey(mm, { metaKey: true, key: 'a' });
    expect(Array.from(mm._selSet).sort()).toEqual(['a', 'b']);
  });

  test('全选后在打字机屏幕给出文案通知（含颗数）', () => {
    const mm = mkMM();
    fireKey(mm, { metaKey: true, key: 'a' });
    expect(mm._ctrl._showScreenMsg).toHaveBeenCalledWith('已全选 3 颗子弹', 1200);
  });

  test('有未挂载（视野外）的节点时：通知说明已选数 + 未选数', () => {
    const mm = mkMM({ nodes: ['a', 'b', 'c'], mounted: ['a', 'b'] });
    fireKey(mm, { metaKey: true, key: 'a' });
    expect(mm._ctrl._showScreenMsg).toHaveBeenCalledWith('已全选 2 颗子弹（还有 1 颗在视野外未选）', 1200);
  });

  test('空画布：不报错、不改选区，并提示无可全选子弹', () => {
    const mm = mkMM({ nodes: [], mounted: [] });
    const e = fireKey(mm, { metaKey: true, key: 'a' });
    expect(e.preventDefault).toHaveBeenCalled();
    expect(mm._selSet.size).toBe(0);
    expect(mm._updateToolbar).not.toHaveBeenCalled();
    expect(mm._ctrl._showScreenMsg).toHaveBeenCalledWith('没有可全选的子弹', 1200);
  });

  test('节点编辑态：让位给原生文本全选（不劫持、不改选区）', () => {
    const mm = mkMM();
    mm._editId = 'a';
    const e = fireKey(mm, { metaKey: true, key: 'a' });
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(mm._selSet.size).toBe(0);
  });

  test('来自输入框的 ⌘A（isFromTextEntry）不劫持', () => {
    const mm = mkMM();
    const orig = global.isFromTextEntry;
    global.isFromTextEntry = () => true;
    try {
      const e = fireKey(mm, { metaKey: true, key: 'a' });
      expect(e.preventDefault).not.toHaveBeenCalled();
      expect(mm._selSet.size).toBe(0);
    } finally { global.isFromTextEntry = orig; }
  });

  test('全选后按 Delete 走批量删除', () => {
    const mm = mkMM();
    mm._deleteMulSel = jest.fn();
    fireKey(mm, { metaKey: true, key: 'a' });
    fireKey(mm, { key: 'Delete' });
    expect(mm._deleteMulSel).toHaveBeenCalledTimes(1);
  });

  test('全选也清掉连线选中态（两套选中态不并存）', () => {
    const mm = mkMM();
    fireKey(mm, { metaKey: true, key: 'a' });
    expect(mm._linkLayer.clearSelection).toHaveBeenCalledTimes(1);
  });
});
