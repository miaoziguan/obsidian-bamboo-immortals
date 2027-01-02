import { ItemView, WorkspaceLeaf, EventRef, Notice } from 'obsidian';
import type { BambooReviewSettings, ScrollLocation } from '../settings/PluginSettings';
import { ensureLegacyMarketPapers } from '../host/legacyPaperMigration';
import { AppHost } from '../host/AppHost';
import { AppAPI } from '../host/AppAPI';
import { createZenFrameFreezer, wrapSidebarAnimation, type SidebarSplit } from './zenFrameFreeze';
import type BambooReviewPlugin from '../../main';

export const VIEW_TYPE_SCROLL = 'bamboo-scroll';

/**
 * ScrollView - 画中卷独立视图
 *
 * 职责：
 * 1. 创建 iframe（blob URL）承载 webapp/scroll.html（仅画中卷的精简入口）
 * 2. 管理 AppHost / AppAPI 生命周期（存储 + 主题同步；画中卷消费 vault 文件，无需健康分等 provider）
 * 3. 监听 Obsidian 主题变化并同步
 *
 * 与 ArchiveView 同构，但入口为 scroll.html，且只暴露 file:* 协议所需的存储层。
 */
export class ScrollView extends ItemView {
  /** 功能选择器暂存的选型（'typewriter'/'incense' 等），由宿主 openScroll* 写入，拼入 iframe blob URL 的 #hash */
  static pendingFeature: string | null = null;
  /** 视图内移动按钮 / 打开入口写入的当前停靠位置，供 iframe 加载后广播给 webapp 切布局 */
  static pendingLocation: ScrollLocation | null = null;
  private pluginDir: string;
  private plugin: unknown;
  private settings: BambooReviewSettings;
  private saveSettings: () => Promise<void>;

  private appHost: AppHost | null = null;
  private appAPI: AppAPI | null = null;
  private iframe: HTMLIFrameElement | null = null;
  private cssChangeRef: EventRef | null = null;
  /** 本 leaf 所属功能（'incense' | 'typewriter'），per-leaf 存储以支持双 leaf 并存（替代原 static pendingFeature） */
  private _feature: string = 'incense';
  /** webapp 是否已完成 app:ready 握手（未 ready 时收到的导入请求先排队） */
  private _webReady = false;
  /** 等待送达 webapp 的笔记导入请求（快照：路径 / 标题 / 正文） */
  private _pendingImport: { path: string; title: string; content: string } | null = null;
  /** 等待送达 webapp 的「今日完成」打印请求（未 ready 时排队，避免视图刚开时丢消息） */
  private _pendingDailyPrint: { text: string; receipt?: unknown } | null = null;
  /** 本 leaf 当前停靠位置，per-leaf 存储（替代原 static pendingLocation） */
  private _location: ScrollLocation = 'center';
  /** 「一键全屏」进入前左右侧栏的折叠态（退出时按此恢复；null = 当前不在全屏态） */
  private _zenPrev: { left: boolean; right: boolean } | null = null;
  /** 原生侧栏 collapse/expand 钩子解绑函数（视图关闭时恢复原方法） */
  private _sidebarUnwraps: Array<() => void> = [];
  /** _toggleZen 正在驱动侧栏折叠：冻结/机身锁定/中心锚已由它负责，原生钩子不重复采样 */
  private _zenToggling = false;
  /** 「一键全屏」动画期冻结 iframe 尺寸：Obsidian 侧栏折叠是逐帧宽度动画，iframe 跟着逐帧
   *  resize 会让浏览器每帧重建 iframe 排版/光栅（实测 ~20ms/帧、16 帧 ~360ms），整段切换掉帧卡顿。
   *  冻结为当前像素尺寸、等容器宽度稳定后一次性解冻（一次 resize），动效顺滑。 */
  private readonly _zenFreezer = createZenFrameFreezer(
    {
      getIframe: () => this.iframe,
      getContainer: () => (this.containerEl.children[1] as HTMLElement | undefined) ?? null,
    },
    {
      // 退出全屏解冻后才解除机身宽度锁定：此时 iframe 已回到侧栏宽度，不会在展开动画中先变宽再弹回。
      // 解冻后（新尺寸已稳定）再让 webapp 按「世界中心点守恒」重算视野，避免内容相对新视口漂移。
      onThaw: () => {
        if (!this._isZenNow()) this._postZenFrameLock(false);
        this._postZenRecenter();
      },
    }
  );

  /** 通知 iframe 锁定/解除打字机机身宽度：全屏态保持进全屏前像素宽，不随容器变宽放大 */
  private _postZenFrameLock(locked: boolean): void {
    try {
      this.iframe?.contentWindow?.postMessage({ type: 'scroll:zen-frame', locked }, '*');
    } catch { /* iframe 未就绪忽略 */ }
  }

  /** 解冻后通知 webapp 用新容器尺寸重算视野（保持冻结前视口中心的世界点不动） */
  private _postZenRecenter(): void {
    try {
      this.iframe?.contentWindow?.postMessage({ type: 'scroll:zen-recenter' }, '*');
    } catch { /* iframe 未就绪忽略 */ }
  }

  /** 冻结瞬间记录中心点锚：供单栏折叠解冻后按新视口尺寸守恒（不发 scroll:zen-frame，不锁机身宽） */
  private _postZenCenterCapture(): void {
    try {
      this.iframe?.contentWindow?.postMessage({ type: 'scroll:zen-recenter', capture: true }, '*');
    } catch { /* iframe 未就绪忽略 */ }
  }

  /** 原生侧栏折叠/展开动画前冻结 iframe：单独折叠左栏同样只发生一次 resize，
   *  避免动画中途 .tw-case 触顶 max-width 触发 _observeScale 一次性切字号/方形态造成「闪一下」。 */
  private _bindSidebarFreeze(): void {
    const ws = this.app.workspace as unknown as { leftSplit?: SidebarSplit; rightSplit?: SidebarSplit };
    const before = () => {
      if (this._zenToggling) return;
      this._zenFreezer.freeze();
      this._postZenCenterCapture();
    };
    this._sidebarUnwraps = [
      wrapSidebarAnimation(ws?.leftSplit, before),
      wrapSidebarAnimation(ws?.rightSplit, before),
    ];
  }

  /**
   * 「一键全屏」：同时折叠 Obsidian 左右侧栏以最大化画面；再点一次恢复进入前的状态。
   * 退出时只展开「原本开着」的那一侧——不一律展开，避免把用户刻意收起的侧栏弹回来。
   * @returns 切换后是否处于全屏态（true = 已全屏，false = 已恢复）
   */
  private _toggleZen(): boolean {
    this._zenToggling = true;
    try { return this._toggleZenImpl(); }
    finally { this._zenToggling = false; }
  }

  private _toggleZenImpl(): boolean {
    const ws = this.app.workspace as unknown as {
      leftSplit?: { collapse?: () => void; expand?: () => void; collapsed?: boolean };
      rightSplit?: { collapse?: () => void; expand?: () => void; collapsed?: boolean };
    };
    const leftCollapsed = !!ws?.leftSplit?.collapsed;
    const rightCollapsed = !!ws?.rightSplit?.collapsed;

    // 退出全屏，命中以下任一即视为「当前处于全屏态」：
    //  ① 内存仍有进入前记录（覆盖正常「再点一次退出」，按记录只展开原本开着的侧栏）；
    //  ② 无记录但两侧此刻都已折叠 —— 对应两种隐性丢失场景：
    //     · 视图实例被重建（热重载 / layout-change 重建 leaf 都会让 _zenPrev 重置为 null）；
    //     · 用户经其它途径（Obsidian 原生/其它插件）手动收起了两侧栏。
    // 此分支兜底展开两侧（全屏退出本就该回到完整界面），避免「_zenPrev 丢失 → 误走进入分支
    // → 再折叠一次却无视觉变化」导致的「点了没反应」。
    if (this._zenPrev || (leftCollapsed && rightCollapsed)) {
      const prev = this._zenPrev ?? { left: false, right: false };
      this._zenPrev = null;
      // 先冻结 iframe 尺寸再启动侧栏展开动画（动画逐帧改宽度，iframe 不跟着逐帧 resize）
      this._zenFreezer.freeze();
      try {
        if (!prev.left) ws?.leftSplit?.expand?.();
        if (!prev.right) ws?.rightSplit?.expand?.();
      } catch {
        /* 展开失败不阻断 */
      }
      return false;
    }

    // 进入全屏：记录两侧原始折叠态 → 两侧都折叠
    this._zenPrev = { left: leftCollapsed, right: rightCollapsed };
    this._zenFreezer.freeze();
    // 机身保持进全屏前的像素宽，不随全屏容器变宽而放大（--tw-scale 与卡片字号不变）
    this._postZenFrameLock(true);
    try {
      ws?.leftSplit?.collapse?.();
      ws?.rightSplit?.collapse?.();
    } catch {
      /* 折叠失败不阻断，仍视为全屏态 */
    }
    return true;
  }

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
    return VIEW_TYPE_SCROLL;
  }

  getDisplayText(): string {
    return '画中卷';
  }

  getIcon(): string {
    return 'scroll';
  }

  /** 本 leaf 当前功能（'incense' | 'typewriter'）。
   *  功能注入是一次性的（iframe load 时由宿主 postMessage，webapp 侧为一次性 promise），
   *  故宿主若要把「已挂载」的视图换成别的功能，必须重载其 iframe（reloadWebapp），
   *  仅改视图状态不会生效（同类型视图会被复用、iframe 不重载）。 */
  getFeature(): string {
    return this._feature;
  }

  /** 持久化本 leaf 的功能/停靠位：Obsidian 序列化的是 view.getState()（而非 setViewState 入参），
   *  故必须重写，否则重启后 leaf 视图状态丢失 feature → 回落默认香道（即「打字机变香道」）。 */
  getState(): Record<string, unknown> {
    return { feature: this._feature, location: this._location };
  }

  /** 自 workspace 布局恢复（重启后 Obsidian 调它回填功能/位置），iframe 加载时据此注入。 */
  async setState(state: Record<string, unknown>): Promise<void> {
    if (state && typeof state === 'object') {
      if (typeof state.feature === 'string') this._feature = state.feature;
      if (typeof state.location === 'string') this._location = state.location as ScrollLocation;
    }
  }

  /** 解析本 leaf 的功能/停靠位：优先 leaf 视图状态（打开命令 / 三圆点移动写入，随 workspace
   *  布局持久化、重启后即由此还原），回退宿主 pending（同会话内命令打开写入）。 */
  /** 宿主 → webapp：把一篇笔记作为**快照**交给画布导入（只读一次，不改原笔记、不做同步）。
   *  webapp 未 ready 时先排队，等 app:ready 握手回来再送达 —— 否则「打开视图」与「推送」
   *  两个动作竞态，消息会静默丢掉，用户只看到点了没反应。 */
  importNote(payload: { path: string; title: string; content: string }): void {
    this._pendingImport = payload;
    this._flushPendingImport();
  }

  private _flushPendingImport(): void {
    if (!this._pendingImport || !this._webReady || !this.appAPI) return;
    this.appAPI.pushRaw('app:importNote', this._pendingImport);
    this._pendingImport = null;
  }

  /** host → webapp：把复盘面板拼好的「今日完成」汇总文本交给打字机出一卡（未 ready 则排队） */
  importDailyCompleted(text: string, receipt?: unknown): void {
    this._pendingDailyPrint = { text, receipt };
    this._flushPendingDailyPrint();
  }

  private _flushPendingDailyPrint(): void {
    if (this._pendingDailyPrint === null || !this._webReady || !this.appAPI) return;
    this.appAPI.pushRaw('app:renderDailyCompleted', this._pendingDailyPrint);
    this._pendingDailyPrint = null;
  }

  private _resolveScrollContext(): void {
    const vs = this.leaf.getViewState() as { state?: { feature?: string; location?: ScrollLocation } } | null;
    this._feature = vs?.state?.feature ?? ScrollView.pendingFeature ?? 'incense';
    this._location = vs?.state?.location ?? ScrollView.pendingLocation ?? 'center';
    // pending 是静态量、只服务「本次打开」，消费后立即清空：
    // 否则残留值会被后续重载或其它 leaf 误读（双 leaf 并存时尤其危险）。
    ScrollView.pendingFeature = null;
    ScrollView.pendingLocation = null;
  }

  /** 宿主的真实全屏态：左右侧栏都已折叠。用于让 webapp 按钮初始态与宿主侧栏态一致，
   *  避免「视图重建 / webapp 重载后按钮停在 off、侧栏实际折叠」造成的悖论
   *  （点 off 按钮按 UI 语义像「进入全屏」，宿主却依真实态退出）。 */
  private _isZenNow(): boolean {
    const wsZen = this.app.workspace as unknown as {
      leftSplit?: { collapsed?: boolean };
      rightSplit?: { collapsed?: boolean };
    };
    return !!(wsZen?.leftSplit?.collapsed && wsZen?.rightSplit?.collapsed);
  }

  /** 向 iframe 推送功能/停靠位/全屏态（load 完成时调用一次） */
  private _pushScrollContext(): void {
    const cw = this.iframe?.contentWindow;
    if (!cw) return;
    this._resolveScrollContext();
    cw.postMessage({ type: 'scroll:feature', feature: this._feature }, '*');
    cw.postMessage({ type: 'scroll:location', location: this._location }, '*');
    cw.postMessage({ type: 'scroll:zen', zen: this._isZenNow() }, '*');
    // 全屏态重载 webapp 时同样要保持机身锁定宽度
    this._postZenFrameLock(this._isZenNow());
  }

  async onOpen(): Promise<void> {
    const container: HTMLElement = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass('bamboo-scroll-container');
    this._bindSidebarFreeze();

    // 隐藏 Obsidian 视图自带的标题栏（「画中卷」+ < > 导航 + … 菜单）：
    // 画中卷是全屏沉浸式视图，这个面包屑导航栏没有实际用途（用户不会在画中卷里前后翻页），
    // 反而白白占掉约 36px 高度，压缩了 iframe 的可用空间。
    // 注意：.view-header 是 .view-content 的【兄弟】节点（同挂在 .workspace-leaf 下），
    // 不在 container 内部，故必须先上溯 parentElement 再 querySelector。
    // onOpen 时 header 可能尚未挂载，用 rAF 兜底重试一次，确保万无一失。
    const hideHeader = () => {
      const leafRoot = container.parentElement;
      const vh = leafRoot ? leafRoot.querySelector<HTMLElement>('.view-header') : null;
      // setCssStyles 而非直接写 style：符合 obsidianmd/no-static-styles-assignment
      if (vh) { vh.setCssStyles({ display: 'none' }); return true; }
      return false;
    };
    // window.requestAnimationFrame：弹出窗口（popout）中裸 rAF 指向的是主窗口，须显式取 window
    if (!hideHeader()) window.requestAnimationFrame(() => { hideHeader(); });

    if (!this.pluginDir) {
      container.createDiv({
        text: '竹林修仙传: 无法定位插件目录',
        cls: 'bamboo-review-error',
      });
      return;
    }

    // 初始化 AppAPI（通信层），并通过构造参数传入 3-dot 移动回调，避免被 esbuild 当死代码摇掉
    this.appAPI = this._createAppApi();
    const appAPI = this.appAPI;
    await appAPI.ensureStructure();

    // 原内置六款纸样已拆到素材市场：更新后首次打开画中卷时静默安装，
    // 必须在 iframe 挂载前完成，确保 _restoreInstalled 注入同名 CSS、既有便签无感恢复。
    // 网络失败不阻塞打开（不置完成标记，下次打开自动重试）。
    try {
      await ensureLegacyMarketPapers({
        settings: this.settings,
        saveSettings: this.saveSettings,
        writeText: (path, content) => appAPI.writeVaultTextAtomic(path, content),
      });
    } catch (e) {
      console.warn('[LegacyPapers] 更新后静默安装失败（不影响打开画中卷）:', e instanceof Error ? e.message : e);
    }

    // 创建 AppHost（版本守卫 + blob URL 构建）
    const version = (this.plugin as { manifest?: { version?: string } } | undefined)?.manifest?.version ?? '';
    this.appHost = new AppHost(this.app, this.pluginDir, version);

    // 同 ArchiveView：onOpen 用 void 触发异步挂载，避免延迟视图加载超时
    // 位置选择器（3-dot）已移入画布内（webapp scrollManager），故此处只挂载 iframe。
    void this._mountWebapp(container);
  }

  private async _mountWebapp(container: HTMLElement): Promise<void> {
    const loadingEl = container.createDiv({
      text: '画中卷加载中…',
      cls: 'bamboo-review-loading',
    });

    // 让 iframe 占满侧边栏/面板容器高度，否则内容会按高度塌陷，
    // 寻呼机被挤在顶部无法落底。
    container.setCssStyles({
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
    });

    try {
      this.appAPI?.startListening();
      // 显式守卫取代非空断言：未初始化时抛可读错误（由下方 catch 渲染成提示），而非空指针崩溃
      const appHost = this.appHost;
      if (!appHost) throw new Error('AppHost 未初始化');
      const blobUrl = await appHost.buildBlobUrl('scroll.html');

      // 视图可能已在加载期间被关闭
      if (!container.isConnected) {
        loadingEl.remove();
        return;
      }

      this.iframe = container.createEl('iframe', {
        cls: 'bamboo-review-frame',
        attr: {
          src: blobUrl,
          // 【P3·最小授权】画中卷本体无摄像头/麦克风需求；该 iframe 内会执行远程市场
          // 下载的素材代码，过度授权（camera/microphone）等于给第三方代码开权限弹窗诱导。
          // 保留剪贴板（导出 PNG 复制需要）。
          allow: 'clipboard-read; clipboard-write',
        },
      });
      this.iframe.setCssStyles({
        flex: '1 1 auto',
        width: '100%',
        minHeight: '0',
        border: 'none',
      });

      // 画中卷功能选型（typewriter/incense）经 data: URL 的 #hash 在 Obsidian 中不稳定，
      // 改为 iframe 加载完成后由宿主主动 postMessage 注入（与主题同步同机制）。
      this.iframe.addEventListener('load', () => this._pushScrollContext());

      loadingEl.remove();
      this._webReady = false;   // 新 iframe：等它的 app:ready 到了才算 ready
      this.appAPI?.bindIframe(this.iframe);
      // 握手补发：webapp 在 app:ready 时会再来要一次上下文，
      // 兜住「本次 load 注入被漏收」的窗口（见 AppAPI.onScrollContextRequest 注释）。
      if (this.appAPI) {
        this.appAPI.onScrollContextRequest = () => {
          this._webReady = true;
          this._flushPendingImport();       // 打开视图前就点过「导入为新卡片组」的，补在这里送达
          this._flushPendingDailyPrint();   // 打开视图前就点过「打印今日完成」的，补在这里送达
          this._resolveScrollContext();
          return { feature: this._feature, location: this._location, zen: this._isZenNow() };
        };
      }

      this.cssChangeRef = this.app.workspace.on('css-change', () => {
        this.appAPI?.onThemeChanged();
      });
    } catch (e) {
      loadingEl.remove();
      container.createDiv({
        text: `画中卷加载失败: ${e instanceof Error ? e.message : '未知错误'}`,
        cls: 'bamboo-review-error',
      });
    }
  }

  async onClose(): Promise<void> {
    for (const unwrap of this._sidebarUnwraps) unwrap();
    this._sidebarUnwraps = [];
    this._zenFreezer.dispose();
    if (this.cssChangeRef) {
      this.app.workspace.offref(this.cssChangeRef);
      this.cssChangeRef = null;
    }

    // await 落盘回执：紧接着就要 iframe.remove()，不等会丢掉防抖窗口内的最后一次编辑
    if (this.appAPI) {
      try { await this.appAPI.detach(); } catch { /* detach 内部有超时兜底 */ }
    }
    this.appAPI = null;

    this.appHost?.destroy();
    this.appHost = null;

    if (this.iframe) {
      this.iframe.remove();
      this.iframe = null;
    }
  }

  /** 构造 AppAPI（通信层），含 3-dot 移动回调。onOpen 与 reloadWebapp 共用，避免逻辑分叉 */
  private _createAppApi(): AppAPI {
    const api = new AppAPI(
      this.app,
      this.settings,
      this.saveSettings,
      this.settings.noisePath || '',
      this.app.vault.configDir,
      (this.plugin as BambooReviewPlugin).license,
      (loc) => {
        void (async () => {
          try {
            const ws = this.app.workspace;
            const targetLoc = (loc as ScrollLocation) || 'center';
            // 记忆默认位置：下次「打开画中卷」沿用此栏
            this.settings.scrollDefaultLocation = targetLoc;
            await this.saveSettings();
            ScrollView.pendingLocation = targetLoc;
            this._location = targetLoc;

            // split=false 复用目标栏现有 leaf；split=true 在其内新建一栏（不抢占已有标签页）。
            // 注意 getLeftLeaf/getRightLeaf 返回的是目标栏「当前活动」leaf：
            //  ① 若它就是本 leaf，说明画中卷已在目标栏 —— 此时 detach 会把视图自己关掉
            //     （点已点亮的那个圆点 = 画中卷凭空消失），故必须提前终止；
            //  ② 若它是另一个画中卷 leaf，setViewState 会把它的 feature 覆盖成当前功能，
            //     紧接着 detach 本 leaf —— 净效果是「另一个功能的画中卷被销毁」，
            //     违背「同功能至多一个、异功能（香道/打字机）可并存」的设计。
            const pickTarget = (split: boolean): WorkspaceLeaf | null => {
              if (targetLoc === 'left') return ws.getLeftLeaf(split) ?? null;
              if (targetLoc === 'right') return ws.getRightLeaf(split) ?? null;
              return ws.getLeaf(split) ?? null;
            };

            let target = pickTarget(false);
            if (target === this.leaf) return; // ① 已停靠在此栏：无需移动

            // ② 目标栏已有异功能的画中卷 → 改开新栏位，绝不覆盖/销毁它
            if (target && target.view instanceof ScrollView &&
                target.view.getFeature() !== this._feature) {
              target = pickTarget(true) ?? target;
            }
            if (!target || target === this.leaf) {
              // 拿不到新栏位且原栏位就是自己 → 保持现状，仅提示
              if (!target) {
                new Notice('无法移动画中卷', 3000);
                return;
              }
              return;
            }
            await target.setViewState({
              type: VIEW_TYPE_SCROLL,
              state: { feature: this._feature ?? undefined, location: targetLoc },
              active: true,
            });
            this.leaf.detach();
          } catch {
            new Notice('画中卷移动失败', 3000);
          }
        })();
      }
    );
    // 画中卷·打字机「一键全屏」：折叠/恢复左右侧栏（ScrollView 自持全屏前后状态，见 _toggleZen）
    api.toggleZen = () => this._toggleZen();
    // 目标规划卡写入 goals.json 后通知 app 主视图刷新（webapp 侧写入经此回调广播）
    api.onGoalsChanged = () => {
      const plugin = this.plugin as BambooReviewPlugin;
      if (typeof (plugin as BambooReviewPlugin & { notifyGoalsChanged?(): void }).notifyGoalsChanged === 'function') {
        (plugin as BambooReviewPlugin & { notifyGoalsChanged(): void }).notifyGoalsChanged();
      }
    };
    return api;
  }

  /**
   * 重新加载 webapp（开发期热更新用）：卸载旧 iframe / 通信层 / 版本守卫，
   * 按最新磁盘 scroll.html 重建 iframe 的 blob URL。
   *
   * 根因：画中卷 iframe 仅在 onOpen 挂载一次；插件热重载（Hot Reload / BRAT）后，
   * 该 leaf 往往沿用旧 bundle 的旧视图实例，其 iframe 仍指向旧 blob URL → 磁盘上的
   * CSS/JS 改动永远照不到运行中的视图。本方法让开发者在命令面板执行一次即可换上新构建，
   * 无需关闭/重开视图，也不必依赖热重载是否会重建视图实例。
   */
  async reloadWebapp(): Promise<void> {
    this._zenFreezer.dispose();
    if (this.cssChangeRef) {
      this.app.workspace.offref(this.cssChangeRef);
      this.cssChangeRef = null;
    }
    // reloadWebapp 同样要等落盘：重建 iframe 前先把防抖窗口内的改动写出去
    if (this.appAPI) {
      try { await this.appAPI.detach(); } catch { /* detach 内部有超时兜底 */ }
    }
    this.appAPI = null;
    this.appHost?.destroy();
    this.appHost = null;
    if (this.iframe) {
      this.iframe.remove();
      this.iframe = null;
    }

    const container = this.containerEl.children[1] as HTMLElement;
    if (!this.pluginDir) {
      new Notice('画中卷：无法定位插件目录，重载失败', 4000);
      return;
    }
    this.appAPI = this._createAppApi();
    await this.appAPI.ensureStructure();
    const version = (this.plugin as { manifest?: { version?: string } } | undefined)?.manifest?.version ?? '';
    this.appHost = new AppHost(this.app, this.pluginDir, version);
    await this._mountWebapp(container);
  }

  // 说明：原有 sendCommand（向 iframe 投递命令）无任何调用方 —— WebappController 的
  // CommandTarget 只解析 DailyReviewView 叶子视图（见 src/host/WebappController.ts），
  // 其余视图仅因结构相同而被动满足接口，故移除。
}
