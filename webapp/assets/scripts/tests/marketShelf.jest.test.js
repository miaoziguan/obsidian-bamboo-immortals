/**
 * @jest-environment jsdom
 */
// 【素材市场·工具栏下挂横向货架】回归锁（2026-12-29）。
// ① 面板本身横过来、锚在工具栏下方（top:56px，工具栏 bottom:48px + 8px），不铺满画布；
// ② shelf ↔ drawer 双视图共用一套搜索/筛选/渲染/安装/拖拽，偏好持久化；
// ③ 点击画布不再收起货架（顶部常驻），Esc / × / 工具栏入口收起；拖拽落点排除货架自身。
const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils');

const MATERIALS = [
  { id: 'a', name: '梦珑竹叶', type: 'paper', author: 'miaozi', series: '竹' },
  { id: 'b', name: '竹叶便签', type: 'sticker', author: 'other', series: '竹' },
  { id: 'c', name: '枫林晚照', type: 'paper', author: 'miaozi', series: '枫' },
];

function setup(savedView = null) {
  const wrap = document.createElement('div');
  wrap.className = 'scroll-typewriter-feature';
  document.body.appendChild(wrap);
  const cs = loadModule('utils/cardSearch.js', ['fuzzyScore']);
  loadModule('handlers/features/twConfig.js', []);
  const domref = loadModule('utils/domRef.js', ['getStyleMount', 'byId']);
  const semver = loadModule('utils/semver.js', ['meetsMinVersion']);
  const wd = loadModule('handlers/features/writingDoc.js', ['WritingDoc']);
  const { MaterialMarket } = loadModule('handlers/features/materialMarket.js', ['MaterialMarket'], {
    fuzzyScore: cs.fuzzyScore,
    LucideUtils: { createIcon: () => '' },
    getStyleMount: domref.getStyleMount, byId: domref.byId,
    meetsMinVersion: semver.meetsMinVersion, WritingDoc: wd.WritingDoc,
  });
  const puts = [];
  const btn = document.createElement('button');
  btn.className = 'tw-zoom-btn tw-zoom-market';
  btn.setAttribute('aria-pressed', 'false');
  wrap.appendChild(btn);
  const saves = [];
  global.window = global.window || {};
  global.window.storageManager = {
    getSetting: async (k) => (k === 'typewriter:marketView' ? savedView : null),
    putSetting: async (k, v) => puts.push([k, v]),
  };
  const mm = Object.create(MaterialMarket);
  Object.assign(mm, {
    _ctrl: { _canvas: document.createElement('div') }, _wrap: wrap,
    _drawer: null, _bodyEl: null, _shelf: null, _shelfBodyEl: null, _shelfTrackEl: null,
    _shelfScrubEl: null, _shelfScrubThumbEl: null, _shelfFilterEl: null,
    _filterEl: null, _marketView: 'shelf',
    _query: '', _typeFilter: '', _allMaterials: [], _searchTimer: 0,
    _collapsed: {}, _installed: {}, _installedVersions: {},
  });
  mm._ensureDrawer();
  mm._ensureShelf();
  mm._bindShelfEscCloser();
  mm._loadMarket = jest.fn();
  return {
    mm, wrap, btn, puts, saves,
    cleanup() {
      mm.close();
      if (mm._onShelfEsc) document.removeEventListener('keydown', mm._onShelfEsc);
      wrap.remove();
      delete window.storageManager;
    },
  };
}

describe('下挂横向货架：开合与视图切换', () => {
  test('运行时 .tw-canvas(flex:1) 与 .tw-mm 同为层根直接子级：货架仍必须插在层根最前', () => {
    const wrap = document.createElement('div');
    wrap.className = 'scroll-typewriter-feature';
    const light = document.createElement('div');
    light.className = 'tw-light tw-light-top';
    const canvas = document.createElement('div');
    canvas.className = 'tw-canvas tw-mode-notes';
    const mm = document.createElement('div');
    mm.className = 'tw-mm';
    const beeper = document.createElement('div');
    beeper.className = 'tw-beeper';
    [light, canvas, mm, beeper].forEach((e) => wrap.appendChild(e));
    document.body.appendChild(wrap);
    try {
      const { MaterialMarket } = loadModule('handlers/features/materialMarket.js', ['MaterialMarket'], {
        fuzzyScore: () => 0,
        LucideUtils: { createIcon: () => '' },
        getStyleMount: () => document.head, byId: () => null,
        meetsMinVersion: () => true, WritingDoc: {},
      });
      const mm = Object.create(MaterialMarket);
      Object.assign(mm, {
        _ctrl: {}, _wrap: wrap, _drawer: null, _bodyEl: null, _shelf: null,
        _shelfTrackEl: null, _shelfScrubEl: null, _shelfScrubThumbEl: null,
        _shelfFilterEl: null, _filterEl: null, _marketView: 'shelf',
        _query: '', _typeFilter: '', _allMaterials: [], _searchTimer: 0,
        _collapsed: {}, _installed: {}, _installedVersions: {},
      });
      mm._ensureShelf();
      expect(wrap.firstChild).toBe(mm._shelf);
      expect([...wrap.children].indexOf(mm._shelf)).toBeLessThan([...wrap.children].indexOf(canvas));
      expect(wrap.lastChild).toBe(beeper);
    } finally { wrap.remove(); }
  });

  test('默认横向货架；toggle/close 同步工具栏入口态', () => {
    const { mm, btn, cleanup } = setup();
    try {
      expect(mm._marketView).toBe('shelf');
      mm.toggle();
      expect(mm._shelf.classList.contains('is-open')).toBe(true);
      expect(mm._drawer.classList.contains('is-open')).toBe(false);
      expect(btn.classList.contains('active')).toBe(true);
      expect(btn.getAttribute('aria-pressed')).toBe('true');
      expect(mm._loadMarket).toHaveBeenCalledTimes(1);

      mm.close();
      expect(mm._shelf.classList.contains('is-open')).toBe(false);
      expect(btn.getAttribute('aria-pressed')).toBe('false');
    } finally { cleanup(); }
  });

  test('打开态视图互切：即时换面板、保存偏好、共享清单与筛选态', () => {
    const { mm, puts, cleanup } = setup();
    try {
      mm.toggle();
      mm._renderMarketBody(MATERIALS);
      expect(mm._shelfBodyEl.querySelectorAll('.market-card')).toHaveLength(3);
      expect(mm._bodyEl.querySelectorAll('.market-card')).toHaveLength(3);

      // 货架头 ☰ → 竖抽屉
      mm._shelf.querySelector('.bm-market-view-btn[data-view="drawer"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(mm._marketView).toBe('drawer');
      expect(mm._shelf.classList.contains('is-open')).toBe(false);
      expect(mm._drawer.classList.contains('is-open')).toBe(true);
      expect(puts).toContainEqual(['typewriter:marketView', 'drawer']);
      expect(mm._drawer.querySelector('.bm-market-view-btn[data-view="drawer"]').classList.contains('is-on')).toBe(true);

      // 抽屉头 ▤ → 货架
      mm._drawer.querySelector('.bm-market-view-btn[data-view="shelf"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(mm._marketView).toBe('shelf');
      expect(mm._shelf.classList.contains('is-open')).toBe(true);
      expect(mm._drawer.classList.contains('is-open')).toBe(false);
      expect(puts).toContainEqual(['typewriter:marketView', 'shelf']);
    } finally { cleanup(); }
  });

  test('恢复持久化的视图偏好：savedView=drawer 时 toggle 直接开抽屉', async () => {
    const { mm, cleanup } = setup('drawer');
    try {
      await mm._loadMarketView();
      mm.toggle();
      expect(mm._drawer.classList.contains('is-open')).toBe(true);
      expect(mm._shelf.classList.contains('is-open')).toBe(false);
    } finally { cleanup(); }
  });

  test('关闭态切视图只记偏好，下次 toggle 打开新视图', () => {
    const { mm, puts, cleanup } = setup();
    try {
      mm.setView('drawer');
      expect(mm._shelf.classList.contains('is-open')).toBe(false);
      expect(mm._drawer.classList.contains('is-open')).toBe(false);
      expect(puts).toContainEqual(['typewriter:marketView', 'drawer']);
      mm.toggle();
      expect(mm._drawer.classList.contains('is-open')).toBe(true);
    } finally { cleanup(); }
  });
});

describe('下挂横向货架：两视图共享交互', () => {
  test('货架搜索/筛选同步到竖抽屉，结果数与 chips 两处一致', () => {
    jest.useFakeTimers();
    const { mm, cleanup } = setup();
    try {
      mm.toggle();
      mm._renderMarketBody(MATERIALS);
      const input = mm._shelf.querySelector('.bm-market-search');
      input.value = 'miaozi';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      jest.advanceTimersByTime(130);
      expect(mm._shelfBodyEl.querySelectorAll('.market-card')).toHaveLength(2);
      expect(mm._bodyEl.querySelectorAll('.market-card')).toHaveLength(2);
      expect(mm._shelf.querySelector('.bm-market-result-count').textContent).toBe('找到 2 个');
      expect(mm._drawer.querySelector('.bm-market-result-count').textContent).toBe('找到 2 个');

      mm._shelf.querySelector('.bm-market-chip[data-type="paper"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(mm._typeFilter).toBe('paper');
      expect(mm._shelfBodyEl.querySelectorAll('.market-card')).toHaveLength(2);
      expect(mm._drawer.querySelector('.bm-market-chip[data-type="paper"]').getAttribute('aria-pressed')).toBe('true');
    } finally { jest.useRealTimers(); cleanup(); }
  });

  test('货架扁平单排 + 系列名竖排分隔标签；抽屉仍按系列折叠', () => {
    const { mm, cleanup } = setup();
    try {
      mm._installed = { a: { name: '梦珑竹叶', type: 'paper' } };
      mm.toggle();
      mm._renderMarketBody(MATERIALS);
      // 货架：仅一条水平轨道，无分组/组头/纵向堆叠
      expect(mm._shelfBodyEl.querySelectorAll('.market-list')).toHaveLength(1);
      expect(mm._shelfBodyEl.querySelector('.bm-market-group')).toBeNull();
      expect(mm._shelfBodyEl.querySelectorAll('.market-card')).toHaveLength(3);
      const tags = mm._shelfBodyEl.querySelectorAll('.bm-shelf-series');
      // 与抽屉同一口径：系列名 + 数量
      expect(Array.from(tags).map((t) => t.querySelector('.bm-shelf-series-name').textContent)).toEqual(['竹系列', '枫系列']);
      expect(Array.from(tags).map((t) => t.querySelector('.bm-shelf-series-count').textContent)).toEqual(['2', '1']);
      expect(tags[0].querySelector('.bm-shelf-series-name')).not.toBeNull();
      // 无 series 的素材两视图统一叫「其他素材」（此前货架叫「其他」）
      expect(mm._seriesLabel('')).toBe('其他素材');
      expect(mm._seriesLabel('竹')).toBe('竹系列');
      // 货架把拖画布把手收敛到缩略图（整卡不 draggable，避免与轨道按住平移冲突）；抽屉仍整卡可拖
      expect(mm._shelfBodyEl.querySelector('.market-card[data-id="a"]').getAttribute('draggable')).toBeNull();
      expect(mm._shelfBodyEl.querySelector('.market-card[data-id="a"] .bm-market-thumb').getAttribute('draggable')).toBe('true');
      expect(mm._bodyEl.querySelector('.market-card[data-id="a"]').getAttribute('draggable')).toBe('true');
      // 抽屉仍保留 series 分组与折叠
      expect(mm._bodyEl.querySelectorAll('.bm-market-group')).toHaveLength(2);
      mm._bodyEl.querySelector('.bm-market-group-head[data-series="竹"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(mm._collapsed['竹']).toBe(true);
    } finally { cleanup(); }
  });

  test('点画布不再收起横版货架；Escape 与 × / 工具栏入口仍可收起', () => {
    const { mm, wrap, cleanup } = setup();
    try {
      mm.toggle();
      const canvas = document.createElement('div');
      canvas.className = 'tw-canvas';
      wrap.appendChild(canvas);
      canvas.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      canvas.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(mm._shelf.classList.contains('is-open')).toBe(true);

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(mm._shelf.classList.contains('is-open')).toBe(false);

      mm.toggle();
      mm._shelf.querySelector('.bm-market-close').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(mm._shelf.classList.contains('is-open')).toBe(false);
    } finally { cleanup(); }
  });

  test('加载清单后常驻轨道不被销毁，货架卡片真实出现在 DOM 中', async () => {
    const { mm, cleanup } = setup();
    try {
      window.storageManager.fetchMaterialMarketManifest = async () => ({ installed: {}, manifest: { materials: MATERIALS } });
      mm._restoreCollapsed = async () => {};
      mm._loadMarket = Object.getPrototypeOf(mm)._loadMarket;
      mm.toggle();
      await new Promise((r) => setTimeout(r, 0));
      expect(mm._shelfTrackEl.isConnected).toBe(true);
      expect(mm._shelfBodyEl.contains(mm._shelfTrackEl)).toBe(true);
      expect(mm._shelfBodyEl.querySelectorAll('.market-card')).toHaveLength(3);
    } finally { cleanup(); }
  });

  test('统一搜索表达：点头部 ⌕ 在下方展开搜索条，Esc/再点收回并清空', () => {
    jest.useFakeTimers();
    const { mm, cleanup } = setup();
    try {
      mm.toggle();
      mm._renderMarketBody(MATERIALS);
      const bar = mm._shelf.querySelector('.bm-market-searchbar');
      const btn = mm._shelf.querySelector('.bm-market-search-toggle');
      const input = mm._shelf.querySelector('.bm-market-search');
      expect(bar.hidden).toBe(true);
      expect(btn.getAttribute('aria-expanded')).toBe('false');

      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(bar.hidden).toBe(false);
      expect(btn.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(input);

      input.value = 'miaozi';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      jest.advanceTimersByTime(130);
      expect(mm._shelfBodyEl.querySelectorAll('.market-card')).toHaveLength(2);

      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      expect(bar.hidden).toBe(true);
      expect(mm._query).toBe('');
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));   // 再点 ⌕ 展开
      expect(bar.hidden).toBe(false);
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));   // 再点 ⌕ 收回
      expect(bar.hidden).toBe(true);
      expect(input.value).toBe('');

    } finally { jest.useRealTimers(); cleanup(); }
  });

  test('搜索输入期 0ms 即时刷新结果数，120ms 后整屏重绘；过滤只算一次不重复', () => {
    jest.useFakeTimers();
    const { mm, cleanup } = setup();
    try {
      mm.toggle();
      const filterSpy = jest.spyOn(mm, '_filterMaterials');
      mm._renderMarketBody(MATERIALS);
      expect(filterSpy).toHaveBeenCalledTimes(1);
      filterSpy.mockClear();
      mm._shelf.querySelector('.bm-market-search-toggle').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const input = mm._shelf.querySelector('.bm-market-search');
      input.value = 'miaozi';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      expect(mm._shelf.querySelector('.bm-market-result-count').textContent).toBe('找到 2 个');
      expect(mm._drawer.querySelector('.bm-market-result-count').textContent).toBe('找到 2 个');
      expect(mm._shelfBodyEl.querySelectorAll('.market-card')).toHaveLength(3);   // DOM 未提前重绘
      expect(filterSpy).toHaveBeenCalledTimes(1);                                // 仅即时计数
      jest.advanceTimersByTime(130);
      expect(mm._shelfBodyEl.querySelectorAll('.market-card')).toHaveLength(2);
      expect(filterSpy).toHaveBeenCalledTimes(2);                                // + 完整重绘一次
    } finally { jest.useRealTimers(); cleanup(); }
  });

  test('空查询开关 ⌕ 只切过渡态，不做整屏重绘（避免开关瞬间掉帧）', () => {
    const { mm, cleanup } = setup();
    try {
      mm.toggle();
      mm._renderMarketBody(MATERIALS);
      const renderSpy = jest.spyOn(mm, '_renderMarketBody');
      const btn = mm._shelf.querySelector('.bm-market-search-toggle');
      const bar = mm._shelf.querySelector('.bm-market-searchbar');
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));   // 展开
      expect(bar.hidden).toBe(false);
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));   // 收起：commit('')
      expect(bar.hidden).toBe(true);
      expect(renderSpy).not.toHaveBeenCalled();
    } finally { cleanup(); }
  });

  test('搜索空态同步折叠按钮与货架滑轨；_clearSearch 同时撤掉 is-search-bar-open', () => {
    const { mm, cleanup } = setup();
    try {
      mm.toggle();
      mm._renderMarketBody(MATERIALS);
      mm._shelf.querySelector('.bm-market-search-toggle').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(mm._shelf.classList.contains('is-search-bar-open')).toBe(true);
      const scrubSpy = jest.spyOn(mm, '_scheduleShelfScrubber');
      mm._query = '不存在的素材';
      mm._renderMarketBody(mm._allMaterials);
      expect(scrubSpy).toHaveBeenCalled();
      expect(mm._shelf.querySelector('.bm-market-collapse-all').disabled).toBe(true);
      mm._syncShelfScrubber();
      expect(mm._shelfScrubEl.classList.contains('is-idle')).toBe(true);
      mm._clearSearch();
      expect(mm._shelf.classList.contains('is-search-bar-open')).toBe(false);
      expect(mm._shelf.querySelector('.bm-market-searchbar').hidden).toBe(true);
      expect(mm._shelf.querySelector('.bm-market-collapse-all').disabled).toBe(false);
    } finally { cleanup(); }
  });

  test('两视图独立搜索防抖，切视图后查询词与输入框双向同步不打架', () => {
    jest.useFakeTimers();
    const { mm, cleanup } = setup();
    try {
      mm.toggle();
      mm._renderMarketBody(MATERIALS);
      mm._shelf.querySelector('.bm-market-search-toggle').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const shelfInput = mm._shelf.querySelector('.bm-market-search');
      shelfInput.value = 'miaozi';
      shelfInput.dispatchEvent(new Event('input', { bubbles: true }));
      expect(mm._shelfSearchTimer).toBeTruthy();
      mm.setView('drawer');
      jest.advanceTimersByTime(130);
      expect(mm._query).toBe('miaozi');
      expect(mm._drawer.querySelector('.bm-market-search').value).toBe('miaozi');
      expect(mm._drawer.querySelector('.bm-market-result-count').textContent).toBe('找到 2 个');
    } finally { jest.useRealTimers(); cleanup(); }
  });

  test('close() 同收两视图并熄灭工具栏入口', () => {
    const { mm, btn, cleanup } = setup();
    try {
      mm.toggle();
      mm._drawer.classList.add('is-open');
      mm.close();
      expect(mm._drawer.classList.contains('is-open')).toBe(false);
      expect(mm._shelf.classList.contains('is-open')).toBe(false);
      expect(btn.classList.contains('active')).toBe(false);
    } finally { cleanup(); }
  });

  test('机身太极收敛 / 方形态不关闭素材市场、文件组抽屉或画廊', () => {
    const { cleanup } = setup();
    try {
      const close = jest.fn();
      const { TypewriterFeature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], {
        MaterialMarket: { close },
      });
      const el = document.createElement('div');
      const orb = document.createElement('div');
      orb.id = 'twTaijiOrb';
      const brand = document.createElement('button');
      brand.id = 'twBrandCollapse';
      el.appendChild(orb); el.appendChild(brand);
      const ctrl = Object.create(TypewriterFeature);
      ctrl._el = el;
      ctrl._closeLightPanel = jest.fn();
      ctrl._hideDocPanel = jest.fn();
      ctrl._hideDocGallery = jest.fn();
      ctrl._clearFreeFormSize = jest.fn();
      ctrl._setTypewriterCollapsed(true);
      ctrl._setTypewriterSquare(true);
      expect(el.classList.contains('tw-collapsed')).toBe(true);
      expect(el.classList.contains('tw-form-square')).toBe(true);
      expect(close).not.toHaveBeenCalled();
      expect(ctrl._hideDocPanel).not.toHaveBeenCalled();
      expect(ctrl._hideDocGallery).not.toHaveBeenCalled();
      expect(ctrl._closeLightPanel).not.toHaveBeenCalled();
    } finally { cleanup(); }
  });

  test('专用滑杆驱动 scrollLeft 到任意位置；卡片区横向拖也能滚动', () => {
    const { mm, cleanup } = setup();
    try {
      mm._installed = { a: { name: '梦珑竹叶', type: 'paper' } };
      mm.toggle();
      mm._renderMarketBody(MATERIALS);
      const track = mm._shelfTrackEl, bar = mm._shelfScrubEl, thumb = mm._shelfScrubThumbEl;
      Object.defineProperty(track, 'scrollWidth', { value: 1000, configurable: true });
      Object.defineProperty(track, 'clientWidth', { value: 400, configurable: true });
      Object.defineProperty(bar, 'clientWidth', { value: 360, configurable: true });
      bar.getBoundingClientRect = () => ({ left: 0, width: 360 });
      mm._syncShelfScrubber();
      expect(bar.classList.contains('is-idle')).toBe(false);
      expect(thumb.style.width).toBe('26px');    // 太极珠抓手固定直径
      expect(thumb.style.transform).toBe('translateX(0px)');
      expect(thumb.querySelector('svg .tw-taiji-yin')).not.toBeNull();

      const ev = (type, clientX, target) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX }));

      // 卡片区横向拖也能滚动（不把素材拎起来）
      ev('pointerdown', 300, track.querySelector('.market-card'));
      ev('pointermove', 100, track);
      expect(track.scrollLeft).toBe(200);
      ev('pointerup', 100, track);

      // 滑杆上按住并向右拖 → 滚到末端
      track.scrollLeft = 0;
      ev('pointerdown', 100, bar);
      expect(bar.classList.contains('is-dragging')).toBe(true);
      ev('pointermove', 347, bar);               // 360 - 26(球) + 13(抓点偏移)
      expect(track.scrollLeft).toBe(600);        // 1000 - 400
      expect(thumb.style.transform).toBe('translateX(334px)');
      ev('pointerup', 347, bar);
      expect(bar.classList.contains('is-dragging')).toBe(false);
    } finally { cleanup(); }
  });

  test('轨道方向锁：横向拖滚动货架且不提取素材；纵向拖缩略图才取素材', () => {
    const { mm, cleanup } = setup();
    try {
      mm._installed = { a: { name: '梦珑竹叶', type: 'paper' } };
      mm.toggle();
      mm._renderMarketBody(MATERIALS);
      const track = mm._shelfTrackEl;
      const thumb = track.querySelector('.market-card[data-id="a"] .bm-market-thumb');
      const nameEl = track.querySelector('.market-card');
      expect(thumb.getAttribute('draggable')).toBe('true');
      const pd = (type, x, y, target) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
      const ds = (t) => {
        const ev = new Event('dragstart', { bubbles: true, cancelable: true });
        t.dispatchEvent(ev);
        return ev.defaultPrevented;
      };

      // 横向先到（缩略图）：滚动轨道 60px，原生 dragstart 被取消（不提取素材）
      pd('pointerdown', 300, 100, thumb);
      pd('pointermove', 240, 102, window);
      expect(track.scrollLeft).toBe(60);
      expect(ds(thumb)).toBe(true);
      pd('pointerup', 240, 102, window);

      // 横向先到（卡片文字区）：同样滚动货架
      track.scrollLeft = 0;
      pd('pointerdown', 300, 100, nameEl);
      pd('pointermove', 200, 104, window);
      expect(track.scrollLeft).toBe(100);
      pd('pointerup', 200, 104, window);

      // 纵向先到（缩略图）：放行原生 dragstart（可拖到画布），轨道不动
      track.scrollLeft = 0;
      pd('pointerdown', 300, 100, thumb);
      pd('pointermove', 302, 160, window);
      expect(track.scrollLeft).toBe(0);
      expect(ds(thumb)).toBe(false);
      pd('pointerup', 302, 160, window);

      // 纵向先到但落点是卡片文字（不可拖）：不提取素材、也不平移
      pd('pointerdown', 300, 100, nameEl);
      pd('pointermove', 302, 160, window);
      expect(track.scrollLeft).toBe(0);
      expect(ds(nameEl)).toBe(true);
      pd('pointerup', 302, 160, window);
    } finally { cleanup(); }
  });

  test('方向锁阈值小于浏览器 dragstart 启动阈值（否则首拖被拦 → 拖素材不灵敏）', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'materialMarket.js'), 'utf8');
    expect(src).toMatch(/if \(Math\.max\(adx, ady\) < 2\) return;/);
  });

  test('头部图标统一为同族描边 SVG（刷新/货架/列表/关闭），不再用字符', () => {
    const { mm, cleanup } = setup();
    try {
      mm.toggle();
      mm._renderMarketBody(MATERIALS);
      const heads = [
        mm._shelf.querySelector('.bm-market-head'),
        mm._drawer.querySelector('.bm-market-head'),
      ];
      heads.forEach((head) => {
        // 五个按钮：一键折叠 / 刷新 / 货架 / 列表 / 关闭，均为 24 viewBox 描边 SVG 且无文本
        ['.bm-market-collapse-all', '.bm-market-refresh', '.bm-market-view-btn[data-view="shelf"]', '.bm-market-view-btn[data-view="drawer"]', '.bm-market-close']
          .forEach((sel) => {
            const btn = head.querySelector(sel);
            expect(btn).not.toBeNull();
            const svg = btn.querySelector('svg');
            expect(svg).not.toBeNull();
            expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
            expect(svg.getAttribute('stroke-width')).toBe('2');
            expect((btn.textContent || '').trim()).toBe('');
          });
      });
      expect(mm._shelf.querySelector('.bm-market-view-btn[data-view="shelf"]').querySelector('svg rect')).not.toBeNull();
      expect(mm._shelf.querySelector('.bm-market-view-btn[data-view="drawer"]').querySelector('svg')).not.toBeNull();
      const notesCss = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');
      expect(notesCss).toMatch(/\.tw-doc-gallery-head button svg,\s*\.tw-doc-head button svg,\s*\.bm-market-shelf \.bm-market-head button svg,\s*\.bm-market-drawer \.bm-market-head button svg\s*\{[^}]*width:\s*16px/);
    } finally { cleanup(); }
  });

  test('货架自身不是画布落点（dropZone 排除 .bm-market-shelf）', () => {
    const fsScript = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'materialMarket.js'), 'utf8');
    expect(fsScript).toMatch(/if\s*\(t\.closest\('\.bm-market-shelf'\)\)\s*return false/);
  });
});

describe('下挂横向货架：CSS 锚定与横向轨道契约', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');
  const ruleOf = (sel) => (css.replace(/\/\*[\s\S]*?\*\//g, '').match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}')) || [])[1] || '';

  test('覆盖式绝对定位不挤压画布：顶边对齐工具栏、透明底 + 卡片实底、层级低于工具栏', () => {
    const shelf = ruleOf('.bm-market-shelf');
    expect(shelf).toMatch(/position:\s*absolute/);
    expect(shelf).not.toMatch(/flex:\s*0 0 auto/);
    expect(shelf).toMatch(/top:\s*0/);
    expect(shelf).toMatch(/left:\s*clamp\(/);
    expect(shelf).toMatch(/right:\s*clamp\(/);
    expect(shelf).toMatch(/height:\s*196px/);
    expect(shelf).toMatch(/background:\s*transparent/);
    expect(shelf).not.toMatch(/border-bottom/);
    expect(ruleOf('.bm-market-shelf .bm-market-head')).toMatch(/border-bottom:\s*none/);
    expect(shelf).toMatch(/z-index:\s*39/);
    // 货架卡片去框：不再垫白底/描边（贴纸直接浮在画布底纹上）
    const shelfCard = ruleOf('.bm-market-shelf .bm-market-body .market-card');
    expect(shelfCard).toMatch(/background:\s*transparent/);
    expect(shelfCard).toMatch(/border:\s*0/);
    // 皮肤（便签）也统一高度 88px、宽度随比例；不再垫方块底/描边（暗色 --surface-solid 会变近黑方块）
    expect(css).not.toMatch(/\.bm-market-shelf \.market-card\[data-type="paper"\] \.bm-market-thumb\s*\{[^}]*background:\s*var\(--surface-solid\)/);
    expect(ruleOf('.bm-market-shelf .bm-market-thumb')).toMatch(/height:\s*88px/);
    expect(ruleOf('.bm-market-shelf .bm-market-thumb')).toMatch(/background:\s*transparent/);
    // 暗色下抽屉通用规则 :host(.dark) .bm-market-thumb 会垫淡底，货架需显式覆写为透明
    expect(css).toMatch(/:host\(\.dark\) \.bm-market-shelf \.bm-market-thumb\s*\{\s*background:\s*transparent/);
    // 通用缩略图：宽度随预览宽高比（height 统一 88px、max-width 防超宽条幅、清 aspect-ratio:1、无底色）
    const genericThumb = ruleOf('.bm-market-shelf .bm-market-thumb');
    expect(genericThumb).toMatch(/width:\s*auto/);
    expect(genericThumb).toMatch(/max-width:\s*200px/);
    expect(genericThumb).toMatch(/height:\s*88px/);
    expect(genericThumb).toMatch(/aspect-ratio:\s*auto/);
    expect(genericThumb).toMatch(/background:\s*transparent/);
    expect(css).toMatch(/\.bm-market-shelf \.bm-market-thumb svg[\s\S]*?width:\s*auto; height:\s*100%/);
    // 货架贴纸缩略图不再挂 filter:drop-shadow（101 张内联 SVG 中约半数为贴纸，逐帧重栅格化拖慢画布）
    expect(css).not.toMatch(/\.bm-market-shelf \.market-card\[data-type="sticker"\] \.bm-market-thumb\s*\{[^}]*filter:\s*drop-shadow/);
    expect(ruleOf('.bm-market-shelf .market-list')).toMatch(/contain:\s*layout paint/);
    expect(Number((ruleOf('.tw-zoom-bar').match(/z-index:\s*(\d+)/) || [])[1])).toBeGreaterThan(39);
    expect(ruleOf('.bm-market-shelf.is-open')).toMatch(/display:\s*flex/);
  });

  test('头部左右两侧同为 36px 毛玻璃胶囊；内部筛选 chip / ⌕ 与工具栏按钮同 24px 方钮', () => {
    expect(ruleOf('.bm-market-shelf .bm-market-head')).toMatch(/justify-content:\s*space-between/);
    expect(css).toMatch(/\.tw-doc-gallery \.tw-doc-gallery-head,\s*\.bm-market-shelf \.bm-market-head,\s*\.bm-market-drawer \.bm-market-head\s*\{[^}]*min-height:\s*62px[^}]*padding:\s*14px var\(--space-10\)/);
    // 左右胶囊共享同一套 36px 毛玻璃材质
    expect(css).toMatch(/\.tw-doc-gallery-title,\s*\.tw-doc-gallery-tools,\s*\.bm-market-shelf-left,\s*\.bm-market-shelf-right,\s*\.bm-market-drawer-tools\s*\{[^}]*height:\s*36px[^}]*border-radius:\s*var\(--radius-pill\)[^}]*background:\s*var\(--card-bg\)[^}]*backdrop-filter:\s*blur\(6px\)/);
    // 每枚筛选 chip 与工具栏按钮同款：24px 高、6px 圆角、透明底（激活只染主题色）
    const chipRule = `.bm-market-shelf .bm-market-head .bm-market-filterbar .bm-market-chip`;
    expect(ruleOf(chipRule)).toMatch(/border-radius:\s*var\(--radius-2xs\)/);
    expect(ruleOf(chipRule)).toMatch(/background:\s*transparent/);
    expect(ruleOf(chipRule)).toMatch(/height:\s*24px/);
    expect(css).toMatch(/\.bm-market-shelf \.bm-market-filterbar \.bm-market-filters\s*\{[^}]*background:\s*transparent/);
    // 激活态照搬工具栏：只染主题色，不填底不改描边
    expect(ruleOf(chipRule + '.is-active')).toMatch(/color:\s*rgb\(var\(--primary-rgb\)\)/);
    expect(ruleOf(chipRule + '.is-active')).toMatch(/background:\s*transparent/);
    expect(ruleOf(chipRule + '.is-active')).toMatch(/border-color:\s*transparent/);
    const toggleRule = '.bm-market-shelf .bm-market-head .bm-market-search-toggle';
    expect(ruleOf(toggleRule)).toMatch(/border-radius:\s*var\(--radius-2xs\)/);
    expect(ruleOf(toggleRule)).toMatch(/background:\s*transparent/);
    // 搜索键与工具栏按钮同款 24px 透明方钮 + 16px 描边放大镜
    expect(ruleOf(toggleRule + ' svg')).toMatch(/width:\s*16px/);
    expect(css).toMatch(/\.bm-market-searchbar\[hidden\] \{ display: none; \}/);
    expect(ruleOf('.bm-market-chip')).toMatch(/white-space:\s*nowrap/);
    expect(ruleOf('.bm-market-chip')).toMatch(/flex:\s*0 0 auto/);
    expect(ruleOf('.bm-market-shelf .bm-market-filterbar')).toMatch(/scrollbar-width:\s*none/);
    expect(css).toMatch(/\.bm-market-searchbar\[hidden\] \{ display: none; \}/);
    expect(ruleOf('.bm-market-shelf .bm-market-search:focus-visible')).toMatch(/box-shadow:\s*none/);
    // 画布命中隔离已撤（会连累画布无法操作）
    expect(css).not.toContain('tw-market-shelf-open');
    expect(css).toMatch(/\.bm-market-search::-webkit-search-cancel-button\s*\{[^}]*-webkit-appearance:\s*none/);
    // 输入框必须压过全局触控热区地板（min-height: var(--touch-target)=44px），否则撑破 30px 胶囊
    expect(ruleOf('.bm-market-search')).toMatch(/min-height:\s*0/);   // 通用搜索条输入框压过全局触控地板
    expect(ruleOf('.bm-market-search')).toMatch(/min-width:\s*0/);
    expect(css).toMatch(/\.bm-market-searchbar\[hidden\] \{ display: none; \}/);   // 下方搜索条默认收起
  });

  test('扁平单排无滚动条、滑杆翻动、竖排标题 + 隐藏作者 + 20px 小按钮', () => {
    // body 不能 hidden：26px 太极珠上下溢出 2px 细槽，hidden 会被底边线切掉小半截
    expect(ruleOf('.bm-market-shelf .bm-market-body')).toMatch(/overflow:\s*visible/);
    const track = ruleOf('.bm-market-shelf .market-list');
    expect(track).toMatch(/flex-direction:\s*row/);
    expect(track).toMatch(/overflow-x:\s*auto/);
    expect(track).toMatch(/overflow-y:\s*hidden/);
    expect(track).toMatch(/scrollbar-width:\s*none/);
    expect(track).toMatch(/cursor:\s*default/);
    expect(ruleOf('.bm-market-shelf-scrubber')).toMatch(/cursor:\s*pointer/);
    expect(ruleOf('.bm-market-shelf-scrubber')).toMatch(/opacity:\s*0/);
    expect(ruleOf('.bm-market-shelf-scrubber')).toMatch(/pointer-events:\s*none/);
    expect(css).toMatch(/\.bm-market-shelf:hover \.bm-market-shelf-scrubber:not\(\.is-idle\)/);
    // 滑轨显形不能依赖 :focus-within（焦点留在搜索框/滑杆时鼠标移开也常亮）；键盘焦点走 :focus-visible
    expect(css).not.toMatch(/\.bm-market-shelf:focus-within \.bm-market-shelf-scrubber/);
    expect(css).toMatch(/\.bm-market-shelf-scrubber:focus-visible:not\(\.is-idle\)/);
    expect(css).toMatch(/\.bm-market-shelf-scrubber::before\s*\{[^}]*top:\s*-14px/);
    expect(ruleOf('.bm-market-shelf-scrub-thumb')).toMatch(/position:\s*absolute/);
    expect(ruleOf('.bm-market-shelf-scrub-thumb')).toMatch(/width:\s*26px/);
    expect(ruleOf('.bm-market-shelf-scrubber')).toMatch(/flex:\s*0 0 2px/);
    expect(ruleOf('.bm-market-shelf-scrub-thumb')).toMatch(/border-radius:\s*50%/);
    // 玉质半球太极钮：26px 凸面材质 + 16px 嵌玉太极，悬停微抬、拖动轻压，行程/命中区不变
    const thumb = ruleOf('.bm-market-shelf-scrub-thumb');
    expect(thumb).toMatch(/background:\s*radial-gradient/);
    expect(thumb).toMatch(/box-shadow:/);
    expect(thumb).not.toMatch(/filter:\s*drop-shadow/);
    expect(ruleOf('.bm-market-shelf-scrub-thumb svg')).toMatch(/width:\s*16px/);
    // 亮色釉口 + 减淡投影 + 渐层外缘 0.64（与 76px 大印同一套轻化材质）
    expect(thumb).toMatch(/background:\s*radial-gradient\(120% 120% at 38% 22%/);
    expect(thumb).toMatch(/border:\s*1px solid rgba\(var\(--white-rgb\),\s*0\.65\)/);
    expect(thumb).toMatch(/rgba\(var\(--bamboo-deep-rgb\),\s*0\.64\)\s*100%\)/);
    expect(thumb).toMatch(/box-shadow:\s*[\s\S]*?0 1px 1px rgba\(var\(--bamboo-deep-rgb\),\s*0\.07\)/);
    expect(css).toMatch(/:host\(\.dark\) \.bm-market-shelf-scrub-thumb\s*\{[^}]*radial-gradient\(120% 120% at 38% 22%,/);
    expect(css).toMatch(/\.bm-market-shelf-scrubber:hover \.bm-market-shelf-scrub-thumb[^{]*\{[^}]*top:\s*-13px/);
    expect(css).toMatch(/\.bm-market-shelf-scrubber\.is-dragging \.bm-market-shelf-scrub-thumb\s*\{[^}]*top:\s*-11px/);
    expect(ruleOf('.bm-shelf-series-name')).toMatch(/writing-mode:\s*vertical-rl/);
    expect(ruleOf('.bm-market-shelf .bm-market-body .market-card')).toMatch(/flex-direction:\s*row/);
    expect(ruleOf('.bm-market-shelf .bm-market-thumb')).toMatch(/height:\s*88px/);
    // 货架隐藏整列名称（预览已直观），系列名仍由 .bm-shelf-series 竖排保留
    expect(ruleOf('.bm-market-shelf .bm-market-body .market-card-main')).toMatch(/display:\s*none/);
    expect(ruleOf('.bm-market-shelf .bm-market-body .market-btn')).toMatch(/width:\s*20px/);
    expect(ruleOf('.bm-market-shelf .bm-market-body .market-btn')).toMatch(/border-radius:\s*var\(--radius-pill\)/);
    // 操作钮常驻卡片右下角（流内、贴底；名称列已隐藏，不再绝对定位）
    const acts = ruleOf('.bm-market-shelf .bm-market-body .market-card-actions');
    expect(acts).toMatch(/position:\s*static/);
    expect(acts).toMatch(/align-self:\s*flex-end/);
    expect(acts).toMatch(/flex-direction:\s*column/);
    // 系列名由纯分隔符升级为可点按钮，折叠态保留箭头与淡化提示
    const series = ruleOf('.bm-shelf-series');
    expect(series).toMatch(/cursor:\s*pointer/);
    expect(series).toMatch(/background:\s*transparent/);
    expect(series).toMatch(/border:\s*0/);
    expect(css).toMatch(/\.bm-shelf-series:hover\s*\{[^}]*background:/);
    expect(css).toMatch(/\.bm-shelf-series:focus-visible\s*\{[^}]*outline:/);
    expect(css).toMatch(/\.bm-shelf-series\.is-collapsed\s*\{[^}]*opacity:/);
    expect(css).toMatch(/\.bm-shelf-series\.is-collapsed \.bm-market-group-arrow\s*\{[^}]*transform:\s*rotate\(0\)/);
    // 长系列名固定槽位内省略：不撑出轨道、不顶掉计数与箭头，完整名走 title 悬停
    expect(ruleOf('.bm-shelf-series')).toMatch(/height:\s*100%/);
    expect(ruleOf('.bm-shelf-series')).toMatch(/justify-content:\s*flex-start/);
    expect(ruleOf('.bm-shelf-series')).toMatch(/padding:\s*var\(--space-6\) 0 0/);
    const seriesName = ruleOf('.bm-shelf-series-name');
    expect(seriesName).toMatch(/flex:\s*0 1 auto/);
    expect(seriesName).toMatch(/min-height:\s*0/);
    expect(seriesName).toMatch(/max-height:\s*calc\(100% - 30px\)/);
    expect(seriesName).toMatch(/overflow:\s*hidden/);
    expect(seriesName).toMatch(/text-overflow:\s*ellipsis/);
    expect(ruleOf('.bm-shelf-series-count')).toMatch(/flex:\s*0 0 auto/);
    expect(css).toMatch(/\.bm-shelf-series \.bm-market-group-arrow\s*\{[^}]*flex:\s*0 0 auto/);
    // 卡片容器用与轨道同 gap/align-items 的 flex 行保持扁平单排（避开 Obsidian 1.11.4 对
    // display:contents 的部分支持告警），折叠仍只切容器 is-collapsed（零 innerHTML 重建）
    expect(ruleOf('.bm-shelf-series-items')).toMatch(/display:\s*flex/);
    expect(ruleOf('.bm-shelf-series-items')).toMatch(/flex-direction:\s*row/);
    expect(ruleOf('.bm-shelf-series-items')).toMatch(/align-items:\s*stretch/);
    expect(ruleOf('.bm-shelf-series-items')).toMatch(/gap:\s*var\(--space-8\)/);
    expect(ruleOf('.bm-shelf-series-items')).not.toMatch(/display:\s*contents/);
    expect(ruleOf('.bm-shelf-series-items.is-collapsed')).toMatch(/display:\s*none/);
  });
});

describe('横向货架：系列名点击折叠', () => {
  const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const visibleCards = (track) => Array.from(track.querySelectorAll('.market-card'))
    .filter((c) => !c.closest('.bm-shelf-series-items.is-collapsed'));
  const flushRaf = () => new Promise((r) => setTimeout(r, 30));

  test('系列标签为可点按钮：折叠就地隐藏本系列卡片且不重建 DOM/SVG，标签常驻，滑轨下一帧重算', async () => {
    const { mm, cleanup } = setup();
    try {
      mm._renderMarketBody(MATERIALS);
      const track = mm._shelfTrackEl;
      const firstNode = track.firstChild;
      const tag = () => track.querySelector('.bm-shelf-series[data-series="竹"]');
      const items = () => track.querySelector('.bm-shelf-series-items[data-series="竹"]');
      expect(tag().tagName).toBe('BUTTON');
      expect(tag().getAttribute('type')).toBe('button');
      expect(tag().getAttribute('aria-expanded')).toBe('true');
      expect(tag().querySelector('.bm-market-group-arrow')).not.toBeNull();
      expect(visibleCards(track)).toHaveLength(3);

      const sync = jest.spyOn(mm, '_syncShelfScrubber');
      click(tag());
      expect(mm._collapsed['竹']).toBe(true);
      expect(tag()).toBe(firstNode);                      // 轨道零重建，DOM 节点原封不动
      expect(tag().classList.contains('is-collapsed')).toBe(true);
      expect(tag().getAttribute('aria-expanded')).toBe('false');
      expect(tag().getAttribute('title')).toBe('展开竹系列');
      expect(items().classList.contains('is-collapsed')).toBe(true);
      expect(visibleCards(track).map((c) => c.getAttribute('data-id'))).toEqual(['c']);
      expect(sync).not.toHaveBeenCalled();                // 不在点击同步路径强制布局
      await flushRaf();
      expect(sync).toHaveBeenCalled();

      click(tag());
      expect(mm._collapsed['竹']).toBe(false);
      expect(tag().getAttribute('aria-expanded')).toBe('true');
      expect(items().classList.contains('is-collapsed')).toBe(false);
      expect(visibleCards(track)).toHaveLength(3);
      expect(track.firstChild).toBe(firstNode);
      sync.mockRestore();
    } finally { cleanup(); }
  });

  test('与竖抽屉共用折叠态、持久化并可在重载后恢复', async () => {
    const { mm, puts, cleanup } = setup();
    try {
      mm._renderMarketBody(MATERIALS);
      const track = mm._shelfTrackEl;
      const firstNode = track.firstChild;
      click(track.querySelector('.bm-shelf-series[data-series="竹"]'));
      await Promise.resolve();
      const drawerGroup = mm._bodyEl.querySelector('.bm-market-group[data-series="竹"]');
      expect(drawerGroup.classList.contains('is-collapsed')).toBe(true);
      expect(drawerGroup.querySelector('.bm-market-group-head').getAttribute('aria-expanded')).toBe('false');
      expect(puts.some(([k, v]) => k === 'marketSeriesCollapsed' && v['竹'] === true)).toBe(true);

      // 反向：抽屉折叠后，货架就地切容器类（同样不重建 DOM）
      click(mm._bodyEl.querySelector('.bm-market-group-head[data-series="枫"]'));
      await Promise.resolve();
      const shelfTag = track.querySelector('.bm-shelf-series[data-series="枫"]');
      expect(shelfTag.classList.contains('is-collapsed')).toBe(true);
      expect(shelfTag.getAttribute('aria-expanded')).toBe('false');
      expect(visibleCards(track)).toHaveLength(0);
      expect(track.firstChild).toBe(firstNode);

      window.storageManager.getSetting = async (k) => (k === 'marketSeriesCollapsed' ? { 枫: true } : null);
      mm._collapsed = {};
      await mm._restoreCollapsed();
      mm._renderMarketBody(MATERIALS);
      expect(mm._shelfTrackEl.querySelector('.bm-shelf-series[data-series="竹"]').getAttribute('aria-expanded')).toBe('true');
      expect(mm._shelfTrackEl.querySelector('.bm-shelf-series[data-series="枫"]').getAttribute('aria-expanded')).toBe('false');
      expect(visibleCards(mm._shelfTrackEl).map((c) => c.getAttribute('data-id'))).toEqual(['a', 'b']);
    } finally { cleanup(); }
  });

  test('搜索 / 形态筛选与折叠完全解耦：筛选态下折叠照常生效、抽屉与货架同步、清除筛选后保留', () => {
    const { mm, cleanup } = setup();
    try {
      mm._renderMarketBody(MATERIALS);
      click(mm._shelfTrackEl.querySelector('.bm-shelf-series[data-series="竹"]'));
      expect(mm._collapsed['竹']).toBe(true);

      mm._query = '梦珑';
      mm._renderMarketBody(mm._allMaterials);
      const tag = mm._shelfTrackEl.querySelector('.bm-shelf-series[data-series="竹"]');
      expect(tag.getAttribute('aria-expanded')).toBe('false');
      expect(tag.hasAttribute('aria-disabled')).toBe(false);
      expect(visibleCards(mm._shelfTrackEl)).toHaveLength(0);

      // 筛选态下点按仍可切换折叠，并镜像到竖抽屉
      click(tag);
      expect(mm._collapsed['竹']).toBe(false);
      expect(tag.getAttribute('aria-expanded')).toBe('true');
      expect(visibleCards(mm._shelfTrackEl).map((c) => c.getAttribute('data-id'))).toEqual(['a']);
      const drawerGroup = Array.from(mm._bodyEl.querySelectorAll('.bm-market-group'))
        .find((g) => g.getAttribute('data-series') === '竹');
      expect(drawerGroup.classList.contains('is-collapsed')).toBe(false);

      // 竖抽屉组头点击同样同步到货架（修复两视图分叉）
      click(drawerGroup.querySelector('.bm-market-group-head'));
      expect(mm._collapsed['竹']).toBe(true);
      expect(mm._shelfTrackEl.querySelector('.bm-shelf-series[data-series="竹"]').getAttribute('aria-expanded')).toBe('false');

      mm._query = '';
      mm._renderMarketBody(mm._allMaterials);
      expect(mm._shelfTrackEl.querySelector('.bm-shelf-series[data-series="竹"]').getAttribute('aria-expanded')).toBe('false');
      expect(visibleCards(mm._shelfTrackEl).map((c) => c.getAttribute('data-id'))).toEqual(['c']);
    } finally { cleanup(); }
  });

  test('系列按钮不进入轨道方向锁；折叠缩短轨道后夹紧 scrollLeft 并重算太极滑轨', async () => {
    const { mm, cleanup } = setup();
    try {
      mm._renderMarketBody(MATERIALS);
      const track = mm._shelfTrackEl;
      const bar = mm._shelfScrubEl;
      const thumb = mm._shelfScrubThumbEl;
      Object.defineProperty(track, 'clientWidth', { value: 400, configurable: true });
      Object.defineProperty(track, 'scrollWidth', {
        get: () => visibleCards(track).length * 300 + 100,
        configurable: true,
      });
      Object.defineProperty(bar, 'clientWidth', { value: 360, configurable: true });
      bar.getBoundingClientRect = () => ({ left: 0, width: 360 });
      mm._syncShelfScrubber();
      const maxBefore = 3 * 300 + 100 - 400;              // 600
      track.scrollLeft = maxBefore;
      mm._syncShelfScrubber();
      expect(thumb.style.transform).toBe('translateX(334px)');

      // 按住系列标签横向拖：不滚轨道（交给按钮点按，不被方向锁抢走）
      const pd = (type, x, y, target) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
      pd('pointerdown', 300, 100, track.querySelector('.bm-shelf-series[data-series="竹"]'));
      pd('pointermove', 200, 102, window);
      expect(track.scrollLeft).toBe(maxBefore);
      pd('pointerup', 200, 102, window);

      // 折叠后轨道缩短为 1 张卡（maxScroll = 0）：下一帧 scrollLeft 被夹紧，太极珠回零
      click(track.querySelector('.bm-shelf-series[data-series="竹"]'));
      await flushRaf();
      expect(track.scrollLeft).toBe(0);
      expect(thumb.style.transform).toBe('translateX(0px)');
      expect(bar.classList.contains('is-idle')).toBe(true);
    } finally { cleanup(); }
  });
});

describe('横向 / 竖向素材市场：一键展开与折叠全部系列', () => {
  const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  const visibleCards = (track) => Array.from(track.querySelectorAll('.market-card'))
    .filter((c) => !c.closest('.bm-shelf-series-items.is-collapsed'));

  test('两视图头部均有一键按钮，点货架按钮一次折全部、再点一次展全部，且不重建 DOM', async () => {
    const { mm, puts, cleanup } = setup();
    try {
      mm._renderMarketBody(MATERIALS);
      const shelfBtn = mm._shelf.querySelector('.bm-market-collapse-all');
      const drawerBtn = mm._drawer.querySelector('.bm-market-collapse-all');
      const firstNode = mm._shelfTrackEl.firstChild;
      expect(drawerBtn).not.toBeNull();
      expect(shelfBtn.getAttribute('aria-label')).toBe('折叠全部系列');
      expect(shelfBtn.getAttribute('aria-pressed')).toBe('false');
      expect(drawerBtn.getAttribute('aria-label')).toBe('折叠全部系列');

      click(shelfBtn);
      await Promise.resolve();
      expect(mm._collapsed['竹']).toBe(true);
      expect(mm._collapsed['枫']).toBe(true);
      expect(mm._shelfTrackEl.querySelectorAll('.bm-shelf-series-items.is-collapsed')).toHaveLength(2);
      expect(mm._bodyEl.querySelectorAll('.bm-market-group.is-collapsed')).toHaveLength(2);
      expect(visibleCards(mm._shelfTrackEl)).toHaveLength(0);
      expect(mm._shelfTrackEl.firstChild).toBe(firstNode);           // 零重建
      expect(shelfBtn.classList.contains('is-all-collapsed')).toBe(true);
      expect(shelfBtn.getAttribute('aria-label')).toBe('展开全部系列');
      expect(drawerBtn.getAttribute('aria-label')).toBe('展开全部系列');
      expect(puts.some(([k, v]) => k === 'marketSeriesCollapsed' && v['竹'] && v['枫'])).toBe(true);

      click(shelfBtn);
      await Promise.resolve();
      expect(mm._collapsed).toEqual({});
      expect(mm._shelfTrackEl.querySelectorAll('.bm-shelf-series-items.is-collapsed')).toHaveLength(0);
      expect(mm._bodyEl.querySelectorAll('.bm-market-group.is-collapsed')).toHaveLength(0);
      expect(visibleCards(mm._shelfTrackEl)).toHaveLength(3);
      expect(mm._shelfTrackEl.firstChild).toBe(firstNode);
      expect(shelfBtn.classList.contains('is-all-collapsed')).toBe(false);
      expect(shelfBtn.getAttribute('aria-label')).toBe('折叠全部系列');
    } finally { cleanup(); }
  });

  test('抽屉头部一键按钮同样生效，并同步货架状态', async () => {
    const { mm, cleanup } = setup();
    try {
      mm._renderMarketBody(MATERIALS);
      const drawerBtn = mm._drawer.querySelector('.bm-market-collapse-all');
      click(drawerBtn);
      await Promise.resolve();
      expect(mm._shelf.querySelector('.bm-market-collapse-all').getAttribute('aria-label')).toBe('展开全部系列');
      expect(mm._shelfTrackEl.querySelectorAll('.bm-shelf-series-items.is-collapsed')).toHaveLength(2);
      click(drawerBtn);
      await Promise.resolve();
      expect(mm._shelf.querySelector('.bm-market-collapse-all').getAttribute('aria-label')).toBe('折叠全部系列');
      expect(visibleCards(mm._shelfTrackEl)).toHaveLength(3);
    } finally { cleanup(); }
  });

  test('逐个手动折完所有系列后，一键按钮自动变为「展开全部系列」', () => {
    const { mm, cleanup } = setup();
    try {
      mm._renderMarketBody(MATERIALS);
      const btn = mm._shelf.querySelector('.bm-market-collapse-all');
      click(mm._shelfTrackEl.querySelector('.bm-shelf-series[data-series="竹"]'));
      expect(btn.getAttribute('aria-label')).toBe('折叠全部系列');
      click(mm._shelfTrackEl.querySelector('.bm-shelf-series[data-series="枫"]'));
      expect(btn.getAttribute('aria-label')).toBe('展开全部系列');
      expect(btn.classList.contains('is-all-collapsed')).toBe(true);
      click(btn);
      expect(btn.getAttribute('aria-label')).toBe('折叠全部系列');
      expect(visibleCards(mm._shelfTrackEl)).toHaveLength(3);
    } finally { cleanup(); }
  });

  test('搜索 / 形态筛选态下一键展开/折叠仍可用，清除筛选后折叠态保留', () => {
    const { mm, cleanup } = setup();
    try {
      mm._renderMarketBody(MATERIALS);
      const btn = mm._shelf.querySelector('.bm-market-collapse-all');
      mm._query = '梦珑';
      mm._renderMarketBody(mm._allMaterials);
      expect(btn.disabled).toBe(false);
      click(btn);                                       // 筛选态下全部折叠
      expect(Object.keys(mm._collapsed).length).toBeGreaterThan(0);
      expect(btn.getAttribute('aria-label')).toBe('展开全部系列');
      expect(visibleCards(mm._shelfTrackEl)).toHaveLength(0);
      click(btn);                                       // 筛选态下全部展开
      expect(mm._collapsed).toEqual({});
      expect(btn.getAttribute('aria-label')).toBe('折叠全部系列');
      mm._query = '';
      mm._renderMarketBody(mm._allMaterials);
      expect(btn.disabled).toBe(false);
      expect(visibleCards(mm._shelfTrackEl)).toHaveLength(3);
    } finally { cleanup(); }
  });

  test('CSS：一键按钮与头部图标族同源，折叠态箭头旋转 90°', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');
    expect(css).toMatch(/\.bm-market-collapse-all svg\s*\{[^}]*width:\s*16px/);
    expect(css).toMatch(/\.bm-market-collapse-all\.is-all-collapsed svg\s*\{[^}]*transform:\s*rotate\(90deg\)/);
    expect(css).toMatch(/\.bm-market-collapse-all:disabled\s*\{[^}]*opacity:\s*\.35/);
  });
});

// ── 货架滚轮：垂直滚轮转横向滚动 ──────────────────────────────────────────
// 此前货架 wheel 只 stopPropagation（防冒泡到画布）——鼠标垂直滚轮在货架上是死区
// （触控板横滑原生可用、鼠标滚轮无反应）。现 deltaY 转 track.scrollLeft；筛选条放行原生；
// 触控板横滑（deltaX 主导）不拦截保留惯性；滚轮永不平移画布（stopPropagation 保持）。
describe('下挂横向货架：悬停滚轮滚动', () => {
  function mockTrackBox(track) {
    Object.defineProperty(track, 'scrollWidth', { configurable: true, get: () => 1000 });
    Object.defineProperty(track, 'clientWidth', { configurable: true, get: () => 300 });
  }
  function wheelOn(el, init) {
    const ev = new window.WheelEvent('wheel', Object.assign({ bubbles: true, cancelable: true, deltaY: 0, deltaX: 0 }, init));
    el.dispatchEvent(ev);
    return ev;
  }

  test('垂直滚轮 → 转横向 scrollLeft（含行模式 deltaMode=1 换算），且不平移画布', () => {
    const { mm, cleanup } = setup();
    try {
      mm._ensureShelf();
      mockTrackBox(mm._shelfTrackEl);
      const canvasWheel = jest.fn();
      window.addEventListener('wheel', canvasWheel);
      try {
        const ev = wheelOn(mm._shelfTrackEl, { deltaY: 120 });
        expect(mm._shelfTrackEl.scrollLeft).toBe(120);
        expect(ev.defaultPrevented).toBe(true);
        // 行模式（Firefox）：deltaY=3 行 → 3×32=96
        wheelOn(mm._shelfTrackEl, { deltaY: 3, deltaMode: 1 });
        expect(mm._shelfTrackEl.scrollLeft).toBe(120 + 96);
        // 货架 stopPropagation 保持：滚轮不冒泡到 window（画布滚轮监听收不到）
        expect(canvasWheel).not.toHaveBeenCalled();
      } finally { window.removeEventListener('wheel', canvasWheel); }
    } finally { cleanup(); }
  });

  test('筛选条/输入框内滚轮放行原生（不转 scrollLeft）；触控板横滑（deltaX 主导）不拦截', () => {
    const { mm, cleanup } = setup();
    try {
      mm._ensureShelf();
      mockTrackBox(mm._shelfTrackEl);
      const filterbar = mm._shelf.querySelector('.bm-market-filterbar');
      expect(filterbar).not.toBeNull();
      const inFilter = wheelOn(filterbar, { deltaY: 120 });
      expect(mm._shelfTrackEl.scrollLeft).toBe(0);           // 筛选条内不转轨道
      expect(inFilter.defaultPrevented).toBe(false);          // 放行给筛选条自己
      // 触控板横滑：deltaX 主导 → 不拦截（保留原生惯性滚动）
      const track = wheelOn(mm._shelfTrackEl, { deltaX: 40, deltaY: 2 });
      expect(track.defaultPrevented).toBe(false);
      expect(mm._shelfTrackEl.scrollLeft).toBe(0);           // 交给原生横滚
    } finally { cleanup(); }
  });
});

test('CSS 契约：搜索框聚焦不套激活框（文件组与素材市场两处搜索框共用高特异性压制）', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');
  // 双类 + 双伪类覆盖 :focus / :focus-visible，压过 base.css 全局 --focus-ring 与暗色绿描边
  expect(css).toMatch(/\.bm-market-searchbar \.bm-market-search:focus-visible/);
  expect(css).toMatch(/\.bm-market-shelf \.bm-market-search:focus-visible/);
  expect(css).toMatch(/:host\(\.dark\) \.bm-market-searchbar \.bm-market-search:focus-visible/);
  const tail = css.slice(css.lastIndexOf('.bm-market-searchbar .bm-market-search:focus'));
  expect(tail).toMatch(/outline: none;\s*box-shadow: none;\s*border: 0;\s*border-color: transparent;/);
  expect(tail).not.toMatch(/!important/);   // importantAudit 0 条门禁
  // 暗色原绿描边已撤除（改成 transparent）
  expect(css).not.toMatch(/:host\(\.dark\) \.bm-market-search:focus \{ border-color: #a8c497/);
});

test('CSS 契约：横货架与文件画廊搜索条在头部下方独立展开，默认 hidden', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');
  expect(css).toMatch(/\.bm-market-searchbar\[hidden\] \{ display: none; \}/);
  expect(css).not.toMatch(/\.is-searching \.bm-market-searchbar/);
  expect(css).not.toMatch(/\.is-searching \.bm-market-search-toggle \{ display: none/);
  expect(css).toMatch(/\.bm-market-head \.bm-market-search-toggle\[aria-expanded="true"\],\s*\.tw-doc-gallery-head \.bm-market-search-toggle\[aria-expanded="true"\] \{ color: rgb\(var\(--primary-rgb\)\); \}/);
  expect(css).toMatch(/\.tw-doc-gallery-head \.bm-market-search-toggle \{[\s\S]{0,220}width: 24px; height: 24px;/);
});

test('CSS 契约：横版货架左侧与右侧工具栏同为 36px 毛玻璃胶囊，内部控件同 24px 方钮', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');
  expect(css).toMatch(/\.bm-market-shelf-left,\s*\.bm-market-shelf-right,[\s\S]{0,200}height: 36px/);
  expect(css).toMatch(/\.bm-market-shelf \.bm-market-head \.bm-market-filterbar \.bm-market-chip \{[\s\S]{0,260}height: 24px; min-height: 24px;[\s\S]{0,260}border-radius: var\(--radius-2xs\);/);
  expect(css).toMatch(/\.bm-market-shelf \.bm-market-head \.bm-market-search-toggle \{[\s\S]{0,220}width: 24px; height: 24px;/);
});

test('CSS 契约：横货架 ⌕ 开关走 200ms 协同过渡，不再 display:none 瞬跳', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');
  expect(css).toMatch(/\.bm-market-shelf \{[\s\S]{0,300}transition: height var\(--duration-fast\)/);
  expect(css).toMatch(/\.bm-market-shelf \.bm-market-searchbar \{[\s\S]{0,400}max-height: 32px;[\s\S]{0,400}transition: max-height var\(--duration-fast\)/);
  expect(css).toMatch(/\.bm-market-shelf \.bm-market-searchbar\[hidden\] \{[\s\S]{0,160}display: flex;[\s\S]{0,200}max-height: 0;/);
  expect(css).toMatch(/visibility 0s linear var\(--duration-fast\)/);
});

test('CSS 契约：横版货架搜索条流内占位，展开时整行增高而非压矮轨道', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');
  expect(css).toMatch(/\.bm-market-shelf\s*\{[\s\S]{0,300}height: 196px;/);   // 固定高度
  expect(css).toMatch(/\.bm-market-shelf\.is-search-bar-open \{ height: calc\(196px \+ 32px - var\(--space-8\)\); \}/);
  // 头行与搜索条间距收紧：负上边距抵消 head 下半 padding（22px → 6px）
  expect(css).toMatch(/\.bm-market-searchbar \{[\s\S]{0,400}margin: calc\(-1 \* var\(--space-8\)\) var\(--space-10\) 0;/);
});
