/**
 * 思维子弹「选区 → PNG 分享卡」（v1）。
 *
 * 口径：原样位置 + 展开态备注静态气泡 + 最小装裱。
 *   - 选区：框选集 / 单选优先；空选区回退整图（与 Markdown / Mermaid 导出一致）。
 *     UI 入口（mindmapFeature._collectPngPayload）同样按此口径：无选区回退整图（全部带正文的节点），
 *     仅当画布上没有可导出的子弹时返回 null。
 *   - 连线：只导出两端都在选区内的线，跨界线不画半截。
 *   - 备注：只导出当前「逻辑展开」且非空的笔记；≤6 张贴节点气泡，>6 张转底部列表。
 *   - 不改数据：只读模型与展开卡 input.value，不写回、不落盘、不动视口。
 *
 * 复用而非另造：连线走 LinkLayer 的无交互实例；图片编码走 exportPng 的
 * renderForeignObjectPng；备注定位走 mindmapNoteCard.noteCardBox。
 */
import { renderForeignObjectPng } from './exportPng.js';
import { LinkLayer } from '../../services/LinkLayer.js';
import { noteCardBox } from './mindmapNoteCard.js';
import { getShadowRoot } from '../../utils/domRef.js';

const SVGNS = 'http://www.w3.org/2000/svg';
// 与 MindmapDoc.EST_W/EST_H 同值：节点被剔除且没有几何缓存时的最后兜底
const EST_W = 132;
const EST_H = 40;

// 装裱尺寸（1x）：卡片外透明边 14，卡内左右留白 32，头 52，尾 40，选区外再留 24
const CARD_MARGIN = 14;
const FRAME_PAD = 32;
const HEAD_H = 52;
const FOOT_H = 40;
const GRAPH_PAD = 24;
const NOTE_GAP = 12;
const BUBBLE_MAX = 6;      // 超过 6 张备注改列表，避免气泡互相盖住
const LIST_MAX = 8;        // 列表最多 8 行，其余折叠为一行提示
const NOTE_MAX = 200;      // 单条备注进图上限
const LIST_NOTE_MAX = 100;

/** 分享卡专用 CSS：外层直角实色画布 → 内层圆角框架；结构不再提供角型选择。 */
const MM_EXPORT_CSS = [
  // 分享卡永远是白底：外层直角画布与内层圆角框架都吃同一个固定表面色
  '.bm-export-host.mm-x-host{--surface-solid:var(--white);background:var(--surface-solid) !important;color:var(--text-primary);font-family:inherit;}',
  '.mm-x-frame{position:relative;box-sizing:border-box;background:var(--surface-solid);border:1px solid var(--border-light);border-radius:var(--radius-md);overflow:hidden;}',
  '.mm-x-head{position:absolute;left:0;right:0;top:0;box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:0 32px;border-bottom:1px solid var(--border-light);}',
  '.mm-x-title{max-width:70%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--type-md);font-weight:600;color:var(--text-primary);}',
  '.mm-x-date{flex:none;white-space:nowrap;font-size:var(--type-xs);color:var(--text-tertiary);}',
  '.mm-x-stage{position:absolute;overflow:hidden;}',
  '.bm-export-host.mm-x-host.tw-mm{position:relative;inset:auto;overflow:visible;}',
  '.bm-export-host.mm-x-host .tw-mm-canvas{position:absolute;left:0;top:0;width:100%;height:100%;transform-origin:0 0;}',
  '.mm-x-notes{position:absolute;inset:0;z-index:3;pointer-events:none;}',
  '.mm-x-note{position:absolute;box-sizing:border-box;padding:var(--space-12);background:var(--bamboo-popup-bg);border:1px solid var(--border-light);border-radius:var(--radius-md);box-shadow:0 12px 30px -10px rgba(var(--black-rgb),.28),0 2px 6px rgba(var(--black-rgb),.06);font-size:var(--type-sm);line-height:1.55;color:var(--text-primary);overflow:visible;word-break:break-word;}',
  '.mm-x-note::before{content:"";position:absolute;left:var(--caret-x,50%);top:-5px;width:9px;height:9px;background:var(--bamboo-popup-bg);border-left:1px solid var(--border-light);border-top:1px solid var(--border-light);border-top-left-radius:2px;transform:translateX(-50%) rotate(45deg);}',
  '.mm-x-note[data-side="above"]::before{top:auto;bottom:-5px;border-left:0;border-top:0;border-right:1px solid var(--border-light);border-bottom:1px solid var(--border-light);border-top-left-radius:0;border-bottom-right-radius:2px;}',
  '.mm-x-notes-list{position:absolute;box-sizing:border-box;padding:8px 32px;border-top:1px solid var(--border-light);font-size:var(--type-xs);line-height:1.6;color:var(--text-secondary);}',
  '.mm-x-notes-list-item{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
  '.mm-x-foot{position:absolute;left:0;right:0;box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:0 32px;border-top:1px solid var(--border-light);font-size:var(--type-xs);color:var(--text-tertiary);}',
].join('\n');

const truncate = (s, max) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
};

/** 落款日期：中文年月日（不补零、不带时间），导出前传入可锁定同一时刻 */
const formatShareDate = (d) => {
  const date = d || new Date();
  return date.getFullYear() + '年' + (date.getMonth() + 1) + '月' + date.getDate() + '日';
};

const num0 = (v, d) => (Number.isFinite(v) ? v : d);
const rectOf = (r) => ({
  left: num0(r && r.left, num0(r && r.x, 0)),
  top: num0(r && r.top, num0(r && r.y, 0)),
  width: num0(r && r.width, num0(r && r.w, 0)),
  height: num0(r && r.height, num0(r && r.h, 0)),
});
const rectsOverlap = (a, b, pad) => {
  const ra = rectOf(a), rb = rectOf(b), p = num0(pad, 0);
  return !(ra.left + ra.width + p <= rb.left || rb.left + rb.width + p <= ra.left ||
    ra.top + ra.height + p <= rb.top || rb.top + rb.height + p <= ra.top);
};

/** 备注气泡的轻量避让：优先横向挪并同步重算 caret，箭头始终指向自己的节点；
 *  横向挪不开才竖向错开，但候选必须避开其它节点/连线，不让备注滑到别人的节点下面。 */
/** 从已渲染的连线路径采几个点，作为备注气泡避让时的额外碰撞体。
 *  只依赖浏览器 SVG 路径 API；jsdom / 老环境没有就安全跳过，不影响导出。 */
const collectLinkPoints = (svg) => {
  const pts = [];
  if (!svg || typeof svg.querySelectorAll !== 'function') return pts;
  svg.querySelectorAll('path.tw-link, path.tw-link-arrow-end').forEach((p) => {
    if (typeof p.getTotalLength !== 'function' || typeof p.getPointAtLength !== 'function') return;
    let len = 0;
    try { len = p.getTotalLength(); } catch { /* 无效路径跳过 */ }
    if (!Number.isFinite(len) || len <= 0) return;
    const step = Math.max(8, Math.min(24, len / 12));
    for (let d = 0; d <= len; d += step) {
      try {
        const pt = p.getPointAtLength(d);
        pts.push({ x: pt.x, y: pt.y });
      } catch { /* 单段采样失败不影响其它点 */ }
    }
  });
  return pts;
};

const AVOID_DX = [0, 24, -24, 48, -48, 72, -72, 96, -96, 128, -128, 160, -160, 200, -200];

const avoidBubbleOverlaps = (boxes, blockers) => {
  const list = Array.isArray(boxes) ? boxes : [];
  const allBlockers = Array.isArray(blockers) ? blockers : [];
  const indexed = list.map((b, i) => Object.assign({}, b, { __i: i }));
  indexed.sort((a, b) => (a.top || 0) - (b.top || 0) || (a.left || 0) - (b.left || 0));
  const placed = [];
  const out = new Array(list.length);
  indexed.forEach((entry) => {
    const { __i, ...box } = entry;
    // 自己的节点仍是箭头指向对象，不能当碰撞体；连线与其它气泡/节点才算
    const hard = placed.concat(allBlockers.filter((n) => !n.id || n.id !== box.id));
    const baseLeft = num0(box.left, 0);
    const W = num0(box.width, 0);
    const baseCaret = num0(box.caretX, W / 2);
    const exact = [];
    const clamped = [];
    // 先试 caret 仍精确指向节点中心的横向位移；挪太远的放最后兜底
    AVOID_DX.forEach((dx) => {
      const raw = baseCaret - dx;
      const caretX = Math.max(16, Math.min(W - 16, raw));
      const candidate = Object.assign({}, box, { left: baseLeft + dx, caretX });
      (caretX === raw ? exact : clamped).push(candidate);
    });
    // 两张备注节点很近时横向挪不开，才允许竖直错开；
    // 但候选仍要避开其它节点/连线，不能滑到别人的节点下面造成归属误会
    const dir = box.side === 'above' ? -1 : 1;
    const vertical = [16, 32, 48, 64, 80, 96].map((dy) =>
      Object.assign({}, box, { top: num0(box.top, 0) + dir * dy }));
    const candidates = exact.concat(vertical, clamped);
    const chosen = candidates.find((c) => !hard.some((b) => rectsOverlap(c, b, 8))) || box;
    placed.push(chosen);
    out[__i] = chosen;
  });
  return out;
};

/**
 * 选区过滤：节点过滤空文本，连线要求两端都在选区内。
 * 纯函数，Markdown 与 PNG 可共用同一口径（此处为 PNG 侧独立实现，互不耦合）。
 */
const selectScope = (nodes, links, selectedIds) => {
  const all = Array.isArray(nodes) ? nodes : [];
  const given = selectedIds instanceof Set ? Array.from(selectedIds)
    : (Array.isArray(selectedIds) ? selectedIds : []);
  const idSet = given.length ? new Set(given) : new Set(all.map((n) => n && n.id));
  const scopedNodes = all.filter((n) => n && n.id && idSet.has(n.id) && String(n.text || '').trim());
  const ids = new Set(scopedNodes.map((n) => n.id));
  const scopedLinks = (Array.isArray(links) ? links : [])
    .filter((l) => l && ids.has(l.from) && ids.has(l.to));
  return { nodes: scopedNodes, links: scopedLinks, ids };
};

const textEl = (cls, text) => {
  const el = document.createElement('span');
  el.className = cls;
  el.textContent = text;
  return el;
};

/**
 * 造快照：离屏挂载测量 → 重排静态节点/连线/备注 → 装裱 → 返回包装好的 wrap 与 1x 尺寸。
 * @param {{nodes:Array,links:Array,selectedIds:Array|Set,noteTexts:Map,style:number,title:string,date:string}} input
 * @returns {{wrap:HTMLElement,width:number,height:number,scope:Object,noteCount:number,bubbleCount:number,title:string}}
 */
const buildMindmapSnapshot = (input) => {
  const o = input || {};
  const scope = selectScope(o.nodes, o.links, o.selectedIds);
  if (!scope.nodes.length) throw new Error('没有可导出的子弹');

  const noteTexts = o.noteTexts instanceof Map ? o.noteTexts : new Map();
  const styleNum = Number(o.style);
  const styleClass = 'tw-mm-style-' + (Number.isFinite(styleNum) && styleNum ? styleNum : 1);
  const title = truncate(o.title || (scope.nodes[0] && scope.nodes[0].text) || '思维子弹', 24);
  const date = o.date || formatShareDate();
  // 内层 wrap 也带 .bm-export-host；必须同步主题 class，
  // 否则亮色 .bm-export-host 规则会直接覆盖从外层继承来的暗色变量
  const wrapHostCls = lightHostCls();

  const wrap = document.createElement('div');
  wrap.className = 'bm-export-host ' + (wrapHostCls ? wrapHostCls + ' ' : '') +
    'mm-x-host tw-mm ' + styleClass;
  const frame = document.createElement('div');
  frame.className = 'mm-x-frame';
  wrap.appendChild(frame);

  const head = document.createElement('div');
  head.className = 'mm-x-head';
  head.style.height = HEAD_H + 'px';
  head.appendChild(textEl('mm-x-title', title));
  frame.appendChild(head);
  // 日期放落款行右端：标题行只留主题，底部信息与日期形成左右平衡
  const dateEl = textEl('mm-x-date', date);

  const stage = document.createElement('div');
  stage.className = 'mm-x-stage';
  frame.appendChild(stage);

  const canvas = document.createElement('div');
  canvas.className = 'tw-mm-canvas';
  stage.appendChild(canvas);

  const nodeLayer = document.createElement('div');
  nodeLayer.className = 'tw-mm-nodes';
  canvas.appendChild(nodeLayer);
  const noteLayer = document.createElement('div');
  noteLayer.className = 'mm-x-notes';
  canvas.appendChild(noteLayer);

  const nodeEls = new Map();
  const nodeBoxes = new Map();
  scope.nodes.forEach((n) => {
    const el = document.createElement('div');
    el.className = 'tw-mm-node';
    el.dataset.id = n.id;
    el.style.left = Math.round(Number(n.x) || 0) + 'px';
    el.style.top = Math.round(Number(n.y) || 0) + 'px';
    el.style.maxWidth = '220px';
    if (n.color) el.style.setProperty('--mm-accent', n.color);
    const text = document.createElement('span');
    text.className = 'tw-mm-text';
    text.textContent = String(n.text);
    el.appendChild(text);
    if (noteTexts.has(n.id)) {
      const mark = document.createElement('span');
      mark.className = 'tw-mm-note-mark has-note';
      const svg = document.createElementNS(SVGNS, 'svg');
      svg.setAttribute('viewBox', '0 0 12 12');
      svg.setAttribute('width', '9');
      svg.setAttribute('height', '9');
      svg.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS(SVGNS, 'path');
      path.setAttribute('d', 'M1.6 3.6h8.8L6 9.6z');
      path.setAttribute('fill', 'currentColor');
      svg.appendChild(path);
      mark.appendChild(svg);
      el.appendChild(mark);
    }
    nodeLayer.appendChild(el);
    nodeEls.set(n.id, el);
  });

  // 离屏挂载：CSS 变量/字体/尺寸必须在 shadowRoot 内才与真实画布一致
  const mount = (typeof getShadowRoot === 'function' && getShadowRoot()) || document.body;
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;left:-99999px;top:0;visibility:hidden;pointer-events:none;';
  probe.appendChild(wrap);
  mount.appendChild(probe);

  let listH = 0;
  let noteCount = 0;
  let bubbleCount = 0;
  let titleText = title;
  try {
    // 1) 量节点，得到世界坐标包围盒
    const geos = new Map();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    scope.nodes.forEach((n) => {
      const el = nodeEls.get(n.id);
      const w = el.offsetWidth || EST_W;
      const h = el.offsetHeight || EST_H;
      const geo = { id: n.id, x: Number(n.x) || 0, y: Number(n.y) || 0, w, h };
      geos.set(n.id, geo);
      nodeBoxes.set(n.id, geo);
      minX = Math.min(minX, geo.x);
      minY = Math.min(minY, geo.y);
      maxX = Math.max(maxX, geo.x + geo.w);
      maxY = Math.max(maxY, geo.y + geo.h);
    });

    // 2) 无交互 LinkLayer：复用完全相同的选边/路由/箭头/虚实线，只剥掉命中层
    const links = new LinkLayer({
      container: canvas,
      nodeSelector: '.tw-mm-node',
      getNodeMap: () => nodeEls,
      getLinks: () => scope.links,
      setLinks: () => {},
      addLink: () => false,
      removeLink: () => {},
      removeLinksOf: () => {},
      onChange: () => {},
      isVisible: () => true,
    });
    links.render();
    const linkSvg = canvas.querySelector('svg.tw-links');
    if (linkSvg) linkSvg.querySelectorAll('.tw-link-hit, title').forEach((el) => el.remove());
    links.destroy();
    // 连线也算碰撞体：备注气泡不能盖住子弹之间的箭头（实测比压住节点更常见）
    const linkBlockers = collectLinkPoints(linkSvg).map((p) => ({
      id: '__link', x: p.x - 2, y: p.y - 2, w: 4, h: 4,
    }));

    // 3) 展开态备注：只取选区内、逻辑展开、文本非空者；真值优先读 input.value
    const notes = [];
    scope.nodes.forEach((n) => {
      const text = noteTexts.has(n.id) ? String(noteTexts.get(n.id) || '') : '';
      if (!text.trim()) return;
      notes.push({ id: n.id, text: truncate(text, NOTE_MAX), node: n, geo: geos.get(n.id) });
    });
    noteCount = notes.length;

    const useBubbles = noteCount > 0 && noteCount <= BUBBLE_MAX;
    const bubbleEls = [];
    if (useBubbles) {
      // 视口向下多留 300px，使备注稳定贴在节点下方，避免与 UI 的「翻上」在导出里漂移
      const vp = {
        left: minX, top: minY, right: maxX, bottom: maxY + 300,
        clientWidth: maxX - minX, clientHeight: maxY - minY + 300,
      };
      notes.forEach((note) => {
        const bubble = document.createElement('div');
        bubble.className = 'mm-x-note';
        const body = document.createElement('div');
        body.textContent = note.text;
        bubble.appendChild(body);
        const rawW = Math.min(320, Math.max(240, note.geo.w || 0));
        // 与 noteCardBox 内部的窄画布夹紧保持同一口径，避免碰撞盒比实际卡片窄
        const styleW = vp.clientWidth ? Math.min(rawW, Math.max(160, vp.clientWidth - 16)) : rawW;
        bubble.style.width = styleW + 'px';
        noteLayer.appendChild(bubble);
        bubbleEls.push({ el: bubble, note });
      });
      // 先按共享口径贴节点，再做一次轻量避让；只挪气泡，不动节点坐标
      const boxes = bubbleEls.map(({ el, note }) => {
        const h = el.offsetHeight || Math.min(260, 28 + Math.ceil(note.text.length / 18) * 20);
        const pos = noteCardBox({
          left: note.geo.x, top: note.geo.y, width: note.geo.w, height: note.geo.h,
        }, vp, parseFloat(el.style.width) || 240, h);
        return {
          id: note.id, left: pos.left, top: pos.top, side: pos.side,
          width: pos.width, height: h, caretX: pos.caretX,
        };
      });
      const settled = avoidBubbleOverlaps(boxes,
        scope.nodes.map((n) => geos.get(n.id)).concat(linkBlockers));
      settled.forEach((box, i) => {
        const el = bubbleEls[i].el;
        el.style.left = Math.round(box.left) + 'px';
        el.style.top = Math.round(box.top) + 'px';
        el.style.setProperty('--caret-x', Math.round(box.caretX) + 'px');
        el.dataset.side = box.side || 'below';
        minX = Math.min(minX, box.left);
        minY = Math.min(minY, box.top);
        maxX = Math.max(maxX, box.left + box.width);
        maxY = Math.max(maxY, box.top + box.height);
      });
      bubbleCount = notes.length;
    } else if (noteCount > BUBBLE_MAX) {
      const list = document.createElement('div');
      list.className = 'mm-x-notes-list';
      const ordered = notes.slice().sort((a, b) =>
        ((a.geo && a.geo.y) || 0) - ((b.geo && b.geo.y) || 0) ||
        ((a.geo && a.geo.x) || 0) - ((b.geo && b.geo.x) || 0));
      ordered.slice(0, LIST_MAX).forEach((note) => {
        const row = document.createElement('div');
        row.className = 'mm-x-notes-list-item';
        row.textContent = truncate(note.node.text, 18) + '：' + truncate(note.text, LIST_NOTE_MAX);
        list.appendChild(row);
      });
      if (ordered.length > LIST_MAX) {
        const row = document.createElement('div');
        row.className = 'mm-x-notes-list-item';
        row.textContent = '其余 ' + (ordered.length - LIST_MAX) + ' 条笔记见原文';
        list.appendChild(row);
      }
      listH = 16 + Math.min(ordered.length, LIST_MAX + 1) * 22;
      list.style.height = listH + 'px';
      frame.appendChild(list);
    }

    // 4) 装裱尺寸与画布平移：节点保持原世界坐标，只移动画布，连线天然对齐
    const stageW = Math.max(320, Math.round(maxX - minX + GRAPH_PAD * 2));
    const stageH = Math.max(180, Math.round(maxY - minY + GRAPH_PAD * 2));
    const frameW = stageW + FRAME_PAD * 2;
    const frameH = HEAD_H + stageH + listH + FOOT_H;
    const totalW = frameW + CARD_MARGIN * 2;
    const totalH = frameH + CARD_MARGIN * 2;
    frame.style.left = CARD_MARGIN + 'px';
    frame.style.top = CARD_MARGIN + 'px';
    frame.style.width = frameW + 'px';
    frame.style.height = frameH + 'px';
    wrap.style.width = totalW + 'px';
    wrap.style.height = totalH + 'px';
    stage.style.left = FRAME_PAD + 'px';
    stage.style.top = HEAD_H + 'px';
    stage.style.width = stageW + 'px';
    stage.style.height = stageH + 'px';
    canvas.style.transform = 'translate(' + Math.round(GRAPH_PAD - minX) + 'px,' +
      Math.round(GRAPH_PAD - minY) + 'px)';

    const lastList = frame.querySelector('.mm-x-notes-list');
    if (lastList) {
      lastList.style.left = FRAME_PAD + 'px';
      lastList.style.top = (HEAD_H + stageH) + 'px';
      lastList.style.width = stageW + 'px';
    }
    const foot = document.createElement('div');
    foot.className = 'mm-x-foot';
    foot.style.top = (HEAD_H + stageH + listH) + 'px';
    foot.style.height = FOOT_H + 'px';
    foot.appendChild(textEl('mm-x-foot-label',
      '思维子弹 · ' + scope.nodes.length + ' 颗子弹 / ' + scope.links.length + ' 条连线 · 竹林修仙传'));
    foot.appendChild(dateEl);
    frame.appendChild(foot);
    titleText = title;

    return {
      wrap, width: totalW, height: totalH,
      scope, noteCount, bubbleCount, title: titleText,
    };
  } finally {
    probe.remove();
  }
};

/** 分享卡固定浅色：强制去掉宿主的 dark/theme-dark，
 *  让文字、连线、备注气泡等变量也走浅色，而不是只把底色刷白。 */
const lightHostCls = () => {
  const sr = typeof getShadowRoot === 'function' ? getShadowRoot() : null;
  const host = sr && sr.host;
  if (!host) return '';
  return Array.from(host.classList)
    .filter((c) => c !== 'bamboo-shadow-host' && c !== 'dark' && c !== 'theme-dark')
    .join(' ');
};

/** 生成分享卡 PNG 的纯 base64 */
export const renderMindmapPng = async (input, opts) => {
  const snap = buildMindmapSnapshot(input);
  return renderForeignObjectPng(snap.wrap, {
    scale: (opts && opts.scale) || 2,
    width: snap.width,
    height: snap.height,
    extraCss: MM_EXPORT_CSS,
    hostCls: lightHostCls(),
  });
};
