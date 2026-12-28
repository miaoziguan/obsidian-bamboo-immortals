import { Plugin, WorkspaceLeaf, Notice, TFile, MarkdownView, Platform, type Menu } from 'obsidian';
import { DailyReviewView, VIEW_TYPE_DAILY_REVIEW } from './src/views/DailyReviewView';
import { AppHost } from './src/host/AppHost';
import { WebappController } from './src/host/WebappController';
import { ThemeBridge } from './src/bridge/ThemeBridge';
import { TranslucencyGuard } from './src/host/TranslucencyGuard';
import { LicenseStore } from './src/license/licenseStore';
import { VaultBackup } from './src/storage/VaultBackup';
import { AutoRecovery } from './src/storage/AutoRecovery';
import { resolveLoadedSettings, resolveDataPathFromSafeCopy, writeSettingsSafeCopy, readSettingsSafeCopy } from './src/storage/loadSettingsGuard';
import { setHostAppVersion } from './src/host/AppAPI';
import {
  PluginSettings,
  DEFAULT_SETTINGS,
  type BambooReviewSettings,
  type ScrollLocation,
} from './src/settings/PluginSettings';
import { normalizeLegacySettings } from './src/settings/legacySettings';
import { VaultStorage } from './src/storage/VaultStorage';
import { type PlannerSettings } from './src/ai/MarkdownPlanner';
// 注意：goalId / idempotency 看似小模块，但被本文件真正使用（非孤儿）：
//  - deriveStableGoalId：规划时由「笔记路径+标题」派生稳定 goalId，重规划原地更新而非追加重复；
//  - shouldSkipPlanned：笔记内容未变时跳过重复规划写入（幂等）。
// 删除前务必确认这两条调用（见 planFromSelection / ai-plan 流程）已迁移，否则会破坏线上功能。
import { deriveStableGoalId } from './src/ai/goalId';
import { shouldSkipPlanned } from './src/ai/idempotency';
import { DiagnosisModal } from './src/ai/DiagnosisModal';
import { briefToPlanningText, type ElicitSettings } from './src/ai/GoalElicitor';
import { GoalElicitorModal } from './src/ai/GoalElicitorModal';
import { frameworkLabel, type FrameworkType } from './src/ai/frameworks';
import type { PlanTarget } from './src/ai/MarkdownPlanner';
import type { GoalBrief } from './src/types/data';
import type { AgenticPlanOptions } from './src/ai/AgenticPlanController';
import { PlanEditorView, VIEW_TYPE_PLAN_EDITOR } from './src/views/PlanEditorView';
import { ArchiveView, VIEW_TYPE_ARCHIVE } from './src/views/ArchiveView';
import { ScrollView, VIEW_TYPE_SCROLL } from './src/views/ScrollView';
import { ModuleView, VIEW_TYPE_MODULE } from './src/views/ModuleView';
import { BambooReaderView, VIEW_TYPE_BAMBOO_READER } from './src/views/BambooReaderView';
import { SuggestionApplyModal } from './src/ai/SuggestionApplyModal';
import { diagnose } from './src/ai/GoalDiagnoser';
import { ConsultModal, type ConsultOptions } from './src/consult/ConsultModal';
import { isSmtpAvailable } from './src/consult/smtpSender';
import { runDiagnosis } from './src/ai/runDiagnosis';
import { DiagnosisProgressModal } from './src/ai/DiagnosisProgressModal';
import type { GoalItem } from './src/types/data';
import { buildCache } from './src/ai/DeviationCalculator';
import { TUNING } from './src/ai/healthScore';
import { buildStrategyOverview, type StrategyOverview } from './src/ai/strategyOverview';
import { toCultivationRealm, type CultivationRealm } from './src/cultivation';
import { IMPORT_MENU_SOURCES } from './src/utils/importMenuSources';

/** 内容指纹（djb2），用于 AI 规划幂等判重 */
function hashContent(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  }
  return h.toString(36);
}

/**
 * 画中卷 leaf 的功能 / 停靠位解析。
 *
 * 必须从「持久化的视图状态」读取，而非贴在 leaf 对象上的运行时装饰：
 * 后者只在 openScrollAt 写入，Obsidian 重启 / 热重载 / 布局重建后随 leaf 重建而丢失，
 * 会回退成默认 'incense'——导致「打开香道」时把已恢复的打字机 leaf 误判为香道而 detach。
 * ScrollView.getState() 持久化的是 this._feature，且 setState 在视图恢复时回填，
 * 故 leaf.getViewState().state 才是权威且可跨重启的来源。
 */
function scrollLeafFeature(leaf: WorkspaceLeaf): string | undefined {
  const vs = leaf.getViewState() as { state?: { feature?: string } } | null;
  return vs?.state?.feature;
}
function scrollLeafLocation(leaf: WorkspaceLeaf): string | undefined {
  const vs = leaf.getViewState() as { state?: { location?: string } } | null;
  return vs?.state?.location;
}

/**
 * BambooReviewPlugin - 竹林修仙传 Obsidian 插件入口
 *
 * 职责：
 * 1. 注册 View 类型
 * 2. 注册命令（打开复盘、前/后一天、统计面板）
 * 3. 注册设置面板
 * 4. 管理插件生命周期
 */
export default class BambooReviewPlugin extends Plugin {
  settings: BambooReviewSettings = DEFAULT_SETTINGS;
  /** Obsidian 1.16.2 loadData() 把读取失败吞成 undefined 而非 null；置位后禁止 saveData 覆盖完好 data.json */
  private _settingsLoadFailed = false;
  private _backup: VaultBackup | null = null;
  private _lastBackupTrigger = 0;
  private _backupTimer: number | null = null;
  private webapp!: WebappController;
  /** 激活门控单一数据源（全插件共享，未激活时 webapp 内显示激活遮罩） */
  license!: LicenseStore;
  /**
   * 插件卸载中标记（禁用/热更新）。onunload 先于核心 detach 视图执行，
   * 视图 onClose 据此判断本次关闭来自卸载而非用户操作，不清除 reviewViewOpen 标记。
   */
  pluginUnloading = false;
  /** 插件启用期间关闭 Obsidian 半透明（实测为明暗切换闪烁/色块根因），卸载时恢复原值 */
  private translucencyGuard!: TranslucencyGuard;
  /** 重载后的面板恢复只执行一次（onLayoutReady 可能多次触发） */
  private reviewViewRecovered = false;
  /** 打开模块视图的并发守卫：openModuleAt 是 async，重入时两次调用都会判成「没开过」
   *  而各自新建 leaf。按 moduleId 记住在飞的请求，同模块重入直接复用同一个 promise。 */
  private openingModules = new Map<string, Promise<void>>();
  /** 已注入「导入为新卡片组」入口的菜单（幂等防护：同一菜单对象只加一条） */
  private readonly _importItemMenus = new WeakSet<Menu>();


  async onload(): Promise<void> {
    // 加载设置
    await this.loadSettings();

    // 单向多代快照：官方 File recovery 不覆盖 JSON，自建快照在启动时、每 10 分钟、
    // 以及每次关键写盘后（3 秒节流 + 内容哈希去重）自动检查变更。
    // 即便 data.json 读取失败也照常注册：它只保护 bamboo-review/*.json，与 data.json 相互独立。
    {
      const storage = new VaultStorage(this.app, this.settings.dataPath || 'bamboo-review');
      VaultStorage.setGlobalRecovery(new AutoRecovery(storage));
      this._backup = new VaultBackup(storage);
      void this._backup.run();
      this.registerInterval(window.setInterval(() => void this._backup?.run(), VaultBackup.INTERVAL_MS));
      VaultStorage.setGlobalOnWritten((p) => {
        this._backup?.markDirty(p);
        this.triggerBackupSoon();
      });
    }

    // 插件启用期间关闭 Obsidian 半透明：实测半透明是明暗切换色块/闪烁的根因。
    // 卸载时恢复用户原值（TranslucencyGuard.disable）。
    this.translucencyGuard = new TranslucencyGuard(this.app);
    this.translucencyGuard.enable();

    // 清理老版本写入 body 的窗口底色行内变量：交给 Obsidian 主题接管，
    // 修复明暗切换时颜色渐变滞后（老值以行内样式覆盖主题色）
    ThemeBridge.clearLegacyBackgroundVars();


    // ───── 激活门控（License Gate）─────
    // 设计：插件始终正常注册（视图/命令/Ribbon 全在），门控落在 webapp 内部。
    // 未激活时，复盘视图加载 webapp 后显示全屏「激活」遮罩（含激活码输入），
    // 用户输入激活码 → 宿主侧校验 → 写盘 → 移除遮罩即时解锁。无需重启插件。
    this.license = new LicenseStore(this);

    // 激活态异步复验：isActive() 读的是持久化布尔，data.json 明文翻一位即可解锁，
    // 因此这里用已存 key 重新验签，失败则清除激活态。故意不 await —— 密钥还原与
    // Web Crypto 计算不进启动关键路径；失败效果落在下次打开视图（遮罩重新出现）。
    void this.license.revalidate();

    const pluginDir = this.manifest.dir || '';
    const version = this.manifest.version || '';
    // 注入插件版本：随 app:ready 下发 webapp，用于素材 minAppVersion 门控
    setHostAppVersion(version);

    // 后台预拉取 webapp：插件加载即触发，打开视图前大概率已就绪，消除「打开空白」体感。
    // 失败不阻塞 onload，打开视图时 buildBlobUrl 会再次尝试。
    void AppHost.prefetch(this.app, pluginDir, version);

    // 注册 View（传递 pluginDir 供 ItemView 加载 webapp 静态资源）
    this.registerView(VIEW_TYPE_DAILY_REVIEW, (leaf: WorkspaceLeaf) => {
      return new DailyReviewView(leaf, pluginDir, this, this.settings, () => this.saveSettings());
    });

    // 注册「AI 规划台」中央窗口视图（对话式规划审阅台，占满编辑器区域）
    // 注意：pendingPlanOpts 是打开时临时塞入的实例字段，重启恢复时必为 undefined，
    // 工厂用可选参数接收，由 PlanEditorView.render() 兜底渲染「遗留占位页」。
    this.registerView(VIEW_TYPE_PLAN_EDITOR, (leaf: WorkspaceLeaf) => {
      return new PlanEditorView(leaf, this.pendingPlanOpts);
    });

    // 注册「目标归档」独立页视图
    this.registerView(VIEW_TYPE_ARCHIVE, (leaf: WorkspaceLeaf) => {
      return new ArchiveView(leaf, pluginDir, this, this.settings, () => this.saveSettings());
    });

    // 注册「画中卷」独立视图（便签墙 + 香道番茄钟，独立中央页签，不影响日报）
    this.registerView(VIEW_TYPE_SCROLL, (leaf: WorkspaceLeaf) => {
      return new ScrollView(leaf, pluginDir, this, this.settings, () => this.saveSettings());
    });

    // 注册「竹林模块」通用宿主视图：所有按需下载的模块共用此视图类型，
    // 具体承载哪个模块由 leaf 视图状态的 moduleId 决定（模块无需各自注册视图类型）。
    this.registerView(VIEW_TYPE_MODULE, (leaf: WorkspaceLeaf) => {
      return new ModuleView(leaf, pluginDir, this, this.settings, () => this.saveSettings());
    });
    this.registerView(VIEW_TYPE_BAMBOO_READER, (leaf: WorkspaceLeaf) => {
      return new BambooReaderView(leaf, this);
    });

    // 宿主 → webapp 直连接口（Phase3 门面，内部仍走 sendCommand 线协议）
    this.webapp = new WebappController(() => {
      const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_DAILY_REVIEW);
      if (leaves.length === 0) return null;
      return leaves[0].view as DailyReviewView;
    });

    // 注册命令
    this.addCommand({
      id: 'navigate-prev-day',
      name: '前一天',
      callback: () => this.webapp.navPrevDay(),
    });

    this.addCommand({
      id: 'navigate-next-day',
      name: '后一天',
      callback: () => this.webapp.navNextDay(),
    });

    this.addCommand({
      id: 'navigate-today',
      name: '回到今天',
      callback: () => this.webapp.navToday(),
    });

    this.addCommand({
      id: 'open-stats',
      name: '打开统计分析',
      callback: () => this.webapp.openStats(),
    });

    this.addCommand({
      id: 'open-archive',
      name: '打开目标归档',
      callback: () => void this.openArchive(),
    });

    // 开发期热更新：重新加载「画中卷」webapp iframe（按最新磁盘 scroll.html 重建 blob URL）。
    // 解决插件热重载后画中卷视图实例沿用旧 iframe（旧 blob URL）→ 改动照不到运行视图的问题。
    this.addCommand({
      id: 'reload-scroll-webapp',
      name: '竹仙：重新加载画中卷（应用最新改动）',
      callback: () => {
        const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_SCROLL);
        if (leaves.length === 0) {
          new Notice('画中卷未打开，无需重载');
          return;
        }
        const view = leaves[0].view as ScrollView;
        void view.reloadWebapp();
        new Notice('画中卷已重新加载');
      },
    });



    // 文件右键：把这篇笔记作为「快照」导入画中卷。只对 .md 出现；
    // 只读一次正文，不改原笔记、不做重新导入/覆盖/同步（导入是拍照，不是链接）。
    // 菜单标题刻意避开「画布/打开」：前者会和 Obsidian 原生 Canvas（绘图文件）混淆，
    // 后者会让人以为开的是这篇笔记的另一种视图或建立了联动。标题直接写清「导入为新卡片组」，
    // 桌面端再用 hover 补全快照语义（窄菜单/移动端靠标题自足）。
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file, source) => {
      if (!(file instanceof TFile) || file.extension !== 'md') return;
      // 1.16.0 曾把 more-options 的监听器菜单降为「文件」子菜单，1.16.1 又移回顶层；
      // 插件不依赖父菜单也不注册 onHide，故两版结构一致。保留幂等集合，
      // 防止同一菜单对象被重复触发时插入两条「导入为新卡片组」。
      if (!IMPORT_MENU_SOURCES.has(source)) return;
      if (this._importItemMenus.has(menu)) return;
      menu.addItem((item) => {
        // 标题用 Obsidian 的 DOM helper 组装（官方 prefer-create-el）：setTitle 接受
        // DocumentFragment，标题本身自足、hover 再补全快照语义，窄菜单/移动端没有 hover 也能读懂。
        // 不要用 document.createElement —— 宿主侧一律走 Obsidian 注入的 createEl 系列。
        item.setTitle(createFragment((frag) => {
          frag.createSpan({
            text: '画中卷：导入为新卡片组',
            title: '只读一次笔记内容，拆成卡片放进新建的写作卡片组。原笔记不会被修改，也不会随原笔记自动更新；要更新请重新导入（会再新建一个组）。',
          });
        }))
          .setIcon('scroll-text')
          .onClick(() => { void this.importNoteToScroll(file); });
      });
      this._importItemMenus.add(menu);
    }));

    // 画中卷双意境：两条一等命令，各自停靠到推荐位置，独立成 leaf 可并存（见 openScrollAt 的 feature 去重）。
    this.addCommand({
      id: 'open-scroll-incense',
      name: '画中卷：打开香道',
      callback: () => void this.openScrollLeftSidebar('incense'),
    });
    this.addCommand({
      id: 'open-scroll-typewriter',
      name: '画中卷：打开打字机便签墙',
      callback: () => void this.openScroll('typewriter'),
    });

    this.addCommand({
      id: 'open-settings-in-app',
      name: '打开应用设置',
      callback: () => this.webapp.openSettings(),
    });

    this.addCommand({
      id: 'ai-plan-from-note',
      name: 'AI 规划：将当前笔记转为目标卡片',
      callback: () => void this.aiPlanFromNote(),
    });

    this.addCommand({
      id: 'ai-plan-from-selection',
      name: 'AI 规划：将选中文本转为目标卡片',
      callback: () => void this.aiPlanFromSelection(),
    });

    this.addCommand({
      id: 'ai-elicit-from-note',
      name: 'AI 澄清：先把模糊目标 sharpen 成可规划简报（当前笔记）',
      callback: () => void this.elicitFromNote(),
    });

    this.addCommand({
      id: 'ai-elicit-from-selection',
      name: 'AI 澄清：先把模糊目标 sharpen 成可规划简报（选中文本）',
      callback: () => void this.elicitFromSelection(),
    });

    this.addCommand({
      id: 'ai-diagnose',
      name: 'AI 诊断：分析目标执行情况并给出可落地纠偏建议',
      callback: () => void this.aiDiagnose(),
    });

    this.addCommand({
      id: 'open-plan-editor-goals',
      name: 'AI 规划：打开规划台编辑当前目标库',
      callback: () => void this.openPlanEditorForGoals(),
    });

    this.addCommand({
      id: 'bamboo-consult',
      name: '竹林咨询：发送选中内容给羽鳞君',
      callback: () => void this.openConsult(),
    });

    // 编辑器右键菜单：选中文本后右键直接出现「转为目标卡片」
    this.registerEvent(
      this.app.workspace.on('editor-menu', (menu, editor) => {
        const text = editor.getSelection().trim();
        if (!text) return; // 无选区时不显示，保持菜单干净
        menu.addItem((item) =>
          item
            .setTitle('AI 规划：将选中文本转为目标卡片')
            .setIcon('leaf')
            .onClick(() => {
              void this.aiPlanFromSelection(text);
            })
        );
        menu.addItem((item) =>
          item
            .setTitle('AI 澄清：先把模糊目标 sharpen 成简报')
            .setIcon('quote')
            .onClick(() => {
              void this.elicitFromSelection(text);
            })
        );
        menu.addItem((item) =>
          item
            .setTitle('竹林咨询：发送选中内容给羽鳞君')
            .setIcon('send')
            .onClick(() => {
              void this.openConsult(text);
            })
        );
      })
    );

    // 注册设置面板
    const settingsTab = new PluginSettings(this.app, this);
    this.addSettingTab(settingsTab);

    // 设置面板已通过上方 addSettingTab(settingsTab) 注册，并采用 1.13.0+ 声明式
    // getSettingDefinitions()（内部仍为命令式 SettingPage 子页渲染）。
    // 保留一个无害的手动兜底命令：极端情况下重新评估定义并重渲染。
    this.addCommand({
      id: 'render-bamboo-settings',
      name: '竹林修仙传：重新渲染设置面板',
      callback: () => {
        try {
          settingsTab.update();
          new Notice('已重新渲染「竹林修仙传」设置面板');
        } catch (e) {
          console.error('[竹林修仙传] 手动 update 抛错', e);
        }
      },
    });

    // 添加左侧 Ribbon 图标
    this.addRibbonIcon('leaf', '竹林修仙传', () => {
      void this.activateView();
    });
    // 画中卷快捷入口：直接打开画中卷独立视图（按默认位置），命令面板已不再提供此入口
    this.addRibbonIcon('scroll', '打开画中卷', () => {
      void this.openScrollAt(this.settings.scrollDefaultLocation);
    });

    // 插件更新/重载后面板恢复：
    // 禁用插件时 Obsidian 核心会自动 detach 本插件所有视图 leaf（个别场景也可能残留
    // 旧实例），重新启用时核心不会自动恢复 —— 此前用户只能重启 Obsidian 靠布局恢复找回。
    // 等布局就绪后统一处理（冷启动时布局恢复已带回面板，各分支会自动跳过）。
    this.app.workspace.onLayoutReady(() => {
      void this.recoverReviewViewAfterReload();
    });

    // 用户主动关闭面板的检测：onClose 不再清除 reviewViewOpen（避免热更新误清），
    // 改由布局变化判断。热更新时核心会瞬时 detach 再重建，故延迟一帧二次确认：
    // 若届时面板 leaf 仍未恢复且非插件卸载中，才清除标记。
    this.registerEvent(
      this.app.workspace.on('layout-change', () => {
        if (this.pluginUnloading) return;
        window.requestAnimationFrame(() => {
          if (this.pluginUnloading) return;
          const stillOpen = this.app.workspace.getLeavesOfType(VIEW_TYPE_DAILY_REVIEW).length > 0;
          if (!stillOpen && this.settings.reviewViewOpen) {
            this.settings.reviewViewOpen = false;
            void this.saveSettings();
          }
        });
      })
    );

    this.registerVaultChangeNotify();
  }

  /**
   * 资料箱文件监听：vault 内增删改名/改动后广播给模块，让侧栏列表无需切窗口就能更新。
   *
   * 动机：模块原先只监听 window focus / visibilitychange。分屏编辑同一篇笔记、
   * 或 git pull / 同步盘 / 外部编辑器改文件时，焦点与可见性都不变 → 列表一直是旧数据。
   * Obsidian 自带文件系统监听（app.vault.on），插件无需自己轮询。
   *
   * 三个约束：
   * ① 500ms 防抖：git pull 一次可改动上百文件，逐条广播会把 IPC 打满；
   * ② 按资料箱根目录过滤：vault 里无关笔记的改动不该触发列表刷新；
   * ③ 只广播、不写文件（与 dossier:status-changed 同一原则）。
   */
  private registerVaultChangeNotify(): void {
    let timer: number | null = null;
    const notify = (): void => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        ThemeBridge.default.broadcastRaw('dossier:vault-changed', {});
      }, 500);
    };
    /* 路径是否落在资料箱根目录内；rootFolder 为空时视为整个 vault（与模块语义一致） */
    const inRoot = (path: string): boolean => {
      const raw = this.settings.moduleData?.dossier?.rootFolder;
      const root = (typeof raw === 'string' ? raw : '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (!root) return true;
      const p = String(path || '').replace(/\\/g, '/');
      return p === root || p.startsWith(root + '/');
    };
    this.registerEvent(
      this.app.vault.on('create', (f) => { if (inRoot(f.path)) notify(); }),
    );
    this.registerEvent(
      this.app.vault.on('delete', (f) => { if (inRoot(f.path)) notify(); }),
    );
    this.registerEvent(
      this.app.vault.on('rename', (f, oldPath) => {
        /* 改名要同时看新旧路径：移出资料箱也是一次「列表该变」的事件 */
        if (inRoot(f.path) || inRoot(oldPath)) notify();
      }),
    );
    this.registerEvent(
      this.app.vault.on('modify', (f) => { if (inRoot(f.path)) notify(); }),
    );
  }

  onunload(): void {
    VaultStorage.setGlobalOnWritten(null);
    VaultStorage.setGlobalRecovery(null);
    if (this._backupTimer !== null) {
      window.clearTimeout(this._backupTimer);
      this._backupTimer = null;
    }
    this._backup = null;
    // 先于核心 detach 视图执行：标记本次为插件卸载（禁用/热更新），
    // 让 layout-change 检测跳过清除 reviewViewOpen，供重载后自动恢复面板。
    this.pluginUnloading = true;
    // 遍历 registry 清理所有视图实例注入的调色变量（含各自 trailing 防抖定时器）
    ThemeBridge.restoreAllDefaults();
    // 另清阅读视图专用的 --bm-hue / --bm-lightness-offset：
    // 它们不在 restoreAllDefaults 范围内（不受同步开关约束、随滑块始终生效），
    // 卸载时需单独抹掉，否则会在 Obsidian body 上留残留行内变量。
    ThemeBridge.clearReaderPalette();
    // 恢复用户启用插件前的 Obsidian 半透明设置
    this.translucencyGuard?.disable();
  }

  /**
   * 热更新/重载后的复盘面板恢复。
   *
   * 判定：
   * - 布局中已有本类型 leaf 且视图由本次会话创建（instanceof 命中本 bundle 的类）
   *   → 冷启动布局恢复，健康，不动；
   * - 布局中已有 leaf 但视图是旧插件实例（持有 pluginDir 但 instanceof 不命中）
   *   → detach 旧叶并重建；
   * - 布局中无 leaf，但 reviewViewOpen 标记记录面板此前开着（典型：热更新被核心
   *   detach；onunload 先于核心 detach 执行，标记得以保留）→ 自动重建面板。
   */
  private async recoverReviewViewAfterReload(): Promise<void> {
    if (this.reviewViewRecovered) return;
    this.reviewViewRecovered = true;

    const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE_DAILY_REVIEW);
    if (leaves.length > 0) {
      // 移动端：若健康面板落在侧栏（右/左），强制迁到中央视图（与 activateView 一致），
      // 否则核心布局恢复会直接带回旧右栏 leaf，永远停在右侧栏。
      if (Platform.isMobile) {
        const inSidebar = leaves.some((l) => {
          const r = l.getRoot();
          return r === this.app.workspace.rightSplit || r === this.app.workspace.leftSplit;
        });
        if (inSidebar) {
          for (const l of leaves) l.detach();
          await this.activateView();
          return;
        }
      }
      const stale = leaves.filter((l) => {
        if (l.view instanceof DailyReviewView) return false;
        // 仅把「真正的旧版视图实例」视为残留；核心布局恢复产生的占位视图不动
        const v = l.view as unknown as Record<string, unknown> | null;
        return !!v && 'pluginDir' in v;
      });
      if (stale.length === 0) return;
      for (const leaf of stale) leaf.detach();
      await this.activateView();
      return;
    }

    if (this.settings.reviewViewOpen) {
      await this.activateView();
    }
  }

  /**
   * 竹林咨询：打开确认弹窗，将选中文字发送到羽鳞君邮箱。
   *
   * 同时服务三种调用场景：
   * 1. 命令面板调用（无参）：自动从当前 Markdown 编辑器取选区；
   * 2. 编辑器右键菜单（单字符串）：传入笔记中选中的文字；
   * 3. 外部插件联动（字符串 + opts.sourceLabel）：如竹杖芒鞋阅读器选中文章文字，
   *    此时不再要求当前处于 MarkdownView，直接使用外部传入的选区与来源标签。
   */
  async openConsult(
    selectionArg?: string,
    opts?: { sourceLabel?: string }
  ): Promise<void> {
    const s = this.settings;

    if (!isSmtpAvailable()) {
      new Notice('竹林咨询仅支持桌面端（移动端无法直连 SMTP）');
      return;
    }

    if (!s.smtpUser || !s.smtpPass) {
      new Notice('竹林咨询未配置：请先在插件设置中填写发件人邮箱和 SMTP 授权码');
      return;
    }

    const externalLabel = opts?.sourceLabel?.trim();
    let text: string;
    let sourceLabel: string;

    if (externalLabel || (selectionArg !== undefined && selectionArg !== '')) {
      // 外部插件联动 或 编辑器右键直接传入选区：跳过 MarkdownView 强校验
      text = (selectionArg ?? '').trim();
      sourceLabel = externalLabel || '笔记选中';
    } else {
      // 命令面板调用：兼容原生笔记场景，从当前 Markdown 编辑器取选区
      const editor = this.app.workspace.activeEditor?.editor;
      const view = this.app.workspace.getActiveViewOfType(MarkdownView);
      if (!editor || !view || !view.file) {
        new Notice('竹林咨询：请先打开一篇笔记并选中要咨询的文字');
        return;
      }
      text = editor.getSelection().trim();
      if (!text) {
        new Notice('竹林咨询：请先选中一段文字');
        return;
      }
      sourceLabel = `笔记《${view.file.basename}》`;
    }

    const options: ConsultOptions = {
      selectedText: text,
      sourceLabel,
      smtpConfig: {
        host: s.smtpHost || 'smtp.qq.com',
        port: s.smtpPort || 465,
        secure: s.smtpSecure,
        user: s.smtpUser,
        pass: s.smtpPass,
        allowSelfSignedCert: s.smtpAllowSelfSigned === true,
      },
    };

    new ConsultModal(this.app, options).open();
  }

  /**
   * AI 入口前置校验：启用开关 + 关键凭据齐备（API Key / Base URL）。
   * 不齐备时弹对应 Notice 并返回 false，避免带着空 key 打到 AI 服务后
   * 才得到看不懂的 "Request failed, status 401"。
   */
  private aiCredentialsReady(): boolean {
    const s = this.settings;
    if (!s.aiEnabled) {
      new Notice('AI 规划未启用：请先在插件设置中开启并填写 API Key');
      return false;
    }
    if (!s.aiApiKey || !s.aiApiKey.trim()) {
      new Notice('AI 规划未启用：API Key 为空，请先在插件设置中填写');
      return false;
    }
    if (!s.aiBaseUrl || !s.aiBaseUrl.trim()) {
      new Notice('AI 规划未启用：API Base URL 为空，请先在插件设置中填写');
      return false;
    }
    return true;
  }

  /** AI 规划主流程：取当前笔记 → 调大模型 → 校验 → 审阅弹窗 → 写入目标库 */
  async aiPlanFromNote(): Promise<void> {
    const s = this.settings;
    if (!this.aiCredentialsReady()) return;

    const file = this.app.workspace.getActiveFile();
    if (!file || !(file instanceof TFile) || file.extension !== 'md') {
      new Notice('AI 规划：请先打开一篇 Markdown 笔记');
      return;
    }

    let content = '';
    try {
      content = await this.app.vault.read(file);
    } catch (e) {
      new Notice(`读取笔记失败：${e instanceof Error ? e.message : '未知错误'}`);
      return;
    }
    if (!content.trim()) {
      new Notice('AI 规划：笔记内容为空');
      return;
    }

    const plannerSettings: PlannerSettings = {
      aiApiKey: s.aiApiKey,
      aiBaseUrl: s.aiBaseUrl,
      aiModel: s.aiModel,
      aiDecomposeDepth: s.aiDecomposeDepth,
    };

    void this.openPlanEditor({
      content,
      scope: 'note',
      settings: plannerSettings,
      onConfirm: (finalGoals) => void this.writeAiGoals(file, content, finalGoals),
    });
  }

  /** 选中文本转目标卡片：取编辑器选区 → 调大模型(标注 selection) → 校验 → 审阅弹窗 → 写入目标库 */
  async aiPlanFromSelection(selectionArg?: string): Promise<void> {
    const s = this.settings;
    if (!this.aiCredentialsReady()) return;

    const file = this.app.workspace.getActiveFile();
    if (!file || !(file instanceof TFile) || file.extension !== 'md') {
      new Notice('AI 规划：请先打开一篇 Markdown 笔记');
      return;
    }

    // 优先用右键菜单传入的精确选区；命令面板调用时不传，则回退到活动编辑器选区
    const selection =
      (selectionArg && selectionArg.trim()) ||
      this.app.workspace.getActiveViewOfType(MarkdownView)?.editor.getSelection()?.trim() ||
      '';
    if (!selection) {
      new Notice('请先选中一段文本，再执行「将选中文本转为目标卡片」');
      return;
    }

    const plannerSettings: PlannerSettings = {
      aiApiKey: s.aiApiKey,
      aiBaseUrl: s.aiBaseUrl,
      aiModel: s.aiModel,
      aiDecomposeDepth: s.aiDecomposeDepth,
    };

    void this.openPlanEditor({
      content: selection,
      scope: 'selection',
      settings: plannerSettings,
      subtitle: '以下目标基于你在笔记中选中的文本拆解（非整篇笔记）。',
      onConfirm: (finalGoals) => void this.writeAiGoals(file, selection, finalGoals),
    });
  }

  /**
   * Layer 0 入口：先把模糊意图送进「目标澄清」弹窗（压力测试 + 苏格拉底追问），
   * 拿到一份通过/强制跳过的 GoalBrief 后，再把它编译成「已澄清文本」交给下游规划器拆解。
   * 这是规划的前门——避免把"成为行业第一"这类不靠谱目标直接喂给除法式拆解。
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- _scope 保留以对齐规划入口统一形参（当前未使用，维持签名一致）
  async runElicit(rawIntent: string, file: TFile, _scope: 'note' | 'selection'): Promise<void> {
    const s = this.settings;
    if (!this.aiCredentialsReady()) return;
    const plannerSettings: PlannerSettings = {
      aiApiKey: s.aiApiKey,
      aiBaseUrl: s.aiBaseUrl,
      aiModel: s.aiModel,
      aiDecomposeDepth: s.aiDecomposeDepth,
    };
    const elicitorSettings: ElicitSettings = {
      aiApiKey: s.aiApiKey,
      aiBaseUrl: s.aiBaseUrl,
      aiModel: s.aiModel,
    };
    new GoalElicitorModal(this.app, {
      rawIntent,
      settings: elicitorSettings,
      onConfirm: (briefs: GoalBrief[], frameworks: FrameworkType[]) => {
        const targets: PlanTarget[] = briefs.map((b, i) => ({
          content: briefToPlanningText(b),
          framework: frameworks[i],
        }));
        const fwNote =
          targets.length > 1
            ? `（多目标 · 分别采用 ${targets
                .map((t) => frameworkLabel(t.framework ?? 'quantify'))
                .join(' / ')}）`
            : `（采用「${frameworkLabel(frameworks[0])}」）`;
        const primary = briefs[0];
        const planningText = targets.map((t) => t.content).join('\n\n');
        void this.openPlanEditor({
          targets,
          scope: 'note',
          settings: plannerSettings,
          subtitle:
            (primary.reliabilityStatus === 'forced'
              ? '目标未完全澄清（已强制提交），下面是规划拆解，请谨慎核对其量化口径。'
              : '目标已澄清（可靠性通过），下面是规划拆解。可继续调整。') + fwNote,
          onConfirm: (goals) => void this.writeAiGoals(file, planningText, goals),
        });
      },
    }).open();
  }

  /** 选中文本先澄清：取编辑器选区 → 澄清弹窗 → 简报 → 下游规划 */
  async elicitFromSelection(selectionArg?: string): Promise<void> {
    if (!this.aiCredentialsReady()) return;
    const file = this.app.workspace.getActiveFile();
    if (!file || !(file instanceof TFile) || file.extension !== 'md') {
      new Notice('AI 澄清：请先打开一篇 Markdown 笔记');
      return;
    }
    const selection =
      (selectionArg && selectionArg.trim()) ||
      this.app.workspace.getActiveViewOfType(MarkdownView)?.editor.getSelection()?.trim() ||
      '';
    if (!selection) {
      new Notice('请先选中一段文本，再执行「先把模糊目标 sharpen」');
      return;
    }
    void this.runElicit(selection, file, 'selection');
  }

  /** 整篇笔记先澄清：取当前笔记 → 澄清弹窗 → 简报 → 下游规划 */
  async elicitFromNote(): Promise<void> {
    if (!this.aiCredentialsReady()) return;
    const file = this.app.workspace.getActiveFile();
    if (!file || !(file instanceof TFile) || file.extension !== 'md') {
      new Notice('AI 澄清：请先打开一篇 Markdown 笔记');
      return;
    }
    let content = '';
    try {
      content = await this.app.vault.read(file);
    } catch (e) {
      new Notice(`读取笔记失败：${e instanceof Error ? e.message : '未知错误'}`);
      return;
    }
    if (!content.trim()) {
      new Notice('AI 澄清：笔记内容为空');
      return;
    }
    void this.runElicit(content, file, 'note');
  }

  /**
   * 把审阅后的目标合并写入目标库的核心逻辑（零污染：existing + parsed）并更新幂等索引。
   * sourceRef 标识来源（笔记路径或外部来源标识），用于 sourceRef 标注与幂等判重；
   * 抽成独立方法以便「笔记入口」(writeAiGoals) 与「外部联动入口」(planExternalText) 共用。
   */
  private async mergeAndWriteGoals(
    sourceRef: string,
    content: string,
    goals: GoalItem[]
  ): Promise<void> {
    // 统一写入 webapp 实际读取的默认路径（bamboo-review），确保 AI 写入的目标与界面读取一致。
    const storage = new VaultStorage(this.app, this.settings.dataPath || 'bamboo-review');
    const existing = await storage.getGoals();

    // 幂等：同一来源 + 相同内容已规划过，且目标仍全部存在 → 跳过；
    // 若目标已被清空/丢失（plans-map 残留旧哈希），则继续向下重新写入以恢复。
    const index = await storage.getPlansIndex();
    const key = `${sourceRef}#${hashContent(content)}`;
    const plannedIds = index[key];
    if (shouldSkipPlanned(plannedIds, new Set(existing.map((g) => g.id)))) {
      new Notice('该内容已规划过（内容未变），已跳过重复写入');
      return;
    }
    // 部分/全部目标已丢失 → 继续向下重新写入以恢复

    // 旧版随机 id 兼容：同 sourceRef+title 复用旧 id，原地更新不新增重复
    const byRefTitle = new Map<string, string>();
    for (const g of existing) {
      if (g.sourceRef && g.title) byRefTitle.set(`${g.sourceRef}#${g.title}`, g.id);
    }

    // 跳过同来源且标题已不在本次规划新标题集中的旧目标：视为被重命名，
    // 由新目标以新派生 id 上位，避免「旧标题残留 + 新标题」形成双条
    const newTitles = new Set(goals.map((g) => g.title));
    const merged = new Map<string, GoalItem>();
    // 【P1-6】统计被替换的旧目标。此前这一步完全静默：用户改一句笔记再跑规划，
    // 旧标题目标连同其完成度 / 日期 / 每日量一起消失，用户事后才发现进度没了。
    // 这里不阻断流程（替换是幂等重规划的既定语义），但必须让用户知情。
    let replaced = 0;
    let replacedWithProgress = 0;
    for (const g of existing) {
      if (g.sourceRef === sourceRef && g.title && !newTitles.has(g.title)) {
        replaced++;
        const hasProgress = (g.items ?? []).some(
          (it) =>
            (it.currentValue !== undefined && String(it.currentValue).trim() !== '') ||
            (it.percent ?? 0) > 0
        );
        if (hasProgress) replacedWithProgress++;
        continue;
      }
      if (g.id) merged.set(g.id, g);
    }

    // 最终防线：AI 写入的目标禁止包含 icon 字段（即使审阅弹窗误填入也剥离）
    const withRef = goals.map((g) => {
      const { icon: _icon, ...rest } = g as GoalItem & { icon?: unknown };
      void _icon;
      const ref: GoalItem = { ...rest, sourceRef };
      // 确定性 ID：同来源+同标题恒得同一 id → 重新规划原地更新而非追加重复；
      // 若该标题的旧随机 id 仍存在于库，则复用它（兼容历史目标）。
      const legacyId = byRefTitle.get(`${sourceRef}#${g.title}`);
      ref.id = legacyId ?? deriveStableGoalId(`${sourceRef}|${g.title}`);
      return ref;
    });
    for (const g of withRef) if (g.id) merged.set(g.id, g);
    const finalGoals = [...merged.values()];
    await storage.putGoals(finalGoals);

    // 失效索引清理：剔除“其全部 id 均已不在最终目标库”的陈旧 entry，避免索引无限增长。
    const finalIds = new Set(finalGoals.map((g) => g.id));
    for (const k of Object.keys(index)) {
      const ids = index[k];
      if (ids && ids.length > 0 && ids.every((id) => !finalIds.has(id))) {
        delete index[k];
      }
    }
    index[key] = withRef.map((g) => g.id);
    await storage.putPlansIndex(index);

    // 局部刷新常驻视图（host→webapp goals:changed）
    this.webapp.notifyGoalsChanged();

    // 【P1-6】把「替换了几个旧目标、其中几个带进度」摊给用户，不再静默吞掉进度
    if (replacedWithProgress > 0) {
      new Notice(
        `已写入 ${withRef.length} 个目标。⚠️ 替换了 ${replaced} 个同来源旧目标，` +
        `其中 ${replacedWithProgress} 个已有进度（未保留，如需保留请先手动调整标题）。`
      );
    } else if (replaced > 0) {
      new Notice(`已写入 ${withRef.length} 个目标（替换了 ${replaced} 个同来源旧目标）。`);
    } else {
      new Notice(`已写入 ${withRef.length} 个目标到「竹林修仙传」`);
    }
  }

  /** 把审阅后的目标追加写入目标库（零污染：existing + parsed）并更新幂等索引 */
  async writeAiGoals(
    file: TFile,
    content: string,
    goals: GoalItem[]
  ): Promise<void> {
    // 笔记来源：以文件 vault 路径作为 sourceRef，复用核心合并逻辑。
    await this.mergeAndWriteGoals(file.path, content, goals);
  }

  /**
   * 外部联动入口（供「竹杖芒鞋」等插件调用）：把一段外部文本（如阅读中选中的金句）
   * 经大模型拆解为修行目标卡片，无需当前打开 Markdown 笔记。
   * 这是「金句 → 修行目标」跨插件联动的稳定契约方法。
   *
   * @param text 待拆解的原文（金句/段落）
   * @param opts.sourceLabel 来源展示名（如「竹杖芒鞋·金句」），仅用于规划台副标题
   * @param opts.sourceRef 来源标识（默认由 sourceLabel 推导），写入目标 sourceRef 用于溯源与幂等
   */
  async planExternalText(
    text: string,
    opts?: { sourceLabel?: string; sourceRef?: string }
  ): Promise<void> {
    const s = this.settings;
    if (!this.aiCredentialsReady()) return;
    const trimmed = (text ?? '').trim();
    if (!trimmed) {
      new Notice('传入文本为空，无法规划');
      return;
    }
    const plannerSettings: PlannerSettings = {
      aiApiKey: s.aiApiKey,
      aiBaseUrl: s.aiBaseUrl,
      aiModel: s.aiModel,
      aiDecomposeDepth: s.aiDecomposeDepth,
    };
    const sourceLabel = opts?.sourceLabel?.trim() || '外部文本';
    const sourceRef = opts?.sourceRef?.trim() || `external:${sourceLabel}`;
    void this.openPlanEditor({
      content: trimmed,
      scope: 'selection',
      settings: plannerSettings,
      subtitle: `以下目标基于「${sourceLabel}」中的文本拆解（非整篇笔记）。`,
      onConfirm: (finalGoals) => void this.mergeAndWriteGoals(sourceRef, trimmed, finalGoals),
    });
  }

  /**
   * AI 诊断 → 行动闭环：读目标 + 近 14 天数据 → AI 诊断（GoalDiagnoser）→
   * 只读报告（DiagnosisModal）→ 点「应用」→ 打开规划台（PlanEditorView）预填建议指令 →
   * 确认后写回目标库。编排逻辑在 runDiagnosis（纯函数），此处只注入真实依赖。
   */
  async aiDiagnose(): Promise<void> {
    if (!this.aiCredentialsReady()) return;
    const s = this.settings;
    const plannerSettings: PlannerSettings = {
      aiApiKey: s.aiApiKey,
      aiBaseUrl: s.aiBaseUrl,
      aiModel: s.aiModel,
      aiDecomposeDepth: s.aiDecomposeDepth,
    };
    const storage = new VaultStorage(this.app, this.settings.dataPath || 'bamboo-review');
    const progress = new DiagnosisProgressModal(this.app);
    progress.open();
    await runDiagnosis({
      aiEnabled: s.aiEnabled,
      plannerSettings,
      storage,
      diagnose,
      onPhase: (p, l) => progress.setPhase(p, l),
      openDiagnosis: (o) => {
        progress.close();
        new DiagnosisModal(this.app, o).open();
      },
      openApplyPreview: (o) => new SuggestionApplyModal(this.app, o).open(),
      openAgentic: (o) => void this.openPlanEditor(o),
      writeGoals: (g) => void this.writeDiagnosedGoals(g),
      notice: (m) => new Notice(m),
      recentDays: 14,
    });
    progress.close(); // 安全兜底：报告异常未打开时也关闭
  }

  /**
   * 实时战略复盘总览（供竹杖芒鞋侧栏 / 阅读抽屉消费）。
   * 零 AI、纯计算、确定性：每次调用重读 vault 的 goals.json + 每日执行数据并即时核算，
   * 即竹杖芒鞋「一键重新诊断」的底层实现。未安装目标数据或无目标时返回 null。
   */
  async getStrategyOverview(): Promise<StrategyOverview | null> {
    const storage = new VaultStorage(this.app, this.settings.dataPath || 'bamboo-review');
    const all = await storage.getGoals();
    if (!all || all.length === 0) return null;

    // 与 webapp「综合健康分」环一致：已归档目标不参与整体健康分核算
    const goals = all.filter((g) => !g.archived);
    if (goals.length === 0) return null;

    // 【口径对齐】只把最近 STAGNATION_WINDOW(60) 天喂给 buildCache。
    // 前端 GoalHealthScore._buildDataCache 同样只回看 60 天，宿主 AI 诊断链路
    // （runDiagnosis）传的也是 60 天窗口。若此处用全历史：
    //   · 老目标在 60 天窗口外有过活动 → 宿主判定 everActive=true「不停滞」，
    //     前端降级计算判定 everActive=false「停滞」→ 同一目标两个分数；
    //   · buildCache 需遍历 vault 里全部日记，随使用年限线性变慢。
    // 统一到 60 天后三方同源，且缓存构建成本恒定。
    const today = new Date();
    const windowStart = new Date(today);
    windowStart.setDate(windowStart.getDate() - (TUNING.STAGNATION_WINDOW - 1));
    const windowKey = (d: Date): string => {
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    };
    const floorKey = windowKey(windowStart);
    // 读取面同样按窗口收窄：先 list 拿到日期键（不读内容），只把落在窗口内的文件发起读取，
    // 而不是像 getAllDays 那样全量读完再由调用方丢弃。结果集等价，老 vault 收益最大。
    const daysMap = await storage.getDaysSince(floorKey);
    const days = Object.values(daysMap);
    const windowedDays = days.filter((d) => {
      const k = (d as unknown as { date?: string })?.date;
      return typeof k === 'string' && k >= floorKey;
    });
    const cache = buildCache(goals, windowedDays);

    return buildStrategyOverview(goals, cache, today);
  }

  /**
   * 当前修行境界（供竹杖芒鞋侧栏常驻展示）。
   * 由「已完成目标数」经纯函数映射出境界层/称号，零 AI、确定性。
   * 即使无任何目标，亦返回「凡尘·第1层」（与 webapp 境界体系一致）；
   * 仅当无法读取目标数据（如竹林未启用）时返回 null。
   */
  async getCultivationRealm(): Promise<CultivationRealm | null> {
    const storage = new VaultStorage(this.app, this.settings.dataPath || 'bamboo-review');
    const goals = (await storage.getGoals()) ?? [];
    const toN = (v: unknown): number =>
      typeof v === 'number' ? v : parseFloat(String(v ?? '')) || 0;
    const completedGoals = goals.filter((g: GoalItem) => toN(g.progress) >= 100).length;
    return toCultivationRealm(completedGoals);
  }

  /**
   * 当前竹币余额（供竹杖芒鞋侧栏常驻展示）。
   * 读取 VaultStorage 的 balance 设置项（与 webapp WalletService 持久化落点一致）。
   * 未设置时返回 0（而非 null），使展示端无需区分「未启用」与「0 余额」。
   */
  async getBambooCoinBalance(): Promise<number | null> {
    const storage = new VaultStorage(this.app, this.settings.dataPath || 'bamboo-review');
    const raw = await storage.getSetting('balance');
    if (raw == null) return 0;
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(n) ? n : 0;
  }

  /**
   * 当前「可用竹币余额」（供竹杖芒鞋侧栏常驻展示，与 webapp 商店界面口径对齐）。
   * 可用余额 = 总额 balance − 今日收入（今日收入次日才可用，界面标注为「冻结」）。
   * 逻辑与 webapp WalletService.getAvailableBalance() 保持一致，避免两侧漂移。
   * 未启用 / 无余额设置时返回 0。
   */
  async getBambooCoinAvailableBalance(): Promise<number | null> {
    const storage = new VaultStorage(this.app, this.settings.dataPath || 'bamboo-review');
    const raw = await storage.getSetting('balance');
    const total = raw == null ? 0 : typeof raw === 'number' ? raw : Number(raw);
    const income = await storage.getIncomeHistory();
    const today = new Date().toDateString();
    const todayEarnings = ((income?.records) ?? []).reduce((sum: number, r) => {
      const d = r.date;
      if (d == null) return sum;
      try {
        return new Date(String(d)).toDateString() === today
          ? sum + (Number(r.amount) || 0)
          : sum;
      } catch {
        return sum;
      }
    }, 0);
    const available = total - todayEarnings;
    return Number.isFinite(available) ? Math.max(0, parseFloat(available.toFixed(2))) : 0;
  }

  /** 诊断建议应用后的落库：写 goals.json + 刷新常驻视图（不碰幂等索引/ sourceRef） */
  private async writeDiagnosedGoals(goals: GoalItem[]): Promise<void> {
    const storage = new VaultStorage(this.app, this.settings.dataPath || 'bamboo-review');
    await storage.putGoals(goals);
    this.webapp.notifyGoalsChanged();
    new Notice(`已写入 ${goals.length} 个目标（应用 AI 诊断建议）`);
  }

  /**
   * 战略复盘面板「用 AI 改进」入口：webapp 健康分详情点按钮 → postMessage(app:aiImproveGoal)
   * → AppAPI.onAiImproveGoal → 此处。复用诊断闭环的规划台预填 + 落库链路。
   */
  async requestAiImprove(p: { goalId: string; title?: string; hints?: string }): Promise<void> {
    const s = this.settings;
    if (!this.aiCredentialsReady()) return;
    const storage = new VaultStorage(this.app, this.settings.dataPath || 'bamboo-review');
    const goals = await storage.getGoals();
    if (goals.length === 0) {
      new Notice('你还没有目标，先跑一次 AI 规划');
      return;
    }
    const goal = goals.find((g) => g.id === p.goalId) ?? goals.find((g) => g.title === p.title);
    if (!goal) {
      new Notice('未在目标库中找到该目标，可能它已被删除');
      return;
    }

    const plannerSettings: PlannerSettings = {
      aiApiKey: s.aiApiKey,
      aiBaseUrl: s.aiBaseUrl,
      aiModel: s.aiModel,
      aiDecomposeDepth: s.aiDecomposeDepth,
    };
    const hintsLine = p.hints
      ? p.hints
      : '（无具体提示，请结合该目标当前子项与进度自行诊断并改进）';
    const instruction =
      `请根据以下健康分诊断，优化目标「${goal.title}」：\n${hintsLine}\n` +
      '要求：保持量化铁律（纯数字 dailyMin、日颗粒度、可数代理指标），只做必要的增删改。';

    void this.openPlanEditor({
      content: '',
      scope: 'note',
      goals,
      initialInstruction: instruction,
      settings: plannerSettings,
      subtitle: `AI 改进 · ${goal.title}`,
      onConfirm: (g) => void this.writeDiagnosedGoals(g),
    });
  }

  /** 打开「AI 规划台」中央窗口（复用已有标签页，否则新建）并挂载给定 opts */
  private pendingPlanOpts?: AgenticPlanOptions;

  async openPlanEditor(opts: AgenticPlanOptions): Promise<void> {
    const { workspace } = this.app;
    const leaves = workspace.getLeavesOfType(VIEW_TYPE_PLAN_EDITOR);
    if (leaves.length > 0) {
      const view = leaves[0].view as PlanEditorView;
      await view.reload(opts);
      await workspace.revealLeaf(leaves[0]);
      return;
    }
    const leaf = workspace.getLeaf(false);
    this.pendingPlanOpts = opts;
    await leaf.setViewState({ type: VIEW_TYPE_PLAN_EDITOR, active: true });
    // 消费后立即清理，避免遗留值被后续重启工厂误用（也无法跨重启保留）
    this.pendingPlanOpts = undefined;
    await workspace.revealLeaf(leaf);
  }

  /** 命令面板：直接打开规划台编辑当前目标库（不依赖笔记，随时可调用） */
  private async openPlanEditorForGoals(): Promise<void> {
    const s = this.settings;
    if (!this.aiCredentialsReady()) return;
    const storage = new VaultStorage(this.app, this.settings.dataPath || 'bamboo-review');
    const allGoals = await storage.getGoals();
    // 归档目标不进规划台编辑（避免误改/误删）；但写回时必须并回，否则 putGoals 整体覆盖会丢失它们
    const activeGoals = allGoals.filter((g) => !g.archived);
    const archivedGoals = allGoals.filter((g) => g.archived);
    if (activeGoals.length === 0) {
      new Notice(
        archivedGoals.length > 0
          ? '当前没有活跃目标（目标都已归档），无需编辑。'
          : '你还没有目标，先跑一次 AI 规划',
      );
      return;
    }
    const plannerSettings: PlannerSettings = {
      aiApiKey: s.aiApiKey,
      aiBaseUrl: s.aiBaseUrl,
      aiModel: s.aiModel,
      aiDecomposeDepth: s.aiDecomposeDepth,
    };
    await this.openPlanEditor({
      content: '',
      scope: 'note',
      settings: plannerSettings,
      goals: activeGoals,
      subtitle: '正在编辑你当前的目标库，可直接改或用自然语言让我调整。',
      onConfirm: (finalGoals) =>
        void this.writeDiagnosedGoals([...finalGoals, ...archivedGoals]),
    });
  }

  /** 激活或创建复盘视图 */
  async activateView(): Promise<void> {
    const { workspace } = this.app;

    let leaf: WorkspaceLeaf | null = null;
    const leaves = workspace.getLeavesOfType(VIEW_TYPE_DAILY_REVIEW);

    if (leaves.length > 0) {
      leaf = leaves[0];
      if (Platform.isMobile) {
        // 移动端强制中央视图：若现有面板落在侧栏（右/左），先拆掉再在中央重建，
        // 否则核心布局恢复会把旧右栏 leaf 直接带回来，永远停在右侧栏。
        const root = leaf.getRoot();
        if (root === workspace.rightSplit || root === workspace.leftSplit) {
          leaf.detach();
          leaf = null;
        }
      }
    }

    if (!leaf) {
      if (Platform.isMobile) {
        // 移动端：默认打开在中央视图（主编辑区），而非右侧栏
        leaf = workspace.getLeaf(false);
        await leaf.setViewState({
          type: VIEW_TYPE_DAILY_REVIEW,
          active: true,
        });
      } else {
        // 创建新视图（默认落在右侧栏）
        const rightLeaf = workspace.getRightLeaf(false);
        if (!rightLeaf) return;
        leaf = rightLeaf;
        await leaf.setViewState({
          type: VIEW_TYPE_DAILY_REVIEW,
          active: true,
        });
        // 展开右栏并给面板一个舒适宽度。
        // 注意：setViewState 异步，视图真正挂载完成后右栏布局才稳定，
        // 必须等下一帧再读/写宽度，否则读到 0 或被框架 CSS 覆盖。
        const rightSplit = workspace.rightSplit as unknown as {
          containerEl: HTMLElement;
          expand(): void;
        };
        rightSplit.expand();
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            const el = rightSplit.containerEl;
            if (el.offsetWidth < 420) {
              el.setCssStyles({ width: '420px' });
            }
          });
        });
      }
    }

    if (leaf) {
      await workspace.revealLeaf(leaf);
    }
  }

  /** 激活或创建目标归档独立页 */
  async openArchive(): Promise<void> {
    const { workspace } = this.app;

    let leaf: WorkspaceLeaf | null = null;
    const leaves = workspace.getLeavesOfType(VIEW_TYPE_ARCHIVE);

    if (leaves.length > 0) {
      leaf = leaves[0];
    } else {
      leaf = workspace.getLeaf(false);
      await leaf.setViewState({
        type: VIEW_TYPE_ARCHIVE,
        active: true,
      });
    }

    if (leaf) {
      await workspace.revealLeaf(leaf);
    }
  }

  /** 激活或创建画中卷独立视图（独立中央页签，不影响日报） */
  async openScroll(feature?: string): Promise<void> {
    return this.openScrollAt('center', feature);
  }

  /** 激活或创建画中卷视图，并以左侧边栏（类似大纲面板）形态打开——百宝箱首个功能的默认入口
   *  使用 getLeftLeaf(false)：复用左侧栏现有位置作为标签页打开，不新建 split（避免上下分栏）。 */
  async openScrollLeftSidebar(feature?: string): Promise<void> {
    return this.openScrollAt('left', feature);
  }

  /** 把一篇笔记作为**快照**导入画布：打开/复用画中卷视图 → 读一次正文 → 推给 webapp。
   *  不做重新导入、不回写原笔记、不监听文件变更 —— 导入是拍照，不是链接。 */
  /** 公开给阅读视图：把炼化笔记作为快照导入画中卷写作档 */
  async importNoteToScroll(file: TFile): Promise<void> {
    // 必须落在「打字机」leaf 上：画中卷双意境（香道/打字机）共用 VIEW_TYPE_SCROLL，
    // 不指定 feature 会默认开香道，导入消息就送错了实例。已存在则复用（不重挂 iframe）。
    const typewriterLeaf = (): WorkspaceLeaf | null =>
      this.app.workspace.getLeavesOfType(VIEW_TYPE_SCROLL)
        .find((l) => (scrollLeafFeature(l) ?? 'incense') === 'typewriter') ?? null;
    let leaf = typewriterLeaf();
    if (!leaf) {
      await this.openScrollAt('center', 'typewriter');
      leaf = typewriterLeaf();
    } else {
      // 复用的 leaf 可能停在侧栏或非当前 tab：带到前台，否则导入了用户也看不见
      await this.app.workspace.revealLeaf(leaf);
    }
    const view = leaf && leaf.view instanceof ScrollView ? leaf.view : null;
    if (!view) {
      new Notice('画中卷视图未就绪');
      return;
    }
    let content = '';
    try {
      content = await this.app.vault.cachedRead(file);
    } catch {
      new Notice('读取笔记失败');
      return;
    }
    if (!content.trim()) {
      new Notice('这篇笔记是空的');
      return;
    }
    view.importNote({ path: file.path, title: file.basename, content });
  }

  /**
   * 把复盘面板拼好的「今日完成」汇总文本打印到画中卷便签档。
   * 复用 importNoteToScroll 的 leaf 定位：必须落在 typewriter leaf（画中卷双意境共用
   * VIEW_TYPE_SCROLL，不指定 feature 会默认开香道）；已存在则复用并带到前台。
   * 送达走 ScrollView.importDailyCompleted（带未 ready 排队，避免视图刚开时丢消息）。
   */
  /** 画中卷目标规划卡写入 goals.json 后，通知 app 主视图刷新（宿主视图经此转发） */
  notifyGoalsChanged(): void {
    this.webapp.notifyGoalsChanged();
  }

  async printDailyCompletedToScroll(text: string, receipt?: unknown): Promise<void> {
    const typewriterLeaf = (): WorkspaceLeaf | null =>
      this.app.workspace.getLeavesOfType(VIEW_TYPE_SCROLL)
        .find((l) => (scrollLeafFeature(l) ?? 'incense') === 'typewriter') ?? null;
    let leaf = typewriterLeaf();
    if (!leaf) {
      await this.openScrollAt('center', 'typewriter');
      leaf = typewriterLeaf();
    } else {
      await this.app.workspace.revealLeaf(leaf);
    }
    const view = leaf && leaf.view instanceof ScrollView ? leaf.view : null;
    if (!view) {
      new Notice('画中卷视图未就绪');
      return;
    }
    view.importDailyCompleted(text, receipt);
  }

  /**
   * 统一打开画中卷视图并停靠到指定位置（left/center/right）。
   * - center：中央新页签（getLeaf(true)，不抢占当前编辑笔记）
   * - left：左侧栏（getLeftLeaf，复用现有左栏 tab）
   * - right：右侧栏（getRightLeaf，必要时新建并展开给舒适宽度）
   * 移动端无侧栏，强制 center。打开后清理其它位置的残留实例，保证同一视图只出现一次。
   * 注：此入口只负责「打开到某位置」，不修改默认位置；默认位置由视图内移动按钮或设置面板写入。
   */
  async openScrollAt(loc: ScrollLocation, feature?: string, persistDefault = false): Promise<void> {
    ScrollView.pendingFeature = feature ?? null;
    ScrollView.pendingLocation = loc;
    const { workspace } = this.app;

    const existing = workspace.getLeavesOfType(VIEW_TYPE_SCROLL);

    // 双意境：同功能至多一个 leaf；异功能（香道/打字机）可并存。
    let incomingFeature: string = feature ?? 'incense';

    // 【复用·根因修复】悬浮菜单重复点击画中卷时，若已存在「同功能 + 同停靠位」的 leaf，
    // 直接复用它（不新建 leaf、不重挂 iframe），避免反复新建视图。
    // 仅当 feature 明确时按 feature 精确匹配（浮层选香道/打字机都带 feature）；
    // feature 不明确（如画布内移动）则跳过复用，走下方按位置创建/复用空位（保留移动语义）。
    let target: WorkspaceLeaf | null = null;
    let wasReused = false;
    if (feature) {
      const reuse = existing.find((l) => {
        const lf = scrollLeafFeature(l) ?? 'incense';
        const ll = scrollLeafLocation(l) ?? 'center';
        return lf === feature && ll === loc;
      }) ?? null;
      if (reuse) {
        target = reuse;
        wasReused = true;
      }
    }
    if (!target) {
      if (Platform.isMobile) {
        target = workspace.getLeaf(false);
      } else if (loc === 'left') {
        target = workspace.getLeftLeaf(false);
      } else if (loc === 'right') {
        target = workspace.getRightLeaf(false) || workspace.getRightLeaf(true);
      } else {
        target = workspace.getLeaf(true);
      }
    }
    if (!target) {
      new Notice('无法打开画中卷');
      return;
    }
    // feature 不明确时（如画布内移动），沿用即将复用的空位的旧功能，避免误覆盖
    if (!feature) {
      const tf = scrollLeafFeature(target);
      if (tf) incomingFeature = tf;
    }

    // 捕获「本次打开前」该 leaf 已挂载视图的功能：setViewState 会经 setState 立即把
    // _feature 改成 incomingFeature，故重载判定必须用「改之前」的旧值，否则已挂载视图换功能时
    //（同类型视图被复用、iframe 不重载）会判成「已一致」而漏掉 reloadWebapp，旧功能赖着不走。
    // instanceof 已把 target.view 窄化为 ScrollView，无需再断言
    const prevFeature = (target.view instanceof ScrollView) ? target.view.getFeature() : null;

    if (wasReused) {
      // 已挂载且功能/位置一致：仅把视图带到前台（选中其 tab），不重建、也不抢键盘焦点。
      // 注意用 revealLeaf 而非 setActiveLeaf({focus:true})：后者会把焦点抢进画中卷 iframe，
      // 导致主页（日报 iframe）失焦触发重渲染，表现为主页轻微跳动。revealLeaf 只在其容器内
      // 选中/展开并显示该 leaf，不移动全局键盘焦点，主页保持活跃、不跳。
      await workspace.revealLeaf(target);
    } else {
      // 【持久化·根因修复】把本 leaf 的功能与停靠位写入视图状态。
      // Obsidian 会把 leaf state 存进 workspace 布局并随重启恢复；而 ScrollView 的还原链是
      //   state.feature ?? ScrollView.pendingFeature(static，重启即 null) ?? 'incense'
      // 原先此处不带 state → 重启后必然回落默认香道，表现为「上次是打字机、重开变香道」。
      // 真正落盘靠的是 ScrollView 重写的 getState()（Obsidian 序列化的是它，而非此入参）。
      await target.setViewState({
        type: VIEW_TYPE_SCROLL,
        state: { feature: incomingFeature, location: loc },
        active: true,
      });
      await workspace.revealLeaf(target);
    }

    // 右侧栏需展开并给舒适宽度（同 activateView 右栏处理）
    if (loc === 'right' && !Platform.isMobile) {
      const rightSplit = workspace.rightSplit as unknown as {
        containerEl: HTMLElement;
        expand(): void;
      };
      rightSplit.expand();
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          const el = rightSplit.containerEl;
          if (el.offsetWidth < 420) el.setCssStyles({ width: '420px' });
        });
      });
    }

    // 功能注入是一次性的（iframe load 时 postMessage，webapp 侧为一次性 promise）。
    // 只有「已挂载视图、且打开前功能与本次不同」才需重载 webapp 让新功能在 load 时注入；
    // 全新 leaf（prevFeature=null）靠 load handler 注入即可，不必重载。
    const newView = target.view;
    if (prevFeature !== null && prevFeature !== incomingFeature && newView instanceof ScrollView) {
      // 条件里已有 newView instanceof ScrollView，此处已被窄化，无需断言
      await newView.reloadWebapp();
    }

    existing.forEach((l) => {
      if (l === target) return;
      const lf = scrollLeafFeature(l) ?? 'incense';
      if (lf === incomingFeature) l.detach();
    });

    // 画布内 3-dot 移动时记回默认位置（命令「展卷」打开不覆盖默认）
    if (persistDefault && this.settings.scrollDefaultLocation !== loc) {
      this.settings.scrollDefaultLocation = loc;
      await this.saveSettings();
    }
  }

  /** 打开模块视图，并以左侧边栏形态呈现（模块默认停靠位：类似大纲面板，不抢占编辑区）。
   *  使用 getLeftLeaf(false)：复用左侧栏现有位置作为标签页打开，不新建 split。 */
  async openModuleLeftSidebar(moduleId: string): Promise<void> {
    return this.openModuleAt('left', moduleId);
  }

  /**
   * 统一打开模块视图并停靠到指定位置（left/center/right）。
   * - left：左侧栏（getLeftLeaf，复用现有左栏 tab）—— 模块默认位
   * - center：中央新页签（getLeaf(true)，不抢占当前编辑笔记）
   * - right：右侧栏（getRightLeaf）
   * 移动端无侧栏，强制 center。
   *
   * 复用规则：同一模块已在任意位置打开 → 直接带到前台（revealLeaf），不重建、不重挂
   * iframe，避免反复新建视图；若目标 leaf 承载的是另一个模块 → 重载其 webapp，
   * 让新模块 id 在 iframe load 时注入（模块 id 注入是一次性的，换模块必须重载）。
   */
  async openModuleAt(loc: ScrollLocation, moduleId: string): Promise<void> {
    if (!moduleId) {
      new Notice('未指定要打开的模块');
      return;
    }
    // 并发守卫：本方法是 async，重入时两次调用都会走到「没找到已有 leaf」的分支，
    // 各自新建一个 leaf —— 直接表现为「点一次开出两个窗」。同模块已有请求在飞时
    // 复用它的 promise，保证「同一模块至多一个 leaf」不被并发击穿。
    const inFlight = this.openingModules.get(moduleId);
    if (inFlight) return inFlight;
    const task = this._openModuleAtInner(loc, moduleId).finally(() => {
      this.openingModules.delete(moduleId);
    });
    this.openingModules.set(moduleId, task);
    return task;
  }

  /** openModuleAt 的实际实现（已由并发守卫包裹，勿直接调用） */
  private async _openModuleAtInner(loc: ScrollLocation, moduleId: string): Promise<void> {
    ModuleView.pendingModuleId = moduleId;
    const { workspace } = this.app;

    const existing = workspace.getLeavesOfType(VIEW_TYPE_MODULE);

    const matchesModule = (l: WorkspaceLeaf): boolean => {
      const vs = l.getViewState() as { state?: { moduleId?: string } } | null;
      const st = vs?.state?.moduleId;
      if (typeof st === 'string' && st) return st === moduleId;
      return (l.view instanceof ModuleView) && l.view.getModuleId() === moduleId;
    };
    let target: WorkspaceLeaf | null = existing.find(matchesModule) ?? null;
    const wasReused = !!target;

    if (!target) {
      if (Platform.isMobile) {
        target = workspace.getLeaf(false);
      } else if (loc === 'left') {
        target = workspace.getLeftLeaf(false);
      } else if (loc === 'right') {
        target = workspace.getRightLeaf(false) || workspace.getRightLeaf(true);
      } else {
        target = workspace.getLeaf(true);
      }
    }
    if (!target) {
      new Notice('无法打开模块视图');
      return;
    }

    // 捕获「本次打开前」该 leaf 已挂载的模块：setViewState 会经 setState 立即把 _moduleId
    // 改成新值，故重载判定必须用改之前的旧值，否则换模块时会判成「已一致」而漏掉重载。
    const prevModuleId = (target.view instanceof ModuleView) ? target.view.getModuleId() : null;

    if (wasReused) {
      await workspace.revealLeaf(target);
    } else {
      await target.setViewState({
        type: VIEW_TYPE_MODULE,
        state: { moduleId },
        active: true,
      });
      await workspace.revealLeaf(target);
    }

    // 换模块（同 leaf 原挂别的模块）→ 重载 webapp 让新模块 id 在 load 时注入
    if (prevModuleId !== null && prevModuleId !== moduleId && target.view instanceof ModuleView) {
      await target.view.reloadWebapp();
    }
  }

  /**
   * 广播资料箱状态变更给所有模块 iframe：资料箱据此精准刷新该条目的状态与计数。
   * 只推消息、不写文件（文件已由阅读视图经 processFrontMatter 写入）。
   */
  broadcastDossierStatus(path: string, status: string): void {
    ThemeBridge.default.broadcastRaw('dossier:status-changed', { path, status });
  }

  /** 在宿主自建的竹杖芒鞋式阅读视图（中央 ItemView）打开文章；全程复用唯一阅读视图，不新建 tab */
  async openReaderView(path: string, source?: string): Promise<void> {
    const { workspace } = this.app;
    BambooReaderView.pendingPath = path;
    BambooReaderView.pendingSource = source || null;
    const leaves = workspace.getLeavesOfType(VIEW_TYPE_BAMBOO_READER);
    // 复用唯一的阅读视图 leaf：跨文章仅切换内容（setState），不新增 tab
    const existing = leaves[0];
    if (existing) {
      await existing.setViewState({ type: VIEW_TYPE_BAMBOO_READER, active: true, state: { path, source: source || null } });
      await workspace.revealLeaf(existing);
      return;
    }
    const target = workspace.getLeaf('tab');
    await target.setViewState({ type: VIEW_TYPE_BAMBOO_READER, active: true, state: { path, source: source || null } });
    await workspace.revealLeaf(target);
  }

  /** 加载设置（官方论坛 1.16.2 loadData() 陷阱防护 + 自动从安全副本恢复：
   *  null = 首次运行可安全用默认值；undefined = 读取失败/超时/锁文件/非法 JSON，
   *  先从 bamboo-review/_settings_safe.json 自动恢复并回写 data.json，恢复不了才暂停保存）。 */
  async loadSettings(): Promise<void> {
    const { settings, loadFailed } = resolveLoadedSettings(
      await this.loadData(), DEFAULT_SETTINGS as BambooReviewSettings
    );
    this.settings = settings;
    if (loadFailed) {
      if (await this.recoverSettingsFromSafeCopy()) {
        this._settingsLoadFailed = false;
        new Notice('已自动恢复上次保存的设置');
      } else {
        this._settingsLoadFailed = true;
        // 即便 data.json 不可读，也尽量从安全副本找回自定义 dataPath，
        // 让自动恢复器与快照器仍对准真实数据目录（只取路径，不恢复其余设置）。
        const safe = await readSettingsSafeCopy(
          this.settingsStorage('bamboo-review'), 'bamboo-review/_settings_safe.json'
        );
        const dataPath = resolveDataPathFromSafeCopy(safe);
        if (dataPath) this.settings.dataPath = dataPath;
        new Notice('刚才读取设置遇到问题，已保护原有内容不被覆盖，下次打开会自动重试。');
      }
      return;
    }
    this._settingsLoadFailed = false;
    void this.writeSettingsSafeCopy();
    // 把上一版「散装键」（旧 bamboo-review/settings.json）一次性归一到原生设置 —— 开机即迁移，
    // 不再依赖「用户打开某个设置页」（资源/数据/导出/外观三链路的旧值都靠这里兜底）。
    try {
      if (await normalizeLegacySettings(this.app, this.settings)) await this.saveSettings();
    } catch { /* 无 settings.json 或读取失败：不影响启动，用默认值即可 */ }
  }

  /** 设置安全副本路径（放数据目录下，不直接读写 .obsidian/plugins/.../data.json）。
   *  自定义 dataPath 时同时写默认目录与自定义目录：loadData 失败时 settings 回落默认值，
   *  仅凭默认路径找不到自定义目录下的副本，双写保证自愈总能命中。 */
  private settingsSafeCopyPaths(): string[] {
    const bases = ['bamboo-review', this.settings.dataPath || 'bamboo-review'];
    return Array.from(new Set(bases)).map((d) => `${d}/_settings_safe.json`);
  }

  private settingsStorage(base?: string): VaultStorage {
    return new VaultStorage(this.app, base || this.settings.dataPath || 'bamboo-review');
  }

  private async writeSettingsSafeCopy(): Promise<void> {
    for (const p of this.settingsSafeCopyPaths()) {
      const base = p.slice(0, p.lastIndexOf('/'));
      await writeSettingsSafeCopy(this.settingsStorage(base), p, this.settings);
    }
  }

  private async recoverSettingsFromSafeCopy(): Promise<boolean> {
    for (const p of this.settingsSafeCopyPaths()) {
      const base = p.slice(0, p.lastIndexOf('/'));
      const saved = await readSettingsSafeCopy(this.settingsStorage(base), p);
      if (!saved) continue;
      try {
        this.settings = resolveLoadedSettings(saved, DEFAULT_SETTINGS as BambooReviewSettings).settings;
        await this.saveData(this.settings);
        return true;
      } catch { /* 继续试下一个候选 */ }
    }
    return false;
  }

  /** 关键写盘后触发轻量快照检查（3 秒节流 + 1.5 秒合帧；VaultBackup 内容哈希去重保证不做无谓复制） */
  private triggerBackupSoon(): void {
    if (!this._backup) return;
    const now = Date.now();
    if (now - this._lastBackupTrigger < 3000) return;
    this._lastBackupTrigger = now;
    if (this._backupTimer !== null) window.clearTimeout(this._backupTimer);
    this._backupTimer = window.setTimeout(() => {
      this._backupTimer = null;
      void this._backup?.run();
    }, 1500);
  }

  /** 保存设置（读失败守卫生效时绝不落盘，避免默认值覆盖真实数据） */
  async saveSettings(): Promise<void> {
    if (this._settingsLoadFailed) {
      new Notice('刚才读取设置遇到问题，已保护原有内容，下次打开会自动重试。');
      return;
    }
    await this.saveData(this.settings);
    void this.writeSettingsSafeCopy();
  }
}
