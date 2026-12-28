/**
 * objectSnap — 对齐物体（智能参考线，默认关，独立开关）。
 *
 * 行为对标 Obsidian 官方 Canvas 1.15/1.16 的 snapToObjects（实机拆包 + 拖拽实测）：
 *   · 阈值 15 屏幕 px（OB config.objectSnapDistance），折算世界坐标 ceil(15 / scale)；
 *   · 每个对象提供包围盒「四角 + 中心」5 个吸附点，按 x / y 两轴各自独立找最近匹配，
 *     允许中心对边（roles: any），无等距 gap 吸附、无迟滞（每帧基于原始未吸附位移重算）；
 *   · 与磁吸网格按轴互补：某轴吸到物体，另一轴仍可落 24px 网格（由 CardInteractions 组合）；
 *   · 只作用于当前拖拽之外的候选对象，多选时每个选中对象的 5 点都参与（OB 的 Tu 口径，
 *     不是选区并集的一个盒）；网格取整才用选区并集左上角。
 *
 * 宽度口径沿用 selectionAlign：_geo / offsetWidth 是含 --tw-card-zoom 的版面盒，
 * 旋转是 CSS transform，按未旋转版面盒对齐，五项一键对齐与物体吸附共用一套几何。
 */
export const ObjectSnap = {
  DISTANCE: 15,       // 屏幕 px，与 OB Canvas config.objectSnapDistance 一致

  /** 世界坐标阈值：画布缩小时自动放宽，保证屏幕上始终是 15px 手感。 */
  threshold(scale) {
    const s = Number(scale);
    return Math.ceil(this.DISTANCE / (isFinite(s) && s > 0 ? s : 1));
  },

  /** 单对象包围盒 → 四角 + 中心 5 个吸附点（OB JCe）。 */
  pointsOf(b) {
    const x = Number(b && b.x) || 0;
    const y = Number(b && b.y) || 0;
    const w = Number(b && b.w) || 0;
    const h = Number(b && b.h) || 0;
    return [
      { x, y },
      { x, y: y + h },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x: x + w / 2, y: y + h / 2 },
    ];
  },

  /** 一批包围盒 → 去重后的吸附点集（OB Tu）。 */
  collect(bounds) {
    const out = [];
    const seen = new Set();
    (bounds || []).forEach((b) => {
      if (!b) return;
      this.pointsOf(b).forEach((p) => {
        const key = p.x + ',' + p.y;
        if (!seen.has(key)) { seen.add(key); out.push(p); }
      });
    });
    return out;
  },

  /** 按某轴坐标聚点，返回 Map<coord, points[]>（同坐标的多点合并成一条匹配）。 */
  byCoord(points, axis) {
    const map = new Map();
    (points || []).forEach((p) => {
      const c = p[axis];
      if (!isFinite(c)) return;
      let arr = map.get(c);
      if (!arr) { arr = []; map.set(c, arr); }
      arr.push(p);
    });
    return map;
  },

  /** 单轴最近匹配（OB Iu 等价：阈值内最小 |delta|，等距并列全部收集）。 */
  nearestAxis(moving, targets, tol, axis) {
    const mMap = this.byCoord(this.collect(moving), axis);
    const tMap = this.byCoord(this.collect(targets), axis);
    const mCoords = Array.from(mMap.keys()).sort((a, b) => a - b);
    const tCoords = Array.from(tMap.keys()).sort((a, b) => a - b);
    if (!mCoords.length || !tCoords.length) return null;

    let best = Infinity;
    const pairs = [];
    for (const mc of mCoords) {
      let lo = 0, hi = tCoords.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (tCoords[mid] < mc) lo = mid + 1; else hi = mid;
      }
      let j = lo;
      if (j > 0 && Math.abs(tCoords[j - 1] - mc) <= Math.abs(tCoords[j] - mc)) j--;
      const tc = tCoords[j];
      const ad = Math.abs(tc - mc);
      if (ad > tol) continue;
      pairs.push({ mc, tc, delta: tc - mc, ad });
      if (ad < best) best = ad;
    }
    if (!pairs.length) return null;
    const winners = pairs.filter((p) => p.ad <= best + 1e-9);
    return {
      delta: winners[0].delta,
      matches: winners.map((p) => ({ src: mMap.get(p.mc), dest: tMap.get(p.tc) })),
    };
  },

  /**
   * 计算吸附位移与参考线。
   * movingBounds / targetBounds = [{x, y, w, h}]（单个对象，非并集）。
   * 返回 {dx, dy, snappedX, snappedY, guides}；guides 元素 = {axis, coord, from, to, points}。
   */
  compute(movingBounds, targetBounds, tol, allowX = true, allowY = true) {
    const x = allowX ? this.nearestAxis(movingBounds, targetBounds, tol, 'x') : null;
    const y = allowY ? this.nearestAxis(movingBounds, targetBounds, tol, 'y') : null;
    const dx = x ? x.delta : 0;
    const dy = y ? y.delta : 0;
    const guides = [];
    [[x, 'x'], [y, 'y']].forEach(([res, axis]) => {
      if (!res) return;
      res.matches.forEach(({ src, dest }) => {
        const pts = src.map((p) => ({ x: p.x + dx, y: p.y + dy })).concat(dest);
        const perp = axis === 'x' ? 'y' : 'x';
        const coords = pts.map((p) => p[perp]);
        guides.push({
          axis,
          coord: (axis === 'x' ? src[0].x + dx : src[0].y + dy),
          from: Math.min(...coords),
          to: Math.max(...coords),
          points: pts,
        });
      });
    });
    return { dx, dy, snappedX: !!x, snappedY: !!y, guides };
  },

  /**
   * 缩放吸附（OB Canvas「调整大小时对齐物体」同款）：
   * 与移动吸附共用 5 点集与 15px 屏幕阈值，但对齐的是「随锚点移动的那条边」，
   * 把命中的 delta 转成新宽高供调用方反解缩放因子；等比缩放只取偏差较小的单轴。
   * box = 当前缩放预览包围盒 {x,y,w,h}；anchorX/anchorY 表示固定哪一侧（'left'/'top' = 拖右/下边）。
   */
  snapResize(box, targets, tol, opts) {
    const o = opts || {};
    const moveRight = o.anchorX !== 'right';
    const moveBottom = o.anchorY !== 'bottom';
    const ratioLocked = !!o.ratioLocked;
    const tPts = this.collect(targets);
    const byX = this.byCoord(tPts, 'x');
    const byY = this.byCoord(tPts, 'y');
    const edgeX = moveRight ? box.x + box.w : box.x;
    const edgeY = moveBottom ? box.y + box.h : box.y;
    const nearest = (map, coord) => {
      let best = Infinity, bestKey = null;
      for (const key of map.keys()) {
        const d = Math.abs(key - coord);
        if (d <= tol && d < best) { best = d; bestKey = key; }
      }
      return bestKey == null ? null
        : { coord: bestKey, delta: bestKey - coord, dist: best, pts: map.get(bestKey) };
    };
    let hx = nearest(byX, edgeX);
    let hy = nearest(byY, edgeY);
    if (ratioLocked && hx && hy) {
      // 等比约束下双轴同时吸附会互相拉扯：取偏差更小的轴
      if (hx.dist <= hy.dist) hy = null; else hx = null;
    }
    const guides = [];
    const addGuide = (axis, hit, perpFrom, perpTo) => {
      const pts = hit.pts.concat(axis === 'x'
        ? [{ x: hit.coord, y: perpFrom }, { x: hit.coord, y: perpTo }]
        : [{ x: perpFrom, y: hit.coord }, { x: perpTo, y: hit.coord }]);
      const coords = pts.map((p) => axis === 'x' ? p.y : p.x);
      guides.push({
        axis,
        coord: hit.coord,
        from: Math.min(...coords),
        to: Math.max(...coords),
        points: pts,
      });
    };
    if (hx) addGuide('x', hx, box.y, box.y + box.h);
    if (hy) addGuide('y', hy, box.x, box.x + box.w);
    let w = box.w, h = box.h;
    if (hx) w = Math.max(1, moveRight ? box.w + hx.delta : box.w - hx.delta);
    if (hy) h = Math.max(1, moveBottom ? box.h + hy.delta : box.h - hy.delta);
    if (ratioLocked && hx && box.w > 0) h = Math.max(1, box.h * (w / box.w));
    if (ratioLocked && hy && box.h > 0) w = Math.max(1, box.w * (h / box.h));
    return { dx: hx ? hx.delta : 0, dy: hy ? hy.delta : 0, w, h, guides,
      snappedX: !!hx, snappedY: !!hy };
  },

  /** 由包围盒扩 pad 得到世界坐标查询区（用于离屏目标的空间索引限缩） */
  regionOf(box, pad = 1200) {
    const b = box || { x: 0, y: 0, w: 0, h: 0 };
    return {
      x0: b.x - pad, y0: b.y - pad,
      x1: b.x + b.w + pad, y1: b.y + b.h + pad,
    };
  },

  /**
   * 缩放/拖拽共用的候选目标集：已挂载卡片 + 离屏近邻卡片（_geo + SpatialIndex 限缩）+ 自由贴纸，
   * 排除正在操作的对象与依附贴纸（依附贴纸随父卡，不参与世界坐标吸附）。
   */
  targetsOf(ctrl, excludeIds, excludeEl, region) {
    const out = [];
    const skip = excludeIds || new Set();
    const geo = ctrl && ctrl._geo;
    const boundsOf = (el, id) => {
      const g = geo && typeof geo.get === 'function' ? geo.get(id) : null;
      return g
        ? { x: g.x, y: g.y, w: g.w, h: g.h }
        : { x: parseFloat(el.style.left) || 0, y: parseFloat(el.style.top) || 0,
          w: el.offsetWidth || 340, h: el.offsetHeight || 200 };
    };
    const mounted = ctrl && ctrl._state && ctrl._state.mountedCards;
    const mountedIds = new Set();
    if (mounted && typeof mounted.forEach === 'function') {
      mounted.forEach((el, id) => {
        if (skip.has(id) || el === excludeEl) return;
        mountedIds.add(id);
        const b = boundsOf(el, id);
        if (b) out.push(b);
      });
    }
    // 离屏卡片补集：优先用 SpatialIndex.queryRect 只取 region 内近邻，避免 O(N) 全量扫描
    if (geo && typeof geo.forEach === 'function') {
      const near = (region && ctrl._spatial && typeof ctrl._spatial.queryRect === 'function')
        ? ctrl._spatial.queryRect(region.x0, region.y0, region.x1, region.y1)
        : null;
      const inRect = (g) => region && g.x + g.w >= region.x0 && g.x <= region.x1
        && g.y + g.h >= region.y0 && g.y <= region.y1;
      geo.forEach((g, id) => {
        if (skip.has(id) || mountedIds.has(id)) return;
        if (region && (near ? !near.has(id) : !inRect(g))) return;
        if (!region && mounted) return;   // mounted 非空且未给查询区时保持旧口径
        out.push({ x: g.x, y: g.y, w: g.w, h: g.h });
      });
    }
    const mm = ctrl && ctrl._materialMarket;
    if (mm && mm._canvasStickers) {
      for (const rec of mm._canvasStickers) {
        if (!rec.el || rec.parentId || rec.el === excludeEl) continue;
        const b = { x: Number(rec.x) || 0, y: Number(rec.y) || 0,
          w: Number(rec.w) || 120, h: Number(rec.h) || 120 };
        if (region && (b.x + b.w < region.x0 || b.x > region.x1 || b.y + b.h < region.y0 || b.y > region.y1)) continue;
        out.push(b);
      }
    }
    return out;
  },
};

if (typeof globalThis !== 'undefined') globalThis.ObjectSnap = ObjectSnap;
