/**
 * @jest-environment jsdom
 */
// 回归锁：框选多颗后「批量删除」必须生效。
//
// 原缺陷：浮动工具条的删除键无条件下发 _deleteSel()，而 _deleteSel 只读 _selId；
// 框选完成时 _selectInRect 会把 _selId 置 null（见其末行「框选优先：清掉单选高亮」），
// 于是点工具条垃圾桶 → !_selId 直接 return → 什么都没发生。
// 键盘 Delete 反而正常（_onKeyDown 里单独判了 _selSet）。两条入口行为不一致 ⇒ 用户感知「框选后删不掉」。
const { loadModule } = require('./__helpers__/testUtils');

const STORE = {
  loadMindmapGroupDoc: jest.fn(), saveMindmapGroupDoc: jest.fn(),
  ensureMindmapIndex: jest.fn(), createMindmapGroup: jest.fn(),
  setMindmapCurrent: jest.fn(), deleteMindmapGroup: jest.fn(), renameMindmapGroup: jest.fn(),
};
global.TypewriterStore = STORE;

const { MindmapDoc } = loadModule('handlers/features/mindmapDoc.js', ['MindmapDoc']);
const { MindmapFeature } = loadModule(
  'handlers/features/mindmapFeature.js', ['MindmapFeature'],
  { TypewriterStore: STORE, MindmapDoc }
);

/** 让 _initToolbar 能跑起来的最小 fixture */
function toolbarFixture(selSet) {
  return {
    MM_COLORS: ['', '#e6b450'],
    _selId: null,
    _selSet: selSet,
    _deleteSel: jest.fn(),
    _deleteMulSel: jest.fn(),
    _duplicateSel: jest.fn(),
    _unlinkSelected: jest.fn(),
    _openNoteEditor: jest.fn(),
    _openPngPreview: jest.fn(),
    _closePngPreview: jest.fn(),
  };
}

function mountToolbar(f) {
  const layer = document.createElement('div');
  document.body.appendChild(layer);
  MindmapFeature._initToolbar.call(f, layer);
  return f._toolbar;
}

describe('工具条删除键：单选 / 框选两条路径', () => {
  test('框选多颗 → 走 _deleteMulSel（修复前误走 _deleteSel 导致无反应）', () => {
    const f = toolbarFixture(new Set(['a', 'b']));
    const tb = mountToolbar(f);
    tb.querySelector('button[data-act="del"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    expect(f._deleteMulSel).toHaveBeenCalledTimes(1);
    expect(f._deleteSel).not.toHaveBeenCalled();
  });

  test('仅单选（无框选）→ 仍走 _deleteSel', () => {
    const f = toolbarFixture(new Set());
    f._selId = 'a';
    const tb = mountToolbar(f);
    tb.querySelector('button[data-act="del"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    expect(f._deleteSel).toHaveBeenCalledTimes(1);
    expect(f._deleteMulSel).not.toHaveBeenCalled();
  });
});

describe('_deleteMulSel 本体', () => {
  function delFixture() {
    return {
      _nodes: [
        { id: 'a', text: 'A', x: 0, y: 0, color: '', note: '' },
        { id: 'b', text: 'B', x: 100, y: 0, color: '', note: '' },
        { id: 'c', text: 'C', x: 200, y: 0, color: '', note: '' },
      ],
      _links: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'c' },
      ],
      _selSet: new Set(['a', 'b']),
      _selId: null,
      _els: new Map(),
      _nodeGeo: new Map(),
      _undoStack: { push: jest.fn() },
      _mutate: jest.fn(function (fn) { if (this._undoStack) this._undoStack.push(); fn(); }),
      _unmountNode: jest.fn(),
      _refreshEmpty: jest.fn(),
      _scheduleSave: jest.fn(),
      _linkLayer: { render: jest.fn() },
      _paintSelection: jest.fn(),
      _updateToolbar: jest.fn(),
      _msg: jest.fn(),
    };
  }

  test('删掉全部框选节点及牵连连线，只留未选中的', () => {
    const f = delFixture();
    MindmapFeature._deleteMulSel.call(f);
    expect(f._nodes.map((n) => n.id)).toEqual(['c']);
    expect(f._links).toHaveLength(0);      // a-b、b-c 都牵连被删节点
    expect(f._unmountNode).toHaveBeenCalledTimes(2);
    expect(f._selSet.size).toBe(0);
    expect(f._selId).toBeNull();
  });

  test('删除后刷新高亮与工具条（修复前工具条留在空位）', () => {
    const f = delFixture();
    MindmapFeature._deleteMulSel.call(f);
    expect(f._paintSelection).toHaveBeenCalled();
    expect(f._updateToolbar).toHaveBeenCalled();
  });

  test('整批作为一步撤销：只 push 一次', () => {
    const f = delFixture();
    MindmapFeature._deleteMulSel.call(f);
    expect(f._undoStack.push).toHaveBeenCalledTimes(1);
  });

  test('空选区安全返回', () => {
    const f = delFixture();
    f._selSet = new Set();
    MindmapFeature._deleteMulSel.call(f);
    expect(f._nodes).toHaveLength(3);
    expect(f._undoStack.push).not.toHaveBeenCalled();
  });
});
