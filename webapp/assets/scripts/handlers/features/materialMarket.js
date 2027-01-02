/**
 * materialMarket.js — 画中卷·打字机「便签模式」素材市场
 *
 * 入口：缩放条上的「素材市场」按钮（CanvasZoomUI 注入 data-act="market"）→
 * 点击在画布右侧（黄区）展开抽屉，拉清单 → 一张一张渲染素材卡（缩略图 + 名称 + 下载）。
 * 下载后的素材卡变为可拖拽：
 *   · type=paper   → 拖到画布空白＝新建一张该纸纹的便签；拖到已有卡片＝给该卡换纸纹；
 *   · type=sticker → 拖到画布任意处＝落一张贴纸（装饰层，叠加在卡片之上，独立拖拽）；
 *   · type=font    → 拖到卡片＝给该卡换字体；拖到空白＝新建一张该字体的便签；
 *   · type=template→ 拖到卡片＝套用预设(纸纹+字体)；拖到空白＝新建预设便签。
 *
 * 分发：照主题动效同构 —— 素材文件导出 window.__bamboo_material_<id>，
 * 安全模型复用 ModuleManager「静态审计 + 沙箱执行」思路（此处自包含实现，不依赖全局 ModuleManager）。
 * 存储：经 window.storageManager 取清单 / 下载 / 读回（宿主侧实现；本地探针用 stub）。
 * 持久化：已安装素材（源码）存入 storageManager，重载后自动恢复并重新注册。
 *
 * 注：本文件为纯前端市场 UI + 落卡逻辑，不直接碰素材仓库；素材仓库见 bamboo-material-market/。
 */
import { WritingDoc } from './writingDoc.js';
import { ViewportCuller } from '../../services/ViewportCuller.js';
import { CanvasViewport } from '../../services/CanvasViewport.js';
import { FONTS, PAPERS, MARKET_PAPERS, MARKET_FONTS, registerMarketPaper, unregisterMarketPaper, registerMarketFont, unregisterMarketFont, ICON_SHELF, ICON_REFRESH, ICON_CLOSE, ICON_LIST, ICON_COLLAPSE_ALL } from './twConfig.js';
import { ModePolicy } from './modePolicy.js';
import { SnapResolver } from './snapResolver.js';
// 贴纸按「便签组」独立持久化：需取当前组 id 作为存储 key
import { TypewriterStore } from '../../services/TypewriterStore.js';
// 素材 SVG 注入前的实例隔离（id 前缀 + <style> 作用域沙箱）
import { SvgIsolate } from '../../utils/svgIsolate.js';
// 贴纸隔离结果缓存：切档/切组重建同一张贴纸时直接命中，避免重复的逐 id 全串替换
import { isolateStickerHtml, evictStickerIsolate } from '../../utils/stickerIsolateCache.js';
// 素材 minAppVersion 门控：宿主版本低于素材要求时明确拒绝装载（而不是渲染到一半崩坏）
import { meetsMinVersion } from '../../utils/semver.js';
// 动态 <style>/查询须走 shadow 抽象层：画中卷运行在 Shadow DOM 内，市场纸纹 css 若插到 document.head 将穿透不进 shadow 内的 .tw-card
import { getStyleMount, byId } from '../../utils/domRef.js';
import { PointerSession } from '../../utils/pointerSession.js';
import { TaijiScrubber } from '../../utils/taijiScrubber.js';
import { SearchBar } from '../../utils/searchBar.js';

// 素材搜索复用卡片搜索的模糊匹配（子序列打分：词首/连续命中加权），
// 只做即时过滤+排序，不引入浮层 UI，避免重复造一套匹配算法。
import { fuzzyScore } from '../../utils/cardSearch.js';
// 贴纸拟物撕拉：纯几何（折痕/镜像/阈值）独立成模块，DOM 接线在本文件，保证几何可单测、
// 且撕拉层绝不碰 .bm-sticker 外层 transform 的唯一真源。
import { peelGeometry, shouldDetach, restGeometry } from '../../utils/stickerPeel.js';

export const MaterialMarket = {
  _ctrl: null,
  _wrap: null,
  _drawer: null,
  _bodyEl: null,
  _shelf: null,        // 工具栏下挂横向货架（与右侧竖抽屉互为两态）
  _shelfBodyEl: null,
  _shelfTrackEl: null,
  _shelfScrubEl: null,
  _shelfScrubThumbEl: null,
  _shelfFilterEl: null,
  _marketView: 'shelf', // 'shelf' 下挂横向货架 | 'drawer' 右侧竖抽屉；持久化到 typewriter:marketView
  _onShelfEsc: null,
  _papers: {},    // name -> material（type=paper，css 已注入）
  _stickers: {},  // name -> material（type=sticker）
  _fonts: {},     // name -> material（type=font，css 已注入）
  _templates: {}, // name -> material（type=template）
  _installed: {}, // id -> material（全部已下载，含 __code 源码）
  _previewIsolateCache: null, // 【P2·性能】市场预览隔离缓存：键 = 视图|id|安装态|version（_marketCardHtml 惰性建）
  _missingStickerCount: 0,    // 【软删除】重建时遇到缺失素材的占位计数（_restoreStickers 末尾汇总提示后清零）
  _installedVersions: {}, // id -> { version, installedAt }（宿主权威版本表，用于「可更新」判定）
  _canvasStickers: [], // 画布贴纸：{ id, material, x, y, z, w, h, rot, el }（独立持久化，不入便签模型；永远浮于卡片之上）
  _menu: null,         // 右键层级菜单 DOM
  _menuCloser: null,   // 菜单关闭监听
  _collapsed: {},      // 系列分组折叠态：series 名 -> true（未分组素材用 __other__），持久化到 marketSeriesCollapsed
  _typeFilter: '',     // 形态筛选：'' = 全部；'sticker' 贴纸 | 'paper' 皮肤 | 'font' 字体 | 'template' 模板（仅本次会话，不持久化）
  _query: '',          // 搜索词：与形态筛选 AND 组合；仅本次会话有效，不持久化（同 _typeFilter）
  _allMaterials: [],   // 当前清单缓存：搜索/筛选重绘时无需回源，避免异步竞态
  _searchTimer: 0,     // 兼容保留（两视图已各自用独立防抖句柄）
  _shelfSearchTimer: 0,// 横货架搜索防抖：与竖抽屉分开，避免 120ms 内切视图互相覆盖查询
  _drawerSearchTimer: 0,
  _persistedMeta: {},  // 已安装素材的 {version, installedAt} 快照（持久化时保留宿主写入的元数据，避免被覆盖）

  /** feature.mount 时调用：记 ctrl/wrap，挂抽屉与画布 drop 监听（幂等） */
  init(ctrl, host) {
    this._ctrl = ctrl;
    ctrl._materialMarket = this;   // 回指：卡片侧（统一选区 / 整体拖动 / Delete）可一致操作贴纸
    this._wrap = host.querySelector('.scroll-typewriter-feature') || host;
    // 幂等：抽屉/货架已挂且仍在 DOM 中则复用（重复 init 不产生孤儿节点）
    if (!this._drawer || !this._drawer.isConnected) {
      this._drawer = null;
      this._ensureDrawer();
    }
    if (!this._shelf || !this._shelf.isConnected) {
      this._shelf = null;
      this._ensureShelf();
    }
    this._bindShelfEscCloser();
    this._loadMarketView();
    this._bindCanvasDrop();
    // 样式与贴纸分两步：先恢复素材 CSS，宿主建卡前会等 _materialsReady；
    // 贴纸必须等卡片 DOM 建好后再恢复（依附贴纸要找宿便签），故由 mount 在 _restore 之后触发。
    this._stylesReady = this._restoreInstalled();
    ctrl._materialsReady = this._stylesReady;
    this._ready = this._stylesReady;
    return this._stylesReady;
  },

  /** 缩放条市场按钮点击 → 开/关当前视图（下挂横向货架 / 右侧竖抽屉） */
  toggle() {
    if (!this._drawer && !this._shelf) return;
    const open = !(this._activeEl() && this._activeEl().classList.contains('is-open'));
    // 互斥：打开素材市场前先收起文件组抽屉/画廊，避免右侧与画布上的面板叠压
    if (open) this._closeDocDrawer();
    if (this._drawer) this._drawer.classList.toggle('is-open', open && this._marketView === 'drawer');
    if (this._shelf) this._shelf.classList.toggle('is-open', open && this._marketView === 'shelf');
    this._syncMarketButton(open);
    if (open) {
      if (this._marketView === 'shelf') this._syncShelfScrubber();
      this._loadMarket();
    }
  },

  /** 收起素材市场（两视图同源；机身收敛/方形态不再调用它，各面板保持展开） */
  close() {
    // 收起时撤销两视图待提交防抖，避免面板关闭后仍触发一次重绘
    if (this._shelfSearchTimer) { clearTimeout(this._shelfSearchTimer); this._shelfSearchTimer = 0; }
    if (this._drawerSearchTimer) { clearTimeout(this._drawerSearchTimer); this._drawerSearchTimer = 0; }
    if (this._drawer) this._drawer.classList.remove('is-open');
    if (this._shelf) this._shelf.classList.remove('is-open');
    this._syncMarketButton(false);
  },

  _activeEl() {
    return this._marketView === 'drawer' ? this._drawer : this._shelf;
  },

  _isOpen() {
    return !!(this._activeEl() && this._activeEl().classList.contains('is-open'));
  },

  /** 切换竖抽屉 ↔ 下挂横向货架：打开态即时换面板；关闭态只记偏好，下次打开生效 */
  setView(view) {
    const next = view === 'drawer' ? 'drawer' : 'shelf';
    const wasOpen = this._isOpen();
    this._marketView = next;
    this._persistMarketView();
    if (wasOpen) {
      if (this._drawer) this._drawer.classList.toggle('is-open', next === 'drawer');
      if (this._shelf) this._shelf.classList.toggle('is-open', next === 'shelf');
      this._syncMarketButton(true);
      // 切视图时把当前查询回填到新活动视图输入框（两视图各自维护 DOM，_query 是单一真源）
      const bar = next === 'drawer' ? this._drawerSearchBar : this._shelfSearchBar;
      if (bar && typeof bar.syncQuery === 'function') bar.syncQuery();
      if (next === 'shelf') this._syncShelfScrubber();
      if (this._allMaterials.length) this._renderMarketBody(this._allMaterials);
      else this._loadMarket();
    }
    this._syncViewButtons();
  },

  /** 分组折叠态镜像到抽屉 DOM（不重绘 DOM / SVG） */
  _syncGroupCollapsed(key, collapsed) {
    [this._bodyEl, this._shelfBodyEl].forEach((body) => {
      if (!body) return;
      for (const g of body.querySelectorAll('.bm-market-group')) {
        if (g.getAttribute('data-series') !== key) continue;
        g.classList.toggle('is-collapsed', !!collapsed);
        const h = g.querySelector('.bm-market-group-head');
        if (h) h.setAttribute('aria-expanded', String(!collapsed));
      }
    });
  },

  /** 货架折叠态就地切换：只切按钮与卡片行容器的类，绝不重建轨道 innerHTML/SVG。
   *  折叠与筛选完全解耦：筛选标签/搜索下同样镜像折叠态，两视图保持一致。 */
  _syncShelfSeriesCollapsed(key, collapsed) {
    const track = this._shelfTrackEl;
    if (!track) return;
    const k = key || '__other__';
    for (const btn of track.querySelectorAll('.bm-shelf-series')) {
      if (btn.getAttribute('data-series') !== k) continue;
      btn.classList.toggle('is-collapsed', !!collapsed);
      btn.setAttribute('aria-expanded', String(!collapsed));
      const name = btn.querySelector('.bm-shelf-series-name');
      btn.setAttribute('title', (collapsed ? '展开' : '收起') + (name ? name.textContent : this._seriesLabel('')));
    }
    for (const items of track.querySelectorAll('.bm-shelf-series-items')) {
      if (items.getAttribute('data-series') !== k) continue;
      items.classList.toggle('is-collapsed', !!collapsed);
    }
  },

  /** 折叠后轨道宽度变化，但不在点击同步路径读 scrollWidth（会强制布局数千个内联 SVG 节点） */
  _scheduleShelfScrubber() {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => this._syncShelfScrubber());
    else this._syncShelfScrubber();
  },

  /** 一键展开/折叠：两视图头部共用同一按钮，切换当前清单全部系列的折叠态。
   *  就地镜像 DOM（不重建轨道/SVG），与单系列折叠共用 _collapsed 持久化。 */
  _toggleAllSeries() {
    const groups = this._groupMaterials(this._allMaterials || []);
    if (!groups.length) return;
    const allCollapsed = groups.every(({ key }) => this._isSeriesCollapsed(key));
    const collapsed = !allCollapsed;
    if (collapsed) groups.forEach(({ key }) => { this._collapsed[key || '__other__'] = true; });
    else this._collapsed = {};
    for (const { key } of groups) {
      const k = key || '__other__';
      this._syncGroupCollapsed(k, collapsed);
      this._syncShelfSeriesCollapsed(k, collapsed);
    }
    this._syncExpandAllButton();
    this._scheduleShelfScrubber();
    this._persistCollapsed();
  },

  /** 一键按钮态：只要有展开的系列，动作就是「全部折叠」；全折完则变为「全部展开」。
   *  与筛选解耦：筛选态下仍按当前结果分组计算，仅在无结果时禁用。 */
  _syncExpandAllButton(groups) {
    const list = Array.isArray(groups)
      ? groups
      : this._groupMaterials(this._filterMaterials(this._allMaterials || [], this._query, this._typeFilter));
    const allCollapsed = list.length > 0 && list.every(({ key }) => this._isSeriesCollapsed(key));
    [this._drawer, this._shelf].forEach((root) => {
      const btn = root && root.querySelector('.bm-market-collapse-all');
      if (!btn) return;
      btn.classList.toggle('is-all-collapsed', allCollapsed);
      btn.setAttribute('aria-pressed', String(allCollapsed));
      btn.setAttribute('aria-label', allCollapsed ? '展开全部系列' : '折叠全部系列');
      btn.setAttribute('title', allCollapsed ? '展开全部系列' : '折叠全部系列');
      btn.disabled = list.length === 0;
    });
  },

  /** 货架系列按钮点击 → 切换折叠态（与抽屉共用 _collapsed 及 marketSeriesCollapsed 持久化）。
   *  筛选态下照常生效，与形态/搜索筛选完全解耦。 */
  _toggleSeries(key) {
    const k = key || '__other__';
    const collapsed = !this._isSeriesCollapsed(k);
    this._collapsed[k] = collapsed;
    this._syncGroupCollapsed(k, collapsed);
    this._syncShelfSeriesCollapsed(k, collapsed);
    this._syncExpandAllButton();
    this._scheduleShelfScrubber();
    this._persistCollapsed();
  },

  /** 仅清单/筛选变化时才重建货架轨道（折叠切换走 _syncShelfSeriesCollapsed，不重建）。
   *  可传入 _renderMarketBody 已算好的 view，避免每键重复过滤。 */
  _renderShelfTrack(view) {
    if (!this._shelfTrackEl) return;
    const all = this._allMaterials || [];
    if (!Array.isArray(view)) view = this._filterMaterials(all, this._query, this._typeFilter);
    let seq = 0;   // 货架 SVG 用 ms- 前缀、抽屉用 mt-，两视图各自计数不串色
    this._shelfTrackEl.innerHTML = this._shelfTrackHtml(view, this._appVersion(), this._escHtml, () => seq++);
    this._scheduleShelfScrubber();
  },

  _escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },

  _syncViewButtons() {
    [this._drawer, this._shelf].forEach((root) => {
      if (!root) return;
      root.querySelectorAll('.bm-market-view-btn').forEach((btn) => {
        const on = btn.getAttribute('data-view') === this._marketView;
        btn.classList.toggle('is-on', on);
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    });
  },

  _persistMarketView() {
    try {
      const sm = (typeof window !== 'undefined') && window.storageManager;
      if (sm && typeof sm.putSetting === 'function') sm.putSetting('typewriter:marketView', this._marketView);
    } catch (_) { /* 忽略 */ }
  },

  async _loadMarketView() {
    try {
      const sm = (typeof window !== 'undefined') && window.storageManager;
      if (sm && typeof sm.getSetting === 'function') {
        const v = await sm.getSetting('typewriter:marketView');
        if (v === 'drawer' || v === 'shelf') this._marketView = v;
      }
    } catch (_) { /* 忽略 */ }
    this._syncViewButtons();
  },

  /** 与文件组视图互斥：收起文件组列表抽屉或画布画廊（工具栏按钮由 _hideDocPanel / _hideDocGallery 熄灭） */
  _closeDocDrawer() {
    const ctrl = this._ctrl;
    if (!ctrl) return;
    if (ctrl._docPanel && ctrl._docPanel.classList.contains('is-open') && typeof ctrl._hideDocPanel === 'function') {
      ctrl._hideDocPanel();
    }
    if (ctrl._docGalleryEl && ctrl._docGalleryEl.classList.contains('is-open') && typeof ctrl._hideDocGallery === 'function') {
      ctrl._hideDocGallery();
    }
  },

  /** 抽屉开合 ↔ 缩放条市场按钮的 .active/aria-pressed 同步。
   *  按钮激活态统一由颜色表达（见 notes.css 的 .tw-zoom-bar button.active），
   *  不再常绿常亮；关抽屉（含点右上角 ×）也必须同步熄灭，避免状态脱节。 */
  _syncMarketButton(open) {
    const btn = this._wrap && this._wrap.querySelector('.tw-zoom-market');
    if (!btn) return;
    btn.classList.toggle('active', !!open);
    btn.setAttribute('aria-pressed', open ? 'true' : 'false');
  },

  _ensureDrawer() {
    if (this._drawer) return;
    const wrap = this._wrap;
    const drawer = document.createElement('div');
    drawer.className = 'bm-market-drawer';
    drawer.setAttribute('role', 'region');
    drawer.setAttribute('aria-label', '素材市场');
    drawer.innerHTML =
      '<div class="bm-market-head">' +
        '<span class="bm-market-title">素材市场</span>' +
        // 与横版货架 / 文件组抽屉同构：工具按钮收进胶囊组，材质与尺寸随统一头部规则
        '<div class="bm-market-drawer-tools">' +
          '<button type="button" class="bm-market-collapse-all" aria-label="折叠全部系列" title="折叠全部系列" aria-pressed="false">' + ICON_COLLAPSE_ALL + '</button>' +
          '<button type="button" class="bm-market-refresh" aria-label="刷新素材清单" title="刷新">' + ICON_REFRESH + '</button>' +
          '<button type="button" class="bm-market-view-btn" data-view="shelf" aria-label="工具栏下挂横向货架" title="横向货架" aria-pressed="false">' + ICON_SHELF + '</button>' +
          '<button type="button" class="bm-market-view-btn" data-view="drawer" aria-label="右侧竖列表" title="竖排列表" aria-pressed="false">' + ICON_LIST + '</button>' +
          '<button type="button" class="bm-market-close" aria-label="收起素材市场" title="收起">' + ICON_CLOSE + '</button>' +
        '</div>' +
      '</div>' +
      // 搜索条在 head 与列表之间占一行（有站位、不覆盖内容；与横货架/文件组统一）
      SearchBar.barHtml({
        label: '搜索素材', placeholder: '搜索名称 / 作者 / 系列…', showCount: true, alwaysVisible: true,
      }) +
      // 形态筛选条同搜索条：常驻在 head/body 之间，不随清单滚动，滚动素材时随时可切形态。
      '<div class="bm-market-filterbar"></div>' +
      '<div class="bm-market-body"><div class="market-loading">正在从竹林素材市场加载…</div></div>';
    wrap.appendChild(drawer);
    this._drawer = drawer;
    this._filterEl = drawer.querySelector('.bm-market-filterbar');
    this._bodyEl = drawer.querySelector('.bm-market-body');
    // 【太极语言复用】竖向抽屉滚动区挂垂直太极滑轨（同横向货架细轨+玉珠语言）；
    // 滑轨 DOM 挂在 drawer 上（body 内容反复重渲不换节点，scroll 监听保持有效）
    if (typeof TaijiScrubber !== 'undefined') {
      this._drawerScrubber = TaijiScrubber.attachVertical({ host: drawer, scroller: this._bodyEl, label: '素材滑轨' });
    }
    drawer.querySelector('.bm-market-collapse-all').addEventListener('click', (e) => {
      e.stopPropagation();
      this._toggleAllSeries();
    });
    // 刷新：绕过宿主 TTL 缓存强制重拉清单（作者更新后立即看到「可更新」）
    drawer.querySelector('.bm-market-refresh').addEventListener('click', () => {
      this._loadMarket(true);
    });
    drawer.querySelector('.bm-market-close').addEventListener('click', () => {
      this.close();
    });
    // 抽屉内交互不冒泡到画布（避免触发平移 / 取消选中）
    drawer.addEventListener('pointerdown', (e) => e.stopPropagation());
    drawer.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    drawer.querySelectorAll('.bm-market-view-btn').forEach((b) => {
      b.addEventListener('click', (e) => { e.stopPropagation(); this.setView(b.getAttribute('data-view')); });
    });
    this._bindSearch(drawer);
    this._syncViewButtons();
  },

  /** 工具栏下挂横向货架：锚在 .tw-zoom-bar 下沿，不铺满画布；复用抽屉的搜索/筛选/清单渲染 */
  _ensureShelf() {
    if (this._shelf) return;
    const wrap = this._wrap;
    const shelf = document.createElement('div');
    shelf.className = 'bm-market-shelf';
    shelf.setAttribute('role', 'region');
    shelf.setAttribute('aria-label', '素材市场（工具栏下挂横向货架）');
    shelf.innerHTML =
      '<div class="bm-market-head">' +
        // 头部与居中工具栏同一行：左组贴左、右组贴右，工具栏夹在中间（两端仍铺满画布）
        '<div class="bm-market-shelf-left">' +
          '<span class="bm-market-title">素材市场</span>' +
          '<div class="bm-market-filterbar"></div>' +
          SearchBar.buttonHtml('bm-market-search-toggle') +
        '</div>' +
        '<div class="bm-market-shelf-right">' +
          '<button type="button" class="bm-market-collapse-all" aria-label="折叠全部系列" title="折叠全部系列" aria-pressed="false">' + ICON_COLLAPSE_ALL + '</button>' +
          '<button type="button" class="bm-market-refresh" aria-label="刷新素材清单" title="刷新">' + ICON_REFRESH + '</button>' +
          '<button type="button" class="bm-market-view-btn" data-view="shelf" aria-label="工具栏下挂横向货架" title="横向货架" aria-pressed="false">' + ICON_SHELF + '</button>' +
          '<button type="button" class="bm-market-view-btn" data-view="drawer" aria-label="右侧竖列表" title="竖排列表" aria-pressed="false">' + ICON_LIST + '</button>' +
          '<button type="button" class="bm-market-close" aria-label="收起素材市场" title="收起">' + ICON_CLOSE + '</button>' +
        '</div>' +
      '</div>' +
      // 搜索条在头行下方占一行；展开时货架整体增高 40px（见 CSS is-search-bar-open），
      // 不覆盖卡片也不压矮 134px 轨道
      SearchBar.barHtml({
        label: '搜索素材', placeholder: '搜索名称 / 作者 / 系列…', showCount: true,
      }) +
      '<div class="bm-market-body bm-market-shelf-body">' +
        '<div class="market-list bm-market-shelf-track"><div class="market-loading">正在从竹林素材市场加载…</div></div>' +
        // 专用滑杆：把「翻动素材」的命中区从卡片区收敛到这条细轨，杜绝与画布贴纸/拖素材手势冲突
        '<div class="bm-market-shelf-scrubber" role="slider" tabindex="0" aria-label="素材滑轨" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">' +
          // 复用打字机太极印的同一图案，做滑轨的个性化抓手
          '<div class="bm-market-shelf-scrub-thumb">' +
            '<svg viewBox="0 0 64 64" aria-hidden="true">' +
              '<circle class="tw-taiji-field" cx="32" cy="32" r="30"></circle>' +
              '<path class="tw-taiji-yin" d="M32 2 A30 30 0 0 0 32 62 A15 15 0 0 1 32 32 A15 15 0 0 0 32 2 Z"></path>' +
              '<circle class="tw-taiji-eye-light" cx="32" cy="17" r="4"></circle>' +
              '<circle class="tw-taiji-eye-dark" cx="32" cy="47" r="4"></circle>' +
            '</svg>' +
          '</div>' +
        '</div>' +
      '</div>';
    // 与文件组画廊同为 flex 同级节点，但**不能照抄画廊的 insertBefore(canvasLayer) 锚点**：
    // 运行时 .tw-canvas(flex:1) 与 .tw-mm 都是层根直接子级，querySelector('.tw-mm') 会命中后者，
    // 把货架插到 .tw-canvas 之后 → 被 flex:1 的画布顶到下方（画廊因显式 hidden 了画布才没暴露）。
    // 货架不隐藏画布，故必须固定插到层根第一个子级，才能与顶部居中工具栏同高。
    wrap.insertBefore(shelf, wrap.firstChild);
    this._shelf = shelf;
    this._shelfFilterEl = shelf.querySelector('.bm-market-filterbar');
    this._shelfBodyEl = shelf.querySelector('.bm-market-shelf-body');
    this._shelfTrackEl = shelf.querySelector('.bm-market-shelf-track');
    this._shelfScrubEl = shelf.querySelector('.bm-market-shelf-scrubber');
    this._shelfScrubThumbEl = shelf.querySelector('.bm-market-shelf-scrub-thumb');
    // 事件委托绑在常驻轨道上：每次重绘 innerHTML 后无需重绑，也不会叠加重复监听
    this._shelfTrackEl.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.bm-shelf-series') : null;
      if (!btn) return;
      e.stopPropagation();
      this._toggleSeries(btn.getAttribute('data-series'));
    });
    this._bindShelfScrubber();
    this._bindShelfDragIntent();
    shelf.querySelector('.bm-market-collapse-all').addEventListener('click', (e) => {
      e.stopPropagation();
      this._toggleAllSeries();
    });
    shelf.querySelector('.bm-market-refresh').addEventListener('click', (e) => {
      e.stopPropagation();
      this._loadMarket(true);
    });
    shelf.querySelectorAll('.bm-market-view-btn').forEach((b) => {
      b.addEventListener('click', (e) => { e.stopPropagation(); this.setView(b.getAttribute('data-view')); });
    });
    shelf.querySelector('.bm-market-close').addEventListener('click', (e) => {
      e.stopPropagation();
      this.close();
    });
    shelf.addEventListener('pointerdown', (e) => e.stopPropagation());
    // 【滚轮翻动货架】垂直滚轮（鼠标主通道）转横向 scrollLeft；筛选条/输入框内放行原生
    // （filterbar 是独立横向可滚区）；触控板横滑（deltaX 主导）不拦截、保留原生惯性；
    // stopPropagation 维持货架浮层语义（滚轮永不平移画布，滚到头自然停住）。
    // scroll 事件已驱动太极珠同步（_bindShelfScrubber），无需额外 sync。
    shelf.addEventListener('wheel', (e) => {
      e.stopPropagation();
      const t = e.target;
      if (t && typeof t.closest === 'function' && t.closest('.bm-market-filterbar, input, textarea, select')) return;
      const track = this._shelfTrackEl;
      if (!track) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;   // 触控板横滑：放行原生（保留惯性）
      const dy = e.deltaY;
      if (!dy) return;
      e.preventDefault();
      // deltaMode=1（Firefox 按行）换算成像素（约 32px/行）
      track.scrollLeft += dy * (e.deltaMode === 1 ? 32 : 1);
    }, { passive: false });
    // 横货架搜索只由 _bindShelfSearchToggle（⌕ 展开模式）绑定；
    // 不要再调 _bindSearch（常驻模式）——会抢占 input.dataset.searchBound 守卫导致 Esc/防抖失效
    this._bindShelfSearchToggle(shelf);
    this._syncViewButtons();
  },

  /** 横版搜索与竖抽屉/文件组统一：点头部 ⌕ 在头部下方展开搜索条，再点/Esc/空失焦收回。 */
  _bindShelfSearchToggle(shelf) {
    this._shelfSearchBar = SearchBar.bind({
      host: shelf,
      btn: shelf.querySelector('.bm-market-search-toggle'),
      query: () => this._query,
      getTimer: () => this._shelfSearchTimer,
      setTimer: (t) => { this._shelfSearchTimer = t; },
      onDraft: (q) => this._syncResultCount(q),
      onQuery: (q) => this._onSearchQuery(q, 'shelf'),
    });
    return this._shelfSearchBar;
  },

  /** 专用滑杆驱动横向轨道：把「翻动货架」的命中区收敛到滑轨，卡片区不再响应平移，
   *  彻底避免与画布贴纸选中/拖动及缩略图拖到画布落素材冲突；滚轮横滚仍可用。 */
  _bindShelfScrubber() {
    const track = this._shelfTrackEl, bar = this._shelfScrubEl, thumb = this._shelfScrubThumbEl;
    if (!track || !bar || !thumb) return;
    const geometry = () => {
      const bw = bar.clientWidth || 1;
      const tw = 26;   // 太极珠抓手固定直径，与 CSS 一致
      return { bw, tw, travel: Math.max(0, bw - tw), maxScroll: Math.max(0, track.scrollWidth - track.clientWidth) };
    };
    const applyRatio = (ratio) => {
      const g = geometry();
      if (g.maxScroll <= 0) return;
      track.scrollLeft = Math.max(0, Math.min(1, ratio)) * g.maxScroll;
      this._syncShelfScrubber();
    };
    let drag = null;
    bar.addEventListener('pointerdown', (e) => {
      if (e.button != null && e.button !== 0) return;
      const g = geometry();
      if (g.maxScroll <= 0) return;
      const rect = bar.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const curLeft = parseFloat((thumb.style.transform || '').replace(/[^0-9.-]/g, '')) || 0;
      const onThumb = x >= curLeft && x <= curLeft + g.tw;
      drag = { id: e.pointerId, grab: onThumb ? x - curLeft : g.tw / 2 };
      try { bar.setPointerCapture(e.pointerId); } catch (_) {}
      bar.classList.add('is-dragging');
      applyRatio((x - drag.grab) / Math.max(1, g.travel));
    });
    bar.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const rect = bar.getBoundingClientRect();
      applyRatio((e.clientX - rect.left - drag.grab) / Math.max(1, geometry().travel));
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      bar.classList.remove('is-dragging');
      try { bar.releasePointerCapture(e.pointerId); } catch (_) {}
    };
    bar.addEventListener('pointerup', end);
    bar.addEventListener('pointercancel', end);
    // 【P3】blur/resize 监听幂等：_bindShelfScrubber 随货架重建反复调用，匿名闭包无引用
    // 无法摘除 → 每次重建多挂一份（旧闭包持旧 bar）。改存引用、先摘旧再挂新。
    if (this._onShelfBlur) window.removeEventListener('blur', this._onShelfBlur);
    this._onShelfBlur = () => { drag = null; bar.classList.remove('is-dragging'); };
    if (typeof window !== 'undefined') window.addEventListener('blur', this._onShelfBlur);
    track.addEventListener('scroll', () => this._syncShelfScrubber(), { passive: true });
    if (this._onShelfResize) window.removeEventListener('resize', this._onShelfResize);
    this._onShelfResize = () => this._syncShelfScrubber();
    if (typeof window !== 'undefined') window.addEventListener('resize', this._onShelfResize);
    bar.addEventListener('keydown', (e) => {
      const step = 120;
      if (e.key === 'ArrowRight') track.scrollLeft += step;
      else if (e.key === 'ArrowLeft') track.scrollLeft -= step;
      else if (e.key === 'Home') track.scrollLeft = 0;
      else if (e.key === 'End') track.scrollLeft = track.scrollWidth;
      else return;
      e.preventDefault();
      this._syncShelfScrubber();
    });
  },

  /** 滑块长度按「可视宽度 / 总宽度」缩放，位置按 scrollLeft 比例；素材不足一屏时隐藏滑杆 */
  _syncShelfScrubber() {
    const track = this._shelfTrackEl, bar = this._shelfScrubEl, thumb = this._shelfScrubThumbEl;
    if (!track || !bar || !thumb) return;
    const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
    // 折叠/筛选会缩短轨道：先把越界的 scrollLeft 夹回新上限，再算比例，防止太极珠停在旧位置
    if (track.scrollLeft > maxScroll) track.scrollLeft = maxScroll;
    bar.classList.toggle('is-idle', maxScroll <= 0);
    const bw = bar.clientWidth || 1;
    const tw = 26;
    const travel = Math.max(0, bw - tw);
    const ratio = maxScroll > 0 ? Math.max(0, Math.min(1, track.scrollLeft / maxScroll)) : 0;
    thumb.style.width = tw + 'px';
    thumb.style.transform = 'translateX(' + Math.round(ratio * travel) + 'px)';
    bar.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  },

  /** 轨道拖拽「方向锁」：按下后看首个超过 8px 的位移方向——
   *  横向先到 = 逛货架（滚动轨道，且在捕获阶段拦掉 dragstart，不把素材拎起来）；
   *  纵向先到且落点是可以拖的缩略图 = 才放行「拖到画布落素材」。
   *  按钮 / 输入框 / 滑杆不参与。 */
  _bindShelfDragIntent() {
    const shelf = this._shelf, track = this._shelfTrackEl;
    if (!shelf || !track) return;
    let lock = null;   // null | 'h' 横向滚轨道 | 'v' 纵向取素材 | 'n' 忽略
    let start = null;
    shelf.addEventListener('pointerdown', (e) => {
      if (e.button != null && e.button !== 0) return;
      const t = e.target;
      if (t && t.closest && t.closest('.market-btn, input, .bm-market-shelf-scrubber, .bm-market-search-toggle, .bm-shelf-series')) return;
      const thumb = t && t.closest ? t.closest('.bm-market-thumb') : null;
      const canExtract = !!(thumb && thumb.getAttribute('draggable') === 'true');
      start = { x: e.clientX, y: e.clientY, scroll: track.scrollLeft, canExtract };
      lock = null;
    }, true);
    if (this._onShelfDragMove) window.removeEventListener('pointermove', this._onShelfDragMove);
    this._onShelfDragMove = (e) => {
      if (!start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      const adx = Math.abs(dx), ady = Math.abs(dy);
      if (lock === null) {
        // 阈值必须小于浏览器原生 dragstart 的启动阈值（Chromium 约 4~5px）：
        // 否则纵向拖缩略图时 dragstart 先于 lock 定方向触发，此时 lock 还是 null 被拦 → 第一次拖不起来。
        if (Math.max(adx, ady) < 2) return;
        if (ady > adx) lock = start.canExtract ? 'v' : 'n';   // 纵向：只有可拖缩略图才提取，否则忽略
        else lock = 'h';                                      // 横向：一律滚轨道
      }
      if (lock === 'h') track.scrollLeft = start.scroll - dx;
    };
    window.addEventListener('pointermove', this._onShelfDragMove);
    const end = () => { lock = null; start = null; };
    if (this._onShelfDragEnd) {
      window.removeEventListener('pointerup', this._onShelfDragEnd);
      // 【P3】旧 end 的 pointercancel 也必须对称摘除：每次重建货架只摘 pointerup，
      // pointercancel 引用随重建持续累积（旧闭包持旧 track 引用）。
      window.removeEventListener('pointercancel', this._onShelfDragEnd);
    }
    this._onShelfDragEnd = end;
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    // 只有「纵向已锁且落点可拖」才放行原生 dragstart；其余（横向/未定向/非缩略图）一律拦掉
    if (this._onShelfDragStart) shelf.removeEventListener('dragstart', this._onShelfDragStart, true);
    this._onShelfDragStart = (e) => {
      if (lock === 'v') return;
      if (e.cancelable !== false) e.preventDefault();
      e.stopPropagation();
    };
    shelf.addEventListener('dragstart', this._onShelfDragStart, true);
  },

  /** 下挂货架：点击画布不再收起（它只占顶部一条，不应干扰画布选卡/拖贴纸），
   *  收起只走 × / 工具栏入口再点 / Esc。货架跨画布操作保持常驻展开。 */
  _bindShelfEscCloser() {
    if (this._onShelfEsc) document.removeEventListener('keydown', this._onShelfEsc);
    this._onShelfEsc = (e) => {
      if (e.key === 'Escape' && this._shelf && this._shelf.classList.contains('is-open')) this.close();
    };
    document.addEventListener('keydown', this._onShelfEsc);
  },

  /** 竖抽屉常驻搜索条绑定（防抖 / Esc 清空 / × 清空由 SearchBar 统一处理） */
  _bindSearch(drawer) {
    this._drawerSearchBar = SearchBar.bind({
      host: drawer,
      alwaysVisible: true,
      query: () => this._query,
      getTimer: () => this._drawerSearchTimer,
      setTimer: (t) => { this._drawerSearchTimer = t; },
      onDraft: (q) => this._syncResultCount(q),
      onQuery: (q) => this._onSearchQuery(q, 'drawer'),
    });
    return this._drawerSearchBar;
  },

  /** 清空搜索与形态筛选，恢复全量清单（不做持久化，与 _typeFilter 同策略） */
  _clearSearch() {
    if (this._shelfSearchTimer) { clearTimeout(this._shelfSearchTimer); this._shelfSearchTimer = 0; }
    if (this._drawerSearchTimer) { clearTimeout(this._drawerSearchTimer); this._drawerSearchTimer = 0; }
    if (this._searchTimer) { clearTimeout(this._searchTimer); this._searchTimer = 0; }
    this._query = '';
    this._typeFilter = '';
    [this._drawer, this._shelf].forEach((root) => {
      if (!root) return;
      // 仅横版货架（⌕ 展开模式）收起搜索条并撤掉增高；竖抽屉搜索条常驻
      if (root.classList.contains('bm-market-shelf')) {
        const bar = root.querySelector('.bm-market-searchbar');
        const btn = root.querySelector('.bm-market-search-toggle');
        if (bar) bar.hidden = true;
        if (btn) btn.setAttribute('aria-expanded', 'false');
        root.classList.remove('is-search-bar-open');
      }
      const input = root.querySelector('.bm-market-search');
      const clear = root.querySelector('.bm-market-search-clear');
      if (input) input.value = '';
      if (clear) clear.hidden = true;
    });
    this._renderMarketBody(this._allMaterials);
  },

  /** 搜索查询提交：_query 是单一真源，同步两视图输入框后再重绘（含结果数） */
  _onSearchQuery(q, from) {
    if (this._query === q) return;   // 空查询收起 ⌕ / Esc 不重绘 204 张卡，避免开关瞬帧掉帧
    this._query = q;
    // 只回填「另一视图」的输入框：若连提交方一起 syncQuery，会把刚被 Esc/× 清空的输入框写回旧查询；
    // 且必须在新 _query 落定后再 sync，否则回填的是旧值。
    if (from !== 'drawer' && this._drawerSearchBar && typeof this._drawerSearchBar.syncQuery === 'function') {
      this._drawerSearchBar.syncQuery();
    }
    if (from !== 'shelf' && this._shelfSearchBar && typeof this._shelfSearchBar.syncQuery === 'function') {
      this._shelfSearchBar.syncQuery();
    }
    this._renderMarketBody(this._allMaterials);
  },

  /** 输入期 0ms 即时反馈：只更新两视图结果数（102 素材约 0.4ms），
   *  120ms 防抖后再做完整 DOM 重绘 —— 消除「敲完字等结果数」的感知卡顿。 */
  _syncResultCount(q) {
    const query = (q || '').trim();
    const count = this._filterMaterials(this._allMaterials || [], query, this._typeFilter).length;
    const text = (query || this._typeFilter) ? ('找到 ' + count + ' 个') : ('共 ' + count + ' 个');
    [this._drawer, this._shelf].forEach((root) => {
      const c = root && root.querySelector('.bm-market-result-count');
      if (c) c.textContent = text;
    });
  },

  /** 加载态/错误态同步写入两视图 body；货架必须写入常驻轨道节点，
   *  不能替换 _shelfBodyEl.innerHTML —— 那会销毁绑着按住拖动监听的 _shelfTrackEl，
   *  导致随后 _renderMarketBody 把卡片写进脱离 DOM 的旧节点、货架空白。 */
  _setBodiesHtml(html) {
    if (this._bodyEl) this._bodyEl.innerHTML = html;
    if (this._shelfTrackEl) this._shelfTrackEl.innerHTML = html;
    else if (this._shelfBodyEl) this._shelfBodyEl.innerHTML = html;
  },

  async _loadMarket(force) {
    // 【P3·竞态令牌】打开面板（cached）后立刻点「刷新」（force）：cached 响应后完成会覆盖
    // force 的结果。代际令牌只让最新一次调用的响应落 DOM。
    const gen = (this._loadMarketGen = (this._loadMarketGen || 0) + 1);
    const stale = () => gen !== this._loadMarketGen;
    const mgr = (typeof window !== 'undefined' && window.storageManager) || null;
    if (!mgr || typeof mgr.fetchMaterialMarketManifest !== 'function') {
      this._setBodiesHtml('<div class="market-empty">素材市场功能暂不可用</div>');
      return;
    }
    this._setBodiesHtml('<div class="market-loading">正在从竹林素材市场加载…</div>');
    let data;
    try {
      data = await mgr.fetchMaterialMarketManifest(!!force);
    if (stale()) return;   // 【P3】已被更新的加载调用取代：丢弃本响应
    } catch (e) {
      this._setBodiesHtml('<div class="market-empty">素材市场加载失败，请稍后重试</div>');
      return;
    }
    this._installedVersions = (data && data.installed) || {}; // 宿主权威版本表 → 「可更新」判定
    const list = (data && data.manifest && data.manifest.materials) || [];
    if (!list.length) {
      this._setBodiesHtml('<div class="market-empty">素材市场暂无素材</div>');
      return;
    }
    await this._restoreCollapsed();
    this._renderMarketBody(list);
  },

  /** 当前宿主插件版本（bridge 经 app:ready 下发）；未下发时返回空串 → 门控按「无从比较」放行，不误杀 */
  _appVersion() {
    return (typeof window !== 'undefined' && window.__bambooAppVersion) || '';
  },

  /** 形态筛选 + 搜索的 AND 过滤（纯函数，便于单测）。
   *  搜索字段：name / author / series / id（type 已由 chip 承担，不必重复）。
   *  有查询时按 fuzzyScore 降序（连续/词首命中优先），同分保持 manifest 原序；
   *  无查询时按原序返回（分组主轴仍是 series，搜索只改「哪些素材进组」与组内顺序）。 */
  _filterMaterials(list, query, type) {
    const all = Array.isArray(list) ? list : [];
    const byType = type ? all.filter((m) => (m && m.type || '') === type) : all.slice();
    const q = String(query == null ? '' : query).trim();
    if (!q) return byType;
    const scored = [];
    byType.forEach((m, i) => {
      const fields = [m && m.name, m && m.author, m && m.series, m && m.id];
      let best = 0;
      fields.forEach((f) => { const s = fuzzyScore(f, q); if (s > best) best = s; });
      if (best > 0) scored.push({ m, score: best, i });
    });
    scored.sort((a, b) => (b.score - a.score) || (a.i - b.i));
    return scored.map((x) => x.m);
  },

  /** 形态筛选 chips：只列清单中真实存在的形态并附数量，避免空分类占位（贴纸 / 皮肤 / 字体 / 模板） */
  _typeChipsHtml(list) {
    const LABEL = { sticker: '贴纸', paper: '皮肤', font: '字体', template: '模板' };
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const counts = new Map();
    list.forEach((m) => { const t = m.type || ''; counts.set(t, (counts.get(t) || 0) + 1); });
    const cur = this._typeFilter || '';
    const items = [['', '全部', list.length]].concat(
      ['sticker', 'paper', 'font', 'template'].filter((t) => counts.has(t)).map((t) => [t, LABEL[t] || t, counts.get(t)])
    );
    // 语义：这是「收窄结果集」的筛选开关，不是切换视图的标签页。
    // 按行业/ARIA 契约用 role=group + button aria-pressed，而非 tablist/tab + aria-selected
    // （后者要求配套 tabpanel，且读屏会播报成「标签页」，误导用户以为在切视图）。
    return '<div class="bm-market-filters" role="group" aria-label="按形态筛选素材">' +
      items.map((it) => {
        const on = cur === it[0];
        return '<button type="button" class="bm-market-chip' + (on ? ' is-active' : '') + '" data-type="' + esc(it[0]) + '"' +
          ' aria-pressed="' + (on ? 'true' : 'false') + '" title="只看' + esc(it[1]) + '">' +
          esc(it[1]) + '<span class="bm-market-chip-count">' + it[2] + '</span></button>';
      }).join('') +
      '</div>';
  },

  /** chips 点击 → 切换形态筛选并重绘（筛选态仅本次会话有效，不做持久化） */
  _bindTypeChips(list) {
    [this._filterEl, this._shelfFilterEl].forEach((root) => {
      if (!root) return;
      root.querySelectorAll('.bm-market-chip').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const t = btn.getAttribute('data-type') || '';
          if (this._typeFilter === t) return;
          this._typeFilter = t;
          this._renderMarketBody(list);
        });
      });
    });
  },

  /** 【P2·性能】预览隔离缓存：键 = 视图 + 素材 id + 安装态 + version。此前每次重渲
   *  （搜索每击键 / 筛选切换 / 双视图渲染）对全部可见预览各做一遍完整的逐 id 替换与
   *  <style> 作用域化（字符串处理 O(preview 长度)），且抽屉与货架两视图对同一批素材
   *  各做一遍 —— 大清单下输入搜索明显卡顿。前缀改用素材 id（屏内天然唯一），不再用
   *  序号 i（i 随排序漂移会让缓存键失效）。仅 preview 非空时调用。 */
  _isolatedPreview(m, preview, installed, forShelf) {
    const isoKey = (forShelf ? 's|' : 't|') + m.id + '|' + (installed ? 'i' : 'm') + '|' + (m.version || '');
    if (!this._previewIsolateCache) this._previewIsolateCache = new Map();
    let isolated = this._previewIsolateCache.get(isoKey);
    if (isolated == null) {
      isolated = SvgIsolate.isolate(preview, (forShelf ? 'ms-' : 'mt-') + m.id + '-');
      this._previewIsolateCache.set(isoKey, isolated);
    }
    return isolated;
  },

  /** 单张素材卡 HTML：抽屉分组列表与下挂扁平单排共用，避免两视图逻辑分叉 */
  _marketCardHtml(m, i, appVer, esc, forShelf) {
    const installed = !!this._installed[m.id];
    // D · minAppVersion 门控：素材要求的宿主版本高于当前 → 明确拒绝（不下载 / 不入沙箱 / 不可拖）
    const need = m.minAppVersion || '';
    const blocked = !meetsMinVersion(appVer, need);
    // 货架按住轨道是「平移」，故把拖素材到画布的把手收敛到缩略图；抽屉仍整卡可拖
    const canDrag = installed && !blocked;
    const cardDragAttr = (!forShelf && canDrag) ? ' draggable="true"' : '';
    const thumbDragAttr = (forShelf && canDrag) ? ' draggable="true"' : '';
    // C · schema 预留 previewUrl：优先内联预览（素材自带 / 已装源码回填），缺失再按 URL 懒加载
    const preview = installed && this._installed[m.id].preview ? this._installed[m.id].preview : (m.preview || '');
    const thumb = preview
      ? '<div class="bm-market-thumb"' + thumbDragAttr + '>' + this._isolatedPreview(m, preview, installed, forShelf) + '</div>'
      : (m.previewUrl
          ? '<div class="bm-market-thumb"' + thumbDragAttr + '><img class="bm-market-thumb-img" loading="lazy" decoding="async" alt="" src="' + esc(m.previewUrl) + '"></div>'
          : '<div class="bm-market-thumb bm-market-thumb-empty"' + thumbDragAttr + '>无预览</div>');
    const typeLabel = m.type === 'sticker' ? '贴纸'
      : (m.type === 'paper' ? '皮肤'
        : (m.type === 'font' ? '字体'
          : (m.type === 'template' ? '模板' : (m.type || ''))));
    // B · 「可更新」：以宿主权威版本表比对（与主题 / 模块市场同式）
    const ver = m.version || '';
    const rec = this._installedVersions[m.id];
    const hasUpdate = installed && !!ver && !!rec && rec.version !== ver;
    const ICON = {
      download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
      trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>',
      ban: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>'
    };
    const btn = blocked
      ? '<button class="market-btn install is-blocked" disabled data-id="' + esc(m.id) + '" title="不可用" aria-label="不可用">' + ICON.ban + '</button>'
      : (!installed
          ? '<button class="market-btn install" data-id="' + esc(m.id) + '" data-url="' + esc(m.url || '') + '" data-version="' + esc(ver) + '" data-min-app="' + esc(need) + '" title="下载" aria-label="下载">' + ICON.download + '</button>'
          : (hasUpdate
              ? '<button class="market-btn install" data-action="update" data-id="' + esc(m.id) + '" data-url="' + esc(m.url || '') + '" data-version="' + esc(ver) + '" data-min-app="' + esc(need) + '" title="更新" aria-label="更新">' + ICON.download + '</button>' +
                '<button class="market-btn uninstall" data-id="' + esc(m.id) + '" title="删除" aria-label="删除">' + ICON.trash + '</button>'
              : '<button class="market-btn uninstall" data-id="' + esc(m.id) + '" title="删除" aria-label="删除">' + ICON.trash + '</button>'));
    // 货架隐藏名称列（预览已直观），用 title 兜底可读性：悬停仍可看到素材名
    const shelfTitle = forShelf ? ' title="' + esc(m.name || m.id) + '"' : '';
    return '<div class="market-card bm-material-card' + (installed ? ' installed' : '') + '"' + cardDragAttr +
      ' data-id="' + esc(m.id) + '" data-type="' + esc(m.type || '') + '"' + shelfTitle + '>' +
      thumb +
      '<div class="market-card-main">' +
        '<div class="market-card-head">' +
          '<span class="market-card-name">' + esc(m.name || m.id) + '</span>' +
          (hasUpdate ? '<span class="market-update-badge">可更新 v' + esc(ver) + '</span>' : '') +
          '<span class="bm-material-type">' + typeLabel + '</span>' +
        '</div>' +
        (m.author ? '<div class="market-card-author">作者：' + esc(m.author) + (m.version ? ' · v' + esc(m.version) : '') + '</div>' : '') +
        (blocked
          ? '<div class="bm-market-hint is-blocked">需插件 ≥ v' + esc(need) + '</div>'
          : (installed ? '<div class="bm-market-hint">拖入画布使用</div>' : '')) +
      '</div>' +
      '<div class="market-card-actions">' + btn + '</div>' +
    '</div>';
  },

  /** 系列展示名（两视图单一真源）：有 series 加「系列」后缀，无 series 统一叫「其他素材」 */
  _seriesLabel(key) {
    const k = String(key == null ? '' : key).trim();
    return k ? k + '系列' : '其他素材';
  },

  /** 系列有效折叠态（两视图单一真源；未分组素材用 __other__；与筛选完全解耦） */
  _isSeriesCollapsed(key) {
    return !!this._collapsed[key || '__other__'];
  },

  /** 按 series 归组（两视图共用）：桶顺序与组内顺序都沿用清单原序，无 series 归入空 key */
  _groupMaterials(list) {
    const order = [];
    const buckets = new Map();
    (Array.isArray(list) ? list : []).forEach((m) => {
      if (!m) return;
      const key = m.series || '';
      if (!buckets.has(key)) { buckets.set(key, []); order.push(key); }
      buckets.get(key).push(m);
    });
    return order.map((key) => ({ key, items: buckets.get(key) }));
  },

  /** 下挂货架的扁平单排：与抽屉同源分组/命名/计数；系列切换处插一枚可点按竖排系列名
   *  （折叠＝隐藏该系列卡片，只留常驻按钮以便再次展开），所有卡片仍在同一水平带内。 */
  _shelfTrackHtml(view, appVer, esc, nextSeq) {
    return this._groupMaterials(view).map(({ key, items }) => {
      const label = this._seriesLabel(key);
      const collapsed = this._isSeriesCollapsed(key);
      const keyAttr = esc(key || '__other__');
      const tag = '<button type="button" class="bm-shelf-series' + (collapsed ? ' is-collapsed' : '') + '"' +
        ' data-series="' + keyAttr + '" aria-expanded="' + (!collapsed) + '"' +
        ' title="' + esc((collapsed ? '展开' : '收起') + label) + '">' +
        '<span class="bm-shelf-series-name">' + esc(label) + '</span>' +
        '<span class="bm-shelf-series-count">' + items.length + '</span>' +
        '<span class="bm-market-group-arrow" aria-hidden="true"></span>' +
        '</button>';
      // 卡片包一层 flex 行容器（与轨道同 gap/align-items，视觉仍是扁平单排）：折叠时只切容器 is-collapsed
      const cards = items.map((m) => this._marketCardHtml(m, nextSeq(), appVer, esc, true)).join('');
      return tag + '<div class="bm-shelf-series-items' + (collapsed ? ' is-collapsed' : '') + '" data-series="' + keyAttr + '">' + cards + '</div>';
    }).join('');
  },

  _renderMarketBody(list) {
    const el = this;
    if (Array.isArray(list)) this._allMaterials = list;   // 缓存清单：搜索/筛选重绘无需回源
    const all = this._allMaterials || [];
    // D · 宿主版本（bridge 经 app:ready 下发）；未下发时为空串 → 门控放行，不误杀
    const appVer = this._appVersion();
    // 文本统一转义：原实现 name/author 未转义，新增 series 入 DOM 时一并补上
    const esc = this._escHtml;
    // 形态 chips 数量基于全量清单（搜索不该改变「各形态共有多少」的可选项计数）
    const chipsHtml = this._typeChipsHtml(all);
    if (this._filterEl) this._filterEl.innerHTML = chipsHtml;
    if (this._shelfFilterEl) this._shelfFilterEl.innerHTML = chipsHtml;
    // 形态筛选 + 搜索 AND 组合只算一次，结果同时喂给两视图计数、活动视图卡片与折叠按钮态
    const view = this._filterMaterials(all, this._query, this._typeFilter);
    // 结果计数常驻可见（行业契约：筛选后必须能看到结果数，避免「素材变少」被误读成数据丢失）
    const countText = (this._query || this._typeFilter) ? ('找到 ' + view.length + ' 个') : ('共 ' + view.length + ' 个');
    [this._drawer, this._shelf].forEach((root) => {
      const c = root && root.querySelector('.bm-market-result-count');
      if (c) c.textContent = countText;
    });
    if (!view.length) {
      this._setBodiesHtml('<div class="market-empty">没有匹配的素材<button type="button" class="bm-market-clear-all">清除筛选</button></div>');
      this._syncExpandAllButton([]);       // 空结果：禁用一键折叠，按钮态与空列表一致
      this._scheduleShelfScrubber();       // 空态货架滑轨同步归 is-idle
      if (this._drawerScrubber) this._drawerScrubber.sync();   // 空态内容变短：太极滑轨同步（不足一屏自动 is-idle）
      this._bindTypeChips(all);
      [this._bodyEl, this._shelfBodyEl].forEach((body) => {
        const clearEmpty = body && body.querySelector('.bm-market-clear-all');
        if (clearEmpty) clearEmpty.addEventListener('click', () => this._clearSearch());
      });
      return;
    }
    // 按 series 分组：与货架共用同一归组与命名（_groupMaterials / _seriesLabel），避免两视图口径分叉
    const grouped = this._groupMaterials(view);
    let seq = 0; // 全局递增：保证 SvgIsolate 的实例前缀在分组后仍唯一
    const groups = grouped.map(({ key, items }) => {
      const collapsed = this._isSeriesCollapsed(key);
      const cards = items.map((m) => this._marketCardHtml(m, seq++, appVer, esc)).join('');
      const keyAttr = esc(key || '__other__');
      return '<div class="bm-market-group' + (collapsed ? ' is-collapsed' : '') + '" data-series="' + keyAttr + '">' +
          '<button type="button" class="bm-market-group-head" data-series="' + keyAttr + '" aria-expanded="' + (!collapsed) + '">' +
            '<span class="bm-market-group-arrow"></span>' +
            '<span class="bm-market-group-name">' + esc(this._seriesLabel(key)) + '</span>' +
            '<span class="bm-market-group-count">' + items.length + '</span>' +
          '</button>' +
          '<div class="market-list">' + cards + '</div>' +
        '</div>';
    }).join('');
    // 两视图共享清单与折叠态（双视图实时同步是既有契约，不能只重建活动视图）
    if (this._bodyEl) this._bodyEl.innerHTML = groups;
    // 下挂货架：扁平单排（所有素材同一水平带，无纵向堆叠/竖向滚动）；
    // 系列名以竖排分隔标签嵌在同一水平带中，不另起一行。轨道节点常驻，按住拖动平移不丢监听。
    this._renderShelfTrack(view);
    if (this._drawerScrubber) this._drawerScrubber.sync();   // 内容高度变化：太极滑轨同步（RO 的观察子节点随 innerHTML 换代，靠这里兜底）
    this._syncExpandAllButton(grouped);
    // 形态 chips 点击 → 切换筛选并重绘
    this._bindTypeChips(all);

    // 两视图共用同一套卡片事件绑定（折叠/安装/卸载/拖拽），避免逻辑分叉
    [this._bodyEl, this._shelfBodyEl].forEach((body) => {
      if (!body) return;
      // 组头点击 → 折叠/展开（卡片始终渲染，靠 CSS 隐藏，切换无需重绘）
      body.querySelectorAll('.bm-market-group-head').forEach((h) => {
        h.addEventListener('click', (e) => {
          e.stopPropagation();
          const key = h.getAttribute('data-series');
          const group = h.closest('.bm-market-group');
          const collapsed = !group.classList.contains('is-collapsed');
          group.classList.toggle('is-collapsed', collapsed);
          h.setAttribute('aria-expanded', String(!collapsed));
          el._collapsed[key] = collapsed;
          el._syncGroupCollapsed(key, collapsed);
          el._syncShelfSeriesCollapsed(key, collapsed);
          el._syncExpandAllButton();
          el._scheduleShelfScrubber();
          el._persistCollapsed();
        });
      });

      body.querySelectorAll('.market-btn.install').forEach((b) => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          el._install(b.getAttribute('data-id'), b.getAttribute('data-url'), b.getAttribute('data-version') || '', b.getAttribute('data-action') === 'update', b.getAttribute('data-min-app') || '');
        });
      });
      body.querySelectorAll('.market-btn.uninstall').forEach((b) => {
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          el._uninstall(b.getAttribute('data-id'));
        });
      });
      const bindDragStart = (handle) => {
        handle.addEventListener('dragstart', (e) => {
          const card = handle.closest('.bm-material-card');
          if (!card || !e.dataTransfer) return;
          const id = card.getAttribute('data-id');
          e.dataTransfer.setData('text/plain', JSON.stringify({ id, type: card.getAttribute('data-type') }));
          e.dataTransfer.effectAllowed = 'copy';
        });
      };
      body.querySelectorAll('.bm-material-card.installed').forEach(bindDragStart);
      // 货架把拖拽把手收敛在缩略图，避免与「按住水平拖轨道」冲突
      body.querySelectorAll('.bm-market-thumb[draggable="true"]').forEach(bindDragStart);
    });
  },

  async _install(id, url, ver, isUpdate, minApp) {
    const mgr = (typeof window !== 'undefined' && window.storageManager) || null;
    if (!mgr || typeof mgr.installMarketMaterial !== 'function') return;
    // D · 门控兜底：渲染层已禁用按钮，这里再挡一层（防外部直接调用 / 旧 DOM），并给出明确提示
    if (!meetsMinVersion(this._appVersion(), minApp)) {
      if (typeof Toast !== 'undefined') Toast.showToast('该素材需插件 ≥ v' + (minApp || '?') + '，请先更新插件', 'error');
      return;
    }
    const code = await mgr.installMarketMaterial(id, url, ver);
    if (!code) { if (typeof Toast !== 'undefined') Toast.showToast('下载失败', 'error'); return; }
    const material = this._sandboxEval(code, id);
    if (!material) { if (typeof Toast !== 'undefined') Toast.showToast('素材格式错误', 'error'); return; }
    material.__code = code;
    material.version = ver || '';   // 记下版本：_persist 写回 materialInstalled 时保留，供「可更新」比对
    this._installed[id] = material;
    this._registerInstalled(material, id);
    await this._persist();
    await this._rerender();
    if (typeof Toast !== 'undefined') Toast.showToast('「' + (material.name || id) + '」' + (isUpdate ? '已更新到 v' + (ver || '最新') : '已下载，拖入画布使用'), 'success');
  },

  async _uninstall(id) {
    const m = this._installed[id];
    if (!m) return;
    // 【软删除·可见性①】卸载前检测画布引用：贴纸数据保留（重装素材即无损恢复），
    // 但引用它的贴纸将转为「素材已卸载」占位 —— 必须让用户知情（failure-visible 红线：
    // 此前卸载无任何引用提示，重启后贴纸静默消失，用户视角等同数据丢失）。
    const usedBy = (this._canvasStickers || []).filter((s) => s && s.material === id);
    if (m.type === 'paper') {
      const style = byId('bm-paper-' + id);
      if (style) style.remove();
      unregisterMarketPaper(m.name);
    } else if (m.type === 'font') {
      const style = byId('bm-font-' + id);
      if (style) style.remove();
      unregisterMarketFont(m.name);
    }
    delete this._installed[id];
    delete this._stickers[id];
    delete this._papers[id];
    delete this._fonts[id];
    delete this._templates[id];
    // 【软删除·可见性②】已挂载的引用贴纸立刻转为占位（不等下次重建），并驱逐其隔离缓存。
    // rec 数据原样保留（_saveStickers 继续持久化引用）→ 重装同 id 素材后 _rebuildStickersFromArray
    // 会用真实素材重建，贴纸原样恢复。
    for (const s of usedBy) {
      if (m) { try { evictStickerIsolate(m, s.id); } catch (_) { /* 缓存不可用则忽略 */ } }
      if (s.el && s.el.classList) {
        s.el.classList.add('bm-sticker-missing');
        s.el.title = '素材已卸载：重装该素材即可恢复这张贴纸';
        s.el.textContent = '?';
        s.el.innerHTML = '';
        s.el.textContent = '?';
      }
    }
    if (this._previewIsolateCache) {
      this._previewIsolateCache.delete('s|' + id + '|i|' + (m.version || ''));
      this._previewIsolateCache.delete('t|' + id + '|i|' + (m.version || ''));
    }
    await this._persist();
    await this._rerender();
    const refNote = usedBy.length ? ('（' + usedBy.length + ' 个画布贴纸已转为占位，重装素材可恢复）') : '';
    if (typeof Toast !== 'undefined') Toast.showToast('「' + (m.name || id) + '」已删除' + refNote, 'success');
  },

  /** 按类型把已安装素材接入对应管线（CSS 注入 / 循环注册）；id 为安装时传入的素材 id（素材对象本身无 id 字段） */
  _registerInstalled(material, id) {
    const key = id || material.name;
    if (material.type === 'paper') {
      this._papers[key] = material;
      registerMarketPaper(material.name);
      this._registerStyle(material, 'bm-paper-' + key);
    } else if (material.type === 'font') {
      this._fonts[key] = material;
      registerMarketFont(material.name);
      this._registerStyle(material, 'bm-font-' + key);
    } else if (material.type === 'sticker') {
      this._stickers[key] = material;
    } else if (material.type === 'template') {
      this._templates[key] = material;
    }
  },

  /** 注入素材 css()（纸纹 / 字体共用：@font-face、data-paper/data-font 规则等）。
   *  【Shadow DOM】画中卷跑在 shadowRoot 内，动态 <style> 必须插到 shadowRoot（getStyleMount）；
   *  插到 document.head 会因 shadow 封装穿透不进 .tw-card —— 纸纹/字体 css 全部失效（paper 类素材首曝此坑）。 */
  _registerStyle(material, styleId) {
    let style = byId(styleId);
    if (!style) {
      style = document.createElement('style');
      style.id = styleId;
      getStyleMount().appendChild(style);
    }
    style.textContent = material.css ? material.css() : '';
  },

  async _rerender() {
    const mgr = (typeof window !== 'undefined' && window.storageManager) || null;
    if (!mgr || typeof mgr.fetchMaterialMarketManifest !== 'function') return;
    const data = await mgr.fetchMaterialMarketManifest();
    this._installedVersions = (data && data.installed) || {};
    const list = (data && data.manifest && data.manifest.materials) || [];
    this._renderMarketBody(list);
  },

  /** 持久化：只记 id/版本 —— 素材源码已落盘在宿主「竹林便签素材」目录，重载后经 material:load 按 id 读回。
   *  【键必须与宿主一致】宿主 material:install 写的是 materialInstalled（对象 id→{version,installedAt}）；
   *  早先这里写 installedMaterials(数组) 与宿主不同键、且该键从未落盘，导致重载后恢复读空、
   *  素材不注册、CSS 不注入（市场皮肤重启丢失的根因）。故改写同一键，并保留宿主已写入的
   *  version / installedAt（不清空，否则「可更新」检测失效）；卸载时也靠它把条目摘掉。 */
  async _persist() {
    try {
      const mgr = (typeof window !== 'undefined' && window.storageManager) || null;
      if (mgr && typeof mgr.putSetting === 'function') {
        const prev = this._persistedMeta || {};
        const obj = {};
        Object.keys(this._installed).forEach((id) => {
          const old = prev[id] || {};
          obj[id] = {
            version: (this._installed[id] && this._installed[id].version) || old.version || '',
            installedAt: old.installedAt || Date.now(),
          };
        });
        await mgr.putSetting('materialInstalled', obj);
        this._persistedMeta = obj;
      }
    } catch (e) {
      console.warn('[MaterialMarket] 持久化失败:', e && e.message);
    }
  },

  /** 系列分组折叠态持久化：只记 series -> 是否收起，重载后保留用户的展开/收起习惯 */
  async _persistCollapsed() {
    try {
      const mgr = (typeof window !== 'undefined' && window.storageManager) || null;
      if (mgr && typeof mgr.putSetting === 'function') {
        await mgr.putSetting('marketSeriesCollapsed', this._collapsed);
      }
    } catch (e) {
      console.warn('[MaterialMarket] 折叠态持久化失败:', e && e.message);
    }
  },

  async _restoreCollapsed() {
    try {
      const mgr = (typeof window !== 'undefined' && window.storageManager) || null;
      const saved = mgr && typeof mgr.getSetting === 'function' ? await mgr.getSetting('marketSeriesCollapsed') : null;
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) this._collapsed = saved;
    } catch (e) {
      console.warn('[MaterialMarket] 读取折叠态失败:', e && e.message);
    }
    this._syncExpandAllButton();
  },

  /** 重载恢复：按 id 取回源码（优先宿主 material:load 读 vault 文件，取不到则回退持久化里的 code）
   *  并重新评估 / 注册（CSS 重新注入、纸纹与字体循环重新并入） */
  async _restoreInstalled() {
    try {
      const mgr = (typeof window !== 'undefined' && window.storageManager) || null;
      // 【持久化键对齐】宿主持久化的权威键是 materialInstalled（对象 id→{version,installedAt}，
      // 见 AppAPI 的 material:install）。早先这里读 installedMaterials(数组)——与宿主不同键、
      // 且从未落盘 → 永远读空 → 素材不注册、CSS 不注入（市场皮肤重启丢失的根因）。
      // 现以 materialInstalled 为准，并兼容历史键 installedMaterials(数组)。
      let saved = null;
      if (mgr && typeof mgr.getSetting === 'function') {
        saved = await mgr.getSetting('materialInstalled');
        if (!saved) saved = await mgr.getSetting('installedMaterials');
      }
      const arr = Array.isArray(saved)
        ? saved
        : (saved && typeof saved === 'object'
            ? Object.keys(saved).map((id) => Object.assign({ id }, saved[id] || {}))
            : []);
      this._persistedMeta = (!Array.isArray(saved) && saved && typeof saved === 'object') ? saved : {};
      for (const item of arr) {
        if (!item || !item.id) continue;
        let code = item.code || '';
        if (!code && mgr && typeof mgr.loadMarketMaterialCode === 'function') {
          try { code = (await mgr.loadMarketMaterialCode(item.id)) || ''; } catch (_) { code = ''; }
        }
        if (!code) continue;
        try {
          const material = this._sandboxEval(code, item.id);
          if (!material) continue;
          // D · minAppVersion 门控：已装素材要求的宿主版本高于当前 → 不注册（不注入 CSS、不入纸纹/字体列表），
          //     避免依赖新版宿主 API 的素材把画布渲染坏。源码保留，升级插件后自动可用。
          const need = material.minAppVersion || '';
          if (!meetsMinVersion(this._appVersion(), need)) {
            console.warn('[MaterialMarket] 素材 "' + item.id + '" 需插件 ≥ v' + need + '，当前 v' + this._appVersion() + '，本轮不加载');
            continue;
          }
          material.__code = code;
          this._installed[item.id] = material;
          this._registerInstalled(material, item.id);
        } catch (e) {
          console.warn('[MaterialMarket] 恢复素材失败:', item.id, e && e.message);
        }
      }
      const ids = Object.keys(this._installed);
      // 只留极短摘要，且降到 debug 级（默认 Verbose 关时不可见）。
      // 曾把全部素材名 join 出来打印 —— 装了几十个素材时是启动期几十行噪声，
      // 对排查无增益（真出问题看的是下面逐条的 warn）。
      console.debug('[MaterialMarket] 已恢复素材 ' + ids.length + ' 个');
    } catch (e) {
      console.warn('[MaterialMarket] 读取已安装素材失败:', e && e.message);
    }
  },

  /** 安全加载：静态审计 + 沙箱执行，取出 window.__bamboo_material_<id>。
   *  【威胁模型明示（2027-01 审计 P2）】本函数的静态审计是「启发式护栏」而非安全边界：
   *  字符串剥离正则无法覆盖 window['fe'+'tch'] 式拼接，且延迟执行可落在 window 属性恢复
   *  之后 —— 恶意素材有构造性绕过路径。当前的安全假设是「信任市场源（仓库由维护者
   *  发布、CI 闸门把关）」，审计主要防的是素材作者的无意越界（误用 parent/fetch 等），
   *  而非对抗性攻击。若未来开放第三方上传，必须换成真隔离（Worker / sandboxed iframe
   *  + postMessage 协议），不能继续加固正则。 */
  _sandboxEval(code, id) {
    const noStrings = code
      .replace(/`(?:\\.|[^`\\])*`/g, '``')
      .replace(/'(?:\\.|[^'\\])*'/g, "''")
      .replace(/"(?:\\.|[^"\\])*"/g, '""');
    const stripped = noStrings.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const rules = [
      /\bwindow\.parent\b/, /\bwindow\.top\b/, /\bwindow\.opener\b/, /\bfetch\s*\(/,
      /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bdocument\.cookie\b/, /\beval\s*\(/,
      /\bnew\s+Function\s*\(/, /\bimport\s*\(/, /\bimport\s+/, /\bnavigator\.sendBeacon\b/,
    ];
    for (const r of rules) {
      if (r.test(stripped)) {
        console.warn('[MaterialMarket] 素材 "' + id + '" 含被禁止的 API，已拒绝加载');
        return null;
      }
    }
    const BLANK = ['parent', 'top', 'opener', 'fetch', 'XMLHttpRequest', 'WebSocket', 'eval', 'import'];
    const saved = {};
    for (const k of BLANK) {
      try { saved[k] = window[k]; } catch (_) { saved[k] = undefined; }
      try { Object.defineProperty(window, k, { value: undefined, configurable: true, writable: false }); } catch (_) {}
    }
    let result = null;
    try {
      const func = new Function(
        'window', 'self',
        code + '\n;return (typeof window!=="undefined"&&window["__bamboo_material_' + id + '"]!==undefined)?window["__bamboo_material_' + id + '"]:null;'
      );
      result = func(window, window);
    } catch (e) {
      console.error('[MaterialMarket] 执行素材 "' + id + '" 出错:', e && e.message);
    } finally {
      for (const k of BLANK) {
        try { Object.defineProperty(window, k, { value: saved[k], configurable: true, writable: true }); } catch (_) {}
      }
    }
    return result;
  },

  // —— 画布 drop 落卡 ——
  _bindCanvasDrop() {
    const wrap = this._wrap;
    if (!wrap) return;
    // 治本：事件委托到稳定祖先（feature 根，切组/重挂都不动它），不再绑死某个具体 canvas 节点；
    // 先移除旧监听，避免 init 重跑 / 多实例时 handler 累加。
    //
    // 【命中判定为什么不能用 .tw-canvas】
    // .tw-canvas 是「无限画布」的坐标容器：position:relative + 由 JS 施加 transform: translate(panX,panY)
    // （仅平移，见 _applyCanvasTransform），且 background:transparent。因此它的 DOM 矩形
    // （getBoundingClientRect）会随画布平移漂到可视区之外，肉眼既看不出它的边界，也无法用它判定落点。
    // 实测：画布被平移到 rect=[214,1050,…]、而用户在可视区 y≈400 处拖放 → 用 canvas 矩形/子树判定会
    // 误判为“不在画布上” → dragover 不 preventDefault → 浏览器不 firing drop → 表现为“拖不进来”。
    //
    // 正解：凡落在 feature 根(wrap) 内、且不在素材抽屉 / 预览弹窗等 chrome 上，一律视为可落卡区。
    // 落点坐标仍以 canvas.getBoundingClientRect() 换算（该矩形已含 translate，减左/上即得画布局部坐标，
    // 除以缩放比后与卡片坐标系一致）——松手在哪，贴纸就落在哪。
    if (this._onDragOver) {
      wrap.removeEventListener('dragover', this._onDragOver);
      wrap.removeEventListener('drop', this._onDrop);
    }
    const isDropZone = (e) => {
      const t = e.target;
      if (!t || !t.closest) return false;
      if (t.closest('.bm-market-drawer')) return false;   // 素材抽屉自身：不落卡
      if (t.closest('.bm-market-shelf')) return false;    // 下挂横向货架自身：不落卡
      if (t.closest('.tw-doc-gallery')) return false;     // 文件组画廊：组卡片拖拽排序，不落卡
      if (t.closest('.tw-preview-modal')) return false;   // 整篇预览弹窗：不落卡
      return true;
    };
    this._onDragOver = (e) => {
      if (!isDropZone(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    this._onDrop = (e) => {
      if (!isDropZone(e)) return;
      const ctrl = this._ctrl;
      const canvas = ctrl && ctrl._canvas;
      if (!canvas) return;
      let raw = '';
      try { raw = e.dataTransfer ? e.dataTransfer.getData('text/plain') : ''; } catch (_) {}
      if (!raw) return;
      e.preventDefault();
      let payload;
      try { payload = JSON.parse(raw); } catch (_) { return; }
      if (!payload || !payload.id) return;
      const material = this._installed[payload.id];
      if (!material) return;
      const rect = canvas.getBoundingClientRect();
      const s = CanvasViewport.scaleOf(ctrl._canvasOffset) || 1;
      const x = (e.clientX - rect.left) / s;
      const y = (e.clientY - rect.top) / s;
      const targetCard = e.target.closest && e.target.closest('.tw-card');
      if (material.type === 'paper') {
        if (targetCard) {
          this._applyMaterialToCard(targetCard, { paper: material.name });
          if (typeof Toast !== 'undefined') Toast.showToast('已套用「' + material.name + '」皮肤', 'success');
        } else {
          this._spawnCard(material.name, (typeof FONTS !== 'undefined' && FONTS[ctrl._fontIdx]) || 'modern', x, y);
        }
      } else if (material.type === 'sticker') {
        this._dropSticker(material, x, y, payload.id);
      } else if (material.type === 'font') {
        if (targetCard) {
          this._applyMaterialToCard(targetCard, { font: material.name });
          if (typeof Toast !== 'undefined') Toast.showToast('已套用「' + material.name + '」字体', 'success');
        } else {
          this._spawnCard((typeof PAPERS !== 'undefined' && PAPERS[ctrl._paperIdx]) || 'plain', material.name, x, y);
        }
      } else if (material.type === 'template') {
        const preset = material.preset || {};
        if (targetCard) {
          this._applyMaterialToCard(targetCard, { paper: preset.paper, font: preset.font });
          if (typeof Toast !== 'undefined') Toast.showToast('已套用模板「' + material.name + '」', 'success');
        } else {
          this._spawnCard(preset.paper || 'plain', preset.font || ((typeof FONTS !== 'undefined' && FONTS[ctrl._fontIdx]) || 'modern'), x, y);
        }
      }
    };
    wrap.addEventListener('dragover', this._onDragOver);
    wrap.addEventListener('drop', this._onDrop);
  },

  /** 在画布 (x,y) 处新建一张指定纸纹 / 字体的空白便签（复用 feature 的建卡 / 登记管线） */
  _spawnCard(paperId, fontId, x, y) {
    const ctrl = this._ctrl;
    const id = WritingDoc.newId();
    const date = ctrl._now();
    const card = ctrl._createCardEl({ id, font: fontId, paper: paperId, date, level: 'p' });
    // applyPaper/applyFont 会按内置 PAPERS/FONTS 强制回默认；市场素材需直接覆盖 dataset 使其命中注入的 CSS
    card.dataset.paper = paperId;
    card.style.setProperty('--tw-card-paper', paperId);
    card.dataset.font = fontId;
    card.style.zIndex = String(++ctrl._zTop);
    const cw = card.offsetWidth || 340;
    const ch = card.offsetHeight || 200;
    card.style.left = (x - cw / 2) + 'px';
    card.style.top = (y - ch / 2) + 'px';
    card.style.bottom = 'auto';
    ctrl._canvas.appendChild(card);
    const maxSeq = ctrl._notes.reduce((m, n) => (Number.isFinite(n.seq) && n.seq > m ? n.seq : m), -1);
    ctrl._notes = ctrl._notes.concat([{
      id, seq: maxSeq + 1, text: '', x: parseFloat(card.style.left) || 0, y: parseFloat(card.style.top) || 0,
      font: card.dataset.font || 'modern', paper: paperId, level: 'p', date, zoom: 1, fontScale: 1, paperW: 1, rot: 0,
    }]);
    ctrl._mountedCards.set(id, card);
    ViewportCuller.setGeom({ state: ctrl._state, ctrl }, id, { x: parseFloat(card.style.left) || 0, y: parseFloat(card.style.top) || 0, w: cw, h: ch, rot: 0 });
    ctrl._measureCard(card);
    ctrl._refreshWriteOrder();
    if (typeof ctrl._scheduleSave === 'function') ctrl._scheduleSave();
  },

  /** 把纸样 / 字体落到已有卡片：既改 DOM，也写回便签模型并落盘。
   *  只改 dataset 不落盘的话，重启后卡片按模型里的旧值重建，市场皮肤/字体会丢失。 */
  _applyMaterialToCard(targetCard, patch) {
    const ctrl = this._ctrl;
    const id = targetCard && targetCard.dataset && targetCard.dataset.id;
    if (!id) return;
    if (patch.paper) {
      targetCard.dataset.paper = patch.paper;
      targetCard.style.setProperty('--tw-card-paper', patch.paper);
      // 非破坏性：直接写模型、保留市场纸样原值，不再经 setPaper 回落 plain。
      // 素材注册（registerMarketPaper）是异步的（_restoreAll 不阻塞挂载），启动竞态/
      // 恢复未完成时 MARKET_PAPERS 可能为空，setPaper 会把已装纸样静默销毁 → 持久化丢。
      // 用户明确拖入套用即应落盘；CSS 是 shadow 内全局样式表（按 data-paper 命中），
      // 素材注册后已渲染卡片会自动套上，无需回退到 plain。
      ctrl._notes = ctrl._notes.map(n => n.id === id ? { ...n, paper: patch.paper } : n);
    }
    if (patch.font) {
      targetCard.dataset.font = patch.font;
      ctrl._notes = ctrl._notes.map(n => n.id === id ? { ...n, font: patch.font } : n);
    }
    if (typeof ctrl._invalidateGeo === 'function') ctrl._invalidateGeo(id);   // 纸样改了 padding/比例 → 尺寸变
    // 小票凭据拖上普通皮肤 → 降级为纯文本普通便签（清掉结构标记、重渲染正文）
    if (patch.paper && typeof ctrl._rerenderCardText === 'function') ctrl._rerenderCardText(targetCard);
    if (typeof ctrl._scheduleSave === 'function') ctrl._scheduleSave();
  },

  // ===== 画布贴纸：独立 DOM + 独立持久化（按便签组存），不入便签模型 =====

  /** 在画布 (x,y) 处落一张贴纸；materialId＝素材 id（只持久化 id，不持久化 DOM） */
  async _dropSticker(material, x, y, materialId) {
    const ctrl = this._ctrl;
    if (!ctrl || !ctrl._canvas) return;
    // 初始尺寸：默认按 viewBox 比例短边 120；素材可用 defaultWidth/defaultHeight 覆盖
    const { w, h } = this._stickerDefaultSize(material);
    const rec = { id: 'stk-' + Math.random().toString(36).slice(2, 9), material: materialId || material.name, x, y, z: 0, w, h, rot: 0, flipX: false, flipY: false, el: null };
    const el = this._buildStickerEl(ctrl, material, rec);
    (this._ensureDecoLayer(ctrl) || ctrl._canvas).appendChild(el);
    rec.el = el;
    this._canvasStickers.push(rec);
    // 落下即「自由贴纸」：不自动挂到便签。依附会改变坐标系（画布绝对 → 便签相对），
    // 属结构性变化，必须由用户显式发起（多选条的「挂到便签」），不能偷偷发生 —— 否则
    // 既误触，又让人没法放一张「压在便签上但仍自由」的贴纸。
    await this._saveStickers();
  },

  /** 贴纸默认尺寸（落画布 + 双击还原共用）。
   *  默认按 viewBox 比例、短边 120（旧规则：横版则宽 120、竖版则高 120）；
   *  素材可声明 defaultWidth（px）覆盖——横版超宽条幅（如 5:1 书法条）按旧规则只有 120×23，
   *  既看不清、悬停动效在屏幕上也只有 1px 级位移，等于没有。声明后另一维按 viewBox 比例推。 */
  _stickerDefaultSize(material) {
    const vb = material && material.preview && material.preview.match(/viewBox\s*=\s*["']\s*-?[\d.]+\s+-?[\d.]+\s+([\d.]+)\s+([\d.]+)/i);
    const vbW = vb ? parseFloat(vb[1]) : 0, vbH = vb ? parseFloat(vb[2]) : 0;
    const hasVb = vbW > 0 && vbH > 0;
    const dw = Number(material && material.defaultWidth) || 0;
    if (dw > 0) {
      const w = Math.round(dw);
      return { w, h: hasVb ? Math.max(1, Math.round(w * vbH / vbW)) : w };
    }
    let w = 120, h = 120;
    if (hasVb) {
      if (vbW >= vbH) { w = 120; h = Math.round(120 * vbH / vbW); }
      else { h = 120; w = Math.round(120 * vbW / vbH); }
    }
    return { w, h };
  },

  /** 取素材预览 SVG 的宽高比（viewBox 后两维）；取不到返回 0 */
  _stickerAspect(material) {
    const m = material && material.preview
      ? material.preview.match(/viewBox\s*=\s*["']\s*-?[\d.]+\s+-?[\d.]+\s+([\d.]+)\s+([\d.]+)/i)
      : null;
    if (!m) return 0;
    const w = parseFloat(m[1]), h = parseFloat(m[2]);
    return (w > 0 && h > 0) ? (w / h) : 0;
  },

  // ===== 贴纸依附便签（parentId）：贴纸成为卡片子元素，随之移动 / 旋转 / 缩放 =====
  // 坐标语义：依附态存「相对便签」的量 —— rx/rw 为卡片宽度的百分比，ry/rh 为 em（= 卡片字号）。
  // 选 em 而非 % 做垂直量：便签大多是 height:auto（随正文变高），用 top:% 会随打字漂移；
  // em 只跟卡片字号走，而字号含 --tw-card-zoom，故缩放自动跟随且不漂移。

  /** 按便签 id 取画布上的卡片元素（依附的挂载目标） */
  _cardElById(ctrl, id) {
    if (!ctrl || !ctrl._canvas || !id) return null;
    try { return ctrl._canvas.querySelector('.tw-card[data-id="' + id + '"]') || null; }
    catch (_) { return null; }
  },

  /** 卡片未旋转时的布局尺寸与字号（em 基准）—— 依附坐标的换算基准 */
  _cardMetrics(card) {
    const w = card.offsetWidth || 340;
    const h = card.offsetHeight || w;
    let fs = parseFloat(getComputedStyle(card).fontSize);
    if (!fs || !isFinite(fs)) fs = 16;
    let rot = parseFloat(card.style.getPropertyValue('--tw-card-rot'));
    if (!isFinite(rot)) rot = 0;
    return { w, h, fs, rot };
  },

  /** 贴纸在屏幕上的总旋转角（自身 rot + 宿主便签 rot）；菜单反向旋转它即可保持文字朝上 */
  _stickerTotalRot(rec) {
    let a = Number(rec && rec.rot) || 0;
    if (rec && rec.parentId) {
      const card = this._cardElById(this._ctrl, rec.parentId);
      if (card) a += this._cardMetrics(card).rot;
    }
    return a;
  },

  /** 依附：把自由贴纸挂到便签下（画布绝对 px → 相对 %宽 / em 高），DOM 移入卡片 */
  _attachSticker(rec, card) {
    if (!rec || !card) return false;
    const m = this._cardMetrics(card);
    const cx = (parseFloat(card.style.left) || 0) + m.w / 2;
    const cy = (parseFloat(card.style.top) || 0) + m.h / 2;
    const sx = Number(rec.x) || 0, sy = Number(rec.y) || 0;
    const sw = Number(rec.w) || 120, sh = Number(rec.h) || 120;
    const th = -m.rot * Math.PI / 180;               // 屏幕系 → 卡片本地系：反向旋转
    const cos = Math.cos(th), sin = Math.sin(th);
    const ox = sx + sw / 2 - cx, oy = sy + sh / 2 - cy;
    const lx = ox * cos - oy * sin, ly = ox * sin + oy * cos;
    rec.parentId = card.dataset.id || null;
    rec.rx = ((lx + m.w / 2 - sw / 2) / m.w) * 100;
    rec.ry = (ly + m.h / 2 - sh / 2) / m.fs;
    rec.rw = (sw / m.w) * 100;
    rec.rh = sh / m.fs;
    if (rec.el) {
      card.appendChild(rec.el);
      rec.el.style.removeProperty('--tw-drag-x');   // 清掉自由态遗留的拖拽位移，依附态不再读取它
      rec.el.style.removeProperty('--tw-drag-y');
      // 贴回压平动画（浮起态 → 贴牢），一次性
      rec.el.classList.remove('just-stuck');
      void rec.el.offsetWidth;                       // 强制重排以重启动画
      rec.el.classList.add('just-stuck');
      setTimeout(() => rec.el && rec.el.classList.remove('just-stuck'), 460);
      this._playPeelSound('drop');                   // 贴合声：与撕下落定同款轻"啪"
    }
    this._applyStickerBox(rec);
    this._saveStickers();
    return true;
  },

  /** 解除依附：相对坐标 → 画布绝对 px，DOM 移回装饰层 */
  _detachSticker(rec) {
    if (!rec) return false;
    const ctrl = this._ctrl;
    const card = rec.parentId ? this._cardElById(ctrl, rec.parentId) : null;
    if (card) {
      const m = this._cardMetrics(card);
      const th = m.rot * Math.PI / 180;              // 卡片本地系 → 屏幕系：正向旋转
      const cos = Math.cos(th), sin = Math.sin(th);
      const sw = (Number(rec.rw) || 35) / 100 * m.w;
      const sh = (Number(rec.rh) || (sw / m.fs)) * m.fs;
      const lx = (Number(rec.rx) || 0) / 100 * m.w + sw / 2 - m.w / 2;
      const ly = (Number(rec.ry) || 0) * m.fs + sh / 2 - m.h / 2;
      const ox = lx * cos - ly * sin, oy = lx * sin + ly * cos;
      rec.x = (parseFloat(card.style.left) || 0) + m.w / 2 + ox - sw / 2;
      rec.y = (parseFloat(card.style.top) || 0) + m.h / 2 + oy - sh / 2;
      rec.w = Math.round(sw); rec.h = Math.round(sh);
    }
    rec.parentId = null;
    // 置顶：贴纸挂在便签上时 z 由卡片内层级决定（30），rec.z 还是落画布时的旧值（常 ≤20）。
    // 若不清掉，_applyStickerBox 自由态分支 `z = rec.z || ++_zTop` 会沿用旧 z，
    // 贴纸被 z-index:20 的便签盖住（实测「撕下后贴纸钻到便签后面」）。清 0 强制 ++_zTop 置顶。
    rec.z = 0;
    if (rec.el) { const layer = this._ensureDecoLayer(ctrl); (layer || (ctrl && ctrl._canvas)).appendChild(rec.el); }
    this._applyStickerBox(rec);
    this._saveStickers();
    return true;
  },

  /** 贴纸自身 transform 的唯一真源：定位样式 / 旋转手势 / 双击归零三处共用。
   *
   *  自由态**必须**带 `translate(var(--tw-drag-x…), …)`：拖动就是用每帧写这两个 CSS 变量
   *  产生位移的（见 CardInteractions.startGroupDrag）。任何调用方若只写 `rotate(...)`，
   *  拖动期变量再变也不产生位移 —— 表现为「拖不跟手、松手瞬间瞬移」，且会一直坏到
   *  下次重建 DOM（重启）为止。2026-11 实锤：旋转手柄转一次即必现。
   *  依附态不能带 translate：父卡片已有位移，再加一层会二次位移。 */
  _stickerTransform(rec, deg) {
    const rot = Number(deg == null ? (rec && rec.rot) : deg) || 0;
    return rec && rec.parentId
      ? 'rotate(' + rot + 'deg)'
      : 'translate(var(--tw-drag-x, 0px), var(--tw-drag-y, 0px)) rotate(' + rot + 'deg)';
  },

  /** 按依附 / 自由态写出贴纸的定位与尺寸样式（唯一出口，避免两处漂移） */
  _applyStickerBox(rec) {
    const el = rec && rec.el;
    if (!el) return;
    const ctrl = this._ctrl;
    const card = rec.parentId ? this._cardElById(ctrl, rec.parentId) : null;
    // 撕角只对附着态贴纸显示（撕下=取下的语义）——自由态没有可撕的对象，不显示入口。
    const peelTab = el.querySelector('.bm-sticker-peel-tab');
    if (peelTab) peelTab.hidden = !card;
    if (card) {
      el.dataset.attached = '1';
      el.classList.remove('bm-sticker-loose');
      el.style.left = (Number(rec.rx) || 0) + '%';
      el.style.top = (Number(rec.ry) || 0) + 'em';
      el.style.width = (Number(rec.rw) || 35) + '%';
      const aspect = this._stickerAspect(this._installed && this._installed[rec.material]);
      if (aspect) { el.style.aspectRatio = String(aspect); el.style.height = 'auto'; }
      else { el.style.height = (Number(rec.rh) || 35) + 'em'; }
      // 卡内层叠：正文/标题在 10，夜光纸纹理 .tw-card-main::after 在 20。
      // 正常依附贴纸须「浮在纸面纹理之上」（30），否则夜光纸上贴纸会被纹理盖住、发暗；
      // 但仍低于卡片自身手柄（.tw-card-resize 40 / .tw-card-tools 60），便于随时抓取。
      // rec.behind 则半藏到纸后（-1）。
      el.style.zIndex = rec.behind ? '-1' : '30';
      el.classList.toggle('bm-sticker-behind', !!rec.behind);
    } else {
      el.dataset.attached = '0';
      el.style.left = (Number(rec.x) || 0) + 'px';
      el.style.top = (Number(rec.y) || 0) + 'px';
      el.style.width = (Number(rec.w) || 120) + 'px';
      el.style.height = (Number(rec.h) || 120) + 'px';
      el.style.aspectRatio = '';
      el.style.zIndex = String(rec.z || (ctrl ? ++ctrl._zTop : 1));
      rec.z = Number(el.style.zIndex);
      el.classList.remove('bm-sticker-behind');
      // 自由态＝撕下后的「浮起待贴」状态：更明显的半透明白底 + 更大投影，视觉上像没贴牢
      el.classList.add('bm-sticker-loose');
    }
    // 「半藏 / 从便签取下」已收进 ⋯ 菜单，其显隐在开菜单时按依附态判定，这里无需再管控件。
    // 形态差异（自由态带拖动位移变量 / 依附态只旋转）统一由 _stickerTransform 负责。
    el.style.transform = this._stickerTransform(rec);
  },

  /** 便签被删除时连带删除挂在它下面的贴纸（依附关系随宿主消失） */
  removeAttachedStickers(cardId) {
    if (!cardId) return 0;
    const gone = this._canvasStickers.filter((s) => s.parentId === cardId);
    gone.forEach((s) => { if (s.el && s.el.parentNode) s.el.parentNode.removeChild(s.el); });
    if (gone.length) {
      this._canvasStickers = this._canvasStickers.filter((s) => s.parentId !== cardId);
      this._saveStickers();
    }
    return gone.length;
  },

  /** 依附态拖拽：屏幕位移 → 卡片本地位移（抵消画布缩放与卡片旋转），再归一成 % / em */
  _startAttachedDrag(ctrl, el, rec, e) {
    const card = this._cardElById(ctrl, rec.parentId);
    if (!card) return;
    const m0 = this._cardMetrics(card);
    const rx0 = Number(rec.rx) || 0, ry0 = Number(rec.ry) || 0, rw0 = Number(rec.rw) || 35;
    let sx = e.clientX, sy = e.clientY, raf = 0, moved = false;
    let nrx = rx0, nry = ry0;
    const apply = () => {
      raf = 0;
      rec.rx = nrx; rec.ry = nry;
      el.style.left = nrx + '%'; el.style.top = nry + 'em';
    };
    const onMove = (ev) => {
      const s = (typeof CanvasViewport !== 'undefined' && CanvasViewport.getScale) ? CanvasViewport.getScale(ctrl) : 1;
      const th = -m0.rot * Math.PI / 180;
      const cos = Math.cos(th), sin = Math.sin(th);
      const dx = (ev.clientX - sx) / (s || 1), dy = (ev.clientY - sy) / (s || 1);
      if (Math.abs(ev.clientX - sx) > 3 || Math.abs(ev.clientY - sy) > 3) moved = true;
      const lx = dx * cos - dy * sin, ly = dx * sin + dy * cos;
      nrx = rx0 + (lx / m0.w) * 100;
      nry = ry0 + ly / m0.fs;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const onUp = () => {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      apply();
      el.classList.remove('dragging');
      if (moved) this._saveStickers();
      // 三通道清理由 PointerSession.finish 统一完成（不再手写 removeEventListener）
    };
    el.classList.add('dragging');
    PointerSession.start({ onMove, onUp });   // 【机制】三通道+清理统一收口（pointercancel 缺省走 onUp 收尾）
    return rw0;
  },

  /** 按一条贴纸记录构建 DOM（含删除钮 + 拖拽） */
  _buildStickerEl(ctrl, material, rec) {
    const el = document.createElement('div');
    el.className = 'bm-sticker';
    el.dataset.stickerId = rec.id;
    this._applyStickerShadow(el, material);   // 素材可声明 shadow:'none' 关闭默认投影
    rec.el = el;                       // _applyStickerBox 依此写样式
    // 尺寸 / 旋转：与位置同属可持久化属性，重建时一并还原。
    // 元素比例必须等于素材 viewBox 比例：一旦偏离，SVG 会按 preserveAspectRatio=meet 居中留白，
    // 四角的操作手柄就会离图形很远。素材更新 viewBox 后，历史贴纸在此自动贴合新比例。
    const aspect = this._stickerAspect(material);
    if (aspect) {
      const w0 = Number(rec.w) || 120, h0 = Number(rec.h) || 120;
      if (h0 > 0 && Math.abs(w0 / h0 - aspect) > 0.01) { rec.w = w0; rec.h = Math.round(w0 / aspect); }
    }
    // —— 控件布局（重构）——
    // 旧版悬停会同时亮 6 个圆钮（旋转/缩放/翻转/半藏/取下/删除）围成一圈：又挤、符号又难认、
    // 且「删除」紧挨着高频的缩放/旋转，误点率很高。
    // 新版：悬停只留 3 个入口 —— 左上 ↻ 旋转、右下 ⇲ 缩放（这两组是肌肉记忆，保留），
    // 右上 ⋯ 收纳其余。点 ⋯ 弹出「带文字标签」的菜单：低频操作不再靠猜符号，
    // 破坏性的「删除」单独分隔并置末（危险色）。菜单用 fixed + 视口坐标定位，
    // 贴纸自身旋转/缩放、乃至宿主便签的旋转，都不会让菜单歪掉或错位。
    // 撕拉层：正面镜像 + 暖白背胶 + 折痕高光，默认隐藏，仅附着态撕拉时启用。
    // 与 .bm-sticker-content 同级（兄弟）——撕拉时只改这几层的 clip-path/transform，
    // 外层 .bm-sticker 的 transform（--tw-drag-* + rotate 唯一真源）全程不动。
    // 撕拉层初始空壳：SVG 隔离很贵（大素材单实例可达 150MB 字符串处理），撕拉是低频操作，
    // 故只在首次真正撕拉时 lazy 填充（见 _makeStickerPeelable），避免每张贴纸都付三份成本。
    // 两份内容各用独立前缀，防止 url(#id) 跨层串引用。
    const peelLayers = '<div class="bm-sticker-peel" hidden>' +
        '<div class="bm-sticker-peel-face"></div>' +
        '<div class="bm-sticker-peel-back"><div class="bm-sticker-peel-inner"></div></div>' +
      '</div>';
    el.innerHTML = '<div class="bm-sticker-content">' + isolateStickerHtml(material, rec.id) + '</div>' + peelLayers +
      '<button type="button" class="bm-sticker-rotate" aria-label="旋转贴纸" title="拖动旋转 · Shift 吸附 15° · 双击归零">↻</button>' +
      '<button type="button" class="bm-sticker-resize" aria-label="缩放贴纸" title="拖动缩放 · Shift 等比 · 双击还原">⇲</button>' +
      '<button type="button" class="bm-sticker-more" aria-label="更多操作" title="更多操作">⋯</button>' +
      // 撕角＝贴纸左下角翘起的一小片纸角：最小的纯色三角 SVG（色由 CSS fill 走 token），
      // 无渐变 / 无折痕高光 / 无 clip-path，简单小巧。按需显示：仅选中/悬停时露出。
      '<button type="button" class="bm-sticker-peel-tab" aria-label="撕下贴纸" title="拖动纸角撕下贴纸">' +
        '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M0 0 L0 18 L18 18 Z"/></svg>' +
      '</button>' +
      '<div class="bm-sticker-menu" role="menu" hidden>' +
      '  <button type="button" class="bm-sticker-mi" data-act="flipx" role="menuitem">水平翻转</button>' +
      '  <button type="button" class="bm-sticker-mi" data-act="flipy" role="menuitem">垂直翻转</button>' +
      '  <button type="button" class="bm-sticker-mi" data-act="behind" role="menuitem">半藏到便签后</button>' +
      '  <button type="button" class="bm-sticker-mi" data-act="detach" role="menuitem">从便签取下</button>' +
      '  <div class="bm-sticker-menu-sep" aria-hidden="true"></div>' +
      '  <button type="button" class="bm-sticker-mi bm-sticker-mi-del" data-act="del" role="menuitem">删除贴纸</button>' +
      '</div>';
    // innerHTML 之后再写定位/尺寸/层叠（依附态据此切换层叠与「半藏」标识）
    this._applyStickerBox(rec);
    const menu = el.querySelector('.bm-sticker-menu');
    const moreBtn = el.querySelector('.bm-sticker-more');
    if (menu && moreBtn) {
      // 注意：本 webapp 跑在 shadow root 内。挂在 document 上的监听器拿到的 ev.target 会被
      // 重定向成 shadow 宿主（而非菜单项），用 el.contains(ev.target) 判断必然为 false →
      // 一按下菜单项就被当成"点外部"关闭菜单（display:none），后续 click 无处可落 = 点不动。
      // 故必须用 composedPath() 穿透 shadow 边界判断（与 ModeController 的 _docDocHandler 同法）。
      const onDocDown = (ev) => {
        if (menu.hidden) return;
        const path = (typeof ev.composedPath === 'function') ? ev.composedPath() : [];
        if (path.indexOf(menu) >= 0 || path.indexOf(el) >= 0) return;   // 点在菜单/贴纸内部 → 不关
        closeMenu();
      };
      const onMenuKey = (ev) => { if (ev.key === 'Escape') closeMenu(); };
      const closeMenu = () => {
        menu.hidden = true;
        document.removeEventListener('pointerdown', onDocDown, true);
        document.removeEventListener('keydown', onMenuKey, true);
      };
      const openMenu = () => {
        // 上下文显隐：半藏 / 取下只在「挂到便签」后才有意义
        menu.querySelectorAll('[data-act]').forEach((b) => {
          if (b.dataset.act === 'behind' || b.dataset.act === 'detach') b.style.display = rec.parentId ? '' : 'none';
        });
        const behBtn = menu.querySelector('[data-act="behind"]');
        if (behBtn) behBtn.textContent = rec.behind ? '浮回便签之上' : '半藏到便签后';
        // 菜单是贴纸的子元素、绝对定位于 ⋯ 钮下方（right:0 锚在右上角），并反向旋转抵消
        // 「贴纸自身旋转 + 宿主便签旋转」，保证文字始终是正的。
        // 不用 fixed：.bm-sticker 自带 transform，变换后的祖先即 fixed 的包含块，fixed 会失效。
        menu.style.transform = 'rotate(' + (-this._stickerTotalRot(rec)) + 'deg)';
        menu.hidden = false;
        document.addEventListener('pointerdown', onDocDown, true);
        document.addEventListener('keydown', onMenuKey, true);
      };
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (menu.hidden) openMenu(); else closeMenu();
      });
      menu.addEventListener('pointerdown', (e) => e.stopPropagation());   // 条内点击不触发拖拽/取消选择
      // click 与 pointerup 双通道：画布手势在某些路径下会吞掉 click（指针捕获 / preventDefault），
      // 用 pointerup 兜底；350ms 去重，保证一次点击只执行一次。
      let lastPick = 0;
      const onPick = (e) => {
        const b = e.target.closest('[data-act]');
        if (!b) return;
        e.stopPropagation();
        const now = Date.now();
        if (now - lastPick < 350) return;
        lastPick = now;
        const act = b.dataset.act;
        if (act === 'flipx' || act === 'flipy') {
          if (act === 'flipx') rec.flipX = !rec.flipX; else rec.flipY = !rec.flipY;
          this._applyFlip(el, rec);
          this._saveStickers();
        } else if (act === 'behind') {
          if (!rec.parentId) { this._stickerNotice('未挂便签，无法半藏'); return; }
          rec.behind = !rec.behind;
          this._applyStickerBox(rec);
          this._saveStickers();
          this._stickerNotice(rec.behind ? '已半藏到便签后' : '已浮回便签上');
        } else if (act === 'detach') {
          if (!rec.parentId) { this._stickerNotice('贴纸未挂在便签上'); return; }
          this._detachSticker(rec);
          this._stickerNotice('已从便签取下');
        } else if (act === 'del') {
          el.remove();
          this._canvasStickers = this._canvasStickers.filter((s) => s !== rec);
          const dmat = rec.material ? this._installed[rec.material] : null;
          if (dmat) evictStickerIsolate(dmat, rec.id);
          this._saveStickers();
          this._stickerNotice('贴纸已删除');
        }
        closeMenu();
      };
      menu.addEventListener('click', onPick);
      menu.addEventListener('pointerup', onPick);
    }
    this._applyFlip(el, rec);
    this._makeStickerDraggable(ctrl, el, rec);
    this._makeStickerRotatable(ctrl, el, rec);
    this._makeStickerResizable(ctrl, el, rec);
    this._makeStickerPeelable(ctrl, el, rec);
    return el;
  },

  // 素材 SVG 的实例隔离（id 前缀 + <style> 作用域沙箱）已统一收敛到 utils/svgIsolate.js：
  // SvgIsolate.isolate() 一次解决「url(#id) 跨实例串用」与「内嵌 <style> 全局串色」两类污染，
  // 使任意第三方矢量素材天然自包含。此处不再内联实现，避免两处逻辑漂移。

  /** 贴纸默认投影由 CSS 提供（filter:drop-shadow，跟随画面轮廓）。
   *  素材若自带阴影，可声明 shadow:'none' → 把 --bm-sticker-shadow 置 none 关掉默认投影，
   *  避免自己的阴影与默认投影叠成两层。未声明时什么都不做（默认投影即兜底，忘记也不会出错）。 */
  _applyStickerShadow(el, material) {
    if (!el || !el.style) return;
    const opt = material && material.shadow;
    if (opt === 'none' || opt === false) el.style.setProperty('--bm-sticker-shadow', 'none');
  },

  /** 翻转仅作用于内容层，不影响 .bm-sticker 元素上的旋转与四角手柄 */
  _applyFlip(el, rec) {
    const c = el.querySelector('.bm-sticker-content');
    if (!c) return;
    c.style.transform = 'scaleX(' + (rec.flipX ? -1 : 1) + ') scaleY(' + (rec.flipY ? -1 : 1) + ')';
  },

  _makeStickerDraggable(ctrl, el, rec) {
    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;   // 旋转/缩放/翻转/删除按钮不触发拖拽
      // 抓手/空格态：不在贴纸上起拖拽，让事件冒泡给画布平移（对齐 Excalidraw 手工具）
      if (ctrl && ctrl._hand && ctrl._hand.state && (ctrl._hand.state.handTool || ctrl._hand.state.spaceDown)) return;
      // 中键（滚轮键）= 画布平移意图：必须在 stopPropagation 之前早退。贴纸若吞掉中键，
      // 画布纹丝不动、只有贴纸被拖走（与卡片的「拖拽+平移叠加漂移」是同一类漏过滤）。
      if (e.pointerType === 'mouse' && e.button === 1) return;
      // 关键：不冒泡到画布 —— 贴纸不是 .tw-card，冒泡上去会被判定为「拖空白」而启动框选 / 平移。
      // （同 CanvasZoomUI 缩放条与卡片浮层的既有约定：浮层内交互一律 stopPropagation。）
      e.stopPropagation();
      // Alt 拖动复制：自由态贴纸待命，真实拖动后才克隆并拖副本；依附态仍走卡片内微调
      if (e.altKey && !rec.parentId && ctrl && typeof ctrl._altCopyDrag === 'function') {
        ctrl._altCopyDrag(e, el);
        return;
      }
      // 【依附态】坐标为「相对便签」的 % / em，随父卡整体移动：既不进统一选区，
      // 也不走画布级整体拖拽（否则 Shift 选中后拖卡片，松手按 px 覆写 left/top 弹飞）。
      // 此处改为在便签内微调：屏幕位移先抵消画布缩放、再反向旋转到卡片本地系，最后归一成 % / em。
      if (rec.parentId) { this._startAttachedDrag(ctrl, el, rec, e); return; }
      // 统一选区：Shift 点击切换选中；否则若未选中则设为唯一选中，随后整体拖动。
      // 与便签卡同套语义 —— 选中集（_selected）可同时含卡片与自由贴纸，拖动/删除一视同仁。
      if (e.shiftKey) { if (ctrl) ctrl._toggleSelect(el); return; }
      if (!ctrl || !ctrl._selected || !ctrl._selected.has(el)) { if (ctrl) ctrl._selectOnly(el); }
      if (ctrl) ctrl._startGroupDrag(e, el);   // 委托统一整体拖动（含本贴纸 + 其余选中项）
    });
  },

  /** 拟物撕拉：附着态贴纸左下角出现「撕」角，按住向内拖 → 折痕翻起露背胶；
   *  过阈值松手＝撕下（走 _detachSticker，数据不变语义），否则弹回。
   *  撕拉层是内容层兄弟，全程不碰 .bm-sticker 外层 transform（唯一真源）。
   *  reduced-motion：不播折痕动画，松手仍按阈值切换状态（功能可用，只去表演）。 */
  _makeStickerPeelable(ctrl, el, rec) {
    const tab = el.querySelector('.bm-sticker-peel-tab');
    const layer = el.querySelector('.bm-sticker-peel');
    if (!tab || !layer) return;
    const face = layer.querySelector('.bm-sticker-peel-face');
    const back = layer.querySelector('.bm-sticker-peel-back');
    const inner = layer.querySelector('.bm-sticker-peel-inner');
    let built = false;
    const ensureBuilt = () => {
      if (built) return;
      // 【根因】2026-12-30 补记
      // 事故现象：撕拉层渲染出「undefined」文字，内容层隐藏后贴纸看起来「消失」（实测截图）。
      // 自我纠错：我原把 material.render 解构出来单独调用，误以为它无 this 依赖；
      // 丢 this 后 this.preview=undefined，故改为 material.render() 方法形式调用，
      // 与 content 层 isolateStickerHtml 保持一致。
      // 惰性构建：首撕才付隔离成本；两份独立前缀防 url(#id) 串引用。
      // face=正面全尺寸；inner=背胶的全尺寸淡化图案（CSS 里 grayscale+brightness 淡化半透）。
      const mat = this._installed[rec.material];
      const src = mat && typeof mat.render === 'function' ? mat.render() : '';
      face.innerHTML = SvgIsolate.isolate(src, rec.id + '-pf-');
      inner.innerHTML = SvgIsolate.isolate(src, rec.id + '-pb-');
      built = true;
    };
    const reduced = () => !!(typeof window !== 'undefined' && window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches);

    tab.addEventListener('pointerdown', (e) => {
      if (!rec.parentId) return;   // 撕角只对附着态（已挂到便签）贴纸生效
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const content = el.querySelector('.bm-sticker-content');
      const r = (content || el).getBoundingClientRect();
      // 【根因】2026-12-30 补记
      // 事故现象：贴纸转 45° 时 getBoundingClientRect 从 120×120 变 170×170，撕起的纸被放大 1.41 倍。
      // 自我纠错：我原拿旋转后的轴对齐包围盒当尺寸画 face/inner；改为在贴纸局部坐标系算几何：
      // 尺寸用布局宽高（不含旋转），指针屏幕坐标经缩放与反向旋转 totalRot 回到局部系。
      const w = (content || el).offsetWidth || r.width || 1;
      const h = (content || el).offsetHeight || r.height || 1;
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;   // 包围盒中心 = 旋转中心
      const th = -(this._stickerTotalRot(rec) || 0) * Math.PI / 180; // 屏幕系 → 贴纸局部系
      const cos = Math.cos(th), sin = Math.sin(th);
      // 画布缩放：屏幕像素 → 布局像素（offsetWidth 是布局系，指针必须先除以 s）
      const s = (typeof CanvasViewport !== 'undefined' && CanvasViewport.getScale) ? (CanvasViewport.getScale(ctrl) || 1) : 1;
      // 屏幕指针相对中心 → 除缩放 → 反旋转 → 平移到局部系左上角原点
      const toLocal = (clientX, clientY) => {
        const ox = (clientX - cx) / s, oy = (clientY - cy) / s;
        return { x: ox * cos - oy * sin + w / 2, y: ox * sin + oy * cos + h / 2 };
      };
      // 抓取点 = 左下角（撕角锚点，局部系）
      const ax = 0, ay = h;
      const pid = e.pointerId;
      let active = true, lastGeo = null;

      if (!reduced()) {
        ensureBuilt();
        layer.hidden = false;
        el.classList.add('is-peeling');
        this._playPeelSound('start');
      }

      const apply = (ev) => {
        if (!active || ev.pointerId !== pid) return;
        const p = toLocal(ev.clientX, ev.clientY);
        const g = peelGeometry({ w, h, ax, ay, px: p.x, py: p.y });
        if (!g) return;
        lastGeo = g;
        if (reduced()) return;   // 降级：只记进度判定，不写视觉
        // 行业结构（animacious）：正面裁掉翻起侧；背胶外层缩到翻起部分 bbox，
        // 内层放全尺寸淡化图案并偏移 -bx/-by、裁到 part；镜像矩阵 rebase 到 bbox 角点。
        face.style.clipPath = g.frontClip;
        face.style.webkitClipPath = g.frontClip;
        back.style.left = g.box.left + 'px';
        back.style.top = g.box.top + 'px';
        back.style.width = g.box.width + 'px';
        back.style.height = g.box.height + 'px';
        back.style.transform = g.backMatrix;
        back.style.display = 'block';
        inner.style.left = g.innerOffset.x + 'px';
        inner.style.top = g.innerOffset.y + 'px';
        inner.style.width = w + 'px';    // 内层是全尺寸图案，偏移后裁到翻起部分
        inner.style.height = h + 'px';
        inner.style.clipPath = g.backInnerClip;
        inner.style.webkitClipPath = g.backInnerClip;
      };
      // 收尾统一清理：撕拉层的所有几何样式必须归零，否则残留的 clip/transform/box 会错位。
      const reset = () => {
        layer.hidden = true;
        el.classList.remove('is-peeling');
        face.style.clipPath = ''; face.style.webkitClipPath = '';
        back.style.display = ''; back.style.transform = '';
        back.style.left = ''; back.style.top = ''; back.style.width = ''; back.style.height = '';
        inner.style.left = ''; inner.style.top = '';
        inner.style.width = ''; inner.style.height = '';
        inner.style.clipPath = ''; inner.style.webkitClipPath = '';
      };
      const finish = (ev) => {
        if (!active || ev.pointerId !== pid) return;
        active = false;
        window.removeEventListener('pointermove', apply);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', cancel);
        const detached = shouldDetach(lastGeo && lastGeo.progress);
        // 先收起撕拉层再切状态，避免 _detachSticker 移 DOM 后残留覆盖层
        reset();
        if (detached) {
          // 撕下＝取下：DOM 移回装饰层、坐标转绝对（撕角只对附着态显示，能撕下必为附着态）。
          this._detachSticker(rec);
          el.classList.add('just-peeled');
          setTimeout(() => el.classList.remove('just-peeled'), 520);
          this._playPeelSound('drop');
          this._stickerNotice('已撕下');
        } else {
          this._playPeelSound('snap');
        }
      };
      const cancel = (ev) => {
        if (!active || ev.pointerId !== pid) return;
        active = false;
        window.removeEventListener('pointermove', apply);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', cancel);
        reset();
        this._playPeelSound('snap');
      };
      window.addEventListener('pointermove', apply);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', cancel);
    });
  },

  /** 贴纸操作反馈：优先打到打字机屏幕（全屏绿屏闪，与 TRANSMITTING 同款设备语言），
   *  短时长（1.1s）避免高频操作反复盖住画布；屏幕未挂载时回退 Toast。
   *  文案刻意短——点阵等宽屏显下长句难读。 */
  _stickerNotice(text) {
    const ctrl = this._ctrl;
    try {
      if (ctrl && typeof ctrl._showScreenMsg === 'function') { ctrl._showScreenMsg(text, 1100); return; }
    } catch (_) { /* 已卸载则回退 */ }
    if (typeof Toast !== 'undefined') Toast.showToast(text, 'success');
  },

  /** 撕拉音效：Web Audio 合成，无外部资源（对齐 _playFeedSound 范式）。
   *  start=纸纤维绷紧的沙沙、snap=未过阈值的短促回弹、drop=撕下落定的轻"啪"。
   *  音量很低；resume 放在手势内保证自动播放策略下能出声。 */
  _playPeelSound(phase) {
    try {
      const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
      if (!AC) return;
      if (!this._peelAudioCtx) this._peelAudioCtx = new AC();
      const ctx = this._peelAudioCtx;
      if (ctx.state === 'suspended') { try { ctx.resume(); } catch (_) {} }
      const now = ctx.currentTime;
      const dur = phase === 'start' ? 0.18 : 0.09;
      const buf = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i += 1) {
        const t = i / d.length;
        d[i] = (Math.random() * 2 - 1) * (phase === 'start' ? 1 - t : Math.pow(1 - t, 2));
      }
      const src = ctx.createBufferSource(); src.buffer = buf;
      const filt = ctx.createBiquadFilter();
      filt.type = phase === 'drop' ? 'lowpass' : 'bandpass';
      filt.frequency.value = phase === 'drop' ? 900 : 3200;
      const g = ctx.createGain();
      g.gain.value = phase === 'start' ? 0.05 : 0.09;
      g.gain.setValueAtTime(g.gain.value, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + dur);
      src.connect(filt); filt.connect(g); g.connect(ctx.destination);
      src.start(now); src.stop(now + dur + 0.01);
    } catch (_) { /* 音频不可用时静默 */ }
  },

  /** 贴纸旋转：绕中心取角度增量（数学同便签 makeRotatable，含 ±180° 跳变归一、Shift 吸附 15°） */
  _makeStickerRotatable(ctrl, el, rec) {
    const handle = el.querySelector('.bm-sticker-rotate');
    if (!handle) return;
    let rotating = false, lastAngle = 0, cx0 = 0, cy0 = 0, pendingDeg = 0, raf = 0;
    const angleOf = (ax, ay, px, py) => Math.atan2(py - ay, px - ax) * 180 / Math.PI;
    const apply = () => {
      raf = 0;
      rec.rot = pendingDeg;
      // 必须走唯一真源：只写 rotate(...) 会把自由态的 translate 变量抹掉，
      // 拖动随即变成「不动 / 松手瞬移」（旋转一次即必现，重启才恢复）。
      el.style.transform = this._stickerTransform(rec, pendingDeg);
    };
    const onMove = (e) => {
      if (!rotating) return;
      const a = angleOf(cx0, cy0, e.clientX, e.clientY);
      let delta = a - lastAngle;
      if (delta > 180) delta -= 360;
      else if (delta < -180) delta += 360;
      lastAngle = a;
      pendingDeg += delta;
      if (e.shiftKey) pendingDeg = Math.round(pendingDeg / 15) * 15;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const onUp = () => {
      if (!rotating) return;
      rotating = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      apply();                    // 补写最后一帧，避免丢掉末尾增量
      this._saveStickers();
      el.classList.remove('dragging');      // 旋转结束：恢复 drop-shadow
      el.style.willChange = '';
      // 三通道清理由 PointerSession.finish 统一完成
    };
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();        // 不冒泡：否则会触发贴纸拖拽 / 画布框选
      rotating = true;
      // 旋转期同样关闭 drop-shadow 并提升合成层：否则每帧改 transform 都要重新栅格化
      // 贴纸的 drop-shadow（内容复杂的贴纸会掉帧），复用 .dragging 的 filter:none。
      el.classList.add('dragging');
      el.style.willChange = 'transform';
      const r = el.getBoundingClientRect();
      cx0 = r.left + r.width / 2;
      cy0 = r.top + r.height / 2;
      pendingDeg = Number(rec.rot) || 0;
      lastAngle = angleOf(cx0, cy0, e.clientX, e.clientY);
      el.style.zIndex = String(++ctrl._zTop);
      rec.z = Number(el.style.zIndex);
      PointerSession.start({ onMove, onUp });   // 【机制】三通道+清理统一收口
    });
    handle.addEventListener('dblclick', (e) => {
      e.preventDefault(); e.stopPropagation();
      rec.rot = 0;
      el.style.transform = this._stickerTransform(rec, 0);   // 同上：不可写成裸 rotate(0deg)
      this._saveStickers();
    });
  },

  /** 贴纸缩放：拖右下角改尺寸（Shift 保持原比例，下限 40px，双击还原默认） */
  _makeStickerResizable(ctrl, el, rec) {
    const handle = el.querySelector('.bm-sticker-resize');
    if (!handle) return;
    let resizing = false, sx = 0, sy = 0, sw = 0, sh = 0, w = 0, h = 0, raf = 0;
    let resizeTargets = [];   // 起手快照：其它卡片 + 自由贴纸（对齐物体参考线）
    const apply = () => {
      raf = 0;
      if (rec.parentId) {
        // 依附态：宽高以「卡宽百分比 / 卡字号 em」存储，随便签缩放。
        // rh 必须随 rw 一起更新（双击还原分支本就有写）——若只写 rw 不写 rh，
        // 取下时 _detachSticker 用旧 rh * 当前 fs 换算，贴纸会跳回缩放前的高度
        // （实测：用户把 200×200 缩到 60×60，取下变 60×200）。
        const card = this._cardElById(ctrl, rec.parentId);
        const cw = card ? (card.offsetWidth || 340) : 340;
        const fs = card ? (parseFloat(getComputedStyle(card).fontSize) || 16) : 16;
        rec.rw = Math.max(2, (w / cw) * 100);
        rec.rh = h / fs;
        rec.w = Math.round(w); rec.h = Math.round(h);   // 保留 px 快照
        this._applyStickerBox(rec);
      } else {
        rec.w = Math.round(w); rec.h = Math.round(h);
        el.style.width = rec.w + 'px'; el.style.height = rec.h + 'px';
      }
    };
    const onMove = (e) => {
      if (!resizing) return;
      const s = CanvasViewport.scaleOf(ctrl._canvasOffset) || 1;
      const dx = (e.clientX - sx) / s, dy = (e.clientY - sy) / s;
      w = Math.max(40, sw + dx);
      // 始终等比：贴纸元素比例一旦偏离 SVG viewBox 比例，SVG 就会按 meet 居中留白，
      // 使四角手柄远离图形。插画类贴纸本就该保比例，故不再提供自由拉伸（Shift 与否一致）。
      h = Math.max(40, w * (sh / sw));
      // 网格 + 对齐物体按轴互补（OB 同款：调整大小时也吸附并画参考线）；贴纸严格等比，只取单轴
      if (!rec.parentId && (SnapResolver.gridOn(ctrl) || SnapResolver.objectOn(ctrl))) {
        const box = { x: Number(rec.x) || 0, y: Number(rec.y) || 0, w, h };
        const snapRes = SnapResolver.resolveResize({
          ctrl, box, targetBounds: resizeTargets, scale: s,
          anchorX: 'left', anchorY: 'top', ratioLocked: true,
        });
        SnapResolver.showGuides(ctrl, snapRes.guides);
        if (snapRes.snappedX || snapRes.snappedY) { w = snapRes.w; h = snapRes.h; }
      } else {
        SnapResolver.clearGuides(ctrl);
      }
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const onUp = () => {
      if (!resizing) return;
      resizing = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      apply();
      SnapResolver.clearGuides(ctrl);
      this._saveStickers();
      el.classList.remove('dragging');      // 缩放结束：恢复 drop-shadow
      // 三通道清理由 PointerSession.finish 统一完成
    };
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      resizing = true;
      // 缩放期关闭 drop-shadow：尺寸每帧变化同样会重栅格化 filter，内容复杂的贴纸会掉帧。
      el.classList.add('dragging');
      sx = e.clientX; sy = e.clientY;
      sw = Number(rec.w) || el.offsetWidth || 120;
      sh = Number(rec.h) || el.offsetHeight || 120;
      resizeTargets = (!rec.parentId && typeof ObjectSnap !== 'undefined' && ObjectSnap.targetsOf)
        ? ObjectSnap.targetsOf(ctrl, new Set(), el, ObjectSnap.regionOf(rec)) : [];
      el.style.zIndex = String(++ctrl._zTop);
      rec.z = Number(el.style.zIndex);
      PointerSession.start({ onMove, onUp });   // 【机制】三通道+清理统一收口
    });
    handle.addEventListener('dblclick', (e) => {
      e.preventDefault(); e.stopPropagation();
      // 双击还原：素材声明了 defaultWidth 就回到素材默认尺寸；否则保持当前宽高比、短边回到 120
      const mat = this._installed && this._installed[rec.material];
      const def = Number(mat && mat.defaultWidth) > 0 ? this._stickerDefaultSize(mat) : null;
      const ratio = (Number(rec.w) || 120) / (Number(rec.h) || 120);
      if (def) {
        rec.w = def.w; rec.h = def.h;
        if (rec.parentId) {
          const card = this._cardElById(ctrl, rec.parentId);
          const cw = card ? (card.offsetWidth || 340) : 340;
          rec.rw = Math.max(2, (rec.w / cw) * 100);
          rec.rh = rec.h / ((card ? (parseFloat(getComputedStyle(card).fontSize) || 16) : 16));
          this._applyStickerBox(rec);
        } else {
          el.style.width = rec.w + 'px'; el.style.height = rec.h + 'px';
        }
      } else if (rec.parentId) {
        const card = this._cardElById(ctrl, rec.parentId);
        const cw = card ? (card.offsetWidth || 340) : 340;
        rec.w = 120; rec.h = Math.round(120 / (ratio || 1));
        rec.rw = Math.max(2, (rec.w / cw) * 100);
        rec.rh = rec.h / ((card ? (parseFloat(getComputedStyle(card).fontSize) || 16) : 16));
        this._applyStickerBox(rec);
      } else {
        if (ratio >= 1) { rec.h = 120; rec.w = Math.round(120 * ratio); }
        else { rec.w = 120; rec.h = Math.round(120 / ratio); }
        el.style.width = rec.w + 'px'; el.style.height = rec.h + 'px';
      }
      this._saveStickers();
    });
  },


  /** 贴纸存储 key：随便签组切换（贴纸属于某一组，不跨组串味） */
  async _stickerKey() {
    try {
      const g = await TypewriterStore.getCurrentNotesGroup();
      return 'notesStickers:' + ((g && g.id) || 'default');
    } catch (_) { return 'notesStickers:default'; }
  },

  async _saveStickers() {
    try {
      const mgr = (typeof window !== 'undefined' && window.storageManager) || null;
      if (!mgr || typeof mgr.putSetting !== 'function') return;
      const r3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;   // 相对量保留 3 位小数
      const arr = this._canvasStickers.map((s) => ({
        id: s.id, material: s.material,
        x: Math.round(Number(s.x) || 0), y: Math.round(Number(s.y) || 0), z: s.z || 0,
        w: Math.round(s.w || 120), h: Math.round(s.h || 120), rot: Math.round(s.rot || 0),
        fx: s.flipX ? 1 : 0, fy: s.flipY ? 1 : 0,
        // 依附态：宿主便签 id + 相对坐标（rx/rw 为卡宽百分比，ry/rh 为 em）+ 半藏开关
        pid: s.parentId || null, rx: r3(s.rx), ry: r3(s.ry), rw: r3(s.rw), rh: r3(s.rh),
        bh: s.behind ? 1 : 0,
      }));
      await mgr.putSetting(await this._stickerKey(), arr);
    } catch (e) {
      console.warn('[MaterialMarket] 贴纸保存失败:', e && e.message);
    }
  },

  /** 清掉画布上的贴纸 DOM（重载 / 切组时先清） */
  _clearStickerDom() {
    const ctrl = this._ctrl;
    if (ctrl && ctrl._canvas) {
      ctrl._canvas.querySelectorAll('.bm-sticker').forEach((el) => el.remove());
    }
    this._canvasStickers = [];
    this._mountedStickerKey = null;   // 记录失效：下次恢复必须重建
  },

  /** 【性能·B】跳过重建时，卡片已用新的 ++_zTop 重建 → 把仍在位的自由贴纸重新置顶，
   *  否则沿用旧 z 会被新卡片盖住（历史坑：「切走再切回贴纸不见了」）。
   *  依附贴纸在卡片内部，层叠由卡片决定，无需处理。 */
  _bringStickersToFront(ctrl) {
    if (!ctrl) return;
    this._canvasStickers.forEach((s) => {
      if (!s || !s.el || s.parentId) return;
      ctrl._zTop = (Number(ctrl._zTop) || 0) + 1;
      const z = ctrl._zTop;
      s.el.style.zIndex = String(z);
      s.z = z;
    });
  },

  /** 【性能·B】贴纸 DOM 是否仍在位（切档只隐藏、未销毁时可跳过重建）。
   *  依附贴纸活在卡片里，卡片被 _buildCards 清过 → 必然断开，返回 false → 走重建。 */
  _stickerDomIntact() {
    const ctrl = this._ctrl;
    if (!ctrl || !ctrl._canvas) return false;
    if (!this._canvasStickers.length) return false;
    return this._canvasStickers.every((s) => s && s.el && s.el.isConnected);
  },

  /** 【性能·B】离开便签档：不销毁自由贴纸（留在装饰层，由 syncDecoLayer 隐藏），
   *  依附贴纸在卡片里、会随卡片被清掉，故只要存在依附贴纸就照旧清空（切回时重建）。 */
  async parkStickers() {
    if (this._canvasStickers && this._canvasStickers.length) await this._saveStickers();
    if (this._canvasStickers.some((s) => s && s.parentId)) this._clearStickerDom();
  },

  /** 按 DOM 元素反查贴纸记录（卡片侧统一拖动时定位 rec） */
  recForEl(el) { return this._canvasStickers.find((s) => s.el === el) || null; },

  /** 删除单张贴纸（供统一选区的 Delete 调用）：摘除 DOM + 移出记录 + 落盘 */
  removeStickerEl(el) {
    const rec = this.recForEl(el);
    if (!rec) return false;
    const i = this._canvasStickers.indexOf(rec);
    if (i >= 0) this._canvasStickers.splice(i, 1);
    if (el && el.parentNode) el.parentNode.removeChild(el);
    // 删除即清缓存（recId 不复用，留着只是占内存）
    const mat = rec.material ? this._installed[rec.material] : null;
    if (mat) evictStickerIsolate(mat, rec.id);
    this._saveStickers();
    return true;
  },

  /** 便签档装饰层：贴纸的专属挂载容器（P1 · 所有权显式化）。
   *  共享画布是便签 / 写作 / 导图三档共用的渲染介质，贴纸若直写画布，
   *  「属于便签档的装饰」会在切档后滞留到别的档位（P0 只能靠逐个摘除兜底）。
   *  该层刻意不设 z-index / transform / overflow —— 不新建层叠上下文，
   *  贴纸的 z（++_zTop）仍在画布层叠上下文里与卡片按同一序列排序，改造前后层级行为一致。 */
  _ensureDecoLayer(ctrl) {
    if (!ctrl || !ctrl._canvas) return null;
    let layer = ctrl._canvas.querySelector('.tw-deco-layer[data-mode="notes"]');
    if (!layer || !layer.isConnected) {
      layer = document.createElement('div');
      layer.className = 'tw-deco-layer';
      layer.dataset.mode = 'notes';
      ctrl._canvas.appendChild(layer);
    }
    return layer;
  },

  /** 档位切换：装饰层只跟随它所属的档位显示（贴纸属于便签档）。
   *  即便有残留内容，非便签档也看不见 —— 从「渲染树」而非「逐个摘除」上保证不串档。 */
  syncDecoLayer(mode) {
    const ctrl = this._ctrl;
    if (!ctrl || !ctrl._canvas) return;
    const layer = ctrl._canvas.querySelector('.tw-deco-layer[data-mode="notes"]');
    if (layer) layer.hidden = !ModePolicy.ownsStickers(mode);
    // 依附贴纸住在卡片内部（不在装饰层里），装饰层隐藏管不到它们 —— 一并按档位显隐，
    // 否则切到写作档时「属于便签档的装饰」会漏到文章段落上。
    ctrl._canvas.querySelectorAll('.bm-sticker[data-attached="1"]').forEach((el) => {
      el.style.display = ModePolicy.ownsStickers(mode) ? '' : 'none';
    });
  },

  /** 恢复当前便签组的贴纸（须在已安装素材恢复之后，否则拿不到 render）。
   *  【档位所有权】贴纸是「便签档专属装饰」，非便签档一律不挂载（只清场）。
   *  判定要卡在每个 await 之后复检：启动恢复与切档是并发的，档位可能在等待期间被改写，
   *  只在函数入口判一次仍会把贴纸挂进已经切走的档位（写作档画布）。 */
  async _restoreStickers(force) {
    try {
      const ctrl = this._ctrl;
      // 闸门①：进来时已不是便签档 → 清场返回（覆盖「贴纸恢复晚于档位恢复」的启动竞态）
      if (!ctrl || ctrl._mode !== 'notes') { this._clearStickerDom(); return; }
      const mgr = (typeof window !== 'undefined' && window.storageManager) || null;
      if (!mgr || typeof mgr.getSetting !== 'function') { this._clearStickerDom(); return; }
      const key = await this._stickerKey();
      // 闸门②：上面 await 期间可能已切到写作 / 导图档 —— 此刻挂载就会漏进别的档位
      if (ctrl._mode !== 'notes') { this._clearStickerDom(); return; }
      // 【性能·B】同一便签组、且贴纸 DOM 仍在（离开便签档只是隐藏、未销毁）→ 跳过全量重建。
      //   仅 force / 切到别的组 / DOM 已断（如依附贴纸随卡片被清）时才真正重建。
      if (!force && key && this._mountedStickerKey === key && this._stickerDomIntact()) {
        this._bringStickersToFront(ctrl);   // 卡片刚用新的 z 重建，贴纸需重新置顶
        this.syncDecoLayer(ctrl._mode);     // 确保整层可见
        return;
      }
      this._clearStickerDom();
      const arr = await mgr.getSetting(key);
      if (!Array.isArray(arr) || !arr.length) { this._mountedStickerKey = key; return; }
      if (ctrl._mode !== 'notes') { this._clearStickerDom(); return; }
      if (!ctrl._canvas) return;
      this._rebuildStickersFromArray(arr, ctrl);
      this._mountedStickerKey = key;   // 记录已挂载的组，供下次同组切回时跳过重建
      // 【软删除·可见性④】缺失素材的占位贴纸一次性汇总提示（不逐条刷屏）
      if (this._missingStickerCount > 0 && typeof Toast !== 'undefined' && Toast.showToast) {
        Toast.showToast(this._missingStickerCount + ' 个贴纸因素材已卸载暂未显示，重装素材即可恢复', 'warning');
        this._missingStickerCount = 0;
      }
      // 注：重建时每条贴纸 z=0，由 _buildStickerEl 走 ++_zTop 统一置顶（高于重建后的卡片），
      // 故切档 / 重载后贴纸始终浮于卡片之上，无需再按 front/back 重排。
    } catch (e) {
      console.warn('[MaterialMarket] 贴纸恢复失败:', e && e.message);
    }
  },

  /** 从落盘/快照形态的贴纸数组重建 DOM（_restoreStickers 与撤销恢复共用唯一真源） */
  _rebuildStickersFromArray(arr, ctrl) {
    this._missingStickerCount = 0;
    for (const s of arr) {
      const material = this._installed[s.material];
      if (!material) {
        // 【软删除·可见性③】素材已卸载 / 未安装：贴纸记录保留（数据不丢，重装即恢复），
        // 渲染灰色占位并计数 —— 此前静默 continue，重启后贴纸无提示消失。
        const rec = {
          id: s.id, material: s.material,
          x: Number(s.x) || 0, y: Number(s.y) || 0, z: 0,
          w: Number(s.w) || 120, h: Number(s.h) || 120, rot: Number(s.rot) || 0,
          flipX: !!s.fx, flipY: !!s.fy,
          parentId: s.pid || null,
          rx: Number(s.rx), ry: Number(s.ry), rw: Number(s.rw), rh: Number(s.rh),
          behind: !!s.bh,
          el: null,
        };
        const hostCard = rec.parentId ? this._cardElById(ctrl, rec.parentId) : null;
        if (rec.parentId && !hostCard) rec.parentId = null;
        const el = document.createElement('div');
        el.className = 'bm-sticker bm-sticker-missing';
        el.dataset.material = rec.material;
        el.title = '素材已卸载：重装该素材即可恢复这张贴纸';
        el.textContent = '?';
        el.style.left = rec.x + 'px';
        el.style.top = rec.y + 'px';
        el.style.width = rec.w + 'px';
        el.style.height = rec.h + 'px';
        if (hostCard && rec.parentId) hostCard.appendChild(el);
        else (this._ensureDecoLayer(ctrl) || ctrl._canvas).appendChild(el);
        rec.el = el;
        this._canvasStickers.push(rec);
        this._missingStickerCount += 1;
        continue;
      }
      // z 传 0 = 重建时统一置顶（由 _buildStickerEl 取 ++_zTop）。
      // 不能沿用落盘的旧 z：切档会重建卡片并让 _zTop 继续递增（实测 14 → 20），
      // 沿用旧值会让贴纸被新卡片压在下面 —— 即「切走再切回贴纸不见了，重启才回来」。
      const rec = {
        id: s.id, material: s.material,
        x: Number(s.x) || 0, y: Number(s.y) || 0, z: 0,
        w: Number(s.w) || 120, h: Number(s.h) || 120, rot: Number(s.rot) || 0,
        flipX: !!s.fx, flipY: !!s.fy,
        parentId: s.pid || null,
        rx: Number(s.rx), ry: Number(s.ry), rw: Number(s.rw), rh: Number(s.rh),
        behind: !!s.bh,
        el: null,
      };
      // 宿主便签已不在（被删 / 未渲染）→ 视为孤儿，退回自由态，避免挂在空气上
      const hostCard = rec.parentId ? this._cardElById(ctrl, rec.parentId) : null;
      if (rec.parentId && !hostCard) rec.parentId = null;
      const el = this._buildStickerEl(ctrl, material, rec);
      if (hostCard && rec.parentId) hostCard.appendChild(el);   // 依附：进卡片，随之移动/旋转/缩放
      else (this._ensureDecoLayer(ctrl) || ctrl._canvas).appendChild(el);
      rec.el = el;
      this._canvasStickers.push(rec);
    }
  },

  /** 采集贴纸状态供撤销快照（与 _saveStickers 同形，不含 DOM 引用） */
  captureState() {
    return (this._canvasStickers || []).map((s) => ({
      id: s.id, material: s.material,
      x: Math.round(Number(s.x) || 0), y: Math.round(Number(s.y) || 0), z: s.z || 0,
      w: Math.round(s.w || 120), h: Math.round(s.h || 120), rot: Math.round(s.rot || 0),
      fx: s.flipX ? 1 : 0, fy: s.flipY ? 1 : 0,
      pid: s.parentId || null, rx: s.rx, ry: s.ry, rw: s.rw, rh: s.rh,
      bh: s.behind ? 1 : 0,
    }));
  },

  /** 按撤销快照同步重建贴纸（须在 _buildCards 之后调用）；并立刻回写持久化 */
  restoreState(arr) {
    const ctrl = this._ctrl;
    if (!ctrl || !Array.isArray(arr)) return false;
    if (ctrl._mode !== 'notes') { this._clearStickerDom(); return false; }
    this._clearStickerDom();
    this._rebuildStickersFromArray(arr, ctrl);
    this._saveStickers();
    return true;
  },

  /** 供外部（切便签组）调用：按新组重建贴纸 */
  async reloadStickers() { await this._restoreStickers(); },

  /** 供外部（离开便签档）调用：把贴纸从画布摘掉。
   *  不能依赖 _buildCards 顺带清场 —— 它只清 .tw-card，贴纸会滞留在写作档画布上。
   *  摘之前先 flush 内存里未落盘的改动；且仅在确有贴纸时才写盘，
   *  否则连续切档（便签→写作→导图）会用空数组覆盖掉该组已存的贴纸。 */
  async detachStickers() {
    if (this._canvasStickers && this._canvasStickers.length) await this._saveStickers();
    this._clearStickerDom();
  },

  /** 启动恢复：先素材后贴纸（贴纸渲染依赖已安装素材） */
  async _restoreAll() {
    await this._restoreInstalled();
    await this._restoreStickers();
  },
};

// 测试 harness（loadModule 剥离 import）兼容：挂到 globalThis。
if (typeof globalThis !== 'undefined') {
  globalThis.MaterialMarket = MaterialMarket;
}
