import { TypewriterStore } from '../../services/TypewriterStore.js';
import { PointerSession } from '../../utils/pointerSession.js';
import { MindmapDoc } from './mindmapDoc.js';
import { MindmapLayout } from './mindmapLayout.js';
import { MindmapExport } from './mindmapExport.js';
import { MindmapMermaidExport } from './mindmapExportMermaid.js';
import { MindmapImportMermaid } from './mindmapImportMermaid.js';
import { MindmapImportOutline } from './mindmapImportOutline.js';
import { noteCardBox } from './mindmapNoteCard.js';
import { LinkLayer } from '../../services/LinkLayer.js';
// 文本输入来源判定（Shadow DOM 安全）：见 utils/domRef 的 isFromTextEntry 注释
import { isFromTextEntry } from '../../utils/domRef.js';
// 节点搜索的匹配与摘要（与便签/写作档卡片搜索共用同一纯函数模块）
import { rankNotes, excerpt } from '../../utils/cardSearch.js';
// 撤销/重做栈（快照式；导图这份文档独享一份历史）
import { UndoStack } from '../../services/undoStack.js';
import { CanvasViewport } from '../../services/CanvasViewport.js';
import { CanvasZoomUI } from '../../services/CanvasZoomUI.js';
import { CanvasGestures } from '../../services/CanvasGestures.js';
import { CanvasKeys } from '../../services/CanvasKeys.js';
import { SpatialIndex } from '../../services/SpatialIndex.js';
import { MAX_LEN } from './twConfig.js';

// 节点上的「备注」标记：实心倒三角，放在胶囊右端、文字右侧（见 .tw-mm-note-mark）
const ICON_NOTE_MARK = '<svg viewBox="0 0 12 12" width="9" height="9" aria-hidden="true"><path d="M1.6 3.6h8.8L6 9.6z" fill="currentColor"/></svg>';
// 与 twConfig.ICON_OUTLINE_MIND 同款：写作卡悬浮条的同名按钮用它，双向转换共用一套视觉
const ICON_OUTLINE_MIND = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h10M4 10h10M4 15h7"/><path d="M15 20v-8l5 4-5 4z"/></svg>';
// 剪贴板自定义类型：同类型导图组间复制粘贴携带颜色/坐标/备注；跨档只用 text/plain 大纲
const BOARD_MIME = 'application/x-bamboo-outline';

/**
 * mindmapFeature — 思维子弹（**独立文档**：子弹自由拖动 + 子弹之间自由连线）
 *
 * 数据边界（用户选定的方案 B）：
 *   - 便签：卡片/位置/尺寸/旋转/连线/平移，全在 TypewriterStore 的便签那套 key 里；
 *   - 子弹：nodes:{id,text,x,y} + links:{from,to} + 自己的一份视野平移，只在 KEY_MINDMAP 里。
 *   两边各自增删改、互不可见；跨档往来由剪贴板复制粘贴（导图选区 ↔ 便签/写作卡）
 *   与选区工具条「发送到写作模式」（导图→写作大纲卡）承担。
 *
 * 模型（默认自由拖拽；用户可主动点第三个机身键做「一键自动布局」，是可选动作而非强制）：
 *   - **位置即数据**：每颗子弹有 x/y，拖动就改数据、落盘；一键布局只是用户主动触发的坐标重排；
 *   - **连线即关系**：任意两颗之间可拉一条线（多对多、无父子、无根），一键删除。
 * 因此旧版的「树 / 层级 / 钉住 / 改父」整套都删了 —— 那是传统导图的的逻辑，不是这个模式要的。
 *
 * 交互（都做在节点与空白上，不占用机身控件）：
 *   双击空白        归位/适配全部子弹到视口中心（与便签模式双击空白一致）
 *   Shift+双击空白  在落点新建一颗子弹（保留鼠标新建入口）
 *   双击子弹 / F2   编辑文本（Enter 提交、Shift+Enter 换行、Esc 取消）
 *   拖动子弹        自由移动（落盘坐标）
 *   拖动右端圆点    拉出连线（落到另一颗上即成线；落到空白处松手 → 在落点自动新建一颗并连上）
 *   单击连线        选中（Delete 删除）；Esc 取消
 *   Enter           在选中子弹旁新建一颗（不连线）；Tab 新建一颗并连上（接轨最常用）
 *   Delete          删除选中子弹（连带其所有连线）或选中连线
 *   F 居中 / 拖动空白平移 / Esc 取消选中
 *   第三个机身键   一键自动布局（树状 ↓ / 横向 → / 放射 ◎ 循环；主动触发才重排，不改变自由拖拽模型）
 */
// 子弹样式：由导图模式下第一个机身按钮循环切换；索引存进导图文档（与便签零耦合）。
// 【已下架】0 经典 / 2 终端 / 4 草图 / 5 玻璃。但「索引 ↔ 视觉」映射必须冻结：样式索引随文档落盘，
// 一旦重编号，老文档的子弹样式会整体错位变样。故只从可切换列表 MM_STYLE_AVAILABLE 里剔除，
// 索引号原样保留（load 时把下架档位统一迁到首档，见下）。
const MM_STYLE_NAMES = ['经典', '方角', '终端', '胶囊点', '草图', '玻璃'];
const MM_STYLE_COUNT = MM_STYLE_NAMES.length;
const MM_STYLE_AVAILABLE = [1, 3];   // 在售档位：方角 / 胶囊点

export const MindmapFeature = {
  NODE_MAX_W: 220,          // 子弹最大宽度（px，超长文本换行）
  NODE_CAP: 500,            // 子弹数软上限阈值：仅作性能软警戒提示，不再硬阻断（剔除已让渲染成本与总量脱钩，可无限生长）
  // 每颗子弹可单独着色：'' = 默认（随主题）；其余为任意 CSS 颜色值
  MM_COLORS: ['', '#e6b450', '#5ec8a0', '#5b9bff', '#ef8a9c', '#b58cff', '#8fd0e8'],
  SAVE_DEBOUNCE: 400,

  // ── 状态归属（D3 定界）──
  // 思维子弹模式是一个「独立文档子系统」：其文档状态（_nodes/_links/_view/_sel*/_style/_groupId）
  // 刻意不并入便签的 NotesState，而是自持于本单例。原因：
  //   ① 它经 ctx 边界对齐宿主，但只取 ctx.ctrl 的宿主行为（_refreshScreenMeta / _showScreenMsg），
  //      自身数据真源即此处，不依赖 NotesState；
  //   ② 导出/布局这类纯逻辑又进一步抽离到独立纯模块 MindmapLayout / MindmapExport（见 D2），
  //      本文件只持有「状态 + DOM + 交互」。
  // 因此「模块接收 state」解耦在导图侧表现为：边界用 ctx（仅收 ctrl），内部文档状态自治。
  _active: false,
  _groupId: null,          // 当前思维导图组 id（对应 typewriter:mindmap-index.current）
  _nodes: [],
  _links: [],
  _view: null,
  _style: MM_STYLE_AVAILABLE[0],   // 子弹样式索引：导图模式下第一个机身按钮在在售档位内循环切换
  _selId: null,
  _noteLayer: null,        // 备注卡片挂载层（mount 时注入）
  _noteCards: null,        // 备注卡片：Map<id, {box, input}>，可同时展开多张
  _tbNoteBtn: null,        // 工具条「节点笔记」按钮缓存（_updateToolbar 每帧会跑，不再每帧 querySelector）
  _tbUnlinkBtn: null,      // 工具条「断开局部连线」按钮缓存（只在多选 ≥2 时显示）
  _tbSize: null,           // 工具条尺寸缓存 {h, hw}：尺寸固定，只在首次/重建后量一次（避免每帧强制回流）
  // 分享卡预览：单击 PNG 按钮打开浮层，不新增工具条按钮
  _pngPreview: null,        // 预览浮层（懒建，挂在根层）
  _pngPreviewImg: null,     // 预览图；点它即复制
  _pngPreviewCopyBtn: null, // 浮层内的复制按钮
  _pngPreviewTitle: null,   // 浮层内的临时标题输入框
  _pngPreviewHint: null,    // “未展开备注没进图”提示行
  _pngTitleOverride: '',    // 本次预览的标题覆盖；打开预览时重置，不写回模型
  _pngTitleTimer: 0,        // 标题输入防抖
  _pngPreviewPayload: null, // 当前预览对应的只读快照入参
  _pngPreviewCache: null,   // {key, src} 同一选区反复预览不重复渲染
  _pngPreviewSeq: 0,        // 异步竞态序号
  _pngPreviewOutside: null, // document 外部点击监听（打开时挂、关闭时摘）
  _pngPreviewKey: null,     // Esc 监听
  _els: null,               // Map<id, el>
  _nodeGeo: new Map(),      // Map<id, {cx,cy,hw,hh,rot}> 节点几何缓存（离屏卸载后供连线按缓存绘制，剔除核心）
  _visibleIds: null,        // Set<id> 当前可见节点（供 LinkLayer 连线剔除；null=全绘）
  _dragSet: null,           // 拖拽中的节点集合（pin，剔除时不被卸载）
  _cullRaf: 0,              // 剔除重算的 rAF 句柄
  _CULL_MARGIN: 300,        // 视口外扩（屏幕 px）预挂载，避免滚动露白
  _CULL_MIN_NODES: 60,      // 节点数低于此不剔除，避免小图无谓的挂载/卸载抖动
  _nodePool: null,          // 离屏节点 DOM 回收池（复用已挂好的连线锚点/监听，消除反复 createElement 抖动）
  _POOL_CAP: 256,           // 回收池上限（超出则丢弃），约束内存
  _spatial: null,           // SpatialIndex：节点几何空间索引（剔除 + 框选/命中 共用，消除 O(N) 全量扫描）
  _spatialDirty: true,      // 结构变更后置脏，下次查询前惰性重建（O(N) 一次，之后查询 O(log N)）
  _nodeMap: null,           // id -> node 映射（_rebuildSpatial 顺带构建，供剔除 O(1) 反查节点对象）
  _nodeMapSrc: null,        // _nodeMap 对应的 _nodes 引用：引用一变即惰性重建，保证 _nodeById 既 O(1) 又始终最新
  _selSet: null,            // 框选多选集合：Set<id>（思维子弹模式框选删除用）
  _marquee: null,           // 框选矩形 DOM
  _marqueeRect: null,       // 框选矩形几何（画布局部 px）
  _editId: null,
  _undoStack: null,         // 撤销/重做栈（仅导图文档；便签那份在 TypewriterFeature）
  _ctrl: null,              // 宿主（便签功能实例），经 ctx.ctrl 注入，用于提示条与种子数据
  _layoutCursor: { structured: 0, flat: 0 },   // 自动布局循环游标：结构组 / 扁平组各自独立推进
  LAYOUT_MODES: [           // 一键自动布局的可用模式（循环顺序）
    // 结构布局：只吃 links，要求图里真有层次（判据见 MindmapLayout.isStructured）
    { id: 'tree', label: '树状 ↓' },
    { id: 'horizontal', label: '横向 →' },
    { id: 'radial', label: '放射 ◎' },
    // 扁平布局：图里没层次时循环这两项。此时跑结构布局必然退化 ——
    // 树状只是「排成一行」，放射会把所有子弹算到原点、叠成一坨。
    { id: 'grid', label: '网格 ▦', flat: true },
    { id: 'ring', label: '环形 ○', flat: true },
  ],

  // ===== 生命周期 =====

  /** 在宿主 wrap 内建层（默认隐藏），并绑定一次全局监听 */
  mount(ctx, wrapEl) {
    if (this._el) return;
    const { ctrl } = ctx;
    this._ctrl = ctrl || null;
    const layer = document.createElement('div');
    layer.className = 'tw-mm';
    layer.setAttribute('role', 'region');
    layer.setAttribute('aria-label', '思维子弹画布');
    layer.hidden = true;
    layer.innerHTML = `
      <div class="tw-mm-canvas">
        <svg class="tw-links" aria-hidden="true"></svg>
        <div class="tw-mm-nodes"></div>
      </div>
      <div class="tw-mm-empty" hidden>
        <p class="tw-mm-empty-title">思维子弹还是空的</p>
        <p class="tw-mm-empty-sub">输入文字按回车打印子弹 · Shift+双击空白落点新建<br>拖节点自由移动 · Alt+拖节点复制 · 拖右侧圆点（或按住 Shift 拖节点）连线，拖到空白松手自动新建子弹<br>Shift+空白拖拽框选 · Delete 删除选中<br>从便签复制后在画布粘贴（Ctrl/⌘+V）可从便签导入</p>
      </div>`;
    // 【必须插在机身之前】wrap 是列向 flex：画布(flex:1) → 机身(flex:none) → [导图层]。
    // 若把导图层 append 在机身后，隐藏画布后顺序就变成「机身 → 导图层」，机身会被顶到顶部。
    const beeper = wrapEl.querySelector('.tw-beeper');
    if (beeper) wrapEl.insertBefore(layer, beeper);
    else wrapEl.appendChild(layer);
    this._el = layer;
    this._canvas = layer.querySelector('.tw-mm-canvas');
    this._svg = null;
    // 连线层（与便签模式共用 LinkLayer：同一套渲染/拖拽连接/悬浮控件）
    this._linkLayer = new LinkLayer({
      container: this._canvas,
      nodeSelector: '.tw-mm-node',
      getNodeMap: () => this._els,
      getLinks: () => this._links,
      setLinks: (a) => { this._links = a; },
      addLink: (f, t) => {
        const next = MindmapDoc.addLink(this._nodes, this._links, f, t);
        if (!next) return false;
        this._mutate(() => { this._links = next; });   // 连线可撤销（B1）
        return true;
      },
      removeLink: (f, t) => { let r; this._mutate(() => { r = MindmapDoc.removeLink(this._links, f, t); this._links = r; }); },  // 删线可撤销（B1）
      removeLinksOf: (id) => { this._links = this._links.filter((l) => l.from !== id && l.to !== id); },
      onChange: () => this._scheduleSave(),
      // 剔除后节点可能离屏卸载：连线端点优先用实时 DOM 几何，离屏时回退 _nodeGeo 缓存（见 _cullView）。
      // 拖动期只对「被拖节点」用 _nodeGeo 缓存 + 位移推导（transform 不改变 offset*，不脏布局）；
      // 非拖动节点仍取实时 DOM 几何，避免缓存陈旧导致无关连线端点跳动。
      getGeom: (id) => {
        const off = this._dragOffsets && this._dragOffsets.get(id);
        if (off) {
          const g0 = this._nodeGeo.get(id);
          if (g0) return { cx: g0.cx + off.dx, cy: g0.cy + off.dy, hw: g0.hw, hh: g0.hh, rot: g0.rot };
        }
        const el = this._els.get(id);
        if (el && el.parentNode) return this._geoOf(el);
        return this._nodeGeo.get(id) || null;
      },
      isDragging: () => !!this._dragOffsets,
      // 连线剔除：两端都不在视口时不绘制该连线（配合节点剔除，渲染成本真正随视野封顶）。
      // 【漏画根因】旧实现只读 _visibleIds（上次 cull 的快照）：手工拉线只 render 不 cull、
      // 节点刚拖进视口时快照过时 → 新连线两端被误判「都不可见」而不画，动一下画布 cull 后才出现。
      // 改为：节点仍挂在 DOM（可见或选中/编辑 pin 保活）即判可见；只有两端都真被卸载才剔除。
      isVisible: (id) => this._isLinkVisible(id),
      anchorClass: 'tw-link-anchor',
      // 拖出连线后落到空白处松手：自动新建一颗子弹并连上（思维子弹专属；便签/写作不传=落空作废）
      onCreateFromDrop: (fromId, clientX, clientY) => this._createBulletFromDrop(fromId, clientX, clientY),
      // 锚点悬停提示补充「拖到空白可新建」语义（与搜索/缩放条的提示口径一致）
      decorateAnchor: (a) => {
        a.title = '拖到另一颗子弹建立连线；拖到空白处松手自动新建并连上';
        a.setAttribute('aria-label', '拖到另一颗子弹建立连线；拖到空白处松手自动新建并连上');
      },
      toast: (m) => this._msg(m),
    });
    this._nodeBox = layer.querySelector('.tw-mm-nodes');
    this._empty = layer.querySelector('.tw-mm-empty');
    this._els = new Map();
    this._nodePool = [];            // 离屏节点 DOM 回收池
    this._nodeGeo = new Map();      // 剔除几何缓存
    this._spatial = new SpatialIndex();   // 空间索引（剔除+框选共用）
    this._spatialDirty = true;
    this._nodeMap = new Map();
    this._visibleIds = null;
    this._dragSet = null;
    this._cullRaf = 0;
    this._initToolbar(layer);
    this._initNoteEditor(layer);
    this._initUndo();
    this._bindLayer();
    this._mountZoomUI();
  },

  /** 缩放控件（思维子弹）：与便签模式共用 CanvasZoomUI，挂层根（不随画布 transform）。 */
  _mountZoomUI() {
    if (!this._el || typeof CanvasZoomUI === 'undefined') return;
    const mm = this;
    this._zoomUI = CanvasZoomUI.mount(this._el, {
      getCanvas: () => mm._canvas,
      getView: () => mm._view,
      setView: (v) => mm._setView(v.x, v.y, v.scale),
      // 焦点取画布「布局盒」中心（可见视口中心）；用 getBoundingClientRect() 中心会随平移漂移
      zoomAtCenter: (f) => {
        const p = CanvasViewport.viewportCenter(mm._canvas, mm._view);
        if (!p) return;
        mm._zoomAt(p.x, p.y, f);
      },
      reset: () => {
        const p = CanvasViewport.viewportCenter(mm._canvas, mm._view);
        if (!p) return;
        // 保持视口中心内容不动，仅把缩放比归位 100%
        mm._zoomAt(p.x, p.y, 1 / CanvasViewport.scaleOf(mm._view));
      },
      fit: () => mm._fitToView(),
      // 抓手（对齐 Excalidraw 手工具，移动端替代双指捏合）：复用桌面端已有的 handTool 机制
      onHand: () => mm._toggleHand(),
      isHandActive: () => !!(mm._hand && mm._hand.state && mm._hand.state.handTool),
      // 全部节点笔记：一键展开/收起（见 _toggleAllNoteEditors）
      onToggleAllNotes: () => mm._toggleAllNoteEditors(),
      isAllNotesOpen: () => mm._isAllNotesOpen(),
      // 从 Mermaid 导入：常驻入口（不依赖选区），见 _openMermaidImport。
      // 交互与搜索键一致：点开即开（点浮层外关闭）；再次点按钮时，外部点击先关、click 再开 → 重开。
      onImport: () => mm._openMermaidImport(),
      // 分享卡 PNG：常驻入口 —— 选区工具条无选中即隐藏，「未框选导出整图」只能从缩放条进。
      // 交互与搜索键一致（同上）。
      onSharePng: () => mm._openPngPreview(),
      // 节点搜索：缩放条放大镜打开画布内搜索浮层（与便签/写作档 onSearch 同一机制）
      onSearch: () => mm._openNodeSearch(),
      // 画布底纹：与便签/写作共用同一份设置（状态挂在宿主 ctrl 上）
      onBg: () => { if (mm._ctrl && typeof mm._ctrl._toggleBgMode === 'function') mm._ctrl._toggleBgMode(); },
      getBgMode: () => (mm._ctrl && mm._ctrl._bgMode) || 'none',
      // 光效：与便签/写作共用同一个浮层与参数（状态挂在宿主 ctrl 上）
      onLight: () => { if (mm._ctrl && typeof mm._ctrl._toggleLightPanel === 'function') mm._ctrl._toggleLightPanel(); },
      isLightOn: () => !!(mm._ctrl && typeof mm._ctrl._isLightOn === 'function' && mm._ctrl._isLightOn()),
      // 机身浮动（三档共用）：机身 DOM 与开关状态都在宿主 ctrl 上，导图 bar 只转发开合与高亮态
      onFloat: () => { if (mm._ctrl && typeof mm._ctrl._toggleFloatMode === 'function') mm._ctrl._toggleFloatMode(); },
      isFloatActive: () => !!(mm._ctrl && mm._ctrl._floatMode),
      // 文件组入口（导图档）：原右上角角控件已撤，改为缩放条入口 + 右侧文件组抽屉；
      // 抽屉归宿主 ctrl（TypewriterFeature）统一管理，导图这条 bar 只转发开合与开合态。
      onDocGroups: () => { if (mm._ctrl && typeof mm._ctrl._toggleDocDrawer === 'function') mm._ctrl._toggleDocDrawer(); },
      isDocGroupsActive: () => !!(mm._ctrl && (typeof mm._ctrl._isDocGroupsOpen === 'function'
        ? mm._ctrl._isDocGroupsOpen()
        : (mm._ctrl._docPanel && mm._ctrl._docPanel.classList.contains('is-open')))),
    });
  },

  /** 以可见视口中心为焦点缩放（键盘/按钮等没有光标位置的入口；焦点须为布局盒中心） */
  _zoomByCenter(factor) {
    const p = CanvasViewport.viewportCenter(this._canvas, this._view);
    if (!p) return;
    this._zoomAt(p.x, p.y, factor);
  },

  /** 缩放归位 100%（保持视口中心的内容不动） */
  _zoomReset() {
    const p = CanvasViewport.viewportCenter(this._canvas, this._view);
    if (!p) return;
    this._zoomAt(p.x, p.y, 1 / CanvasViewport.scaleOf(this._view));
  },

  /** 适应内容：按全部子弹包围盒算出「居中 + 缩放」的视口。 */
  _fitToView() {
    if (!this._canvas) return;
    if (!this._nodes || !this._nodes.length) { this._centerView(); return; }
    const bb = this._bounds();
    const v = CanvasViewport.fitView(this._canvas, bb);
    this._setView(v.x, v.y, v.scale);
  },

  /** 适应选区：把当前选中（单选/框选）的子弹居中并缩放到合适；无选区则降级为 _fitToView。 */
  _fitSelectionToView() {
    if (!this._canvas) return;
    const ids = (this._selSet && this._selSet.size)
      ? Array.from(this._selSet)
      : (this._selId ? [this._selId] : []);
    if (!ids.length) { this._fitToView(); return; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, any = false;
    for (const id of ids) {
      const el = this._els.get(id);
      if (!el) continue;
      const x = parseFloat(el.style.left) || 0;
      const y = parseFloat(el.style.top) || 0;
      const w = el.offsetWidth || 200, h = el.offsetHeight || 120;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
      any = true;
    }
    if (!any) { this._fitToView(); return; }
    const v = CanvasViewport.fitView(this._canvas, { minX, minY, maxX, maxY });
    this._setView(v.x, v.y, v.scale);
  },

  /** 选中浮动工具条：图标按钮 + 一级内联色盘（6 色圆点直接在条内，无需弹窗） */
  _initToolbar(layer) {
    const tb = document.createElement('div');
    tb.className = 'tw-mm-toolbar';
    tb.hidden = true;

    // 图标按钮行：复制 + 删除（连线用节点右侧锚点、编辑双击节点，均不重复放）
    const acts = [
      { act: 'dup',  icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>', title: '复制' },
      { act: 'del',  icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>', title: '删除子弹' },
      // 取消局部连线：只删两端都在框选内的线，连向选区外的线保留（单选时隐藏，见 _updateToolbar）
      { act: 'unlink', icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.07 0l2-2a5 5 0 0 0-7.07-7.07l-1 1"/><path d="M14 11a5 5 0 0 0-7.07 0l-2 2a5 5 0 0 0 7.07 7.07l1-1"/><path d="M4 4l16 16"/></svg>', title: '断开选中节点之间的连线（连向选区外的线保留）' },
      // 备注：子弹保持短关键词，细节写进备注（不显示在画布，导出时作为缩进引用）
      { act: 'note', icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h16M4 10h16M4 15h10M4 20h7"/></svg>', title: '节点笔记（导出时作为缩进引用）' },
      // 局部分享：只导高亮节点 + 两端都在选区内的线；展开的备注进图
      { act: 'png', icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 18 5-5 4 4 3-3 4 4"/></svg>', title: '预览选区 PNG（含已展开的备注）' },
      // 复制为 Mermaid：整图/框选分支 → flowchart 文本，粘贴进笔记由 Obsidian 内置 Pele 渲染
      { act: 'mermaid', icon: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="5" r="2"/><circle cx="19" cy="19" r="2"/><path d="M7 5h5a3 3 0 0 1 3 3v8a3 3 0 0 0 2 3"/></svg>', title: '复制为 Mermaid 图表（粘贴到笔记自动出图）' },
      // 跨档：选中分支 → 写作模式的一张大纲卡（备注折成缩进子行，长选区先确认）
      { act: 'sendWriteOutline', icon: ICON_OUTLINE_MIND, title: '发送到写作模式（生成一张大纲卡）' },
    ];
    acts.forEach(({ act, icon, title }) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.act = act;
      b.title = title;
      b.innerHTML = icon;
      b.className = 'tw-mm-tb-btn';
      tb.appendChild(b);
    });

    // 分隔线
    const sep = document.createElement('span');
    sep.className = 'tw-mm-tb-sep';
    tb.appendChild(sep);

    // 一级内联色盘：6 色圆点直接排列在工具条内，点击即改色（无需弹窗）
    this.MM_COLORS.forEach((c) => {
      const s = document.createElement('button');
      s.type = 'button';
      s.className = 'tw-mm-swatch';
      s.dataset.color = c;
      s.title = c ? '着色' : '默认色';
      if (c) s.style.background = c;
      tb.appendChild(s);
    });

    layer.appendChild(tb);
    this._toolbar = tb;
    // 缓存「节点笔记」按钮并作废尺寸缓存：_updateToolbar 在平移/缩放时每帧都跑，
    // 这两项避免每帧 querySelector 与 offsetWidth/offsetHeight（后者会强制回流）
    this._tbNoteBtn = tb.querySelector('button[data-act="note"]');
    // 「断开局部连线」只在多选 ≥2 时有意义：初始隐藏，由 _updateToolbar 按选区显隐
    this._tbUnlinkBtn = tb.querySelector('button[data-act="unlink"]');
    if (this._tbUnlinkBtn) this._tbUnlinkBtn.hidden = true;
    this._tbSize = null;

    // 工具条上的交互不冒泡到画布（否则会触发平移 / 误触）
    tb.addEventListener('pointerdown', (e) => e.stopPropagation());
    tb.addEventListener('click', (e) => {
      // 色块点击
      const swatch = e.target.closest('.tw-mm-swatch');
      if (swatch) {
        e.stopPropagation();
        this._setColorForSelection(swatch.dataset.color);
        if (e.detail > 0) swatch.blur();   // 鼠标点击后交还焦点：否则空格会再着色 + 焦点框挂住
        return;
      }
      // 图标按钮点击（dup / del / unlink / note）
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'dup') this._duplicateSel();
      // 「删除」键同时服务单选与框选：框选后 _selId 已被清空（见 _selectInRect），
      // 若只走 _deleteSel() 会因 !_selId 直接 return —— 表现为「框选后点工具条删除没反应」。
      else if (act === 'del') {
        if (this._selSet && this._selSet.size) this._deleteMulSel();
        else this._deleteSel();
      }
      else if (act === 'unlink') this._unlinkSelected();
      else if (act === 'note') this._openNoteEditor();
      else if (act === 'png') {
        // 与搜索键一致：点击即打开（点浮层外关闭；再点按钮 = 外部 pointerdown 先关、click 再开 → 重开）
        this._openPngPreview();
      }
      else if (act === 'mermaid') this._exportMermaidSelection();
      else if (act === 'sendWriteOutline') this._sendToWriteOutline();
      if (e.detail > 0) b.blur();           // 鼠标点击后交还焦点：否则空格会再次 dup / del 选中
    });
  },

  /** 懒建预览浮层：缩略图 + 复制按钮；工具条本身不新增按钮 */
  _ensurePngPreview() {
    if (this._pngPreview) return this._pngPreview;
    const pop = document.createElement('div');
    pop.className = 'tw-mm-png-preview';
    pop.hidden = true;
    const label = document.createElement('div');
    label.className = 'tw-mm-png-preview-label';
    label.textContent = '分享卡预览';
    const titleInput = document.createElement('input');
    titleInput.type = 'text';
    titleInput.className = 'tw-mm-png-preview-title';
    titleInput.maxLength = 24;
    titleInput.placeholder = '默认标题 · 可点击修改';
    titleInput.addEventListener('input', () => {
      const t = titleInput.value.trim();
      this._pngTitleOverride = t;
      if (this._pngPreviewPayload) {
        this._pngPreviewPayload.title = t || this._defaultPngTitle(this._pngPreviewPayload.selectedIds) || '';
      }
      if (this._pngTitleTimer) clearTimeout(this._pngTitleTimer);
      this._pngTitleTimer = setTimeout(() => this._renderPngPreview(), 200);
    });
    const hint = document.createElement('div');
    hint.className = 'tw-mm-png-preview-hint';
    hint.hidden = true;
    const img = document.createElement('img');
    img.className = 'tw-mm-png-preview-img';
    img.alt = '分享卡预览';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'tw-mm-png-preview-copy';
    copyBtn.textContent = '复制 PNG 到剪贴板';
    copyBtn.addEventListener('click', () => {
      this._closePngPreview();
      this._exportSelectionPng();
    });
    pop.appendChild(label);
    pop.appendChild(titleInput);
    pop.appendChild(hint);
    pop.appendChild(img);
    pop.appendChild(copyBtn);
    (this._el || document.body).appendChild(pop);
    this._pngPreview = pop;
    this._pngPreviewImg = img;
    this._pngPreviewCopyBtn = copyBtn;
    this._pngPreviewTitle = titleInput;
    this._pngPreviewHint = hint;
    // 浮层内交互不冒泡到画布
    pop.addEventListener('pointerdown', (e) => e.stopPropagation());
    pop.addEventListener('click', (e) => e.stopPropagation());
    pop.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    return pop;
  },

  /** 单击 PNG 按钮：打开 1x 预览；复制只走浮层里的明确按钮 */
  _openPngPreview() {
    if (!this._ctrl || typeof this._ctrl._renderMindmapPngPreview !== 'function') {
      this._msg('当前环境不支持分享卡预览');
      return;
    }
    this._pngTitleOverride = '';   // 标题覆盖只属于本次预览，不跨次携带
    const payload = this._collectPngPayload();
    if (!payload) { this._msg('还没有可导出的子弹'); return; }
    const pop = this._ensurePngPreview();
    this._pngPreviewPayload = payload;
    if (this._pngPreviewTitle) {
      // 默认留空：让「可输入」一眼可见；默认标题放在 placeholder 里，留空即采用
      this._pngPreviewTitle.value = '';
      this._pngPreviewTitle.placeholder = '默认：' + (payload.title || '思维子弹') + ' · 可修改';
    }
    if (this._pngPreviewHint) {
      const skipped = payload.collapsedNoteCount || 0;
      this._pngPreviewHint.hidden = !skipped;
      this._pngPreviewHint.textContent = '有 ' + skipped + ' 条未展开备注未进图';
    }
    pop.hidden = false;
    // 定位与打开交互统一成搜索浮层同款：贴缩放条下方、以整条缩放条为锚（不再锚选区工具条 / 固定顶部）
    this._positionBelowZoomBar(pop);
    if (!this._pngPreviewOutside) {
      this._pngPreviewOutside = (e) => {
        const path = e.composedPath ? e.composedPath() : [];
        // 与搜索一致：只认浮层自身，点浮层外任何地方（含缩放条/工具条按钮）都关闭
        if (path.indexOf(pop) >= 0) return;
        this._closePngPreview();
      };
      this._pngPreviewKey = (e) => { if (e.key === 'Escape') this._closePngPreview(); };
    }
    document.addEventListener('pointerdown', this._pngPreviewOutside, true);
    document.addEventListener('keydown', this._pngPreviewKey, true);
    this._renderPngPreview();
  },

  /** 关闭预览并注销 document 监听 */
  _closePngPreview() {
    const pop = this._pngPreview;
    if (!pop || pop.hidden) return;
    pop.hidden = true;
    this._pngPreviewSeq++;
    if (this._pngTitleTimer) { clearTimeout(this._pngTitleTimer); this._pngTitleTimer = 0; }
    if (this._pngPreviewOutside) document.removeEventListener('pointerdown', this._pngPreviewOutside, true);
    if (this._pngPreviewKey) document.removeEventListener('keydown', this._pngPreviewKey, true);
  },

  // ===== 节点搜索（缩放条放大镜）=====
  // 与便签 / 写作档的卡片搜索共用同一套浮层样式（.tw-card-search）与匹配算法（utils/cardSearch.js），
  // 差别只在搜索对象是子弹文本（含节点备注）与「跳转 = 居中 + 选中 + 短暂高亮」。浮层挂 .tw-mm-search 还
  // 同时在 CanvasGestures 的 CONTROL_SEL / INTERACTIVE_SEL 豁免表里（点浮层不会触发画布平移/框选）。
  /** 懒建搜索浮层（与便签/写作档的 _ensureCardSearch 同构） */
  _ensureNodeSearch() {
    if (this._nodeSearchEl) return this._nodeSearchEl;
    if (!this._el) return null;
    const box = document.createElement('div');
    box.className = 'tw-card-search tw-mm-search';
    box.hidden = true;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', '搜索并跳转子弹');
    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'tw-card-search-input';
    input.placeholder = '搜索子弹内容 · ↑↓ 选择 · 回车跳转';
    input.setAttribute('aria-label', '搜索子弹内容');
    const list = document.createElement('div');
    list.className = 'tw-card-search-list';
    list.setAttribute('role', 'listbox');
    box.appendChild(input);
    box.appendChild(list);
    // 浮层内交互不冒泡到画布：否则点结果会同时触发平移 / 取消选中
    box.addEventListener('pointerdown', (e) => e.stopPropagation());
    input.addEventListener('input', () => this._renderNodeSearch(input.value));
    input.addEventListener('keydown', (e) => {
      // 浮层内按键不漏给画布全局快捷键（与便签卡片搜索 / SearchBar 统一口径）
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); this._closeNodeSearch(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        this._moveNodeSearchActive(e.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const ids = this._nodeSearchIds || [];
        const id = ids[this._nodeSearchActive || 0];
        if (id) this._jumpToNode(id);
      }
    });
    list.addEventListener('click', (e) => {
      const item = e.target.closest && e.target.closest('.tw-card-search-item');
      if (item && item.dataset.id) this._jumpToNode(item.dataset.id);
    });
    this._el.appendChild(box);
    this._nodeSearchEl = box;
    return box;
  },

  /** 浮层贴到缩放条下方、以整条工具条中心为锚（与 typewriterFeature._positionCardSearch 同款）；
   *  只认宿主直接子级的 bar（本层 bar 是 CanvasZoomUI 挂在 this._el 下的直接子级）。
   *  导图三块浮层（节点搜索 / Mermaid 导入 / 分享卡 PNG）共用本函数，保证点开后的位置与交互一致。 */
  _positionBelowZoomBar(box) {
    if (!box || !this._el) return;
    const host = this._el;
    let bar = null;
    for (let i = 0; i < host.children.length; i += 1) {
      const c = host.children[i];
      if (c && c.classList && c.classList.contains('tw-zoom-bar')) { bar = c; break; }
    }
    const anchor = bar || (this._zoomUI && this._zoomUI.el) || null;
    if (!anchor || typeof anchor.getBoundingClientRect !== 'function') {
      box.style.left = '50%';
      box.style.top = '12%';
      box.style.transform = 'translateX(-50%)';
      return;
    }
    const hr = host.getBoundingClientRect();
    const ar = anchor.getBoundingClientRect();
    const bw = box.offsetWidth || 0;
    const cx = ar.left - hr.left + ar.width / 2;
    const maxLeft = Math.max(8, (hr.width || 0) - bw - 8);
    const left = Math.max(8, Math.min(maxLeft, cx - bw / 2));
    box.style.left = Math.round(left) + 'px';
    box.style.top = Math.round(ar.bottom - hr.top + 8) + 'px';
    box.style.transform = 'none';
  },

  _openNodeSearch() {
    const box = this._ensureNodeSearch();
    if (!box) return;
    box.hidden = false;
    this._nodeSearchActive = 0;
    const input = box.querySelector('.tw-card-search-input');
    if (input) input.value = '';
    this._renderNodeSearch('');
    this._positionBelowZoomBar(box);
    if (input) {
      try { input.focus({ preventScroll: true }); } catch (_) { input.focus(); }
    }
    // 点浮层外部关闭：capture 阶段，且用 composedPath 穿过 Shadow DOM（与便签档同款修复）
    if (!this._nodeSearchDocOff) {
      const doc = this._el.ownerDocument || document;
      this._nodeSearchDocOff = (e) => {
        const b = this._nodeSearchEl;
        if (!b || b.hidden) return;
        const path = (typeof e.composedPath === 'function') ? e.composedPath() : null;
        if (path ? path.indexOf(b) >= 0 : b.contains(e.target)) return;
        this._closeNodeSearch();
      };
      doc.addEventListener('pointerdown', this._nodeSearchDocOff, true);
    }
  },

  _closeNodeSearch() {
    const box = this._nodeSearchEl;
    if (!box || box.hidden) return;
    box.hidden = true;
    const input = box.querySelector('.tw-card-search-input');
    if (input && typeof input.blur === 'function') input.blur();
  },

  /** 按查询渲染候选列表：未输入时按画布顺序列出前 10 颗（便于直接浏览骨架）。 */
  _renderNodeSearch(query) {
    const box = this._nodeSearchEl;
    if (!box) return;
    const list = box.querySelector('.tw-card-search-list');
    if (!list) return;
    // 搜索对象：节点文本 + 节点备注（搜备注也能定位到这颗子弹；两者以换行拼接供 excerpt 取片段）
    const hay = (this._nodes || []).map((n, i) => {
      const note = String(n.note || '').trim();
      return { id: n.id, text: note ? String(n.text || '') + '\n' + note : String(n.text || ''), seq: i };
    });
    const rows = rankNotes(hay, query, 10);
    this._nodeSearchIds = rows.map((r) => r.note.id);
    this._nodeSearchActive = 0;
    list.textContent = '';
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'tw-card-search-empty';
      empty.textContent = query ? '没有匹配的子弹' : '还没有子弹';
      list.appendChild(empty);
      return;
    }
    rows.forEach((r, i) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'tw-card-search-item' + (i === 0 ? ' is-active' : '');
      item.dataset.id = r.note.id;
      item.setAttribute('role', 'option');
      const badge = document.createElement('span');
      badge.className = 'tw-card-search-level';
      badge.textContent = '子弹';
      const body = document.createElement('span');
      body.className = 'tw-card-search-text';
      body.textContent = excerpt(r.note.text, r.hit, query);
      item.appendChild(badge);
      item.appendChild(body);
      list.appendChild(item);
    });
  },

  _moveNodeSearchActive(delta) {
    const box = this._nodeSearchEl;
    if (!box) return;
    const items = Array.from(box.querySelectorAll('.tw-card-search-item'));
    if (!items.length) return;
    const next = Math.max(0, Math.min(items.length - 1, (this._nodeSearchActive || 0) + delta));
    this._nodeSearchActive = next;
    items.forEach((el, i) => el.classList.toggle('is-active', i === next));
    const active = items[next];
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' });
    }
  },

  /** 跳转：把目标子弹居中带进视野、选中它并短暂高亮。
   *  _focusNodes 走模型坐标（离屏被剔除的子弹也能定位）；高亮在 cull 重挂载后重试补加。 */
  _jumpToNode(id) {
    if (!id) return false;
    if (!(this._nodes || []).some((n) => n.id === id)) return false;
    this._closeNodeSearch();
    this._focusNodes([id]);
    this._select(id);
    const mark = (tries) => {
      const el = this._els.get(id);
      if (el) {
        el.classList.add('is-search-hit');
        // 【P3】定时器挂到节点元素自身并先清旧的：1.6s 内节点被剔除入池、复用给别的子弹时，
        // 复用方 _mountNode 会清掉残留 class，不会出现「复用后的别的节点亮一下」的错位高亮；
        // 同一节点连续跳转时旧定时器也不叠加。
        const prev = el._searchHitTimer;
        if (prev) clearTimeout(prev);
        el._searchHitTimer = setTimeout(() => {
          el.classList.remove('is-search-hit');
          el._searchHitTimer = null;
        }, 1600);
        return;
      }
      if (tries > 0) setTimeout(() => mark(tries - 1), 60);
    };
    mark(4);
    return true;
  },

  // ===== 从 Mermaid 文本导入（与导出成对：导出到笔记 → 改完贴回来继续编辑） =====

  /** 懒建导入浮层：一个大文本框 + 取消/导入。外观复用分享卡浮层的类。 */
  _ensureMermaidImport() {
    if (this._mmImport) return this._mmImport;
    const pop = document.createElement('div');
    pop.className = 'tw-mm-mermaid-import';
    pop.hidden = true;
    const label = document.createElement('div');
    label.className = 'tw-mm-mermaid-import-label';
    label.textContent = '从 Mermaid 文本导入（追加到当前画布）';
    const ta = document.createElement('textarea');
    ta.className = 'tw-mm-mermaid-import-input';
    ta.spellcheck = false;
    ta.placeholder = '粘贴 Mermaid 文本，例如：\nflowchart LR\n  n0["想法 A"]\n  n1["想法 B"]\n  n0 --- n1';
    const hint = document.createElement('div');
    hint.className = 'tw-mm-mermaid-import-hint';
    hint.textContent = '支持 flowchart / graph；实线 ---、虚线 -.-、箭头 --> 均可；style 颜色会保留';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'tw-mm-mermaid-import-cancel';
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => this._closeMermaidImport());
    const ok = document.createElement('button');
    ok.type = 'button';
    ok.className = 'tw-mm-mermaid-import-ok';
    ok.textContent = '导入';
    ok.addEventListener('click', () => this._doMermaidImport());
    const row = document.createElement('div');
    row.className = 'tw-mm-mermaid-import-actions';
    row.appendChild(cancel);
    row.appendChild(ok);
    pop.appendChild(label);
    pop.appendChild(ta);
    pop.appendChild(hint);
    pop.appendChild(row);
    (this._el || document.body).appendChild(pop);
    // Cmd/Ctrl+Enter 直接导入：粘贴长文本后不必再去点按钮
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this._doMermaidImport(); }
    });
    // 浮层内交互不冒泡到画布（否则会触发平移 / 取消选中）
    pop.addEventListener('pointerdown', (e) => e.stopPropagation());
    pop.addEventListener('click', (e) => e.stopPropagation());
    pop.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    this._mmImport = pop;
    this._mmImportInput = ta;
    return pop;
  },

  /** 打开导入浮层：贴缩放条下方（与搜索浮层同款定位），清空上次输入并聚焦 */
  _openMermaidImport() {
    const pop = this._ensureMermaidImport();
    pop.hidden = false;
    // 定位与打开交互统一成搜索浮层同款：贴缩放条下方、以整条缩放条为锚（不再画布居中）
    this._positionBelowZoomBar(pop);
    if (!this._mmImportOutside) {
      this._mmImportOutside = (e) => {
        const path = e.composedPath ? e.composedPath() : [];
        // 与搜索一致：只认浮层自身，点浮层外任何地方（含缩放条按钮）都关闭。
        // 再点导入键时：pointerdown 先关 → click 调 onImport 重新打开（重置输入），与搜索键行为一致。
        if (path.indexOf(pop) >= 0) return;
        this._closeMermaidImport();
      };
      this._mmImportKey = (e) => { if (e.key === 'Escape') this._closeMermaidImport(); };
    }
    document.addEventListener('pointerdown', this._mmImportOutside, true);
    document.addEventListener('keydown', this._mmImportKey, true);
    if (this._mmImportInput) {
      this._mmImportInput.value = '';
      this._mmImportInput.focus();
    }
  },

  /** 关闭导入浮层并注销 document 监听 */
  _closeMermaidImport() {
    const pop = this._mmImport;
    if (!pop || pop.hidden) return;
    pop.hidden = true;
    if (this._mmImportOutside) document.removeEventListener('pointerdown', this._mmImportOutside, true);
    if (this._mmImportKey) document.removeEventListener('keydown', this._mmImportKey, true);
  },

  /** 浮层「导入」按钮：取文本 → 解析入库，成功才关闭 */
  _doMermaidImport() {
    const ta = this._mmImportInput;
    const text = ta ? ta.value : '';
    if (!String(text).trim()) { this._msg('请先粘贴 Mermaid 文本'); return; }
    if (this._importMermaidText(text)) this._closeMermaidImport();
  },

  /**
   * 把 Mermaid 文本解析成子弹并**追加**到当前画布。
   *  - 只对「本次导入的这批」做布局，现有子弹的坐标一根都不动（导入不应打乱已排好的图）；
   *  - 画布已有内容时把新图整体挪到现有内容右侧，避免叠在一处；
   *  - 导入后把视口对准这批新子弹 —— 否则新图落在文档坐标的远处（纵向恒在布局原点附近），
   *    用户当前视野不在那里就完全看不到，表现为「导入成功但画布上什么都没有」；
   *  - 整批作为一步撤销（_mutate 在变更前留档）。
   * @returns {boolean} 是否真的导入了内容
   */
  _importMermaidText(text) {
    const parsed = MindmapImportMermaid.parse(text);
    if (!parsed || !parsed.nodes.length) { this._msg('没有识别到 Mermaid 节点'); return false; }

    const before = this._nodes.length;
    const idMap = new Map();   // Mermaid 别名（n0/nA…）→ 真实节点 id
    const newNodes = parsed.nodes.map((n) => {
      const id = MindmapDoc.newId();
      idMap.set(n.key, id);
      return { id, text: n.text, x: 0, y: 0, color: n.color || '', note: '' };
    });
    // 新子弹 id 集合：导入后用它把视口对准这批（不靠选区，免得污染用户的选择状态）
    const newIds = newNodes.map((n) => n.id);
    const newLinks = [];
    parsed.links.forEach((l) => {
      const from = idMap.get(l.from);
      const to = idMap.get(l.to);
      if (!from || !to || from === to) return;   // 悬空端点 / 自环：丢弃（normalize 也会拦，但先滤更省）
      newLinks.push({ from, to, route: 'straight', bend: 0, dash: l.dash === 'dashed' ? 'dashed' : 'solid' });
    });

    // 新子图自己排一次版：有结构的图用树状，纯散点用网格
    const pos = MindmapLayout.compute(
      MindmapLayout.isStructured(newNodes, newLinks) ? 'tree' : 'grid',
      newNodes, newLinks
    );
    // 已有内容 → 把新图平移到现有最右子弹的右侧（避免与已有子弹重叠）
    let dx = 0;
    if (before && pos.size) {
      let maxX = -Infinity;
      this._nodes.forEach((n) => { if (Number.isFinite(n.x) && n.x > maxX) maxX = n.x; });
      let minNewX = Infinity;
      pos.forEach((p) => { if (p.x < minNewX) minNewX = p.x; });
      if (Number.isFinite(maxX) && Number.isFinite(minNewX)) dx = maxX + 280 - minNewX;
    }
    newNodes.forEach((n) => {
      const p = pos.get(n.id);
      if (p) { n.x = p.x + dx; n.y = p.y; }
    });

    this._mutate(() => {
      // 合并后统一净化：去重 id、丢自环/重复连线、补齐字段
      const merged = MindmapDoc.normalize([...this._nodes, ...newNodes], [...this._links, ...newLinks]);
      this._nodes = merged.nodes;
      this._links = merged.links;
      if (!before) this._view = null;   // 空画布首次导入：让 render 后重新居中
    });
    this._scheduleSave();
    this.render();
    // 无论空/非空，都把视口对准新导入的这批：纵向不再锚在布局原点，
    // 否则用户在画布别处作业时，导入结果会落在视野之外（本次缺陷的根因）。
    this._focusNodes(newIds);

    const total = this._nodes.length;
    this._msg(total > this.NODE_CAP
      ? `已导入 ${newNodes.length} 颗（总数 ${total}，已达软上限，继续添加可能影响性能）`
      : `已导入 ${newNodes.length} 颗子弹`);
    return true;
  },

  /** 生成 1x 预览；与最终复制只差 scale，不新增第二套渲染口径 */
  async _renderPngPreview() {
    const pop = this._pngPreview;
    const payload = this._pngPreviewPayload;
    if (!pop || pop.hidden || !payload || !this._ctrl) return;
    const seq = ++this._pngPreviewSeq;
    const key = JSON.stringify([
      payload.selectedIds,
      Array.from(payload.noteTexts.entries()),
      payload.title || '',
    ]);
    if (this._pngPreviewCopyBtn) this._pngPreviewCopyBtn.disabled = true;
    if (this._pngPreviewCache && this._pngPreviewCache.key === key) {
      if (this._pngPreviewImg) {
        this._pngPreviewImg.src = this._pngPreviewCache.src;
        this._pngPreviewImg.classList.remove('is-refreshing');
      }
      if (this._pngPreviewCopyBtn) this._pngPreviewCopyBtn.disabled = false;
      return;
    }
    // 保留旧图直到新图就绪：清 src 会让连续输入时每次都闪一下空白
    if (this._pngPreviewImg) this._pngPreviewImg.classList.add('is-refreshing');
    try {
      const src = await this._ctrl._renderMindmapPngPreview(payload);
      if (seq !== this._pngPreviewSeq || pop.hidden) return;
      this._pngPreviewCache = { key, src };
      if (this._pngPreviewImg) {
        this._pngPreviewImg.src = src;
        this._pngPreviewImg.classList.remove('is-refreshing');
        this._pngPreviewImg.alt = '分享卡预览';
      }
    } catch (e) {
      if (seq !== this._pngPreviewSeq || pop.hidden) return;
      if (this._pngPreviewImg) {
        this._pngPreviewImg.classList.remove('is-refreshing');
        this._pngPreviewImg.alt = '预览生成失败：' + ((e && e.message) || e);
      }
    } finally {
      // 仍由同一序号持有浮层时才解锁（快速反复打开时不能让旧请求把新请求解锁）
      if (seq === this._pngPreviewSeq && this._pngPreviewCopyBtn) this._pngPreviewCopyBtn.disabled = false;
    }
  },

  /** 备注卡片改为多实例（每个节点一张，可同时展开多张）。此处只记录挂载层，卡片按需创建。 */
  _initNoteEditor(layer) {
    this._noteLayer = layer;
    this._noteCards = new Map();
  },

  /** 笔记卡片自动增高（随内容，封顶 260px）。input 为对应卡片的 textarea。
   *  注意：scrollHeight 不包含 placeholder —— 空状态若只按内容取高度，会小于占位文案所需，
   *  于是冒出滚动条。这里以 height:auto 让 CSS min-height 兜住下限（能容纳占位文案与首行输入），
   *  且只有内容超过上限时才把 overflow-y 改成 auto。 */
  _autoGrowNote(input) {
    const t = input;
    if (!t) return;
    const MAX = 260;
    t.style.height = 'auto';
    const need = t.scrollHeight || 0;
    t.style.height = Math.min(need, MAX) + 'px';
    t.style.overflowY = need > MAX ? 'auto' : 'hidden';
  },

  /** 节点在层根坐标系中的屏幕矩形：纯数学（几何缓存 + view），平移期零 DOM 布局读取。
   *  与组件渲染同一口径：canvas 的 translate(x,y) scale(s) + transform-origin 0 0。 */
  _nodeScreenRect(id, dx, dy) {
    const g = this._nodeGeo && this._nodeGeo.get(id);
    if (!g) return null;
    const v = this._view || { x: 0, y: 0, scale: 1 };
    const s = CanvasViewport.scaleOf(v);
    let w = g.hw * 2, h = g.hh * 2;
    const rad = (Number(g.rot) || 0) * Math.PI / 180;
    if (rad) {
      const c = Math.abs(Math.cos(rad)), sn = Math.abs(Math.sin(rad));
      const rw = w * c + h * sn, rh = w * sn + h * c;
      w = rw; h = rh;
    }
    const cx = v.x + s * (g.cx + (dx || 0)), cy = v.y + s * (g.cy + (dy || 0));
    const r2 = (n) => Math.round(n * 100) / 100;   // 消除旋转三角函数的浮点尾差
    return { left: r2(cx - s * w / 2), top: r2(cy - s * h / 2), width: r2(s * w), height: r2(s * h) };
  },

  /** 把某个节点的备注卡片贴到该节点下方（空间不够翻到上方），水平夹紧在画布内；
   *  同时给出箭头朝向（data-side）与指向节点的水平偏移（--caret-x），让它看起来「长在节点上」。
   *  【长看着手】坐标由 _nodeScreenRect 纯数学推导，绝不读 getBoundingClientRect / offsetHeight，
   *  消除平移期每帧「写 transform 后读 rect」的强制同步布局；几何口径仍与 PNG 导出共用 noteCardBox。 */
  _positionNoteCard(id) {
    const card = this._noteCards && this._noteCards.get(id);
    if (!card || !card.box) return;
    const box = card.box;
    const off = this._dragOffsets && this._dragOffsets.get(id);
    const local = this._nodeScreenRect(id, off ? off.dx : 0, off ? off.dy : 0);
    if (!local) return;
    // 节点整颗在视野外 → 卡片只隐藏、不卸载：逻辑上仍算「已展开」（_isNoteOpen 看 card.open），
    // 平移回来立刻重现。不能只在 x 上夹紧 —— 那会把视野外的卡片按到画布左右边缘，
    // 看起来像一堆无主笔记贴在边框上（「一键展开全部」时的典型观感问题）。
    local.right = local.left + local.width;
    local.bottom = local.top + local.height;
    const vw = this._vpW || this._el.clientWidth || 0;
    const vh = this._vpH || this._el.clientHeight || 0;
    const vp = { left: 0, top: 0, right: vw, bottom: vh, clientWidth: vw, clientHeight: vh };
    // 卡高在展开/输入自动增高时失效重测，平移期始终命中缓存
    const cardH = card.h || (card.h = box.offsetHeight || 150);
    const pos = noteCardBox(local, vp, 0, cardH);
    if (pos.hidden) { box.hidden = true; return; }
    box.hidden = false;
    box.style.width = pos.width + 'px';
    box.style.left = Math.round(pos.left) + 'px';
    box.style.top = Math.round(pos.top) + 'px';
    box.dataset.side = pos.side;
    box.style.setProperty('--caret-x', Math.round(pos.caretX) + 'px');
  },

  /** 展开/收起某个节点的备注卡片（再点标记或工具条键 = 收起）。
   *  多实例：打开一张不会关闭其他已展开的卡片。id 缺省取当前选中节点。 */
  _openNoteEditor(id) {
    const nid = id || this._selId;
    if (!this._noteCards || !nid) return;
    if (this._isNoteOpen(nid)) { this._closeNoteEditor(nid); return; }   // toggle
    this._showNoteCard(nid, { focus: true });
  },

  /** 真正建卡并显示（不做 toggle）。
   *  focus=false 专给「一键展开全部」用：批量打开时逐张抢焦点会让光标来回跳，
   *  最后落点还会变成随机某个节点的末尾 —— 那不是用户想要的。 */
  _showNoteCard(nid, opts) {
    if (!this._noteCards || !nid) return false;
    // 被视口剔除的节点 DOM 不在 _els 里：先重挂，否则卡片无处定位（会落在 0,0）
    if (!this._els.get(nid)) {
      const node = this._nodeById(nid);
      if (!node) return false;                 // 节点已被删除
      this._mountNode(node, true);
    }
    const el = this._els.get(nid);
    if (!el) return false;
    let card = this._noteCards.get(nid);
    if (!card) card = this._makeNoteCard(nid);
    const n = this._nodeById(nid);
    card.input.value = (n && n.note) || '';
    card.open = true;
    card.box.hidden = false;
    if (el._noteMark) { el._noteMark.classList.add('is-open'); el._noteMark.title = '收起节点笔记'; }
    this._autoGrowNote(card.input);
    card.h = 0;   // 内容/高度变化 → 备注卡高度缓存失效
    this._positionNoteCard(nid);
    if (opts && opts.focus) {
      card.input.focus();
      try {
        const len = card.input.value.length;
        card.input.setSelectionRange(len, len);   // 光标放到末尾（编辑已有备注不覆盖）
      } catch (_) { /* 选区失败不影响编辑 */ }
    }
    this._syncZoom();          // 缩放条上的「全部笔记」键高亮要跟着变
    return true;
  },

  /** 收起某个节点的备注卡片：有改动则写回（可撤销），并刷新节点标记 / 工具条。
   *  discard=true（撤销恢复/卸载）时丢弃未提交内容，避免在撤销栈里再插一笔。 */
  _closeNoteEditor(id, discard) {
    const card = this._noteCards && this._noteCards.get(id);
    if (!card) return;
    const box = card.box;
    const next = card.input ? card.input.value : '';
    this._noteCards.delete(id);
    if (box && box.parentNode) box.parentNode.removeChild(box);
    // 开合状态已变（单张收起也要让缩放条的「全部笔记」键灭掉）：
    // 放在 delete 之后、各 early return 之前，撤销/删节点等丢弃路径同样能同步到。
    this._syncZoom();
    if (this._noteCards.size === 0) this._noteDragKeep = false;
    const markEl = this._els.get(id);
    if (markEl && markEl._noteMark) { markEl._noteMark.classList.remove('is-open'); markEl._noteMark.title = '展开节点笔记'; }
    if (discard) return;
    const n = this._nodeById(id);
    if (!n) return;                       // 节点已被删除：不写回
    const prev = n.note || '';
    if (next === prev) return;
    this._mutate(() => {
      this._nodes = MindmapDoc.setNote(this._nodes, id, next);
      const el = this._els.get(id);
      const nn = this._nodeById(id);
      if (el && nn) this._paintNode(el, nn);
    });
    this._scheduleSave();
    this._updateToolbar();
  },

  /** 静默保存某个节点的备注内容（不收起卡片）。失焦时调用。
   *  与 _closeNoteEditor 的写回逻辑一致，仅不隐藏卡片。 */
  _persistNote(id) {
    const card = this._noteCards && this._noteCards.get(id);
    if (!card || !card.open) return;     // 逻辑态判定：视野外隐藏中的卡片也要能兜底保存
    const next = card.input ? card.input.value : '';
    const n = this._nodeById(id);
    if (!n) return;                       // 节点已被删除：不写回
    const prev = n.note || '';
    if (next === prev) return;
    this._mutate(() => {
      this._nodes = MindmapDoc.setNote(this._nodes, id, next);
      const el = this._els.get(id);
      const nn = this._nodeById(id);
      if (el && nn) this._paintNode(el, nn);
    });
    this._scheduleSave();
    this._updateToolbar();
  },

  /** 是否已展开某节点的备注卡片 */
  _isNoteOpen(id) {
    const card = this._noteCards && this._noteCards.get(id);
    return !!(card && card.open);     // 逻辑态：视野外被临时隐藏的卡片仍算展开
  },

  /** 关闭全部备注卡片（切组/撤销/卸载前调用，避免卡片指向已消失的节点） */
  _closeAllNoteEditors(discard) {
    if (!this._noteCards || !this._noteCards.size) return;
    Array.from(this._noteCards.keys()).forEach((id) => this._closeNoteEditor(id, discard));
  },

  /** 静默保存全部已展开卡片的备注（不收起；卸载/切后台兜底） */
  _persistAllNotes() {
    if (!this._noteCards || !this._noteCards.size) return;
    Array.from(this._noteCards.keys()).forEach((id) => this._persistNote(id));
  },

  /** 「全部节点笔记」一次最多展开的卡片数。
   *  每张卡都是 textarea + 绝对定位，且平移/缩放时逐张重定位（_applyView 里 O(张数) 次 rect 读），
   *  一次上百张会明显拖慢平移。超限时按「从上到下、从左到右」取前 N 张，行为可预期。 */
  NOTE_BULK_MAX: 40,

  /** 可展开的笔记目标：有笔记的节点，按画布坐标从上到下、从左到右，并受上限截断。
   *  「展开」与「是否已全部展开」共用这一份口径，避免两边对不上导致按钮永远不亮。 */
  _noteTargets() {
    return (this._nodes || [])
      .filter((n) => n && n.note && String(n.note).trim())
      .sort((a, b) => (a.y - b.y) || (a.x - b.x))
      .slice(0, this.NOTE_BULK_MAX);
  },

  /** 一键展开/收起全部节点笔记（缩放条上的入口）。
   *  有关着的卡片 → 全收；一张没开 → 全部展开。语义取「再点一次就是关」，
   *  不做「补齐剩下的」这种半开半合的状态 —— 开关类按钮必须一眼能预测结果。 */
  _toggleAllNoteEditors() {
    if (!this._noteCards) return;
    if (this._noteCards.size) {
      this._closeAllNoteEditors();
      this._msg('已收起全部节点笔记');
      this._syncZoom();
      return;
    }
    const opened = this._openAllNoteEditors();
    if (!opened) { this._msg('还没有节点笔记：选中子弹后按工具条的「备注」键即可写'); return; }
    // 超上限时不能只说「已展开 40 张」—— 用户会以为剩下的笔记是空的
    const total = this._countNodesWithNote();
    this._msg(total > this.NOTE_BULK_MAX
      ? '已展开 ' + opened + ' 张（共 ' + total + ' 张，上限 ' + this.NOTE_BULK_MAX + ' 张）'
      : '已展开 ' + opened + ' 张节点笔记');
    this._syncZoom();
  },

  /** 展开所有带笔记的节点（不抢焦点）。返回实际展开张数。 */
  _openAllNoteEditors() {
    if (!this._noteCards) return 0;
    let opened = 0;
    this._noteTargets().forEach((n) => {
      if (this._isNoteOpen(n.id)) return;
      if (this._showNoteCard(n.id, { focus: false })) opened++;
    });
    return opened;
  },

  /** 是否「全部笔记都已展开」——缩放条按钮的高亮依据。
   *  用「已开张数 ≥ min(有笔记的节点数, 上限)」判定：不排序、不建数组，
   *  因为这个函数会被 sync() 在平移的每一帧调用。 */
  _isAllNotesOpen() {
    const open = this._noteCards ? this._noteCards.size : 0;
    if (!open) return false;
    return open >= Math.min(this._countNodesWithNote(), this.NOTE_BULK_MAX);
  },

  /** 有笔记的节点数（不排序、不建数组：sync() 每帧都会问一次） */
  _countNodesWithNote() {
    let c = 0;
    const nodes = this._nodes || [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n && n.note && String(n.note).trim()) c++;
    }
    return c;
  },

  /** 缩放条高亮同步（缩放条可能还没挂载，故处处判空） */
  _syncZoom() {
    if (this._zoomUI && typeof this._zoomUI.sync === 'function') this._zoomUI.sync();
  },

  /** 创建某个节点的备注卡片 DOM（按需；关闭时移除） */
  _makeNoteCard(id) {
    const box = document.createElement('div');
    box.className = 'tw-mm-note-pop';
    box.innerHTML = `
      <textarea class="tw-mm-note-input" placeholder="写节点笔记…" spellcheck="false"></textarea>`;
    (this._noteLayer || this._el).appendChild(box);
    const input = box.querySelector('.tw-mm-note-input');
    // 卡片内交互不冒泡到画布（否则会触发平移 / 取消选中）
    box.addEventListener('pointerdown', (e) => e.stopPropagation());
    box.addEventListener('click', (e) => e.stopPropagation());
    box.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); this._closeNoteEditor(id); }
      else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this._closeNoteEditor(id); }
    });
    input.addEventListener('focus', () => {
      const node = this._els.get(id);
      if (!node) return;
      if (this._ctrl && typeof this._ctrl._syncPaperGlowSelection === 'function') {
        this._ctrl._syncPaperGlowSelection(node);
      }
      if (this._ctrl && typeof this._ctrl._setPaperWriting === 'function') {
        this._ctrl._setPaperWriting(true);
      }
    });
    input.addEventListener('blur', () => {
      if (this._ctrl && typeof this._ctrl._setPaperWriting === 'function') {
        this._ctrl._setPaperWriting(false);
      }
    });
    // 输入时自动增高，并保持卡片在视口内
    input.addEventListener('input', () => {
      this._autoGrowNote(input);
      const c = this._noteCards && this._noteCards.get(id);
      if (c) c.h = 0;   // 输入自动增高 → 备注卡高度缓存失效
      this._positionNoteCard(id);
    });
    // 失焦只静默保存，不折叠（点画布其他处 / 平移画布后卡片保持展开）
    input.addEventListener('blur', () => {
      if (this._noteDragKeep) return;   // 正在拖动这张卡片所属的节点：保持展开，卡片跟手移动
      this._persistNote(id);
    });
    // open 是「逻辑上已展开」，box.hidden 只表示「节点暂时不在视野内」（_positionNoteCard 控制）。
    // 两者必须分开：只用一个 hidden 的话，视野外被隐藏的卡片会连「是否展开」一起丢掉 ——
    // 平移回来不重现、pin 集也不钉它，节点被剔除后卡片就永远定位到 0,0。
    const card = { box, input, open: true };
    this._noteCards.set(id, card);
    return card;
  },

  async activate() {
    if (!this._el) return;
    this._active = true;
    this._el.hidden = false;
    const idx = await TypewriterStore.ensureMindmapIndex();
    this._groupId = (idx.current && idx.groups[idx.current]) ? idx.current
      : (Object.keys(idx.groups)[0] || 'default');
    await this.load();
    this.render();
    this._applyStyleClass();
  },

  /** 离开子弹：先提交半截编辑，再落盘（节点 + 连线 + 视野），隐藏层 */
  deactivate() {
    if (!this._el) return;
    this._closePngPreview();   // 切档时注销预览浮层的 document 监听
    if (this._noteCards && this._noteCards.size) this._closeAllNoteEditors();   // 切档前提交全部备注（此时仍 active，可正常留档）
    this._active = false;
    // 必须「提交」而非「取消」：切档时由 ModeController 调用本方法（其注释即为「半截编辑先提交」），
    // 而旋钮滚轮拨档不改变焦点 → 不触发 _editBlur → 只能在这里把刚打字、尚未 blur 的文本写回模型。
    // 此前传 cancel=true，文本既不进 _nodes、下方 _saveNow() 落的也是旧模型，切回导图档 load() 再读回旧文本 = 丢字。
    // （Esc 的刻意取消语义在 _editKey 中单独保留；_active 已置 false，_commitEdit 末尾的 renderNodes 会早退，不会白重绘。）
    this._commitEdit();
    this._selId = null;
    this._el.hidden = true;
    this._saveNow();
  },

  // ===== 数据 =====

  async load() {
    const id = this._groupId || 'default';
    const doc = await TypewriterStore.loadMindmapGroupDoc(id);
    // 读失败 ≠ 空档：此时 doc 是空 nodes，落盘已被 TypewriterStore 阻断（防覆盖真实数据），
    // 但用户必须知道「这不是真的为空」，否则会以为子弹丢了、并继续徒劳地编辑。
    if (TypewriterStore.docLoadFailed && TypewriterStore.docLoadFailed('mindmap')) this._showLoadFailed();
    let nodes = doc.nodes || [];
    let links = doc.links || [];
    // v1 遗留（父子树）→ 自由子弹 + 连线：一次性迁移并立即落盘，之后全是自由模型。
    // 触发判据只看「节点是否还带着 parent 字段」——比 version 更稳：旧档可能压根没写 version，
    // 若只信 version 会把老树误判成 v2 空结构，静默丢内容。
    if (nodes.some((n) => 'parent' in n)) {
      const m = MindmapDoc.migrateFromTree(nodes);
      nodes = m.nodes;
      links = m.links;
      this._nodes = nodes;
      this._links = links;
      this._view = null;
      this._saveNow();
    }
    const norm = MindmapDoc.normalize(nodes, links);
    this._nodes = norm.nodes;
    this._links = norm.links;
    // 缩放一并恢复（按文档持久化视口，对齐 Excalidraw）；非法值由 clamp 兜底
    this._view = doc.view
      ? { x: doc.view.x || 0, y: doc.view.y || 0, scale: CanvasViewport.clamp(doc.view.scale == null ? 1 : doc.view.scale) }
      : null;
    // 老文档可能停在下架的「经典」(0) 或索引越界 → 一律落到首档，避免困在不再提供的样式上
    const rawStyle = (typeof doc.style === 'number') ? doc.style : MM_STYLE_AVAILABLE[0];
    this._style = MM_STYLE_AVAILABLE.indexOf(rawStyle) >= 0 ? rawStyle : MM_STYLE_AVAILABLE[0];
    this._spatialDirty = true;   // 整份文档重载 → 索引待重建
  },

  /** 防抖落盘（拖动/编辑时高频触发，只在停手后写一次） */
  _scheduleSave() {
    // 与便签/写作对称（PersistenceCoordinator.scheduleSave 的 `if (ctrl._switching) return`）：
    // 切档 / 切组窗口内不排新的防抖落盘，避免窗口结束后拿旧内容覆盖新组文件。
    // 注意只挡「防抖」，不挡 _saveNow —— 切组前的显式落盘（switchGroup 里那次）必须照常执行。
    if (this._ctrl && this._ctrl._switching) return;
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      // 【防丢数据】回调也要有错误面：_saveNow 内部只覆盖落盘本身，这里兜住前置抛错，
      // 避免 unhandled rejection 把失败藏起来。
      Promise.resolve(this._saveNow()).catch((e) => {
        console.error('[Mindmap] 防抖落盘失败', e);
        this._showSaveFailed();
      });
    }, this.SAVE_DEBOUNCE);
  },

  /** 落盘失败的用户可见提示。
   *  Toast 优先（不依赖画中卷是否仍挂载，覆盖重载/切档窗口），回退到屏幕消息条（就近、机身内呈现）。
   *  屏幕消息条经 ctrl 取用——与 _msg() 同一出口，三档失败提示通道由此统一。 */
  _showSaveFailed() {
    const text = '思维子弹保存失败，请检查 vault 写入权限';
    try {
      if (typeof Toast !== 'undefined' && Toast && typeof Toast.showToast === 'function') {
        Toast.showToast(text, 'error');
        return;
      }
    } catch (_) { /* Toast 不可用则回退 */ }
    try {
      if (this._ctrl && typeof this._ctrl._showScreenMsg === 'function') {
        this._ctrl._showScreenMsg(text, 5000);
      }
    } catch (_) { /* 已卸载则忽略 */ }
    console.error('[Mindmap] ' + text);
  },
  /** 读档失败提示：与「保存失败」分开——此时已暂停自动落盘，提示语要说明这一点。 */
  _showLoadFailed() {
    const text = '思维子弹读取失败（内容未加载），已暂停自动保存以防覆盖，请重新打开视图';
    try {
      if (typeof Toast !== 'undefined' && Toast && typeof Toast.showToast === 'function') {
        Toast.showToast(text, 'error');
        return;
      }
    } catch (_) { /* Toast 不可用则回退 */ }
    try {
      if (this._ctrl && typeof this._ctrl._showScreenMsg === 'function') {
        this._ctrl._showScreenMsg(text, 5000);
      }
    } catch (_) { /* 已卸载则忽略 */ }
    console.error('[Mindmap] ' + text);
  },

  _saveNow() {
    clearTimeout(this._saveTimer);
    this._saveTimer = 0;
    if (!this._nodes || !this._groupId) return Promise.resolve(false);
    // 只要「有平移」或「缩放非 1」就落盘：否则只改了缩放级别会被整份丢掉
    const hasView = this._view && (this._view.x || this._view.y || (this._view.scale && this._view.scale !== 1));
    // 【防丢数据】返回 Promise 并自带错误面：此前 fire-and-forget 且无 catch，
    // ① 卸载兜底（teardown）与防抖路径都无法知晓成败；
    // ② 失败只表现为 unhandled rejection，用户无感。
    return Promise.resolve(TypewriterStore.saveMindmapGroupDoc(this._groupId, {
      nodes: this._nodes, links: this._links,
      view: hasView ? this._view : null, style: this._style,
    })).catch((e) => {
      console.error('[Mindmap] 子弹落盘失败', e);
      this._showSaveFailed();
      return false;
    });
  },

  /** 把当前子弹样式落到根元素 class（.tw-mm-style-0..5，CSS 据此切换视觉）。
   *  仍按 MM_STYLE_COUNT 清掉全部 0..5 —— 万一老文档带着下架的 0 号残留也能清干净。 */
  _applyStyleClass() {
    if (!this._el) return;
    const s = ((this._style % MM_STYLE_COUNT) + MM_STYLE_COUNT) % MM_STYLE_COUNT;
    for (let i = 0; i < MM_STYLE_COUNT; i++) this._el.classList.remove('tw-mm-style-' + i);
    this._el.classList.add('tw-mm-style-' + s);
  },

  // ===== 分组（与写作卡片组同一套交互：右上角切换 / 新建 / 改名 / 删除）=====
  /** 切换到指定组：先落盘当前组，再载入目标组并重绘 */
  async switchGroup(id) {
    if (!id || id === this._groupId) return;
    // 防御：编辑态未 blur 时（现入口都是按钮点击会先触发 blur，此处是兜底）半截编辑必须先写回模型，
    // 否则下面的 _saveNow() 落的是旧文本，而当前组随即被目标组替换 → 静默丢字。与 deactivate() 同款。
    if (this._editId) this._commitEdit();
    // 笔记卡片：切组后它指向的节点已随旧文档消失，不收起会滞留并冻在旧位置
    if (this._noteCards && this._noteCards.size) this._closeAllNoteEditors();
    // 必须 await：_saveNow 是异步桥（宿主 onMessage 不串行），若不 await，下面立刻切 current 并 load(),
    // 旧组最后一笔可能晚于新组载入才落盘 —— 与注释承诺的「先落盘当前组，再载入目标组」不符。
    await this._saveNow();
    await TypewriterStore.setMindmapCurrent(id);
    this._groupId = id;
    await this.load();
    // 【P0-2】换组即换文档：撤销栈里的快照属于**旧组**。原先此处不 reset，于是切到新组后
    // 按 Cmd+Z 会经 _restoreSnapshot 把旧组节点写进 _nodes，再随 _scheduleSave() 落到
    // **当前（新）组**的文件上 —— 静默覆盖新组内容，且 redo 只在内存、再操作一次即清空。
    // 便签/写作档切档一直有 reset（ModeController 7 处），导图此前是唯一漏掉的。
    if (this._undoStack) this._undoStack.reset();
    this.render();
    // 换组=换文档：按新组节点包围盒居中，不沿用目标组存档的旧 view（同便签/写作切组口径）
    if (this._canvas && this._geo) this._centerView();
    this._applyStyleClass();
  },
  /** 新建空白组并切换过去 */
  async newGroup() {
    // 防御：新组会整体丢弃当前 _nodes，半截编辑必须先落进旧组，否则随 _nodes 一起消失
    if (this._editId) this._commitEdit();
    // 笔记卡片：新组是空文档，卡片指向的节点不复存在，先收起（内容会写回旧组）
    if (this._noteCards && this._noteCards.size) this._closeAllNoteEditors();
    await this._saveNow();
    const g = await TypewriterStore.createMindmapGroup('未命名思维导图');
    this._groupId = g.id;
    this._nodes = []; this._links = []; this._view = null; this._style = MM_STYLE_AVAILABLE[0];
    if (this._undoStack) this._undoStack.reset();   // 同上：新组是全新文档，旧组快照不可在此复活
    this.render();
    this._applyStyleClass();
  },
  /** 写作档大纲卡 → 新建思维导图组（与 buildOutlineCard 互为往返）。
   *  解析器只认字；这里负责生成真实 id、用 migrateFromTree 拿树形布局、把 note 贴回节点。 */
  async importOutlineAsNewGroup(text, title) {
    const built = MindmapFeature._buildGraphFromOutline(text);
    if (!built) { this._msg('没有识别到大纲列表项'); return false; }

    // 与 newGroup 同款防御：半截编辑/展开的备注卡片先写回旧组再换组
    if (this._editId) this._commitEdit();
    if (this._noteCards && this._noteCards.size) this._closeAllNoteEditors();
    await this._saveNow();
    const g = await TypewriterStore.createMindmapGroup(title || '大纲导入');
    this._groupId = g.id;
    this._nodes = []; this._links = []; this._view = null;
    this._style = MM_STYLE_AVAILABLE[0];
    if (this._undoStack) this._undoStack.reset();
    this._mutate(() => { this._nodes = built.nodes; this._links = built.links; });
    this.render();
    this._applyStyleClass();
    this._scheduleSave();
    const ids = built.nodes.map((n) => n.id);
    this._focusNodes(ids);
    const groupTitle = (g && g.title) || title || '大纲导入';
    const head = `已新建导图组〈${groupTitle}〉：${ids.length} 颗子弹`;
    this._msg(built.skipped ? `${head}，跳过 ${built.skipped} 行非列表内容` : head);
    return true;
  },

  /** 大纲文本 → 可直接落图的 {nodes, links, skipped}（新建组与画布粘贴共用）。 */
  _buildGraphFromOutline(text, noteStyle) {
    // noteStyle：便签专用——前置裸标题作根（同级兄弟不连线）
    const parsed = noteStyle ? MindmapImportOutline.parseNote(text) : MindmapImportOutline.parse(text);
    if (!parsed.rows.length) return null;
    const idMap = new Map();
    const treeNodes = parsed.rows.map((r) => {
      const id = MindmapDoc.newId();
      idMap.set(r.key, id);
      return { id, text: r.text, parent: r.parentKey ? idMap.get(r.parentKey) : null };
    });
    const seeded = MindmapDoc.migrateFromTree(treeNodes);
    const byId = new Map(seeded.nodes.map((n) => [n.id, n]));
    parsed.rows.forEach((r) => {
      if (!r.note) return;
      const n = byId.get(idMap.get(r.key));
      if (n) n.note = r.note;
    });
    const pos = MindmapLayout.compute(
      MindmapLayout.isStructured(seeded.nodes, seeded.links) ? 'tree' : 'grid',
      seeded.nodes, seeded.links
    );
    seeded.nodes.forEach((n) => {
      const p = pos.get(n.id);
      if (p) { n.x = p.x; n.y = p.y; }
    });
    return { nodes: seeded.nodes, links: seeded.links, skipped: parsed.skipped };
  },

  /** 复制当前选中的子弹：text/plain = 大纲（跨档用），自定义类型 = 完整结构（同类型组间保真）。 */
  onBoardCopy(e) {
    const dt = e && e.clipboardData;
    if (!dt || typeof dt.setData !== 'function') return false;
    const ids = this.getSelectedIds ? this.getSelectedIds() : [];
    if (!ids.length) return false;                        // 无选中不劫持系统复制
    const built = this.buildOutlineCard ? this.buildOutlineCard(ids) : null;
    if (!built || !built.content.trim()) return false;
    const idSet = new Set(ids);
    const nodes = ids.map((id) => this._nodeById && this._nodeById(id)).filter(Boolean);
    const links = (this._links || []).filter((l) => idSet.has(l.from) && idSet.has(l.to));
    e.preventDefault();
    dt.setData('text/plain', built.content);
    dt.setData(BOARD_MIME, JSON.stringify({ kind: 'mindmap', nodes, links, title: built.title }));
    this._msg('已复制 ' + ids.length + ' 颗子弹（可粘到写作档或其他导图组）');
    return true;
  },

  /** 画布粘贴：优先自定义类型（保真），否则只认列表语法的纯文本；非列表忽略。 */
  onBoardPaste(e) {
    const dt = e && e.clipboardData;
    if (!dt || typeof dt.getData !== 'function') return false;
    let nodes = null;
    let links = null;
    let fromBoard = false;
    const raw = dt.getData(BOARD_MIME);
    if (raw) {
      try {
        const board = JSON.parse(raw);
        if (board && board.kind === 'mindmap' && Array.isArray(board.nodes) && board.nodes.length) {
          nodes = board.nodes; links = Array.isArray(board.links) ? board.links : [];
          fromBoard = true;
        } else if (board && board.kind === 'notes' && Array.isArray(board.cards) && board.cards.length) {
          // 便签 → 子弹：逐卡分流。大纲/带层级结构的展开成一组子弹并按缩进连成树；
          // 普通文本仍是一卡一子弹（seedFromCards 网格排布）。两类的结果汇总后一次性并入。
          const accNodes = [];
          const accLinks = [];
          board.cards.forEach((c) => {
            const text = (c && c.text) || '';
            const id = String((c && c.id) || Math.random());
            if (MindmapImportOutline.looksLikeOutline(text)) {
              const built = MindmapFeature._buildGraphFromOutline(text, true);   // noteStyle：标题作根+兄弟链
              if (built) { accNodes.push(...built.nodes); accLinks.push(...built.links); return; }
            }
            const seeded = MindmapDoc.seedFromCards([{ id, text }], []);
            accNodes.push(...seeded.nodes); accLinks.push(...seeded.links);
          });
          nodes = accNodes; links = accLinks;
          fromBoard = true;
        }
      } catch (_) { /* 坏载荷退回纯文本 */ }
    }
    if (!nodes) {
      const plain = dt.getData('text/plain') || '';
      if (!plain.trim() || !/^\s*[-*+]\s+/m.test(plain)) return false;   // 非列表：不误转
      const built = MindmapFeature._buildGraphFromOutline(plain);
      if (!built) return false;
      nodes = built.nodes; links = built.links;
    }
    e.preventDefault();
    MindmapFeature._mergeBoardGraph.call(this, nodes, links);
    this._msg('已粘贴 ' + nodes.length + ' 颗子弹' + (fromBoard ? '（含样式与备注）' : ''));
    return true;
  },

  /** 把一批子弹并入当前导图组：重映射 id、平移到现有最右子弹右侧、一步撤销、落盘。 */
  _mergeBoardGraph(inNodes, inLinks) {
    const idMap = new Map();
    const newNodes = (inNodes || []).map((n, i) => {
      const id = MindmapDoc.newId();
      idMap.set((n && n.id) || i, id);
      return {
        id, text: (n && n.text) || '', x: (n && n.x) || 0, y: (n && n.y) || 0,
        color: (n && n.color) || '', note: (n && n.note) || '',
      };
    });
    const newLinks = (inLinks || []).map((l) => ({
      from: idMap.get(l.from), to: idMap.get(l.to),
      route: l.route || 'straight', bend: l.bend || 0, dash: l.dash || 'solid',
    })).filter((l) => l.from && l.to && l.from !== l.to);

    let dx = 0;
    if (this._nodes.length && newNodes.length) {
      let maxX = -Infinity;
      this._nodes.forEach((n) => { if (Number.isFinite(n.x) && n.x > maxX) maxX = n.x; });
      let minX = Infinity;
      newNodes.forEach((n) => { if (Number.isFinite(n.x) && n.x < minX) minX = n.x; });
      if (Number.isFinite(maxX) && Number.isFinite(minX)) dx = maxX + 280 - minX;
    }
    newNodes.forEach((n) => { n.x += dx; });
    const merged = MindmapDoc.normalize([...this._nodes, ...newNodes], [...this._links, ...newLinks]);
    const newIds = newNodes.map((n) => n.id);
    this._mutate(() => { this._nodes = merged.nodes; this._links = merged.links; });
    this._scheduleSave();
    this.render();
    this._focusNodes(newIds);
    return newIds;
  },

  /** 删除一个组：落盘后清索引与文档，载入新的当前组 */
  async deleteGroup(id) {
    // 防御：同 switchGroup —— 先把半截编辑写回「当前组」再落盘，避免删除动作顺带丢掉未提交文本
    if (this._editId) this._commitEdit();
    // 笔记卡片：删组后载入的是另一份文档，卡片指向的节点不复存在，先收起
    if (this._noteCards && this._noteCards.size) this._closeAllNoteEditors();
    // 必须 await：若删的正是当前组，_saveNow 写的就是即将被 deleteMindmapGroup 删除的那个文件；
    // 不 await 时两路并发（宿主 onMessage 不串行）→ 写晚于删会复活一个索引里已无此组的孤儿文件，
    // 写早于删则最后一笔编辑随文件一起消失且 _saveNow 的 catch 无声。
    await this._saveNow();
    const res = await TypewriterStore.deleteMindmapGroup(id);
    this._groupId = res.current;
    await this.load();
    if (this._undoStack) this._undoStack.reset();   // 同上：删组后载入的是另一份文档
    this.render();
    this._applyStyleClass();
    return res;
  },
  /** 仅改组名（思维导图导出为快照式，不绑定笔记，故不涉及笔记改名） */
  async renameGroup(id, title) {
    await TypewriterStore.renameMindmapGroup(id, title);
  },

  /** 第一个机身按钮在导图模式下调用：循环切换子弹样式（只在 MM_STYLE_AVAILABLE 在售档位内），落盘并提示 */
  cycleStyle() {
    if (!this._active) return;
    // 注意：样式切换不入撤销栈（不 push），且 _snapshot 未存 _style → 撤销后样式保持当前值、不随快照回退。
    // 只在在售档位里循环；indexOf 为 -1（老文档还停在下架的经典、或索引越界）时 (-1+1)=0 → 落到首档
    const at = MM_STYLE_AVAILABLE.indexOf(this._style);
    this._style = MM_STYLE_AVAILABLE[(at + 1) % MM_STYLE_AVAILABLE.length];
    this._applyStyleClass();
    this._scheduleSave();
    this._msg('子弹样式：' + MM_STYLE_NAMES[this._style]);
  },

  /** 供宿主查询：本层是否正在使用（决定便签的鼠标/键盘监听是否放行） */
  isActive() { return !!this._active; },

  /** 规模（回显到机身屏幕）：子弹数 + 连线数 */
  stats() { return { count: this._nodes.length, links: this._links.length }; },

  /**
   * 把当前思维子弹图导出为 Markdown：按连线结构生成大纲（from→to 视为父子），
   * 入度为 0 的子弹作根，递归缩进其子节点；环/游离节点收进「## 未连接」段。
   * 返回 { content, title }：content 为完整 .md 正文，title 为建议文件名（首颗根子弹首句）。
   */
  buildMarkdown(selIds) {
    // 逻辑已抽离到纯模块 MindmapExport.build（见 mindmapExport.js）：此处仅作公开 API 委托壳
    return MindmapExport.build(this._nodes, this._links, selIds);
  },

  /** 选中分支 → 写作模式大纲卡的正文：纯列表，无 frontmatter/标题，备注折成缩进子行。 */
  buildOutlineCard(selIds) {
    return MindmapExport.build(this._nodes, this._links, selIds, { asOutlineCard: true });
  },

  /** 选区工具条「发送到写作模式」。
   *  先在同步段抓完选区快照再 await 切档——离开导图会 deactivate 清空 _selSet。 */
  async _sendToWriteOutline() {
    const ids = this.getSelectedIds();
    if (!ids.length) { this._msg('请先选中要发送的子弹'); return false; }
    const { content, title } = this.buildOutlineCard(ids);
    if (!content.trim()) { this._msg('没有可发送的大纲内容'); return false; }
    // 单卡不自动拆分：超过常规单卡字数先让用户确认，避免一次性生成一张超长卡却不知情
    if (content.length > MAX_LEN) {
      const warn = '大纲约 ' + content.length + ' 字，将生成一张不自动拆分的卡片。仍要发送吗？';
      if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(warn)) {
        return false;
      }
    }
    let ok = false;
    try {
      if (this._ctrl && typeof this._ctrl._sendMindmapOutlineToWrite === 'function') {
        // 新组名带方向后缀；成功提示由委托方在组真正建好后统一给出（含组名）
        const groupTitle = ((title && String(title).trim()) || '思维子弹') + '·大纲';
        ok = await this._ctrl._sendMindmapOutlineToWrite(content, groupTitle, ids.length);
      }
    } catch (err) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[Mindmap] send outline failed', err);
    }
    if (!ok) this._msg('发送失败，画布可能正忙');
    return ok;
  },

  /** 思维子弹图 → Mermaid flowchart 文本：纯逻辑委托给 MindmapMermaidExport.build。
   *  框选多颗 → 仅选中分支；单选 → 整图（与 buildMarkdown 同口径）。 */
  buildMermaid(selIds) {
    return MindmapMermaidExport.build(this._nodes, this._links, selIds);
  },

  /** 这段文本是否应按「整段 Mermaid 导入」处理（而不是当作一颗子弹的正文）。
   *  打字机输入框是用户心里的唯一输入口，粘贴整段图时必须能被识别。 */
  isMermaidText(text) {
    return MindmapImportMermaid.looksLikeMermaid(text);
  },

  /** 导入的公开壳（打字机输入框路径调用；内部实现见 _importMermaidText） */
  importMermaidText(text) {
    return this._importMermaidText(text);
  },

  /**
   * 从打字机输入框粘贴超长 Mermaid 时转入专用浮层：那个 textarea 无字数上限，
   * 把未截断原文预填进去，用户点「导入」即可，避免浏览器 maxlength 静默吞掉连线。
   */
  openMermaidImportWith(text) {
    this._openMermaidImport();
    if (this._mmImportInput) {
      this._mmImportInput.value = String(text || '');
      this._mmImportInput.focus();
      this._mmImportInput.setSelectionRange(this._mmImportInput.value.length, this._mmImportInput.value.length);
    }
    this._msg('图表较长，已转入专用导入框（无字数上限），点「导入」即可');
  },

  /** 工具条「复制为 Mermaid」：不落库、不弹目录，直接进剪贴板 */
  async _exportMermaidSelection() {
    const marquee = (this._selSet && this._selSet.size) ? Array.from(this._selSet) : null;
    const data = this.buildMermaid(marquee);
    if (!data || !data.content) { this._msg('没有可导出的子弹'); return; }
    if (!this._ctrl || typeof this._ctrl._exportMindmapMermaid !== 'function') {
      this._msg('当前环境不支持 Mermaid 复制'); return;
    }
    return this._ctrl._exportMindmapMermaid(data.content);
  },

  /** 返回当前选中的子弹 id 数组（单选 _selId 与框选 _selSet 的并集）；无选中返回 []。 */
  getSelectedIds() {
    const ids = new Set();
    if (this._selId) ids.add(this._selId);
    if (this._selSet && this._selSet.size) this._selSet.forEach((id) => ids.add(id));
    return Array.from(ids);
  },

  /** 默认标题取选区里创建顺序第一颗（用户可在预览里临时覆盖，不写回模型） */
  _defaultPngTitle(ids) {
    const first = this._nodeById(ids[0]);
    return first && first.text;
  },

  /** 工具条「导出选区 PNG」：只读快照，不改节点/连线/视口，也不写回正在编辑的备注。
   *  展开态即包含开关：_noteCards.open 为真且文本非空才进图；真值优先取 input.value。 */
  /** 复制与预览共用同一份只读快照入参。
   *  选区：框选 / 单选优先；**无选区回退整图**（取全部带正文的节点，与 Markdown / Mermaid 导出
   *  及 mindmapExportPng.selectScope 的口径一致）。画布上没有可导出的子弹时才返回 null。 */
  _collectPngPayload() {
    const selected = this.getSelectedIds();
    const ids = selected.length
      ? selected
      : (this._nodes || [])
        .filter((n) => n && n.id && String(n.text || '').trim())
        .map((n) => n.id);
    if (!ids.length) return null;
    const noteTexts = new Map();
    const openIds = new Set();
    if (this._noteCards) {
      this._noteCards.forEach((card, id) => {
        if (!card || !card.open || ids.indexOf(id) < 0) return;
        const text = (card.input && card.input.value) || '';
        if (!String(text).trim()) return;   // 空备注不进图，也不算“漏掉”
        noteTexts.set(id, text);
        openIds.add(id);
      });
    }
    // 收起卡片会从 _noteCards 删除；未展开备注的真实来源是节点模型 n.note。
    let collapsedNoteCount = 0;
    ids.forEach((id) => {
      if (openIds.has(id)) return;          // 展开中的备注已按 input.value 进图
      const n = this._nodeById(id);
      if (!n || !String(n.note || '').trim()) return;
      collapsedNoteCount++;
    });
    return {
      // 工具条按钮的语义就是「复制去分享」：不落库、不弹目录，直接进剪贴板
      action: 'copy',
      selectedIds: ids,
      noteTexts,
      collapsedNoteCount,
      title: this._pngTitleOverride || this._defaultPngTitle(ids),
    };
  },

  /** 工具条 PNG 按钮单击：只复制，不落库 */
  async _exportSelectionPng() {
    if (!this._ctrl || typeof this._ctrl._exportMindmapPng !== 'function') {
      this._msg('当前环境不支持导图 PNG 导出');
      return;
    }
    const payload = this._collectPngPayload();
    if (!payload) { this._msg('还没有可导出的子弹'); return; }
    return this._ctrl._exportMindmapPng(payload);
  },

  /**
   * 机身输入框回车 / 点「打印」时调用：新建一颗子弹。
   * 有选中 → 落在它旁边；无选中 → 落在视野中心。不自动连线（连线是显式动作）。
   * 返回是否真的建了（宿主据此决定要不要清空输入框）。
   */
  addNodeFromInput(text) {
    const t = (text || '').trim();
    if (!t) return false;
    if (this._nodes.length >= this.NODE_CAP) {
      this._msg('子弹数已达软上限（' + this.NODE_CAP + '），继续添加可能影响性能');
    }
    let anchor = { x: 0, y: 0 };
    if (this._selId) {
      const el = this._els.get(this._selId);
      if (el) anchor = { x: parseFloat(el.style.left) || 0, y: parseFloat(el.style.top) || 0 };
    } else if (this._view && this._canvas) {
      // 视口中心换算成画布坐标：(布局宽/2 - 平移量) / 缩放比
      const s = CanvasViewport.scaleOf(this._view);
      anchor = {
        x: (-this._view.x + (this._canvas.clientWidth || 600) / 2) / s,
        y: (-this._view.y + (this._canvas.clientHeight || 400) / 2) / s,
      };
    }
    const spot = MindmapDoc.freeSpot(this._nodes, anchor);
    this._mutate(() => { this._nodes = MindmapDoc.addNode(this._nodes, t, spot.x, spot.y); });
    const id = this._nodes[this._nodes.length - 1].id;
    this._mountNode(this._nodes[this._nodes.length - 1]);  // 只挂这一颗，不重画整图
    this._refreshEmpty();
    this._scheduleSave();
    this._select(id);
    this._ensureVisible(id);
    this._spawnFrom(id);   // 从打字机口「射出」动画（与子弹音效配对）
    return true;
  },

  /** 新子弹若落在视野外，把视野平移过去 —— 否则像「点了没反应」 */
  _ensureVisible(id) {
    const el = this._els.get(id);
    if (!el || !this._view) return;
    const r = this._canvas.getBoundingClientRect();
    const s = CanvasViewport.scaleOf(this._view);
    // rect 含缩放 → 除以 s 还原布局尺寸；节点中心的屏幕位置 = view + s * 画布坐标
    const LW = r.width / s, LH = r.height / s;
    const cx = parseFloat(el.style.left) + el.offsetWidth / 2;
    const cy = parseFloat(el.style.top) + el.offsetHeight / 2;
    const sx = this._view.x + s * cx;
    const sy = this._view.y + s * cy;
    const M = 32;
    let dx = 0, dy = 0;
    if (sx < M) dx = M - sx; else if (sx > LW - M) dx = (LW - M) - sx;
    if (sy < M) dy = M - sy; else if (sy > LH - M) dy = (LH - M) - sy;
    if (!dx && !dy) return;
    this._view = { x: this._view.x + dx, y: this._view.y + dy, scale: s };
    this._applyView();
    this._scheduleSave();
  },

  /** 让一颗子弹从打字机输入框「射出」到自己的落点（由 addNodeFromInput 调用）。
   *  关键：用 left/top 驱动位移（而非 transform），并飞行期间每帧重绘连线——
   *  因为连线端点读的是 offsetLeft/offsetTop（不吃 CSS transform），若用 transform 飞入，
   *  线会「已钉在落点、球却从输入框滑过来」，看起来就像一颗挂在连线上的小球飞进画面。
   *  用 left/top 飞入 + 连线跟随，则线头跟着子弹走，射出感自然且不割裂。 */
  _spawnFrom(id) {
    const el = this._els.get(id);
    if (!el) return;
    const input = document.getElementById('twInput');
    if (!input) return;
    const ir = input.getBoundingClientRect();
    const r = this._canvas.getBoundingClientRect();
    const landX = parseFloat(el.style.left || '0');
    const landY = parseFloat(el.style.top || '0');
    // 起点取打字机口中心；若输入框不可见（rect 全 0，例如被隐藏）则回退到落点本身，
    // 避免起点变成 (0,0) 导致子弹从画布左上角飞入。
    const fromX = ir.width ? ir.left + ir.width / 2 : r.left + landX;
    const fromY = ir.height ? ir.top + ir.height / 2 : r.top + landY;
    const startX = fromX - r.left;   // 转成画布局部坐标，与 left/top 同坐标系
    const startY = fromY - r.top;
    const dx = startX - landX, dy = startY - landY;
    if (!dx && !dy) return;          // 起点≈落点，无需动画
    el.style.transition = 'none';
    el.style.left = Math.round(startX) + 'px';
    el.style.top = Math.round(startY) + 'px';
    el.style.transform = 'scale(0.5)';   // 射出时「由小长大」的弹出感
    el.style.opacity = '0';
    void el.offsetWidth;             // 强制回流，让初始态生效
    el.style.transition = 'left .45s cubic-bezier(.22,.9,.3,1), top .45s cubic-bezier(.22,.9,.3,1), opacity .28s ease, transform .45s cubic-bezier(.22,.9,.3,1)';
    el.style.left = Math.round(landX) + 'px';
    el.style.top = Math.round(landY) + 'px';
    el.style.transform = 'scale(1)';
    el.style.opacity = '1';
    // 飞行期间每帧重绘连线，使线头跟住飞入的子弹（left/top 会被 offsetLeft/offsetTop 读到）；
    // 但孤立新子弹根本没有连线可跟随，跳过每帧 O(E) 重绘，免去无谓开销（连续新建时尤其明显）
    const hasLinks = this._links.some((l) => l.from === id || l.to === id);
    let raf = 0;
    const tick = () => { this._linkLayer.render(); raf = requestAnimationFrame(tick); };
    if (hasLinks) raf = requestAnimationFrame(tick);
    let cleaned = false;
    const done = (e) => {
      if (cleaned) return;
      if (e && e.propertyName && e.propertyName !== 'left' && e.propertyName !== 'top') return;
      cleaned = true;
      if (raf) cancelAnimationFrame(raf);
      el.style.transition = '';
      el.style.opacity = '';
      el.style.transform = '';      // 复位弹出缩放，回到正常态（本版本节点旋转不存于 transform，清空安全）
      // 注意：left/top 保留为落点（即数据坐标），不可清空，否则节点会跳回起点
      el.removeEventListener('transitionend', done);
      this._linkLayer.render();
    };
    el.addEventListener('transitionend', done);
    setTimeout(done, 700);           // 兜底：动画异常未触发 transitionend 时清理内联样式
  },

  // ===== 渲染 =====

  /** 仅挂载/注册一颗子弹的 DOM（增量新增用）：建元素、挂锚点、落位、画文本。已存在则跳过。 */
  _mountNode(n, skipMeasure) {
    let el = this._els.get(n.id);
    if (el) return el;
    // 复用回收池中的离屏节点：元素本体 + 连线锚点 + 监听都还在，省去 createElement/innerHTML/makeLinkable 的反复开销
    el = (this._nodePool && this._nodePool.length) ? this._nodePool.pop() : this._createNodeEl(n);
    el.dataset.id = n.id;
    el.classList.remove('is-sel', 'is-multi-sel', 'is-editing', 'is-paper-lit', 'is-breathing', 'is-multi-active', 'is-search-hit');   // 【P3】复用前清残留搜索高亮
    el.removeAttribute('data-rot');
    this._els.set(n.id, el);
    this._nodeBox.appendChild(el);
    if (!el._linkable) { this._linkLayer.makeLinkable(el); el._linkable = true; }
    this._placeNode(n.id);
    this._paintNode(el, n);
    // 剔除后重挂：恢复选中/多选高亮（否则离屏选中节点再挂载会丢高亮）
    if (this._selId === n.id) el.classList.add('is-sel');
    if (this._selSet && this._selSet.has(n.id)) el.classList.add('is-multi-sel');
    if (!skipMeasure) this._nodeGeo.set(n.id, this._geoOf(el));   // 剔除路径走 _batchMeasure，避免逐个强制重排
    return el;
  },

  /** 按数据坐标落位一颗子弹（位置即数据） */
  _placeNode(id) {
    const n = this._nodeById(id);
    const el = this._els.get(id);
    if (!n || !el) return;
    el.style.left = Math.round(n.x) + 'px';
    el.style.top = Math.round(n.y) + 'px';
    // 位置变更后同步几何缓存：拖动期 getGeom 用缓存推导连线端点，陈旧缓存会让连线跳回旧坐标
    const g = this._nodeGeo && this._nodeGeo.get(id);
    if (g) this._nodeGeo.set(id, Object.assign({}, g, { cx: Math.round(n.x) + g.hw, cy: Math.round(n.y) + g.hh }));
    // 备注卡片正挂在被移动的这颗子弹上时，同步跟随（拖动/重排/撤销都会走到这里）
    if (this._isNoteOpen(id)) this._positionNoteCard(id);
  },

  /** 从 DOM 移除一颗子弹（增量删除用） */
  _unmountNode(id, skipGeo) {
    const el = this._els.get(id);
    if (el) {
      // 剔除路径已批量缓存几何，这里跳过测量；其他路径（删除/整图 render）按需测量兜底
      if (!skipGeo && !this._nodeGeo.has(id)) this._nodeGeo.set(id, this._geoOf(el));
      if (el.parentNode) el.parentNode.removeChild(el);
      // 回收到池（限量）：离屏节点不释放而是复用，平移反复进出视野时不再反复建 DOM
      if (this._nodePool && this._nodePool.length < this._POOL_CAP) this._nodePool.push(el);
    }
    this._els.delete(id);
    // 备注卡片：节点真被删除（不再在文档里）时，连带关掉它自己的卡片；剔除卸载时节点仍在，不关
    if (this._noteCards && this._noteCards.has(id) && !this._nodeById(id)) this._closeNoteEditor(id, true);
  },

  /** 节点几何取用（供连线层 getGeom / 剔除缓存）。优先实时 DOM，离屏卸载后用缓存兜底。 */
  /** 连线端点可见性：挂在 DOM 里（在屏或 pin 保活）即视为可见。
   *  _visibleIds 只是上次 cull 的快照，可能滞后于「刚拉线 / 刚拖进视口」，
   *  单靠它会把有效端点误判为不可见、导致连线漏画（动一下画布才出现）。 */
  _isLinkVisible(id) {
    const el = this._els && this._els.get(id);
    if (el && el.parentNode) return true;
    return this._visibleIds ? this._visibleIds.has(id) : true;
  },

  _geoOf(el) {
    const w = el.offsetWidth || 0, h = el.offsetHeight || 0;
    return {
      cx: el.offsetLeft + w / 2,
      cy: el.offsetTop + h / 2,
      hw: w / 2 || 1,
      hh: h / 2 || 1,
      rot: Number(el.dataset.rot) || 0,
    };
  },

  /** 剔除调度（rAF 节流）：每次平移/缩放只重算一次可见集。
   *  panning=true 时传 _cullView：纯平移只重测新挂载节点、可见集无变化不重画连线，
   *  与便签/写作 updateCulling 的「仅 changed 才重画」口径对齐。 */
  _scheduleCull(panning) {
    // 同帧内若先有平移调度、后有结构变更调度，按「非平移」从严执行
    this._cullPanning = this._cullRaf ? (this._cullPanning && !!panning) : !!panning;
    if (this._cullRaf) return;
    this._cullRaf = requestAnimationFrame(() => {
      this._cullRaf = 0;
      this._cullView({ panning: this._cullPanning });
    });
  },

  /** 视口剔除：仅挂载「可见（含外扩边距）+ 被 pin（选中/编辑/拖拽）」的子弹，其余卸载但保留几何缓存供连线绘制。
   *  渲染成本由 O(全量节点数) 降为 O(视野内可见数)，从而得以安全移除 NODE_CAP 硬上限、支持无限生长。 */
  /** 标记空间索引待重建（结构变更时调用；查询前惰性 O(N) 重建一次，之后查询 O(log N)）。 */
  _markSpatialDirty() { this._spatialDirty = true; },

  /** 从模型 + 几何缓存重建空间索引（顺带构建 id->node 映射，供剔除 O(1) 反查）。 */
  _rebuildSpatial() {
    const sp = this._spatial;
    sp.clear();
    const map = this._nodeMap = new Map();
    for (const n of this._nodes) {
      map.set(n.id, n);
      const g = this._nodeGeo.get(n.id);
      const w = (g ? g.hw * 2 : 0) || MindmapDoc.EST_W;
      const h = (g ? g.hh * 2 : 0) || MindmapDoc.EST_H;
      sp.insert(n.id, n.x, n.y, w, h, 0);
    }
    this._nodeMapSrc = this._nodes;   // _nodeMap 已同步到当前 _nodes，供 _nodeById 免重建直接命中
    this._spatialDirty = false;
  },

  /** 索引待重建则惰性重建（消灭全网遍历）。 */
  _ensureSpatial() { if (this._spatialDirty) this._rebuildSpatial(); },

  /** id → node 对象：惰性 id→node 映射，_nodes 引用一变即重建（O(N) 一次，之后 O(1)），既快又始终最新。 */
  _nodeById(id) {
    if (this._nodeMapSrc !== this._nodes) {
      const m = new Map();
      if (this._nodes) for (const n of this._nodes) m.set(n.id, n);
      this._nodeMap = m;
      this._nodeMapSrc = this._nodes;
    }
    return this._nodeMap.get(id) || null;
  },

  _cullView(opts) {
    if (!this._canvas || !this._view || !this._active) return;
    const s = CanvasViewport.scaleOf(this._view);
    const cw = this._canvas.clientWidth, ch = this._canvas.clientHeight;
    if (!cw || !ch) return;
    // 视口尺寸每帧只读一次并缓存给备注卡定位，避免重复读 clientWidth/clientHeight
    this._vpW = cw; this._vpH = ch;
    const M = this._CULL_MARGIN / s;                 // 屏幕 px 外扩 → 画布坐标
    const vx0 = -this._view.x / s - M, vy0 = -this._view.y / s - M;
    const vx1 = (cw - this._view.x) / s + M, vy1 = (ch - this._view.y) / s + M;
    // pin 集：选中/编辑/拖拽中的节点永远挂载（工具条定位、多选高亮、拖拽保活都依赖其在 DOM）
    const pin = new Set();
    if (this._selId) pin.add(this._selId);
    if (this._selSet) this._selSet.forEach((id) => pin.add(id));
    if (this._editId) pin.add(this._editId);
    if (this._dragSet) this._dragSet.forEach((id) => pin.add(id));
    if (this._noteCards) this._noteCards.forEach((_, id) => pin.add(id));   // 展开备注的节点保活：卡片靠其 DOM 定位
    const panning = !!(opts && opts.panning);
    // 纯平移时，节点与连线在画布内的局部坐标完全不变（只有视口窗口在世界坐标里移动）；
    // 因此仅在挂载集变化时补测新节点 + 重画连线，避免每帧全量 _batchMeasure + render 拖慢跟手。
    const mount = (n) => {
      // 【P2·性能】panning 快路径不再逐节点「appendChild 后立即读 offset*」（K 个跨入节点
      // = K 次强制重排，绕过 skipMeasure 的合帧设计）：几何统一由下方 _batchMeasure 一次
      // 重排补齐（挂载集变化时才测，成本 1 次重排与可见数线性相关）。
      this._mountNode(n, true);
      return true;
    };
    // 小图门控：节点少时不剔除，避免无谓的挂载/卸载抖动（仍走批量测量，统一路径）
    if (this._nodes.length <= this._CULL_MIN_NODES) {
      let changed = false;
      for (const n of this._nodes) if (!this._els.get(n.id)) changed = mount(n) || changed;
      this._visibleIds = null;
      if (!panning || changed) {
        this._batchMeasure();   // 【P2】panning 且有新挂载时也要补测（mount 闭包已不再逐节点测）
        this._linkLayer.render();
        this._paintSelection();
      }
      return;
    }
    this._ensureSpatial();
    const vis = this._visibleIds = this._spatial.queryRect(vx0, vy0, vx1, vy1);
    // 挂载：可见节点（含外扩边距区） + pin 集（选中/编辑/拖拽保活）；skipMeasure：几何留到 _batchMeasure 合并成一次重排
    let changed = false;
    vis.forEach((id) => { if (!this._els.get(id)) { const n = this._nodeById(id); if (n) changed = mount(n) || changed; } });
    pin.forEach((id) => { if (!vis.has(id) && !this._els.get(id)) { const n = this._nodeById(id); if (n) changed = mount(n) || changed; } });
    // 批量测量所有已挂载节点一次性读几何（仅 1 次强制重排）：非平移恒测；平移且有新挂载
    // 时补测（mount 闭包已不再逐节点读 offset*，新节点的几何在此合帧补齐）
    if (!panning || changed) this._batchMeasure();
    // 卸载：仅遍历「已挂载」集合（体积≈可见数，与总量 N 解耦），不在可见/选中集的一律卸载（skipGeo：几何已批量缓存，连线按缓存绘制）
    for (const id of this._els.keys()) {
      if (!vis.has(id) && !pin.has(id)) { this._unmountNode(id, true); changed = true; }
    }
    if (!panning || changed) {
      this._linkLayer.render();
      this._paintSelection();
    }
  },

  /** 批量刷新所有已挂载节点的几何缓存：一次强制重排供剔除 + 连线层统一取用（避免逐节点测量触发 K 次重排） */
  _batchMeasure() {
    for (const el of this._els.values()) this._nodeGeo.set(el.dataset.id, this._geoOf(el));
  },

  /** 同步空态显隐（增量增删后调用，避免每步都跑全量 render） */
  _refreshEmpty() {
    if (!this._empty) return;
    this._empty.hidden = this._nodes.length !== 0;
  },

  /** 全量渲染：同步节点 DOM → 按存储坐标落位 → 画连线。
   *  单节点增删请走 _mountNode/_unmountNode（增量），render() 留给加载/撤销/整图排版等批量场景。 */
  render() {
    if (!this._el || !this._active) return;
    // 1) 增删节点元素（复用 _mountNode；已存在者刷新文本与落位）
    const alive = new Set();
    this._nodes.forEach((n) => {
      alive.add(n.id);
      const el = this._els.get(n.id);
      if (!el) { this._mountNode(n, true); }
      else { this._paintNode(el, n); this._placeNode(n.id); }
    });
    Array.from(this._els.keys()).forEach((id) => {
      // 已不在文档里：几何缓存一并清掉。注意 _unmountNode 会写缓存是给「离屏剔除」用的
      // （那批节点仍在文档中，连线要靠缓存画）；只有真删除的节点才该清，否则只增不减。
      if (!alive.has(id)) { this._unmountNode(id); this._nodeGeo.delete(id); }
    });

    // 2) 空态（含一次性种子入口）
    this._refreshEmpty();

    // 3) 视野：首次（无存档视野）自动居中到所有子弹
    const vw = this._canvas.clientWidth || 0;
    const vh = this._canvas.clientHeight || 0;
    const sInit = CanvasViewport.scaleOf(this._view);
    if (!this._view && this._nodes.length) {
      const bb = this._bounds();
      this._view = {
        x: Math.round(vw / 2 - sInit * (bb.minX + bb.maxX) / 2),
        y: Math.round(vh / 2 - sInit * (bb.minY + bb.maxY) / 2),
        scale: sInit,
      };
    }
    if (!this._view) this._view = { x: 0, y: 0, scale: 1 };
    this._applyView();

    this._linkLayer.render();
    this._paintSelection();
    this._updateToolbar();
    if (this._ctrl && typeof this._ctrl._refreshScreenMeta === 'function') this._ctrl._refreshScreenMeta();
    this._cullView();        // 全量重挂后按视口裁剪离屏子弹（节点/连线剔除在此收口）
  },

  /** 增量刷新：只重画指定的若干颗子弹，再重画连线 / 选中态 / 工具条。
   *  用于「只有少数节点变了」的场景（拖动结束、退出编辑、落点连线），
   *  【性能】避免整图 O(N) 的 _paintNode + _placeNode —— NODE_CAP=500 时差异明显。
   *  整图结构变化（增删节点 / 切组 / 撤销 / 自动布局）仍走 render()。 */
  renderNodes(ids) {
    if (!this._el || !this._active) return;
    const list = Array.isArray(ids) ? ids : [ids];
    list.forEach((id) => {
      const el = this._els.get(id);
      if (!el) return;
      const n = this._nodeById(id);
      if (!n) return;
      this._paintNode(el, n);
      this._placeNode(id);
    });
    this._linkLayer.render();
    this._paintSelection();
    this._updateToolbar();
    if (this._ctrl && typeof this._ctrl._refreshScreenMeta === 'function') this._ctrl._refreshScreenMeta();
  },

  /** 视野应用契约（三模式统一）：只写 transform / 非继承 CSS 变量 / 缓存可推导的附属物，
   *  绝不在渲染路径读 getBoundingClientRect / offset*（读写交替 = 强制同步布局）。
   *  纯平移（scale 不变）再叠加两项：_cullView 快速路径 + 平移 LOD（.is-panning 关装饰与 hover 命中）。
   *  【未来扩容门槛】节点稳定 >500 且连线 >400、或上述优化后真实文档仍持续 <50fps 时，
   *  按 Obsidian Canvas 社区验证过的路线加 LOD 位图代理（缩小时用低分辨率场景代理），
   *  在此之前不替换 DOM + CSS transform 渲染栈。 */
  _applyView() {
    if (!this._canvas || !this._view) return;
    // 与便签画布同一约定：translate(平移) scale(缩放)，transform-origin 已在 CSS(.tw-mm-canvas) 定为 0 0
    const s = CanvasViewport.scaleOf(this._view);
    this._canvas.style.transform = `translate(${this._view.x}px, ${this._view.y}px) scale(${s})`;
    // 底纹相位同步（与便签/写作同一机制）：导图 view 变化时同步层根 CSS 变量。
    if (this._ctrl) CanvasViewport.syncGridBg({ ctrl: this._ctrl }, this._view.x, this._view.y, s);
    // 与便签/写作画布同一约定：反写线宽，让多选轮廓缩小视图下仍是屏幕 1px。
    this._canvas.style.setProperty('--tw-sel-hairline', String(1 / s) + 'px');
    // 平移/缩放时让备注卡片跟随节点：必须在写入 transform **之后**重算，
    // 否则每帧都按旧变换定位、永远落后一步（表现为「卡片不跟着动」）。
    // 层根 rect 一帧只读一次复用给所有备注卡，避免每张卡重复读同一元素触发同步布局。
    // 备注卡纯数学定位：_applyView 全程零 DOM 布局读取
    if (this._noteCards && this._noteCards.size) {
      this._noteCards.forEach((_, id) => this._positionNoteCard(id));
    }
    this._updateToolbar();    // 平移时让工具条跟着选中节点走
    // 平移不改 scale：缩放百分比与按钮高亮不变，仅缩放变化时才同步控件
    if (this._zoomUI && typeof this._zoomUI.sync === 'function' && s !== this._lastZoomUiScale) {
      this._lastZoomUiScale = s;
      this._zoomUI.sync();
    }
    // 纯平移（scale 不变）：节点与连线局部坐标不变，交给 _cullView 快速路径；
    // 缩放仍走全量测量/重画（选中描边发丝线宽随 scale 变化）
    const scaleChanged = this._lastAppliedScale !== s;
    this._lastAppliedScale = s;
    this._scheduleCull(!scaleChanged);
  },

  /** 写入视野（含缩放）并落盘：唯一入口，避免各处只改 x/y 把缩放抹掉。
   *  视野变化不入撤销栈（不 push），也不进快照（见 _snapshot）—— 撤销编辑不会连带跳视野。 */
  _setView(x, y, scale, opts) {
    const s = CanvasViewport.clamp(scale == null ? CanvasViewport.scaleOf(this._view) : scale);
    this._view = { x, y, scale: s };
    this._applyView();
    // 平移/捏合期间跳过每帧防抖定时器，松手/捏合结束由 onPanEnd/onPinchEnd 统一落盘一次
    if (!(opts && opts.silent)) this._scheduleSave();
  },

  /** 以屏幕点为焦点缩放（Excalidraw 手感：该点下方内容不动）。 */
  _zoomAt(clientX, clientY, factor) {
    if (!this._canvas) return;
    const nv = CanvasViewport.zoomedView(this._canvas, this._view, clientX, clientY, factor);
    if (nv === this._view) return;   // 已到上下限
    this._setView(nv.x, nv.y, nv.scale);
  },

  _createNodeEl(n) {
    const el = document.createElement('div');
    el.className = 'tw-mm-node';
    el.dataset.id = n.id;
    el.innerHTML = `
      <span class="tw-mm-text"></span>
      <button type="button" class="tw-mm-note-mark" aria-label="展开节点笔记" title="展开节点笔记" hidden>${ICON_NOTE_MARK}</button>`;
    el.title = '拖动=移动；拖右侧连线按钮=连线（拖到空白松手自动新建）；双击=编辑';
    el._text = el.querySelector('.tw-mm-text');
    el._noteMark = el.querySelector('.tw-mm-note-mark');
    // 标记是按钮：点它不拖动节点，直接展开/收起备注卡片（再点一次收起）
    el._noteMark.addEventListener('pointerdown', (e) => e.stopPropagation());
    el._noteMark.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = el.dataset.id;
      if (this._isNoteOpen(id)) { this._closeNoteEditor(id); return; }
      this._select(id);
      this._openNoteEditor(id);
    });
    return el;
  },

  /** 把数据画到元素上（文本 + 占位提示）；层级配色已交给 CSS 子弹框，这里不画层级 */
  _paintNode(el, n) {
    if (!el._text) return;
    if (this._editId !== n.id) {
      el._text.textContent = n.text || '双击输入';
      el._text.classList.toggle('is-placeholder', !n.text);
    }
    el.style.maxWidth = this.NODE_MAX_W + 'px';
    if (n.color) el.style.setProperty('--mm-accent', n.color);
    else el.style.removeProperty('--mm-accent');
    // 有备注时显示右上角「备注」标记（点它展开/收起备注卡片）
    const hasNote = !!(n.note && String(n.note).trim());
    el.classList.toggle('has-note', hasNote);
    if (el._noteMark) {
      const open = this._isNoteOpen && this._isNoteOpen(n.id);
      el._noteMark.hidden = !hasNote && !open;   // 卡片展开中即使暂无内容也保留标记（可点收起）
      el._noteMark.classList.toggle('is-open', open);
      el._noteMark.title = open ? '收起节点笔记' : '展开节点笔记';
    }
  },

  _paintSelection() {
    // 只在实际状态变化时才写 DOM（平时选中切换是 O(N) 遍历，但几乎零写操作，远轻于全量渲染）
    this._els.forEach((el, id) => {
      const sel = id === this._selId;
      if (el.classList.contains('is-sel') !== sel) el.classList.toggle('is-sel', sel);
      const a = sel ? 'true' : 'false';
      if (el.getAttribute('aria-selected') !== a) el.setAttribute('aria-selected', a);
    });
    if (this._ctrl && typeof this._ctrl._syncPaperGlowSelection === 'function') {
      const multi = this._selSet && this._selSet.size
        ? Array.from(this._selSet).map((id) => this._els.get(id)).filter(Boolean) : [];
      if (multi.length) {
        this._ctrl._syncPaperGlowSelection(multi, true);
      } else {
        const sel = this._selId ? this._els.get(this._selId) : null;
        this._ctrl._syncPaperGlowSelection(sel || null);
      }
    }
  },

  /** 当前所有子弹的包围盒（用估算尺寸兜底，DOM 未就绪时也能用） */
  _bounds() {
    if (!this._nodes.length) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    this._nodes.forEach((n) => {
      const el = this._els.get(n.id);
      const w = (el && el.offsetWidth) || MindmapDoc.EST_W;
      const h = (el && el.offsetHeight) || MindmapDoc.EST_H;
      minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x + w);
      minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y + h);
    });
    return { minX, minY, maxX, maxY };
  },





  // ===== 指针交互：移动 / 连线 / 平移 =====

  _bindLayer() {
    const layer = this._el;
    // 幂等：重复建层前先销毁上一次的共享接线（空格 keydown / 滚轮 / 指针手势）。
    // 其中 installSpaceHand 挂的是 document 级 keydown，不销毁会随建层次数叠加。
    if (this._hand && typeof this._hand.destroy === 'function') { this._hand.destroy(); this._hand = null; }
    if (this._wheelDetach) { this._wheelDetach(); this._wheelDetach = null; }
    if (this._gestureDetach) { this._gestureDetach(); this._gestureDetach = null; }
    // 原生 dblclick 兜底：pointerdown 上的 preventDefault 通常会抑制它，但慢速双击（越过手动判定阈值）仍能触发；
    // _handleDoubleTap 已有 350ms 节流，与手动判定重复触发时只执行一次。
    layer.addEventListener('dblclick', (e) => { this._handleDoubleTap(e); });
    layer.addEventListener('click', (e) => {
      if (e.target.closest('.tw-links, .tw-links-ctl')) return;   // 点击连线/控件：交给 LinkLayer 的悬浮控件
    });

    // 空格 = 临时抓手 / Hand 工具：统一接线（含状态对象 state，供 attach 读取）
    const hand = CanvasGestures.installSpaceHand(layer, { isActive: () => this._active });
    this._hand = hand;

    // 滚轮：与便签画布同一套 Excalidraw 规范（⌘/Ctrl=缩放、Shift=横移、普通=平移、Alt=放行），统一收口到 CanvasGestures
    this._wheelDetach = CanvasGestures.installWheel(layer, {
      isActive: () => this._active,
      getView: () => { const v = this._view || { x: 0, y: 0, scale: 1 }; return { x: v.x, y: v.y, scale: CanvasViewport.scaleOf(v) }; },
      zoomAt: (cx, cy, f) => this._zoomAt(cx, cy, f),
      panBy: (dx, dy) => { const v = this._view || { x: 0, y: 0 }; this._setView(v.x + dx, v.y + dy, null); },
    });

    // 平移 / 双指捏合 / 空白判定：统一接管（C3）；模式专属的「节点/连线拖拽 / 框选」经 onEmptyPointerDown 注入
    let panning = false;
    this._gestureDetach = CanvasGestures.attach(layer, {
      isActive: () => this._active,
      state: hand.state,
      getView: () => { const v = this._view || { x: 0, y: 0, scale: 1 }; return { x: v.x, y: v.y, scale: CanvasViewport.scaleOf(v) }; },
      setView: (v) => this._setView(v.x, v.y, v.scale, { silent: panning }),
      getScale: () => CanvasViewport.scaleOf(this._view || { x: 0, y: 0 }),
      zoomAt: (cx, cy, f) => this._zoomAt(cx, cy, f),
      panBy: (dx, dy) => { const v = this._view || { x: 0, y: 0 }; this._setView(v.x + dx, v.y + dy, null); },
      onBeforePan: () => this._clearMultiSel(),
      onPanStart: () => {
        panning = true;
        CanvasViewport.setInteracting && CanvasViewport.setInteracting({ ctrl: this._ctrl || this }, true);
        this._select(null);
        if (this._toolbar) this._toolbar.hidden = true;
        layer.classList.add('is-panning');
      },
      onPanEnd: () => {
        panning = false;
        CanvasViewport.setInteracting && CanvasViewport.setInteracting({ ctrl: this._ctrl || this }, false);
        layer.classList.remove('is-panning');
        this._scheduleSave();
        this._updateToolbar();
      },
      onPinchStart: () => { panning = true; CanvasViewport.setInteracting && CanvasViewport.setInteracting({ ctrl: this._ctrl || this }, true); layer.classList.add('is-panning'); },
      onPinchEnd: () => { panning = false; CanvasViewport.setInteracting && CanvasViewport.setInteracting({ ctrl: this._ctrl || this }, false); layer.classList.remove('is-panning'); this._scheduleSave(); },
      // 【对齐 Excalidraw】第二指落下：取消进行中的节点拖拽，让位给捏合（避免拖节点与缩放打架）；框选一并取消
      onPinchWillStart: () => {
        if (typeof this._cancelMarquee === 'function') this._cancelMarquee();
        if (typeof this._nodeDragCancel === 'function') this._nodeDragCancel();
      },
      onEmptyPointerDown: (e) => this._onEmptyPointerDown(e),
    });

    // 幂等：重复建层时先摘掉旧的文档级捕获监听，避免叠加。
    if (this._keyHandler) { document.removeEventListener('keydown', this._keyHandler, true); this._keyHandler = null; }
    this._keyHandler = (e) => this._onKeyDown(e);
    // 捕获阶段：先于便签的画布监听拿到键盘，避免两边同时响应
    document.addEventListener('keydown', this._keyHandler, true);

    // 落盘兜底：页面隐藏/关闭前把防抖窗口内的导图改动写出（与 _keyHandler 对称，teardown 时解绑）
    this._bindFlushGuard();

    // 通用画布键位（⌘±/0、Shift+1/2、H）统一收口到 CanvasKeys（C2）：与便签共用同一份逻辑，
    // 命中且导图激活时 stopImmediatePropagation，避免事件继续到便签处理器造成双响。
    if (!this._canvasKeysDetach) {
      this._canvasKeysDetach = CanvasKeys.bind({
        isActive: () => this._active,
        zoomByCenter: (f) => this._zoomByCenter(f),
        zoomReset: () => this._zoomReset(),
        fitView: () => this._fitToView(),
        fitSelection: () => this._fitSelectionToView(),
        toggleHand: () => this._hand.toggleHand(),
        zoomStep: 1.25,
      });
    }
  },

  // 画布空白/节点/连线 的指针按下（平移 / 双指捏合 已由共享 CanvasGestures 接管，这里只处理模式专属逻辑：
  // 节点拖拽、连线起手、框选）。共享层已过滤：控件元素、右键、以及空格/中键/抓手意图的平移。
  _onEmptyPointerDown(e) {
    if (e.target.closest('.tw-links, .tw-links-ctl')) return;   // 点连线或控件不触发平移（交给 LinkLayer）
    if (e.target.closest('button, .tw-mm-toolbar')) return;
    // 双击检测：pointerdown 上的 preventDefault（平移/拖拽）会抑制原生 dblclick（兼容性鼠标事件），
    // 故在此手动判定。命中则走「双击」语义并直接返回，不再启动平移/拖拽。
    const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    const ld = this._lastDown;
    if (ld && (now - ld.t) < 450 && Math.abs(e.clientX - ld.x) < 12 && Math.abs(e.clientY - ld.y) < 12) {
      this._lastDown = null;
      this._handleDoubleTap(e);
      return;
    }
    this._lastDown = { t: now, x: e.clientX, y: e.clientY };
    const portEl = e.target.closest('.tw-link-anchor');
    const nodeEl = e.target.closest('.tw-mm-node');
    if (nodeEl && this._editId === nodeEl.dataset.id) return;   // 编辑中的节点：指针留给文本
    // 连线两种起手都行：
    //   ① 拖节点上的连线锚点（最直观）
    //   ② 按住 Shift 从节点本体拖出（锚点太小时更稳）
    // Alt 让位给「拖动复制」（三模式统一），故不再兼作连线键。
    if (portEl && nodeEl) { this._linkLayer.startConnect(nodeEl, e); return; }
    if (nodeEl && e.shiftKey) { this._linkLayer.startConnect(nodeEl, e); return; }
    if (nodeEl && e.altKey) { this._beginAltCopyDrag(e, nodeEl); return; }
    if (nodeEl) {
      const id = nodeEl.dataset.id;
      // 按下的节点已在框选集合内 → 整体拖动所有选中节点，不清空多选；否则按单选处理
      if (!(this._selSet && this._selSet.has(id))) this._clearMultiSel();
      this._beginMoveDrag(e, nodeEl);
      return;
    }
    // ── Excalidraw 语义 ──
    // 拖空白 = 框选（Shift = 追加）；平移改由 空格+拖 / 中键拖 / 抓手工具(H) / 滚轮 / 双指 承担（共享 CanvasGestures 接管）
    // 清空选中（单选+多选）统一由 _startMarquee 在 additive=false 时完成 —— 单击空白（零尺寸框选）也会走到那里。
    this._startMarquee(e, e.shiftKey);
  },

  /** 手动双击语义（规避 pointerdown preventDefault 吞掉原生 dblclick）：
   *  双击空白=归位全部子弹到视口中心；Shift+双击空白=落点新建；双击节点=编辑。 */
  _handleDoubleTap(e) {
    const t = (typeof performance !== 'undefined') ? performance.now() : Date.now();
    if (this._lastDoubleTap && (t - this._lastDoubleTap) < 350) return;  // 节流：手动判定与兜底原生 dblclick 可能同发，去重
    this._lastDoubleTap = t;
    if (e.target.closest('.tw-links, .tw-links-ctl')) return;   // 连线/控件双击由 LinkLayer 自己处理（删除）
    const nodeEl = e.target.closest('.tw-mm-node');
    if (nodeEl && !e.target.closest('.tw-link-anchor')) { this._enterEdit(nodeEl.dataset.id); return; }
    if (e.target.closest('.tw-link-anchor')) return;
    if (e.target.closest('button')) return;
    if (e.shiftKey) { this._createBulletAt(e.clientX, e.clientY); return; }  // Shift+双击空白：落点新建子弹
    // 触屏不做「双击空白 = 全图归位」：手指连点/拖动收尾极易误判成双击，一命中就把所有子弹
    // 重新居中（= 用户看到的「子弹被重新排版」）。桌面鼠标语义保持不变；移动端仍有缩放条上的
    // 「适应内容」按钮可手动归位，能力不减。
    const pt = e && e.pointerType;
    if (pt === 'touch' || pt === 'pen') return;
    this._centerView();   // 双击空白：归位/适配全部子弹到视口中心（与便签模式一致）
  },

  /** 拖动子弹 = 自由移动：落盘坐标，连线实时跟随。
   *  若按下的节点属于当前框选集合，则整体拖动所有选中子弹（同一位移）；否则只拖这一颗。
   *  单颗拖动时：松手若「丢」在另一颗子弹上，则建立连线（拖动的那颗弹回原位），否则正常落位。 */
  _beginMoveDrag(e, nodeEl, opts) {
    e.preventDefault();
    const skipUndo = !!(opts && opts.skipUndo);
    const noDropLink = !!(opts && opts.noDropLink);
    if (skipUndo) this._altCopySkipUndo = true;
    const id = nodeEl.dataset.id;
    // 拖动的是「备注卡片所属节点」时，先于 blur 置位：避免按下瞬间 blur 把卡片关掉（否则看不到跟随效果）
    this._noteDragKeep = this._isNoteOpen(id);
    const dragSet = (this._selSet && this._selSet.has(id)) ? this._selSet : null;
    this._dragSet = dragSet;   // 拖拽中的节点 pin，避免被剔除卸载
    this._select(id);   // 单选高亮（不清除 _selSet，多选框仍保留）
    const x0 = (opts && Number.isFinite(opts.startX)) ? opts.startX : e.clientX;
    const y0 = (opts && Number.isFinite(opts.startY)) ? opts.startY : e.clientY;
    const dragPointerId = e.pointerId;   // 【对齐 Excalidraw】只认起始这一根手指；第二指落下交给捏合，不驱动节点拖拽
    // setPointerCapture 锁定起始指针：确保拖拽只跟自己的手指、且移出元素/iframe 也不丢事件（Excalidraw 同款）
    const captureEl = this._canvas || nodeEl;   // 画布本身不会被设 pointerEvents:none，作为捕获目标最稳
    if (captureEl && captureEl.setPointerCapture && dragPointerId != null) {
      try { captureEl.setPointerCapture(dragPointerId); } catch (_) {}
    }
    // 记录每个被拖节点的初始坐标与几何缓存（拖动期只写 transform，left/top 留到松手提交）
    const starts = new Map();
    const addStart = (nid, el) => {
      const g = (this._nodeGeo && this._nodeGeo.get(nid)) || (this._geoOf ? this._geoOf(el) : null);
      starts.set(nid, { el, left: parseFloat(el.style.left) || 0, top: parseFloat(el.style.top) || 0, g });
    };
    if (dragSet) {
      dragSet.forEach((nid) => { const el = this._els.get(nid); if (el) addStart(nid, el); });
    } else {
      addStart(id, nodeEl);
    }
    // 拖动位移映射：getGeom / _positionNoteCard 据此纯数学推导连线端点与备注卡，零 DOM 布局读取
    this._dragOffsets = new Map();
    const interactCtx = { ctrl: this._ctrl || this };
    CanvasViewport.setInteracting && CanvasViewport.setInteracting(interactCtx, true);   // 交互期临时关毛玻璃
    // 按下即预提升合成层（will-change + is-dragging），首帧 transform 不必等建层
    starts.forEach((s) => {
      s.el.classList.add('is-dragging');
      s.el.style.willChange = 'transform';
    });
    let moved = false;
    let dropTargetEl = null;   // 拖放连线的目标高亮
    let raf = 0;              // rAF 节流：把「连线重绘 + 命中测试」合并到每帧一次，避免 pointermove 高频抖动/回流
    let lastEv = null;
    let lastHintAt = 0;
    let curDx = 0, curDy = 0;   // 最近一次位移：flush 时统一写 transform，节点与连线严格同帧
    // 单颗拖动时让被拖元素对命中测试透明，便于检测「丢在谁身上」
    if (!dragSet) nodeEl.style.pointerEvents = 'none';
    if (this._toolbar) this._toolbar.hidden = true;   // 拖拽时收起浮动工具条，落点后再出现
    const updateDropHint = (ev) => {
      if (dragSet) return;
      const now = (typeof performance !== 'undefined') ? performance.now() : Date.now();
      if (now - lastHintAt < 60) return;   // 60ms 节流：避免 elementFromPoint 触发同步命中/布局拖慢跟手
      lastHintAt = now;
      const under = this._elementFromPoint(ev.clientX, ev.clientY);
      const tgt = under && under.closest('.tw-mm-node');
      const tid = tgt && tgt.dataset.id;
      const next = (tid && tid !== id) ? tgt : null;
      if (next !== dropTargetEl) {
        if (dropTargetEl) dropTargetEl.classList.remove('is-drop-target');
        dropTargetEl = next;
        if (dropTargetEl) dropTargetEl.classList.add('is-drop-target');
      }
    };
    // 只写 inline transform（合成层），不读布局、不写继承型 CSS 变量。
    // 在 pointermove 同步调用：节点零延迟贴手，昂贵的连线/备注卡/命中仍收敛到 rAF 每帧一次。
    const applyNodeTransform = () => {
      const tr = `translate(${curDx}px, ${curDy}px)`;
      starts.forEach((s) => { s.el.style.transform = tr; });
    };
    const flush = () => {        // 每帧一次：连线 / 备注卡 / 命中按最新位移同帧跟随
      raf = 0;
      applyNodeTransform();
      starts.forEach((s, nid) => { this._dragOffsets.set(nid, { dx: curDx, dy: curDy }); });
      // 备注卡与连线端点统一按「原几何 + 位移」推导，绝不读 DOM 布局（跳过 O(L²) 跳线）
      if (this._noteCards && this._noteCards.size) this._noteCards.forEach((_, nid) => this._positionNoteCard(nid));
      // 连线增量更新：只重算与被拖节点相连的少数边，全图其余连线 DOM 一字不动
      this._linkLayer.render({ dirtyIds: this._dragOffsets ? new Set(this._dragOffsets.keys()) : null });
      if (lastEv) updateDropHint(lastEv);
    };
    // 收尾落位：先提交 left/top 再清 transform（顺序反了会闪回），并解除拖动位移映射
    const clearDragVisual = (commitPos) => {
      starts.forEach((s, nid) => {
        if (commitPos) {
          const nx = s.left + curDx, ny = s.top + curDy;
          s.el.style.left = nx + 'px';
          s.el.style.top = ny + 'px';
          const g = this._nodeGeo && this._nodeGeo.get(nid);
          if (g) this._nodeGeo.set(nid, Object.assign({}, g, { cx: nx + g.hw, cy: ny + g.hh }));
        }
        s.el.style.transform = '';   // 先写 left/top 再清 transform，避免视觉闪回
        s.el.style.willChange = '';
        s.el.classList.remove('is-dragging');
      });
      this._dragOffsets = null;
    };
    const move = (ev) => {
      if (ev.pointerId !== dragPointerId) return;   // 第二指（捏合）的事件不驱动节点拖拽，避免拖节点与缩放打架
      // 高刷鼠标/触控板下浏览器会把一帧内多次 pointermove 合并派发；取合并事件里的最后一个原始采样，
      // 让节点贴到最新光标位置而不是滞后一个合并周期（不读布局，成本可忽略）。
      const raw = (typeof ev.getCoalescedEvents === 'function') ? ev.getCoalescedEvents() : null;
      const pt = (raw && raw.length) ? raw[raw.length - 1] : ev;
      // 缩放后「屏幕位移 ≠ 画布位移」：必须除以缩放比，否则放大后拖不动、缩小后拖过头
      const s = CanvasViewport.scaleOf(this._view);
      const dx = (pt.clientX - x0) / s, dy = (pt.clientY - y0) / s;
      // 起拖阈值用屏幕 px 且收窄到 2px：原先按画布坐标 3px，缩小到 50% 时等效 6px 屏幕死区，起步显滞后
      if (!moved && Math.abs(pt.clientX - x0) + Math.abs(pt.clientY - y0) < 2) return;
      moved = true;
      // 一旦真的拖动过，本次按下的双击基准作废：否则「拖到边缘松手 → 立刻在附近再按一下」
      // 会被 _onEmptyPointerDown 的 450ms / 12px 双击判定命中（触屏连点与手指抖动极易满足），
      // 接着走 _handleDoubleTap → _centerView 把全部子弹重新居中 = 用户眼中的「重新排版」。
      this._lastDown = null;
      curDx = dx; curDy = dy;
      applyNodeTransform();   // 合成层 transform 同步贴手，不等下一帧 rAF
      lastEv = pt;
      if (!raf) raf = requestAnimationFrame(flush);
    };
    const up = (ev) => finishDrag(ev, true);
    // 收尾（松手）：清理监听、提交位置、还原状态；commit=true 时执行「拖放连线」副作用
    const finishDrag = (ev, commit) => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      this._dragSet = null;
      this._noteDragKeep = false;
      this._altCopySkipUndo = false;
      CanvasViewport.setInteracting && CanvasViewport.setInteracting(interactCtx, false);
      if (raf) { cancelAnimationFrame(raf); raf = 0; }   // 丢弃未执行的重绘
      if (dropTargetEl) { dropTargetEl.classList.remove('is-drop-target'); dropTargetEl = null; }
      if (!dragSet) nodeEl.style.pointerEvents = '';
      if (captureEl && captureEl.releasePointerCapture && dragPointerId != null && captureEl.hasPointerCapture && captureEl.hasPointerCapture(dragPointerId)) {
        try { captureEl.releasePointerCapture(dragPointerId); } catch (_) {}
      }
      // 拖放连线：单颗拖动且松手落在另一颗子弹上 → 连线并弹回原位（Alt 复制的副本不参与）
      let dropTargetId = null;
      if (commit && !dragSet && moved && !noDropLink) {
        const under = this._elementFromPoint(ev.clientX, ev.clientY);
        const tgt = under && under.closest('.tw-mm-node');
        const tid = tgt && tgt.dataset.id;
        if (tid && tid !== id) dropTargetId = tid;
      }
      clearDragVisual(!dropTargetId);   // 有落点目标→弹回原位；否则提交新位置到 left/top
      if (dropTargetId) {
        const s0 = starts.get(id);
        let added = false;
        this._mutate(() => {   // 连线 + 原位留档（B1）
          const next = MindmapDoc.addLink(this._nodes, this._links, id, dropTargetId);
          this._nodes = MindmapDoc.setPos(this._nodes, id, s0.left, s0.top);
          if (next) { this._links = next; added = true; }
        });
        this._scheduleSave();
        this.renderNodes([id]);
        this._updateToolbar();
        this._msg(added ? '已连线' : '已相连');
        this._nodeDragCancel = null;
        return;
      }
      this._mutate(() => {
        starts.forEach((s, nid) => {
          if (moved) {
            this._nodes = MindmapDoc.setPos(this._nodes, nid, s.left + curDx, s.top + curDy);
          }
        });
      });
      if (moved) { this._scheduleSave(); this.renderNodes(Array.from(starts.keys())); }
      this._updateToolbar();   // 无论是否拖动都刷新：纯点击选中也要显示工具条（否则 moved=false 时工具条被拖拽前收起后再不出现）
      this._nodeDragCancel = null;
    };
    // 取消进行中的拖拽（双指捏合开始时由 onPinchWillStart 调用）：清理监听、交还控制权给捏合，不执行拖放连线副作用
    const cancel = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', up);
      this._dragSet = null;
      this._noteDragKeep = false;
      this._altCopySkipUndo = false;
      CanvasViewport.setInteracting && CanvasViewport.setInteracting(interactCtx, false);
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      // 【位置即数据】被打断的拖拽也必须把当前位置落进模型，否则后续 _placeNode 会弹回旧坐标
      clearDragVisual(true);
      if (moved) {
        this._mutate(() => {
          starts.forEach((s, nid) => {
            this._nodes = MindmapDoc.setPos(this._nodes, nid, s.left + curDx, s.top + curDy);
          });
        });
        this._scheduleSave();
        this.renderNodes(Array.from(starts.keys()));
      }
      if (dropTargetEl) { dropTargetEl.classList.remove('is-drop-target'); dropTargetEl = null; }
      if (!dragSet) nodeEl.style.pointerEvents = '';
      if (captureEl && captureEl.releasePointerCapture && dragPointerId != null && captureEl.hasPointerCapture && captureEl.hasPointerCapture(dragPointerId)) {
        try { captureEl.releasePointerCapture(dragPointerId); } catch (_) {}
      }
      this._nodeDragCancel = null;
    };
    // Alt 待命阶段已积累的位移立即应用：副本从光标下连续起步，无「先出结果再拖」的断裂
    if (opts && Number.isFinite(opts.startX)) {
      const s0 = CanvasViewport.scaleOf(this._view);
      curDx = (e.clientX - x0) / s0;
      curDy = (e.clientY - y0) / s0;
      moved = true;
      this._lastDown = null;
      flush();
    }
    // passive: true：move 不调用 preventDefault，让合成器线程无需等主线程即可先走输入路径
    document.addEventListener('pointermove', move, { passive: true });
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);
    this._nodeDragCancel = cancel;   // 供 onPinchWillStart 取消进行中的拖拽（对齐 Excalidraw：第二指落下 → 节点拖拽让位给捏合）
  },


  _clientToCanvas(clientX, clientY) {
    // getBoundingClientRect 已含 translate(view) 与 scale 变换：
    // 画布坐标 = (屏幕坐标 - 画布左上角) / 缩放比。
    // 不要再减 this._view，否则平移量被算两次，Shift+双击新建会偏到别处。
    return CanvasViewport.toCanvas(this._canvas, this._view, clientX, clientY);
  },


  // 双指捏合(_beginPinch) 与 空白平移(_beginPan) 已统一收口到共享 CanvasGestures（C3），此处不再重复实现。

  /** 在落点新建一颗子弹并进入编辑（程序化调用；双击空白已改为归位，不再走此路径） */
  _createBulletAt(clientX, clientY) {
    if (this._nodes.length >= this.NODE_CAP) {
      this._msg('子弹数已达软上限（' + this.NODE_CAP + '），继续添加可能影响性能');
    }
    const p = this._clientToCanvas(clientX, clientY);
    const spot = { x: p.x - MindmapDoc.EST_W / 2, y: p.y - MindmapDoc.EST_H / 2 };
    let id = null;
    this._mutate(() => {
      this._nodes = MindmapDoc.addNode(this._nodes, '', spot.x, spot.y);
      id = this._nodes[this._nodes.length - 1].id;
      this._mountNode(this._nodes[this._nodes.length - 1]);
      this._refreshEmpty();
      this._scheduleSave();
      this._select(id);
    });
    // 延迟到事件序列结束后再聚焦：Shift+双击空白走 pointerdown 的「双击检测」分支，比原生 dblclick 默认动作
    // （页面选词）更早同步 focus()，会被后者抢走焦点 → 编辑态瞬间被关掉、无法键入。延后到下一 tick 让默认动作先执行完。
    setTimeout(() => this._enterEdit(id), 0);
  },

  // ===== 选中 / 编辑 / 键盘 =====

  _select(id) {
    // 选中节点即取消连线选中：两套选中态不并存（点线后点节点/空白，控件与高亮应让位）
    if (this._linkLayer && typeof this._linkLayer.clearSelection === 'function') this._linkLayer.clearSelection();
    if (this._editId && this._editId !== id) this._commitEdit();
    // 单选新节点即取消多选；但拖动「已在多选集合内」的节点时保留整组（否则多拖退化成单拖）
    if (!(this._selSet && this._selSet.has(id))) this._clearMultiSel();
    this._selId = id || null;
    this._paintSelection();   // 仅切换受影响节点的高亮（见 _paintSelection 的增量判定）
    this._updateToolbar();    // 选中变化 → 刷新浮动工具条（显隐/定位）
  },


  _enterEdit(id) {
    const el = this._els.get(id);
    if (!el || !el._text) return;
    if (this._noteCards && this._noteCards.size) this._closeAllNoteEditors();   // 先保存并收起全部备注浮层，再进文本编辑
    this._exitConnectMode();
    // 先 _select（守卫会在「正在编辑别的节点」时先 commitEdit），再记 _editId；
    // 顺序颠倒会让守卫 `this._editId && this._editId !== id` 恒为 false → 旧编辑不提交、
    // 随后 focus 触发旧节点 blur 误把新节点编辑态关掉，且旧节点 keydown/blur 监听永不移除。
    this._select(id);
    this._editId = id;
    const t = el._text;
    t.classList.remove('is-placeholder');
    const n = this._nodeById(id);
    t.textContent = n ? n.text : '';
    t.contentEditable = 'plaintext-only';
    el.classList.add('is-editing');
    if (this._ctrl && typeof this._ctrl._setPaperWriting === 'function') this._ctrl._setPaperWriting(true);
    this._editKey = (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); this._commitEdit(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); this._commitEdit(true); }
    };
    this._editBlur = () => this._commitEdit();
    t.addEventListener('keydown', this._editKey);
    t.addEventListener('blur', this._editBlur);
    t.focus();
    try {
      const range = document.createRange();
      range.selectNodeContents(t);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(range);
    } catch (_) { /* 选区失败不影响编辑 */ }
  },

  _commitEdit(cancel) {
    const id = this._editId;
    if (!id) return;
    this._editId = null;
    const el = this._els.get(id);
    if (el && el._text) {
      if (this._editKey) el._text.removeEventListener('keydown', this._editKey);
      if (this._editBlur) el._text.removeEventListener('blur', this._editBlur);
      el._text.contentEditable = 'false';
      el.classList.remove('is-editing');
      if (this._ctrl && typeof this._ctrl._setPaperWriting === 'function') this._ctrl._setPaperWriting(false);
      if (!cancel) {
        const text = (el._text.innerText || '').replace(/\s+$/, '');
        const prev = this._nodeById(id);
        const prevText = prev ? prev.text : '';
        // 文本编辑此前直接改 _nodes、绕开 _mutate（不入撤销栈），于是改完字按 Cmd+Z
        // 撤到的是更早的快照（常常把刚建好的整颗子弹一起撤掉），而不是只撤这次文本。
        // 这里纳入撤销栈；且只在文本真变了时才入栈 —— setText 无条件返回新数组，
        // 不判等会把每次 blur / 切选中都压成一条「什么都没变」的空撤销帧。
        // （_mutate 内部已置 _spatialDirty：文本变化可能改变节点尺寸 → 索引待重建）
        if (text !== prevText) {
          this._mutate(() => { this._nodes = MindmapDoc.setText(this._nodes, id, text); });
        }
      }
    }
    this._editKey = null;
    this._editBlur = null;
    if (!cancel) this._scheduleSave();
    this.renderNodes([id]);
  },

  _onKeyDown(e) {
    if (!this._active) return;
    if (this._editId) return;
    // 【Shadow DOM 陷阱】本监听挂在 document（light DOM），而机身输入框在 shadow 树内。
    // 事件一旦穿越 shadow 边界，e.target 会被 retarget 成 shadow host（一个普通 div），
    // 于是 e.target.closest('input, textarea') 恒为 null —— 守卫形同虚设。
    // 表现为：在输入框里打完字按回车，除了正常建出那颗带文字的子弹，
    // 这里还会把它当成「画布上的回车」（case 'Enter' → _addNear）再补一颗**空**子弹。
    if (isFromTextEntry(e)) return;
    // 捕获阶段已先于此处的便签键盘处理器执行：只要导图认领了键盘（active 已确认），
    // 就 stopPropagation，避免事件继续冒泡到便签的 handler —— 否则导图模式下一次 ⌘+ 会被
    // 两边各缩放一次（便签画布虽隐藏，却会偷偷改隐藏画布的视口）。
    e.stopPropagation();

    // ⌘±/0、Shift+1/2、H 等「画布缩放/适应/抓手」键已统一收口到 CanvasKeys（C2）：导图与便签共用同一份逻辑，
    // 命中且导图激活时 stopImmediatePropagation，杜绝双响。以下仅处理导图专属键（撤销/删除/新建等）。
    // 撤销 / 重做：Cmd/Ctrl+Z、Cmd/Ctrl+Shift+Z（不要求有选中，空画布也能撤）
    if ((e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z')) {
      e.preventDefault();
      this._undoRedo(e.shiftKey ? 'redo' : 'undo');
      return;
    }
    // 全选：Cmd/Ctrl+A（不要求先有选中；与便签/写作档 CardInteractions 的 ⌘A 同一套语义）。
    // 输入框 / 节点编辑态已在函数开头让位（isFromTextEntry 返回 / _editId 早退），保留原生文本全选。
    if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
      e.preventDefault();
      this._selectAllNodes();
      return;
    }
    const hasSel = this._selId || (this._selSet && this._selSet.size);
    if (!hasSel) {
      if (e.key === 'Escape') { this._clearMultiSel(); this._select(null); }
      return;
    }
    switch (e.key) {
      case 'Tab': e.preventDefault(); this._addNear(true); break;   // 新建并连上
      case 'Enter': e.preventDefault(); this._addNear(false); break; // 仅新建
      case 'Delete': case 'Backspace':
        e.preventDefault();
        if (this._selSet && this._selSet.size) this._deleteMulSel();   // 框选批量删
        else if (this._selId) this._deleteSel();                      // 单选删
        break;
      case 'F2': e.preventDefault(); this._enterEdit(this._selId); break;
      case 'f': case 'F': e.preventDefault(); this._centerView(); break;
      case 'Escape': e.preventDefault(); this._clearMultiSel(); this._select(null); break;
      case 'd': case 'D':
        if (e.metaKey || e.ctrlKey) { e.preventDefault(); this._duplicateSel(); }
        break;
      default: break;
    }
  },

  /** 在选中子弹旁新建一颗；withLink=true 时顺便连一条线 */
  _addNear(withLink) {
    if (this._nodes.length >= this.NODE_CAP) {
      this._msg('子弹数已达软上限（' + this.NODE_CAP + '），继续添加可能影响性能');
    }
    const selId = this._selId;
    const base = selId ? this._els.get(selId) : null;
    const ms = CanvasViewport.scaleOf(this._view);
    const anchor = base
      ? { x: parseFloat(base.style.left) || 0, y: parseFloat(base.style.top) || 0 }
      : (this._view && this._canvas
        ? { x: (-this._view.x + this._canvas.clientWidth / 2) / ms, y: (-this._view.y + this._canvas.clientHeight / 2) / ms }
        : { x: 0, y: 0 });
    const spot = MindmapDoc.freeSpot(this._nodes, { x: anchor.x + 40, y: anchor.y + 30 });
    let id = null, linked = false;
    this._mutate(() => {
      this._nodes = MindmapDoc.addNode(this._nodes, '', spot.x, spot.y);
      id = this._nodes[this._nodes.length - 1].id;
      this._mountNode(this._nodes[this._nodes.length - 1]);
      this._refreshEmpty();
      if (withLink && selId) {
        const next = MindmapDoc.addLink(this._nodes, this._links, selId, id);
        if (next) { this._links = next; linked = true; }
      }
      this._scheduleSave();
      this._select(id);
    });
    if (linked) this._linkLayer.render();   // 只有新增了连线才需要重画连线
    setTimeout(() => this._enterEdit(id), 0);   // 延后聚焦，避免同步 focus 被后续默认动作抢走
  },

  /** 拖出连线后落到空白处松手：在落点新建一颗子弹，并自动与源子弹连线。
   *  由 LinkLayer.onCreateFromDrop 回调（仅导图档传入；便签/写作档落空仍作废）。
   *  - 落点圆心对准指针（与 Shift+双击落点新建同一口径），画布坐标由 _clientToCanvas 换算；
   *  - 落回源子弹自身范围内 = 取消（命中测试排除了源元素，不加这层守卫会叠着新建一颗）；
   *  - 新建 + 连线在同一个 _mutate 里完成：一次 Cmd+Z 一起撤销；
   *  - 建好即选中并进入编辑（与 _addNear / _createBulletAt 一致，直接可打字）。 */
  _createBulletFromDrop(fromId, clientX, clientY) {
    const src = this._nodeById(fromId);
    if (!src) return null;
    const p = this._clientToCanvas(clientX, clientY);
    const srcEl = this._els.get(fromId);
    const sw = (srcEl && srcEl.offsetWidth) || MindmapDoc.EST_W;
    const sh = (srcEl && srcEl.offsetHeight) || MindmapDoc.EST_H;
    // 落回源子弹自身范围 → 视为取消拖线（避免在源子弹上叠一颗新子弹）
    if (p.x >= src.x && p.x <= src.x + sw && p.y >= src.y && p.y <= src.y + sh) return null;
    if (this._nodes.length >= this.NODE_CAP) {
      this._msg('子弹数已达软上限（' + this.NODE_CAP + '），继续添加可能影响性能');
    }
    const spot = {
      x: Math.round(p.x - MindmapDoc.EST_W / 2),
      y: Math.round(p.y - MindmapDoc.EST_H / 2),
    };
    let id = null;
    let linked = false;
    this._mutate(() => {
      this._nodes = MindmapDoc.addNode(this._nodes, '', spot.x, spot.y);
      id = this._nodes[this._nodes.length - 1].id;
      const next = MindmapDoc.addLink(this._nodes, this._links, fromId, id);
      if (next) { this._links = next; linked = true; }
      this._mountNode(this._nodes[this._nodes.length - 1]);
      this._refreshEmpty();
      this._scheduleSave();
      this._select(id);
    });
    if (linked) this._linkLayer.render();
    setTimeout(() => this._enterEdit(id), 0);
    return id;
  },

  // ===== 撤销 / 重做（快照式，与便签模式同一机制，见 services/undoStack.js） =====

  /** 建立撤销栈。导图是独立文档（nodes / links / view），历史与便签互不共享。 */
  _initUndo() {
    this._undoStack = new UndoStack({
      capture: () => this._snapshot(),
      restore: (s) => this._restoreSnapshot(s),
      onChange: () => this._scheduleSave(),
    });
  },

  /** 采集当前状态：子弹 + 连线（未激活时返回 null，本次不入栈）。
   *  刻意**不存 view**：视野不是文档内容，而快照若含 view，则撤销一次编辑会把视野连带跳回
   *  操作前的位置（「撤销一下视图乱跳」）；视野变化本身也不入撤销栈（见 _setView）。
   *  nodes / links 全部浅克隆：快照与当前实时状态彻底解耦，撤销正确性不再依赖
   *  「MindmapDoc 必须全不可变」这一隐藏不变量 —— 即便将来有人在别处对 this._nodes[i]
   *  做原地修改，旧快照也不会被连带改坏，Cmd+Z 恢复出的永远是当时那一刻的完整状态。
   *  （成本：单次捕获 O(N) 个节点克隆；但 capture 只在「新增/删除/编辑提交/移动结束/连线」
   *  等离散用户动作时触发，绝不进入 pointermove 每帧热路径，实测开销可忽略。）
   *  links 同样克隆：bend / dash 会被 LinkLayer 就地改（linkOf(...).bend = ...），共享会串味。 */
  _snapshot() {
    if (!this._active) return null;
    return {
      nodes: this._nodes.map((n) => Object.assign({}, n)),
      links: this._links.map((l) => Object.assign({}, l)),
    };
  },

  /** 用快照整体恢复：先退出编辑态与选中，再按数据重绘。视野（_view）保持当前值不随快照回退。 */
  _restoreSnapshot(s) {
    if (!s) return;
    // 备注浮层：丢弃未提交内容（不要在撤销恢复过程中再往撤销栈插一笔）
    if (this._noteCards && this._noteCards.size) this._closeAllNoteEditors(true);
    // 必须先把编辑态收掉：否则被撤销掉的那颗子弹仍处于 contentEditable，
    // 其 blur / keydown 回调会把内容写回一个已不存在的 id。
    if (this._editId) this._commitEdit(true);
    this._nodes = (s.nodes || []).map((n) => Object.assign({}, n));
    this._links = (s.links || []).map((l) => Object.assign({}, l));
    this._selId = null;
    if (this._selSet) this._clearMultiSel();
    this._scheduleSave();
    this.render();
    this._paintSelection();
  },

  /**
   * 包裹一次「离散用户变更」：在变更**前**留档（Ctrl+Z 可回退）。
   * 仅负责「快照时机」，保存由调用方在 fn 内负责（保持现有时机/频率）。
   * 修复：此前新建 / 移动 / 连线 / 删线 / 播种等路径漏调用 push，
   * 导致这些最核心的编辑不可撤销（与 _initUndo 注释声明的契约相悖）。
   */
  _mutate(fn) {
    // Alt 拖动复制：克隆前已压一次撤销栈，后续拖动提交不再重复留档（复制+移动=一步撤销）
    if (this._undoStack && !this._altCopySkipUndo) this._undoStack.push();
    fn();
    this._spatialDirty = true;   // 结构变更 → 索引待重建（剔除/框选下次查询前惰性 O(N) 一次）
  },

  /**
   * 执行撤销 / 重做。
   * @param {'undo'|'redo'} kind
   */
  _undoRedo(kind) {
    const stack = this._undoStack;
    if (!stack) return;
    const ok = (kind === 'redo') ? stack.redo() : stack.undo();
    if (ok) this._spatialDirty = true;   // 撤销/重做改了节点集合 → 索引待重建
    this._msg(ok
      ? (kind === 'redo' ? '已重做' : '已撤销')
      : (kind === 'redo' ? '没有可重做的操作' : '没有可撤销的操作'));
  },

  /** 删除选中子弹：连带它的所有连线 */
  _deleteSel() {
    const id = this._selId;
    if (!id) return;
    this._exitConnectMode();
    this._mutate(() => {
      const { nodes, links } = MindmapDoc.removeNode(this._nodes, this._links, id);
      this._nodes = nodes;
      this._links = links;
      this._unmountNode(id);          // 只摘掉这一颗，不重画整图
      this._nodeGeo.delete(id);       // 已从文档移除，几何缓存不再需要（防只增不减）
      this._selId = null;
      this._refreshEmpty();
      this._scheduleSave();
      this._linkLayer.render();       // 移除与该子弹相关的连线元素
      this._paintSelection();
      this._updateToolbar();          // 已无选中 → 收起工具条，避免留在空位
      this._msg('已删除该子弹，其连线一并移除');
    });
  },

  /** 清空框选集合（移除高亮类） */
  _clearMultiSel() {
    if (!this._selSet) { this._selSet = new Set(); return; }
    this._selSet.forEach((id) => {
      const el = this._els.get(id);
      if (el) el.classList.remove('is-multi-sel');
    });
    this._selSet.clear();
  },

  /** Cmd/Ctrl+A：全选当前**已挂载**的子弹（进入多选态 _selSet，高亮 is-multi-sel）。
   *  与便签/写作档 CardInteractions.selectAll 同一口径：只认在 DOM 里的节点，不把视口剔除
   *  卸载的离屏节点拉回来 —— 选择是视图层行为，不该触发批量挂载（否则大图全选 → 剔除的 pin 集
   *  全量挂载，一次卡顿）。小图（≤ _CULL_MIN_NODES）全部已挂载，即整图全选。 */
  _selectAllNodes() {
    const ids = [];
    if (this._els) this._els.forEach((_el, id) => ids.push(id));
    if (!ids.length) { this._msg('没有可全选的子弹'); return; }
    // 与 _select 一样：选中节点即取消连线选中，两套选中态不并存
    if (this._linkLayer && typeof this._linkLayer.clearSelection === 'function') this._linkLayer.clearSelection();
    if (this._editId) this._commitEdit();
    this._clearMultiSel();
    this._selId = null;
    if (!this._selSet) this._selSet = new Set();
    ids.forEach((id) => {
      this._selSet.add(id);
      const el = this._els.get(id);
      if (el) el.classList.add('is-multi-sel');
    });
    this._paintSelection();
    this._updateToolbar();
    // 全选是「看不见边界」的批量操作：在打字机屏幕给出明确反馈
    const skipped = (this._nodes ? this._nodes.length : 0) - ids.length;
    this._msg(skipped > 0
      ? '已全选 ' + ids.length + ' 颗子弹（还有 ' + skipped + ' 颗在视野外未选）'
      : '已全选 ' + ids.length + ' 颗子弹');
  },

  /** 删除框选的全部子弹（连带各自连线） */
  _deleteMulSel() {
    if (!this._selSet || !this._selSet.size) return;
    const ids = Array.from(this._selSet);
    this._mutate(() => {
      let nodes = this._nodes, links = this._links;
      ids.forEach((id) => {
        const r = MindmapDoc.removeNode(nodes, links, id);
        nodes = r.nodes; links = r.links;
        this._unmountNode(id);       // 逐颗摘 DOM
        this._nodeGeo.delete(id);    // 同上：真删除才清
      });
      this._nodes = nodes;
      this._links = links;
      this._selSet.clear();
      this._selId = null;
      this._refreshEmpty();
      this._scheduleSave();
      this._linkLayer.render();       // 一次性重画剩余连线
      // 清掉高亮并收起浮动工具条：否则删完工具条仍挂在已消失的位置
      // （_paintSelection 只同步选中态、不碰工具条，必须显式刷新）
      this._paintSelection();
      this._updateToolbar();
      this._msg(`已删除 ${ids.length} 颗子弹，其连线一并移除`);
    });
  },

  /** 取消**选区内部**的连线：只有两端都被选中才删，连向选区外节点的线一律保留。
   *  导图连线是用户手工建立的关系，批量动作不能悄悄改动没选中的部分。
   *  只删线、不删节点、不重排、不补线；一次操作 = 一步撤销。 */
  _unlinkSelected() {
    const ids = this.getSelectedIds();
    if (ids.length < 2) { this._msg('至少选中 2 颗才能断开内部连线'); return 0; }
    const next = MindmapDoc.unlinkWithin(this._links, ids);
    const removed = (this._links || []).length - next.length;
    if (!removed) { this._msg('选中节点之间没有连线'); return 0; }
    this._mutate(() => { this._links = next; });
    this._scheduleSave();
    if (this._linkLayer && typeof this._linkLayer.render === 'function') this._linkLayer.render();
    this._msg('已断开 ' + removed + ' 条内部连线（连向选区外的线保留）');
    return removed;
  },

  // 移动端对齐 Excalidraw：提供「抓手」按钮，开启后单指拖空白=平移画布（替代双指捏合）。
  // 复用桌面端已有的 CanvasGestures 空格/抓手机制（this._hand）：handTool 使 isPanIntent 为真，
  // 于是 onDown 走 startPan 而非 onEmptyPointerDown —— 单指拖空白=平移、且不再误触发框选/节点拖拽；
  // 节点本体上拖动也改为平移（Excalidraw 选中手工具时同理）。关闭则恢复单指拖空白=框选。
  // 入口在画布顶部缩放条（CanvasZoomUI 的 hand 键），不在机身按键排上。
  _toggleHand() {
    if (!this._hand || typeof this._hand.toggleHand !== 'function') return;
    const on = this._hand.toggleHand();   // 切换 state.handTool，host 自动加/去 is-hand 类
    if (this._zoomUI && typeof this._zoomUI.sync === 'function') this._zoomUI.sync();   // 刷新缩放条抓手键高亮
    this._msg(on ? '抓手：单指拖动画布平移' : '已退出抓手（单指拖空白恢复框选）');
  },

  // ===== 浮动工具条 / 改色 / 连线模式 =====

  /** 刷新浮动工具条：无选中或正在编辑 → 隐藏；否则定位于选中节点（或选框）上方居中 */
  _updateToolbar() {
    const tb = this._toolbar;
    if (!tb) return;
    const hasSel = this._selId || (this._selSet && this._selSet.size);
    if (!hasSel || this._editId) { tb.hidden = true; return; }
    const single = !!this._selId;
    // 备注只对单颗有意义：多选隐藏；已有备注时按钮高亮（按钮在 _initToolbar 缓存）
    const noteBtn = this._tbNoteBtn;
    if (noteBtn) {
      noteBtn.hidden = !single;
      const n = single ? this._nodeById(this._selId) : null;
      noteBtn.classList.toggle('is-active', !!(n && n.note && String(n.note).trim()));
    }
    // 「断开局部连线」只在 ≥2 颗被选中时出现：单选删线用连线上的 × 控件即可。
    // 显隐会改变工具条宽度，只在切换时作废 _tbSize（让定位重新量一次），不是每帧都量。
    const unlinkBtn = this._tbUnlinkBtn;
    if (unlinkBtn) {
      const wantHidden = this.getSelectedIds().length < 2;
      if (unlinkBtn.hidden !== wantHidden) {
        unlinkBtn.hidden = wantHidden;
        this._tbSize = null;
      }
    }
    const lr = this._el.getBoundingClientRect();
    let ax = 0, ayTop = 0, ayBottom = 0;
    // 【P2·性能】节点屏幕坐标改走 _nodeScreenRect 纯数学（_nodeGeo + view 推导，与备注卡
    // / PNG 导出同口径，rot 外接框一致）：此前每帧对每颗选中节点各读一次 getBoundingClientRect
    // —— transform 写后读 = 每帧强制同步布局，多选 50 颗时尤甚。拖拽中的节点带 _dragOffsets
    // 位移（与连线 getGeom 拖动期口径一致）。层根 rect 保留 1 次读取（作定位基准）。
    const dragOff = (id) => ((this._dragOffsets && this._dragOffsets.get(id)) || { dx: 0, dy: 0 });
    if (single) {
      const el = this._els.get(this._selId);
      if (!el) { tb.hidden = true; return; }
      const o = dragOff(this._selId);
      let r = this._nodeScreenRect(this._selId, o.dx, o.dy);
      if (!r) r = el.getBoundingClientRect();   // 几何缓存缺失（未测/极端时序）：回退读 DOM rect
      ax = r.left - lr.left + r.width / 2;
      ayTop = r.top - lr.top;
      ayBottom = r.top + r.height - lr.top;
    } else {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      this._selSet.forEach((id) => {
        if (!this._els.get(id)) return;
        const o = dragOff(id);
        let r = this._nodeScreenRect(id, o.dx, o.dy);
        if (!r) {
          const el = this._els.get(id);
          if (el && el.getBoundingClientRect) r = el.getBoundingClientRect();
        }
        if (!r) return;
        minX = Math.min(minX, r.left); maxX = Math.max(maxX, r.left + r.width);
        minY = Math.min(minY, r.top); maxY = Math.max(maxY, r.top + r.height);
      });
      if (minX === Infinity) { tb.hidden = true; return; }
      ax = (minX - lr.left + maxX - lr.left) / 2;
      ayTop = minY - lr.top;
      ayBottom = maxY - lr.top;
    }
    tb.hidden = false;   // 先显形才能量到真实尺寸
    // 尺寸由固定内容（按钮行 + 色盘）决定，不会随平移/缩放变化：只在首次或工具条重建后量一次，
    // 否则每帧 offsetWidth/offsetHeight 都会强制一次同步回流（平移手感直接受影响）
    if (!this._tbSize) this._tbSize = { h: tb.offsetHeight || 34, hw: tb.offsetWidth / 2 || 60 };
    const tbH = this._tbSize.h;
    const halfW = this._tbSize.hw;
    const W = this._el.clientWidth || 0;
    // 顶部空间不够（或贴左/右）会被 overflow:hidden 视口裁掉 → 翻到节点下方 + 水平夹紧
    const below = ayTop < tbH + 12;
    tb.classList.toggle('is-below', below);
    let left = Math.round(ax);
    if (W) left = Math.max(halfW + 4, Math.min(W - halfW - 4, left));
    tb.style.left = left + 'px';
    tb.style.top = Math.round(below ? ayBottom : ayTop) + 'px';
  },

  /** 给当前选中（单选或框选全部）批量改色 */
  _setColorForSelection(color) {
    const ids = this.getSelectedIds();
    if (!ids.length) return;
    this._mutate(() => {
      // 单趟批量写色（O(N)），取代逐颗 setColor 的 O(K·N)；DOM 侧仍逐颗更新内联变量
      const colors = new Map();
      ids.forEach((id) => colors.set(id, color || ''));
      this._nodes = MindmapDoc.setColors(this._nodes, colors);
      ids.forEach((id) => {
        const el = this._els.get(id);
        if (el) {
          if (color) el.style.setProperty('--mm-accent', color);
          else el.style.removeProperty('--mm-accent');
        }
      });
      this._scheduleSave();
      this._msg(color ? '已改色' : '已恢复默认色');
    });
  },

  _exitConnectMode() {
    // 点击连线模式已移除（原 _beginConnectMode 为死代码，见 B2）：保留空壳，仅供其它路径安全调用，避免串联改多处
  },

  // ===== 复制（Cmd/Ctrl+D）：单/多选复制，并复制涉及选中集合的连线 =====

  /** 克隆一批节点（含内部连线），位移 (dx,dy) 由调用方决定；返回 oldId→newId 映射与新 id 列表 */
  _cloneNodes(ids, dx, dy) {
    const newIds = [];
    const map = new Map();          // oldId → newId
    this._mutate(() => {
      ids.forEach((oid) => {
        const on = this._nodeById(oid);
        if (!on) return;
        this._nodes = MindmapDoc.addNode(this._nodes, on.text || '', on.x + dx, on.y + dy, on.color || '', on.note || '');
        const nid = this._nodes[this._nodes.length - 1].id;
        map.set(oid, nid);
        newIds.push(nid);
        this._mountNode(this._nodes[this._nodes.length - 1]);
      });
      // 复制连线：涉及选中集合的连线，选中端映射到新 id；外部端保持
      this._links.slice().forEach((l) => {
        if (l.from === l.to) return;
        const fNew = map.get(l.from), tNew = map.get(l.to);
        if (!fNew && !tNew) return;   // 与选中集合无关
        const f = fNew || l.from, t = tNew || l.to;
        const next = MindmapDoc.addLink(this._nodes, this._links, f, t);
        if (next) this._links = next;
      });
      this._refreshEmpty();
      this._scheduleSave();
      this._linkLayer.render();
    });
    return { map, newIds };
  },

  /** 把高亮迁移到新副本（单选 / 多选统一，避免旧节点残留高亮） */
  _selectClonedIds(newIds) {
    if (newIds.length === 1) {
      this._select(newIds[0]);
    } else if (newIds.length) {
      // 多选复制：把高亮从「原选中」迁移到「新副本」。多选高亮走 is-multi-sel（由框选直接加），
      // 而 _paintSelection 只管单选 is-sel，故这里手动迁移，否则旧节点残留高亮、新副本却无高亮。
      this._els.forEach((el) => el.classList.remove('is-multi-sel'));
      this._selId = null;
      this._selSet = new Set(newIds);
      newIds.forEach((id) => { const el = this._els.get(id); if (el) el.classList.add('is-multi-sel'); });
      this._updateToolbar();
    }
  },

  _duplicateSel() {
    const ids = this.getSelectedIds();
    if (!ids.length) return;
    if (this._nodes.length + ids.length > this.NODE_CAP) {
      this._msg('复制后超过软上限（' + this.NODE_CAP + '），继续可能拖慢');
    }
    const { newIds } = this._cloneNodes(ids, 30, 36);
    this._selectClonedIds(newIds);
  },

  /** Alt 拖动复制的「待命」阶段：与便签/写作同口径——按下 Alt 不立刻克隆，
   *  真正移动超过 3px 才克隆并起拖，副本从按下点连续跟随光标；Alt+单击不产生副本。 */
  _beginAltCopyDrag(e, nodeEl) {
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    const pointerId = e.pointerId;
    const startX = e.clientX, startY = e.clientY;
    let active = true;
    const cleanup = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      if (this._nodeDragCancel === cancel) this._nodeDragCancel = null;
    };
    const onMove = (ev) => {
      if (!active || (pointerId != null && ev.pointerId !== pointerId)) return;
      if (Math.abs(ev.clientX - startX) < 3 && Math.abs(ev.clientY - startY) < 3) return;
      active = false;
      cleanup();
      this._altDragCopy(ev, nodeEl, { startX, startY });
    };
    const onUp = () => { active = false; cleanup(); };
    const cancel = () => { active = false; cleanup(); };
    this._nodeDragCancel = cancel;
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  },

  /** Alt 拖动复制：就地克隆选中节点（同坐标、含内部连线）并让副本立刻跟随拖动，
   *  原件不动；克隆前一步撤销，拖动提交不再重复压栈，故 Cmd+Z 一次撤回整次复制+移动。 */
  _altDragCopy(e, nodeEl, opts) {
    const id = nodeEl.dataset.id;
    const ids = (this._selSet && this._selSet.has(id)) ? Array.from(this._selSet) : [id];
    if (this._nodes.length + ids.length > this.NODE_CAP) {
      this._msg('复制后超过软上限（' + this.NODE_CAP + '），继续可能拖慢');
    }
    const { map, newIds } = this._cloneNodes(ids, 0, 0);
    this._selectClonedIds(newIds);
    const primary = this._els.get(map.get(id));
    if (primary) this._beginMoveDrag(e, primary, { skipUndo: true, noDropLink: true, startX: opts && opts.startX, startY: opts && opts.startY });
  },

  /** 命中测试：优先走 shadowRoot.elementFromPoint（画中卷运行在 Shadow DOM 内，
   *  document.elementFromPoint 跨不过 shadow 边界，会恒返回 host → closest('.tw-mm-node') 为 null）。
   *  与 LinkLayer.nodeAtPoint 同一写法；无 shadow 时回退 document。 */
  _elementFromPoint(cx, cy) {
    const sr = window.__bambooShadowRoot;
    if (sr && typeof sr.elementFromPoint === 'function') {
      try { return sr.elementFromPoint(cx, cy); } catch (_) { /* 取不到回退 */ }
    }
    return document.elementFromPoint(cx, cy);
  },

  /** 在画布上拉出框选矩形（Shift+空白拖拽触发，几何对齐便签模式 _startMarquee） */
  _startMarquee(e, additive) {
    const canvas = this._canvas;
    if (!canvas) return;
    // 新建框选（additive=false）先把「单选 + 多选」一并清空：
    //   否则单选存在 _selId 上（不在 _selSet 里），只清 _selSet 会漏掉单选 ——
    //   表现为「选中节点后点空白画布，取消不掉选中」（单击空白 = 零尺寸框选，_selectInRect 选不到东西，
    //   _selSet.size===0，也就不会走到后面「清 _selId」那行）。
    if (!additive) { this._clearMultiSel(); this._select(null); }   // Shift 追加框选：保留已有选中
    if (this._marquee) this._marquee.remove();
    const m = document.createElement('div');
    m.className = 'tw-mm-marquee';
    canvas.appendChild(m);
    this._marquee = m;
    this._marqueeRect = null;
    // 画布坐标：走统一换算，自动扣除缩放比（缩放后屏幕位移 ≠ 画布位移）
    const p0 = CanvasViewport.toCanvas(canvas, this._view, e.clientX, e.clientY);
    const sx0 = p0.x, sy0 = p0.y;
    const move = (ev) => {
      const p1 = CanvasViewport.toCanvas(canvas, this._view, ev.clientX, ev.clientY);
      const sx1 = p1.x, sy1 = p1.y;
      const x = Math.min(sx0, sx1), y = Math.min(sy0, sy1);
      const w = Math.abs(sx1 - sx0), h = Math.abs(sy1 - sy0);
      m.style.left = x + 'px'; m.style.top = y + 'px';
      m.style.width = w + 'px'; m.style.height = h + 'px';
      this._marqueeRect = { x, y, w, h };
    };
    // 【机制】手势三通道由 PointerSession 统一收口：正常松手走 up（提交框选）；
    // pointercancel 与外部 cancel()（双指捏合让位）走 abort（清矩形、绝不误选）。
    const up = () => {
      this._marqueeHandle = null;
      if (this._marquee) { this._marquee.remove(); this._marquee = null; }
      this._selectInRect(this._marqueeRect || { x: sx0, y: sy0, w: 0, h: 0 }, additive);
      this._marqueeRect = null;
    };
    const abort = () => {
      this._marqueeHandle = null;
      if (this._marquee) { this._marquee.remove(); this._marquee = null; }
      this._marqueeRect = null;
    };
    this._marqueeHandle = PointerSession.start({ onMove: move, onUp: up, onCancel: abort });
    move(e);
  },

  /** 取消进行中的框选（双指捏合手势开始时由 onPinchWillStart 调用）。
   *  此前 _cancelMarquee 未定义、typeof 守卫静默空转，导致捏合时框选不取消、松手误选一片。
   *  监听器引用保存在 _marqueeMove/_marqueeUp 上，以便精确移除（move/up 是闭包、无法按引用之外移除）。 */
  _cancelMarquee() {
    // 【机制】句柄 cancel() 幂等：清理三通道监听并走 onCancel=abort（清矩形、不误选）
    if (this._marqueeHandle) { this._marqueeHandle.cancel(); this._marqueeHandle = null; }
    if (this._marquee) { this._marquee.remove(); this._marquee = null; }
    this._marqueeRect = null;
  },

  /** 框选矩形与子弹求交，选中相交者（矩形与子弹包围盒相交即算） */
  _selectInRect(r, additive) {
    if (!this._selSet) this._selSet = new Set();
    if (!additive) this._selSet.clear();
    // 先用空间索引收候选（O(覆盖单元)），再做精确 AABB 判定 —— 消除 O(N) 全量遍历
    this._ensureSpatial();
    const hits = this._spatial.queryRect(r.x, r.y, r.x + r.w, r.y + r.h);
    for (const id of hits) {
      const n = this._nodeById(id);
      if (!n) continue;
      const g = this._nodeGeo.get(id);
      const w = (g ? g.hw * 2 : 0) || MindmapDoc.EST_W;
      const h = (g ? g.hh * 2 : 0) || MindmapDoc.EST_H;
      if (n.x + w >= r.x && n.x <= r.x + r.w && n.y + h >= r.y && n.y <= r.y + r.h) {
        this._selSet.add(id);
        const el = this._els.get(id);
        if (el) el.classList.add('is-multi-sel');
      }
    }
    if (this._selSet.size) this._selId = null;   // 框选优先：清掉单选高亮，避免两套高亮混叠
    this._paintSelection();
    this._updateToolbar();    // 框选后也要刷新浮动工具条（否则删除/复制/改色工具条不出现，见 B3）
  },


  /** F：把全部子弹居中到视口 */
  _centerView() {
    if (!this._nodes.length) return;
    const bb = this._bounds();
    const vw = this._canvas.clientWidth || 0;
    const vh = this._canvas.clientHeight || 0;
    // 缩放后：可见区宽（画布坐标）= 布局宽 / s；平移量在 scale 之前生效 → 需乘 s
    const s = CanvasViewport.scaleOf(this._view);
    this._view = {
      x: Math.round(vw / 2 - s * (bb.minX + bb.maxX) / 2),
      y: Math.round(vh / 2 - s * (bb.minY + bb.maxY) / 2),
      scale: s,
    };
    this._applyView();
    this._scheduleSave();
  },

  // ===== 一键自动布局（第三个机身键；思维子弹模式专用）=====
  // 可选能力：用户主动触发才重排，不改变「位置即数据」的默认自由模型。
  // 模式在 LAYOUT_MODES 里循环：树状(下) / 横向(右) / 放射(环绕)。

  /** 按模式计算每颗子弹的新坐标（返回 Map<id,{x,y}>）；画布为空返回 null。 */
  /** 当前选区：框选集合 ∪ 单选。供「对选择部分排版」使用。 */
  _getLayoutScope() {
    const ids = new Set();
    if (this._selSet) this._selSet.forEach((id) => ids.add(id));
    if (this._selId) ids.add(this._selId);
    return ids;
  },

  /** 把视口对准指定的一批子弹（居中；放不下才缩小，绝不放大）。
   *  用途：导入后让用户看见结果。不改选区、不写文档，只改 view。
   *  为什么不能只靠 _centerView：那是「整张图」的居中，导入的新图与旧图相距很远时会把镜头拉到全图，
   *  新图反而缩成一团；这里只框这批新子弹。 */
  _focusNodes(ids) {
    if (!this._canvas || !ids || !ids.length) return;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    ids.forEach((id) => {
      const n = this._nodeById(id);
      if (!n) return;
      const el = this._els.get(id);
      const w = (el && el.offsetWidth) || MindmapDoc.EST_W;
      const h = (el && el.offsetHeight) || MindmapDoc.EST_H;
      minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x + w);
      minY = Math.min(minY, n.y); maxY = Math.max(maxY, n.y + h);
    });
    if (minX === Infinity) return;
    const vw = this._canvas.clientWidth || 0;
    const vh = this._canvas.clientHeight || 0;
    if (!vw || !vh) return;
    const pad = 80;                                   // 留边：别让子弹贴边
    const s0 = CanvasViewport.scaleOf(this._view);
    const need = Math.min(
      (vw - pad * 2) / Math.max(1, maxX - minX),
      (vh - pad * 2) / Math.max(1, maxY - minY)
    );
    // 只在内容放不下时缩小；能放下就保持用户当前缩放（不擅自放大，避免惊吓）
    const s = (need < s0) ? CanvasViewport.clamp(need) : s0;
    this._view = {
      x: Math.round(vw / 2 - s * (minX + maxX) / 2),
      y: Math.round(vh / 2 - s * (minY + maxY) / 2),
      scale: s,
    };
    this._applyView();
    this._scheduleSave();
  },

  /** 应用指定模式的一键自动布局（覆盖手动坐标）。
   *  - scopeIds 为空 → 排整张图并居中显示；
   *  - scopeIds 非空 → 只排选中的子弹（框选=精确集合；单选=该节点整条子树），并锚定在原位置附近，不动其余、不移动视口。
   *  返回模式标签，画布为空返回 ''。 */
  autoLayout(mode, scopeIds) {
    const nodes = this._nodes || [];
    const links = this._links || [];
    if (!nodes.length) return '';
    const scope = (scopeIds && scopeIds.size) ? scopeIds : null;
    // 单选时把范围扩展到整条子树（含后代），让「选中一颗 → 整理它下面的分支」成立
    let targetIds = scope;
    if (scope && scope.size === 1) {
      const childMap = new Map();
      links.forEach((l) => { if (!childMap.has(l.from)) childMap.set(l.from, []); childMap.get(l.from).push(l.to); });
      const sub = new Set([scope.values().next().value]);
      const stack = Array.from(sub);
      while (stack.length) {
        const cur = stack.pop();
        (childMap.get(cur) || []).forEach((c) => { if (!sub.has(c)) { sub.add(c); stack.push(c); } });
      }
      targetIds = sub;
    }
    const targetSet = targetIds ? new Set(targetIds) : null;
    const subNodes = targetSet ? nodes.filter((n) => targetSet.has(n.id)) : nodes;
    const subLinks = targetSet ? links.filter((l) => targetSet.has(l.from) && targetSet.has(l.to)) : links;
    // 结构布局只吃 links：结构不足时兜底为网格，避免退化成「一行」或「叠在一点」。
    // 判据按**参与排版的这张子图**算（选区可能只含孤立子弹），不是按整图。
    const spec = (this.LAYOUT_MODES || []).find((x) => x.id === mode);
    const effMode = (spec && !spec.flat && !MindmapLayout.isStructured(subNodes, subLinks)) ? 'grid' : mode;
    const pos = MindmapLayout.compute(effMode, subNodes, subLinks);
    if (!pos || !pos.size) return '';
    if (targetSet) {
      // 锚定：保持选中集合在原位置附近（质心对齐），未选中节点不动
      let ox = 0, oy = 0, oc = 0;
      subNodes.forEach((n) => { ox += n.x; oy += n.y; oc++; });
      const oAvgX = oc ? ox / oc : 0, oAvgY = oc ? oy / oc : 0;
      let nx = 0, ny = 0; pos.forEach((p) => { nx += p.x; ny += p.y; });
      const nAvgX = pos.size ? nx / pos.size : 0, nAvgY = pos.size ? ny / pos.size : 0;
      const dx = Math.round(oAvgX - nAvgX), dy = Math.round(oAvgY - nAvgY);
      const moved = new Map();
      pos.forEach((p, k) => moved.set(k, { x: p.x + dx, y: p.y + dy }));
      this._nodes = nodes.map((n) => {
        const p = moved.get(n.id);
        return p ? Object.assign({}, n, { x: p.x, y: p.y }) : n;
      });
    } else {
      this._nodes = nodes.map((n) => {
        const p = pos.get(n.id);
        return p ? Object.assign({}, n, { x: p.x, y: p.y }) : n;
      });
    }
    this.render();
    if (!targetSet) this._centerView();   // 局部排版不挪动视口
    this._scheduleSave();
    // 标签报「实际生效」的模式：结构不足被兜底成网格时，提示要说实话
    const m = (this.LAYOUT_MODES || []).find((x) => x.id === effMode) || (this.LAYOUT_MODES || [])[0];
    return m ? m.label : '';
  },

  /** 循环切换布局模式并应用；有选区时只对选区排版。返回模式标签（选区前加「选区」），画布为空返回 ''。 */
  cycleLayout() {
    const all = this.LAYOUT_MODES || [];
    if (!all.length || !(this._nodes || []).length) return '';
    // 结构不足（子弹之间基本没连线）时只循环扁平布局：结构布局只吃 links，此时跑它没有意义
    // —— 树状退化成「排成一行」、放射退化成「全部叠在原点」。有层次才循环树 / 横向 / 放射。
    const flat = !MindmapLayout.isStructured(this._nodes, this._links);
    const modes = all.filter((m) => (!!m.flat) === flat);
    if (!modes.length) return '';
    if (!this._layoutCursor) this._layoutCursor = { structured: 0, flat: 0 };
    const key = flat ? 'flat' : 'structured';
    const idx = (this._layoutCursor[key] || 0) % modes.length;
    const scope = this._getLayoutScope();
    const partial = scope.size > 0;
    // 自动布局会重写所有（或选区）子弹的坐标、并可能重新居中视野，不可逆 —— 变更留档
    let label = '';
    this._mutate(() => { label = this.autoLayout(modes[idx].id, partial ? scope : null); });
    this._layoutCursor[key] = (idx + 1) % modes.length;
    return label ? (partial ? '选区 ' + label : label) : '';
  },

  // ── 说明：一键自动布局已**摘除机身键接线** ──
  // 第三个键改作「切换连线形态」（见 cycleLinkRoute）。原因：布局只吃 links，而自由导图
  // 常常没有层次，跑结构布局必然退化（树状=一行、放射=叠一点），对打字流建出来的图几乎没有价值。
  // 此处保留为纯模块备用（mindmapLayout.js 与其单测齐全）；若确认不再需要，
  // 可连同 LAYOUT_MODES / _layoutCursor / autoLayout / cycleLayout 一并删除。

  /** 【第三个机身键 · 导图档】一键切换连线形态：曲线 ⇄ 直线。
   *  与布局不同，它不依赖任何结构信息 —— 任何时候按下都有确定、可见、可撤销的变化。
   *  - 无选区 → 切换整张图；有选区 → 只切换两端都在选区内的连线（口径同自动布局的 _getLayoutScope）；
   *  - 目标形态按当前**多数**决定（多数是曲线 → 全改直，反之亦然）。这样连按能稳定来回翻，
   *    而不是「逐条各自循环」——后者按下去你根本不知道会变成什么样；
   *  - bend 原样保留：改直后再改回曲线，仍是原来的弯曲量（LinkLayer 画直线时本就不读 bend）。 */
  cycleLinkRoute() {
    const links = this._links || [];
    if (!links.length) { this._msg('还没有连线'); return ''; }
    const scope = this._getLayoutScope();
    const inScope = (l) => !scope.size || (scope.has(l.from) && scope.has(l.to));
    const targets = links.filter(inScope);
    if (!targets.length) { this._msg('选区内没有连线'); return ''; }
    const straightCount = targets.filter((l) => l.route !== 'bezier').length;   // 缺省 route 视为直线（与新默认一致）
    const next = straightCount > targets.length / 2 ? 'bezier' : 'straight';
    // 会重写（选）全部连线的走向，不可逆 —— 变更留档，与播种 / 布局同一约定
    this._mutate(() => {
      this._links = links.map((l) => (inScope(l) ? Object.assign({}, l, { route: next }) : l));
    });
    this.render();
    this._scheduleSave();
    this._msg((scope.size ? '选区连线：' : '连线：') + (next === 'straight' ? '全部改直' : '全部改曲'));
    return next === 'straight' ? '直线' : '曲线';
  },

  // ===== 空态 =====

  _msg(text) {
    if (this._ctrl && typeof this._ctrl._showScreenMsg === 'function') {
      this._ctrl._showScreenMsg(text, 1200);
    }
  },

  /**
   * 落盘兜底：页面隐藏/关闭前，把防抖窗口内尚未落盘的导图改动立即写出。
   *
   * 为什么导图必须自己挂一份：PersistenceCoordinator.saveNow 遇到 `ctrl._mode === 'mindmap'` 直接 return，
   * 便签那份 visibilitychange/pagehide 兜底对导图是空转（其注释写明「导图档直接跳过…数据由 MindmapFeature 自管」）。
   * 导图防抖 400ms（SAVE_DEBOUNCE），「改完立刻关视图/切后台」就会把最后一次改动丢在窗口里。
   *
   * 与便签那份的有意差异：仅在确有未落盘状态时才写 —— 既不打扰用户，也避免拿空文档覆盖盘上数据。
   */
  _bindFlushGuard() {
    if (this._flushGuard) return;   // 幂等：重复建层不叠加
    this._flushGuard = (e) => {
      // 切回可见无需处理，只在隐藏/卸载时兜底
      if (e && e.type === 'visibilitychange' && typeof document !== 'undefined' && document.visibilityState === 'visible') return;
      if (!this._active) return;    // 非导图档：没有本模块的未落盘状态，勿拿旧文档覆盖
      const openEdit = !!this._editId;
      const openNote = !!(this._noteCards && this._noteCards.size);
      if (!openEdit && !openNote && !this._saveTimer) return;   // 无待落盘/未提交内容：不写盘
      // 笔记卡片静默写回即可（不折叠、不打断输入；与文本编辑不同，后者要以退出编辑态来提交）
      if (openNote) this._persistAllNotes();
      // 页面真要走了才提交半截编辑；仅切到后台就退出编辑态会打断用户正在进行的输入
      if (openEdit && e && e.type === 'pagehide') this._commitEdit();
      this._saveNow();              // 内部自行清 timer；无 _groupId 时自行 return
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this._flushGuard);
    if (typeof window !== 'undefined') window.addEventListener('pagehide', this._flushGuard);
  },

  /** 解绑落盘兜底（与 _bindFlushGuard 对称） */
  _unbindFlushGuard() {
    if (!this._flushGuard) return;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this._flushGuard);
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', this._flushGuard);
    this._flushGuard = null;
  },

  /** 宿主重置（换页/重挂载）时清引用：下次 mount 会重新建层，避免指向已卸载的 DOM */
  teardown() {
    // 【P0·防数据丢失】先中断进行中的节点拖拽：teardown 随后会清空 _nodes/_links，
    // 若拖拽中的 pointerup 在卸载后才到达，finishDrag 会以空模型提交 _scheduleSave，
    // 400ms 后 _saveNow 以 {nodes:[],links:[]} 覆盖该组文件（守卫里 [] 为 truthy 放行）。
    // 此刻模型尚未清空 —— cancel 的「位置即数据」提交写进的是正确数据，挂起的
    // _saveTimer 也由下方 clearTimeout 收走并 _saveNow 落盘，语义与「松手保存」一致。
    if (typeof this._nodeDragCancel === 'function') {
      try { this._nodeDragCancel(); } catch (_) { /* DOM 已异常则忽略，下方仍有守卫 */ }
      this._nodeDragCancel = null;
    }
    // 【P2】三个浮层（节点搜索 / PNG 预览 / Mermaid 导入）的 document 捕获监听与引用：
    // deactivate 只关了 PNG 预览，teardown（关视图）此前完全不清 —— 开过任一浮层后关闭
    // 视图，捕获监听与旧层 DOM 子树滞留，每次「关→开视图」周期累积一份。浮层 DOM 挂在
    // 本层内随层销毁，document 监听必须在此对称摘除。
    const fpDoc = (this._el && this._el.ownerDocument) || document;
    if (this._nodeSearchDocOff) { fpDoc.removeEventListener('pointerdown', this._nodeSearchDocOff, true); this._nodeSearchDocOff = null; }
    this._nodeSearchEl = null;
    if (this._pngPreviewOutside) { fpDoc.removeEventListener('pointerdown', this._pngPreviewOutside, true); this._pngPreviewOutside = null; }
    if (this._pngPreviewKey) { fpDoc.removeEventListener('keydown', this._pngPreviewKey, true); this._pngPreviewKey = null; }
    this._pngPreview = null;
    if (this._mmImportOutside) { fpDoc.removeEventListener('pointerdown', this._mmImportOutside, true); this._mmImportOutside = null; }
    if (this._mmImportKey) { fpDoc.removeEventListener('keydown', this._mmImportKey, true); this._mmImportKey = null; }
    this._mmImport = null;
    // 【防丢数据】卸载前兜底：半截编辑先提交、防抖窗口内未落盘的改动立即写出。
    // 便签侧的 visibilitychange/pagehide 兜底对导图直接 return（PersistenceCoordinator.saveNow 里的
    // `ctrl._mode === 'mindmap'` 分支，注释为「导图档直接跳过…数据由 MindmapFeature 自管」），
    // 所以「刚改完就关视图 / 硬关闭」只能由本方法自己兜住，否则最后一次改动会静默丢失。
    // 笔记卡片同理：它是「失焦才写回」（_persistNote），而移除 DOM 不保证触发 blur，
    // 硬关闭时已输入未失焦的笔记会静默丢失 —— 这里静默写回，不折叠（DOM 随即被弃）。
    if (this._noteCards && this._noteCards.size) this._persistAllNotes();
    if (this._editId) this._commitEdit();   // 提交后 _scheduleSave() 会挂起新的 timer，故下面重新取
    const pending = this._saveTimer;
    clearTimeout(this._saveTimer);
    this._saveTimer = 0;
    if (this._active && pending) this._saveNow();
    this._unbindFlushGuard();
    if (this._keyHandler) {
      document.removeEventListener('keydown', this._keyHandler, true);
      this._keyHandler = null;
    }
    // C2/C3 共享接线：与 _keyHandler 对称销毁（均含 document 级监听，不销毁会随建层叠加）
    if (this._canvasKeysDetach) { this._canvasKeysDetach(); this._canvasKeysDetach = null; }
    if (this._wheelDetach) { this._wheelDetach(); this._wheelDetach = null; }
    if (this._gestureDetach) { this._gestureDetach(); this._gestureDetach = null; }
    if (this._hand && typeof this._hand.destroy === 'function') { this._hand.destroy(); this._hand = null; }
    // 导图的这份 LinkLayer 是本模块自己 new 的（mount 时），此前只在便签侧销毁了它那份 ——
    // 本实例会残留未取消的 rAF / hover timer、以及 startConnect 挂的 document 级监听与元素引用。
    // 必须与便签侧（typewriterFeature.unmount）对称销毁。
    // 刻意**不置 null**（与便签侧一致）：_spawnFrom 的飞入动画有一条 rAF 轮询会调
    // this._linkLayer.render()，它可能在 teardown 之后才被 cancel；置 null 会让它抛异常。
    // destroy() 已清 RO/rAF/hover timer/元素引用，render() 在其后调用是安全的（会重建图层）。
    if (this._linkLayer && typeof this._linkLayer.destroy === 'function') this._linkLayer.destroy();
    // 历史只属于本次会话的文档：卸载即弃，避免重挂载后把旧状态的快照带回来
    if (this._undoStack) { this._undoStack.reset(); this._undoStack = null; }
    this._active = false;
    this._el = null;
    this._canvas = null;
    this._nodeBox = null;
    this._empty = null;
    this._toolbar = null;
    this._tbNoteBtn = null;
    this._tbUnlinkBtn = null;
    this._tbSize = null;
    if (this._cullRaf) { cancelAnimationFrame(this._cullRaf); this._cullRaf = 0; }
    this._els = new Map();
    this._nodeGeo = new Map();      // 剔除几何缓存随文档丢弃
    this._nodePool = [];            // 回收池随文档丢弃
    this._spatial = new SpatialIndex();   // 空间索引随文档丢弃
    this._spatialDirty = true;
    this._nodeMap = new Map();
    this._visibleIds = null;
    this._dragSet = null;
    this._nodes = [];
    this._links = [];
    // 【P0 双保险】连同 _groupId 一并清空：即使将来出现新的卸载后路径挂起 _scheduleSave，
    // _saveNow 的 `!this._groupId` 守卫也会拦下，空文档永远到不了磁盘。
    this._groupId = null;
    this._view = null;
    this._selId = null;
    this._noteCards = null;
    this._noteLayer = null;
    this._editId = null;
    this._editKey = null;
    this._editBlur = null;
  },
};

// 双保险：与其它模块同一套路
if (typeof window !== 'undefined') window.MindmapFeature = MindmapFeature;
