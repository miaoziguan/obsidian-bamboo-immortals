/**
 * docGallery.js — 画布级「文件组画廊」渲染与矢量缩略图
 *
 * 形态对齐画布画廊类工具：响应式网格（宽画布自然 5 列），每格 =
 * 底部钉住出纸口风格之外的一种「按内容找组」视图：柔和底色的画布矢量缩略图
 * + 组名 + 相对时间 + 当前组高亮，末尾虚线「＋ 新项目」。
 *
 * 缩略图用纯 SVG 几何元素（卡片矩形 + 连线 + 文本占位条）而非逐组截图：
 * 不切组、不触发画布渲染、不扰动当前选中与视口，成本 O(元素数)。
 * 只插入自己生成的数字与常量色值，绝不把用户文本写进 SVG，避免 XSS。
 */

import { ICON_GRID, ICON_LIST, ICON_CLOSE } from './twConfig.js';
import { fuzzyScore } from '../../utils/cardSearch.js';
import { SearchBar } from '../../utils/searchBar.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 预览底色档位数：6 档（色相偏移与明度阶梯都在 notes.css 的 .tw-doc-thumb[data-tier] 里定义）。
 *  JS 只按组 id 稳定 hash 出「档位号」，不存任何色值 —— 色板唯一真源在 CSS，
 *  换主题色相 / 明度 / 暗色时整屏自动跟随，不会出现 JS 与 CSS 各存一份色而说谎。 */
const TIER_COUNT = 6;

function paletteFor(id) {
  const s = String(id || '');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return { tier: (h % TIER_COUNT) + 1 };
}

/** 接受 paletteFor 返回的 {tier} 或直接档位号；非法值回落 1 档 */
function tierOf(palette) {
  const n = (palette && typeof palette === 'object') ? palette.tier : palette;
  const t = Number(n);
  return (t >= 1 && t <= TIER_COUNT) ? Math.round(t) : 1;
}

/** 用户自选色三档（常驻快捷色点）：值即 CSS data-doc-color，色相在 notes.css 定义 */
const DOC_COLORS = [
  { key: 'high', label: '高', cls: 'is-high' },
  { key: 'medium', label: '中', cls: 'is-medium' },
  { key: 'low', label: '低', cls: 'is-low' },
];

/** 取某组已保存的自选色；非法/缺省返回空串（回落主题派生档） */
function docColorOf(colors, id) {
  const c = colors && typeof colors === 'object' ? colors[id] : '';
  return (c === 'high' || c === 'medium' || c === 'low') ? c : '';
}

/** 相对时间（组列表已按 updatedAt 倒序）：刚刚 / N 分钟前 / N 天前 / 上个月 */
function relativeTime(ts, now) {
  const n = Number(ts) || 0;
  if (!n) return '';
  const diff = Math.max(0, (now == null ? Date.now() : now) - n);
  const MIN = 60000, HOUR = 3600000, DAY = 86400000;
  if (diff < MIN) return '刚刚';
  if (diff < HOUR) return Math.floor(diff / MIN) + ' 分钟前';
  if (diff < DAY) return Math.floor(diff / HOUR) + ' 小时前';
  if (diff < 2 * DAY) return '昨天';
  if (diff < 30 * DAY) return Math.floor(diff / DAY) + ' 天前';
  if (diff < 365 * DAY) {
    const mo = Math.floor(diff / (30 * DAY));
    return mo >= 2 ? (mo + ' 个月前') : '上个月';
  }
  return new Date(n).toISOString().slice(0, 10);
}

function svgEl(tag, attrs) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) e.setAttribute(k, String(attrs[k]));
  return e;
}

/** 组的轻量矢量缩略图：视口 160×110，留白居中，按比例缩放卡片与连线 */
function thumbSvg(kind, doc, palette) {
  const tier = tierOf(palette);
  const d = doc || {};
  const items = [];
  let links = [];
  if (kind === 'mindmap') {
    (Array.isArray(d.nodes) ? d.nodes : []).forEach((n) => {
      if (!n) return;
      items.push({
        id: n.id, x: Number(n.x) || 0, y: Number(n.y) || 0,
        w: 150, h: 52, text: String(n.text || ''),
      });
    });
    links = Array.isArray(d.links) ? d.links : [];
  } else {
    (Array.isArray(d.notes) ? d.notes : []).forEach((n) => {
      if (!n) return;
      items.push({
        id: n.id, x: Number(n.x) || 0, y: Number(n.y) || 0,
        w: 340 * (Number(n.paperW) || 1), h: 200,
        text: String(n.text || ''),
      });
    });
    links = Array.isArray(d.links) ? d.links : [];
  }
  const VB_W = 160, VB_H = 110, PAD = 8;
  const svg = svgEl('svg', {
    viewBox: '0 0 ' + VB_W + ' ' + VB_H,
    preserveAspectRatio: 'xMidYMid meet',
    'aria-hidden': 'true',
    class: 'tw-doc-thumb-svg',
    'data-tier': tier,
  });
  svg.appendChild(svgEl('rect', { x: 0, y: 0, width: VB_W, height: VB_H, class: 'tw-doc-thumb-bg' }));
  if (!items.length) return svg;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  items.forEach((it) => {
    minX = Math.min(minX, it.x); minY = Math.min(minY, it.y);
    maxX = Math.max(maxX, it.x + it.w); maxY = Math.max(maxY, it.y + it.h);
  });
  const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
  const scale = Math.min((VB_W - PAD * 2) / bw, (VB_H - PAD * 2) / bh);
  const ox = (VB_W - bw * scale) / 2 - minX * scale;
  const oy = (VB_H - bh * scale) / 2 - minY * scale;
  const X = (x) => Math.round((x * scale + ox) * 10) / 10;
  const Y = (y) => Math.round((y * scale + oy) * 10) / 10;
  const W = (w) => Math.max(1.5, Math.round(w * scale * 10) / 10);
  const H = (h) => Math.max(1.5, Math.round(h * scale * 10) / 10);
  const byId = new Map(items.map((it) => [String(it.id), it]));

  // 连线先画，压在卡片下方
  links.forEach((l) => {
    const a = byId.get(String(l && l.from)), b = byId.get(String(l && l.to));
    if (!a || !b) return;
    svg.appendChild(svgEl('line', {
      x1: X(a.x + a.w / 2), y1: Y(a.y + a.h / 2),
      x2: X(b.x + b.w / 2), y2: Y(b.y + b.h / 2),
      class: 'tw-doc-thumb-line', 'stroke-width': 0.8, 'stroke-opacity': 0.75,
    }));
  });
  items.forEach((it) => {
    const x = X(it.x), y = Y(it.y), w = W(it.w), h = H(it.h);
    svg.appendChild(svgEl('rect', {
      x, y, width: w, height: h, rx: Math.min(2.5, h / 6),
      class: 'tw-doc-thumb-card', 'stroke-width': 0.6, 'stroke-opacity': 0.5,
    }));
    // 文本占位条：只按文本长度决定条数，绝不把用户文本写进 SVG
    const lines = Math.min(3, Math.max(1, Math.ceil(it.text.length / 14)));
    const barH = Math.max(1, Math.min(1.6, h / 14));
    const gap = Math.max(1.4, barH * 1.8);
    const innerW = Math.max(1, w - 4);
    for (let i = 0; i < lines && (i + 1) * gap + barH < h - 2; i++) {
      svg.appendChild(svgEl('rect', {
        x: x + 2, y: y + 2 + i * gap,
        width: Math.round(innerW * (i === lines - 1 ? 0.6 : 0.82) * 10) / 10,
        height: barH, rx: barH / 2, class: 'tw-doc-thumb-ink',
      }));
    }
  });
  return svg;
}

/** 缩略图视觉签名：只投影 thumbSvg 实际画出来的东西（卡片矩形/占位条/连线），
 *  文本内容变化若不改变占位条数（同长度），签名不变 —— 正好与视觉一致。
 *  空文档与 null 统一为 'empty'（占位底与空内容图视觉相同），避免占位→空图的多余替换。 */
function thumbSig(kind, doc) {
  const d = doc;
  const items = d ? (kind === 'mindmap'
    ? (Array.isArray(d.nodes) ? d.nodes : [])
    : (Array.isArray(d.notes) ? d.notes : [])) : [];
  const links = (d && Array.isArray(d.links)) ? d.links : [];
  if (!items.length) return 'empty';
  let s = items.length + '|' + links.length;
  for (let i = 0; i < items.length; i++) {
    const n = items[i] || {};
    s += '|' + (n.id == null ? '' : String(n.id)) + ',' + (Math.round(Number(n.x) || 0))
      + ',' + (Math.round(Number(n.y) || 0)) + ',' + (kind === 'mindmap' ? 150 : 340 * (Number(n.paperW) || 1))
      + ',' + String(n.text || '').length;
  }
  for (let i = 0; i < links.length; i++) {
    const l = links[i] || {};
    s += '|' + (l.from == null ? '' : String(l.from)) + '>' + (l.to == null ? '' : String(l.to));
  }
  return s;
}

/** 组名模糊过滤：复用 cardSearch.js 的模糊打分（词首/连续命中加权），保持命中分降序；
 *  测试环境未注入 fuzzyScore 时回退大小写不敏感子串匹配。 */
function filterGroups(groups, query) {
  const q = String(query == null ? '' : query).trim();
  const list = Array.isArray(groups) ? groups : [];
  if (!q) return list;
  if (typeof fuzzyScore === 'function') {
    return list
      .map((g, i) => ({ g, i, s: fuzzyScore(String((g && g.title) || ''), q) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => (b.s - a.s) || (a.i - b.i))
      .map((x) => x.g);
  }
  const lower = q.toLowerCase();
  return list.filter((g) => String((g && g.title) || '').toLowerCase().includes(lower));
}

/** 构建画布画廊 DOM；交互全部由调用方回调注入，避免与宿主状态耦合 */
function buildGallery(o) {
  const groups = Array.isArray(o.groups) ? o.groups : [];
  const docs = o.docs || new Map();
  const curId = o.curId;
  const kind = o.kind;
  const root = document.createElement('div');
  root.className = 'tw-doc-gallery';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', o.headText || '文件组画廊');
  root.addEventListener('pointerdown', (e) => e.stopPropagation());
  root.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

  const head = document.createElement('div');
  head.className = 'tw-doc-gallery-head';
  const title = document.createElement('div');
  title.className = 'tw-doc-gallery-title';
  const t1 = document.createElement('span');
  t1.className = 'bm-market-title tw-doc-title';
  t1.textContent = o.headText || '文件组';
  const t2 = document.createElement('span');
  t2.className = 'tw-doc-count';
  t2.textContent = String(groups.length);
  title.appendChild(t1); title.appendChild(t2);
  // 与横向素材货架同一表达：⌕ 在头部左侧标题胶囊内，点击后在下方流内展开搜索条（常量 HTML）
  title.insertAdjacentHTML('beforeend', SearchBar.buttonHtml('bm-market-search-toggle'));
  head.appendChild(title);

  const tools = document.createElement('div');
  tools.className = 'tw-doc-gallery-tools';
  // 视图图标与工具栏同一套描边 SVG（网格 = 画廊、列表 = 右侧抽屉），不再用 ▦ / ☰ 字符
  [
    { view: 'gallery', icon: ICON_GRID, title: '画廊视图（画布网格）' },
    { view: 'list', icon: ICON_LIST, title: '列表视图（右侧抽屉）' },
  ].forEach((v) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tw-doc-view-btn' + (o.view === v.view ? ' is-on' : '');
    b.dataset.view = v.view;
    b.title = v.title;
    b.setAttribute('aria-label', v.title);
    b.innerHTML = v.icon;   // 常量 SVG，不含任何用户数据
    b.addEventListener('click', (e) => { e.stopPropagation(); if (o.onView) o.onView(v.view); });
    tools.appendChild(b);
  });
  if (o.hasCustomOrder && typeof o.onResetOrder === 'function') {
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'tw-doc-order-reset';
    reset.title = '恢复默认排序（按最近修改时间）';
    reset.setAttribute('aria-label', '恢复默认排序');
    reset.textContent = '↺';
    reset.addEventListener('click', (e) => { e.stopPropagation(); o.onResetOrder(kind); });
    tools.appendChild(reset);
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'bm-market-close tw-doc-close';
  close.setAttribute('aria-label', '收起文件组');
  close.title = '收起';
  close.innerHTML = ICON_CLOSE;   // 常量 SVG，与其余头部图标同族
  close.addEventListener('click', (e) => { e.stopPropagation(); if (o.onClose) o.onClose(); });
  tools.appendChild(close);
  head.appendChild(tools);
  root.appendChild(head);
  // 搜索条在头行下方占一行（默认收起，由头部 ⌕ 展开；与横向素材货架一致）
  root.insertAdjacentHTML('beforeend',
    SearchBar.barHtml({
      label: '搜索文件组', placeholder: '搜索文件组…', cls: 'tw-doc-searchbar', showCount: true,
    }));

  const body = document.createElement('div');
  body.className = 'bm-market-body tw-doc-gallery-body';
  const grid = document.createElement('div');
  grid.className = 'tw-doc-gallery-grid';
  let reorderDragId = null;
  const colors = (o.colors && typeof o.colors === 'object') ? o.colors : {};
  if (!groups.length && o.query) {
    const empty = document.createElement('div');
    empty.className = 'tw-doc-empty market-empty';
    empty.textContent = '没有匹配的文件组';
    grid.appendChild(empty);
  }
  groups.forEach((g) => {
    const card = document.createElement('div');
    card.className = 'tw-doc-card' + (g.id === curId ? ' is-on' : '');
    card.dataset.id = g.id;
    const color = docColorOf(colors, g.id);
    if (color) card.dataset.docColor = color;
    const thumb = document.createElement('div');
    const tier = paletteFor(g.id).tier;
    thumb.className = 'tw-doc-thumb';
    thumb.dataset.tier = String(tier);
    thumb.appendChild(thumbSvg(kind, docs.get(g.id), tier));
    // 常驻三色快捷点（高/中/低）：点选着色，再点当前色取消回主题派生档
    const picker = document.createElement('span');
    picker.className = 'tw-doc-colors';
    DOC_COLORS.forEach((c) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'tw-doc-color-btn ' + c.cls + (color === c.key ? ' is-on' : '');
      dot.dataset.color = c.key;
      const title = (color === c.key ? '取消' : '标记为') + c.label + '优先级';
      dot.title = title;
      dot.setAttribute('aria-label', title);
      dot.setAttribute('aria-pressed', String(color === c.key));
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        if (typeof o.onSetColor === 'function') o.onSetColor(kind, g.id, color === c.key ? '' : c.key);
      });
      picker.appendChild(dot);
    });
    thumb.appendChild(picker);
    card.appendChild(thumb);

    const meta = document.createElement('div');
    meta.className = 'tw-doc-card-meta';
    const name = document.createElement('button');
    name.type = 'button';
    name.className = 'tw-doc-card-name';
    name.textContent = g.title || o.fallback || '未命名';
    name.title = '单击切换组';
    name.addEventListener('click', () => { if (o.onSwitchGroup) o.onSwitchGroup(kind, g.id); });
    meta.appendChild(name);
    const time = document.createElement('span');
    time.className = 'tw-doc-card-time';
    time.textContent = relativeTime(g.updatedAt);
    meta.appendChild(time);
    const acts = document.createElement('span');
    acts.className = 'tw-doc-card-acts';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'tw-doc-edit';
    edit.title = '重命名该组';
    edit.textContent = '✎';
    edit.addEventListener('click', (e) => { e.stopPropagation(); if (o.onRename) o.onRename(kind, g.id, name); });
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'tw-doc-del';
    del.title = '删除该组';
    del.textContent = '✕';
    del.addEventListener('click', (e) => { e.stopPropagation(); if (o.onDelete) o.onDelete(kind, g.id, g.title); });
    acts.appendChild(edit); acts.appendChild(del);
    meta.appendChild(acts);
    card.appendChild(meta);
    // 整卡点击亦可切换，操作按钮已 stopPropagation
    card.addEventListener('click', (e) => {
      if (e.target.closest && e.target.closest('button')) return;
      if (o.onSwitchGroup) o.onSwitchGroup(kind, g.id);
    });
    // 拖拽排序（自定义顺序）：拖到另一张卡上即移到其位置；排序规则由回调层持久化
    if (typeof o.onReorder === 'function') {
      card.draggable = true;
      card.addEventListener('dragstart', (e) => {
        if (e.target && e.target.closest && e.target.closest('button')) { e.preventDefault(); return; }
        reorderDragId = g.id;
        card.classList.add('is-dragging');
        try {
          e.dataTransfer.setData('text/plain', JSON.stringify({ reorderDoc: g.id }));
          e.dataTransfer.effectAllowed = 'copyMove';
          e.dataTransfer.dropEffect = 'move';
        } catch (_) { /* 忽略 */ }
      });
      card.addEventListener('dragend', () => {
        card.classList.remove('is-dragging');
        grid.querySelectorAll('.is-drop-target').forEach((n) => n.classList.remove('is-drop-target'));
        reorderDragId = null;
      });
      card.addEventListener('dragover', (e) => {
        if (!reorderDragId || reorderDragId === g.id) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        card.classList.add('is-drop-target');
      });
      card.addEventListener('dragleave', () => card.classList.remove('is-drop-target'));
      card.addEventListener('drop', (e) => {
        if (!reorderDragId || reorderDragId === g.id) return;
        e.preventDefault();
        e.stopPropagation();
        card.classList.remove('is-drop-target');
        const ids = groups.map((x) => x.id);
        const from = ids.indexOf(reorderDragId);
        const to = ids.indexOf(g.id);
        if (from < 0 || to < 0 || from === to) return;
        const next = ids.filter((x) => x !== reorderDragId);
        const ti = next.indexOf(g.id);
        next.splice(from < to ? ti + 1 : ti, 0, reorderDragId);
        o.onReorder(kind, next);
      });
    }
    grid.appendChild(card);
  });
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'tw-doc-card-new';
  const plus = document.createElement('span');
  plus.className = 'tw-doc-card-new-plus';
  plus.textContent = '＋';
  const label = document.createElement('span');
  label.className = 'tw-doc-card-new-label';
  label.textContent = '新项目';
  add.appendChild(plus); add.appendChild(label);
  add.addEventListener('click', () => { if (o.onCreate) o.onCreate(kind); });
  grid.appendChild(add);
  body.appendChild(grid);
  root.appendChild(body);
  return { el: root, body, search: root.querySelector('.tw-doc-searchbar') };
}

export const DocGallery = {
  paletteFor, relativeTime, thumbSvg, thumbSig, buildGallery, filterGroups,
  DOC_COLORS, docColorOf,
};
