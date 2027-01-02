/**
 * typewriterFeature.js — 画中卷·复古寻呼机打字应用
 * （视觉移植自 v0「Vintage Pager」的 Motorola Beeper：绿壳 + 黑屏荧光绿 + 橙钮）
 *
 * 作为「画中卷」容器（ScrollManager）注册的独立功能挂载。自包含：
 * 拥有独立 DOM 与全部交互（黑屏荧光绿输入 → 点 PRINT → 生成纸条卡片 →
 * 逐字打出 → 卡片拖拽）。
 *
 * 交互：
 *  - 绿色外壳寻呼机（#8cc63f）+ 近黑屏幕（#0a1205）+ 荧光绿文字（#33ff00）；
 *  - 圆形黑键（相机/字体切换/一键排版）+ 橙色 PRINT 大钮 + MOTOROLA 品牌标；
 *  - 输入文字 → 点 PRINT（或 回车 / Ctrl·Cmd+Enter）→ 画布生成一张米白纸条；
 *  - 卡片逐字缓慢打出（50ms），带脉冲光标；可拖拽到任意位置；可移除。
 *
 * 持久化：写好的便签经 bridge → VaultStorage 落盘到 vault（独立 typewriter-notes.json），
 * 下次打开画中卷自动重建（直接显示全文，不重放打字动画）。张数不设上限（见 twConfig.NOTE_CAP）。
 *
 * 隐私兼容：工作台根 class 为 .scroll-workbench，PrivacyMode.markText 会照常补打
 * data-private-text，进而被 base.css 隐私模糊规则命中（纳入模糊）。
 */

// 存储契约收敛到 TypewriterStore（schema/版本/校验/备份/读后写，绕开只认数组的专用方法）
import { TypewriterStore } from '../../services/TypewriterStore.js';
// HTML 安全数字插值（项目约定工具；htmlUtils.HTMLUtils.num）
import { HTMLUtils } from '../../utils/htmlUtils.js';
// 本地日历日（不用 toISOString：东八区凌晨会落到前一天）
import { dateKeyOf } from '../../utils/dateUtils.js';
// P8 空间索引：把「每张卡 occupy 的网格单元」建索引，cull/框选/命中从 O(n) 降到 O(可视)
import { SpatialIndex } from '../../services/SpatialIndex.js';
import { GeoCache } from '../../services/GeoCache.js';
import { NotesState } from '../../services/NotesState.js';
import { ViewportCuller } from '../../services/ViewportCuller.js';
import { CanvasViewport } from '../../services/CanvasViewport.js';
import { CanvasZoomUI } from '../../services/CanvasZoomUI.js';
// B1 解耦：从本巨型单例抽出的 4 个子系统（委托壳调用的目标），详见各模块头部注释
import { CardViewManager } from './CardViewManager.js';
import { CardInteractions } from './CardInteractions.js';
// 多选整体缩放：选区包围盒四角手柄（几何/手势/全局限幅单一真源）
import { SelectionScale } from './selectionScale.js';
// 多选一键对齐：左对齐 / 右对齐 / 顶对齐 / 水平等距 / 垂直等距
import { SelectionAlign } from './selectionAlign.js';
import { ModeController } from './ModeController.js';
import { PersistenceCoordinator } from './PersistenceCoordinator.js';
// 画布级文件组画廊（响应式网格 + 矢量缩略图，与右侧列表抽屉互为两种视图）
import { DocGallery } from './docGallery.js';
import { TaijiScrubber } from '../../utils/taijiScrubber.js';
import { SearchBar } from '../../utils/searchBar.js';
// 单张便签 → PNG（零依赖 SVG foreignObject；落盘由 bridge app:exportPng 完成）
import { exportCardPng } from './exportPng.js';
// 思维子弹（产品名，即原「思维导图」）是**独立文档**（自己的节点树 + 自己的视野），
// 只在旋钮拨到子弹位时挂载显示。便签侧因此彻底不用再管它：
// 不再有「进入导图前的自由布局快照」，也不再改写便签坐标。
import { MindmapFeature } from './mindmapFeature.js';
// 便签模式「素材市场」UI + 落卡（照主题动效同构；分发仓库见 bamboo-material-market/）
import { MaterialMarket } from './materialMarket.js';
// 三档差异真源（P2）：机身键语义 / 装饰归属 / 卡片交互归属等，一律查表
import { ModePolicy } from './modePolicy.js';
// 连线层（便签与思维子弹共用的「节点-线」渲染/交互/控件）
import { LinkLayer } from '../../services/LinkLayer.js';
// 写作档便签的纯逻辑数据模型（与 MindmapDoc 同构）：读档净化 / 不可变增改 / 落盘形状。
// 本 feature 以 this._notes 为规范模型，DOM 只是它的投影（详见 _collectNotes / _restore）。
import { WritingDoc } from './writingDoc.js';
// 文本输入来源判定（Shadow DOM 安全）：见 utils/domRef 的 isFromTextEntry 注释
import { isFromTextEntry } from '../../utils/domRef.js';
// 撤销/重做栈（快照式；便签与导图各持一份，见 services/undoStack.js）
import { UndoStack } from '../../services/undoStack.js';
import { buildTypewriterDomHtml } from './typewriterDomTemplate.js';

// 目标规划卡 AI 细化输入上限：前端表单 + 宿主双层校验，防止粘贴整篇文章烧 token。
const GOAL_PLAN_TITLE_MAX = 120;
const GOAL_PLAN_HINT_MAX = 2000;
const GOAL_PLAN_CATEGORY_MAX = 40;

// B1 单一真源：原内联常量（图标/堆叠/缩放/字级/纸样/级别）收敛到 twConfig.js，本文件改为导入，不再重复定义
import { ICON_LAYERS, ICON_FONT, ICON_GRID, ICON_PRINT, ICON_X, ICON_FONT_DOWN, ICON_FONT_UP, ICON_ZOOM_OUT, ICON_ZOOM_IN, ICON_PAPER, ICON_EXPORT, ICON_PREVIEW, ICON_MOVE_UP, ICON_MOVE_DOWN, ICON_LV_UP, ICON_LV_DOWN, ICON_ROTATE } from './twConfig.js';
import { STACK_STEP, STACK_LEVELS, MAX_LEN, NOTE_CAP, WRITE_FLOW_GAP, EJECT_SINK, SAVE_DEBOUNCE, LOD_DENSITY, LOD_DENSITY_EXIT, ZOOM_MIN, ZOOM_MAX, ZOOM_STEP } from './twConfig.js';
import { FONT_SCALES, FONT_SCALE_DEFAULT_IDX, FONT_SCALE_LABELS, CARD_SCALES, CARD_SCALE_LABELS, CARD_SCALE_DEFAULT_IDX } from './twConfig.js';
import { FONTS, FONT_LABELS, FONT_FEEDBACK, MARKET_FONTS, DEFAULT_FONT } from './twConfig.js';
import { PAPERS, PAPER_LABELS, PAPER_FEEDBACK, PAPER_TITLES } from './twConfig.js';
import { LEVELS, LEVEL_LABELS, LEVEL_FEEDBACK, LEVEL_GROUPS, LEVEL_LADDER } from './twConfig.js';
import { rankNotes, excerpt } from '../../utils/cardSearch.js';
import { prepareImport } from '../../utils/noteImport.js';
import { DragKernel } from '../../services/DragKernel.js';

// 剪贴板自定义类型（与 mindmapFeature 同字面量）：同类型组间保真；跨档只用 text/plain
const BOARD_MIME = 'application/x-bamboo-outline';

// 画布光效（顶光/底光）：三档共用一套参数，挂在功能根上，不随画布 transform 移动。
const TW_LIGHT_DEFAULT = {
  mode: 'off',
  link: true,
  followTheme: true,
  breathe: true,
  period: 3,
  top: { on: true, intensity: 80, height: 360, softness: 95, temp: 'custom', color: '#f0c239' },
  bottom: { on: true, intensity: 80, height: 360, softness: 95, temp: 'custom', color: '#f0c239' },
  backdrop: { intensity: 100, density: 100, speed: 4, breathe: true, period: 4, amplitude: 100, autoPhase: true, phaseEvery: 10, seed: 1191, followTheme: true, temp: 'accent', color: '#e0a35c' },
  rain: { intensity: 50, density: 70, length: 100, angle: -17, speed: 10, mist: 50, autoSeed: true, seedEvery: 120, seed: 4091, followTheme: true, temp: 'cool', color: '#7aaad2' },
  snow: { intensity: 40, density: 10, size: 70, speed: 30, wind: -9, chill: 30, followTheme: true, temp: 'cool', color: '#7aaad2' },
  lamp: { intensity: 100, dim: 11, temp: 'warm', color: '#e0a35c', followTheme: true, width: 420, beam: 100, reach: 100, softness: 30 },
  paper: { intensity: 42, spread: 14, boost: 62, settle: 2, period: 3, dim: 42, temp: 'warm', color: '#e0a35c', followTheme: false },
};
// 预设取中国传统色：顶/底各自一色，强度按“光从哪来”分配。
// 色温只给色相/饱和/明度，透明度由强度单独算；accent 直接引用主题色相变量。
const TW_LIGHT_TEMPS = {
  warm: { rgb: '224,163,92', hex: '#e0a35c', label: '暖' },
  neutral: { rgb: '232,228,216', hex: '#e8e4d8', label: '中' },
  cool: { rgb: '122,170,210', hex: '#7aaad2', label: '冷' },
  accent: { rgb: 'var(--primary-rgb)', hex: '', label: '主题' },
  custom: { rgb: '', hex: '', label: '自定义' },
};
const TW_LIGHT_MODES = [['off', '关闭'], ['edge', '天地对谈'], ['backdrop', '曲径通幽'], ['rain', '江南烟雨'], ['snow', '雪落轻叹'], ['lamp', '独照一隅'], ['paper', '落笔生光']];
const TW_LIGHT_DARK_ONLY_TITLE = {
  backdrop: '曲径通幽仅暗色模式可用',
  rain: '江南烟雨仅暗色模式可用',
  snow: '雪落轻叹仅暗色模式可用',
  lamp: '独照一隅仅暗色模式可用',
  paper: '落笔生光仅暗色写作档与思维子弹档可用',
};
const TW_LIGHT_BACKDROP_DEFAULT = {
  intensity: 100,
  density: 100,
  speed: 4,
  breathe: true,
  period: 4,
  amplitude: 100,
  autoPhase: true,
  phaseEvery: 10,
  seed: 1191,
  followTheme: true,
  temp: 'accent',
  color: '#e0a35c',
};
const TW_LIGHT_RAIN_DEFAULT = {
  intensity: 50,
  density: 70,
  length: 100,
  angle: -17,
  speed: 10,
  mist: 50,
  autoSeed: true,
  seedEvery: 120,
  seed: 4091,
  followTheme: true,
  temp: 'cool',
  color: '#7aaad2',
};
const TW_LIGHT_SNOW_DEFAULT = {
  intensity: 40,
  density: 10,
  size: 70,
  speed: 30,
  wind: -9,
  chill: 30,
  followTheme: true,
  temp: 'cool',
  color: '#7aaad2',
};
const TW_LIGHT_LAMP_DEFAULT = {
  intensity: 100,
  dim: 11,
  temp: 'warm',
  color: '#e0a35c',
  followTheme: true,
  width: 420,
  beam: 100,
  reach: 100,
  softness: 30,
};

/** 灯体有效宽度与发光口：按视口 72vw 收敛，保证宽灯在窄面板不与光锥倒挂。 */
function twLampGeom(p) {
  const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1200;
  const lampW = Math.min(p.width, vw * 0.72);
  const mouth = Math.max(0, lampW - 44);
  return { lampW, mouth, topHalf: mouth / 2 };
}

const TW_PAPER_MULTI_LIMIT = 24;
const TW_LIGHT_PAPER_DEFAULT = {
  intensity: 42,
  spread: 14,
  boost: 62,
  settle: 2,
  period: 3,
  dim: 42,
  temp: 'warm',
  color: '#e0a35c',
  followTheme: false,
};
const TW_LIGHT_HEX = /^#[0-9a-fA-F]{6}$/;
function twLampThemeRgb() {
  if (typeof document === 'undefined') return 'var(--primary-rgb)';
  const host = document.getElementById('bamboo-shadow-host');
  const root = host || document.documentElement;
  if (!root || typeof getComputedStyle !== 'function') return 'var(--primary-rgb)';
  const hue = parseFloat(getComputedStyle(root).getPropertyValue('--accent-hue'));
  if (!Number.isFinite(hue)) return 'var(--primary-rgb)';
  const h = ((hue % 360) + 360) % 360;
  // 枫林晚照等晚霞红主题：灯罩用粉红玻璃，而不是暗红主色
  if (h <= 35 || h >= 325) return '224,150,176';
  return 'var(--primary-rgb)';
}

function twLightRgb(hex) {
  if (!TW_LIGHT_HEX.test(hex || '')) return '224,163,92';
  const n = parseInt(hex.slice(1), 16);
  return ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255);
}

export const TypewriterFeature = {
  /** 全部运行期字段的唯一初始化入口（模块加载 + unmount 结尾共用，替代原对象字面量顶部 40+ 条内联声明）。
   *  新增字段只改这里一处 —— 彻底消除「unmount 漏归零某字段导致跨会话/跨档串状态」这一类 bug
   *  （例如原先 _levelMenuDocHandler 在 unmount 里从未被重置）。 */
  _resetState() {
    if (!this._state) this._state = new NotesState();   // 共享状态单主（解耦 B5）：存取器代理到它，数据真源唯一
    if (this._lightSaveTimer) { clearTimeout(this._lightSaveTimer); this._lightSaveTimer = null; }
    if (this._lightPhaseTimer) { clearTimeout(this._lightPhaseTimer); this._lightPhaseTimer = null; }
    if (this._lightPhaseFadeTimer) { clearTimeout(this._lightPhaseFadeTimer); this._lightPhaseFadeTimer = null; }
    if (this._paperGlowDetach) { this._paperGlowDetach(); this._paperGlowDetach = null; }
    if (this._themeObserver) { this._themeObserver.disconnect(); this._themeObserver = null; }
    if (this._onLampResize) { window.removeEventListener('resize', this._onLampResize); this._onLampResize = null; }
    if (this._rainSeedTimer) { clearTimeout(this._rainSeedTimer); this._rainSeedTimer = null; }
    if (this._rainSeedFadeTimer) { clearTimeout(this._rainSeedFadeTimer); this._rainSeedFadeTimer = null; }
    if (this._lightPanel || this._lightPanelDocHandler) this._closeLightPanel();
    this._el = null;
    this._lightBackdrop = null;
    this._lightRainNear = null;
    this._lightSnowNear = null;
    this._lightLamp = null;
    this._lightLampCone = null;
    this._lightLampDim = null;
    this._lightPaperDim = null;
    this._paperGlowCard = null;
    this._paperGlowDetach = null;
    this._themeObserver = null;
    this._onLampResize = null;
    this._canvas = null;
    this._input = null;
    this._case = null;
    this._canvasKeysDetach = null;     // C2 共享键位接线（unmount 销毁后归零）
    this._wheelDetach = null;          // C3 共享滚轮接线
    this._gestureDetach = null;        // C3 共享指针手势接线
    this._hand = null;                 // C3 空格/抓手状态对象
    this._selBarEl = null;             // 多选浮动操作条（≥2 张时浮出）
    this._selBarRAF = 0;               // 操作条跟随定位的 rAF 句柄
    this._selAlignMenuEl = null;       // 选区条「对齐」弹出菜单
    this._selAlignDocOff = null;       // 对齐菜单「点外部关闭」解绑函数
    this._selAlignKeyOff = null;       // 对齐菜单 Escape 关闭解绑函数
    this._selBoxEl = null;             // 多选包围盒 + 四角缩放手柄（便签档专属）
    this._selScaling = false;          // 正在拖多选缩放角手柄：禁止 _tickSelBar 用旧 _geo 覆写选区框
    this._zTop = 10;
    this._spawnIdx = 0;
    // 默认字体 = 黑体（modern）；新卡从 _fontIdx 取字体，故初始即指向 modern。
    this._fontIdx = Math.max(0, FONTS.indexOf(DEFAULT_FONT));
    this._paperIdx = 0;
    this._mode = 'notes';              // 红色齿轮旋钮三档权威状态（见 _setMode）
    this._layoutMode = 'flow';         // 写作档排版档位：'flow' 顺流竖排 / 'acts' 分幕（点 #twArrange 轮换）
    // 写作档「层级配色」开关：默认关（新增观感需用户显式打开，与博客模块的流光/竖纹同策略）。
    // 只影响呈现（canvas 上的 .tw-lv-tint class），不动卡片数据模型 —— level 本就在模型里。
    this._levelTint = false;
    // 画布光效：三档共用的顶光/底光参数；默认 off 且顶底均关，需用户显式打开。
    this._light = JSON.parse(JSON.stringify(TW_LIGHT_DEFAULT));
    this._lightOpen = { top: true, bottom: false };
    this._lightPanel = null;
    this._lightPanelDocHandler = null;
    this._lightPanelEsc = null;
    this._lightSaveTimer = null;
    this._lightPhaseTimer = null;
    this._lightPhaseFadeTimer = null;
    this._rainSeedTimer = null;
    this._rainSeedFadeTimer = null;
    // 写作档「数字徽章」开关：默认显示（保持既有观感），只有用户显式关闭才隐藏。
    // 只切画布上的 .tw-hide-order-badges class（纯呈现），徽章 DOM 与序号逻辑完全不动。
    this._orderBadges = true;
    // 画布底纹（三档共用）：none→dots→grid 三态，默认关（保持既有工作台渐变观感）。
    // 只切层根 .scroll-typewriter-feature 的 tw-bg-* class，纯呈现，不动任何卡片/导图数据。
    this._bgMode = 'none';
    // 磁吸网格（便签档专属）：默认关，保持自由纸片摆放手感；用户点缩放条独立开关才生效。
    // 只影响 CardInteractions.startGroupDrag 松手落位，不改模型以外的任何东西。
    this._snapGrid = false;
    // 对齐物体（便签/写作两档）：独立第二枚开关，默认关，保持既有自由拖拽手感不受影响。
    // 开启后拖拽接近其它卡片时按 15 屏幕 px 吸附并显示 OB 同款主题色参考线。
    this._snapObjects = false;
    this._snapGuidesEl = null;
    this._switching = false;           // 切档重入锁
    this._pendingModeDir = 0;          // 切档期间连拨的累积净步数：切完后接续，避免快速拨动丢档
    this._levelMenu = null;            // 类型选择浮层（全画布共用一个，按需创建）
    this._levelMenuCard = null;        // 浮层当前作用于哪张卡
    this._levelMenuDocHandler = null;  // 【B5 修复】原先 unmount 漏归零，现已收口到此处
    this._draft = { notes: '', write: '', mindmap: '' }; // 输入框草稿按模式各存一份
    this._msgTimer = null;
    this._saveTimer = null;            // 写盘防抖计时器
    this._saveDeadlineTimer = null;    // 最迟落盘闸计时器（SAVE_MAX_WAIT，不被连续输入重置）
    this._mounted = false;             // mount 跑完为真（外部指令如「从笔记导入」必须等它）
    this._mountWaiters = null;         // 等 mount 的 resolver；unmount 以 false 兑现，避免永久挂起
    this._restored = false;            // 防重复加载：mount 一次只读盘一次
    this._restoring = false;           // 恢复进行中：期间禁止产出（restore 会用磁盘数据覆盖 _notes）
    this._pendingPrint = false;        // 恢复期间按过回车 → 恢复完成后补打一次
    this._lastCaseFontPx = null;       // 上一次写回机身的字号（RO 里做变化判定，避免回写自身触发循环）
    this._zenLockedWidth = null;       // 一键全屏期间锁定的机身像素宽（退出后恢复自适应）
    this._zenWorldCenter = null;       // 一键全屏冻结前视口中心的世界点（解冻后守恒重算视野）
    this._fitDone = false;             // 恢复后「把便签带进视野」自检（每次 mount 重置）
    this._fitRo = null;                // 画布尚未布局时延迟自检的一次性 ResizeObserver
    this._ro = null;                   // 联动缩放 ResizeObserver（_observeScale 创建，unmount/resetState 断开）
    this._audioCtx = null;             // 吐纸音效的 Web Audio 上下文
    this._links = [];                  // 便签连线：[{from,to}]
    // 注：连线层的 SVG / 元素引用 / rAF / hover timer / ResizeObserver 全部归 LinkLayer 内部持有
    // （P8 抽取），feature 不再有对应字段。B1 抽取时这里漏删了 9 个死字段，导致 unmount 的
    // 「清理」打在空气上（RO 实际从未断开）—— 已删，清理改走 this._linkLayer.destroy()。
    this._selected = null;             // 多选集合：Set<HTMLElement>
    this._marquee = null;              // 框选矩形 DOM
    this._marqueeRect = null;          // 框选矩形几何
    this._selKeyHandler = null;        // 删除/缩放快捷键监听
    this._eyedrop = null;              // 吸管模式：{ targetId, targetCard }，进入时才挂激活态监听
    this._themeMo = null;              // 机型明暗开关 MutationObserver
    this._undoStack = null;            // 撤销/重做栈（仅便签这份文档）
    this._tip = null;                  // 提示条 DOM
    this._tipEl = null;                // 提示条文本节点
    this._notes = [];                  // 写作档便签规范数据模型
    this._mountedCards = null;         // id → 在屏 DOM 元素
    this._geo = null;                  // id → 几何缓存 {x,y,w,h,rot}（B2：GeoCache）
    this._spatial = null;                // 空间索引：cull/框选/命中 O(可视)；首次使用时懒建（见 _syncLayoutGeo 等守卫）
    this._canvasOffset = null;         // 画布平移偏移（NotesState.canvasOffset；unmount 归零，恢复时由 PersistenceCoordinator 重设）
    this._noteById = null;             // 懒建 id→note 索引
    this._noteByIdSrc = null;
    this._lodDragging = false;         // 是否处于画布平移拖拽中
    this._lodDense = false;            // 当前是否已 dense 降级
    this._lodDrag = false;             // 当前是否已 drag 降级
    this._perfOn = false;              // 性能埋点开关
    this._perf = null;                 // key → { n, total, max }
    this._draggingSet = null;          // 拖拽中的卡 id 集（钉屏）
    this._editingId = null;            // 正在编辑的卡 id（钉屏）
    this._cullRaf = 0;
    this._CULL_MARGIN = 240;           // 视口外预取边距(px)
    this._flushHandler = null;         // 落盘兜底监听（visibilitychange/pagehide）
    // 文档组抽屉（ModeController）运行期字段：unmount 必须归零，否则重挂载时 ensureDocPanel 的
    // `if (ctrl._docPanel || !ctrl._el) return` 会早退 → 旧抽屉引用指向已卸载 DOM。
    // 直接在对象侧 null 字段，不调用 ModeController 全局（_resetState 在模块加载期即被顶层调用，
    // 那时 ModeController 未必就绪）。
    this._docPanel = null;
    this._docGroupTitle = null;
    this._docGalleryEl = null;          // 画布级文件组画廊（与 _docPanel 列表抽屉互为正交视图）
    this._docGalleryView = 'gallery';   // 文件组视图偏好：gallery（默认）/ list
    this._canvasLayersHidden = [];      // 画廊打开时暂隐的画布层，关闭时对称恢复
    this._docGroupOrder = {};           // 自定义组顺序：{ notes:[id...], write:[...], mindmap:[...] }
    this._docGroupColors = {};          // 用户自选卡片色：{ notes:{ [id]:'high'|'medium'|'low' }, ... }
    this._docGalleryScroll = {};        // 画廊滚动位置记忆：{ notes:px, write:px, mindmap:px }
    this._docGalleryScrollTimer = 0;
    // 画廊缩略图文档缓存（stale-while-revalidate 的 stale 层）：{ notes:Map, write:Map, mindmap:Map }
    // 惰性建（_galleryEnsureDocCache），让 Object.create(TypewriterFeature) 的测试实例也能独立持有。
    this._galleryDocCache = null;
    // 【性能·搜索丝滑】画廊「打开代」与按组写盘标脏：同一次打开内搜索/改色不重复桥接读盘，
    // 仅主动重开或组文档落盘后精确重读该组；不能用索引 updatedAt 作失效键（写作索引 30s 节流）。
    this._galleryOpenGen = 0;           // 每次主动打开画廊递增
    this._galleryDocGen = null;         // { kind: Map<id, openGen> } 每组最后成功读盘的打开代
    this._galleryDocDirty = null;       // { kind: Set<id> } 落盘后待校验的组
    this._docSavedOff = null;           // TypewriterStore.onDocSaved 的退订函数（unmount 对称摘除）
    this._galleryRenderGen = 0;         // 渲染代际令牌：连拨/双 chrome 触发时旧轮后台补图按 gen 作废
    this._galleryRenderInflight = false;// 渲染单飞：进行中再触发只置 dirty，收尾合并为一轮
    this._galleryRenderPending = false;
    this._galleryRefreshJob = null;     // 最近一轮后台补图 Promise（测试等待用）
    this._galleryLayoutSig = null;      // 上一轮画廊布局签名：相同则跳过整屏重建（防闪烁）
    this._mountGen = 0;                 // 【P2】挂载代际令牌：unmount 递增，mount 的异步续体（await 后）按 gen 作废
    this._overlays = null;              // 【机制】浮层注册表：Map<name, destroy>，unmount 统一遍历销毁（新增浮层自动被清）
    this._galleryScrubber = null;       // 【太极滑轨】文件画廊滚动区的垂直滑轨句柄（复用横向货架语言）
    this._docGroupQuery = '';           // 文件组搜索词（画廊/抽屉共用，会话内，不持久化）
    this._docGroupSearchTimer = 0;      // 文件组搜索 120ms 防抖 timer
  },

  /** 接入画中卷功能舞台 */
  async mount(stageEl) {
    if (this._el) return;
    // 【P2·僵尸实例防线】mount 含多次 await（读盘恢复 / 贴纸恢复 / 素材样式就绪），期间
    // unmount 会先跑完（解绑全部监听 + _resetState）；旧实现 await 恢复点后无任何「是否已
    // 卸载」检查 → 僵尸续体把 7 个 document 级监听重新绑上、_mounted=true 让宿主指令打到
    // 已卸载实例。代际令牌：每个 await 恢复点后核对 gen，unmount 递增即作废。
    const gen = ++this._mountGen;
    const dead = () => (gen !== this._mountGen) || !this._el;
    this._ensureDom(stageEl);
    // 画廊缓存按组失效：落盘成功即标脏该组，搜索期间无需重读其余组
    if (typeof TypewriterStore.onDocSaved === 'function' && !this._docSavedOff) {
      this._docSavedOff = TypewriterStore.onDocSaved((kind, id) => this._markGalleryDocDirty(kind, id));
    }
    this._initUndo();
    this._makeCanvasDraggable();
    this._bindSelectionKeys();
    this._bindLevelKeys();
    this._bindInput();
    this._bindThemeSwitch();
    this._bindZenSwitch();
    this._bindBrandForm();
    if (typeof PrivacyMode !== 'undefined') PrivacyMode.markText();
    // 对齐原版：打开即聚焦输入框，便于直接键入
    if (this._input) this._input.focus();
    // 异步加载已保存便签并重建（直接显示全文，不重放动画）。
    // 恢复期间禁止产出：restore 末尾会 ctrl._notes = 磁盘数据 并全量重建 DOM，
    // 期间新打的卡会被静默覆盖丢掉（「打开立刻打字，纸条凭空消失」）。
    this._restoring = true;
    try { await this._restore(); } finally { this._restoring = false; }
    if (dead()) return;   // 【P2】恢复期间已卸载：作废（_restoring 已由 finally 复位）
    // 贴纸恢复必须在卡片 DOM 建好之后（依附贴纸要找宿便签）；素材 CSS 已在 restore 建卡前就绪。
    if (this._materialMarket && typeof this._materialMarket.reloadStickers === 'function') {
      await this._materialMarket.reloadStickers();
    }
    if (dead()) return;
    this._flushPendingPrint();   // 恢复期按过回车 → 现在补打（文本仍在输入框，不会丢）
    if (this._materialMarket && this._materialMarket._stylesReady) {
      await this._materialMarket._stylesReady;
    }
    if (dead()) return;
    this._bindFlushGuards();   // 落盘兜底：页面隐藏/卸载前 flush 防抖窗口内未落盘的编辑
    this._bindFileDropGuards();   // 拖入图片：画布委托插入 + 整页防「拖文件=导航」
    this._bindBoardClipboard();   // 剪贴板跨档复制粘贴（画布 Ctrl+C/V，输入框内不受影响）
    this._mounted = true;
    this._settleMountWaiters(true);
  },

  /** 等挂载完成。外部指令（如宿主的「从笔记导入」）在 app:ready 握手时就可能到达，
   *  而打字机要等 feature 消息 + mount（含一次读盘恢复）完成才可操作 —— 过早动手会被
   *  restore 用磁盘数据覆盖掉。超时返回 false，调用方据此提示而不是静默失败。 */
  _whenMounted(timeoutMs = 6000) {
    if (this._mounted && this._el) return Promise.resolve(true);
    return new Promise((resolve) => {
      if (!this._mountWaiters) this._mountWaiters = [];
      let settled = false;
      let timer = null;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(ok);
      };
      this._mountWaiters.push(done);
      timer = setTimeout(() => done(false), timeoutMs);
    });
  },

  _settleMountWaiters(ok) {
    const waiters = this._mountWaiters;
    this._mountWaiters = null;
    if (waiters) waiters.forEach((r) => { try { r(ok); } catch (_) { /* 单个回调异常不影响其余 */ } });
  },

  /** 退出：清理 DOM 监听，释放引用 */
  /** 卸载并返回「落盘完成」的 Promise。
   *  宿主 detach() 会 await 它再销毁 iframe —— 早先这里是 fire-and-forget，
   *  iframe 先被移除、保存请求还躺在队列里，关闭视图必丢最后一次编辑。 */
  unmount() {
    // —— 先收尾副作用（断 observer / 移除监听 / teardown）——
    // 【P2·僵尸实例防线】先递增代际令牌：mount 的所有 await 恢复点据此作废；
    // 挂起的 _whenMounted 等待者立即以 false 结束（不再空等 6s 超时）。
    this._mountGen = (this._mountGen || 0) + 1;
    this._mounted = false;
    this._settleMountWaiters(false);
    if (this._msgTimer) { try { clearTimeout(this._msgTimer); } catch (_) { /* 忽略 */ } this._msgTimer = null; }
    // 【P0】退出前无条件落盘一次；Promise 返回给宿主，等它写完再销毁 iframe。
    // 原先只在 _saveTimer 存在时才写，若用户恰好在打字动画途中关闭/切走视图，
    // 这张便签可能从未排过保存 → 静默丢失。此处统一兜底（打字卡已先回填模型）。
    this._clearSaveTimers();
    this._unbindFlushGuards();   // 解绑落盘兜底监听（避免重复绑定/泄漏）
    this._unbindFileDropGuards();   // 解绑拖入图片监听（画布委托 + 整页兜底）
    this._unbindBoardClipboard();   // 解绑剪贴板监听（对称摘除，避免重挂载后多重触发）
    this._unbindEyedropper();       // 解绑吸管监听（对称摘除，退出残留态）
    // 必须在下面的 DOM 清理之前发起：_saveNow 依赖 _collectNotes（读画布与状态）
    const flushing = Promise.resolve(this._saveNow()).catch(() => { /* 失败已有用户可见提示 */ });
    TypewriterStore.invalidateWritingIndex();   // 卸载后 settings 可能被外部改写，丢弃索引缓存
    if (this._el && this._el.parentNode) this._el.parentNode.removeChild(this._el);
    this._hideLevelMenu();                  // 先摘掉文档级监听，再移除浮层 DOM
    this._hideSnapGuides();                 // 对齐物体参考线：卸载不残留
    if (this._levelMenu) { this._levelMenu.remove(); this._levelMenu = null; }
    MindmapFeature.teardown();   // 导图层的 DOM 引用一并清掉，下次 mount 重建
    if (this._audioCtx) { try { this._audioCtx.close(); } catch (_) { /* 忽略 */ } this._audioCtx = null; }
    // 连线层的真实句柄（ResizeObserver / rAF / hover timer / 元素引用）全在 LinkLayer 内部，
    // 必须调它自己的 destroy()。原先这里断的是 feature 的 _linkRo / _linkRaf / _hoverTimer
    // 三个**死字段**（_resetState 声明后从未赋值）→ 清理打在空气上，RO 实际从未断开，
    // 表现为卸载后仍持有全部历史卡片的强引用。destroy() 全仓此前零调用。
    if (this._linkLayer && typeof this._linkLayer.destroy === 'function') this._linkLayer.destroy();
    if (this._fitRo) { this._fitRo.disconnect(); this._fitRo = null; }
    if (this._ro) { this._ro.disconnect(); this._ro = null; }
    if (this._themeMo) { this._themeMo.disconnect(); this._themeMo = null; }
    // 历史只属于本次会话的文档：卸载即弃，避免重挂载后把旧状态的快照带回来
    if (this._undoStack) { this._undoStack.reset(); this._undoStack = null; }
    if (this._geo && this._geo.flushRaf) cancelAnimationFrame(this._geo.flushRaf);
    // 调试出口：控制台可直接 __twPerf.on() → 操作一会儿 → __twPerf.report() 实测
    if (typeof window !== 'undefined') {
      window.__twPerf = {
        on: () => this._setPerf(true),
        off: () => this._setPerf(false),
        report: () => this._perfReport(),
        reset: () => this._perfReset(),
      };
    }
    if (this._cullRo) { this._cullRo.disconnect(); this._cullRo = null; }
    if (this._selKeyHandler) { document.removeEventListener('keydown', this._selKeyHandler); this._selKeyHandler = null; }
    if (typeof SelectionScale.cancelActive === 'function') SelectionScale.cancelActive();
    if (this._selBoxEl) { this._selBoxEl.remove(); this._selBoxEl = null; }
    this._cancelSelBarTick();
    this._selBarGestureOff();   // 选中 ≥2 时挂的 pointer 监听，卸载时对称摘除
    if (this._el && this._el.classList) this._el.classList.remove('tw-gallery-open');
    if (this._docGroupSearchTimer) { clearTimeout(this._docGroupSearchTimer); this._docGroupSearchTimer = 0; }
    if (this._galleryScrubber) { this._galleryScrubber.destroy(); this._galleryScrubber = null; }
    if (this._docGalleryEl) {
      this._docGalleryEl.remove();
      this._docGalleryEl = null;
    }
    if (this._docGalleryScrollTimer) { try { clearTimeout(this._docGalleryScrollTimer); } catch (_) { /* 忽略 */ } this._docGalleryScrollTimer = 0; }
    if (this._cardSearchTimer) { clearTimeout(this._cardSearchTimer); this._cardSearchTimer = 0; }
    // 【机制】跨重挂载浮层统一清理改走浮层注册表：卡片搜索 / PNG 菜单 / 表格选择器在各自
    // 创建处 register 销毁函数（摘 document 捕获监听 + 置空字段），unmount 统一遍历执行。
    // 新增浮层只要在创建处 register 一次，就不会再出现「忘写 unmount 清理」的漏网（P1-3 教训）。
    if (typeof this._disposeOverlays === 'function') this._disposeOverlays();
    else {
      // 兜底（极旧测试桩缺注册表方法时维持原手动清理）
      if (this._cardSearchDocOff) { document.removeEventListener('pointerdown', this._cardSearchDocOff, true); this._cardSearchDocOff = null; }
      this._cardSearchEl = null;
      if (this._pngMenuDocHandler) {
        document.removeEventListener('pointerdown', this._pngMenuDocHandler, true);
        document.removeEventListener('keydown', this._pngMenuDocHandler, true);
        this._pngMenuDocHandler = null;
      }
      this._pngMenu = null;
      if (this._tablePickerDocOff) {
        const fpDoc = (this._el && this._el.ownerDocument) || document;
        fpDoc.removeEventListener('pointerdown', this._tablePickerDocOff, true);
        this._tablePickerDocOff = null;
      }
      this._tablePicker = null;
    }
    // 【P2】rotate 缩放复位吞双击的层根单例监听：makeResizable 每卡幂等挂载（只挂一次），
    // unmount 对称摘除，避免下次 mount 重复叠加。
    if (this._rotDblclickOff) { this._rotDblclickOff(); this._rotResetAt = 0; }
    // 画廊会话级状态一并清：缓存与代际令牌跨 mount 保留会让旧会话文档污染新会话首帧
    if (this._docSavedOff) { this._docSavedOff(); this._docSavedOff = null; }
    this._galleryDocCache = null;
    this._galleryDocGen = null;
    this._galleryDocDirty = null;
    this._galleryOpenGen = 0;
    this._galleryRenderGen = 0;
    this._galleryRenderInflight = false;
    this._galleryRenderPending = false;
    this._galleryRefreshJob = null;
    this._galleryLayoutSig = null;
    (this._canvasLayersHidden || []).forEach((layer) => { layer.hidden = false; });
    this._canvasLayersHidden = [];
    this._closeSelAlignMenu();
    if (this._selAlignDocOff) { this._selAlignDocOff(); this._selAlignDocOff = null; }
    if (this._selAlignKeyOff) { this._selAlignKeyOff(); this._selAlignKeyOff = null; }
    // C2/C3 共享接线同样挂在 document 上，必须对称摘除：否则每开/关一次视图就多挂一份
    // （CanvasKeys 会因 stopImmediatePropagation 抢在新处理器之前，空格 keydown 亦会叠加）。
    if (this._canvasKeysDetach) { this._canvasKeysDetach(); this._canvasKeysDetach = null; }
    if (this._wheelDetach) { this._wheelDetach(); this._wheelDetach = null; }
    if (this._gestureDetach) { this._gestureDetach(); this._gestureDetach = null; }
    if (this._hand && typeof this._hand.destroy === 'function') { this._hand.destroy(); this._hand = null; }
    // 【B 修复】_bindLevelKeys 在 mount 时挂的文档级 keydown 监听，此前 unmount 漏摘 →
    // 每开/关一次视图就多挂一个活监听器（单例 this 相同），Cmd/Ctrl+1..6 被 N 重触发。此处对称移除。
    if (this._levelKeyHandler) { document.removeEventListener('keydown', this._levelKeyHandler); this._levelKeyHandler = null; }
    if (this._marquee) { this._marquee.remove(); this._marquee = null; }
    // 卸载前先兑现等待者（以 false）：否则「等挂载」的导入请求会挂到超时才醒
    this._settleMountWaiters(false);
    // —— 纯字段归零统一走 _resetState()，不再逐字段散列（见 _resetState 注释）——
    this._resetState();
    return flushing;
  },

  _ensureDom(stageEl) {
    if (this._el) return;
    const wrap = document.createElement('div');
    wrap.className = 'scroll-typewriter-feature';
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', '复古寻呼机打字');

    wrap.innerHTML = buildTypewriterDomHtml();
    // 顶光/底光层挂在功能根上：不随画布 transform 移动，pointer-events:none 不拦交互。
    const lightTop = document.createElement('div');
    lightTop.className = 'tw-light tw-light-top';
    lightTop.setAttribute('aria-hidden', 'true');
    const lightBottom = document.createElement('div');
    lightBottom.className = 'tw-light tw-light-bottom';
    lightBottom.setAttribute('aria-hidden', 'true');
    const lightBackdrop = document.createElement('div');
    lightBackdrop.className = 'tw-light tw-light-backdrop';
    lightBackdrop.setAttribute('aria-hidden', 'true');
    this._lightBackdrop = lightBackdrop;   // 光纹类必须落在这一层（CSS 伪元素挂在此层）
    const lightRainNear = document.createElement('div');
    lightRainNear.className = 'tw-light-rain-near';
    lightRainNear.setAttribute('aria-hidden', 'true');
    lightBackdrop.appendChild(lightRainNear);
    this._lightRainNear = lightRainNear;
    const lightSnowNear = document.createElement('div');
    lightSnowNear.className = 'tw-light-snow-near';
    lightSnowNear.setAttribute('aria-hidden', 'true');
    lightBackdrop.appendChild(lightSnowNear);
    this._lightSnowNear = lightSnowNear;
    const lightPaperDim = document.createElement('div');
    lightPaperDim.className = 'tw-light-paper-dim';
    lightPaperDim.setAttribute('aria-hidden', 'true');
    lightBackdrop.appendChild(lightPaperDim);
    this._lightPaperDim = lightPaperDim;
    wrap.insertBefore(lightBackdrop, wrap.firstChild);
    wrap.insertBefore(lightBottom, wrap.firstChild);
    wrap.insertBefore(lightTop, wrap.firstChild);

    stageEl.appendChild(wrap);
    this._el = wrap;
    this._canvas = wrap.querySelector('.tw-canvas');
    // 吸管的点选监听必须挂在 canvas 上（与卡片同一 shadowRoot，避免 document 侧 retarget 丢命中），
    // 因此要在 _canvas 赋值之后绑定 —— 放在 mount 早期会拿到 null 而退回 document，形同虚设。
    this._bindEyedropper();
    // 纸上光：只监听编辑焦点/输入与视口变化，不逐字重排 DOM。
    this._paperGlowDetach = this._bindPaperGlow();
    // 连线层（与思维子弹共用 LinkLayer：便签卡片之间的关联连线）
    this._linkLayer = new LinkLayer({
      container: this._canvas,
      nodeSelector: '.tw-card',
      getLinks: () => this._links,
      setLinks: (a) => { this._links = a; },
      addLink: (f, t) => this._addLink(f, t),
      removeLink: (f, t) => this._removeLink(f, t),
      removeLinksOf: (id) => this._removeLinksOfData(id),
      // 【P8 视口剔除】连线端点几何源：挂载卡读活 DOM、离屏卡读几何缓存，使剔除卸载 DOM 后连线不断
      getGeom: (id) => this._getGeom(id),
      // 入场动画（tw-feed 的 translateY）中的卡 rect 是中间态，连线端点会画到半空；
      // 动画期间跳过相关连线，等 animationend 重绘时才在终态位置画出第一笔。
      isDrawable: (id) => {
        const card = this._mountedCards && this._mountedCards.get(id);
        return !(card && card.classList && card.classList.contains('tw-feed'));
      },
      onChange: () => this._scheduleSave(),
      anchorClass: 'tw-card-link',
      decorateAnchor: (a) => this._applyKnobSize(a),
    });
    this._input = wrap.querySelector('.tw-input');
    this._case = wrap.querySelector('.tw-case');
    // 「点空白取消选中 / 取消钉住」不在这里挂 .tw-canvas —— canvas 只是一小块 flex:1、
    // overflow:visible，机身区等大片空白的命中目标是 wrap，挂在 canvas 上收不到事件。
    // 已统一挪到 CardInteractions.makeCanvasDraggable 的 root 级 onDown（详见其注释）；
    // 「点空白退出编辑」则由下方 makeCanvasDraggable 的 root 捕获阶段监听负责。
    // 导图层与便签画布互斥显示：同挂在 wrap 下、同为 flex:1，机身仍是底部那一项
    MindmapFeature.mount({ state: this._state, ctrl: this }, wrap);
    // 档位作用域 class 必须在首帧就位：后续把便签/写作各自的样式迁进
    // tw-mode-notes / tw-mode-write 作用域后，首屏才不会丢样式（切档时由 setMode 负责）。
    this._refreshModeScope();
    this._observeScale();
    // 全屏态重载 webapp 时补用宿主已发的机身锁定态
    if (typeof ScrollManager !== 'undefined' && ScrollManager._zenFrameLock) this._setZenFrameLock(true);
    this._bindResizeHandles();
    this._bindFloatDrag();
    this._loadFreeFormSize();
    this._loadFloatMode();
    this._loadDocGroupView();
    this._loadDocGroupState();
    // 视口剔除（P8）：画布尺寸变化即重算挂载（离屏卡卸载、进屏卡重建）
    if (typeof ResizeObserver !== 'undefined' && this._canvas) {
      this._cullRo = new ResizeObserver(() => {
        // 手动塑形时 .tw-beeper 高度变化会挤压 .tw-canvas；拖拽途中不做剔除，
        // 避免便签（及其依附贴纸）被临时卸载/重建；松手后统一补一次剔除收敛。
        if (this._case && this._case.classList.contains('tw-resizing')) return;
        this._scheduleCull();
      });
      this._cullRo.observe(this._canvas);
    }
    this._mountZoomUI();
    // 首次挂载把面板语义对齐（默认便签模式）。必须放在 _mountZoomUI 之后：
    // applyModeChrome 按档位隐藏缩放条里的写作专属按钮（.tw-zoom-tint /
    // .tw-zoom-link-toggle / .tw-zoom-order / .tw-zoom-goalplan / .tw-zoom-market），
    // 而缩放条是 _mountZoomUI 才创建的；若先调 chrome，querySelector 全落空 → 隐藏不生效。
    // 重启且在便签档时 restore 不会调 _setMode（也就不会补刷 chrome），
    // 写作档工具条按钮就会一直露在便签工具条上，直到手动切一次档才被纠正。
    this._applyModeChrome();
    // 层级配色开关：异步读回用户上次的选择（默认关，失败静默）。
    // 放在 _mountZoomUI 之后：读回后会调 _zoomUI.sync() 点亮按钮高亮。
    this._loadLevelTint();
    // 数字徽章开关：异步读回用户上次的选择（默认显示）；放在 _mountZoomUI 之后以便点亮按钮。
    this._loadOrderBadges();
    this._loadBgMode();           // 画布底纹：三档共用，读回上次选择并点亮缩放条按钮
    this._loadSnapGrid();         // 磁吸网格：便签档专属，读回上次选择并点亮缩放条按钮
    this._loadSnapObjects();      // 对齐物体：读回上次选择并点亮缩放条按钮（默认关）
    this._loadLight();            // 光效：三档共用，读回上次参数并点亮缩放条按钮
    this._initMaterialMarket();   // 素材市场：挂抽屉 + 画布 drop 落卡 + 绑定缩放条市场按钮
  },

  /** 素材市场：挂载 UI（右侧抽屉 + 画布 drop 落卡），绑定缩放条市场按钮 */
  _initMaterialMarket() { MaterialMarket.init(this, this._el); },

  /** 贴纸（便签档专属装饰）的档位所有权：委托给 MaterialMarket。
   *  ModeController 按本文件约定只认 ctrl._xxx 委托壳 —— 不直接探测全局 MaterialMarket：
   *  在模块作用域里那个 typeof 探测取不到值，旧写法会让「切回便签档重建贴纸」静默失效。 */
  _detachStickers() { return MaterialMarket.detachStickers(); },
  /** 【性能·B】离开便签档时的「停放」：自由贴纸保留在装饰层（仅隐藏），依附贴纸随卡片清除 */
  _parkStickers() { return MaterialMarket.parkStickers(); },
  _reloadStickers() { return MaterialMarket.reloadStickers(); },
  /** 装饰层（贴纸）跟随档位显隐：贴纸属于便签档，其余档位整层隐藏 */
  _syncDecoLayer() { MaterialMarket.syncDecoLayer(this._mode); },

  /** 机身键分派（P2 · A 类）：三档语义不同，但「按哪个方法」由策略表点名，
   *  不在事件回调里散落 if (_mode === 'x')。action 名必须能在本对象上解析 ——
   *  由 modeBoundary 单测 B4 守住（防拼写 / 漏实现）。 */
  _runModeAction(key) {
    const b = ModePolicy.of(this._mode).buttons[key];
    if (!b || !b.action) return;   // 守卫：该档位无此机身键（如非思维子弹模式的 hand）→ 直接 no-op，避免读 undefined.action 崩
    const a = b.action;
    if (a && typeof this[a] === 'function') this[a]();
  },

  /** 便签档 · 第一个键：循环纸样（含市场纸纹）并更新屏幕 PAPER 标签。
   *  只影响「之后打印」的卡片，已生成的卡片保持其打印时的样式（各自 data-paper 固定）。 */
  _cyclePaper() {
    this._paperIdx = (this._paperIdx + 1) % PAPERS.length;
    const p = PAPERS[this._paperIdx];
    this._el.querySelector('#twPaperLabel').textContent = PAPER_LABELS[p];
    this._showScreenMsg('PAPER: ' + PAPER_FEEDBACK[p], 1000);
  },

  /** 便签档 · 第二个键：循环字体（含市场字体）并更新屏幕 FONT 标签 */
  _cycleFont() {
    const fonts = FONTS.concat(MARKET_FONTS);
    this._fontIdx = (this._fontIdx + 1) % fonts.length;
    const f = fonts[this._fontIdx];
    this._el.querySelector('#twFontLabel').textContent = FONT_LABELS[f] || f;
    this._showScreenMsg('FONT: ' + (FONT_FEEDBACK[f] || f), 1000);
  },

  /** 导图档 · 第一个键：切换子弹样式 */
  _cycleBulletStyle() { MindmapFeature.cycleStyle(); },

  /** 导图档 · 第三个键：一键切换连线形态（曲线 ⇄ 直线） */
  _cycleLinkRoute() { MindmapFeature.cycleLinkRoute(); },

  /** 缩放控件（便签模式）：− / 百分比(重置) / + / 适应内容。
   *  挂 wrap（层根）而非 canvas —— 后者带 transform，控件会跟着一起缩放/平移。 */
  _mountZoomUI() {
    const ctrl = this;
    if (!this._el || typeof CanvasZoomUI === 'undefined') return;
    this._zoomUI = CanvasZoomUI.mount(this._el, {
      getCanvas: () => ctrl._canvas,
      getView: () => ctrl._canvasOffset,
      setView: (v) => CanvasViewport.set({ state: ctrl._state, ctrl }, v.x, v.y, v.scale),
      // 以「可见视口中心」为焦点缩放（点按钮没有光标位置，中心缩放最符合预期）。
      // 焦点取窗口几何中心（CanvasViewport.viewportCenter 传层根），不能用
      // canvas.getBoundingClientRect() 的中心——后者随平移 tx/ty 漂移，会让内容「放大即跑位」。
      zoomAtCenter: (f) => {
        const p = CanvasViewport.viewportCenter(ctrl._canvas, ctrl._canvasOffset, ctrl._el);
        if (!p) return;
        CanvasViewport.zoomAt({ state: ctrl._state, ctrl }, p.x, p.y, f);
      },
      reset: () => {
        const p = CanvasViewport.viewportCenter(ctrl._canvas, ctrl._canvasOffset, ctrl._el);
        if (!p) return;
        // 保持视口中心的内容不动，仅把缩放比归位 100%
        CanvasViewport.zoomAt({ state: ctrl._state, ctrl }, p.x, p.y, 1 / CanvasViewport.getScale(ctrl));
      },
      fit: () => ctrl._fitNotesToView(),
      // 素材市场入口：点击缩放条市场按钮即开/关右侧抽屉（由 CanvasZoomUI 统一分发，避免多 bar 选择器歧义）
      onMarket: () => MaterialMarket.toggle(),
      // 文件组入口（三档共用）：点击开/关右侧文件组抽屉；与素材市场抽屉互斥（打开其一自动收起另一个）
      onDocGroups: () => ctrl._toggleDocDrawer(),
      isDocGroupsActive: () => !!(typeof ctrl._isDocGroupsOpen === 'function' ? ctrl._isDocGroupsOpen() : (ctrl._docPanel && ctrl._docPanel.classList.contains('is-open'))),
      // 抓手（对齐 Excalidraw 手工具）：便签/写作档也装了 space-hand，这里给缩放条一个 hand 键；
      // 开启后单指拖空白/拖卡片都=平移（CanvasGestures 的 panIntent），关闭恢复框选/拖卡。
      onHand: () => ctrl._toggleHand(),
      isHandActive: () => !!(ctrl._hand && ctrl._hand.state && ctrl._hand.state.handTool),
      // 层级配色开关（写作档专属）：按卡片级别铺不同底色。
      // 与抓手键同一套 adapter 协议 —— onTint 存在才生成按钮，isTintActive 供 sync 高亮。
      onTint: () => ctrl._toggleLevelTint(),
      isTintActive: () => !!ctrl._levelTint,
      // 文章连线（写作档专属，applyModeChrome 按档位显隐）：一个 toggle 键管成链 ⇄ 清空。
      // isLinked 供 sync 切换图标语义（有连线显示断链、无连线显示链条）。
      onLinkToggle: () => ctrl._linkToggle(),
      isLinked: () => ctrl._isFullyChained(),
      // 数字徽章（写作档专属）：一键显示 / 隐藏卡片右下角的顺序编号。
      // 与 onTint / onLinkToggle 同一套协议，applyModeChrome 按档位显隐按钮。
      onToggleOrderBadges: () => ctrl._toggleOrderBadges(),
      isOrderBadgesVisible: () => ctrl._orderBadges !== false,
      // 画布底纹（三档共用）：无→点阵→网格循环；getBgMode 供按钮显当前态。
      onBg: () => ctrl._toggleBgMode(),
      getBgMode: () => ctrl._bgMode,
      // 磁吸网格（便签档专属）：独立开关，默认关；isSnapGridActive 供 sync 高亮
      onSnapGrid: () => ctrl._toggleSnapGrid(),
      isSnapGridActive: () => !!ctrl._snapGrid,
      onSnapObjects: () => ctrl._toggleSnapObjects(),
      isSnapObjectsActive: () => !!ctrl._snapObjects,
      // 机身浮动模式（默认关）：显式开启后机身视口层可拖动移位；关闭自动归位
      onFloat: () => ctrl._toggleFloatMode(),
      isFloatActive: () => !!ctrl._floatMode,
      // 光效（三档共用）：打开顶光/底光参数浮层；isLightOn 供按钮高亮
      onLight: () => ctrl._toggleLightPanel(),
      isLightOn: () => ctrl._isLightOn(),
      // 卡片模糊跳转（便签 / 写作共用 ctrl._notes）：打开画布内搜索浮层
      onSearch: () => ctrl._openCardSearch(),
      // 目标规划卡（便签档专属）：直接生成一张规划卡，免打 /目标规划 口令
      onGoalPlan: () => ctrl._spawnGoalPlanCard(),
    });

    const lightLampDim = document.createElement('div');
    lightLampDim.className = 'tw-light-lamp-dim';
    lightLampDim.setAttribute('aria-hidden', 'true');
    lightLampDim.innerHTML =
      '<svg class="tw-lamp-dim-svg" viewBox="0 0 100 100" preserveAspectRatio="none">' +
      '<path class="tw-lamp-dim-path" fill-rule="evenodd"></path></svg>';
    this._el.appendChild(lightLampDim);
    this._lightLampDim = lightLampDim;
    const lightLampCone = document.createElement('div');
    lightLampCone.className = 'tw-light-lamp-cone';
    lightLampCone.setAttribute('aria-hidden', 'true');
    lightLampCone.innerHTML =
      '<span class="tw-lamp-cone-shape">' +
        '<svg class="tw-lamp-cone-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">' +
          '<defs><linearGradient id="twLampBeam" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" class="tw-lamp-beam-stop-a"></stop>' +
            '<stop offset="48%" class="tw-lamp-beam-stop-b"></stop>' +
            '<stop offset="100%" class="tw-lamp-beam-stop-c"></stop>' +
          '</linearGradient></defs>' +
          '<path class="tw-lamp-cone-path" fill="url(#twLampBeam)"></path>' +
        '</svg>' +
      '</span>';
    this._el.appendChild(lightLampCone);
    this._lightLampCone = lightLampCone;
    const lightLamp = document.createElement('div');
    lightLamp.className = 'tw-light-lamp';
    lightLamp.setAttribute('role', 'group');
    lightLamp.setAttribute('aria-label', '独照一隅');
    lightLamp.innerHTML =
      '<span class="tw-lamp-cap tw-lamp-cap-l" title="滚动调节光线亮度"></span>' +
      '<span class="tw-lamp-shade"></span>' +
      '<span class="tw-lamp-tube"></span>' +
      '<span class="tw-lamp-cap tw-lamp-cap-r" title="滚动调节光锥角度"></span>';
    this._el.appendChild(lightLamp);
    this._lightLamp = lightLamp;
    this._onLampResize = () => {
      if (this._light && this._light.mode === 'lamp') {
        this._applyLight();
        this._syncLampDim();
        this._syncLampCone();
      }
    };
    window.addEventListener('resize', this._onLampResize);
    lightLamp.querySelectorAll('.tw-lamp-cap').forEach((cap) => {
      const kind = cap.classList.contains('tw-lamp-cap-r') ? 'beam' : 'intensity';
      cap.addEventListener('wheel', (e) => {
        e.preventDefault();
        e.stopPropagation();
        ctrl._nudgeLampCap(kind, e.deltaY > 0 ? 1 : -1);
      }, { passive: false });
    });

    // 顶部工具栏与右上角组切换控件同排留位已随「角控件改抽屉」整体撤除 —— 顶部只剩工具栏一个浮层，
    // 不再需要预留位计算/ResizeObserver 这一层。
  },

  /** 文件组入口（三档共用）：默认展开画布级画廊；再点收起。画廊头部可切「列表」视图（右侧抽屉）。 */
  _toggleDocDrawer() {
    if (this._getDocKind() == null) return;
    if (this._docGalleryEl && this._docGalleryEl.classList.contains('is-open')) {
      this._hideDocGallery();
      return;
    }
    if (this._docPanel && this._docPanel.classList.contains('is-open')) {
      this._hideDocPanel();
      return;
    }
    if (this._docGalleryView === 'list') this._showDocPanel();
    else this._showDocGallery();
  },

  /** 画廊容器：与 _canvas / .tw-mm 同级、占满画布区域（flex:1），机身仍在下方 */
  _ensureDocGallery() {
    if (this._docGalleryEl || !this._el) return this._docGalleryEl;
    const el = document.createElement('div');
    el.className = 'tw-doc-gallery';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', '文件组画廊');
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    const canvasLayer = this._el.querySelector('.tw-mm') || this._canvas;
    if (canvasLayer && canvasLayer.parentNode === this._el) this._el.insertBefore(el, canvasLayer);
    else this._el.appendChild(el);
    this._docGalleryEl = el;
    return el;
  },

  /** 打开画布画廊：暂隐当前画布层（不销毁 DOM）、与素材市场抽屉互斥、同步工具栏按钮。
   *  主动打开（区别于切档期的重复渲染）强制失效布局签名：打开必整屏重建一次，
   *  保证首屏即最新（关闭期间画布可能编辑过）；重建用的是缓存缩略图，无淡入不闪。 */
  async _showDocGallery() {
    if (this._getDocKind() == null) return;
    this._galleryLayoutSig = null;
    this._galleryOpenGen = (this._galleryOpenGen || 0) + 1;   // 新一次打开：所有组允许读盘校验一次
    this._docGalleryView = 'gallery';
    this._persistDocGroupView('gallery');
    if (this._materialMarket && typeof this._materialMarket.close === 'function') this._materialMarket.close();
    if (this._docPanel) this._docPanel.classList.remove('is-open');
    const el = this._ensureDocGallery();
    // 只暂隐当前画布层（不销毁 DOM），**机身(.tw-beeper)保持可见**：画廊绝对定位铺满整个层根，
    // 机身(z-index:30)浮在画廊上方 —— 打字机是出纸/打字的载体，不该被整块摘出去；
    // 机身照常可见可点（点机壳收敛成太极印不影响画廊），旋钮也照常切档。
    this._canvasLayersHidden = [];
    [this._canvas].forEach((layer) => {
      if (layer && !layer.hidden) { layer.hidden = true; this._canvasLayersHidden.push(layer); }
    });
    el.classList.add('is-open');
    this._syncGalleryModeClasses();
    this._syncGalleryBeeperReserve(el);
    if (this._input && typeof this._input.blur === 'function') { try { this._input.blur(); } catch (_) { /* 忽略 */ } }
    this._syncDocGroupButton(true);
    await this._renderDocGallery();
  },

  /** 画廊打开期的状态类与遮挡：
   *  - 导图层 .tw-mm-gallery-open：导图内容不显示但内部缩放工具栏保留；
   *  - 画布层强制 hidden（切档时 setMode 会按新档重设 canvas.hidden，画廊开着时不能被揭开，
   *    否则透明画廊底下会透出画布内容 —— 这是切档露画布的根因）。
   *  机身不动：机壳照常可点（点机壳收敛成太极印不影响画廊），旋钮照常切档。 */
  _syncGalleryModeClasses() {
    const open = !!(this._docGalleryEl && this._docGalleryEl.classList.contains('is-open'));
    if (this._el && this._el.classList) this._el.classList.toggle('tw-gallery-open', open);
    const mmLayer = this._el && this._el.querySelector('.tw-mm');
    if (mmLayer) mmLayer.classList.toggle('tw-mm-gallery-open', open);
    if (open && this._canvas) {
      if (!this._canvas.hidden) this._canvas.hidden = true;
      if (Array.isArray(this._canvasLayersHidden) && this._canvasLayersHidden.indexOf(this._canvas) < 0) {
        this._canvasLayersHidden.push(this._canvas);
      }
    }
  },

  /** 画廊铺满时把机身高度写进 --tw-gallery-beeper-h：正文底部按它留白，最后一行不被机身盖住 */
  _syncGalleryBeeperReserve(el) {
    const target = el || this._docGalleryEl;
    const beeper = this._el && this._el.querySelector('.tw-beeper');
    if (!target || !beeper) return;
    const h = beeper.hidden ? 0 : Math.round(beeper.getBoundingClientRect().height || 0);
    target.style.setProperty('--tw-gallery-beeper-h', h > 0 ? (h + 8) + 'px' : '0px');
  },

  /** 关闭画布画廊：对称恢复画布层并补一次剔除与连线重绘 */
  _hideDocGallery() {
    const body = this._docGalleryEl && this._docGalleryEl.querySelector('.tw-doc-gallery-body');
    const kind = this._getDocKind();
    if (body && kind && body.scrollTop) {
      this._docGalleryScroll = Object.assign({}, this._docGalleryScroll || {}, { [kind]: Math.round(body.scrollTop) });
      this._persistDocGalleryScroll();
    }
    // 与横向素材货架一致：关闭时清空待提交的搜索防抖，若无查询词则收起 ⌕ 展开的搜索条，
    // 避免下次打开挂着一个空搜索框（有查询词时保留，重开由 SearchBar.bind 恢复展开态）
    this._collapseDocGallerySearch(false);
    if (this._docGalleryEl) this._docGalleryEl.classList.remove('is-open');
    // 按当前档位恢复：画廊开着时可能拨档（notes→mindmap），切档后画布本就该保持隐藏，
    // 不能盲设 hidden=false，否则导图档下会露出便签画布。
    (this._canvasLayersHidden || []).forEach((layer) => {
      if (layer === this._canvas) layer.hidden = (this._mode === 'mindmap');
      else layer.hidden = false;
    });
    this._canvasLayersHidden = [];
    this._syncGalleryModeClasses();
    if (typeof this._scheduleCull === 'function') this._scheduleCull();
    if (this._linkLayer && typeof this._linkLayer.render === 'function') this._linkLayer.render();
    this._syncDocGroupButton(false);
  },

  /** 收起画廊 ⌕ 搜索条并撤销待提交的搜索防抖（关闭 / 切档共用）。
   *  force=false：保留查询词，重开由 SearchBar.bind 恢复展开态；
   *  force=true：切档清空查询词后强制收起，避免旧输入框的 120ms 防抖回调在新档复活查询。 */
  _collapseDocGallerySearch(force = false) {
    if (this._docGroupSearchTimer) {
      clearTimeout(this._docGroupSearchTimer);
      this._docGroupSearchTimer = 0;
    }
    const el = this._docGalleryEl;
    if (!el || (!force && this._docGroupQuery)) return;
    const bar = el.querySelector('.bm-market-searchbar');
    const btn = el.querySelector('.bm-market-search-toggle');
    if (bar) bar.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
    el.classList.remove('is-search-bar-open');
  },

  /** 渲染单飞入口：进行中再触发（setMode 会调两次 _applyModeChrome、连拨旋钮也会叠加）
   *  只置 dirty，收尾合并补跑一轮 —— 避免两轮并发同时读盘、DOM 互相覆盖（后发先至竞态）。 */
  async _renderDocGallery() {
    if (this._galleryRenderInflight) { this._galleryRenderPending = true; return; }
    this._galleryRenderInflight = true;
    try {
      await this._renderDocGalleryInner();
    } finally {
      this._galleryRenderInflight = false;
      if (this._galleryRenderPending) {
        this._galleryRenderPending = false;
        this._renderDocGallery().catch(() => {});
      }
    }
  },

  /** 两阶段渲染（切档「跟不上」的根因修复）：
   *  原实现是「读完全部组文档（N 次桥接读）才一次性建 DOM」——组越多首帧越慢，
   *  切档期间画廊一直挂着旧档内容、读完整批突然替换。
   *  现在：① 一次索引读 → 组名/相对时间/三色点/当前组高亮立即就位（骨架首帧）；
   *  ② 缓存命中的组直接画缩略图；③ 后台 4 路读盘逐卡就地补图（stale-while-revalidate）。 */
  async _renderDocGalleryInner() {
    const el = this._ensureDocGallery();
    const kind = this._getDocKind();
    if (!el || !kind) { if (el) this._hideDocGallery(); return; }
    const gen = ++this._galleryRenderGen;
    const cache = this._galleryEnsureDocCache();
    // ① 一次索引读同时取组列表 + 当前组（此前 listXxxGroups 与 getCurrentXxxGroup 各自
    //    ensure 一次索引，同一索引在同一次渲染里被读两遍）
    const info = await this._galleryIndexInfo(kind);
    if (!this._docGalleryEl || !this._docGalleryEl.classList.contains('is-open')) return;
    if (gen !== this._galleryRenderGen) return;
    const allGroups = this._sortDocGroups(kind, info.groups || []);
    this._docGroupAllGroups = allGroups;   // 供输入期 0ms 即时计数（onDraft）
    const groups = (typeof DocGallery !== 'undefined' && DocGallery.filterGroups)
      ? DocGallery.filterGroups(allGroups, this._docGroupQuery) : allGroups;
    const store = cache[kind] || (cache[kind] = new Map());
    // 顺手清掉**已删除**组的缓存条目（防会话内小泄漏）；这里必须用全量 allGroups 而非
    // 已过滤 groups —— 否则每收窄一次搜索就把未命中组的缩略图缓存误删，放宽查询时整批
    // 退回占位并重读，既击穿 SWR 缓存又触发淡入闪烁。索引读失败（_failed）时不清——
    // 缓存是最后一道可恢复的真值层，此时清空会把全部缩略图打回占位。
    if (!(info && info._failed)) {
      const alive = new Set(allGroups.map((g) => g.id));
      const genMap = this._galleryDocGen && this._galleryDocGen[kind];
      const dirty = this._galleryDocDirty && this._galleryDocDirty[kind];
      for (const key of Array.from(store.keys())) {
        if (alive.has(key)) continue;
        store.delete(key);
        if (genMap) genMap.delete(key);
        if (dirty) dirty.delete(key);
      }
    }
    // 【防闪烁·就地复用】同一组列表/配色/顺序的重复渲染（setMode 会调两次 _applyModeChrome、
    // 连拨旋钮也会叠加、关后重开同档）不整屏重建 —— replaceChildren 把已淡入完成的卡片节点
    // 全部换掉，再叠加补图淡入，就是「切档后画廊卡片闪烁」的根因之一。签名相同 = 视觉
    // 必然相同：DOM 一字不动，只保留后台读盘校验（内容真变了由 _galleryApplyThumb 局部替换）。
    const layoutSig = JSON.stringify([
      kind, info.curId, info.headText, info.fallback,
      (groups || []).map((g) => [g.id, g.title, g.updatedAt]),
      (this._docGroupColors || {})[kind] || {},
      this._hasDocGroupOrder(kind), (this._docGroupOrder && this._docGroupOrder[kind]) || [],
    ]);
    if (this._galleryLayoutSig === layoutSig && el.querySelector('.tw-doc-gallery-body')) {
      this._syncDocGroupButton(true);
      this._syncDocGroupResultCount(groups.length);
      // 不 await：首帧已就位（上一轮 DOM），读盘只影响缩略图按签名差异局部变真
      this._galleryRefreshJob = this._galleryRefreshDocs(gen, kind, groups, info.curId);
      return;
    }
    this._galleryLayoutSig = layoutSig;
    // ② 首帧：缓存命中直接画缩略图（可能略旧，由 ③ 校验刷新）；未命中的组画档位底占位。
    //    占位由 thumbSvg 的空文档分支天然给出（只有底色 rect），无需额外骨架 DOM。
    const docs = new Map();
    for (const g of groups) {
      if (store.has(g.id)) docs.set(g.id, store.get(g.id));
    }
    const prevBody = el.querySelector('.tw-doc-gallery-body');
    const prevTop = prevBody ? prevBody.scrollTop : 0;
    const built = DocGallery.buildGallery({
      groups: groups || [], curId: info.curId, kind, headText: info.headText, fallback: info.fallback,
      view: 'gallery', docs, query: this._docGroupQuery,
      colors: (this._docGroupColors || {})[kind] || {},
      hasCustomOrder: this._hasDocGroupOrder(kind),
      // 画廊点卡片 = 进入该组画布：先收起画廊露出画布，再切组/新建；
      // 切组实现本身刻意不关面板（供右侧列表连续切换），故「回画布」由画廊入口负责。
      onSwitchGroup: async (k, id) => {
        this._hideDocGallery();
        await this._switchDocGroup(k, id);
      },
      onCreate: async (k) => {
        this._hideDocGallery();
        await this._createDocGroup(k);
      },
      onRename: (k, id, nameEl) => this._beginRenameDoc(k, id, nameEl),
      onDelete: (k, id, title) => this._deleteDocGroup(k, id, title),
      onReorder: (k, ids) => this._reorderDocGroups(k, ids),
      onResetOrder: (k) => this._resetDocGroupOrder(k),
      onSetColor: (k, id, color) => this._setDocGroupColor(k, id, color),
      onView: (v) => this._setDocGroupView(v),
      onClose: () => this._hideDocGallery(),
    });
    // 保留容器自身的监听与 is-open；head + 搜索条常驻，重渲只换 body —— 搜索输入不丢焦点
    // （与素材市场「搜索条独立于滚动 body」同一原则）。
    const oldBody = el.querySelector('.tw-doc-gallery-body');
    if (oldBody && built.body) {
      oldBody.replaceWith(built.body);
      const count = el.querySelector('.tw-doc-count');
      if (count) count.textContent = String(groups.length);
    } else {
      el.replaceChildren(...Array.from(built.el.childNodes));
    }
    // 与横向素材货架统一：头部 ⌕ 展开下方搜索条（常驻 head/bar，body 重渲不丢焦点）
    SearchBar.bind({
      host: el,
      btn: el.querySelector('.bm-market-search-toggle'),
      query: () => this._docGroupQuery,
      getTimer: () => this._docGroupSearchTimer,
      setTimer: (t) => { this._docGroupSearchTimer = t; },
      onDraft: (q) => this._syncDocGroupResultCount(
        (typeof DocGallery !== 'undefined' && DocGallery.filterGroups)
          ? DocGallery.filterGroups(this._docGroupAllGroups || [], q).length : null),
      onQuery: (q) => this._setDocGroupQuery(q),
    });
    this._syncDocGroupResultCount(groups.length);
    // 【太极滑轨】画廊滚动区挂垂直太极滑轨（复用横向货架细轨+玉珠语言）；每次重渲
    // replaceChildren 会换新 body 节点 → setScroller 重绑 scroll/RO 监听后再同步几何
    if (built.body && typeof TaijiScrubber !== 'undefined') {
      if (!this._galleryScrubber) {
        this._galleryScrubber = TaijiScrubber.attachVertical({ host: el, scroller: built.body, label: '文件组滑轨' });
      } else {
        this._galleryScrubber.setScroller(built.body);
      }
      this._galleryScrubber.sync();
    }
    // 给每张卡的缩略图记视觉签名：后续补图按签名比对，内容相同不再替换（防闪烁）
    const sigCards = el.querySelectorAll('.tw-doc-card');
    for (const card of sigCards) {
      const gid = card.dataset.id;
      if (!gid) continue;
      const thumb = card.querySelector('.tw-doc-thumb');
      if (thumb) thumb.dataset.sig = DocGallery.thumbSig(kind, docs.get(gid) || null);
    }
    if (built.body) {
      // 同一次打开内的重渲保留当前滚动；首次打开则恢复上次记忆的位置
      const saved = Number((this._docGalleryScroll || {})[kind]) || 0;
      const top = prevTop || saved;
      if (top) built.body.scrollTop = top;
      if (typeof built.body.addEventListener === 'function') {
        built.body.addEventListener('scroll', () => {
          this._schedulePersistDocGalleryScroll(kind, built.body.scrollTop);
        }, { passive: true });
      }
    }
    this._syncGalleryModeClasses();
    this._syncGalleryBeeperReserve(el);
    this._syncDocGroupButton(true);
    // ③ 后台补图：不 await —— 首帧已就位，读盘只影响缩略图逐渐变真
    this._galleryRefreshJob = this._galleryRefreshDocs(gen, kind, groups, info.curId);
  },

  /** 画廊缩略图文档缓存（惰性初始化）：{ notes: Map<id,doc|null>, write: Map, mindmap: Map }
   *  只做 stale-while-revalidate 的 stale 层：首帧取缓存立即出图（可能略旧），
   *  真值永远以后台读盘为准 —— 每轮渲染都会后台重读全部组并刷新缓存与缩略图。
   *  即使失效链有漏（外部恢复 / 宿主侧改档 iframe 感知不到），最迟下一轮渲染自愈，
   *  绝不持久谎言 —— 这是缓存敢「无失效钩子」的唯一前提。 */
  _galleryEnsureDocCache() {
    if (!this._galleryDocCache || typeof this._galleryDocCache !== 'object') {
      this._galleryDocCache = { notes: new Map(), write: new Map(), mindmap: new Map() };
    }
    if (!this._galleryDocGen) this._galleryDocGen = { notes: new Map(), write: new Map(), mindmap: new Map() };
    if (!this._galleryDocDirty) this._galleryDocDirty = { notes: new Set(), write: new Set(), mindmap: new Set() };
    return this._galleryDocCache;
  },

  /** 组文档落盘成功后标脏：下一次补图只读这一组，其余命中缓存零桥接 */
  _markGalleryDocDirty(kind, id) {
    this._galleryEnsureDocCache();
    const dirty = this._galleryDocDirty && this._galleryDocDirty[kind];
    if (dirty && id) dirty.add(String(id));
  },

  /** 一次索引读同时取组列表 + 当前组 + 头部文案；缺省语义与 getCurrentXxxGroup 对齐。
   *  读失败降级为空态（TypewriterStore 读失败已有 _xxxLoadFailed 占位索引，此处只兜意外）。 */
  async _galleryIndexInfo(kind) {
    try {
      const idx = kind === 'mindmap'
        ? await TypewriterStore.ensureMindmapIndex()
        : (kind === 'notes' ? await TypewriterStore.ensureNotesIndex() : await TypewriterStore.ensureWritingIndex());
      const map = (idx && idx.groups) || {};
      const groups = Object.keys(map)
        .map((id) => map[id])
        .filter(Boolean)
        .map((g) => ({ id: g.id || id, title: g.title || '', updatedAt: g.updatedAt || 0 }))
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      const curId = (idx.current && map[idx.current])
        ? idx.current
        : (kind === 'mindmap' ? (Object.keys(map)[0] || 'default') : 'default');
      if (kind === 'mindmap') return { groups, curId, headText: '思维导图组', fallback: '未命名思维导图' };
      if (kind === 'notes') return { groups, curId, headText: '便签组', fallback: '未命名便签' };
      return { groups, curId, headText: '写作卡片组', fallback: '未命名草稿' };
    } catch (_) {
      // 【P3】索引读失败的意外抛错：返回带 _failed 标记的空态 —— 渲染层据此显示
      // 「索引暂不可读」而非空画廊（空态会被误读为数据丢失），且不清空该档文档缓存。
      return { groups: [], curId: 'default', headText: '文件组（索引暂不可读）', fallback: '未命名', _failed: true };
    }
  },

  /** 后台补图：4 路并发重读全部组文档（真值层），刷新缓存并逐卡就地更新缩略图。
   *  gen 是本轮渲染的令牌：期间再次 _renderDocGallery 会递增 gen，本轮已读到的旧数据
   *  不再往新 DOM 上写（新一轮自己会重读同一批组）。返回 Promise 供测试等待。 */
  async _galleryRefreshDocs(gen, kind, groups, curId) {
    const cache = this._galleryEnsureDocCache();
    const store = cache[kind] || (cache[kind] = new Map());
    const genMap = this._galleryDocGen && this._galleryDocGen[kind];
    const dirty = this._galleryDocDirty && this._galleryDocDirty[kind];
    const openGen = this._galleryOpenGen || 0;
    const queue = groups.slice();
    // 当前组排最前：切档后用户最先看的组最先补上图
    queue.sort((a, b) => ((a.id === curId ? 0 : 1) - (b.id === curId ? 0 : 1)));
    const worker = async () => {
      while (queue.length) {
        if (gen !== this._galleryRenderGen) return;
        const g = queue.shift();
        // 【性能·搜索丝滑】同一次打开内已读且未被写盘标脏的组跳过桥接：
        // 搜索每次按键只切首帧过滤/排序，不再触发 M 次读盘（gen 作废只能丢结果、撤不掉在飞请求）。
        if (genMap && genMap.get(g.id) === openGen && !(dirty && dirty.has(g.id)) && store.has(g.id)) continue;
        let doc = null;
        let readFailed = false;
        try {
          doc = kind === 'mindmap'
            ? await TypewriterStore.loadMindmapGroupDoc(g.id)
            : await TypewriterStore.loadDoc(kind, g.id);
        } catch (_) { doc = null; readFailed = true; }
        if (gen !== this._galleryRenderGen) return;
        // 【P3·SWR 语义】读失败时保留旧缓存值（stale 层不被 null 覆盖），仅对「本无旧值」的
        // 组落 null（占位）——否则一次桥接抖动会把已正确显示的缩略图换成空占位。
        if (readFailed && store.has(g.id) && store.get(g.id) != null) {
          this._galleryApplyThumb(g.id, kind, store.get(g.id));
        } else {
          store.set(g.id, doc);
          this._galleryApplyThumb(g.id, kind, doc);
        }
        if (genMap) genMap.set(g.id, openGen);
        if (!readFailed && dirty) dirty.delete(g.id);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  },

  /** 就地补图：只替换该卡的缩略图 SVG（保留三色色点与档位底），不整屏重建 */
  _galleryApplyThumb(id, kind, doc) {
    const el = this._docGalleryEl;
    if (!el) return;
    let card = null;
    try {
      const sid = String(id);
      const safe = (window.CSS && typeof CSS.escape === 'function') ? CSS.escape(sid) : sid;
      card = el.querySelector('.tw-doc-card[data-id="' + safe + '"]');
    } catch (_) { card = null; }
    if (!card) return;
    const thumb = card.querySelector('.tw-doc-thumb');
    if (!thumb) return;
    // 【防闪烁主修】签名相同 = 缩略图视觉完全相同 → 跳过替换。此前无条件 replaceChildren
    // 会重放 140ms 淡入（opacity 1→0→1），回切缓存已热的档位时读盘返回相同内容，
    // 已正确显示的卡片整屏闪一下 —— 「切档后画廊卡片闪烁」的主因。
    const sig = DocGallery.thumbSig(kind, doc);
    if (thumb.dataset.sig === sig) return;
    thumb.dataset.sig = sig;
    const tier = Number(thumb.dataset.tier) || 1;
    const svg = DocGallery.thumbSvg(kind, doc, tier);
    svg.classList.add('tw-doc-thumb-late');   // 补图淡入，替代整屏替换的突兀跳变
    const picker = thumb.querySelector('.tw-doc-colors');
    thumb.replaceChildren(svg);
    if (picker) thumb.appendChild(picker);
  },

  /** 画廊 ↔ 列表视图切换（偏好记住，下次点文件组入口直达上次视图） */
  _setDocGroupView(view) {
    this._docGalleryView = view === 'list' ? 'list' : 'gallery';
    this._persistDocGroupView(this._docGalleryView);
    if (this._docGalleryView === 'list') {
      this._hideDocGallery();
      this._showDocPanel();
    } else {
      if (this._docPanel) this._docPanel.classList.remove('is-open');
      this._showDocGallery();
    }
  },

  _persistDocGroupView(view) {
    try {
      const sm = (typeof window !== 'undefined') ? window.storageManager : null;
      if (sm && typeof sm.putSetting === 'function') sm.putSetting('typewriter:docGroupView', view);
    } catch (_) { /* 忽略 */ }
  },

  async _loadDocGroupView() {
    try {
      const sm = (typeof window !== 'undefined') ? window.storageManager : null;
      if (sm && typeof sm.getSetting === 'function') {
        const v = await sm.getSetting('typewriter:docGroupView');
        if (v === 'gallery' || v === 'list') this._docGalleryView = v;
      }
    } catch (_) { /* 忽略 */ }
  },

  // ===== 文件组：自定义排序 / 恢复默认 / 画廊滚动记忆 =====

  /** 读取持久化的自定义组顺序与画廊滚动位置（mount 时调用，失败静默） */
  async _loadDocGroupState() {
    try {
      const sm = (typeof window !== 'undefined') ? window.storageManager : null;
      if (!sm || typeof sm.getSetting !== 'function') return;
      const [order, scroll, colors] = await Promise.all([
        sm.getSetting('typewriter:docGroupOrder'),
        sm.getSetting('typewriter:docGalleryScroll'),
        sm.getSetting('typewriter:docGroupColors'),
      ]);
      if (order && typeof order === 'object' && !Array.isArray(order)) this._docGroupOrder = order;
      if (scroll && typeof scroll === 'object' && !Array.isArray(scroll)) this._docGalleryScroll = scroll;
      if (colors && typeof colors === 'object' && !Array.isArray(colors)) this._docGroupColors = colors;
    } catch (_) { /* 忽略 */ }
  },

  /** 按自定义顺序排序组列表：自定义表里没有的（新建组等）按原顺序接在末尾 */
  _sortDocGroups(kind, groups) {
    const list = Array.isArray(groups) ? groups.slice() : [];
    const order = this._docGroupOrder && this._docGroupOrder[kind];
    if (!Array.isArray(order) || !order.length) return list;
    const rank = new Map(order.map((id, i) => [String(id), i]));
    const known = [];
    const unknown = [];
    list.forEach((g, i) => {
      if (rank.has(String(g.id))) known.push({ g, r: rank.get(String(g.id)), i });
      else unknown.push(g);
    });
    known.sort((a, b) => (a.r - b.r) || (a.i - b.i));
    return known.map((x) => x.g).concat(unknown);
  },

  /** 该档位是否已有自定义顺序（决定是否显示「恢复默认排序」入口） */
  _hasDocGroupOrder(kind) {
    const order = this._docGroupOrder && this._docGroupOrder[kind];
    return Array.isArray(order) && order.length > 0;
  },

  /** 文件组搜索条内结果计数（与横向素材货架同一表达；onDraft 期 0ms 即时刷新） */
  _syncDocGroupResultCount(n) {
    const c = this._docGalleryEl && this._docGalleryEl.querySelector('.bm-market-result-count');
    if (c && Number.isFinite(n)) c.textContent = String(n);
  },

  /** 文件组搜索词变更（画廊/抽屉单一真源）：重渲当前打开的视图 */
  _setDocGroupQuery(q) {
    const next = String(q == null ? '' : q).trim();
    if (this._docGroupQuery === next) return;   // 空查询收起 ⌕ / Esc 不触发整屏重渲
    this._docGroupQuery = next;
    if (this._docGalleryEl && this._docGalleryEl.classList.contains('is-open')) this._renderDocGallery();
    else this._renderDocPanel();
  },

  /** 【机制·浮层注册表】登记一个浮层的销毁函数：unmount 统一遍历执行。
   *  此前三浮层（卡片搜索/PNG 菜单/表格选择器）的清理靠 unmount 里手写对称段，新增浮层
   *  忘写就漏清理（审计 P1-3 就是这么漏的）。注册后新增浮层只要在创建处 register 一次。 */
  _registerOverlay(name, destroy) {
    if (!this._overlays) this._overlays = new Map();
    this._overlays.set(name, destroy);
  },

  /** 销毁全部已登记浮层（unmount 调用；幂等） */
  _disposeOverlays() {
    if (!this._overlays) return;
    for (const fn of this._overlays.values()) { try { fn(); } catch (_) { /* 单个失败不阻断其余 */ } }
    this._overlays.clear();
  },

  /** 【P3】删除组后清掉该组的排序与自选色残档（_docGroupOrder/_docGroupColors 原样写回会
   *  无限残留——无功能后果但持久化数据慢性增长）。市场系列的 _collapsed 残档无挂载入口，
   *  不在此处处理。 */
  _pruneDocGroupMeta(kind, id) {
    let changed = false;
    if (this._docGroupOrder && Array.isArray(this._docGroupOrder[kind])) {
      const next = this._docGroupOrder[kind].filter((x) => x !== id);
      if (next.length !== this._docGroupOrder[kind].length) { this._docGroupOrder[kind] = next; changed = true; }
    }
    if (this._docGroupColors && this._docGroupColors[kind] && this._docGroupColors[kind][id]) {
      delete this._docGroupColors[kind][id];
      changed = true;
    }
    if (changed) {
      try {
        const sm = (typeof window !== 'undefined') ? window.storageManager : null;
        if (sm && typeof sm.putSetting === 'function') {
          sm.putSetting('typewriter:docGroupOrder', this._docGroupOrder || {});
          sm.putSetting('typewriter:docGroupColors', this._docGroupColors || {});
        }
      } catch (_) { /* 持久化失败不影响主流程 */ }
    }
  },

  _persistDocGroupOrder() {
    try {
      const sm = (typeof window !== 'undefined') ? window.storageManager : null;
      if (sm && typeof sm.putSetting === 'function') sm.putSetting('typewriter:docGroupOrder', this._docGroupOrder || {});
    } catch (_) { /* 忽略 */ }
  },

  /** 拖拽排序落库：写入新顺序并刷新画廊/列表 */
  async _reorderDocGroups(kind, ids) {
    if (!Array.isArray(ids) || !ids.length) return;
    this._docGroupOrder = Object.assign({}, this._docGroupOrder || {}, { [kind]: ids.slice() });
    this._persistDocGroupOrder();
    if (this._docGalleryEl && this._docGalleryEl.classList.contains('is-open')) await this._renderDocGallery();
    else await this._renderDocPanel();
  },

  /** 恢复默认排序（按最近修改时间倒序）：清掉该档自定义表并刷新 */
  async _resetDocGroupOrder(kind) {
    if (this._docGroupOrder && this._docGroupOrder[kind]) {
      delete this._docGroupOrder[kind];
      this._persistDocGroupOrder();
    }
    if (this._docGalleryEl && this._docGalleryEl.classList.contains('is-open')) await this._renderDocGallery();
    else await this._renderDocPanel();
  },

  _persistDocGalleryScroll() {
    try {
      const sm = (typeof window !== 'undefined') ? window.storageManager : null;
      if (sm && typeof sm.putSetting === 'function') sm.putSetting('typewriter:docGalleryScroll', this._docGalleryScroll || {});
    } catch (_) { /* 忽略 */ }
  },

  /** 用户自选卡片色（高/中/低）落盘：{ [kind]: { [id]: 'high'|'medium'|'low' } } */
  _persistDocGroupColors() {
    try {
      const sm = (typeof window !== 'undefined') ? window.storageManager : null;
      if (sm && typeof sm.putSetting === 'function') sm.putSetting('typewriter:docGroupColors', this._docGroupColors || {});
    } catch (_) { /* 忽略 */ }
  },

  /** 设置/清除某组自选色（传空串=取消，回落主题派生档）；写盘并刷新当前打开的画廊或列表 */
  async _setDocGroupColor(kind, id, color) {
    if (!kind || !id) return;
    const valid = (color === 'high' || color === 'medium' || color === 'low') ? color : '';
    const all = Object.assign({}, this._docGroupColors || {});
    const map = Object.assign({}, all[kind] || {});
    if (valid) map[id] = valid; else delete map[id];
    if (Object.keys(map).length) all[kind] = map; else delete all[kind];
    this._docGroupColors = all;
    this._persistDocGroupColors();
    // 注意：不能走 _renderDocPanel（画廊开时它会转发回画廊），先判画廊、再判列表
    if (this._docGalleryEl && this._docGalleryEl.classList.contains('is-open')) await this._renderDocGallery();
    else if (this._docPanel && this._docPanel.classList.contains('is-open')) await this._renderDocPanel();
  },

  /** 滚动记忆：滚动后防抖落盘（300ms），关闭画廊时立即落盘 */
  _schedulePersistDocGalleryScroll(kind, top) {
    if (!kind) return;
    this._docGalleryScroll = Object.assign({}, this._docGalleryScroll || {}, { [kind]: Math.max(0, Math.round(top) || 0) });
    if (this._docGalleryScrollTimer) clearTimeout(this._docGalleryScrollTimer);
    this._docGalleryScrollTimer = setTimeout(() => {
      this._docGalleryScrollTimer = 0;
      this._persistDocGalleryScroll();
    }, 300);
  },

  /** 文件组入口开启态单一真源：列表抽屉 或 画布画廊 任一打开即为开（按钮高亮 / aria-pressed 用）。
   *  只认 _docPanel 会让画廊打开时按钮被判回 inactive（CanvasZoomUI.sync 会重算）。 */
  _isDocGroupsOpen() {
    const panelOpen = !!(this._docPanel && this._docPanel.classList.contains('is-open'));
    const galleryOpen = !!(this._docGalleryEl && this._docGalleryEl.classList.contains('is-open'));
    return panelOpen || galleryOpen;
  },

  /** 文件组抽屉开合 ↔ 工具栏组入口按钮的 .active/aria-pressed 同步（同素材市场入口的颜色语义）。 */
  _syncDocGroupButton(open) {
    const root = this._el;
    const on = (typeof open === 'boolean') ? open : !!this._isDocGroupsOpen();
    if (root) {
      const btns = root.querySelectorAll('.tw-zoom-docgroups');
      for (let i = 0; i < btns.length; i += 1) {
        btns[i].classList.toggle('active', on);
        btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
    if (this._zoomUI && typeof this._zoomUI.sync === 'function') this._zoomUI.sync();
  },

  /** 抓手开关（便签/写作档）：复用 space-hand 的 handTool；同步缩放条高亮。 */
  _toggleHand() {
    if (!this._hand || typeof this._hand.toggleHand !== 'function') return;
    const on = this._hand.toggleHand();
    if (this._zoomUI && typeof this._zoomUI.sync === 'function') this._zoomUI.sync();
    this._showScreenMsg(on ? '抓手：单指拖动画布平移' : '已退出抓手（单指拖空白恢复框选）', 1200);
  },

  /** 层级配色开关（写作档专属）：切换 canvas 上的 .tw-lv-tint，持久化到设置。 */
  _toggleLevelTint() {
    this._levelTint = !this._levelTint;
    this._applyLevelTint();
    this._persistLevelTint();
    if (this._zoomUI && typeof this._zoomUI.sync === 'function') this._zoomUI.sync();
    this._showScreenMsg(this._levelTint ? '层级配色：已按卡片级别铺底色' : '层级配色：已关闭', 1200);
  },

  /** 把开关状态落到 canvas 上（只呈现，不动模型）。幂等：状态未变也安全。 */
  _applyLevelTint() {
    if (!this._canvas) return;
    this._canvas.classList.toggle('tw-lv-tint', !!this._levelTint);
  },

  /** 持久化：沿用 typewriter:mode 的同一条通道，best-effort，失败静默不影响切换。 */
  async _persistLevelTint() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.putSetting !== 'function') return;
    try { await sm.putSetting('typewriter:levelTint', !!this._levelTint); } catch (_) { /* 忽略 */ }
  },

  /** 读回开关状态（mount 时调用）：默认关，只有显式 true 才打开。 */
  async _loadLevelTint() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.getSetting !== 'function') return;
    try {
      const v = await sm.getSetting('typewriter:levelTint');
      this._levelTint = v === true;
      this._applyLevelTint();
      if (this._zoomUI && typeof this._zoomUI.sync === 'function') this._zoomUI.sync();
    } catch (_) { /* 忽略 */ }
  },

  /** 数字徽章开关：只切 canvas 上的呈现 class，不增删徽标 DOM。
   *  徽标始终由 refreshWriteOrder 维护（buildCards 收口会刷），关掉只是 CSS 隐藏 ——
   *  再打开无需重建、序号不会错位。状态沿用 typewriter:levelTint 的同一条设置通道持久化。 */
  _toggleOrderBadges() {
    this._orderBadges = this._orderBadges === false;
    this._applyOrderBadges();
    this._persistOrderBadges();
    if (this._zoomUI && typeof this._zoomUI.sync === 'function') this._zoomUI.sync();
    this._showScreenMsg(this._orderBadges ? '数字徽章：已显示' : '数字徽章：已隐藏', 1200);
  },

  /** 把开关状态落到 canvas 上（只呈现，不动模型）。幂等：状态未变也安全。 */
  _applyOrderBadges() {
    if (!this._canvas) return;
    this._canvas.classList.toggle('tw-hide-order-badges', this._orderBadges === false);
  },

  async _persistOrderBadges() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.putSetting !== 'function') return;
    try { await sm.putSetting('typewriter:orderBadges', this._orderBadges !== false); } catch (_) { /* 忽略 */ }
  },

  /** mount 时读回（默认显示）：只有显式 false 才隐藏，读失败静默不影响本次会话。 */
  async _loadOrderBadges() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.getSetting !== 'function') return;
    try {
      const v = await sm.getSetting('typewriter:orderBadges');
      this._orderBadges = v !== false;
      this._applyOrderBadges();
      if (this._zoomUI && typeof this._zoomUI.sync === 'function') this._zoomUI.sync();
    } catch (_) { /* 忽略 */ }
  },

  // ===================== 画布底纹（无 / 点阵 / 网格，三档共用） =====================

  /** 底纹三态循环：none → dots → grid → none。切换只改 class + 持久化，不碰数据。 */
  _toggleBgMode() {
    const ORDER = ['none', 'dots', 'grid'];
    const i = ORDER.indexOf(this._bgMode);
    this._bgMode = ORDER[(i + 1 + ORDER.length) % ORDER.length];
    this._applyBgMode();
    this._persistBgMode();
    const LABEL = { none: '无', dots: '点阵', grid: '网格' };
    this._showScreenMsg('画布底纹：' + LABEL[this._bgMode], 1000);
  },

  /** 把底纹状态落到层根（一处控制便签/写作画布与导图画布）。幂等。 */
  _applyBgMode() {
    if (!this._el) return;
    const m = ['dots', 'grid'].indexOf(this._bgMode) >= 0 ? this._bgMode : 'none';
    this._el.classList.toggle('tw-bg-dots', m === 'dots');
    this._el.classList.toggle('tw-bg-grid', m === 'grid');
    // 两条缩放条都要刷新高亮：便签/写作那条 + 导图那条（每条 bar 各有一枚底纹键）。
    if (this._zoomUI && typeof this._zoomUI.sync === 'function') this._zoomUI.sync();
    if (typeof MindmapFeature !== 'undefined' && MindmapFeature._zoomUI &&
      typeof MindmapFeature._zoomUI.sync === 'function') MindmapFeature._zoomUI.sync();
  },

  async _persistBgMode() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.putSetting !== 'function') return;
    try { await sm.putSetting('typewriter:bgMode', this._bgMode); } catch (_) { /* 忽略 */ }
  },

  /** mount 时读回（默认 none）：非法值一律回落 none，读失败静默不影响本次会话。 */
  async _loadBgMode() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.getSetting !== 'function') return;
    try {
      const v = await sm.getSetting('typewriter:bgMode');
      this._bgMode = ['none', 'dots', 'grid'].indexOf(v) >= 0 ? v : 'none';
      this._applyBgMode();   // 内部已同步两条 bar
    } catch (_) { /* 忽略 */ }
  },

  // ===================== 磁吸网格（便签/写作两档，默认关） =====================

  /** 独立开关：只改偏好 + 点亮缩放条按钮，不碰卡片数据；无临时禁用快捷键。 */
  _toggleSnapGrid() {
    this._snapGrid = !this._snapGrid;
    this._syncZoomUI();
    this._persistSnapGrid();
    this._showScreenMsg(this._snapGrid ? '磁吸网格已开启：拖拽吸附到 24px 网格' : '磁吸网格已关闭', 1200);
  },

  async _persistSnapGrid() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.putSetting !== 'function') return;
    try { await sm.putSetting('typewriter:snapGrid', !!this._snapGrid); } catch (_) { /* 忽略 */ }
  },

  /** mount 时读回（默认关）：非法值一律回落 false，读失败静默不影响本次会话。 */
  async _loadSnapGrid() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.getSetting !== 'function') return;
    try {
      const v = await sm.getSetting('typewriter:snapGrid');
      this._snapGrid = v === true;
      this._syncZoomUI();
    } catch (_) { /* 忽略 */ }
  },

  // ===================== 对齐物体（便签/写作两档，默认关） =====================

  /** 独立第二枚开关：只改偏好 + 点亮缩放条按钮，不碰卡片数据；无临时禁用快捷键。 */
  _toggleSnapObjects() {
    this._snapObjects = !this._snapObjects;
    if (!this._snapObjects) this._hideSnapGuides();
    this._syncZoomUI();
    this._persistSnapObjects();
    this._showScreenMsg(this._snapObjects ? '对齐物体已开启：拖拽靠近其它卡片时显示参考线' : '对齐物体已关闭', 1200);
  },

  async _persistSnapObjects() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.putSetting !== 'function') return;
    try { await sm.putSetting('typewriter:snapObjects', !!this._snapObjects); } catch (_) { /* 忽略 */ }
  },

  /** mount 时读回（默认关）：非法值一律回落 false，读失败静默不影响本次会话。 */
  async _loadSnapObjects() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.getSetting !== 'function') return;
    try {
      const v = await sm.getSetting('typewriter:snapObjects');
      this._snapObjects = v === true;
      this._syncZoomUI();
    } catch (_) { /* 忽略 */ }
  },

  /** 拖拽期逐帧重画对齐参考线（OB 同款：主题色细线 + 命中点圆点，只画命中点范围）。 */
  _showSnapGuides(guides) {
    if (!guides || !guides.length || !this._canvas) { this._hideSnapGuides(); return; }
    const NS = 'http://www.w3.org/2000/svg';
    let svg = this._snapGuidesEl;
    if (!svg || !svg.parentNode) {
      svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('class', 'tw-snap-guides');
      svg.setAttribute('aria-hidden', 'true');
      this._canvas.appendChild(svg);
      this._snapGuidesEl = svg;
    }
    svg.style.zIndex = String(typeof this._selOverlayZ === 'function' ? this._selOverlayZ() : 9000);
    // 节点复用：每帧只更新属性并摘除多余节点，避免 removeChild/createElementNS 的高频 GC 与 SVG 重排
    const lines = Array.from(svg.querySelectorAll('line'));
    const dots = Array.from(svg.querySelectorAll('circle'));
    let li = 0, di = 0;
    guides.forEach((g) => {
      let line = lines[li];
      if (!line) {
        line = document.createElementNS(NS, 'line');
        svg.appendChild(line);
      } else if (!line.parentNode) {
        svg.appendChild(line);
      }
      li++;
      if (g.axis === 'x') {
        line.setAttribute('x1', g.coord); line.setAttribute('x2', g.coord);
        line.setAttribute('y1', g.from); line.setAttribute('y2', g.to);
      } else {
        line.setAttribute('x1', g.from); line.setAttribute('x2', g.to);
        line.setAttribute('y1', g.coord); line.setAttribute('y2', g.coord);
      }
      (g.points || []).forEach((p) => {
        let dot = dots[di];
        if (!dot) {
          dot = document.createElementNS(NS, 'circle');
          svg.appendChild(dot);
        } else if (!dot.parentNode) {
          svg.appendChild(dot);
        }
        di++;
        dot.setAttribute('cx', p.x); dot.setAttribute('cy', p.y); dot.setAttribute('r', '4');
      });
    });
    while (li < lines.length) { const extra = lines[li++]; if (extra.parentNode) extra.parentNode.removeChild(extra); }
    while (di < dots.length) { const extra = dots[di++]; if (extra.parentNode) extra.parentNode.removeChild(extra); }
  },

  /** 松手 / 取消 / 卸载时清掉参考线，避免残留画布上。 */
  _hideSnapGuides() {
    if (!this._snapGuidesEl) return;
    if (this._snapGuidesEl.parentNode) this._snapGuidesEl.parentNode.removeChild(this._snapGuidesEl);
    this._snapGuidesEl = null;
  },

  // ===================== 画布光效（顶光 / 底光） =====================

  /** 光效是否处于开启态（任一侧亮即算开），供缩放条按钮高亮 */
  _isLightOn() {
    if (!this._light) return false;
    // 台灯、曲径通幽、江南烟雨、雪落轻叹都只在暗色下成立；亮色时按钮也禁用。
    // 落笔生光虽有暗色门槛，但它有自己的呼吸指示，不参与这个「光效开」高亮。
    const mode = this._light.mode;
    if (mode === 'lamp' || mode === 'backdrop' || mode === 'rain' || mode === 'snow') {
      return typeof this._isDarkNow === 'function' ? this._isDarkNow() : true;
    }
    return mode === 'edge' && (this._light.top.on || this._light.bottom.on);
  },

  /** 把参数落到功能根：class 控显隐，CSS 变量控色温/高度/透明度；幂等。 */
  _applyLight() {
    if (!this._el || !this._light) return;
    const el = this._el;
    const L = this._light;
    if (L.mode === 'edge' && L.link) L.bottom = Object.assign({}, L.top);
    const darkReady = typeof this._isDarkNow === 'function' ? this._isDarkNow() : true;
    const lampReady = L.mode === 'lamp' && darkReady;
    const paperReady = L.mode === 'paper' && darkReady &&
      (this._mode === 'write' || this._mode === 'mindmap');
    const onTop = L.mode === 'edge' && !!L.top.on;
    const onBottom = L.mode === 'edge' && !!L.bottom.on;
    el.classList.toggle('tw-light-top-on', onTop);
    el.classList.toggle('tw-light-bottom-on', onBottom);
    el.classList.toggle('tw-light-backdrop-on', L.mode === 'backdrop' && darkReady);
    el.classList.toggle('tw-light-rain-on', L.mode === 'rain' && darkReady);
    el.classList.toggle('tw-light-snow-on', L.mode === 'snow' && darkReady);
    el.classList.toggle('tw-light-lamp-on', lampReady);
    el.classList.toggle('tw-light-paper-on', paperReady);
    el.classList.toggle('tw-light-breathe', L.mode === 'edge' && !!L.breathe);
    el.classList.toggle('tw-light-backdrop-breathe',
      L.mode === 'backdrop' && darkReady && !!L.backdrop.breathe && L.backdrop.amplitude > 0);
    el.style.setProperty('--tw-light-period', Math.round(L.period) + 's');
    el.style.setProperty('--tw-backdrop-period', Math.round(L.backdrop.period) + 's');
    el.style.setProperty('--tw-backdrop-swing', (1 - L.backdrop.amplitude / 100).toFixed(2));

    const rgbOf = (cfg, forceTheme) => {
      if (forceTheme || cfg.followTheme) return 'var(--primary-rgb)';
      if (cfg.temp === 'custom') return twLightRgb(cfg.color);
      const t = TW_LIGHT_TEMPS[cfg.temp] || TW_LIGHT_TEMPS.warm;
      return t.rgb;
    };
    const bd = this._lightBackdrop || el.querySelector('.tw-light-backdrop');
    if (L.mode === 'edge') {
      const setSide = (key, cfg) => {
        const p = '--tw-light-' + key;
        el.style.setProperty(p + '-rgb', rgbOf(cfg, L.followTheme));
        el.style.setProperty(p + '-a', (cfg.intensity / 100 * 0.7).toFixed(3));
        el.style.setProperty(p + '-h2', Math.round(cfg.height) + 'px');
        el.style.setProperty(p + '-soft', Math.round(cfg.softness) + '%');
      };
      setSide('top', L.top);
      setSide('bottom', L.bottom);
    } else if (L.mode === 'lamp' && lampReady) {
      const p = L.lamp;
      const tone = TW_LIGHT_TEMPS[p.temp] || TW_LIGHT_TEMPS.warm;
      const themeRgb = twLampThemeRgb();
      const bodyRgb = p.followTheme ? themeRgb : twLightRgb(p.color);
      const beamRgb = p.followTheme
        ? themeRgb
        : (p.temp === 'custom' ? twLightRgb(p.color) : tone.rgb);
      el.style.setProperty('--tw-lamp-rgb', bodyRgb);
      el.style.setProperty('--tw-lamp-beam-rgb', beamRgb);
      const t = Math.max(0, Math.min(1, p.intensity / 100));
      const coneA = t <= 0.35
        ? (t / 0.35 * 0.084)
        : (0.084 + ((t - 0.35) / 0.65) * (0.40 - 0.084));
      el.style.setProperty('--tw-lamp-a', coneA.toFixed(3));
      el.style.setProperty('--tw-lamp-glass', (0.85 + t * 0.55).toFixed(2));
      el.style.setProperty('--tw-lamp-dim-a', (p.dim / 100).toFixed(3));
      const geom = twLampGeom(p);
      el.style.setProperty('--tw-lamp-width', Math.round(geom.lampW) + 'px');
      el.style.setProperty('--tw-lamp-beam', Math.round(p.beam) + 'deg');
      el.style.setProperty('--tw-lamp-aperture', Math.round(geom.topHalf) + 'px');
      el.style.setProperty('--tw-lamp-cone-width',
        Math.round(Math.max(360 + p.beam * 9.5, geom.mouth * 1.25)) + 'px');
      el.style.setProperty('--tw-lamp-reach', Math.round(p.reach) + 'vh');
      el.style.setProperty('--tw-lamp-soft', Math.round(p.softness * 0.4) + 'px');
      if (typeof this._syncLampDim === 'function') this._syncLampDim();
      if (typeof this._syncLampCone === 'function') this._syncLampCone();
    } else if (L.mode === 'snow') {
      const n = L.snow;
      el.style.setProperty('--tw-snow-rgb', rgbOf(n));
      el.style.setProperty('--tw-snow-a', (n.intensity / 100).toFixed(3));
      el.style.setProperty('--tw-snow-speed', Math.round(n.speed) + 's');
      const gap = Math.max(34, Math.round(110 - n.density));
      const denseFade = 1 - Math.max(0, (n.density - 70) / 30) * 0.35;
      const flake = Math.max(2, Math.round((1 + n.size * 0.06) * denseFade));
      el.style.setProperty('--tw-snow-gap', gap + 'px');
      el.style.setProperty('--tw-snow-size', flake + 'px');
      el.style.setProperty('--tw-snow-wind', (n.wind * 0.6).toFixed(1) + '%');
      el.style.setProperty('--tw-chill-a', (n.chill / 100 * 0.32).toFixed(3));
    } else if (L.mode === 'rain') {
      const r = L.rain;
      el.style.setProperty('--tw-rain-rgb', rgbOf(r));
      el.style.setProperty('--tw-rain-a', (r.intensity / 100).toFixed(3));
      el.style.setProperty('--tw-rain-speed', Math.round(r.speed) + 's');
      el.style.setProperty('--tw-rain-gap', Math.max(8, Math.round(96 - r.density * 0.88)) + 'px');
      el.style.setProperty('--tw-rain-len', Math.round(8 + r.length * 0.24) + 'px');
      el.style.setProperty('--tw-rain-angle', Math.round(r.angle) + 'deg');
      el.style.setProperty('--tw-rain-drift', Math.max(-12, Math.min(12, r.angle * 0.5)).toFixed(1) + '%');
      const rseed = (n) => {
        if (!r.seed) return 0;
        const v = Math.sin(r.seed * 12.9898 + n * 78.233) * 43758.5453;
        return v - Math.floor(v) - 0.5;
      };
      const basePos = [[0, 0], [20, -80], [40, 70], [-30, -50], [-60, 10], [-20, -30]];
      basePos.forEach((pos, i) => {
        const dx = pos[0] + rseed(i + 1) * 90;
        const dy = pos[1] + rseed(i + 7) * 120;
        el.style.setProperty('--tw-rain-p' + (i + 1), dx.toFixed(1) + 'px ' + dy.toFixed(1) + 'px');
      });
      el.style.setProperty('--tw-mist-a', (r.mist / 100 * 0.45).toFixed(3));
    } else if (L.mode === 'backdrop') {
      const b = L.backdrop;
      el.style.setProperty('--tw-backdrop-rgb', rgbOf(b));
      el.style.setProperty('--tw-backdrop-a', (b.intensity / 100 * 0.3).toFixed(3));
      el.style.setProperty('--tw-backdrop-speed', Math.round(b.speed) + 's');
      // 密度 60 即原版柔光水波；往上把光斑缩小、并淡入两层小光斑，往下则放大。
      const scale = Math.min(1.2, Math.max(0.65, 1 - (b.density - 60) * 0.007));
      const extra = Math.min(0.45, Math.max(0, (b.density - 60) / 40 * 0.45));
      const phase = (n) => {
        if (!b.seed) return 0;
        const v = Math.sin(b.seed * 12.9898 + n * 78.233) * 43758.5453;
        return (v - Math.floor(v) - 0.5) * 56;
      };
      const delay = (n) => b.seed
        ? -(Math.abs(phase(n)) / 28 * b.speed).toFixed(2) + 's'
        : '0s';
      if (bd) {
        bd.style.setProperty('--tw-water-scale', scale.toFixed(3));
        bd.style.setProperty('--tw-water-extra-a', extra.toFixed(3));
        bd.style.setProperty('--tw-water-x-a', phase(1).toFixed(1) + '%');
        bd.style.setProperty('--tw-water-y-a', phase(2).toFixed(1) + '%');
        bd.style.setProperty('--tw-water-x-b', phase(3).toFixed(1) + '%');
        bd.style.setProperty('--tw-water-y-b', phase(4).toFixed(1) + '%');
        bd.style.setProperty('--tw-water-delay-a', delay(5));
        bd.style.setProperty('--tw-water-delay-b', delay(6));
      }
    } else if (paperReady) {
      const p = L.paper;
      const base = Math.max(1, Math.min(100, p.intensity));
      el.style.setProperty('--tw-paper-rgb', rgbOf(p));
      el.style.setProperty('--tw-paper-base', (base / 100).toFixed(3));
      const peak = base + (Math.max(0, Math.min(100, p.boost)) / 100) * (100 - base);
      el.style.setProperty('--tw-paper-write', (peak / 100).toFixed(3));
      el.style.setProperty('--tw-paper-dim-a', (p.dim / 100).toFixed(3));
      el.style.setProperty('--tw-paper-settle', Math.max(1, p.settle).toFixed(1) + 's');
      el.style.setProperty('--tw-paper-period', Math.max(2, Math.min(8, p.period)) + 's');
      el.style.setProperty('--tw-paper-spread', Math.max(4, Math.min(30, p.spread)) + 'px');
    }
    if (!paperReady && typeof this._clearPaperGlowVisual === 'function') this._clearPaperGlowVisual();
    // 光效/明暗切换会改变 _paperGlowActive()，选中视觉必须跟着重算：
    // 以前只在选区变化时同步，开着多选切到 paper 会出现「轮廓已关、辉光未上」的零反馈；
    // 切回普通模式则丢掉 is-multi-active，工具条反过来全露。
    if (this._selected && this._selected.size && typeof this._syncPaperGlowSelection === 'function') {
      const selected = Array.from(this._selected);
      this._syncPaperGlowSelection(selected, selected.length > 1);
    }
    if (typeof this._syncLightPhaseTimer === 'function') this._syncLightPhaseTimer();
    if (typeof this._syncRainSeedTimer === 'function') this._syncRainSeedTimer();
    if (this._zoomUI && typeof this._zoomUI.sync === 'function') this._zoomUI.sync();
    // 导图模式用它自己那条缩放条：切档后也要同步高亮，否则按钮状态停在旧值
    if (typeof MindmapFeature !== 'undefined' && MindmapFeature._zoomUI &&
      typeof MindmapFeature._zoomUI.sync === 'function') MindmapFeature._zoomUI.sync();
  },

  _paperGlowActive() {
    const allowedMode = this._mode === 'write' || this._mode === 'mindmap';
    return allowedMode && !!this._light && this._light.mode === 'paper' &&
      (typeof this._isDarkNow !== 'function' || this._isDarkNow());
  },

  _bindPaperGlow() {
    const root = this._el;
    if (!root || typeof window === 'undefined') return () => {};
    const cardFrom = (t) => {
      const hit = t && typeof t.closest === 'function'
        ? t.closest('.tw-card-text, .tw-mm-text') : null;
      return hit ? hit.closest('.tw-card, .tw-mm-node') : null;
    };
    const activate = (card) => {
      if (!this._paperGlowActive() || !card) return;
      if (this._paperGlowCard !== card) this._clearStalePaperGlow(card);
      this._paperGlowCard = card;
      card.classList.add('is-paper-lit');
    };
    const onFocusIn = (e) => {
      const card = cardFrom(e.target);
      if (!card) return;
      activate(card);
      this._setPaperWriting(true);
    };
    const onFocusOut = (e) => {
      const card = this._paperGlowCard;
      if (!card) return;
      const next = e.relatedTarget;
      if (next && typeof next.closest === 'function' &&
          (next.closest('.tw-card, .tw-mm-node') === card || next.closest('.tw-mm-note-pop'))) return;
      card.classList.remove('is-breathing');
      if (!card.classList.contains('selected') && !card.classList.contains('is-sel')) {
        this._clearPaperGlowVisual();
      }
    };
    const onInput = (e) => {
      const card = cardFrom(e.target);
      if (!card) return;
      activate(card);
      this._setPaperWriting(true);
    };
    root.addEventListener('focusin', onFocusIn, true);
    root.addEventListener('focusout', onFocusOut, true);
    root.addEventListener('input', onInput, true);
    return () => {
      root.removeEventListener('focusin', onFocusIn, true);
      root.removeEventListener('focusout', onFocusOut, true);
      root.removeEventListener('input', onInput, true);
    };
  },

  _clearStalePaperGlow(keep) {
    const keepSet = keep instanceof Set
      ? keep
      : new Set(Array.isArray(keep) ? keep : (keep ? [keep] : []));
    if (!this._el) return;
    // 只清辉光视觉；is-multi-active 由 _syncPaperGlowSelection 统一按选区重建。
    this._el.querySelectorAll('.tw-card.is-paper-lit, .tw-mm-node.is-paper-lit').forEach((c) => {
      if (keepSet.has(c)) return;
      c.classList.remove('is-paper-lit', 'is-paper-lit-multi', 'is-paper-lit-lite');
      const editing = c.classList.contains('editing') || c.classList.contains('is-editing');
      if (!editing) c.classList.remove('is-breathing');
    });
    if (this._paperGlowCard && !keepSet.has(this._paperGlowCard)) {
      this._paperGlowCard.classList.remove('is-paper-lit', 'is-paper-lit-multi', 'is-paper-lit-lite', 'is-breathing');
      this._paperGlowCard = null;
    }
  },

  _syncPaperGlowSelection(input, multi) {
    const raw = input instanceof Set ? Array.from(input)
      : (Array.isArray(input) ? input : (input ? [input] : []));
    const list = raw.filter((el) => el &&
      (el.classList.contains('tw-card') || el.classList.contains('tw-mm-node')));
    const isMulti = multi === true || (multi == null && raw.length > 1);

    // is-multi-active 是「结构」标记：单选隐藏卡内工具条/连线锚点、多选显形轮廓。
    // 贴纸同样纳入：多选时隐藏每张贴纸自己的旋转/缩放/⋯ 控件，统一交给选区角手柄，
    // 避免两套手柄同屏打架。它必须与辉光无关 —— 辉光分支以前把它删掉，导致 paper 模式下
    // 选中的每张卡又漏出一排工具条。视觉差异只由 is-paper-lit-* 表达。
    if (this._el) {
      this._el.querySelectorAll('.is-multi-active').forEach((el) => el.classList.remove('is-multi-active'));
    }
    list.concat(raw.filter((el) => el && el.classList && el.classList.contains('bm-sticker')))
      .forEach((el) => el.classList.toggle('is-multi-active', isMulti));
    if (!this._paperGlowActive()) return;

    this._clearStalePaperGlow(new Set(list));
    const lite = isMulti && list.length > TW_PAPER_MULTI_LIMIT;
    list.forEach((el) => {
      el.classList.add('is-paper-lit');
      el.classList.toggle('is-paper-lit-multi', isMulti && !lite);
      el.classList.toggle('is-paper-lit-lite', isMulti && lite);
      if (isMulti) el.classList.remove('is-breathing');
    });
    this._paperGlowCard = list.length === 1 ? list[0] : null;
  },

  _setPaperWriting(on) {
    const card = this._paperGlowCard;
    if (!card || !card.isConnected) return;
    if (!on || !this._paperGlowActive()) {
      card.classList.remove('is-breathing');
      return;
    }
    card.classList.add('is-breathing');
  },

  _clearPaperGlowVisual() {
    // 只清辉光视觉；选区结构标记不在这里动，否则关辉光时会连带丢掉多选轮廓与工具条显隐。
    const clear = (c) => c.classList.remove(
      'is-paper-lit', 'is-paper-lit-multi', 'is-paper-lit-lite', 'is-breathing');
    if (this._paperGlowCard && this._paperGlowCard.isConnected) clear(this._paperGlowCard);
    if (this._el) {
      this._el.querySelectorAll('.tw-card.is-paper-lit, .tw-mm-node.is-paper-lit').forEach(clear);
    }
    this._paperGlowCard = null;
  },

  /** 参数入库前收敛：缺字段/越界/脏类型一律回退默认值。 */
  _normalizeLight(raw) {
    const r = (raw && typeof raw === 'object') ? raw : {};
    const clampNum = (v, lo, hi, d) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.round(Math.max(lo, Math.min(hi, n))) : d;
    };
    const one = (src, fb) => {
      const x = (src && typeof src === 'object') ? src : {};
      const temp = Object.prototype.hasOwnProperty.call(TW_LIGHT_TEMPS, x.temp) ? x.temp : fb.temp;
      return {
        on: typeof x.on === 'boolean' ? x.on : fb.on,
        intensity: clampNum(x.intensity, 1, 100, fb.intensity),
        height: clampNum(x.height, 60, 360, fb.height),
        softness: clampNum(x.softness, 40, 95, fb.softness),
        temp: temp,
        color: TW_LIGHT_HEX.test(x.color || '') ? x.color : fb.color,
      };
    };
    const top = one(r.top, TW_LIGHT_DEFAULT.top);
    const bottom = one(r.bottom, TW_LIGHT_DEFAULT.bottom);
    // 旧配置没有 mode：任一侧在开就落到 edge，否则 off。
    // 已删除的水墨、一烛摇红模式旧配置一律回落到 off，避免误判回天地对谈。
    const mode = (r.mode === 'ink' || r.mode === 'candle')
      ? 'off'
      : ((r.mode === 'off' || r.mode === 'edge' || r.mode === 'backdrop' ||
        r.mode === 'rain' || r.mode === 'snow' || r.mode === 'lamp' || r.mode === 'paper')
        ? r.mode
        : (((r.top && r.top.on === true) || (r.bottom && r.bottom.on === true)) ? 'edge' : 'off'));
    const bsrc = (r.backdrop && typeof r.backdrop === 'object') ? r.backdrop : {};
    const rsrc = (r.rain && typeof r.rain === 'object') ? r.rain : {};
    const nsrc = (r.snow && typeof r.snow === 'object') ? r.snow : {};
    const psrc = (r.lamp && typeof r.lamp === 'object') ? r.lamp : {};
    const paperSrc = (r.paper && typeof r.paper === 'object') ? r.paper : {};
    return {
      mode: mode,
      link: typeof r.link === 'boolean' ? r.link : TW_LIGHT_DEFAULT.link,
      followTheme: typeof r.followTheme === 'boolean' ? r.followTheme : TW_LIGHT_DEFAULT.followTheme,
      breathe: typeof r.breathe === 'boolean' ? r.breathe : TW_LIGHT_DEFAULT.breathe,
      period: clampNum(r.period, 2, 12, TW_LIGHT_DEFAULT.period),
      top: top,
      bottom: bottom,
      backdrop: {
        intensity: clampNum(bsrc.intensity, 1, 100, TW_LIGHT_BACKDROP_DEFAULT.intensity),
        density: clampNum(bsrc.density, 1, 100, TW_LIGHT_BACKDROP_DEFAULT.density),
        speed: clampNum(bsrc.speed, 4, 30, TW_LIGHT_BACKDROP_DEFAULT.speed),
        breathe: typeof bsrc.breathe === 'boolean' ? bsrc.breathe : TW_LIGHT_BACKDROP_DEFAULT.breathe,
        period: clampNum(bsrc.period, 2, 12, TW_LIGHT_BACKDROP_DEFAULT.period),
        amplitude: clampNum(bsrc.amplitude, 0, 100, TW_LIGHT_BACKDROP_DEFAULT.amplitude),
        autoPhase: typeof bsrc.autoPhase === 'boolean' ? bsrc.autoPhase : TW_LIGHT_BACKDROP_DEFAULT.autoPhase,
        phaseEvery: clampNum(bsrc.phaseEvery, 10, 120, TW_LIGHT_BACKDROP_DEFAULT.phaseEvery),
        seed: clampNum(bsrc.seed, 0, 9999, TW_LIGHT_BACKDROP_DEFAULT.seed),
        followTheme: typeof bsrc.followTheme === 'boolean' ? bsrc.followTheme : TW_LIGHT_BACKDROP_DEFAULT.followTheme,
        temp: Object.prototype.hasOwnProperty.call(TW_LIGHT_TEMPS, bsrc.temp) ? bsrc.temp : TW_LIGHT_BACKDROP_DEFAULT.temp,
        color: TW_LIGHT_HEX.test(bsrc.color || '') ? bsrc.color : TW_LIGHT_BACKDROP_DEFAULT.color,
      },
      rain: {
        intensity: clampNum(rsrc.intensity, 1, 100, TW_LIGHT_RAIN_DEFAULT.intensity),
        density: clampNum(rsrc.density, 1, 100, TW_LIGHT_RAIN_DEFAULT.density),
        length: clampNum(rsrc.length, 1, 100, TW_LIGHT_RAIN_DEFAULT.length),
        angle: clampNum(rsrc.angle, -30, 30, TW_LIGHT_RAIN_DEFAULT.angle),
        speed: clampNum(rsrc.speed, 4, 30, TW_LIGHT_RAIN_DEFAULT.speed),
        mist: clampNum(rsrc.mist, 0, 100, TW_LIGHT_RAIN_DEFAULT.mist),
        autoSeed: typeof rsrc.autoSeed === 'boolean' ? rsrc.autoSeed : TW_LIGHT_RAIN_DEFAULT.autoSeed,
        seedEvery: clampNum(rsrc.seedEvery, 10, 120, TW_LIGHT_RAIN_DEFAULT.seedEvery),
        seed: clampNum(rsrc.seed, 0, 9999, TW_LIGHT_RAIN_DEFAULT.seed),
        followTheme: typeof rsrc.followTheme === 'boolean' ? rsrc.followTheme : TW_LIGHT_RAIN_DEFAULT.followTheme,
        temp: Object.prototype.hasOwnProperty.call(TW_LIGHT_TEMPS, rsrc.temp) ? rsrc.temp : TW_LIGHT_RAIN_DEFAULT.temp,
        color: TW_LIGHT_HEX.test(rsrc.color || '') ? rsrc.color : TW_LIGHT_RAIN_DEFAULT.color,
      },
      snow: {
        intensity: clampNum(nsrc.intensity, 1, 100, TW_LIGHT_SNOW_DEFAULT.intensity),
        density: clampNum(nsrc.density, 1, 100, TW_LIGHT_SNOW_DEFAULT.density),
        size: clampNum(nsrc.size, 1, 100, TW_LIGHT_SNOW_DEFAULT.size),
        speed: clampNum(nsrc.speed, 4, 30, TW_LIGHT_SNOW_DEFAULT.speed),
        wind: clampNum(nsrc.wind, -30, 30, TW_LIGHT_SNOW_DEFAULT.wind),
        chill: clampNum(nsrc.chill, 0, 100, TW_LIGHT_SNOW_DEFAULT.chill),
        followTheme: typeof nsrc.followTheme === 'boolean' ? nsrc.followTheme : TW_LIGHT_SNOW_DEFAULT.followTheme,
        temp: Object.prototype.hasOwnProperty.call(TW_LIGHT_TEMPS, nsrc.temp) ? nsrc.temp : TW_LIGHT_SNOW_DEFAULT.temp,
        color: TW_LIGHT_HEX.test(nsrc.color || '') ? nsrc.color : TW_LIGHT_SNOW_DEFAULT.color,
      },
      lamp: {
        intensity: clampNum(psrc.intensity, 1, 100, TW_LIGHT_LAMP_DEFAULT.intensity),
        dim: clampNum(psrc.dim, 0, 60, TW_LIGHT_LAMP_DEFAULT.dim),
        temp: Object.prototype.hasOwnProperty.call(TW_LIGHT_TEMPS, psrc.temp || psrc.tone)
          ? (psrc.temp || psrc.tone) : TW_LIGHT_LAMP_DEFAULT.temp,
        color: TW_LIGHT_HEX.test(psrc.color || '') ? psrc.color : TW_LIGHT_LAMP_DEFAULT.color,
        followTheme: typeof psrc.followTheme === 'boolean' ? psrc.followTheme : TW_LIGHT_LAMP_DEFAULT.followTheme,
        width: clampNum(psrc.width, 120, 1200, TW_LIGHT_LAMP_DEFAULT.width),
        beam: clampNum(psrc.beam, 10, 100, TW_LIGHT_LAMP_DEFAULT.beam),
        reach: clampNum(psrc.reach, 20, 100, TW_LIGHT_LAMP_DEFAULT.reach),
        softness: clampNum(psrc.softness, 0, 100, TW_LIGHT_LAMP_DEFAULT.softness),
      },
      paper: {
        intensity: clampNum(paperSrc.intensity, 1, 100, TW_LIGHT_PAPER_DEFAULT.intensity),
        spread: clampNum(paperSrc.spread, 4, 30, TW_LIGHT_PAPER_DEFAULT.spread),
        boost: clampNum(paperSrc.boost, 0, 100, TW_LIGHT_PAPER_DEFAULT.boost),
        settle: clampNum(paperSrc.settle, 1, 8, TW_LIGHT_PAPER_DEFAULT.settle),
        period: clampNum(paperSrc.period, 2, 8, TW_LIGHT_PAPER_DEFAULT.period),
        dim: clampNum(paperSrc.dim, 0, 70, TW_LIGHT_PAPER_DEFAULT.dim),
        temp: Object.prototype.hasOwnProperty.call(TW_LIGHT_TEMPS, paperSrc.temp)
          ? paperSrc.temp : TW_LIGHT_PAPER_DEFAULT.temp,
        color: TW_LIGHT_HEX.test(paperSrc.color || '') ? paperSrc.color : TW_LIGHT_PAPER_DEFAULT.color,
        followTheme: typeof paperSrc.followTheme === 'boolean'
          ? paperSrc.followTheme : TW_LIGHT_PAPER_DEFAULT.followTheme,
      },
    };
  },

  _rollLightSeed(current) {
    let seed = current || 0;
    while (seed === current) seed = Math.floor(Math.random() * 9999) + 1;
    return seed;
  },

  _autoPhaseLight() {
    const b = this._light && this._light.backdrop;
    if (b && b.autoPhase) b.seed = this._rollLightSeed(b.seed);
  },

  _watchLightTheme() {
    if (this._themeObserver || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    let scheduled = false;
    let classChanged = false;
    const sync = (mutations) => {
      classChanged = classChanged || mutations.some((m) => m.attributeName === 'class');
      if (scheduled) return;
      scheduled = true;
      Promise.resolve().then(() => {
        scheduled = false;
        if (!this._light) return;
        this._applyLight();
        if (classChanged && this._lightPanel) {
          this._lightPanel.innerHTML = this._lightPanelHtml();
        }
        classChanged = false;
      });
    };
    this._themeObserver = new MutationObserver(sync);
    const targets = [
      document.documentElement,
      document.body,
      document.getElementById('bamboo-shadow-host'),
    ].filter(Boolean);
    targets.forEach((t) => this._themeObserver.observe(t, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    }));
  },

  _syncRainSeedTimer() {
    if (this._rainSeedTimer) { clearTimeout(this._rainSeedTimer); this._rainSeedTimer = null; }
    const L = this._light;
    if (!L || L.mode !== 'rain' || !L.rain.autoSeed) return;
    const period = Math.max(10, Math.min(120, L.rain.seedEvery || 45));
    this._rainSeedTimer = setTimeout(() => this._tickRainSeed(), period * 1000);
  },

  _tickRainSeed() {
    const L = this._light;
    const bd = this._lightBackdrop || (this._el && this._el.querySelector('.tw-light-backdrop'));
    if (!bd || !L || L.mode !== 'rain' || !L.rain.autoSeed) return;
    bd.style.setProperty('--tw-backdrop-fade', '0.35');
    if (this._rainSeedFadeTimer) clearTimeout(this._rainSeedFadeTimer);
    this._rainSeedFadeTimer = setTimeout(() => {
      L.rain.seed = this._rollLightSeed(L.rain.seed);
      this._applyLight();
      bd.style.setProperty('--tw-backdrop-fade', '1');
      const num = this._lightPanel && this._lightPanel.querySelector('[data-light-num="rain-seed"]');
      if (num) num.textContent = '#' + L.rain.seed;
      this._scheduleLightSave();
    }, 700);
  },

  _syncLightPhaseTimer() {
    if (this._lightPhaseTimer) { clearTimeout(this._lightPhaseTimer); this._lightPhaseTimer = null; }
    const L = this._light;
    if (!L || L.mode !== 'backdrop' || !L.backdrop.autoPhase) return;
    const period = Math.max(10, Math.min(120, L.backdrop.phaseEvery || 30));
    this._lightPhaseTimer = setTimeout(() => this._tickLightPhase(), period * 1000);
  },

  _tickLightPhase() {
    const L = this._light;
    const bd = this._lightBackdrop || (this._el && this._el.querySelector('.tw-light-backdrop'));
    if (!bd || !L || L.mode !== 'backdrop' || !L.backdrop.autoPhase) return;
    bd.style.setProperty('--tw-backdrop-fade', '0.35');
    if (this._lightPhaseFadeTimer) clearTimeout(this._lightPhaseFadeTimer);
    this._lightPhaseFadeTimer = setTimeout(() => {
      L.backdrop.seed = this._rollLightSeed(L.backdrop.seed);
      this._applyLight();
      bd.style.setProperty('--tw-backdrop-fade', '1');
      const num = this._lightPanel && this._lightPanel.querySelector('[data-light-num="backdrop-seed"]');
      if (num) num.textContent = '#' + L.backdrop.seed;
      this._scheduleLightSave();
    }, 700);
  },

  async _loadLight() {
    this._watchLightTheme();
    // 先归一化默认值，避免旧默认对象缺 density 时把 NaN 写进 CSS 变量。
    this._light = this._normalizeLight(this._light || TW_LIGHT_DEFAULT);
    this._autoPhaseLight();
    this._applyLight();
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.getSetting !== 'function') return;
    try {
      const saved = await sm.getSetting('typewriter:light');
      if (saved && typeof saved === 'object') {
        const wasInk = saved.mode === 'ink';
        this._light = this._normalizeLight(saved);
        this._autoPhaseLight();
        this._applyLight();
        if (wasInk) this._scheduleLightSave();
        if (this._lightPanel) this._lightPanel.innerHTML = this._lightPanelHtml();
      }
    } catch (_) { /* 读取失败沿用默认参数 */ }
  },

  _scheduleLightSave() {
    if (this._lightSaveTimer) clearTimeout(this._lightSaveTimer);
    this._lightSaveTimer = setTimeout(() => {
      this._lightSaveTimer = null;
      this._persistLight();
    }, 300);
  },

  async _persistLight() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.putSetting !== 'function') return;
    try { await sm.putSetting('typewriter:light', this._light); } catch (_) { /* 忽略 */ }
  },

  _toggleLightPanel() {
    if (this._lightPanel) { this._closeLightPanel(); return; }
    this._openLightPanel();
  },

  _openLightPanel() {
    if (!this._el || this._lightPanel) return;
    const panel = document.createElement('div');
    panel.className = 'tw-light-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '画中卷雨幕系统');
    panel.innerHTML = this._lightPanelHtml();
    // 画布在 pointerdown 阶段 preventDefault 启动拖拽，会抑制后续 click；
    // 因此与卡片工具栏一致，以 pointerdown 为主入口，mousedown/click 只做兜底与键盘支持。
    // 同一个控件在 pointerdown 后还会补发 mousedown/click，需去重；
    // 但不能用全局时间窗，否则快速点两个不同控件会被误吞。
    let lastKey = '';
    let lastAt = 0;
    const run = (e) => {
      const act = e.target.closest('button, [data-light-expand]');
      if (!act) return;
      const key = [
        act.dataset.lightMode, act.dataset.lightPreset,
        act.dataset.lightSwitch, act.dataset.lightExpand, act.dataset.lightTemp,
        act.dataset.lightTempValue, act.dataset.lightAct,
      ].join('|');
      const now = Date.now();
      if (key === lastKey && now - lastAt < 350) return;
      lastKey = key;
      lastAt = now;
      this._onLightClick(e);
    };
    panel.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      const act = e.target.closest('button, [data-light-expand]');
      if (!act) return;                 // 滑杆/取色器保留原生拖拽
      e.preventDefault();
      run(e);
    }, true);
    panel.addEventListener('mousedown', (e) => {
      const act = e.target.closest('button, [data-light-expand]');
      if (!act) return;
      e.preventDefault();
      e.stopPropagation();
      run(e);
    });
    panel.addEventListener('click', (e) => {
      const act = e.target.closest('button, [data-light-expand]');
      if (!act) return;
      e.preventDefault();
      e.stopPropagation();
      run(e);
    });
    panel.addEventListener('input', (e) => this._onLightInput(e));
    panel.addEventListener('keydown', (e) => {
      const head = e.target.closest && e.target.closest('[data-light-expand]');
      if (!head || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      e.stopPropagation();
      const which = head.dataset.lightExpand;
      if (Object.prototype.hasOwnProperty.call(this._lightOpen, which)) {
        this._lightOpen[which] = !this._lightOpen[which];
        panel.innerHTML = this._lightPanelHtml();
      }
    });
    this._el.appendChild(panel);
    this._lightPanel = panel;
    this._lightPanelDocHandler = (ev) => {
      const path = (ev.composedPath && ev.composedPath()) || [];
      // 面板内与光效按钮本身不算「外部」：后者要留给 click 做开/关切换，
      // 否则 pointerdown 先关、click 再开，按钮永远关不掉面板。
      const inside = path.some((n) => n && n.classList &&
        (n === panel || n.classList.contains('tw-zoom-light')));
      // 双保险：Shadow DOM 事件重定向时 composedPath 偶尔拿不到内部节点，
      // 再用指针坐标判断是否落在面板矩形内，避免「点面板被当成点外面」。
      let inRect = false;
      if (!inside && typeof ev.clientX === 'number' && typeof ev.clientY === 'number') {
        const r = panel.getBoundingClientRect();
        inRect = ev.clientX >= r.left && ev.clientX <= r.right &&
          ev.clientY >= r.top && ev.clientY <= r.bottom;
      }
      if (!inside && !inRect) this._closeLightPanel();
    };
    this._lightPanelEsc = (ev) => { if (ev.key === 'Escape') this._closeLightPanel(); };
    // 延迟挂外部关闭：避免本次点击（打开按钮）立刻把面板关掉。
    setTimeout(() => {
      if (!this._lightPanel) return;
      document.addEventListener('pointerdown', this._lightPanelDocHandler, true);
      document.addEventListener('keydown', this._lightPanelEsc, true);
    }, 0);
  },

  _closeLightPanel() {
    if (this._lightPanel) { this._lightPanel.remove(); this._lightPanel = null; }
    if (this._lightPanelDocHandler) {
      document.removeEventListener('pointerdown', this._lightPanelDocHandler, true);
      this._lightPanelDocHandler = null;
    }
    if (this._lightPanelEsc) {
      document.removeEventListener('keydown', this._lightPanelEsc, true);
      this._lightPanelEsc = null;
    }
  },

  _lightPanelHtml() {
    const L = this._light;
    const darkNow = typeof this._isDarkNow === 'function' ? this._isDarkNow() : true;
    const paperAllowed = this._mode === 'write' || this._mode === 'mindmap';
    // 便签档不再把「落笔生光」整项藏掉：照常列出，但置灰禁选，让用户知道这个能力存在、只是不在本档生效。
    const modes = TW_LIGHT_MODES.filter(([id]) => id !== 'off').map(([id, label]) => {
      const disabled = (!!TW_LIGHT_DARK_ONLY_TITLE[id] && !darkNow) || (id === 'paper' && !paperAllowed);
      const disabledTitle = TW_LIGHT_DARK_ONLY_TITLE[id] || '';
      return '<button type="button" class="tw-light-mode' + (L.mode === id ? ' on' : '') +
        (disabled ? ' is-disabled' : '') + '" data-light-mode="' + id + '"' +
        (disabled ? ' disabled aria-disabled="true" title="' + disabledTitle + '"' : '') + '>' +
        '<span class="tw-light-mode-name">' + label + '</span>' +
        '</button>';
    }).join('');
    const body = L.mode === 'edge'
      ? this._lightEdgeHtml()
      : (L.mode === 'backdrop' ? this._lightBackdropHtml()
        : (L.mode === 'rain' ? this._lightRainHtml()
          : (L.mode === 'snow' ? this._lightSnowHtml()
            : (L.mode === 'lamp' ? this._lightLampHtml()
              : (L.mode === 'paper' && paperAllowed ? this._lightPaperHtml() : '')))));
    return '<p class="tw-light-system-title">画中卷意境系统</p>' +
      '<div class="tw-light-mode-head">' +
        '<span class="tw-light-mode-label">模式</span>' +
        '<button type="button" class="tw-light-mode-off' + (L.mode === 'off' ? ' on' : '') +
        '" data-light-mode="off">关闭</button>' +
      '</div>' +
      '<div class="tw-light-mode-grid" role="group" aria-label="光效模式">' + modes + '</div>' +
      body;
  },

  _lightEdgeHtml() {
    const L = this._light;
    const breathe = L.breathe
      ? this._lightRow('呼吸周期', 'period', L.period, 's', [2, 12, 1])
      : '';
    const colors = L.followTheme
      ? ''
      : this._lightSwatchesHtml('top', '顶光', '顶光色') +
        (L.link ? '' : this._lightSwatchesHtml('bottom', '底光', '底光色'));
    return this._lightSection('光色',
        this._lightFollowThemeHtml('edge', L.followTheme, '天地对谈') + colors) +
      this._lightSection('形态',
        '<div class="tw-light-link-row"><span class="tw-light-label">顶底联动</span>' +
        this._lightSwitchHtml('link', L.link, '顶底联动') + '</div>' +
        this._lightCardHtml('top', '顶光') +
        (L.link ? this._lightLinkedCardHtml('bottom', '底光') : this._lightCardHtml('bottom', '底光'))) +
      this._lightSection('运动',
        '<div class="tw-light-row tw-light-switch-row"><span class="tw-light-sub">呼吸光</span>' +
        this._lightSwitchHtml('breathe', L.breathe, '呼吸光') + '</div>' + breathe) +
      this._lightFooter(this._lightResetHtml('edge'),
        '顶光与底光独立开关；亮度最低 1%，关闭请关掉对应开关。');
  },

  _lightRow(label, key, value, unit, range) {
    return '<div class="display-section-label"><span>' + label + '</span></div>' +
      '<div class="display-slider-row">' +
      '<input class="tw-light-range display-slider" type="range" min="' + range[0] + '" max="' + range[1] +
      '" step="' + range[2] + '" value="' + value +
      '" data-light-range="' + key + '" aria-label="' + label + '">' +
      '<span class="display-value-label" data-light-num="' + key + '">' + value + unit + '</span>' +
      '</div>';
  },

  _lightSection(title, body) {
    return '<section class="tw-light-section"><div class="tw-light-section-title">' + title +
      '</div>' + body + '</section>';
  },

  _lightFooter(body, hint) {
    return '<section class="tw-light-section tw-light-section-footer">' + body +
      '<p class="tw-light-hint">' + hint + '</p></section>';
  },

  _lightFollowThemeHtml(mode, on, label) {
    return '<div class="tw-light-row tw-light-switch-row"><span class="tw-light-sub">跟随主题色</span>' +
      this._lightSwitchHtml(mode + '-follow-theme', on, label + '跟随主题色') + '</div>';
  },

  /** 按灯口宽度与光锥宽度重画 SVG 梯形（替代 CSS clip-path）。 */
  _syncLampCone() {
    const path = this._lightLampCone && this._lightLampCone.querySelector('.tw-lamp-cone-path');
    if (!path || !this._light || !this._light.lamp) return;
    const p = this._light.lamp;
    const geom = twLampGeom(p);
    const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1200;
    const rect = this._lightLampCone.getBoundingClientRect
      ? this._lightLampCone.getBoundingClientRect() : null;
    const coneW = (rect && rect.width > 2)
      ? rect.width
      : Math.min(
        vw * 0.92,
        Math.max(360 + p.beam * 9.5, geom.mouth * 1.25)
      );
    const topHalf = geom.topHalf;
    const a = Math.min(49, Math.max(1, topHalf / coneW * 100));
    path.setAttribute('d',
      'M ' + (50 - a).toFixed(2) + ' 0 L ' + (50 + a).toFixed(2) + ' 0 L 100 100 L 0 100 Z');
  },

  _syncLampDim() {
    if (!this._lightLampDim || !this._el || !this._light) return;
    const path = this._lightLampDim.querySelector('.tw-lamp-dim-path');
    const p = this._light.lamp;
    if (!path || !p) return;
    const w = this._el.clientWidth || 0;
    const h = this._el.clientHeight || 0;
    if (w < 2 || h < 2) return;
    const rootRect = this._el.getBoundingClientRect();
    const coneRect = this._lightLampCone ? this._lightLampCone.getBoundingClientRect() : null;
    const hasConeRect = !!(coneRect && coneRect.width > 2 && rootRect.width > 2);
    const computed = typeof getComputedStyle === 'function' ? getComputedStyle(this._el) : null;
    const geom = twLampGeom(p);
    const coneW = hasConeRect
      ? coneRect.width
      : Math.min(
        w * 0.92,
        parseFloat(computed && computed.getPropertyValue('--tw-lamp-cone-width')) ||
          Math.max(360 + p.beam * 9.5, geom.mouth * 1.25)
      );
    const topHalf = geom.topHalf;
    const pctX = (px) => px / w * 100;
    const pctY = (px) => px / h * 100;
    // 数值一律到拼接时才格式化：pctX/pctY 若返回 toFixed 字符串，
    // centerPct + pctX(...) 会变成字符串拼接（"50.00-1.83"），拼出非法 SVG path。
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const fmt = (v) => clamp(v, -1000, 1000).toFixed(2);
    const centerPct = hasConeRect
      ? clamp(((coneRect.left - rootRect.left) + coneRect.width / 2) / w * 100, -50, 150)
      : 50;
    const topY = hasConeRect ? (coneRect.top - rootRect.top) : 86;
    const reachPx = (typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : h) * p.reach / 100;
    const bottomY = hasConeRect ? topY + coneRect.height : Math.min(h, topY + reachPx);
    const lt = centerPct - pctX(topHalf);
    const rt = centerPct + pctX(topHalf);
    const lb = centerPct - pctX(coneW / 2);
    const rb = centerPct + pctX(coneW / 2);
    const d = 'M0 0H100V100H0Z' +
      ' M' + fmt(lt) + ' ' + fmt(pctY(topY)) +
      'L' + fmt(rt) + ' ' + fmt(pctY(topY)) +
      'L' + fmt(rb) + ' ' + fmt(pctY(bottomY)) +
      'L' + fmt(lb) + ' ' + fmt(pctY(bottomY)) + 'Z';
    path.setAttribute('d', d);
  },

  _nudgeLampCap(kind, dir) {
    if (!this._light || this._light.mode !== 'lamp') return;
    const p = this._light.lamp;
    if (kind === 'beam') {
      p.beam = Math.max(10, Math.min(100, p.beam + dir * 2));
      this._applyLight();
      this._syncLampPanelValue('lamp-beam', p.beam, '°');
    } else {
      p.intensity = Math.max(1, Math.min(100, p.intensity + dir * 5));
      this._applyLight();
      this._syncLampPanelValue('lamp-intensity', p.intensity, '%');
    }
    this._scheduleLightSave();
  },

  _syncLampPanelValue(key, value, unit) {
    if (!this._lightPanel) return;
    const num = this._lightPanel.querySelector('[data-light-num="' + key + '"]');
    const range = this._lightPanel.querySelector('[data-light-range="' + key + '"]');
    if (num) num.textContent = value + unit;
    if (range) range.value = value;
  },

  _lightLampHtml() {
    const p = this._light.lamp;
    const paused = typeof this._isDarkNow === 'function' && !this._isDarkNow();
    const colors = p.followTheme ? '' : this._lightSwatchesHtml('lamp', '台灯');
    return (paused ? '<p class="tw-light-hint">亮色模式下台灯已暂停；切换暗色后自动恢复。</p>' : '') +
      this._lightSection('光色',
        this._lightRow('光线亮度', 'lamp-intensity', p.intensity, '%', [1, 100, 1]) +
        this._lightRow('环境压暗', 'lamp-dim', p.dim, '%', [0, 60, 1]) +
        this._lightFollowThemeHtml('lamp', p.followTheme, '独照一隅') +
        colors) +
      this._lightSection('形态',
        this._lightRow('灯具宽度', 'lamp-width', p.width, 'px', [120, 1200, 10]) +
        this._lightRow('光锥角度', 'lamp-beam', p.beam, '°', [10, 100, 1]) +
        this._lightRow('投射距离', 'lamp-reach', p.reach, '%', [20, 100, 5]) +
        this._lightRow('光线柔度', 'lamp-softness', p.softness, '%', [0, 100, 1])) +
      this._lightFooter(this._lightResetHtml('lamp'),
        '灯体在工具条下方，光锥向下铺开；独照一隅与其它模式互斥。');
  },

  _lightPaperHtml() {
    const p = this._light.paper;
    const paused = typeof this._isDarkNow === 'function' && !this._isDarkNow();
    const colors = p.followTheme ? '' : this._lightSwatchesHtml('paper', '纸上光');
    return (paused ? '<p class="tw-light-hint">亮色模式下落笔生光已暂停；切换暗色后自动恢复。</p>' : '') +
      this._lightSection('光色',
        this._lightRow('辉光亮度', 'paper-intensity', p.intensity, '%', [1, 100, 1]) +
        this._lightRow('环境压暗', 'paper-dim', p.dim, '%', [0, 70, 1]) +
        this._lightFollowThemeHtml('paper', p.followTheme, '落笔生光') +
        colors) +
      this._lightSection('形态',
        this._lightRow('外扩距离', 'paper-spread', p.spread, 'px', [4, 30, 1])) +
      this._lightSection('书写',
        this._lightRow('呼吸增幅', 'paper-boost', p.boost, '%', [0, 100, 1]) +
        this._lightRow('呼吸周期', 'paper-period', p.period, 's', [2, 8, 1]) +
        this._lightRow('余晖时长', 'paper-settle', p.settle, 's', [1, 8, 1])) +
      this._lightFooter(this._lightResetHtml('paper'),
        '辉光贴合当前卡片/子弹轮廓；环境压暗只影响背景。落笔生光仅暗色写作档与思维子弹档可用。');
  },

  _lightSnowHtml() {
    const n = this._light.snow;
    const paused = typeof this._isDarkNow === 'function' && !this._isDarkNow();
    return (paused ? '<p class="tw-light-hint">亮色模式下雪落轻叹已暂停；切换暗色后自动恢复。</p>' : '') +
      this._lightSection('光色',
        this._lightRow('亮度', 'snow-intensity', n.intensity, '%', [1, 100, 1]) +
        this._lightFollowThemeHtml('snow', n.followTheme, '雪落轻叹') +
        (n.followTheme ? '' : this._lightSwatchesHtml('snow', '雪落轻叹'))) +
      this._lightSection('形态',
        this._lightRow('雪量', 'snow-density', n.density, '%', [1, 100, 1]) +
        this._lightRow('雪粒大小', 'snow-size', n.size, '%', [1, 100, 1]) +
        this._lightRow('寒意', 'snow-chill', n.chill, '%', [0, 100, 1])) +
      this._lightSection('运动',
        this._lightRow('飘落速度', 'snow-speed', n.speed, 's', [4, 30, 1]) +
        this._lightRow('风偏', 'snow-wind', n.wind, '°', [-30, 30, 1])) +
      this._lightFooter(this._lightResetHtml('snow'),
        '雪粒缓慢飘落并左右微摆；雪落轻叹与其它模式互斥。');
  },

  _lightRainHtml() {
    const r = this._light.rain;
    const seedEvery = r.autoSeed
      ? this._lightRow('换幕间隔', 'rain-seed-every', r.seedEvery, 's', [10, 120, 5])
      : '';
    const paused = typeof this._isDarkNow === 'function' && !this._isDarkNow();
    return (paused ? '<p class="tw-light-hint">亮色模式下江南烟雨已暂停；切换暗色后自动恢复。</p>' : '') +
      this._lightSection('光色',
        this._lightRow('亮度', 'rain-intensity', r.intensity, '%', [1, 100, 1]) +
        this._lightFollowThemeHtml('rain', r.followTheme, '江南烟雨') +
        (r.followTheme ? '' : this._lightSwatchesHtml('rain', '烟雨'))) +
      this._lightSection('形态',
        this._lightRow('雨密度', 'rain-density', r.density, '%', [1, 100, 1]) +
        this._lightRow('雨线长度', 'rain-length', r.length, '%', [1, 100, 1]) +
        this._lightRow('雨线角度', 'rain-angle', r.angle, '°', [-30, 30, 1]) +
        this._lightRow('雾浓度', 'rain-mist', r.mist, '%', [0, 100, 1])) +
      this._lightSection('运动',
        this._lightRow('下落速度', 'rain-speed', r.speed, 's', [4, 30, 1]) +
        '<div class="tw-light-row tw-light-switch-row"><span class="tw-light-sub">自动换幕</span>' +
        this._lightSwitchHtml('rain-auto-seed', r.autoSeed, '自动换雨幕') + '</div>' +
        seedEvery +
        '<div class="tw-light-row tw-light-row-sub"><span>雨幕编号</span>' +
        '<span class="tw-light-num" data-light-num="rain-seed">#' + r.seed + '</span></div>' +
        '<button type="button" class="tw-light-shuffle" data-light-rain-shuffle>换一场雨</button>') +
      this._lightFooter(this._lightResetHtml('rain'),
        '密度与雾浓度决定画面氛围；江南烟雨与其它模式互斥。');
  },

  _lightBackdropHtml() {
    const b = this._light.backdrop;
    const breathe = b.breathe
      ? this._lightRow('呼吸周期', 'backdrop-period', b.period, 's', [2, 12, 1]) +
        this._lightRow('呼吸幅度', 'backdrop-amplitude', b.amplitude, '%', [0, 100, 1])
      : '';
    const phaseEvery = b.autoPhase
      ? this._lightRow('换位间隔', 'backdrop-phase-every', b.phaseEvery, 's', [10, 120, 5])
      : '';
    const paused = typeof this._isDarkNow === 'function' && !this._isDarkNow();
    return (paused ? '<p class="tw-light-hint">亮色模式下曲径通幽已暂停；切换暗色后自动恢复。</p>' : '') +
      this._lightSection('光色',
        this._lightRow('亮度', 'backdrop-intensity', b.intensity, '%', [1, 100, 1]) +
        this._lightFollowThemeHtml('backdrop', b.followTheme, '曲径通幽') +
        (b.followTheme ? '' : this._lightSwatchesHtml('backdrop', '曲径通幽'))) +
      this._lightSection('形态',
        this._lightRow('水波密度', 'backdrop-density', b.density, '%', [1, 100, 1])) +
      this._lightSection('运动',
        this._lightRow('流动速度', 'backdrop-speed', b.speed, 's', [4, 30, 1]) +
        '<div class="tw-light-row tw-light-switch-row"><span class="tw-light-sub">明暗呼吸</span>' +
        this._lightSwitchHtml('backdrop-breathe', b.breathe, '曲径通幽暗呼吸') + '</div>' +
        breathe +
        '<div class="tw-light-row tw-light-switch-row"><span class="tw-light-sub">自动换位置</span>' +
        this._lightSwitchHtml('backdrop-auto-phase', b.autoPhase, '自动随机水波位置') + '</div>' +
        phaseEvery +
        '<div class="tw-light-row tw-light-row-sub"><span>水波位置</span>' +
        '<span class="tw-light-num" data-light-num="backdrop-seed">#' + b.seed + '</span></div>' +
        '<button type="button" class="tw-light-shuffle" data-light-shuffle="backdrop">换个位置</button>') +
      this._lightFooter(this._lightResetHtml('backdrop'),
        '密度控水纹粗细；呼吸与换位只改变明暗和位置。曲径通幽与天地对谈互斥。');
  },

  _lightSwatchesHtml(target, label, caption) {
    const s = target === 'backdrop' ? this._light.backdrop : this._light[target];
    const swatches = ['warm', 'neutral', 'cool', 'accent'].map((id) =>
      '<button type="button" class="tw-light-swatch' + (s.temp === id ? ' on' : '') +
      '" data-light-temp="' + target + '" data-light-temp-value="' + id +
      '" style="background:' + this._lightSwatchColor(id) + '" aria-label="' + label + '光色：' +
      TW_LIGHT_TEMPS[id].label + '"></button>').join('');
    const captionHtml = caption
      ? '<div class="tw-light-row tw-light-row-sub"><span>' + caption + '</span></div>'
      : '';
    return captionHtml +
      '<div class="tw-light-swatches">' + swatches +
      '<input type="color" class="tw-light-color' + (s.temp === 'custom' ? ' on' : '') +
      '" data-light-color="' + target + '" value="' + s.color + '" aria-label="' + label + '自定义光色"></div>';
  },

  _lightCardHtml(which, label) {
    const s = this._light[which];
    const open = !!this._lightOpen[which];
    return '<div class="tw-light-card' + (s.on ? '' : ' is-off') + '">' +
      '<div class="tw-light-card-head" data-light-expand="' + which + '" role="button" tabindex="0" aria-expanded="' +
      (open ? 'true' : 'false') + '">' +
      '<span class="tw-light-dot" data-light-dot="' + which + '" style="' + this._lightDotStyle(which) + '"></span>' +
      '<span class="tw-light-card-name">' + label + '</span>' +
      '<span class="tw-light-card-sum" data-light-summary="' + which + '">' + this._lightSummary(which) + '</span>' +
      this._lightSwitchHtml(which, s.on, label + '开关') +
      '<span class="tw-light-chevron" aria-hidden="true">' + (open ? '▴' : '▾') + '</span></div>' +
      (open ? '<div class="tw-light-card-body">' + this._lightControlsHtml(which, label) + '</div>' : '') +
      '</div>';
  },

  _lightLinkedCardHtml(which, label) {
    return '<div class="tw-light-card is-linked">' +
      '<div class="tw-light-card-head">' +
      '<span class="tw-light-dot" data-light-dot="' + which + '" style="' + this._lightDotStyle(which) + '"></span>' +
      '<span class="tw-light-card-name">' + label + '</span>' +
      '<span class="tw-light-card-sum">跟随顶光</span></div></div>';
  },

  _lightControlsHtml(which, label) {
    const s = this._light[which];
    return this._lightRow('亮度', which + '-intensity', s.intensity, '%', [1, 100, 1]) +
      this._lightRow('高度', which + '-height', s.height, 'px', [60, 360, 10]) +
      this._lightRow('柔和度', which + '-softness', s.softness, '%', [40, 95, 1]);
  },

  _lightResetHtml(mode) {
    const label = mode === 'edge' ? '天地对谈'
      : (mode === 'rain' ? '江南烟雨'
        : (mode === 'snow' ? '雪落轻叹'
          : (mode === 'lamp' ? '独照一隅'
            : (mode === 'paper' ? '落笔生光' : '曲径通幽'))));
    return '<button type="button" class="tw-light-reset" data-light-reset="' + mode +
      '" aria-label="恢复' + label + '默认参数">恢复默认</button>';
  },

  _lightSwatchColor(id) {
    if (id === 'accent') return 'rgb(var(--primary-rgb))';
    const t = TW_LIGHT_TEMPS[id];
    return (t && t.hex) || '#e0a35c';
  },

  _lightDotStyle(which) {
    const s = this._light[which];
    const t = TW_LIGHT_TEMPS[s.temp];
    const color = s.temp === 'custom'
      ? s.color
      : (s.temp === 'accent' ? 'rgb(var(--primary-rgb))' : ((t && t.hex) || '#e0a35c'));
    return 'background:' + color + ';';
  },

  _lightSummary(which) {
    const s = this._light[which];
    return s.on ? (s.intensity + '% · ' + s.height + 'px') : '已关闭';
  },

  _lightSwitchHtml(kind, on, label) {
    return '<button type="button" class="tw-light-switch" role="switch" aria-checked="' +
      (on ? 'true' : 'false') + '" data-light-switch="' + kind + '" aria-label="' + label + '">' +
      '<span class="tw-light-switch-track"><span class="tw-light-switch-knob"></span></span></button>';
  },

  _onLightClick(e) {
    const target = e.target;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };

    const rainShuffle = target.closest('[data-light-rain-shuffle]');
    if (rainShuffle) {
      stop();
      this._light.rain.seed = this._rollLightSeed(this._light.rain.seed);
      this._applyLight();
      this._scheduleLightSave();
      if (this._lightPanel) {
        const num = this._lightPanel.querySelector('[data-light-num="rain-seed"]');
        if (num) num.textContent = '#' + this._light.rain.seed;
      }
      return;
    }

    const shuffle = target.closest('[data-light-shuffle]');
    if (shuffle) {
      stop();
      this._light.backdrop.seed = this._rollLightSeed(this._light.backdrop.seed);
      this._applyLight();
      this._scheduleLightSave();
      if (this._lightPanel) this._lightPanel.innerHTML = this._lightPanelHtml();
      return;
    }

    const reset = target.closest('[data-light-reset]');
    if (reset) {
      stop();
      const mode = reset.dataset.lightReset;
      if (mode === 'edge') {
        const d = TW_LIGHT_DEFAULT;
        this._light.link = d.link;
        this._light.followTheme = d.followTheme;
        this._light.breathe = d.breathe;
        this._light.period = d.period;
        this._light.top = JSON.parse(JSON.stringify(d.top));
        this._light.bottom = JSON.parse(JSON.stringify(d.bottom));
      } else if (mode === 'backdrop') {
        this._light.backdrop = JSON.parse(JSON.stringify(TW_LIGHT_BACKDROP_DEFAULT));
      } else if (mode === 'rain') {
        this._light.rain = JSON.parse(JSON.stringify(TW_LIGHT_RAIN_DEFAULT));
      } else if (mode === 'snow') {
        this._light.snow = JSON.parse(JSON.stringify(TW_LIGHT_SNOW_DEFAULT));
      } else if (mode === 'lamp') {
        this._light.lamp = JSON.parse(JSON.stringify(TW_LIGHT_LAMP_DEFAULT));
      } else if (mode === 'paper') {
        this._light.paper = JSON.parse(JSON.stringify(TW_LIGHT_PAPER_DEFAULT));
      }
      this._applyLight();
      this._scheduleLightSave();
      if (this._lightPanel) this._lightPanel.innerHTML = this._lightPanelHtml();
      return;
    }

    const sw = target.closest('[data-light-switch]');
    if (sw) {
      stop();
      const kind = sw.dataset.lightSwitch;
      if (kind === 'link') {
        this._light.link = !this._light.link;
        if (this._light.link) this._light.bottom = Object.assign({}, this._light.top);
      } else if (kind === 'breathe') {
        this._light.breathe = !this._light.breathe;
      } else if (kind === 'backdrop-breathe') {
        this._light.backdrop.breathe = !this._light.backdrop.breathe;
      } else if (/^(edge|backdrop|rain|snow|lamp|paper)-follow-theme$/.test(kind)) {
        const mode = kind.split('-')[0];
        const cfg = mode === 'edge' ? this._light : this._light[mode];
        cfg.followTheme = !cfg.followTheme;
      } else if (kind === 'rain-auto-seed') {
        const was = this._light.rain.autoSeed;
        this._light.rain.autoSeed = !was;
        if (!was) this._light.rain.seed = this._rollLightSeed(this._light.rain.seed);
        else if (!this._light.rain.seed) this._light.rain.seed = this._rollLightSeed(0);
      } else if (kind === 'backdrop-auto-phase') {
        const was = this._light.backdrop.autoPhase;
        this._light.backdrop.autoPhase = !was;
        if (!was) this._light.backdrop.seed = this._rollLightSeed(this._light.backdrop.seed);
        else if (!this._light.backdrop.seed) this._light.backdrop.seed = this._rollLightSeed(0);
      } else if (this._light[kind]) {
        this._light[kind].on = !this._light[kind].on;
        if (this._light.link) this._light[kind === 'top' ? 'bottom' : 'top'].on = this._light[kind].on;
      }
      this._applyLight();
      this._scheduleLightSave();
      if (this._lightPanel) this._lightPanel.innerHTML = this._lightPanelHtml();
      return;
    }

    const head = target.closest('[data-light-expand]');
    if (head) {
      stop();
      const which = head.dataset.lightExpand;
      if (Object.prototype.hasOwnProperty.call(this._lightOpen, which)) {
        this._lightOpen[which] = !this._lightOpen[which];
        if (this._lightPanel) this._lightPanel.innerHTML = this._lightPanelHtml();
      }
      return;
    }

    const modeBtn = target.closest('[data-light-mode]');
    if (modeBtn) {
      stop();
      const mode = modeBtn.dataset.lightMode;
      if (mode === 'off' || mode === 'edge' || mode === 'backdrop' || mode === 'rain' ||
          mode === 'snow' || mode === 'lamp' || mode === 'paper') {
        if (mode === 'paper' && this._mode !== 'write' && this._mode !== 'mindmap') {
          if (typeof this._showScreenMsg === 'function') this._showScreenMsg('落笔生光仅写作档与思维子弹档可用', 1600);
          return;
        }
        if (TW_LIGHT_DARK_ONLY_TITLE[mode] &&
            typeof this._isDarkNow === 'function' && !this._isDarkNow()) {
          if (typeof this._showScreenMsg === 'function') {
            this._showScreenMsg(TW_LIGHT_DARK_ONLY_TITLE[mode], 1600);
          }
          return;
        }
        const prevMode = this._light.mode;
        if (mode === 'backdrop' && prevMode !== mode && this._light.backdrop.autoPhase) {
          this._light.backdrop.seed = this._rollLightSeed(this._light.backdrop.seed);
        }
        this._light.mode = mode;
        this._applyLight();
        this._scheduleLightSave();
        if (this._lightPanel) this._lightPanel.innerHTML = this._lightPanelHtml();
      }
      return;
    }

    const btn = target.closest('button');
    if (!btn || !btn.dataset) return;
    stop();
    const which = btn.dataset.lightTemp;
    const temp = btn.dataset.lightTempValue;
    if (!which || !TW_LIGHT_TEMPS[temp] || temp === 'custom') return;
    if (which === 'backdrop' || which === 'rain' || which === 'snow' || which === 'paper') {
      const cfg = this._light[which];
      cfg.temp = temp;
      cfg.color = TW_LIGHT_TEMPS[temp].hex || cfg.color;
    } else if (this._light[which]) {
      const other = which === 'top' ? 'bottom' : 'top';
      this._light[which].temp = temp;
      this._light[which].color = TW_LIGHT_TEMPS[temp].hex || this._light[which].color;
      if (this._light.link && (which === 'top' || which === 'bottom')) {
        this._light[other].temp = this._light[which].temp;
        this._light[other].color = this._light[which].color;
      }
    }
    this._applyLight();
    this._scheduleLightSave();
    if (this._lightPanel) this._lightPanel.innerHTML = this._lightPanelHtml();
  },

  _onLightInput(e) {
    const picker = e.target.closest('[data-light-color]');
    if (picker) {
      const which = picker.dataset.lightColor;
      if (!TW_LIGHT_HEX.test(picker.value || '')) return;
      if (which === 'backdrop' || which === 'rain') {
        this._light[which].color = picker.value;
        this._light[which].temp = 'custom';
        this._applyLight();
        this._scheduleLightSave();
        return;
      }
      if (!this._light[which]) return;
      this._light[which].color = picker.value;
      this._light[which].temp = 'custom';
      if (this._light.link && (which === 'top' || which === 'bottom')) {
        const other = which === 'top' ? 'bottom' : 'top';
        this._light[other].color = picker.value;
        this._light[other].temp = 'custom';
      }
      this._syncLightCard(which);
      if (this._light.link) this._syncLightCard(which === 'top' ? 'bottom' : 'top');
      this._applyLight();
      this._scheduleLightSave();
      return;
    }
    const range = e.target.closest('[data-light-range]');
    if (!range) return;
    if (range.dataset.lightRange === 'period') {
      const v = Number(range.value);
      this._light.period = Number.isFinite(v) ? Math.max(2, Math.min(12, Math.round(v))) : this._light.period;
      const num = this._lightPanel && this._lightPanel.querySelector('[data-light-num="period"]');
      if (num) num.textContent = this._light.period + 's';
      this._applyLight();
      this._scheduleLightSave();
      return;
    }
    const raw = String(range.dataset.lightRange || '');
    if (raw === 'lamp-intensity' || raw === 'lamp-dim' || raw === 'lamp-width' ||
        raw === 'lamp-beam' || raw === 'lamp-reach' || raw === 'lamp-softness') {
      const key = raw.slice('lamp-'.length);
      const v = Number(range.value);
      const bounds = {
        intensity: [1, 100], dim: [0, 60], width: [120, 1200], beam: [10, 100], reach: [20, 100],
        softness: [0, 100],
      };
      const pair = bounds[key] || [1, 100];
      this._light.lamp[key] = Number.isFinite(v)
        ? Math.max(pair[0], Math.min(pair[1], Math.round(v)))
        : this._light.lamp[key];
      const num = this._lightPanel && this._lightPanel.querySelector('[data-light-num="' + raw + '"]');
      const unit = key === 'width' ? 'px' : (key === 'period' ? 's'
        : (['intensity', 'dim', 'reach', 'softness', 'amplitude'].indexOf(key) >= 0 ? '%' : '°'));
      if (num) num.textContent = this._light.lamp[key] + unit;
      this._applyLight();
      this._scheduleLightSave();
      return;
    }
    if (raw === 'paper-intensity' || raw === 'paper-dim' || raw === 'paper-spread' ||
        raw === 'paper-boost' || raw === 'paper-period' || raw === 'paper-settle') {
      const key = raw.slice('paper-'.length);
      const v = Number(range.value);
      const bounds = {
        intensity: [1, 100], dim: [0, 70], spread: [4, 30], boost: [0, 100],
        period: [2, 8], settle: [1, 8],
      };
      const pair = bounds[key];
      if (!pair) return;
      this._light.paper[key] = Number.isFinite(v)
        ? Math.max(pair[0], Math.min(pair[1], Math.round(v))) : this._light.paper[key];
      const num = this._lightPanel && this._lightPanel.querySelector('[data-light-num="' + raw + '"]');
      const unit = key === 'spread' ? 'px'
        : (key === 'settle' || key === 'period' ? 's' : '%');
      if (num) num.textContent = this._light.paper[key] + unit;
      this._applyLight();
      this._scheduleLightSave();
      return;
    }
    if (raw === 'snow-intensity' || raw === 'snow-density' || raw === 'snow-size' ||
        raw === 'snow-speed' || raw === 'snow-wind' || raw === 'snow-chill') {
      const key = raw.slice('snow-'.length);
      const v = Number(range.value);
      const clamp = key === 'speed'
        ? (n) => Math.max(4, Math.min(30, n))
        : (key === 'wind'
          ? (n) => Math.max(-30, Math.min(30, n))
          : (key === 'chill'
            ? (n) => Math.max(0, Math.min(100, n))
            : (n) => Math.max(1, Math.min(100, n))));
      this._light.snow[key] = Number.isFinite(v) ? clamp(Math.round(v)) : this._light.snow[key];
      const num = this._lightPanel && this._lightPanel.querySelector('[data-light-num="' + raw + '"]');
      const unit = key === 'speed' ? 's' : (key === 'wind' ? '°' : '%');
      if (num) num.textContent = this._light.snow[key] + unit;
      this._applyLight();
      this._scheduleLightSave();
      return;
    }
    if (raw === 'rain-intensity' || raw === 'rain-density' || raw === 'rain-length' ||
        raw === 'rain-angle' || raw === 'rain-speed' || raw === 'rain-mist' ||
        raw === 'rain-seed-every') {
      const key = raw === 'rain-seed-every' ? 'seedEvery' : raw.slice('rain-'.length);
      const v = Number(range.value);
      const clamp = key === 'speed'
        ? (n) => Math.max(4, Math.min(30, n))
        : (key === 'angle'
          ? (n) => Math.max(-30, Math.min(30, n))
          : (key === 'seedEvery'
            ? (n) => Math.max(10, Math.min(120, n))
            : (key === 'mist'
            ? (n) => Math.max(0, Math.min(100, n))
            : (n) => Math.max(1, Math.min(100, n)))));
      this._light.rain[key] = Number.isFinite(v) ? clamp(Math.round(v)) : this._light.rain[key];
      const num = this._lightPanel && this._lightPanel.querySelector('[data-light-num="' + raw + '"]');
      const unit = (key === 'speed' || key === 'seedEvery') ? 's' : (key === 'angle' ? '°' : '%');
      if (num) num.textContent = this._light.rain[key] + unit;
      this._applyLight();
      this._scheduleLightSave();
      return;
    }
    if (raw === 'backdrop-intensity' || raw === 'backdrop-density' ||
        raw === 'backdrop-speed' || raw === 'backdrop-period' ||
        raw === 'backdrop-amplitude' || raw === 'backdrop-phase-every') {
      const key = raw === 'backdrop-phase-every' ? 'phaseEvery' : raw.slice('backdrop-'.length);
      const v = Number(range.value);
      const clamp = key === 'speed'
        ? (n) => Math.max(4, Math.min(30, n))
        : (key === 'period'
          ? (n) => Math.max(2, Math.min(12, n))
          : (key === 'amplitude'
            ? (n) => Math.max(0, Math.min(100, n))
            : (key === 'phaseEvery'
              ? (n) => Math.max(10, Math.min(120, n))
              : (n) => Math.max(1, Math.min(100, n)))));
      this._light.backdrop[key] = Number.isFinite(v) ? clamp(Math.round(v)) : this._light.backdrop[key];
      const num = this._lightPanel && this._lightPanel.querySelector('[data-light-num="' + raw + '"]');
      const unit = (key === 'speed' || key === 'period' || key === 'phaseEvery') ? 's' : '%';
      if (num) num.textContent = this._light.backdrop[key] + unit;
      this._applyLight();
      this._scheduleLightSave();
      return;
    }
    const parts = String(range.dataset.lightRange || '').split('-');
    const which = parts[0];
    const key = parts[1];
    if (!this._light[which] ||
        (key !== 'intensity' && key !== 'height' && key !== 'softness')) return;
    const val = Number(range.value);
    const clamp = key === 'intensity'
      ? (n) => Math.max(1, Math.min(100, n))
      : (key === 'height'
        ? (n) => Math.max(60, Math.min(360, n))
        : (n) => Math.max(40, Math.min(95, n)));
    this._light[which][key] = Number.isFinite(val) ? clamp(Math.round(val)) : this._light[which][key];
    if (this._light.link) this._light[which === 'top' ? 'bottom' : 'top'][key] = this._light[which][key];
    this._syncLightNumbers();
    this._applyLight();
    this._scheduleLightSave();
  },

  /** 拖动滑杆时只改数字、摘要与色点，不重建面板（否则拖到一半控件被换掉）。 */
  _syncLightNumbers() {
    if (!this._lightPanel) return;
    ['top', 'bottom'].forEach((which) => {
      ['intensity', 'height', 'softness'].forEach((key) => {
        const v = this._light[which][key];
        const num = this._lightPanel.querySelector('[data-light-num="' + which + '-' + key + '"]');
        if (num) num.textContent = key === 'height' ? v + 'px' : v + '%';
        const range = this._lightPanel.querySelector('[data-light-range="' + which + '-' + key + '"]');
        if (range && Number(range.value) !== v) range.value = v;
      });
      this._syncLightCard(which);
    });
  },

  /** 卡片头部的摘要与色点：滑杆/取色器变化时原地更新，不重建面板。 */
  _syncLightCard(which) {
    if (!this._lightPanel) return;
    const dot = this._lightPanel.querySelector('[data-light-dot="' + which + '"]');
    if (dot) dot.setAttribute('style', this._lightDotStyle(which));
    const sum = this._lightPanel.querySelector('[data-light-summary="' + which + '"]');
    if (sum) sum.textContent = this._lightSummary(which);
    const card = dot && dot.closest('.tw-light-card');
    if (card) card.classList.toggle('is-off', !this._light[which].on);
  },

  /** 缩放变化后刷新外围圆钮尺寸（圆钮不应随画布一起变大变小） */
  _refreshKnobs() {
    if (!this._el) return;
    this._el.querySelectorAll('.tw-card-rotate, .tw-card-link').forEach((k) => this._applyKnobSize(k));
  },

  /** 缩放变化后同步两条缩放控件（便签/写作那条 + 导图那条）的百分比与开关高亮 */
  _syncZoomUI() {
    if (this._zoomUI && typeof this._zoomUI.sync === 'function') this._zoomUI.sync();
    if (typeof MindmapFeature !== 'undefined' && MindmapFeature._zoomUI
      && typeof MindmapFeature._zoomUI.sync === 'function') MindmapFeature._zoomUI.sync();
  },

  /** 以「窗口几何中心」为焦点缩放（键盘/按钮等没有光标位置的入口；见 CanvasViewport.viewportCenter） */
  _zoomByCenter(factor) {
    const p = CanvasViewport.viewportCenter(this._canvas, this._canvasOffset, this._el);
    if (!p) return;
    CanvasViewport.zoomAt({ state: this._state, ctrl: this }, p.x, p.y, factor);
  },

  /** 缩放归位 100%（保持视口中心的内容不动） */
  _zoomReset() {
    const p = CanvasViewport.viewportCenter(this._canvas, this._canvasOffset, this._el);
    if (!p) return;
    CanvasViewport.zoomAt({ state: this._state, ctrl: this }, p.x, p.y, 1 / CanvasViewport.getScale(this));
  },

  /** 适应选区（Shift+2）：把当前选中的卡片居中并缩放到合适；无选中则退回适应全部。 */
  _fitSelectionToView() {
    const c = this._canvas;
    if (!c) return;
    const sel = this._selected;
    if (!sel || !sel.size) { this._fitNotesToView(); return; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, any = false;
    sel.forEach((card) => {
      const g = this._geo ? this._geo.get(card.dataset.id) : null;
      const lx = g ? g.x : (parseFloat(card.style.left) || 0);
      const ly = g ? g.y : (parseFloat(card.style.top) || 0);
      const w = g ? g.w : (card.offsetWidth || 340);
      const h = g ? g.h : (card.offsetHeight || 200);
      minX = Math.min(minX, lx); minY = Math.min(minY, ly);
      maxX = Math.max(maxX, lx + w); maxY = Math.max(maxY, ly + h);
      any = true;
    });
    if (!any) { this._fitNotesToView(); return; }
    const v = CanvasViewport.fitView(c, { minX, minY, maxX, maxY }, { root: this._el });
    CanvasViewport.set({ state: this._state, ctrl: this }, v.x, v.y, v.scale);
  },

  /** 适应内容：按全部便签的包围盒算出「居中 + 缩放」的视口。 */
  _fitNotesToView() {
    const c = this._canvas;
    if (!c || !this._notes || !this._notes.length) { this._recenterNotes(); return; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, any = false;
    for (const n of this._notes) {
      const x = (typeof n.x === 'number') ? n.x : 0;
      const y = (typeof n.y === 'number') ? n.y : 0;
      const g = this._geo ? this._geo.get(n.id) : null;
      const w = g ? g.w : 340, h = g ? g.h : 200;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
      any = true;
    }
    if (!any) { this._recenterNotes(); return; }
    const v = CanvasViewport.fitView(c, { minX, minY, maxX, maxY }, { root: this._el });
    CanvasViewport.set({ state: this._state, ctrl: this }, v.x, v.y, v.scale);
  },

  /** 以设备实际渲染宽度驱动 .tw-case 根字号，实现「单一根字号 + em」连续流式缩放。
      不依赖 cqi（当前 Electron 不支持），改用 ResizeObserver 直接量取侧栏真实宽度，兼容性最稳；
      内部所有尺寸已是 em，根字号一变，整台机器等比缩放，永不溢出。 */
  _observeScale() {
    const DESIGN = 420;    // 设计稿设备宽度（max-width）
    const BASE = 14.5;     // 设计稿机身根字号(px)
    const BTN_BASE = 28;   // 设计稿按钮根字号(px)：球体按钮需要比机身字号大得多
    // 整机缩放下限提到 0.75：CSS 用 max() 兜底字号下限（保 12px 可读），
    // 但卡片整体不应再继续缩到比 0.75x 更小（约 315px），
    // 否则布局/留白比例失衡（字号不缩但卡片缩 → 文字撑满）。
    const MIN = 0.75;
    const MAX = 1;         // 上限即设计稿
    const apply = () => {
      if (!this._case || !this._case.isConnected) {
        if (this._ro) this._ro.disconnect();
        return;
      }
      // 手动塑形拖拽中：每帧写 width/height 已是一次布局，
      // 不再同帧触发二次 RO 测量 + fontSize/按钮尺寸重写；松手后统一补跑一次。
      if (this._case.classList.contains('tw-resizing')) return;
      const w = this._case.getBoundingClientRect().width;
      if (!w) return;
      const scale = Math.min(MAX, Math.max(MIN, w / DESIGN));
      const caseFontPx = BASE * scale;
      const btnPx = BTN_BASE * scale;
      // 只在字号真正变化时写回：RO 观察的正是 this._case，回调里写它的 fontSize
      // 会触发新一轮尺寸计算（RO 循环风险），且后续 _invalidateGeoAll 会重测全部卡片。
      const fontPx = caseFontPx.toFixed(2);
      const fontChanged = this._lastCaseFontPx !== fontPx;
      if (fontChanged) {
        this._lastCaseFontPx = fontPx;
        this._case.style.fontSize = fontPx + 'px';
      }
      const manualSquare = this._el.classList.contains('tw-form-square');
      const freeForm = this._case.classList.contains('tw-free-form');
      // 把缩放比写进 --tw-scale，供机身内部 em 尺寸跟随（本环境不支持 cqi）。
      // 自由塑形（.tw-free-form）只改机身外壳，不把 --tw-scale 广播到层根 ——
      // 层根 --tw-scale 驱动 --tw-card-fs（notes.css:22）、卡片工具钮与旋钮，
      // 若跟着机身拖拽变化，便签文字会缩放、依附贴纸的像素偏移与卡片错位。
      this._case.style.setProperty('--tw-scale', scale.toFixed(3));
      if (!freeForm) this._el.style.setProperty('--tw-scale', scale.toFixed(3));
      // 窄栏正方形构图：量得机身宽度 ≤400px 时切换；手动方形态（.tw-form-square）下常驻
      // （本环境不支持 @container，用 class 触发；RO 重算不得把手动方形态冲掉）
      this._case.classList.toggle('tw-square', !freeForm && (manualSquare || w <= 400));
      if (fontChanged && !freeForm) this._invalidateGeoAll();
      // 直接给按钮写像素尺寸/字号（inline 优先级最高），彻底绕开 <button> 不继承字号、
      // 以及 calc(var()) 在本环境可能的兼容问题——按钮独立字号，保证球体有足够尺寸呈现光影
      const rbtns = Array.from(this._case.querySelectorAll('.tw-rbtn'));
      rbtns.forEach((b) => {
        b.style.width = (btnPx * 1.07).toFixed(2) + 'px';
        b.style.height = (btnPx * 1.07).toFixed(2) + 'px';
        b.style.fontSize = btnPx.toFixed(2) + 'px';
      });
      const printBtn = this._case.querySelector('.tw-print');
      if (printBtn) {
        printBtn.style.width = (btnPx * 1.07).toFixed(2) + 'px';
        printBtn.style.height = (btnPx * 1.07).toFixed(2) + 'px';
        printBtn.style.fontSize = btnPx.toFixed(2) + 'px';
      }
      if (!freeForm) {
        // 卡片悬浮工具条按钮/图标同样内联像素，绕开 calc(var()) 在本环境的兼容问题
        // （与设备圆钮同策略）：否则 --tw-tools-size 整体失效 → 按钮 width 退回 auto、
        // 图标尺寸也无从继承，相邻图标间距/点击区会被撑乱。
        const toolBtns = this._el.querySelectorAll('.tw-card-tools button');
        toolBtns.forEach((b) => {
          b.style.width = (20 * scale).toFixed(2) + 'px';
          b.style.height = (20 * scale).toFixed(2) + 'px';
        });
        const toolSvgs = this._el.querySelectorAll('.tw-card-tools svg');
        toolSvgs.forEach((s) => {
          s.style.width = (18 * scale).toFixed(2) + 'px';
          s.style.height = (18 * scale).toFixed(2) + 'px';
        });
        // 外围圆钮（旋转/连线）同策略内联像素：两钮必须严格等大，缩放变化时跟随刷新
        this._el.querySelectorAll('.tw-card-rotate, .tw-card-link').forEach((k) => this._applyKnobSize(k));
      }
    };
    apply();
    this._applyScale = apply;
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(apply);
      this._ro.observe(this._case);
    }
  },

  /** 冻结瞬间记录中心点锚（单栏折叠走此入口，不经过 _setZenFrameLock 的机身宽度锁定） */
  _captureZenWorldCenter() {
    this._zenWorldCenter = this._viewportWorldCenter();
  },

  /** 当前视口中心对应的世界坐标（与 _recenterNotes 的投影互为逆运算，供全屏前后守恒视角） */
  _viewportWorldCenter() {
    const el = this._el, canvas = this._canvas;
    if (!el || !canvas) return null;
    const RW = el.clientWidth || 0, RH = el.clientHeight || 0;
    if (!RW || !RH) return null;
    const ox = canvas.offsetLeft || 0, oy = canvas.offsetTop || 0;
    const s = typeof CanvasViewport !== 'undefined' ? CanvasViewport.getScale(this) : 1;
    const off = this._canvasOffset || { x: 0, y: 0 };
    return { x: (RW / 2 - ox - off.x) / s, y: (RH / 2 - oy - off.y) / s, scale: s };
  },

  /** 全屏态下随手动平移/缩放刷新中心点锚（唯一写入口 CanvasViewport.set 调用）。
   *  绝不在退出解冻时才重新采样：那时 postMessage 到达 iframe，布局已缩回原宽而 offset
   *  尚未补偿，重新采样会把「漂移后的错误中心」当成基准固化。 */
  _syncZenWorldCenter() {
    if (typeof ScrollManager !== 'undefined' && ScrollManager._zenFrameLock) {
      this._zenWorldCenter = this._viewportWorldCenter();
    }
  },

  /** 一键全屏解冻（新容器尺寸稳定）后，让冻结前视口中心的世界点仍落在新视口中心。
   *  与 Obsidian Canvas / Figma 的「中心点相机」同构：视口尺寸只参与投影，不写进相机状态，
   *  于是手动平移过的视角也会随全屏平滑守恒，而非被一次性 recenter 拉回内容包围盒中心。 */
  _restoreZenWorldCenter() {
    const c = this._zenWorldCenter;
    const el = this._el, canvas = this._canvas;
    if (!c || !el || !canvas) return;
    const RW = el.clientWidth || 0, RH = el.clientHeight || 0;
    if (!RW || !RH) return;
    const ox = canvas.offsetLeft || 0, oy = canvas.offsetTop || 0;
    const nx = RW / 2 - ox - c.scale * c.x;
    const ny = RH / 2 - oy - c.scale * c.y;
    // 仍处全屏态（进入解冻）时保留锚点，供退出解冻再次守恒；退出解冻才清空
    const stillZen = typeof ScrollManager !== 'undefined' && ScrollManager._zenFrameLock;
    if (!stillZen) this._zenWorldCenter = null;
    if (typeof CanvasViewport !== 'undefined') {
      CanvasViewport.set({ state: this._state || {}, ctrl: this }, nx, ny, c.scale);
    } else {
      this._setCanvasOffset(nx, ny);
    }
  },

  /** 一键全屏期间锁定机身像素宽：全屏只是放大画布，机身应保持进全屏前的尺寸，
   *  不随容器变宽而放大（--tw-scale 与卡片字号不变、内容位置不漂移）。
   *  仅锁自适应机身；手动塑形的 .tw-free-form 尺寸归用户掌控，不覆写。
   *  退出全屏解冻后才解除锁定，避免在展开动画中先变宽再弹回。 */
  _setZenFrameLock(on) {
    const c = this._case;
    if (!c) return;
    // 仅在进入冻结时记录中心点锚；退出解冻时锚点已是全屏态的中心，
    // 此刻 iframe 布局已缩回原宽而 offset 尚未补偿，重新采样会固化漂移。
    if (on && this._zenWorldCenter == null) this._zenWorldCenter = this._viewportWorldCenter();
    if (on) {
      if (c.classList.contains('tw-free-form')) return;
      if (this._zenLockedWidth == null) {
        const w = c.getBoundingClientRect().width;
        if (w > 0) this._zenLockedWidth = Math.round(w) + 'px';
      }
      if (this._zenLockedWidth) c.style.width = this._zenLockedWidth;
    } else {
      if (this._zenLockedWidth != null) {
        c.style.width = '';
        this._zenLockedWidth = null;
      }
      if (typeof this._applyScale === 'function') this._applyScale();
    }
  },

  /** 机身明暗开关：绑定点击并跟随主题变化同步状态。
   *  画中卷 iframe 内没有 store，bridge.js 的 theme:changed 走 else 分支无条件把 .dark
   *  同步到 <html>/<body>/#bamboo-shadow-host（见 bridge.js 的主题广播分支）；
   *  观察这几个节点的 class 变化，即可让开关状态始终与实际主题一致。 */
  _bindThemeSwitch() {
    const sw = this._el && this._el.querySelector('#twThemeSwitch');
    if (!sw) return;
    sw.addEventListener('click', (e) => { this._toggleObsidianTheme(); if (e.detail > 0) sw.blur(); });
    this._syncThemeSwitch();
    if (typeof MutationObserver !== 'undefined') {
      this._themeMo = new MutationObserver(() => this._syncThemeSwitch());
      const opts = { attributes: true, attributeFilter: ['class'] };
      this._themeMo.observe(document.documentElement, opts);
      if (document.body) this._themeMo.observe(document.body, opts);
      const host = document.getElementById('bamboo-shadow-host');
      if (host) this._themeMo.observe(host, opts);
    }
  },

  /**
   * 「一键全屏」开关（顶栏胶囊，样式复用主题开关）：折叠/恢复 Obsidian 左右侧栏。
   * 仅打字机有本开关（香道无 typewriterFeature UI）；退出全屏由宿主恢复进入前状态。
   */
  _bindZenSwitch() {
    const sw = this._el && this._el.querySelector('#twZenSwitch');
    if (!sw) return;
    // 初始态跟随宿主真实全屏态（ScrollView 经 scroll:zen 注入）：
    // 视图实例重建 / webapp 重载后按钮停在 off、侧栏实际折叠时，依此把按钮拨回 on，
    // 避免「点 off 按钮像进入全屏、宿主却退出全屏」的悖论。
    const zen0 = (typeof ScrollManager !== 'undefined' && typeof ScrollManager._zen === 'boolean')
      ? ScrollManager._zen
      : false;
    sw.setAttribute('aria-checked', zen0 ? 'true' : 'false');
    sw.title = zen0 ? '退出全屏：恢复左右侧栏' : '一键全屏：收起左右侧栏';
    sw.setAttribute('aria-label', sw.title);
    sw.addEventListener('click', (e) => { void this._toggleZen(); if (e.detail > 0) sw.blur(); });
  },

  /** 切换全屏并同步开关态（aria-checked 驱动胶囊 knob 位移/变色） */
  async _toggleZen() {
    const sw = this._el && this._el.querySelector('#twZenSwitch');
    let zen = false;
    try {
      if (typeof storageManager !== 'undefined' && typeof storageManager.toggleZen === 'function') {
        zen = await storageManager.toggleZen();
      }
    } catch (_) { /* 桥不可用则静默 */ }
    if (sw) {
      sw.setAttribute('aria-checked', zen ? 'true' : 'false');
      sw.title = zen ? '退出全屏：恢复左右侧栏' : '一键全屏：收起左右侧栏';
      sw.setAttribute('aria-label', sw.title);
    }
  },

  /**
   * 机身两条独立入口：
   *  · 点「竹林中国」铭牌（#twBrandCollapse）→ 原地切换长条 ↔ 方形机身；
   *  · 点机壳空白处 → 幻化为底部中心 76px 玉质太极印，再点太极印展开回当前形态。
   * 输入框与机身功能键（纸样/字体/排版/打印/旋钮/明暗/全屏）豁免。
   * 画布/便签与数据链路均不暂停；两种形态/收敛均不持久化（重载即长条）。
   */
  _bindBrandForm() {
    const beeper = this._el && this._el.querySelector('.tw-beeper');
    const orb = this._el && this._el.querySelector('#twTaijiOrb');
    if (!beeper || !orb) return;
    beeper.addEventListener('click', (e) => {
      const t = e.target;
      if (!t || typeof t.closest !== 'function') return;
      // 边缘拖拽 / 机身浮动拖拽（含太极圆）刚结束时不误触发任何点击分支
      if (Date.now() - (this._lastResizeAt || 0) < 250
        || Date.now() - (this._lastFloatDragAt || 0) < 250) return;
      if (t.closest('#twTaijiOrb')) {
        this._setTypewriterCollapsed(false);
        if (e.detail > 0) orb.blur();
        return;
      }
      if (this._el.classList.contains('tw-collapsed')) return;
      if (t.closest('.tw-rh')) return;
      // 输入框与已有功能键保持各自语义；铭牌单独走方形态切换，不放行到收敛分支
      if (t.closest('textarea, input, select, button:not(#twBrandCollapse)')) return;
      if (t.closest('#twBrandCollapse')) {
        this._setTypewriterSquare(!this._el.classList.contains('tw-form-square'));
        return;
      }
      this._setTypewriterCollapsed(true);
    });
  },

  /** 方形态切换：并顺手收起可能开着的浮层，避免形态变化后浮层错位残留 */
  _setTypewriterSquare(on) {
    if (!this._el) return;
    const square = !!on;
    this._el.classList.toggle('tw-form-square', square);
    // 点铭牌退出自由尺寸，回到长条 / 窄边方壳两档
    this._clearFreeFormSize();
    // 与窄栏自动构图共用同一个 .tw-square 类：圆角、宽度上限、屏幕 flex 全都不另起一套
    if (this._case) this._case.classList.toggle('tw-square', square);
    const brand = this._el.querySelector('#twBrandCollapse');
    if (brand) {
      brand.setAttribute('aria-pressed', square ? 'true' : 'false');
      brand.title = square ? '恢复长条机身' : '切换为方形机身';
      brand.setAttribute('aria-label', brand.title);
    }
    // 方形态只切机身外观，不关素材市场 / 文件组抽屉或画廊（与太极收敛同理）
  },

  /** 机壳空白 → 太极印收敛态切换：不改铭牌的方形态语义，展开即回到收敛前的形态 */
  _setTypewriterCollapsed(on) {
    if (!this._el) return;
    const collapsed = !!on;
    this._el.classList.toggle('tw-collapsed', collapsed);
    const orb = this._el.querySelector('#twTaijiOrb');
    if (orb) {
      orb.setAttribute('aria-hidden', collapsed ? 'false' : 'true');
      orb.tabIndex = collapsed ? 0 : -1;
    }
    // 收敛态只收机身本体（画布、便签与各面板原样保留）：
    // 右侧竖抽屉、顶部横版货架、文件组画廊都与底部太极印不冲突，绝不顺带关闭。
  },

  /**
   * 机壳四边 + 四角自由塑形：贴在外侧的透明把手接管 pointerdown，
   * 按方向改 .tw-case 的宽高（左上固定、底部由 .tw-beeper 的 margin-top:auto 自然钉住），
   * 拖动超过 3px 才算塑形、不触发点击收敛；松手把尺寸落盘到 typewriter:formSize。
   */
  _bindResizeHandles() {
    const box = this._el && this._el.querySelector('.tw-resize-handles');
    if (!box || !this._case) return;
    DragKernel.bind(box, {
      // 专用把手无点击语义，首像素即响应，不设阈值
      threshold: 0,
      canStart: (e) => !!(e.target && e.target.closest && e.target.closest('.tw-rh')),
      // 只在按下瞬间读一次几何与视口尺寸，拖拽中零布局读取
      onStart: (e) => {
        const rect = this._case.getBoundingClientRect();
        const rh = e.target.closest('.tw-rh');
        return {
          dir: rh.getAttribute('data-dir') || '',
          w0: rect.width, h0: rect.height,
          vw: window.innerWidth || 1200, vh: window.innerHeight || 800,
        };
      },
      onDragStart: () => {
        this._case.classList.add('tw-resizing');
        this._el.classList.add('tw-dragging');
      },
      onFrame: (pt, g) => {
        const minW = 280, minH = 240;
        const maxW = Math.max(minW, Math.min(g.vw - 48, 760));
        const maxH = Math.max(minH, g.vh - 120);
        let w = g.w0, h = g.h0;
        if (g.dir.includes('e')) w = g.w0 + (pt.x - g.x0);
        if (g.dir.includes('w')) w = g.w0 - (pt.x - g.x0);
        if (g.dir.includes('s')) h = g.h0 + (pt.y - g.y0);
        if (g.dir.includes('n')) h = g.h0 - (pt.y - g.y0);
        this._applyFreeFormSize(Math.min(maxW, Math.max(minW, w)), Math.min(maxH, Math.max(minH, h)));
      },
      onEnd: (moved) => {
        if (this._case) this._case.classList.remove('tw-resizing');
        if (this._el) this._el.classList.remove('tw-dragging');
        // 拖拽期抑制的 _observeScale 在此补跑一次，刷新机身字号与按钮尺寸
        if (typeof this._applyScale === 'function') this._applyScale();
        if (moved && this._case) {
          this._lastResizeAt = Date.now();
          this._persistFreeFormSize({
            w: parseFloat(this._case.style.width),
            h: parseFloat(this._case.style.height),
          });
        }
        // 拖拽期暂停的画布剔除在松手后收敛一次
        if (typeof this._scheduleCull === 'function') this._scheduleCull();
      },
    });
  },

  /** 应用自由尺寸：解除 1:1 aspect-ratio 与自动 .tw-square；
   *  机身内部字号仍由 _observeScale 跟随，但 --tw-scale 不再广播到画布卡片。 */
  _applyFreeFormSize(w, h) {
    if (!this._case) return;
    this._case.classList.remove('tw-square');
    this._case.classList.add('tw-free-form');
    this._case.style.width = Math.round(w) + 'px';
    this._case.style.height = Math.round(h) + 'px';
  },

  /** 清除自由尺寸（点铭牌复位用），并同步清掉落盘记录 */
  _clearFreeFormSize() {
    if (this._case) {
      this._case.classList.remove('tw-free-form');
      this._case.style.removeProperty('width');
      this._case.style.removeProperty('height');
    }
    this._persistFreeFormSize(null);
  },

  async _persistFreeFormSize(size) {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.putSetting !== 'function') return;
    try {
      await sm.putSetting('typewriter:formSize', size || null);
    } catch (_) { /* 忽略 */ }
  },

  async _loadFreeFormSize() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.getSetting !== 'function') return;
    try {
      const v = await sm.getSetting('typewriter:formSize');
      if (v && Number.isFinite(v.w) && Number.isFinite(v.h)) this._applyFreeFormSize(v.w, v.h);
    } catch (_) { /* 忽略 */ }
  },

  /** 机身浮动模式（工具栏显式开启，默认关）：视口层 translate，关闭即归位 */
  _toggleFloatMode() {
    this._setFloatMode(!this._floatMode);
  },

  _setFloatMode(on, pos) {
    if (!this._el) return;
    this._floatMode = !!on;
    this._el.classList.toggle('tw-float-mode', this._floatMode);
    this._el.classList.remove('tw-float-dragging');
    if (this._floatMode) {
      this._applyFloatOffset(pos || this._floatPos || { x: 0, y: 0 });
    } else {
      this._floatPos = { x: 0, y: 0 };
      const beeper = this._beeper || (this._beeper = this._el.querySelector('.tw-beeper'));
      if (beeper) beeper.style.removeProperty('transform');
    }
    if (this._zoomUI && typeof this._zoomUI.sync === 'function') this._zoomUI.sync();
    this._persistFloatState();
  },

  _applyFloatOffset(pos) {
    if (!this._el) return;
    const p = pos || { x: 0, y: 0 };
    this._floatPos = { x: Math.round(p.x), y: Math.round(p.y) };
    // 直接写 .tw-beeper 单元素 transform（合成层，零重排）。
    // 不写层根 CSS 变量：根级自定义属性变动会让整棵画布（数百张卡与贴纸）样式重算。
    const beeper = this._beeper || (this._beeper = this._el.querySelector('.tw-beeper'));
    if (beeper) {
      beeper.style.transform = 'translate3d(' + this._floatPos.x + 'px, ' + this._floatPos.y + 'px, 0)';
    }
  },

  /** 纯数学边界钳制（不读 DOM）：至少保留 80×60px 在视口内，geom 由 pointerdown 缓存 */
  _clampFloatOffset(x, y, g) {
    const minX = 80 - (g.baseLeft + g.width), maxX = g.vw - 80 - g.baseLeft;
    const minY = 60 - (g.baseTop + g.height), maxY = g.vh - 60 - g.baseTop;
    const loX = Math.min(minX, maxX), hiX = Math.max(minX, maxX);
    const loY = Math.min(minY, maxY), hiY = Math.max(minY, maxY);
    return {
      x: Math.min(Math.max(x, loX), hiX),
      y: Math.min(Math.max(y, loY), hiY),
    };
  },

  /** 浮动模式下拖机身空白或收敛态太极圆移动（>3px 算移动、纯点击仍幻化/展开）；
   *  输入框/功能键/边缘塑形把手豁免。两者共用同一份 --tw-float-x/y 位移。 */
  _bindFloatDrag() {
    const caseEl = this._el && this._el.querySelector('.tw-case');
    const orb = this._el && this._el.querySelector('#twTaijiOrb');
    if (!caseEl) return;
    // 仅在 pointerdown 读一次几何，此后每帧只做纯数学 clamp + 一次 CSS 变量写入
    const geomOf = () => {
      const beeper = this._el.querySelector('.tw-beeper');
      const rect = beeper ? beeper.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      const cur = this._floatPos || { x: 0, y: 0 };
      return {
        ox: cur.x, oy: cur.y,
        baseLeft: rect.left - cur.x, baseTop: rect.top - cur.y,
        width: rect.width, height: rect.height,
        vw: window.innerWidth || 1200, vh: window.innerHeight || 800,
      };
    };
    const opts = (isOrb) => ({
      canStart: (e) => {
        if (!this._floatMode) return false;
        const t = e.target;
        if (!t || typeof t.closest !== 'function') return false;
        return isOrb || !t.closest('.tw-rh, textarea, input, select, button');
      },
      onStart: geomOf,
      onDragStart: () => this._el.classList.add('tw-dragging'),
      onFrame: (pt, g) => {
        this._applyFloatOffset(this._clampFloatOffset(
          g.ox + (pt.x - g.x0), g.oy + (pt.y - g.y0), g
        ));
      },
      onEnd: (moved) => {
        if (this._el) this._el.classList.remove('tw-dragging');
        if (moved) {
          this._lastFloatDragAt = Date.now();
          this._persistFloatState();
        }
      },
    });
    DragKernel.bind(caseEl, opts(false));
    if (orb) DragKernel.bind(orb, opts(true));
  },

  /** 单一 KV：开启时存 {x,y}，关闭归位存 null */
  async _persistFloatState() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.putSetting !== 'function') return;
    try {
      await sm.putSetting('typewriter:floatMode', this._floatMode ? (this._floatPos || { x: 0, y: 0 }) : null);
    } catch (_) { /* 忽略 */ }
  },

  async _loadFloatMode() {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.getSetting !== 'function') return;
    try {
      const v = await sm.getSetting('typewriter:floatMode');
      if (v && Number.isFinite(v.x) && Number.isFinite(v.y)) this._setFloatMode(true, v);
    } catch (_) { /* 忽略 */ }
  },

  /** 当前是否为暗色（与 bridge.js / scrollManager 的 .dark 落点保持一致） */
  _isDarkNow() {
    const host = typeof document !== 'undefined' ? document.getElementById('bamboo-shadow-host') : null;
    if (host && host.classList.contains('dark')) return true;
    if (document.documentElement.classList.contains('dark')) return true;
    return !!(document.body && document.body.classList.contains('dark'));
  },

  /** 把开关视觉状态同步到当前明暗（暗 = 拨到右侧并点亮） */
  _syncThemeSwitch() {
    const sw = this._el && this._el.querySelector('#twThemeSwitch');
    if (!sw) return;
    const dark = this._isDarkNow();
    sw.setAttribute('aria-checked', dark ? 'true' : 'false');
    sw.classList.toggle('is-dark', dark);
  },

  /** 切换 Obsidian 明暗：经 bridge 请求宿主改基础主题；宿主改完会重放 css-change，
   *  画中卷据此无条件跟随（本视图无 store，bridge 走 else 分支）。 */
  async _toggleObsidianTheme() {
    const sw = this._el && this._el.querySelector('#twThemeSwitch');
    const next = !this._isDarkNow();
    // 乐观更新：避免宿主往返期间开关「回弹」
    if (sw) {
      sw.setAttribute('aria-checked', next ? 'true' : 'false');
      sw.classList.toggle('is-dark', next);
    }
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    if (!sm || typeof sm.toggleObsidianTheme !== 'function') {
      this._syncThemeSwitch();
      this._showScreenMsg('明暗切换不可用', 1200);
      return;
    }
    const res = await sm.toggleObsidianTheme(next);
    if (!res || res.ok === false) {
      this._syncThemeSwitch();
      this._showScreenMsg('明暗切换失败', 1200);
      return;
    }
    const applied = typeof res.isDark === 'boolean' ? res.isDark : next;
    if (sw) {
      sw.setAttribute('aria-checked', applied ? 'true' : 'false');
      sw.classList.toggle('is-dark', applied);
    }
    this._showScreenMsg(applied ? 'DARK MODE' : 'LIGHT MODE', 900);
  },

  /** 机身按钮通用绑定：鼠标/触控点击后交还焦点（与旋钮 #twKnob 同款处理）。
   *  不交还的话，按钮仍持有焦点，之后按空格/回车会「再次激活」它：
   *  写作档 = 重切排版模式（顺流竖排 ⇄ 分幕）、便签档 = 重排网格/重切纸样字体、
   *  打印键还会再打一张 —— 且浏览器冒出焦点框，看起来「激活态取消不掉」。
   *  键盘激活（Enter/空格，detail=0）不 blur，保留键盘连续操作的能力。 */
  _bindRbtn(sel, fn) {
    const el = this._el && this._el.querySelector(sel);
    if (!el) return;
    el.addEventListener('click', (e) => { fn(e); if (e.detail > 0) el.blur(); });
  },

  /** 纯文本粘贴的超限守卫：输入框的 maxlength 会被浏览器静默截断（便签档 500 字、写作档草稿箱上限）。
   *  若粘贴会把内容顶出上限，就拦截默认行为、按剩余空间插入并明确提示；放得下则返回 false，
   *  交还浏览器默认粘贴（保留原生撤销/输入法行为）。
   *  @returns {boolean} true = 已拦截并处理（调用方不再处理） */
  _guardPlainPasteOverflow(input, plain, e) {
    const limit = Number(input.maxLength) > 0 ? Number(input.maxLength) : 0;
    if (!limit) return false;
    const text = String(plain == null ? '' : plain);
    if (!text) return false;
    const before = input.value;
    const start = typeof input.selectionStart === 'number' ? input.selectionStart : before.length;
    const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : start;
    const room = limit - (before.length - (end - start));
    if (text.length <= room) return false;      // 放得下 → 走默认粘贴
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (room <= 0) { this._showScreenMsg('最多 ' + limit + ' 字', 1400); return true; }
    const t = text.slice(0, room);
    input.value = before.slice(0, start) + t + before.slice(end);
    try { input.setSelectionRange(start + t.length, start + t.length); } catch (_) { /* 老 webview 无此 API */ }
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    this._showScreenMsg('输入框最多 ' + limit + ' 字，超出部分已截断', 1600);
    return true;
  },

  /** 输入框粘贴分发（_bindInput 的 paste 监听调它）：
   *    导图档 → 超长 Mermaid 转专用无上限导入浮层；
   *    便签档 → 纯文本超限时拦截并明示（浏览器默认会静默截断）；
   *    写作档 → 富文本转 md 落输入框（超限明示），纯文本超限同样拦截明示。 */
  _onInputPaste(e) {
    const input = this._input;
    if (!input) return;
    const dt = e && e.clipboardData;
    // 导图档粘整段 Mermaid：输入框有 maxlength，浏览器会静默截断导致连线丢失。
    // 剪贴板里拿到的是**未截断原文**，超过当前上限就转交专用导入浮层（textarea 无上限）。
    if (this._mode === 'mindmap') {
      const pasted = dt ? (dt.getData('text/plain') || '') : '';
      const capMm = Number((ModePolicy.of('mindmap').input || {}).maxLen) || MAX_LEN;
      if (dt && pasted.length >= capMm && MindmapFeature.isMermaidText(pasted)) {
        e.preventDefault();
        if (typeof MindmapFeature.openMermaidImportWith === 'function') {
          MindmapFeature.openMermaidImportWith(pasted);
        }
        return;
      }
      // 非 Mermaid 的长文本粘贴：同受 maxlength 静默截断影响 → 走通用守卫
      if (dt) this._guardPlainPasteOverflow(input, pasted, e);
      return;
    }
    if (this._mode === 'notes') {
      if (dt) this._guardPlainPasteOverflow(input, dt.getData('text/plain') || '', e);
      return;
    }
    if (this._mode !== 'write') return;
    if (!dt) return;
    const plain = dt.getData('text/plain') || '';
    const html = dt.getData('text/html');
    if (!html) {
      // 纯文本：超上限时拦截并明示（否则浏览器 maxlength 静默截断）
      this._guardPlainPasteOverflow(input, plain, e);
      return;
    }
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    const toMd = sm && (sm.moduleHtmlToMarkdown || sm.htmlToMarkdown);
    if (typeof toMd !== 'function') return;   // 宿主不支持：保留浏览器默认粘贴
    e.preventDefault();
    this._pasteHtmlToInput(input, html, plain);
  },

  /** 把剪贴板 HTML 转成 md 插进输入框。
   *  异步桥期间用户可能继续输入：回来时若输入框内容已变，退化为「追加到末尾」——
   *  绝不把旧偏移硬塞回去，否则会覆盖用户刚打的字。
   *  超上限：有剩余空间时截断并明示（不再静默 slice）；无剩余则提示「最多 N 字」不插。 */
  _pasteHtmlToInput(input, html, plain) {
    const sm = (typeof window !== 'undefined') ? window.storageManager : null;
    const toMd = sm && (sm.moduleHtmlToMarkdown || sm.htmlToMarkdown);
    const before = input.value;
    const start = typeof input.selectionStart === 'number' ? input.selectionStart : before.length;
    const end = typeof input.selectionEnd === 'number' ? input.selectionEnd : start;
    const limit = Number(input.maxLength) > 0 ? Number(input.maxLength) : 0;
    const insert = (text) => {
      let t = String(text == null ? '' : text);
      if (!t) return;
      const same = input.value === before;
      const s = same ? start : input.value.length;
      const e = same ? end : input.value.length;
      if (limit > 0) {
        const room = limit - (input.value.length - (e - s));
        if (room <= 0) { this._showScreenMsg('最多 ' + limit + ' 字', 1400); return; }
        if (t.length > room) {
          t = t.slice(0, room);
          this._showScreenMsg('输入框最多 ' + limit + ' 字，超出部分已截断', 1600);
        }
      }
      input.value = input.value.slice(0, s) + t + input.value.slice(e);
      try { input.setSelectionRange(s + t.length, s + t.length); } catch (_) { /* 老 webview 无此 API */ }
      // 程序赋值不会派发 input：手动补一次，让草稿/按钮态跟着刷新
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    };
    // 超大 HTML 不送转换器（整页 DOM 遍历会卡主线程），直接落纯文本
    if (!html || html.length > 400000) { insert(plain); return; }
    Promise.resolve()
      .then(() => toMd.call(sm, html))
      .then((md) => insert(md || plain))
      .catch(() => insert(plain));
  },

  _bindInput() {
    const input = this._input;
    const cursor = this._el.querySelector('#twCursor');
    input.addEventListener('focus', () => cursor.classList.add('on'));
    input.addEventListener('blur', () => cursor.classList.remove('on'));

    // 同一个「打印」动作按模式分流：便签模式打印便签，导图模式新建节点。
    // 否则导图里打字回车会打出一张落在隐藏画布上的便签 —— 屏幕上什么都没有。
    const doPrint = () => this._commitInput();
    this._bindRbtn('#twPrint', doPrint);

    // 回车即打印：便签模式吐纸条、导图模式射出子弹（Ctrl/Cmd+Enter 亦同）。
    // Shift+Enter 保留换行，便于在便签里写多行；空输入由 _commitInput 各自提示。
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      // 输入法组字中按回车是「确认候选词」，不是「打印」。
      // 不加这道守卫时：中文选词一按回车就打印半截卡片，还吞掉候选确认。
      // isComposing 为现代浏览器标准；keyCode 229 兜部分老环境/Safari 组字态。
      if (e.isComposing || e.keyCode === 229) return;
      if (e.shiftKey) return;
      e.preventDefault();
      doPrint();
    });

    // 输入框粘贴：分发逻辑集中在 _onInputPaste（导图超长 Mermaid / 便签与写作超限明示 / 写作富文本转 md）
    input.addEventListener('paste', (e) => this._onInputPaste(e));

    // 第二个键：便签=切换字体；写作=保存快照（当前卡片合成整篇 Markdown，写入带时间戳的
    // 独立笔记，不覆盖源笔记）；导图=导出为 Markdown 落库。分派交给策略表，不在此分档。
    this._bindRbtn('#twFont', () => this._runModeAction('font'));

    // 第三个键：便签=一键排版（网格）；写作=排版轮换（顺流竖排 ⇄ 分幕，画布即文章骨架）；
    // 导图=一键自动布局（多种布局循环）。分派交给策略表。
    this._bindRbtn('#twArrange', () => this._runModeAction('arrange'));

    // 红色齿轮旋钮：三档循环。点一下拨一齿；在旋钮上滚轮同样拨齿（上滚=后退，下滚=前进），
    // 滚轮方向即拨动方向 —— 与真实旋钮一致，也顺手给了键盘/触控板之外的第三种拨法。
    const knobEl = this._el.querySelector('#twKnob');
    knobEl.addEventListener('click', (e) => {
      this._cycleMode(1);
      // 鼠标/触控点击后交还焦点：否则按钮仍持有焦点，之后按空格会误触发切档，
      // 且浏览器切回键盘态时会冒出焦点框。键盘激活（Enter/空格，detail=0）不 blur，
      // 以保留键盘用户连续拨档的能力。
      if (e.detail > 0) knobEl.blur();
    });
    knobEl.addEventListener('wheel', (e) => {
      e.preventDefault();                       // 阻止页面随之滚动（旋钮是控件，不是滚动区）
      this._cycleMode(e.deltaY > 0 ? 1 : -1);
    }, { passive: false });

    // 第一个键：便签=切换便签样式；写作=整篇预览；导图=切换子弹样式。分派交给策略表。
    this._bindRbtn('#twPaper', () => this._runModeAction('paper'));

    // 「整篇预览」弹窗：写作档专用，便签/导图模式不绑定（#twPaper 仍是切纸样/子弹样式）
    const previewModal = this._el.querySelector('#twPreviewModal');
    if (previewModal) {
      previewModal.addEventListener('click', (e) => { if (e.target === previewModal) this._closePreviewModal(); });
      previewModal.querySelector('#twPreviewClose').addEventListener('click', () => this._closePreviewModal());
      // 滚轮留在预览窗内滚动（只读框 overflow:auto）：不得冒泡到画布 wrap，
      // 否则会被 CanvasGestures 的滚轮平移劫持——预览框滚不动、反而整卷画布在动（与素材抽屉/缩放条同一约定）。
      previewModal.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
      // Esc 关闭：keydown 从只读框冒泡到弹窗，焦点在框内也生效
      previewModal.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); this._closePreviewModal(); }
      });
    }
  },

  /** 屏幕系统消息浮层（TRANSMITTING / FONT 反馈） */
  _showScreenMsg(text, duration = 1400) {
    // 【P3】导出/同步/AI 细化等多 await 路径在收尾时调用，期间的关闭视图会让 _el 归零
    // —— 与 _showSaveFailed 同口径加守卫，否则 unhandled TypeError（提示丢失、无数据损失）。
    if (!this._el) return;
    const msg = this._el.querySelector('#twScreenMsg');
    msg.textContent = text;
    msg.classList.add('on');
    if (this._msgTimer) clearTimeout(this._msgTimer);
    this._msgTimer = setTimeout(() => msg.classList.remove('on'), duration);
  },
  /** 落盘失败的用户可见提示。
   *  【防丢数据】此前整条保存链路（防抖回调 / saveNow）既无 try/catch 也无 .catch，
   *  失败只表现为 unhandled rejection —— 用户完全无感，直到下次打开画中卷才发现少了一块。
   *  落盘是静默自动行为，失败必须显式告知，否则等于把数据丢失藏在背后。
   *  Toast 优先（不依赖画中卷是否仍挂载），回退到屏幕消息条。 */
  _showSaveFailed(scope) {
    const text = (scope || '便签') + '保存失败，请检查 vault 写入权限';
    try {
      if (typeof Toast !== 'undefined' && Toast && typeof Toast.showToast === 'function') {
        Toast.showToast(text, 'error');
        return;
      }
    } catch (_) { /* Toast 不可用则回退 */ }
    try { if (this._el) this._showScreenMsg(text, 5000); } catch (_) { /* 已卸载则忽略 */ }
  },

  /** 思维子弹模式：第二个机身键 = 把子弹图导出为 Markdown 并落库到 Vault（画中卷/子弹笔记/）。
   *  便签模式不触发本方法（#twFont 在便签模式仍是切换字体），故完全不干扰便签功能。
   *  落库成功后在 Obsidian 打开该笔记；若桥不可用则兜底下载 .md 并复制到剪贴板。 */
    async _exportMindmap() { return ModeController.exportMindmap({ state: this._state, ctrl: this }); },
    /** 思维子弹选区 PNG：由导图工具条按钮触发，payload 是只读快照 */
    async _exportMindmapPng(payload) { return ModeController.exportMindmapPng({ state: this._state, ctrl: this }, payload); },
    /** 思维子弹 → Mermaid 文本：由导图工具条按钮触发，仅复制到剪贴板，不落库 */
    async _exportMindmapMermaid(content) { return ModeController.exportMindmapMermaid({ state: this._state, ctrl: this }, content); },
    /** 长按 PNG 按钮的 1x 预览：不落库、不写画布 */
    async _renderMindmapPngPreview(payload) { return ModeController.renderMindmapPngPreview({ state: this._state, ctrl: this }, payload); },

  /** 卡片按阅读顺序（自上而下、同排从左到右）—— 自动串联与「无连线」兜底都用它。 */
    _cardsByReadingOrder() { return PersistenceCoordinator.cardsByReadingOrder({ state: this._state, ctrl: this }); },

  /** MD可视化写作模式：按「连线顺序」把卡片串成文章。
   *  连线即写作顺序：从没有入边的卡出发，沿 from→to 深度优先走。
   *  完全没连线的卡退化为阅读顺序；成环只走一次、残留按阅读顺序补尾 ——
   *  保证任何连线形态下都不丢卡片、不死循环，且顺序稳定可复现。 */
    _orderCards() { return PersistenceCoordinator.orderCards({ state: this._state, ctrl: this }); },

  /** 写作档：按 _orderCards() 给每张卡贴顺序徽标（连线/阅读顺序）。
   *  非写作档不显示并清理遗留徽标。新增/删除/连线/拖动/切档都会触发刷新，
   *  保证徽标与「整篇预览 / 导出」的顺序严格一致，让文章顺序在画布上可见。 */
    _refreshWriteOrder() { return PersistenceCoordinator.refreshWriteOrder({ state: this._state, ctrl: this }); },

  /** 写作档新卡的落点锚：有选中卡时取「选中组里排在最末的那张」（新卡接其后 = 续写），
   *  否则取文章末尾那张。顺序取自 _orderCards()（优先连线、回退阅读顺序）—— 与徽标 /
   *  预览 / 导出同一套，故「末尾」是真·文末，而非画布上碰巧最靠下的那张。
   *  exclude：刚 append 进 DOM 的新卡必须排除，否则它会把自己当成锚点。 */
    _spawnAnchorCard(exclude) { return CardViewManager.spawnAnchorCard({ state: this._state, ctrl: this }, exclude); },

  /** 写作档：把卡片平移进视野 —— 仅在它确实看不见时才动，免得每打一张画布都跳一下。
   *  只调画布偏移，绝不改卡片坐标：坐标是「文章顺序」的真值，不能为了可见性去动它。 */
  _ensureCardVisible(cardOrId) { return ViewportCuller.ensureCardVisible({ state: this._state, ctrl: this }, cardOrId); },

  /** 把排好序的卡片渲染成 Markdown。
   *  - h1..h6：首行做标题；卡内若还有余下的行，紧跟着成段落
   *  - p：原文照排（卡内换行保留为软换行），卡片之间空一行分段
   *  - quote：逐行加 "> " 前缀 */
    _buildCardsMarkdown(ordered) { return ModeController.buildCardsMarkdown({ state: this._state, ctrl: this }, ordered); },

  /** 写作模式第 2 个键 = 保存快照：把当前卡片合成整篇 Markdown，写入一份「带时间戳」的独立笔记。
   *  每次都生成新文件（MD可视化写作/<组名> 快照 <时间>.md），互不覆盖，自然形成可回看的版本历史。 */
    async _saveSnapshot() { return PersistenceCoordinator.saveSnapshot({ state: this._state, ctrl: this }); },

  /** MD可视化写作模式：机身第三个键 —— 按「文章顺序」（优先连线、无连线回退阅读顺序，
   *  与顺序徽标/整篇预览/导出完全一致）把卡片顺成一条干净的竖向阅读流，让画布本身成为文章骨架。
   *  只改位置、不动卡片尺寸/旋转（非破坏性），原有连线保留（端点随位置更新）。
   *  与便签模式的「网格排版」区分：那边是无序网格，这边是有序竖列（顺序即文章顺序）。 */
    _reflowWriteOrder(opts) { return PersistenceCoordinator.reflowWriteOrder({ state: this._state, ctrl: this }, opts); },

  /** 写作档排版轮换：顺流竖排 ⇄ 分幕。只切档位，实际布局仍由 _reflowWriteOrder 统一执行，
   *  故撤销 / 落盘 / 几何同步 / 居中 / 提示等收尾动作只有一份实现。
   *  ignoreSelection：这是整篇文章的动作。框选没取消时若「只排选中卡」，那几张会从
   *  (0,0) 重新铺起，压在留在原位的其它卡上 —— 表现为「排版把别的信息遮挡了」。 */
  _cycleWriteLayout() {
    this._layoutMode = (this._layoutMode === 'acts') ? 'flow' : 'acts';
    this._reflowWriteOrder({ ignoreSelection: true });
  },

  /** 兜底：把 Markdown 作为 .md 文件下载到本地（桥不可用环境） */
    _downloadMarkdown(filename, content) { return ModeController.downloadMarkdown({ state: this._state, ctrl: this }, filename, content); },

  /** 单张（或框选多张）便签 → 一篇 Markdown，落库到 Vault 的「便签」目录。
   *  入口：卡片 hover 浮现的「导出」按钮。框选 ≥2 张时点任意一张 → 合成一篇；否则只导出该张。
   *  文件头带 YAML frontmatter（单张：id/纸样/字体/创建时间；多张：导出时间/卡片数/ids）。 */
    async _exportCard(card) {
    const sel = this._selected;
    const useSel = !!(sel && sel.size >= 2 && sel.has(card));
    const targets = useSel ? Array.from(sel) : [card];
    const ids = new Set();
    targets.forEach((c) => { const id = c && c.dataset && c.dataset.id; if (id) ids.add(id); });
    // 【P8 视口剔除】走 _orderCards()（模型派生，含离屏卡）再按选中过滤，保顺序且不全漏
    const ordered = this._orderCards().filter((c) => ids.has(c.id));
    if (!ordered.length) { this._showScreenMsg('没有可导出的卡片', 1200); return; }
    const byId = new Map(this._notes.map((n) => [n.id, n]));
    const now = new Date();
    const ts = this._stamp(now);
    const firstNote = byId.get(ordered[0].id);
    const base = this._safeName(firstNote && firstNote.text ? firstNote.text : '');
    // 落库位置：原生「导出」页的「便签模式导出目录」为唯一真源，读不到再回退设置面板字段/默认；剥离前导斜杠
    const fsBridge = window.storageManager;
    const folder = (fsBridge && typeof fsBridge.getExportFolder === 'function')
      ? await fsBridge.getExportFolder('noteExportFolder', '便签')
      : ((window.SettingsModal && window.SettingsModal.noteExportFolder) || '便签').replace(/^\/+/, '');
    const path = folder + '/' + base + ' ' + ts + '.md';
    const body = this._buildCardsMarkdown(ordered);
    const content = this._noteFrontmatter(ordered, byId, now) + '\n' + body;
    const sm = window.storageManager;
    const done = (p) => { if (sm && sm.openFile) sm.openFile(p); this._showScreenMsg('已导出到：' + p, 1800); };
    if (sm && typeof sm.exportMindmap === 'function') {
      Promise.resolve(sm.exportMindmap(path, content)).then((r) => {
        if (r && r.ok) done(path);
        else this._downloadMarkdown(path, content);
      }).catch(() => this._downloadMarkdown(path, content));
    } else {
      this._downloadMarkdown(path, content);
    }
  },

  /** 写作卡模型正文 → 大纲解析器要的 Markdown：列表卡（ul/ol/task）的首行 marker
   *  会被 WritingDoc.detectLevel 当装饰剥掉（如 ul 卡正文是「根\n  - 子」），
   *  而大纲解析靠 marker 识别列表项 —— 不补回会把首行当非列表跳过、丢掉根节点，
   *  子项因找不到上层祖先而变成并列根节点（层级整体上移）。逐行补前缀口径与
   *  ModeController.buildCardsMarkdown 导出一致；非列表卡原样返回。 */
  _outlineTextFromCard(raw, level) {
    const src = String(raw == null ? '' : raw);
    if (!src.trim()) return src;
    const isUd = (b) => /^[-*+]\s+/.test(b);
    const isOlItem = (b) => {
      const m = /^\d{1,3}[.)](.*)$/.exec(b);
      if (!m) return false;
      const rest = m[1].trim();
      return !!rest && !/^\d+(?:\.\d+)*$/.test(rest) && !/^\d+\s/.test(rest);
    };
    if (level === 'ul') {
      return src.split('\n').map((line) => {
        if (!line.trim()) return line;
        const indent = (/^[ \t]*/.exec(line) || [''])[0];
        const body = line.slice(indent.length).trim();
        return isUd(body) || isOlItem(body) ? indent + body : indent + '- ' + body;
      }).join('\n');
    }
    if (level === 'ol') {
      let n = 0;
      return src.split('\n').map((line) => {
        if (!line.trim()) return line;
        const indent = (/^[ \t]*/.exec(line) || [''])[0];
        const body = line.slice(indent.length).trim();
        if (isOlItem(body) || isUd(body)) return indent + body;
        n += 1;
        return indent + n + '. ' + body;
      }).join('\n');
    }
    if (level === 'task') {
      return src.split('\n').map((line) => {
        if (!line.trim()) return line;
        const indent = (/^[ \t]*/.exec(line) || [''])[0];
        const body = line.slice(indent.length).trim();
        return /^[-*+]\s+\[[ xX]\]\s+/.test(body) ? indent + body : indent + '- [ ] ' + body;
      }).join('\n');
    }
    return src;
  },

  /** 写作档大纲卡 → 新建思维导图组（与 _sendMindmapOutlineToWrite 互为往返）。
   *  入口：卡片 hover 工具条按钮（仅 write 档渲染）。切档会重建 DOM 并清选区，
   *  所以必须先在同步段从模型抓到该卡正文，再 await 切档。 */
  async _sendCardToMindmap(card) {
    if (this._mode !== 'write') { this._showScreenMsg('仅在写作模式可用', 1400); return false; }
    const id = card && card.dataset && card.dataset.id;
    const note = id ? this._notes.find((n) => n.id === id) : null;
    if (!note || typeof note.text !== 'string' || !note.text.trim()) {
      this._showScreenMsg('卡片没有可转换的内容', 1400);
      return false;
    }
    // 只有列表/待办卡能解析成子弹：其它类型提前拒绝，别切档后再报错（钮也置灰了）
    const lv = note.level || 'p';
    if (!(lv === 'ul' || lv === 'ol' || lv === 'task')) {
      this._showScreenMsg('只有列表 / 待办卡能转成思维子弹', 1400);
      return false;
    }
    // 同步快照，切档后再取就晚了；列表卡先按卡级补回首行/缺省 marker 再解析
    const text = TypewriterFeature._outlineTextFromCard(note.text, note.level);
    const firstLine = text.split(/\r?\n/).find((l) => l.trim()) || '';
    // 新组名带来源与方向后缀，便于在组列表里一眼认出是派生稿（与剪贴板并入区分开）
    const title = (firstLine.replace(/^([-*+]|\d+[.)])\s+/, '').trim().slice(0, 24) || '大纲导入') + '·导图';
    const ready = await this._whenMounted();
    if (!ready) { this._showScreenMsg('画布还没准备好，请稍后再试', 1600); return false; }
    await ModeController.setMode({ state: this._state, ctrl: this }, 'mindmap');
    if (this._mode !== 'mindmap') { this._showScreenMsg('正在切换，请稍后再试', 1600); return false; }
    let ok = false;
    try {
      ok = await MindmapFeature.importOutlineAsNewGroup(text, title);
    } catch (err) {
      if (typeof console !== 'undefined' && console.warn) console.warn('[Typewriter] outline → mindmap failed', err);
    }
    if (!ok) this._showScreenMsg('转换失败，请检查大纲格式', 1600);
    return ok;
  },

  /** 单张便签 → PNG 图片。
   *  入口：卡片 hover 工具条的 PNG 按钮弹出的三项菜单（见 CardViewManager.ensurePngMenu）。
   *  action: 'save' 仅落盘 | 'copy' 仅复制剪贴板 | 'both' 两者；不传时读原生设置 pngExportAction。
   *  截图只做一次；落盘与复制并行，任一失败都不影响另一路，提示必须如实说明。
   *  截图用零依赖 SVG foreignObject（见 exportPng.js）；2x 用真机验证过的
   *  transform:scale 写法（viewBox 缩放在 iOS WKWebView 上会失效）。 */
  async _exportCardPng(card, action) {
    if (!card) { this._showScreenMsg('没有可导出的便签', 1200); return; }
    const sm = window.storageManager;
    const valid = (v) => (v === 'save' || v === 'copy' || v === 'both') ? v : null;
    let act = valid(action);
    if (!act) {
      // 兼容旧调用方：菜单未传动作时以原生设置为准，桥不可用则沿用历史行为 both
      act = (sm && typeof sm.getExportAction === 'function')
        ? valid(await sm.getExportAction('pngExportAction', 'both'))
        : valid(window.SettingsModal && window.SettingsModal.pngExportAction);
      act = act || 'both';
    }
    let base64;
    try {
      const out = await exportCardPng(card, { scale: 2 });
      base64 = out.base64;
    } catch (e) {
      this._showScreenMsg('PNG 生成失败：' + ((e && e.message) || e), 2200);
      return;
    }
    const wantSave = act !== 'copy';
    const wantCopy = act !== 'save';
    // 立刻发起剪贴板复制（与落盘并行）：宿主通道不依赖 user activation，
    // 但越早发送越能保住手势窗口；失败只影响提示文案，不影响已落盘的 PNG。
    const copyPromise = (wantCopy && sm && typeof sm.copyPng === 'function')
      ? Promise.resolve(sm.copyPng(base64)).catch(() => null)
      : Promise.resolve(null);
    let savePromise = Promise.resolve(null);
    let path = '';
    if (wantSave) {
      const note = (this._notes || []).find((n) => n.id === card.dataset.id);
      const base = this._safeName(note && note.text ? note.text : '');
      const ts = this._stamp(new Date());
      const folder = (sm && typeof sm.getExportFolder === 'function')
        ? await sm.getExportFolder('pngExportFolder', '便签')
        : ((window.SettingsModal && window.SettingsModal.pngExportFolder) || '便签').replace(/^\/+/, '');
      path = folder + '/' + base + ' ' + ts + '.png';
      // 落盘与复制并行推进：剪贴板慢/超时不应拖慢保存
      savePromise = (sm && typeof sm.exportPng === 'function')
        ? Promise.resolve(sm.exportPng(path, base64)).catch(() => null)
        : Promise.resolve(null);
    }
    const [saved, copied] = await Promise.all([savePromise, copyPromise]);
    const copiedOk = !!(copied && copied.ok);
    // 只复制时不落盘，失败要给一条可执行的替代建议
    if (!wantSave) {
      this._showScreenMsg(copiedOk ? '已复制到剪贴板' : '剪贴板不可用，可改用「导出到指定位置」', 2200);
      return;
    }
    // 复制失败要明说，避免用户以为剪贴板里已有图；仅落盘时不提剪贴板
    const tail = wantCopy ? (copiedOk ? '，已复制到剪贴板' : '（剪贴板不可用，可手动复制）') : '';
    if (saved && saved.ok) {
      this._showScreenMsg('已导出到：' + path + tail, 2200);
    } else {
      ModeController.downloadPng(path, base64);
      this._showScreenMsg('已通过浏览器下载保存 PNG' + tail, 2200);
    }
  },

  /** 时间戳 YYYYMMDD-HHmmss（文件名 / 快照命名一致，便于同目录排序）。
   *  d 缺省取当前时间：此处曾有两份同名定义（无参版被有参版静默覆盖成死代码，
   *  且若按无参版调用会因 d 为 undefined 抛 TypeError），现合并为唯一定义。 */
  _stamp(d) {
    const date = d || new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
  },

  /** 从卡片正文取首行非空文字作文件名（清洗非法字符、截断 40 字），空则回落「便签」 */
    _safeName(text) {
    const line = (text || '').split('\n').map((s) => s.trim()).find((s) => s.length) || '';
    const clean = line.replace(/[\\/:*?"<>|\r\n]+/g, '').trim().slice(0, 40);
    return clean || '便签';
  },

  /** 构建导出 .md 的文件头 YAML frontmatter */
    _noteFrontmatter(ordered, byId, now) {
    const iso = now.toISOString();
    if (ordered.length === 1) {
      const n = byId.get(ordered[0].id) || {};
      return [
        '---',
        'id: ' + (n.id || ''),
        '纸样: ' + (n.paper || ''),
        '字体: ' + (n.font || ''),
        '创建时间: ' + (n.date || ''),
        '导出时间: ' + iso,
        '---',
      ].join('\n');
    }
    const ids = ordered.map((c) => c.id);
    return [
      '---',
      '导出时间: ' + iso,
      '卡片数: ' + ids.length,
      'ids: [' + ids.join(', ') + ']',
      '---',
    ].join('\n');
  },

  /** MD可视化写作模式：第一个机身键打开的「整篇预览」。
   *  按连线顺序（无连线则回退阅读顺序）把卡片合成整篇 Markdown 展示，
   *  与保存快照（_saveSnapshot → _buildCardsMarkdown）共用同一套排序与合成逻辑，
   *  所以这里看到的内容与导出得到的完全一致 —— 导出前先确认结构，避免反复开文件核对。
   *  只读展示：不新建也不改动任何卡片，更不落盘，因此没有任何性能负担。 */
    _openPreviewModal() { return ModeController.openPreviewModal({ state: this._state, ctrl: this }); },

  /** 关闭整篇预览 */
    _closePreviewModal() { return ModeController.closePreviewModal({ state: this._state, ctrl: this }); },

  /** 提交输入框内容：按当前模式决定产出（便签 / 导图节点）。
   *  机身是同一台，但「敲字之后会得到什么」必须跟模式走 —— 这是打字机分模式工作的核心。 */
  _commitInput() {
    const input = this._input;
    if (!input) return;
    // 【恢复期挂起】mount 里 focus() 早于 await _restore()，用户「打开即打字」时
    // restore 末尾会把 ctrl._notes 覆盖成磁盘数据并全量重建 DOM —— 期间打出的卡凭空消失。
    // 这里先挂起（不清空输入框），恢复完成后由 _flushPendingPrint() 补打一次。
    if (this._restoring) { this._pendingPrint = true; return; }
    const text = input.value.trim();
    if (this._mode === 'mindmap') {
      if (!text) { this._showScreenMsg('先输入文字，再新建节点', 1200); return; }
      // 粘贴整段 Mermaid（```mermaid 围栏或首行 flowchart/graph）→ 按导入处理，
      // 而不是把整段图当成一颗子弹的正文。判据见 MindmapImportMermaid.looksLikeMermaid。
      if (MindmapFeature.isMermaidText(text)) {
        // 输入框 maxlength 会静默截断：已达上限说明原文很可能被切掉，宁可提示也不吞半张图。
        // 用当前档位的真实上限（导图已提到 DRAFT_MAX_LEN），不能用固定的 MAX_LEN ——
        // 否则 500~20000 之间本可完整导入的图会被误判成「已截断」而拒收。
        const cap = Number((ModePolicy.of(this._mode).input || {}).maxLen) || MAX_LEN;
        if (text.length >= cap) {
          this._showScreenMsg('图表文本已达输入框上限，请用画布缩放条最左的「从 Mermaid 导入」（无字数上限）', 4000);
          return;
        }
        if (!MindmapFeature.importMermaidText(text)) {
          this._showScreenMsg('未识别到 Mermaid 节点', 1400);
          return;
        }
        this._playBulletSound();
        input.value = '';
        this._draft.mindmap = '';
        this._refreshScreenMeta();
        return;
      }
      if (!MindmapFeature.addNodeFromInput(text)) { this._showScreenMsg('新建节点失败', 1200); return; }
      this._playBulletSound();   // 子弹从打字机射出时的音效（与飞出动画配对）
      input.value = '';
      this._draft.mindmap = '';
      this._showScreenMsg('已新建节点', 1000);
      this._refreshScreenMeta();
      return;
    }
    if (this._mode === 'write') {
      // 长文导入：整篇草稿按块拆成多张卡（每块各自定级），短输入仍走原单卡打印
      const chunks = WritingDoc.splitDraft(text, MAX_LEN);
      if (chunks.length > 1) { this._importDraft(chunks); return; }
      // 单块直接复用 splitDraft 的结果：它已做公共缩进归一化 + 同一套 detectLevel 定级。
      // 旧实现再对原始 text 调一次 _detectWriteLevel，遇前导缩进/结构块会得出不同 level
      // （例如 '  1. 项' 归一后是 ol，原始文本却判成 p），同源两处口径不一致。
      const one = chunks[0] || { text, level: 'p' };
      this._spawn(one.text, one.level);
    } else {
      // 目标规划卡口令：/目标规划 或 /goalplan → 生成一张可编辑的全字段规划卡
      if (text === '/目标规划' || text === '/goalplan') {
        this._spawnGoalPlanCard();
        input.value = '';
        return;
      }
      this._spawn(text);
    }
  },

  /** 补打「恢复期间被挂起」的打印。
   *  恢复结束（_restoring=false）后调用：此时 _notes 已是磁盘数据的规范模型，
   *  再走一次 _commitInput 就不会被覆盖；输入框文本当时没被清空，故不会丢字。 */
  _flushPendingPrint() {
    if (!this._pendingPrint) return;
    this._pendingPrint = false;
    try { this._commitInput(); } catch (e) { console.warn('[Typewriter] 补打挂起的输入失败：', e); }
  },

  /** 导入组的标题：笔记名 + 日期时间后缀。
   *  同一篇笔记允许反复导入（快照语义），不去检测重名 —— 检测重名就要问「要覆盖吗」，
   *  一问就滑回已被否掉的覆盖/同步语义。加时间后缀让多个组在列表里可区分，
   *  重复了由用户自己删组，比误覆盖安全得多。 */
  _importGroupTitle(name) {
    const base = String(name || '').trim() || '导入的笔记';
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${base} · ${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  },

  /** 从笔记快照导入（入口：Obsidian 文件右键菜单）：预处理 → splitDraft → 新建写作组 → 铺卡。
   *  「拍照，不是链接」：只读原笔记一次，不追加到当前组、不重新导入、不回写原笔记。 */
  async _importNoteSnapshot(payload) {
    const p = payload || {};
    // 消息可能早于 mount（宿主在 app:ready 握手时就推）—— 等挂载就绪再动手，
    // 否则 setMode/铺卡会被 mount 尾部的读盘恢复覆盖掉。
    const ready = await this._whenMounted();
    if (!ready) {
      // 未挂载时屏幕消息条也不存在（_showScreenMsg 依赖 _el），回退到 Toast，
      // 否则用户点了右键菜单什么反馈都看不到。
      if (this._el) this._showScreenMsg('画布还没准备好，请稍后再试', 1600);
      else if (typeof Toast !== 'undefined' && Toast && typeof Toast.showToast === 'function') {
        Toast.showToast('画布还没准备好，请稍后再试', 'error');
      }
      return false;
    }
    const prep = prepareImport(p.content);
    if (!String(prep.text || '').trim()) {
      this._showScreenMsg('笔记没有可导入的内容', 1600);
      return false;
    }
    const chunks = WritingDoc.splitDraft(prep.text, MAX_LEN);
    if (!chunks.length) {
      this._showScreenMsg('没有识别到可切分的段落', 1600);
      return false;
    }
    if (this._mode !== 'write') {
      await ModeController.setMode({ state: this._state, ctrl: this }, 'write');
      if (this._mode !== 'write') {          // 正在读写/忙碌，切档被拒
        this._showScreenMsg('正在切换，请稍后再试', 1600);
        return false;
      }
    }
    const created = await ModeController.createWritingGroup({ state: this._state, ctrl: this }, {
      title: this._importGroupTitle(p.title),
      notePath: p.path || null,            // 仅溯源：删组时可提示「来自哪篇笔记」
      chunks,
    });
    if (!created) {                          // 被模式/忙碌锁拒绝（如另一处正在切档）
      this._showScreenMsg('画布正忙，请稍后再导入', 1600);
      return false;
    }
    if (prep.truncated) this._showScreenMsg('笔记较长，已截断导入', 1800);
    return true;
  },

  /** 复盘面板「打印」：把今日完成汇总文本出一卡到便签档（每一次打印追加一张，不覆盖、不去重）。
   *  编排同 _importNoteSnapshot：先等挂载（宿主可能在 app:ready 握手时就推来）、
   *  若不在便签档则先切过去并复查被拒情况，再走 _spawn 出单卡。
   *  文本由复盘面板按 MAX_LEN 上限拼好，这里不再切块 —— 用户要的是「一卡汇总」。 */
  async _printDailyCompleted(payload) {
    const p = payload || {};
    // 新链路：结构化凭据编码成标记串存进 note.text（零改模型，沿用全部保存/剔除/撤销链路）；
    // 旧链路兼容：没有 receipt 时退回纯文本。
    const MARK = '⟦BAMBOO_RECEIPT⟧';   // 与 ViewportCuller.parseReceipt 的标记头一致
    let text;
    if (p.receipt && typeof p.receipt === 'object') {
      try { text = MARK + JSON.stringify(p.receipt); }
      catch { return false; }
    } else {
      text = String(p.text || '').trim();
    }
    if (!text) return false;
    const ready = await this._whenMounted();
    if (!ready) {
      if (this._el) this._showScreenMsg('画布还没准备好，请稍后再试', 1600);
      else if (typeof Toast !== 'undefined' && Toast && typeof Toast.showToast === 'function') {
        Toast.showToast('画布还没准备好，请稍后再试', 'error');
      }
      return false;
    }
    if (this._mode !== 'notes') {
      await ModeController.setMode({ state: this._state, ctrl: this }, 'notes');
      if (this._mode !== 'notes') {          // 正在读写/切档被拒
        this._showScreenMsg('正在切换，请稍后再试', 1600);
        return false;
      }
    }
    // 用专用 paper='receipt'：任何内置/市场纸样的 [data-paper="X"] CSS 都命不中这张卡，
    // 避免当前纸样（如橘色花卉）串到凭据上；小票外观全由 RECEIPT_CSS 的 [data-tw-receipt] 提供。
    this._spawn(text, 'p', { paper: 'receipt' });
    this._showScreenMsg('今日完成已印成凭据', 1600);
    return true;
  },

  // ── 目标规划卡（v9 定稿：字段对齐产品 UI + 新建写入）──────────────────────
  /** 生成一张空白目标规划卡（便签档口令 /目标规划 触发）。 */
  _spawnGoalPlanCard() {
    const MARK = '⟦BAMBOO_GOAL_PLAN⟧';
    // 只留产品目标板块 UI 有的字段；currentValue 由宿主补 0
    const blank = {
      // 起点默认本地今天（按天粒度）；终点留空，由用户或 AI 依据背景时长补，避免伪造截止日
      v: 1, title: '', category: '', startDate: dateKeyOf(new Date()) || '', endDate: '',
      priority: 'medium',
      items: [{ name: '', targetValue: '100', dailyMin: '', startDate: '', endDate: '' }],
      synced: false,
    };
    this._spawn(MARK + JSON.stringify(blank), 'p', { paper: 'plain' });
    this._showScreenMsg('目标规划卡已生成 · 填好后点「发送到目标板块」', 2200);
  },

  /** 表单控件改动 → 回写 note.text（保留标记头），并即时落盘/量几何。 */
  _commitGoalPlan(card, plan) {
    const id = card && card.dataset && card.dataset.id;
    if (!id || !plan) return;
    const MARK = '⟦BAMBOO_GOAL_PLAN⟧';
    const text = MARK + JSON.stringify(plan);
    this._notes = this._notes.map((n) => n.id === id ? Object.assign({}, n, { text }) : n);
    if (typeof this._measureCard === 'function') this._measureCard(card);
    if (typeof this._scheduleSave === 'function') this._scheduleSave();
  },

  /** 点「发送到目标板块」：经桥接发 app:createGoalFromPlan，宿主负责读回合并/去重/写回/通知。 */
  _syncGoalPlan(card, plan) {
    const id = card && card.dataset && card.dataset.id;
    if (!id || !plan) return;
    const textEl = card.querySelector('.tw-card-text');
    const msg = (textEl && textEl.querySelector('.gp-msg')) || null;
    const fail = (m) => { if (msg) msg.textContent = m; };
    if (!(plan.title || '').trim()) { fail('请先填目标标题'); return; }
    if (!(plan.items || []).some((it) => (it.name || '').trim())) { fail('请至少填一个子项名称'); return; }
    if (typeof msg !== 'undefined' && msg) msg.textContent = '正在同步…';
    const send = () => {
      if (typeof window === 'undefined' || !window.storageManager || typeof window.storageManager.createGoalFromPlan !== 'function') {
        fail('同步通道暂不可用'); return;
      }
      Promise.resolve(window.storageManager.createGoalFromPlan({ plan, cardId: id }))
        .then((res) => {
          if (res && res.ok === false) { fail(res.error || '发送失败'); return; }
          // 同步成功：保留规划卡（synced=true），是否「转为便签」由用户自己点（不可逆，不自动做）
          const next = Object.assign({}, plan, { synced: true });
          this._commitGoalPlan(card, next);
          const updated = Number(res && res.updated) || 0;
          const added = Number(res && res.added) || 0;
          const summary = (updated || added)
            ? [updated ? `更新 ${updated} 项` : '', added ? `新增 ${added} 项` : ''].filter(Boolean).join('、')
            : (res && res.mode === 'create' ? '已新建' : '已是最新');
          const syncMsg = `已同步到目标板块 · ${summary}；已完成进度保留`;
          if (msg) msg.textContent = syncMsg + ' · 可点「转为便签」收成只读便签';
          this._showScreenMsg(`目标已同步到目标板块 · ${summary}`, 1600);
          // 重绘以更新按钮（重新发送 + 转为便签）
          if (typeof this._applyCardText === 'function' && textEl) {
            this._applyCardText(textEl, { text: '⟦BAMBOO_GOAL_PLAN⟧' + JSON.stringify(next), level: 'p' });
          }
        })
        .catch((e) => fail('发送失败：' + (e && e.message ? e.message : '未知错误')));
    };
    send();
  },

  /** 目标规划卡 → 目标专属便签（只读格式便签）。
   *  「转变」是单向的：数据保留结构化（⟦BAMBOO_GOAL_PLAN⟧ + graduated:true），但呈现为只读格式
   *  （无输入控件/无规划按钮）；普通便签能力（拖动/缩放/换纸样/删除/导出等）全部保留。 */
  _graduateGoalPlanCard(card, plan) {
    const id = card && card.dataset && card.dataset.id;
    if (!id || !plan) return;
    const textEl = card.querySelector('.tw-card-text');
    const next = Object.assign({}, plan, { graduated: true });
    const nextText = '⟦BAMBOO_GOAL_PLAN⟧' + JSON.stringify(next);
    // 模型：结构化数据保留（graduated 标记），宽度倍率归 1
    this._notes = this._notes.map((n) => n.id === id
      ? Object.assign({}, n, { text: nextText, paperW: 1 })
      : n);
    // 卡片：从规划卡身份切到专属便签身份（移除规划卡专用宽度手柄）
    card.removeAttribute('data-tw-goalplan');
    card.setAttribute('data-tw-goalnote', '1');
    card.dataset.paperW = '1';
    card.style.removeProperty('--tw-paper-w');
    const widthHandle = card.querySelector('.tw-card-width');
    if (widthHandle) widthHandle.remove();
    if (textEl) {
      delete textEl.dataset.twGoalplan;
      textEl._goalPlan = null;
    }
    // 按专属便签重渲染正文（renderCardText → graduated 分支 → renderGoalPlanNote）
    if (typeof this._applyCardText === 'function' && textEl) {
      this._applyCardText(textEl, { text: nextText, level: card.dataset.level || 'p' });
    }
    if (typeof this._measureCard === 'function') this._measureCard(card);
    if (typeof this._scheduleSave === 'function') this._scheduleSave();
    this._showScreenMsg('目标已发送到目标板块，卡片已转为便签', 1800);
  },

  /** AI 细化 / 重新细化：空卡=直接生成；有子项=带已有方案复盘后重规划。
   *  手动添加/编辑过的子项（origin:'manual'）在重新细化时保留，只替换 AI 生成的（origin:'ai'）。
   *  重新细化一次点击直接执行（按钮在途锁防重复），并压一帧撤销快照。 */
  _aiRefineGoalPlan(card, plan) {
    const textEl = card && card.querySelector ? card.querySelector('.tw-card-text') : null;
    const setMsg = (m) => {
      const el = textEl && textEl.querySelector('.gp-msg');
      if (el) el.textContent = m;
    };
    // 在途锁：同一张卡的 AI 细化请求没回来前，重复点击一律拒绝（按钮会显示「正在处理」）。
    // 状态放在 ctrl 上按卡片 id 记录，卡片重绘/重建后仍能拦住重复请求。
    if (!card) return;
    const id = (card.dataset && card.dataset.id) || card;
    this._aiRefineBusyIds = this._aiRefineBusyIds || new Set();
    if (this._aiRefineBusyIds.has(id) || (card && card._aiRefineBusy)) {
      setMsg('正在处理，请稍候');
      return;
    }
    // 基础信息门禁：目标 / 分类 / 起点日期。终点允许留空——由背景时长或用户后续补，
    // 否则新卡刚默认了起点却仍被「日期范围未填完」拦住，AI 也就没法帮忙推算终点。
    const p = plan || {};
    const title = String(p.title || '').trim();
    const hint = String(p.hint || '').trim();
    const categoryText = String(p.category || '').trim();
    if (title.length > GOAL_PLAN_TITLE_MAX || hint.length > GOAL_PLAN_HINT_MAX || categoryText.length > GOAL_PLAN_CATEGORY_MAX) {
      setMsg(`目标名不超过 ${GOAL_PLAN_TITLE_MAX} 字，背景不超过 ${GOAL_PLAN_HINT_MAX} 字，分类不超过 ${GOAL_PLAN_CATEGORY_MAX} 字`);
      return;
    }
    // 日期边界：背景里出现明确时长/日期才算“用户授权 AI 改期”；“每天/每周”这种日常节奏不算。
    const hasExplicitDateHint = /(?:20\d{2}[-/.]\d{1,2}|\d{1,2}月\d{1,2}日?|\d{1,2}[-/.]\d{1,2}|今天|明天|后天|本周|下周|本月|下月|年底|截止|之前|以内|内完成|花[一二三四五六七八九十百千万两0-9]+个?(?:天|周|月|年)|[一二三四五六七八九十百千万两0-9]+\s*个?(?:天|周|月|年)(?:内|完成|搞定|学完|读完|拿到|考完)?)/.test(hint);
    const hasExplicitStartHint = /(?:从\s*(?:20\d{2}[-/.]\d{1,2}|\d{1,2}月\d{1,2}日?|今天|明天|下周|下月)|起点\s*(?:改为|是)|开始时间\s*(?:改为|是))/.test(hint);
    const missing = [];
    if (!title) missing.push('目标');
    if (!categoryText) missing.push('分类');
    if (!String(p.startDate || '').trim()) missing.push('起点日期');
    if (missing.length) { setMsg('请先填完基础信息：' + missing.join('、')); return; }

    // 可落地性统一交给 AI 评估闸门（含玩梗 / 虚构身份 / 纯许愿 / 期限与范围不匹配）。
    // 本地只校验基础信息，不再维护会漏的关键词规则；评估未通过时宿主回统一拒绝文案。
    if (typeof window === 'undefined' || !window.storageManager || typeof window.storageManager.aiRefineGoalPlan !== 'function') {
      setMsg('AI 细化通道暂不可用'); return;
    }
    const cur = Array.isArray(plan.items) ? plan.items : [];
    const named = cur.filter((it) => it && String(it.name || '').trim());
    const reRefine = named.length > 0;

    // 重新细化一次点击直接执行：手动子项保留，提交前压撤销快照；不再用倒计时二次确认。
    setMsg('正在让 AI 细化…');

    // 请求编号：旧回包即使晚到也不提交；配合上面的在途锁，避免重复点击/卡片重建后串线。
    this._aiRefineReqSeq = this._aiRefineReqSeq || new Map();
    const reqId = (this._aiRefineReqSeq.get(id) || 0) + 1;
    this._aiRefineReqSeq.set(id, reqId);
    this._aiRefineBusyIds.add(id);
    card._aiRefineBusy = true;
    card._aiRefineReqId = reqId;
    const aiBtn = () => (textEl && textEl.querySelector('.gp-ai-inline')) || null;
    if (aiBtn()) { aiBtn().textContent = '正在处理'; aiBtn().disabled = true; }
    const isStale = () => card._aiRefineReqId !== reqId || this._aiRefineReqSeq.get(id) !== reqId;
    const finish = (hasItems = reRefine) => {
      this._aiRefineBusyIds.delete(id);
      card._aiRefineBusy = false;
      if (card._aiRefineReqId === reqId) card._aiRefineReqId = 0;
      const btn = aiBtn();
      if (btn && btn.textContent === '正在处理') {
        btn.disabled = false;
        btn.textContent = hasItems ? '重新细化' : 'AI 细化';
      }
    };

    // 带上下文：把已有子项（名/每日量/目标值）交给宿主，供 prompt 复盘
    const existingItems = named.map((it) => ({
      name: String(it.name || '').trim(),
      dailyMin: String(it.dailyMin || '').trim(),
      targetValue: String(it.targetValue || '').trim(),
    }));
    Promise.resolve(window.storageManager.aiRefineGoalPlan({
      title,
      category: String(p.category || '').trim(),
      startDate: String(p.startDate || '').trim(),
      endDate: String(p.endDate || '').trim(),
      hint: String(p.hint || '').trim(),
      existingItems,
    })).then((res) => {
      if (isStale()) return;
      try {
        if (!res || res.ok === false) { setMsg((res && res.error) || 'AI 细化失败'); return; }
        const items = Array.isArray(res.items) ? res.items : [];
        if (!items.length) { setMsg('AI 没有返回可用子项，请重试'); return; }

        // 重新细化：保留 manual 子项（含用户改过的），替换 ai 子项；空卡则全部替换
        const kept = reRefine ? named.filter((it) => it.origin !== 'ai') : [];
        const names = new Set(kept.map((it) => String(it.name || '').trim()));
        const added = [];
        for (const it of items) {
          const name = String((it && it.name) || '').trim();
          if (!name || names.has(name)) continue;
          added.push({
            name,
            targetValue: it.targetValue != null ? String(it.targetValue) : '',
            dailyMin: it.dailyMin != null ? String(it.dailyMin) : '',
            startDate: '', endDate: '',
            origin: 'ai',
          });
          names.add(name);
        }
        if (!added.length) { setMsg('AI 生成的子项与已有子项同名，未新增'); return; }
        // 日期边界：起点是用户硬约束，终点是可计算软约束。
        //  - 终点空：AI 可补终点（起点保持用户原值）；
        //  - 终点已填：只有背景明确给日期/时长时才改终点；
        //  - 起点只有在背景明确要求改起点时才允许改；
        //  - 背景无日期信息时，AI 即使吐了日期也不自动覆盖。
        const dateRe = /^\d{4}-\d{2}-\d{2}$/;
        const aiStart = typeof res.startDate === 'string' && dateRe.test(res.startDate) ? res.startDate : '';
        const aiEnd = typeof res.endDate === 'string' && dateRe.test(res.endDate) ? res.endDate : '';
        const curStart = String(p.startDate || '').trim();
        const curEnd = String(p.endDate || '').trim();
        const wasEndEmpty = !curEnd;
        let nextStart = curStart;
        let nextEnd = curEnd;
        let dateMsg = '';
        if (aiEnd && (!curStart || dateRe.test(curStart) && curStart <= aiEnd)) {
          if (hasExplicitStartHint && aiStart && aiStart <= aiEnd) {
            // 用户明确改起点（如「从 2 月 1 日开始三个月」）→ 允许整段替换
            nextStart = aiStart;
            nextEnd = aiEnd;
          } else if (!curStart && aiStart && aiStart <= aiEnd) {
            // 起点缺失（理论上基础门禁会拦，这里兜底）→ 用 AI 起点
            nextStart = aiStart;
            nextEnd = aiEnd;
          } else if (!curEnd) {
            // 只补终点：起点严格保持用户原值
            nextEnd = aiEnd;
          } else if (hasExplicitDateHint && curStart && curStart <= aiEnd) {
            // 终点已填但背景明确给出日期/时长 → 允许改终点
            nextEnd = aiEnd;
          }
        }
        const dateChanged = nextStart !== curStart || nextEnd !== curEnd;
        if (dateChanged) {
          dateMsg = nextStart !== curStart && nextEnd !== curEnd
            ? `；已按背景把日期范围调整为 ${nextStart} 至 ${nextEnd}`
            : nextEnd !== curEnd
              ? (wasEndEmpty ? `；已补截止日 ${nextEnd}` : `；已按背景把截止日调整为 ${nextEnd}`)
              : `；已按背景把起点调整为 ${nextStart}`;
        }
        const next = Object.assign({}, plan, {
          items: kept.concat(added),
          ...(dateChanged ? { startDate: nextStart, endDate: nextEnd } : {}),
        });
        // 批量替换值得单独留撤销快照（普通 gpchange 不进栈）
        if (this._undoStack && typeof this._undoStack.push === 'function') this._undoStack.push();
        this._commitGoalPlan(card, next);
        const baseMsg = reRefine
          ? `已复盘重新生成 ${added.length} 项，保留 ${kept.length} 项手动`
          : `AI 已细化出 ${added.length} 个子项`;
        const msgText = baseMsg + dateMsg + '；目标板块内容需重新发送';
        this._showScreenMsg(msgText, 1800);
        if (typeof this._applyCardText === 'function' && textEl) {
          this._applyCardText(textEl, { text: '⟦BAMBOO_GOAL_PLAN⟧' + JSON.stringify(next), level: 'p' });
          setMsg(msgText);
        }
        finish(true);
      } finally {
        // 早退分支（失败 / 无可用子项 / 同名）也要解锁，不能把按钮永久卡在「正在处理」
        if (card._aiRefineBusy) finish();
      }
    }).catch((e) => {
      if (isStale()) return;
      setMsg('AI 细化失败：' + (e && e.message ? e.message : '未知错误'));
      finish();
    });
  },

  /** 思维子弹选区 → 写作模式大纲卡：单块注入，得到恰好一张 ul 卡（不切块、不建连线链）。
   *  与 _importNoteSnapshot 同款编排：先等挂载就绪、再切档并复查、再建组；
   *  选区快照由调用方在切档前抓完（切档会 deactivate 导图清空选区）。
   *  这里刻意不过 prepareImport：正文由我们自己的节点文本生成，不该被 HTML 剥离改写。
   *  title 由调用方带方向后缀（·大纲）；count 为选中的子弹数，仅用于成功提示。 */
  async _sendMindmapOutlineToWrite(md, title, count) {
    const ready = await this._whenMounted();
    if (!ready) {
      if (this._el) this._showScreenMsg('画布还没准备好，请稍后再试', 1600);
      else if (typeof Toast !== 'undefined' && Toast && typeof Toast.showToast === 'function') {
        Toast.showToast('画布还没准备好，请稍后再试', 'error');
      }
      return false;
    }
    const text = String(md == null ? '' : md).trim();
    if (!text) { this._showScreenMsg('没有可发送的大纲内容', 1600); return false; }
    if (this._mode !== 'write') {
      await ModeController.setMode({ state: this._state, ctrl: this }, 'write');
      if (this._mode !== 'write') {          // 正在读写/忙碌，切档被拒
        this._showScreenMsg('正在切换，请稍后再试', 1600);
        return false;
      }
    }
    const groupTitle = String(title == null ? '' : title).trim() || '思维子弹·大纲';
    const created = await ModeController.createWritingGroup({ state: this._state, ctrl: this }, {
      title: groupTitle,
      notePath: null,
      chunks: [{ text, level: 'ul' }],   // 单块 → createWritingGroup 走 _spawn 分支，恰好一张卡
    });
    if (!created) {                          // 被模式/忙碌锁拒绝
      this._showScreenMsg('画布正忙，请稍后再发送', 1600);
      return false;
    }
    const n = Number.isFinite(Number(count)) ? Number(count) : 0;
    this._showScreenMsg('已新建写作组〈' + groupTitle + '〉：1 张大纲卡' + (n > 0 ? '（' + n + ' 颗子弹）' : ''), 1800);
    return true;
  },

  /** 长文导入：把 splitDraft 切好的块序列一次性铺成文章（一步撤销、一次重排）。
   *  每块已各自定级（标题/列表/引用/正文），顺序即文章顺序；落点由 _spawn 接在文章流末尾。 */
  _importDraft(chunks) {
    if (!chunks || chunks.length < 2) return;
    if (this._undoStack) this._undoStack.push();   // 整篇导入作为一步撤销，避免逐块撤销
    // 捕获「导入前的文末卡」，导入后把新块接在它后面，形成连续连线链
    let prevLast = null;
    this._notes.forEach((n) => {
      if (Number.isFinite(n.seq) && (!prevLast || n.seq > prevLast.seq)) prevLast = n;
    });
    const ids = [];
    chunks.forEach((c) => {
      // skipWriteOrder：末尾 reflowWriteOrder 会统一刷一次，避免逐块全量刷新（O(K×N)）
      const card = this._spawn(c.text, c.level, { skipEnsureVisible: true, skipWriteOrder: true, inPlace: true });
      if (card && card.dataset && card.dataset.id) ids.push(card.dataset.id);
    });
    // 默认进入「连线状态」：导入块按顺序连成链（含与上文的衔接），文章顺序即连线顺序。
    // 去重后整批写入 _links，由后续 reflowWriteOrder 统一渲染连线 + 刷新顺序徽标（只算一次，
    // 避免逐条 _addLink 触发 N 次定序刷新；连线定序的幂等性由 seen 去重兜底）。
    const seen = new Set(this._links.map((l) => l.from + '>' + l.to));
    const chainOnce = (f, t) => {
      if (!f || !t || f === t) return;
      const key = f + '>' + t;
      if (seen.has(key)) return;
      seen.add(key);
      this._links.push({ from: f, to: t, route: 'bezier', bend: 0, dash: 'solid' });
    };
    if (prevLast && prevLast.id) chainOnce(prevLast.id, ids[0]);
    for (let i = 1; i < ids.length; i += 1) chainOnce(ids[i - 1], ids[i]);
    // 顺流/分幕重排（skipUndo：撤销点已在上面留过，避免两步撤销）
    PersistenceCoordinator.reflowWriteOrder({ state: this._state, ctrl: this }, { skipUndo: true });
    const firstCard = ids.length ? (this._mountedCards && this._mountedCards.get(ids[0])) : null;
    if (firstCard) this._ensureCardVisible(firstCard);   // 只把首块带进视野，避免逐张校正导致画布乱跳
    this._showScreenMsg('IMPORTED ' + chunks.length + ' BLOCKS', 2200);
  },

  /** 面板语义随模式切换：屏幕标题/右侧元信息、输入框 placeholder 与草稿、机身键语义。
   *  三个机身键（纸样/字体/排版）经 ModePolicy 策略表分派，**三档各自都有真实动作**：
   *  便签=切纸样/切字体/一键排版；写作=整篇预览/存快照/顺流⇄分幕；导图=子弹样式/导出落库/曲线⇄直线。
   *  故它们永远可用（`el.disabled = false` 是无条件重置），没有任何一档需要置灰。
   *  【2026-10-14 更正】此处原注释写「纸样/字体/排版只对便签有意义，导图模式下必须置灰」——
   *  那是策略表上线前的过时描述，与实现相反：真置灰会让导图档这三个键变不可用，属功能倒退。 */
    _applyModeChrome() { return ModeController.applyModeChrome({ state: this._state, ctrl: this }); },

  /** 屏幕右上角元信息按档回显：导图=子弹数/连线数；写作=卡片数/连线数；便签是静态的 FONT·PAPER。
   *  写作档的数字由 _refreshWriteOrder 驱动刷新 —— 它覆盖了增删卡/连线/拖动/切档全部时机。 */
    _refreshScreenMeta() { return ModeController.refreshScreenMeta({ state: this._state, ctrl: this }); },

  /** 构建一张卡片 DOM（不含定位与文本填充），绑定删除与拖拽。
   *  note: { id, font, paper, date, level } —— 数据属性写入 dataset 供落盘收集。 */
    _createCardEl(note) { return CardViewManager.createCardEl({ state: this._state, ctrl: this }, note); },

  /** 写作档：从输入框文本里嗅出结构级别（Markdown 行首前缀）。
   *  "# "→h1 … "###### "→h6、" > "→引用、" - "/" * "→无序、" 1. "/" 1)"→有序、
   *  " - [ ] "→待办；其余当正文。只解析首行，剥掉前缀后把余文交回正文。 */
    _detectWriteLevel(raw) { return CardViewManager.detectWriteLevel({ state: this._state, ctrl: this }, raw); },

  /** 生成一张纸条卡片：文本呈现 + 可拖拽 + 落盘。
   *  write 模式允许传入 level（由输入框的 Markdown 前缀推导，如 "# " → h1），
   *  便签/导图模式不传，落到默认正文。
   *  【呈现方式按模式分流】写作档一次性落全文（连续成文不该等字一个个蹦）；
   *  便签档才是逐字打字 —— 那是寻呼机的签名动效。 */
  _spawn(text, level, opts) {
    if (!text) {
      if (typeof Toast !== 'undefined') Toast.showToast('请先输入文字', 'error');
      return;
    }
    const o = opts || {};
    // 原地粘贴不走打印仪式：不闪 TRANSMITTING、不放吐纸音效、不播 .tw-feed、不抢输入框焦点
    if (!o.inPlace) {
      this._showScreenMsg('TRANSMITTING...', 1500);
      // 吐纸音效（在用户手势内触发：点 PRINT / Cmd+Enter 已建立并 resume 音频上下文）
      this._ensureAudio();
      this._playFeedSound();
    }
    const canvas = this._canvas;
    // 同类型粘贴可带原卡样式覆盖（font/paper/fontScale/rot/zoom）；普通打字仍取全局档位
    const font = o.font || FONTS.concat(MARKET_FONTS)[this._fontIdx];
    const paper = o.paper || PAPERS[this._paperIdx];
    const date = this._now();
    const id = WritingDoc.newId();
    const card = this._createCardEl({ id, font, paper, date, level, fontScale: o.fontScale, rot: o.rot, zoom: o.zoom, paperW: o.paperW, text });

    // 落点按模式分流：
    //  便签档 —— 以打字机中轴线吐纸，垂直停在画布中央略偏上（纸是从机器里吐出来的）。
    //  写作档 —— 接在文章末尾（有选中卡时接在选中组之后）。
    //            画布此时是一篇自上而下的文章，新卡落在中央会打断成文流，
    //            每打一张都得手动归位（或重跑一次顺流重排）—— 这是本档最大的日常摩擦。
    card.style.zIndex = String(++this._zTop);
    canvas.appendChild(card);
    const cr = canvas.getBoundingClientRect();
    const cw = card.offsetWidth || 340;
    const ch = card.offsetHeight || 200;
    // 【性能】批量导入（_importDraft 传 skipWriteOrder=true）时跳过锚点计算：
    // _spawnAnchorCard → _orderCards() 是一次 map + sort，逐块调用会让导入变成 O(K·N log N)。
    // 而导入末尾本就会跑一次 reflowWriteOrder 统一重排，锚点算出的落点随即被覆盖 —— 纯属浪费。
    // 单张新建（打字回车）不传该标记，锚点照旧，保证新卡接在文章流末尾。
    const anchor = ((this._mode === 'write') && !(opts && opts.skipWriteOrder))
      ? this._spawnAnchorCard(card)
      : null;
    if (anchor) {
      // 文章流：与锚点卡左对齐、落在其下方 WRITE_FLOW_GAP 处（与顺流重排同一间距）。
      // 刻意不做吐纸堆叠错位：那是为了「看见下面压着纸」，文章里没有这个语义。
      // 锚点信息由 _spawnAnchorCard 给出：在屏取 DOM 实测值，离屏（被剔）取模型坐标 + 几何缓存高度。
      card.style.left = anchor.x + 'px';
      card.style.top = (anchor.y + (anchor.h || 0) + WRITE_FLOW_GAP) + 'px';
      card.style.bottom = 'auto';
    } else if (o.inPlace) {
      // 原地粘贴：直接落在调用方算好的画布坐标，不经出纸口、不做叠纸错位
      card.style.left = (Number.isFinite(o.x) ? o.x : 0) + 'px';
      card.style.top = (Number.isFinite(o.y) ? o.y : 0) + 'px';
      card.style.bottom = 'auto';
    } else {
      const beeperEl = this._el.querySelector('.tw-beeper');
      const br = beeperEl.getBoundingClientRect();
      // 出纸口中心在「屏幕」上的 X；换算回「画布坐标」须扣除缩放比 s（getBoundingClientRect 的
      // left/width 都是屏幕像素，rect 已含 scale）。此前用屏幕像素差直接当画布坐标，缩放≠100% 时错位。
      const s = CanvasViewport.getScale(this);
      const cxCanvas = (br.left + br.width / 2 - cr.left) / s;   // 出纸口中心的画布 X
      // 机身顶边的画布 Y —— 这才是「出纸口」的真实位置。
      // 此前用 (canvasH - ch)/2（画布垂直居中）近似，但机身是画布下方独立的一行 flex 项
      // （.tw-beeper margin-top:auto 推到底部），画布中央离打字机很远，
      // 于是纸浮在半空、不像从机器里吐出来的。
      const outletTopCanvas = (br.top - cr.top) / s;
      // 吐纸位叠放：纸的下沿贴机身顶边，再沉 EJECT_SINK 探入机身后方被遮（z:30 > 20），
      // 形成「从出纸口吐出」；只逐张做小幅上错位 —— 像纸一张张叠出来，能看到下面还压着纸。
      // 刻意不做「互不重叠」的搬移：那样纸就不是从打印机吐出来的了。
      const stackIdx = this._spawnIdx++ % STACK_LEVELS;
      // 【P4】吐纸错位堆叠是「看见下面压着纸」的便签隐喻，文章里没有这个语义 ——
      // 写入档不做错位，新卡从文章流起点（或锚点）干净接续。
      const stackOffset = (this._mode === 'write')
        ? 0
        : ((STACK_LEVELS - 1) / 2 - stackIdx) * STACK_STEP;  // 新纸逐张上叠（内容像素）
      card.style.left = (cxCanvas - cw / 2) + 'px';
      card.style.top = (outletTopCanvas - ch + EJECT_SINK + stackOffset) + 'px';
      card.style.bottom = 'auto';
      // 暂存出纸参数：此刻 ch 是空卡高度，文本渲染后要按真实高度重算（底部钉住出纸口）
      card._eject = { outletTopCanvas, cxCanvas, cw, stackOffset };
    }
    // 连续编辑改走 WritingDoc 原语：新卡即时进入规范模型（x/y 取刚算出的落点、
    // 视觉属性取卡片实际应用的 dataset 值），保存/撤销/导出自此同源。
    // 【顺序一等数据】必须带 seq = 当前最大 + 1（接文末）。
    //  漏掉会让新卡 seq === undefined，被 cardsByReadingOrder 按 0 参与排序 → 新卡被排到最前、
    //  徽标显示 1（而非应得的文末序号），这正是「新建卡序号不对」的根因。
    //  此处是手写对象字面量建卡，未走 WritingDoc.addNote，故 seq 必须在本地补上。
    const maxSeq = this._notes.reduce((m, n) => (Number.isFinite(n.seq) && n.seq > m ? n.seq : m), -1);
    this._notes = this._notes.concat([{
      id,
      seq: maxSeq + 1,
      text: text || '',
      x: parseFloat(card.style.left) || 0,
      y: parseFloat(card.style.top) || 0,
      font: card.dataset.font || DEFAULT_FONT,
      paper: card.dataset.paper || 'plain',
      level: card.dataset.level || 'p',
      date: card.dataset.date || '',
      zoom: parseFloat(card.dataset.zoom) || 1,
      fontScale: Number(card.dataset.fontScale) || 1,
      paperW: Number(card.dataset.paperW) || 1,
      rot: Number(card.dataset.rot) || 0,
      }]);
      this._mountedCards.set(id, card);   // 登记到挂载表（视口剔除据此判断在屏/离屏；须早于任何 cull 触发，避免重复建卡）
      // 【P8 空间索引】新卡立刻进几何单源（落点 + 默认尺寸），否则打字中途的 cull pass 会把它误卸载；
      // 经 ViewportCuller.setGeom 同时刷 geo / spatial，挂载后 _measureCard 会覆盖为实测尺寸。
      ViewportCuller.setGeom({ state: this._state, ctrl: this }, id, {
        x: parseFloat(card.style.left) || 0,
        y: parseFloat(card.style.top) || 0,
        w: 340, h: 200,
        rot: Number(card.dataset.rot) || 0,
      });
    // 注：写作档的「把新卡带进视野」不在这里做 —— 此刻文本还没落、卡片高度是空卡高度，
    // 算出来的偏移会白校正一次。挪到下面文本写完之后（详见 write 分支内的调用）。

    // 吐纸入场：从打印口下方弹入就位（.tw-feed 关键帧在 base.css）。
    // 仅打字打印的新便签挂此 class；原地粘贴与 _restore 重建历史便签不挂，故不重放动画。
    // 【连线漂移根因】tw-feed 的 translateY(300px)→0 会改变 getBoundingClientRect，
    // 而连线端点正是读 rect（getGeom）；动画中途的重绘会把端点画在半空，动画结束后
    // 若不重绘，线就停在漂移位置（用户「动一下」触发重绘才归位）。故 animationend
    // 移除 class 后必须补测几何 + 重绘连线，让端点回到最终落位。
    if (!o.inPlace) {
      card.classList.add('tw-feed');
      const onFeedEnd = (ev) => {
        if (ev && (ev.target !== card || ev.animationName !== 'tw-feed')) return;
        card.removeEventListener('animationend', onFeedEnd);
        card.classList.remove('tw-feed');
        if (typeof this._measureCard === 'function') this._measureCard(card);
        if (typeof this._scheduleRenderLinks === 'function') this._scheduleRenderLinks();
      };
      card.addEventListener('animationend', onFeedEnd);
    }

    const textEl = card.querySelector('.tw-card-text');

    // 两档都即时落全文：捕获/阅读零等待。便签曾有的逐字打字（"设备签名"表演）连同一整套
    // pendingText / 计时器 / 钉屏状态机，已作为过度工程移除。
    // 刻意保留吐纸入场 .tw-feed（上方）：它不是逐字累进、不拖慢阅读，让新卡有「落到画布上」的存在感。
    // 【投影口径必须与刷新一致】以前这里直接 textContent = text，新建 / 整篇导入的卡上会露出
    // `**` / `|` / `- [ ]` 等原始标记，只有刷新（恢复 → 重新挂载卡 → 富投影）才变成渲染后的样子 ——
    // 表现为「贴进一篇文章不会立刻渲染，刷新才有」。改走 _applyCardText 后两条路径同口径。
    if (typeof this._applyCardText === 'function') {
      this._applyCardText(textEl, { text: text || '', level: level || card.dataset.level || 'p' });
    } else {
      textEl.textContent = text;   // 测试 harness 的简化 ViewportCuller：降级为纯文本，不炸调用方
    }
    // 建卡时模型尚未 concat 本卡，写回文本后要补刷一次「转思维子弹」钮的可用态
    if (typeof this._refreshToMindmap === 'function') this._refreshToMindmap(card);
    // 新增卡片是结构性变更：跳过防抖立即落盘，避免「打完字立刻硬杀」丢掉整张新卡。
    // skipFlush：Alt 拖动复制批量克隆时由调用方在整批完成后统一落盘一次，避免逐张同步写盘。
    if (!(opts && opts.skipFlush)) {
      if (typeof this._flushSave === 'function') this._flushSave(); else this._scheduleSave();
    }
    // 追加到文末的新卡多半在视野之外，且此刻文本刚落定、卡片才是最终高度 ——
    // 必须等到这里再校正，否则按空卡高度算是白校正一次（成文流会看着是断的）。
    // 批量导入时由调用方统一校正首块，避免逐张校正导致画布乱跳，故可跳过此处。
    if (this._mode === 'write' && !(opts && opts.skipEnsureVisible)) this._ensureCardVisible(card);

    // 清空输入，便于连续生成（原地粘贴不抢输入框焦点）
    if (!o.inPlace && this._input) {
      this._input.value = '';
      if (typeof this._input.focus === 'function') this._input.focus();
    }

    // 【出纸精度】便签档：文本落定后按真实高度重算落点，让卡片底部严格钉在出纸口
    // （机身顶边 + 极浅探入），避免高卡/矮卡因空卡高度偏差穿过机身下方。行业做法是
    // "measure-after-layout + 机身做遮罩"：机身高 z-index 已盖住探入段，这里只需底部对齐。
    if (card._eject && this._mode !== 'write') {
      const ej = card._eject;
      const realH = card.offsetHeight || 200;   // 极端情况下 DOM 未布局，回退空卡基准
      card.style.top = (ej.outletTopCanvas - realH + EJECT_SINK + ej.stackOffset) + 'px';
      card.style.left = (ej.cxCanvas - (card.offsetWidth || ej.cw) / 2) + 'px';
      this._notes = this._notes.map((n) => n.id === id
        ? Object.assign({}, n, { y: parseFloat(card.style.top) || n.y, x: parseFloat(card.style.left) || n.x })
        : n);
      delete card._eject;
    }
    this._measureCard(card);            // 文本已落定：量一次几何进缓存，连线/剔除都读它
    // 新卡入画布：刷新写作档顺序徽标。
    // 批量导入时跳过：_importDraft 末尾会统一 reflowWriteOrder 一次，
    // 逐卡刷新会退化成 O(K×N)（K 块 × N 卡全量排序 + querySelector）。
    if (!opts || !opts.skipWriteOrder) this._refreshWriteOrder();

    // 超出上限删最早（DOM 顺序即时间序），并在落盘时同步
    this._enforceCap();
    this._applyLod();   // 新建后复算 LOD：写作档靠打字涨过 120 张时 dense 降级及时生效（否则停滞到下次重建）
    return card;
  },

  // —— 吐纸音效（Web Audio 轻量合成，无需外部音频文件，对齐 incense 火折子音效范式） ——
  /** 提前在用户手势（点 PRINT / Cmd+Enter）内创建并恢复音频上下文，
   *  保证随后的吐纸音效能正常出声（自动播放策略：非手势内 resume 会被拒绝 → 静音）。 */
  _ensureAudio() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!this._audioCtx) this._audioCtx = new AC();
      if (this._audioCtx.state === 'suspended') { try { this._audioCtx.resume(); } catch (_) { /* 忽略 */ } }
    } catch (_) { /* 音频不可用时静默 */ }
  },

  /** 吐纸音效：模拟齿轮棘轮逐齿送纸的"咔哒"——几声极轻的带通噪声脉冲 + 高频金属"哒"，
   *  末声稍重作"出纸落定"。整体增益很低（极轻），不打断打字专注。 */
  _playFeedSound() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!this._audioCtx) this._audioCtx = new AC();
      const ctx = this._audioCtx;
      if (ctx.state === 'suspended') { try { ctx.resume(); } catch (_) { /* 忽略 */ } }
      const now = ctx.currentTime;
      const out = ctx.createGain();
      out.gain.value = 0.13;            // 整体增益（较明显但不刺耳）
      out.connect(ctx.destination);

      // 棘轮：4 齿轻咔 + 末声落定，间隔 ~70ms 似纸张被逐齿送出
      const teeth = 4;
      const gap = 0.07;
      for (let k = 0; k < teeth; k++) this._feedTick(ctx, out, now + k * gap, false);
      this._feedTick(ctx, out, now + teeth * gap + 0.05, true);
    } catch (_) { /* 音频不可用时静默 */ }
  },

  /** 子弹音效：打字机「射出」一颗子弹时的 "咔——咻"。
   *  先一声机械字锤击打（高频短噪），紧接一段快速下滑的方波 "pew"，极轻、短促，
   *  与齿轮转动音（呜+咔）、吐纸音（棘轮咔哒）都区分开，不淹没打字。 */
  _playBulletSound() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!this._audioCtx) this._audioCtx = new AC();
      const ctx = this._audioCtx;
      if (ctx.state === 'suspended') { try { ctx.resume(); } catch (_) { /* 忽略 */ } }
      const now = ctx.currentTime;
      const out = ctx.createGain();
      out.gain.value = 0.14;
      out.connect(ctx.destination);

      // 字锤击打「咔」：极短高通噪声脉冲
      const tl = 0.035;
      const tlBuf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * tl), ctx.sampleRate);
      const td = tlBuf.getChannelData(0);
      for (let i = 0; i < td.length; i++) td[i] = (Math.random() * 2 - 1) * (1 - i / td.length);
      const ts = ctx.createBufferSource(); ts.buffer = tlBuf;
      const tf = ctx.createBiquadFilter(); tf.type = 'highpass'; tf.frequency.value = 2000;
      const tg = ctx.createGain();
      tg.gain.setValueAtTime(0.5, now);
      tg.gain.exponentialRampToValueAtTime(0.001, now + tl);
      ts.connect(tf); tf.connect(tg); tg.connect(out);
      ts.start(now); ts.stop(now + tl + 0.01);

      // 子弹「咻」：快速下滑方波（pew）
      const osc = ctx.createOscillator(); osc.type = 'square';
      osc.frequency.setValueAtTime(820, now + 0.012);
      osc.frequency.exponentialRampToValueAtTime(210, now + 0.13);
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.0001, now + 0.012);
      og.gain.exponentialRampToValueAtTime(0.5, now + 0.03);
      og.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
      osc.connect(og); og.connect(out);
      osc.start(now + 0.012); osc.stop(now + 0.16);
    } catch (_) { /* 音频不可用时静默 */ }
  },

  /** 单声"咔"：极短带通噪声脉冲（机械感）叠一个高频方波"哒"（金属齿感）。
   *  @param {AudioContext} ctx
   *  @param {GainNode} dest 总输出增益
   *  @param {number} t 起始时间(ctx.currentTime 偏移)
   *  @param {boolean} settle 末声：更沉更重，作纸张送抵落定 */
  _feedTick(ctx, dest, t, settle) {
    const dur = settle ? 0.05 : 0.028;
    // 机械噪声脉冲（带通，短促）
    const len = Math.max(1, Math.ceil(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = settle ? 1500 : 2200;
    bp.Q.value = 7;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.0001, t);
    ng.gain.exponentialRampToValueAtTime(settle ? 0.9 : 0.5, t + 0.002);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bp); bp.connect(ng); ng.connect(dest);
    src.start(t); src.stop(t + dur + 0.01);
    // 高频"哒"（齿轮金属齿感）
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(settle ? 2400 : 3000, t);
    osc.frequency.exponentialRampToValueAtTime(settle ? 1100 : 1500, t + dur);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, t);
    og.gain.exponentialRampToValueAtTime(settle ? 0.22 : 0.12, t + 0.001);
    og.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(og); og.connect(dest);
    osc.start(t); osc.stop(t + dur + 0.01);
  },

  /** 齿轮转动音效：模拟拨动旋钮时齿轮转一齿的"呜——咔"。
   *  带通噪声随转动上扫再回落（机械呜声）+ 首尾两声金属"咔"（齿咬合），
   *  增益极轻，与吐纸音效同源但更短促，不打断打字。 */
  _playGearSound() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!this._audioCtx) this._audioCtx = new AC();
      const ctx = this._audioCtx;
      if (ctx.state === 'suspended') { try { ctx.resume(); } catch (_) { /* 忽略 */ } }
      const now = ctx.currentTime;
      const out = ctx.createGain();
      out.gain.value = 0.12;            // 整体增益（与吐纸音效同级，极轻）
      out.connect(ctx.destination);

      // 转动"呜"：带通噪声，频率随转动上扫再回落，像齿轮转半圈
      const dur = 0.16;
      const len = Math.max(1, Math.ceil(ctx.sampleRate * dur));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(700, now);
      bp.frequency.exponentialRampToValueAtTime(1400, now + dur * 0.5);
      bp.frequency.exponentialRampToValueAtTime(800, now + dur);
      bp.Q.value = 3;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, now);
      ng.gain.exponentialRampToValueAtTime(0.6, now + 0.02);
      ng.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      src.connect(bp); bp.connect(ng); ng.connect(out);
      src.start(now); src.stop(now + dur + 0.01);

      // 两声金属"咔"（齿咬合）：落在转动的首尾
      this._feedTick(ctx, out, now, false);
      this._feedTick(ctx, out, now + dur - 0.03, true);
    } catch (_) { /* 音频不可用时静默 */ }
  },

  /** 卡片拖拽：相对画布定位，限制在画布范围内；松手即落盘 */
    _makeDraggable(card) { return CardInteractions.makeDraggable({ state: this._state, ctrl: this }, card); },

  /** 画布桌面整体拖拽：机身(.tw-beeper)固定在文档流不动，便签桌面(.tw-canvas)用 transform 平移，
      便签作为画布子元素自然跟随。点便签(.tw-card)或按钮时交给各自逻辑，不触发画布拖动。 */
    _makeCanvasDraggable() { return CardInteractions.makeCanvasDraggable({ state: this._state, ctrl: this }); },

  /** 把画布平移到指定偏移并持久化 */
    _setCanvasOffset(x, y, opts) { return CardInteractions.setCanvasOffset({ state: this._state, ctrl: this }, x, y, opts); },

  /** 画布 transform：仅平移（画布固定 100% 不缩放），transform-origin 固定 0,0（见 CSS） */
    _applyCanvasTransform() { return CardInteractions.applyCanvasTransform({ state: this._state, ctrl: this }); },

  /** 恢复后把便签群居中到当前视野（仅平移、不缩放）。
   *  画布固定 100% 不缩放；画布尚未布局时挂一次性 ResizeObserver 等拿到尺寸再居中。
   *  每次 mount（含「侧边栏↔中央」重建）都跑一次，保证切到更宽视图时便签重新居中；
   *  运行中手动平移因 _fitDone 已置真、本函数不再触发，故视角仍被保留。 */
    _ensureNotesVisible() { return CardInteractions.ensureNotesVisible({ state: this._state, ctrl: this }); },

  /** 把便签群归位到视野中心（仅平移、不缩放）：便签被拖出视野后，双击空白或按 F 找回 */
    _recenterNotes() { return CardInteractions.recenterNotes({ state: this._state, ctrl: this }); },

  /** 一键排版：把便签按创建顺序排成整齐网格（列数随画布可用宽自适应：窄栏单列竖排，宽栏至多√n列；列宽统一、行高随行内最高、间距统一、不重叠）；并顺带把尺寸档位与旋转归零到标准态。
   *  选中 ≥2 张时只对选中组排版；选中 0 或 1 张则对整个画布排版
   *  （单张排版本无意义，按用户「整理整体」的意图处理）；排完居中显示成果。 */
    _arrangeNotes() { return CardInteractions.arrangeNotes({ state: this._state, ctrl: this }); },

  /** 红色齿轮旋钮：三档循环 —— 便签画布 → MD可视化写作 → 思维子弹 → 便签画布。
   *  dir=+1 前进一齿，dir=-1 后退一齿。 */
    _cycleMode(dir) { return ModeController.cycleMode({ state: this._state, ctrl: this }, dir); },

  /** 拨到指定档位。
   *  【三份独立文档】便签 / MD可视化写作 / 思维子弹各存各的 key，互不可见。
   *  切档 = 先把画布写回「离开的那一份」，再清空画布、载入「进入的那一份」；
   *  于是两篇稿子永远不会混在一起，来回拨动也不会互相覆盖。 */
    async _setMode(mode) { return ModeController.setMode({ state: this._state, ctrl: this }, mode); },

  // ===== 多选 / 框选 / 成组操作 =====

  /** 仅选中一张（清空其余高亮） */
    _selectOnly(card) { return CardInteractions.selectOnly({ state: this._state, ctrl: this }, card); },

  /** Cmd/Ctrl+A：全选当前已挂载的卡片 */
    _selectAll() { return CardInteractions.selectAll({ state: this._state, ctrl: this }); },

  /** Shift 点击：在选中集合里切换该卡 */
    _toggleSelect(card) { return CardInteractions.toggleSelect({ state: this._state, ctrl: this }, card); },

  /** 选中卡片后把全局打印框（twInput）交还焦点：避免随后按 Delete/Backspace 时
   *  isFromTextEntry 把事件判定成「在输入框删字」而删不掉卡片。
   *  仅当焦点确实停在打印框才 blur，绝不误伤卡片内编辑（contentEditable）等真实焦点。 */
    _blurInput() { return CardInteractions.blurInput({ state: this._state, ctrl: this }); },

  /** 清空全部选中 */
    _clearSelection() { return CardInteractions.clearSelection({ state: this._state, ctrl: this }); },

  /** 卡片从视图移除前的统一资源释放：打字 timer、编辑态事件监听、瞬时集合引用。
   *  所有「卡片销毁」路径（_removeCard 删除 / _unmountCard 剔除卸载 / 上限自动归档 / 撤销重建）
   *  都必须先经过它 —— 卡片视图持有 timer、事件监听等需显式释放的资源，销毁若不走统一入口，
   *  散落的清理极易遗漏（便签模式打字中删卡就曾因此漏清 setInterval，孤儿 tick 在 detached
   *  节点上跑完并写回幽灵几何到 _spatial）。
   *  只清「随 DOM 一起消失的视图资源与瞬时集合」，不动 _notes/_links 数据模型，
   *  也不动 _geo/_spatial 几何缓存（离屏卸载需保留供连线端点用，由调用方按语义决定删否）。 */
  _disposeCard(card) { return ViewportCuller.disposeCard({ state: this._state, ctrl: this }, card); },

  /** 删除单张便签（持有 DOM 元素时的便捷入口）：委托给 _removeNoteById。
   *  收敛成一处，是为了让「卡片工具条 ×」「多选快捷键删除」「超上限自动归档」
   *  三条删除路径共用同一套清理 —— 此前 × 按钮独自实现、漏掉撤销留档，
   *  于是点 × 删掉的便签 Cmd+Z 找不回来。 */
    _removeCard(card) { return CardInteractions.removeCard({ state: this._state, ctrl: this }, card); },

  /** 按 id 删除一张卡（删除路径的统一收口，兼容离屏卡：无 DOM 也安全）。
   *  数据模型 + 连线 + 几何缓存/空间索引/挂载表 + DOM 一并清理，
   *  供 _removeCard（持有 DOM 元素时）、_enforceCap（按模型序选最旧、可能命中离屏卡）共用。
   *  关键：删除谁由「模型真源 this._notes 的顺序」决定，而非 querySelectorAll('.tw-card')
   *  数 DOM 卡 —— 后者在视口剔除开启后只统计在屏卡，会导致上限失效/误删（见 _enforceCap）。 */
  _removeNoteById(id) {
    if (!id) return;
    // 级联：依附在这张便签上的贴纸随之删除（贴纸是「属于该便签」的装饰，宿主没了装饰也不该留）
    const mm = this._materialMarket || null;
    if (mm && typeof mm.removeAttachedStickers === 'function') mm.removeAttachedStickers(id);
    this._removeLinksOf(id);   // 级联删掉与它相连的连线（DOM 层），避免悬空线
    // 连续编辑改走 WritingDoc 原语：从规范模型删卡 + 连带删相关连线
    const r = WritingDoc.removeNote(this._notes, this._links, id);
    this._notes = r.notes;
    this._links = r.links;
    // 视口剔除：从几何缓存/空间索引里清掉这张卡（统一走几何单源删除入口）
    ViewportCuller.removeGeom({ state: this._state, ctrl: this }, id); // 【P8 空间索引】删卡同步出索引
    // 视图资源统一释放（打字 timer / 编辑监听 / 瞬时集合）：有 DOM 才走 _disposeCard
    const card = this._mountedCards ? this._mountedCards.get(id) : null;
    if (card) {
      this._disposeCard(card);
      card.classList.remove('selected');
      card.remove();
    } else {
      // 离屏卡无 DOM：仅清指向它的瞬时集合引用（_disposeCard 无 card 时不处理集合）
      if (this._editingId === id) this._editingId = null;
    }
    if (this._mountedCards) this._mountedCards.delete(id);
    if (this._linkLayer) this._linkLayer.clearControls();
    this._refreshWriteOrder();   // 卡片减少/重排：刷新写作档顺序徽标
  },

  /** 按段落拆分当前卡（手动触发，可撤销）：纯数据走 WritingDoc.splitNote，随后按模式刷新布局。
   *  写作档 → 顺流/分幕重排（reflowWriteOrder 内部已落盘+刷新+剔除）；便签档 → 新卡以级联偏移进屏。
   *  单段落卡（无空行可拆）仅提示、不改动、不进撤销栈。 */
  _splitCard(card) {
    const id = card && card.dataset && card.dataset.id;
    if (!id) return;
    // 以 DOM 当前文本为准（连续编辑时模型可能滞后一帧），先同步回模型再拆，保证拆的就是所见内容。
    // 例外：富渲染卡（勾选框 / Markdown 表格）的 DOM 只是投影，innerText 不含
    // `- [ ]` marker 或 `|`/`---` 语法，照常回写会抹掉模型语义，故这类卡只认模型。
    const syncNote = this._notes.find((n) => n.id === id);
    const textEl = card.querySelector ? card.querySelector('.tw-card-text') : null;
    const isRich = !!(textEl && textEl.dataset && textEl.dataset.twRich)
      || !!(syncNote && syncNote.level === 'task');
    if (!isRich && textEl && typeof textEl.innerText === 'string') {
      this._notes = WritingDoc.setText(this._notes, id, textEl.innerText);
    }
    const seen = new Set(this._notes.map((n) => n.id));
    const next = WritingDoc.splitNote(this._notes, id);
    if (next.length === this._notes.length) { this._showScreenMsg('这张卡没有可拆的段落', 1400); return; }
    if (this._undoStack) this._undoStack.push();   // 变更前留档：Cmd+Z 一步还原（reflow 跳过它自己的 push）
    this._notes = next;
    const updated = next.find((n) => n.id === id);
    const added = next.filter((n) => !seen.has(n.id));
    // ① 原卡 DOM 文本同步为拆出的首段（否则画面看似「没反应」——模型变了但 DOM 还是全文）
    if (card) {
      const t = card.querySelector ? card.querySelector('.tw-card-text') : null;
      // 统一走 applyCardText：task 卡要重建成勾选框，不能直接写 textContent（会露出 `- [ ]` 原文）
      if (t && updated) { ViewportCuller.applyCardText(t, updated); this._measureCard(card); }
    }
    // ② 新卡必须显式建 DOM：写作档不做视口剔除（scheduleCull 在 write 档空转），
    //    只改模型不会有任何画面变化 —— 这正是「点了没反应」的根因。
    added.forEach((n) => { if (!this._mountedCards.has(n.id)) this._mountCard(n); });
    // ②bis 内联串接：拆出片段按段落顺序首尾相接、且把原「出边」挪到末段，
    //    使拆出的段落链尾接续原文后续（首段不再叉出两条边）
    if (added.length && Array.isArray(this._links)) {
      const nextLinks = WritingDoc.chainSplitChunks(this._links, id, added.map((n) => n.id));
      if (nextLinks.length !== this._links.length) {
        this._links = nextLinks;
        this._scheduleRenderLinks();   // 连线实时重绘（端点在 reflow/建卡后已就位）
      }
    }
    if (this._mode === 'write') {
      // 写作档：按新 seq 顺流/分幕重排（skipUndo 避免重复入栈，撤销点唯一）
      PersistenceCoordinator.reflowWriteOrder({ state: this._state, ctrl: this }, { skipUndo: true });
    } else {
      this._syncLayoutGeo();
      this._updateCulling();                        // 便签档：新卡以级联位置进屏
      this._refreshWriteOrder();
      // 拆分/合并一次可增删多张卡：结构性变更，跳过防抖立即落盘
      if (typeof this._flushSave === 'function') this._flushSave(); else this._scheduleSave();
    }
    this._showScreenMsg('已按段落拆分为 ' + (added.length + 1) + ' 张卡', 1500);
  },


  // ===== 文章连线批量操作（写作档）=========================================
  // 写作档的连线是文章顺序的输入之一：CardInteractions 的 addLink（增线）会
  // reseqByLinks 重算 seq。但「删线」与「一键连线 / 一键删线 / 选中连线 / 选中删线」
  // 是整理连线的动作，用户预期只是连线变了、文章顺序不动。故删线统一只刷徽标、
  // 批量动作统一走 _commitLinks：先固化操作前的 seq 顺序，直接替换 _links，
  // 绝不经过 orderIds。尤其「清空全部连线」—— orderIds 在无连线时会退化为按坐标
  // (y,x) 排序，分幕多列布局下那会把整篇文章的顺序打乱，必须显式守住。
  _commitLinks(next, msg) {
    const ids = WritingDoc.idsBySeq(this._notes);
    if (this._undoStack) this._undoStack.push();      // 一次批量操作 = 一步撤销
    this._links = next;
    this._notes = WritingDoc.setOrder(this._notes, ids);
    this._scheduleRenderLinks();
    this._refreshWriteOrder();
    // 连线是用户明确的一次批量操作：跳过防抖立即落盘，避免点完立刻切档/关闭丢改动
    if (typeof this._flushSave === 'function') this._flushSave(); else this._scheduleSave();
    if (msg) this._showScreenMsg(msg, 1400);
  },

  _selectedIds() {
    const sel = (this._selected && this._selected.size) ? Array.from(this._selected) : [];
    return sel
      .filter((c) => !(c.classList && c.classList.contains('bm-sticker')))
      .map((c) => c.dataset && c.dataset.id)
      .filter(Boolean);
  },

  _linkAll() {
    if (this._mode !== 'write') return 0;
    const next = WritingDoc.chainLinks(this._notes);
    if (!next.length) { this._showScreenMsg('卡片不足，无法连线', 1200); return 0; }
    if (next.length === this._links.length
      && next.every((l, i) => l.from === this._links[i].from && l.to === this._links[i].to)) {
      this._showScreenMsg('已按文章顺序连好', 1200);
      return 0;
    }
    this._commitLinks(next, 'LINK ALL · ' + next.length + ' 条');
    return next.length;
  },

  _unlinkAll() {
    if (this._mode !== 'write') return 0;
    if (!this._links.length) { this._showScreenMsg('没有连线', 1200); return 0; }
    const n = this._links.length;
    this._commitLinks([], 'UNLINK ALL · 已清 ' + n + ' 条（顺序不变）');
    return n;
  },

  /** 是否已是「按文章顺序的完整链」。
   *  只看有没有线不够：手动删掉几条后是「部分连线」，此时用户更可能想补齐而不是清空，
   *  所以只有「恰好等于 chainLinks 的结果」才算已连，toggle 才表现为断链。 */
  _isFullyChained() {
    const chain = WritingDoc.chainLinks(this._notes);
    const cur = this._links || [];
    return chain.length > 0 && chain.length === cur.length
      && chain.every((l, i) => l.from === cur[i].from && l.to === cur[i].to);
  },

  /** 缩放条那一个键的动作：未成链（含部分连线）就补齐成链、已成完整链才清空。
   *  操作后主动 sync 一次：图标要立刻翻转，而不是等下一次缩放手势。 */
  _linkToggle() {
    const n = this._isFullyChained() ? this._unlinkAll() : this._linkAll();
    if (this._zoomUI && typeof this._zoomUI.sync === 'function') this._zoomUI.sync();
    return n;
  },

  _linkSelected() {
    if (this._mode !== 'write') return 0;
    const ids = this._selectedIds();
    if (ids.length < 2) { this._showScreenMsg('至少选中 2 张才能连线', 1200); return 0; }
    const next = WritingDoc.linkSelection(this._notes, this._links, ids);
    const added = next.length - this._links.length;
    if (!added) { this._showScreenMsg('选中卡片间已连好', 1200); return 0; }
    this._commitLinks(next, 'LINK · +' + added + ' 条');
    return added;
  },

  _unlinkSelected() {
    if (this._mode !== 'write') return 0;
    const ids = this._selectedIds();
    if (ids.length < 2) return 0;
    const next = WritingDoc.unlinkSelection(this._links, ids);
    const removed = this._links.length - next.length;
    if (!removed) { this._showScreenMsg('选中卡片间没有连线', 1200); return 0; }
    this._commitLinks(next, 'UNLINK · -' + removed + ' 条');
    return removed;
  },

  /** 多选条那一个键：选中集未成链就补齐、已成链才断开。
   *  与缩放条的全篇 toggle 同一套判定（都看「是否全链」），作用域只到选中集。 */
  _linkToggleSelected() {
    if (this._mode !== 'write') return 0;
    const ids = this._selectedIds();
    if (ids.length < 2) { this._showScreenMsg('至少选中 2 张才能连线', 1200); return 0; }
    const chained = WritingDoc.selectionChained(this._notes, this._links, ids);
    const n = chained ? this._unlinkSelected() : this._linkSelected();
    if (n) this._updateSelBar();   // 文案与配色随状态翻转
    return n;
  },


  /**
   * 合并当前选中的多张卡为一张（手动触发，可撤销；splitNote 的自然逆操作）。
   *  锚 = 选中里 seq 最小者（读序最前），其余并入；正文按读序 \n\n 拼接；
   *  连线端点改写到锚、去重、自环丢弃（详见 WritingDoc.mergeNotes）。
   *  少于 2 张仅提示、不改动、不进撤销栈。锚卡保留 DOM 并刷新文本；被并卡清 DOM/几何/选中。
   */
  _mergeSelected() {
    const sel = (this._selected && this._selected.size) ? Array.from(this._selected) : [];
    // 合并只针对便签卡（贴纸无合并语义）：从统一选区中排除贴纸（bm-sticker 是贴纸的确切标识），其余皆按卡片处理，避免误删贴纸 DOM
    const cards = sel.filter((c) => !(c.classList && c.classList.contains('bm-sticker')));
    if (cards.length < 2) { this._showScreenMsg('至少选中 2 张才能合并', 1200); return; }
    const ids = cards.map((c) => c.dataset && c.dataset.id).filter(Boolean);
    const r = WritingDoc.mergeNotes(this._notes, this._links, ids);
    if (!r.anchorId) return;                              // 无变化（不应发生）
    if (this._undoStack) this._undoStack.push();         // 变更前留档：Cmd+Z 一步还原
    this._notes = r.notes;
    this._links = r.links;
    // 移除被并卡的 DOM / 几何 / 选中态（锚卡保留）
    const anchorEl = this._mountedCards && this._mountedCards.get(r.anchorId);
    cards.forEach((c) => {
      const id = c.dataset && c.dataset.id;
      if (!id || id === r.anchorId) return;
      ViewportCuller.removeGeom({ state: this._state, ctrl: this }, id);
      this._disposeCard(c);
      if (this._mountedCards) this._mountedCards.delete(id);
      if (c.parentNode) c.parentNode.removeChild(c);
      if (this._selected) { c.classList.remove('selected'); this._selected.delete(c); }
    });
    // 合并后选区从「多选」收敛为「只剩锚卡」：
    // 锚卡此前带的 is-multi-active / is-paper-lit-multi 必须同步清掉，
    // 否则工具条（notes 的 :not(.is-multi-active)）和阴影（write/paper）会一直停在多选态。
    if (this._selected) {
      this._selected.clear();
      if (anchorEl) this._selected.add(anchorEl);
    }
    if (typeof this._syncPaperGlowSelection === 'function') {
      this._syncPaperGlowSelection(anchorEl ? [anchorEl] : [], false);
    }
    // 刷新锚卡文本
    const anchorNote = this._notes.find((n) => n.id === r.anchorId);
    if (anchorEl && anchorNote) {
      const t = anchorEl.querySelector ? anchorEl.querySelector('.tw-card-text') : null;
      // 合并后的锚卡可能仍是 task / 表格卡：直接 textContent 会露出 markdown 原文。
      // 走宿主委托壳（与挂载期同一渲染口径）；测试桩没有该壳时回退纯文本，保持兼容。
      if (t) {
        if (typeof this._applyCardText === 'function') this._applyCardText(t, anchorNote);
        else t.textContent = anchorNote.text;
        this._measureCard(anchorEl);
      }
    }
    if (this._mode === 'write') {
      // 合并后保留当前布局（含分幕/顺流档位与既有位置），不再全量重排：
      // 否则 reflowWriteOrder 会从原点(0,0)重铺整列并把视口重新居中，表现为「跳回顺流重排」；
      // 且分幕档在合并后同级标题数不足 ≥2 时（splitActs 只数卡片 level）会回退顺流。
      this._updateCulling();                        // 移除被并卡后重算挂载/剔除
      this._refreshWriteOrder();                    // seq 已压紧，刷新顺序徽标
      this._syncLayoutGeo();                        // 几何缓存与模型位置保持一致（位置未变，安全同步）
      this._scheduleSave();                         // 持久化合并结果
    } else {
      this._syncLayoutGeo();
      this._updateCulling();                        // 便签档：移除后重排进屏
      this._refreshWriteOrder();
      // 拆分/合并一次可增删多张卡：结构性变更，跳过防抖立即落盘
      if (typeof this._flushSave === 'function') this._flushSave(); else this._scheduleSave();
    }
    this._scheduleRenderLinks();
    this._showScreenMsg('已合并 ' + cards.length + ' 张为 1 张', 1400);
    this._updateSelBar();             // 合并后选中<2，浮动条自动收起
  },

  /** 整体拖动入口：卡片与贴纸共用（统一选区），实际逻辑在 CardInteractions.startGroupDrag */
  _startGroupDrag(e, primaryEl, opts) { CardInteractions.startGroupDrag({ state: this._state, ctrl: this }, e, primaryEl, opts); },
  _altCopyDrag(e, primaryEl) { CardInteractions.beginAltCopyDrag({ state: this._state, ctrl: this }, e, primaryEl); },

  /** 删除当前选中的所有便签（级联删连线） */
    _deleteSelected() { const r = CardInteractions.deleteSelected({ state: this._state, ctrl: this }); this._updateSelBar(); return r; },

  /**
   * 「挂到便签」：把选中的贴纸挂到当前选中的唯一便签上。
   * 仅允许恰好 1 张便签 —— 多张时「该挂给谁」有歧义，宁可不给入口也不要做错挂（与 _updateSelBar 同口径）。
   * 挂上后贴纸随之移动/旋转/缩放；它自身位置仍可在便签上单独拖动微调（_startAttachedDrag）。
   */
  _attachSelected() {
    const mm = this._materialMarket || null;
    if (!mm) return 0;
    const sel = (this._selected && this._selected.size) ? Array.from(this._selected) : [];
    const isSticker = (c) => c.classList && c.classList.contains('bm-sticker');
    const cards = sel.filter((c) => !isSticker(c));
    const stickers = sel.filter(isSticker);
    if (cards.length !== 1 || !stickers.length) return 0;
    const card = cards[0];
    const cid = card.dataset.id || null;
    let n = 0;
    stickers.forEach((el) => {
      const rec = mm.recForEl(el);
      if (!rec || rec.parentId === cid) return;
      if (mm._attachSticker(rec, card)) n++;
    });
    if (n) this._showScreenMsg('已贴到便签', 1100);
    this._updateSelBar();
    return n;
  },

  /** 「从便签取下」：把选中的已挂靠贴纸全部取下，回到画布自由移动 */
  _detachSelected() {
    const mm = this._materialMarket || null;
    if (!mm) return 0;
    const sel = (this._selected && this._selected.size) ? Array.from(this._selected) : [];
    const stickers = sel.filter((c) => c.classList && c.classList.contains('bm-sticker'));
    let n = 0;
    stickers.forEach((el) => {
      const rec = mm.recForEl(el);
      if (!rec || !rec.parentId) return;
      if (mm._detachSticker(rec)) n++;
    });
    if (n) this._showScreenMsg('已从便签取下', 1100);
    this._updateSelBar();
    return n;
  },

  // ===== 卡片模糊跳转（便签 / 写作）=====
  // 为什么用画布内浮层而不是宿主 SuggestModal：后者弹在 Obsidian 主窗口中央，
  // 会抢走画布焦点 —— 用户点的是缩放条上的放大镜，弹窗却跑到别处，交互割裂。
  // 匹配算法见 utils/cardSearch.js（同步、零依赖），只做跳转不做替换。
  _ensureCardSearch() {
    // 【P1-3 自愈】旧元素已脱离 DOM（跨重挂载，unmount 只清 _el 不清本浮层）：
    // 若直接返回旧元素，功能永久不可见不可用，且 document 捕获监听随之残留。
    // 先摘旧监听再走正常创建路径（与 _tip/_editToolsBar 的 isConnected 自愈同范式）。
    if (this._cardSearchEl && !this._cardSearchEl.isConnected) {
      if (this._cardSearchDocOff) {
        document.removeEventListener('pointerdown', this._cardSearchDocOff, true);
        this._cardSearchDocOff = null;
      }
      this._cardSearchEl = null;
    }
    if (this._cardSearchEl) return this._cardSearchEl;
    if (!this._el) return null;
    if (typeof getComputedStyle === 'function' && getComputedStyle(this._el).position === 'static') {
      this._el.style.position = 'relative';
    }
    const box = document.createElement('div');
    box.className = 'tw-card-search';
    box.hidden = true;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', '搜索并跳转卡片');
    const input = document.createElement('input');
    input.type = 'search';
    input.className = 'tw-card-search-input';
    input.placeholder = '搜索卡片内容 · ↑↓ 选择 · 回车跳转';
    input.setAttribute('aria-label', '搜索卡片内容');
    const list = document.createElement('div');
    list.className = 'tw-card-search-list';
    list.setAttribute('role', 'listbox');
    box.appendChild(input);
    box.appendChild(list);
    // 浮层内交互不冒泡到画布：否则点结果会同时触发平移/取消选中
    box.addEventListener('pointerdown', (e) => e.stopPropagation());
    // 100ms 防抖：NOTE_CAP 不设限后卡片可达数百上千，逐键同步全量 fuzzyScore
    // （1000 卡 × 750 字约 17ms 冷启）会吃满 60fps 帧预算；首屏由 _openCardSearch 即时给前 10 卡
    input.addEventListener('input', () => {
      if (this._cardSearchTimer) clearTimeout(this._cardSearchTimer);
      this._cardSearchTimer = setTimeout(() => {
        this._cardSearchTimer = 0;
        if (!this._cardSearchEl || this._cardSearchEl.hidden) return;
        this._renderCardSearch(input.value);
      }, 100);
    });
    input.addEventListener('keydown', (e) => {
      // 浮层内按键不漏给画布全局快捷键（与 SearchBar 统一口径）
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); this._closeCardSearch(); return; }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        this._moveCardSearchActive(e.key === 'ArrowDown' ? 1 : -1);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const ids = this._cardSearchIds || [];
        const id = ids[this._cardSearchActive || 0];
        if (id) this._jumpToNote(id);
      }
    });
    list.addEventListener('click', (e) => {
      const item = e.target.closest && e.target.closest('.tw-card-search-item');
      if (item && item.dataset.id) this._jumpToNote(item.dataset.id);
    });
    this._el.appendChild(box);
    this._cardSearchEl = box;
    // 【机制】登记到浮层注册表：unmount 时摘 document 监听 + 置空（替代手写清理段）
    if (typeof this._registerOverlay === 'function') {
      this._registerOverlay('cardSearch', () => {
        if (this._cardSearchTimer) { clearTimeout(this._cardSearchTimer); this._cardSearchTimer = 0; }
        if (this._cardSearchDocOff) { document.removeEventListener('pointerdown', this._cardSearchDocOff, true); this._cardSearchDocOff = null; }
        this._cardSearchEl = null;
      });
    }
    return box;
  },

  /** 浮层贴到缩放条下方、以**整条工具条**的中心为锚（不是放大镜按钮）。
   *  用 rect 换算到功能根坐标，不受画布缩放/平移影响；水平方向 clamp 在容器内避免溢出。
   *  注意：必须只认 host 的**直接子级** bar —— 便在签 wrap 里还嵌着导图层的 bar，
   *  用 querySelector 会命中导图那条（CanvasZoomUI.mount 的幂等判断踩过同一个坑）。 */
  _positionCardSearch(box) {
    if (!box || !this._el) return;
    const host = this._el;
    let bar = null;
    for (let i = 0; i < host.children.length; i += 1) {
      const c = host.children[i];
      if (c && c.classList && c.classList.contains('tw-zoom-bar')) { bar = c; break; }
    }
    const anchor = bar || host.querySelector('.tw-zoom-search');
    if (!anchor || typeof anchor.getBoundingClientRect !== 'function') {
      box.style.left = '50%';
      box.style.top = '12%';
      box.style.transform = 'translateX(-50%)';
      return;
    }
    const hr = host.getBoundingClientRect();
    const ar = anchor.getBoundingClientRect();
    const bw = box.offsetWidth || 0;
    const cx = ar.left - hr.left + ar.width / 2;      // 工具条中心（功能根坐标）
    const maxLeft = Math.max(8, (hr.width || 0) - bw - 8);
    const left = Math.max(8, Math.min(maxLeft, cx - bw / 2));
    box.style.left = Math.round(left) + 'px';
    box.style.top = Math.round(ar.bottom - hr.top + 8) + 'px';
    box.style.transform = 'none';                     // 位置已含居中，不再二次位移
  },

  _openCardSearch() {
    const box = this._ensureCardSearch();
    if (!box) return;
    box.hidden = false;
    this._cardSearchActive = 0;
    if (this._cardSearchTimer) { clearTimeout(this._cardSearchTimer); this._cardSearchTimer = 0; }
    const input = box.querySelector('.tw-card-search-input');
    if (input) input.value = '';
    this._renderCardSearch('');
    this._positionCardSearch(box);   // 贴按钮下方，不再用固定 12% 的远处位置
    if (input) {
      try { input.focus({ preventScroll: true }); } catch (_) { input.focus(); }
    }
    // 点浮层外部关闭：capture 阶段，避免被画布的 pointerdown 抢先
    if (!this._cardSearchDocOff) {
      const doc = this._el.ownerDocument || document;
      this._cardSearchDocOff = (e) => {
        const b = this._cardSearchEl;
        if (!b || b.hidden) return;
        // 【Shadow DOM 事件重定向】浮层在 shadow root 里，事件冒到 document 时
        // e.target 会被重定向成 shadow host —— 用 contains(e.target) 判断恒为 false，
        // 表现就是「点输入框也被当成点外面，浮层立刻关掉」。
        // composedPath 保留穿过 shadow 边界的完整路径，判断才准。
        const path = (typeof e.composedPath === 'function') ? e.composedPath() : null;
        if (path ? path.indexOf(b) >= 0 : b.contains(e.target)) return;
        this._closeCardSearch();
      };
      doc.addEventListener('pointerdown', this._cardSearchDocOff, true);
    }
  },

  _closeCardSearch() {
    const box = this._cardSearchEl;
    if (!box || box.hidden) return;
    if (this._cardSearchTimer) { clearTimeout(this._cardSearchTimer); this._cardSearchTimer = 0; }
    box.hidden = true;
    const input = box.querySelector('.tw-card-search-input');
    if (input && typeof input.blur === 'function') input.blur();
  },

  /** query 为空时按文章顺序列出前 10 张，便于「不输入直接跳」快速扫一遍文章骨架。 */
  _renderCardSearch(query) {
    const box = this._cardSearchEl;
    if (!box) return;
    const list = box.querySelector('.tw-card-search-list');
    if (!list) return;
    const rows = rankNotes(this._notes, query, 10);
    this._cardSearchIds = rows.map((r) => r.note.id);
    this._cardSearchActive = 0;
    list.textContent = '';
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'tw-card-search-empty';
      empty.textContent = query ? '没有匹配的卡片' : '还没有卡片';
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
      badge.textContent = LEVEL_LABELS[r.note.level] || '正文';
      const body = document.createElement('span');
      body.className = 'tw-card-search-text';
      body.textContent = excerpt(r.note.text, r.hit, query);
      item.appendChild(badge);
      item.appendChild(body);
      list.appendChild(item);
    });
  },

  _moveCardSearchActive(delta) {
    const box = this._cardSearchEl;
    if (!box) return;
    const items = Array.from(box.querySelectorAll('.tw-card-search-item'));
    if (!items.length) return;
    const next = Math.max(0, Math.min(items.length - 1, (this._cardSearchActive || 0) + delta));
    this._cardSearchActive = next;
    items.forEach((el, i) => el.classList.toggle('is-active', i === next));
    const active = items[next];
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' });
    }
  },

  /** 跳转：先带进视野，再高亮 1.6s。离屏卡可能这一刻才挂载，故重试几帧再找 DOM。 */
  _jumpToNote(id) {
    if (!id) return false;
    if (!(this._notes || []).some((n) => n.id === id)) return false;
    this._closeCardSearch();
    this._ensureCardVisible(id);
    const mark = (tries) => {
      const card = (this._mountedCards && this._mountedCards.get(id))
        || (this._canvas && this._canvas.querySelector('.tw-card[data-id="' + id + '"]'));
      if (card) {
        card.classList.add('is-search-hit');
        setTimeout(() => card.classList.remove('is-search-hit'), 1600);
        return;
      }
      if (tries > 0) setTimeout(() => mark(tries - 1), 60);
    };
    mark(3);
    return true;
  },

  /**
   * 多选浮动操作条：选中 ≥2 张时浮在选框上方，提供「合并 N 张 / 删除」批量入口。
   * 动机：合并是针对整个选中集的批量操作，却原本挂在单卡 hover 才显形的工具条里，
   * 导致多选后要追着某张卡的悬浮条、鼠标一离就缩。改为此常驻浮动条，rAF 跟随选区/平移/缩放。
   */
  _ensureSelBar() {
    if (this._selBarEl) {
      if (this._selBarEl.parentNode !== this._canvas) this._canvas.appendChild(this._selBarEl);
      return this._selBarEl;
    }
    if (!this._canvas) return null;
    const bar = document.createElement('div');
    bar.className = 'tw-sel-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '多选操作');
    bar.innerHTML =
      '<button type="button" class="tw-sel-attach" aria-label="把选中的贴纸挂到这张便签上" title="挂到便签：贴纸跟随这张便签移动/旋转/缩放，挂上后仍可拖动它在便签上的位置">挂到便签</button>' +
      '<button type="button" class="tw-sel-detach" aria-label="把选中的贴纸从便签取下" title="从便签取下：贴纸回到画布，可自由移动">从便签取下</button>' +
      '<button type="button" class="tw-sel-merge" aria-label="合并选中卡片"></button>' +
      // 连线 / 断开是同一个键的两态（选中集未成链=连线，已成链=断开），由 _updateSelBar 切文案
      '<button type="button" class="tw-sel-link" aria-label="按文章顺序连接选中卡片"></button>' +
      '<button type="button" class="tw-sel-align" aria-label="对齐选中卡片（展开对齐方式菜单）" title="对齐选中卡片：左对齐 / 水平居中 / 右对齐 / 顶端对齐 / 垂直居中 / 底端对齐 / 按行排列 / 按列排列 / 按网格排列 / 横向分布 / 纵向分布">对齐 ▾</button>' +
      '<button type="button" class="tw-sel-del" aria-label="删除选中卡片">删除</button>' +
      '<div class="tw-sel-align-menu" role="menu" aria-label="对齐方式">' +
        '<button type="button" role="menuitem" data-align="left">左对齐</button>' +
        '<button type="button" role="menuitem" data-align="hcenter">水平居中</button>' +
        '<button type="button" role="menuitem" data-align="right">右对齐</button>' +
        '<div class="tw-sel-align-sep" role="separator"></div>' +
        '<button type="button" role="menuitem" data-align="top">顶端对齐</button>' +
        '<button type="button" role="menuitem" data-align="vcenter">垂直居中</button>' +
        '<button type="button" role="menuitem" data-align="bottom">底端对齐</button>' +
        '<div class="tw-sel-align-sep" role="separator"></div>' +
        '<button type="button" role="menuitem" data-align="row">按行排列</button>' +
        '<button type="button" role="menuitem" data-align="col">按列排列</button>' +
        '<button type="button" role="menuitem" data-align="grid">按网格排列</button>' +
        '<div class="tw-sel-align-sep" role="separator"></div>' +
        '<button type="button" role="menuitem" data-align="hdistribute">横向分布</button>' +
        '<button type="button" role="menuitem" data-align="vdistribute">纵向分布</button>' +
      '</div>';
    const mergeBtn = bar.querySelector('.tw-sel-merge');
    const delBtn = bar.querySelector('.tw-sel-del');
    const attachBtn = bar.querySelector('.tw-sel-attach');
    const detachBtn = bar.querySelector('.tw-sel-detach');
    const linkBtn = bar.querySelector('.tw-sel-link');
    const alignBtn = bar.querySelector('.tw-sel-align');
    const alignMenu = bar.querySelector('.tw-sel-align-menu');
    this._selAlignMenuEl = alignMenu;
    // 鼠标点击后交还焦点：否则按钮持焦，之后按空格会再次触发（重合并 / 重删除选中）
    mergeBtn.addEventListener('click', (e) => { e.stopPropagation(); this._mergeSelected(); if (e.detail > 0) mergeBtn.blur(); });
    delBtn.addEventListener('click', (e) => { e.stopPropagation(); this._deleteSelected(); if (e.detail > 0) delBtn.blur(); });
    linkBtn.addEventListener('click', (e) => { e.stopPropagation(); this._linkToggleSelected(); if (e.detail > 0) linkBtn.blur(); });
    attachBtn.addEventListener('click', (e) => { e.stopPropagation(); this._attachSelected(); if (e.detail > 0) attachBtn.blur(); });
    detachBtn.addEventListener('click', (e) => { e.stopPropagation(); this._detachSelected(); if (e.detail > 0) detachBtn.blur(); });
    alignBtn.addEventListener('click', (e) => { e.stopPropagation(); this._toggleSelAlignMenu(); if (e.detail > 0) alignBtn.blur(); });
    alignMenu.addEventListener('click', (e) => {
      e.stopPropagation();
      const item = e.target.closest('button[data-align]');
      if (!item) return;
      const kind = item.dataset.align;
      this._closeSelAlignMenu();
      SelectionAlign.apply({ state: this._state, ctrl: this }, kind);
    });
      // 点菜单/条外或按 Escape 即收起；与画布上其它弹出层（光效/导入浮层）同一惯例。
      // 【Shadow DOM 必用 composedPath】画中卷整体挂在 shadow root 内，document 上收到的
      // pointerdown 会被 retarget 成 #bamboo-shadow-host，bar.contains(e.target) 恒为 false
      // → 点菜单项时菜单在 capture 阶段先关闭，click 到不了菜单项（表现为「点了没反应」）。
      if (typeof document !== 'undefined') {
        const onDown = (e) => {
          if (!alignMenu.classList.contains('is-on')) return;
          const path = (e && typeof e.composedPath === 'function') ? e.composedPath() : null;
          const inside = path ? path.indexOf(bar) >= 0 : !!(e && bar.contains(e.target));
          if (!inside) this._closeSelAlignMenu();
        };
      const onKey = (e) => { if (e.key === 'Escape') this._closeSelAlignMenu(); };
      document.addEventListener('pointerdown', onDown, true);
      document.addEventListener('keydown', onKey);
      this._selAlignDocOff = () => document.removeEventListener('pointerdown', onDown, true);
      this._selAlignKeyOff = () => document.removeEventListener('keydown', onKey);
    }
    bar.addEventListener('pointerdown', (e) => e.stopPropagation());   // 条内操作不触发画布平移/取消选择
    bar.style.zIndex = String((typeof this._selOverlayZ === 'function' ? this._selOverlayZ() : 9000) + 1);
    this._canvas.appendChild(bar);
    this._selBarEl = bar;
    return bar;
  },

  _toggleSelAlignMenu() {
    const menu = this._selAlignMenuEl;
    if (!menu) return;
    menu.classList.toggle('is-on');
  },

  _closeSelAlignMenu() {
    const menu = this._selAlignMenuEl;
    if (menu && menu.classList.contains('is-on')) menu.classList.remove('is-on');
  },

  /** 选中集变化时刷新：≥2 张浮出并显示实时数量，<2 张收起 */
  _updateSelBar() {
    if (typeof this._updateSelBox === 'function') this._updateSelBox();
    const bar = this._ensureSelBar();
    if (!bar) return;
    const sel = (this._selected && this._selected.size) ? Array.from(this._selected) : [];
    const n = sel.length;
    const isSticker = (c) => c.classList && c.classList.contains('bm-sticker');
    const cards = sel.filter((c) => !isSticker(c));
    const stickers = sel.filter(isSticker);
    const cardCount = cards.length;
    const mm = this._materialMarket || null;
    const mergeBtn = bar.querySelector('.tw-sel-merge');
    const attachBtn = bar.querySelector('.tw-sel-attach');
    const detachBtn = bar.querySelector('.tw-sel-detach');
    const linkBtn = bar.querySelector('.tw-sel-link');
    const alignBtn = bar.querySelector('.tw-sel-align');
    // 连线是写作档语义（linksDefineOrder）：便签档的连线不定义文章顺序，一律不给入口。
    const canLink = this._mode === 'write' && cardCount >= 2;
    const selIds = new Set(cards.map((c) => c.dataset && c.dataset.id).filter(Boolean));
    const innerLinks = (this._links || []).filter((l) => selIds.has(l.from) && selIds.has(l.to)).length;
    // 主卡 = 合并锚，口径与 WritingDoc.mergeNotes 一致：文章顺序最前（seq 最小）者留下。
    // 用同款细轮廓的更深一档标出，不引入角标/底色等第二套语言。
    if (this._selAnchorEl) { this._selAnchorEl.classList.remove('is-sel-anchor'); this._selAnchorEl = null; }
    const idx = typeof this._noteIndex === 'function' ? this._noteIndex() : null;
    let anchor = null, anchorSeq = Infinity;
    cards.forEach((c) => {
      const n = idx && idx.get(c.dataset && c.dataset.id);
      const seq = n && typeof n.seq === 'number' ? n.seq : Infinity;
      if (seq < anchorSeq) { anchorSeq = seq; anchor = c; }
    });
    if (cardCount >= 2 && anchor) {
      anchor.classList.add('is-sel-anchor');
      this._selAnchorEl = anchor;
    }
    // 一个键两态：选中集未成链 → 「连线 N 张」（补齐）；已成链 → 「断开 N 条」。
    const chained = canLink && WritingDoc.selectionChained(this._notes, this._links, Array.from(selIds));
    if (linkBtn) {
      linkBtn.style.display = canLink ? '' : 'none';
      if (canLink) {
        linkBtn.classList.toggle('is-unlink', chained);
        linkBtn.textContent = chained ? ('断开 ' + innerLinks + ' 条') : ('连线 ' + cardCount + ' 张');
        linkBtn.setAttribute('aria-label', chained ? '删除选中卡片之间的连线' : '按文章顺序连接选中卡片');
        linkBtn.title = chained
          ? '断开：删除选中卡片之间的连线（文章顺序不变，可撤销）'
          : '连线：按文章顺序把选中的卡片连成一条链（只增不删，可撤销）';
      }
    }
    // 一键对齐：便签档 + 写作档均开放（两档共用卡片画布与 WritingDoc 模型）；只作用于 ≥2 张卡片。
    const canAlign = cardCount >= 2 && ModePolicy.usesCardInteractions(this._mode);
    if (alignBtn) alignBtn.style.display = canAlign ? '' : 'none';
    if (!canAlign && typeof this._closeSelAlignMenu === 'function') this._closeSelAlignMenu();
    if (n >= 2) {
      if (mergeBtn) {
        if (cardCount >= 2) {
          mergeBtn.style.display = '';
          mergeBtn.textContent = '合并 ' + cardCount + ' 张';
          mergeBtn.title = '以文章顺序最前的那张为主卡（轮廓更深），其余并入，可撤销';
        } else { mergeBtn.style.display = 'none'; }
      }
      // 「挂到便签」：仅当恰好 1 张便签 + ≥1 张尚未挂到它上面的贴纸。
      // 刻意从严 —— 多张便签时「该挂给谁」有歧义，宁可不给这个入口，也不要做错挂。
      if (attachBtn) {
        const card = cardCount === 1 ? cards[0] : null;
        const cid = card ? (card.dataset.id || null) : null;
        const cand = card
          ? stickers.filter((el) => { const r = mm ? mm.recForEl(el) : null; return r && r.parentId !== cid; })
          : [];
        if (cand.length) { attachBtn.style.display = ''; attachBtn.textContent = '挂到便签 · ' + cand.length; }
        else { attachBtn.style.display = 'none'; }
      }
      // 「从便签取下」：选中集里已有挂在便签下的贴纸
      if (detachBtn) {
        const attached = stickers.filter((el) => { const r = mm ? mm.recForEl(el) : null; return r && r.parentId; });
        if (attached.length) { detachBtn.style.display = ''; detachBtn.textContent = '从便签取下 · ' + attached.length; }
        else { detachBtn.style.display = 'none'; }
      }
      bar.classList.add('is-on');
      if (bar.style) bar.style.zIndex = String((typeof this._selOverlayZ === 'function' ? this._selOverlayZ() : 9000) + 1);
      // 开一个「收尾窗口」：选择/合并/删除等边沿事件之后可能还有布局 settling
      // （重新排布、卡片重绘），这段时间仍需逐帧跟随；到点后自动停止轮询。
      this._selBarUntil = Date.now() + 800;
      this._selBarGestureOn();
      this._scheduleSelBarTick();
    } else {
      if (attachBtn) attachBtn.style.display = 'none';
      if (detachBtn) detachBtn.style.display = 'none';
      bar.classList.remove('is-on');
      this._cancelSelBarTick();
      this._selBarGestureOff();
    }
  },

  /**
   * 多选整体缩放的选区包围盒 + 四角手柄（便签档专属，行业主流形态）。
   * 挂在 _canvas 内，与卡片同一内容坐标系：平移/画布缩放由 transform 天然带动，
   * 手柄屏幕尺寸靠 --tw-sel-hairline（CanvasViewport.apply 写 1/scale）保持恒定。
   */
  _ensureSelBox() {
    if (this._selBoxEl) {
      if (this._selBoxEl.parentNode !== this._canvas) this._canvas.appendChild(this._selBoxEl);
      return this._selBoxEl;
    }
    if (!this._canvas) return null;
    const box = document.createElement('div');
    box.className = 'tw-sel-box';
    box.setAttribute('aria-label', '多选整体缩放');
    ['nw', 'ne', 'sw', 'se'].forEach((corner) => {
      const h = document.createElement('div');
      h.className = 'tw-sel-handle';
      h.dataset.corner = corner;
      h.setAttribute('role', 'slider');
      h.setAttribute('aria-label', '等比缩放选中内容（拖角·对角固定，Alt 绕中心）');
      h.title = '拖动等比缩放 · 对角固定 · 按住 Alt 绕中心';
      h.addEventListener('pointerdown', (e) => {
        SelectionScale.startCornerScale({ state: this._state, ctrl: this }, e, corner);
      });
      box.appendChild(h);
    });
    box.style.zIndex = String(typeof this._selOverlayZ === 'function' ? this._selOverlayZ() : 8990);
    this._canvas.appendChild(box);
    this._selBoxEl = box;
    return box;
  },

  /** 把选区框画到给定内容坐标矩形（手势期每帧解析更新，零 DOM 测量） */
  _updateSelBoxAt(b) {
    const box = this._selBoxEl;
    if (!box || !b) return;
    box.style.left = b.minX + 'px';
    box.style.top = b.minY + 'px';
    box.style.width = Math.max(0, b.maxX - b.minX) + 'px';
    box.style.height = Math.max(0, b.maxY - b.minY) + 'px';
  },

  /** 覆盖层（选区框 / 选区条）层级：与单调递增的 _zTop 联动，
   *  避免长会话反复重建卡片后卡片 z-index 反超、盖住四角手柄。
   *  只取 max，不归一化 _zTop —— 重排所有卡片/贴纸层级风险远高于收益。 */
  _selOverlayZ() { return Math.max(9000, (Number(this._zTop) || 0) + 100); },

  /** 按当前选区刷新手柄显隐与包围盒；仅便签档、≥2 项且存在合法缩放空间时显示 */
  _updateSelBox() {
    const box = this._ensureSelBox();
    if (!box) return;
    if (this._selScaling && box.classList.contains('is-on')) return;   // 手势期由 SelectionScale 独占选区框
    const ok = ModePolicy.manualCardSize(this._mode)
      && this._selected && this._selected.size >= 2
      && !this._switching && !this._editingId && !this._marquee;
    if (ok) {
      const snap = SelectionScale.collect({ state: this._state, ctrl: this });
      if (snap.canScale) {
        this._updateSelBoxAt(snap.bounds);
        box.style.zIndex = String(typeof this._selOverlayZ === 'function' ? this._selOverlayZ() : 8990);
        box.classList.add('is-on');
        return;
      }
    }
    box.classList.remove('is-on');
  },

  /** 单卡 DOM 缩放（不写模型）：供多选整体缩放批量提交，单趟写回由 WritingDoc.setTransforms 负责 */
  _applyZoomDom(card, zoom) { return CardViewManager.applyZoomDom({ state: this._state, ctrl: this }, card, zoom); },
  /** 批量 DOM 缩放：集中写样式后统一 fitCardText，避免 N 次强制回流 */
  _applyZoomDomBatch(entries) { return CardViewManager.applyZoomDomBatch({ state: this._state, ctrl: this }, entries); },

  /**
   * 选中 ≥2 张期间挂上 document 级 pointer 监听，用来判断是否需要逐帧跟随。
   *
   * 浮动条挂在被施加 transform 的 _canvas **内部**（CanvasViewport.apply 写 transform），
   * 因此：
   *   · 平移 / 缩放 —— 由 transform 天然带动，不需要任何 JS；
   *   · 拖拽卡片 ——— 卡片自身坐标在变，才需要逐帧重算。
   * 原实现一旦选中 ≥2 张就无限循环（每帧 1 次 canvas rect + N 次卡片 rect + 2 次 style 写），
   * 静止不动时也持续烧 CPU / 电量。这里只在手势进行中与随后的收尾窗口内轮询。
   */
  _selBarGestureOn() {
    if (this._selBarGestureBound || typeof document === 'undefined') return;
    this._selBarGestureBound = true;
    let gesturePointerId = null;
    const onDown = (e) => {
      if (this._selBarGesture) return;   // 手势进行中：第二指不接管
      gesturePointerId = (e && e.pointerId != null) ? e.pointerId : null;
      this._selBarGesture = true;
    };
    const onUp = (e) => {
      // 与 CardInteractions.startDrag 的 dragPointerId 守卫同口径：
      // 任意次指抬手（触控板/多指误触）都曾把 _selBarGesture 置 false，
      // 300ms 收尾窗口过后跟随循环停摆 → 主指还在拖，浮动条与选区框同时钉在原地。
      if (gesturePointerId != null && e && e.pointerId != null && e.pointerId !== gesturePointerId) return;
      gesturePointerId = null;
      this._selBarGesture = false;
      // 抬手后留一小段收尾窗口，让卡片落位后的最终位置被采到
      this._selBarUntil = Date.now() + 300;
      this._scheduleSelBarTick();
    };
    this._selBarGestureHandler = { onDown, onUp };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
  },

  _selBarGestureOff() {
    if (!this._selBarGestureBound) return;
    this._selBarGestureBound = false;
    this._selBarGesture = false;
    if (typeof document === 'undefined' || !this._selBarGestureHandler) return;
    const { onDown, onUp } = this._selBarGestureHandler;
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('pointerup', onUp, true);
    document.removeEventListener('pointercancel', onUp, true);
    this._selBarGestureHandler = null;
  },

  _scheduleSelBarTick() {
    if (this._selBarRAF) return;
    if (typeof requestAnimationFrame !== 'function') { this._tickSelBar(true); return; }  // 无 rAF（headless）：定位一次不循环
    this._selBarRAF = requestAnimationFrame(() => { this._selBarRAF = 0; this._tickSelBar(false); });
  },

  _cancelSelBarTick() {
    if (!this._selBarRAF) return;
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._selBarRAF);
    else if (typeof clearTimeout === 'function') clearTimeout(this._selBarRAF);
    this._selBarRAF = 0;
  },

  /** 按当前选区的屏幕包围盒定位浮动条（canvas 局部坐标，随画布平移/缩放自动跟随） */
  _tickSelBar(once) {
    const bar = this._selBarEl;
    if (!bar || !bar.classList.contains('is-on') || !this._canvas) { this._selBarRAF = 0; return; }
    if (!this._selected || this._selected.size < 2) { this._updateSelBar(); return; }
    if (!this._canvas.isConnected) { this._selBarRAF = 0; return; }
    const cr = this._canvas.getBoundingClientRect();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    // 【性能】优先从几何缓存取（canvas 局部坐标），避免对「每张选中的卡」做 getBoundingClientRect
    // （每帧 N 次读取 + 至少一次强制布局）。仅当画布未缩放（scale≈1）时走缓存；缺缓存 / 画布缩放时
    // 回退到原逻辑（行为完全不变）。
    const s = (typeof CanvasViewport !== 'undefined' && CanvasViewport.getScale)
      ? (CanvasViewport.getScale(this) || 1) : 1;
    // 拖拽期位移在 --tw-drag-* 上，_geo 仍停在起手坐标 → 必须走 BCR 路径，
    // 否则选区条与缩放手柄会钉在原位不跟手（s≈1 时缓存分支同样会中招）。
    let allGeo = !!this._geo && Math.abs(s - 1) < 0.01 && !this._draggingSet;
    if (allGeo) {
      this._selected.forEach((c) => {
        const id = c.dataset && c.dataset.id;
        const g = id ? this._geo.get(id) : null;
        if (!g) { allGeo = false; return; }
        if (g.x < minX) minX = g.x;
        if (g.y < minY) minY = g.y;
        if ((g.x + g.w) > maxX) maxX = g.x + g.w;
        if ((g.y + g.h) > maxY) maxY = g.y + g.h;
      });
    }
    if (!allGeo) {
      minX = Infinity; minY = Infinity; maxX = -Infinity; maxY = -Infinity;
      this._selected.forEach((c) => {
        const r = c.getBoundingClientRect();
        if ((r.left - cr.left) / s < minX) minX = (r.left - cr.left) / s;
        if ((r.top - cr.top) / s < minY) minY = (r.top - cr.top) / s;
        if ((r.right - cr.left) / s > maxX) maxX = (r.right - cr.left) / s;
        if ((r.bottom - cr.top) / s > maxY) maxY = (r.bottom - cr.top) / s;
      });
    }
    // 浮动条是可点控件，必须留在可见区。旧判据 topY<2 用的是画布局部坐标：
    // 跨屏选择时顶卡滚出视口但画布 y 仍 >2，翻到选区底部同样在屏外，批量入口就消失了。
    const vr = (this._el && this._el.getBoundingClientRect) ? this._el.getBoundingClientRect() : cr;
    const visLeft = (vr.left - cr.left) / s;
    const visTop = (vr.top - cr.top) / s;
    const visRight = (vr.right - cr.left) / s;
    const visBottom = (vr.bottom - cr.top) / s;
    const gap = 10 / s;
    const halfW = bar.offsetWidth / 2;
    const visW = visRight - visLeft;
    const visH = visBottom - visTop;
    let cx = (minX + maxX) / 2;
    const above = minY - bar.offsetHeight - gap;
    const below = maxY + gap;
    let topY;
    // jsdom / 未布局容器会给出 0 尺寸视口；此时钳制只会把条钉到 0,0，退回原始相对选区定位。
    if (visW > bar.offsetWidth && visH > bar.offsetHeight) {
      cx = Math.max(visLeft + halfW, Math.min(cx, visRight - halfW));
      if (above >= visTop && above + bar.offsetHeight <= visBottom) topY = above;
      else if (below >= visTop && below + bar.offsetHeight <= visBottom) topY = below;
      else topY = Math.max(visTop, Math.min(above, visBottom - bar.offsetHeight));
    } else {
      topY = above >= visTop ? above : below;
    }
    bar.style.left = cx + 'px';
    bar.style.top = topY + 'px';
    // 多选缩放手势自己按解析 bounds 逐帧更新选区框，_tickSelBar 不得用旧 _geo 覆写；
    // 普通整体拖拽用刚算出的屏幕包围盒；静止态走 _updateSelBox 的旋转感知 AABB。
    if (!this._selScaling && this._selBoxEl && this._selBoxEl.classList.contains('is-on')) {
      if (this._draggingSet) this._updateSelBoxAt({ minX, minY, maxX, maxY });
      else this._updateSelBox();
    }
    if (once) return;
    // 只有「手势进行中」或「收尾窗口内」才继续排帧；其余时间停止轮询。
    // 平移/缩放不需要 JS 介入（浮动条随画布 transform 走），静态多选也不该持续开销。
    if (this._selBarGesture || this._draggingSet || Date.now() < (this._selBarUntil || 0)) this._scheduleSelBarTick();
  },

  /** 在画布上拉出框选矩形（Shift+空白拖拽触发） */
    _startMarquee(e) { return CardInteractions.startMarquee({ state: this._state, ctrl: this }, e); },

  /** 框选矩形与卡片求交，选中相交者（矩形与卡片任一角落入或相互包含即算） */
    _selectInRect(r) { return CardInteractions.selectInRect({ state: this._state, ctrl: this }, r); },

  /** 框选后若选区超出视口，平移画布把选区带入视野（不缩放），让用户看到选了哪些 */
    _revealSelection() { return CardInteractions.revealSelection({ state: this._state, ctrl: this }); },

  /** 统计落在矩形内（含画布外）的卡片数，供框选实时数量提示 */
    _countInRect(r) { return CardInteractions.countInRect({ state: this._state, ctrl: this }, r); },

  /** 绑定快捷键：Delete/Backspace 删选中；F 将便签重新归位到视野中心 */
    _bindSelectionKeys() { return CardInteractions.bindSelectionKeys({ state: this._state, ctrl: this }); },

    /** 写作档快捷键：Cmd/Ctrl + 1..6 把选中卡设为 H1..H6。
    *  仅在写作档且已有选中卡时生效；与输入框的 Markdown 前缀（"# 标题"）互为补充——
    *  前缀用于「新卡即定级」，快捷键用于「事后改级」。 */
    _bindLevelKeys() {
    this._levelKeyHandler = (e) => {
    if (this._mode !== 'write') return;
    if (!(e.metaKey || e.ctrlKey)) return;
    if (!this._selected || !this._selected.size) return;
    const n = '123456'.indexOf(e.key);
    if (n < 0) return;
    e.preventDefault();   // 拦掉浏览器 Cmd/Ctrl+1..6（切标签页等）
    const lv = 'h' + (n + 1);
    this._selected.forEach((card) => this._applyLevel(card, lv));
    this._scheduleSave();
    this._showScreenMsg('LEVEL: ' + (LEVEL_LABELS[lv] || lv), 900);
    };
    document.addEventListener('keydown', this._levelKeyHandler);
    },

  // ===== 手动调整大小 =====

  /** 缩放系数安全化：非法值回落 1（默认尺寸），并夹到 [ZOOM_MIN, ZOOM_MAX] */
    _clampZoom(z) { return CardViewManager.clampZoom({ state: this._state, ctrl: this }, z); },

  /** 应用缩放：只写 --tw-card-zoom。卡片内所有尺寸都由 em 推导，
      改这一个变量即整体等比（框宽、字号、留白、装饰全部同步）。 */
    _applyZoom(card, zoom) { return CardViewManager.applyZoom({ state: this._state, ctrl: this }, card, zoom); },

  /** 凭据宽度钳制 / 应用（独立宽度倍率，只改外框宽度、字号不变） */
    _clampPaperW(w) { return CardViewManager.clampPaperW({ state: this._state, ctrl: this }, w); },
    _applyPaperW(card, w) { return CardViewManager.applyPaperW({ state: this._state, ctrl: this }, card, w); },

  /** 写入便签纸样：更新 dataset、抬头与按钮提示（提示里带当前纸样名）。
   *  只作用于这一张便签 —— 与寻呼机上的 PAPER 键（只影响「之后打印」的便签）互不干扰。 */
    _applyPaper(card, paper) { return CardViewManager.applyPaper({ state: this._state, ctrl: this }, card, paper); },

  /** 切换纸样：在这张便签上循环 PAPERS。
   *  两处副作用必须一并处理：
   *   1) 定版纸样（市场插画皮肤）字级封顶更低，切过去要把字级夹回新上限；
   *   2) 纸样会改变卡片尺寸/比例，连线端点要重算。 */
    _bindPaperSwitch(card) { return CardViewManager.bindPaperSwitch({ state: this._state, ctrl: this }, card); },

  /** 写入结构级别：更新 dataset 与按钮文字标签。
   *  与纸样互不干扰 —— 纸样只管视觉，级别只管结构（两者彻底解耦）。 */
    _applyLevel(card, level) { return CardViewManager.applyLevel({ state: this._state, ctrl: this }, card, level); },

  /** 写作档：工具条「上移 / 下移」—— 把这张卡在文章顺序里与相邻卡互换一位。
   *  顺序的真值是 _orderCards()（优先连线、回退阅读顺序），故分两步走：
   *   1) 先交换相邻两张的位置 —— 无连线的常态下阅读顺序随之交换，这一步就够；
   *   2) 若画布已串成链，顺序由连线而非位置决定，只换位置顺序不变、按钮会像失灵 ——
   *      此时把连线按新顺序重接（_rewireChain 只在确认是单链时才动手，有分叉一律不碰，
   *      绝不替用户把分支拍平成一条链）。 */
    _moveCardInOrder(card, dir) { return CardInteractions.moveCardInOrder({ state: this._state, ctrl: this }, card, dir); },

  /** 若现有连线是一条单链（每卡最多一出、最多一入），按给定序列把整条链重接；否则原样返回 false。
   *  刻意不动分叉结构：那是用户有意为之的分支，重接会不可逆地把它拍平。 */
    _rewireChain(seq) { return CardInteractions.rewireChain({ state: this._state, ctrl: this }, seq); },

  /** 上移/下移的点击绑定。两个钮在非写作档被 CSS 隐藏，故无需再判模式。 */
    _bindOrderSteps(card) { return CardInteractions.bindOrderSteps({ state: this._state, ctrl: this }, card); },

  /** 层级 ± 的点击绑定：沿 LEVEL_LADDER 走一格，到边界时按钮已被 _refreshLevelSteps 置灰。 */
    _bindLevelSteps(card) { return CardViewManager.bindLevelSteps({ state: this._state, ctrl: this }, card); },

  /** 层级 ± 的可用态与提示：按 LEVEL_LADDER 夹边界。
   *  引用 / 列表不在梯子上（它们表达文本形态而非层级深度），两端置灰并说明改用类型菜单。 */
    _refreshLevelSteps(card) { return CardViewManager.refreshLevelSteps({ state: this._state, ctrl: this }, card); },

  /** 写作档「生成思维子弹」钮的可用态：只有列表/待办卡可转，其余置灰并说明原因。 */
    _refreshToMindmap(card) { return CardViewManager.refreshToMindmap({ state: this._state, ctrl: this }, card); },

  /** 类型控件：点一下弹出分组菜单。
   *  11 种类型若还靠「点一下换一个」循环，最坏要连点 10 次，已不可用，故改为菜单一次点选。
   *  改的只是结构角色，纸样与位置一概不动。 */
    _bindLevelSwitch(card) { return CardViewManager.bindLevelSwitch({ state: this._state, ctrl: this }, card); },

  /** 类型菜单（全画布共用一个浮层，按需创建）。
   *  挂在功能根元素上：卡片在画布里带 transform、且 .tw-card-main 有 overflow:hidden，
   *  浮层若塞进卡片会被裁掉，也会被 z-index 更高的邻卡盖住。 */
    _ensureLevelMenu() { return CardViewManager.ensureLevelMenu({ state: this._state, ctrl: this }); },

  /** 在按钮旁展开菜单：优先贴下方，下方放不下翻到上方，再夹回视口内。 */
    _showLevelMenu(card, btn) { return CardViewManager.showLevelMenu({ state: this._state, ctrl: this }, card, btn); },

    _hideLevelMenu() { return CardViewManager.hideLevelMenu({ state: this._state, ctrl: this }); },

  // ===== 写作卡片组 / 思维导图组 切换器（列 / 选 / 新建 / 改名）=====
  // 复用 level-menu 的浮层范式：挂在功能根、absolute 定位、外部点击用 composedPath 判定
  // （Shadow DOM 事件重定向，closest 会失效，见 _isInLevelMenu 的坑）。
  // kind = 'write'（写作卡片组）| 'mindmap'（思维导图组）| 'notes'（便签组）；便签现已支持多组切换
    _getDocKind() { return ModeController.getDocKind({ state: this._state, ctrl: this }); },
    _ensureDocPanel() { return ModeController.ensureDocPanel({ state: this._state, ctrl: this }); },
    async _renderDocPanel() { return ModeController.renderDocPanel({ state: this._state, ctrl: this }); },
    async _showDocPanel() { return ModeController.showDocPanel({ state: this._state, ctrl: this }); },
    _hideDocPanel() { return ModeController.hideDocPanel({ state: this._state, ctrl: this }); },
    async _switchWritingGroup(id) { return ModeController.switchWritingGroup({ state: this._state, ctrl: this }, id); },
    async _createWritingGroup() { return ModeController.createWritingGroup({ state: this._state, ctrl: this }); },
    _beginRenameDoc(kind, id, nameEl) { return ModeController.beginRenameDoc({ state: this._state, ctrl: this }, kind, id, nameEl); },

    async _deleteWritingGroup(id, title) { return ModeController.deleteWritingGroup({ state: this._state, ctrl: this }, id, title); },
    async _switchNotesGroup(id) { return ModeController.switchNotesGroup({ state: this._state, ctrl: this }, id); },
    async _createNotesGroup() { return ModeController.createNotesGroup({ state: this._state, ctrl: this }); },
    async _deleteNotesGroup(id, title) { return ModeController.deleteNotesGroup({ state: this._state, ctrl: this }, id, title); },

  // ===== 通用（写作 / 思维导图 / 便签）组切换调度：按 kind 分流到各自实现 =====
    async _switchDocGroup(kind, id) { return ModeController.switchDocGroup({ state: this._state, ctrl: this }, kind, id); },
    async _createDocGroup(kind) { return ModeController.createDocGroup({ state: this._state, ctrl: this }, kind); },
    async _deleteDocGroup(kind, id, title) { return ModeController.deleteDocGroup({ state: this._state, ctrl: this }, kind, id, title); },
    async _deleteMindmapGroup(id, title) { return ModeController.deleteMindmapGroup({ state: this._state, ctrl: this }, id, title); },

    async _refreshDocBtnLabel() { return ModeController.refreshDocBtnLabel({ state: this._state, ctrl: this }); },

  /** 事件是否发生在类型菜单（或其触发徽章）内部。
   *  【坑·真根因】菜单在 Shadow DOM 内，事件冒泡到 document 时会被**重定向（retargeting）**：
   *  ev.target 变成影子宿主元素，于是 closest('.tw-level-menu') 恒为 null，
   *  「点菜单里的选项」被误判成「点空白处」而提前收起，随后 click 抵达时
   *  _levelMenuCard 已被清空 → 选项永远点不动。
   *  故必须用 composedPath() —— 它保留影子内部的真实节点链路。
   *  徽章一并纳入：让「再点徽章收起」由徽章自己的 click 处理，不被这里提前清掉。 */
    _isInLevelMenu(ev) { return CardViewManager.isInLevelMenu({ state: this._state, ctrl: this }, ev); },

  /** 便签 PNG 导出方式菜单：三项选择 + 默认项标注，浮层范式同 level-menu。 */
    _ensurePngMenu() { return CardViewManager.ensurePngMenu({ state: this._state, ctrl: this }); },
    _markPngDefault(act) { return CardViewManager.markPngDefault({ state: this._state, ctrl: this }, act); },
    _updatePngFolder() { return CardViewManager.updatePngFolder({ state: this._state, ctrl: this }); },
    _showPngMenu(card, btn) { return CardViewManager.showPngMenu({ state: this._state, ctrl: this }, card, btn); },
    _hidePngMenu() { return CardViewManager.hidePngMenu({ state: this._state, ctrl: this }); },
    _isInPngMenu(ev) { return CardViewManager.isInPngMenu({ state: this._state, ctrl: this }, ev); },

  /** 写作档的专属外观开关：画布上挂一个类，切档时无需重建任何卡片 DOM。
   *  这个类同时管两件事：① 显示结构级别钮；② 启用写作档自己的国际化卡片体系
   *  （压过便签的纸样样式，见 notes.css 的 .tw-mode-write 段落）。 */
    _refreshModeScope() { return ModeController.refreshModeScope({ state: this._state, ctrl: this }); },

  /** 字级档位上限：定版纸样（市场插画皮肤）的文本区是按百分比预留的、纸面高度固定，
      字放太大撑出留白区会破坏版式，故封顶「很大 140%」（文本区已加 overflow 兜底）；
      流式纸样字变大纸自然变长，可一路到最大档。 */
    _maxFontIdx(paper) { return CardViewManager.maxFontIdx({ state: this._state, ctrl: this }, paper); },

  /** 落盘值 → 档位索引：取最接近的一档（兼容浮点误差与历史数据） */
    _fontIdxOf(scale, paper) { return CardViewManager.fontIdxOf({ state: this._state, ctrl: this }, scale, paper); },

  /** 应用字级：只写 --tw-text-zoom（→ --tw-type-fs），纸面大小与留白不动 */
    _applyFontScale(card, idx) { return CardViewManager.applyFontScale({ state: this._state, ctrl: this }, card, idx); },

  /** A−/A+ 步进：点一次走一档，到边界自动置灰，改完即落盘 */
    _bindFontSteps(card) { return CardViewManager.bindFontSteps({ state: this._state, ctrl: this }, card); },

  /** 外围工具条的配套行为：
      1) hover/钉住时把便签临时提到最上层 —— 否则贴在纸外的工具条会被相邻便签盖住；
      2) 便签贴画布顶部时工具条翻到下方，避免被画布裁掉；
      3) 轻点便签（未拖动）钉住工具条，点画布空白处取消 —— 触屏没有 hover 也能用。 */
    _bindTools(card) { return CardViewManager.bindTools({ state: this._state, ctrl: this }, card); },

  /** 只钉住某张便签（传 null = 全部取消）；同时把其余便签的临时置顶还原 */
    _pinOnly(card) { return CardInteractions.pinOnly({ state: this._state, ctrl: this }, card); },

  // ===== 二次编辑 =====

  /** 入口：双击便签 = 进入编辑（编辑态内双击交给浏览器选词）；
      工具条已无铅笔按钮，编辑只靠双击触发。 */
    _bindEdit(card) { return CardInteractions.bindEdit({ state: this._state, ctrl: this }, card); },

  /** 同一时刻只编辑一张：进入新卡片前先收起其它正在编辑的 */
    _exitAllEdits() { return CardInteractions.exitAllEdits({ state: this._state, ctrl: this }); },

    _enterEdit(card) { return CardInteractions.enterEdit({ state: this._state, ctrl: this }, card); },

    _exitEdit(card) { return CardInteractions.exitEdit({ state: this._state, ctrl: this }, card); },

  /** 编辑态强制字数上限：超过则截断到 MAX_LEN，并把光标移到末尾。
   *  防单个便签文本无限增长撑爆 vault 文件（剪贴板/输入法超长、外部粘贴等场景）。 */
    _enforceEditLimit(text) { return CardInteractions.enforceEditLimit({ state: this._state, ctrl: this }, text); },

  /** 右下角手柄拖拽缩放 + 双击手柄复位 + ⌘/Ctrl 滚轮微调。
      缩放以卡片左上角为锚（left/top 不变，向右下生长），与拖拽定位逻辑一致。 */
    _makeResizable(card) { return CardInteractions.makeResizable({ state: this._state, ctrl: this }, card); },

  /** 凭据卡右边缘宽度拖拽（只改宽度、字号不变） */
    _makeWidthResizable(card) { return CardInteractions.makeWidthResizable({ state: this._state, ctrl: this }, card); },

  /** 应用旋转：只写 --tw-card-rot（与 hover 微放 --tw-card-scale 同处一张 transform 上，互不覆盖）。
   *  角度归一化到 (-180, 180]，便签无论转多少圈都落在可读区间。 */
    _applyRot(card, deg) { return CardViewManager.applyRot({ state: this._state, ctrl: this }, card, deg); },

  /** 外围圆钮（旋转 .tw-card-rotate / 连线 .tw-card-link）统一内联像素尺寸。
   *  【真根因】设计系统全局触控目标规则（base-foundation.css）把 [role="button"]
   *  地板到 min-width/min-height:44px，且 min-width 压过一切 width（含内联）——
   *  连线锚点(role=button)中招被撑到 44px，旋转握柄(role=slider)不命中 → 一大一小。
   *  故除 width/height 外还须内联同值 min-width/min-height，保证左右严格等大。 */
    _applyKnobSize(el) { return CardViewManager.applyKnobSize({ state: this._state, ctrl: this }, el); },

  /** 左侧中部旋转握柄（与右侧连线锚点对称，下方通道留给工具条）：
      拖动绕卡片中心自由旋转；Shift 吸附 15°；双击握柄归零。 */
    _makeRotatable(card) { return CardInteractions.makeRotatable({ state: this._state, ctrl: this }, card); },

  // ===== 便签连线（委托给共享 LinkLayer；与思维子弹共用同一套渲染/交互/控件） =====

  _ensureLinkLayer() { return this._linkLayer.ensureLayer(); },
  _scheduleRenderLinks() {
    // 【P0 解耦】此处原本在写入档顺带调 _refreshWriteOrder()，把「语义更新」焊死在「渲染路径」上，
    // 后果严重：本函数是极高频渲染入口 —— 拖拽时每次 pointermove 都调、卡片尺寸变化经
    // _linkRo(ResizeObserver 观察每张卡) 也调、挂载/卸载/缩放/旋转都调。于是写入档每帧都要跑
    // 一次全量 _refreshWriteOrder（O(N) 排序 + N 次 querySelector + 2N 次按钮属性写），
    // 卡片一多必然打爆帧预算 → 表现为「跳动闪烁」。（原先那句 try/catch 也是旁证：它被触发到
    // 需要兜底崩溃，说明调用频率极高。）
    // 徽标是语义（仅 seq 变化才需更新），连线重绘是呈现（几何变化才需更新），二者不应耦合。
    // 顺序真变的当事处（加卡/删卡/调序/增删连线/顺流重排/切档/挂载新卡）各自显式刷新即可。
    this._linkLayer.scheduleRender();
  },
  _edgePoint(c, tx, ty) { return this._linkLayer.edgePoint(c, tx, ty); },
  _renderLinks() { this._linkLayer.render(); },
  _buildLink(svg, it) { return this._linkLayer.buildLink(svg, it); },
  _linkGeom(it) { return this._linkLayer.linkGeom(it); },
  _applyLinkGeom(g, geo) { this._linkLayer.applyGeom(g, geo); },
  _anchorOn(c, t) { return this._linkLayer.anchorOn(c, t); },
  _routePath(p1, ua, p2, ub, mode, bend) { return this._linkLayer.routePath(p1, ua, p2, ub, mode, bend); },
  _clearLinkControls() { this._linkLayer.clearControls(); },
  _endLinkHover() { this._linkLayer.endHover(); },
  _scheduleEndHover() { this._linkLayer.scheduleEndHover(); },
  _renderLinkControls(f, t) { this._linkLayer.renderControls(f, t); },
  _linkOf(f, t) { return this._linkLayer.linkOf(f, t); },
  _buildLinkControls(svg, f, t, key) { return this._linkLayer.buildControls(svg, f, t, key); },
  _applyLinkControlsGeom(c) { this._linkLayer.applyControlsGeom(c); },
  _highlightLinksOf(cardId, on) { this._linkLayer.highlightFor(cardId, on); },
  _setLinkActive(f, t, on) { this._linkLayer.setActive(f, t, on); },
  _watchCardSize(card) { this._linkLayer.watchSize(card); },
  _cardAtPoint(cx, cy, exclude) { return this._linkLayer.nodeAtPoint(cx, cy, exclude); },
  _makeLinkable(card) { this._linkLayer.makeLinkable(card); },

  /** 连线数据原语（供 LinkLayer 的 addLink/removeLink/removeLinksOf 选项调用；不自带渲染/落盘） */
    _addLink(fromId, toId) { return CardInteractions.addLink({ state: this._state, ctrl: this }, fromId, toId); },
    _removeLink(fromId, toId) { return CardInteractions.removeLink({ state: this._state, ctrl: this }, fromId, toId); },
  _removeLinksOf(cardId) { this._linkLayer.removeLinksOf(cardId); },
    _removeLinksOfData(cardId) { return CardInteractions.removeLinksOfData({ state: this._state, ctrl: this }, cardId); },

  // ===== 自绘 tooltip =====

  /** 整块画布共用一个浮层（挂在功能根元素上），不每张便签各建一个 */
    _ensureTip() { return CardViewManager.ensureTip({ state: this._state, ctrl: this }); },

  /** 定位在按钮正上方、6px 偏移处；顶部放不下则翻到下方 */
    _positionTip(el) { return CardViewManager.positionTip({ state: this._state, ctrl: this }, el); },

  /** 文案存在 el._tipText 上 —— 档位一变就能就地刷新，
      避免提示还写着「当前：M」而实际已经变成 L。 */
    _bindTips(card) { return CardViewManager.bindTips({ state: this._state, ctrl: this }, card); },

  /** 档位变化后就地刷新当前显示的提示 */
    _refreshTip() { return CardViewManager.refreshTip({ state: this._state, ctrl: this }); },

  // ===== 持久化 =====

  /** 从 vault 加载已保存便签并重建（直接显示全文，不重放打字动画） */
    async _restore() { return PersistenceCoordinator.restore({ state: this._state, ctrl: this }); },

  /** 从便签数据数组重建卡片 DOM（被 _restore 与撤销重做复用）。
   *  ratioCoords=true 时 x/y 是「相对画布比例」，需按画布尺寸换算成绝对 px（v1 迁移）。 */
    _buildCards(notes, ratioCoords, w, h) { return PersistenceCoordinator.buildCards({ state: this._state, ctrl: this }, notes, ratioCoords, w, h); },

  /** 【最迟落盘闸】清掉防抖 + deadline 双 timer（立即落盘 / 切档 / 卸载的统一清理入口）。 */
    _clearSaveTimers() { return PersistenceCoordinator.clearSaveTimers({ state: this._state, ctrl: this }); },

  /** 【预筛建卡】恢复/撤销/切档时返回视口内(+边距)应建卡的 id 集合；null = 全量建（口径见 ViewportCuller.prescreenBuildPlan）。 */
    _prescreenBuildPlan() { return ViewportCuller.prescreenBuildPlan({ state: this._state, ctrl: this }); },

  /** 收集画布上所有卡片为落盘数据（坐标存绝对 px，与画布偏移量纲一致；可超出画布以支持无限画布） */
    _collectNotes() { return PersistenceCoordinator.collectNotes({ state: this._state, ctrl: this }); },

  // ===== 视口剔除（P8）=====
  // 卡片只挂载在屏内的；离屏卡从 DOM 卸载（模型/几何缓存仍留，连线照画），把 500+ 卡的布局成本压到视野内。
  // 被编辑 / 选中 / 拖拽中 / 打字中的卡「钉」在屏上，剔除跳过，避免焦点丢失 / 交互中断。

  /** 连线层取端点的几何源：挂载卡读活 DOM（与旧行为一致），离屏卡读几何缓存（最后测量值）。 */
  _getGeom(id) { return ViewportCuller.getGeom({ state: this._state, ctrl: this }, id); },

  /** 重排 / 排版 / 上移下移后同步几何缓存与空间索引（【P8 几何缓存】失效完备性补齐）。
   *  这类布局写操作只改了 style.left/top（在屏）与模型（全部），却没走 _measureCard / _invalidateGeo，
   *  导致 _geo 与空间索引停在旧位置。_geo 是空间索引（剔除据它决定挂/卸谁）与连线端点
   *  （_getGeom 给离屏卡用）的真源 —— 不刷新会让剔除按旧位置挂载、连线端点指向重排前的幽灵位置
   *  （视觉上「线断在半空」）。故这里统一补齐：
   *   · 在屏卡走纯几何的 _measureCard 重测（坐标取最新 style.left/top、尺寸取 offset*，
   *     无 z-index / textContent / 挂载副作用）；
   *   · 离屏卡无 DOM 可测，按重排已写回模型的 x/y 刷新 _geo，并同步进空间索引（尺寸沿用最后测量值）。
   *  与拖拽结束的 _measureCard、缩放/字级/级别/纸样/根字号变化的 _invalidateGeo 同一职责：
   *  凡是改写卡片位置（left/top）的入口都必须让 _geo 与 _spatial 跟上。 */
  _syncLayoutGeo() { return ViewportCuller.syncLayoutGeo({ state: this._state, ctrl: this }); },

  /** 把一张模型卡建回 DOM 并挂进挂载表 + 量几何。culling 进屏时调用。 */
  _mountCard(note, opts) { return ViewportCuller.mountCard({ state: this._state, ctrl: this }, note, opts); },

  /** 卡正文重渲染委托壳：与挂载期同一口径（task → 勾选框、表格 → <table>、其余 → 纯文本）。
   *  给「模型变了但不想整卡重挂」的增量路径用（如退出编辑后把 raw markdown 还原成投影）。
   *  测试 harness 的 ViewportCuller 是简化 mock，缺 applyCardText 时回退纯文本，不炸调用方。 */
  /** 纸样变更后重渲染正文：小票凭据换到普通纸样即降级成纯文本普通便签（清掉 data-tw-receipt），
   *  其余卡片按新纸样重新走一遍投影。两个换纸样入口（按钮循环 / 拖市场皮肤）都调这里。 */
  _rerenderCardText(card) {
    const id = card && card.dataset && card.dataset.id;
    if (!id) return;
    let note = (this._notes || []).find((n) => n.id === id);
    const textEl = card.querySelector('.tw-card-text');
    if (!note || !textEl) return;
    // 换到非 receipt 纸样时，先清掉结构标记，让 renderCardText 走降级分支
    if ((note.paper || '') !== 'receipt' && card.getAttribute('data-tw-receipt') === '1') {
      card.removeAttribute('data-tw-receipt');
      delete textEl.dataset.twReceipt;
    }
    // 目标专属便签（规划卡转为的只读格式便签）：换纸样 / 吸样式即降级为普通便签——
    // 与凭据卡「换普通纸样即降级纯文本」同口径：结构数据还原成可读纯文本并清掉专属身份，
    // 否则 renderCardText 会按 graduated 继续渲染成专属便签（吸样式看似成功、其实没转变）。
    if (card.getAttribute('data-tw-goalnote') === '1') {
      const raw = String(note.text || '');
      if (raw.indexOf('⟦BAMBOO_GOAL_PLAN⟧') === 0) {
        let plan = null;
        try { plan = JSON.parse(raw.slice('⟦BAMBOO_GOAL_PLAN⟧'.length)); } catch (_) { plan = null; }
        if (plan) {
          const summary = (typeof ViewportCuller !== 'undefined' && typeof ViewportCuller.goalPlanToPlainText === 'function')
            ? ViewportCuller.goalPlanToPlainText(plan)
            : String(plan.title || '');
          this._notes = this._notes.map((n) => n.id === id ? Object.assign({}, n, { text: summary }) : n);
          note = (this._notes || []).find((n) => n.id === id) || note;
          card.removeAttribute('data-tw-goalnote');
          delete textEl.dataset.twGoalnote;
          delete textEl.dataset.twRich;
          textEl._goalPlan = null;
        }
      }
    }
    this._applyCardText(textEl, note);
  },

  _applyCardText(textEl, note) {
    if (ViewportCuller && typeof ViewportCuller.applyCardText === 'function') {
      return ViewportCuller.applyCardText(textEl, note);
    }
    textEl.textContent = (note && note.text) || '';
    return undefined;
  },
  _serializeCardText(textEl, note) {
    if (ViewportCuller && typeof ViewportCuller.serializeRichText === 'function') {
      return ViewportCuller.serializeRichText(textEl, note);
    }
    return textEl.innerText || '';   // 测试桩简化 mock 时回退，不炸调用方
  },
  _flushMountMeasure() { return ViewportCuller.flushMountMeasure({ state: this._state, ctrl: this }); },

  /** 量一张卡进几何缓存（坐标取 style.left/top；尺寸取 offset*，一次 reflow 摊销）。 */
  _measureCard(card) { return ViewportCuller.measureCard({ state: this._state, ctrl: this }, card); },

  /** 离屏卡卸载 DOM（保留模型/几何缓存/连线）。 */
  _unmountCard(id) { return ViewportCuller.unmountCard({ state: this._state, ctrl: this }, id); },

  /** 懒建 id→note 索引（cull mount 时按 id 取 note 内容，避免每次 O(n) find）。
   *  _notes 引用变更（WritingDoc 不可变更新）即失效重建，O(n) 仅发生在数据变更、非每帧 cull。 */
  _noteIndex() { return ViewportCuller.noteIndex({ state: this._state, ctrl: this }); },

  /** 用模型坐标重建整张空间索引（默认尺寸占位；_buildCards 测量后精确入格）。
   *  保证「全量扫 _notes」只在加载/撤销时发生一次，而非每帧 cull。 */
  _seedSpatial() { return ViewportCuller.seedSpatial({ state: this._state, ctrl: this }); },

  /** 必须钉在屏上、剔除跳过的卡（编辑 / 选中 / 拖拽中 / 打字中）。 */
  _pinnedIds() { return ViewportCuller.pinnedIds({ state: this._state, ctrl: this }); },

  /** 【几何缓存失效】标记一张卡的几何已不可信（尺寸/比例可能变了），待合帧重测。
   *  _geo 是命中测试、连线端点、框选、剔除矩形的唯一真源 —— 任何会改变卡片尺寸的操作
   *  都必须走这里，否则缓存陈旧会让连线端点、框选、剔除全部错位。
   *  重测是 reflow，故这里只打标记，真正的测量合帧批量做
   *  （对标 tldraw 的 geometry caching：失效廉价、测量合批、只在 prop 变化时失效）。 */
  _invalidateGeo(id) { return ViewportCuller.invalidateGeo({ state: this._state, ctrl: this }, id); },

  /** 整机根字号变化 → 所有卡片的 em 尺寸全变 → 几何整体失效 */
  _invalidateGeoAll() { return ViewportCuller.invalidateGeoAll({ state: this._state, ctrl: this }); },

  _scheduleGeoFlush() { return ViewportCuller.scheduleGeoFlush({ state: this._state, ctrl: this }); },

  // ===== 性能埋点（对标 tldraw PerformanceManager / PerformanceApiAdapter）=====
  // 默认关闭：_perfBegin 在关闭时只做一次布尔判断，热路径零开销。
  // 用途：用真实数据判定瓶颈（例如「DOM 卡节点池化」到底值不值得做），不凭印象优化。

  /** 开/关采样（开启后累计，用 reset 清零） */
  _setPerf(on) {
    this._perfOn = !!on;
    if (this._perfOn && !this._perf) this._perf = new Map();
  },

  _perfBegin() {
    if (!this._perfOn) return 0;
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  },

  _perfEnd(key, t0) {
    if (!t0 || !this._perfOn || !this._perf) return;
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const ms = now - t0;
    const p = this._perf.get(key) || { n: 0, total: 0, max: 0 };
    p.n += 1; p.total += ms; if (ms > p.max) p.max = ms;
    this._perf.set(key, p);
  },

  /** 读数：{ key: { n, avg, max, total } }（ms） */
  _perfReport() {
    const out = {};
    if (!this._perf) return out;
    this._perf.forEach((p, k) => {
      out[k] = { n: p.n, avg: +(p.total / p.n).toFixed(3), max: +p.max.toFixed(3), total: +p.total.toFixed(2) };
    });
    return out;
  },

  _perfReset() { if (this._perf) this._perf.clear(); },

  /** 合帧重测所有失效卡。离屏卡不在 DOM 无法测，保持旧值即可 —— 重挂载时 _mountCard 会测。 */
  _flushGeo() { return ViewportCuller.flushGeo({ state: this._state, ctrl: this }); },

  _scheduleCull() { return ViewportCuller.scheduleCull({ state: this._state, ctrl: this }); },

  /** 重算挂载：离屏卸载、进屏重建。
   *  【P8 空间索引】可见集由索引 queryRect 直接给出（O(可视) 单元查询），不再全量扫 _notes；
   *  卸载只遍历挂载表（O(在屏)）。几何入格不读活 DOM，剔除态/虚拟化下照常工作。 */
  _updateCulling() { return ViewportCuller.updateCulling({ state: this._state, ctrl: this }); },

  /** LOD：按「交互态 + 可见密度」算出应有的降级档并应用。
   *  drag（画布平移中）> dense（在屏卡密集）> full（常态）。
   *  幂等：档位未变则不碰 DOM，避免每帧 classList 抖动。 */
  _applyLod() {
    if (!this._canvas) return;
    // 【滞回】在屏卡数在阈值附近波动时（拖动画布会让卡不断进出视口，计数逐帧变化），
    // 单一阈值会让 tw-lod-dense 每帧翻转 → 装饰（纸纹/工具条/投影）反复显隐 = 肉眼可见的闪烁。
    // 故用双阈值：未降级时超过 120 才进；已降级时要掉到 100 以下才退 —— 中间 20 张的滞回带内保持不变。
    const n = this._mountedCards ? this._mountedCards.size : 0;
    const dense = this._lodDense ? (n > LOD_DENSITY_EXIT) : (n > LOD_DENSITY);
    const drag = !!this._lodDragging;
    if (dense !== this._lodDense) {
      this._lodDense = dense;
      this._canvas.classList.toggle('tw-lod-dense', dense);
    }
    if (drag !== this._lodDrag) {
      this._lodDrag = drag;
      this._canvas.classList.toggle('tw-lod-drag', drag);
    }
  },

  /** 进入/退出「拖拽降级」：画布平移期间用最高降级，松手即恢复。
   *  幂等：状态未变则不触发 _applyLod。 */
  _setLodDragging(on) {
    const next = !!on;
    if (this._lodDragging === next) return;
    this._lodDragging = next;
    this._applyLod();
  },

  /** 防抖写盘：合并连续输入 */
    _scheduleSave() { return PersistenceCoordinator.scheduleSave({ state: this._state, ctrl: this }); },

  /** 结构性变更立即写盘（跳过防抖）：新增/删除卡片、拖拽落位。
   *  这些操作一次就改变数据集合，压在防抖窗口里被硬杀即永久丢失；频率远低于打字，成本可忽略。 */
    _flushSave() { return PersistenceCoordinator.flushSave({ state: this._state, ctrl: this }); },

  /** 立即写盘（fire-and-forget）。
   *  【按档分流】便签写便签的 key、MD可视化写作写作的 key，两份文档永远不互相覆盖。
   *  导图档直接跳过（画布已隐藏、数据由 MindmapFeature 自管），避免空数据盖掉卡片。 */
    async _saveNow() { return PersistenceCoordinator.saveNow({ state: this._state, ctrl: this }); },

  /** 落盘兜底：页面隐藏/卸载前，把防抖窗口内尚未落盘的编辑立刻写出（防硬关闭丢最后编辑）。
   *  mount 注册、unmount 解绑，避免重复绑定/泄漏。 */
  _bindFlushGuards() {
    if (this._flushHandler) return;   // 防重复绑定
    const handler = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') return;
      // 切档窗口内 _mode 已是新档、_notes 还是旧档：此刻 saveNow 会用新档 key 写旧档数据。
      // 旧档已由 setMode 的 _persistDoc(prev) 完整落盘、新档尚未载入，跳过本次兜底是安全的
      // （与 PersistenceCoordinator.scheduleSave 的 _switching 守卫同一口径）。
      if (this._switching) return;
      PersistenceCoordinator.clearSaveTimers({ ctrl: this });
      Promise.resolve(this._saveNow()).catch(() => { /* 落盘失败不阻断卸载 */ });
    };
    this._flushHandler = handler;
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', handler);
    if (typeof window !== 'undefined') window.addEventListener('pagehide', handler);
  },
  _unbindFlushGuards() {
    if (!this._flushHandler) return;
    const handler = this._flushHandler;
    this._flushHandler = null;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', handler);
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', handler);
  },

  /** 拖入图片的接线（画布委托 + 整页防导航兜底）。
   *
   *  为什么必须有全局兜底：画中卷跑在 iframe 里，把一个文件拖进 iframe 的**默认行为**
   *  是导航到该文件 —— 表现为整个画中卷白屏（且不可恢复，只能重开视图）。所以只要是
   *  拖文件，一律 preventDefault；真正的插入交给卡片那一层。
   *
   *  为什么用画布委托而不是逐卡绑定：卡片会被视口剔除反复挂载/卸载，逐卡绑定既要在
   *  dispose 里配对解绑，又会随 cull churn 反复挂监听；画布只有一个，且卡片是它的
   *  后代，`closest('.tw-card')` 就能定位（都在同一 shadow root 内，target 不retarget）。
   */
  _bindFileDropGuards() {
    if (this._fileDropGuard || typeof document === 'undefined') return;
    const hasFiles = (e) => {
      const dt = e && e.dataTransfer;
      if (!dt || !dt.types) return false;
      try { return Array.prototype.indexOf.call(dt.types, 'Files') >= 0; } catch (_) { return false; }
    };
    // 事件从 shadow 内部冒到 document 时 target 已被 retarget 成宿主，必须看 composedPath
    const pathHasCard = (e) => {
      const path = e && typeof e.composedPath === 'function' ? e.composedPath() : [];
      for (let i = 0; i < path.length; i += 1) {
        const el = path[i];
        if (el && el.classList && el.classList.contains('tw-card')) return true;
      }
      return false;
    };
    const onOver = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();          // 不 stopPropagation：画布/卡片还要接着处理
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDrop = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();          // 无论落在哪，都别让 iframe 去打开这个文件
      if (pathHasCard(e)) return;  // 卡片自己接（见 _bindCanvasFileDrop）
      if (typeof Toast !== 'undefined') Toast.showToast('把图片拖到卡片上即可插入', 'info');
    };
    document.addEventListener('dragover', onOver, true);
    document.addEventListener('drop', onDrop, true);
    this._fileDropGuard = { onOver, onDrop };
    this._bindCanvasFileDrop();
  },

  /** 画布级委托：卡片上的 drop 一律交给 CardInteractions.insertImageFiles
   *  （编辑态插光标处 / 非编辑态追加到末尾，由它内部判定）。 */
  _bindCanvasFileDrop() {
    const canvas = this._canvas;
    if (!canvas || canvas._imgDropBound || typeof canvas.addEventListener !== 'function') return;
    canvas._imgDropBound = true;
    const filesOf = (dt) => {
      if (!dt || !dt.files) return [];
      try { return Array.from(dt.files).filter((f) => f && /^image\//i.test(f.type || '')); } catch (_) { return []; }
    };
    const onOver = (e) => {
      const dt = e.dataTransfer;
      if (!dt || !dt.types) return;
      let has = false;
      try { has = Array.prototype.indexOf.call(dt.types, 'Files') >= 0; } catch (_) { has = false; }
      if (!has) return;
      e.preventDefault();          // 允许 drop 落在这（否则浏览器只给「导航」这一个默认动作）
      if (dt) dt.dropEffect = 'copy';
    };
    const onDrop = (e) => {
      const t = e.target;
      const card = t && typeof t.closest === 'function' ? t.closest('.tw-card') : null;
      const imgs = filesOf(e.dataTransfer);
      if (!card || !imgs.length) return;
      e.preventDefault();
      e.stopPropagation();
      if (typeof CardInteractions !== 'undefined' && CardInteractions.insertImageFiles) {
        const ctx = { state: this._state, ctrl: this };
        Promise.resolve(CardInteractions.insertImageFiles(ctx, card, imgs)).catch(() => { /* 失败已 toast */ });
      }
    };
    canvas.addEventListener('dragover', onOver);
    canvas.addEventListener('drop', onDrop);
    canvas._imgDropHandlers = { onOver, onDrop };
  },

  _unbindFileDropGuards() {
    if (!this._fileDropGuard) return;
    const { onOver, onDrop } = this._fileDropGuard;
    this._fileDropGuard = null;
    if (typeof document !== 'undefined') {
      document.removeEventListener('dragover', onOver, true);
      document.removeEventListener('drop', onDrop, true);
    }
    const canvas = this._canvas;
    if (canvas && canvas._imgDropHandlers) {
      const h = canvas._imgDropHandlers;
      canvas.removeEventListener('dragover', h.onOver);
      canvas.removeEventListener('drop', h.onDrop);
      canvas._imgDropHandlers = null;
      canvas._imgDropBound = false;
    }
  },

  /** 剪贴板跨档复制粘贴：document 级监听（画布通常不可聚焦，activeElement 是 body）。
   *  输入框/编辑态一律放行给原生行为，不打断打字与节点编辑。 */
  _bindBoardClipboard() {
    if (this._boardClipGuard || typeof document === 'undefined') return;
    const onCopy = (e) => {
      if (!this._el || !this._el.isConnected) return;
      if (isFromTextEntry(e)) return;
      if (this._mode === 'mindmap') {
        if (typeof MindmapFeature.onBoardCopy === 'function') MindmapFeature.onBoardCopy(e);
      } else if (this._mode === 'write' || this._mode === 'notes') {
        this._onCardsBoardCopy(e, this._mode);
      }
    };
    const onPaste = (e) => {
      if (!this._el || !this._el.isConnected) return;
      if (isFromTextEntry(e)) return;
      if (this._mode === 'mindmap') {
        if (typeof MindmapFeature.onBoardPaste === 'function') MindmapFeature.onBoardPaste(e);
      } else if (this._mode === 'write') {
        this._onWriteBoardPaste(e);
      } else if (this._mode === 'notes') {
        this._onNotesBoardPaste(e);
      }
    };
    document.addEventListener('copy', onCopy, true);
    document.addEventListener('paste', onPaste, true);
    // 记录最后指针屏幕位置：Ctrl+V 是键盘事件、没有可靠光标坐标，
    // 行业做法（Miro / tldraw paste-at-cursor）以最后指针为落点，画布外则回退视口中心。
    const onPointerMove = (ev) => {
      if (ev && Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)) {
        this._lastPointerClient = { x: ev.clientX, y: ev.clientY };
      }
    };
    document.addEventListener('pointermove', onPointerMove, true);
    this._boardClipGuard = { onCopy, onPaste, onPointerMove };
  },

  _unbindBoardClipboard() {
    if (!this._boardClipGuard) return;
    const { onCopy, onPaste, onPointerMove } = this._boardClipGuard;
    this._boardClipGuard = null;
    this._lastPointerClient = null;
    if (typeof document !== 'undefined') {
      document.removeEventListener('copy', onCopy, true);
      document.removeEventListener('paste', onPaste, true);
      if (onPointerMove) document.removeEventListener('pointermove', onPointerMove, true);
    }
  },

  /** 原地粘贴落点（统一为画布内容坐标）：
   *  最后指针在可见视口（层根窗口）内 → 该点内容坐标；否则 → 可见视口中心内容坐标。
   *  ⚠️ viewportCenter 返回屏幕坐标，必须经 screenToCanvas 换算，绝不可直接当内容坐标返回；
   *  可见性判定也须用不随画布 transform 漂移的层根窗口，而非变换后的 canvas rect。 */
  _pasteAnchor() {
    const canvas = this._canvas;
    if (!canvas) return { x: 0, y: 0 };
    const toContent = (clientX, clientY) => {
      if (typeof CanvasViewport !== 'undefined' && typeof CanvasViewport.screenToCanvas === 'function') {
        const c = CanvasViewport.screenToCanvas({ state: this._state, ctrl: this }, clientX, clientY);
        if (c && Number.isFinite(c.x) && Number.isFinite(c.y)) return c;
      }
      return null;
    };
    const vr = (this._el && this._el.getBoundingClientRect) ? this._el.getBoundingClientRect() : canvas.getBoundingClientRect();
    const p = this._lastPointerClient;
    if (p && p.x >= vr.left && p.x <= vr.right && p.y >= vr.top && p.y <= vr.bottom) {
      const c = toContent(p.x, p.y);
      if (c) return c;
    }
    let center = null;
    if (typeof CanvasViewport !== 'undefined' && typeof CanvasViewport.viewportCenter === 'function') {
      center = CanvasViewport.viewportCenter(canvas, this._canvasOffset, this._el || null);
    }
    if (!center || !Number.isFinite(center.x) || !Number.isFinite(center.y)) {
      center = { x: vr.left + (vr.width || 800) / 2, y: vr.top + (vr.height || 600) / 2 };
    }
    return toContent(center.x, center.y) || { x: 0, y: 0 };
  },

  /** 写作档/便签档选区 → 剪贴板：plain = 卡片 Markdown，自定义类型 = 结构化卡片 + 贴纸（组间保真）。
   *  kind 记来源档位，目标档据此决定语义（便签→导图走播种，写作→导图走大纲解析）。
   *  贴纸与卡片同进一条载荷：自由态带画布坐标，依附态带源卡 id + %/em 相对坐标，由粘贴端重映射。 */
  _onCardsBoardCopy(e, kind) {
    const dt = e && e.clipboardData;
    if (!dt || typeof dt.setData !== 'function') return false;
    const sel = (this._selected && this._selected.size) ? Array.from(this._selected) : null;
    const byId = new Map((this._notes || []).map((n) => [n.id, n]));
    const ids = sel
      ? sel.filter((c) => !(c.classList && c.classList.contains('bm-sticker')))
          .map((c) => c.dataset && c.dataset.id).filter(Boolean)
      : (typeof this._selectedIds === 'function' ? this._selectedIds() : []);
    const cards = ids.map((id) => byId.get(id)).filter(Boolean)
      .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0));
    const mm = this._materialMarket || null;
    const stickers = (sel && mm && typeof mm.recForEl === 'function')
      ? sel.filter((c) => c.classList && c.classList.contains('bm-sticker'))
          .map((el) => mm.recForEl(el)).filter(Boolean)
      : [];
    if (!cards.length && !stickers.length) return false;
    e.preventDefault();
    const geoOf = (id) => (this._geo && typeof this._geo.get === 'function') ? this._geo.get(id) : null;
    dt.setData('text/plain', cards.map((c) => c.text || '').join('\n\n'));
    dt.setData(BOARD_MIME, JSON.stringify({
      kind: kind || 'write',
      cards: cards.map((c) => {
        const g = geoOf(c.id);
        return {
          id: c.id, text: c.text || '', level: c.level || 'p', font: c.font || '',
          paper: c.paper || '', fontScale: c.fontScale || 1, rot: c.rot || 0,
          zoom: c.zoom || 1, paperW: c.paperW || 1, x: c.x || 0, y: c.y || 0,
          w: Number(g && g.w) || 340, h: Number(g && g.h) || 200,
        };
      }),
      // 与 _saveStickers / captureState 同形，额外带 srcId 供粘贴端重映射依附关系
      stickers: stickers.map((s) => ({
        srcId: s.id, material: s.material,
        x: Number(s.x) || 0, y: Number(s.y) || 0, w: Number(s.w) || 120, h: Number(s.h) || 120,
        rot: Number(s.rot) || 0, fx: s.flipX ? 1 : 0, fy: s.flipY ? 1 : 0,
        pid: s.parentId || null, rx: s.rx, ry: s.ry, rw: s.rw, rh: s.rh,
        bh: s.behind ? 1 : 0,
      })),
    }));
    const parts = [];
    if (cards.length) parts.push(cards.length + (kind === 'notes' ? ' 张便签' : ' 张卡片'));
    if (stickers.length) parts.push(stickers.length + ' 张贴纸');
    this._showScreenMsg('已复制 ' + parts.join(' + '), 1400);
    return true;
  },

  /** 兼容既有调用点：写作档复制。 */
  _onWriteBoardCopy(e) { return TypewriterFeature._onCardsBoardCopy.call(this, e, 'write'); },

  /** 便签档画布粘贴：导图按结构分流（有层级→大纲卡，平铺→纯文本卡，编号原样保留）；
   *  便签/写作载荷逐张还原；普通文本按段落切张。 */
  _onNotesBoardPaste(e) {
    const dt = e && e.clipboardData;
    if (!dt || typeof dt.getData !== 'function') return false;
    let chunks = [];
    let stickers = [];
    let fromMindmap = false;
    let flatMindmapText = '';
    const raw = dt.getData(BOARD_MIME);
    if (raw) {
      try {
        const board = JSON.parse(raw);
        if (board && board.kind === 'mindmap') {
          fromMindmap = true;   // 不按卡片载荷拆，走大纲单卡（有层级时）
          const mmLinks = Array.isArray(board.links) ? board.links : [];
          const mmNodes = Array.isArray(board.nodes) ? board.nodes : [];
          if (!mmLinks.length && mmNodes.length) {
            // 平铺无层级 → 不用大纲 bullet（避免与子弹文本自带的「1.」叠成「• 1. …」），
            // 按行平铺成一张纯文本卡；备注接在所属节点下方，保持可读。
            const lines = [];
            mmNodes.forEach((n) => {
              const t = String((n && n.text) || '').replace(/\r?\n/g, ' ').trim() || '（未填）';
              lines.push(t);
              const note = (n && typeof n.note === 'string') ? n.note.trim() : '';
              if (note) {
                note.split(/\r?\n/).forEach((ln) => {
                  const s = ln.replace(/\s+$/, '');
                  if (s) lines.push('备注：' + s);
                });
              }
            });
            flatMindmapText = lines.join('\n');
          }
        } else if (board && (board.kind === 'notes' || board.kind === 'write') && Array.isArray(board.cards)) {
          chunks = board.cards
            .map((c) => ({
              id: c && c.id, text: String((c && c.text) || ''), level: (c && c.level) || 'p',
              font: (c && c.font) || undefined,
              paper: (c && c.paper) || undefined,
              fontScale: Number(c && c.fontScale) || undefined,
              rot: Number(c && c.rot) || undefined,
              zoom: Number(c && c.zoom) || undefined,
              paperW: Number(c && c.paperW) || undefined,
              x: Number(c && c.x), y: Number(c && c.y),
              w: Number(c && c.w) || 340, h: Number(c && c.h) || 200,
            }))
            .filter((c) => c.text.trim());
          if (Array.isArray(board.stickers)) stickers = board.stickers;
        }
      } catch (_) { /* 坏载荷退回纯文本 */ }
    }
    const plain = dt.getData('text/plain') || '';
    // 导图选区 → 便签：是否用大纲卡，按文本形态判断（不只看连线/MIME）：
    //  - 文本项自带数字编号（1. / 2.）→ 编号已表达顺序，不再套大纲 bullet，走纯文本卡
    //  - 无编号且有嵌套缩进 → 大纲卡（层级由缩进 bullet 表达）
    //  - 无编号且平铺 → 纯文本卡
    const stripBullet = (l) => l.trim().replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, '');
    const plainLines = plain.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const bulletLines = plainLines.filter((l) => /^[-*+]\s+/.test(l) || /^\d{1,3}[.)]\s*\S/.test(l));
    const numberedLines = bulletLines.filter((l) => /^\d{1,3}[.)]\s*\S/.test(stripBullet(l)));
    const hasNestedList = /^[ \t]+(?:[-*+]|\d+[.)])\s+/m.test(plain);
    const hasNumberedItems = numberedLines.length >= 1 && numberedLines.length >= bulletLines.length / 2;
    if (!chunks.length && flatMindmapText) {
      // 平铺无连线：直接按行平铺（保持编号）；若原选区里有编号项，同样不套 bullet
      chunks = [{ text: flatMindmapText, level: 'p' }];
    } else if (!chunks.length && plain.trim()) {
      if (hasNestedList && !hasNumberedItems) {
        chunks = WritingDoc.splitDraft(plain, MAX_LEN);   // 无编号的层级 → 大纲卡
      } else if (bulletLines.length >= 1) {
        // 平铺 / 带编号项 → 一张纯文本卡，剥掉 `- ` 标记，保留原文编号
        const flatLines = plainLines.map(stripBullet).filter(Boolean);
        if (flatLines.length) chunks = [{ text: flatLines.join('\n'), level: 'p' }];
      } else {
        chunks = plainLines.map((text) => { const d = WritingDoc.detectLevel(text); return { text: d.text, level: d.level }; });
      }
    }
    if (!chunks.length && !stickers.length) return false;
    e.preventDefault();
    // 多张 / 含贴纸粘贴是一步可撤销操作：变更前留档一次；纯单张便签维持既有不入栈口径。
    if ((chunks.length + stickers.length > 1 || stickers.length) && this._undoStack) this._undoStack.push();

    // 原地落点：源选区包围盒中心对齐「最后指针 / 视口中心」+ 小幅偏移（让副本可辨、不叠死原件）。
    // 多选只施加同一组 (dx,dy)，便签与自由贴纸的相对构图原样保留（行业共同做法）。
    const anchor = (typeof this._pasteAnchor === 'function') ? this._pasteAnchor() : { x: 0, y: 0 };
    const PASTE_NUDGE = 16;
    const hasSrcPos = (c) => Number.isFinite(c.x) && Number.isFinite(c.y);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const include = (x, y, w, h) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + (Number(w) || 0)); maxY = Math.max(maxY, y + (Number(h) || 0));
    };
    chunks.forEach((c) => include(c.x, c.y, c.w, c.h));
    stickers.forEach((s) => {
      if (s && !s.pid) include(Number(s.x), Number(s.y), Number(s.w), Number(s.h));
    });
    const haveBox = Number.isFinite(minX) && Number.isFinite(minY);
    const dx = haveBox ? (anchor.x + PASTE_NUDGE - (minX + maxX) / 2) : 0;
    const dy = haveBox ? (anchor.y + PASTE_NUDGE - (minY + maxY) / 2) : 0;
    const idMap = new Map();
    const created = [];
    // 【P2】多卡粘贴批量收口：spawn 逐张 skipFlush（K 次同步写盘）+ skipWriteOrder
    // （K 次 O(N log N) 全量排序/刷徽标），整批完成后各做一次 —— 与 _importDraft/
    // _altDragClone 的批量口径一致。单张（+无贴纸）维持 spawn 内既有口径不变。
    const batchCount = chunks.length + stickers.length;
    const skipPerCard = batchCount > 1;
    chunks.forEach((c, i) => {
      const x = hasSrcPos(c) ? (c.x + dx) : (anchor.x + PASTE_NUDGE + i * 24);
      const y = hasSrcPos(c) ? (c.y + dy) : (anchor.y + PASTE_NUDGE + i * 24);
      const card = this._spawn(c.text, c.level, {
        font: c.font, paper: c.paper, fontScale: c.fontScale, rot: c.rot, zoom: c.zoom, paperW: c.paperW,
        inPlace: true, x, y,
        skipFlush: skipPerCard, skipWriteOrder: skipPerCard,
      });
      if (card && card.classList) created.push(card);
      if (c.id && card && card.dataset && card.dataset.id) idMap.set(String(c.id), card.dataset.id);
    });
    if (stickers.length && typeof this._pasteStickersInPlace === 'function') {
      created.push(...this._pasteStickersInPlace(stickers, idMap, dx, dy));
    }
    if (skipPerCard) {
      if (typeof this._refreshWriteOrder === 'function') this._refreshWriteOrder();
      if (typeof this._flushSave === 'function') this._flushSave();
    }
    // 行业共识：粘贴即选中，便于立刻微调
    if (created.length) {
      if (typeof this._clearSelection === 'function') this._clearSelection();
      if (!this._selected) this._selected = new Set();
      created.forEach((el) => { this._selected.add(el); if (el.classList) el.classList.add('selected'); });
      if (typeof this._syncPaperGlowSelection === 'function') this._syncPaperGlowSelection(created, created.length > 1);
      if (typeof this._updateSelBar === 'function') this._updateSelBar();
    }
    const parts = [];
    if (chunks.length) parts.push(chunks.length + ' 张便签');
    if (stickers.length) parts.push(stickers.length + ' 张贴纸');
    this._showScreenMsg('已粘贴 ' + parts.join(' + '), 1600);
    return true;
  },

  /** 还原一批贴纸：新 id、依附 pid 映射到新父卡、自由态整体平移 (dx,dy)；
   *  依附态保留 %/em 相对坐标，绝不覆写（延续「多选拖动贴纸弹飞」口径）。 */
  _pasteStickersInPlace(list, idMap, dx, dy) {
    const mm = this._materialMarket || null;
    if (!mm || !Array.isArray(list) || !list.length) return [];
    const r3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;
    const arr = list.map((s) => ({
      id: 'stk-' + Math.random().toString(36).slice(2, 9),
      material: s && s.material,
      x: Math.round((Number(s && s.x) || 0) + dx),
      y: Math.round((Number(s && s.y) || 0) + dy),
      z: 0,
      w: Math.round(Number(s && s.w) || 120), h: Math.round(Number(s && s.h) || 120),
      rot: Number(s && s.rot) || 0,
      fx: s && s.fx ? 1 : 0, fy: s && s.fy ? 1 : 0,
      pid: s && s.pid ? (idMap.get(String(s.pid)) || null) : null,
      rx: r3(s && s.rx), ry: r3(s && s.ry), rw: r3(s && s.rw), rh: r3(s && s.rh),
      bh: s && s.bh ? 1 : 0,
    })).filter((s) => !!(mm._installed && mm._installed[s.material]));
    if (!arr.length) return [];
    const before = (mm._canvasStickers || []).length;
    if (typeof mm._rebuildStickersFromArray === 'function') mm._rebuildStickersFromArray(arr, this);
    if (typeof mm._saveStickers === 'function') mm._saveStickers();
    return (mm._canvasStickers || []).slice(before).map((s) => s.el).filter(Boolean);
  },

  /** Alt 拖动复制：把当前选中集（卡片 + 自由贴纸）就地克隆一份（同坐标、新 id），
   *  选中副本并返回与按下元素对应的主副本，交给 startGroupDrag 继续拖拽；原件不动。
   *  复用 _spawn(inPlace) 与 _pasteStickersInPlace 两条既有还原通路，不另造序列化格式。
   *  克隆前压一次撤销栈，拖拽首动的 startGroupDrag 传 skipUndo，使「复制+移动」为一步可撤销。 */
  _altDragClone(primaryEl, opts) {
    if (!primaryEl) return null;
    if (!this._selected || !this._selected.size || !this._selected.has(primaryEl)) this._selectOnly(primaryEl);
    const sel = Array.from(this._selected || []);
    const byId = new Map((this._notes || []).map((n) => [n.id, n]));
    const cards = sel.filter((el) => el.classList && el.classList.contains('tw-card') && el.dataset && el.dataset.id)
      .map((el) => {
        const n = byId.get(el.dataset.id);
        if (!n) return null;
        return {
          srcId: n.id, text: n.text || '', level: n.level || 'p', font: n.font || '', paper: n.paper || '',
          fontScale: n.fontScale || 1, rot: n.rot || 0, zoom: n.zoom || 1, paperW: n.paperW || 1,
          x: parseFloat(el.style.left) || Number(n.x) || 0, y: parseFloat(el.style.top) || Number(n.y) || 0,
        };
      }).filter(Boolean);
    const mm = this._materialMarket || null;
    // 依附贴纸随父卡移动，不进统一选区；这里只克隆自由态贴纸，避免 % / em 相对坐标误当画布 px
    const stickers = (mm && typeof mm.recForEl === 'function')
      ? sel.filter((el) => el.classList && el.classList.contains('bm-sticker'))
          .map((el) => mm.recForEl(el)).filter((s) => s && !s.parentId)
      : [];
    if (!cards.length && !stickers.length) return null;
    if (this._undoStack) this._undoStack.push();
    const idMap = new Map();
    const createdCards = [], createdStickers = [];
    cards.forEach((c) => {
      const card = this._spawn(c.text, c.level, {
        font: c.font, paper: c.paper, fontScale: c.fontScale, rot: c.rot, zoom: c.zoom, paperW: c.paperW,
        inPlace: true, x: c.x, y: c.y,
        // 原地克隆绝不平移视口（写作档按下瞬间跳视图会打断拖拽）、不逐张刷徽标/落盘
        skipEnsureVisible: true, skipWriteOrder: true, skipFlush: true,
      });
      if (card && card.classList) { createdCards.push(card); idMap.set(String(c.srcId), card.dataset.id); }
    });
    if (stickers.length && typeof this._pasteStickersInPlace === 'function') {
      createdStickers.push(...this._pasteStickersInPlace(stickers.map((s) => ({
        srcId: s.id, material: s.material,
        x: Number(s.x) || 0, y: Number(s.y) || 0, w: Number(s.w) || 120, h: Number(s.h) || 120,
        rot: Number(s.rot) || 0, fx: s.flipX ? 1 : 0, fy: s.flipY ? 1 : 0,
        pid: s.parentId || null, rx: s.rx, ry: s.ry, rw: s.rw, rh: s.rh, bh: s.behind ? 1 : 0,
      })), idMap, 0, 0));
    }
    const created = createdCards.concat(createdStickers);
    if (!created.length) return null;
    // 整批一次顺序徽标刷新（写作档 seq/连线决定文章顺序）；落盘由 startGroupDrag 松手统一做，
    // 避免「克隆时写一次 + 松手再写一次」拖慢起拖手感
    if (this._mode === 'write' && typeof this._refreshWriteOrder === 'function') this._refreshWriteOrder();
    if (!(opts && opts.skipFlush)) {
      if (typeof this._flushSave === 'function') this._flushSave(); else this._scheduleSave();
    }
    if (typeof this._clearSelection === 'function') this._clearSelection();
    if (!this._selected) this._selected = new Set();
    created.forEach((el) => { this._selected.add(el); if (el.classList) el.classList.add('selected'); });
    if (typeof this._syncPaperGlowSelection === 'function') this._syncPaperGlowSelection(created, created.length > 1);
    if (typeof this._updateSelBar === 'function') this._updateSelBar();
    // 主副本对应按下元素：卡片按 idMap，贴纸按原数组下标
    const primaryCardId = primaryEl.dataset && primaryEl.dataset.id ? idMap.get(String(primaryEl.dataset.id)) : null;
    return createdCards.find((el) => el.dataset && el.dataset.id === primaryCardId)
      || createdStickers[stickers.findIndex((s) => s.el === primaryEl)] || created[0];
  },

  /** 写作画布直接粘贴出卡：不经输入框，追加到当前写作组文末。 */
  _onWriteBoardPaste(e) {
    const dt = e && e.clipboardData;
    if (!dt || typeof dt.getData !== 'function') return false;
    let chunks = [];
    const raw = dt.getData(BOARD_MIME);
    if (raw) {
      try {
        const board = JSON.parse(raw);
        if (board && board.kind === 'write' && Array.isArray(board.cards)) {
          chunks = board.cards
            .map((c) => ({ text: String((c && c.text) || ''), level: (c && c.level) || 'p' }))
            .filter((c) => c.text.trim());
        }
      } catch (_) { /* 坏载荷退回纯文本 */ }
    }
    if (!chunks.length) {
      const plain = dt.getData('text/plain') || '';
      if (!plain.trim()) return false;
      chunks = WritingDoc.splitDraft(plain, MAX_LEN);
    }
    if (!chunks.length) return false;
    e.preventDefault();
    if (chunks.length === 1) {
      // 【P2】写作档单卡粘贴此前不传落点 → 卡片落在世界原点 (0,0)，视野被 _ensureCardVisible
      // 拽走、连按全部叠死在原点。与便签档多卡粘贴同口径：以粘贴锚点（最后指针/视口中心）
      // + 小幅偏移落卡。
      const anchor = (typeof this._pasteAnchor === 'function') ? this._pasteAnchor() : { x: 0, y: 0 };
      this._spawn(chunks[0].text, chunks[0].level, { inPlace: true, x: anchor.x + 16, y: anchor.y + 16 });
    }
    else this._importDraft(chunks);
    this._showScreenMsg('已粘贴 ' + chunks.length + ' 张卡片', 1600);
    return true;
  },

  /** 便签吸管：Esc 监听常驻；取材监听在「进入模式时直接挂到每张卡元素上」。
   *  不依赖事件 target / composedPath —— Shadow DOM retarget 与中间捕获层的
   *  stopImmediatePropagation 都无法拦到「挂在卡片自身」的监听。 */
  _bindEyedropper() {
    if (this._eyedropGuard || typeof document === 'undefined') return;
    const onKey = (e) => {
      if (this._eyedrop && e.key === 'Escape') {
        e.preventDefault();
        TypewriterFeature._exitEyedropper.call(this);
      }
    };
    document.addEventListener('keydown', onKey, true);
    this._eyedropGuard = { onKey };
  },

  _unbindEyedropper() {
    TypewriterFeature._exitEyedropper.call(this);
    if (!this._eyedropGuard) return;
    const { onKey } = this._eyedropGuard;
    this._eyedropGuard = null;
    if (typeof document !== 'undefined') document.removeEventListener('keydown', onKey, true);
  },

  /** 工具条吸管钮：再点一次退出；否则进入模式并给每张挂载卡挂取材监听。 */
  _toggleEyedropper(card) {
    if (this._mode !== 'notes' || !card) return false;
    if (this._eyedrop && this._eyedrop.targetCard === card) {
      TypewriterFeature._exitEyedropper.call(this);
      return false;
    }
    if (!this._eyedropGuard && typeof TypewriterFeature._bindEyedropper === 'function') {
      TypewriterFeature._bindEyedropper.call(this);
    }
    this._eyedrop = { targetId: card.dataset && card.dataset.id, targetCard: card, picks: [] };
    const st = this._eyedrop;
    // 给每张在屏卡直接挂 pointerdown（卡片自身是 target，无 retarget 问题）
    const mounted = this._mountedCards ? Array.from(this._mountedCards.values()) : [];
    mounted.forEach((c) => {
      const onPick = (e) => {
        if (!this._eyedrop || this._eyedrop !== st) return;
        e.stopPropagation();
        e.preventDefault();
        if (c === st.targetCard) { TypewriterFeature._exitEyedropper.call(this); return; }  // 点自己 = 取消
        // 禁止吸取「竹林修仙凭据」专用样式：凭据卡不作为吸管来源，避免专用外观流到普通便签
        if (c.getAttribute && c.getAttribute('data-tw-receipt') === '1') {
          if (typeof this._showScreenMsg === 'function') {
            this._showScreenMsg('凭据样式不可吸取', 1600);
          }
          TypewriterFeature._exitEyedropper.call(this);
          return;
        }
        // 目标专属便签（规划卡转为的只读格式便签）：同为专用格式卡，不作为吸管来源
        if (c.getAttribute && c.getAttribute('data-tw-goalnote') === '1') {
          if (typeof this._showScreenMsg === 'function') {
            this._showScreenMsg('专属便签样式不可吸取', 1600);
          }
          TypewriterFeature._exitEyedropper.call(this);
          return;
        }
        const ok = TypewriterFeature._applyEyedropStyle.call(this, st.targetCard, c);
        if (!ok && typeof this._showScreenMsg === 'function') {
          this._showScreenMsg('那张便签没有可吸取的纸样/字体', 1600);
        }
        TypewriterFeature._exitEyedropper.call(this);
      };
      c.addEventListener('pointerdown', onPick, true);
      st.picks.push({ card: c, onPick });
    });
    if (this._canvas) this._canvas.classList.add('tw-eyedrop-on');
    if (card.classList) card.classList.add('tw-eyedrop-target');
    const eyeBtn = card.querySelector && card.querySelector('.tw-card-eyedropper');
    if (eyeBtn) eyeBtn.classList.add('is-active');   // 吸管钮高亮，模式态可见
    this._showScreenMsg('吸管：点另一张便签吸取纸样与字体（Esc 取消）', 2200);
    return true;
  },

  _exitEyedropper() {
    if (!this._eyedrop) return;
    const { targetCard, picks } = this._eyedrop;
    this._eyedrop = null;
    (picks || []).forEach(({ card, onPick }) => {
      if (card && card.removeEventListener) card.removeEventListener('pointerdown', onPick, true);
    });
    if (targetCard && targetCard.classList) targetCard.classList.remove('tw-eyedrop-target');
    const eyeBtn = targetCard && targetCard.querySelector && targetCard.querySelector('.tw-card-eyedropper');
    if (eyeBtn) eyeBtn.classList.remove('is-active');
    if (this._canvas) this._canvas.classList.remove('tw-eyedrop-on');
  },

  /** 读来源卡的纸样+字体，落到目标卡并写回模型、落盘。
   *  刻意非破坏性直写模型（同 materialMarket._applyMaterialToCard）：市场素材异步注册，
   *  经 setPaper 的「非法值回落 plain」会把已装皮肤静默销毁。字号/旋转/缩放不在吸取范围。 */
  _applyEyedropStyle(target, source) {
    const tid = target && target.dataset && target.dataset.id;
    const sid = source && source.dataset && source.dataset.id;
    // 来源样式优先读 DOM dataset，读不到再回退模型（视口剔除离屏卡 DOM 已卸载）
    const srcNote = sid && (this._notes || []).find((n) => n.id === sid);
    const paper = (source && source.dataset && source.dataset.paper) || (srcNote && srcNote.paper);
    const font = (source && source.dataset && source.dataset.font) || (srcNote && srcNote.font);
    // 兜底：receipt 是凭据专用 paper，永不作为吸管来源（含离屏卡的模型回退路径）
    if (paper === 'receipt') return false;
    // 兜底：目标专属便签（graduated 的规划卡）也不作为吸管来源（含离屏卡/模型回退路径）
    if (source && source.getAttribute && source.getAttribute('data-tw-goalnote') === '1') return false;
    if (srcNote && typeof srcNote.text === 'string' && srcNote.text.indexOf('⟦BAMBOO_GOAL_PLAN⟧') === 0) {
      try {
        const sp = JSON.parse(srcNote.text.slice('⟦BAMBOO_GOAL_PLAN⟧'.length));
        if (sp && sp.graduated) return false;
      } catch (_) { /* 坏 JSON 不当专属便签 */ }
    }
    if (!tid || (!paper && !font)) return false;
    const id = tid;
    if (paper) {
      target.dataset.paper = paper;
      target.style.setProperty('--tw-card-paper', paper);
    }
    if (font) target.dataset.font = font;
    this._notes = (this._notes || []).map((n) => {
      if (n.id !== id) return n;
      const patch = {};
      if (paper) patch.paper = paper;
      if (font) patch.font = font;
      return Object.assign({}, n, patch);
    });
    if (paper) {
      const title = target.querySelector && target.querySelector('.tw-card-title');
      if (title) title.textContent = PAPER_TITLES[paper] || PAPER_TITLES.plain;
      if (typeof this._invalidateGeo === 'function') this._invalidateGeo(id);
      if (typeof this._scheduleRenderLinks === 'function') this._scheduleRenderLinks();
      if (typeof this._refreshTip === 'function') this._refreshTip();
    }
    // 凭据卡吸到普通纸样即降级为纯文本普通便签（同换纸样链路），避免 paper 改了却留着小票结构
    if (typeof this._rerenderCardText === 'function') this._rerenderCardText(target);
    if (typeof this._showScreenMsg === 'function') {
      this._showScreenMsg('已吸取纸样' + (font ? '与字体' : ''), 1400);
    }
    if (typeof this._scheduleSave === 'function') this._scheduleSave();
    return true;
  },

  /** 把画布现状写回「指定档位那份文档」（切档前调用）。
   *  与 _saveNow 的区别：这里显式指定档位 —— 切档时 this._mode 还没变，
   *  但为了不依赖调用顺序、且读的是「离开前」的 DOM，故由调用方点名档位。 */
    async _persistDoc(mode) { return PersistenceCoordinator.persistDoc({ state: this._state, ctrl: this }, mode); },

  /** 把「指定档位那份文档」载入画布：清空当前卡片后重建。
   *  与 _restore 的区别：这是切档热换 —— 不重置 _restored，也不做比例坐标迁移
   *  （写作档生而为 v2，没有 v1 历史包袱）。 */
    async _loadDoc(mode) { return PersistenceCoordinator.loadDoc({ state: this._state, ctrl: this }, mode); },

  // ===== 撤销 / 重做（快照式，见 services/undoStack.js） =====

  /** 建立撤销栈：capture / restore 直接复用现有的 _collectNotes / _buildCards，
   *  不引入第二套数据表示，避免两边悄悄不同步。 */
    _initUndo() { return PersistenceCoordinator.initUndo({ state: this._state, ctrl: this }); },

  /** 采集当前状态：便签 + 连线 + 画布偏移（画布尚未布局时返回 null，本次不入栈） */
    _snapshot() { return PersistenceCoordinator.snapshot({ state: this._state, ctrl: this }); },

  /** 用快照整体重建画布：先清场（含打字计时器），再按数据重建 */
    _restoreSnapshot(s) { return PersistenceCoordinator.restoreSnapshot({ state: this._state, ctrl: this }, s); },

  /**
   * 执行撤销 / 重做。
   * @param {'undo'|'redo'} kind
   */
    _undoRedo(kind) { return PersistenceCoordinator.undoRedo({ state: this._state, ctrl: this }, kind); },

  /** 超出上限删最早（以「模型真源 this._notes 的数组序」为时间序） */
  _enforceCap() { return ViewportCuller.enforceCap({ state: this._state, ctrl: this }, NOTE_CAP); },

  _now() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  },
};

// 【解耦 B5 / 复盘 4.2】共享可变状态单主：下列 8 字段经存取器代理到 _state（NotesState 实例），
// 确保数据真源唯一、与「方法集合」解耦。后续模块解耦增量将直接接收本对象而非穿透 this。
Object.defineProperties(TypewriterFeature, {
  _notes: { get() { return this._state.notes; }, set(v) { this._state.notes = v; }, enumerable: true, configurable: true },
  _mountedCards: { get() { return this._state.mountedCards; }, set(v) { this._state.mountedCards = v; }, enumerable: true, configurable: true },
  _geo: { get() { return this._state.geo; }, set(v) { this._state.geo = v; }, enumerable: true, configurable: true },
  _spatial: { get() { if (typeof SpatialIndex !== 'undefined' && !this._state.spatial) this._state.spatial = new SpatialIndex(512); return this._state.spatial; }, set(v) { this._state.spatial = v; }, enumerable: true, configurable: true },
  _links: { get() { return this._state.links; }, set(v) { this._state.links = v; }, enumerable: true, configurable: true },
  _selected: { get() { return this._state.selected; }, set(v) { this._state.selected = v; }, enumerable: true, configurable: true },
  _canvasOffset: { get() { return this._state.canvasOffset; }, set(v) { this._state.canvasOffset = v; }, enumerable: true, configurable: true },
  _mode: { get() { return this._state.mode; }, set(v) { this._state.mode = v; }, enumerable: true, configurable: true },
});

// 模块加载即初始化全部字段（替代原对象字面量顶部内联声明）；唯一真源见 _resetState。
// 这样「新增字段」只改 _resetState 一处，unmount 永远不会再漏归零。
TypewriterFeature._resetState();
window.TypewriterFeature = TypewriterFeature;
