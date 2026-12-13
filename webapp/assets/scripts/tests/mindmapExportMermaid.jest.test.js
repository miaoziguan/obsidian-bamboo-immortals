const { loadModule } = require('./__helpers__/testUtils');

const { MindmapMermaidExport: M } = loadModule(
  'handlers/features/mindmapExportMermaid.js',
  ['MindmapMermaidExport']
);

const N = (id, text, extra) => Object.assign({ id, text, x: 0, y: 0, note: '' }, extra || {});
const L = (from, to, dash) => ({ from, to, route: 'straight', bend: 0, dash: dash || 'solid' });

describe('MindmapMermaidExport.build', () => {
  test('空图返回空串', () => {
    expect(M.build([], [])).toEqual({ content: '', title: '' });
    expect(M.build(null, [])).toEqual({ content: '', title: '' });
  });

  test('整图：节点 + 无向实线/虚线，带围栏', () => {
    const { content } = M.build(
      [N('a', '登录'), N('b', '注册'), N('c', '审批')],
      [L('a', 'b'), L('b', 'c', 'dashed')]
    );
    expect(content).toContain('```mermaid\nflowchart LR');
    expect(content).toContain('n0["登录"]');
    expect(content).toContain('n1["注册"]');
    expect(content).toContain('n0 --- n1');
    expect(content).toContain('n1 -.- n2');
    expect(content.trim().endsWith('```')).toBe(true);
  });

  test('环图不被降级成树：三个节点三条边全保留', () => {
    const { content } = M.build(
      [N('x', 'A'), N('y', 'B'), N('z', 'C')],
      [L('x', 'y'), L('y', 'z'), L('z', 'x')]
    );
    expect(content.match(/---/g).length).toBe(3);
  });

  test('孤立节点只声明不连线', () => {
    const { content } = M.build([N('a', 'A'), N('b', '孤立')], []);
    expect(content).toContain('n1["孤立"]');
    expect(content).not.toContain('---');
  });

  test('选区过滤：只导出选中节点与两端都在选区内的线', () => {
    const { content } = M.build(
      [N('a', 'A'), N('b', 'B'), N('c', 'C')],
      [L('a', 'b'), L('b', 'c')],
      ['a', 'b']
    );
    expect(content).toContain('n0["A"]');
    expect(content).toContain('n1["B"]');
    expect(content).not.toContain('C');
    expect(content).toContain('n0 --- n1');
    expect(content).not.toContain('n1 --- n2');
  });

  test('特殊字符一次性转义，不产生 #35;quot; 二次转义', () => {
    const { content } = M.build([N('a', 'a"b#c&d<e>f')], []);
    expect(content).toContain('n0["a#quot;b#35;c#amp;d#lt;e#gt;f"]');
    expect(content).not.toContain('#35;quot;');
  });

  test('多行文本用 <br/> 换行（Pele 实测可渲染成多行 text）', () => {
    const { content } = M.build([N('a', '第一行\n第二行')], []);
    expect(content).toContain('n0["第一行<br/>第二行"]');
    expect(content).not.toContain('#lt;br');
  });

  test('转义先于换行注入：<br/> 不被转成 #lt;br#gt;，且其余 < > 仍被转义', () => {
    const { content } = M.build([N('a', 'A\nB<x>')], []);
    expect(content).toContain('n0["A<br/>B#lt;x#gt;"]');
    expect(content).not.toContain('#lt;br#gt;');
  });

  test('note 折进 label（换行分隔）并截断 80 字', () => {
    const { content } = M.build([N('a', '标题', { note: '细节'.repeat(100) })], []);
    expect(content).toContain('标题<br/>细节');
    const notePart = content.split('标题<br/>')[1].split('"]')[0];
    expect(notePart.length).toBeLessThanOrEqual(80);
  });

  test('合法十六进制颜色输出 style，非法颜色串被忽略（防注入）', () => {
    const { content } = M.build([
      N('a', 'A', { color: '#e6b450' }),
      N('b', 'B', { color: '#abc' }),
      N('c', 'C', { color: 'red;fill:evil' }),
      N('d', 'D', { color: '' }),
    ], []);
    expect(content).toContain('style n0 fill:#e6b450');
    expect(content).toContain('style n1 fill:#abc');
    expect(content).not.toContain('style n2');
    expect(content).not.toContain('style n3');
    expect(content).not.toContain('evil');
  });

  test('标题去掉文件名非法字符并截到 24 字', () => {
    const { title } = M.build([N('a', 'a/b:c*d?e"f<g>h|i')], []);
    expect(title).not.toMatch(/[\\/:*?"<>|]/);
    expect(title.length).toBeLessThanOrEqual(24);
  });

  test('不存在的端点连线被忽略', () => {
    const { content } = M.build([N('a', 'A')], [L('a', 'ghost')]);
    expect(content).not.toContain('---');
  });
});
