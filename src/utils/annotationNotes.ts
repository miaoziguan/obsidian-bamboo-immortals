/**
 * 伴生笔记「批注」区的纯文本读写原语。
 *
 * 批注以纯 Markdown 存在伴生笔记里（无隐藏元数据、用户完全拥有），形态：
 *
 *   ## 批注
 *
 *   **批注1**
 *
 *   > 被批注的原文（多段逐行加 >）
 *
 *   想法（可留空，即「只标记不写字」）
 *
 * 这里只做字符串处理（不碰 DOM / 文件），便于单测与在任意渲染前复用。
 */

/**
 * 批注区标题（无数字，区别于条目「**批注1**」）。
 * 新写入用「## 批注笔记」（与下方正文/章节名区分更明确）；
 * 兼容历史「## 批注」「# 批注」——已存在的伴生笔记不因改名而读不出。
 * 注意：必须精确匹配两种字面量，不能写成「批注(笔记)?」的可选后缀，
 * 否则会误吞条目行「## 批注1」（历史标题形式的条目）。
 */
const ANNO_HEADING = /^(#{1,6})\s+批注笔记\s*$|^(#{1,6})\s+批注\s*$/;
/** 区标题写回时统一用的字面量（新格式） */
const ANNO_HEADING_TEXT = '批注笔记';
/** 取匹配到的标题级别（两个分支之一命中） */
const headingMatchLevel = (m: RegExpMatchArray): number => (m[1] || m[2] || '').length;
/** 行首标题级别（0=非标题） */
const headingLevel = (line: string): number => {
  const m = line.match(/^(#{1,6})\s+/);
  return m ? m[1].length : 0;
};
/**
 * 单条批注标记。新格式用无序号的 `**批注**`（加粗纯文本，不进大纲）——
 * 批注的身份是它引用的原文，序号只是位置标签，删一条后必然断号，没有意义。
 *
 * 兼容历史：带序号的 `**批注N**` / `# 批注N` / `### 批注 · 时间` 仍能识别，
 * 这样已有的伴生笔记照常读写；只是不再生成带号条目。
 */
const ANNO_ITEM_TEXT = '批注';
const ANNO_ITEM = /^\*\*批注\s*\d*\*\*$|^#{1,6}\s+批注\s*\d*\s*$|^#{1,6}\s+批注\s*·/;
/** 是否为批注区结束：遇到级别不深于区标题的标题（且不是批注条目）即结束 */
const isSectionEnd = (line: string, sectionLevel: number): boolean => {
  const lv = headingLevel(line);
  if (!lv || lv > sectionLevel) return false;
  return !ANNO_ITEM.test(line);
};

/** 一条批注：引用原文 + 用户的想法（可空，即「只标记」） */
export interface AnnotationEntry {
  quote: string;
  comment: string;
}

/**
 * 解析伴生笔记「# 批注」区，返回每条批注的引用与想法（按出现顺序）。
 * 单一事实源：parseAnnotationQuotes 基于它派生。
 */
export function parseAnnotationEntries(content: string): AnnotationEntry[] {
  if (!content) return [];
  const lines = content.split(/\r?\n/);

  let start = -1;
  let sectionLevel = 2;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(ANNO_HEADING);
    if (m) { start = i; sectionLevel = headingMatchLevel(m); break; }
  }
  if (start < 0) return [];

  const out: AnnotationEntry[] = [];
  let cur: string[] = [];
  let comment: string[] = [];
  /* quoteStarted：是否已开始引用块；quoteClosed：引用块是否已结束（遇到第一条非引用正文）。
     引用块是开头的【连续】 > 行段——想法里若自己引用别人的话（「我的想法\n> 某人说」），
     那个 > 属于 comment，不能算进 quote。必须与 updateAnnotation 的边界认定一致，
     否则正文高亮/点击定位会指向被污染的引用。 */
  let quoteStarted = false;
  let quoteClosed = false;
  const flush = (): void => {
    const quote = cur.join('\n').trim();
    if (quote) out.push({ quote, comment: comment.join('\n').trim() });
    cur = []; comment = []; quoteStarted = false; quoteClosed = false;
  };

  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (isSectionEnd(line, sectionLevel)) break;
    if (ANNO_ITEM.test(line)) { flush(); continue; }
    const m = line.match(/^>\s?(.*)$/);
    if (m && !quoteClosed) { cur.push(m[1]); quoteStarted = true; continue; }
    if (line.trim()) {
      /* 第一条非空正文出现后引用块结束；之后的 > 一律归入想法 */
      if (quoteStarted) quoteClosed = true;
      comment.push(line);
      continue;
    }
    /* 空行：引用块内的空行不算结束（想法与引用间本就隔一个空行），
       但要防止把空行后的第二组引用误吞——由后续非空行的 quoteClosed 处理。 */
  }
  flush();
  return out;
}

/** 从伴生笔记中取出所有批注引用的原文（按出现顺序）。 */
export function parseAnnotationQuotes(content: string): string[] {
  return parseAnnotationEntries(content).map((e) => e.quote);
}

export interface AnnotationInsertResult {
  /** 写入后的完整文件内容 */
  content: string;
  /** 是否新建了「# 批注」节 */
  createdSection: boolean;
}

/**
 * 把一条批注并入伴生笔记内容。
 *
 * - 无「# 批注」节 → 追加到文末新建
 * - 已有该节 → 插在该节末尾（遇到同级或更高级标题则插在它之前，不破坏后续章节）
 *
 * 纯函数：不读写文件、不取时间（时间由 stamp 传入，便于测试）。
 */
export function insertAnnotation(
  content: string,
  quote: string,
  comment: string,
): AnnotationInsertResult {
  const quoteLines = quote
    .split(/\r?\n/)
    .map((l) => '> ' + l)
    .join('\n');
  /* 标题紧邻引用（无空行，Markdown 仍正确分块）；引用与想法之间必须留空行，
     否则 CommonMark lazy continuation 会把想法吞进引用块。 */
  /* 条目用无序号的加粗「**批注**」（不进大纲、不产生断号），区标题用二级与文章章节同级 */
  const block = `**${ANNO_ITEM_TEXT}**\n${quoteLines}${comment ? '\n\n' + comment : ''}`;

  const lines = content.split(/\r?\n/);
  let headLine = -1;
  let sectionLevel = 2;
  let endLine = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(ANNO_HEADING);
    if (headLine < 0 && m) { headLine = i; sectionLevel = headingMatchLevel(m); continue; }
    if (headLine >= 0 && i > headLine && isSectionEnd(lines[i], sectionLevel)) { endLine = i; break; }
  }

  if (headLine < 0) {
    const base = content.replace(/\s+$/, '');
    return {
      content: (base ? base + '\n\n' : '') + '## ' + ANNO_HEADING_TEXT + '\n\n' + block,
      createdSection: true,
    };
  }

  const head = lines.slice(0, endLine).join('\n').replace(/\s+$/, '');
  const tail = lines.slice(endLine).join('\n').replace(/^\s+/, '');
  /* 旧结构修正：区标题统一「## 批注笔记」（迁移历史「## 批注」）；标题形式的条目转回加粗 **批注N** */
  const fixedHead = head
    .replace(/^#{1,6}\s+(?:批注笔记|批注)\s*$/gm, '## ' + ANNO_HEADING_TEXT)
    .replace(/^#{1,6}\s+批注\s*(\d+)\s*$/gm, (_all, n: string) => `**批注${n}**`);
  return {
    content: fixedHead + '\n\n' + block + (tail ? '\n\n' + tail : ''),
    createdSection: false,
  };
}

/**
 * 定位「批注笔记」区里第 index 条（按出现顺序，1 起）批注的行区间 [startLine, endLine)。
 * 区间含条目标题行（**批注** 或历史带号形式）、引用块、以及紧跟的想法段落，
 * 不含条目之间的空行（避免删除后留下成片空白）。
 *
 * 用【出现顺序】而非文件里的序号定位：新格式无序号，历史带号笔记也常断号
 * （删过一条后剩 2/3/4），序号根本不可靠。出现顺序是唯一稳定的身份。
 * 找不到返回 null。
 */
function locateAnnotationBlock(
  lines: string[],
  index: number,
): { startLine: number; endLine: number } | null {
  let headLine = -1;
  let sectionLevel = 2;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(ANNO_HEADING);
    if (m) { headLine = i; sectionLevel = headingMatchLevel(m); break; }
  }
  if (headLine < 0) return null;

  let curIdx = 0;
  let startLine = -1;
  for (let i = headLine + 1; i < lines.length; i++) {
    const line = lines[i];
    if (isSectionEnd(line, sectionLevel)) break;
    if (!ANNO_ITEM.test(line)) continue;
    curIdx++;   // 按出现顺序计数，忽略历史条目的序号值
    if (curIdx === index) {
      startLine = i;
      /* 结束位置：下一个条目标题行、区块结束、或文件末尾；回溯剔除尾部空行 */
      let end = i + 1;
      for (let j = i + 1; j < lines.length; j++) {
        if (isSectionEnd(lines[j], sectionLevel) || ANNO_ITEM.test(lines[j])) { end = j; break; }
        end = j + 1;
      }
      let e = end;
      while (e > startLine + 1 && !lines[e - 1].trim()) e--;
      return { startLine, endLine: e };
    }
    if (curIdx > index) return null;
  }
  return null;
}

/** 改批注结果的通用形态：ok=false 表示没找到该条目（内容原样返回） */
export interface AnnotationEditResult {
  content: string;
  ok: boolean;
}

/**
 * 修改第 index 条（1 起）批注的「想法」，引用原文保持不变。
 * comment 传空串表示清空想法（该条退化为「只标记」）。
 *
 * 只重写该条的目标区间，其余行原样保留——不重建整节，
 * 避免顺带改写用户手写的其他内容。
 */
export function updateAnnotation(
  content: string,
  index: number,
  comment: string,
): AnnotationEditResult {
  const lines = content.split(/\r?\n/);
  const loc = locateAnnotationBlock(lines, index);
  if (!loc) return { content, ok: false };

  /* 保留条目标题 + 引用块，替换想法段落。
     引用块是【连续】的 `>` 行段：从第一条引用开始一路吞到不再以 `>` 开头为止。
     不能用「最后一次出现 > 的行」——用户的想法里若自己引用了别人的话（如
     「我的想法\n> 某人的一段话」），那样会把想法也划进保留区，导致改名失效。 */
  const block = lines.slice(loc.startLine, loc.endLine);
  let quoteEnd = 0;                 // 保留到第几行（含），默认只保留条目标题
  for (let i = 1; i < block.length; i++) {
    if (/^>\s?/.test(block[i])) quoteEnd = i;
    else break;
  }
  const body = block.slice(0, quoteEnd + 1);
  const trimmed = comment.replace(/\s+$/, '');
  const next = trimmed ? body.concat(['', ...trimmed.split(/\r?\n/)]) : body;

  const out = lines.slice(0, loc.startLine).concat(next, lines.slice(loc.endLine));
  return { content: out.join('\n'), ok: true };
}

/**
 * 删除第 index 条（1 起）批注（含引用与想法）。
 * 只删该条区间；其余条目与章节原样保留。
 */
export function removeAnnotation(content: string, index: number): AnnotationEditResult {
  const lines = content.split(/\r?\n/);
  const loc = locateAnnotationBlock(lines, index);
  if (!loc) return { content, ok: false };

  const out = lines.slice(0, loc.startLine).concat(lines.slice(loc.endLine));
  /* 只在【删除接缝处】收拾多余空行：删除点前后若都是空行，留一个即可。
     不能全局压缩——用户笔记其他地方本就有意的连续空行（段落分隔）不该被动。 */
  const compact = out.slice();
  const seam = loc.startLine;
  const isBlank = (l: string): boolean => !l.trim();
  if (seam > 0 && seam < compact.length && isBlank(compact[seam - 1]) && isBlank(compact[seam])) {
    compact.splice(seam, 1);
  }
  /* 若删完该节已没有任何条目，把区标题一并去掉，避免留下空标题 */
  const hasAny = compact.some((l) => ANNO_ITEM.test(l));
  if (!hasAny) {
    const headIdx = compact.findIndex((l) => ANNO_HEADING.test(l));
    if (headIdx >= 0) {
      const m = compact[headIdx].match(ANNO_HEADING);
      const lv = m ? headingMatchLevel(m) : 2;
      let end = headIdx + 1;
      for (let j = headIdx + 1; j < compact.length; j++) {
        if (isSectionEnd(compact[j], lv)) break;
        end = j + 1;
      }
      compact.splice(headIdx, end - headIdx);
      /* 只清掉被删空节留下的尾部空行与紧随其后的分隔空行 */
      while (headIdx < compact.length && isBlank(compact[headIdx])) compact.splice(headIdx, 1);
      while (compact.length && isBlank(compact[compact.length - 1])) compact.pop();
    }
  }
  return { content: compact.join('\n'), ok: true };
}

/** 找出 haystack 中 needle 的全部起始位置（非重叠）。needle 为空返回空数组。 */
export function findAllOccurrences(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const hits: number[] = [];
  let from = 0;
  for (;;) {
    const i = haystack.indexOf(needle, from);
    if (i < 0) break;
    hits.push(i);
    from = i + needle.length;
  }
  return hits;
}

/**
 * 计算伴生笔记路径。
 *
 * - root 为空：沿用旧结构 `<原文目录>/炼化/<原文名>.炼化.md`
 * - root 非空：`<root>/<原文在资料根目录下的相对目录>/<原文名>.炼化.md`
 *
 * 关于 layer：原文路径形如 `<rootFolder>/散文/秋水.md`。若把整段原文目录都拼进
 * 伴生笔记路径，会得到 `<root>/<rootFolder>/散文/...`——多套一层资料根目录，
 * 既冗长又重复（rootFolder 是资料箱配置项，不是语义分类）。
 * 故 root 非空时剥掉 rootFolder 这一层，只保留其下的相对目录。
 * 防重名需保留相对目录结构（A/散文/秋水 与 B/散文/秋水 仍分属不同目录）。
 *
 * @param sourcePath 原文在 vault 中的完整路径（含 .md）
 * @param root       用户设置的伴生笔记根目录（Vault 相对，已归一化）；空串表示沿用旧结构
 * @param rootFolder 资料箱根目录（Vault 相对）；用来剥掉多余的一层。省略则不剥（兼容旧行为）
 */
export function refineNotePath(sourcePath: string, root: string, rootFolder?: string): string {
  const norm = sourcePath.replace(/\\/g, '/').replace(/^\/+/, '');
  const slash = norm.lastIndexOf('/');
  const dir = slash >= 0 ? norm.slice(0, slash) : '';
  const base = norm.slice(slash + 1).replace(/\.md$/i, '');
  const name = base + '.炼化.md';
  if (!root) return (dir ? dir + '/' : '') + '炼化/' + name;
  const cleanRoot = root.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  /* 剥掉资料根目录这一层：仅当原文确实位于该目录下时才剥，
     防止用户把 rootFolder 填成上级/无关目录时误切掉有意义的路径段。 */
  let rel = dir;
  const rf = (rootFolder || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (rf && (dir === rf || dir.startsWith(rf + '/'))) rel = dir.slice(rf.length).replace(/^\/+/, '');
  return (cleanRoot + (rel ? '/' + rel : '')) + '/' + name;
}

/**
 * 毕业转换：把伴生笔记从「工作流形态」转成可独立阅读的普通笔记。
 *
 * 只做两件事：
 * ① 区标题「## 批注笔记」→「## 批注」（普通章节名，不再暗示附属关系）
 * ② 删掉条目分隔标记行 `**批注**` / 历史 `**批注N**`，让每条变成
 *    「引用块 + 想法」的连贯段落；引用与想法本身一字不动。
 *
 * 其余内容（用户自己写的炼化正文、标签、frontmatter）完全保留。
 * 纯函数：不读写文件。
 */
export function graduateNoteText(content: string): string {
  if (!content) return content;
  /* 条目分隔标记有三种历史形态，全部视为工作流标记删除：
     ①加粗 `**批注**` / `**批注N**`；②标题式 `# 批注N` / `## 批注N`；
     ③带时间戳的标题式 `### 批注 · 12-10 10:00`。
     注意 ① 用 `\d*` 兼容无号；②③ 必须带序号或「·」，否则会误删用户手写的「## 批注」区标题。 */
  return content
    .split(/\r?\n/)
    .filter((l) => !/^\*\*批注\s*\d*\*\*\s*$/.test(l))
    .filter((l) => !/^#{1,6}\s+批注\s*\d+\s*$/.test(l))
    .filter((l) => !/^#{1,6}\s+批注\s*·/.test(l))
    .join('\n')
    .replace(/^#{1,6}\s+批注笔记\s*$/gm, '## 批注');
}
