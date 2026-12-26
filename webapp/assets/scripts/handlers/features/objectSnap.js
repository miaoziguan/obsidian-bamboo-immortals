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
};

if (typeof globalThis !== 'undefined') globalThis.ObjectSnap = ObjectSnap;
