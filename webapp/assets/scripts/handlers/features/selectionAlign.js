/**
 * selectionAlign — 多选卡片「一键对齐」五项动作（选区浮动条菜单）。
 *
 * 五种动作都是对「当前选中卡片集合」的一次性、可预测重排，与磁吸网格互补：
 * 即使网格吸附开着，点「左对齐」也严格对齐到组内基准，不被网格拽偏。
 *   · left        左对齐：所有卡 x = min(x)，y 不变
 *   · right       右对齐：所有卡右边缘 = max(x + w)，y 不变
 *   · top         顶对齐：所有卡 y = min(y)，x 不变
 *   · hdistribute 水平等距：按 x 排序，最左/最右不动，中间等分间距，y 不变
 *   · vdistribute 垂直等距：按 y 排序，最上/最下不动，中间等分间距，x 不变
 *
 * 宽度口径：w 取 _geo 缓存（ViewportCuller.measureCard 的 offsetWidth）或 el.offsetWidth，
 * 即含 --tw-card-zoom 的版面宽度；旋转是 CSS transform，与 left/top 同口径按未旋转版面盒对齐，
 * 保证五项动作共用一套几何、不互相打架。
 *
 * 只作用于卡片（.tw-card），贴纸不参与（与合并/连线同口径，避免依附贴纸错位）。
 * 提交与 selectionScale.commit 同构：一次 _undoStack.push() + 单趟 WritingDoc.setTransforms
 * + 两趟 DOM（先集中写 left/top 并失效几何，再统一刷新连线与落盘）。
 */
import { WritingDoc } from './writingDoc.js';

export const SelectionAlign = {
  /** 纯几何：cards = [{id, x, y}] → Map<id, {x, y}>（已取整）。 */
  compute(cards, kind) {
    const out = new Map();
    const arr = (cards || []).filter((c) => c && c.id);
    if (arr.length < 2) return out;
    const num = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };
    if (kind === 'left') {
      const x = Math.round(Math.min(...arr.map((c) => num(c.x))));
      arr.forEach((c) => out.set(c.id, { x, y: Math.round(num(c.y)) }));
    } else if (kind === 'right') {
      const right = Math.max(...arr.map((c) => num(c.x) + num(c.w)));
      arr.forEach((c) => out.set(c.id, { x: Math.round(right - num(c.w)), y: Math.round(num(c.y)) }));
    } else if (kind === 'top') {
      const y = Math.round(Math.min(...arr.map((c) => num(c.y))));
      arr.forEach((c) => out.set(c.id, { x: Math.round(num(c.x)), y }));
    } else if (kind === 'hdistribute' || kind === 'vdistribute') {
      const horiz = kind === 'hdistribute';
      const key = horiz ? 'x' : 'y';
      const sorted = arr.slice().sort((a, b) => num(a[key]) - num(b[key]));
      const first = num(sorted[0][key]);
      const last = num(sorted[sorted.length - 1][key]);
      const span = last - first;
      const n = sorted.length;
      sorted.forEach((c, i) => {
        const v = Math.round(first + (span * i) / (n - 1));
        out.set(c.id, horiz
          ? { x: v, y: Math.round(num(c.y)) }
          : { x: Math.round(num(c.x)), y: v });
      });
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
