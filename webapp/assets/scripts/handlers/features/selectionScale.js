/**
 * selectionScale — 多选整体等比缩放（选区包围盒四角手柄，便签档专属）。
 *
 * 行业形态对齐 Excalidraw / tldraw / Obsidian Canvas：
 *   · 多选 ≥2 项时只在「统一选区包围盒」上给 4 个角手柄，不给每项各画一套；
 *   · 拖角默认对角固定，按住 Alt/Option 改为绕选区中心；
 *   · 只做等比缩放（与单卡 --tw-card-zoom 的 scale 语义一致，无拉伸态）；
 *   · 旋转对象按旋转后 AABB 并入选区，角度各异自然退化为轴对齐（tldraw getSelectionPageBounds 口径）；
 *   · 全选区共用一个倍率 f，按最紧边界全局限幅 —— 到限幅时整组一起停，不产生相对漂移。
 *
 * 成员资格：
 *   · 便签卡（.tw-card）+ 自由贴纸（.bm-sticker 且无 parentId）；
 *   · 依附贴纸（rec.parentId）一律排除：它以卡宽 % / 卡字号 em 存坐标，随父卡自动缩放，
 *     再单独缩一次就是双重放大。
 *
 * 预览/提交分离：拖拽期只写 DOM 样式（不碰模型、不入撤销栈），松手时一次 _undoStack.push() +
 * 一次 WritingDoc.setTransforms（单趟 map）+ 一次落盘。连线端点读 offsetLeft/offsetWidth，
 * 故预览必须是真实布局（left/top + --tw-card-zoom）而非 CSS transform，否则拖拽中连线冻住。
 */
import { ZOOM_MIN, ZOOM_MAX } from './twConfig.js';
import { SnapResolver } from './snapResolver.js';
import { WritingDoc } from './writingDoc.js';
import { CanvasViewport } from '../../services/CanvasViewport.js';

const STICKER_MIN = 40;      // 与 materialMarket._makeStickerResizable 的下限一致
const MAX_FACTOR = 12;       // 无卡片参与时的增长护栏，避免自由贴纸拖出天文尺寸
const MIN_FACTOR = 0.05;
const MOVE_EPS = 3;          // 屏幕 px：低于此位移视为点按，不提交
const ZOOM_EPS = 1e-4;

let _activeCancel = null;

/** 旋转矩形的轴对齐包围盒（canvas 内容坐标）。rot 不传/0 时即原矩形。 */
function rectBounds(x, y, w, h, rot) {
  const a = (Number(rot) || 0) * Math.PI / 180;
  const c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  const cx = x + w / 2, cy = y + h / 2;
  const hw = (c * w + s * h) / 2;
  const hh = (s * w + c * h) / 2;
  return { minX: cx - hw, minY: cy - hh, maxX: cx + hw, maxY: cy + hh, cx, cy, w: hw * 2, h: hh * 2 };
}

function unionBounds(items) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  items.forEach((it) => {
    const b = rectBounds(it.x, it.y, it.w, it.h, it.rot);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  });
  return items.length ? { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 } : null;
}

/** 采集当前统一选区里的可缩放成员及其包围盒、全局合法倍率区间。 */
function collect(ctx) {
  const { ctrl } = ctx;
  const sel = ctrl._selected;
  if (!sel || sel.size < 2) return { items: [], bounds: null, fMin: 1, fMax: 1, canScale: false };
  const mm = ctrl._materialMarket || null;
  const noteById = new Map();
  (ctrl._notes || []).forEach((n) => { if (n && n.id) noteById.set(n.id, n); });
  const items = [];
  sel.forEach((el) => {
    if (!el || !el.classList) return;
    if (el.classList.contains('bm-sticker')) {
      const rec = mm && mm.recForEl ? mm.recForEl(el) : null;
      if (!rec || rec.parentId) return;    // 依附贴纸随父卡缩放，跳过
      items.push({
        kind: 'sticker', el, rec,
        x: Number(rec.x) || 0, y: Number(rec.y) || 0,
        w: Number(rec.w) || 120, h: Number(rec.h) || 120,
        rot: Number(rec.rot) || 0,
      });
    } else if (el.classList.contains('tw-card') && el.dataset && el.dataset.id) {
      const id = el.dataset.id;
      const note = noteById.get(id);
      const g = ctrl._geo && ctrl._geo.get ? ctrl._geo.get(id) : null;
      const zoom = Number(note && note.zoom) || Number(el.dataset.zoom) || 1;
      items.push({
        kind: 'card', el, id, zoom,
        x: g ? g.x : (parseFloat(el.style.left) || 0),
        y: g ? g.y : (parseFloat(el.style.top) || 0),
        w: g ? g.w : (el.offsetWidth || 340),
        h: g ? g.h : (el.offsetHeight || 200),
        rot: Number(g && g.rot) || Number(el.dataset.rot) || 0,
      });
    }
  });
  const bounds = unionBounds(items);
  let fMin = MIN_FACTOR, fMax = MAX_FACTOR;
  items.forEach((it) => {
    if (it.kind === 'card') {
      fMin = Math.max(fMin, (ZOOM_MIN || 0.6) / it.zoom);
      fMax = Math.min(fMax, (ZOOM_MAX || 2.4) / it.zoom);
    } else {
      fMin = Math.max(fMin, STICKER_MIN / Math.max(1, it.w), STICKER_MIN / Math.max(1, it.h));
    }
  });
  const canScale = !!bounds && items.length > 0 && bounds.w > 0.5 && bounds.h > 0.5 && fMax > fMin + ZOOM_EPS;
  return { items, bounds, fMin, fMax, canScale };
}

/** 四角坐标与对角锚点。 */
function cornerOf(b, corner) {
  if (corner === 'nw') return { x: b.minX, y: b.minY };
  if (corner === 'ne') return { x: b.maxX, y: b.minY };
  if (corner === 'sw') return { x: b.minX, y: b.maxY };
  return { x: b.maxX, y: b.maxY };          // se
}
function oppositeOf(corner) {
  return { nw: 'se', ne: 'sw', sw: 'ne', se: 'nw' }[corner] || 'nw';
}
function anchorOf(b, corner, fromCenter) {
  return fromCenter ? { x: b.cx, y: b.cy } : cornerOf(b, oppositeOf(corner));
}

/** 指针沿「锚点 → 起手拖动角」对角线投影得到的等比倍率。 */
function factorOf(anchor, dragged, p) {
  const dx = dragged.x - anchor.x, dy = dragged.y - anchor.y;
  const denom = dx * dx + dy * dy;
  if (denom < 1) return 1;
  return ((p.x - anchor.x) * dx + (p.y - anchor.y) * dy) / denom;
}

function clampFactor(f, fMin, fMax) {
  return Math.min(fMax, Math.max(fMin, f));
}

/** 单项在锚点 A、倍率 f 下的目标几何。旋转角保持不变。 */
function mapItem(it, anchor, f) {
  const x = anchor.x + (it.x - anchor.x) * f;
  const y = anchor.y + (it.y - anchor.y) * f;
  return it.kind === 'card'
    ? { x, y, zoom: it.zoom * f }
    : { x, y, w: it.w * f, h: it.h * f };
}

function scaleBounds(b, anchor, f) {
  return {
    minX: anchor.x + (b.minX - anchor.x) * f,
    minY: anchor.y + (b.minY - anchor.y) * f,
    maxX: anchor.x + (b.maxX - anchor.x) * f,
    maxY: anchor.y + (b.maxY - anchor.y) * f,
  };
}

function saveOrig(items) {
  items.forEach((it) => {
    const s = it.el.style;
    it.orig = it.kind === 'card'
      ? { left: s.left, top: s.top, zoom: s.getPropertyValue('--tw-card-zoom') }
      : { left: s.left, top: s.top, width: s.width, height: s.height };
  });
}

function applyPreview(items, anchor, f, ctrl) {
  items.forEach((it) => {
    const m = mapItem(it, anchor, f);
    const s = it.el.style;
    s.left = m.x + 'px';
    s.top = m.y + 'px';
    if (it.kind === 'card') {
      const z = typeof ctrl._clampZoom === 'function' ? ctrl._clampZoom(m.zoom) : (Math.min(2.4, Math.max(0.6, m.zoom)));
      s.setProperty('--tw-card-zoom', z.toFixed(3));
    } else {
      s.width = Math.max(1, m.w) + 'px';
      s.height = Math.max(1, m.h) + 'px';
    }
  });
  if (ctrl._linkLayer && typeof ctrl._linkLayer.render === 'function') ctrl._linkLayer.render();
}

function restorePreview(items, ctrl) {
  items.forEach((it) => {
    const s = it.el.style, o = it.orig;
    if (!o) return;
    s.left = o.left; s.top = o.top;
    if (it.kind === 'card') {
      if (o.zoom) s.setProperty('--tw-card-zoom', o.zoom);
      else s.removeProperty('--tw-card-zoom');
    } else {
      s.width = o.width; s.height = o.height;
      it.el.classList.remove('dragging');
    }
  });
  if (ctrl._linkLayer && typeof ctrl._linkLayer.render === 'function') ctrl._linkLayer.render();
}

/** 松手提交：一次撤销快照 + 单趟模型写 + 逐卡 DOM 同步 + 贴纸/便签各自落盘。 */
function commit(ctx, snap, anchor, f) {
  const { ctrl } = ctx;
  const { items, bounds } = snap;
  if (ctrl._undoStack && typeof ctrl._undoStack.push === 'function') ctrl._undoStack.push();

  const tr = new Map();
  const cards = [];
  items.forEach((it) => {
    const m = mapItem(it, anchor, f);
    if (it.kind === 'card') {
      cards.push({ it, m });
      tr.set(it.id, m);
    }
  });
  ctrl._notes = WritingDoc.setTransforms(ctrl._notes, tr);
  // 【两趟】第一趟集中写位置（零读），第二趟批量写缩放变量并统一 fitCardText，
  // 避免「逐卡写 → 逐卡读 scrollHeight」造成 N 次强制回流（与 selectInRect 同策略）。
  const entries = [];
  cards.forEach(({ it }) => {
    const t = tr.get(it.id);
    it.el.style.left = t.x + 'px';
    it.el.style.top = t.y + 'px';
    entries.push({ card: it.el, zoom: t.zoom });
  });
  if (entries.length && typeof ctrl._applyZoomDomBatch === 'function') ctrl._applyZoomDomBatch(entries);
  else entries.forEach(({ card, zoom }) => {
    if (typeof ctrl._applyZoomDom === 'function') ctrl._applyZoomDom(card, zoom);
    else {
      card.dataset.zoom = String(zoom);
      card.style.setProperty('--tw-card-zoom', String(zoom));
    }
  });
  const mm = ctrl._materialMarket || null;
  let stickerChanged = false;
  items.forEach((it) => {
    if (it.kind !== 'sticker') return;
    const m = mapItem(it, anchor, f);
    it.rec.x = m.x; it.rec.y = m.y;
    it.rec.w = Math.round(m.w); it.rec.h = Math.round(m.h);
    if (mm && typeof mm._applyStickerBox === 'function') mm._applyStickerBox(it.rec);
    it.el.classList.remove('dragging');
    stickerChanged = true;
  });
  ctrl._scheduleRenderLinks && ctrl._scheduleRenderLinks();
  if (stickerChanged && mm && typeof mm._saveStickers === 'function') mm._saveStickers();
  if (typeof ctrl._flushSave === 'function') ctrl._flushSave();
  else if (typeof ctrl._scheduleSave === 'function') ctrl._scheduleSave();
  // 几何缓存由 _invalidateGeo 合帧重测；选区框按解析值跟随，避免读旧 _geo 造成一帧回跳
  if (typeof ctrl._updateSelBoxAt === 'function') ctrl._updateSelBoxAt(scaleBounds(bounds, anchor, f));
}

/** 取消进行中的多选缩放（Escape / pointercancel / 第二指捏合）：恢复起手样式，不动模型与撤销栈。 */
function cancelActive() {
  if (typeof _activeCancel === 'function') _activeCancel();
}

/** 从选区框某个角起手拖动。返回是否真的进入手势。 */
function startCornerScale(ctx, e, corner) {
  if (_activeCancel) cancelActive();
  const { ctrl } = ctx;
  if (!ctrl || !ctrl._canvas) return false;
  const snap = collect(ctx);
  if (!snap.canScale) return false;
  if (typeof e.preventDefault === 'function') e.preventDefault();
  if (typeof e.stopPropagation === 'function') e.stopPropagation();
  saveOrig(snap.items);

  const dragged = cornerOf(snap.bounds, corner);
  const pointerId = e.pointerId;
  const captureEl = ctrl._canvas;
  if (captureEl.setPointerCapture && pointerId != null) {
    try { captureEl.setPointerCapture(pointerId); } catch (_) {}
  }
  snap.items.forEach((it) => {
    if (it.kind === 'sticker') it.el.classList.add('dragging');
  });

  const sx = e.clientX, sy = e.clientY;
  let moved = false, raf = 0, lastX = sx, lastY = sy, lastEvent = e;
  const currentAnchor = (ev) => anchorOf(snap.bounds, corner, !!(ev && ev.altKey));
  const pointOf = (cx, cy) => CanvasViewport.screenToCanvas(ctx, cx, cy);
  // 对齐物体（OB 同款：调整大小时也吸附并画参考线）：起手快照目标集，排除当前选区
  const targets = (typeof ObjectSnap !== 'undefined' && ObjectSnap.targetsOf)
    ? ObjectSnap.targetsOf(ctrl, new Set(snap.items.map((it) => it.id)), null, ObjectSnap.regionOf(snap.bounds))
    : [];
  const compute = (ev) => {
    const anchor = currentAnchor(ev);
    const f0 = clampFactor(factorOf(anchor, dragged, pointOf(ev.clientX, ev.clientY)), snap.fMin, snap.fMax);
    let f = f0;
    let guides = [];
    if (SnapResolver.gridOn(ctrl) || SnapResolver.objectOn(ctrl)) {
      const sb = scaleBounds(snap.bounds, anchor, f0);
      const preview = { x: sb.minX, y: sb.minY, w: sb.maxX - sb.minX, h: sb.maxY - sb.minY };
      const anchorX = Math.abs(anchor.x - snap.bounds.minX) < 1e-6 ? 'left' : 'right';
      const anchorY = Math.abs(anchor.y - snap.bounds.minY) < 1e-6 ? 'top' : 'bottom';
      const s = SnapResolver.resolveResize({
        ctrl, box: preview, targetBounds: targets,
        scale: CanvasViewport.getScale(ctrl),
        anchorX, anchorY, ratioLocked: false,
      });
      guides = s.guides;
      if (s.snappedX || s.snappedY) {
        const fx = s.w / (snap.bounds.w || 1);
        const fy = s.h / (snap.bounds.h || 1);
        f = clampFactor(s.snappedX ? fx : fy, snap.fMin, snap.fMax);
      }
    }
    return { anchor, f, guides };
  };

  const apply = () => {
    raf = 0;
    const { anchor, f, guides } = compute(lastEvent);
    applyPreview(snap.items, anchor, f, ctrl);
    if (typeof ctrl._updateSelBoxAt === 'function') ctrl._updateSelBoxAt(scaleBounds(snap.bounds, anchor, f));
    SnapResolver.showGuides(ctrl, guides);
  };

  const cleanup = () => {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onCancel);
    document.removeEventListener('keydown', onKey);
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (typeof ctrl._hideSnapGuides === 'function') ctrl._hideSnapGuides();
    if (typeof ctrl._hideSnapGuides === 'function') ctrl._hideSnapGuides();
    if (captureEl.releasePointerCapture && pointerId != null && captureEl.hasPointerCapture && captureEl.hasPointerCapture(pointerId)) {
      try { captureEl.releasePointerCapture(pointerId); } catch (_) {}
    }
    if (ctrl._cardGestureCancel === cancel) ctrl._cardGestureCancel = null;
    if (_activeCancel === cancel) _activeCancel = null;
    ctrl._selScaling = false;
  };
  const cancel = () => {
    if (!_activeCancel) return;
    cleanup();
    restorePreview(snap.items, ctrl);
    if (typeof ctrl._updateSelBox === 'function') ctrl._updateSelBox();
  };
  const onMove = (ev) => {
    if (pointerId != null && ev.pointerId !== pointerId) return;
    lastX = ev.clientX; lastY = ev.clientY; lastEvent = ev;
    if (!moved && (Math.abs(ev.clientX - sx) > MOVE_EPS || Math.abs(ev.clientY - sy) > MOVE_EPS)) moved = true;
    if (moved && !raf) raf = requestAnimationFrame(apply);
  };
  const onUp = (ev) => {
    if (pointerId != null && ev.pointerId !== pointerId) return;
    const { anchor, f } = compute(ev);
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    cleanup();
    if (moved && Math.abs(f - 1) > ZOOM_EPS) commit(ctx, snap, anchor, f);
    else {
      restorePreview(snap.items, ctrl);
      if (typeof ctrl._updateSelBox === 'function') ctrl._updateSelBox();
    }
  };
  const onCancel = () => cancel();
  const onKey = (ev) => { if (ev.key === 'Escape') cancel(); };

  document.addEventListener('pointermove', onMove);
  document.addEventListener('pointerup', onUp);
  document.addEventListener('pointercancel', onCancel);
  document.addEventListener('keydown', onKey);
  ctrl._cardGestureCancel = cancel;
  ctrl._selScaling = true;
  _activeCancel = cancel;
  return true;
}

export const SelectionScale = {
  rectBounds, unionBounds, collect, cornerOf, oppositeOf, anchorOf, factorOf, clampFactor,
  mapItem, scaleBounds, cancelActive, startCornerScale,
};

if (typeof globalThis !== 'undefined') globalThis.SelectionScale = SelectionScale;
