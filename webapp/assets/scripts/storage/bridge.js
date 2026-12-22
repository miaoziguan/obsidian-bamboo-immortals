/**
 * bridge.js - iframe 内通信层
 *
 * 替代 storageManager.js，将所有存储操作通过 postMessage
 * 转发给 Obsidian 主插件的 BridgeService 处理。
 *
 * 接口与 storageManager.js 完全一致，Store 类无需任何修改。
 *
 * 用法：在 index.html 中，在 storageManager.js 之前加载此文件，
 * 或者用此文件替换 storageManager.js。
 */
import { bootstrapLicenseGate } from '../utils/licenseGate.js';
// 精简视图（画中卷）内没有 DisplayManager，收到主题调色时用它直接写 CSS 变量
import { setGlobalCssVar } from '../utils/domRef.js';
import { setNativeBg } from '../utils/nativeBg.js';
// 画中卷等无 DisplayManager 的 iframe 也复用此工具，重算由色相派生的 20 个 RGB 通道，
// 使寻呼机（使用 --*-rgb 静态通道）跟随主题色相与明度。
import { applyDerivedRgb } from '../utils/palette.js';

// 宿主 AI 细化最坏耗时：评估 20s×2 + 细化 80s×2 = 200s；桥接多留 10s 余量。
// 不能比宿主短，否则前端先超时、宿主还在烧 token，回包无人接收。
const AI_REFINE_TIMEOUT_MS = 210000;

// 画中卷 iframe 缓存最近一次收到的色相/明度/饱和度，供后续单独的色相或明度变更重算派生 RGB 通道使用。
let _pagerHue = null;
let _pagerLightness = null;
let _pagerSaturation = null;

export class BridgeStorage {
  constructor() {
    this.ready = false;
    this.fallbackMode = false;
    this._pendingRequests = new Map();
    this._goalWriteChain = Promise.resolve();
    this.sectionConfig = null;  // 从插件持久化层恢复的板块配置
    this._appSettingsCache = null; // 原生设置快照（app:getSettings），供同步上下文读取
    this._settingsCache = null;    // 启动期 settings 快照（app:ready 带回，短期有效；见 _handleReady）
    this.customNoises = null;   // 从插件持久化层恢复的自定义音源
    this._messageHandler = this._onMessage.bind(this);

    // 开始监听来自父窗口的响应
    window.addEventListener('message', this._messageHandler);

    // 初始化必须在 _pendingRequests 之后
    this.initPromise = this.initialize();
  }

  async initialize() {
    // 在 Obsidian ItemView 中始终通过 blob URL iframe 运行
    this.ready = true;
    // 提前锁定宿主引用（父窗口）：运行期某些 webview 上下文 window.parent 可能临时
    // 不可达，导致「Cannot read properties of undefined (reading 'postMessage')」。
    // 在初始化（握手前）捕获稳定引用，供 _send / _onMessage 使用。
    this._host = (typeof window !== 'undefined' && (window.parent || window.top || window)) || null;
    try {
      const readyResp = await this._send('app:ready', {
        protocolVersion: window.AppProtocol ? window.AppProtocol.PROTOCOL_VERSION : 1,
      });
      if (readyResp && readyResp.sectionConfig) {
        this.sectionConfig = readyResp.sectionConfig;
      }
      // 【性能】启动期有大量 getSetting（全仓 52 处调用点，多数在 init 阶段串行执行），
      // 而每次 getSetting 都是一次 IPC + 宿主「读整份 settings.json → 解析」。
      // 宿主已在 app:ready 里一次性带回全量 settings —— 这里做**短期缓存**（5s 后失效，
      // 避免长期持有可能被原生设置面板改动的旧值），把启动期的 N 次读盘降到 0。
      if (readyResp && readyResp.settings && typeof readyResp.settings === 'object') {
        this._settingsCache = readyResp.settings;
        setTimeout(() => { this._settingsCache = null; }, 5000);
      }
      // 预热原生设置快照：滑动切换日期 / 自动保存间隔 / 香道时长已收归原生「外观」页
      this.getAppSettings().catch(() => { /* 预热失败不影响握手 */ });
      // 处理插件推送的自定义主题
      if (readyResp && readyResp.customThemes && Array.isArray(readyResp.customThemes)) {
        this._handleCustomThemes(readyResp.customThemes, readyResp.activeTheme || null);
      }
      // 处理插件推送的自定义音源
      if (readyResp && readyResp.customNoises && Array.isArray(readyResp.customNoises)) {
        this.customNoises = readyResp.customNoises;
        // 同步到 WhiteNoiseManager 并刷新面板（弥补 init 的时序竞态）
        if (typeof WhiteNoiseManager !== 'undefined') {
          WhiteNoiseManager.customNoises = this.customNoises;
          if (typeof NoisePanel !== 'undefined' && NoisePanel.panelVisible) {
            NoisePanel._rebuild();
          }
        }
      }
      // 是否将调色同步到 Obsidian
      if (readyResp && typeof readyResp.syncPaletteToObsidian === 'boolean') {
        this.syncPaletteToObsidian = readyResp.syncPaletteToObsidian;
      }
      // 平台感知：宿主是否为移动端（Obsidian 手机 App）。webapp 内无法直接
      // import obsidian 的 Platform，由宿主在 app:ready 时注入。
      // 供各模块做平台分支（如移动端隐藏拖拽提示、精简动画、抽屉适配）。
      if (readyResp && typeof readyResp.isMobile === 'boolean') {
        window.__bambooIsMobile = readyResp.isMobile;
        this.isMobile = readyResp.isMobile;
        // 同步给 shadow host：触发 shadowBootstrap 的 platform-mobile 类
        // （mirror 每次重读 __bambooIsMobile，此处手动触发一次让类立即生效）
        try {
          const sr = window.__bambooShadowRoot;
          if (sr && sr.host) {
            if (readyResp.isMobile) sr.host.classList.add('platform-mobile');
            else sr.host.classList.remove('platform-mobile');
          }
        } catch (_) {}
      }
      // 宿主插件版本：供素材 minAppVersion 门控（素材声明的最低宿主版本高于当前 → 拒绝装载）
      if (readyResp && typeof readyResp.appVersion === 'string' && readyResp.appVersion) {
        this.appVersion = readyResp.appVersion;
        window.__bambooAppVersion = readyResp.appVersion;
      }
      // 视图位置感知：当前视图是否在主工作区（中央）。侧边栏时为 false，
      // webapp 进入横向/看板模式时据此请求宿主把视图移动到中央。
      if (readyResp && typeof readyResp.isMainLeaf === 'boolean') {
        window.__bambooIsMainLeaf = readyResp.isMainLeaf;
      }
      // 重建视图（侧边栏移中央）后待恢复的布局模式
      if (readyResp && readyResp.pendingLayoutMode) {
        window.__bambooPendingLayoutMode = readyResp.pendingLayoutMode;
      }
      // 本视图是否由系统从侧栏移到中央：退出多列时"必然重建"→ 可跳过死视图上的 unreflow / 宽度复位（性能）
      if (readyResp && typeof readyResp.cameFromSidebar === 'boolean') {
        window.__bambooCameFromSidebar = readyResp.cameFromSidebar;
      }

      // 激活门控：未激活时挂全屏激活遮罩（密钥在宿主侧，本模块仅转发激活码）
      if (readyResp && readyResp.licenseActive === false) {
        try {
          const root = (typeof window !== 'undefined' && window.__bambooShadowRoot) || document;
          bootstrapLicenseGate(false, root, (code) => this.activateLicense(code), (backup) => this.importBackup(backup));
        } catch (e) {
          console.warn('[Bridge] 激活遮罩挂载失败:', e && e.message);
        }
      }
    } catch (e) {
      console.warn('[Bridge] Failed to get sectionConfig from plugin:', e.message);
    }

    // 桥接就绪后，二次应用板块配置
    if (typeof SectionRegistry !== 'undefined' && SectionRegistry.applyBridgeConfig) {
      SectionRegistry.applyBridgeConfig();
    }

    // 首屏补发「调色 → 写回 Obsidian 原生界面」：DisplayManager.init 与 bridge 就绪是
    // 两条异步链路，若 DisplayManager 早于本 readyResp 完成加载，开关值尚未到位，
    // 故延迟一拍（等 DisplayManager._loadAndApply 应用完色相/明度）主动补发一次。
    // 注：本补发只影响「是否写回 Obsidian」；跨 iframe 视图的调色广播不受此开关限制——
    // _maybeSyncPalette 已无条件上报，由宿主广播，使画中卷等始终跟随主视图配色。
    if (this.syncPaletteToObsidian) {
      setTimeout(() => {
        if (typeof window.DisplayManager !== 'undefined' && window.DisplayManager._maybeSyncPalette) {
          window.DisplayManager._maybeSyncPalette();
        }
      }, 60);
    }

    // 首屏调色同步：让无 DisplayManager 的精简视图（画中卷）打开即跟随主视图配色
    await this._applySavedPalette();

    // 延迟触发 storage:initialized，确保所有模块脚本已注册监听器
    setTimeout(() => {
      if (typeof EventBus !== 'undefined') {
        EventBus.emit('storage:initialized', {
          adapter: 'bridge',
          fallback: false,
        });
      }
    }, 0);
  }

  /**
   * 首屏调色同步：拉取持久化的色相/明度并写入 CSS 变量。
   *
   * 仅对「没有 DisplayManager」的精简视图（画中卷）生效——主视图由
   * DisplayManager._loadAndApply 自行读取，这里再写一遍虽幂等但无必要。
   * 画中卷的 bundle 不含 displayManager.js，若不在此处主动拉取，它就永远停在
   * variables.css 的默认值（色相 120 / 明度 0%），只有等用户在主视图动一次滑块、
   * 经宿主广播过来才会变色。
   *
   * 注：本方法在 initialize() 内部调用，故直接用 _send 而非 getSetting，
   * 避免与 ensureReady()/initPromise 产生任何时序耦合。
   */
  async _applySavedPalette() {
    // 「显示原色」启动恢复：nativeBg 存于 VaultStorage，宿主已在 app:ready 的 settings
    // 快照里带回，命中缓存则零 IPC。body.native-bg 由 shadowBootstrap mirror 到 :host，
    // 同时关掉 webapp 渐变(base.css)与画中卷工作台渐变(scroll-workbench.css)，露出 Ob 本色。
    try {
      const raw = await this.getSetting('nativeBg');
      const on = raw === true || raw === 'true' || raw === '1';
      setNativeBg(on);
      if (on && typeof window.FABManager?.updateGlassBypassButton === 'function') {
        window.FABManager.updateGlassBypassButton(true);
      }
    } catch { /* 读取失败：保持默认（渐变开启） */ }

    if (typeof window.DisplayManager !== 'undefined') return; // 主视图自行处理
    try {
      const [hue, lightness] = await Promise.all([
        this._send('storage:getSetting', { key: 'displayHue' }),
        this._send('storage:getSetting', { key: 'displayLightness' }),
      ]);
      // 未存过档时返回 null（typeof 为 object），自动跳过、保留 variables.css 默认值
      if (typeof hue === 'number' && Number.isFinite(hue)) {
        setGlobalCssVar('--accent-hue', String(hue));
      }
      if (typeof lightness === 'number' && Number.isFinite(lightness)) {
        setGlobalCssVar('--accent-lightness-offset', lightness + '%');
      }
    } catch (e) {
      // 读取失败（超时等）不影响渲染，保持默认配色
    }
  }

  /** 发送请求到父窗口并等待响应。timeoutMs 可选：长耗时请求（如 AI 细化）显式传更大值，
   *  默认 10s 保持不变（普通存储操作快速失败）。 */
  _send(type, payload, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const id = 'req_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);

      const timeout = setTimeout(() => {
        this._pendingRequests.delete(id);
        reject(new Error(`Bridge request timeout: ${type}`));
      }, timeoutMs);

      this._pendingRequests.set(id, { resolve, reject, timeout });

      // 宿主引用：initialize() 已锁定 this._host（window.parent || window.top ||
      // window）。运行期部分 webview 上下文 window.parent 会临时不可达，提前使用稳定
      // 引用；若仍无可达目标，则干净 reject 让上层（如市场清单拉取）走降级，而非抛出
      // 未捕获异常（Cannot read properties of undefined (reading 'postMessage')）。
      const target = this._host
        || (typeof window !== 'undefined' && (window.parent || window.top || window))
        || null;
      if (!target || typeof target.postMessage !== 'function') {
        clearTimeout(timeout);
        this._pendingRequests.delete(id);
        reject(new Error('Bridge host unreachable (no postMessage target)'));
        return;
      }

      // 统一用 '*' 作 targetOrigin。
      // 注意：在安卓 Obsidian（Capacitor WebView）中，blob 源 iframe 的
      // window.parent.origin 返回字符串 'null'，postMessage(msg, 'null') 会抛
      // SyntaxError（'null' 既非 '*' 也非合法 origin）；而 '*' 在所有平台（桌面/安卓/ios）
      // 都安全且可达——宿主侧校验的是 event.source（contentWindow 对象），不依赖 origin 字符串。
      try {
        target.postMessage({ type, id, payload }, '*');
      } catch (e) {
        clearTimeout(timeout);
        this._pendingRequests.delete(id);
        reject(e instanceof Error ? e : new Error('Bridge postMessage failed: ' + e));
      }
    });
  }

  /** 单向通知宿主：不等回执、不占 pending 表。
   *  宿主对这些 type 不会 respond，用 _send 会白等 10s 超时并抛 rejection。 */
  _post(type, payload) {
    try {
      const target = this._host
        || (typeof window !== 'undefined' && (window.parent || window.top || window));
      if (!target || typeof target.postMessage !== 'function') return;
      target.postMessage(
        { type, id: 'ntf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8), payload },
        '*'
      );
    } catch (_) { /* 宿主不可达：卸载语义下无所谓 */ }
  }

  /** 接收父窗口的响应 */
  _onMessage(event) {
    // 统一来源校验 + type 合法性（阶段3 · 契约化，替代裸 event.source 比较）
    const expectedSource = this._host || (typeof window !== 'undefined' && window.parent) || null;
    const data = (window.AppProtocol
      ? window.AppProtocol.parseAppMessage(event, expectedSource)
      : (event.source === expectedSource ? event.data : null));
    if (!data) return;

    // 资料箱状态变更：宿主在阅读视图改了 frontmatter 后广播，这里转成 DOM 事件给模块监听。
    // 用 CustomEvent 而非 EventBus：模块侧不保证加载 EventBus，而 window 事件零依赖。
    if (data.type === 'dossier:status-changed') {
      window.dispatchEvent(new CustomEvent('bamboo:dossier-status-changed', { detail: data.payload || {} }));
      return;
    }

    // 资料箱文件变更：vault 内增删改名/改动（宿主已按资料箱根目录过滤 + 500ms 防抖）。
    // 模块据此静默刷新列表，解决「分屏编辑 / git pull / 外部编辑器改动」时列表不更新的问题。
    if (data.type === 'dossier:vault-changed') {
      window.dispatchEvent(new CustomEvent('bamboo:dossier-vault-changed', { detail: data.payload || {} }));
      return;
    }

    // 【防丢数据】宿主即将销毁本 iframe（关闭视图 / 插件重载）：
    // 立即把主存储防抖窗口内未落盘的改动写出（关闭视图不触发 pagehide，故由宿主显式通知）。
    if (data.type === 'app:beforeDetach') {
      /* 落盘是异步的：这里必须**等它真的写完**再回执，否则宿主收到回执就销毁 iframe，
         保存请求还在路上——这正是「关闭视图丢最后一次编辑」的成因。
         宿主侧 detach() 会 await 这条回执（DETACH_FLUSH_MAX_MS 兜底），
         所以这里的 await 直接决定了「关视图是不是 100% 不丢」。 */
      const self = this;
      (async () => {
        try {
          if (typeof store !== 'undefined' && typeof store.flushPendingSave === 'function') {
            await store.flushPendingSave();
          }
        } catch (_) { /* 落盘失败不阻断卸载 */ }
      // 画中卷·打字机有自己独立的持久化通道（便签/写作 350ms、子弹 400ms 防抖），
      // 且 scroll bundle 不加载 store.js —— 上面那段对它本就是空操作。
      // 而 TypewriterFeature.unmount() 生产代码里从未被调用（scrollManager 只 mount、
      // 宿主 onClose 只 detach iframe），于是 unmount 内的 _saveNow 兜底落盘、
      // 各 ResizeObserver 断开、文档级监听摘除全是死代码：关闭视图时防抖窗口内的
      // 最后一次编辑随 iframe 销毁而永久丢失。
      // 宿主 detach() 已留 400ms 回传窗口（DETACH_FLUSH_GRACE_MS）且写入在宿主侧完成，
      // 故在此同步触发即可；iframe 随后必被销毁（关闭）或替换（reloadWebapp），
      // 完整卸载语义正确，重开会走全新 mount。
        try {
          const Tw = (typeof window !== 'undefined' && window.TypewriterFeature) || null;
          if (Tw && typeof Tw.unmount === 'function' && Tw._el) await Tw.unmount();
        } catch (_) { /* 落盘失败不阻断卸载 */ }
        /* 回执：无论上面成败都要发 —— 否则宿主只能等满超时，关闭视图会明显变慢。
           失败已经各自 catch 并有用户可见的提示（saveErrorSurface），这里不再重复报错。 */
        self._post('app:beforeDetachDone', {});
      })();
      return;
    }

    // 从笔记导入画布（宿主文件右键菜单）：快照语义，只读原笔记一次，不回写、不同步。
    // 宿主侧对「webapp 尚未 ready」做了 pending 补发，所以这里收到就该处理。
    if (data.type === 'app:importNote' && data.payload) {
      // bridge.js 排在 typewriterFeature.js 之前，握手消息理论上可能抢在后者求值前到达。
      // 短暂重试几次，避免把导入请求丢在加载窗口里（迟到的请求仍有 _whenMounted 兜底）。
      let tries = 0;
      const deliver = () => {
        const Tw = (typeof window !== 'undefined' && window.TypewriterFeature) || null;
        if (!Tw || typeof Tw._importNoteSnapshot !== 'function') {
          if (++tries <= 20) setTimeout(deliver, 100);
          else console.warn('[Bridge] 打字机模块未就绪，笔记导入被丢弃');
          return;
        }
        Promise.resolve(Tw._importNoteSnapshot(data.payload))
          .catch((e) => console.warn('[Bridge] 笔记导入失败：', e));
      };
      deliver();
      return;
    }

    // 从复盘面板「打印」按钮送达的今日完成汇总（宿主转发）：交给打字机出一卡汇总便签。
    // 与 app:importNote 同款握手重试：bridge.js 排在 typewriterFeature.js 之前，
    // 短暂重试避免把请求丢在加载窗口里（类型自身还有 _whenMounted 兜底）。
    if (data.type === 'app:renderDailyCompleted' && data.payload) {
      let tries = 0;
      const deliver = () => {
        const Tw = (typeof window !== 'undefined' && window.TypewriterFeature) || null;
        if (!Tw || typeof Tw._printDailyCompleted !== 'function') {
          if (++tries <= 20) setTimeout(deliver, 100);
          else console.warn('[Bridge] 打字机模块未就绪，今日完成打印被丢弃');
          return;
        }
        Promise.resolve(Tw._printDailyCompleted(data.payload))
          .catch((e) => console.warn('[Bridge] 今日完成打印失败：', e));
      };
      deliver();
      return;
    }

    // 调色联动开关更新
    if (data.type === 'theme:syncPaletteEnabled' && data.payload) {
      this.syncPaletteToObsidian = data.payload.enabled;
      return;
    }

    // 「显示原色」广播：宿主转发给所有视图后，各 iframe 立即同步背景与按钮态
    if (data.type === 'theme:nativeBgChanged' && data.payload) {
      const on = !!data.payload.on;
      setNativeBg(on);
      if (typeof window !== 'undefined' && window.FABManager &&
          typeof window.FABManager.updateGlassBypassButton === 'function') {
        window.FABManager.updateGlassBypassButton(on);
      }
      return;
    }

    if (!data.id) return;

    const pending = this._pendingRequests.get(data.id);
    if (!pending) return;

    this._pendingRequests.delete(data.id);
    clearTimeout(pending.timeout);

    if (data.error) {
      pending.reject(new Error(data.error));
    } else {
      pending.resolve(data.payload !== undefined ? data.payload : null);
    }
  }

  // ---- 与 storageManager.js 完全一致的接口 ----

  async ensureReady() {
    if (!this.ready) {
      await this.initPromise;
    }
  }

  async getDay(date) {
    await this.ensureReady();
    return this._send('storage:readDay', { dateKey: date });
  }

  async getAllDays() {
    await this.ensureReady();
    return this._send('storage:listDays', {});
  }

  /** 获取所有日期 key（降序，最新在前）— 轻量，只返回 key 列表 */
  async getDayKeys() {
    await this.ensureReady();
    return this._send('storage:getDayKeys', {});
  }

  /**
   * 分页加载日期数据
   * @param {number} page - 页码（从 0 开始）
   * @param {number} pageSize - 每页数量，默认 30
   * @returns {Promise<{ days: Object, keys: string[], total: number, page: number, pageSize: number, hasMore: boolean }>}
   */
  async getDaysPaginated(page = 0, pageSize = 30) {
    await this.ensureReady();
    return this._send('storage:getDaysPaginated', { page, pageSize });
  }

  async putDay(dayData) {
    await this.ensureReady();
    return this._send('storage:writeDay', {
      dateKey: dayData.date,
      data: dayData,
    });
  }

  async deleteDay(date) {
    await this.ensureReady();
    return this._send('storage:deleteDay', { dateKey: date });
  }

  async getSetting(key) {
    await this.ensureReady();
    // 启动期快照命中 → 直接返回，省掉一次 IPC + 宿主读盘解析（见 _handleReady 的说明）
    if (this._settingsCache && Object.prototype.hasOwnProperty.call(this._settingsCache, key)) {
      return this._settingsCache[key];
    }
    const v = await this._send('storage:getSetting', { key });
    if (this._settingsCache) this._settingsCache[key] = v;
    return v;
  }

  async getAppSettings() {
    await this.ensureReady();
    const r = await this._send('app:getSettings', {});
    this._appSettingsCache = (r && r.settings) ? r.settings : null;
    return r;
  }

  /** 原生设置快照（同步读取）：滑动开关 / 自动保存间隔等需在同步上下文取值的消费方用它。
   *  握手完成后由 initialize() 预热，并在每次 getAppSettings() 时刷新。 */
  getAppSettingsSync() {
    return this._appSettingsCache;
  }

  async getTypewriterNotes() {
    await this.ensureReady();
    return this._send('storage:getTypewriterNotes', {});
  }

  async putTypewriterNotes(notes) {
    await this.ensureReady();
    return this._send('storage:putTypewriterNotes', { notes });
  }

  // ---- 画中卷·写作档（多组卡片：每组独立文件 + 轻量索引）----
  // 索引极小，走 settings；每组卡片走独立文件，避免多组 + 无上限时撑大 settings.json。
  async getTypewriterWritingIndex() {
    await this.ensureReady();
    return this._send('storage:getTypewriterWritingIndex', {});
  }

  async putTypewriterWritingIndex(idx) {
    await this.ensureReady();
    return this._send('storage:putTypewriterWritingIndex', { idx });
  }

  async getTypewriterWritingDoc(id) {
    await this.ensureReady();
    return this._send('storage:getTypewriterWritingDoc', { id });
  }

  async putTypewriterWritingDoc(id, doc) {
    await this.ensureReady();
    return this._send('storage:putTypewriterWritingDoc', { id, doc });
  }

  async deleteTypewriterWritingDoc(id) {
    await this.ensureReady();
    try {
      return await this._send('storage:deleteTypewriterWritingDoc', { id });
    } catch (e) {
      console.warn('[Bridge] deleteTypewriterWritingDoc 不可用:', e && e.message);
    }
  }
  // 思维子弹组文档：与写作档同构，每组独立文件（typewriter-mindmap/<id>.json），不进 settings.json
  async getTypewriterMindmapDoc(id) {
    await this.ensureReady();
    return this._send('storage:getTypewriterMindmapDoc', { id });
  }
  async putTypewriterMindmapDoc(id, doc) {
    await this.ensureReady();
    return this._send('storage:putTypewriterMindmapDoc', { id, doc });
  }
  async deleteTypewriterMindmapDoc(id) {
    await this.ensureReady();
    try {
      return await this._send('storage:deleteTypewriterMindmapDoc', { id });
    } catch (e) {
      console.warn('[Bridge] deleteTypewriterMindmapDoc 不可用:', e && e.message);
    }
  }
  async getTypewriterNotesDoc(id) {
    await this.ensureReady();
    return this._send('storage:getTypewriterNotesDoc', { id });
  }
  async putTypewriterNotesDoc(id, doc) {
    await this.ensureReady();
    return this._send('storage:putTypewriterNotesDoc', { id, doc });
  }
  async deleteTypewriterNotesDoc(id) {
    await this.ensureReady();
    try {
      return await this._send('storage:deleteTypewriterNotesDoc', { id });
    } catch (e) {
      console.warn('[Bridge] deleteTypewriterNotesDoc 不可用:', e && e.message);
    }
  }

  async putSetting(key, value) {
    await this.ensureReady();
    // 同步更新启动期快照，避免「刚写又读到旧值」
    if (this._settingsCache) this._settingsCache[key] = value;
    return this._send('storage:putSetting', { key, value });
  }

  /** 批量写设置：宿主侧「一次读 + 一次原子写」。切换布局时成对写 layoutMode/displayWidth 用它，
   *  避免每个键各来一次全量 settings.json 读+写。 */
  async putSettings(values) {
    if (!values) return;
    await this.ensureReady();
    if (this._settingsCache) {
      Object.keys(values).forEach((k) => { this._settingsCache[k] = values[k]; });
    }
    return this._send('storage:putSettings', { values });
  }

  async getAllSettings() {
    await this.ensureReady();
    return this._send('storage:getAllSettings', {});
  }

  async getGoals() {
    await this.ensureReady();
    return this._send('storage:getGoals', {});
  }

  async putGoals(goals) {
    await this.ensureReady();
    return this._send('storage:putGoals', { goals });
  }


  async deleteGoal(goalId) {
    await this.ensureReady();
    this._goalWriteChain = this._goalWriteChain.then(async () => {
      const goals = (await this.getGoals()) || [];
      const filtered = goals.filter(g => g.id !== goalId);
      return this.putGoals(filtered);
    });
    return this._goalWriteChain;
  }

  async getPurchaseHistory() {
    await this.ensureReady();
    return this._send('storage:getPurchaseHistory', {});
  }

  async putPurchaseHistory(data) {
    await this.ensureReady();
    return this._send('storage:putPurchaseHistory', { data });
  }

  async getIncomeHistory() {
    await this.ensureReady();
    return this._send('storage:getIncomeHistory', {});
  }

  async putIncomeHistory(data) {
    await this.ensureReady();
    return this._send('storage:putIncomeHistory', { data });
  }

  async exportAllData() {
    await this.ensureReady();
    return this._send('storage:exportAll', {});
  }

  async importData(data, options = {}) {
    await this.ensureReady();
    return this._send('storage:importAll', { data, options });
  }

  /** 激活码校验：转发给宿主（宿主持密钥，用 Web Crypto 异步校验并写盘） */
  async activateLicense(code) {
    await this.ensureReady();
    return this._send('app:activateLicense', { code });
  }

  /** 备份码导出：转发给宿主（仅已激活设备可导出，返回 BRIBACK- 前缀的封装串） */
  async exportBackup() {
    await this.ensureReady();
    return this._send('app:exportBackup', {});
  }

  /** 备份码导入：转发给宿主（解包备份码后走标准激活流程，换设备/换仓库用） */
  async importBackup(backup) {
    await this.ensureReady();
    return this._send('app:importBackup', { backup });
  }

  /** 请求宿主把当前视图移动到主工作区（侧边栏 → 中央）；携带当前布局模式供宿主恢复 */
  async moveToCenter(mode) {
    await this.ensureReady();
    return this._send('app:moveToCenter', { mode });
  }

  /** 请求宿主把当前视图移回右侧栏（恢复纵向时；宿主仅当视图由系统从侧栏移来才执行） */
  async moveToSidebar() {
    await this.ensureReady();
    return this._send('app:moveToSidebar', {});
  }

  /** 请求宿主折叠 Obsidian 右侧栏（进入横向/看板多列模式时腾出横向宽度）
   *  @returns {Promise<{ok:boolean, wasCollapsed:boolean}>} wasCollapsed=折叠前是否已折叠
   *           （webapp 据此判断恢复纵向时是否需对称展开，避免动用户原有状态） */
  async collapseRightSidebar() {
    await this.ensureReady();
    return this._send('app:collapseRightSidebar', {});
  }

  /** 请求宿主展开 Obsidian 右侧栏（恢复纵向时对称还原） */
  async expandRightSidebar() {
    await this.ensureReady();
    return this._send('app:expandRightSidebar', {});
  }

  async clearAll() {
    await this.ensureReady();
    return this._send('storage:clearAll', {});
  }

  // ---- 板块配置持久化 ----

  getSectionConfig() {
    return this.sectionConfig;
  }

  async saveSectionConfig(config) {
    this.sectionConfig = config;
    try {
      return await this._send('app:saveSectionConfig', config);
    } catch (e) {
      // 桥接不可用时回退到 localStorage
      if (typeof localStorage !== 'undefined') {
        StorageAdapter.set(StorageKeys.SECTION_CONFIG, JSON.stringify(config));
      }
    }
  }

  // ---- 自定义白噪音音源持久化 ----

  getCustomNoises() {
    return this.customNoises;
  }

  async saveCustomNoises(noises) {
    this.customNoises = noises;
    try {
      return await this._send('app:saveCustomNoises', noises);
    } catch (e) {
      // 桥接不可用时回退到 localStorage
      if (typeof localStorage !== 'undefined') {
        StorageAdapter.set(StorageKeys.WHITENOISE_CUSTOM, JSON.stringify(noises));
      }
    }
  }

  // ---- 自定义目标模板持久化（vault templates/*.md；桥接不可用时回退 localStorage）----

  _loadLocalTemplates() {
    try {
      const raw = StorageAdapter.get(StorageKeys.CUSTOM_TEMPLATES);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }

  async getCustomTemplates() {
    try {
      return await this._send('storage:getCustomTemplates', {});
    } catch (e) {
      return null; // 桥接不可用时由调用方回退 localStorage
    }
  }

  async saveCustomTemplate(template) {
    try {
      return await this._send('storage:putCustomTemplate', { template });
    } catch (e) {
      if (typeof localStorage !== 'undefined') {
        const list = this._loadLocalTemplates();
        const idx = list.findIndex(t => t.id === template.id);
        if (idx >= 0) list[idx] = template;
        else list.push(template);
        StorageAdapter.set(StorageKeys.CUSTOM_TEMPLATES, JSON.stringify(list));
      }
    }
  }

  async deleteCustomTemplate(id) {
    try {
      return await this._send('storage:deleteCustomTemplate', { id });
    } catch (e) {
      if (typeof localStorage !== 'undefined') {
        const list = this._loadLocalTemplates().filter(t => t.id !== id);
        StorageAdapter.set(StorageKeys.CUSTOM_TEMPLATES, JSON.stringify(list));
      }
    }
  }

  /**
   * 健康分权威快照（单一数据源）。
   * 插件用 getStrategyOverview() 即时重算并返回 { health, goals, results }，
   * webapp 的「综合健康分」环与「健康分详情」弹窗统一消费这份数据，
   * 不再自行用前端引擎计算，从而与竹杖芒鞋 100% 一致。
   * 失败（非 Obsidian 环境 / 通道异常）返回 null，由调用方降级到本地计算。
   */
  async getHealthOverview() {
    await this.ensureReady();
    try {
      return await this._send('app:getHealthOverview', {});
    } catch (e) {
      console.warn('[Bridge] app:getHealthOverview 不可用，降级为本地计算:', e && e.message);
      return null;
    }
  }

  /** 当前修行境界（竹杖芒鞋侧栏常驻展示，单一数据源来自插件） */
  async getCultivationRealm() {
    await this.ensureReady();
    try {
      return await this._send('app:getCultivationRealm', {});
    } catch (e) {
      console.warn('[Bridge] app:getCultivationRealm 不可用，降级为 null:', e && e.message);
      return null;
    }
  }

  /** 当前竹币余额（竹杖芒鞋侧栏常驻展示，单一数据源来自插件） */
  async getBambooCoinBalance() {
    await this.ensureReady();
    try {
      return await this._send('app:getBambooCoinBalance', {});
    } catch (e) {
      console.warn('[Bridge] app:getBambooCoinBalance 不可用，降级为 0:', e && e.message);
      return 0;
    }
  }

  /** 当前可用竹币余额（与 webapp 商店界面对齐，单一数据源来自插件） */
  async getBambooCoinAvailableBalance() {
    await this.ensureReady();
    try {
      return await this._send('app:getBambooCoinAvailableBalance', {});
    } catch (e) {
      console.warn('[Bridge] app:getBambooCoinAvailableBalance 不可用，降级为 0:', e && e.message);
      return 0;
    }
  }

  // ---- 读取 Obsidian Vault 内的文件 ----

  async getFile(filename) {
    const name = (filename || '').trim();
    if (!name) return '';
    await this.ensureReady();
    try {
      const content = await this._send('file:get', { filename: name });
      return (typeof content === 'string') ? content : '';
    } catch (e) {
      console.warn('[Bridge] getFile(' + name + ') failed:', e.message);
      return '';
    }
  }

  /** 写文本到 Vault（落库）：经宿主 file:write 写入，作用域限制在画中卷目录内。
   *  @returns {Promise<{ok:boolean}|null>} 成功返回宿主响应；桥不可用/超时返回 null（由调用方兜底）。 */
  async writeFile(path, content) {
    const p = (path || '').trim();
    if (!p) return null;
    await this.ensureReady();
    try {
      return await this._send('file:write', { path: p, content: typeof content === 'string' ? content : '' });
    } catch (e) {
      console.warn('[Bridge] writeFile 不可用:', e && e.message);
      return null;
    }
  }

  /** 卡片图片投影：把 vault 里的图片读成 data URL。
   *  返回空串表示「没有/读不到/超限」—— 调用方只做占位，绝不改动 md 原文。
   *  @returns {Promise<string>} */
  async readVaultImage(path) {
    const p = (path || '').trim();
    if (!p) return '';
    await this.ensureReady();
    try {
      const res = await this._send('file:readImage', { path: p });
      return (res && typeof res.data === 'string') ? res.data : '';
    } catch (e) {
      console.warn('[Bridge] readVaultImage(' + p + ') failed:', e && e.message);
      return '';
    }
  }

  /** 粘贴 / 拖入的图片：base64 → 画中卷目录下的文件（作用域与 file:write 相同）。
   *  @returns {Promise<{ok:boolean,path?:string}|null>} */
  async writeVaultImage(path, base64) {
    const p = (path || '').trim();
    if (!p || !base64) return null;
    await this.ensureReady();
    try {
      return await this._send('file:writeBinary', { path: p, content: String(base64) });
    } catch (e) {
      console.warn('[Bridge] writeVaultImage 不可用:', e && e.message);
      return null;
    }
  }

  /** 思维子弹导出：写 Markdown 到 Vault 任意相对路径（宿主 app:exportMindmap，不受画中卷限制）。
   *  @returns {Promise<{ok:boolean,path?:string}|null>} 桥不可用/超时返回 null（调用方兜底下载）。 */
  async exportMindmap(path, content) {
    const p = (path || '').trim();
    if (!p) return null;
    await this.ensureReady();
    try {
      return await this._send('app:exportMindmap', { path: p, content: typeof content === 'string' ? content : '' });
    } catch (e) {
      console.warn('[Bridge] exportMindmap 不可用:', e && e.message);
      return null;
    }
  }

  /** 便签导出 PNG：把 canvas 产出的纯 base64 交给宿主还原成二进制写进 Vault。
   *  @returns {Promise<{ok:boolean,path?:string}|null>} 桥不可用/超时返回 null（调用方兜底下载）。 */
  async exportPng(path, base64) {
    const p = (path || '').trim();
    if (!p || !base64) return null;
    await this.ensureReady();
    try {
      return await this._send('app:exportPng', { path: p, base64: String(base64) });
    } catch (e) {
      console.warn('[Bridge] exportPng 不可用:', e && e.message);
      return null;
    }
  }

  /** 便签 PNG 复制到系统剪贴板：交由宿主写入（webapp 处于 data: opaque origin，
   *  navigator.clipboard 不可用，且宿主可用 Electron 通道，不受 user activation 限制）。
   *  @returns {Promise<{ok:boolean,via?:string}|null>} 桥不可用/超时返回 null（调用方提示手动复制）。 */
  async copyPng(base64) {
    const b = String(base64 || '');
    if (!b) return null;
    await this.ensureReady();
    try {
      return await this._send('app:copyPng', { base64: b });
    } catch (e) {
      console.warn('[Bridge] copyPng 不可用:', e && e.message);
      return null;
    }
  }

  /**
   * 取「导出目录」：以**原生设置**（app:getSettings）为唯一真源。
   *
   * 背景（断链修复）：原生「导出」页是用户改目录的地方，但 webapp 侧的
   * window.SettingsModal.*ExportFolder 只在设置面板里被赋值才会更新（且其 init() 从未被调用），
   * 直接用该字段会永远停在硬编码默认值，导致改了原生设置、导出却仍落到默认目录。
   * @param key 'mmExportFolder' | 'noteExportFolder' | 'writeExportFolder' | 'pngExportFolder'
   */
  async getExportFolder(key, fallback) {
    try {
      const r = await this.getAppSettings();
      const s = (r && r.settings) ? r.settings : null;
      const v = s ? s[key] : null;
      if (typeof v === 'string' && v.trim()) return v.trim().replace(/^\/+/, '');
    } catch (e) { /* 桥不可用 → 走下面的本地回退 */ }
    const local = (window.SettingsModal && window.SettingsModal[key]) || '';
    return String(local || fallback || '').replace(/^\/+/, '');
  }

  /** 取「便签 PNG 默认导出方式」（save | copy | both），真源同为原生设置 app:getSettings。
   *  非法/缺失值一律回退 'both'，避免旧配置里的脏值让导出按钮变成空操作。 */
  async getExportAction(key, fallback) {
    const valid = (v) => (v === 'save' || v === 'copy' || v === 'both') ? v : null;
    try {
      const r = await this.getAppSettings();
      const s = (r && r.settings) ? r.settings : null;
      const v = valid(s ? s[key] : null);
      if (v) return v;
    } catch (e) { /* 桥不可用 → 走下面的本地回退 */ }
    return valid(window.SettingsModal && window.SettingsModal[key]) || valid(fallback) || 'both';
  }

  /** 同步版：菜单展开瞬间先用启动期快照给「默认」项打标，避免等一次 IPC 才显示。
   *  打开菜单后再用 getExportAction 异步校正（原生设置可能在握手后被改动）。 */
  getExportActionSync(key, fallback) {
    const valid = (v) => (v === 'save' || v === 'copy' || v === 'both') ? v : null;
    const s = this.getAppSettingsSync();
    return valid(s && s[key]) || valid(window.SettingsModal && window.SettingsModal[key]) || valid(fallback) || 'both';
  }

  /** 画中卷·打字机「一键全屏」：折叠/恢复 Obsidian 左右侧栏（宿主记录进入前状态，退出按原状恢复）。
   *  @returns {Promise<boolean>} 切换后是否处于全屏态 */
  async toggleZen() {
    await this.ensureReady();
    try {
      const res = await this._send('app:toggleZen', {});
      return !!(res && res.zen);
    } catch (e) {
      console.warn('[Bridge] toggleZen 不可用:', e && e.message);
      return false;
    }
  }

  /** 请求宿主打开「画中卷」独立中央视图（不影响日报视图） */
  async openScrollView(feature) {
    await this.ensureReady();
    try {
      return await this._send('app:openScroll', { feature: feature || null });
    } catch (e) {
      console.warn('[Bridge] app:openScroll 不可用:', e && e.message);
    }
  }

  /** 请求宿主把「画中卷」以左侧边栏形态打开（百宝箱首个功能默认入口） */
  async openScrollLeftSidebar(feature) {
    await this.ensureReady();
    try {
      return await this._send('app:openScrollLeftSidebar', { feature: feature || null });
    } catch (e) {
      console.warn('[Bridge] app:openScrollLeftSidebar 不可用:', e && e.message);
    }
  }

  // 说明：原 requestTheme（app:getTheme，拉取式主题查询）已连同宿主处理分支与两侧 protocol
  // 声明一并移除：首屏明暗由宿主 AppAPI.bindIframe 在 iframe 绑定瞬间主动推一次主题覆盖
  // （含 currentPalette，保证色相/明度首屏即生效），后续由 css-change → pushTheme →
  // theme:changed 维持；且该消息宿主侧本就只回 { ok: true }，从不返回主题数据。
  /** 切换 Obsidian 明暗主题（画中卷打字机机身开关 / 悬浮菜单「夜间模式」）。
   *
   *  isDark 为「期望明暗」：传布尔则强制切到该值（打字机开关用，其本地 DOM 恒等于 OB 主题）；
   *  不传则由宿主按自身当前主题取反——悬浮菜单用此形态：应用内若关掉了「跟随 Obsidian」，
   *  本地 isDarkMode 可能与 OB 真实主题不一致，交给宿主判断更可靠。
   *  @returns {Promise<{ok:boolean,isDark?:boolean}|null>} 桥不可用/超时返回 null，由调用方兜底。 */
  async toggleObsidianTheme(isDark) {
    try {
      await this.ensureReady();
      const payload = (typeof isDark === 'boolean') ? { isDark } : {};
      return await this._send('app:toggleObsidianTheme', payload);
    } catch (e) {
      console.warn('[Bridge] app:toggleObsidianTheme 不可用:', e && e.message);
      return null;
    }
  }

  /** 「显示原色」点击后请求宿主广播给所有视图（当前视图已本地生效，这里只为同步其它视图） */
  async notifyNativeBgChanged(on) {
    try {
      await this.ensureReady();
      return await this._send('theme:nativeBgChanged', { on: !!on });
    } catch (e) {
      console.warn('[Bridge] theme:nativeBgChanged 不可用:', e && e.message);
      return null;
    }
  }

  /** 在 Obsidian 原生打开指定 vault 文件 */
  async openFile(path) {
    await this.ensureReady();
    try {
      return await this._send('app:openFile', { path });
    } catch (e) {
      console.warn('[Bridge] app:openFile 不可用:', e && e.message);
    }
  }

  /** 目标规划卡 → 宿主：AI 细化目标名 → 可量化子项（不写库，结果回给卡片） */
  async aiRefineGoalPlan(payload) {
    await this.ensureReady();
    try {
      return await this._send('app:aiRefineGoalPlan', payload, AI_REFINE_TIMEOUT_MS);
    } catch (e) {
      console.warn('[Bridge] app:aiRefineGoalPlan 不可用:', e && e.message);
      return { ok: false, error: e && e.message ? e.message : '发送失败' };
    }
  }

  /** 目标规划卡 → 宿主：把规划卡的结构化目标写入目标板块（宿主负责读回合并/去重/写回/通知） */
  async createGoalFromPlan(payload) {
    await this.ensureReady();
    try {
      return await this._send('app:createGoalFromPlan', payload);
    } catch (e) {
      console.warn('[Bridge] app:createGoalFromPlan 不可用:', e && e.message);
      return { ok: false, error: e && e.message ? e.message : '发送失败' };
    }
  }

  /** 请求宿主把「今日完成」汇总打印到画中卷便签档（宿主负责找/开 typewriter leaf 并送达） */
  async printDailyCompleted(text, receipt) {
    await this.ensureReady();
    try {
      return await this._send('app:printDailyCompleted', { text, receipt });
    } catch (e) {
      console.warn('[Bridge] app:printDailyCompleted 不可用:', e && e.message);
      return { ok: false, error: e && e.message ? e.message : '发送失败' };
    }
  }


  /** 登记插件推送的自定义主题清单（仅名字 + meta，不含代码）；代码按需经 theme:load 取回。
   *  activeTheme 为「当前已激活外部主题」的代码（随 app:ready 同步下发），用于视图重建后
   *  立即注册，避免 init 异步懒加载因 iframe 绑定/路由竞态失败而掉回默认竹林。 */
  _handleCustomThemes(themes, activeTheme = null) {
    if (!themes || themes.length === 0) return;
    if (typeof ThemeEffects === 'undefined') return;

    for (const t of themes) {
      try {
        window.ThemeEffects.registerExternalManifest(t.name, t.meta || {});
      } catch (e) {
        console.warn(`[Bridge] 自定义主题清单 "${t.name}" 登记失败:`, e.message);
      }
    }

    // 立即注册当前激活的外部主题（若有）：清单 + 代码随握手同步到达，init 跑前即已就绪，
    // 彻底规避重建视图后异步 theme:load 竞态。其余主题仍走按需懒加载。
    if (activeTheme && activeTheme.name && typeof activeTheme.code === 'string') {
      try {
        if (!window.ThemeEffects.themes[activeTheme.name]) {
          window.ThemeEffects.registerExternal(activeTheme.name, activeTheme.code);
        }
      } catch (e) {
        console.warn(`[Bridge] 激活主题 "${activeTheme.name}" 注册失败:`, e.message);
      }
    }
  }

  /** 按需向宿主请求某个外部主题的完整代码（懒加载：清单先行，点选/恢复时才取回） */
  async requestThemeCode(name) {
    await this.ensureReady();
    try {
      const resp = await this._send('theme:load', { name });
      if (resp && resp.ok && typeof resp.code === 'string') return resp.code;
      return null;
    } catch (e) {
      console.warn('[Bridge] 主题代码加载失败:', name, e && e.message);
      return null;
    }
  }

  /** 主题市场：拉取清单（宿主侧 fetch 公开仓库的 manifest.json）
   *  @param {boolean} [refresh] 为 true 时通知宿主绕过清单 TTL 缓存强制重新拉取 */
  async fetchMarketManifest(refresh) {
    await this.ensureReady();
    try {
      const resp = await this._send('market:manifest', { refresh: !!refresh });
      if (resp && resp.ok) {
        const m = resp.manifest || null;
        // fail-soft：网络失败时宿主仍回本地「已安装」半份数据（manifest=null）。
        // 宿主随调用带回「已安装版本表」（id → { version }）与「已装 id 列表」（磁盘扫描真相），
        // 二者都来自本地，不依赖网络 —— 保证离线也能渲染并切换已安装主题。
        const out = m || { themes: [] };
        out.installed = resp.installed || {};
        out.installedIds = resp.installedIds || [];
        out.catalogAvailable = !!m;   // false = 线上目录不可用（仅本地已安装）
        return out;
      }
      return null;
    } catch (e) {
      console.warn('[Bridge] 市场清单拉取失败:', e && e.message);
      return null;
    }
  }

  /** 主题市场：安装（宿主下载 .js 写入主题文件夹）；version 用于后续更新检测 */
  async installMarketTheme(id, url, version) {
    await this.ensureReady();
    try {
      const resp = await this._send('market:install', { id, url, version: version || '' });
      return !!(resp && resp.ok);
    } catch (e) {
      console.warn('[Bridge] 主题安装失败:', id, e && e.message);
      return false;
    }
  }

  /** 主题市场：卸载（宿主删除主题文件夹中的 .js） */
  async uninstallMarketTheme(id) {
    await this.ensureReady();
    try {
      const resp = await this._send('market:uninstall', { id });
      return !!(resp && resp.ok);
    } catch (e) {
      console.warn('[Bridge] 主题卸载失败:', id, e && e.message);
      return false;
    }
  }

  // —— 便签模式「素材市场」(bamboo-material-market) —— 与主题市场同构，仅事件/仓库不同
  /** 便签素材市场：拉取清单（宿主侧 fetch 公开仓库的 manifest.json） */
  async fetchMaterialMarketManifest(refresh) {
    await this.ensureReady();
    try {
      const resp = await this._send('material:manifest', { refresh: !!refresh });
      if (resp && resp.ok && resp.manifest) {
        const m = resp.manifest;
        m.installed = resp.installed || {};
        return { manifest: m, installed: m.installed };
      }
      return { manifest: { materials: [] }, installed: {} };
    } catch (e) {
      console.warn('[Bridge] 素材市场清单拉取失败:', e && e.message);
      return { manifest: { materials: [] }, installed: {} };
    }
  }

  /** 便签素材市场：安装（宿主下载 .js 源码，返回文本） */
  async installMarketMaterial(id, url, version) {
    await this.ensureReady();
    try {
      const resp = await this._send('material:install', { id, url, version: version || '' });
      return (resp && resp.ok) ? (resp.code || '') : null;
    } catch (e) {
      console.warn('[Bridge] 素材安装失败:', id, e && e.message);
      return null;
    }
  }

  /** 便签素材市场：读回已安装素材源码（宿主侧本地文件） */
  async loadMarketMaterialCode(id) {
    await this.ensureReady();
    try {
      const resp = await this._send('material:load', { id });
      return (resp && resp.ok) ? (resp.code || null) : null;
    } catch (e) {
      console.warn('[Bridge] 素材读回失败:', id, e && e.message);
      return null;
    }
  }

  // ================= 竹林模块系统 =================
  // 模块是按需下载的可选能力，代码不在主 bundle 内。下载一律由宿主 requestUrl 代劳
  // （webview 沙箱禁 fetch），模块代码经 module:load 懒取回后在沙箱内执行。

  /** 模块市场：拉取清单（宿主侧 fetch 公开仓库的 manifest.json） */
  async fetchModuleMarketManifest() {
    await this.ensureReady();
    try {
      const resp = await this._send('module:market:manifest', {});
      if (resp && resp.ok && resp.manifest) {
        return { manifest: resp.manifest, installed: resp.installed || {} };
      }
      return null;
    } catch (e) {
      console.warn('[Bridge] 模块市场清单拉取失败:', e && e.message);
      return null;
    }
  }

  /** 模块市场：安装（宿主下载 .js 写入模块目录）；version 用于后续更新检测 */
  async installMarketModule(id, url, version) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:install', { id, url, version: version || '' });
      return !!(resp && resp.ok);
    } catch (e) {
      console.warn('[Bridge] 模块安装失败:', id, e && e.message);
      return false;
    }
  }

  /** 模块市场：卸载（宿主删除模块 .js 及其持久化数据） */
  async uninstallMarketModule(id) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:uninstall', { id });
      return !!(resp && resp.ok);
    } catch (e) {
      console.warn('[Bridge] 模块卸载失败:', id, e && e.message);
      return false;
    }
  }

  /** 已安装模块清单（含元数据与 fab 按钮声明，宿主不执行代码即可读出） */
  async listModules() {
    await this.ensureReady();
    try {
      const resp = await this._send('module:list', {});
      if (resp && resp.ok && Array.isArray(resp.modules)) return resp.modules;
      return [];
    } catch (e) {
      console.warn('[Bridge] 模块清单拉取失败:', e && e.message);
      return [];
    }
  }

  /** 按需取回模块代码（同主题懒加载，避免全量下发） */
  async loadModuleCode(id) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:load', { id });
      if (resp && resp.ok && typeof resp.code === 'string') return resp.code;
      console.warn('[Bridge] 模块代码加载失败:', id);
      return null;
    } catch (e) {
      console.warn('[Bridge] 模块代码加载失败:', id, e && e.message);
      return null;
    }
  }

  /** 模块自持久化数据写入（data: URL 下无 localStorage，由宿主存进插件设置） */
  async saveModuleData(id, data) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:saveData', { id, data: data || {} });
      return !!(resp && resp.ok);
    } catch (e) {
      console.warn('[Bridge] 模块数据保存失败:', id, e && e.message);
      return false;
    }
  }

  /** 模块自持久化数据读取；无数据时返回 null */
  async loadModuleData(id) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:loadData', { id });
      return (resp && resp.ok && resp.data) || null;
    } catch (e) {
      console.warn('[Bridge] 模块数据读取失败:', id, e && e.message);
      return null;
    }
  }

  /** 模块能力：列出指定目录下的 markdown 文件（按修改时间倒序） */
  async moduleListFiles(folder, recursive) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:listFiles', { folder, recursive: !!recursive });
      if (resp && resp.ok && Array.isArray(resp.files)) return resp.files;
      return [];
    } catch (e) {
      console.warn('[Bridge] 模块文件列表失败:', folder, e && e.message);
      return [];
    }
  }

  /** 模块能力：读取 vault 文件正文 */
  async moduleReadFile(path) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:readFile', { path });
      if (resp && resp.ok && typeof resp.content === 'string') return resp.content;
      return null;
    } catch (e) {
      console.warn('[Bridge] 模块文件读取失败:', path, e && e.message);
      return null;
    }
  }

  /** 模块能力：用 Obsidian 原生阅读视图打开文件（模块视图常驻侧栏，文章在中央打开） */
  async moduleOpenFile(path) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:openFile', { path });
      return !!(resp && resp.ok);
    } catch (e) {
      console.warn('[Bridge] 模块打开文件失败:', path, e && e.message);
      return false;
    }
  }

  /** 模块能力：把 vault 文件路径解析成 webview 可加载的资源 URL（头像/封面等） */
  async moduleResolveResource(path) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:resolveResource', { path });
      if (resp && resp.ok && typeof resp.url === 'string') return resp.url;
      return null;
    } catch (e) {
      console.warn('[Bridge] 模块资源解析失败:', path, e && e.message);
      return null;
    }
  }

  /** 模块能力：把 markdown 渲染为 HTML（Obsidian MarkdownRenderer），供侧栏内置阅读视图使用 */
  async moduleRenderMarkdown(opts) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:renderMarkdown', opts || {});
      if (resp && resp.ok && typeof resp.html === 'string') return resp.html;
      return '';
    } catch (e) {
      console.warn('[Bridge] 模块 markdown 渲染失败:', e && e.message);
      return '';
    }
  }

  /** 模块能力：HTML → Markdown（Obsidian 官方 htmlToMarkdown；输入框整篇粘贴用）。
   *  失败返回空串，调用方降级为纯文本粘贴 —— 粘贴绝不能因为转换失败而没反应。 */
  async moduleHtmlToMarkdown(html) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:htmlToMarkdown', { html: String(html == null ? '' : html) });
      if (resp && resp.ok && typeof resp.markdown === 'string') return resp.markdown;
      return '';
    } catch (e) {
      console.warn('[Bridge] HTML 转 Markdown 失败:', e && e.message);
      return '';
    }
  }

  /** 模块能力：写入 vault 文件（博客模块「一键应用竹杖芒鞋排版」用） */
  async moduleWriteFile(path, content) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:writeFile', { path, content });
      if (resp && resp.ok) return true;
      return false;
    } catch (e) {
      console.warn('[Bridge] 模块写文件失败:', path, e && e.message);
      return false;
    }
  }

  /** 模块能力：资料毕业——伴生笔记转正归档 + 原文移入回收站（宿主原子操作） */
  async moduleGraduate(path, archiveDir) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:graduate', { path, archiveDir: archiveDir || '炼化成果' });
      return resp && resp.ok ? resp : { ok: false, error: '宿主未返回成功' };
    } catch (e) {
      // 保留宿主的具体错误（原文不存在/同名冲突/路径非法等），否则模块只能显示「宿主未处理」
      const msg = e && e.message ? e.message : '未知错误';
      console.warn('[Bridge] 模块毕业失败:', path, msg);
      return { ok: false, error: msg };
    }
  }

  /** 模块能力：在宿主自建的竹杖芒鞋式阅读视图打开文章（中央视图） */
  async moduleOpenReader(path) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:openReader', { path });
      if (resp && resp.ok) return true;
      return false;
    } catch (e) {
      console.warn('[Bridge] 模块打开阅读视图失败:', path, e && e.message);
      return false;
    }
  }

  /**
   * 模块能力：切换 Obsidian 基础明暗（博客模块「快门」改作明暗开关用）。
   * 宿主侧与画中卷·打字机的机身明暗开关同一实现；切换后整条主题管线即时跟随，
   * 本模块侧栏（.dark 令牌由宿主推送）随之变明暗。
   * @param {boolean} [isDark] 指定目标明暗；省略则取反当前
   * @returns {Promise<boolean>} 是否切换成功
   */
  async moduleToggleTheme(isDark) {
    await this.ensureReady();
    try {
      const resp = await this._send('module:toggleTheme', { isDark: isDark });
      return !!(resp && resp.ok);
    } catch (e) {
      console.warn('[Bridge] 模块切换明暗失败:', e && e.message);
      return false;
    }
  }

  /** 请求宿主打开某模块视图（悬浮菜单模块按钮） */
  async openModule(moduleId, location) {
    await this.ensureReady();
    try {
      const resp = await this._send('app:openModule', { moduleId, location: location || 'left' });
      return !!(resp && resp.ok);
    } catch (e) {
      console.warn('[Bridge] 打开模块失败:', moduleId, e && e.message);
      return false;
    }
  }


  destroy() {
    window.removeEventListener('message', this._messageHandler);
    this._pendingRequests.clear();
  }
}

// ---- 主题消息监听 ----

window.addEventListener('message', (event) => {
  // 只接受来自父窗口的消息
  if (event.source !== window.parent) return;

  const data = event.data;
  if (!data) return;

  // 主题装/卸后宿主补发的最新外部主题清单（原本只在 app:ready 握手时下发一次）
  if (data.type === 'theme:manifests') {
    const list = data.payload && data.payload.customThemes;
    if (Array.isArray(list) && typeof window.ThemeEffects !== 'undefined' && window.ThemeEffects) {
      window.ThemeEffects.setExternalManifests(list);
    }
    return;
  }

  // 目标库变更 → 重读 goals.json 并局部刷新（不触发全局重绘）
  if (data.type === 'goals:changed') {
    if (typeof window.GoalService !== 'undefined' && window.GoalService.load) {
      window.GoalService.load();
    }
    return;
  }

  // 宿主在「移中央」完成揭示后通知：本面板此刻才真正可见且已绘制。
  // 折叠右侧栏必须等到这一刻（提前折叠会把还没被接替的旧面板一起藏掉 → 空白闪烁）。
  if (data.type === 'app:revealed') {
    try {
      if (typeof EventBus !== 'undefined' && EventBus.emit) EventBus.emit('layout:revealed', {});
    } catch (e) { /* 不阻塞 */ }
    return;
  }

  if (data.type !== 'theme:changed') return;

  // 同步 Obsidian 的明暗模式到 iframe 内部（仅在自动跟随开启时）
  if (data.payload && typeof data.payload.isDark === 'boolean') {
    if (typeof store !== 'undefined') {
      const state = store.getState ? store.getState() : store.state;
      const ui = state && state.ui;
      // autoSyncTheme === false 才视为「跟随关闭」。
      // 跟随开启时必须以 Obsidian 为准直接跟随——userThemeChosen 只在「跟随关闭、用户手动选过」
      // 时才有意义；开跟随时它若仍为真（例如用户曾手动切过明暗、开关却一直开着），
      // 会永久阻断 theme:changed，导致「跟随 Obsidian 主题配色」彻底失效。
      if (!(ui && ui.autoSyncTheme === false)) {
        store.setDarkMode(data.payload.isDark, true);
      }
    } else {
      // 极简环境（画中卷等未加载 store 的视图）：直接把 .dark 同步到 shadow host，
      // 使 :host(.dark) 主题变量与背景规则生效，从而跟随 Obsidian 亮暗模式。
      const host = document.getElementById('bamboo-shadow-host');
      if (host) host.classList.toggle('dark', data.payload.isDark);
      // 双保险：同步到文档根，避免任何 :root/.dark 规则遗漏
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.classList.toggle('dark', data.payload.isDark);
      }
    }
  }

  // 应用内调色联动：宿主推来色相/明度/饱和度时，驱动插件整盘配色。
  // fromTheme=true → 不回写 Obsidian，杜绝 iframe→Obsidian→iframe 死循环。
  // 画中卷等无 DisplayManager 的精简 iframe：直接写变量并重算派生 RGB 通道，
  // 使寻呼机（使用 --*-rgb 静态通道）同时跟随色相与明度——此前画中卷的 -rgb 通道
  // 从未被重算，停在默认竹青绿；仅靠 --accent-hue 派生的背景/卡片会变、寻呼机不变。
  const tHue = data.payload && typeof data.payload.hue === 'number' ? data.payload.hue : null;
  const tLight = data.payload && typeof data.payload.lightnessOffset === 'number' ? data.payload.lightnessOffset : null;
  const tSat = data.payload && typeof data.payload.saturation === 'number' ? data.payload.saturation : null;
  if (tHue !== null || tLight !== null || tSat !== null) {
    if (typeof window.DisplayManager !== 'undefined' && window.DisplayManager._applyHue) {
      // 主视图：经 DisplayManager 应用，顺带刷新由色相派生的一组 RGB 变量与滑块 UI
      if (tHue !== null) window.DisplayManager._applyHue(tHue, true);
      if (tLight !== null) window.DisplayManager._applyLightness(tLight, true);
      if (tSat !== null) window.DisplayManager._applySaturation(tSat, true);
    } else if (typeof setGlobalCssVar === 'function') {
      if (tHue !== null) {
        setGlobalCssVar('--accent-hue', String(tHue));
        _pagerHue = tHue;
      }
      if (tLight !== null) {
        setGlobalCssVar('--accent-lightness-offset', tLight + '%');
        _pagerLightness = tLight;
      }
      if (tSat !== null) {
        // 缩放系数（1 = 原样），与主题侧 min(100%, 原S% × scale) 配套
        setGlobalCssVar('--accent-saturation-scale', String(tSat / 100));
        _pagerSaturation = tSat;
      }
      // 重算 20 个 -rgb 通道（直接传入明度偏移数值，避免 getComputedStyle 读取代理对象抛错），
      // 让寻呼机跟随主题色相与明度
      if (_pagerHue !== null) applyDerivedRgb(_pagerHue, _pagerLightness, _pagerSaturation);
    }
  }
});

// ---- 导航消息监听 ----

window.addEventListener('message', (event) => {
  // 只接受来自父窗口的消息
  if (event.source !== window.parent) return;

  const data = event.data;

  if (typeof store === 'undefined' || typeof Handlers === 'undefined') return;

  switch (data.type) {
    case 'nav:prevDay':
      store.navigateDate(-1);
      break;
    case 'nav:nextDay':
      store.navigateDate(1);
      break;
    case 'nav:today':
      store.goToDate(new Date());
      break;
    case 'action:openStats':
      if (typeof StatsModal !== 'undefined') StatsModal.open();
      break;
    case 'action:openSettings':
      if (typeof SettingsModal !== 'undefined') Handlers.openSettingsModal();
      break;
  }
});

// ---- 初始化 ----

export const storageManager = new BridgeStorage();
window.storageManager = storageManager;

