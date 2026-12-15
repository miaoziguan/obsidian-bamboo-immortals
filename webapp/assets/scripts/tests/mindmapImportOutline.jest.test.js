/**
 * 纯模块单测：大纲卡正文 → 思维子弹中间结构。
 * 前向是 MindmapExport.build(asOutlineCard)，这里验证反向解析与它的格式契约。
 */
const { loadModule } = require('./__helpers__/testUtils');

const { MindmapImportOutline } = loadModule(
  'handlers/features/mindmapImportOutline.js',
  ['MindmapImportOutline'],
);

describe('MindmapImportOutline.parse', () => {
  test('空文本返回空结果', () => {
    expect(MindmapImportOutline.parse('')).toEqual({ rows: [], skipped: 0 });
    expect(MindmapImportOutline.parse('  \n ')).toEqual({ rows: [], skipped: 0 });
  });

  test('2 空格一层：parentKey 指向上一层最近节点', () => {
    const { rows, skipped } = MindmapImportOutline.parse(
      '- 根\n  - 左\n    - 左孙\n  - 右',
    );
    expect(skipped).toBe(0);
    expect(rows.map((r) => r.text)).toEqual(['根', '左', '左孙', '右']);
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 2, 1]);
    expect(rows[0].parentKey).toBe(null);
    expect(rows[1].parentKey).toBe(rows[0].key);
    expect(rows[2].parentKey).toBe(rows[1].key);
    expect(rows[3].parentKey).toBe(rows[0].key);   // 回到第 1 层，不误认左孙为父
  });

  test('备注行折进最近上层节点，不生成子弹；多行逐行追加', () => {
    const { rows, skipped } = MindmapImportOutline.parse(
      '- 根\n  - 备注：第一行\n  - 备注：第二行\n  - 左',
    );
    expect(skipped).toBe(0);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.text)).toEqual(['根', '左']);
    expect(rows[0].note).toBe('第一行\n第二行');
    expect(rows[1].note).toBe('');
  });

  test('非列表行计入 skipped，空行不算', () => {
    const { rows, skipped } = MindmapImportOutline.parse(
      '- 根\n\n这是一段正文\n  - 子\n1. 有序项\n- [x] 完成项\n也非列表',
    );
    expect(skipped).toBe(2);
    expect(rows.map((r) => r.text)).toEqual(['根', '子', '1. 有序项', '完成项']);
  });

  test('跳层容错：从 0 层直接跳到 3 层按最近的可用祖先（无则根）', () => {
    const { rows } = MindmapImportOutline.parse('- 根\n      - 深');
    expect(rows).toHaveLength(2);
    expect(rows[1].depth).toBe(3);
    expect(rows[1].parentKey).toBe(rows[0].key);
  });

  test('悬空备注（无上层子弹）计入 skipped，不丢成子弹', () => {
    const { rows, skipped } = MindmapImportOutline.parse('  - 备注：没有主人');
    expect(rows).toHaveLength(0);
    expect(skipped).toBe(1);
  });

  test('往返：前向 asOutlineCard 的输出可完整还原层级与备注', () => {
    const { MindmapExport } = loadModule('handlers/features/mindmapExport.js', ['MindmapExport']);
    const nodes = [
      { id: 'a', text: '根', note: '第一行\n第二行' },
      { id: 'b', text: '左' },
      { id: 'c', text: '左孙' },
    ];
    const links = [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }];
    const md = MindmapExport.build(nodes, links, null, { asOutlineCard: true }).content;
    const { rows, skipped } = MindmapImportOutline.parse(md);
    expect(skipped).toBe(0);
    expect(rows.map((r) => r.text)).toEqual(['根', '左', '左孙']);
    expect(rows[0].note).toBe('第一行\n第二行');
    expect(rows[1].parentKey).toBe(rows[0].key);
    expect(rows[2].parentKey).toBe(rows[1].key);
  });
});

describe('MindmapImportOutline.looksLikeOutline（便签→导图分流）', () => {
  test('大纲型：列表项 / 无空格编号 / 缩进层级', () => {
    expect(MindmapImportOutline.looksLikeOutline('- 甲\n- 乙')).toBe(true);
    expect(MindmapImportOutline.looksLikeOutline('1.支持导出png\n2.支持复制到剪贴板')).toBe(true);
    expect(MindmapImportOutline.looksLikeOutline('- 根\n  - 子\n  - 子二')).toBe(true);
  });

  test('普通文本：单句 / 无列表标记的多行', () => {
    expect(MindmapImportOutline.looksLikeOutline('萧凡，净空法师的设计是否要再配合。')).toBe(false);
    expect(MindmapImportOutline.looksLikeOutline('今天天气不错\n明天再说')).toBe(false);
  });

  test('无空格编号能被 parse 成节点（不再被当 skipped）', () => {
    const { rows, skipped } = MindmapImportOutline.parse('1.支持导出png\n2.支持复制到剪贴板');
    expect(rows.map((r) => r.text)).toEqual(['1.支持导出png', '2.支持复制到剪贴板']);
    expect(skipped).toBe(0);
  });
});

describe('MindmapImportOutline.parseNote（便签标题作根 + 兄弟链）', () => {
  test('前置裸行作根，编号列表项挂到根（同级不串链）', () => {
    const r = MindmapImportOutline.parseNote(
      '根据用户需求设计新功能\n1.支持导出png\n2.支持复制到剪贴板\n3.1和2双模式支持同时完成',
    );
    expect(r.title).toBe('根据用户需求设计新功能');
    expect(r.rows).toHaveLength(4);                       // 标题 + 3 项
    expect(r.rows[0].text).toBe('根据用户需求设计新功能');
    expect(r.rows[0].parentKey).toBe(null);
    expect(r.rows[1].text).toBe('1.支持导出png');          // 编号保留
    expect(r.rows[1].parentKey).toBe(r.rows[0].key);       // 挂到标题
  });

  test('无前置标题时不造根，列表按缩进连树', () => {
    const r = MindmapImportOutline.parseNote('- 甲\n- 乙\n- 丙');
    expect(r.title).toBe('');
    expect(r.rows).toHaveLength(3);
  });
});
