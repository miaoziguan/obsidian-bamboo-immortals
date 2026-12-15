/**
 * MindmapImportOutline —— 纯解析（写作模式大纲卡 → 思维子弹中间结构）。
 *
 * 与 MindmapImportMermaid 同一分工：只认字，不碰 DOM / 宿主 / 存储。
 * 输入是写作档一张 ul/ol 卡的正文（每行一个列表项，2 空格一层，与
 * MindmapExport.build 的 asOutlineCard 输出对齐）；输出的是带 parentKey 的
 * 扁平行，真实 id 与落点交给 feature 层（MindmapDoc.newId / migrateFromTree）。
 *
 * 约定：
 *   - 缩进 2 空格 = 一层；层级靠「最近一层的前一个节点」定父，跳层按最近的可用祖先
 *   - `- 备注：…` 行不生成子弹，折进最近上层节点的 note（多行逐行追加）
 *   - 非列表行（用户后来手加的正文）计入 skipped，由 feature 层提示「跳过 N 行」
 */
// 有序列表：编号后空格可选（中文习惯「1.内容」），排除小数（1.5）
const OL_RE = /^\d{1,3}[.)](.*)$/;
const isOl = (s) => {
  const m = OL_RE.exec(String(s || '').replace(/^[ \t]+/, ''));
  if (!m) return false;
  const rest = m[1].trim();
  if (!rest || /^\d+(?:\.\d+)*$/.test(rest) || /^\d+\s/.test(rest)) return false;
  return true;
};
// 列表项正文：ul 要空格；ol 允许编号紧贴正文，且编号本身是信息，保留在正文里
const listBody = (line) => {
  const ul = /^[ \t]*[-*+]\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(line);
  if (ul) return ul[1];
  const ol = /^\d{1,3}[.)]\s*(.*)$/.exec(String(line || '').replace(/^[ \t]+/, ''));
  if (ol && isOl(line)) return ol[0].trim();   // 保留「1.」「2)」前缀
  return null;
};

export const MindmapImportOutline = {
  /** 这段文本像不像大纲（便签→导图分流用）：≥2 行且多数是列表项，或有缩进层级。 */
  looksLikeOutline(text) {
    if (typeof text !== 'string') return false;
    const lines = text.split(/\r?\n/).map((s) => s).filter((s) => s.trim());
    if (lines.length < 2) return false;
    let listCount = 0;
    let indentCount = 0;
    lines.forEach((ln) => {
      if (listBody(ln) !== null) listCount += 1;
      if (/^[ \t]+\S/.test(ln)) indentCount += 1;
    });
    // 多数行是列表项，或出现缩进层级（裸缩进的树也算大纲）
    return listCount >= 2 && listCount >= lines.length / 2 || indentCount >= 1 && listCount >= 1;
  },

  /**
   * @param {string} text 大纲卡正文
   * @returns {{rows: Array<{key:string,text:string,parentKey:string|null,note:string,depth:number}>, skipped:number}}
   */
  parse(text) {
    const empty = { rows: [], skipped: 0 };
    if (typeof text !== 'string' || !text.trim()) return empty;
    const rows = [];
    const byKey = new Map();
    const stack = [];        // stack[depth] = 该层最近一个节点的 key
    let skipped = 0;

    String(text).split(/\r?\n/).forEach((raw) => {
      if (!raw.trim()) return;                       // 空行是段间距，不算「跳过」
      const body = listBody(raw);
      if (body === null || !body.trim()) { skipped += 1; return; }
      const depth = Math.floor((/^[ \t]*/.exec(raw) || [''])[0].replace(/\t/g, '  ').length / 2);
      // 跳层（用户手改缩进）时退到最近的可用祖先；一层都没有才作根
      let parentKey = null;
      for (let d = depth - 1; d >= 0; d -= 1) {
        if (stack[d]) { parentKey = stack[d]; break; }
      }

      const noteM = /^备注[：:]\s*(.*)$/.exec(body);
      if (noteM) {
        const owner = parentKey && byKey.get(parentKey);
        if (!owner) { skipped += 1; return; }        // 悬空备注（没有上层子弹）不丢内容：计入跳过
        const t = noteM[1].trim();
        if (t) owner.note = owner.note ? owner.note + '\n' + t : t;
        return;
      }

      const key = 'o' + rows.length;
      const row = { key, text: body, parentKey, note: '', depth };
      rows.push(row);
      byKey.set(key, row);
      stack[depth] = key;
      stack.length = depth + 1;                      // 截断更深层，防止旧兄弟被误认成父
    });
    return { rows, skipped };
  },

  /** 便签 → 导图专用解析：前置裸行作根节点、列表按缩进连树（同级兄弟不连线）。 */
  parseNote(text) {
    if (typeof text !== 'string' || !text.trim()) return { rows: [], skipped: 0, title: '' };
    const lines = text.split(/\r?\n/);
    // 前置裸行（第一个列表项之前的非空非空备注行）作为标题/根
    let firstList = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (listBody(lines[i]) !== null) { firstList = i; break; }
    }
    const headLines = firstList > 0
      ? lines.slice(0, firstList).map((s) => s.trim()).filter(Boolean) : [];
    const title = headLines.join(' ');
    const bodyLines = firstList >= 0 ? lines.slice(firstList) : lines;

    // 标题作根：把它作为 depth0 节点插在最前；其余行整体降一层挂到它下面
    const normalized = title
      ? ['- ' + title, ...bodyLines.map((ln) => (/^\s*$/.test(ln) ? ln : '  ' + ln))].join('\n')
      : bodyLines.join('\n');
    const parsed = this.parse(normalized);
    return { rows: parsed.rows, skipped: parsed.skipped, title };
  },
};

// 双保险：与其它模块同一套路，打包器未解析 import 时也能从 window 取到
if (typeof window !== 'undefined') window.MindmapImportOutline = MindmapImportOutline;
