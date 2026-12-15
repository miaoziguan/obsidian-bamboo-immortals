/**
 * @jest-environment jsdom
 */
// 写作档大纲卡 → 思维子弹：落地编排（新建导图组）+ 卡片按钮委托（先抓快照再切档）。
const { loadModule } = require('./__helpers__/testUtils');

loadModule('handlers/features/twConfig.js', []);
const { MindmapImportOutline } = loadModule('handlers/features/mindmapImportOutline.js', ['MindmapImportOutline']);
const { MindmapDoc } = loadModule('handlers/features/mindmapDoc.js', ['MindmapDoc']);
const { MindmapLayout } = loadModule('handlers/features/mindmapLayout.js', ['MindmapLayout']);

global.MindmapImportOutline = MindmapImportOutline;
global.MindmapDoc = MindmapDoc;
global.MindmapLayout = MindmapLayout;
const tsMock = {
  createMindmapGroup: jest.fn(async (title) => ({ id: 'g-new', title })),
  invalidateWritingIndex: jest.fn(),
};
global.TypewriterStore = tsMock;
const { MindmapFeature } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature']);

const importSpy = jest.fn(async () => true);
global.ModeController = {
  setMode: jest.fn(async (ctx, mode) => { ctx.ctrl._mode = mode; }),
};
const { TypewriterFeature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], {
  FONTS: ['modern'], PAPERS: ['plain'], MARKET_FONTS: [],
  MindmapFeature: { importOutlineAsNewGroup: importSpy },
  Toast: { showToast: jest.fn() },
  ViewportCuller: { setGeom: jest.fn(), removeGeom: jest.fn() },
  CanvasViewport: { scaleOf: () => 1, clamp: (v) => v, getScale: () => 1 },
  TypewriterStore: tsMock,
  MaterialMarket: { toggle: jest.fn() },
});

describe('MindmapFeature.importOutlineAsNewGroup', () => {
  function mmFake() {
    return {
      _editId: null, _noteCards: new Map(),
      _saveNow: jest.fn(), _mutate: jest.fn((fn) => fn()),
      _scheduleSave: jest.fn(), _focusNodes: jest.fn(),
      render: jest.fn(), _applyStyleClass: jest.fn(), _msg: jest.fn(),
      _undoStack: { reset: jest.fn() },
      _nodes: [{ id: 'old' }], _links: [], _view: { x: 1 }, _groupId: 'g-old',
    };
  }
  beforeEach(() => {
    tsMock.createMindmapGroup.mockClear();
  });

  test('建新组并落图：层级连线 + 备注贴回 + 视口对准', async () => {
    const mm = mmFake();
    const md = '- 根\n  - 备注：细节\n  - 左\n    - 左孙';
    expect(await MindmapFeature.importOutlineAsNewGroup.call(mm, md, '我的大纲')).toBe(true);
    expect(global.TypewriterStore.createMindmapGroup).toHaveBeenCalledWith('我的大纲');
    expect(mm._groupId).toBe('g-new');
    expect(mm._saveNow).toHaveBeenCalled();                 // 先写回旧组
    expect(mm._nodes).toHaveLength(3);
    expect(mm._links).toHaveLength(2);                      // 根→左→左孙
    expect(mm._nodes[0].note).toBe('细节');                 // 备注折回，不生成子弹
    expect(mm._focusNodes).toHaveBeenCalledWith(expect.any(Array));
    expect(mm._msg).toHaveBeenCalledWith('已新建导图组〈我的大纲〉：3 颗子弹');
  });

  test('非列表行：忽略并提示跳过行数', async () => {
    const mm = mmFake();
    expect(await MindmapFeature.importOutlineAsNewGroup.call(mm, '- 根\n一段正文\n  - 子', 't')).toBe(true);
    expect(mm._nodes).toHaveLength(2);
    expect(mm._msg).toHaveBeenCalledWith(expect.stringContaining('跳过 1 行'));
  });

  test('无列表项：提示且不建组', async () => {
    const mm = mmFake();
    expect(await MindmapFeature.importOutlineAsNewGroup.call(mm, '纯正文', 't')).toBe(false);
    expect(global.TypewriterStore.createMindmapGroup).not.toHaveBeenCalled();
    expect(mm._msg).toHaveBeenCalledWith('没有识别到大纲列表项');
  });
});

describe('TypewriterFeature._sendCardToMindmap', () => {
  function fake(mode) {
    return {
      _mode: mode, _state: {}, _showScreenMsg: jest.fn(),
      _whenMounted: jest.fn(async () => true),
      _notes: [{ id: 'c1', level: 'ul', text: '- 根\n  - 备注：细节\n  - 左' }],
    };
  }
  const card = { dataset: { id: 'c1' } };
  beforeEach(() => {
    importSpy.mockClear();
    global.ModeController.setMode.mockClear();
  });

  test('写作档：先抓正文快照→切档→建导图组，标题取首行', async () => {
    const c = fake('write');
    expect(await TypewriterFeature._sendCardToMindmap.call(c, card)).toBe(true);
    expect(global.ModeController.setMode).toHaveBeenCalledWith({ state: c._state, ctrl: c }, 'mindmap');
    expect(importSpy).toHaveBeenCalledWith('- 根\n  - 备注：细节\n  - 左', '根·导图');
    expect(global.ModeController.setMode.mock.invocationCallOrder[0])
      .toBeLessThan(importSpy.mock.invocationCallOrder[0]);
  });

  test('非写作档：不切档也不建组', async () => {
    const c = fake('notes');
    expect(await TypewriterFeature._sendCardToMindmap.call(c, card)).toBe(false);
    expect(global.ModeController.setMode).not.toHaveBeenCalled();
    expect(importSpy).not.toHaveBeenCalled();
  });

  test('切档被拒：不建组', async () => {
    const c = fake('write');
    global.ModeController.setMode.mockImplementationOnce(async () => { /* 忙碌，_mode 未变 */ });
    expect(await TypewriterFeature._sendCardToMindmap.call(c, card)).toBe(false);
    expect(importSpy).not.toHaveBeenCalled();
  });

  test('ul 卡首行 marker 被剥：按卡级补回再交给导图（层级不丢根）', async () => {
    const c = fake('write');
    c._notes = [{ id: 'c1', level: 'ul', text: '思维子弹模式优化\n  - 节点笔记\n    - 备注：细节\n  - 抓手工具' }];
    expect(await TypewriterFeature._sendCardToMindmap.call(c, card)).toBe(true);
    expect(importSpy).toHaveBeenCalledWith(
      '- 思维子弹模式优化\n  - 节点笔记\n    - 备注：细节\n  - 抓手工具',
      '思维子弹模式优化·导图'
    );
  });

  test('ul 卡补回 marker 后解析出的父子层级正确（根带两个子、备注折进子）', () => {
    const restored = TypewriterFeature._outlineTextFromCard(
      '思维子弹模式优化\n  - 节点笔记\n    - 备注：细节\n  - 抓手工具',
      'ul'
    );
    const { rows, skipped } = MindmapImportOutline.parse(restored);
    expect(skipped).toBe(0);
    expect(rows.map((r) => r.text)).toEqual(['思维子弹模式优化', '节点笔记', '抓手工具']);
    expect(rows[0].parentKey).toBe(null);
    expect(rows[1].parentKey).toBe(rows[0].key);
    expect(rows[2].parentKey).toBe(rows[0].key);
    expect(rows[1].note).toBe('细节');
  });

  test('非列表卡（正文 / 标题 / 引用）：提前拒绝，不切档不建组', async () => {
    for (const lv of ['p', 'h1', 'quote', 'table', 'code']) {
      const c = fake('write');
      c._notes = [{ id: 'c1', level: lv, text: '一段正文' }];
      expect(await TypewriterFeature._sendCardToMindmap.call(c, card)).toBe(false);
      expect(c._showScreenMsg).toHaveBeenCalledWith('只有列表 / 待办卡能转成思维子弹', 1400);
    }
    expect(global.ModeController.setMode).not.toHaveBeenCalled();
    expect(importSpy).not.toHaveBeenCalled();
  });

  test('卡片无内容 / 找不到模型：提示且不切档', async () => {
    const c1 = fake('write');
    c1._notes = [];
    expect(await TypewriterFeature._sendCardToMindmap.call(c1, card)).toBe(false);
    expect(global.ModeController.setMode).not.toHaveBeenCalled();
  });
});
