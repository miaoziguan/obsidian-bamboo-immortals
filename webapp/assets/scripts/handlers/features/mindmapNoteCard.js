/**
 * 备注卡片定位的纯几何：UI 展开卡与 PNG 分享卡导出共用一份口径。
 *
 * 约定：r（节点矩形）与 v（参照视口）必须在同一局部坐标系里。
 *   - UI：相对画布根层，v.left/top = 0，v.right/bottom = clientWidth/clientHeight；
 *   - 导出：世界坐标，v 为选区包围盒（可向下额外扩出备注高度）。
 * 这样「贴下 / 翻上 / 横向夹紧 / caret 对准节点中心」只有一份实现，
 * 不会出现在导出里另写一套、和屏幕上的卡片对不上的情况。
 */

const num = (v, d) => (Number.isFinite(v) ? v : d);

export const noteCardBox = (r, v, cardW, cardH) => {
  const node = {
    left: num(r && r.left, 0),
    top: num(r && r.top, 0),
    width: num(r && r.width, 0),
    height: num(r && r.height, 0),
  };
  node.right = node.left + node.width;
  node.bottom = node.top + node.height;
  const vp = v || {};
  const vl = num(vp.left, 0);
  const vt = num(vp.top, 0);
  const vr = num(vp.right, Infinity);
  const vb = num(vp.bottom, Infinity);

  // 节点整颗在视野外 → 隐藏但逻辑仍算展开（调用方自行维护 open 态）
  if (node.right < vl || node.left > vr || node.bottom < vt || node.top > vb) {
    return {
      hidden: true, left: vl, top: vt,
      width: num(cardW, 0), height: num(cardH, 0), side: 'below', caretX: 0,
    };
  }

  let W = num(cardW, 0) || Math.min(320, Math.max(240, node.width || 0));
  const lw = num(vp.clientWidth, 0);
  if (lw) W = Math.min(W, Math.max(160, lw - 16));
  const H = num(cardH, 0) || 150;

  const nodeCx = node.left + node.width / 2;
  let left = nodeCx - W / 2;
  const minLeft = vl + 8;
  const maxLeft = Math.max(minLeft, vr - W - 8);
  left = Math.max(minLeft, Math.min(maxLeft, left));

  const GAP = 12;
  let side = 'below';
  let top = node.bottom + GAP;
  if (vb !== Infinity && top + H > vb - 8) {
    side = 'above';
    top = Math.max(vt + 8, node.top - H - GAP);
  }
  const caretX = Math.max(16, Math.min(W - 16, nodeCx - left));
  return { hidden: false, left, top, width: W, height: H, side, caretX };
};
