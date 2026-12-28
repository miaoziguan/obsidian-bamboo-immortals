/**
 * selectionAlign — 多选卡片「一键对齐」九项动作（选区浮动条菜单，语义对标 Obsidian Canvas Align）。
 *
 * 九项都是对「当前选中卡片集合」的一次性、可预测重排，只改位置、不改尺寸与旋转，
 * 与磁吸网格互补：即使网格吸附开着，点「左对齐」也严格对齐到组内基准，不被网格拽偏。
 * 分组与 OB 中文界面一致：
 *   · 对齐   left 左对齐 / hcenter 水平居中 / right 右对齐
 *           top 顶端对齐 / vcenter 垂直居中 / bottom 底端对齐
 *   · 排布   row 按行排列 / col 按列排列 / grid 按网格排列（只动选中集，不改尺寸，
 *            与全画布尺寸归零的「一键排版」职责分离）
 *   · 分布   hdistribute 横向分布 / vdistribute 纵向分布（OB/Figma 口径：等分间隙，
 *            保留首尾卡外缘，各卡尺寸不变，相邻空隙相等）
 *
 * 宽度/高度口径：w/h 取 _geo 缓存（ViewportCuller.measureCard 的 offsetWidth/Height）
 * 或 el.offsetWidth/Height，即含 --tw-card-zoom 的版面盒；旋转是 CSS transform，
 * 按未旋转版面盒对齐，九项共用一套几何、不互相打架。
 *
 * 只作用于卡片（.tw-card），贴纸不参与（与合并/连线同口径，避免依附贴纸错位）。
 * 提交与 selectionScale.commit 同构：一次 _undoStack.push() + 单趟 WritingDoc.setTransforms
 * + 两趟 DOM（先集中写 left/top 并失效几何，再统一刷新连线与落盘）。
 */
import { WritingDoc } from './writingDoc.js';

const GAP = 24;   // 排布间距，与 24px 世界格同口径

export const SelectionAlign = {
  /** 纯几何：cards = [{id, x, y, w, h}] → Map<id, {x, y}>（已取整）。 */
  compute(cards, kind) {
    const out = new Map();
    const arr = (cards || []).filter((c) => c && c.id);
    if (arr.length < 2) return out;
    const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
    const W = (c) => num(c.w);
    const H = (c) => num(c.h);
    const minX = Math.min(...arr.map((c) => num(c.x)));
    const maxR = Math.max(...arr.map((c) => num(c.x) + W(c)));
    const minY = Math.min(...arr.map((c) => num(c.y)));
    const maxB = Math.max(...arr.map((c) => num(c.y) + H(c)));
    const cx = (minX + maxR) / 2;
    const cy = (minY + maxB) / 2;

    if (kind === 'left') {
      const x = Math.round(minX);
      arr.forEach((c) => out.set(c.id, { x, y: Math.round(num(c.y)) }));
    } else if (kind === 'hcenter') {
      arr.forEach((c) => out.set(c.id, { x: Math.round(cx - W(c) / 2), y: Math.round(num(c.y)) }));
    } else if (kind === 'right') {
      arr.forEach((c) => out.set(c.id, { x: Math.round(maxR - W(c)), y: Math.round(num(c.y)) }));
    } else if (kind === 'top') {
      const y = Math.round(minY);
      arr.forEach((c) => out.set(c.id, { x: Math.round(num(c.x)), y }));
    } else if (kind === 'vcenter') {
      arr.forEach((c) => out.set(c.id, { x: Math.round(num(c.x)), y: Math.round(cy - H(c) / 2) }));
    } else if (kind === 'bottom') {
      arr.forEach((c) => out.set(c.id, { x: Math.round(num(c.x)), y: Math.round(maxB - H(c)) }));
    } else if (kind === 'hdistribute' || kind === 'vdistribute') {
      // OB / Figma 口径：等分「间隙」而非等分坐标；首尾外缘不动，尺寸不变
      const horiz = kind === 'hdistribute';
      const key = horiz ? 'x' : 'y';
      const size = horiz ? W : H;
      const sorted = arr.slice().sort((a, b) => num(a[key]) - num(b[key]));
      const first = sorted[0], last = sorted[sorted.length - 1];
      const start = num(first[key]);
      const end = num(last[key]) + size(last);
      const sumSizes = sorted.reduce((s, c) => s + size(c), 0);
      const gap = (end - start - sumSizes) / (sorted.length - 1);
      let cursor = start;
      sorted.forEach((c, i) => {
        const v = i === sorted.length - 1 ? num(last[key]) : Math.round(cursor);
        out.set(c.id, horiz ? { x: v, y: Math.round(num(c.y)) } : { x: Math.round(num(c.x)), y: v });
        cursor += size(c) + gap;
      });
    } else if (kind === 'row') {
      const sorted = arr.slice().sort((a, b) => num(a.x) - num(b.x));
      const y = Math.round(minY);
      let x = minX;
      sorted.forEach((c) => {
        out.set(c.id, { x: Math.round(x), y });
        x += W(c) + GAP;
      });
    } else if (kind === 'col') {
      const sorted = arr.slice().sort((a, b) => num(a.y) - num(b.y));
      const x = Math.round(minX);
      let y = minY;
      sorted.forEach((c) => {
        out.set(c.id, { x, y: Math.round(y) });
        y += H(c) + GAP;
      });
    } else if (kind === 'grid') {
      // 按当前视觉顺序（先按 y 分行，行内按 x）重排成紧凑长方形网格，尺寸与旋转不变
      const cols = Math.max(1, Math.ceil(Math.sqrt(arr.length)));
      const rows = Math.ceil(arr.length / cols);
      const byY = arr.slice().sort((a, b) => num(a.y) - num(b.y) || num(a.x) - num(b.x));
      const bands = [];
      for (let r = 0; r < rows; r++) bands.push(byY.slice(r * cols, (r + 1) * cols));
      const colW = Array.from({ length: cols }, (_, c) => Math.max(1, ...bands.map((b) => (b[c] ? W(b[c]) : 0))));
      const rowH = bands.map((b) => Math.max(1, ...b.map((c) => H(c))));
      const colX = [];
      let accX = minX;
      for (let c = 0; c < cols; c++) { colX.push(accX); accX += colW[c] + GAP; }
      const rowY = [];
      let accY = minY;
      for (let r = 0; r < rows; r++) { rowY.push(accY); accY += rowH[r] + GAP; }
      bands.forEach((band, r) => band.forEach((c, k) => {
        out.set(c.id, { x: Math.round(colX[k]), y: Math.round(rowY[r]) });
      }));
    }
    return out;
  },

  /** 对当前统一选区中的卡片执行对齐；返回是否真的发生了模型变更。 */
  apply(ctx, kind) {
    const { ctrl } = ctx;
    if (!ctrl || !ctrl._canvas) return false;
    const sel = Array.from(ctrl._selected || []).filter((el) =>
      el && el.classList && el.dataset && el.dataset.id && !el.classList.contains('bm-sticker'));
    if (sel.length < 2) return false;
    const idx = new Map();
    (ctrl._notes || []).forEach((n) => { if (n && n.id) idx.set(n.id, n); });
    const cards = sel.map((el) => {
      const id = el.dataset.id;
      const n = idx.get(id);
      const g = ctrl._geo && typeof ctrl._geo.get === 'function' ? ctrl._geo.get(id) : null;
      return {
        id,
        el,
        x: n ? Number(n.x) || 0 : parseFloat(el.style.left) || 0,
        y: n ? Number(n.y) || 0 : parseFloat(el.style.top) || 0,
        w: (g && g.w) || el.offsetWidth || 0,
        h: (g && g.h) || el.offsetHeight || 0,
      };
    });
    const tr = this.compute(cards, kind);
    if (tr.size < 2) return false;
    let changed = false;
    cards.forEach((c) => {
      const p = tr.get(c.id);
      if (p && (p.x !== c.x || p.y !== c.y)) changed = true;
    });
    if (!changed) return false;

    if (ctrl._undoStack && typeof ctrl._undoStack.push === 'function') ctrl._undoStack.push();
    const modelTr = new Map();
    cards.forEach((c) => { const p = tr.get(c.id); if (p) modelTr.set(c.id, p); });
    ctrl._notes = WritingDoc.setTransforms(ctrl._notes, modelTr);
    // 第一趟：只写 left/top 与几何失效标记，不读布局
    cards.forEach((c) => {
      const p = tr.get(c.id);
      if (!p) return;
      c.el.style.left = p.x + 'px';
      c.el.style.top = p.y + 'px';
      if (typeof ctrl._invalidateGeo === 'function') ctrl._invalidateGeo(c.id);
    });
    if (ctrl._linkLayer && typeof ctrl._linkLayer.render === 'function') ctrl._linkLayer.render();
    else if (typeof ctrl._scheduleRenderLinks === 'function') ctrl._scheduleRenderLinks();
    if (typeof ctrl._flushSave === 'function') ctrl._flushSave();
    else if (typeof ctrl._scheduleSave === 'function') ctrl._scheduleSave();
    if (typeof ctrl._updateSelBar === 'function') ctrl._updateSelBar();
    // 选区框按解析坐标立即跟随：_geo 是合帧失效重测的，若等它会导致对齐后选框跳一帧回旧位
    // （与 selectionScale.commit 同口径）。必须放在 _updateSelBar 之后，避免被其 _updateSelBox 覆写。
    if (typeof ctrl._updateSelBoxAt === 'function') {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      cards.forEach((c) => {
        const p = tr.get(c.id);
        if (!p) return;
        const g = ctrl._geo && typeof ctrl._geo.get === 'function' ? ctrl._geo.get(c.id) : null;
        const w = (g && g.w) || c.el.offsetWidth || 0;
        const h = (g && g.h) || c.el.offsetHeight || 0;
        minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x + w); maxY = Math.max(maxY, p.y + h);
      });
      if (isFinite(minX)) ctrl._updateSelBoxAt({ minX, minY, maxX, maxY });
    }
    return true;
  },
};

if (typeof globalThis !== 'undefined') globalThis.SelectionAlign = SelectionAlign;
