/**
 * ViewportCuller — 视口剔除 + 几何缓存 + 卡片挂载/卸载/资源释放 的单一职责模块。
 *
 * 从 TypewriterFeature 巨型单例（B1 解耦）中抽出的「视口与几何」子系统：
 *   · 连线端点几何（getGeom）、几何缓存失效/合帧重测（invalidateGeo* / flushGeo / measureCard / syncLayoutGeo）
 *   · 空间索引（seedSpatial / noteIndex / pinnedIds）
 *   · 卡片生命周期（mountCard / unmountCard / disposeCard / ensureCardVisible）
 *   · 视口剔除（updateCulling / scheduleCull）与超上限归档（enforceCap）
 *
 * 【解耦 B5 / 复盘 4.2 模块真解耦】本模块不再穿透 `this` 读写宿主状态：
 *   · 每个方法首参为 `ctx = { state, ctrl }`；
 *   · `state` 是 NotesState 单主实例（notes/geo/spatial/mountedCards/links/selected/canvasOffset/mode），
 *     模块对共享**数据**的全部读写都走 `state.*`（不穿透宿主）；
 *   · `ctrl` 是宿主（TypewriterFeature）显式传入的依赖：模块对宿主**行为/字段**的访问，回调走 `ctrl._xxx`
 *     （如 _scheduleRenderLinks / _createCardEl / _applyLod / _noteIndex…），宿主字段走 `ctrl._xxx`
 *     （如 _canvas / _restored / _zTop / _linkLayer …）；
 *   · 模块内部互相调用（measureCard→setGeom、updateCulling→mountCard…）一律 `this.method(ctx, …)`，
 *     跨子系统调用（mountCard→_createCardEl、updateCulling→_refreshWriteOrder）经 `ctrl._delegate` 回到宿主委托层。
 * 这样模块不再依赖 `this` 隐式等于宿主，数据真源在 NotesState、行为真源在宿主，二者皆显式注入。
 */
import { GeoCache } from './GeoCache.js';
import { SpatialIndex } from './SpatialIndex.js';
import { ModePolicy } from '../handlers/features/modePolicy.js';
import { CULL_PRESCREEN_MIN, CULL_SEED_W, CULL_SEED_H } from '../handlers/features/twConfig.js';
import { fitCardText } from '../utils/cardTextFit.js';
import { paintCode } from '../utils/codeHighlight.js';
// 日期键唯一实现：本地日历日，避免 toISOString 在东八区凌晨串位
import { dateKeyOf } from '../utils/dateUtils.js';

// ── 卡正文渲染（task → 可勾选清单；其余 → 纯文本）──────────────────────────────
// 放在本模块而非独立 util：卡片正文的唯一渲染入口就是 mountCard，同源好维护；
// 也因为测试 harness（testUtils.loadModule）会剥离 import，跨模块引用在测试里解析不到。
//
// 单一真源约定（与 WritingDoc.detectLevel 配套）：detectLevel 对 task 块**保留完整 markdown**
// （含 `- [ ]` / `- [x]` marker），故 note.text 即原始行；这里按行解析成勾选框，
// toggle 时回写 marker（CardInteractions.onTaskToggle），导出时原样透传（buildCardsMarkdown）。
export const TASK_LINE_RE = /^([-*])\s+\[([ xX])\]\s+(.*)$/;

// ── 「目标规划卡」可编辑结构化卡（第一期：全字段表单 + 新建写入）────────────
// 与第一期凭据卡同一范式：note.text = 标记头 + JSON，零改 WritingDoc 结构。
// 凭据卡只读，规划卡可编辑：卡内表单控件改动 → 就地更新 JSON → 回写 note.text。
const GOAL_PLAN_MARK = '⟦BAMBOO_GOAL_PLAN⟧';
function parseGoalPlan(text) {
    if (typeof text !== 'string' || text.indexOf(GOAL_PLAN_MARK) !== 0) return null;
    try { return JSON.parse(text.slice(GOAL_PLAN_MARK.length)); } catch { return null; }
}
function encodeGoalPlan(plan) { return GOAL_PLAN_MARK + JSON.stringify(plan); }
// 目标规划卡输入上限（与 typewriterFeature.js 的 AI 细化守卫保持一致）
const GOAL_PLAN_TITLE_MAX = 120;
const GOAL_PLAN_HINT_MAX = 2000;
const GOAL_PLAN_CATEGORY_MAX = 40;

function defaultGoalPlanItem() {
    // 只留产品目标板块 UI 里用户能编辑的字段；currentValue 由宿主补 0，其余产品没有的字段不进规划卡
    return { name: '', targetValue: '100', dailyMin: '', startDate: '', endDate: '', origin: 'manual' };
}
function defaultGoalPlan() {
    return {
        v: 1, title: '', category: '', startDate: dateKeyOf(new Date()) || '', endDate: '',
        priority: 'medium', hint: '', items: [defaultGoalPlanItem()], synced: false,
    };
}

// ── 「竹林修仙凭据」专属小票卡 ──────────────────────────────────────────────
// 打印今日完成功能生成的卡：note.text = 标记头 + JSON，结构化数据不进模型新字段，
// 因此持久化 / 撤销 / 视口剔除 / 导出全部沿用现有链路，零改 WritingDoc 结构。
const RECEIPT_MARK = '⟦BAMBOO_RECEIPT⟧';
function parseReceipt(text) {
    if (typeof text !== 'string' || text.indexOf(RECEIPT_MARK) !== 0) return null;
    try { return JSON.parse(text.slice(RECEIPT_MARK.length)); } catch { return null; }
}

// EAN-13 条码：43 位 n/w 舞蹈模式的标准实现（L/G/R + 校验位已随数据算好）。
// 这里按 data-ean 字符串生成等效的黑白条：用与原型一致的 L/G/R 位表 + 奇偶校验布局。
const EAN_L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
const EAN_G = ['0100111','0110011','0011011','0100001','0011101','0111001','0000101','0010001','0001001','0010111'];
const EAN_R = ['1110010','1100110','1101100','1000010','1011100','1001110','1010000','1000100','1001000','1110100'];
const EAN_PARITY = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];
function ean13Pattern(digits) {
    let bits = '101';
    const parity = EAN_PARITY[Number(digits.charAt(0))] || EAN_PARITY[0];
    for (let i = 0; i < 6; i++) {
        const d = Number(digits.charAt(i + 1));
        bits += parity.charAt(i) === 'L' ? EAN_L[d] : EAN_G[d];
    }
    bits += '01010';
    for (let j = 0; j < 6; j++) bits += EAN_R[Number(digits.charAt(j + 7))];
    return bits + '101';
}
function buildBarcodeSvg(ean) {
    const digits = /^\d{13}$/.test(ean) ? ean : '2026010100016';
    const core = ean13Pattern(digits);
    const quiet = '0000';                       // 两端各 4 模块，收紧空隙
    const bits = quiet + core + quiet;
    const mw = 2, H = 48;
    // 全 DOM API 构建，不用 innerHTML：既无属性注入面，也不触发 html-escape 闸门
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + (bits.length * mw) + ' ' + H);
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'EAN-13 条码 ' + digits);
    for (let i = 0; i < bits.length; i++) {
        if (bits.charAt(i) !== '1') continue;
        let j = i;
        while (j < bits.length && bits.charAt(j) === '1') j++;
        const rect = document.createElementNS(NS, 'rect');
        rect.setAttribute('x', String(i * mw));
        rect.setAttribute('y', '0');
        rect.setAttribute('width', String((j - i) * mw));
        rect.setAttribute('height', String(H));
        svg.appendChild(rect);
        i = j - 1;
    }
    const code = digits.charAt(0) + ' ' + digits.slice(1, 7) + ' ' + digits.slice(7, 13);
    return { svg, code };
}



// ── Markdown 行内格式（只做显示投影，绝不拼 innerHTML）────────────────────────
// note.text 是唯一真源，编辑态在 contenteditable 里改原始 markdown。这里把
// **粗体** / *斜体* / `代码` / ~~删除线~~ / ==高亮== / [文字](url) 解析成 DOM 节点
// （一律 createElement + textContent），既保留渲染效果，也不给用户笔记开注入面。
// 含格式的卡会打 data-tw-rich，编辑/拆卡路径据此改认模型，避免 innerText 把 markdown 写丢。
const INLINE_TOKENS = [
  { open: '`', close: '`', tag: 'code', raw: true },   // 代码内容原样，不再解析内层标记
  { open: '**', close: '**', tag: 'strong' },
  { open: '__', close: '__', tag: 'strong' },
  { open: '~~', close: '~~', tag: 'del' },
  { open: '==', close: '==', tag: 'mark' },
  { open: '%%', close: '%%', tag: 'span', cls: 'tw-md-comment', raw: true },
  { open: '*', close: '*', tag: 'em' },
  { open: '_', close: '_', tag: 'em' },
];
// 探测字符含 Obsidian A 类语法的前导符；无命中时整行仍走纯文本快路径
const INLINE_HINT_RE = /[`*_~=\[#%^]/;

/** 只放行安全 URL：无协议 = 相对路径；带协议的仅 http/https/mailto/tel。 */
function safeHref(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || /[\u0000-\u001f]/.test(s)) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return /^(https?:|mailto:|tel:)/i.test(s) ? s : '';
  return s;
}

// ── 图片投影（![alt](src) / ![[img.png|300]]）───────────────────────────────────
// 单一真源仍是 note.text：卡上只投影成 <img>，序列化时把原始语法原样吐回。
// 这也是「图片不污染 md」的关键 —— 绝不按投影重拼 `![alt](src)`（alt/title/尺寸都可能漂）。
const IMG_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
// 图片渲染走宿主 file:readImage 拿 data URL：画中卷跑在 data: iframe 里，
// 拼不出能加载的 app:// 资源地址，而 data URL 与该 iframe 同源，必然能显示。
const IMG_CACHE = new Map();     // 路径 → data URL（同一张图只过桥一次）
const IMG_PENDING = new Map();   // 路径 → Promise（并发挂多张卡时去重）
const IMG_MISSING = new Set();   // 读不到的路径：不再反复请求
const IMG_CACHE_MAX = 24;

/** 图片地址白名单：相对路径 / http(s) / data:image / app:；其余（javascript: 等）不投影。 */
function safeImgSrc(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || /[\u0000-\u001f]/.test(s)) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) {
    return /^(https?:|data:image\/|app:)/i.test(s) ? s : '';
  }
  return s;
}

/** 解析 i 处的图片语法；不是图片返回 null（end 为「语法之后」的下标）。 */
function parseImageAt(str, i) {
  // Obsidian 嵌入 ![[img.png]] / ![[img.png|300]]
  if (str.startsWith('![[', i)) {
    const end = str.indexOf(']]', i + 3);
    if (end < 0) return null;
    const inner = str.slice(i + 3, end);
    if (!inner || /[\n\[\]]/.test(inner)) return null;
    const pipe = inner.indexOf('|');
    const src = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim();
    const size = pipe >= 0 ? inner.slice(pipe + 1).trim() : '';
    // 只认图片扩展名：![[某篇笔记]] 是转写嵌入，交给原样文本，不能当图片吃掉
    if (!src || !IMG_EXT_RE.test(src)) return null;
    return {
      raw: str.slice(i, end + 2),
      alt: src.slice(src.lastIndexOf('/') + 1),
      src: safeImgSrc(src),
      width: /^\d+$/.test(size) ? Number(size) : 0,
      end: end + 2,
    };
  }
  // 标准 Markdown ![alt](src "title")
  if (str.charAt(i + 1) !== '[') return null;
  const mid = str.indexOf('](', i + 2);
  if (mid < 0) return null;
  const alt = str.slice(i + 2, mid);
  if (/[\n\[\]]/.test(alt)) return null;
  const end = str.indexOf(')', mid + 2);
  if (end < 0) return null;
  let inner = str.slice(mid + 2, end).trim();
  let title = '';
  const tm = /^(.*?)\s+["']([^"']*)["']$/.exec(inner);   // 可选 title：path "标题"
  if (tm) { inner = tm[1].trim(); title = tm[2]; }
  if (inner.startsWith('<') && inner.endsWith('>')) inner = inner.slice(1, -1);
  const src = safeImgSrc(inner);
  if (!src) return null;
  return { raw: str.slice(i, end + 1), alt, src, title, width: 0, end: end + 1 };
}

function imageStore() {
  if (typeof window === 'undefined') return null;
  const sm = window.storageManager;
  return (sm && typeof sm.readVaultImage === 'function') ? sm : null;
}

/** 懒加载图片内容：先给空 src，读到 data URL 再填；读不到只标破图，不动 md。 */
function loadCardImage(img, src) {
  if (/^(https?:|data:|app:)/i.test(src)) { img.src = src; return; }
  const store = imageStore();
  if (!store) return;                       // 单测 / 宿主未接线：只留 data-md-raw，序列化照旧
  if (IMG_MISSING.has(src)) { img.classList.add('tw-md-img-broken'); return; }
  const cached = IMG_CACHE.get(src);
  if (cached) { img.src = cached; return; }
  let pending = IMG_PENDING.get(src);
  if (!pending) {
    pending = store.readVaultImage(src).then((data) => data || '').catch(() => '');
    IMG_PENDING.set(src, pending);
  }
  pending.then((data) => {
    IMG_PENDING.delete(src);
    if (!data) { IMG_MISSING.add(src); img.classList.add('tw-md-img-broken'); return; }
    if (IMG_CACHE.size >= IMG_CACHE_MAX) {
      const oldest = IMG_CACHE.keys().next().value;
      IMG_CACHE.delete(oldest);
    }
    IMG_CACHE.set(src, data);
    img.src = data;
  });
}

/** 一张图片 → <img>；所有原始信息留在 data-md-raw，序列化原样还原。 */
function buildImageNode(info) {
  const img = document.createElement('img');
  img.className = 'tw-md-img';
  img.dataset.mdRaw = info.raw;
  img.setAttribute('alt', info.alt || '');
  if (info.width) img.style.setProperty('max-width', info.width + 'px', 'important');
  // 破图 / 未加载时也要占位，避免整行塌掉（尺寸真源由 CSS 按字号给）
  img.addEventListener('error', () => { img.classList.add('tw-md-img-broken'); });
  // 图片是异步解码的：加载完按真实高度重新适配字号（定框纸样才需要，自适应纸样自带 no-op）
  img.addEventListener('load', () => {
    const card = typeof img.closest === 'function' ? img.closest('.tw-card') : null;
    if (card) { try { fitCardText(card); } catch (_) { /* 布局未就绪时忽略 */ } }
  });
  loadCardImage(img, info.src);
  return img;
}

/** 把一行文本的行内标记解析进 parent；返回是否真的生成了元素（纯文本返回 false）。 */
function appendInline(parent, text) {
  const str = String(text == null ? '' : text);
  let buf = '';
  let formatted = false;
  const flush = () => {
    if (buf) { parent.appendChild(document.createTextNode(buf)); buf = ''; }
  };
  for (let i = 0; i < str.length;) {
    // 图片 ![alt](src) / ![[img.png|300]]：投影成 <img>，序列化原样吐回原始语法。
    // 必须排在双链 / 链接之前：`![[` 与 `![](` 都以 `!` 开头，先到先得。
    if (str.charAt(i) === '!' && str.charAt(i + 1) === '[') {
      const info = parseImageAt(str, i);
      if (info) {
        flush();
        parent.appendChild(buildImageNode(info));
        formatted = true;
        i = info.end;
        continue;
      }
    }
    // 链接 [文字](url)：标签保持纯文本，避免嵌套解析的歧义
    if (str.charAt(i) === '[') {
      const mid = str.indexOf('](', i + 1);
      const end = mid > i + 1 ? str.indexOf(')', mid + 2) : -1;
      const label = mid > i + 1 ? str.slice(i + 1, mid) : '';
      const href = end > mid ? safeHref(str.slice(mid + 2, end)) : '';
      if (href && label && label.indexOf('\n') < 0) {
        flush();
        const a = document.createElement('a');
        a.textContent = label;
        a.setAttribute('href', href);
        a.setAttribute('rel', 'noopener noreferrer');
        parent.appendChild(a);
        formatted = true;
        i = end + 1;
        continue;
      }
    }
    // [[双链]] / [[note|alias]]：不可点（卡片画布上点击会触发拖拽/进编辑）。
    // ![[img.png]] 属图片（见上），非图片的 ![[嵌入]]（转写笔记/块）保持原文不投影。
    if (str.startsWith('[[', i) && !(i > 0 && str.charAt(i - 1) === '!')) {
      const end = str.indexOf(']]', i + 2);
      if (end > i + 2) {
        const inner = str.slice(i + 2, end);
        if (!/[\n\[\]]/.test(inner)) {
          const pipe = inner.indexOf('|');
          const note = pipe >= 0 ? inner.slice(0, pipe) : inner;
          const label = pipe >= 0 ? inner.slice(pipe + 1) : inner;
          flush();
          const span = document.createElement('span');
          span.className = 'tw-md-wikilink';
          span.dataset.note = note;
          span.textContent = label;
          parent.appendChild(span);
          formatted = true;
          i = end + 2;
          continue;
        }
      }
    }
    // #tag（`# ` 后跟空格是 ATX 标题，不匹配）
    if (str.charAt(i) === '#' && (i === 0 || !/[\w\u4e00-\u9fa5]/.test(str.charAt(i - 1)))) {
      const m = /^#[\w\u4e00-\u9fa5\/-]+/.exec(str.slice(i));
      if (m) {
        flush();
        const span = document.createElement('span');
        span.className = 'tw-md-tag';
        span.textContent = m[0];
        parent.appendChild(span);
        formatted = true;
        i += m[0].length;
        continue;
      }
    }
    // ^块ID：行尾引用标记，淡显
    if (str.charAt(i) === '^' && (i === 0 || /\s/.test(str.charAt(i - 1)))) {
      const m = /^\^[\w-]+/.exec(str.slice(i));
      if (m) {
        flush();
        const span = document.createElement('span');
        span.className = 'tw-md-blockid';
        span.textContent = m[0];
        parent.appendChild(span);
        formatted = true;
        i += m[0].length;
        continue;
      }
    }
    let hit = null;
    for (let k = 0; k < INLINE_TOKENS.length; k += 1) {
      const t = INLINE_TOKENS[k];
      if (str.slice(i, i + t.open.length) !== t.open) continue;
      // 下划线在词内不是强调（GFM 规则，且本项目Webview不宜用后行断言）
      if (t.open.charAt(0) === '_' && i > 0 && /[\w\u4e00-\u9fa5]/.test(str.charAt(i - 1))) continue;
      const end = str.indexOf(t.close, i + t.open.length);
      if (end < 0) continue;
      const inner = str.slice(i + t.open.length, end);
      if (!inner.trim() || inner.indexOf('\n') >= 0) continue;
      if (t.open.length === 1 && /\s/.test(inner.charAt(0) + inner.charAt(inner.length - 1))) continue;
      hit = { t, end, inner };
      break;
    }
    if (!hit) { buf += str.charAt(i); i += 1; continue; }
    flush();
    const el = document.createElement(hit.t.tag);
    if (hit.t.cls) el.className = hit.t.cls;
    if (hit.t.raw) el.textContent = hit.inner;
    else appendInline(el, hit.inner);            // 递归：粗体里还能套行内代码/斜体
    parent.appendChild(el);
    formatted = true;
    i = hit.end + hit.t.close.length;
  }
  flush();
  return formatted;
}

/** 一行 → DocumentFragment；无任何行内格式时返回 null，让调用方走纯文本快路径。 */
function inlineNodes(line) {
  if (!INLINE_HINT_RE.test(line)) return null;
  const frag = document.createDocumentFragment();
  return appendInline(frag, line) ? frag : null;
}

/** 多行按原换行渲染进 parent（用 <br> 保持 justify 的同一文本流，不改变原有排版）。 */
function appendInlineLines(parent, lines) {
  const frags = lines.map(inlineNodes);
  const rich = frags.some(Boolean);
  lines.forEach((line, k) => {
    if (k) parent.appendChild(document.createElement('br'));
    if (frags[k]) parent.appendChild(frags[k]);
    else parent.appendChild(document.createTextNode(line));
  });
  return rich;
}

/** 纯函数：正文是否含可解析的行内格式（渲染分支判断 + 单测用）。 */
export function hasInlineMarkdown(raw) {
  return String(raw == null ? '' : raw).split('\n').some((line) => inlineNodes(line) !== null);
}

export function renderTaskText(textEl, raw) {
  textEl.innerHTML = '';
  String(raw == null ? '' : raw).split('\n').forEach((line, i) => {
    const m = TASK_LINE_RE.exec(line);
    if (m) {
      // 必须是 div，不能用 <label>：<label> 会把点击 / 焦点转交给内部第一个表单控件（复选框），
      // 编辑态点进任务项想打字时键盘输入被 checkbox 吃掉，字压根进不了 DOM ——
      // 表现就是「新建项打了字，退出编辑直接没了」。点文字勾选改由事件委托补回。
      const row = document.createElement('div');
      row.className = 'tw-task-row';
      row.dataset.line = String(i);          // 行号：toggle 时据此回写 note.text 对应行
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'tw-task-cb';
      // 尺寸真源：inline + !important。
      // 类规则（em / calc(var()) / min() / 裸 px + 四道锁）前四版都没能改变视觉尺寸 ——
      // input[type=checkbox] 的 UA 内置样式与主题重写压过了类声明，改系数永远输。
      // inline !important 只受 UA 约束；em 相对卡正文实际字号（含 fitCardText 缩小），
      // 所以勾选框恒小于文字、并随画布缩放同比，不会出现「圆比字大」。
      [
        'width:0.9em', 'height:0.9em',
        'min-width:0', 'max-width:none', 'min-height:0', 'max-height:none',
        'flex:0 0 auto', 'margin:0', 'padding:0', 'box-sizing:border-box',
        'border-radius:50%', 'font-size:1em',
        'appearance:none', '-webkit-appearance:none',
      ].forEach((decl) => {
        const i = decl.indexOf(':');
        try { cb.style.setProperty(decl.slice(0, i), decl.slice(i + 1), 'important'); } catch (_) { /* 老内核不支持则忽略 */ }
      });
      const done = m[2].toLowerCase() === 'x';
      cb.checked = done;
      // 光标不该进复选框：进了就被当成文本节点，序列化时按「非勾选框内容」处理会串味
      cb.setAttribute('contenteditable', 'false');
      const span = document.createElement('span');
      span.className = 'tw-task-label';
      const labelFrag = inlineNodes(m[3]);
      if (labelFrag) span.appendChild(labelFrag); else span.textContent = m[3];
      row.appendChild(cb);
      row.appendChild(span);
      if (done) row.classList.add('done');
      textEl.appendChild(row);
    } else {
      const div = document.createElement('div');
      div.className = 'tw-task-line';
      const lineFrag = inlineNodes(line);
      if (lineFrag) div.appendChild(lineFrag); else div.textContent = line;
      textEl.appendChild(div);
    }
  });
}

// ── Markdown 表格投影（GFM：表头行 + |---|---| 分隔行 + 数据行）────────────────
// 单一真源仍是 note.text：这里只做「显示投影」，不改模型、不改导出、不改拆块。
// 单元格一律 textContent，绝不拼 innerHTML —— 便签内容来自用户笔记，不能引入注入面。
// 投影后的 DOM 的 innerText 不含 `|`/`---`，故给 textEl 打 data-tw-rich 标记，
// 编辑态与拆卡路径据此改用模型文本，避免把投影写坏回 note.text。
const TABLE_DELIM_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const hasPipe = (line) => line.indexOf('|') >= 0;
// 分隔行也必须含 |：否则正文里一条水平线 `---`（上一行恰好写了 a | b）会被误判成单列表格。
const isTableDelim = (line) => hasPipe(line) && TABLE_DELIM_RE.test(line);

// GFM 围栏代码块：与 writingDoc 的成块判定同源。闭合行同字符、长度不小于开围栏、不带语言标记。
const FENCE_LINE_RE = /^\s*(`{3,}|~{3,})(.*)$/;
function isFenceCloseLine(line, mark) {
  const m = FENCE_LINE_RE.exec(line);
  return !!(m && m[1].charAt(0) === mark.charAt(0)
    && m[1].length >= mark.length && !m[2].trim());
}

/** 纯函数：正文是否含围栏代码块（渲染分支判断 + 单测用）。 */
export function hasCodeFence(raw) {
  return String(raw == null ? '' : raw).split('\n').some((line) => FENCE_LINE_RE.test(line));
}

function splitTableRow(line) {
  let s = String(line).trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  // [[note|alias]] 里的 | 是 wikilink 语法，不是列分隔符：先占位再拆，避免把链接拆成两格
  const links = [];
  s = s.replace(/\[\[[^\]]*\]\]/g, (m) => {
    links.push(m);
    return '\u0001' + (links.length - 1) + '\u0001';
  });
  return s.split('|').map((cell) => cell.trim()
    .replace(/\u0001(\d+)\u0001/g, (_, k) => links[Number(k)] || ''));
}

/** 纯函数：文本是否含标准 Markdown 表格（渲染分支判断 + 单测用）。 */
export function hasMarkdownTable(raw) {
  const lines = String(raw == null ? '' : raw).split('\n');
  return lines.some((line, i) => i > 0 && isTableDelim(line) && hasPipe(lines[i - 1]));
}

function cellAlign(spec) {
  if (spec.startsWith(':') && spec.endsWith(':')) return 'center';
  if (spec.endsWith(':')) return 'right';
  return 'left';
}

function appendCell(row, value, align, tag) {
  const cell = document.createElement(tag);
  const frag = inlineNodes(value);
  if (frag) cell.appendChild(frag); else cell.textContent = value;
  if (align !== 'left') cell.style.textAlign = align;
  row.appendChild(cell);
}

/** 含表格的正文 → 「文本段 + <table>」混合内容；非表格行原样保留换行。 */
export function renderRichText(textEl, raw) {
  const lines = String(raw == null ? '' : raw).split('\n');
  textEl.innerHTML = '';
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    const div = document.createElement('div');
    div.className = 'tw-md-text';
    appendInlineLines(div, buf);
    textEl.appendChild(div);
    buf = [];
  };
  for (let i = 0; i < lines.length;) {
    // 围栏代码块：内容原样，不做行内解析（代码里的 ** / ` 都不是格式）
    const fence = FENCE_LINE_RE.exec(lines[i]);
    if (fence) {
      flush();
      let j = i + 1;
      while (j < lines.length && !isFenceCloseLine(lines[j], fence[1])) j += 1;
      const pre = document.createElement('pre');
      pre.className = 'tw-md-code';
      const lang = (fence[2] || '').trim();
      if (lang) pre.dataset.lang = lang;
      const code = document.createElement('code');
      code.textContent = lines.slice(i + 1, j).join('\n');
      pre.appendChild(code);
      textEl.appendChild(pre);
      // 语法着色（纯投影：只包 <span class="tk-*">，文本一个字符都不改，序列化照旧逐字吐回）。
      // 必须挂在 appendChild 之后：paintCode 靠 closest('[contenteditable=true]') 判断「正在编辑」，
      // 脱离文档时判断不到，编辑中的重投影就会把 span 塞回正在改的代码块。
      // typeof 守卫：测试 harness 剥离 import 后拿不到该函数，降级为纯文本即可，不影响断言。
      if (typeof paintCode === 'function') paintCode(code, code.textContent, lang);
      i = (j < lines.length) ? j + 1 : lines.length;   // 未闭合也渲染到末尾
      continue;
    }
    if (i + 1 < lines.length && hasPipe(lines[i]) && isTableDelim(lines[i + 1])) {
      flush();
      const aligns = splitTableRow(lines[i + 1]).map(cellAlign);
      const table = document.createElement('table');
      table.className = 'tw-md-table';
      const thead = document.createElement('thead');
      const headRow = document.createElement('tr');
      splitTableRow(lines[i]).forEach((v, k) => appendCell(headRow, v, aligns[k] || 'left', 'th'));
      thead.appendChild(headRow);
      table.appendChild(thead);
      const tbody = document.createElement('tbody');
      i += 2;
      while (i < lines.length && lines[i].trim() && hasPipe(lines[i]) && !isTableDelim(lines[i])) {
        const tr = document.createElement('tr');
        splitTableRow(lines[i]).forEach((v, k) => appendCell(tr, v, aligns[k] || 'left', 'td'));
        tbody.appendChild(tr);
        i += 1;
      }
      if (tbody.childNodes.length) table.appendChild(tbody);
      textEl.appendChild(table);
      continue;
    }
    buf.push(lines[i]);
    i += 1;
  }
  flush();
}

/** 生成一行列表 DOM（bullet / 编号 + 缩进层级），供列表卡与「引用内列表」共用。 */
function makeListRow(line, kind) {
  const indentRaw = (/^[ \t]*/.exec(line) || [''])[0];
  const depth = Math.floor(indentRaw.replace(/\t/g, '  ').length / 2);
  const body = line.slice(indentRaw.length);
  // 有序列表允许「1.内容」不空格（中文习惯）；ul 仍要求空格，避免把连字符词误判成列表
  const m = /^([-*]\s+|\d+[.)])\s*(.*)$/.exec(body);
  const row = document.createElement('div');
  row.className = 'tw-md-list';
  // inline !important：本环境 calc(var()) 的深度换算不可靠，且不能被类规则盖掉
  if (depth) {
    row.style.setProperty('padding-left', (depth * 1.2) + 'em', 'important');
    row.dataset.indent = indentRaw;   // 无语法编辑回写时精确还原原始缩进宽度，不被量化成 2 空格
  }
  const marker = document.createElement('span');
  marker.className = 'tw-md-marker';
  marker.textContent = kind === 'ul' ? '•' : (m ? m[1] : '');
  // marker 是结构装饰（bullet / 编号），序列化时会被跳过：
  // 光标一旦点进去打字，那些字写完就丢。直接禁止光标进入。
  marker.setAttribute('contenteditable', 'false');
  row.appendChild(marker);
  const content = m ? m[2] : body;
  const frag = inlineNodes(content);
  if (frag) row.appendChild(frag);
  else row.appendChild(document.createTextNode(content));
  return row;
}

/**
 * 引用块投影：逐行剥掉 `> `，交给 CSS 画竖线；行内若还有列表 marker，走同一套列表投影
 * （否则引用内列表会露出 `- ` 原始字符）。投影丢了语法，故调用方必须打 data-tw-rich。
 */
function renderQuoteText(textEl, raw) {
  const lines = String(raw == null ? '' : raw).split('\n');
  textEl.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'tw-md-quote';
  let needBreak = false;
  lines.forEach((line) => {
    const body = line.replace(/^\s*>\s?/, '');
    // Obsidian callout 标题 `> [!note] 标题`：渲染成带类型徽标的块头，纯视觉
    const callout = /^\[!([^\]]+)\]\s*(.*)$/.exec(body);
    if (callout) {
      const head = document.createElement('div');
      head.className = 'tw-md-callout';
      head.dataset.type = callout[1].toLowerCase();
      const badge = document.createElement('span');
      badge.className = 'tw-md-callout-badge';
      badge.textContent = callout[1];
      // 徽标是纯视觉（类型由 dataset.type 还原，序列化时被跳过）：
      // 光标一旦点进去打字，那些字退出编辑就被当装饰丢掉。禁止光标进入。
      badge.setAttribute('contenteditable', 'false');
      head.appendChild(badge);
      const title = callout[2];
      const frag = inlineNodes(title);
      if (frag) head.appendChild(frag);
      else if (title) head.appendChild(document.createTextNode(title));
      box.appendChild(head);
      needBreak = false;
      return;
    }
    const m = /^([-*]|\d+[.)])\s+/.exec(body);
    if (m) {
      // 块级列表行自带换行，前后都不需要 <br>
      box.appendChild(makeListRow(body, /^\d/.test(m[1]) ? 'ol' : 'ul'));
      needBreak = false;
      return;
    }
    if (needBreak) box.appendChild(document.createElement('br'));
    const frag = inlineNodes(body);
    if (frag) box.appendChild(frag);
    else box.appendChild(document.createTextNode(body));
    needBreak = true;
  });
  textEl.appendChild(box);
}

/** 列表卡投影：把 `- ` / `1. ` 换成 bullet / 编号，按缩进量给层级。 */
function renderListText(textEl, raw, kind) {
  const lines = String(raw == null ? '' : raw).split('\n');
  // 文末换行不产生可见空行；中间空行必须留住 —— 那是用户排的段间距，
  // 丢了每次进出编辑都会把 md 改回紧凑列表（md 是唯一真源，不能悄悄改写它）。
  while (lines.length > 1 && !lines[lines.length - 1].trim()) lines.pop();
  textEl.innerHTML = '';
  lines.forEach((line) => {
    if (!line.trim()) {
      const gap = document.createElement('div');
      gap.className = 'tw-md-gap';
      gap.setAttribute('contenteditable', 'false');
      textEl.appendChild(gap);
      return;
    }
    textEl.appendChild(makeListRow(line, kind));
  });
}

// 凭据降级：用户换纸样（data-paper≠receipt）后，标记串还原成可读纯文本，
// 这张卡从此就是一张普通便签 —— 不再有小票结构，跟普通便签的换肤用法一致。
function receiptToPlainText(receipt) {
  const lines = [`今日完成 · ${receipt.dateLabel}（共 ${receipt.count} 项）`, ''];
  (receipt.rows || []).forEach((r) => {
    lines.push(`${r.time ? r.time + '  ' : ''}${r.taskText}`);
    lines.push(`      进度 ${r.progress}`);
  });
  return lines.join('\n').trimEnd();
}

// 「目标规划卡」：按结构化数据渲染可编辑全字段表单。
// 控件改动 → 更新本地 plan → dispatch goalplan:change（由 CardInteractions 委托回写 note.text）。
// 「目标规划卡」：按结构化数据渲染全字段表单（v9 版式）。
// 字段严格对齐产品目标板块 UI：目标=标题/分类/优先级/开始/截止；子项=名称/总目标/每日/日期。
// 两层分级：主行=身份+总目标，次行=执行参数（每日/日期）。日期点击弹快捷面板，不用手打。
function renderGoalPlanCard(textEl, plan, note) {
  const card = textEl.closest ? textEl.closest('.tw-card') : null;
  if (card) card.setAttribute('data-tw-goalplan', '1');
  textEl.innerHTML = '';
  const P = plan || defaultGoalPlan();
  textEl._goalPlan = P;
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  };
  const fire = (type) => textEl.dispatchEvent(new window.CustomEvent(type, { bubbles: true, detail: {} }));
  // 「编辑即认领」：用户改过任一子项字段 → 标记 manual，重新细化的整体替换不会冲掉它。
  // 目标层字段（传入的是 P 本身）不改 origin。
  const bind = (input, key, obj) => {
    input.addEventListener('input', () => {
      obj[key] = input.value;
      if (obj !== P) obj.origin = 'manual';
      textEl._goalPlan = P; fire('gpchange');
    });
  };
  // 日期范围：直接摊开「从 / 至」两个原生 date input，键盘输入与系统日历都支持。
  // 不再用快捷 pill + 弹窗筛选：规划卡是填写具体计划，不是筛选报表。
  // display 只决定子项继承父级时的显示值；写入仍落在 obj 本身，避免把继承值写死进子项。
  const makeDateInputs = (obj, cls, labelText, display) => {
    const wrap = el('span', cls || 'gp-chip date');
    wrap.title = '设置执行日期范围，用于生成每日任务';
    if (labelText) wrap.appendChild(el('span', 'k', labelText));
    const addInput = (key) => {
      const inp = document.createElement('input');
      inp.type = 'date';
      inp.value = String((display && display[key] != null ? display[key] : obj[key]) || '');
      inp.setAttribute('data-gp-key', key);
      bind(inp, key, obj);
      // 目标级日期改完（change=提交/离开输入）重渲一次，让没手填日期的子项重新继承
      if (obj === P) inp.addEventListener('change', () => renderGoalPlanCard(textEl, P, note));
      return inp;
    };
    wrap.appendChild(addInput('startDate'));
    wrap.appendChild(el('span', 'gp-date-sep', '至'));
    wrap.appendChild(addInput('endDate'));
    return wrap;
  };

  // 背景是长文本：textarea 自动增高，输入时不横向截断，也不靠滚动条。
  // 【重启恢复回归】mountCard 里 renderCardText 早于 appendChild：未布局节点 scrollHeight=0，
  // 此时绝不能写 height:0px，否则背景框变成零高度、重启后点不到。交给 rows=2 兜底，下一帧再量。
  const growTextarea = (node) => {
    if (!node) return;
    node.style.height = 'auto';
    const measured = node.scrollHeight;
    node.style.height = measured > 0 ? measured + 'px' : '';
  };
  const scheduleGrowTextarea = (node) => {
    growTextarea(node);
    const raf = typeof window !== 'undefined' && window.requestAnimationFrame
      ? window.requestAnimationFrame.bind(window)
      : null;
    if (raf) raf(() => growTextarea(node));
  };
  const field = (label, key, obj, opts) => {
    const row = el('div', 'gp-field' + (opts && opts.textarea ? ' hint' : ''));
    row.appendChild(el('span', 'lab', label));
    let input;
    if (opts && opts.options) {
      input = document.createElement('select');
      opts.options.forEach((o) => {
        const opt = document.createElement('option'); opt.value = o[0]; opt.textContent = o[1];
        input.appendChild(opt);
      });
      input.value = String(obj[key] == null ? '' : obj[key]);
    } else {
      input = document.createElement(opts && opts.textarea ? 'textarea' : 'input');
      if (opts && opts.textarea) {
        input.rows = 2;
        input.addEventListener('input', () => growTextarea(input));
      } else {
        input.type = (opts && opts.type) || 'text';
      }
      input.value = (obj[key] == null ? '' : String(obj[key]));
      if (opts && opts.placeholder) input.placeholder = opts.placeholder;
      if (opts && opts.maxlength) input.maxLength = opts.maxlength;
    }
    input.className = 'val' + (opts && opts.textarea ? ' gp-hint' : '');
    input.setAttribute('data-gp-key', key);   // 便于测试/调试定位字段
    bind(input, key, obj);
    row.appendChild(input);
    return row;
  };

  const wrap = el('div', 'gp');
  // 抬头（无状态标签、无朱印）
  const head = el('div', 'gp-head');
  head.appendChild(el('span', 'dot'));
  head.appendChild(el('span', 'title', '目标规划助手卡'));
  wrap.appendChild(head);

  // 目标层字段：标题 / 分类+优先级 / 开始+截止
  const fields = el('div', 'gp-fields');
  // 「目标」行右侧：空卡=「AI 细化」起手引导；有已命名子项=「重新细化」（带复盘上下文重规划）
  const titleRow = field('目标', 'title', P, { placeholder: '目标名称', maxlength: GOAL_PLAN_TITLE_MAX });
  // 标题是同步契约：首次发送后锁定，改名等于换方向，不能继续对应同一个目标板块目标。
  const titleInput = titleRow.querySelector('input[data-gp-key="title"]');
  if (titleInput && P.synced) {
    titleInput.disabled = true;
    titleInput.title = '已发送的目标不可改名；如需换方向请新建规划卡';
  }
  const hasNamedItems = (P.items || []).some((it) => it && String(it.name || '').trim());
  const aiBusy = !!(card && card._aiRefineBusy);
  const aiBtn = el('button', 'gp-btn ghost gp-ai-inline', aiBusy ? '正在处理' : (hasNamedItems ? '重新细化' : 'AI 细化'));
  aiBtn.type = 'button';
  aiBtn.disabled = aiBusy;
  aiBtn.title = aiBusy
    ? '正在处理，请稍候'
    : hasNamedItems
      ? '让 AI 复盘已有子项并重新生成方案（手动添加/修改的子项会保留）'
      : '让 AI 把目标细化成子项';
  aiBtn.addEventListener('click', () => fire('gpai'));
  titleRow.appendChild(aiBtn);
  fields.appendChild(titleRow);
  // 「目标」行正下方：给 AI 看的补充说明（偏好/排除/背景），语义紧接目标
  fields.appendChild(field('背景', 'hint', P, {
    placeholder: '给AI看的具体背景信息。',
    textarea: true,
    maxlength: GOAL_PLAN_HINT_MAX,
  }));
  const row1 = el('div', 'gp-field-row');
  row1.appendChild(field('分类', 'category', P, { placeholder: '分类', maxlength: GOAL_PLAN_CATEGORY_MAX }));
  row1.appendChild(field('优先级', 'priority', P, { options: [['low', '低'], ['medium', '中'], ['high', '高']] }));
  fields.appendChild(row1);
  // 日期范围：从/至两个日期框直接摊在字段里，一眼可见、直接输入
  const row2 = el('div', 'gp-field');
  row2.appendChild(el('span', 'lab', '日期范围'));
  row2.appendChild(makeDateInputs(P, 'date-val', '', P));
  fields.appendChild(row2);
  wrap.appendChild(fields);
  wrap.appendChild(el('div', 'gp-divider'));

  // 子项区
  const itemsHd = el('div', 'gp-items-hd');
  itemsHd.appendChild(el('span', '', `子项目 · ${(P.items || []).length} 项`));
  // 用 <button> 而非 span：可聚焦、可键盘触发；且在拖拽守卫豁免列表内（pointerdown 不触发卡片拖拽）
  const add = el('button', 'add', '＋ 添加子项');
  add.type = 'button';
  add.addEventListener('click', () => {
    if (!Array.isArray(P.items)) P.items = [];
    P.items.push(defaultGoalPlanItem());
    renderGoalPlanCard(textEl, P, note);
    fire('gpchange');
  });
  itemsHd.appendChild(add);
  wrap.appendChild(itemsHd);

  (P.items || []).forEach((it, idx) => {
    const item = el('div', 'gp-item');
    // 主行：名称 + 总目标 + 删除
    const core = el('div', 'gp-item-core');
    const name = document.createElement('input');
    name.className = 'name'; name.type = 'text'; name.placeholder = '子项名称'; name.value = it.name || '';
    name.setAttribute('data-gp-key', 'name');
    name.addEventListener('input', () => { it.name = name.value; it.origin = 'manual'; textEl._goalPlan = P; fire('gpchange'); });
    core.appendChild(name);
    const goal = el('span', 'goal');
    goal.appendChild(el('span', 'k', '总目标'));
    const target = document.createElement('input');
    target.type = 'text'; target.value = (it.targetValue == null ? '' : String(it.targetValue));
    target.setAttribute('data-gp-key', 'targetValue');
    target.addEventListener('input', () => { it.targetValue = target.value; it.origin = 'manual'; textEl._goalPlan = P; fire('gpchange'); });
    goal.appendChild(target);
    core.appendChild(goal);
    const del = el('button', 'del', '×');
    del.type = 'button'; del.title = '删除子项';
    del.addEventListener('click', () => {
      P.items.splice(idx, 1);
      renderGoalPlanCard(textEl, P, note);
      fire('gpchange');
    });
    core.appendChild(del);
    item.appendChild(core);

    // 次行：每日 + 日期（内联 date 输入，与父级同款）
    const extra = el('div', 'gp-item-extra');
    const daily = el('span', 'gp-chip');
    daily.appendChild(el('span', 'k', '每日'));
    const dailyInput = document.createElement('input');
    dailyInput.type = 'text'; dailyInput.value = it.dailyMin || ''; dailyInput.placeholder = '每日量';
    dailyInput.setAttribute('data-gp-key', 'dailyMin');
    dailyInput.addEventListener('input', () => { it.dailyMin = dailyInput.value; it.origin = 'manual'; textEl._goalPlan = P; fire('gpchange'); });
    daily.appendChild(dailyInput);
    extra.appendChild(daily);

    // 子项日期：默认跟随目标级日期范围（用户手动设过子项日期则用自己的）
    const itemRange = () => ({ startDate: it.startDate || P.startDate || '', endDate: it.endDate || P.endDate || '' });
    extra.appendChild(makeDateInputs(it, 'gp-chip date', '日期范围', itemRange()));
    item.appendChild(extra);
    wrap.appendChild(item);
  });

  const actions = el('div', 'gp-actions');
  const syncBtn = el('button', 'gp-btn', P.synced ? '同步到目标板块' : '发送到目标板块');
  syncBtn.type = 'button';
  syncBtn.addEventListener('click', () => fire('gpsync'));
  actions.appendChild(syncBtn);
  // 同步后由用户决定是否把规划卡「转为便签」（不可逆，不自动执行）
  if (P.synced) {
    const gradBtn = el('button', 'gp-btn ghost', '转为便签');
    gradBtn.type = 'button';
    gradBtn.title = '把这张规划卡转成一张带目标格式的只读便签（不可逆，去掉规划表单；之后改目标请到目标板块）';
    gradBtn.addEventListener('click', () => fire('gpgraduate'));
    actions.appendChild(gradBtn);
  }
  wrap.appendChild(actions);
  wrap.appendChild(el('div', 'gp-msg', ''));
  textEl.appendChild(wrap);
  textEl.querySelectorAll('textarea.gp-hint').forEach(scheduleGrowTextarea);
  textEl.dataset.twRich = '1';
  textEl.dataset.twGoalplan = '1';
}

// 子项日期文案：产品 renderSubDateTag 语义（从/至/截止），中文「至」连接
function formatPlanDate(it) {
  const s = it && it.startDate ? String(it.startDate) : '';
  const e = it && it.endDate ? String(it.endDate) : '';
  // 目标卡是跨年规划：必须显示完整年月日，不能截掉年份造成「01-01 至 12-31」歧义。
  const full = (v) => v.length >= 10 ? v.slice(0, 10) : v;
  if (s && e) return full(s) + ' 至 ' + full(e);
  if (s) return '从 ' + full(s);
  if (e) return '截止 ' + full(e);
  return '设置日期';
}

/** 目标专属便签降级为普通便签时的纯文本摘要（去掉结构化标记，之后就是普通便签）。 */
export function goalPlanToPlainText(plan) {
  const p = plan || {};
  const title = String(p.title || '').trim();
  const lines = [title || '目标'];
  const meta = [];
  const cat = String(p.category || '').trim();
  if (cat) meta.push('分类：' + cat);
  const pr = ({ low: '低', medium: '中', high: '高' })[String(p.priority || '')];
  if (pr) meta.push('优先级：' + pr);
  if (meta.length) lines.push(meta.join(' · '));
  const range = formatPlanDate(p);
  if (range && range !== '设置日期') lines.push('日期范围：' + range);
  const items = Array.isArray(p.items)
    ? p.items.filter((it) => it && String(it.name || '').trim())
    : [];
  if (items.length) {
    lines.push('');
    lines.push('子项（' + items.length + '）');
    items.forEach((it) => {
      const bits = [String(it.name).trim()];
      const daily = String(it.dailyMin || '').trim();
      const target = String(it.targetValue || '').trim();
      if (daily) bits.push('每日 ' + daily);
      if (target) bits.push('总目标 ' + target);
      lines.push('· ' + bits.join(' · '));
    });
  }
  return lines.join('\n');
}

/** 目标专属便签：规划卡「转为便签」后的只读格式呈现。
 *  与规划卡同版式（目标面板 + 子项列表），但没有任何输入控件/按钮（无 AI/同步/增删/日期弹窗）。
 *  数据仍是 ⟦BAMBOO_GOAL_PLAN⟧ + JSON（graduated:true），重载后仍按此格式渲染。 */
function renderGoalPlanNote(textEl, plan, note) {
  const card = textEl.closest ? textEl.closest('.tw-card') : null;
  if (card) {
    card.removeAttribute('data-tw-goalplan');
    card.setAttribute('data-tw-goalnote', '1');
  }
  textEl.innerHTML = '';
  const P = plan || {};
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  };
  const PR_LABEL = { low: '低', medium: '中', high: '高' };
  const dateText = (it) => {
    const r = formatPlanDate(it);
    return r === '设置日期' ? '未设置' : r;
  };
  const wrap = el('div', 'gp gp-readonly');
  const head = el('div', 'gp-head');
  head.appendChild(el('span', 'dot'));
  head.appendChild(el('span', 'title', String(P.title || '').trim() || '目标'));
  wrap.appendChild(head);

  const fields = el('div', 'gp-fields');
  const mkField = (label, value) => {
    const row = el('div', 'gp-field');
    row.appendChild(el('span', 'lab', label));
    row.appendChild(el('span', 'val', value));
    return row;
  };
  const row1 = el('div', 'gp-field-row');
  row1.appendChild(mkField('分类', String(P.category || '').trim() || '—'));
  row1.appendChild(mkField('优先级', PR_LABEL[String(P.priority || '')] || '—'));
  fields.appendChild(row1);
  fields.appendChild(mkField('日期范围', dateText(P)));
  wrap.appendChild(fields);

  const items = Array.isArray(P.items) ? P.items.filter((it) => it && String(it.name || '').trim()) : [];
  const itemsHd = el('div', 'gp-items-hd');
  itemsHd.appendChild(el('span', '', `子项目 · ${items.length} 项`));
  wrap.appendChild(itemsHd);

  items.forEach((it) => {
    const item = el('div', 'gp-item');
    const core = el('div', 'gp-item-core');
    core.appendChild(el('span', 'name', String(it.name).trim()));
    const goal = el('span', 'goal');
    goal.appendChild(el('span', 'k', '总目标'));
    goal.appendChild(el('span', 'gv', String(it.targetValue == null ? '' : it.targetValue).trim() || '—'));
    core.appendChild(goal);
    item.appendChild(core);

    const extra = el('div', 'gp-item-extra');
    const daily = el('span', 'gp-chip');
    daily.appendChild(el('span', 'k', '每日'));
    daily.appendChild(el('span', 'gv', String(it.dailyMin || '').trim() || '—'));
    extra.appendChild(daily);
    const range = el('span', 'gp-chip');
    range.appendChild(el('span', 'k', '日期范围'));
    range.appendChild(el('span', 'gv', dateText({ startDate: it.startDate || P.startDate || '', endDate: it.endDate || P.endDate || '' })));
    extra.appendChild(range);
    item.appendChild(extra);
    wrap.appendChild(item);
  });

  textEl.appendChild(wrap);
  textEl.dataset.twRich = '1';
  textEl.dataset.twGoalnote = '1';
  delete textEl.dataset.twGoalplan;
}



// 「竹林修仙凭据」专属小票：按结构化数据渲染 DOM（名称/点线/数值分栏精确可控）。
function renderReceiptCard(textEl, receipt) {
  const card = textEl.closest ? textEl.closest('.tw-card') : null;
  if (card) card.setAttribute('data-tw-receipt', '1');
  textEl.innerHTML = '';
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  };

  const head = el('div', 'rcpt-head');
  head.appendChild(el('div', 'rcpt-brand', '竹林修仙凭据'));
  head.appendChild(el('div', 'rcpt-sub', 'BAMBOO IMMORTALS · 功业凭据'));
  textEl.appendChild(head);

  textEl.appendChild(el('div', 'rcpt-dash solid'));
  const meta1 = el('div', 'rcpt-meta');
  meta1.appendChild(el('span', '', receipt.serial || ''));
  meta1.appendChild(el('span', '', receipt.date || ''));
  textEl.appendChild(meta1);
  const meta2 = el('div', 'rcpt-meta');
  meta2.appendChild(el('span', '', receipt.time || ''));
  meta2.appendChild(el('span', '', '执事 001'));
  textEl.appendChild(meta2);
  textEl.appendChild(el('div', 'rcpt-dash'));

  textEl.appendChild(el('div', 'rcpt-title', `今日完成 · 共 ${receipt.count} 项`));
  const items = el('div', 'rcpt-items');
  (receipt.rows || []).forEach((r) => {
    const row = el('div', r.hasTarget ? 'rcpt-row' : 'rcpt-row no-v');
    row.appendChild(el('span', 'k', r.taskText));
    if (r.hasTarget) row.appendChild(el('span', 'dots'));
    row.appendChild(el('span', 'v', r.value));
    items.appendChild(row);
    items.appendChild(el('div', 'rcpt-prog', `· ${r.hasTarget ? '进度 ' + r.percent + '%' : '已完成'}`));
  });
  textEl.appendChild(items);
  textEl.appendChild(el('div', 'rcpt-dash'));

  const total = el('div', 'rcpt-total');
  total.appendChild(el('span', '', '合计完成'));
  total.appendChild(el('span', '', `${receipt.count} 项`));
  textEl.appendChild(total);

  const { svg, code } = buildBarcodeSvg(receipt.ean);
  const barcode = el('div', 'rcpt-barcode');
  barcode.appendChild(svg);                   // DOM API 构建，无 innerHTML 注入面
  textEl.appendChild(barcode);
  textEl.appendChild(el('div', 'rcpt-code', code));
  textEl.appendChild(el('div', 'rcpt-thanks', '凭 此 为 证'));
  textEl.appendChild(el('div', 'rcpt-foot', '今日事今日毕 · 竹报平安'));

  textEl.dataset.twRich = '1';
  textEl.dataset.twReceipt = '1';
}

// 卡正文统一渲染入口：task → 勾选清单；quote → 引用块；ul/ol → 列表投影；
// 表格/围栏 → 块渲染；行内格式 → DOM 节点；其余纯文本保持 textContent 快路径。
export function renderCardText(textEl, note) {
  let raw = (typeof (note && note.text) === 'string') ? note.text : '';
  const receipt = parseReceipt(raw);
  if (receipt) {
    const card = textEl.closest ? textEl.closest('.tw-card') : null;
    const paper = (card && card.dataset && card.dataset.paper)
      || (note && note.paper) || 'receipt';
    if (paper === 'receipt') {
      renderReceiptCard(textEl, receipt);
    } else {
      // 用户换了纸样 → 凭据降级为普通便签：正文还原成纯文本，结构标记清掉
      if (card) card.removeAttribute('data-tw-receipt');
      delete textEl.dataset.twReceipt;
      textEl.textContent = receiptToPlainText(receipt);
    }
    return;
  }
  const goalPlan = parseGoalPlan(raw);
  if (goalPlan) {
    // graduated：规划卡已「转为便签」——同一份结构化数据，改为只读格式便签渲染（不再有输入控件）
    if (goalPlan.graduated) renderGoalPlanNote(textEl, goalPlan, note);
    else renderGoalPlanCard(textEl, goalPlan, note);
    return;
  }
  if (note && note.level === 'task') {
    renderTaskText(textEl, raw);
    textEl.dataset.twRich = '1';
  } else if (note && note.level === 'quote') {
    renderQuoteText(textEl, raw);
    textEl.dataset.twRich = '1';
  } else if (note && (note.level === 'ul' || note.level === 'ol')) {
    renderListText(textEl, raw, note.level);
    textEl.dataset.twRich = '1';
  } else if (hasMarkdownTable(raw) || hasCodeFence(raw)) {
    renderRichText(textEl, raw);       // 统一块渲染：表格 / 围栏代码 / 文本段
    textEl.dataset.twRich = '1';
  } else {
    const lines = String(raw).split('\n');
    const frags = lines.map(inlineNodes);
    if (frags.some(Boolean)) {
      // 用 <br> 而非逐行 div：保留 .tw-card-text 的 justify 同一文本流，排版不变
      textEl.innerHTML = '';
      lines.forEach((line, k) => {
        if (k) textEl.appendChild(document.createElement('br'));
        if (frags[k]) textEl.appendChild(frags[k]);
        else textEl.appendChild(document.createTextNode(line));
      });
      textEl.dataset.twRich = '1';
    } else {
      textEl.textContent = raw;
      delete textEl.dataset.twRich;
    }
  }
}

// ── 无语法编辑：投影 DOM → markdown 反向序列化 ──────────────────────────────
// 编辑态直接编辑投影（不露 `**` / `|` / `> ` 等语法），连续输入与退出编辑时把 DOM
// 还原成合法 markdown 写回模型。容错原则：未知标签当透明容器递归、未知文本原样保留，
// 因为 contenteditable 可能自行插入 <div>/<span>/<font>。
function serNode(n) {
  if (n.nodeType === 3) return n.nodeValue || '';
  if (n.nodeType !== 1) return '';
  if (n.tagName === 'BR') return '\n';
  const cls = String(n.className || '');
  // callout 徽标是纯视觉，类型由 dataset.type 还原，任何文字都不算正文
  if (/\btw-md-callout-badge\b/.test(cls)) return '';
  if (/\btw-md-marker\b/.test(cls)) {
    // 正常情况 marker 里只有 bullet / 编号，属于结构层还原，返回空；
    // 但光标若钻进去打了字，那些字必须保留，不能被当装饰一起丢掉。
    const inner = Array.from(n.childNodes).map(serNode).join('');
    return /^[•·*-]$|^\d+[.)]$/.test(inner.trim()) ? '' : inner;
  }
  // 图片：原样吐回进入编辑时的那段语法（`![](a.png "标题")` / `![[a.png|300]]`）。
  // 绝不按投影重拼 —— 那是唯一能保证「图片语法不被编辑动作改坏」的做法。
  if (n.tagName === 'IMG') {
    const raw = n.dataset ? n.dataset.mdRaw : '';
    if (raw) return raw;
    // 不是投影出来的图（例如浏览器原生粘贴塞进来的 <img>）：只保留可复现的地址
    const alt = n.getAttribute('alt') || '';
    const src = n.getAttribute('src') || '';
    return /^(https?:|data:image\/)/i.test(src) ? '![' + alt + '](' + src + ')' : '';
  }
  const inner = Array.from(n.childNodes).map(serNode).join('');
  if (n.tagName === 'STRONG' || n.tagName === 'B') return '**' + inner + '**';
  if (n.tagName === 'EM' || n.tagName === 'I') return '*' + inner + '*';
  // execCommand('strikeThrough') 产出的是 <strike>：不认它，删除线会在写回模型这一步被丢掉
  if (n.tagName === 'DEL' || n.tagName === 'S' || n.tagName === 'STRIKE') return '~~' + inner + '~~';
  if (n.tagName === 'MARK') return '==' + inner + '==';
  if (n.tagName === 'CODE') return '`' + inner + '`';
  if (n.tagName === 'A') return '[' + inner + '](' + (n.getAttribute('href') || '') + ')';
  if (/\btw-md-comment\b/.test(cls)) return '%%' + inner + '%%';
  if (/\btw-md-wikilink\b/.test(cls)) {
    const target = n.dataset.note || inner;
    return '[[' + target + (inner !== target ? '|' + inner : '') + ']]';
  }
  // contenteditable 里回车插入的是 <div>/<p>（不是 <br>）：不还原换行，整段多段文本会被压成一行。
  // 结构化块（.tw-md-text / .tw-md-quote）的换行由外层块逻辑补，这里排除以免多出空行。
  if (/^(DIV|P)$/.test(n.tagName) && !/\btw-md-text\b|\btw-md-quote\b/.test(cls)) {
    return inner + (inner && !/\n$/.test(inner) ? '\n' : '');
  }
  return inner;   // tag / blockid 的文本本身即语法，原样保留
}

const serChildren = (el) => Array.from(el.childNodes).map(serNode).join('');

function serTable(table) {
  const trs = Array.from(table.querySelectorAll('tr'));
  if (!trs.length) return '';
  // GFM 单元格内不能有换行（会把表格整段断开）：contenteditable 回车产生的 <br>/<div>
  // 在这里统一压成空格，而不是留给 markdown 去解析。
  const cells = (tr) => Array.from(tr.children)
    .map((c) => serChildren(c).replace(/\s*\n+\s*/g, ' ').trim());
  const aligns = Array.from(trs[0].children).map((th) => {
    const a = th.style.textAlign;
    return a === 'center' ? ':---:' : a === 'right' ? '---:' : '---';
  });
  const line = (arr) => '| ' + arr.join(' | ') + ' |';
  // 分隔行不带空格，与常见 GFM 写法一致，避免每次编辑都产生格式漂移
  return [line(cells(trs[0])), '|' + aligns.join('|') + '|']
    .concat(trs.slice(1).map((tr) => line(cells(tr))))
    .join('\n');
}

/* contenteditable 里的换行在 DOM 里是 <br> 或 <div>，textContent 一格都不含：
   在代码块里回一次车再退出编辑，多行代码就被压成一行。这里按节点还原换行。 */
function serPreText(root) {
  let out = '';
  const walk = (n) => {
    if (n.nodeType === 3) { out += n.nodeValue || ''; return; }
    if (n.nodeType !== 1) return;
    if (n.tagName === 'BR') { out += '\n'; return; }
    if (/^(DIV|P)$/.test(n.tagName) && out && !/\n$/.test(out)) out += '\n';
    Array.from(n.childNodes).forEach(walk);
  };
  Array.from(root.childNodes).forEach(walk);
  return out;
}

function serPre(pre) {
  const code = pre.querySelector('code') || pre;
  return '```' + (pre.dataset.lang || '') + '\n'
    + serPreText(code).replace(/\n+$/, '') + '\n```';
}

function serQuote(box) {
  const lines = [];
  let buf = '';
  // serNode 对回车产生的 <div>/<p> 会在末尾补 \n，这里去掉，否则每段之后多出一个空行
  const flush = () => { const s = buf.replace(/\n+$/, ''); buf = ''; if (s) lines.push('> ' + s); };
  Array.from(box.childNodes).forEach((n) => {
    if (n.nodeType === 1 && n.tagName === 'BR') { flush(); return; }
    if (n.nodeType === 1 && n.classList.contains('tw-md-callout')) {
      flush();
      lines.push('> [!' + (n.dataset.type || 'note') + '] ' + serChildren(n).trim());
      return;
    }
    if (n.nodeType === 1 && n.classList.contains('tw-md-list')) {
      flush();
      const marker = n.querySelector('.tw-md-marker');
      const mt = marker ? marker.textContent : '';
      lines.push('> ' + (/^\d/.test(mt) ? mt + ' ' : '- ') + serChildren(n).trim());
      return;
    }
    // 浏览器在引用块里回车会插入 <div> 而不是 <br>：不先 flush 的话多段引用会被压成一行
    if (n.nodeType === 1 && (n.tagName === 'DIV' || n.tagName === 'P')) flush();
    buf += serNode(n);
  });
  flush();
  return lines.join('\n');
}

/** 把当前投影 DOM 序列化回 markdown（无语法编辑的写回口径）。 */
export function serializeRichText(textEl, note) {
  // 小票卡是程序生成的只读凭据：若被编辑退出，原样回写标记串，不让 DOM 文本覆盖结构化数据
  if (textEl && textEl.dataset && textEl.dataset.twReceipt === '1') {
    return (note && typeof note.text === 'string') ? note.text : '';
  }
  // 目标规划卡 / 目标专属便签：结构化呈现，不受通用 contenteditable 影响；退出编辑原样回写标记串
  if (textEl && textEl.dataset && (textEl.dataset.twGoalplan === '1' || textEl.dataset.twGoalnote === '1')) {
    return (note && typeof note.text === 'string') ? note.text : '';
  }
  const level = note && note.level;
  if (level === 'task') {
    return Array.from(textEl.childNodes).map((row) => {
      // 兜底：万一有裸文本节点落在容器上（光标被重置后打进来的字），不能静默丢弃，
      // 否则用户新建任务项、打完字一退出编辑，字就整段消失。
      if (row.nodeType === 3) return row.nodeValue;
      if (row.nodeType !== 1) return '';
      if (row.classList.contains('tw-task-row')) {
        const cb = row.querySelector('.tw-task-cb');
        // 光标在 contenteditable 里可以落在行容器任意位置（复选框后的间隙、行尾），
        // 那些文字不在 .tw-task-label 内 —— 只读 label 会静默丢弃，
        // 表现为「打字时看得见，退出编辑就没了」。除复选框外整行内容都归这一项。
        const box = row.cloneNode(true);
        const cbClone = box.querySelector('.tw-task-cb');
        if (cbClone && cbClone.parentNode) cbClone.parentNode.removeChild(cbClone);
        const txt = serChildren(box).replace(/\n+/g, ' ').trim();
        return (cb && cb.checked ? '- [x] ' : '- [ ] ') + txt;
      }
      return serChildren(row);
    }).join('\n');
  }
  if (level === 'ul' || level === 'ol') {
    const serializeRow = (row) => {
      const pl = parseFloat(row.style.getPropertyValue('padding-left')) || 0;
      const depth = Math.max(0, Math.round(pl / 1.2));
      // 优先用投影时存下的原始缩进宽度（含 3 空格这类非 2 倍数），否则按层级回推
      const indent = row.dataset.indent !== undefined ? row.dataset.indent : '  '.repeat(depth);
      const marker = row.querySelector('.tw-md-marker');
      const mt = marker ? marker.textContent : '';
      return indent
        + (level === 'ul' ? '- ' : (mt || '1.') + ' ')
        + serChildren(row).trim();
    };
    const parts = [];
    Array.from(textEl.childNodes).forEach((n) => {
      if (n.nodeType !== 1) return;   // 裸文本交给下面的兜底
      if (n.classList.contains('tw-md-gap')) { parts.push(''); return; }   // 空行原样回写
      if (n.classList.contains('tw-md-list')) parts.push(serializeRow(n));
    });
    // 兜底：列表行被删光后光标落在容器上打的字、或光标跑到行外打的字，都挂在 textEl 上。
    // 只认 .tw-md-list 会把它们静默丢掉（「删完最后一项再打字，字不见了」）。
    const stray = Array.from(textEl.childNodes)
      .filter((n) => !(n.nodeType === 1
        && (n.classList.contains('tw-md-list') || n.classList.contains('tw-md-gap'))))
      .map(serNode).join('').trim();
    if (stray) parts.push((level === 'ul' ? '- ' : '1. ') + stray);
    // 首尾空行没有语义（渲染时也丢掉），不写回模型
    return parts.join('\n').replace(/^\n+|\n+$/g, '');
  }
  const quote = textEl.querySelector('.tw-md-quote');
  if (quote && level === 'quote') return serQuote(quote);
  // 普通富文本 / 表格 / 围栏：块级节点之间补换行，行内片段直接拼接
  let out = '';
  Array.from(textEl.childNodes).forEach((n) => {
    const isBlock = n.nodeType === 1 && (n.tagName === 'TABLE' || n.tagName === 'PRE'
      || n.classList.contains('tw-md-text') || n.classList.contains('tw-md-quote'));
    const s = (n.nodeType === 1 && n.tagName === 'TABLE') ? serTable(n)
      : ((n.nodeType === 1 && n.tagName === 'PRE') ? serPre(n) : serNode(n));
    if (isBlock) out += (out && !/\n$/.test(out) ? '\n' : '') + s + '\n';
    else out += s;
  });
  return out.replace(/\n+$/, '');
}

export const ViewportCuller = {
  /** 连线层取端点的几何源：挂载卡读活 DOM（与旧行为一致），离屏卡读几何缓存（最后测量值）。 */
  getGeom(ctx, id) {
    const { state, ctrl } = ctx;
    if (!state.mountedCards || !state.geo) return null;
    const card = state.mountedCards.get(id);
    if (card) {
      if (ctrl._canvas) {
        const cr = ctrl._canvas.getBoundingClientRect();
        const r = card.getBoundingClientRect();
        // 缩放比取自视口真源；仅在视口不可用时（测试/旧上下文）才回退到 rect 反推。
        // 注意：card.offsetWidth 是未缩放的布局尺寸，即画布坐标下的宽高，不能再除以 s。
        const s = (typeof CanvasViewport !== 'undefined')
          ? CanvasViewport.getScale(ctrl)
          : ((cr.width && ctrl._canvas.offsetWidth) ? cr.width / ctrl._canvas.offsetWidth : 1);
        const hw = card.offsetWidth / 2 || 1;
        const hh = card.offsetHeight / 2 || 1;
        return {
          cx: (r.left + r.width / 2 - cr.left) / s,
          cy: (r.top + r.height / 2 - cr.top) / s,
          hw, hh,
          rot: Number(card.dataset.rot) || 0,
        };
      }
      return {
        cx: card.offsetLeft + card.offsetWidth / 2,
        cy: card.offsetTop + card.offsetHeight / 2,
        hw: card.offsetWidth / 2 || 1,
        hh: card.offsetHeight / 2 || 1,
        rot: Number(card.dataset.rot) || 0,
      };
    }
    const g = state.geo.get(id);
    if (g) return { cx: g.x + g.w / 2, cy: g.y + g.h / 2, hw: g.w / 2 || 1, hh: g.h / 2 || 1, rot: g.rot || 0 };
    return null;
  },

  /** 几何单一写入入口（【解耦 B2 / 复盘 A4】）：一次写入同时刷新 GeoCache（state.geo）与空间索引（state.spatial），
   *  杜绝「只改一处导致另一处停在旧位置」的漂移。凡是改写卡片几何（位置/尺寸/旋转）的入口都应走这里。
   *  seedSpatial（模型重建整张索引）属预挂载引导路径，仍允许只写 state.spatial。 */
  setGeom(ctx, id, g) {
    const { state } = ctx;
    if (!state.geo) state.geo = new GeoCache();
    state.geo.set(id, g);
    if (!state.spatial) state.spatial = new SpatialIndex(512);
    state.spatial.update(id, g.x, g.y, g.w, g.h, g.rot);
  },

  /** 几何单一删除入口：同时清 GeoCache 与空间索引。 */
  removeGeom(ctx, id) {
    const { state } = ctx;
    if (state.geo) state.geo.delete(id);
    if (state.spatial) state.spatial.remove(id);
  },

  /** 重排 / 排版 / 上移下移后同步几何缓存与空间索引（【P8 几何缓存】失效完备性补齐）。 */
  syncLayoutGeo(ctx) {
    const { state, ctrl } = ctx;
    if (!state.geo) state.geo = new GeoCache();
    if (!state.spatial) state.spatial = new SpatialIndex(512);
    const noteIdx = ctrl._noteIndex();
    if (state.mountedCards) {
      state.mountedCards.forEach((el) => ctrl._measureCard(el));
    }
    noteIdx.forEach((note, id) => {
      if (state.mountedCards && state.mountedCards.has(id)) return;
      const g = state.geo.get(id);
      if (!g) return;
      g.x = typeof note.x === 'number' ? note.x : 0;
      g.y = typeof note.y === 'number' ? note.y : 0;
      this.setGeom(ctx, id, g);
    });
  },

  /** 增量刷新一张已挂载卡的正文（task → 勾选框、其余 → 纯文本）。
   *  供 feature 层在「模型变了但不想整卡重挂」时复用同一渲染口径，避免各层再各写一份 textContent。
   *  写成方法而非对象字面量直接引用：测试 harness 会剥离 import，未注入该名时模块求值不该报错。 */
  applyCardText(textEl, note) { return renderCardText(textEl, note); },
  serializeRichText(textEl, note) { return serializeRichText(textEl, note); },
  goalPlanToPlainText(plan) { return goalPlanToPlainText(plan); },

  /** 把一张模型卡建回 DOM 并挂进挂载表 + 量几何。culling 进屏时调用。
   *  @param {{defer?: boolean}} opts defer=true 时不在本函数内测量，交由 flushMountMeasure
   *         在本批挂载结束后统一测量 —— 避免「挂 N 卡 = N 次强制重排」。
   */
  mountCard(ctx, note, opts = {}) {
    const { state, ctrl } = ctx;
    const _t0 = ctrl._perfBegin();
    const el = {
      id: note.id, font: note.font, paper: note.paper, date: note.date,
      zoom: note.zoom, fontScale: note.fontScale, paperW: note.paperW, rot: note.rot, level: note.level,
      text: note.text,
    };
    const card = ctrl._createCardEl(el);
    // 【O(1) 规范化回写】createCardEl 只写 DOM 呈现并夹取（clamp）；夹取后的 zoom/rot/paperW/paper
    // 在这里同步回模型（写作档 rot 分支不动 el.rot，「只关呈现、不动模型」语义保持不变）。
    // level/fontScale 的回写在 createCardEl 内经 _applyLevel/_applyFontScale 走 WritingDoc.set* ——
    // 两函数已加同值短路（稳态原样返回原数组），不再构成 N 卡建卡的 O(N²) 模型拷贝。
    if (el.zoom !== note.zoom) note.zoom = el.zoom;
    if (el.paperW !== note.paperW) note.paperW = el.paperW;
    if (el.rot !== note.rot) note.rot = el.rot;
    if (el.paper !== note.paper) note.paper = el.paper;
    card.style.zIndex = String(++ctrl._zTop);
    card.style.left = (typeof note.x === 'number' ? note.x : 0) + 'px';
    card.style.top = (typeof note.y === 'number' ? note.y : 0) + 'px';
    card.style.bottom = 'auto';
    const textEl = card.querySelector('.tw-card-text');
    renderCardText(textEl, note);
    if (typeof ctrl._refreshToMindmap === 'function') ctrl._refreshToMindmap(card);   // 文本落定后刷新转导图钮可用态
    ctrl._canvas.appendChild(card);
    if (!state.mountedCards) state.mountedCards = new Map();
    if (!state.geo) state.geo = new GeoCache();
    state.mountedCards.set(note.id, card);
    if (opts.defer) {
      // 先把所有卡挂完，最后统一测量：offset* 只有第一次读会触发重排，
      // 其余都命中刚刚算好的布局。
      if (!state._pendingMeasure) state._pendingMeasure = [];
      state._pendingMeasure.push(card);
    } else {
      ctrl._measureCard(card);
      // 定框纸样（美术不可动）：正文放不下时缩字号，尽量不出现滚动条
      fitCardText(card);
    }
    ctrl._perfEnd('mount', _t0);
    return card;
  },

  /** 补做本批「延迟挂载 measurements」的几何测量（见 mountCard 的 opts.defer）。 */
  flushMountMeasure(ctx) {
    const { state, ctrl } = ctx;
    if (!state._pendingMeasure || state._pendingMeasure.length === 0) return;
    const cards = state._pendingMeasure;
    state._pendingMeasure = [];
    for (const card of cards) {
      ctrl._measureCard(card);
      fitCardText(card);   // 与即时挂载同一套：量完就顺带做字号自适应
    }
  },

  /** 量一张卡进几何缓存（坐标取 style.left/top；尺寸取 offset*，一次 reflow 摊销）。 */
  measureCard(ctx, card) {
    const { state } = ctx;
    const id = card.dataset.id;
    if (!id) return;
    const g = {
      x: parseFloat(card.style.left) || 0,
      y: parseFloat(card.style.top) || 0,
      w: card.offsetWidth || 340,
      h: card.offsetHeight || 200,
      rot: Number(card.dataset.rot) || 0,
    };
    this.setGeom(ctx, id, g);
  },

  /** 离屏卡卸载 DOM（保留模型/几何缓存/连线）。 */
  unmountCard(ctx, id) {
    const { state, ctrl } = ctx;
    if (!state.mountedCards) return false;
    const card = state.mountedCards.get(id);
    if (!card) return false;
    ctrl._disposeCard(card);
    // 【根因】2026-12-30 补记
    // 事故现象：写作档超 WRITE_NO_CULL_MAX 后每轮 cull churn 都新增一条对已销毁卡片的 RO 强引用，
    // 长时间平移后观察列表无界增长。
    // 自我纠错：我原先只 remove 卡片而不 unobserve，误以为 remove 即释放；
    // 改为 dispose 时配对调用 LinkLayer.unwatchSize(card)。
    if (ctrl._linkLayer && typeof ctrl._linkLayer.unwatchSize === 'function') {
      ctrl._linkLayer.unwatchSize(card);
    }
    card.remove();
    state.mountedCards.delete(id);
    return true;
  },

  /** 懒建 id→note 索引（cull mount 时按 id 取 note 内容，避免每次 O(n) find）。 */
  noteIndex(ctx) {
    const { state, ctrl } = ctx;
    if (ctrl._noteById && ctrl._noteByIdSrc === state.notes) return ctrl._noteById;
    ctrl._noteById = new Map();
    if (state.notes) for (const n of state.notes) ctrl._noteById.set(n.id, n);
    ctrl._noteByIdSrc = state.notes;
    return ctrl._noteById;
  },

  /** 用模型坐标重建整张空间索引（保守估算尺寸占位；_buildCards/_mountCard 测量后 setGeom 精确化）。
   *  估算必须 ≥ 任何真实卡（CULL_SEED_W/H，见 twConfig）：预筛建卡与剔除共用同一份入格，
   *  「宁多挂、不漏挂」——估算小于真实卡会让部分可见卡永远等不到挂载（画面空白）。 */
  seedSpatial(ctx) {
    const { state } = ctx;
    if (!state.spatial) state.spatial = new SpatialIndex(512);
    state.spatial.clear();
    if (!state.notes) return;
    for (const n of state.notes) {
      const x = typeof n.x === 'number' ? n.x : 0;
      const y = typeof n.y === 'number' ? n.y : 0;
      state.spatial.insert(n.id, x, y, CULL_SEED_W, CULL_SEED_H, Number(n.rot) || 0);
    }
  },

  /** 必须钉在屏上、剔除跳过的卡（编辑 / 选中 / 拖拽中 / 打字中）。 */
  pinnedIds(ctx) {
    const { state, ctrl } = ctx;
    const s = new Set();
    if (state.selected) state.selected.forEach((c) => { if (c.dataset && c.dataset.id) s.add(c.dataset.id); });
    if (ctrl._draggingSet) ctrl._draggingSet.forEach((id) => s.add(id));
    if (ctrl._editingId) s.add(ctrl._editingId);
    return s;
  },

  /** 【几何缓存失效】标记一张卡的几何已不可信（尺寸/比例可能变了），待合帧重测。 */
  invalidateGeo(ctx, id) {
    const { state, ctrl } = ctx;
    if (!id) return;
    if (!state.geo) state.geo = new GeoCache();
    state.geo.markDirty(id);
    this.scheduleGeoFlush(ctx);
  },

  /** 整机根字号变化 → 所有卡片的 em 尺寸全变 → 几何整体失效 */
  invalidateGeoAll(ctx) {
    const { state, ctrl } = ctx;
    if (!state.geo) state.geo = new GeoCache();
    state.geo.forEach((_g, id) => state.geo.markDirty(id));
    if (state.mountedCards) state.mountedCards.forEach((_c, id) => state.geo.markDirty(id));
    this.scheduleGeoFlush(ctx);
  },

  scheduleGeoFlush(ctx) {
    const { state, ctrl } = ctx;
    if (!state.geo) state.geo = new GeoCache();
    if (state.geo.flushRaf) return;
    state.geo.setFlushRaf(requestAnimationFrame(() => {
      state.geo.setFlushRaf(0);
      this.flushGeo(ctx);
    }));
  },

  /** 合帧重测所有失效卡。离屏卡不在 DOM 无法测，保持旧值即可 —— 重挂载时 _mountCard 会测。 */
  flushGeo(ctx) {
    const { state, ctrl } = ctx;
    if (!state.geo) state.geo = new GeoCache();
    const dirty = state.geo.takeDirty();
    if (!dirty || !dirty.size) return;
    const _t0 = ctrl._perfBegin();
    let changed = false;
    dirty.forEach((id) => {
      const card = state.mountedCards ? state.mountedCards.get(id) : null;
      if (!card) return;
      ctrl._measureCard(card);
      changed = true;
    });
    if (changed) ctrl._scheduleRenderLinks();
    ctrl._perfEnd('geoFlush', _t0);
  },

  scheduleCull(ctx) {
    const { state, ctrl } = ctx;
    // 【写作档不做视口剔除】文章是线性文档、规模有限（几十~几百块），
    // 而剔除会随「新建卡自动归位」/ 画布平移把卡片 DOM 反复销毁又重建 —— 这是可视化写作
    // 闪烁的根因：卡片甚至不到 20 张就开始闪，且与拖动无关（新建卡即触发）。
    // 文章块既少又便宜，虚拟化零收益、纯属负担；超阈值才回退剔除作安全兜底。
    // 常驻挂载不丢功能：卡片由 _buildCards / _mountCard 全量建立，删除走 _removeCard，
    // 几何缓存与连线端点照常工作（离屏卡仍可从 geo 取几何画连线）。
    // 【补注·抖动根因已可治】上文「反复销毁又重建」抖动的根因（每帧 createElement + 逐卡测量强制重排）
    // 已在导图侧以「DOM 回收池复用 + 批量测量」根治（mindmapFeature._mountNode 入池、_cullView 走 _batchMeasure）。
    // 若便签/写作画布日后也出现可感知抖动，可按同一套手法给 mountCard/unmountCard 上回收池，
    // 届时写作档是否下调 WRITE_NO_CULL_MAX 再据实测决定，勿凭推断放宽。
    if (ModePolicy.skipCull(state.mode, state.notes ? state.notes.length : 0)) return;
    if (ctrl._cullRaf) return;
    ctrl._cullRaf = requestAnimationFrame(() => {
      ctrl._cullRaf = 0;
      this.updateCulling(ctx);
    });
  },

  /** 当前视口对应的世界坐标矩形（含剔除边距 M）。画布不可测（jsdom / 隐藏）时返回 null
   *  —— 与 updateCulling 的「剔除整体失效」同一口径，预筛建卡据此回退全量建。 */
  visibleWorldRect(ctx) {
    const { state, ctrl } = ctx;
    if (!ctrl._canvas) return null;
    if (ctrl._CULL_MARGIN == null) ctrl._CULL_MARGIN = 240;
    const s = (typeof CanvasViewport !== 'undefined') ? CanvasViewport.getScale(ctrl) : 1;
    const cr = ctrl._canvas.getBoundingClientRect();
    // rect 已含缩放（rect.width = 布局宽 * s），除以 s 还原成「布局宽」——
    // 即未缩放前的可见宽度。不能直接用 cr.width 当可见宽度，否则缩放会让可见区失真。
    // 注：不用 offsetWidth —— jsdom 无布局时恒为 0，会让剔除整体失效（压测回归）。
    const LW = cr.width / s, LH = cr.height / s;
    if (LW < 2 || LH < 2) return null;
    const off = state.canvasOffset || { x: 0, y: 0 };
    const M = ctrl._CULL_MARGIN;
    // 缩放感知：卡片在「内容空间」的位置是 off + s * 画布坐标，
    // 故屏幕可见区 [0, LW] 反解回画布坐标要除以 s —— 否则缩小后大片卡片被误剔除（画面空白）。
    return {
      x0: (-off.x - M) / s, y0: (-off.y - M) / s,
      x1: (LW + M - off.x) / s, y1: (LH + M - off.y) / s,
    };
  },

  /** 【预筛建卡】大文档恢复/撤销/切档时只建视口内(+剔除边距)的卡，视口外交给剔除按需挂载。
   *  返回应建卡的 id 集合；不适用时返回 null（调用方回退全量建，行为同旧版）：
   *  · 文档不大（≤ CULL_PRESCREEN_MIN）—— 全建成本可忽略；
   *  · 本档不参与剔除（写作档 ≤ WRITE_NO_CULL_MAX 常驻挂载）—— 预筛会留白；
   *  · 空间索引未就绪 / 画布不可测。
   *  前提：调用前 state.spatial 已按模型重建（loadDoc / restore / restoreSnapshot 均先 _seedSpatial），
   *  未测量卡用保守估算尺寸入格（CULL_SEED_W/H ≥ 任何真实卡），测量后 setGeom 自动精确化。 */
  prescreenBuildPlan(ctx) {
    const { state } = ctx;
    if (!state.notes || state.notes.length <= CULL_PRESCREEN_MIN) return null;
    if (ModePolicy.skipCull(state.mode, state.notes.length)) return null;
    if (!state.spatial) return null;
    const rect = this.visibleWorldRect(ctx);
    if (!rect) return null;
    const out = state.spatial.queryRect(rect.x0, rect.y0, rect.x1, rect.y1);
    this.pinnedIds(ctx).forEach((id) => out.add(id));   // 钉屏卡（选中/编辑/拖拽中）必建
    return out;
  },

  /** 重算挂载：离屏卸载、进屏重建。 */
  updateCulling(ctx) {
    const { state, ctrl } = ctx;
    if (!ctrl._restored || !ctrl._canvas) return;
    // 【切档回填修复】切档窗口（_switching=true）内模型正在换代：state.notes 仍是上一份文档，
    // 而 _mode 已指向新档。此时若允许重挂载，本函数会按尚未替换的 state.notes + state.spatial
    // 把旧卡重新挂回刚清空的画布 → 表现为「便签外皮 + 上一份文档(写作档)内容」的一闪
    // （典型：便签→写作→导图→便签，中间闪写作卡）。
    // 触发窗口的操作源：canvas.hidden=false 让画布尺寸 0→非零，触发观察到画布的 ResizeObserver
    // （typewriterFeature._cullRo）→ _scheduleCull → rAF 在 await _loadDoc 期间到点执行。
    // _mountCard 仅 buildCards 与本函数两处调用，故在此收口即可覆盖全部重挂载路径。
    if (ctrl._switching) return;
    if (!state.mountedCards) state.mountedCards = new Map();
    if (!state.geo) state.geo = new GeoCache();
    if (!state.spatial) state.spatial = new SpatialIndex(512);
    const rect = this.visibleWorldRect(ctx);
    if (!rect) return;
    const _t0 = ctrl._perfBegin();
    const pinned = ctrl._pinnedIds();
    const noteIdx = ctrl._noteIndex();
    const visible = state.spatial.queryRect(rect.x0, rect.y0, rect.x1, rect.y1);
    let changed = false;
    visible.forEach((id) => {
      if (pinned.has(id) || state.mountedCards.has(id)) return;
      const note = noteIdx.get(id);
      if (note) { ctrl._mountCard(note, { defer: true }); changed = true; }
    });
    pinned.forEach((id) => {
      if (state.mountedCards.has(id)) return;
      const note = noteIdx.get(id);
      if (note) { ctrl._mountCard(note, { defer: true }); changed = true; }
    });
    // 本批挂载统一测量一次（只触发一次重排），确保后续按需读取几何时都是最新值
    this.flushMountMeasure(ctx);
    state.mountedCards.forEach((card, id) => {
      if (pinned.has(id)) return;
      if (!visible.has(id)) { ctrl._unmountCard(id); changed = true; }
    });
    if (changed) {
      if (ctrl._linkLayer) ctrl._linkLayer.clearControls();
      ctrl._scheduleRenderLinks();
      // 无条件刷顺序徽标：预筛建卡后，便签档（linksDefineOrder=false）新挂载的卡也要补徽标，
      // 否则「重启打开千卡文档 → 平移」后进屏卡没有数字徽章（徽标只在 buildCards 收口刷过一次）。
      // refreshWriteOrder 全幂等（按值变化才写 DOM），高频调用安全。
      ctrl._refreshWriteOrder();
    }
    ctrl._applyLod();
    ctrl._perfEnd('cull', _t0);
  },

  /** 超上限时移除最早的一批（以「模型真源 state.notes 的数组序」为时间序；cap 由宿主传入，避免本模块依赖 NOTE_CAP 常量）。
   *  注：现行 cap = Infinity（便签不设限），本函数实际不会触发；保留它是为了上限仍可配置。 */
  enforceCap(ctx, cap) {
    const { state, ctrl } = ctx;
    if (state.mode === 'write') return;
    if (state.notes.length - cap <= 0) return;
    const over = state.notes.length - cap;
    if (ctrl._undoStack) ctrl._undoStack.push();
    const victims = state.notes.slice(0, over).map((n) => n.id);
    victims.forEach((id) => ctrl._removeNoteById(id));
    ctrl._scheduleSave();
    if (typeof Toast !== 'undefined') {
      Toast.showToast(`已达 ${cap} 张上限，自动归档最早的 ${victims.length} 张`, 'info');
    } else {
      ctrl._showScreenMsg(`已达上限，归档最早 ${victims.length} 张`, 2200);
    }
  },

  /** 卡片从视图移除前的统一资源释放：打字 timer、编辑态事件监听、瞬时集合引用。 */
  disposeCard(ctx, card) {
    const { state, ctrl } = ctx;
    if (!card) return;
    const id = card.dataset && card.dataset.id;
    // 【P2】编辑态卡被直接删除（不经 exitEdit，如工具条 × / 撤销 / 归档）时，document 级
    // 监听随闭包永久残留：selectionchange 每次选区变化都对已删卡执行 getSel/placeEditTools，
    // 捕获 pointerdown 同理。text 级监听随卡片子树 GC 无需处理（下方已有）。
    if (card._editSelHandler) {
      document.removeEventListener('selectionchange', card._editSelHandler.doc);
      card._editSelHandler = null;
    }
    if (card._toolDocHandler) {
      document.removeEventListener('pointerdown', card._toolDocHandler, true);
      card._toolDocHandler = null;
    }
    if (card._editHandlers || card._editBlur) {
      const text = card.querySelector('.tw-card-text');
      if (text) {
        if (card._editHandlers) {
          text.removeEventListener('input', card._editHandlers.onInput);
          text.removeEventListener('keydown', card._editHandlers.onKey);
          text.removeEventListener('paste', card._editHandlers.onPaste);
        }
        if (card._editBlur) text.removeEventListener('blur', card._editBlur);
      }
      card._editHandlers = null;
      card._editBlur = null;
    }
    // 【机制·card._disposers】卡片级副资源统一释放：监听/定时器/句柄由创建处注册 disposer
    // （enterEdit 的 document 级监听、手势闭包等），disposeCard 一次遍历收口 ——
    // 新增卡级副资源只需 push 一个 disposer，不再依赖在 disposeCard 里逐条手写摘除。
    if (Array.isArray(card._disposers)) {
      for (const fn of card._disposers) { try { fn(); } catch (_) { /* 单个失败不阻断其余 */ } }
      card._disposers.length = 0;
    }
    if (id) {
      if (ctrl._editingId === id) ctrl._editingId = null;
      if (state.selected) state.selected.delete(card);
    }
  },

  /** 把视野平移到指定卡（钉屏卡跳过；离屏卡用几何缓存/模型定位，无需 DOM）。 */
  ensureCardVisible(ctx, cardOrId) {
    const { state, ctrl } = ctx;
    const canvas = ctrl._canvas;
    if (!canvas) return;
    const VW = canvas.clientWidth, VH = canvas.clientHeight;
    if (!VW || !VH) return;
    const id = (cardOrId && cardOrId.dataset) ? cardOrId.dataset.id : cardOrId;
    if (!id) return;
    if (ctrl._pinnedIds(ctx).has(id)) return;
    const g = state.geo ? state.geo.get(id) : null;
    const n = (typeof ctrl._noteIndex === 'function') ? ctrl._noteIndex().get(id) : (state.notes || []).find((x) => x.id === id);
    const rawL = (g ? g.x : (n && typeof n.x === 'number' ? n.x : 0));
    const rawT = (g ? g.y : (n && typeof n.y === 'number' ? n.y : 0));
    const w = g ? g.w : 340;
    const h = g ? g.h : 200;
    const off = state.canvasOffset || { x: 0, y: 0 };
    const M = 24;
    // 缩放比：卡片在屏幕上的尺寸 = 布局尺寸 * s，约束须用 s 把「可见区(布局像素)」换算到「画布坐标」。
    // 此前漏乘 s（等价硬编码 s=1），缩放≠100% 时归位算错 / 卡片不进视野。
    const s = (typeof CanvasViewport !== 'undefined') ? CanvasViewport.getScale(ctrl) : 1;
    let ox = off.x, oy = off.y;
    if (s * h + 2 * M < VH) {
      oy = Math.min(VH - M - s * (rawT + h), Math.max(M - s * rawT, oy));
    } else {
      oy = M - s * rawT;
    }
    if (s * w + 2 * M < VW) {
      ox = Math.min(VW - M - s * (rawL + w), Math.max(M - s * rawL, ox));
    } else {
      ox = M - s * rawL;
    }
    if (ox === off.x && oy === off.y) return;
    ctrl._setCanvasOffset(ox, oy);
  },
};
