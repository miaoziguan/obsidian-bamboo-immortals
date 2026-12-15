/**
 * MindmapExport —— 纯导出（思维子弹图 → Markdown 大纲）。
 *
 * 不依赖 DOM、不依赖宿主：给定 nodes / links 与可选 selIds，返回 { content, title }。
 * 抽离自 mindmapFeature.js.buildMarkdown，便于脱离 UI 单测（见 mindmapExport.jest.test.js）。
 */
export const MindmapExport = {
  /**
   * 导出为 Markdown 大纲（from→to 视为父子）。
   * @param {Array} nodes 子弹数组 {id,text,x,y}
   * @param {Array} links 连线数组 {from,to}
   * @param {Array|Set} [selIds] 仅导出选中分支（单选/框选）；空则导出整图
   * @param {Object} [opts] asOutlineCard=true：直供写作模式单卡——无 frontmatter/标题，
   *   备注折成缩进子行（不出现 `>`，否则写作档会把它切成另一块卡）
   * @returns {{content:string, title:string}}
   */
  build(nodes, links, selIds, opts) {
    if (!nodes.length) return { content: '', title: '' };
    const asCard = !!(opts && opts.asOutlineCard);
    const idSet = (selIds && (Array.isArray(selIds) ? selIds.length : selIds.size))
      ? new Set(Array.isArray(selIds) ? selIds : Array.from(selIds))
      : null;
    const inScope = (id) => !idSet || idSet.has(id);
    const byId = new Map();
    nodes.forEach((n) => byId.set(n.id, n));
    const childrenOf = new Map();
    const indeg = new Map();
    nodes.forEach((n) => { childrenOf.set(n.id, []); indeg.set(n.id, 0); });
    let linkCount = 0;
    links.forEach((l) => {
      if (!byId.has(l.from) || !byId.has(l.to)) return;
      if (idSet && (!inScope(l.from) || !inScope(l.to))) return;   // 只统计选择范围内的连线
      childrenOf.get(l.from).push(l.to);
      indeg.set(l.to, (indeg.get(l.to) || 0) + 1);
      linkCount++;
    });
    const oneLine = (n) => {
      const t = (n && n.text ? String(n.text) : '').replace(/\r?\n/g, ' ').trim();
      return t || '（未填）';
    };
    // 备注：默认作为列表项下的缩进 blockquote（多行逐行加 >）；不显示在画布，只进导出。
    // asOutlineCard 下改折成缩进子行——写作档的列表卡会把 `> ` 当成另一种块类型而切出第二张卡。
    const noteLines = (n, depth) => {
      const note = (n && typeof n.note === 'string') ? n.note.trim() : '';
      if (!note) return;
      const indent = '  '.repeat(depth + 1);
      if (asCard) {
        // 每行都带「备注：」前缀：反向解析器靠它无歧义地折回 note（否则续行会被当子弹）
        note.split(/\r?\n/).forEach((ln) => {
          const t = ln.replace(/\s+$/, '');
          if (t) lines.push(indent + '- 备注：' + t);
        });
      } else {
        note.split(/\r?\n/).forEach((ln) => {
          const t = ln.replace(/\s+$/, '');
          lines.push(indent + (t ? '> ' + t : '>'));
        });
      }
    };
    const visited = new Set();
    const lines = [];
    const renderNode = (id, depth) => {
      if (visited.has(id) || !inScope(id)) return;
      visited.add(id);
      lines.push('  '.repeat(depth) + '- ' + oneLine(byId.get(id)));
      noteLines(byId.get(id), depth);
      (childrenOf.get(id) || []).forEach((c) => renderNode(c, depth + 1));
    };
    const scopeNodes = idSet ? nodes.filter((n) => idSet.has(n.id)) : nodes;
    let roots = scopeNodes.filter((n) => (indeg.get(n.id) || 0) === 0).map((n) => n.id);
    if (!roots.length && scopeNodes.length) {
      // 纯环图（无入度为 0 的节点）：兜底以任意未访问节点为根，靠 visited 去重防死循环
      roots = [scopeNodes[0].id];
    }
    roots.forEach((r) => renderNode(r, 0));
    const orphans = scopeNodes.filter((n) => !visited.has(n.id)).map((n) => n.id);
    if (orphans.length) {
      // 大纲卡不要 `## 未连接` 标题（它会在写作档里自成一张 h2 卡）；游离子弹直接平铺成列表项
      if (!asCard) lines.push('', '## 未连接');
      orphans.forEach((id) => {
        lines.push('- ' + oneLine(byId.get(id)));
        noteLines(byId.get(id), 0);
      });
    }
    const d = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const title = (roots.length ? oneLine(byId.get(roots[0]))
      : (scopeNodes[0] ? oneLine(scopeNodes[0]) : '')).slice(0, 24) || '思维子弹';
    const scopeCnt = idSet ? scopeNodes.length : nodes.length;
    // 元信息改用 YAML frontmatter：Obsidian 会把它解析成文档属性（Properties），可检索、可排序；
    // 原来那行 blockquote 只是普通正文，无法被当作数据使用。frontmatter 必须在文件第一行。
    // 时间戳加引号锁定为字符串：避免被 YAML 的「时间戳」类型规则改写格式。
    const front = [
      '---',
      `导出时间: "${stamp}"`,
      `子弹数: ${scopeCnt}`,
      `连线数: ${linkCount}`,
    ];
    if (idSet) front.push('导出范围: 仅选中分支');
    front.push('---', '');
    if (asCard) return { content: lines.join('\n'), title };  // 写作档单卡：只要纯列表正文
    const header = ['# 思维子弹导图大纲', ''];
    return { content: front.concat(header, lines).join('\n'), title };
  },
};
