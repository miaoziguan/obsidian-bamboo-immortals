/**
 * @jest-environment jsdom
 */
// 剪贴板跨档交换：复制写双载荷、画布粘贴直接落卡/并图、非列表忽略、监听对称解绑。
const { loadModule } = require('./__helpers__/testUtils');

loadModule('handlers/features/twConfig.js', []);
const { MindmapImportOutline } = loadModule('handlers/features/mindmapImportOutline.js', ['MindmapImportOutline']);
const { MindmapDoc } = loadModule('handlers/features/mindmapDoc.js', ['MindmapDoc']);
const { MindmapLayout } = loadModule('handlers/features/mindmapLayout.js', ['MindmapLayout']);
global.MindmapImportOutline = MindmapImportOutline;
global.MindmapDoc = MindmapDoc;
global.MindmapLayout = MindmapLayout;
global.TypewriterStore = { createMindmapGroup: jest.fn(), invalidateWritingIndex: jest.fn() };
const { MindmapFeature } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature']);

const { WritingDoc } = loadModule('handlers/features/writingDoc.js', ['WritingDoc']);
global.WritingDoc = WritingDoc;
global.prepareImport = (raw) => ({ text: String(raw || ''), truncated: false });
global.isFromTextEntry = () => false;
global.ModeController = { setMode: jest.fn(), createWritingGroup: jest.fn() };
const { TypewriterFeature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], {
  FONTS: ['modern'], PAPERS: ['plain'], MARKET_FONTS: [],
  MindmapFeature,
  Toast: { showToast: jest.fn() },
  ViewportCuller: { setGeom: jest.fn(), removeGeom: jest.fn() },
  CanvasViewport: { scaleOf: () => 1, clamp: (v) => v, getScale: () => 1 },
  TypewriterStore: global.TypewriterStore,
  MaterialMarket: { toggle: jest.fn() },
});

const MIME = 'application/x-bamboo-outline';

function boardEvent(type, initial) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  const store = Object.assign({}, initial || {});
  Object.defineProperty(e, 'clipboardData', {
    value: {
      store,
      setData(k, v) { this.store[k] = String(v); },
      getData(k) { return this.store[k] || ''; },
    },
  });
  return e;
}

describe('导图选区复制', () => {
  function mmFake(ids) {
    const nodes = {
      a: { id: 'a', text: '根', note: '细节', color: '#f00', x: 1, y: 2 },
      b: { id: 'b', text: '子', note: '', color: '', x: 3, y: 4 },
      c: { id: 'c', text: '不相关', note: '', color: '', x: 5, y: 6 },
    };
    return {
      _links: [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }],
      _msg: jest.fn(),
      getSelectedIds: () => ids,
      _nodeById: (id) => nodes[id],
      buildOutlineCard: () => ({ content: '- 根\n  - 子', title: '根' }),
    };
  }

  test('双载荷：plain 为大纲，自定义类型含选中节点的样式/备注与选区内连线', () => {
    const mm = mmFake(['a', 'b']);
    const e = boardEvent('copy');
    expect(MindmapFeature.onBoardCopy.call(mm, e)).toBe(true);
    expect(e.clipboardData.getData('text/plain')).toBe('- 根\n  - 子');
    const board = JSON.parse(e.clipboardData.getData(MIME));
    expect(board.kind).toBe('mindmap');
    expect(board.nodes).toHaveLength(2);
    expect(board.nodes[0].note).toBe('细节');
    expect(board.nodes[0].color).toBe('#f00');
    expect(board.links).toEqual([{ from: 'a', to: 'b' }]);   // 连向未选中 c 的线不带走
    expect(e.defaultPrevented).toBe(true);
  });

  test('无选中：不劫持系统复制', () => {
    const e = boardEvent('copy');
    expect(MindmapFeature.onBoardCopy.call(mmFake([]), e)).toBe(false);
    expect(e.defaultPrevented).toBe(false);
  });
});

describe('导图画布粘贴', () => {
  function mmFake() {
    return {
      _nodes: [{ id: 'old', text: '已有', x: 0, y: 0 }],
      _links: [],
      _mutate: jest.fn((fn) => fn()),
      _scheduleSave: jest.fn(),
      render: jest.fn(),
      _focusNodes: jest.fn(),
      _msg: jest.fn(),
    };
  }

  test('纯文本列表：并入当前组（非替换），一次撤销、落盘、对准新节点', () => {
    const mm = mmFake();
    const e = boardEvent('paste', { 'text/plain': '- 根\n  - 子' });
    expect(MindmapFeature.onBoardPaste.call(mm, e)).toBe(true);
    expect(mm._mutate).toHaveBeenCalledTimes(1);
    expect(mm._nodes).toHaveLength(3);                        // 已有 1 + 新 2
    expect(mm._links).toHaveLength(1);
    expect(mm._focusNodes).toHaveBeenCalledWith(expect.any(Array));
    expect(mm._scheduleSave).toHaveBeenCalled();
  });

  test('非列表文本：忽略，不拦截不落库', () => {
    const mm = mmFake();
    const e = boardEvent('paste', { 'text/plain': '从笔记抄来的一段正文' });
    expect(MindmapFeature.onBoardPaste.call(mm, e)).toBe(false);
    expect(e.defaultPrevented).toBe(false);
    expect(mm._mutate).not.toHaveBeenCalled();
  });

  test('自定义类型：颜色/备注保真', () => {
    const mm = mmFake();
    const board = JSON.stringify({
      kind: 'mindmap',
      nodes: [{ id: 'x', text: '带样式', color: '#0f0', note: '备注', x: 10, y: 20 }],
      links: [],
    });
    const e = boardEvent('paste', { [MIME]: board });
    expect(MindmapFeature.onBoardPaste.call(mm, e)).toBe(true);
    expect(mm._nodes).toHaveLength(2);
    const added = mm._nodes.find((n) => n.text === '带样式');
    expect(added.color).toBe('#0f0');
    expect(added.note).toBe('备注');
  });
});

describe('写作档剪贴板', () => {
  test('复制选区：plain 为卡片 MD，自定义类型带 level/纸样', () => {
    const c = {
      _notes: [
        { id: 'c1', seq: 1, text: '# 标题', level: 'h1', font: 'modern', paper: 'plain' },
        { id: 'c2', seq: 2, text: '- 项', level: 'ul', font: 'modern', paper: 'plain' },
      ],
      _selectedIds: () => ['c2', 'c1'],   // 逆序选中，落板按 seq 排
      _showScreenMsg: jest.fn(),
    };
    const e = boardEvent('copy');
    expect(TypewriterFeature._onWriteBoardCopy.call(c, e)).toBe(true);
    expect(e.clipboardData.getData('text/plain')).toBe('# 标题\n\n- 项');
    const board = JSON.parse(e.clipboardData.getData(MIME));
    expect(board.kind).toBe('write');
    expect(board.cards.map((x) => x.level)).toEqual(['h1', 'ul']);
  });

  test('画布粘贴纯文本列表：直接出卡（不经输入框），追加到当前组', () => {
    const c = {
      _spawn: jest.fn(), _importDraft: jest.fn(), _showScreenMsg: jest.fn(),
    };
    const e = boardEvent('paste', { 'text/plain': '- 根\n  - 子' });
    expect(TypewriterFeature._onWriteBoardPaste.call(c, e)).toBe(true);
    // 连续列表行被 splitDraft 合成一块 → 一张大纲卡（与按钮路径同形态）
    expect(c._spawn).toHaveBeenCalledWith('根\n  - 子', 'ul', { inPlace: true, x: 16, y: 16 });   // P2：写作档单卡粘贴以粘贴锚点落卡（此前落世界原点 (0,0)）   // detectLevel 剥首行 marker，渲染时补 bullet；不播吐纸仪式
    expect(c._importDraft).not.toHaveBeenCalled();
  });

  test('画布粘贴单块 / 结构化载荷 / 空文本', () => {
    const c = { _spawn: jest.fn(), _importDraft: jest.fn(), _showScreenMsg: jest.fn() };
    expect(TypewriterFeature._onWriteBoardPaste.call(c, boardEvent('paste', { 'text/plain': '一句话' }))).toBe(true);
    expect(c._spawn).toHaveBeenCalledWith('一句话', expect.any(String), { inPlace: true, x: 16, y: 16 });

    const board = JSON.stringify({ kind: 'write', cards: [{ text: '甲', level: 'h2' }, { text: '乙', level: 'ul' }] });
    expect(TypewriterFeature._onWriteBoardPaste.call(c, boardEvent('paste', { [MIME]: board }))).toBe(true);
    expect(c._importDraft).toHaveBeenCalledWith([{ text: '甲', level: 'h2' }, { text: '乙', level: 'ul' }]);

    expect(TypewriterFeature._onWriteBoardPaste.call(c, boardEvent('paste', {}))).toBe(false);
  });
});

describe('便签档剪贴板（第三档补齐）', () => {
  test('复制选区：kind 为 notes，容器结构含坐标', () => {
    const c = {
      _notes: [{ id: 'n1', seq: 1, text: '甲乙', font: 'modern', paper: 'plain', x: 10, y: 20 }],
      _selectedIds: () => ['n1'],
      _showScreenMsg: jest.fn(),
    };
    const e = boardEvent('copy');
    expect(TypewriterFeature._onCardsBoardCopy.call(c, e, 'notes')).toBe(true);
    expect(e.clipboardData.getData('text/plain')).toBe('甲乙');
    const board = JSON.parse(e.clipboardData.getData(MIME));
    expect(board.kind).toBe('notes');
    expect(board.cards[0].x).toBe(10);
    expect(c._showScreenMsg).toHaveBeenCalledWith(expect.stringContaining('便签'), 1400);
  });

  test('粘贴结构化载荷 / 纯文本：逐张出便签，保留来源级别', () => {
    const c = { _spawn: jest.fn(), _showScreenMsg: jest.fn() };
    const board = JSON.stringify({ kind: 'notes', cards: [
      { text: '甲', level: 'h1', font: 'kai', paper: 'night', fontScale: 1.2, rot: 12, zoom: 1.1 },
      { text: '乙', level: 'ul', font: 'modern', paper: 'plain', fontScale: 1, rot: 0, zoom: 1 },
    ] });
    expect(TypewriterFeature._onNotesBoardPaste.call(c, boardEvent('paste', { [MIME]: board }))).toBe(true);
    expect(c._spawn).toHaveBeenCalledWith('甲', 'h1', expect.objectContaining({
      font: 'kai', paper: 'night', fontScale: 1.2, rot: 12, zoom: 1.1,
    }));
    expect(c._spawn).toHaveBeenCalledWith('乙', 'ul', expect.any(Object));

    const c2 = { _spawn: jest.fn(), _showScreenMsg: jest.fn() };
    expect(TypewriterFeature._onNotesBoardPaste.call(c2, boardEvent('paste', { 'text/plain': '第一段\n\n第二段' }))).toBe(true);
    expect(c2._spawn.mock.calls.map((a) => a[0])).toEqual(['第一段', '第二段']);
  });

  test('粘贴多张便签：变更前 push 一次撤销栈（与写作档多块粘贴一致）', () => {
    const c = { _spawn: jest.fn(), _showScreenMsg: jest.fn(), _undoStack: { push: jest.fn() } };
    const board = JSON.stringify({ kind: 'notes', cards: [
      { text: '甲', level: 'p' }, { text: '乙', level: 'p' },
    ] });
    expect(TypewriterFeature._onNotesBoardPaste.call(c, boardEvent('paste', { [MIME]: board }))).toBe(true);
    expect(c._undoStack.push).toHaveBeenCalledTimes(1);
    expect(c._spawn).toHaveBeenCalledTimes(2);
    expect(c._undoStack.push.mock.invocationCallOrder[0])
      .toBeLessThan(c._spawn.mock.invocationCallOrder[0]);   // 入栈的是粘贴前快照
  });

  test('粘贴单张便签：不入撤销栈（与打字出卡 / 写作档单块粘贴一致）', () => {
    const c = { _spawn: jest.fn(), _showScreenMsg: jest.fn(), _undoStack: { push: jest.fn() } };
    expect(TypewriterFeature._onNotesBoardPaste.call(c, boardEvent('paste', { 'text/plain': '只有一段' }))).toBe(true);
    expect(c._spawn).toHaveBeenCalledTimes(1);
    expect(c._undoStack.push).not.toHaveBeenCalled();
  });

  test('写作 → 便签：ol 卡的编号级别保持，不被降级成正文', () => {
    const c = { _spawn: jest.fn(), _showScreenMsg: jest.fn() };
    const board = JSON.stringify({ kind: 'write', cards: [
      { text: '1.支持导出便签png到指定目录。', level: 'ol', font: 'modern', paper: 'plain' },
      { text: '2.支持直接复制便签png到剪贴板。', level: 'ol', font: 'modern', paper: 'plain' },
    ] });
    expect(TypewriterFeature._onNotesBoardPaste.call(c, boardEvent('paste', { [MIME]: board }))).toBe(true);
    expect(c._spawn.mock.calls.map((a) => a[1])).toEqual(['ol', 'ol']);
    expect(c._spawn.mock.calls[0][0]).toContain('1.支持');
  });

  test('导图 → 便签：一份大纲只出一张卡（不按行拆）', () => {
    const c = { _spawn: jest.fn(), _showScreenMsg: jest.fn() };
    const board = JSON.stringify({ kind: 'mindmap', nodes: [{ text: '根' }, { text: '子' }], links: [] });
    const e = boardEvent('paste', { [MIME]: board, 'text/plain': '- 根\n  - 子' });
    expect(TypewriterFeature._onNotesBoardPaste.call(c, e)).toBe(true);
    expect(c._spawn).toHaveBeenCalledTimes(1);
    expect(c._spawn.mock.calls[0][0]).toContain('根');
    expect(c._spawn.mock.calls[0][0]).toContain('子');
  });

  test('导图 → 便签：平铺无层级走纯文本卡，编号保留且不套大纲 bullet', () => {
    const c = { _spawn: jest.fn(), _showScreenMsg: jest.fn() };
    const board = JSON.stringify({
      kind: 'mindmap',
      nodes: [{ id: 'a', text: '1. canvas 平铺显示多张卡片' }, { id: 'b', text: '2. 便签支持自定义背景颜色' }],
      links: [],
    });
    const e = boardEvent('paste', { [MIME]: board, 'text/plain': '- 1. canvas 平铺显示多张卡片\n- 2. 便签支持自定义背景颜色' });
    expect(TypewriterFeature._onNotesBoardPaste.call(c, e)).toBe(true);
    expect(c._spawn).toHaveBeenCalledTimes(1);
    const [text, level] = c._spawn.mock.calls[0];
    expect(level).toBe('p');
    expect(text).toBe('1. canvas 平铺显示多张卡片\n2. 便签支持自定义背景颜色');
    expect(text).not.toContain('- ');
  });

  test('导图 → 便签：有父子连线仍走大纲卡（level=ul）', () => {
    const c = { _spawn: jest.fn(), _showScreenMsg: jest.fn() };
    const board = JSON.stringify({
      kind: 'mindmap',
      nodes: [{ id: 'a', text: '根' }, { id: 'b', text: '子' }],
      links: [{ from: 'a', to: 'b' }],
    });
    const e = boardEvent('paste', { [MIME]: board, 'text/plain': '- 根\n  - 子' });
    expect(TypewriterFeature._onNotesBoardPaste.call(c, e)).toBe(true);
    expect(c._spawn).toHaveBeenCalledTimes(1);
    expect(c._spawn.mock.calls[0][1]).toBe('ul');
  });

  test('导图 → 便签：MIME 丢失时纯文本平铺列表仍按纯文本卡（剥 - 标记，不套 bullet）', () => {
    const c = { _spawn: jest.fn(), _showScreenMsg: jest.fn() };
    const e = boardEvent('paste', { 'text/plain': '- 1. canvas 平铺显示多张卡片\n- 2. 便签支持自定义背景颜色' });
    expect(TypewriterFeature._onNotesBoardPaste.call(c, e)).toBe(true);
    expect(c._spawn).toHaveBeenCalledTimes(1);
    const [text, level] = c._spawn.mock.calls[0];
    expect(level).toBe('p');
    expect(text).toBe('1. canvas 平铺显示多张卡片\n2. 便签支持自定义背景颜色');
  });

  test('导图 → 便签：MIME 丢失且有缩进层级 → 仍走大纲卡', () => {
    const c = { _spawn: jest.fn(), _showScreenMsg: jest.fn() };
    const e = boardEvent('paste', { 'text/plain': '- 根\n  - 子' });
    expect(TypewriterFeature._onNotesBoardPaste.call(c, e)).toBe(true);
    expect(c._spawn).toHaveBeenCalledTimes(1);
    expect(c._spawn.mock.calls[0][1]).toBe('ul');
  });

  test('导图 → 便签：编号项即便带父子连线也走纯文本卡（不套大纲 bullet）', () => {
    const c = { _spawn: jest.fn(), _showScreenMsg: jest.fn() };
    const board = JSON.stringify({
      kind: 'mindmap',
      nodes: [
        { id: 'r', text: '根据用户需求设计新功能' },
        { id: 'a', text: '1.支持导出便签png到指定目录。' },
        { id: 'b', text: '2.支持直接复制便签png到剪贴板。' },
      ],
      links: [{ from: 'r', to: 'a' }, { from: 'r', to: 'b' }],
    });
    const e = boardEvent('paste', {
      [MIME]: board,
      'text/plain': '- 根据用户需求设计新功能\n  - 1.支持导出便签png到指定目录。\n  - 2.支持直接复制便签png到剪贴板。',
    });
    expect(TypewriterFeature._onNotesBoardPaste.call(c, e)).toBe(true);
    expect(c._spawn).toHaveBeenCalledTimes(1);
    const [text, level] = c._spawn.mock.calls[0];
    expect(level).toBe('p');
    expect(text).toBe('根据用户需求设计新功能\n1.支持导出便签png到指定目录。\n2.支持直接复制便签png到剪贴板。');
    expect(text).not.toContain('- ');
  });

  test('列表语法纯文本 → 便签也是一张卡', () => {
    const c = { _spawn: jest.fn(), _showScreenMsg: jest.fn() };
    expect(TypewriterFeature._onNotesBoardPaste.call(c, boardEvent('paste', { 'text/plain': '- 甲\n  - 乙' }))).toBe(true);
    expect(c._spawn).toHaveBeenCalledTimes(1);
  });

  test('分派：notes 档的 copy/paste 不再被放行', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const copy = jest.fn();
    const paste = jest.fn();
    const c = {
      _el: el, _mode: 'notes', _boardClipGuard: null,
      _onCardsBoardCopy: copy, _onNotesBoardPaste: paste,
    };
    TypewriterFeature._bindBoardClipboard.call(c);
    document.dispatchEvent(boardEvent('copy'));
    document.dispatchEvent(boardEvent('paste', { 'text/plain': '一段' }));
    expect(copy).toHaveBeenCalledTimes(1);
    expect(paste).toHaveBeenCalledTimes(1);
    TypewriterFeature._unbindBoardClipboard.call(c);
    document.body.innerHTML = '';
  });

  test('导图粘贴便签载荷：按播种语义并入当前组', () => {
    const mm = {
      _nodes: [], _links: [],
      _mutate: jest.fn((fn) => fn()), _scheduleSave: jest.fn(),
      render: jest.fn(), _focusNodes: jest.fn(), _msg: jest.fn(),
    };
    const board = JSON.stringify({ kind: 'notes', cards: [{ text: '甲' }, { text: '乙' }] });
    expect(MindmapFeature.onBoardPaste.call(mm, boardEvent('paste', { [MIME]: board }))).toBe(true);
    expect(mm._nodes).toHaveLength(2);
    expect(mm._focusNodes).toHaveBeenCalled();
  });

  test('导图粘贴便签载荷：大纲便签展开成树，普通便签保持单子弹', () => {
    const mm = {
      _nodes: [], _links: [],
      _mutate: jest.fn((fn) => fn()), _scheduleSave: jest.fn(),
      render: jest.fn(), _focusNodes: jest.fn(), _msg: jest.fn(),
    };
    const board = JSON.stringify({ kind: 'notes', cards: [
      { id: 'a', text: '标题\n1.甲\n2.乙' },   // 标题作根 + 2 编号项，父子2 + 兄弟1 = 3 连线
      { id: 'b', text: '萧凡，净空法师的设计是否要再配合。' },   // 普通 → 1 颗
    ] });
    expect(MindmapFeature.onBoardPaste.call(mm, boardEvent('paste', { [MIME]: board }))).toBe(true);
    expect(mm._nodes).toHaveLength(4);   // 3 + 1
    expect(mm._nodes.some((n) => n.text === '1.甲')).toBe(true);   // 编号保留
    expect(mm._links.length).toBeGreaterThanOrEqual(2);           // 仅父子链，同级兄弟不连线
  });
});

describe('监听生命周期', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  test('挂载监听、卸载对称摘除：卸载后再粘贴不再触发', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const c = {
      _el: el, _mode: 'write', _boardClipGuard: null,
      _onWriteBoardPaste: jest.fn(), _onWriteBoardCopy: jest.fn(),
    };
    TypewriterFeature._bindBoardClipboard.call(c);
    document.dispatchEvent(boardEvent('paste', { 'text/plain': '- 根' }));
    expect(c._onWriteBoardPaste).toHaveBeenCalledTimes(1);
    TypewriterFeature._unbindBoardClipboard.call(c);
    document.dispatchEvent(boardEvent('paste', { 'text/plain': '- 根' }));
    expect(c._onWriteBoardPaste).toHaveBeenCalledTimes(1);
    expect(c._boardClipGuard).toBe(null);
  });
});

// 【回归锁】曾经把 isFromTextEntry(e.target) 写成了传 DOM 节点——节点没有 composedPath，
// 回退分支又去读 node.target（不存在），守卫恒 false：在便签正文里复制/粘贴时 document
// 捕获层照样走画布逻辑 → 粘贴会凭空新建便签。必须用真实实现（走 composedPath）才能捕获。
describe('document 剪贴板守卫：编辑区输入让位原生行为', () => {
  const stub = global.isFromTextEntry;
  let realIsFromTextEntry;

  beforeAll(() => {
    realIsFromTextEntry = loadModule('utils/domRef.js', ['isFromTextEntry']).isFromTextEntry;
  });
  beforeEach(() => { global.isFromTextEntry = realIsFromTextEntry; });
  afterEach(() => {
    global.isFromTextEntry = stub;
    document.body.innerHTML = '';
  });

  function bindNotes() {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const c = {
      _el: el, _mode: 'notes', _boardClipGuard: null,
      _onCardsBoardCopy: jest.fn(), _onNotesBoardPaste: jest.fn(),
    };
    TypewriterFeature._bindBoardClipboard.call(c);
    return c;
  }

  test('便签正文 contenteditable 内粘贴：不触发画布粘贴（不新建便签），不 preventDefault', () => {
    const c = bindNotes();
    const text = document.createElement('div');
    text.setAttribute('contenteditable', 'true');
    Object.defineProperty(text, 'isContentEditable', { value: true, configurable: true });
    document.body.appendChild(text);
    const e = boardEvent('paste', { 'text/plain': '一段正文' });
    text.dispatchEvent(e);
    expect(c._onNotesBoardPaste).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
    TypewriterFeature._unbindBoardClipboard.call(c);
  });

  test('编辑区 input 内复制/粘贴：画布 copy/paste 都不劫持', () => {
    const c = bindNotes();
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(boardEvent('copy'));
    input.dispatchEvent(boardEvent('paste', { 'text/plain': 'abc' }));
    expect(c._onCardsBoardCopy).not.toHaveBeenCalled();
    expect(c._onNotesBoardPaste).not.toHaveBeenCalled();
    TypewriterFeature._unbindBoardClipboard.call(c);
  });

  test('非输入区粘贴仍走画布逻辑（守卫不过度拦截）', () => {
    const c = bindNotes();
    const e = boardEvent('paste', { 'text/plain': '一段' });
    document.body.dispatchEvent(e);
    expect(c._onNotesBoardPaste).toHaveBeenCalledTimes(1);
    TypewriterFeature._unbindBoardClipboard.call(c);
  });
});
