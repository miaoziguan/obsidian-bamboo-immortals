/**
 * 博客阅读器里 <iframe> 的归一化决策（纯函数，便于单测）。
 *
 * 【两个真实问题，都是实测出来的】
 *
 * 1) 协议相对 URL：视频平台复制的 embed 常写成 `src="//player.xxx/v?bvid=..."`。
 *    Obsidian 桌面端页面运行在 `app://obsidian.md/` 下，`//host/path` 会被解析成
 *    `app://host/path` —— 域名不存在，必然加载失败，表现为黑框。
 *    故补成 `https://...`。
 *
 * 2) 写死的大尺寸被压窄后纵向拉伸：竖屏视频常见 `width="720" height="1280"`，
 *    正文列宽约 668px。实测：
 *      原始            → 724x1284（横向溢出，比例 0.564 正确）
 *      仅 max-width:100% → 632x1284（宽被压窄、高不变 → 比例 0.492，纵向变形）
 *      aspect-ratio 归一 → 632x1120（比例 0.564 保持）
 *    `max-width:100%` 这类规则很可能是宿主全局样式带的，所以此处把「属性宽高」
 *    转成 aspect-ratio + width:100% + height:auto，让高度随宽度等比缩放。
 */

interface IframePlan {
  /** 需要改写的 src（仅协议相对 URL 或已被解析成 app:// 时给出） */
  src?: string;
  /** 形如 "720 / 1280"，或视频源无宽高时的 "16 / 9" */
  aspectRatio?: string;
  /**
   * 需要把 sandbox 补齐到「Obsidian 原生外链」那一套权限。
   *
   * 成因（实测于 Obsidian 渲染层）：MarkdownRenderer 清洗 iframe 时会执行
   * `new URL(原始 src)` 判断是否为外部站点；`//player.bilibili.com/...` 没有 base，
   * `new URL()` 直接抛错 → 被当成「同源」→ sandbox 只留基础项，缺 allow-same-origin
   * 与 allow-popups。改 src 后站点脚本一读 cookie 就抛
   * `SecurityError: The document is sandboxed and lacks the 'allow-same-origin' flag`，
   * 播放器黑屏；播放器里「去 B 站看」这类外链按钮也会被 allow-popups 缺失挡住。
   * 故补齐到与 Obsidian 对外链 http(s) 的原生行为一致。
   */
  sandboxSameOrigin?: boolean;
}

/**
 * Obsidian 给「外链 http(s) iframe」的沙箱权限集（取自渲染层 vle 常量）。
 * 顺序也照抄，便于与宿主行为逐项对比。
 *
 * ⚠️ 关键事实：清洗器只在**作者写了 sandbox 属性**时才按 vle 过滤保留，
 * 否则会先塞一个不含 allow-popups 的默认串再过滤 —— 于是外链 iframe 永远拿不到
 * allow-popups。要让它生效，必须在渲染前就把 sandbox 写进 HTML（见 markdownPreprocess）。
 */
const EXTERNAL_IFRAME_SANDBOX = [
  'allow-forms',
  'allow-modals',
  'allow-popups',
  'allow-presentation',
  'allow-same-origin',
  'allow-scripts',
];

/** 该 sandbox 属性值的字符串形式（写回 HTML 用） */
export const EXTERNAL_SANDBOX_ATTR = EXTERNAL_IFRAME_SANDBOX.join(' ');

/** 识别视频平台播放器地址（分享代码常不带宽高，需要给默认比例） */
const VIDEO_SRC_HINT =
  /(player\.|bilibili|youtube|youtu\.be|vimeo|youku|ixigua|douyin|qq\.com\/x\/page)/i;

/** 是否为协议相对 URL（`//host/path`） */
function isProtocolRelative(src: string | null | undefined): src is string {
  return typeof src === 'string' && src.startsWith('//');
}


/**
 * 已被解析成 `app://host/path` 的 src 兜底还原为 https。
 *
 * 成因：`//player.xxx/...` 写进阅读视图后，只要有任何一环（宿主渲染层、DOM 属性反射、
 * 或我们在 1.5s 观察窗之后才拿到元素）先把它按页面基址 `app://obsidian.md/` 解析过，
 * 属性里留下的就是 `app://player.xxx/...`。此时 `startsWith('//')` 不再匹配，
 * 归一化等于没做，表现为视频区黑框。
 *
 * 只认「host 像真实域名」且命中视频源特征，避免误改
 * `app://obsidian.md/...`（vault 资源）与 `app://<uuid>/...`。
 */
function fixAppScheme(src: string | null | undefined): string | undefined {
  if (!src) return undefined;
  const m = /^app:\/\/([^/?#]+)(.*)$/i.exec(src.trim());
  if (!m) return undefined;
  const host = m[1];
  // 必须像域名（含点）且不是 Obsidian 自身；再要求命中视频源特征
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) || /^obsidian\.md$/i.test(host)) return undefined;
  if (!VIDEO_SRC_HINT.test(host)) return undefined;
  return 'https://' + host + m[2];
}

/**
 * 视频平台外链播放器默认不自动播放：在 URL 上补 `autoplay=0`。
 *
 * 【为什么需要】B 站 `player.html` 的 `SEARCH_PARAM.autoplay` 默认是 `true`
 * （实测：不加参数时 video.paused === false，页面一进就出声），阅读文章时非常打扰。
 * 该参数是播放器官方支持的 URL 参数，值为 `0` 时按 `!!+0 === false` 解析，可靠。
 *
 * 【作用范围】只处理 B 站播放器地址；note 作者显式写了 `autoplay` 参数时一律原样尊重，
 * 不做覆盖 —— 显式表达优先于我们的默认值。
 */
export function withAutoplayOff(src: string): string {
  const url = String(src ?? '').trim();
  if (!/^https?:\/\/player\.bilibili\.com\//i.test(url)) return src;

  const hashAt = url.indexOf('#');
  const base = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const hash = hashAt >= 0 ? url.slice(hashAt) : '';
  const qAt = base.indexOf('?');
  const query = qAt >= 0 ? base.slice(qAt + 1) : '';
  if (/(^|&)autoplay=/i.test(query)) return src;   // 作者显式指定 → 尊重

  // 已有 ? 但没参数（`...?`）时直接接上，避免出现 `?&`
  const sep = qAt < 0 ? '?' : (base.endsWith('?') || base.endsWith('&') ? '' : '&');
  return base + sep + 'autoplay=0' + hash;
}

/** 是否为外部 http(s) 地址（判断嵌入是否属于「第三方站点」） */
function isExternalHttpUrl(src: string | null | undefined): boolean {
  const url = String(src ?? '').trim();
  return /^https?:\/\/[^/?#]+/i.test(url);
}

/** 从 width/height 属性推导 aspect-ratio；属性缺失或含单位（如 "100%"）时不推导 */
export function planIframe(
  src: string | null | undefined,
  width: string | null | undefined,
  height: string | null | undefined,
): IframePlan {
  const plan: IframePlan = {};
  let base: string | undefined;
  if (isProtocolRelative(src)) {
    base = 'https:' + src;
    // 协议相对 URL 会被 Obsidian 的 new URL() 误判成同源而剥掉 allow-same-origin，
    // 必须补沙箱；这条路径的成因见文件头。
    plan.sandboxSameOrigin = true;
  } else {
    base = fixAppScheme(src) ?? (typeof src === 'string' ? src : undefined);
    // 外部 http(s) 站点同样补齐：实测阅读视图里 YouTube 嵌入拿到的沙箱缺 allow-popups，
    // 播放器里「登录」「在 YouTube 观看」一律被 Chromium 拦下
    // （Blocked opening ... 'allow-popups' permission is not set）。
    // 补齐是幂等的：权限已齐时 planSandbox 返回 undefined，不会改动。
    // 同源（app://）与 data:/about: 等不碰 —— 它们不该获得外链权限。
    if (isExternalHttpUrl(base)) plan.sandboxSameOrigin = true;
  }
  if (base != null) {
    const quiet = withAutoplayOff(base);
    if (quiet !== src) plan.src = quiet;
  }

  const w = Number(width);
  const h = Number(height);
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
    plan.aspectRatio = `${w} / ${h}`;
    return plan;
  }

  // 无宽高属性：视频平台的「分享代码」常常干脆不带宽高（例：B 站新版 iframe 只有 src），
  // 浏览器会退化成 300x150 —— 视频播放器在这个尺寸下几乎不可用。
  // 仅对识别为视频源的地址补 16:9，普通网页 iframe 不擅自改比例。
  if (VIDEO_SRC_HINT.test(src || '')) plan.aspectRatio = '16 / 9';
  return plan;
}

/**
 * 把 sandbox 补齐到 EXTERNAL_IFRAME_SANDBOX（Obsidian 对外链 iframe 的原生权限集）；
 * 没有可补的项时返回 undefined（调用方据此跳过 setAttribute）。
 *
 * `required` 由 planIframe 给出：只在「原本是 `//host/...`、被 Obsidian 误判成同源」时为真。
 * 无 sandbox 属性表示不受限，保持不动（不能凭空加限制）；已有项一律保留，只补缺的。
 */
export function planSandbox(
  sandbox: string | null | undefined,
  required: boolean | undefined,
): string | undefined {
  if (!required) return undefined;
  const tokens = String(sandbox ?? '').split(/\s+/).filter(Boolean);
  if (!tokens.length) return undefined;
  const missing = EXTERNAL_IFRAME_SANDBOX.filter((t) => !tokens.includes(t));
  if (!missing.length) return undefined;
  return tokens.concat(missing).join(' ');
}
