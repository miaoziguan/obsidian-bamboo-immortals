/**
 * @jest-environment jsdom
 */
// 素材市场搜索 + 筛选 ARIA 回归锁（2026-12-18）。
// ① 筛选是「收窄结果集」而非「切换视图」：必须 role=group + button aria-pressed，
//    不能是 tablist/tab/aria-selected（后者要求 tabpanel，且读屏播报成标签页）。
// ② 搜索复用 cardSearch 的 fuzzyScore，与形态筛选 AND 组合；搜索框常驻 head/body 之间，
//    body 每次筛选会整块重绘，搜索框放 body 内必丢焦点。
const { loadModule } = require('./__helpers__/testUtils');

let MaterialMarket;

function setup() {
  const wrap = document.createElement('div');
  wrap.className = 'scroll-typewriter-feature';
  document.body.appendChild(wrap);
  const cs = loadModule('utils/cardSearch.js', ['fuzzyScore']);
  loadModule('handlers/features/twConfig.js', []);
  const domref = loadModule('utils/domRef.js', ['getStyleMount', 'byId']);
  const semver = loadModule('utils/semver.js', ['meetsMinVersion']);
  const wd = loadModule('handlers/features/writingDoc.js', ['WritingDoc']);
  const mod = loadModule('handlers/features/materialMarket.js', ['MaterialMarket'], {
    fuzzyScore: cs.fuzzyScore,
    LucideUtils: { createIcon: () => '' },
    getStyleMount: domref.getStyleMount, byId: domref.byId,
    meetsMinVersion: semver.meetsMinVersion, WritingDoc: wd.WritingDoc,
  });
  MaterialMarket = mod.MaterialMarket;
  const mm = Object.create(MaterialMarket);
  Object.assign(mm, {
    _ctrl: {}, _wrap: wrap, _drawer: null, _filterEl: null, _bodyEl: null,
    _query: '', _typeFilter: '', _allMaterials: [], _searchTimer: 0,
    _collapsed: {}, _installed: {}, _installedVersions: {},
    // 本套件断言右侧竖抽屉的 DOM；默认视图已是下挂横向货架，这里固定为抽屉
    _marketView: 'drawer', _shelf: null, _shelfBodyEl: null, _shelfFilterEl: null,
  });
  mm._ensureDrawer();
  return {
    mm, wrap,
    cleanup() { if (mm._drawer) mm._drawer.remove(); wrap.remove(); },
  };
}

const MATERIALS = [
  { id: 'a', name: '梦珑竹叶', type: 'paper', author: 'miaozi', series: '竹' },
  { id: 'b', name: '竹叶便签', type: 'sticker', author: 'other', series: '竹' },
  { id: 'c', name: '枫林晚照', type: 'paper', author: 'miaozi', series: '枫' },
];

describe('素材市场筛选：ARIA 语义', () => {
  test('chips 用 role=group + aria-pressed，不含 tablist/tab/aria-selected', () => {
    const { mm, cleanup } = setup();
    try {
      const html = mm._typeChipsHtml(MATERIALS);
      expect(html).toContain('role="group"');
      expect(html).toContain('aria-label="按形态筛选素材"');
      expect(html).toMatch(/aria-pressed="(true|false)"/);
      expect(html).not.toContain('role="tablist"');
      expect(html).not.toContain('role="tab"');
      expect(html).not.toContain('aria-selected');
    } finally { cleanup(); }
  });
});

describe('素材市场搜索：过滤逻辑', () => {
  test('无查询返回全量；形态筛选生效；两者 AND 组合', () => {
    const { mm, cleanup } = setup();
    try {
      expect(mm._filterMaterials(MATERIALS, '', '').map((m) => m.id)).toEqual(['a', 'b', 'c']);
      expect(mm._filterMaterials(MATERIALS, '', 'paper').map((m) => m.id)).toEqual(['a', 'c']);
      expect(mm._filterMaterials(MATERIALS, 'miaozi', 'paper').map((m) => m.id)).toEqual(['a', 'c']);
      expect(mm._filterMaterials(MATERIALS, '竹', 'paper').map((m) => m.id)).toEqual(['a']);
    } finally { cleanup(); }
  });

  test('搜索覆盖 name/author/series/id，大小写不敏感、trim 空白、无匹配返回空', () => {
    const { mm, cleanup } = setup();
    try {
      expect(mm._filterMaterials(MATERIALS, '竹', '').map((m) => m.id).sort()).toEqual(['a', 'b']);
      expect(mm._filterMaterials(MATERIALS, 'miaozi', '').map((m) => m.id).sort()).toEqual(['a', 'c']);
      expect(mm._filterMaterials(MATERIALS, 'MIAOZI', '').map((m) => m.id).sort()).toEqual(['a', 'c']);
      expect(mm._filterMaterials(MATERIALS, '  竹  ', '').map((m) => m.id).sort()).toEqual(['a', 'b']);
      expect(mm._filterMaterials(MATERIALS, 'id:a', '')).toEqual([]);
      expect(mm._filterMaterials(MATERIALS, '不存在', '')).toEqual([]);
    } finally { cleanup(); }
  });

  test('有查询时按 fuzzyScore 降序（词首/连续命中优先），同分保持原序', () => {
    const { mm, cleanup } = setup();
    try {
      // MATERIALS 的 series 都是 '竹'：字段取最高分后同分，按 manifest 原序保持 a,b
      expect(mm._filterMaterials(MATERIALS, '竹', '').map((m) => m.id)).toEqual(['a', 'b']);
      // 去掉 series 干扰：name 词首命中（'竹叶便签'）应排在中间命中（'梦珑竹叶'）之前
      const rank = [
        { id: 'mid', name: '梦珑竹叶', series: '' },
        { id: 'head', name: '竹叶便签', series: '' },
      ];
      expect(mm._filterMaterials(rank, '竹', '').map((m) => m.id)).toEqual(['head', 'mid']);
    } finally { cleanup(); }
  });
});

describe('素材市场搜索：DOM 与交互', () => {
  test('搜索框独立于 body（重绘不丢焦点），带清空钮与 aria-live 结果数', () => {
    const { mm, cleanup } = setup();
    try {
      const d = mm._drawer;
      const input = d.querySelector('.bm-market-search');
      expect(input).not.toBeNull();
      expect(input.getAttribute('type')).toBe('search');
      expect(input.getAttribute('aria-label')).toBe('搜索素材');
      expect(d.querySelector('.bm-market-search-clear')).not.toBeNull();
      expect(d.querySelector('.bm-market-result-count').getAttribute('aria-live')).toBe('polite');
      expect(mm._bodyEl.contains(input)).toBe(false);   // 关键：不在会被重绘的 body 内
    } finally { cleanup(); }
  });

  test('输入防抖后过滤 + 结果数更新；Escape 清空并恢复全量', () => {
    jest.useFakeTimers();
    const { mm, cleanup } = setup();
    try {
      const d = mm._drawer;
      const input = d.querySelector('.bm-market-search');
      const clear = d.querySelector('.bm-market-search-clear');
      mm._renderMarketBody(MATERIALS);   // 初始全量
      expect(d.querySelector('.bm-market-result-count').textContent).toBe('共 3 个');

      input.value = 'miaozi';
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
      expect(clear.hidden).toBe(false);
      expect(mm._query).toBe('');                       // 防抖未到，尚未生效
      jest.advanceTimersByTime(130);
      expect(mm._query).toBe('miaozi');
      expect(mm._bodyEl.querySelectorAll('.market-card')).toHaveLength(2);
      expect(d.querySelector('.bm-market-result-count').textContent).toBe('找到 2 个');

      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      expect(mm._query).toBe('');
      expect(input.value).toBe('');
      expect(clear.hidden).toBe(true);
      expect(mm._bodyEl.querySelectorAll('.market-card')).toHaveLength(3);
    } finally { jest.useRealTimers(); cleanup(); }
  });

  test('形态筛选条独立于 body（不随清单滚动），点击 chip 仍正确切换筛选', () => {
    const { mm, cleanup } = setup();
    try {
      const d = mm._drawer;
      mm._renderMarketBody(MATERIALS);
      const chips = d.querySelector('.bm-market-filters');
      expect(chips).not.toBeNull();
      expect(mm._filterEl.contains(chips)).toBe(true);
      expect(mm._bodyEl.contains(chips)).toBe(false);   // 关键：不在滚动区内
      expect(chips.compareDocumentPosition(mm._bodyEl) & window.Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      const paper = d.querySelector('.bm-market-chip[data-type="paper"]');
      expect(paper.getAttribute('aria-pressed')).toBe('false');
      paper.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      expect(mm._typeFilter).toBe('paper');
      expect(d.querySelector('.bm-market-chip[data-type="paper"]').getAttribute('aria-pressed')).toBe('true');
      expect(mm._bodyEl.querySelectorAll('.market-card')).toHaveLength(2);

      // 零结果时 chips 仍固定在 body 外
      mm._query = '不存在';
      mm._renderMarketBody(MATERIALS);
      expect(mm._bodyEl.querySelector('.bm-market-filters')).toBeNull();
      expect(mm._filterEl.querySelector('.bm-market-filters')).not.toBeNull();
    } finally { cleanup(); }
  });

  test('零结果时显示空状态与「清除筛选」按钮，点击恢复全量', () => {
    const { mm, cleanup } = setup();
    try {
      mm._query = '不存在';
      mm._renderMarketBody(MATERIALS);
      expect(mm._bodyEl.querySelector('.market-empty')).not.toBeNull();
      const btn = mm._bodyEl.querySelector('.bm-market-clear-all');
      expect(btn).not.toBeNull();
      btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      expect(mm._query).toBe('');
      expect(mm._bodyEl.querySelectorAll('.market-card')).toHaveLength(3);
    } finally { cleanup(); }
  });

  test('素材市场入口 .active/aria-pressed 随抽屉开合同步（不再常绿常亮）', () => {
    const { mm, wrap, cleanup } = setup();
    try {
      const btn = document.createElement('button');
      btn.className = 'tw-zoom-btn tw-zoom-market';
      btn.setAttribute('aria-pressed', 'false');
      wrap.appendChild(btn);
      mm._loadMarket = jest.fn();
      mm._renderMarketBody = jest.fn();

      mm.toggle();
      expect(mm._drawer.classList.contains('is-open')).toBe(true);
      expect(btn.classList.contains('active')).toBe(true);
      expect(btn.getAttribute('aria-pressed')).toBe('true');

      // 点右上角 × 关抽屉也必须熄灭，避免按钮与抽屉状态脱节
      mm._drawer.querySelector('.bm-market-close').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
      expect(mm._drawer.classList.contains('is-open')).toBe(false);
      expect(btn.classList.contains('active')).toBe(false);
      expect(btn.getAttribute('aria-pressed')).toBe('false');

      // 再点入口开、再点入口关，双向往返
      mm.toggle();
      expect(btn.getAttribute('aria-pressed')).toBe('true');
      mm.toggle();
      expect(btn.getAttribute('aria-pressed')).toBe('false');
    } finally { cleanup(); }
  });
});
