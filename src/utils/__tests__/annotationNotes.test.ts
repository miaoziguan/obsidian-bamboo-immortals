import { describe, it as test, expect } from 'vitest';
import {
  parseAnnotationQuotes,
  insertAnnotation,
  parseAnnotationEntries,
  findAllOccurrences,
  refineNotePath,
  updateAnnotation,
  removeAnnotation,
  graduateNoteText,
} from '../annotationNotes';


describe('parseAnnotationQuotes', () => {
  test('无批注区返回空数组', () => {
    expect(parseAnnotationQuotes('')).toEqual([]);
    expect(parseAnnotationQuotes('# 笔记\n\n正文')).toEqual([]);
  });

  test('新格式 **批注 N**：取出引用原文', () => {
    const md = ['## 批注', '', '**批注 1**', '', '> 原文一句', '', '我的想法'].join('\n');
    expect(parseAnnotationQuotes(md)).toEqual(['原文一句']);
  });

  test('新格式无空格 **批注N**：也能解析', () => {
    const md = ['## 批注', '', '**批注1**', '', '> 无空格原文', '', '想法'].join('\n');
    expect(parseAnnotationQuotes(md)).toEqual(['无空格原文']);
  });

  test('用户自定义层级 ##~###### 的批注标题都能解析', () => {
    for (const h of ['#','##','###','####','#####','######']) {
      const md = ['## 批注', '', `${h} 批注1`, '', '> 层级原文', '', '想法'].join('\n');
      expect(parseAnnotationQuotes(md)).toEqual(['层级原文']);
    }
  });

  test('用户把条目标题调成 ## 时不会被误判为章节结束', () => {
    const md = ['## 批注', '', '## 批注1', '', '> 第一条', '', '## 批注2', '', '> 第二条'].join('\n');
    expect(parseAnnotationQuotes(md)).toEqual(['第一条', '第二条']);
  });

  test('历史标题形式（# 批注 + ## 批注1）仍能解析', () => {
    const md = ['# 批注', '', '## 批注1', '> 原文甲', '', '想法甲', '', '## 批注2', '> 原文乙'].join('\n');
    expect(parseAnnotationQuotes(md)).toEqual(['原文甲', '原文乙']);
  });

  test('区标题后的一级标题会正确结束批注区', () => {
    const md = ['# 批注', '', '## 批注1', '> 区内引用', '', '# 其他章节', '', '> 区外引用'].join('\n');
    expect(parseAnnotationQuotes(md)).toEqual(['区内引用']);
  });

  test('旧格式 ### 批注 · 时间：仍能解析（兼容历史数据）', () => {
    const md = ['## 批注', '', '### 批注 · 12-10 18:22', '', '> 旧格式原文', '', '旧想法'].join('\n');
    expect(parseAnnotationQuotes(md)).toEqual(['旧格式原文']);
  });

  test('新旧格式混排：按顺序全部取出', () => {
    const md = [
      '## 批注', '',
      '### 批注 · 12-10 10:00', '', '> 旧引用', '', '旧想法', '',
      '**批注 2**', '', '> 新引用', '', '新想法',
    ].join('\n');
    expect(parseAnnotationQuotes(md)).toEqual(['旧引用', '新引用']);
  });

  test('多条批注按顺序返回；空引用的批注被丢弃', () => {
    const md = [
      '## 批注', '',
      '**批注 1**', '', '> 第一段原文', '', '想法一', '',
      '**批注 2**', '', '> ', '', '只有想法没有引用', '',
      '**批注 3**', '', '> 第二条原文',
    ].join('\n');
    expect(parseAnnotationQuotes(md)).toEqual(['第一段原文', '第二条原文']);
  });

  test('多段引用拼回带换行的一整段', () => {
    const md = ['## 批注', '', '**批注 1**', '', '> 第一行', '> 第二行', '> 第三行'].join('\n');
    expect(parseAnnotationQuotes(md)).toEqual(['第一行\n第二行\n第三行']);
  });

  test('遇到下一个二级标题即停止', () => {
    const md = [
      '## 批注', '', '**批注 1**', '', '> 批注区内的引用', '',
      '## 其他章节', '', '> 这行不属于批注',
    ].join('\n');
    expect(parseAnnotationQuotes(md)).toEqual(['批注区内的引用']);
  });

  test('自由笔记里的引用不算批注', () => {
    expect(parseAnnotationQuotes('# 笔记\n\n第一点\n\n> 正文里的引用，不是批注')).toEqual([]);
  });
});

describe('改名为「## 批注笔记」后的兼容性', () => {
  test('历史「## 批注」区仍能解析（已存在的伴生笔记不失效）', () => {
    const md = ['## 批注', '', '**批注1**', '', '> 历史原文', '', '历史想法'].join('\n');
    expect(parseAnnotationEntries(md)).toEqual([{ quote: '历史原文', comment: '历史想法' }]);
  });

  test('新「## 批注笔记」区正常解析', () => {
    const md = ['## 批注笔记', '', '**批注1**', '', '> 新原文', '', '新想法'].join('\n');
    expect(parseAnnotationEntries(md)).toEqual([{ quote: '新原文', comment: '新想法' }]);
  });

  test('区标题「## 批注笔记」不会被误认成条目（不吞 ## 批注1）', () => {
    const md = ['## 批注笔记', '', '**批注1**', '', '> 甲', '', '想法甲'].join('\n');
    expect(parseAnnotationQuotes(md)).toEqual(['甲']);
  });

  test('写入历史笔记时区标题迁移为「## 批注笔记」', () => {
    const before = ['## 批注', '', '**批注1**', '', '> 旧', '', '旧想法'].join('\n');
    const r = insertAnnotation(before, '新', '新想法');
    expect(r.content.startsWith('## 批注笔记')).toBe(true);
    expect(r.content).not.toMatch(/^## 批注$/m);
  });
});

describe('insertAnnotation', () => {
  test('空笔记：新建批注区，条目无序号', () => {
    const r = insertAnnotation('', '原文', '想法');
    expect(r.createdSection).toBe(true);
    expect(r.content).toBe('## 批注笔记\n\n**批注**\n> 原文\n\n想法');
  });

  test('空批注：只留引用，不留空行尾巴', () => {
    const r = insertAnnotation('', '原文', '');
    expect(r.content).toBe('## 批注笔记\n\n**批注**\n> 原文');
  });

  test('已有自由笔记：追加到文末并保留原有内容', () => {
    const r = insertAnnotation('# 笔记\n\n第一点\n第二点', '原文A', '想法A');
    expect(r.createdSection).toBe(true);
    expect(r.content).toBe(
      '# 笔记\n\n第一点\n第二点\n\n## 批注笔记\n\n**批注**\n> 原文A\n\n想法A',
    );
  });

  test('已有批注区：追加到该节末尾', () => {
    const before = ['# 笔记', '', '正文', '', '## 批注', '', '**批注 1**', '', '> 旧引用', '', '旧想法'].join('\n');
    const r = insertAnnotation(before, '新原文', '新想法');
    expect(r.createdSection).toBe(false);
    expect(r.content).toContain('**批注 1**');
    expect(r.content).toContain('**批注**');
    expect(r.content.indexOf('> 旧引用')).toBeLessThan(r.content.indexOf('> 新原文'));
  });

  test('旧结构（## 批注 + # 批注N）写入时自动修正层级', () => {
    const before = ['## 批注', '', '# 批注1', '> 旧引用', '', '旧想法'].join('\n');
    const r = insertAnnotation(before, '新引用', '新想法');
    expect(r.content.startsWith('## 批注笔记\n**批注1**\n> 旧引用')).toBe(true);
    expect(r.content).toContain('**批注**');
    expect(r.content).not.toContain('# 批注1');
  });

  test('批注区在中间：新条目不越到后续章节之后', () => {
    const before = ['## 批注', '', '**批注 1**', '', '> 旧', '', '## 其他章节', '', '别的'].join('\n');
    const r = insertAnnotation(before, '新原文', '新想法');
    expect(r.content.indexOf('> 新原文')).toBeLessThan(r.content.indexOf('## 其他章节'));
    expect(r.content.endsWith('## 其他章节\n\n别的')).toBe(true);
  });

  test('多段引用逐行加 >', () => {
    const r = insertAnnotation('', '第一段\n第二段', '想法');
    expect(r.content).toContain('**批注**\n> 第一段\n> 第二段');
  });

  test('原文含 Markdown 符号时原样进入引用块', () => {
    const r = insertAnnotation('', '带 > 箭头 和 **加粗**', '');
    expect(r.content).toContain('> 带 > 箭头 和 **加粗**');
  });

  test('写入后可被 parseAnnotationQuotes 读回（往返一致）', () => {
    let doc = insertAnnotation('', '第一段原文', '想法一').content;
    doc = insertAnnotation(doc, '第二段\n第三段', '').content;
    expect(parseAnnotationQuotes(doc)).toEqual(['第一段原文', '第二段\n第三段']);
  });
});

describe('parseAnnotationEntries', () => {
  test('返回引用与想法配对', () => {
    const md = ['## 批注', '', '# 批注1', '', '> 原文A', '想法A', '', '# 批注2', '', '> 原文B'].join('\n');
    expect(parseAnnotationEntries(md)).toEqual([
      { quote: '原文A', comment: '想法A' },
      { quote: '原文B', comment: '' },
    ]);
  });

  test('多段引用与多行想法', () => {
    const md = ['## 批注', '', '# 批注1', '', '> 第一行', '> 第二行', '想法第一行', '想法第二行'].join('\n');
    expect(parseAnnotationEntries(md)).toEqual([
      { quote: '第一行\n第二行', comment: '想法第一行\n想法第二行' },
    ]);
  });
});

describe('updateAnnotation / removeAnnotation', () => {
  const md = [
    '## 批注笔记', '',
    '**批注1**', '> 原文甲', '', '想法甲', '',
    '**批注2**', '> 原文乙', '', '想法乙', '',
    '**批注3**', '> 原文丙', '',
    '## 其他章节', '', '正文',
  ].join('\n');

  test('改第 2 条的想法：只动该条，引用与其它条目不变', () => {
    const r = updateAnnotation(md, 2, '新想法乙');
    expect(r.ok).toBe(true);
    expect(r.content).toContain('**批注2**\n> 原文乙\n\n新想法乙');
    /* 用「旧想法乙」精确断言，避免被「新想法乙」子串误命中 */
    expect(r.content).not.toContain('\n\n想法乙\n');
    expect(r.content).toContain('**批注1**\n> 原文甲\n\n想法甲');
    expect(r.content).toContain('**批注3**\n> 原文丙');
    expect(r.content).toContain('## 其他章节');
  });

  test('改想法为空 = 清空想法，只留念标记', () => {
    const r = updateAnnotation(md, 1, '   ');
    expect(r.ok).toBe(true);
    expect(r.content).toContain('**批注1**\n> 原文甲');
    expect(r.content).not.toContain('想法甲');
    expect(r.content).toContain('想法乙');
  });

  test('多行想法可写入', () => {
    const r = updateAnnotation(md, 1, '第一行\n第二行');
    expect(r.content).toContain('> 原文甲\n\n第一行\n第二行');
  });

  test('序号不存在时原样返回且 ok=false', () => {
    const r = updateAnnotation(md, 9, 'x');
    expect(r.ok).toBe(false);
    expect(r.content).toBe(md);
  });

  test('删第 2 条：其余条目与后续章节保留', () => {
    const r = removeAnnotation(md, 2);
    expect(r.ok).toBe(true);
    expect(r.content).not.toContain('原文乙');
    expect(r.content).not.toContain('想法乙');
    expect(r.content).toContain('原文甲');
    expect(r.content).toContain('原文丙');
    expect(r.content).toContain('## 其他章节');
  });

  test('删光全部条目后区标题一并移除，不留空标题', () => {
    const single = ['## 批注笔记', '', '**批注1**', '> 只剩一条', '', '想法'].join('\n');
    const r = removeAnnotation(single, 1);
    expect(r.ok).toBe(true);
    expect(r.content).not.toContain('批注笔记');
    expect(r.content).not.toContain('只剩一条');
  });

  test('删条目后不留下连续空行', () => {
    const r = removeAnnotation(md, 2);
    expect(r.content).not.toMatch(/\n\n\n/);
  });

  test('历史标题形式条目也能被定位与删除', () => {
    const legacy = ['## 批注', '', '## 批注1', '> 老原文', '', '老想法'].join('\n');
    const r = removeAnnotation(legacy, 1);
    expect(r.ok).toBe(true);
    expect(r.content).not.toContain('老原文');
  });
});

describe('回归：编辑/删除曾踩过的 3 个坑', () => {
  test('坑1：想法里自带 > 引用行时，改想法仍能生效（引用块按连续段识别）', () => {
    /* 旧实现取「最后一个以 > 开头的行」当作引用块末行，
       用户想法里若引用了别人的话，整块被当成引用保留 → 改名无效。 */
    const md = [
      '## 批注笔记', '',
      '**批注1**', '> 原文甲', '', '我的想法', '> 我引用了别人的话', '',
      '**批注2**', '> 原文乙', '', '想法乙',
    ].join('\n');
    const r = updateAnnotation(md, 1, '全新想法');
    expect(r.ok).toBe(true);
    expect(r.content).toContain('全新想法');
    expect(r.content).not.toContain('我的想法');
    // 第二条不受影响
    expect(r.content).toContain('**批注2**\n> 原文乙\n\n想法乙');
  });

  test('坑2：删除条目不得压缩笔记其他位置的连续空行', () => {
    const md = [
      '# 笔记', '', '', '段落一', '',
      '## 批注笔记', '',
      '**批注1**', '> 甲', '', '想法甲', '',
      '**批注2**', '> 乙', '', '想法乙',
      '', '## 后记', '', '', '尾巴',
    ].join('\n');
    const r = removeAnnotation(md, 2);
    expect(r.ok).toBe(true);
    /* 笔记开头与后记里的双空行是用户有意的段落分隔，必须原样保留 */
    expect(r.content.startsWith('# 笔记\n\n\n段落一')).toBe(true);
    expect(r.content).toContain('## 后记\n\n\n尾巴');
  });

  test('坑3：历史断号笔记（批注1/批注3）按出现顺序定位', () => {
    /* 批注已无序号；历史带号笔记常断号（删过一条后剩 1/3）。
       定位统一用「出现顺序」，第 1 条=甲、第 2 条=丙，与文件里的序号数字无关。 */
    const gap = [
      '## 批注笔记', '',
      '**批注1**', '> 甲', '', '想法甲', '',
      '**批注3**', '> 丙', '', '想法丙',
    ].join('\n');
    // 按出现顺序：第 2 条是「丙」
    const r = updateAnnotation(gap, 2, '改了丙');
    expect(r.ok).toBe(true);
    expect(r.content).toContain('改了丙');
    expect(r.content).toContain('想法甲');
    // 删除第 1 条（甲），剩下的丙仍在
    const d = removeAnnotation(gap, 1);
    expect(d.content).toContain('丙');
    expect(d.content).not.toContain('甲');
  });
});

describe('回归：想法里的引用行不得污染 quote', () => {
  test('解析时引用块只取开头连续的 >，想法里的 > 归入 comment', () => {
    const md = [
      '## 批注笔记', '',
      '**批注**', '> 原文甲', '', '我的想法', '> 引用了某人的话', '',
      '**批注**', '> 原文乙', '', '想法乙',
    ].join('\n');
    const entries = parseAnnotationEntries(md);
    expect(entries[0].quote).toBe('原文甲');
    expect(entries[0].comment).toContain('> 引用了某人的话');
    expect(entries[1].quote).toBe('原文乙');
  });

  test('编辑前后 quote 一致（解析与 updateAnnotation 的边界认定相同）', () => {
    const md = [
      '## 批注笔记', '',
      '**批注**', '> 原文甲', '', '我的想法', '> 引用了某人的话',
    ].join('\n');
    const before = parseAnnotationEntries(md)[0].quote;
    const edited = updateAnnotation(md, 1, '我的想法\n> 引用了某人的话').content;
    expect(parseAnnotationEntries(edited)[0].quote).toBe(before);
  });
});

describe('无序号批注（新格式）', () => {
  test('新增的批注不带序号，历史带号笔记照常解析', () => {
    const r = insertAnnotation('', '原文', '想法');
    expect(r.content).toContain('**批注**');
    expect(r.content).not.toMatch(/\*\*批注\s*\d+\*\*/);
    const legacy = ['## 批注笔记', '', '**批注2**', '> 原文', '', '想法'].join('\n');
    expect(parseAnnotationEntries(legacy)).toEqual([{ quote: '原文', comment: '想法' }]);
  });

  test('历史断号笔记里追加新批注：旧号不动、新的无号', () => {
    const legacy = ['## 批注笔记', '', '**批注2**', '> 甲', '', '想法甲'].join('\n');
    const d = insertAnnotation(legacy, '乙', '想法乙').content;
    expect(d).toContain('**批注2**');
    expect(d).toContain('**批注**');
    expect(d).not.toContain('**批注3**');
  });

  test('历史断号笔记（批注1/批注3）按出现顺序编辑与删除', () => {
    const gap = [
      '## 批注笔记', '',
      '**批注1**', '> 甲', '', '想法甲', '',
      '**批注3**', '> 丙', '', '想法丙',
    ].join('\n');
    expect(updateAnnotation(gap, 2, '改了丙').content).toContain('改了丙');
    const d = removeAnnotation(gap, 1).content;
    expect(d).toContain('丙');
    expect(d).not.toContain('甲');
  });

  test('新无号批注可连续新增、按出现顺序改删', () => {
    let d = insertAnnotation('', '甲', 'a').content;
    d = insertAnnotation(d, '乙', 'b').content;
    expect((d.match(/\*\*批注\*\*/g) || []).length).toBe(2);
    expect(updateAnnotation(d, 2, '改了乙').content).toContain('改了乙');
    expect(removeAnnotation(d, 1).content).not.toContain('甲');
  });
});

describe('graduateNoteText（毕业转正）', () => {
  test('去掉批注标记行，保留引用与想法', () => {
    const md = [
      '# 我的炼化', '', '这是我自己写的正文。', '',
      '## 批注笔记', '',
      '**批注**', '> 引用甲', '', '想法甲', '',
      '**批注2**', '> 引用乙', '', '想法乙',
    ].join('\n');
    const out = graduateNoteText(md);
    expect(out).not.toContain('**批注**');
    expect(out).not.toContain('**批注2**');
    expect(out).toContain('## 批注');
    expect(out).not.toContain('## 批注笔记');
    expect(out).toContain('> 引用甲');
    expect(out).toContain('想法甲');
    expect(out).toContain('> 引用乙');
    expect(out).toContain('想法乙');
    expect(out).toContain('这是我自己写的正文。');
  });

  test('用户正文里恰好像批注标记的加粗行也会被去掉（约定：该形态是工作流标记）', () => {
    const md = ['正文', '**批注**', '普通文本'].join('\n');
    expect(graduateNoteText(md)).toBe('正文\n普通文本');
  });

  test('空内容原样返回', () => {
    expect(graduateNoteText('')).toBe('');
  });

  test('历史标题式条目（# 批注1 / ### 批注 · 时间）也被清理', () => {
    const md = [
      '# 正文', '',
      '## 批注笔记', '',
      '# 批注1', '> 引用一', '', '想法一', '',
      '### 批注 · 12-10 10:00', '> 引用二', '', '想法二',
    ].join('\n');
    const out = graduateNoteText(md);
    expect(out).not.toMatch(/#{1,6}\s+批注\s*\d+/);
    expect(out).not.toMatch(/#{1,6}\s+批注\s*·/);
    expect(out).toContain('> 引用一');
    expect(out).toContain('想法二');
    expect(out).toContain('## 批注');
  });
});

describe('refineNotePath', () => {
  test('root 为空：沿用旧结构 <原文目录>/炼化/<名>.炼化.md', () => {
    expect(refineNotePath('文章写作/原文.md', '')).toBe('文章写作/炼化/原文.炼化.md');
    expect(refineNotePath('原文.md', '')).toBe('炼化/原文.炼化.md');
  });

  test('root 非空：保留原文相对路径，避免同名覆盖', () => {
    expect(refineNotePath('文章写作/原文.md', '炼化笔记')).toBe('炼化笔记/文章写作/原文.炼化.md');
    expect(refineNotePath('a/b/原文.md', '炼化笔记')).toBe('炼化笔记/a/b/原文.炼化.md');
  });

  test('原文在根目录时不多加层级', () => {
    expect(refineNotePath('原文.md', '炼化笔记')).toBe('炼化笔记/原文.炼化.md');
  });

  test('归一化反斜杠与首尾斜杠', () => {
    expect(refineNotePath('文章\\原文.md', '/炼化笔记/')).toBe('炼化笔记/文章/原文.炼化.md');
  });

  test('同名不同目录不冲突', () => {
    const a = refineNotePath('甲/同名.md', '炼化');
    const b = refineNotePath('乙/同名.md', '炼化');
    expect(a).not.toBe(b);
  });

  test('传 rootFolder 时剥掉资料根目录这一层（不再多套一层）', () => {
    expect(refineNotePath('文章写作/散文/秋水.md', '伴生笔记', '文章写作'))
      .toBe('伴生笔记/散文/秋水.炼化.md');
    expect(refineNotePath('文章写作/秋水.md', '伴生笔记', '文章写作'))
      .toBe('伴生笔记/秋水.炼化.md');
  });

  test('剥层后仍保留 rootFolder 下的子目录层级（防同名覆盖）', () => {
    const a = refineNotePath('文章写作/甲/同名.md', '伴生笔记', '文章写作');
    const b = refineNotePath('文章写作/乙/同名.md', '伴生笔记', '文章写作');
    expect(a).toBe('伴生笔记/甲/同名.炼化.md');
    expect(b).toBe('伴生笔记/乙/同名.炼化.md');
    expect(a).not.toBe(b);
  });

  test('原文不在 rootFolder 下时不剥层（避免误切有意义的路径）', () => {
    expect(refineNotePath('其他目录/散文/秋水.md', '伴生笔记', '文章写作'))
      .toBe('伴生笔记/其他目录/散文/秋水.炼化.md');
  });

  test('rootFolder 恰好是路径前缀但不是完整目录段时不剥', () => {
    // 文章写作2 不应被「文章写作」误匹配
    expect(refineNotePath('文章写作2/秋水.md', '伴生笔记', '文章写作'))
      .toBe('伴生笔记/文章写作2/秋水.炼化.md');
  });

  test('不传 rootFolder 时保持旧行为（兼容）', () => {
    expect(refineNotePath('文章写作/散文/秋水.md', '伴生笔记'))
      .toBe('伴生笔记/文章写作/散文/秋水.炼化.md');
  });
});

describe('findAllOccurrences', () => {
  test('找出全部非重叠出现位置', () => {
    expect(findAllOccurrences('abcabc', 'abc')).toEqual([0, 3]);
    expect(findAllOccurrences('aaaa', 'aa')).toEqual([0, 2]);
  });

  test('无匹配或空 needle 返回空数组', () => {
    expect(findAllOccurrences('abc', 'z')).toEqual([]);
    expect(findAllOccurrences('abc', '')).toEqual([]);
  });
});
