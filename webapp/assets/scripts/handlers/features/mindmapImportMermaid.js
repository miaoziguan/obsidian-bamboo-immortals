/**
 * MindmapImportMermaid —— 纯解析（Mermaid flowchart 文本 → 思维子弹中间结构）。
 *
 * 不依赖 DOM、不依赖宿主、不依赖 pele：从文本里读出节点与连线，返回中间结构。
 * 真实 id 的生成与合并交给 feature 层（用 MindmapDoc.newId / normalize），
 * 本模块只负责「认字」，因此可完全脱离 UI 单测。
 *
 * 解析范围（对应 MindmapMermaidExport 的导出格式，并顺手覆盖常见写法）：
 *   - 围栏：```mermaid ... ``` 或整段裸文本
 *   - 头行：flowchart / graph（LR/TD/BT/RL 一律忽略，坐标由布局重新算）
 *   - 节点：n0["文本"]、n0[文本]、n0(文本)、n0((文本))、n0{文本}、n0>文本]
 *   - 连线：--- / ---- / -.- / -.-> / --> / ---> / ==> / ===，可带 |标签|
 *   - 颜色：style nX fill:#rrggbb
 *   - 忽略：subgraph/end/direction/classDef/class/click/linkStyle/%% 注释
 *
 * 有方向的信息（--> vs ---）在本模型里无意义（连线本就无向），一律按无向处理，
 * 只保留「实线 / 虚线」这一个有意义的差异。
 */
export const MindmapImportMermaid = {
  /**
   * 这段文本像不像一张 Mermaid 图？（决定输入框回车是「建一颗子弹」还是「整段导入」）
   *
   * 判据刻意收窄：只认「围栏」或「首行是 flowchart/graph 声明」。
   * 不能只看是否含 `---`/`-->` —— 多行子弹正文里出现横线是常事，误判会把
   * 用户正常打的一段字错当成图导进去（比"没识别"更糟）。
   * 首行要求方向词或只有类型名：`flowchart 是个好工具` 这种句子不会被误判。
   * @param {string} text
   * @returns {boolean}
   */
  looksLikeMermaid(text) {
    if (typeof text !== 'string') return false;
    const s = text.trim();
    if (!s) return false;
    if (/```[ \t]*mermaid\b/i.test(s)) return true;                      // 带 ```mermaid 围栏
    const first = s.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('%%'))[0] || '';
    if (/^```$/.test(first)) return true;                                 // 裸 ``` 围栏
    // 首行必须是 `flowchart|graph [方向]`（方向可省），且后面不能再跟别的词
    return /^(flowchart|graph)\s*(LR|RL|TD|TB|BT)?\s*;?\s*$/i.test(first);
  },

  /**
   * @param {string} text Mermaid 文本（可含 ```mermaid 围栏）
   * @returns {{nodes: Array<{key:string,text:string,color:string}>, links: Array<{from:string,to:string,dash:string}>}}
   */
  parse(text) {
    const empty = { nodes: [], links: [] };
    if (typeof text !== 'string' || !text.trim()) return empty;

    // 围栏优先：取 ```mermaid 与 ``` 之间的内容；没有围栏就把整段当图
    const fence = /```[ \t]*(?:mermaid)?[ \t]*\r?\n([\s\S]*?)```/i.exec(text);
    const src = fence ? fence[1] : text;

    const nodes = new Map();   // key -> { key, text, color }
    const colors = new Map();  // key -> color（style 行可能先于节点出现，最后再套）
    const links = [];
    const ensure = (key) => {
      if (!nodes.has(key)) nodes.set(key, { key, text: '', color: '' });
      return nodes.get(key);
    };

    // 操作符：长式在前，避免 `--->` 被 `-->` 抢先切断
    const OP_RE = /(-{2,}>|-{3,}|-\.->|-\.-|={2,}>|={3,})/;

    // 实体反解：{@link MindmapMermaidExport} 的编码逆运算。
    // #35; 必须最后替换，否则 #35;lt; 会先变成 #lt; 再被错误还原成 "<"。
    const unesc = (s) => String(s == null ? '' : s)
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/#quot;/g, '"')
      .replace(/#amp;/g, '&')
      .replace(/#lt;/g, '<')
      .replace(/#gt;/g, '>')
      .replace(/#nbsp;/g, ' ')
      .replace(/#35;/g, '#');

    const parseSeg = (raw) => {
      let s = String(raw || '').replace(/:::[\w-]+/g, '').trim();   // 去掉 :::class 后缀
      if (!s) return null;
      if (s.startsWith('|')) {                                      // 去掉 |连线标签|
        const end = s.indexOf('|', 1);
        if (end > 0) s = s.slice(end + 1).trim();
        if (!s) return null;
      }
      const m = /^([A-Za-z0-9_.-]+)/.exec(s);
      if (!m) return null;
      const key = m[1];
      const rest = s.slice(key.length).trim();
      let label = '';
      const openCh = rest[0];
      if (openCh && '[({>'.indexOf(openCh) >= 0) {
        // 取「第一个开括号 → 对应闭括号」之间的内容：不能用「去掉首尾括号」的写法，
        // 否则 `C["丙"] -- 否`（中置连线标签）会把 `"] -- 否` 一起并进文本。
        const closeCh = (openCh === '(' ? ')' : (openCh === '{' ? '}' : ']'));
        const start = (rest[1] === openCh) ? 2 : 1;                 // 兼容 [[ ]] / (( )) / {{ }}
        const end = rest.indexOf(closeCh, start);
        label = end > start ? rest.slice(start, end) : rest.slice(start);
      } else if (rest) {
        // 中置标签残留（A -- 是 --> B）：剥掉成对的连线符
        label = rest.replace(/^[-=]{2,}\s*/, '').replace(/\s*[-=]{2,}$/, '');
      }
      label = label.replace(/^["']|["']$/g, '').trim();
      return { key, label: unesc(label) };
    };

    String(src).split(/\r?\n/).forEach((line) => {
      let s = line.trim();
      if (!s || s.startsWith('%%')) return;                                  // 注释
      if (/^(flowchart|graph)\b/i.test(s)) return;                           // 头行
      if (/^(subgraph|end|direction|classDef|class|click|linkStyle)\b/i.test(s)) return;

      const styleM = /^style\s+(\S+)\s+(.*)$/i.exec(s);
      if (styleM) {
        const fm = /fill\s*:\s*([^,;\s]+)/i.exec(styleM[2]);
        if (fm) colors.set(styleM[1].trim(), fm[1].trim());
        return;
      }

      // 按连线操作符切段：偶数位是节点表达式，奇数位是操作符
      const parts = s.split(OP_RE);
      for (let i = 0; i < parts.length; i += 2) {
        const seg = parseSeg(parts[i]);
        if (!seg) continue;
        const node = ensure(seg.key);
        if (seg.label) node.text = seg.label;
        const op = parts[i + 1];
        if (op) {
          const next = parseSeg(parts[i + 2]);
          if (next) {
            const n2 = ensure(next.key);
            if (next.label) n2.text = next.label;
            links.push({ from: seg.key, to: next.key, dash: op.indexOf('.') >= 0 ? 'dashed' : 'solid' });
          }
        }
      }
    });

    // 套颜色（只对真实存在的节点；style 引用了不存在的 id 不会凭空造节点）
    colors.forEach((color, key) => {
      const n = nodes.get(key);
      if (n) n.color = color;
    });

    return { nodes: Array.from(nodes.values()), links };
  },
};
