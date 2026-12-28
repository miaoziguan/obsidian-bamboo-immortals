/**
 * snapResolver — 网格吸附与对齐物体的统一决策层（OB Canvas 同款口径）。
 *
 * 四条入口（卡片拖动 / 选区四角缩放 / 单卡缩放 / 贴纸缩放）共用本模块，
 * 保证「开关、按轴互补、阈值、参考线收口」只有一份实现、不再口径漂移：
 *   · 某轴吸附到物体 → 该轴取物体位移/尺寸，另一轴仍由 24px 网格兜底；
 *   · 网格只吸锚点/活动边，不强制宽高为 24 倍数（便签定宽 340px 非 24 倍数）；
 *   · 等比缩放只取偏差较小的单轴，避免双轴互相拉扯；
 *   · 原始未吸附位移绝不回送下一次采样（Excalidraw 关键约束）。
 */
export const SnapResolver = {
  /** 是否开启网格吸附（按档位） */
  gridOn(ctrl) {
    return !!(ctrl && ctrl._snapGrid && typeof ModePolicy !== 'undefined'
      && ModePolicy.snapGrid(ctrl._mode));
  },

  /** 是否开启对齐物体（按档位） */
  objectOn(ctrl) {
    return !!(ctrl && ctrl._snapObjects && typeof ModePolicy !== 'undefined'
      && ModePolicy.snapObjects(ctrl._mode));
  },

  /** 统一参考线收口：命中就刷新，未命中就清空 */
  showGuides(ctrl, guides) {
    if (guides && guides.length) {
      if (typeof ctrl._showSnapGuides === 'function') ctrl._showSnapGuides(guides);
    } else if (typeof ctrl._hideSnapGuides === 'function') {
      ctrl._hideSnapGuides();
    }
  },

  clearGuides(ctrl) {
    if (typeof ctrl._hideSnapGuides === 'function') ctrl._hideSnapGuides();
  },

  /** 移动：网格 + 物体按轴互补，返回 {dx, dy, guides} */
  resolveMove(opts) {
    const { ctrl, dx, dy, movingBounds, targetBounds, anchorLx, anchorLy, scale,
      allowX = true, allowY = true, allowGrid = true } = opts;
    const grid = (allowGrid && this.gridOn(ctrl))
      ? GridSnap.groupDelta(dx, dy, anchorLx, anchorLy)
      : { dx, dy };
    if (!this.objectOn(ctrl) || typeof ObjectSnap === 'undefined'
      || !targetBounds || !targetBounds.length) {
      return { dx: grid.dx, dy: grid.dy, guides: [] };
    }
    const movedBounds = (movingBounds || []).map((b) => ({ x: b.x + dx, y: b.y + dy, w: b.w, h: b.h }));
    const obj = ObjectSnap.compute(movedBounds, targetBounds, ObjectSnap.threshold(scale), allowX, allowY);
    return {
      dx: obj.snappedX ? dx + obj.dx : grid.dx,
      dy: obj.snappedY ? dy + obj.dy : grid.dy,
      guides: obj.guides,
    };
  },

  /** 单轴活动边吸附到 24px 网格线，返回新宽/高与是否命中 */
  gridAxis(edge, step, movingPositive) {
    const snapped = GridSnap.snap(edge, step);
    const d = snapped - edge;
    return {
      delta: d,
      size: Math.max(1, movingPositive ? d : -d),
      hit: Math.abs(d) > 1e-6,
    };
  },

  /**
   * 缩放：网格 + 物体按轴互补，返回 {w, h, guides, snappedX, snappedY}。
   * box = 当前缩放预览包围盒；anchorX/anchorY 表示固定哪一侧（'left'/'top' = 拖右/下边）。
   */
  resolveResize(opts) {
    const { ctrl, box, targetBounds, scale, anchorX, anchorY, ratioLocked = false,
      allowX = true, allowY = true } = opts;
    const moveRight = anchorX !== 'right';
    const moveBottom = anchorY !== 'bottom';
    const step = GridSnap.STEP;
    const edgeX = moveRight ? box.x + box.w : box.x;
    const edgeY = moveBottom ? box.y + box.h : box.y;

    const gx = (allowX && this.gridOn(ctrl)) ? this.gridAxis(edgeX, step, moveRight) : null;
    const gy = (allowY && this.gridOn(ctrl)) ? this.gridAxis(edgeY, step, moveBottom) : null;
    const obj = (this.objectOn(ctrl) && typeof ObjectSnap !== 'undefined'
      && targetBounds && targetBounds.length && typeof ObjectSnap.snapResize === 'function')
      ? ObjectSnap.snapResize(box, targetBounds, ObjectSnap.threshold(scale),
        { anchorX, anchorY, ratioLocked, allowX, allowY })
      : null;

    const guides = obj ? obj.guides : [];
    let w = box.w, h = box.h, snappedX = false, snappedY = false;
    // 按轴互补：物体优先，未命中轴由网格兜底
    if (obj && obj.snappedX) { w = obj.w; snappedX = true; }
    else if (gx && gx.hit) { w = Math.max(1, box.w + gx.delta * (moveRight ? 1 : -1)); snappedX = true; }
    if (obj && obj.snappedY) { h = obj.h; snappedY = true; }
    else if (gy && gy.hit) { h = Math.max(1, box.h + gy.delta * (moveBottom ? 1 : -1)); snappedY = true; }

    // 等比：双轴命中（可能来自不同源）时只保留偏差更小的轴，另一轴按原比例推导
    if (ratioLocked) {
      const dX = obj && obj.snappedX ? Math.abs(obj.dx) : (gx && gx.hit ? Math.abs(gx.delta) : Infinity);
      const dY = obj && obj.snappedY ? Math.abs(obj.dy) : (gy && gy.hit ? Math.abs(gy.delta) : Infinity);
      if (snappedX && snappedY) {
        if (dX <= dY) { h = box.h * (w / (box.w || 1)); snappedY = false; }
        else { w = box.w * (h / (box.h || 1)); snappedX = false; }
      } else if (snappedX && box.w > 0) {
        h = box.h * (w / box.w);
      } else if (snappedY && box.h > 0) {
        w = box.w * (h / box.h);
      }
    }
    return { w, h, guides, snappedX, snappedY };
  },
};

if (typeof globalThis !== 'undefined') globalThis.SnapResolver = SnapResolver;
