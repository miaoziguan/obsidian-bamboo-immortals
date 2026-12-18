import { ItemView, WorkspaceLeaf, EventRef, Notice } from 'obsidian';
import type { BambooReviewSettings } from '../settings/PluginSettings';
import { AppHost } from '../host/AppHost';
import { AppAPI } from '../host/AppAPI';
import type { StrategyOverview } from '../ai/strategyOverview';
import type { CultivationRealm } from '../cultivation';
import type BambooReviewPlugin from '../../main';

export const VIEW_TYPE_DAILY_REVIEW = 'bamboo-immortals';

/**
 * DailyReviewView - 主视图
 *
 * 职责：
 * 1. 创建 iframe（blob URL）承载 webapp
 * 2. 管理 AppHost / AppAPI 生命周期
 * 3. 监听 Obsidian 主题变化并同步
 */
export class DailyReviewView extends ItemView {
  private pluginDir: string;
  private plugin: unknown;
  private settings: BambooReviewSettings;
  private saveSettings: () => Promise<void>;

  private appHost: AppHost | null = null;
  private appAPI: AppAPI | null = null;
  private iframe: HTMLIFrameElement | null = null;
  private cssChangeRef: EventRef | null = null;
  /** 从侧边栏移到中央后待恢复的布局模式（重建视图后 app:ready 带回 webapp） */
  private pendingLayoutMode: string | null = null;
  /** 视图是否由系统从侧边栏移到中央（恢复纵向时据此决定是否移回右栏） */
  private cameFromSidebar = false;
  /** 重入保护：一次移动流程未结束时忽略后续移动请求（快速连点会并发重建 → 交接悬挂/双面板） */
  private _movingToCenter = false;

  /**
   * 恢复纵向 / 进入看板：Obsidian 没有「移动 leaf 而不重建视图」的官方 API，故切换只能
   * getLeaf/setRightLeaf + setViewState + detach 旧 leaf（新 webview 必然重新加载）。
   * 方案 1：不做隐藏/预热/握手，直接 setViewState 激活新视图并 detach 旧视图，换取代码最简；
   * 代价是冷加载时新视图先 blank 再填充（极短闪），热路径几乎无感。
   */

  constructor(
    leaf: WorkspaceLeaf,
    pluginDir: string,
    _plugin: unknown,
    settings: BambooReviewSettings,
    saveSettings: () => Promise<void>
  ) {
    super(leaf);
    this.pluginDir = pluginDir;
    this.plugin = _plugin;
    this.settings = settings;
    this.saveSettings = saveSettings;
  }

  getViewType(): string {
    return VIEW_TYPE_DAILY_REVIEW;
  }

  getDisplayText(): string {
    return '竹林修仙传';
  }

  getIcon(): string {
    return 'leaf';
  }

  /** 视图状态持久化：重建（侧边栏↔中央）时恢复布局模式与来源标记。
   *
   * cameFromSidebar 必须随 workspace 布局跨重启持久化：这是「回到来处」的设计意图——
   * 面板因多列布局从右栏移到中央后，无论是否重启，退出多列（恢复纵向）都应回到右栏。
   * setState 对其只增不减也是有意为之：一旦确认来自侧栏，该事实就不再被清掉。
   */
  getState(): Record<string, unknown> {
    return {
      pendingLayoutMode: this.pendingLayoutMode ?? null,
      cameFromSidebar: this.cameFromSidebar || false,
    };
  }

  async setState(state: Record<string, unknown>): Promise<void> {
    if (state && typeof state === 'object') {
      if (typeof state.pendingLayoutMode === 'string') {
        this.pendingLayoutMode = state.pendingLayoutMode;
      }
      if (state.cameFromSidebar) {
        this.cameFromSidebar = true;
      }
    }
  }

  async onOpen(): Promise<void> {
    // 持久化「面板开着」标记：插件热更新被核心 detach 后，新实例据此自动恢复面板
    this.settings.reviewViewOpen = true;
    void this.saveSettings();

    // 从侧边栏移到中央的重建视图：待恢复的布局模式与来源标记已由 getState/setState
    // 在 setViewState 时被 Obsidian 自动回调恢复，此处无需再做任何处理。

    const container: HTMLElement = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass('bamboo-review-container');

    if (!this.pluginDir) {
      container.createDiv({
        text: '竹林修仙传: 无法定位插件目录',
        cls: 'bamboo-review-error',
      });
      return;
    }

    // 初始化 AppAPI（通信层）
    this.appAPI = new AppAPI(
      this.app,
      this.settings,
      this.saveSettings,
      this.settings.noisePath || '',
      this.app.vault.configDir,
      (this.plugin as BambooReviewPlugin).license
    );
    await this.appAPI.ensureStructure();

    // 激活成功（webapp 遮罩内输入激活码并经宿主校验通过）→ webapp 侧 licenseGate.js 会自行移除遮罩并解锁
    this.appAPI.onLicenseActivated = () => {
      new Notice('竹林修仙传：激活成功，全部功能已解锁 🎋', 4000);
    };

    // 视图是否在主工作区（中央）：webapp 进入横向/看板模式时据此决定是否请求移动。
    // 用 leaf 容器是否位于左右侧边栏（Obsidian 固定布局类）判定，稳定可靠。
    this.appAPI.cameFromSidebar = () => !!this.cameFromSidebar;
    this.appAPI.isMainLeaf = () => {
      try {
        // 用公开 API 判定：leaf 所属 root 只要不是左右侧栏，就算「在主工作区」。
        // 旧实现依赖 Obsidian 内部类名（.mod-left-split/.mod-right-split），改版即失效。
        const ws = this.app.workspace as unknown as { leftSplit?: unknown; rightSplit?: unknown };
        const root = this.leaf.getRoot();
        if (!root) return true;
        return root !== ws.leftSplit && root !== ws.rightSplit;
      } catch {
        return true;
      }
    };

    // 侧边栏点横向/看板 → 移动到主工作区。
    // 注意：Obsidian 没有「移动 leaf 而不重建视图」的 API（moveLeaf / moveLeafToSplit 均不存在），
    // 实现上必然是 getLeaf(true) + setViewState + detach 旧 leaf（重建 webview）。
    // 因此切换必然有一次 webview 重载（冷加载先 blank 再填充）；方案 1 不做预热握手，
    // 直接揭示新视图、换取代码最简，见 moveViewToCenter。
    this.appAPI.moveToCenter = (_mode?: string) => {
      const isMain = this.appAPI?.isMainLeaf?.() ?? true;
      // 已在主工作区（中央）：无需移动
      if (isMain) return;
      // 返回 promise：宿主直接重建并揭示新视图后即回复 webapp（方案 1 不做预热握手）。
      // 折叠右侧栏不依赖这个回执（旧 webview 会被销毁、回执收不到），改走 layout:revealed。
      // 横向模式已移除：多列只有看板。
      return this.moveViewToCenter('kanban');
    };
    // 重建视图（侧边栏移中央）后，webapp app:ready 时带回待恢复的布局模式
    this.appAPI.getPendingLayoutMode = () => {
      const m = this.pendingLayoutMode;
      // 一次性消费：取走后清空，避免后续重载重复恢复
      this.pendingLayoutMode = null;
      return m;
    };
    // 恢复纵向 → 移回右侧栏（仅当视图由系统从侧栏移来）
    this.appAPI.moveToSidebar = () => {
      if (!this.cameFromSidebar) return;
      void this.moveViewToSidebar();
    };
    // 进入横向/看板多列模式 → 折叠 Obsidian 右侧栏，为多列布局腾出横向宽度。
    // rightSplit 未声明于 d.ts（运行时 API），故做类型断言 + 功能检测；
    // 移动端/旧版无 rightSplit 时静默跳过，不阻塞布局切换。
    this.appAPI.collapseRightSidebar = () => {
      try {
        const ws = this.app.workspace as unknown as {
          rightSplit?: { collapse?: () => void; collapsed?: boolean };
        };
        const rs = ws?.rightSplit;
        if (!rs || typeof rs.collapse !== 'function') return false;
        const wasCollapsed = !!rs.collapsed;
        rs.collapse();
        return wasCollapsed;
      } catch {
        /* 折叠失败不影响布局切换 */
        return false;
      }
    };
    // 恢复纵向 → 展开右侧栏（仅当此前由本插件折叠时调用，见 LayoutMode._collapsedRightSidebar）
    this.appAPI.expandRightSidebar = () => {
      try {
        const ws = this.app.workspace as unknown as {
          rightSplit?: { expand?: () => void };
        };
        const rs = ws?.rightSplit;
        if (rs && typeof rs.expand === 'function') rs.expand();
      } catch {
        /* 展开失败不影响布局切换 */
      }
    };

    // 战略复盘面板「用 AI 改进」入口：webapp 健康分详情 → 插件 Agentic 编辑链路
    this.appAPI.onAiImproveGoal = (payload) => {
      const plugin = this.plugin as
        | { requestAiImprove?: (p: typeof payload) => void }
        | undefined;
      plugin?.requestAiImprove?.(payload);
    };

    // 目标归档入口：webapp 目标地图 → 插件打开归档独立页
    this.appAPI.onOpenArchive = () => {
      const plugin = this.plugin as { openArchive?: () => Promise<void> } | undefined;
      void plugin?.openArchive?.();
    };

    // 画中卷入口：webapp FAB → 插件打开画中卷独立中央视图（不影响日报）
    this.appAPI.onOpenScroll = (feature) => {
      const plugin = this.plugin as { openScroll?: (f?: string) => Promise<void> } | undefined;
      void plugin?.openScroll?.(feature);
    };

    // 画中卷入口：点击画中卷默认以左侧边栏形态打开（百宝箱首个功能）
    this.appAPI.onOpenScrollLeftSidebar = (feature) => {
      const plugin = this.plugin as { openScrollLeftSidebar?: (f?: string) => Promise<void> } | undefined;
      void plugin?.openScrollLeftSidebar?.(feature);
    };

    // 画中卷位置切换：画布内 3-dot 控件 → 插件 openScrollAt（persist=true 记回默认位置）
    this.appAPI.onMoveScroll = (location) => {
      const plugin = this.plugin as { openScrollAt?: (loc: string, feature?: string, persist?: boolean) => Promise<void> } | undefined;
      void plugin?.openScrollAt?.(location ?? 'center', undefined, true);
    };

    // 打印今日完成：webapp 复盘面板点打印 → 插件把凭据送到画中卷便签档出一张专属小票卡。
    this.appAPI.onPrintDailyCompleted = (text, receipt) => {
      const plugin = this.plugin as
        | { printDailyCompletedToScroll?: (t: string, r?: unknown) => Promise<void> }
        | undefined;
      void plugin?.printDailyCompletedToScroll?.(text, receipt);
    };

    // 竹林模块入口：webapp 悬浮菜单的模块按钮 → 插件打开该模块的宿主视图。
    // 模块按需下载、代码不在主 bundle 内，故此处只转发模块 id（视图侧再经 module:load 取代码）。
    this.appAPI.onOpenModule = (moduleId, location) => {
      const plugin = this.plugin as
        | { openModuleAt?: (loc: string, moduleId: string) => Promise<void> }
        | undefined;
      void plugin?.openModuleAt?.(location ?? 'left', moduleId);
    };

    // 健康分单一数据源：webapp 通过 app:getHealthOverview 向插件请求权威健康快照，
    // 彻底消除插件(竹杖芒鞋)与前端(竹林修仙 webapp)各自计算导致的分数漂移。
    this.appAPI.setStrategyOverviewProvider(async () => {
      const plugin = this.plugin as
        | { getStrategyOverview?: () => Promise<StrategyOverview | null> }
        | undefined;
      return plugin?.getStrategyOverview ? plugin.getStrategyOverview() : null;
    });

    // 修行境界 / 竹币余额 / 可用竹币余额：同样以插件方法为单一数据源，经 AppAPI 暴露给 webapp 侧栏
    this.appAPI.setCultivationRealmProvider(async () => {
      const plugin = this.plugin as
        | { getCultivationRealm?: () => Promise<CultivationRealm | null> }
        | undefined;
      return plugin?.getCultivationRealm ? plugin.getCultivationRealm() : null;
    });
    this.appAPI.setBambooCoinBalanceProvider(async () => {
      const plugin = this.plugin as
        | { getBambooCoinBalance?: () => Promise<number | null> }
        | undefined;
      return plugin?.getBambooCoinBalance ? plugin.getBambooCoinBalance() : null;
    });
    this.appAPI.setBambooCoinAvailableBalanceProvider(async () => {
      const plugin = this.plugin as
        | { getBambooCoinAvailableBalance?: () => Promise<number | null> }
        | undefined;
      return plugin?.getBambooCoinAvailableBalance ? plugin.getBambooCoinAvailableBalance() : null;
    });

    // 扫描自定义主题
    const customThemes = await this.scanCustomThemes();
    this.appAPI.setCustomThemes(customThemes);

    // 创建 AppHost（版本守卫 + blob URL 构建都延迟到 _mountWebapp，避免阻塞 onOpen）
    const version = (this.plugin as { manifest?: { version?: string } } | undefined)?.manifest?.version ?? '';
    this.appHost = new AppHost(this.app, this.pluginDir, version);

    // 移动端视图片以「延迟视图(deferred view)」加载：onOpen 若被首次联网下载 webapp
    // 阻塞过久，会触发 Obsidian 的 "Failed to load deferred view Timeout" 直接抛弃视图，
    // 表现为永久卡在「加载中」。故把耗时挂载拆到独立异步方法，onOpen 用 void 触发后
    // 立即返回，延迟视图超时阈值内立起空容器；webapp 就绪后再填充 iframe（桌面同效）。
    void this._mountWebapp(container);
  }

  /**
   * 异步挂载 webapp：先立起 loading 容器、建立通信层，再 await buildBlobUrl
   * （首次安装/升级可能联网下载 1MB webapp.zip）拿到 blobUrl 并赋予 iframe.src。
   * 由 onOpen 以 void 调用，避免阻塞延迟视图加载超时。
   */
  private async _mountWebapp(container: HTMLElement): Promise<void> {
    const loadingEl = container.createDiv({
      text: '竹林修仙传加载中…',
      cls: 'bamboo-review-loading',
    });

    try {
      this.appAPI?.startListening();
      // 显式守卫取代非空断言：未初始化时抛可读错误（由下方 catch 渲染成提示），而非空指针崩溃
      const appHost = this.appHost;
      if (!appHost) throw new Error('AppHost 未初始化');
      const blobUrl = await appHost.buildBlobUrl();

      // 视图可能已在加载期间被关闭
      if (!container.isConnected) {
        loadingEl.remove();
        return;
      }

      // 先创建 iframe 并绑定通信层，再赋予 src —— 确保 webapp 启动发来的
      // app:ready 到达时 this.iframe 已就绪，避免 onMessage 因 source 校验不通过
      // 而丢弃握手（握手失败时 store 首屏会退化为空/离线数据，需重启才恢复）。
      this.iframe = container.createEl('iframe', {
        cls: 'bamboo-review-frame',
        attr: {
          allow: 'camera; microphone; clipboard-read; clipboard-write',
        },
      });
      this.appAPI?.bindIframe(this.iframe);
      loadingEl.remove();

      this.iframe.src = blobUrl;

      this.cssChangeRef = this.app.workspace.on('css-change', () => {
        this.appAPI?.onThemeChanged();
      });
    } catch (e) {
      loadingEl.remove();
      container.createDiv({
        text: `竹林修仙传加载失败: ${e instanceof Error ? e.message : '未知错误'}`,
        cls: 'bamboo-review-error',
      });
    }
  }


  /**
   * 把视图移动到中央工作区（方案 Y：重建视图 + 恢复布局模式）。
   * app.workspace.moveLeaf 运行时不存在，故用官方 API：
   * getLeaf(true)（中央新 leaf）→ setViewState(本视图，state 携带待恢复模式) → detach 旧 leaf。
   */
  private async moveViewToCenter(mode: string): Promise<void> {
    if (this._movingToCenter) return;   // 重入保护：上一次移动尚未结束，忽略连点
    this._movingToCenter = true;
    try {
      const ws = this.app.workspace;
      const isMain = this.leaf.getRoot() === ws.rootSplit;
      // 已在中央：原地切换，交给 webapp 的 _enter 在现有视图上做分列（不重建）
      if (isMain) return;

      // 侧栏 → 中央：Obsidian 无「移动 leaf 而不重建」的官方 API，只能重建。
      // 方案 1：直接建中央 leaf 并激活，随即 detach 旧侧栏 leaf；不做隐藏/预热/握手，
      // 换取代码最简。冷加载时新视图先 blank 再填充（极短闪），热路径几乎无感。
      const targetLeaf = ws.getLeaf(true);
      if (!targetLeaf) {
        new Notice('无法移动到中央工作区', 3000);
        return;
      }
      await targetLeaf.setViewState({
        type: VIEW_TYPE_DAILY_REVIEW,
        state: { pendingLayoutMode: mode, cameFromSidebar: true },
        active: false,
      });
      const newView = targetLeaf.view instanceof DailyReviewView ? targetLeaf.view : null;
      this.app.workspace.setActiveLeaf(targetLeaf, { focus: false });
      // 通知新面板「已揭示」→ 它自行折叠右侧栏（由新面板发起，避免提前藏旧面板）
      if (newView && typeof newView.notifyRevealed === 'function') newView.notifyRevealed();
      // 最后才关闭原侧边栏 leaf
      this.leaf.detach();
    } catch {
      new Notice('请将视图移至中央工作区以获得最佳横向布局体验', 3000);
    } finally {
      this._movingToCenter = false;
    }
  }

  /** 把视图移回右侧栏（方案 Y 反向：getRightLeaf + setViewState + detach 旧 leaf）。
   *  说明：Obsidian 没有「移动 leaf 而不重建视图」的公开 API，故恢复纵向必然重建 webview。
   *  方案 1：不做隐藏/预热/握手，直接激活侧栏新视图并 detach 旧中央 leaf，换取代码最简；
   *  冷加载时新视图先 blank 再填充（极短闪），可接受。 */
  private async moveViewToSidebar(): Promise<void> {
    if (this._movingToCenter) return;   // 与「移中央」互斥，避免两条重建路径交叉
    this._movingToCenter = true;
    try {
      const ws = this.app.workspace;
      const rightLeaf = ws.getRightLeaf(false) || ws.getRightLeaf(true);
      if (!rightLeaf) {
        new Notice('无法移动到右侧栏', 3000);
        return;
      }
      // 【自毁防护】getRightLeaf(false) 返回的是右栏「当前活动」leaf。
      // 若本视图此刻已经在右栏（典型：用户把它从中央手动拖回右栏后再点「恢复纵向」），
      // 它就是 this.leaf —— 此时 setViewState 是空操作，而紧随的 this.leaf.detach()
      // 会把面板整个关掉，表现为「点了一下恢复纵向，面板没了」。已在右栏则直接收工。
      if (rightLeaf === this.leaf) return;

      // 该 leaf 已承载本视图（复用实例，不会重新加载页面）：直接激活并收工。
      if (rightLeaf.view instanceof DailyReviewView) {
        await rightLeaf.setViewState({ type: VIEW_TYPE_DAILY_REVIEW, active: true });
        this.leaf.detach();
        return;
      }

      // 方案 1：直接激活侧栏新视图（不隐藏/预热），再 detach 旧中央 leaf。
      // 冷加载时新视图会先 blank 再填充（极短闪），可接受。
      await rightLeaf.setViewState({ type: VIEW_TYPE_DAILY_REVIEW, active: false });
      this.app.workspace.setActiveLeaf(rightLeaf, { focus: false });
      this.leaf.detach();
    } catch {
      // 移回侧栏失败：静默兜底
    } finally {
      this._movingToCenter = false;
    }
  }

  /** 通知本视图的 webapp：面板已被揭示（可见且已绘制）。
   *  新面板据此**自己**折叠右侧栏 —— 提前折叠会把尚未被接替的旧面板一起藏掉，出现空白闪烁；
   *  而由旧面板发起又因它将销毁而永远收不到回执。 */
  notifyRevealed(): void {
    this.appAPI?.pushRaw('app:revealed', {});
  }

  async onClose(): Promise<void> {
    // 注意：热更新（Obsidian 先调 onClose 后调插件 onunload）时，若在此清除
    // reviewViewOpen 标记，重载后会误判「面板没开过」而不恢复面板。
    // 因此 onClose 一律不清除标记；用户主动关闭由 main.ts 的 layout-change
    // 检测（延迟一帧避开热更新瞬时 detach）负责清除。

    // 清理主题监听
    if (this.cssChangeRef) {
      this.app.workspace.offref(this.cssChangeRef);
      this.cssChangeRef = null;
    }

    // 清理通信层：await 落盘回执再往下走 —— 下面紧接着就 iframe.remove()，
    // 不等的话「保存请求还在队列里、iframe 已被销毁」，最后一次编辑必丢。
    if (this.appAPI) {
      try { await this.appAPI.detach(); } catch { /* 兜底：detach 内部已有超时，不会卡死 */ }
    }
    this.appAPI = null;

    // 清理 blob URL
    this.appHost?.destroy();
    this.appHost = null;

    if (this.iframe) {
      this.iframe.remove();
      this.iframe = null;
    }
  }

  /** 接收来自插件的导航/操作指令 */
  sendCommand(type: string): void {
    if (!this.iframe?.contentWindow) return;
    this.iframe.contentWindow.postMessage(
      { type, id: 'cmd_' + Date.now() },
      '*'
    );
  }

  /** 扫描 Vault 中的自定义主题 */
  private async scanCustomThemes(): Promise<Array<{ name: string; code: string }>> {
    const themes: Array<{ name: string; code: string }> = [];
    const adapter = this.app.vault.adapter;

    // 候选目录：优先用户配置的 themePath；并兼容实际目录「竹林动效主题」
    // （复盘主题 → 动效主题 改名后的正确目录）与历史默认「竹林复盘主题」。
    // 一旦某个目录成功扫到主题即停止，避免后续候选覆盖已收集结果。
    // 这样即便 themePath 被旧默认值/手填错值残留，也能回退到真实目录，
    // 不会因单一目录不存在而让所有外部主题「加载失败」。
    const candidates: string[] = [];
    if (this.settings.themePath) candidates.push(this.settings.themePath);
    candidates.push('竹林动效主题', '竹林复盘主题');

    for (const themeDirName of candidates) {
      let themeDirFiles: string[];
      try {
        themeDirFiles = (await adapter.list(themeDirName)).files;
      } catch {
        continue; // 该候选目录不存在，尝试下一个
      }

      let found = false;
      for (const entry of themeDirFiles) {
        if (!entry.endsWith('.js')) continue;
        // Obsidian 的 DataAdapter.list 返回的 files 是完整相对路径（含目录前缀，
        // 如 竹林动效主题/绯梦飞行.js）；部分 adapter / 测试 mock 则返回纯文件名。
        // 统一归一化：用完整路径读取，用纯文件名（basename）作主题名——
        // 否则路径会被拼成「目录/目录/文件」导致读取失败，且带前缀的 name 会让
        // webapp 端 registerExternal 拼出的变量名含非法字符「/」而注册失败。
        const fileName = entry.includes('/') ? (entry.split('/').pop() || entry) : entry;
        const filePath = entry.includes('/') ? entry : `${themeDirName}/${entry}`;
        try {
          const code: string = await adapter.read(filePath);
          if (!code.includes('__bamboo_theme_')) {
            continue;
          }
          themes.push({ name: fileName.replace(/\.js$/, ''), code });
          found = true;
        } catch {
          // 读取失败跳过该主题
        }
      }
      if (found) break; // 已找到有效目录，停止后续候选
    }

    return themes;
  }
}
