/**
 * CanvasViewport — 便签/写作画布视口（平移 + 缩放）的唯一真源。
 *
 * 背景：画布 .tw-canvas 此前只做平移（CardInteractions.applyCanvasTransform 仅写 translate），
 * 现按 Excalidraw 规范加入缩放。为保证「几何唯一真源」不被破坏，缩放被严格定义为
 * **视图变换**：模型坐标 notes[].x/y 与几何缓存 geo/spatial 一律保持未缩放原值，
 * 只有 .tw-canvas 这一个容器的 transform 变化；卡片、连线层、连线控件、框选矩形
 * 都是它的子元素，天然一起变换，无需分别处理。
 *
 * 变换约定（必须与 CSS 配合）：
 *   .tw-canvas { transform-origin: 0 0; transform: translate(tx, ty) scale(s); }
 *   → 画布坐标 p 映射到屏幕：screen = layoutOrigin + t + s * p
 *   → rect(canvas) 已含变换：rect.left = layoutOriginX + tx，rect.width = layoutWidth * s
 *   → 由此得逆变换：p = (clientX - rect.left) / s            ← screenToCanvas
 *   → 以屏幕点 (ax, ay) 为焦点缩放时：tx' = ax - layoutX - cx * s'（见 zoomAt）
 *
 * 所有涉及「屏幕坐标 ↔ 画布坐标」的换算必须走本模块，禁止各处自行除/乘缩放比
 * （历史上拖拽、框选、连线各自算一套，是坐标漂移的主要来源）。
 */
export const CanvasViewport = {
  /** 缩放上下限：低于 ~0.3 文字不可读，高于 3x 只剩单卡，对写作画布是无效区间。
   *  （Excalidraw 为绘图场景开放到几十倍，这里是有意收紧的偏离。） */
  MIN: 0.25,
  MAX: 3,

  /** 滚轮缩放灵敏度：exp(-clamp(deltaY) * K)，K 越小越慢。 */
  WHEEL_K: 0.002,
  /** 单帧 deltaY 截断（鼠标滚轮一格常为 100，触控板更碎），避免一格跨好几个档。 */
  WHEEL_CLAMP: 100,

  /** 钳制缩放比；非法值（0/负/NaN/Infinity）一律回退 1。 */
  clamp(s) {
    const n = Number(s);
    if (!isFinite(n) || n <= 0) return 1;
    return Math.min(this.MAX, Math.max(this.MIN, n));
  },

  /** 当前缩放比（缺省 1）。 */
  getScale(ctrl) {
    const o = ctrl && ctrl._canvasOffset;
    return this.clamp(o && typeof o.scale === 'number' ? o.scale : 1);
  },

  /** 当前平移量（屏幕像素，作用于 scale 之前）。 */
  getOffset(ctrl) {
    const o = ctrl && ctrl._canvasOffset;
    return { x: (o && Number(o.x)) || 0, y: (o && Number(o.y)) || 0 };
  },

  /** 写入视口（唯一入口）：落库 → 应用 transform → 触发重算挂载。
   *  opts.silent：纯平移高频帧（如框选贴边自动平移）跳过无关的缩放条同步与防抖保存，
   *  由调用方在手势结束时补一次；transform/底纹相位/剔除仍照常执行。 */
  set(ctx, x, y, scale, opts) {
    const { ctrl } = ctx;
    if (!ctrl) return;
    const s = this.clamp(scale == null ? this.getScale(ctrl) : scale);
    ctrl._canvasOffset = { x, y, scale: s };
    this.apply(ctx);
    if (typeof ctrl._syncZenWorldCenter === 'function') ctrl._syncZenWorldCenter();
    if (!(opts && opts.silent) && ctrl._scheduleSave) ctrl._scheduleSave();
  },

  /** 把 transform 写到画布（含 scale），并重算视口剔除。 */
  apply(ctx) {
    const { ctrl } = ctx;
    if (!ctrl || !ctrl._canvas) return;
    const off = this.getOffset(ctrl);
    const s = this.getScale(ctrl);
    ctrl._canvas.style.transform = `translate(${off.x}px, ${off.y}px) scale(${s})`;
    // 底纹相位同步：底纹挂在层根（不参与画布 transform），靠这三个变量跟随平移/缩放。
    // 必须在写 transform 的同一入口更新，保证卡片与底纹永远同一相位。
    this.syncGridBg(ctx, off.x, off.y, s);
    // 选中轮廓随画布 transform 一起缩放；反写一份线宽，让 CSS 里始终是屏幕 1px。
    // 0.25x 时画布内画 4px、3x 时画 0.333px，乘法抵消后用户看到的粗细恒定。
    ctrl._canvas.style.setProperty('--tw-sel-hairline', String(1 / s) + 'px');
    if (ctrl._scheduleCull) ctrl._scheduleCull();
    // 控件（外围圆钮等）尺寸只在「缩放变化」时需重算以保持屏幕尺寸恒定；pan 不改变 scale，
    // 逐个重算纯属浪费（每帧 O(n) querySelectorAll + 8n 样式写）——新挂载卡已在 mountCard 自行定尺寸。
    if (typeof ctrl._refreshKnobs === 'function' && s !== ctrl._knobScale) {
      ctrl._knobScale = s;
      try { ctrl._refreshKnobs(); } catch (_) { /* 不阻塞缩放 */ }
    }
    // 平移不改 scale：缩放百分比与按钮高亮不变，跳过每帧 UI 同步（切换类状态由各控件自身显式 sync）
    if (typeof ctrl._syncZoomUI === 'function' && s !== ctrl._lastZoomUiScale) {
      ctrl._lastZoomUiScale = s;
      try { ctrl._syncZoomUI(); } catch (_) { /* 不阻塞缩放 */ }
    }
  },

  /** 画布交互期（拖卡/拖节点/平移/捏合）临时关闭层根内所有 backdrop-filter。
   *  真实 Obsidian 窄侧栏实测：任一毛玻璃覆盖层（.tw-case/.tw-screen/.tw-zoom-bar）都会
   *  迫使合成器每帧回读画布重新模糊，拖动平均帧 24ms、尖峰 217ms → 节点滞后光标；
   *  交互期关掉后稳定 16.67ms / 零掉帧，松手即刻恢复，视觉无损。 */
  setInteracting(ctx, on) {
    const el = ctx && ctx.ctrl && ctx.ctrl._el;
    if (el && el.classList) el.classList.toggle('tw-interacting', !!on);
    // 同步告知宿主：真实 Obsidian 主窗口的 backdrop-filter（哪怕 blur(0px) saturate(1)）
    // 同样会触发合成器每帧回读，交互期一并临时关闭，松手恢复。
    if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
      try { window.parent.postMessage({ type: 'bamboo:canvas-interacting', payload: !!on }, '*'); } catch (_) {}
    }
  },

  /**
   * 底纹相位同步 —— 便签/写作画布与导图画布共用同一套机制。
   *
   * 背景：底纹不能挂在带 transform 的画布上（固定 inset 覆盖不了无限世界坐标，
   * 写作档长文章 y 可达上万 px，滚出覆盖范围就露白），改为挂层根 ::before 铺满视口。
   * 这里把 view 的平移/缩放同步成 CSS 变量，让 radial/linear gradient 的相位随相机走：
   *   background-position = (tx, ty)，background-size = 基准格距 × scale
   * 于是底纹相对卡片永远同一坐标系（世界刻度），平移跟着滚、缩放点距同比变化。
   * 只在 view 写入口调用（平移/缩放/载入/切档），不是每帧循环，零 rAF 成本。
   * @param {object} ctx  { ctrl } —— 宿主 feature 实例，用它的 _el（层根）挂变量
   */
  /** 把底纹相位变量注册为「非继承」，使每帧写 --tw-bg-* 只失效层根与其 ::before，
   *  不再波及卡片的 16k 后代（实测「殿影」贴边框选 RecalcStyle 1200~1600ms → 73ms、
   *  帧率 18 → 52fps、平移距离 480 → 780px）。
   *  必须在视图所在的 document 注册：Shadow DOM 内 @property 不会作用于宿主文档的自定义属性，
   *  而本模块运行在 iframe 的 document 中，故一次注册即可覆盖滚动视图的 shadow root。 */
  registerBgProps() {
    if (this._bgPropsRegistered) return;
    if (typeof CSS === 'undefined' || typeof CSS.registerProperty !== 'function') return;
    this._bgPropsRegistered = true;
    const defs = [
      { name: '--tw-bg-x', syntax: '<length>', inherits: false, initialValue: '0px' },
      { name: '--tw-bg-y', syntax: '<length>', inherits: false, initialValue: '0px' },
      { name: '--tw-bg-s', syntax: '<number>', inherits: false, initialValue: '1' },
    ];
    for (const d of defs) {
      try { CSS.registerProperty(d); } catch (_) { /* 已注册或浏览器不支持：忽略，功能不降级 */ }
    }
  },

  syncGridBg(ctx, x, y, s) {
    const { ctrl } = ctx;
    const root = ctrl && ctrl._el;
    if (!root || !root.style) return;
    this.registerBgProps();
    const scale = this.clamp(s);
    root.style.setProperty('--tw-bg-x', Math.round(x || 0) + 'px');
    root.style.setProperty('--tw-bg-y', Math.round(y || 0) + 'px');
    root.style.setProperty('--tw-bg-s', String(scale));
  },

  /** 屏幕坐标 → 画布坐标（内容坐标，未缩放空间）。 */
  screenToCanvas(ctx, clientX, clientY) {
    const { ctrl } = ctx;
    return this.toCanvas(ctrl && ctrl._canvas, ctrl && ctrl._canvasOffset, clientX, clientY);
  },


  /** 以屏幕点 (clientX, clientY) 为焦点缩放：该点下方的画布内容保持不动。
   *  （Excalidraw / Figma 的滚轮缩放手感；不用中心缩放，否则「放大的东西跑没了」。） */
  zoomAt(ctx, clientX, clientY, factor) {
    const { ctrl } = ctx;
    const canvas = ctrl && ctrl._canvas;
    if (!canvas) return;
    const nv = this.zoomedView(canvas, ctrl._canvasOffset, clientX, clientY, factor);
    if (nv === ctrl._canvasOffset) return;   // 已达上下限
    this.set(ctx, nv.x, nv.y, nv.scale);
  },

  /** 平移（屏幕像素增量；tx 作用在 scale 之前，故无需除以缩放比）。 */
  panBy(ctx, dx, dy) {
    const { ctrl } = ctx;
    const off = this.getOffset(ctrl);
    this.set(ctx, off.x + dx, off.y + dy, this.getScale(ctrl));
  },

  // ── 通用纯函数（便签画布与思维子弹共用同一套数学，避免各写一份）──
  // 入参 view = {x, y, scale}；这些函数只读不写，由调用方自行落库。

  /** 由 view 取缩放比（缺省/非法 → 1）。 */
  scaleOf(view) {
    return this.clamp(view && typeof view.scale === 'number' ? view.scale : 1);
  },

  /** 屏幕 → 画布坐标（rect 已含 transform）。 */
  toCanvas(canvas, view, clientX, clientY) {
    if (!canvas) return { x: clientX, y: clientY };
    const r = canvas.getBoundingClientRect();
    const s = this.scaleOf(view);
    return { x: (clientX - r.left) / s, y: (clientY - r.top) / s };
  },


  /** 可见视口中心（屏幕坐标）：
   *  · 传入 root（层根 .scroll-typewriter-feature = 窗口布局盒）时 → 窗口几何中心；
   *    recenter / fitView / 按钮缩放共用此基准，让内容真正落在窗口绝对中央。 / 按钮缩放共用此基准，让内容真正落在窗口绝对中央。
   *  · 不传 root 时 → 画布布局盒中心（保底兼容，不改变导图等既有调用）。
   *  ⚠️ 切勿改用 canvas.getBoundingClientRect() 的中心：那是「变换后」的盒（rect.left 已含 tx、
   *  width 已乘 s），会随平移量漂移；点 +/- 时以此为中心等于「缩放到画布内容中心」，
   *  而该点常在屏幕外 → 内容「放大即跑位」，须双击 fit 才回中。 */
  viewportCenter(canvas, view, root) {
    if (!canvas) return null;
    if (root) {
      const rr = root.getBoundingClientRect();
      return {
        x: rr.left + (root.clientWidth || rr.width) / 2,
        y: rr.top + (root.clientHeight || rr.height) / 2,
      };
    }
    const r = canvas.getBoundingClientRect();
    const s = this.scaleOf(view);
    const vx = (view && Number(view.x)) || 0;
    const vy = (view && Number(view.y)) || 0;
    // rect.left = 布局左 + tx ⇒ 布局左 = rect.left - tx；布局宽 = rect.width / s
    return { x: (r.left - vx) + (r.width / s) / 2, y: (r.top - vy) + (r.height / s) / 2 };
  },

  /** 以屏幕点为焦点缩放，返回新 view（原 view 不变）。 */
  zoomedView(canvas, view, clientX, clientY, factor) {
    if (!canvas) return view;
    const s = this.scaleOf(view);
    const s2 = this.clamp(s * factor);
    if (Math.abs(s2 - s) < 1e-6) return view;
    const r = canvas.getBoundingClientRect();
    const vx = (view && Number(view.x)) || 0;
    const vy = (view && Number(view.y)) || 0;
    // rect.left = layoutOriginX + vx ⇒ layoutOriginX = rect.left - vx
    const layoutX = r.left - vx;
    const layoutY = r.top - vy;
    const cx = (clientX - r.left) / s;
    const cy = (clientY - r.top) / s;
    return { x: clientX - layoutX - cx * s2, y: clientY - layoutY - cy * s2, scale: s2 };
  },

  // ── 视口序列化（唯一入口）──
  // 历史上三条存储链路各自手写 view ↔ 存储 的转换，结果思维子弹那条漏了 scale，
  // 导致「导图缩放重启即丢」。统一走这两个函数后，任何一条链路都不可能再漏字段。

  /** view → 存储形态；全空（无位移且 100%）返回 null（与原「无存档视野」语义一致）。 */
  viewToStore(view, opts) {
    if (!view || typeof view !== 'object') return null;
    const keepEmpty = !!(opts && opts.keepEmpty);
    const x = Number(view.x) || 0;
    const y = Number(view.y) || 0;
    const s = this.scaleOf(view);
    if (!keepEmpty && !x && !y && s === 1) return null;
    return { x, y, scale: s };
  },

  /** 存储形态 → view；缺失/非法一律回退（scale 缺省 1）。 */
  viewFromStore(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.x !== 'number' && typeof raw.y !== 'number') return null;
    return { x: Number(raw.x) || 0, y: Number(raw.y) || 0, scale: this.clamp(raw.scale == null ? 1 : raw.scale) };
  },

  /** 由内容包围盒算出「适应内容」的 view（纯计算，不写回）。
   *  默认不放大超过 1（小品内容被放到 3x 会很难看），可用 opts.maxScale 放开。 */
  fitView(canvas, bb, opts) {
    const o = opts || {};
    const LW = (canvas && canvas.clientWidth) || o.fallbackW || 1;
    const LH = (canvas && canvas.clientHeight) || o.fallbackH || 1;
    const pad = o.pad == null ? 48 : o.pad;
    const bw = Math.max(1, (bb ? bb.maxX - bb.minX : 0) || 1);
    const bh = Math.max(1, (bb ? bb.maxY - bb.minY : 0) || 1);
    const maxS = o.maxScale == null ? 1 : o.maxScale;
    let s = Math.min((Math.max(1, LW - pad * 2)) / bw, (Math.max(1, LH - pad * 2)) / bh);
    if (!isFinite(s) || s <= 0) s = 1;
    s = this.clamp(Math.min(s, maxS));
    const cx = bb ? (bb.minX + bb.maxX) / 2 : 0;
    const cy = bb ? (bb.minY + bb.maxY) / 2 : 0;
    // 平移量在 scale 之前生效：让包围盒中心落在目标中心 → tx = 目标中心 - s * 中心
    // 传入 root（窗口布局盒）时以窗口几何中心为目标并扣除画布在层根内的布局原点；
    // 缩放比仍按画布可用区（LW/LH）算，避免内容被底部机身遮挡。
    const root = o.root;
    const centerX = root ? (root.clientWidth || 0) / 2 - (canvas.offsetLeft || 0) : LW / 2;
    const centerY = root ? (root.clientHeight || 0) / 2 - (canvas.offsetTop || 0) : LH / 2;
    return { x: Math.round(centerX - s * cx), y: Math.round(centerY - s * cy), scale: s };
  },

  /** 滚轮增量 → 缩放因子（指数，保证上下滚手感对称；对触控板碎增量同样平滑）。 */
  wheelFactor(deltaY) {
    const d = Math.max(-this.WHEEL_CLAMP, Math.min(this.WHEEL_CLAMP, Number(deltaY) || 0));
    return Math.exp(-d * this.WHEEL_K);
  },
};

// 测试 harness（loadModule 剥离 import）兼容：挂到 globalThis，
// 供剥离 import 后的模块经全局解析（与 NotesState / twConfig 同处理）。
if (typeof globalThis !== 'undefined') {
  globalThis.CanvasViewport = CanvasViewport;
}
