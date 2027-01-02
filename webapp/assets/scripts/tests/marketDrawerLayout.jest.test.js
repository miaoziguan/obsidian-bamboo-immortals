/**
 * 素材市场抽屉「固定 360px 内排版」回归锁（2026-12-18 用户选方案 A：不做可拖拽调宽，先把固定宽度用好）。
 *
 * 原实现三处挤压：
 *   ① 筛选 chips = nowrap + overflow:hidden，manifest 里 5 种形态时末尾 chip 被直接裁掉；
 *   ② 缩略图固定 96px，「可更新」双按钮时正文只剩 ~148px；
 *   ③ 卡头名字无 min-width/ellipsis，长名把「可更新」徽章挤出可视区。
 * jsdom 不实现 flex 换行/收缩布局，测不了实际折行，这里解析 CSS 文本做结构断言。
 */
const fs = require('fs');
const path = require('path');

const CSS = fs.readFileSync(
  path.join(__dirname, '../../styles/notes.css'), 'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '');

function ruleOf(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (CSS.match(new RegExp(escaped + '\\s*\\{([^}]*)\\}')) || [])[1] || '';
}

describe('素材市场抽屉：固定宽度内的排版', () => {
  test('抽屉铺满画布全高，且缩放条仍浮在其上（文件组列表共用同一骨架）', () => {
    const drawer = ruleOf('.bm-market-drawer');
    expect(drawer).toMatch(/position:\s*absolute/);
    expect(drawer).toMatch(/top:\s*0\b/);
    expect(drawer).toMatch(/bottom:\s*0\b/);
    const dz = Number((drawer.match(/z-index:\s*(\d+)/) || [])[1]);
    const bz = Number((ruleOf('.tw-zoom-bar').match(/z-index:\s*(\d+)/) || [])[1]);
    expect(dz).toBeGreaterThan(30);   // 盖住画布卡片(20)与机身(30)
    expect(dz).toBeLessThan(bz);      // 缩放条入口浮在抽屉之上，两抽屉可直接互切
  });

  test('抽屉背景不透明：防止便签正文透上来叠成幽灵字', () => {
    const drawer = ruleOf('.bm-market-drawer');
    expect(drawer).toMatch(/background:\s*var\(--bamboo-popup-bg/);
    expect(drawer).not.toMatch(/background:\s*var\(--card-bg/);
  });

  test('筛选条固定不滚动：与搜索条同为抽屉的 flex 非伸缩子项', () => {
    const bar = ruleOf('.bm-market-filterbar');
    expect(bar).toMatch(/flex:\s*0 0 auto/);
    expect(ruleOf('.bm-market-searchbar')).toMatch(/flex:\s*0 0 auto/);
    expect(ruleOf('.bm-market-body')).toMatch(/overflow-y:\s*auto/);
    expect(ruleOf('.bm-market-filters')).toMatch(/margin:\s*0;/);
  });

  test('筛选 chips 可换行，末尾项不再被 overflow 裁掉', () => {
    const filters = ruleOf('.bm-market-filters');
    expect(filters).toMatch(/display:\s*flex/);
    expect(filters).toMatch(/flex-wrap:\s*wrap/);
    expect(filters).not.toMatch(/flex-wrap:\s*nowrap/);
    expect(filters).not.toMatch(/overflow:\s*hidden/);
    // 折行后不能再有「一体边框 + 竖线分隔」的旧 segmented 竖线结构
    expect(CSS).not.toMatch(/\.bm-market-chip\s*\+\s*\.bm-market-chip/);
    // 分段式胶囊：浅底轨道包一层，分段本身无描边、小圆角
    const track = ruleOf('.bm-market-filters');
    expect(track).toMatch(/background:\s*var\(--btn-secondary-bg\)/);
    expect(track).toMatch(/border:\s*1px solid var\(--border-light\)/);
    expect(track).toMatch(/border-radius:\s*var\(--radius-sm\)/);
    expect(track).toMatch(/gap:\s*var\(--space-2\)/);
    const chip = ruleOf('.bm-market-chip');
    expect(chip).toMatch(/border:\s*0/);
    expect(chip).toMatch(/border-radius:\s*var\(--radius-2xs\)/);
    expect(chip).toMatch(/min-height:\s*26px/);
  });

  test('筛选 chips 走项目 token：无硬编码旧绿/灰底/裸 12px', () => {
    const chip = ruleOf('.bm-market-chip');
    const hover = ruleOf('.bm-market-chip:hover');
    const active = ruleOf('.bm-market-chip.is-active');
    // 未选中：透明底 + --text-secondary；hover 用 --btn-secondary-hover
    expect(chip).toMatch(/background:\s*transparent/);
    expect(chip).toMatch(/color:\s*var\(--text-secondary\)/);
    expect(chip).toMatch(/font:\s*500 var\(--bm-type-fixed-12\)/);
    expect(hover).toMatch(/background:\s*var\(--btn-secondary-hover\)/);
    // 激活：方向 B 实心主色 + 白字 + 微光 + 600 字重（项目里「当前选择」的最强表达）
    expect(active).toMatch(/background:\s*var\(--bamboo-primary\)/);
    expect(active).toMatch(/color:\s*var\(--text-on-accent\)/);
    expect(active).toMatch(/box-shadow:\s*var\(--bamboo-glow-xs\)/);
    expect(active).toMatch(/font-weight:\s*600/);
    // 全段不得再出现旧绿/灰底/裸 12px
    const block = CSS.match(/\.bm-market-filters \{[\s\S]*?\.bm-market-chip\.is-active \.bm-market-chip-count \{[^}]*\}/)[0];
    expect(block).not.toMatch(/125,\s*155,\s*106|#5f7d4f|#a8c497/);
    expect(block).not.toMatch(/rgba\(var\(--black-rgb\)/);
    expect(block).not.toMatch(/font:[^;]*\b12px\b/);
  });

  test('缩略图按容器弹性伸缩，不再固定 96px', () => {
    const thumb = ruleOf('.bm-market-thumb');
    expect(thumb).toMatch(/clamp\(\s*64px/);
    expect(thumb).toMatch(/aspect-ratio:\s*1/);
    expect(thumb).not.toMatch(/width:\s*96px/);
    expect(thumb).not.toMatch(/height:\s*96px/);
    // 内部 svg/img 仍按 100% 填充，跟随缩略图一起缩放
    expect(ruleOf('.bm-market-thumb svg')).toMatch(/width:\s*100%/);
    expect(ruleOf('.bm-market-thumb-img')).toMatch(/height:\s*100%/);
  });

  test('卡头名字可省略，徽章完整可见', () => {
    const name = ruleOf('.bm-market-body .market-card-name');
    expect(name).toMatch(/min-width:\s*0/);
    expect(name).toMatch(/text-overflow:\s*ellipsis/);
    expect(name).toMatch(/white-space:\s*nowrap/);
    expect(CSS).toMatch(
      /\.bm-market-body \.market-card-head \.bm-material-type,\s*\.bm-market-body \.market-card-head \.market-update-badge\s*\{[^}]*flex:\s*0 0 auto[^}]*white-space:\s*nowrap/
    );
  });

  test('暗色模式 chips 不再有硬编码覆盖，靠 token 重映射适配', () => {
    expect(ruleOf(':host(.dark) .bm-market-chip')).toBe('');
    expect(ruleOf(':host(.dark) .bm-market-chip.is-active')).toBe('');
    expect(CSS).not.toMatch(/:host\(\.dark\) \.bm-market-chip \+ \.bm-market-chip/);
  });
});

describe('竖抽屉搜索框：与横版货架同一胶囊语言', () => {
  test('胶囊容器 + 输入压过触控地板 + 清除钮改方钮', () => {
    const bar = ruleOf('.bm-market-searchbar');
    expect(bar).toMatch(/border-radius:\s*var\(--radius-pill\)/);
    expect(bar).toMatch(/background:\s*var\(--card-bg\)/);
    expect(bar).toMatch(/backdrop-filter:\s*blur\(6px\)/);
    const input = ruleOf('.bm-market-search');
    expect(input).toMatch(/min-height:\s*0/);
    expect(input).toMatch(/min-width:\s*0/);
    expect(input).not.toMatch(/rgba\(var\(--black-rgb\),\.02\)/);
    const clear = ruleOf('.bm-market-search-clear');
    expect(clear).toMatch(/border-radius:\s*var\(--radius-2xs\)/);
    expect(clear).toMatch(/min-height:\s*0/);
  });
});

describe('右侧抽屉头部：与横版货架/文件画廊同一胶囊头部', () => {
  test('抽屉头部并入胶囊规则，按钮压过旧的 44/48px 圆钮', () => {
    // 头部容器与标题并入胶囊头部规则
    expect(CSS).toMatch(/\.tw-doc-gallery \.tw-doc-gallery-head,\s*\.bm-market-shelf \.bm-market-head,\s*\.bm-market-drawer \.bm-market-head\s*\{[^}]*min-height:\s*62px/);
    expect(CSS).toMatch(/\.bm-market-shelf \.bm-market-head \.bm-market-title,\s*\.bm-market-drawer \.bm-market-head \.bm-market-title/);
    // 抽屉工具组也是胶囊
    expect(CSS).toMatch(/\.tw-doc-gallery-tools,\s*\.bm-market-shelf-left,\s*\.bm-market-shelf-right,\s*\.bm-market-drawer-tools\s*\{[^}]*height:\s*36px/);
    // 抽屉按钮统一 24px 方钮、不透明
    expect(CSS).toMatch(/\.bm-market-drawer \.bm-market-head button\s*\{[^}]*min-width:\s*24px[^}]*height:\s*24px/);
    expect(CSS).toMatch(/\.bm-market-drawer \.bm-market-head \.bm-market-close,\s*\.bm-market-drawer \.bm-market-head \.bm-market-refresh,\s*\.bm-market-drawer \.bm-market-head \.bm-market-view-btn,\s*\.bm-market-drawer \.bm-market-head \.tw-doc-view-btn\s*\{[^}]*width:\s*24px; height:\s*24px[^}]*opacity:\s*1/);
  });
});
