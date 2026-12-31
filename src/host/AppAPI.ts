import { App, TFile, DataAdapter, normalizePath, requestUrl, Platform, MarkdownRenderer, Component, htmlToMarkdown } from 'obsidian';
import { arrayBufferToBase64, base64ToArrayBuffer } from '../utils/base64';
import { assertSafeAssetId } from '../utils/assetId';
import { VaultStorage } from '../storage/VaultStorage';
import { ThemeBridge } from '../bridge/ThemeBridge';
import type { BambooReviewSettings } from '../settings/PluginSettings';
import { ALLOWED_AUDIO_EXTENSIONS, MIME_TYPES } from '../constants/audio';
import type { DayData, CustomTemplate } from '../types/data';
import { mergeGoalPlan } from './handlers/goalPlanMerge';
import { evaluateGoalPlan, refineGoalPlan } from '../ai/GoalPlanRefiner';
import type { StrategyOverview } from '../ai/strategyOverview';
import type { CultivationRealm } from '../cultivation';
import { INBOUND_PREFIXES, PROTOCOL_VERSION } from './protocol';
import { LicenseStore } from '../license/licenseStore';
import { fetchMarketText } from './marketSources';
import { MATERIAL_DIR } from './legacyPaperMigration';
import { createManifestCache } from './manifestCache';
import type { HostContext, RouteHandler } from './handlers/hostContext';
import { layoutRoutes } from './handlers/layoutHandlers';
import { backupLicenseRoutes } from './handlers/backupLicenseHandlers';
import { settingsRoutes } from './handlers/settingsHandlers';
import { viewFileRoutes } from './handlers/viewFileHandlers';
import { providerRoutes } from './handlers/providerHandlers';
import { audioThemeRoutes } from './handlers/audioThemeHandlers';
import { themeRoutes } from './handlers/themeHandlers';
import { fileRoutes } from './handlers/fileHandlers';
import { marketRoutes } from './handlers/marketHandlers';
import { moduleRoutes } from './handlers/moduleHandlers';

// ===== 宿主合成静默（画布拖动/平移期）=====
// 真实 Obsidian 侧栏实测：主窗口任一 backdrop-filter（包括 Style Settings 里 blur(0px) saturate(1)
// 这种几乎不可见的规则）或持续 CSS 动画，都会在画布每帧变化时触发合成器整窗回读，
// 拖动帧 24~46ms / 尖峰 217~634ms → 节点滞后光标；交互期关闭后回到 16.67ms 零掉帧。
// 只冻结装饰性合成（毛玻璃 / animation / transition），不动 filter 与 will-change 以免破坏视觉与合成层。
const HOST_QUIET_CLASS = 'bamboo-canvas-interacting';
const HOST_QUIET_STYLE_ID = 'bamboo-interacting-style';

function setHostCompositorQuiet(on: boolean): void {
  if (typeof document === 'undefined' || !document.body) return;
  if (on && !document.getElementById(HOST_QUIET_STYLE_ID)) {
    const style = document.head.createEl('style', { attr: { id: HOST_QUIET_STYLE_ID } });
    // 双类提升特异性压过主题规则，零 !important（遵守全仓 !important 审计基线）
    style.textContent =
      `body.${HOST_QUIET_CLASS}.${HOST_QUIET_CLASS}, ` +
      `body.${HOST_QUIET_CLASS}.${HOST_QUIET_CLASS} * {` +
      'backdrop-filter: none; -webkit-backdrop-filter: none; animation: none; transition: none; }';
    document.head.appendChild(style);
  }
  document.body.classList.toggle(HOST_QUIET_CLASS, !!on);
}

// 目标规划卡 AI 细化输入上限（与 webapp 表单 maxlength 一致；宿主再拦一层，防止绕过前端）。
const GOAL_PLAN_TITLE_MAX = 120;
const GOAL_PLAN_HINT_MAX = 2000;
const GOAL_PLAN_CATEGORY_MAX = 40;

/**
 * 下发给 webapp iframe 的设置快照中必须剔除的字段。
 *
 * data.json 里以明文保存激活码原文、AI Key、SMTP 账号/授权码，而 app:ready 与
 * app:getSettings 原本都把整份 settings 直接交给 iframe（postMessage 结构化克隆）。
 * webapp 侧对这些字段零引用（激活态走 licenseActive + getSavedLicenseKey 专用通道），
 * 故在出口统一剔除。用「剔除」而非「白名单」：设置字段会持续增加，
 * 白名单漏项会让新设置静默失效。
 */
const WEBAPP_SECRET_SETTING_KEYS = [
  'licenseKey',
  'aiApiKey',
  'smtpUser',
  'smtpPass',
] as const;

/**
 * 消息路由表：app:* 类型 → 各领域 handler（实现见 ./handlers/）。
 *
 * 背景：handleMessage 曾是一条约 950 行、31 个 if 分支的巨型方法，是本项目最热、
 * 最大的文件（2100+ 行）的主要成因。现按领域把分支逐步搬到 handlers/ 下，
 * 搬完后 handleMessage 只剩「查表 + 存储兜底」，各领域改动不再互相挤在一起。
 *
 * 迁移状态：布局类、备份码/激活码类已入表；其余分支仍在下方 if 链中，按阶段继续迁移。
 */
const ROUTES: Record<string, RouteHandler<HostContext>> = {
    ...layoutRoutes,
    ...backupLicenseRoutes,
    ...settingsRoutes,
    ...viewFileRoutes,
    ...providerRoutes,
    ...audioThemeRoutes,
    ...themeRoutes,
    ...fileRoutes,
    ...marketRoutes,
    ...moduleRoutes,
    'app:fetchWeather': (ctx, id, p) => ctx.fetchWeather(id, p),
};

/**
 * 宿主插件版本（manifest.json 的 version）。
 *
 * 单点注入：插件 onload 调用 setHostAppVersion(this.manifest.version)；随 app:ready
 * 下发给 webapp，用于**素材 minAppVersion 门控** —— 素材可声明所需的「最低宿主版本」，
 * 宿主版本不足时明确拒绝装载，而不是把依赖新版 API 的素材跑起来「渲染到一半崩坏」。
 *
 * 未注入时为空串 → webapp 侧按「无从比较」放行（旧宿主 / 测试环境绝不误杀）。
 */
let hostAppVersion = '';
export function setHostAppVersion(version: string): void {
  hostAppVersion = version || '';
}

/** Obsidian 插件运行时注入的主窗口 document（非插件沙箱内的 document） */
declare const activeDocument: Document;

/** 扫描音频时默认跳过的目录名 */
const SKIP_DIRS = ['.trash', '.git', 'node_modules'];

/** 读取音频文件入内存前的体积上限（base64 再膨胀 ~33%，避免大文件 OOM） */
const MAX_AUDIO_FILE_BYTES = 50 * 1024 * 1024; // 50MB

/** 头部天气代理请求超时（毫秒）：短于前端 bridge 的 5s 等待，失败能及时降级到境外源/节气 */
const WEATHER_REQUEST_TIMEOUT_MS = 4000;

/** 画中卷卡片图片：允许的扩展名 → MIME（读写共用同一白名单） */
const IMAGE_MIME_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

/** 卡片图片体积上限：超过就不投影（保持 md 原文，不丢内容） */
const IMAGE_MAX_BYTES = 12 * 1024 * 1024; // 12MB

/**
 * 校验音源代理 URL：仅允许 http/https 协议，限制长度，
 * 防止 `app:proxyAudioUrl` 成为运行在用户机器上的开放 fetch 代理。
 */
export function isValidAudioUrl(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  if (url.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // 可安全返回空：URL 语法非法属于「输入本来就不合法」，不是读取失败，没有数据会丢
    return false;
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:';
}

// ArrayBuffer → base64 见 ../utils/base64（跨平台，不依赖 Node Buffer）

/**
 * AppAPI — 统一通信接口
 *
 * 替代旧的 BridgeService + StorageBridge + ThemeBridge 三层架构，
 * 将 postMessage 路由、存储操作、主题同步合并为单一 API。
 */
const MARKET_MANIFEST_URL = 'https://raw.githubusercontent.com/miaoziguan/bamboo-theme-market/main/manifest.json';
/**
 * 竹林模块市场清单（与主题市场平级的独立仓库）。
 *
 * 模块是「用户按需下载」的可选能力（首个模块 = 本地博客阅读器），不入主 bundle，
 * 故清单与代码都必须联网获取；webview 侧禁止 fetch（沙箱），下载一律由宿主 requestUrl 代劳。
 */
const MODULE_MARKET_MANIFEST_URL = 'https://raw.githubusercontent.com/miaoziguan/bamboo-module-market/main/manifest.json';
// 便签素材市场（画中卷·打字机「便签模式」的贴纸/皮肤/字体/模板）
const MATERIAL_MANIFEST_URL = 'https://raw.githubusercontent.com/miaoziguan/bamboo-material-market/main/manifest.json';
/**
 * 关闭视图 / 插件重载时，留给 webapp 回传「未落盘改动」的宽限时间（ms）。
 * 期间本实例仍监听消息（来源校验保证只收自己 iframe 的），以便把 webapp 回传的
 * storage:write* 真正写入 Vault —— 写入在宿主侧完成，不受 iframe 随后销毁影响。
 */
const DETACH_FLUSH_GRACE_MS = 400;

/** detach 等待 webapp 回执的上限。正常路径几十毫秒（一次保存 IPC + 一次写盘）；
 *  超时只是兜底 —— 绝不能让「关视图」被一个无回应的 webapp 卡住。 */
const DETACH_FLUSH_MAX_MS = 1500;

/**
 * 模块元数据。
 *
 * 模块文件顶部约定带一行标记注释：
 *   /* __bamboo_module_ {"id":"blog","name":"本地博客","version":"1.0.0","fab":{...}} *\/
 * 宿主扫描时只做纯文本解析（不 new Function 执行），因此主应用拿到按钮配置
 * 无需承担「执行全部模块代码」的代价——真正执行只发生在用户打开该模块视图时。
 */
export interface ModuleMeta {
  id: string;
  name: string;
  version: string;
  /** 模块声明的悬浮菜单按钮（图标用 lucide 名，与主题/FAB 现有图标体系一致） */
  fab?: { icon?: string; label?: string };
  /** 默认停靠位，未声明按 left（左侧栏） */
  location?: 'left' | 'center' | 'right';
}

export class AppAPI {
  private storage: VaultStorage;
  private themeBridge: ThemeBridge;
  private settings: BambooReviewSettings;
  private saveSettings: () => Promise<void>;
  private iframe: HTMLIFrameElement | null = null;
  private messageHandler: ((event: MessageEvent) => void) | null = null;
  /** 本实例实际挂载 message 监听的 window 集合，供 bindIframe 补挂与 _finishDetach 对称摘除 */
  private messageTargets = new Set<Window>();
  /**
   * 市场清单内存缓存（TTL 5 分钟）：主题 / 模块 / 素材三个市场共用。
   * 消除「每次打开面板 / 每次安装卸载」都全量重拉 manifest 的浪费；webview 传 payload.refresh 可绕过。
   */
  private manifestCache = createManifestCache(5 * 60 * 1000);

  /**
   * 「战略复盘面板 → AI 改进」入口回调（由 DailyReviewView 注入，转发到插件 requestAiImprove）。
   * webapp 健康分详情点「用 AI 改进」时触发，参数为目标标识 + 本地 hints。
   */
  onAiImproveGoal?: (payload: { goalId: string; title?: string; hints?: string }) => void;

  /**
   * 「目标归档」入口回调（由 DailyReviewView 注入，转发到插件 openArchive）。
   * webapp 目标地图中点击「查看归档」时触发，打开归档独立页。
   */
  onOpenArchive?: () => void;

  /**
   * 「画中卷」入口回调（由 DailyReviewView 注入，转发到插件 openScroll）。
   * webapp FAB 点「画中卷」时触发，打开画中卷独立中央视图（不影响日报）。
   * feature 为功能选择器暂存选型（如 'typewriter'），经 blob URL hash 注入画中卷。
   */
  onOpenScroll?: (feature?: string) => void;

  /**
   * 「画中卷」入口回调（由 DailyReviewView 注入，转发到插件 openScrollLeftSidebar）。
   * 点击画中卷默认以左侧边栏（类似大纲面板）形态打开。
   * feature 为功能选择器暂存选型（如 'typewriter'），经 blob URL hash 注入画中卷。
   */
  onOpenScrollLeftSidebar?: (feature?: string) => void;

  /**
   * 「画中卷」位置切换回调（由 DailyReviewView 注入，转发到插件 openScrollAt）。
   * webapp 画布内 3-dot 控件点击时触发，把画中卷移到指定栏。
   */
  onMoveScroll?: (location?: string) => void;

  /**
   * 「打印今日完成」回调（由 DailyReviewView 注入，转发到插件 printDailyCompletedToScroll）。
   * webapp 复盘面板点打印时触发，把今日完成汇总文本交宿主送到画中卷便签档。
   */
  onPrintDailyCompleted?: (text: string, receipt?: unknown) => void;

  /** 目标规划卡写入 goals.json 成功后通知 app 主视图刷新（由宿主视图注入） */
  onGoalsChanged?: () => void;

  /**
   * 「竹林模块」入口回调（由 DailyReviewView 注入，转发到插件 openModuleLeftSidebar）。
   * webapp 悬浮菜单点模块按钮时触发，把该模块视图以左侧边栏形态打开。
   *
   * 模块代码不在主 bundle 内（按需下载），故这里只传模块 id，由宿主视图
   * 经 module:load 取回代码后执行——主应用不需要为拿按钮而执行任何模块代码。
   */
  onOpenModule?: (moduleId: string, location?: string) => void;

  /** 「博客模块」入口回调：在宿主自建的竹杖芒鞋式阅读视图打开文章（中央视图） */
  onOpenReader?: (path: string) => void;

  /**
   * 「画中卷」上下文索取回调（由 ScrollView 注入）。
   *
   * 画中卷的功能选型/停靠位/全屏态原本只在 iframe `load` 事件里注入一次，而 webapp 侧
   * 是一次性 promise（2s 超时后回落香道）。若 webapp 因故晚于 `load` 才注册监听
   * （典型场景：scroll.html 体积超过 bundle 阈值被 gzip 包装，模块脚本在 `load` 之后
   * 才解压执行），这次注入就被彻底漏掉 —— 表现为「打字机变香道」且 2s 白屏。
   * 故 webapp 握手（`app:ready`）时由宿主补发一次上下文，把一次性注入升级为「可重放」。
   */
  onScrollContextRequest?: () => { feature?: string; location?: string; zen?: boolean } | null;

  /**
   * 「模块视图」上下文索取回调（由 ModuleView 注入）。
   *
   * 模块视图是通用宿主：同一个 VIEW_TYPE_MODULE 可承载任意模块，具体承载哪个由
   * leaf 视图状态里的 moduleId 决定。该 id 原本只在 iframe `load` 时注入一次，
   * 与画中卷同源问题——module.html 若被 gzip 包装、脚本在 load 之后才解压执行，
   * 这次注入就会被漏掉，表现为模块视图空白。故 webapp 握手（app:ready）时由宿主
   * 补发一次，把一次性注入升级为「可重放」。
   */
  onModuleContextRequest?: () => { moduleId?: string } | null;

  /**
   * 健康分权威快照数据源（由 DailyReviewView 注入，转发到插件的 getStrategyOverview()）。
   * webapp 通过 app:getHealthOverview 向插件请求单一数据源的健康分套件，
   * 避免插件与前端各算一遍导致的分数漂移。
   */
  private strategyOverviewProvider?: () => Promise<StrategyOverview | null>;

  /** 注入健康分数据源（单一数据源） */
  setStrategyOverviewProvider(fn: () => Promise<StrategyOverview | null>): void {
    this.strategyOverviewProvider = fn;
  }

  /** 当前修行境界数据源（由 DailyReviewView 注入，转发到插件 getCultivationRealm()） */
  private cultivationRealmProvider?: () => Promise<CultivationRealm | null>;
  /** 当前竹币余额数据源（转发到插件 getBambooCoinBalance()） */
  private bambooCoinBalanceProvider?: () => Promise<number | null>;
  /** 当前可用竹币余额数据源（转发到插件 getBambooCoinAvailableBalance()） */
  private bambooCoinAvailableBalanceProvider?: () => Promise<number | null>;

  setCultivationRealmProvider(fn: () => Promise<CultivationRealm | null>): void {
    this.cultivationRealmProvider = fn;
  }
  setBambooCoinBalanceProvider(fn: () => Promise<number | null>): void {
    this.bambooCoinBalanceProvider = fn;
  }
  setBambooCoinAvailableBalanceProvider(fn: () => Promise<number | null>): void {
    this.bambooCoinAvailableBalanceProvider = fn;
  }

  /**
   * webapp 设置快照（脱敏）：app:ready 与 app:getSettings 共用同一出口。
   * 浅拷贝后剔除凭证字段——既避免明文凭证跨 iframe 边界，也避免 webapp 的短期缓存
   * 回写（bridge.js: `_settingsCache[key] = v`）污染宿主内存里的 settings 对象。
   */
  private getWebappSettingsSnapshot(): Record<string, unknown> {
    const safe: Record<string, unknown> = {
      ...(this.settings as unknown as Record<string, unknown>),
    };
    for (const key of WEBAPP_SECRET_SETTING_KEYS) delete safe[key];
    return safe;
  }

  /** 外部主题清单（仅名字 + 可选 meta），经 app:ready 下发，不含代码；代码按需经 theme:load 取回 */
  private customThemeManifests: Array<{ name: string; meta?: Record<string, unknown> }> = [];
  /** 外部主题代码缓存（name → code），由 scanCustomThemes 预读，按需经 theme:load 回传，避免每次全量跨进程下发 */
  private customThemeCodeMap = new Map<string, string>();
  /** 模块代码缓存（模块 id → 代码），由 _rescanModules 填充，按需经 module:load 回传。
   *  与主题同构：清单先行、代码懒加载，避免所有模块代码一次性跨进程灌入。 */
  private moduleCodeMap = new Map<string, string>();
  /** 模块元数据缓存（模块 id → meta）。从模块文件的标记行解析，**不执行模块代码**，
   *  供主应用在不加载模块的情况下把模块声明的悬浮菜单按钮注入菜单。 */
  private moduleMetaMap = new Map<string, ModuleMeta>();
  /** 模块 id → 读入时的文件 mtime。开发期频繁改模块文件，若只按「缓存非空」判断，
   *  改完磁盘不重启插件就永远读到旧代码（曾导致新增控件不显示）。 */
  private moduleMtimeMap = new Map<string, number>();
  private vaultAdapter: DataAdapter;
  private noisePath: string;
  private configDir: string;
  /** 激活状态持有（门控单一数据源） */
  private licenseStore: LicenseStore;
  /** 激活成功后回调（由 DailyReviewView 注入），用于通知宿主层刷新 UI */
  onLicenseActivated?: () => void;
  /** 当前视图是否位于主工作区（中央）回调（由 DailyReviewView 注入） */
  isMainLeaf?: () => boolean;
  /** 当前视图是否是由系统从侧边栏移到中央的（由 DailyReviewView 注入）。webapp 用它判断
   *  「退出多列时本视图一定会被重建」→ 可跳过 unreflow / 宽度复位等"打在即将销毁视图上"的工作（性能）。 */
  cameFromSidebar?: () => boolean;
  /** 把当前视图移动到主工作区回调（可返回 Promise：宿主等「新面板就绪 → 显示激活 → 销毁旧面板」
   *  全部完成后再回复，webapp 据此在正确的时机折叠右侧栏，避免闪烁） */
  moveToCenter?: (mode?: string) => void | Promise<void>;
  /** 把当前视图移回右侧栏回调（由 DailyReviewView 注入；仅当视图由系统从侧栏移来才执行） */
  moveToSidebar?: () => void;
  /** 折叠 Obsidian 右侧栏回调（由 DailyReviewView 注入；进入横向/看板多列模式时调用）
   *  @returns 折叠前右侧栏是否已折叠（供 webapp 判断恢复纵向时是否需对称展开） */
  collapseRightSidebar?: () => boolean;
  /** 展开 Obsidian 右侧栏回调（由 DailyReviewView 注入；恢复纵向且此前由我们折叠时调用） */
  expandRightSidebar?: () => void;
  /**
   * 画中卷·打字机「一键全屏」：同时折叠/恢复 Obsidian 左右侧栏（由 ScrollView 注入）。
   * 进入时记录两侧原始折叠态，退出时按记录恢复——不一律展开，避免把用户刻意收起的侧栏弹回来。
   * @returns 切换后是否处于全屏态（true=已全屏，false=已恢复）
   */
  toggleZen?: () => boolean;
  /** 待恢复的布局模式回调（由 DailyReviewView 注入，重建视图后 app:ready 带回 webapp） */
  getPendingLayoutMode?: () => string | null;
  /** 视图已 detach 后置 true，扫描等异步任务据此提前终止（#L14） */
  private disposed = false;
  /** detach 等待 webapp 落盘回执的收尾钩子；收到 `app:beforeDetachDone` 或超时时调用 */
  private _detachResolve: (() => void) | null = null;
  /** Obsidian App 引用（打开文件等宿主操作需要） */
  private app: App;
  /** 宿主能力门面：handlers/ 下各领域处理器经它访问宿主（见 ./handlers/hostContext.ts）。
   *  在构造函数末尾构建 —— 视图层注入的回调用 getter 延迟读取，故构造后才注入也拿得到。 */
  private ctx!: HostContext;

  constructor(
    app: App,
    settings: BambooReviewSettings,
    saveSettings: () => Promise<void>,
    noisePath: string,
    configDir: string,
    licenseStore: LicenseStore,
    onMoveScroll?: (location?: string) => void
  ) {
    this.settings = settings;
    this.saveSettings = saveSettings;
    this.app = app;
    this.onMoveScroll = onMoveScroll;
    // 数据根目录跟随设置（dataPath），默认 bamboo-review；三个模式的存储子目录（写作/便签/思维子弹）同源注入。
    // 保证 webapp 实际读取路径与 AI 写入路径一致。
    this.storage = new VaultStorage(
      app,
      settings.dataPath || 'bamboo-review',
      settings.writeStoreFolder || 'typewriter-writing',
      settings.notesStoreFolder || 'typewriter-notes',
      settings.mindmapStoreFolder || 'typewriter-mindmap'
    );
    this.themeBridge = new ThemeBridge();
    this.vaultAdapter = app.vault.adapter;
    this.noisePath = noisePath;
    this.configDir = configDir;
    this.licenseStore = licenseStore;

    // 宿主能力门面（只转发、不含业务）
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- 对象字面量的 getter 里 this 指向字面量自身，必须经 self 访问 AppAPI 实例（回调用 getter 延迟读取）
    const self = this;
    this.ctx = {
      respond: (id, p) => self.respond(id, p),
      respondError: (id, e) => self.respondError(id, e),
      isLicenseActive: () => self.licenseStore.isActive(),
      getSavedLicenseKey: () => self.licenseStore.getSavedKey(),
      activateLicense: async (code) => { await self.licenseStore.activate(code); },
      notifyLicenseActivated: () => { if (self.onLicenseActivated) self.onLicenseActivated(); },
      getSettingsSnapshot: () => self.getWebappSettingsSnapshot(),
      setSectionConfig: async (config) => {
        self.settings.sectionConfig = config;
        await self.saveSettings();
      },
      setNoiseItems: async (items) => {
        self.settings.noiseItems = items;
        await self.saveSettings();
      },
      openArchive: () => { if (self.onOpenArchive) self.onOpenArchive(); },
      openScroll: (feature) => { if (self.onOpenScroll) self.onOpenScroll(feature); },
      openScrollLeftSidebar: (feature) => {
        if (self.onOpenScrollLeftSidebar) self.onOpenScrollLeftSidebar(feature);
      },
      moveScroll: (location) => { if (self.onMoveScroll) self.onMoveScroll(location); },
      openModule: (moduleId, location) => { if (self.onOpenModule) self.onOpenModule(moduleId, location); },
      printDailyCompleted: (text, receipt) => { if (self.onPrintDailyCompleted) self.onPrintDailyCompleted(text, receipt); },
      syncGoalPlan: (plan) => self._syncGoalPlanFromCard(plan),
      refineGoalPlan: (input) => self._refineGoalPlanFromCard(input),
      improveGoal: (req) => { if (self.onAiImproveGoal) self.onAiImproveGoal(req); },
      readVaultFile: (id, p) => self.handleReadVaultFile(id, p),
      readLocalFile: (id, p) => self.handleReadLocalFile(id, p),
      proxyAudioUrl: (id, p) => self.handleProxyAudioUrl(id, p),
      fetchWeather: (id, p) => self.handleFetchWeather(id, p),
      scanVaultAudioFiles: () => self.scanVaultAudioFiles(),
      isObsidianDark: () => activeDocument.body.classList.contains('theme-dark'),
      switchObsidianTheme: (targetIsDark) => self._switchObsidianTheme(targetIsDark),
      syncThemeFollow: () => self.themeBridge.pushTheme(),
      getThemeCode: (name) => self.customThemeCodeMap.get(name),
      // 多视图并存时，其他视图的 AppAPI 缓存不会随「主题安装」广播更新（广播只到 webapp 清单）。
      // 缓存未命中就按当前 themePath（含历史候选目录）从磁盘回读，避免 THEME_NOT_FOUND。
      loadThemeCode: async (name) => {
        const safe = assertSafeAssetId(name, '主题名');
        const dirs = [...new Set([
          self.settings.themePath || '竹林动效主题',
          '竹林动效主题',
          '竹林复盘主题',
        ])];
        for (const dir of dirs) {
          try {
            const code = await self.vaultAdapter.read(normalizePath(`${dir}/${safe}.js`));
            if (!code.includes('__bamboo_theme_')) continue;
            self.customThemeCodeMap.set(name, code);
            if (!self.customThemeManifests.some((m) => m.name === name)) {
              self.customThemeManifests.push({ name });
            }
            return code;
          } catch {
            /* 该候选目录没有此主题，继续下一个 */
          }
        }
        return undefined;
      },
      applyReaderPalette: (hue, lightnessOffset, saturation) => {
        ThemeBridge.applyReaderPalette(hue, lightnessOffset, saturation);
      },
      shouldSyncPaletteToObsidian: () => !!self.settings.syncPaletteToObsidian,
      applyPaletteToObsidian: (hue, lightnessOffset, isDark, saturation) => {
        self.themeBridge.applyPalette(hue, lightnessOffset, isDark, saturation);
      },
      broadcastTheme: (isDark, palette) => {
        if (palette) ThemeBridge.broadcastTheme(isDark, palette);
        else ThemeBridge.broadcastTheme(isDark);
      },
      broadcastRaw: (type, payload) => self.themeBridge.broadcastRaw(type, payload),
      handleFileOp: (id, type, p) => self.handleFileOp(id, type, p),
      fetchMarketJson: (which, refresh) => self._fetchMarketJson(
        which === 'theme'
          ? MARKET_MANIFEST_URL
          : which === 'material'
            ? MATERIAL_MANIFEST_URL
            : MODULE_MARKET_MANIFEST_URL,
        refresh,
      ),
      fetchMarketText: (url) => self._fetchMarketText(url),
      wantRefresh: (p) => self._wantRefresh(p),
      getInstalledMap: (kind) =>
        (kind === 'theme' ? self.settings.marketInstalled : self.settings.materialInstalled) || {},
      setInstalled: async (kind, id, record) => {
        let changed = false;
        if (kind === 'theme') {
          if (record) {
            if (!self.settings.marketInstalled) self.settings.marketInstalled = {};
            self.settings.marketInstalled[id] = record;
            changed = true;
          } else if (self.settings.marketInstalled && id in self.settings.marketInstalled) {
            delete self.settings.marketInstalled[id];
            changed = true;
          }
        } else {
          if (record) {
            if (!self.settings.materialInstalled) self.settings.materialInstalled = {};
            self.settings.materialInstalled[id] = record;
            changed = true;
          } else if (self.settings.materialInstalled && id in self.settings.materialInstalled) {
            delete self.settings.materialInstalled[id];
            changed = true;
          }
        }
        if (changed) await self.saveSettings();
      },
      getCustomThemeNames: () => self.customThemeManifests.map((t) => t.name),
      moduleDir: () => self._moduleDir(),
      safeModulePath: (raw, label) => self.assertSafeModulePath(raw, label),
      rescanModules: () => self._rescanModules(),
      ensureModuleFresh: (id) => self._ensureModuleFresh(id),
      getModuleInstalled: () => self.settings.moduleInstalled || {},
      setModuleInstalled: async (id, record) => {
        if (!self.settings.moduleInstalled) self.settings.moduleInstalled = {};
        self.settings.moduleInstalled[id] = record;
        await self.saveSettings();
      },
      clearModuleRecords: async (id) => {
        let dirty = false;
        if (self.settings.moduleInstalled && id in self.settings.moduleInstalled) {
          delete self.settings.moduleInstalled[id];
          dirty = true;
        }
        // 模块数据一并清除：避免卸载后重装读到上个「人生」的残留配置
        if (self.settings.moduleData && id in self.settings.moduleData) {
          delete self.settings.moduleData[id];
          dirty = true;
        }
        if (dirty) await self.saveSettings();
      },
      getModuleIds: () => Array.from(self.moduleCodeMap.keys()),
      getModuleCode: (id) => self.moduleCodeMap.get(id),
      getModuleMeta: (id) => self.moduleMetaMap.get(id),
      getModuleData: (id) => (self.settings.moduleData?.[id] ?? null),
      setModuleData: async (id, data) => {
        if (!self.settings.moduleData) self.settings.moduleData = {};
        const prev = self.settings.moduleData[id] ?? {};
        const next = { ...(data && typeof data === 'object' ? data : {}) } as Record<string, unknown>;
        // 分享卡的页脚/日期设置归 blog 模块管理，但模块可能只保存了部分字段；
        // 这三项若被局部保存抹掉，导出时就会静默回默认，故单独保留。
        for (const key of ['shareCardFooter', 'shareCardDateEnabled', 'shareCardDateFormat']) {
          if (!(key in next) && key in prev) next[key] = prev[key];
        }
        self.settings.moduleData[id] = next;
        await self.saveSettings();
      },
      normalizeVaultPath: (p) => normalizePath(p),
      vaultFileExists: (p) => self.vaultAdapter.exists(p),
      listVaultDir: async (p) => {
        const listed = await self.vaultAdapter.list(p);
        return { files: listed.files || [], folders: listed.folders || [] };
      },
      statVaultFile: async (p) => {
        const tf = self.app.vault.getAbstractFileByPath(p) as TFile | null;
        if (!tf || !tf.stat) return null;
        return { mtime: tf.stat.mtime, ctime: tf.stat.ctime, size: tf.stat.size };
      },
      readVaultText: (p) => self.vaultAdapter.read(p),
      resolveModuleFile: (p) => {
        let tf = self.app.vault.getAbstractFileByPath(normalizePath(p)) as TFile | null;
        if (!tf) {
          // wikilink / 仅笔记名：按 basename 查找（模块内 markdown 的 [[笔记]] 跳转）
          const base = p.split('#')[0].split('/').pop() || p;
          const hit = self.app.metadataCache.getFirstLinkpathDest(base, '');
          if (hit) tf = hit;
        }
        return tf ? { path: tf.path } : null;
      },
      openVaultFileInTab: async (p) => {
        const tf = self.app.vault.getAbstractFileByPath(normalizePath(p)) as TFile | null;
        if (!tf) throw new Error('文件不存在：' + p);
        const leaf = self.app.workspace.getLeaf('tab');
        await leaf.openFile(tf);
      },
      resolveWikiLink: (base, sourcePath) => {
        const hit = self.app.metadataCache.getFirstLinkpathDest(base, sourcePath);
        return hit ? { path: hit.path } : null;
      },
      resolveResourceUrl: (rawPath) => {
        // 模块运行在 webview 里，拿不到 Obsidian 的 getResourcePath；必须由宿主换成 app:// 资源地址。
        const safe = self.assertSafeModulePath(rawPath, '模块资源路径');
        const tf = self.app.vault.getAbstractFileByPath(safe) as TFile | null;
        if (!tf) return null;
        return self.app.vault.getResourcePath(tf);
      },
      renderMarkdownToHtml: async (markdown, sourcePath) => {
        // 渲染结果只以 innerHTML 字符串回传 webview，因此不需要 foreign document：
        // activeDocument 就是 Obsidian 主窗口 document，其元素带 createEl/createDiv 增强。
        // 挂一个一次性容器，渲染完（无论成败）立即卸载组件并移除节点，不留残留。
        const el = activeDocument.body.createDiv();
        const comp = new Component();
        comp.load();
        try {
          await MarkdownRenderer.render(self.app, markdown, el, sourcePath, comp);
          return el.innerHTML;
        } finally {
          comp.unload();
          el.remove();
        }
      },
      // 官方 HTML → Markdown：webview 里拿不到 turndown，必须由宿主转。
      // 同步纯函数，不碰 vault、不建 DOM，适合「输入框整篇粘贴」这种一次性转换。
      htmlToMarkdown: (html) => htmlToMarkdown(html),
      openReader: (p) => { if (self.onOpenReader) self.onOpenReader(p); },
      backfillMaterialRecords: () => self._backfillMaterialRecords(),
      safeAssetId: (id, label) => assertSafeAssetId(id, label),
      getThemeDir: () => self.settings.themePath || '竹林动效主题',
      getMaterialDir: () => MATERIAL_DIR,
      removeVaultFileIfExists: async (path) => {
        if (!(await self._fileExists(path))) return false;
        await self.vaultAdapter.remove(path);
        return true;
      },
      /* 把文件从 vault 移除，给「毕业」留后悔窗口。
         用 FileManager.trashFile 而非 Vault.trash：前者尊重用户在「文件与链接」里
         选的删除方式（系统回收站 / Obsidian .trash / 永久删除），后者会强制指定去向。
         TFile 不存在（如已外部删除）返回 false；抛错则由调用方决定如何提示。 */
      trashVaultFile: async (path) => {
        const tf = self.app.vault.getAbstractFileByPath(normalizePath(path));
        if (!(tf instanceof TFile)) return false;
        await self.app.fileManager.trashFile(tf);
        return true;
      },
      readVaultTextIfExists: async (path) => {
        if (!(await self._fileExists(path))) return null;
        return await self.vaultAdapter.read(path);
      },
      rescanThemes: () => self._rescanThemes(),
      broadcastThemeManifests: () => self._broadcastThemeManifests(),
      get strategyOverview() { return self.strategyOverviewProvider; },
      get cultivationRealm() { return self.cultivationRealmProvider; },
      get bambooCoinBalance() { return self.bambooCoinBalanceProvider; },
      get bambooCoinAvailableBalance() { return self.bambooCoinAvailableBalanceProvider; },
      openVaultFileByPath: async (path) => {
        const file = self.app.vault.getAbstractFileByPath(path);
        if (!file || !(file instanceof TFile)) throw new Error('文件不存在：' + path);
        // false：在当前活跃 leaf 旁开新 leaf（不替换画中卷本身）
        const leaf = self.app.workspace.getLeaf(false);
        await leaf.openFile(file);
      },
      writeVaultText: async (path, content) => {
        const full = normalizePath(path);
        await self.storage.atomicWriteText(full, content);
        return full;
      },
      writeVaultBinary: async (path, base64) => {
        const full = normalizePath(path);
        const parent = full.substring(0, full.lastIndexOf('/'));
        if (parent) await self.mkdirP(parent);
        // 运行时解码（移动端无 Node Buffer）；handler 已校验 base64 字符集与大小
        await self.vaultAdapter.writeBinary(full, base64ToArrayBuffer(base64));
        return full;
      },
      /**
       * 把 base64 PNG 写入系统剪贴板。
       *
       * 分层降级（webapp 在 data: opaque origin 里 navigator.clipboard 不可用，
       * 且异步 postMessage 到宿主后 user activation 可能已失效）：
       *   1) Electron 主进程 clipboard.writeImage：不依赖 user activation，桌面端最稳；
       *   2) 浏览器 ClipboardItem + navigator.clipboard.write：移动端/受限环境兜底。
       * 全部不可用时抛错，由调用方给出可见提示，绝不静默失败。
       * @returns 实际生效的通道名（electron / clipboard-item）
       */
      copyImageToClipboard: async (base64) => {
        const bytes = base64ToArrayBuffer(base64);
        const win = typeof window !== 'undefined' ? window as unknown as Record<string, unknown> : undefined;
        // 1) Electron：Obsidian 桌面端可通过 require('electron') 取到 clipboard / nativeImage。
        //    桌面渲染进程里 window.require 即全局 require（同一对象），故只用 window：
        //    审查规则禁止 globalThis，弹窗（popout）场景下也必须取当前窗口的全局。
        type RequireFn = (id: string) => unknown;
        const req = win?.require as RequireFn | undefined;
        if (typeof req === 'function') {
          try {
            const electron = req('electron') as {
              clipboard?: { writeImage: (img: unknown) => void };
              nativeImage?: { createFromBuffer: (buf: Uint8Array) => unknown };
            };
            if (electron?.clipboard?.writeImage && electron?.nativeImage?.createFromBuffer) {
              // Electron 签名要求 Buffer；桌面端可用 Node Buffer，缺失时退回 Uint8Array
              type BufferLike = { from: (b: Uint8Array) => Uint8Array };
              const NodeBuffer = win?.Buffer as BufferLike | undefined;
              const buf = NodeBuffer ? NodeBuffer.from(new Uint8Array(bytes)) : new Uint8Array(bytes);
              const image = electron.nativeImage.createFromBuffer(buf) as {
                isEmpty?: () => boolean;
              };
              // 空图写进去等于静默失败，宁可降级也不写坏剪贴板
              if (image && typeof image.isEmpty === 'function' && image.isEmpty()) {
                throw new Error('图片解码为空');
              }
              electron.clipboard.writeImage(image);
              return 'electron';
            }
          } catch {
            // 桌面端 require 被限制 / 模块缺失 → 继续走浏览器通道
          }
        }
        // 2) 标准 ClipboardItem（需 ClipboardItem 构造器 + clipboard.write）
        const ClipboardItemCtor = win?.ClipboardItem as (new (items: Record<string, Blob>) => unknown) | undefined;
        const clip = (typeof navigator !== 'undefined' ? navigator.clipboard : undefined) as
          { write?: (items: unknown[]) => Promise<void> } | undefined;
        if (!ClipboardItemCtor || typeof clip?.write !== 'function') {
          throw new Error('当前环境不支持图片剪贴板');
        }
        const blob = new Blob([bytes], { type: 'image/png' });
        await clip.write([new ClipboardItemCtor({ 'image/png': blob })]);
        return 'clipboard-item';
      },
      // 视图层注入的回调：用 getter 延迟读取，避免构造时快照成 undefined
      get moveToCenter() { return self.moveToCenter; },
      get moveToSidebar() { return self.moveToSidebar; },
      get toggleZen() { return self.toggleZen; },
      get collapseRightSidebar() { return self.collapseRightSidebar; },
      get expandRightSidebar() { return self.expandRightSidebar; },
    };
  }

  /** 确保存储结构存在 */
  /** 原子写 Vault 文本（供视图侧静默迁移等复用与素材安装同一条安全写路径） */
  async writeVaultTextAtomic(path: string, content: string): Promise<void> {
    await this.storage.atomicWriteText(path, content);
  }

  async ensureStructure(): Promise<void> {
    await this.storage.ensureStructure();
  }

  /** 取出当前已激活的外部主题（含代码），随 app:ready 同步下发，避免重建后异步懒加载竞态 */
  private getActiveExternalTheme(): { name: string; code: string } | null {
    // 结构见 SectionRegistry.save()：sectionConfig.themes 以 sectionId 为键存选中主题
    const theme = (this.settings.sectionConfig as { themes?: Record<string, string> } | undefined)
      ?.themes?.themeEffect;
    if (!theme || theme === 'bamboo') return null;
    const code = this.customThemeCodeMap.get(theme);
    return code !== undefined ? { name: theme, code } : null;
  }

  /** 设置自定义主题列表：拆成清单（下发）与代码缓存（按需取）两份 */
  setCustomThemes(themes: Array<{ name: string; code: string }>): void {
    this.customThemeManifests = themes.map(t => ({ name: t.name }));
    this.customThemeCodeMap = new Map(themes.map(t => [t.name, t.code]));
  }

  /** 
   * 预注册 message 监听器。
   * 在 iframe 创建前调用，消除竞态窗口。
   * 使用 activeDocument.defaultView（主 Obsidian 窗口）而非插件沙箱 window。
   */
  startListening(): void {
    // 幂等重置：此时 iframe 尚未绑定，detach 走「无 iframe → 立即完成」快路径，
    // 没有可等的东西，故显式丢弃返回值（Obsidian 审核 tool 的 no-floating-promises）。
    void this.detach();
    // 幂等重置：先摘掉可能残留的旧 handler 与旧 targets，再挂新 handler，
    // 否则旧 detach 未完成时会因 messageTargets 非空而跳过新 handler 的挂载。
    const oldHandler = this.messageHandler;
    for (const t of this.messageTargets) {
      if (oldHandler) t.removeEventListener('message', oldHandler);
    }
    this.messageTargets.clear();
    this.messageHandler = (event: MessageEvent) => {
      void this.onMessage(event);
    };
    // bridge.js 的 postMessage 目标是 window.parent（宿主窗口）。
    // Obsidian 多窗口/右侧栏 dock 下 window.parent 可能与 activeDocument.defaultView
    // 不是同一对象，故同时在两者上监听，确保 app:ready 等消息一定被收到。
    // 手机 Native interface 下侧边栏可能跑在独立 web view，此时 iframe 的 parent
    // 是侧边栏 window（与主窗口不同），在 startListening 阶段尚拿不到，由 bindIframe 补挂。
    this._listenMessages([activeDocument.defaultView, window]);
    this.disposed = false; // 重新 attach 后恢复可扫描状态（detach 已置 true）
  }

  /** 向给定 window 挂载 message 监听并记账（去重，供 _finishDetach 对称摘除） */
  private _listenMessages(targets: Array<Window | null | undefined>): void {
    if (!this.messageHandler) return;
    for (const t of targets) {
      if (t && !this.messageTargets.has(t)) {
        t.addEventListener('message', this.messageHandler);
        this.messageTargets.add(t);
      }
    }
  }

  /** 
   * 绑定 iframe 引用并初始化主题桥接。
   * 在 iframe 元素创建后调用，供 respond() 获取 contentWindow。
   */
  bindIframe(iframe: HTMLIFrameElement): void {
    this.iframe = iframe;
    // 手机 Native interface 下侧边栏独立 web view 的 window 与主窗口不同，
    // bridge.js 以 iframe.contentWindow.parent 为目标并校验 event.source，
    // 不补挂这里就收不到 app:ready 与 detach 的落盘回执（最坏丢最后一次编辑）。
    this._listenMessages([iframe.contentWindow?.parent]);
    this.themeBridge.attachIframe(iframe);
    // iframe 一旦绑定即主动推一次当前主题，确保画中卷/归档等独立视图首屏即跟随。
    // 带上 currentPalette（主视图已同步的手动调色），使独立视图首屏即跟随色相/明度，
    // 而非停在默认竹青绿（此前仅推 isDark，用户在显示设置调的色相/明度首屏不生效）。
    this.themeBridge.pushTheme(undefined, this.themeBridge.currentPalette ?? undefined);
  }

  /** 解绑并停止监听。
   *
   *  【为什么返回 Promise】历史上这里是「发一条 postMessage 就撒手」，而调用方
   *  （`DailyReviewView.onClose`）紧接着就 `iframe.remove()` —— 消息还躺在队列里，
   *  iframe 已经被销毁，落盘代码一次都没跑过。表现为「关闭视图丢最后一次编辑」，
   *  极端情况下更糟：写入停在 `vault.process` 的「已截断、未写完」之间，文件留在
   *  0 字节（真实事故 `typewriter-writing/doc-mwg8w48jw1yu.json` 整个文档归零）。
   *
   *  现在改为「请求 → webapp 落盘完成 → 回执 → 才算 detach 完」，调用方 await 它
   *  再销毁 iframe。webapp 未挂载 / 无回执时由 DETACH_FLUSH_MAX_MS 兜底，不会卡死。
   */
  detach(): Promise<void> {
    this.disposed = true;
    const iframe = this.iframe;
    const cw = iframe?.contentWindow;
    // 捕获本次 detach 对应的 handler：startListening 会在 detach 未完成时同步重建监听，
    // 收尾只能摘本次的旧 handler，绝不能误摘新 handler。
    const handlerAtDetach = this.messageHandler;

    // iframe 不存在（从未挂载 / 已被销毁）：无事可等，直接清理
    if (!iframe || !cw) {
      this._finishDetach(handlerAtDetach);
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        this._detachResolve = null;
        this._finishDetach(handlerAtDetach);
        resolve();
      };

      this._detachResolve = finish;
      // timer 只能在 finish 之后声明（finish 要清它），二者互为引用；
      // finish 仅由定时器或异步回执触发，此刻 timer 必已初始化，不存在 TDZ。
      const timer = window.setTimeout(finish, DETACH_FLUSH_MAX_MS);
      // 超时是兜底而非正常路径：正常情况回执在几十毫秒内到达（一次保存 IPC + 一次写盘）。
      this._requestFlushBeforeDetach();
    });
  }

  /** detach 的收尾动作（等回执超时后同样走这里）：摘监听、清 iframe 引用 */
  private _finishDetach(handler: ((event: MessageEvent) => void) | null = this.messageHandler): void {
    const sameHandler = this.messageHandler === handler;
    // 立即快照并清空：只有 handler 未被重建时才动 messageTargets
    const targets = sameHandler ? Array.from(this.messageTargets) : [];
    if (sameHandler) {
      this.messageHandler = null;
      this.messageTargets.clear();
    }
    const iframe = this.iframe;
    this._setHostInteracting(false);   // 拖拽中被 detach 时兜底恢复宿主毛玻璃
    this.themeBridge.detachIframe();

    window.setTimeout(() => {
      try {
        for (const t of targets) {
          if (handler) t.removeEventListener('message', handler);
        }
      } catch { /* 文档已销毁（插件卸载 / 窗口关闭）则忽略 */ }
      // 只有仍是同一个 iframe 才清空：期间视图可能被重新打开并绑定了新 iframe
      if (this.iframe === iframe) this.iframe = null;
    }, DETACH_FLUSH_GRACE_MS);
  }

  /** 请求 webapp 立即把防抖窗口内未落盘的改动写出，落盘完成后回 `app:beforeDetachDone` */
  private _requestFlushBeforeDetach(): void {
    try {
      const cw = this.iframe?.contentWindow;
      if (!cw) return;
      cw.postMessage({ type: 'app:beforeDetach', id: `detach_${Date.now()}`, payload: {} }, '*');
    } catch { /* iframe 已不可达则跳过 */ }
  }

  /** Obsidian 明暗变化时触发（由各视图的 css-change 事件调用） */
  onThemeChanged(): void {
    this.themeBridge.pushTheme();
    // 明暗变化时用宿主真实明暗重算调色变量，避免旧模式的值残留覆盖新主题；
    // 统一静态入口 + microtask 去重，4 个视图同时触发只写一次
    if (this.settings.syncPaletteToObsidian) {
      ThemeBridge.reapplyAllOnThemeChange();
    }
  }

  /** 向本视图的 webapp 推送一条单向消息（无 id、不期待响应）。用于「已揭示」等宿主主动通知。 */
  pushRaw(type: string, payload?: unknown): void {
    if (!this.iframe?.contentWindow) return;
    this.iframe.contentWindow.postMessage({ type, payload: payload ?? {} }, '*');
  }

  /** 向 iframe 发送成功响应 */
  private respond(id: string, payload: unknown): void {
    if (!this.iframe?.contentWindow) return;
    // 必须带 type 字段：bridge.js 的 parseAppMessage 要求 typeof data.type === 'string'
    this.iframe.contentWindow.postMessage({ type: 'storage:response', id, payload }, '*');
  }

  /** 向 iframe 发送错误响应 */
  private respondError(id: string, error: string): void {
    if (!this.iframe?.contentWindow) return;
    this.iframe.contentWindow.postMessage({ type: 'storage:response', id, error }, '*');
  }

  /** 向 iframe 推送画中卷上下文（feature / location / zen）。
   *  由 app:ready 握手触发；ScrollView 未注入索取回调时（日报/归档视图）静默跳过。 */
  private _pushScrollContext(): void {
    if (!this.onScrollContextRequest) return;
    const cw = this.iframe?.contentWindow;
    if (!cw) return;
    const ctx = this.onScrollContextRequest();
    if (!ctx) return;
    cw.postMessage({ type: 'scroll:feature', feature: ctx.feature ?? 'incense' }, '*');
    cw.postMessage({ type: 'scroll:location', location: ctx.location ?? 'center' }, '*');
    cw.postMessage({ type: 'scroll:zen', zen: !!ctx.zen }, '*');
  }

  /** 向 iframe 推送模块视图上下文（moduleId）。
   *  由 app:ready 握手触发；ModuleView 未注入索取回调时（日报/归档/画中卷视图）静默跳过。 */
  private _pushModuleContext(): void {
    if (!this.onModuleContextRequest) return;
    const cw = this.iframe?.contentWindow;
    if (!cw) return;
    const ctx = this.onModuleContextRequest();
    if (!ctx || !ctx.moduleId) return;
    cw.postMessage({ type: 'module:context', moduleId: ctx.moduleId }, '*');
  }

  /** 逐级创建目录：adapter.mkdir 只建最后一层，祖先不存在时会失败（嵌套目录场景，如 画中卷/子弹笔记）。 */
  private async mkdirP(dir: string): Promise<void> {
    const n = normalizePath(dir);
    if (!n) return;
    const parts = n.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const d = parts.slice(0, i).join('/');
      try { await this.vaultAdapter.mkdir(d); } catch { /* 已存在则忽略 */ }
    }
  }

  /**
   * 模块文件路径安全校验（module:readFile / writeFile / listFiles / resolveResource）。
   *
   * 模块是用户从市场安装的第三方 .js（市场清单来自远程仓库），一旦被投毒，即可借这些接口
   * 读写 Vault 内**任意**文件：.obsidian/（Obsidian 与全部插件的配置）、
   * bamboo-review/（本插件的全部用户数据）、其他插件的 main.js……
   * 画中卷的 file:* 协议早已做了「作用域 + 遍历 + 扩展名」三重防护，module:* 此前一道都没有。
   *
   * 这里统一拦两级：路径遍历（`..` 分段）+ 用户的配置目录（默认 `.obsidian`，可自定义 → 以 Vault#configDir 为准）。
   * 其余路径保持开放 —— 博客模块需要操作用户自己的笔记。
   */
  private assertSafeModulePath(raw: string, label = '模块文件路径'): string {
    const v = (raw || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!v) throw new Error(`${label}不能为空`);
    if (v.split(/[\\/]+/).some((seg) => seg === '..')) throw new Error('路径遍历禁止');
    const norm = normalizePath(v);
    // 配置目录红线：用户可能自定义配置目录（默认 .obsidian），必须以 Vault#configDir 为准，不可硬编码
    const configDir = this.app.vault.configDir;
    if (norm === configDir || norm.startsWith(configDir + '/')) {
      throw new Error('禁止访问 Obsidian 配置目录（' + configDir + '）');
    }
    return norm;
  }

  /** 消息路由 */
  private async onMessage(event: MessageEvent): Promise<void> {
    const msg = event.data as { type?: string; id?: string; payload?: unknown };
    // 【画布交互期宿主毛玻璃降级】非 RPC 轻量信令（无 id），不进协议注册表。
    // 来源限定本插件的 .bamboo-review-frame：多视图/侧栏下可能有多个 iframe，
    // 不能只认 this.iframe（可能仍绑定在另一个已打开的视图上）。
    if (msg && msg.type === 'bamboo:canvas-interacting') {
      const src = event.source as Window | null;
      if (src && typeof document !== 'undefined'
        && Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe.bamboo-review-frame')).some((f) => f.contentWindow === src)) {
        this._setHostInteracting(msg.payload === true);
      }
      return;
    }
    if (!msg || !msg.type || !msg.id) return;

    // 来源校验
    // 【安全】必须是「已绑定的本视图 iframe」：startListening() 早于 iframe 创建（中间还隔着
    // await buildBlobUrl），那段窗口里 this.iframe 为 null，若写成 `this.iframe && ...`，
    // 来源校验会被整体跳过 —— 主窗口内任意第三方插件/脚本 postMessage 一条
    // storage:clearAll / file:write 即可被无条件执行。iframe 尚不存在时其内的 webapp
    // 也必然还不存在，故这段窗口内到达的任何消息都不是合法来源，一律丢弃。
    if (!this.iframe || event.source !== this.iframe.contentWindow) return;

    // 消息类型白名单（阶段3 · 契约化：从 protocol.ts 集中定义）
    const type = msg.type;
    if (!INBOUND_PREFIXES.some((p) => type.startsWith(p))) return;

    /* 【卸载回执】webapp 收到 app:beforeDetach 后已把防抖窗口内的改动真正写出，
       这里放行 detach() 的 Promise —— 调用方据此才销毁 iframe。
       必须在 handleMessage 之前拦下：它不是 RPC（不需要 respond），
       走路由表会因「未知类型」被当成错误回包。 */
    if (type === 'app:beforeDetachDone') {
      if (this._detachResolve) this._detachResolve();
      return;
    }

    try {
      await this.handleMessage(msg.type, msg.id, msg.payload ?? {});
    } catch (e) {
      this.respondError(msg.id, e instanceof Error ? e.message : 'Unknown error');
    }
  }

  /** 画布交互期宿主合成静默（由 iframe 轻量信令触发） */
  private _setHostInteracting(on: boolean): void {
    setHostCompositorQuiet(on);
  }

  /** 消息分发处理 */
  /** 重扫主题文件夹，刷新「本地外部主题」清单与代码缓存（市场装/卸后调用） */
  /** 多源拉取市场文本（清单/素材/主题/模块共用，源顺序与回退逻辑见 src/host/marketSources.ts） */
  private async _fetchMarketText(rawUrl: string): Promise<string> {
    return fetchMarketText(rawUrl);
  }
  /**
   * 取市场清单 JSON，带 TTL 去重：同一会话内重复打开面板 / 装卸不再重复全量拉取。
   * force=true 绕过缓存（webview 刷新按钮 → payload.refresh）；拉取失败不写缓存。
   */
  private async _fetchMarketJson(rawUrl: string, force = false): Promise<Record<string, unknown>> {
    return this.manifestCache.get(rawUrl, async (u) => {
      const text = await this._fetchMarketText(u);
      return JSON.parse(text) as Record<string, unknown>;
    }, force);
  }

  /** 市场清单刷新开关：webview 传 payload.refresh=true 时绕过 TTL 缓存 */
  private _wantRefresh(payload: unknown): boolean {
    return !!(payload && typeof payload === 'object' && (payload as { refresh?: boolean }).refresh);
  }

  /**
   * 回填素材版本记录：磁盘存在素材 .js 但无版本记录（早于 materialInstalled 字段的遗留安装）→ 补空版本。
   * 与主题市场 _rescanThemes 的回填同理：使「已安装」判得出，且「可更新」统一走 rec.version !== ver，
   * 不再依赖 !rec 兜底（否则「刚卸载→记录被删」会被误判为可更新）。
   */
  private async _backfillMaterialRecords(): Promise<void> {
    try {
      const listed = await this.vaultAdapter.list(MATERIAL_DIR);
      const files = (listed.files || []).filter((f) => f.endsWith('.js'));
      if (!this.settings.materialInstalled) this.settings.materialInstalled = {};
      let dirty = false;
      for (const f of files) {
        const id = (f.split('/').pop() || f).replace(/\.js$/, '');
        if (!this.settings.materialInstalled[id]) {
          this.settings.materialInstalled[id] = { version: '', installedAt: 0 };
          dirty = true;
        }
      }
      if (dirty) await this.saveSettings();
    } catch {
      /* 素材目录不存在（从未装过素材）→ 无需回填 */
    }
  }

  /** 装/卸后把最新主题清单推给已打开的视图（清单原本只在 app:ready 握手时下发一次） */
  private _broadcastThemeManifests(): void {
    this.themeBridge.broadcastRaw('theme:manifests', { customThemes: this.customThemeManifests });
  }

  private async _rescanThemes(): Promise<void> {
    // 候选目录：优先用户配置的 themePath；并兼容实际目录「竹林动效主题」
    // （复盘主题 → 动效主题 改名后的正确目录）与历史默认「竹林复盘主题」。
    // 任一目录成功扫到主题即采用，避免 themePath 被旧默认值/错值残留时整体加载失败。
    const candidates: string[] = [];
    if (this.settings.themePath) candidates.push(this.settings.themePath);
    candidates.push('竹林动效主题', '竹林复盘主题');

    for (const dir of candidates) {
      try {
        const listed = await this.vaultAdapter.list(dir);
        const files = (listed.files || []).filter((f) => f.endsWith('.js'));
        const themes: { name: string; code: string }[] = [];
        let found = false;
        for (const f of files) {
          const name = f.split('/').pop() || f;
          try {
            const code = await this.vaultAdapter.read(f);
            if (!code.includes('__bamboo_theme_')) continue;
            themes.push({ name: name.replace(/\.js$/, ''), code });
            found = true;
          } catch {
            /* 跳过读取失败的文件 */
          }
        }
        if (found) {
          this.setCustomThemes(themes);
          // 回填：磁盘存在主题但无版本记录（老版本遗留，早于 marketInstalled 字段）→ 补空版本，
          // 使「已安装」仍判得出、且「可更新」统一走 rec.version !== ver（不再依赖 !rec 兜底），
          // 避免卸载删记录后被误判为「老版本可更新」。
          if (!this.settings.marketInstalled) this.settings.marketInstalled = {};
          let dirty = false;
          for (const t of themes) {
            if (!this.settings.marketInstalled[t.name]) {
              this.settings.marketInstalled[t.name] = { version: '', installedAt: 0 };
              dirty = true;
            }
          }
          if (dirty) { await this.saveSettings(); }
          return;
        }
      } catch {
        /* 该候选目录不存在，尝试下一个 */
      }
    }
  }

  /**
   * 模块默认存放目录：收拢到 bamboo-review 管理区（<configDir>/bamboo-review/modules），
   * 不再散落 vault 根目录的 `竹林模块/`，与插件数据同域、且不受插件更新覆盖。
   * 用户可在设置用 modulePath 覆盖（自定义路径时不做旧目录迁移）。
   */
  private _defaultModulePath(): string {
    return normalizePath(`${this.configDir}/bamboo-review/modules`);
  }

  /** 是否走默认路径（未设置，或仍是旧默认 '竹林模块' 哨兵） */
  private _usingDefaultModulePath(): boolean {
    const mp = this.settings.modulePath;
    return !mp || mp === '竹林模块';
  }

  /** 解析模块目录：用户自定义优先，否则取默认管理区路径 */
  private _moduleDir(): string {
    return normalizePath(this._usingDefaultModulePath() ? this._defaultModulePath() : this.settings.modulePath);
  }

  /**
   * 目标文件是否存在（迁移时避免覆盖已重装的新版本）。
   *
   * 别再用 read 探测存在性：read 抛错既可能是「不存在」也可能是「存在但读不出来」，
   * 二者都返回 false 会让三个调用点把「读不出来」当成「不存在」——
   *   · removeVaultFileIfExists：跳过删除（安全，但会留垃圾）
   *   · readVaultTextIfExists：返回 null → 调用方按「没有内容」处理 → 回写覆盖
   *   · 模块迁移：覆盖已重装的新版本文件（注释明写要避免的就是这件事）
   * 所以改为 exists，且 exists 本身失败时**抛错**而不是给一个假的 false。
   */
  private async _fileExists(p: string): Promise<boolean> {
    try {
      return await this.vaultAdapter.exists(p);
    } catch (e) {
      throw new Error(
        `无法判断文件是否存在：${p}（${e instanceof Error ? e.message : String(e)}）；` +
          '为避免把「判断不了」当成「不存在」而覆盖真实文件，此处直接失败。',
      );
    }
  }

  /**
   * 一次性迁移：把 vault 根目录旧的 `竹林模块/*.js` 移入默认管理区。
   * 仅在使用默认路径时执行；目标已存在的文件保留（不回退覆盖），旧目录迁移后清空。
   */
  private async _migrateLegacyModules(): Promise<void> {
    if (!this._usingDefaultModulePath()) return;
    const legacy = normalizePath('竹林模块');
    const target = this._defaultModulePath();
    if (legacy === target) return;
    try {
      const listed = await this.vaultAdapter.list(legacy);
      const files = (listed.files || []).filter((f) => f.endsWith('.js'));
      if (!files.length) return;
      const movable: string[] = [];
      for (const f of files) {
        try {
          const code = await this.vaultAdapter.read(f);
          if (code.includes('__bamboo_module_')) movable.push(f);
        } catch {
          /* 跳过读取失败 */
        }
      }
      if (!movable.length) return;
      const parent = target.split('/').slice(0, -1).join('/');
      if (parent) {
        try { await this.vaultAdapter.mkdir(parent); } catch { /* 已存在忽略 */ }
      }
      try { await this.vaultAdapter.mkdir(target); } catch { /* 已存在忽略 */ }
      for (const f of movable) {
        const name = f.split('/').pop() || f;
        const dest = `${target}/${name}`;
        if (!(await this._fileExists(dest))) {
          const code = await this.vaultAdapter.read(f);
          await this.vaultAdapter.write(dest, code);
        }
        await this.vaultAdapter.remove(f);
      }
      // 落定新路径，避免后续仍走旧哨兵判断
      this.settings.modulePath = target;
      await this.saveSettings();
      // 旧目录若已空则尝试移除（失败忽略：空目录残留无害）
      try { await this.vaultAdapter.remove(legacy); } catch { /* 忽略 */ }
    } catch {
      // 旧目录不存在等：无需迁移
    }
  }

  /** 重扫模块目录，刷新「已安装模块」代码缓存（市场装/卸后、module:list/load 前调用）。
   *  模块标记校验（__bamboo_module_）与主题（__bamboo_theme_）同构，误放进来的普通
   *  .js 会被静默忽略，不会被当作模块执行。目录不存在（尚未装任何模块）不算错误。 */
  private async _rescanModules(): Promise<void> {
    await this._migrateLegacyModules();
    const dir = this._moduleDir();
    try {
      const listed = await this.vaultAdapter.list(dir);
      const files = (listed.files || []).filter((f) => f.endsWith('.js'));
      const map = new Map<string, string>();
      const metaMap = new Map<string, ModuleMeta>();
      const mtimeMap = new Map<string, number>();
      for (const f of files) {
        const name = (f.split('/').pop() || f).replace(/\.js$/, '');
        try {
          const code = await this.vaultAdapter.read(f);
          if (!code.includes('__bamboo_module_')) continue;
          map.set(name, code);
          metaMap.set(name, this._parseModuleMeta(code, name));
          try {
            const st = await this.vaultAdapter.stat(f);
            if (st) mtimeMap.set(name, st.mtime);
          } catch { /* stat 失败不阻断加载 */ }
        } catch {
          /* 跳过读取失败的文件 */
        }
      }
      this.moduleCodeMap = map;
      this.moduleMetaMap = metaMap;
      this.moduleMtimeMap = mtimeMap;
    } catch {
      // 目录不存在：尚未安装任何模块，清空缓存即可
      this.moduleCodeMap = new Map();
      this.moduleMetaMap = new Map();
      this.moduleMtimeMap = new Map();
    }
  }

  /** 若某模块文件的 mtime 比缓存新，则重扫目录（开发期改完模块无需重启插件）。
   *  只在 module:load 时针对被请求的那一个模块 stat 一次，成本远低于全量重扫。 */
  private async _ensureModuleFresh(id: string): Promise<void> {
    try {
      const dir = this._moduleDir();
      const file = normalizePath(`${dir}/${id}.js`);
      const st = await this.vaultAdapter.stat(file);
      if (!st) return;                       // 文件不存在：交给上层报 MODULE_NOT_FOUND
      const cached = this.moduleMtimeMap.get(id);
      if (cached === undefined || st.mtime > cached) await this._rescanModules();
    } catch { /* 探测失败不影响正常加载 */ }
  }

  /** 从模块代码的标记行解析元数据（纯文本，不执行代码）。
   *  解析失败时退回「以文件名当 id 与显示名」的最小元数据，保证模块仍可用。 */
  private _parseModuleMeta(code: string, fallbackId: string): ModuleMeta {
    const fallback: ModuleMeta = { id: fallbackId, name: fallbackId, version: '' };
    const marker = '__bamboo_module_';
    const idx = code.indexOf(marker);
    if (idx < 0) return fallback;
    const after = code.slice(idx + marker.length);
    const open = after.indexOf('{');
    if (open < 0) return fallback;
    // 括号匹配（跳过字符串字面量里的括号）定位 meta 对象体的闭合 }。
    // 声明可能跨多行且含 mount 函数，故不能只取标记那一行做 JSON.parse。
    let depth = 0;
    let close = -1;
    let inStr: string | null = null;
    for (let i = open; i < after.length; i++) {
      const ch = after[i];
      if (inStr) {
        if (ch === '\\') { i++; continue; } // 跳转义字符
        if (ch === inStr) inStr = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) { close = i; break; } }
    }
    if (close < 0) return fallback;
    const body = after.slice(open, close + 1);

    // 优先按 JSON 解析：模块声明常写成纯 JSON（key 带引号，如 {"id":"blog",...}），
    // 整体 JSON.parse 最稳；正则方案对带引号 key 会整体失配（已用 node 复现确认）。
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(body) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed === 'object') {
      const fabRaw = (parsed.fab && typeof parsed.fab === 'object' ? parsed.fab : null) as {
        icon?: unknown;
        label?: unknown;
      } | null;
      const loc = parsed.location;
      return {
        id: typeof parsed.id === 'string' && parsed.id ? parsed.id : fallbackId,
        name: typeof parsed.name === 'string' && parsed.name ? parsed.name : fallbackId,
        version: typeof parsed.version === 'string' ? parsed.version : '',
        fab:
          fabRaw && (fabRaw.icon || fabRaw.label)
            ? {
                icon: typeof fabRaw.icon === 'string' ? fabRaw.icon : undefined,
                label: typeof fabRaw.label === 'string' ? fabRaw.label : undefined,
              }
            : undefined,
        location: loc === 'left' || loc === 'center' || loc === 'right' ? loc : undefined,
      };
    }

    // JSON 解析失败（对象字面量含函数等）→ 正则兜底，兼容无引号 key 的 JS 对象
    const strField = (key: string): string | undefined => {
      const m = body.match(new RegExp(`["']?${key}["']?\\s*:\\s*["']([^"']*?)["']`));
      return m ? m[1] : undefined;
    };
    const id = strField('id') || fallbackId;
    const name = strField('name') || fallbackId;
    const version = strField('version') || '';
    const locRaw = strField('location');
    const location = locRaw === 'left' || locRaw === 'center' || locRaw === 'right' ? locRaw : undefined;

    // fab 按钮块（约定只含 icon/label 两个字符串字段，无嵌套 {}）
    const fabMatch = body.match(/["']?fab["']?\s*:\s*\{[^}]*\}/);
    let fab: ModuleMeta['fab'] = undefined;
    if (fabMatch) {
      const fb = fabMatch[0];
      const icon = (fb.match(/icon\s*:\s*["']([^"']*?)["']/) || [])[1];
      const label = (fb.match(/label\s*:\s*["']([^"']*?)["']/) || [])[1];
      if (icon || label) fab = { icon, label };
    }
    return { id, name, version, fab, location };
  }

  private async handleMessage(type: string, id: string, payload: unknown): Promise<void> {
    // ---- 路由表优先：按领域拆分到 ./handlers/ 下 ----
    // 表内类型直接交给对应 handler；未命中的继续走下方 if 链，最终落到存储兜底。
    const route = ROUTES[type];
    if (route) {
      await route(this.ctx, id, (payload ?? {}) as Record<string, unknown>);
      return;
    }

    // （app:getSettings 已迁入 ./handlers/settingsHandlers.ts，由上方路由表分发）
    // ---- 生命周期 ----
    if (type === 'app:ready') {
      // 版本协商：webapp 是独立下发的资产（webapp.zip + .webapp-version 戳），与 main.js
      // 不是同一个构建产物，PROTOCOL_VERSION 是判断二者是否配套的唯一依据。
      // 此前这里只有这句说明、没有实际比较（routing.test 甚至断言「不匹配不告警」），
      // 于是「老 webapp + 新 main.js」组合零防护，用户侧只表现为某个功能点了没反应。
      // 只告警、不阻断：握手抛错会把用户锁进空白界面，比功能降级更糟。
      const remote = (payload as Record<string, unknown> | undefined)?.protocolVersion;
      if (typeof remote !== 'number' || remote !== PROTOCOL_VERSION) {
        console.warn(
          `[Bamboo] webapp 协议版本 ${typeof remote === 'number' ? `v${remote}` : '未上报'} ` +
            `与宿主 v${PROTOCOL_VERSION} 不一致：该组合未经验证，部分操作可能无响应。` +
            '升级后首次使用请重开面板或重载视图以重新握手。',
        );
      }
      this.themeBridge.pushTheme();
      this.respond(id, {
        ok: true,
        // 门控：webapp 启动即知激活状态，未激活时显示全屏激活遮罩
        licenseActive: this.licenseStore.isActive(),
        sectionConfig: this.settings.sectionConfig || null,
        // 【性能】设置快照随握手一次性下发（凭证字段已剔除，见 getWebappSettingsSnapshot）：
        // webapp 启动期有大量 getSetting（全仓 52 处调用点），每条都是一次 IPC +
        // 宿主「读整份 settings.json → 解析」。客户端拿这份快照做短期缓存，
        // 可把「视图重建」（切换布局 / 重开面板）的启动读盘次数降到 0。
        settings: this.getWebappSettingsSnapshot(),
        // 仅下发主题清单（名字 + meta），代码不在此全量下发；
        // webapp 在用户点选/恢复外部主题时经 theme:load 按需取回，避免 5 个主题代码一次性跨进程灌入。
        customThemes: this.customThemeManifests,
        // 随 app:ready 直接带上「当前已激活外部主题」的代码（仅此一个，非全量 5 个）：
        // 视图重建（横向布局 moveToCenter 重建 webview）后，init 走异步 theme:load 往返会因
        // 新 iframe 的通信层绑定 / 消息路由竞态而失败，导致外部主题掉回默认竹林。把激活主题代码
        // 同步随握手下发，init 跑前即已注册，彻底消除该竞态。其余主题仍走懒加载。
        activeTheme: this.getActiveExternalTheme(),
        customNoises: this.settings.noiseItems || [],
        syncPaletteToObsidian: this.settings.syncPaletteToObsidian || false,
        // 平台感知：移动端 webapp 据此做平台分支（隐藏拖拽提示、优化动画、抽屉适配等）。
        // 用可选链防御：测试环境 mock 的 obsidian 未导出 Platform 时安全降级为 false。
        isMobile: Platform?.isMobile ?? false,
        // 宿主插件版本：webapp 用于素材 minAppVersion 门控（低于素材要求即拒绝装载并提示）
        appVersion: hostAppVersion,
        // 视图是否在主工作区（中央）：侧边栏时 webapp 据此决定是否请求移动到中央
        isMainLeaf: this.isMainLeaf ? this.isMainLeaf() : true,
        // 是否由系统从侧栏移到中央：webapp 据此判断"退出多列时本视图必然重建 → 跳过死视图上的工作"。
        cameFromSidebar: this.cameFromSidebar ? this.cameFromSidebar() : false,
        // 重建视图（侧边栏移中央）后待恢复的布局模式，webapp 据此自动进入横向/看板
        pendingLayoutMode: this.getPendingLayoutMode ? this.getPendingLayoutMode() : null,
      });
      // 画中卷：握手时补发一次上下文（feature/location/zen），
      // 兜住「iframe load 时那次注入被 webapp 漏收」的窗口（详见 onScrollContextRequest 注释）。
      this._pushScrollContext();
      // 模块视图：同理补发 moduleId（详见 onModuleContextRequest 注释）。
      this._pushModuleContext();
      return;
    }

    // ---- 按需加载外部主题代码（清单先行，用户点选/恢复时才取回，避免全量跨进程下发 + 全量 new Function 执行）----
    // （theme:load / theme:syncPalette / module:toggleTheme / theme:appDarkMode 已迁入 ./handlers/themeHandlers.ts；file:* 已迁入 ./handlers/fileHandlers.ts）

    // ================= 竹林模块系统 =================
    // 设计前提：模块是「按需下载」的可选能力，代码不在主 bundle 内，落盘在 vault 的
    // 模块目录（默认 <configDir>/bamboo-review/modules，收拢到插件管理区，不再散落 vault 根目录）。
    // webview 侧禁 fetch，故下载一律由宿主 requestUrl 完成。
    // 模块标记 __bamboo_module_ 用于校验下载物确为模块，避免把任意 .js 当模块执行。
    // （module:* 全部 14 个分支已迁入 ./handlers/moduleHandlers.ts，由上方路由表分发）

    // ---- 视图移动到主工作区（侧边栏点横向/看板 → 自动切到中央）----
    // （布局类 5 个分支已迁入 ./handlers/layoutHandlers.ts，由上方路由表分发）

    // ---- 备份码导出：仅已激活设备可导出（本质是已存激活码的便携封装）----
    // （备份码 / 激活码类 4 个分支已迁入 ./handlers/backupLicenseHandlers.ts，由上方路由表分发）

    // （设置持久化类 2 个分支已迁入 ./handlers/settingsHandlers.ts，由上方路由表分发）

    // （调色同步 / 模块明暗 / 应用内明暗 3 个分支已迁入 ./handlers/themeHandlers.ts）

    // （app:toggleObsidianTheme / app:theme:sync 已迁入 ./handlers/audioThemeHandlers.ts，由上方路由表分发）

    // （音频扫描 / 读取库内音频 / 读取本机音频 3 个分支已迁入 ./handlers/audioThemeHandlers.ts，由上方路由表分发）

    // （file:list/get/write/delete 已迁入 ./handlers/fileHandlers.ts，由上方路由表分发）

    // （app:proxyAudioUrl 已迁入 ./handlers/audioThemeHandlers.ts，由上方路由表分发）

    // ---- 战略复盘面板 → AI 改进入口 ----
    // （app:aiImproveGoal 已迁入 ./handlers/providerHandlers.ts，由上方路由表分发）

    // （视图导航类 4 个分支已迁入 ./handlers/viewFileHandlers.ts，由上方路由表分发）

    // （app:openModule 已迁入 ./handlers/viewFileHandlers.ts，由上方路由表分发）

    // （app:openFile / app:exportMindmap 已迁入 ./handlers/viewFileHandlers.ts，由上方路由表分发）

    // ---- 健康分权威快照（单一数据源，供 webapp 健康分环/详情消费）----
    // （app:getHealthOverview 已迁入 ./handlers/providerHandlers.ts，由上方路由表分发）

    // ---- 主题市场：拉取清单（host 侧 fetch 公开仓库的 manifest.json）----
    // （market:manifest / market:install / market:uninstall 已迁入 ./handlers/marketHandlers.ts，由上方路由表分发）

    // ---- 便签素材市场（画中卷·打字机「便签模式」）----
    // 与主题/模块市场同构：素材是一个 .js，导出 window.__bamboo_material_<id>；
    // webview 侧禁 fetch，故清单拉取与下载一律由宿主 requestUrl 完成。
    // 素材不需要「重扫广播」——webapp 拿到源码即刻沙箱执行并注入 CSS，故 install 直接回传 code。

    // （material:manifest / material:install / material:load 已迁入 ./handlers/marketHandlers.ts，由上方路由表分发）

    // ---- 当前修行境界（竹杖芒鞋侧栏常驻展示）----
    // （境界 / 竹币余额 3 个数据源分支已迁入 ./handlers/providerHandlers.ts，由上方路由表分发）

    // ---- 存储类消息（委托给 VaultStorage）----
    // 注：未命中任何分支、且不是 storage:* 的类型会 respond(undefined)（静默）。
    // 这里**不再**输出控制台告警：Obsidian 发布校验不允许屏蔽 console 相关规则，
    // 而裸告警也会污染审核；该静默路径改由两道确定性闸门兜住 ——
    //   ① 契约测试（src/host/__tests__/appApiContract.test.ts，59 个类型逐一断言不会落到兜底）
    //   ② 协议镜像闸门（scripts/check-message-contract.mjs，host/webapp 类型集合必须一致）
    const result = await this.handleStorageMessage(type, payload);
    this.respond(id, result);
  }

  /**
   * 切换 Obsidian 基础明暗主题（moonstone 亮 / obsidian 暗）——明暗开关的唯一实现。
   * 抽出来给两处复用：画中卷·打字机机身开关（app:toggleObsidianTheme）与博客模块快门
   * （module:toggleTheme，见 _buildApi 暴露的 api.toggleTheme）。
   *
   * 语义是「控制 Obsidian 外观明暗」（不是 webapp 内部夜间模式）：切换后显式重放
   * css-change，驱动既有主题管线（各视图 css-change → onThemeChanged → pushTheme →
   * theme:changed）即时跟随，模块侧栏也就跟着变明暗。
   *
   * Obsidian 未在公开类型中暴露「切基础主题」API：优先用运行时存在的 App.changeTheme，
   * 回退到 Vault.setConfig('theme', mode)。两者都以受限接口探测，避免 any 回潮。
   */
  private _switchObsidianTheme(targetIsDark: boolean): { ok: boolean; isDark?: boolean; error?: string } {
    const targetMode = targetIsDark ? 'obsidian' : 'moonstone';
    const appUnsafe = this.app as unknown as {
      changeTheme?: (theme: string) => void;
      vault?: { setConfig?: (key: string, value: unknown) => void };
    };
    let switched = false;
    try {
      if (typeof appUnsafe.changeTheme === 'function') {
        appUnsafe.changeTheme(targetMode);
        switched = true;
      } else if (appUnsafe.vault && typeof appUnsafe.vault.setConfig === 'function') {
        appUnsafe.vault.setConfig('theme', targetMode);
        switched = true;
      }
    } catch {
      /* 落到下方「不支持」分支统一响应 */
    }
    if (!switched) return { ok: false, error: '当前 Obsidian 版本不支持切换明暗主题' };
    // 显式重放主题管线：即便 changeTheme/setConfig 已自行派发 css-change，
    // 再触发一次也幂等（pushTheme 有签名缓存），却可兜住「配置已改但事件未派发」的情况。
    try {
      this.app.workspace.trigger('css-change');
    } catch {
      /* 触发失败不影响切换结果：下一次任意主题事件仍会同步 */
    }
    return { ok: true, isDark: targetIsDark };
  }

  /** 存储消息处理 */
  /** 目标规划卡写入目标板块：读回 → 纯函数合并 → 写回 → 通知刷新。 */
  private async _syncGoalPlanFromCard(raw: unknown): Promise<{ ok: boolean; error?: string; mode?: 'create' | 'update'; id?: string; added?: number; updated?: number }> {
    try {
      const existing = (await this.storage.getGoals()) || [];
      const result = mergeGoalPlan(existing, raw);
      if (!result.ok || !result.goals) return { ok: false, error: result.error || '规划数据无效' };
      await this.storage.putGoals(result.goals);
      if (this.onGoalsChanged) this.onGoalsChanged();
      return { ok: true, id: result.id, mode: result.mode, added: result.added, updated: result.updated };
    } catch (e) {
      return { ok: false, error: (e as Error) && (e as Error).message ? (e as Error).message : '写入失败' };
    }
  }

  /** 目标规划卡「AI 细化」：目标名 → 可量化子项（结果回给 webapp 卡片，不落库）。 */
  private async _refineGoalPlanFromCard(raw: unknown): Promise<{ ok: boolean; items?: { name: string; targetValue: string; dailyMin: string }[]; startDate?: string; endDate?: string; error?: string }> {
    const input = (raw && typeof raw === 'object') ? (raw as Record<string, unknown>) : {};
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (!title) return { ok: false, error: '请先填写目标名' };
    const hint = typeof input.hint === 'string' ? input.hint.trim() : '';
    const category = typeof input.category === 'string' ? input.category.trim() : '';
    if (title.length > GOAL_PLAN_TITLE_MAX || hint.length > GOAL_PLAN_HINT_MAX || category.length > GOAL_PLAN_CATEGORY_MAX) {
      return { ok: false, error: `目标名不超过 ${GOAL_PLAN_TITLE_MAX} 字，背景不超过 ${GOAL_PLAN_HINT_MAX} 字，分类不超过 ${GOAL_PLAN_CATEGORY_MAX} 字` };
    }
    const aiApiKey = typeof this.settings.aiApiKey === 'string' ? this.settings.aiApiKey.trim() : '';
    if (!aiApiKey) return { ok: false, error: '未配置 AI API Key，请到插件设置中填写' };
    try {
      // 重新细化：把已有子项透传给 prompt 做复盘（空卡时为空数组，走首轮生成）
      const rawExisting = Array.isArray(input.existingItems) ? input.existingItems : [];
      const existingItems = rawExisting
        .filter((it): it is Record<string, unknown> => !!it && typeof it === 'object')
        .map((it) => ({
          name: String(it.name || '').trim(),
          dailyMin: typeof it.dailyMin === 'string' ? it.dailyMin : '',
          targetValue: typeof it.targetValue === 'string' ? it.targetValue : '',
        }))
        .filter((it) => it.name);
      const aiInput = {
        title,
        category,
        startDate: typeof input.startDate === 'string' ? input.startDate : '',
        endDate: typeof input.endDate === 'string' ? input.endDate : '',
        hint,
        existingItems,
      };
      const aiSettings = {
        aiApiKey,
        aiBaseUrl: (typeof this.settings.aiBaseUrl === 'string' && this.settings.aiBaseUrl.trim()) || 'https://api.deepseek.com/v1',
        aiModel: (typeof this.settings.aiModel === 'string' && this.settings.aiModel.trim()) || 'deepseek-chat',
      };
      // 第一段：轻量评估。没过闸门绝不进入拆解，避免玩梗目标消耗完整 token。
      const verdict = await evaluateGoalPlan(aiInput, aiSettings);
      if (!verdict.ok) return { ok: false, error: '该目标未通过评估，不建议继续浪费token ' };
      // 第二段：评估通过才做真正细化。
      const refined = await refineGoalPlan(aiInput, aiSettings);
      if (!refined.items.length) return { ok: false, error: 'AI 没有返回可用子项，请重试' };
      return { ok: true, items: refined.items, startDate: refined.startDate, endDate: refined.endDate };
    } catch (e) {
      const msg = (e as Error) && (e as Error).message ? (e as Error).message : 'AI 细化失败';
      return { ok: false, error: msg };
    }
  }

  private async handleStorageMessage(type: string, payload: unknown): Promise<unknown> {
    const p = payload as Record<string, unknown>;
    switch (type) {
      case 'storage:readDay':
        return await this.storage.getDay(p.dateKey as string);
      case 'storage:writeDay':
        return await this.storage.putDay(p.data as DayData);
      case 'storage:listDays':
        return await this.storage.getAllDays();
      case 'storage:deleteDay':
        return await this.storage.deleteDay(p.dateKey as string);
      case 'storage:getSetting':
        return await this.storage.getSetting(p.key as string);
      case 'storage:putSetting':
        return await this.storage.putSetting(p.key as string, p.value);
      case 'storage:putSettings':
        // 批量写：一次读 + 一次原子写（切换布局时成对写 layoutMode/displayWidth 用它）
        return await this.storage.putSettings((p.values || {}) as Record<string, unknown>);
      case 'storage:getAllSettings':
        return await this.storage.getAllSettings();
      case 'storage:getGoals':
        return await this.storage.getGoals();
      case 'storage:putGoals':
        return await this.storage.putGoals(p.goals as never);
      case 'storage:getPurchaseHistory':
        return await this.storage.getPurchaseHistory();
      case 'storage:putPurchaseHistory':
        return await this.storage.putPurchaseHistory(p.data as never);
      case 'storage:getIncomeHistory':
        return await this.storage.getIncomeHistory();
      case 'storage:putIncomeHistory':
        return await this.storage.putIncomeHistory(p.data as never);
      case 'storage:getDayKeys':
        return await this.storage.getDayKeys();
      case 'storage:getDaysPaginated':
        return await this.storage.getDaysPaginated(
          (p.page as number) ?? 0,
          (p.pageSize as number) ?? 30
        );
      case 'storage:exportAll':
        return await this.storage.exportAllData();
      case 'storage:importAll':
        return await this.storage.importData(
          p.data,
          { strategy: (p.options as Record<string, unknown>)?.strategy as 'overwrite' | 'merge' | undefined }
        );
      case 'storage:clearAll':
        return await this.storage.clearAll();
      case 'storage:getCustomTemplates':
        return await this.storage.getCustomTemplates();
      case 'storage:putCustomTemplate':
        return await this.storage.putCustomTemplate(p.template as CustomTemplate);
      case 'storage:deleteCustomTemplate':
        return await this.storage.deleteCustomTemplate(p.id as string);
      case 'storage:getTypewriterNotes':
        return await this.storage.getTypewriterNotes();
      case 'storage:putTypewriterNotes':
        return await this.storage.putTypewriterNotes(p.notes);
      case 'storage:getTypewriterWritingIndex':
        return await this.storage.getTypewriterWritingIndex();
      case 'storage:putTypewriterWritingIndex':
        return await this.storage.putTypewriterWritingIndex(p.idx);
      case 'storage:getTypewriterWritingDoc':
        return await this.storage.getTypewriterWritingDoc(p.id as string);
      case 'storage:putTypewriterWritingDoc':
        return await this.storage.putTypewriterWritingDoc(p.id as string, p.doc);
      case 'storage:deleteTypewriterWritingDoc':
        return await this.storage.deleteTypewriterWritingDoc(p.id as string);
      case 'storage:getTypewriterMindmapDoc':
        return await this.storage.getTypewriterMindmapDoc(p.id as string);
      case 'storage:putTypewriterMindmapDoc':
        return await this.storage.putTypewriterMindmapDoc(p.id as string, p.doc);
      case 'storage:deleteTypewriterMindmapDoc':
        return await this.storage.deleteTypewriterMindmapDoc(p.id as string);
      case 'storage:getTypewriterNotesDoc':
        return await this.storage.getTypewriterNotesDoc(p.id as string);
      case 'storage:putTypewriterNotesDoc':
        return await this.storage.putTypewriterNotesDoc(p.id as string, p.doc);
      case 'storage:deleteTypewriterNotesDoc':
        return await this.storage.deleteTypewriterNotesDoc(p.id as string);
      default:
        throw new Error(`Unknown storage message type: ${type}`);
    }
  }

  /** 扫描库内音频文件 */
  private async scanVaultAudioFiles(
    maxDepth = 5
  ): Promise<Array<{ path: string; name: string; size: number; ext: string }>> {
    const results: Array<{ path: string; name: string; size: number; ext: string }> = [];
    const adapter = this.vaultAdapter;

    // 视图已 detach 后提前终止（#L14）
    if (this.disposed) return results;

    // 指定目录与全库共用同一套递归扫描，差别只在起始目录：
    // 原实现指定目录时只扫 list.files，子文件夹里的音频永远不可见。
    const skipSet = new Set([...SKIP_DIRS, ...(this.configDir ? [this.configDir] : [])]);
    const scanDir = async (relativeDir: string, depth: number): Promise<void> => {
      if (depth > maxDepth || this.disposed) return;
      let list;
      try {
        list = await adapter.list(relativeDir);
      } catch {
        return;
      }

      for (const folder of list.folders) {
        // 真实 adapter.list 给完整 vault 相对路径；部分测试桩只给目录名，两种都兼容。
        const folderPath = folder.includes('/') || !relativeDir
          ? folder
          : `${relativeDir}/${folder}`;
        const name = folderPath.split('/').pop() || folderPath;
        if (name.startsWith('.') || skipSet.has(folderPath)) continue;
        await scanDir(folderPath, depth + 1);
        if (this.disposed) return;
      }

      for (const file of list.files) {
        if (this.disposed) return;
        const name = file.split('/').pop() || file;
        if (name.startsWith('.')) continue;
        const ext = name.substring(name.lastIndexOf('.')).toLowerCase();
        if (ALLOWED_AUDIO_EXTENSIONS.includes(ext)) {
          try {
            // adapter.list 返回的 files 已是相对 vault 根的绝对路径，直接使用
            const stat = await adapter.stat(file);
            results.push({ path: file, name, size: stat?.size ?? 0, ext });
          } catch { /* skip */ }
        }
      }
    };

    await scanDir(this.noisePath || '', 0);
    results.sort((a, b) => a.path.localeCompare(b.path));
    return results;
  }

  /** 读取库内音频文件，返回可播放的 base64 data URL（桌面/移动一致，不依赖 basePath） */
  private async handleReadVaultFile(id: string, payload: unknown): Promise<void> {
    try {
      const p = payload as { path: string };
      let relativePath = p.path || '';
      if (!relativePath) throw new Error('未提供文件路径');

      const ext = relativePath.substring(relativePath.lastIndexOf('.')).toLowerCase();
      if (!ALLOWED_AUDIO_EXTENSIONS.includes(ext)) throw new Error('不支持的音频格式：' + ext);
      if (relativePath.includes('..')) throw new Error('路径遍历禁止');

      const adapter = this.vaultAdapter;
      let stat = await adapter.stat(relativePath);
      // 兼容旧版本：若路径因重复拼接 noisePath 而含双前缀，自动去掉一层再试
      if (!stat && this.noisePath) {
        const dup = normalizePath(this.noisePath + '/' + this.noisePath);
        if (relativePath.startsWith(dup + '/')) {
          const fixed = normalizePath(relativePath.slice(this.noisePath.length + 1));
          stat = await adapter.stat(fixed);
          if (stat) relativePath = fixed;
        }
      }
      if (!stat || stat.type !== 'file') throw new Error('文件不存在：' + relativePath);
      if (stat.size > MAX_AUDIO_FILE_BYTES) throw new Error('音频文件过大，无法加载');

      const buffer = await adapter.readBinary(relativePath);
      // 回传 base64 data URL：与 readLocalFile / proxyAudioUrl 保持同一契约，
      // webapp 端 (whiteNoiseManager._dataUrlToArrayBuffer) 统一按 data URL 解析。
      this.respond(id, { data: this.toDataUrl(buffer, ext) });
    } catch (e) {
      this.respondError(id, e instanceof Error ? e.message : '读取文件失败');
    }
  }

  /** 读取本机绝对路径音频（兼容旧音源；移动端沙盒下可能不可读） */
  private async handleReadLocalFile(id: string, payload: unknown): Promise<void> {
    try {
      const p = payload as { path: string };
      const filePath = p.path || '';
      if (!filePath) throw new Error('未提供文件路径');

      const ext = filePath.substring(filePath.lastIndexOf('.')).toLowerCase();
      if (!ALLOWED_AUDIO_EXTENSIONS.includes(ext)) throw new Error('不支持的音频格式：' + ext);
      if (filePath.includes('..')) throw new Error('路径遍历禁止');

      try {
        const st = await this.vaultAdapter.stat(filePath);
        if (st && st.size > MAX_AUDIO_FILE_BYTES) throw new Error('音频文件过大，无法加载');
      } catch (e) {
        // 沙盒下 stat 可能不可用；仅「过大」错误阻断，其余忽略继续读取
        if (e instanceof Error && e.message.includes('过大')) throw e;
      }

      const buffer = await this.vaultAdapter.readBinary(filePath);
      this.respond(id, { data: this.toDataUrl(buffer, ext) });
    } catch (e) {
      this.respondError(id, e instanceof Error ? e.message : '读取本地文件失败');
    }
  }

  /**
   * 画中卷通用文本文件协议。作用域严格限定在绑定的「画中卷」目录（默认 vault 根下
   * `画中卷/`），所有 path 都经 resolveScrollPath 归一化并禁止越界（路径遍历防护）。
   * 支持：
   *  - file:list   { dir? }                      → { files: [{name, path, mtime, size}] }
   *  - file:get    { path | filename }           → { content: string }
   *  - file:write  { path, content }             → { ok: true }
   *  - file:delete { path }                      → { ok: true }
   */
  private async handleFileOp(id: string, type: string, payload: unknown): Promise<void> {
    try {
      const p = (payload || {}) as { path?: string; filename?: string; content?: string; dir?: string };
      const adapter = this.vaultAdapter;
      const root = normalizePath('画中卷');

      // 目录确保存在（首次使用自动创建绑定目录）
      try { await adapter.mkdir(root); } catch { /* 已存在则忽略 */ }

      const resolveScrollPath = (raw: string | undefined): string => {
        const src = (raw || '').trim();
        if (!src) throw new Error('未提供文件路径');
        // 按「路径分段」判定 `..`，而不是子串包含：后者会误伤 `笔记..md` / `..备份.md`
        // 这类合法文件名（用户命名习惯里连续两个点并不罕见），导致正常文件被拒绝读写。
        // 分段相等判定既挡住真正的 `../` 越界，又放行含 `..` 的文件名。
        if (src.split(/[\\/]+/).some((seg) => seg === '..')) throw new Error('路径遍历禁止');
        const norm = normalizePath(src);
        // 允许以「画中卷」开头或相对，统一收敛到绑定目录内
        const full = norm.startsWith(root + '/') || norm === root
          ? norm
          : normalizePath(`${root}/${norm}`);
        if (!full.startsWith(root + '/') && full !== root) throw new Error('超出画中卷目录范围');
        return full;
      };

      if (type === 'file:list') {
        const dir = resolveScrollPath(p.dir || root);
        let entries;
        try {
          entries = await adapter.list(dir);
        } catch {
          // 目录暂不存（首次）视为空
          this.respond(id, { files: [] });
          return;
        }
        const files = [];
        for (const name of entries.files) {
          if (!name.toLowerCase().endsWith('.md')) continue;
          // adapter.list 返回的是相对 vault 根的全路径（已含 dir，见 1864 注释），无需再拼 dir；
          // 重复拼接会得到 `画中卷/画中卷/x.md`，stat 必失败 → mtime/size 误为 0、回传 path 错误。
          const fullPath = normalizePath(name);
          const base = name.substring(name.lastIndexOf('/') + 1);
          try {
            const st = await adapter.stat(fullPath);
            files.push({ name: base, path: fullPath, mtime: st?.mtime ?? 0, size: st?.size ?? 0 });
          } catch {
            files.push({ name: base, path: fullPath, mtime: 0, size: 0 });
          }
        }
        files.sort((a, b) => b.mtime - a.mtime);
        this.respond(id, { files });
        return;
      }

      if (type === 'file:get') {
        const fullPath = resolveScrollPath(p.path || p.filename);
        if (!fullPath.toLowerCase().endsWith('.md')) throw new Error('仅支持 .md 文件');
        const content = await adapter.read(fullPath);
        this.respond(id, { content: content || '' });
        return;
      }

      if (type === 'file:write') {
        const fullPath = resolveScrollPath(p.path);
        if (!fullPath.toLowerCase().endsWith('.md')) throw new Error('仅支持 .md 文件');
        const content = typeof p.content === 'string' ? p.content : '';
        // 父目录确保存在（含子目录新建）
        const parent = fullPath.substring(0, fullPath.lastIndexOf('/'));
        if (parent && parent !== root) {
          try { await adapter.mkdir(parent); } catch { /* 已存在忽略 */ }
        }
        await this.storage.atomicWriteText(fullPath, content);
        this.respond(id, { ok: true });
        return;
      }

      if (type === 'file:delete') {
        const fullPath = resolveScrollPath(p.path);
        if (!fullPath.toLowerCase().endsWith('.md')) throw new Error('仅支持 .md 文件');
        await this.storage.softDelete(fullPath);
        this.respond(id, { ok: true });
        return;
      }

      // 图片投影：把 vault 里的图片读成 data URL 回传。
      // 画中卷跑在 data: iframe 里，拿不到 app:// 资源地址（getResourcePath 的产物在
      // 跨源 iframe 中不可依赖），而 data URL 与该 iframe 同源，img.src 一定能加载。
      if (type === 'file:readImage') {
        const raw = String(p.path || '').trim();
        if (!raw) throw new Error('未提供图片路径');
        if (raw.split(/[\\/]+/).some((seg) => seg === '..')) throw new Error('路径遍历禁止');
        const norm = normalizePath(raw.replace(/^\.\//, ''));
        // 先按 vault 根路径找；找不到再按「画中卷/」找 —— 笔记里的相对写法两种都有
        const candidates = [norm];
        if (!norm.startsWith(root + '/')) candidates.push(normalizePath(`${root}/${norm}`));
        let fullPath = '';
        for (const cand of candidates) {
          if (await adapter.exists(cand)) { fullPath = cand; break; }
        }
        if (!fullPath) { this.respond(id, { data: '', path: norm }); return; }
        const ext = (fullPath.slice(fullPath.lastIndexOf('.') + 1) || '').toLowerCase();
        const mime = IMAGE_MIME_TYPES[ext];
        if (!mime) throw new Error('不支持的图片格式：.' + ext);
        const stat = await adapter.stat(fullPath);
        if ((stat?.size ?? 0) > IMAGE_MAX_BYTES) throw new Error('图片过大（上限 12MB）');
        const buffer = await adapter.readBinary(fullPath);
        this.respond(id, {
          data: `data:${mime};base64,${arrayBufferToBase64(buffer)}`,
          path: fullPath,
        });
        return;
      }

      // 粘贴 / 拖入的图片：base64 → 画中卷目录下的二进制文件。
      // 走 resolveScrollPath，写权限仍锁在「画中卷/」内（与 file:write 同一范围）。
      if (type === 'file:writeBinary') {
        const fullPath = resolveScrollPath(p.path);
        const ext = (fullPath.slice(fullPath.lastIndexOf('.') + 1) || '').toLowerCase();
        if (!IMAGE_MIME_TYPES[ext]) throw new Error('仅支持图片文件');
        const b64 = String(p.content || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
        if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new Error('图片数据非法');
        // atob 在桌面与移动端 renderer 都有；不走 Buffer，避免移动端没有 Node polyfill
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
        if (!bytes.length) throw new Error('图片为空');
        if (bytes.length > IMAGE_MAX_BYTES) throw new Error('图片过大（上限 12MB）');
        const parent = fullPath.substring(0, fullPath.lastIndexOf('/'));
        if (parent && parent !== root) {
          try { await adapter.mkdir(parent); } catch { /* 已存在忽略 */ }
        }
        await adapter.writeBinary(fullPath, bytes.buffer);
        this.respond(id, { ok: true, path: fullPath });
        return;
      }

      this.respondError(id, '未知的 file 操作：' + type);
    } catch (e) {
      this.respondError(id, e instanceof Error ? e.message : '文件操作失败');
    }
  }

  /**
   * 头部天气：宿主侧代理国内免注册源 uapis.cn。
   *
   * 为什么必须走宿主：主视图 iframe 用 data:/blob: URL（opaque origin），该源对
   * `Origin: null` / `app://obsidian.md` 不返回 CORS 头，浏览器直连必被拦；
   * requestUrl 走 Electron 网络栈、不受 CORS 限制，且跟随系统代理。
   * 只拼接白名单内的固定域名与清洗后的 city/adcode，不做开放代理。
   */
  private async handleFetchWeather(id: string, payload: unknown): Promise<void> {
    const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    const adcode = typeof p.adcode === 'string' && /^\d{6}$/.test(p.adcode.trim())
      ? p.adcode.trim()
      : '';
    const city = typeof p.city === 'string' ? p.city.trim().slice(0, 64) : '';
    const params = new URLSearchParams();
    if (adcode) params.set('adcode', adcode);
    else if (city) params.set('city', city);
    // 只用免注册基础字段（forecast/extended 属 Pro 档）；不传 city/adcode 时由服务端按 IP 自动定位
    let timer: number | undefined;
    try {
      const resp = await Promise.race([
        requestUrl({ url: `https://uapis.cn/api/v1/misc/weather?${params.toString()}`, method: 'GET', throw: false }),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => reject(new Error('天气请求超时')), WEATHER_REQUEST_TIMEOUT_MS);
        }),
      ]);
      if (resp.status < 200 || resp.status >= 300) {
        this.respondError(id, `天气服务不可用 (HTTP ${resp.status})`);
        return;
      }
      const raw = resp.json as Record<string, unknown> | undefined;
      if (!raw || typeof raw.temperature !== 'number' || !Number.isFinite(raw.temperature)) {
        this.respondError(id, '天气数据格式无效');
        return;
      }
      this.respond(id, {
        province: typeof raw.province === 'string' ? raw.province : '',
        city: typeof raw.city === 'string' ? raw.city : '',
        district: typeof raw.district === 'string' ? raw.district : '',
        adcode: typeof raw.adcode === 'string' ? raw.adcode : '',
        weather: typeof raw.weather === 'string' ? raw.weather : '',
        weather_icon: typeof raw.weather_icon === 'string' ? raw.weather_icon : '',
        temperature: raw.temperature,
        humidity: typeof raw.humidity === 'number' ? raw.humidity : null,
        wind_direction: typeof raw.wind_direction === 'string' ? raw.wind_direction : '',
        wind_power: typeof raw.wind_power === 'string' ? raw.wind_power : '',
        report_time: typeof raw.report_time === 'string' ? raw.report_time : '',
        // 只取展示所需字段，避免把预警正文/防御指引整段跨 iframe 传输
        alerts: Array.isArray(raw.alerts)
          ? raw.alerts.slice(0, 3).map((rawAlert: unknown) => {
              const a = (rawAlert && typeof rawAlert === 'object' ? rawAlert : {}) as Record<string, unknown>;
              return {
                title: typeof a.title === 'string' ? a.title.slice(0, 120) : '',
                type: typeof a.type === 'string' ? a.type.slice(0, 20) : '',
                level: typeof a.level === 'string' ? a.level.slice(0, 10) : '',
              };
            })
          : [],
        source: 'uapis.cn',
        ipLocated: !adcode && !city,
      });
    } catch (e) {
      this.respondError(id, e instanceof Error ? e.message : '天气获取失败');
    } finally {
      if (timer) window.clearTimeout(timer);
    }
  }

  /** 代理外部音源链接：插件端 requestUrl 不受 webview CORS 限制（桌面/移动均支持） */
  private async handleProxyAudioUrl(id: string, payload: unknown): Promise<void> {
    try {
      const p = payload as { url: string };
      const url = p.url || '';
      if (!isValidAudioUrl(url)) throw new Error('非法音源链接（仅支持 http/https）');

      const resp = await requestUrl({ url, method: 'GET' });
      if (resp.status < 200 || resp.status >= 300) {
        throw new Error('音源访问失败 (HTTP ' + resp.status + ')');
      }
      const buffer = resp.arrayBuffer;
      if (!buffer) throw new Error('音源响应为空');

      const mime = (resp.headers && resp.headers['content-type']) || 'application/octet-stream';
      this.respond(id, { data: `data:${mime};base64,${arrayBufferToBase64(buffer)}` });
    } catch (e) {
      this.respondError(id, e instanceof Error ? e.message : '代理音源失败');
    }
  }

  /** ArrayBuffer → 带 MIME 的 base64 data URL */
  private toDataUrl(buffer: ArrayBuffer, ext: string): string {
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    return `data:${mime};base64,${arrayBufferToBase64(buffer)}`;
  }
}
