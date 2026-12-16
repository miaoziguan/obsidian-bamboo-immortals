/**
 * linkRouting —— 连线路由的纯几何（无 DOM / 无存储）。
 *
 * 1) jumpover：两条线交叉处画「拱桥」让其中一条跳过另一条，而不是直接穿过。
 *    做法：对直线段两两求交，在其中一条的直线 path 上，把交点附近一小段
 *    用两段三次贝塞尔近似成半圆拱。只处理「直线 × 直线」（自由图默认路由），
 *    bezier 之间不处理——曲线交叉的跳线视觉收益低、求交成本高。
 * 2) 谁跳过谁：由稳定的线段序（两端 id 字典序）决定，避免两条线都跳/都不跳。
 *
 * 输入是 {key, d, p1, p2, from, to}[]，输出是把 d 替换成带拱桥的 path 的字符串映射。
 */

/** 两线段求交：返回线段 A 上的参数 t∈(0,1) 或 null（不含端点、排除平行） */
export function segmentCross(a1, a2, b1, b2) {
  const rx = a2.x - a1.x, ry = a2.y - a1.y;
  const sx = b2.x - b1.x, sy = b2.y - b1.y;
  const denom = rx * sy - ry * sx;
  if (Math.abs(denom) < 1e-9) return null;          // 平行 / 重合
  const qpx = b1.x - a1.x, qpy = b1.y - a1.y;
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * ry - qpy * rx) / denom;
  const EPS = 0.06;                                  // 端点附近不算交叉（节点边缘天然靠近）
  if (t <= EPS || t >= 1 - EPS || u <= EPS || u >= 1 - EPS) return null;
  return { t, u, x: a1.x + t * rx, y: a1.y + t * ry };
}

/** 在直线 path 的若干交点处插入拱桥。tList 为该线段上的交点参数（已filter） */
function jumpPath(p1, p2, tList) {
  const dx = p2.x - p1.x, dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len;               // 沿线单位向量
  const nx = -uy, ny = ux;                          // 法向（拱起方向）
  const R = 7;                                      // 拱桥半径（px）
  const half = 12;                                  // 拱桥沿线半宽（px）
  const dt = Math.min(0.2, half / len);             // 参数半宽
  const pts = tList.slice().sort((a, b) => a.t - b.t);
  let d = `M ${p1.x} ${p1.y}`;
  let cursor = 0;                                   // 已画到的 t
  pts.forEach(({ t }) => {
    const t0 = Math.max(cursor + 1e-3, t - dt);
    const t1 = Math.min(0.999, t + dt);
    if (t1 <= t0) return;
    const a = { x: p1.x + t0 * dx, y: p1.y + t0 * dy };
    const b = { x: p1.x + t1 * dx, y: p1.y + t1 * dy };
    // 到 a 的直线段
    d += ` L ${a.x} ${a.y}`;
    // 拱桥：单段三次贝塞尔近似半圆（行业 jumpover 的常规造型）。
    // 两端控制点同抬法向分量形成饱满半圆；接缝处与直线有小折角，是电路图跳线的标准观感，
    // 比「切线连续但拐成 S 钩」的两段式更好看（2026-12-15 实测回退）。
    const lift = R * 1.33;
    const c1 = { x: a.x + ux * half * 0.3 + nx * lift, y: a.y + uy * half * 0.3 + ny * lift };
    const c2 = { x: b.x - ux * half * 0.3 + nx * lift, y: b.y - uy * half * 0.3 + ny * lift };
    d += ` C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${b.x} ${b.y}`;
    cursor = t1;
  });
  d += ` L ${p2.x} ${p2.y}`;
  return d;
}

export const LinkRouting = {
  /**
   * @param {Array<{key:string,d:string,p1:object,p2:object,from:string,to:string,straight:boolean}>} lines
   * @returns {Map<string,string>} key → 替换后的 path d（仅含需要跳线的线）
   */
  jumpover(lines) {
    const out = new Map();
    const straight = lines.filter((ln) => ln.straight && ln.p1 && ln.p2);
    for (let i = 0; i < straight.length; i += 1) {
      for (let j = i + 1; j < straight.length; j += 1) {
        const A = straight[i], B = straight[j];
        // 共享端点的线不算交叉（都连到同一节点，边缘靠近属正常）
        if (A.from === B.from || A.from === B.to || A.to === B.from || A.to === B.to) continue;
        const hit = segmentCross(A.p1, A.p2, B.p1, B.p2);
        if (!hit) continue;
        // 稳定规则：key 字典序小的那条线跳过另一条，双方只跳一次、不会都跳
        const jumper = A.key <= B.key ? A : B;
        if (!out.has(jumper.key)) out.set(jumper.key, []);
        out.get(jumper.key).push({ t: jumper === A ? hit.t : hit.u });
      }
    }
    const result = new Map();
    out.forEach((tList, key) => {
      const ln = straight.find((s) => s.key === key);
      if (ln && tList.length) result.set(key, jumpPath(ln.p1, ln.p2, tList));
    });
    return result;
  },
};

// 双保险：模块被当普通脚本加载（未解析 import）时从 window 取
if (typeof window !== 'undefined') window.LinkRouting = LinkRouting;
