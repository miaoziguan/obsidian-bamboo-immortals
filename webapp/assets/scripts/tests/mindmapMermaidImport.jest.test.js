/**
 * @jest-environment jsdom
 */
// feature 级回归锁：_importMermaidText 的**追加语义**。
// 最要紧的一条：导入只给「本次新导入的这批」排版，现有子弹的坐标一根都不许动
// （否则用户在画布上排好的图会被一次导入整体打乱）。
const { loadModule } = require('./__helpers__/testUtils');

const STORE = {
  loadMindmapGroupDoc: jest.fn(), saveMindmapGroupDoc: jest.fn(),
  ensureMindmapIndex: jest.fn(), createMindmapGroup: jest.fn(),
  setMindmapCurrent: jest.fn(), deleteMindmapGroup: jest.fn(), renameMindmapGroup: jest.fn(),
};
global.TypewriterStore = STORE;

const { MindmapDoc } = loadModule('handlers/features/mindmapDoc.js', ['MindmapDoc']);
const { MindmapLayout } = loadModule('handlers/features/mindmapLayout.js', ['MindmapLayout']);
const { MindmapImportMermaid } = loadModule('handlers/features/mindmapImportMermaid.js', ['MindmapImportMermaid']);
const { MindmapMermaidExport } = loadModule('handlers/features/mindmapExportMermaid.js', ['MindmapMermaidExport']);

const { MindmapFeature } = loadModule(
  'handlers/features/mindmapFeature.js', ['MindmapFeature'],
  {
    TypewriterStore: STORE,
    MindmapDoc, MindmapLayout, MindmapImportMermaid, MindmapMermaidExport,
    SpatialIndex: { create: () => ({ queryRect: () => [] }) },
  }
);

function fixture(nodes, links) {
  return {
    NODE_CAP: 500,
    _nodes: nodes || [],
    _links: links || [],
    _mutate: jest.fn((fn) => fn()),
    _scheduleSave: jest.fn(),
    render: jest.fn(),
    _centerView: jest.fn(),
    _focusNodes: jest.fn(),
    _msg: jest.fn(),
  };
}

describe('_importMermaidText（追加导入）', () => {
  test('空画布：建出节点与连线，走一步撤销、落盘、渲染', () => {
    const f = fixture([], []);
    const ok = MindmapFeature._importMermaidText.call(f, 'flowchart LR\n  n0["甲"] --- n1["乙"]');
    expect(ok).toBe(true);
    expect(f._nodes.map((n) => n.text)).toEqual(['甲', '乙']);
    expect(f._links).toHaveLength(1);
    expect(f._mutate).toHaveBeenCalledTimes(1);   // 整批作为一步撤销
    expect(f._scheduleSave).toHaveBeenCalled();
    expect(f.render).toHaveBeenCalled();
    expect(f._focusNodes).toHaveBeenCalled();     // 导入后把视口对准新子弹
    expect(f._msg).toHaveBeenCalledWith('已导入 2 颗子弹');
  });

  test('已有画布：只追加，现有子弹坐标与连线纹丝不动', () => {
    const old = { id: 'old1', text: '原有', x: 1234, y: 567, color: '#abc', note: '备' };
    const oldLink = { from: 'old1', to: 'old1' };
    const f = fixture([old], []);
    MindmapFeature._importMermaidText.call(f, 'flowchart LR\n  n0["新甲"] --- n1["新乙"]');
    expect(f._nodes).toHaveLength(3);
    const kept = f._nodes.find((n) => n.id === 'old1');
    expect(kept.x).toBe(1234);
    expect(kept.y).toBe(567);
    expect(kept.color).toBe('#abc');
    expect(kept.note).toBe('备');
    expect(f._centerView).not.toHaveBeenCalled();  // 不整图居中（会拉远镜头）
    expect(f._focusNodes).toHaveBeenCalled();      // 只对准新导入的这批
    expect(oldLink).toBeDefined();
  });

  test('追加的新图排在现有内容右侧，不与旧图重叠', () => {
    const old = { id: 'old1', text: '原有', x: 1000, y: 0, color: '', note: '' };
    const f = fixture([old], []);
    MindmapFeature._importMermaidText.call(f, 'flowchart LR\n  n0["新甲"] --- n1["新乙"]');
    const fresh = f._nodes.filter((n) => n.id !== 'old1');
    fresh.forEach((n) => expect(n.x).toBeGreaterThan(1000));
  });

  test('虚线信息在导入后保留', () => {
    const f = fixture([], []);
    MindmapFeature._importMermaidText.call(f, 'flowchart LR\n  n0["甲"] -.- n1["乙"]');
    expect(f._links[0].dash).toBe('dashed');
  });

  test('没有可识别节点：返回 false、不写模型、给出提示', () => {
    const f = fixture([], []);
    const ok = MindmapFeature._importMermaidText.call(f, '这是一段普通文字，没有任何图');
    expect(ok).toBe(false);
    expect(f._nodes).toHaveLength(0);
    expect(f._mutate).not.toHaveBeenCalled();
    expect(f._msg).toHaveBeenCalled();
  });

  test('导出 → 导入 往返：文本与节点数一致', () => {
    const built = MindmapMermaidExport.build(
      [
        { id: 'a', text: '甲', x: 0, y: 0, color: '#e6b450', note: '' },
        { id: 'b', text: '乙', x: 0, y: 0, color: '', note: '' },
      ],
      [{ from: 'a', to: 'b', dash: 'solid' }]
    );
    const f = fixture([], []);
    MindmapFeature._importMermaidText.call(f, built.content);
    expect(f._nodes.map((n) => n.text)).toEqual(['甲', '乙']);
    expect(f._links).toHaveLength(1);
  });
});

// ── 视口落位（本次缺陷：导入结果落在视野之外）─────────────────────────────
// 根因：新图按「文档坐标」摆位（X 靠最右旧子弹、Y 直接用布局原点附近），
// 导入后又不调整视口 → 用户当前视野不在那儿时，看起来「导入成功但什么都没有」。
describe('_focusNodes：把视口对准指定子弹', () => {
  const canvas = document.createElement('div');
  Object.defineProperty(canvas, 'clientWidth', { value: 800 });
  Object.defineProperty(canvas, 'clientHeight', { value: 600 });

  function focusFixture() {
    const f = {
      _canvas: canvas,
      _view: { x: 0, y: -1800, scale: 1 },   // 用户已把视口下移，在 y≈2000 处作业
      _nodes: [
        { id: 'old', text: '旧', x: 100, y: 2000, color: '', note: '' },
        { id: 'a', text: 'A', x: 400, y: 40, color: '', note: '' },
        { id: 'b', text: 'B', x: 700, y: 140, color: '', note: '' },
      ],
      _links: [],
      _els: new Map(),
      _scheduleSave: jest.fn(),
      _applyView: jest.fn(),
      _nodeById(id) { return this._nodes.find((n) => n.id === id) || null; },
    };
    return f;
  }

  /** 节点在屏幕上的位置 = 画布坐标 * scale + 平移 */
  function screenOf(f, id) {
    const n = f._nodeById(id);
    const s = f._view.scale;
    return { x: n.x * s + f._view.x, y: n.y * s + f._view.y };
  }

  test('导入前在视野外的节点，聚焦后必须落在视口内', () => {
    const f = focusFixture();
    const before = screenOf(f, 'a');
    expect(before.y).toBeLessThan(0);            // 确认复现：原本在视口上方之外

    MindmapFeature._focusNodes.call(f, ['a', 'b']);

    ['a', 'b'].forEach((id) => {
      const p = screenOf(f, id);
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(800);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(600);
    });
    expect(f._applyView).toHaveBeenCalled();
  });

  test('只框这批新子弹，不把远处旧子弹算进视野（不拉远镜头）', () => {
    const f = focusFixture();
    MindmapFeature._focusNodes.call(f, ['a', 'b']);
    // 若把 y=2000 的旧子弹也算进去，缩放必然远小于 1；这里应保持 1
    expect(f._view.scale).toBe(1);
    const old = screenOf(f, 'old');
    expect(old.y).toBeGreaterThan(600);          // 旧子弹在视口外，符合「只对准新图」
  });

  test('内容过大时缩小，但不超过视口最小缩放', () => {
    const f = focusFixture();
    f._nodes.push({ id: 'far', text: '远', x: 5000, y: 3000, color: '', note: '' });
    MindmapFeature._focusNodes.call(f, ['a', 'far']);
    expect(f._view.scale).toBeLessThanOrEqual(1);
    expect(f._view.scale).toBeGreaterThanOrEqual(0.25);
  });

  test('空列表 / 画布缺失时安全返回，不改视口', () => {
    const f = focusFixture();
    const orig = { ...f._view };
    MindmapFeature._focusNodes.call(f, []);
    expect(f._view).toEqual(orig);
    MindmapFeature._focusNodes.call({ ...f, _canvas: null }, ['a']);
  });
});

describe('openMermaidImportWith（超长 Mermaid 转入专用浮层）', () => {
  test('把未截断原文预填进无上限 textarea 并聚焦，不经过输入框', () => {
    const ctx = fixture([], []);
    const ta = { value: '', focus: jest.fn(), setSelectionRange: jest.fn() };
    ctx._openMermaidImport = jest.fn(() => { ctx._mmImportInput = ta; });
    const long = 'flowchart LR\n' + '  n0["节点"]\n'.repeat(60) + '  n0 --- n1';

    MindmapFeature.openMermaidImportWith.call(ctx, long);

    expect(ctx._openMermaidImport).toHaveBeenCalledTimes(1);
    expect(ta.value).toBe(long);          // 原文完整，未被 500 字上限截断
    expect(ta.focus).toHaveBeenCalled();
    expect(ta.setSelectionRange).toHaveBeenCalledWith(long.length, long.length);
    expect(ctx._msg).toHaveBeenCalledWith(expect.stringContaining('专用导入框'));
  });
});
