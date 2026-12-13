/**
 * MindmapMermaidExport —— 纯导出（思维子弹图 → Mermaid flowchart 文本）。
 *
 * 不依赖 DOM、不依赖宿主、不依赖 pele：给定 nodes / links 与可选 selIds，
 * 返回 { content, title }。content 是带 ```mermaid 围栏的完整 Markdown，
 * 粘贴进 Obsidian 笔记即由 Obsidian 1.15 内置的 Pele 渲染为静态图。
 *
 * 为什么是 flowchart 而不是 mindmap：
 * 思维子弹是「无父子、无自动布局、自由坐标 + 无向连线」的图；mindmap 语法是缩进树，
 * 会把环与多连线降级成树。flowchart 用 --- / -.- （无向实线/虚线）可完整保留拓扑。
 *
 * 与 Pele 语法的对接（均经 pele@1.13.0 实测）：
 *   - 换行：Pele 把 <br/> 解析成真正的多行 <text>，但会过滤任意 HTML；
 *     故用占位符先保护 <br/>，再对其余特殊字符做一次性实体转义。
 *   - 颜色：Pele 支持 `style nX fill:...,stroke:...`，且标签文字自动切到
 *     --pele-fg-on-light/dark 保证对比度；只对合法 CSS 颜色输出，避免注入。
 *   - 连线：--- 实线 / -.- 虚线（无向），路径弯曲由 Pele 布局决定。
 * 有损项：bend / route（曲线/直线）Mermaid 静态图无对应表达，丢弃。
 */
export const MindmapMermaidExport = {
  /**
   * @param {Array} nodes 子弹数组 {id,text,x,y,color,note}
   * @param {Array} links 连线数组 {from,to,dash}
   * @param {Array|Set} [selIds] 仅导出选中分支；空则导出整图
   * @returns {{content:string,title:string}}
   */
  build(nodes, links, selIds) {
    if (!Array.isArray(nodes) || !nodes.length) return { content: '', title: '' };
    const idSet = (selIds && (Array.isArray(selIds) ? selIds.length : selIds.size))
      ? new Set(Array.isArray(selIds) ? selIds : Array.from(selIds))
      : null;
    const inScope = (id) => !idSet || idSet.has(id);
    const scopeNodes = idSet ? nodes.filter((n) => inScope(n.id)) : nodes;
    if (!scopeNodes.length) return { content: '', title: '' };

    // Mermaid 标识符只取 n0..nN：原 id 可能是 uuid（含 -），不进 flowchart 语法
    const byId = new Map();
    scopeNodes.forEach((n, i) => byId.set(n.id, 'n' + i));

    // 一次性转义，避免二次转义把生成的 #quot; 里的 # 再转成 #35;
    // <br/> 先抽成占位符，转义完成后再还原——否则 < > 会被转成 #lt;/#gt; 变成字面文本。
    const ENT = { '"': '#quot;', '#': '#35;', '&': '#amp;', '<': '#lt;', '>': '#gt;' };
    const BR = '\u0001'; // 私有占位符，不会出现在用户输入中
    const esc = (s) => String(s == null ? '' : s)
      .replace(/\r?\n/g, BR)
      .replace(/["#&<>]/g, (ch) => ENT[ch])
      .split(BR).join('<br/>');
    const label = (n) => {
      let t = String(n && n.text ? n.text : '').trim() || '（未填）';
      const note = String(n && n.note ? n.note : '').trim();
      if (note) t += '\n' + note.slice(0, 80);
      return esc(t);
    };
    // 标题是纯文本文件名：换行折空格、剥掉文件名非法字符，不走 label 的 <br/> 注入
    const flat = (n) => {
      let t = String(n && n.text ? n.text : '').replace(/\r?\n/g, ' ').trim() || '（未填）';
      return t;
    };

    const lines = ['```mermaid', 'flowchart LR'];
    scopeNodes.forEach((n) => {
      const id = byId.get(n.id);
      lines.push('  ' + id + '["' + label(n) + '"]');
      // 颜色：只接受 #rgb / #rrggbb / #rrggbbaa 三种十六进制，避免把任意字符串注入 style
      const c = String(n && n.color ? n.color : '').trim();
      if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(c)) {
        lines.push('  style ' + id + ' fill:' + c);
      }
    });
    (Array.isArray(links) ? links : []).forEach((l) => {
      if (!byId.has(l.from) || !byId.has(l.to)) return;
      if (idSet && (!inScope(l.from) || !inScope(l.to))) return;
      lines.push('  ' + byId.get(l.from) + ' ' + (l.dash === 'dashed' ? '-.-' : '---') + ' ' + byId.get(l.to));
    });
    lines.push('```');

    const title = flat(scopeNodes[0]).replace(/[\\/:*?"<>|]/g, '').slice(0, 24) || '思维子弹';
    return { content: lines.join('\n'), title };
  },
};
