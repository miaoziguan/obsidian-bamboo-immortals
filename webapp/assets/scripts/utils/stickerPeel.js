/**
 * stickerPeel — 贴纸「拟物撕拉」的几何（纯函数，无 DOM）。
 *
 * 算法对齐 animacious.com/sticker-peel 的 die-cut peel 实现（原型实测有效）：
 *   抓住贴纸边缘 p0 向内拖到 tip → 折痕是「垂直于拖拽、过 p0+拖拽/2」的线 n·p=c。
 *   正面保留 c 的一侧（clip），翻起部分是另一侧（part）沿折痕镜像翻过来。
 *
 * 为什么需要 bbox 包裹：
 *   CSS transform 绕元素自身原点，若背胶层是全尺寸矩形再整体镜像，翻起部分会错位、
 *   盖住正面图案（实测截图「割裂」的根因）。行业做法是把背胶「外层」缩到翻起部分的
 *   包围盒 [bx,by,bx2,by2]，里面放全尺寸图案并偏移 -bx/-by，镜像再 rebase 到 bbox 角点。
 *   这样翻起部分严格落在折痕另一侧、和正面严丝合缝。
 *
 * 纯函数便于单测：jsdom 不算布局，clip 多边形 / bbox / 镜像矩阵都在这里精确算出，
 * DOM 接线（materialMarket._makeStickerPeelable）只负责写 style。
 *
 * 关键不变量：撕拉层是 .bm-sticker-content 的兄弟，只写自己的 clip/transform/box，
 * 绝不碰 .bm-sticker 外层的 transform（--tw-drag-* + rotate 唯一真源，历史上动过就飘）。
 */

const DEFAULT_THRESHOLD = 0.42;   // 撕起进度超过此值松手 = 撕下；否则弹回

/** 半平面裁剪：保留 side*(nx*x+ny*y-c)>=0 的部分（Sutherland–Hodgman 单平面版）。 */
function clipHalfPlane(pts, nx, ny, c, side) {
  const out = [];
  if (!pts.length) return out;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const fa = side * (nx * a[0] + ny * a[1] - c);
    const fb = side * (nx * b[0] + ny * b[1] - c);
    if (fa >= 0) out.push(a);
    if ((fa >= 0) !== (fb >= 0)) {
      const t = fa / (fa - fb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/** 顶点数组 → CSS clip-path polygon(...) */
function toPolygon(pts) {
  if (!pts.length) return 'polygon(0 0, 0 0, 0 0)';
  return 'polygon(' + pts.map((p) => p[0].toFixed(2) + 'px ' + p[1].toFixed(2) + 'px').join(', ') + ')';
}

/**
 * 计算撕拉几何。
 * @param {object} p
 * @param {number} p.w 贴纸宽（px）
 * @param {number} p.h 贴纸高（px）
 * @param {number} p.ax 抓取点（贴纸边缘锚点）局部 x
 * @param {number} p.ay 抓取点局部 y
 * @param {number} p.px 当前指针局部 x
 * @param {number} p.py 当前指针局部 y
 * @returns {object|null} 见下方 return；拖拽无效时 null
 */
export function peelGeometry(p) {
  const w = Number(p && p.w) || 0;
  const h = Number(p && p.h) || 1;
  const ax = Number(p && p.ax) || 0, ay = Number(p && p.ay) || 0;
  const px = Number(p && p.px) || 0, py = Number(p && p.py) || 0;
  const dx = px - ax, dy = py - ay;
  let len = Math.hypot(dx, dy);

  // 只朝贴纸内部撕：拖拽方向与「抓取点→贴纸中心」反向时视为无效（往外拉不撕）
  if (len < 0.5 || dx * (w / 2 - ax) + dy * (h / 2 - ay) < 0) return null;

  // 上限：行业用 1.6*max(w,h)，拖动再远翻起幅度也封顶
  const max = 1.6 * Math.max(w, h);
  let vx = dx, vy = dy;
  if (len > max) { vx *= max / len; vy *= max / len; len = max; }
  const nx = vx / len, ny = vy / len;
  const c = nx * (ax + vx / 2) + ny * (ay + vy / 2);

  // 矩形（略放宽 2px 防折痕露缝）与两半平面求交
  const m = 2;
  const rect = [[-m, -m], [w + m, -m], [w + m, h + m], [-m, h + m]];
  const frontPts = clipHalfPlane(rect, nx, ny, c, 1);   // 未撕的正面
  const part = clipHalfPlane(rect, nx, ny, c, -1);      // 翻起的背胶部分

  // 翻起部分的包围盒：背胶外层只占这么大，里面放全尺寸图案再偏移
  let bx = Infinity, by = Infinity, bx2 = -Infinity, by2 = -Infinity;
  part.forEach((pt) => {
    bx = Math.min(bx, pt[0]); by = Math.min(by, pt[1]);
    bx2 = Math.max(bx2, pt[0]); by2 = Math.max(by2, pt[1]);
  });
  if (!part.length) { bx = 0; by = 0; bx2 = 1; by2 = 1; }

  // 镜像矩阵 p' = A p + t，rebase 到 bbox 左上角（行业关键：否则翻起部分错位）
  const a = 1 - 2 * nx * nx;
  const b = -2 * nx * ny;
  const d = 1 - 2 * ny * ny;
  const tx = 2 * c * nx + a * bx + b * by - bx;
  const ty = 2 * c * ny + b * bx + d * by - by;
  const backMatrix = 'matrix(' + [a, b, b, d, tx, ty].map((v) => v.toFixed(4)).join(', ') + ')';

  // 进度 0..1：拖拽距离相对 max
  const progress = Math.max(0, Math.min(1, len / max));

  return {
    progress,
    frontClip: toPolygon(frontPts),
    backInnerClip: toPolygon(part),
    // 背胶外层 bbox（相对贴纸局部坐标）
    box: { left: bx, top: by, width: bx2 - bx, height: by2 - by },
    // 内层全尺寸图案的偏移（把图案裁到 part 后对齐外层）
    innerOffset: { x: -bx, y: -by },
    backMatrix,
    shadow: Math.min(14, 2 + progress * 12),
    nx, ny, crease: c,
  };
}

/** 是否已达撕下阈值 */
export function shouldDetach(progress, threshold) {
  return Number(progress) >= (Number(threshold) || DEFAULT_THRESHOLD);
}

/** 弹回用的零态几何：正面完整、背胶隐藏 */
export function restGeometry(w, h) {
  const W = Number(w) || 1, H = Number(h) || 1;
  return { frontClip: 'polygon(0 0, ' + W + 'px 0, ' + W + 'px ' + H + 'px, 0 ' + H + 'px)', progress: 0, shadow: 2 };
}

if (typeof globalThis !== 'undefined') {
  globalThis.StickerPeel = { peelGeometry, shouldDetach, restGeometry, DEFAULT_THRESHOLD };
}
