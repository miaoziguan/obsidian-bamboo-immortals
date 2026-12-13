const { loadModule } = require('./__helpers__/testUtils');

const { MindmapImportMermaid: P } = loadModule(
  'handlers/features/mindmapImportMermaid.js',
  ['MindmapImportMermaid']
);
const { MindmapMermaidExport: E } = loadModule(
  'handlers/features/mindmapExportMermaid.js',
  ['MindmapMermaidExport']
);

describe('MindmapImportMermaid.looksLikeMermaid', () => {
  test('围栏形式识别为图', () => {
    expect(P.looksLikeMermaid('```mermaid\nflowchart LR\n  a --> b\n```')).toBe(true);
    expect(P.looksLikeMermaid('```\nflowchart LR\n  a --> b\n```')).toBe(true);
  });

  test('首行 flowchart/graph 声明识别为图（含方向可省、带分号）', () => {
    expect(P.looksLikeMermaid('flowchart LR\n  n0["甲"]')).toBe(true);
    expect(P.looksLikeMermaid('flowchart\n  n0["甲"]')).toBe(true);
    expect(P.looksLikeMermaid('graph TD\n  a --> b')).toBe(true);
    expect(P.looksLikeMermaid('flowchart LR;\n  a --> b')).toBe(true);
  });

  test('首行前有空行/注释也能识别', () => {
    expect(P.looksLikeMermaid('\n  %% 说明\nflowchart LR\n  a --> b')).toBe(true);
  });

  test('普通子弹文本不被误判（关键：宁可漏认，不可错吞）', () => {
    expect(P.looksLikeMermaid('咖啡新模块设计')).toBe(false);
    expect(P.looksLikeMermaid('flowchart 是个好工具')).toBe(false);
    expect(P.looksLikeMermaid('今天要做 A --- B 的对比')).toBe(false);
    expect(P.looksLikeMermaid('第一行\n第二行\n第三行')).toBe(false);
    expect(P.looksLikeMermaid('graph 数据结构笔记')).toBe(false);
    expect(P.looksLikeMermaid('')).toBe(false);
    expect(P.looksLikeMermaid(null)).toBe(false);
  });
});

describe('MindmapImportMermaid.parse', () => {
  test('空输入返回空图', () => {
    expect(P.parse('')).toEqual({ nodes: [], links: [] });
    expect(P.parse(null)).toEqual({ nodes: [], links: [] });
    expect(P.parse('   ')).toEqual({ nodes: [], links: [] });
  });

  test('解析围栏内的 flowchart：节点 + 实线/虚线', () => {
    const r = P.parse([
      '```mermaid',
      'flowchart LR',
      '  n0["登录"]',
      '  n1["注册"]',
      '  n2["审批"]',
      '  n0 --- n1',
      '  n1 -.- n2',
      '```',
    ].join('\n'));
    expect(r.nodes.map((n) => n.text)).toEqual(['登录', '注册', '审批']);
    expect(r.links).toEqual([
      { from: 'n0', to: 'n1', dash: 'solid' },
      { from: 'n1', to: 'n2', dash: 'dashed' },
    ]);
  });

  test('无围栏裸文本也能解析', () => {
    const r = P.parse('flowchart LR\n  A[想法] --> B[结论]');
    expect(r.nodes.map((n) => n.text)).toEqual(['想法', '结论']);
    expect(r.links).toHaveLength(1);
    expect(r.links[0].dash).toBe('solid');
  });

  test('常见写法：箭头/加粗/多横线一律按无向处理，只区分实虚', () => {
    const r = P.parse([
      'flowchart TD',
      '  A --> B',
      '  B --- C',
      '  C -.-> D',
      '  D === E',
      '  E ---> F',
    ].join('\n'));
    const dashOf = (from, to) => r.links.find((l) => l.from === from && l.to === to).dash;
    expect(dashOf('A', 'B')).toBe('solid');
    expect(dashOf('B', 'C')).toBe('solid');
    expect(dashOf('C', 'D')).toBe('dashed');
    expect(dashOf('D', 'E')).toBe('solid');
    expect(dashOf('E', 'F')).toBe('solid');
  });

  test('多种节点形状都能取到文本', () => {
    const r = P.parse([
      'flowchart LR',
      '  a["方角"]',
      '  b(圆角)',
      '  c((圆形))',
      '  d{菱形}',
      '  e>旗形]',
    ].join('\n'));
    const byKey = Object.fromEntries(r.nodes.map((n) => [n.key, n.text]));
    expect(byKey).toEqual({ a: '方角', b: '圆角', c: '圆形', d: '菱形', e: '旗形' });
  });

  test('连线内联声明节点也取到文本', () => {
    const r = P.parse('flowchart LR\n  A[起点] --> B[终点]');
    expect(r.nodes.find((n) => n.key === 'A').text).toBe('起点');
    expect(r.nodes.find((n) => n.key === 'B').text).toBe('终点');
  });

  test('|连线标签| 与中置标签不会污染节点文本', () => {
    const r = P.parse('flowchart LR\n  A["甲"] -->|是| B["乙"]\n  C["丙"] -- 否 --> D["丁"]');
    const byKey = Object.fromEntries(r.nodes.map((n) => [n.key, n.text]));
    expect(byKey).toEqual({ A: '甲', B: '乙', C: '丙', D: '丁' });
  });

  test('style 行的颜色套到对应节点，不凭空造节点', () => {
    const r = P.parse([
      'flowchart LR',
      '  n0["有色"]',
      '  style n0 fill:#e6b450,stroke:#b8860b',
      '  style n9 fill:#ffffff',
    ].join('\n'));
    expect(r.nodes).toHaveLength(1);
    expect(r.nodes[0].color).toBe('#e6b450');
  });

  test('style 先于节点声明也能套上颜色（最后统一套）', () => {
    const r = P.parse('flowchart LR\n  style n0 fill:#abc\n  n0["后声明"]');
    expect(r.nodes[0].color).toBe('#abc');
  });

  test('忽略 subgraph / classDef / class / click / linkStyle / 注释', () => {
    const r = P.parse([
      'flowchart LR',
      '  %% 这是注释',
      '  subgraph 分组',
      '    A["甲"]',
      '  end',
      '  classDef hot fill:#f00',
      '  class A hot',
      '  click A callback',
      '  linkStyle 0 stroke:#333',
      '  direction TD',
    ].join('\n'));
    expect(r.nodes.map((n) => n.key)).toEqual(['A']);
    expect(r.links).toHaveLength(0);
  });

  test(':::class 后缀不影响节点文本', () => {
    const r = P.parse('flowchart LR\n  A["甲"]:::hot --- B["乙"]');
    expect(r.nodes.map((n) => n.text)).toEqual(['甲', '乙']);
  });

  test('实体与 <br/> 反解成原文本', () => {
    const r = P.parse('flowchart LR\n  n0["a#quot;b#35;c#amp;d#lt;e#gt;f<br/>第二行"]');
    expect(r.nodes[0].text).toBe('a"b#c&d<e>f\n第二行');
  });

  test('导出 → 导入 往返：结构与文本、虚线保持', () => {
    const built = E.build(
      [
        { id: 'a', text: '咖啡新模块', x: 0, y: 0, color: '#e6b450', note: '' },
        { id: 'b', text: '造型\n第二行', x: 0, y: 0, color: '', note: '带备注' },
        { id: 'c', text: '光影继承', x: 0, y: 0, color: '', note: '' },
      ],
      [
        { from: 'a', to: 'b', dash: 'solid' },
        { from: 'a', to: 'c', dash: 'dashed' },
      ]
    );
    const r = P.parse(built.content);
    expect(r.nodes.map((n) => n.text)).toEqual([
      '咖啡新模块',
      '造型\n第二行\n带备注',
      '光影继承',
    ]);
    expect(r.nodes[0].color).toBe('#e6b450');
    expect(r.links).toHaveLength(2);
    expect(r.links[1].dash).toBe('dashed');
  });
});
