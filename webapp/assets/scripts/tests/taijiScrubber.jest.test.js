/**
 * @jest-environment jsdom
 */
// 【太极滑轨·垂直版】回归锁：竖向素材抽屉与文件画廊复用横向货架的「细轨 + 弧面玉珠」语言。
// 组件 utils/taijiScrubber.js 的几何/同步/换代/销毁契约。
const { loadModule } = require('./__helpers__/testUtils');
const { TaijiScrubber } = loadModule('utils/taijiScrubber.js', ['TaijiScrubber']);

function mockBox(el, { clientHeight = 0, scrollHeight = 0 } = {}) {
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight });
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollHeight });
}

function fixture({ viewH = 200, contentH = 1000 } = {}) {
  document.body.innerHTML = '';
  const host = document.createElement('div');
  const scroller = document.createElement('div');
  scroller.className = 'bm-market-body';
  host.appendChild(scroller);
  document.body.appendChild(host);
  mockBox(scroller, { clientHeight: viewH, scrollHeight: contentH });
  const bar = TaijiScrubber.attachVertical({ host, scroller, label: '测试滑轨' });
  mockBox(bar.el, { clientHeight: viewH, scrollHeight: viewH });
  return { host, scroller, bar };
}

afterEach(() => { document.body.innerHTML = ''; });

describe('TaijiScrubber 垂直太极滑轨', () => {
  test('attach：宿主挂 has-taiji-scrubber 类；滑轨 role=slider + 玉珠含太极 SVG（与横向货架同源）；初态按几何同步', () => {
    const { host, bar } = fixture();
    expect(host.classList.contains('has-taiji-scrubber')).toBe(true);
    expect(bar.el.getAttribute('role')).toBe('slider');
    expect(bar.el.querySelector('.bm-taiji-scrubber-thumb svg')).not.toBeNull();   // 太极玉珠（同横向图案）
    expect(bar.el.getAttribute('aria-label')).toBe('测试滑轨');
    expect(bar.el.classList.contains('is-idle')).toBe(false);   // 有可滚动余量
  });

  test('sync 位移与 aria：scrollTop 比例 → translateY(ratio × travel)，行程 = 轨高 - 珠径(26)', () => {
    const { scroller, bar } = fixture({ viewH: 200, contentH: 1000 });
    scroller.scrollTop = 400;   // maxScroll=800 → ratio 0.5 → travel=174 → 87px
    bar.sync();
    const thumb = bar.el.querySelector('.bm-taiji-scrubber-thumb');
    expect(thumb.style.transform).toBe('translateY(87px)');
    expect(bar.el.getAttribute('aria-valuenow')).toBe('50');
    scroller.scrollTop = 800;
    bar.sync();
    expect(thumb.style.transform).toBe('translateY(174px)');
    expect(bar.el.getAttribute('aria-valuenow')).toBe('100');
  });

  test('内容不足一屏 → is-idle；maxScroll=0 时不清掉真实 scrollTop（布局未就绪不抹滚动位置）', () => {
    const { scroller, bar } = fixture({ viewH: 300, contentH: 100 });   // 无余量
    expect(bar.el.classList.contains('is-idle')).toBe(true);
    scroller.scrollTop = 50;   // 模拟测量未就绪时已有位置
    bar.sync();
    expect(scroller.scrollTop).toBe(50);   // 不被夹成 0
  });

  test('setScroller 换代：新滚动容器接管（画廊每次重渲换 body 节点），旧容器 scroll 不再驱动同步', () => {
    const { host, scroller, bar } = fixture({ viewH: 200, contentH: 1000 });
    const next = document.createElement('div');
    host.appendChild(next);
    mockBox(next, { clientHeight: 200, scrollHeight: 1000 });
    bar.setScroller(next);
    next.scrollTop = 400;
    bar.sync();
    expect(bar.el.querySelector('.bm-taiji-scrubber-thumb').style.transform).toBe('translateY(87px)');
    // 旧容器滚动不再影响读数（监听已摘）
    scroller.scrollTop = 800;
    scroller.dispatchEvent(new Event('scroll'));
    expect(bar.el.getAttribute('aria-valuenow')).toBe('50');
  });

  test('destroy：DOM 移除 + 宿主类撤除 + 监听清理（再滚不抛、幂等）', () => {
    const { host, scroller, bar } = fixture();
    bar.destroy();
    expect(bar.el.parentNode).toBeNull();
    expect(host.classList.contains('has-taiji-scrubber')).toBe(false);
    expect(() => {
      scroller.dispatchEvent(new Event('scroll'));
      bar.destroy();
      bar.sync();
    }).not.toThrow();
  });

  test('滑轨对齐滚动区（body）而非贯穿整容器：不盖抽屉/画廊头部工具条', () => {
    document.body.innerHTML = '';
    const host = document.createElement('div');
    const head = document.createElement('div');   // 头部占 48px
    const scroller = document.createElement('div');
    host.appendChild(head); host.appendChild(scroller);
    document.body.appendChild(host);
    Object.defineProperty(scroller, 'offsetTop', { configurable: true, get: () => 48 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 200 });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => 1000 });
    const bar = TaijiScrubber.attachVertical({ host, scroller, label: '对齐测试' });
    expect(bar.el.style.top).toBe('56px');      // offsetTop 48 + 8
    expect(bar.el.style.height).toBe('184px');  // clientHeight 200 - 16
    expect(bar.el.style.bottom).not.toBe('12px');   // 不再用 CSS 的 bottom 贯穿值
  });

  test('CSS 契约：垂直滑轨样式存在（细轨/玉珠/dark 变体/悬停显隐），抽屉与画廊隐藏原生滚动条', () => {
    const fs = require('fs');
    const path = require('path');
    const css = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');
    expect(css).toMatch(/\.bm-taiji-scrubber\s*\{/);
    expect(css).toMatch(/\.has-taiji-scrubber:hover \.bm-taiji-scrubber:not\(\.is-idle\)/);
    expect(css).toMatch(/\.bm-taiji-scrubber-thumb\s*\{/);
    // 太极契约：玉珠渐变同源（38% 22% 偏心柔光）+ 悬停/拖动沿轨法向微抬（left -13/-11）
    expect(css).toMatch(/radial-gradient\(120% 120% at 38% 22%/);
    expect(css).toMatch(/\.bm-taiji-scrubber:hover \.bm-taiji-scrubber-thumb,[\s\S]{0,80}left: -13px/);
    expect(css).toMatch(/\.bm-taiji-scrubber\.is-dragging \.bm-taiji-scrubber-thumb \{ left: -11px; \}/);
    // 防遮挡契约：滑轨内移（right: var(--space-16)）+ 滚动容器右侧安全带 padding-right
    expect(css).toMatch(/\.bm-taiji-scrubber \{\s*\n[^}]*right: var\(--space-16\)/);
    expect(css).toMatch(/\.bm-market-drawer \.bm-market-body,\s*\n\.tw-doc-gallery \.tw-doc-gallery-body \{[^}]*scrollbar-width: none[^}]*padding-right: calc\(var\(--space-24\) \+ var\(--space-8\)\)/);
    // 太极 SVG 的 fill 规则必须覆盖竖向 thumb（此前只绑 .tw-taiji-orb/.bm-market-shelf-scrub-thumb → 竖向太极不显示）
    const pagerCss = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'scroll-pager.css'), 'utf8');
    expect(pagerCss).toMatch(/\.bm-taiji-scrubber-thumb \.tw-taiji-field/);
    expect(pagerCss).toMatch(/\.bm-taiji-scrubber-thumb \.tw-taiji-yin/);
    expect(pagerCss).toMatch(/:host\(:not\(\.dark\)\) \.bm-taiji-scrubber-thumb \.tw-taiji-yin/);
    expect(pagerCss).toMatch(/body:not\(\.dark\) \.bm-taiji-scrubber-thumb \.tw-taiji-field/);
  });
});
