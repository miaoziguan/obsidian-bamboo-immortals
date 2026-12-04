import { ItemView, WorkspaceLeaf, EventRef } from 'obsidian';
import type { BambooReviewSettings } from '../settings/PluginSettings';
import { AppHost } from '../host/AppHost';
import { AppAPI } from '../host/AppAPI';
import type BambooReviewPlugin from '../../main';

export const VIEW_TYPE_ARCHIVE = 'bamboo-archive';

/**
 * ArchiveView - 目标归档独立页
 *
 * 职责：
 * 1. 创建 iframe（blob URL）承载 webapp/archive.html
 * 2. 管理 AppHost / AppAPI 生命周期（仅存储 + 主题同步）
 * 3. 监听 Obsidian 主题变化并同步
 *
 * 与 DailyReviewView 相比，去除了日期导航、健康分、修行境界等 provider，
 * 因为归档页只消费 goals.json，不依赖每日数据。
 */
export class ArchiveView extends ItemView {
  private pluginDir: string;
  private plugin: unknown;
  private settings: BambooReviewSettings;
  private saveSettings: () => Promise<void>;

  private appHost: AppHost | null = null;
  private appAPI: AppAPI | null = null;
  private iframe: HTMLIFrameElement | null = null;
  private cssChangeRef: EventRef | null = null;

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
    return VIEW_TYPE_ARCHIVE;
  }

  getDisplayText(): string {
    return '目标归档';
  }

  getIcon(): string {
    return 'archive';
  }

  async onOpen(): Promise<void> {
    const container: HTMLElement = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass('bamboo-archive-container');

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

    // 扫描自定义主题
    const customThemes = await this.scanCustomThemes();
    this.appAPI.setCustomThemes(customThemes);

    // 创建 AppHost（版本守卫 + blob URL 构建延迟到 _mountWebapp，避免阻塞 onOpen）
    const version = (this.plugin as { manifest?: { version?: string } } | undefined)?.manifest?.version ?? '';
    this.appHost = new AppHost(this.app, this.pluginDir, version);

    // 同 DailyReviewView：onOpen 用 void 触发异步挂载，避免首次联网下载 webapp 阻塞
    // 延迟视图加载超时（表现为永久卡「加载中」）。
    void this._mountWebapp(container);
  }

  /**
   * 异步挂载 webapp（加载 archive.html）：先立起 loading 容器、建立通信层，
   * 再 await buildBlobUrl（首次安装/升级可能联网下载 webapp.zip）拿到 blobUrl 赋给 iframe。
   * 由 onOpen 以 void 调用，不阻塞延迟视图加载超时。
   */
  private async _mountWebapp(container: HTMLElement): Promise<void> {
    const loadingEl = container.createDiv({
      text: '目标归档加载中…',
      cls: 'bamboo-review-loading',
    });

    try {
      this.appAPI?.startListening();
      // 显式守卫取代非空断言：未初始化时抛可读错误（由下方 catch 渲染成提示），而非空指针崩溃
      const appHost = this.appHost;
      if (!appHost) throw new Error('AppHost 未初始化');
      const blobUrl = await appHost.buildBlobUrl('archive.html');

      // 视图可能已在加载期间被关闭
      if (!container.isConnected) {
        loadingEl.remove();
        return;
      }

      this.iframe = container.createEl('iframe', {
        cls: 'bamboo-review-frame',
        attr: {
          src: blobUrl,
          allow: 'camera; microphone; clipboard-read; clipboard-write',
        },
      });

      loadingEl.remove();
      this.appAPI?.bindIframe(this.iframe);

      this.cssChangeRef = this.app.workspace.on('css-change', () => {
        this.appAPI?.onThemeChanged(this.settings.followObsidianTheme);
      });
    } catch (e) {
      loadingEl.remove();
      container.createDiv({
        text: `目标归档加载失败: ${e instanceof Error ? e.message : '未知错误'}`,
        cls: 'bamboo-review-error',
      });
    }
  }


  async onClose(): Promise<void> {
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

  /** 扫描 Vault 中的自定义主题 */
  private async scanCustomThemes(): Promise<Array<{ name: string; code: string }>> {
    const themes: Array<{ name: string; code: string }> = [];
    const adapter = this.app.vault.adapter;

    // 与 DailyReviewView / AppAPI._rescanThemes 保持同一套候选目录：
    // 只扫 themePath 会在错值/迁移未完成时让归档页主题全空，而日报页却能回退加载。
    const candidates: string[] = [];
    if (this.settings.themePath) candidates.push(this.settings.themePath);
    candidates.push('竹林动效主题', '竹林复盘主题');

    try {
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
          // 见 DailyReviewView.scanCustomThemes 的同源修复说明：
          // adapter.list 返回完整路径，需归一化为「完整路径读取 + basename 作 name」。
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
        if (found) break; // 首个成功候选即采用，避免覆盖
      }
    } catch {
      // 扫描自定义主题出错时返回已收集的主题
    }

    return themes;
  }
}
