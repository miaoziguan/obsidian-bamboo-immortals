/**
 * gridSnap — 便签/写作两档「磁吸网格」的落位吸附（默认关，显式开关；导图档不开放）。
 *
 * 网格真源：scroll-pager.css 的 .tw-bg-grid::before 用 24px 世界格，
 * CanvasViewport.syncGridBg 把 --tw-bg-x/y/s 同步成同一相位，因此吸附刻度
 * 必须与 24px 严格一致，否则「看得到的格子」和「吸到的位置」会错位。
 *
 * 契约（与 Obsidian Canvas / Excalidraw 的网格吸附一致）：
 *   · 只吸左上角锚点，不吸尺寸、不吸旋转边：便签定宽 340px 并非 24 的整数倍，
 *     左右两边不可能同时落格，故必须明确单一锚点（起手那张卡的左上角）；
 *   · 多选整组共用同一个 (dx, dy)，由起手卡算出，绝不逐项吸附 —— 否则组内相对位置被拉散；
 *   · 实时卡格（对齐 OB Canvas 的「顿挫」手感）：拖拽期每帧把显示位移量化到网格，
 *     鼠标每走过 24px 卡片跳一格；原始指针位移始终不参与量化，松手提交同一显示值，
 *     避免把吸附后的值送回下一次采样造成反复拉回（Excalidraw 的关键工程约束）；
 *   · 不引入临时禁用快捷键（Alt 由宿主另有用途），要绕开就点掉开关。
 */
export const GridSnap = {
  STEP: 24,

  /** 把单个世界坐标吸到最近的网格线（0 位于 (0,0)，与底纹相位一致）。 */
  snap(value, step = GridSnap.STEP) {
    const n = Number(value);
    const s = Number(step) > 0 ? Number(step) : GridSnap.STEP;
    const r = Math.round((isFinite(n) ? n : 0) / s) * s;
    return r === 0 ? 0 : r;   // 消除 -0，避免写进模型/DOM 时出现 "-0px"
  },

  /**
   * 由起手卡（anchor）落点算整组共享位移。
   * @param {number} dx,dy        原始未吸附位移（canvas 内容坐标）
   * @param {number} anchorLx,Ly  起手卡原始 left/top
   * @returns {{dx:number, dy:number}}
   */
  groupDelta(dx, dy, anchorLx, anchorLy, step = GridSnap.STEP) {
    const lx = Number(anchorLx) || 0;
    const ly = Number(anchorLy) || 0;
    const ax = lx + (Number(dx) || 0);
    const ay = ly + (Number(dy) || 0);
    return { dx: GridSnap.snap(ax, step) - lx, dy: GridSnap.snap(ay, step) - ly };
  },
};

if (typeof globalThis !== 'undefined') globalThis.GridSnap = GridSnap;
