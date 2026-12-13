/**
 * 博客阅读器的 Markdown 预处理：只在「可见正文」的中英交界插入窄空格（\u2009）。
 *
 * 【为什么必须保护语法片段】
 * 窄空格插入是纯文本替换，它不认识 Markdown 语法。早先只保护了代码块与行内代码，
 * 于是这些也被插了空格，直接改变语义：
 *   ![[AI笔记]]        → ![[AI 笔记]]        文件名变了 → 嵌入找不到文件，显示空白
 *   ![[2024总结]]      → ![[2024 总结]]      同上
 *   ![[AI笔记#第二节]]  → ![[AI 笔记 # 第二节]] 文件名 + 锚点双破坏
 *   <iframe src="...中文...">  → src 被改写 → 资源加载失败
 * 故 wikilink / markdown 链接 / 裸 HTML 标签都与代码块同等对待：整体占位，最后还原。
 *
 * 【保护顺序】代码块 → 行内代码 → wikilink → 链接 → iframe 规范化（src + sandbox）→ HTML 标签。
 * 代码块必须最先，否则块内的 `<` `>` `[[` 会被后续规则误吞。
 */

import { withAutoplayOff, EXTERNAL_SANDBOX_ATTR } from './iframeNormalize';

const NARROW = String.fromCharCode(0x2009);

const ATTR_SRC = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const ATTR_SANDBOX = /\bsandbox\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/** 只有第三方 http(s) 站点才值得获得外链权限；同源/协议内嵌一律不动 */
const isExternalHttpUrl = (url: string): boolean => /^https?:\/\/[^/?#]+/i.test(url);

/**
 * 给外链 iframe 补 sandbox（**必须在渲染前**写进 HTML）。
 *
 * 【为什么不能在渲染后 setAttribute】
 * sandbox 属性的改动只对**下一次导航**生效。渲染后补，当前文档仍跑在旧权限里，
 * 于是 YouTube 播放器里点「登录 / 在 YouTube 观看」依旧被拦：
 * `Blocked opening 'https://accounts.google.com/...' ... 'allow-popups' permission is not set`。
 *
 * 【为什么作者不写就得我们写】
 * 清洗器的逻辑是：没有 sandbox 属性时先塞一个默认串
 * `allow-forms allow-presentation allow-same-origin allow-scripts allow-modals`，
 * 再用外链权限集过滤。该默认串**不含 allow-popups**，过滤后依然没有 —— 所以外链
 * iframe 天然拿不到弹窗权限。只有作者（或我们）显式写了 sandbox，清洗器才会按
 * 外链权限集保留 allow-popups。
 *
 * 【安全边界】作者显式写了 sandbox 时，只有「已经放开脚本（含 allow-scripts）但漏了
 * allow-popups」的对象才补一项；作者写了空 sandbox（彻底锁死）之类的情况一律尊重原样，
 * 不替他把锁打开。
 */
function ensureExternalSandbox(tag: string): string {
  const m = ATTR_SANDBOX.exec(tag);
  if (!m) {
    // 无 sandbox：按 Obsidian 对外链的原生权限集写入（含 allow-popups）
    return tag.replace(/\s*(\/?)>$/, ' sandbox="' + EXTERNAL_SANDBOX_ATTR + '"$1>');
  }
  const value = m[1] ?? m[2] ?? m[3] ?? '';
  const tokens = value.split(/\s+/).filter(Boolean);
  if (tokens.includes('allow-popups')) return tag;      // 已有，无需改动
  if (!tokens.includes('allow-scripts')) return tag;    // 作者刻意收紧，尊重
  const next = 'sandbox="' + tokens.concat('allow-popups').join(' ') + '"';
  return tag.slice(0, m.index) + next + tag.slice(m.index + m[0].length);
}

/**
 * 逐条处理 iframe 标签：
 *   1. 协议相对 `//host/path` → `https://host/path`
 *   2. B 站播放器补 `autoplay=0`（默认不自动播放）
 *   3. 外链站点补 sandbox（含 allow-popups，见上）
 *
 * 用「整标签」处理而不是分别改属性：src 与 sandbox 必须落在同一个标签里，
 * 且都在清洗器看到之前完成。
 */
function fixIframes(md: string): string {
  return md.replace(/<iframe\b[^>]*>/gi, (tag) => {
    const m = ATTR_SRC.exec(tag);
    let next = tag;

    if (m) {
      const raw = m[1] ?? m[2] ?? m[3] ?? '';
      if (raw) {
        const absolute = raw.startsWith('//') ? 'https:' + raw : raw;
        const finalUrl = withAutoplayOff(absolute);
        if (finalUrl !== raw) {
          const quoted = m[1] != null ? '"' + finalUrl + '"'
            : m[2] != null ? "'" + finalUrl + "'"
              : finalUrl;
          next = next.slice(0, m.index) + 'src=' + quoted + next.slice(m.index + m[0].length);
        }
        if (!isExternalHttpUrl(absolute)) return next;   // 同源/相对路径不补沙箱
      }
    }
    return ensureExternalSandbox(next);
  });
}

export function preprocessMarkdown(md: string): string {
  const keep: string[] = [];
  const stash = (m: string): string => {
    keep.push(m);
    return '\x00K' + (keep.length - 1) + '\x00';
  };

  let processed = md
    .replace(/```[\s\S]*?```/g, stash)          // 围栏代码块（内部可能含 < > [ ] #）
    .replace(/`[^`]*`/g, stash)                 // 行内代码
    .replace(/!?\[\[[^\]]*\]\]/g, stash)        // wikilink / 嵌入 ![[文件#标题]]
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, stash);  // markdown 链接 / 图片（URL 内可能有中文）

  processed = fixIframes(processed);   // 必须在 HTML 标签被占位前改

  processed = processed.replace(/<[^>]+>/g, stash);   // 裸 HTML 标签（iframe / video 的 src 与属性）

  const cjk = '[一-鿿]';
  const latin = '[a-zA-Z0-9@&%$#]';
  processed = processed
    .replace(new RegExp('(' + cjk + ')(' + latin + ')', 'g'), '$1' + NARROW + '$2')
    .replace(new RegExp('(' + latin + ')(' + cjk + ')', 'g'), '$1' + NARROW + '$2');

  // eslint-disable-next-line no-control-regex -- \x00 为有意占位符分隔符
  return processed.replace(/\x00K(\d+)\x00/g, (_, i) => keep[+i] || '');
}
