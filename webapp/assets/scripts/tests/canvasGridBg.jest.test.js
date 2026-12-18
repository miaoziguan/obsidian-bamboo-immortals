/**
 * @jest-environment jsdom
 */
/**
 * 画布底纹（点阵 / 网格）回归锁 —— 三档通用的可选背景。
 *
 * 设计要点（对照 Obsidian 官方 Canvas / tldraw / Excalidraw 的行业实践）：
 *  · 世界刻度：底纹画在 .tw-canvas / .tw-mm-canvas 的 ::before 上，随画布 transform 一起
 *    平移缩放 —— 缩放时点距 ×s，与卡片永远同一坐标系，零 JS 逐帧同步；
 *  · 三态循环 none → dots → grid，默认关；三档（便签/写作/导图）共用一个 class 开关；
 *  · 持久化走 storageManager 的 typewriter:bgMode（与 levelTint 同一条 KV 通道，不进卡片文档）；
 *  · 导出隔离：exportPng 只克隆单张卡片到全新 wrap（不带层根 class），底纹天然不进 PNG ——
 *    避开 OB 官方 Canvas「导出必带点阵」被吐槽的点。
 *
 * 历史教训：scroll-pager.css 曾有「网格方案已废弃」注释（3.18.0 性能改造期）。本次不是复活
 * 那套常驻网格，而是默认关 + 可选 + 伪元素零 DOM 成本的新实现，故本文件把「默认关 / 门控 /
 * 不占 DOM / 不进导出」四条钉死，防止被误当成旧方案删掉或改回常驻。
 */
const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils');

const SCROLL_CSS = fs.readFileSync(path.join(__dirname, '../../styles/scroll-pager.css'), 'utf8');
const EXPORT_JS = fs.readFileSync(path.join(__dirname, '../handlers/features/exportPng.js'), 'utf8');
const VIEWPORT_JS = fs.readFileSync(
  path.join(__dirname, '../services/CanvasViewport.js'), 'utf8'
);
const TWF_JS = fs.readFileSync(
  path.join(__dirname, '../handlers/features/typewriterFeature.js'), 'utf8'
);
const MM_JS = fs.readFileSync(
  path.join(__dirname, '../handlers/features/mindmapFeature.js'), 'utf8'
);
const ZOOM_JS = fs.readFileSync(
  path.join(__dirname, '../services/CanvasZoomUI.js'), 'utf8'
);

/** 剥注释后取出所有规则 */
function parseRules(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean))) {
    out.push({ sel: m[1].replace(/\s+/g, ' ').trim(), body: m[2] });
  }
  return out;
}
const RULES = parseRules(SCROLL_CSS);

describe('缩放条：画布底纹开关按钮', () => {
  global.CanvasViewport = { scaleOf: () => 1, clamp: (v) => v, getScale: () => 1 };
  const { CanvasZoomUI } = loadModule('services/CanvasZoomUI.js', ['CanvasZoomUI']);
  const mkAdapter = (extra) => Object.assign({
    getCanvas: () => null,
    getView: () => ({ x: 0, y: 0, scale: 1 }),
    setView: () => {}, zoomAtCenter: () => {}, reset: () => {}, fit: () => {},
  }, extra);

  afterEach(() => { document.body.innerHTML = ''; });

  test('传了 onBg + getBgMode 才生成按钮，点击触发 onBg', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onBg = jest.fn();
    CanvasZoomUI.mount(host, mkAdapter({ onBg, getBgMode: () => 'none' }));
    const btn = host.querySelector('[data-act="bg"]');
    expect(btn).toBeTruthy();
    btn.click();
    expect(onBg).toHaveBeenCalledTimes(1);
  });

  test('未传 onBg 的档位不生成按钮', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    CanvasZoomUI.mount(host, mkAdapter());
    expect(host.querySelector('[data-act="bg"]')).toBeNull();
  });

  test('sync 按 getBgMode 切 data-bg / .active / aria / title', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    let mode = 'none';
    const ui = CanvasZoomUI.mount(host, mkAdapter({ onBg: () => {}, getBgMode: () => mode }));
    const btn = host.querySelector('.tw-zoom-bg');
    expect(btn.dataset.bg).toBe('none');
    expect(btn.classList.contains('active')).toBe(false);
    expect(btn.getAttribute('aria-label')).toContain('无');

    mode = 'dots';
    ui.sync();
    expect(btn.dataset.bg).toBe('dots');
    expect(btn.classList.contains('active')).toBe(true);
    expect(btn.getAttribute('aria-label')).toContain('点阵');
    expect(btn.title).toContain('网格');   // 点阵的下一态是网格

    mode = 'grid';
    ui.sync();
    expect(btn.dataset.bg).toBe('grid');
    expect(btn.title).toContain('无');      // 网格的下一态回到无

    mode = 'bogus';                        // 非法值回落 none
    ui.sync();
    expect(btn.dataset.bg).toBe('none');
  });

  test('三态图标齐全，CSS 按 data-bg 切换显隐', () => {
    const btnMatch = ZOOM_JS.match(/data-act="bg"[\s\S]*?<\/button>/);
    expect(btnMatch).toBeTruthy();
    const html = btnMatch[0];
    expect(html).toContain('tw-zoom-icon-bg-none');
    expect(html).toContain('tw-zoom-icon-bg-dots');
    expect(html).toContain('tw-zoom-icon-bg-grid');
    expect(SCROLL_CSS).toMatch(/\.tw-zoom-bg\[data-bg="dots"\]/);
    expect(SCROLL_CSS).toMatch(/\.tw-zoom-bg\[data-bg="grid"\]/);
  });
});

describe('底纹三态循环与持久化（宿主状态机）', () => {
  test('默认关，且三态顺序是 none → dots → grid → none', () => {
    expect(TWF_JS).toMatch(/_bgMode\s*=\s*'none'/);
    const order = TWF_JS.match(/const ORDER = \[([^\]]+)\]/);
    expect(order).toBeTruthy();
    const states = order[1].split(',').map((s) => s.trim().replace(/'/g, ''));
    expect(states).toEqual(['none', 'dots', 'grid']);
  });

  test('持久化走 typewriter:bgMode（不进卡片文档）', () => {
    expect(TWF_JS).toContain("putSetting('typewriter:bgMode'");
    expect(TWF_JS).toContain("getSetting('typewriter:bgMode'");
    // 白名单回落：非法值一律 none，不被 normalize 之类的白名单重建坑到
    expect(TWF_JS).toMatch(/\['none', 'dots', 'grid'\]\.indexOf\(v\)/);
  });

  test('应用只切层根 class，一处覆盖便签画布与导图画布', () => {
    expect(TWF_JS).toMatch(/classList\.toggle\('tw-bg-dots'/);
    expect(TWF_JS).toMatch(/classList\.toggle\('tw-bg-grid'/);
    // 两条缩放条都同步高亮
    expect(TWF_JS).toMatch(/MindmapFeature\._zoomUI\.sync/);
  });

  test('三档都接了底纹按钮：便签/写作 adapter + 导图 adapter 委托宿主', () => {
    expect(TWF_JS).toMatch(/onBg:\s*\(\)\s*=>\s*ctrl\._toggleBgMode\(\)/);
    expect(TWF_JS).toMatch(/getBgMode:\s*\(\)\s*=>\s*ctrl\._bgMode/);
    expect(MM_JS).toMatch(/onBg:[\s\S]{0,80}_ctrl\._toggleBgMode/);
    expect(MM_JS).toMatch(/getBgMode:[\s\S]{0,80}_ctrl\._bgMode/);
  });
});

describe('底纹的 CSS 契约（世界刻度 / 门控 / 导出隔离）', () => {
  /** 命中底纹绘制的规则（层根带 tw-bg- 门控 + ::before + background-image） */
  const paintRules = () => RULES.filter(
    (r) => /\.tw-bg-(dots|grid)/.test(r.sel)
      && /::before/.test(r.sel)
      && /background-image/.test(r.body)
  );

  test('点阵与网格都由层根 tw-bg-* class 门控（默认关时不绘制）', () => {
    const paint = paintRules();
    expect(paint.length).toBeGreaterThan(0);
    paint.forEach((r) => {
      r.sel.split(',').forEach((s) => {
        expect(s).toMatch(/\.tw-bg-(dots|grid)/);
      });
    });
  });

  test('底纹挂层根 ::before 铺满视口（修长文章滚出露白：不再挂画布 + 固定 inset）', () => {
    const dots = paintRules().filter((r) => r.sel.includes('.tw-bg-dots'));
    const grid = paintRules().filter((r) => r.sel.includes('.tw-bg-grid'));
    expect(dots.length).toBeGreaterThan(0);
    expect(grid.length).toBeGreaterThan(0);
    dots.concat(grid).forEach((r) => {
      // 单层根选择器一处覆盖三档；绝不再回到 .tw-canvas::before（长文章 y 上万 px 会露白）
      expect(r.sel).toMatch(/\.scroll-typewriter-feature\.tw-bg-/);
      expect(r.sel).not.toMatch(/\.tw-canvas|\.tw-mm-canvas/);
    });
    // 铺满视口：inset:0，没有固定外扩值
    const host = RULES.find((r) => r.sel.includes('.tw-bg-dots') && /inset:/.test(r.body));
    expect(host.body).toMatch(/inset:\s*0\s*;/);
    // 不再有任何负向 inset 外扩声明（基于剥注释后的 RULES，注释里提旧值不算）
    RULES.forEach((r) => expect(r.body).not.toMatch(/inset:\s*-\d+px/));
  });

  test('点阵 radial / 网格 linear，格距 = 24px × view 缩放（世界刻度，CSS 变量驱动）', () => {
    const dots = paintRules().find((r) => r.sel.includes('.tw-bg-dots'));
    const grid = paintRules().find((r) => r.sel.includes('.tw-bg-grid'));
    expect(dots.body).toMatch(/radial-gradient\(circle/);
    expect(grid.body).toMatch(/linear-gradient\(to right/);
    expect(grid.body).toMatch(/linear-gradient\(to bottom/);
    [dots, grid].forEach((r) => {
      expect(r.body).toMatch(/background-size:\s*calc\(24px \* var\(--tw-bg-s/);
    });
    // 相位跟随 view 平移
    const host = RULES.find((r) => r.sel.includes('.tw-bg-dots') && /background-position/.test(r.body));
    expect(host.body).toMatch(/background-position:\s*var\(--tw-bg-x[^)]*\) var\(--tw-bg-y/);
  });

  test('两个 view 写入口都同步底纹 CSS 变量（CanvasViewport.apply + mindmap._applyView）', () => {
    // 便签/写作：CanvasViewport.apply 调 syncGridBg
    expect(VIEWPORT_JS).toMatch(/this\.syncGridBg\(ctx, off\.x, off\.y, s\)/);
    expect(VIEWPORT_JS).toMatch(/syncGridBg\(ctx, x, y, s\)/);
    expect(VIEWPORT_JS).toMatch(/--tw-bg-x/);
    expect(VIEWPORT_JS).toMatch(/--tw-bg-y/);
    expect(VIEWPORT_JS).toMatch(/--tw-bg-s/);
    // 导图：_applyView 里同步
    expect(MM_JS).toMatch(/CanvasViewport\.syncGridBg\(\{ ctrl: this\._ctrl \}, this\._view\.x, this\._view\.y, s\)/);
  });

  test('底纹层 pointer-events:none 且 z-index 低于卡片（纯视觉不拦命中）', () => {
    const host = RULES.find((r) => r.sel.includes('.tw-bg-dots')
      && /background-position/.test(r.body));
    expect(host).toBeTruthy();
    expect(host.body).toMatch(/pointer-events:\s*none/);
    expect(host.body).toMatch(/z-index:\s*0/);
  });

  test('底纹不占 DOM：门控规则挂在 ::before，DOM 模板里没有底纹节点', () => {
    // 若改成真 DOM 子元素，切档清卡 / 撤销恢复的遍历会碰到它，且导出可能带上。
    paintRules().forEach((r) => expect(r.sel).toMatch(/::before/));
    expect(SCROLL_CSS).not.toMatch(/\.tw-grid-bg\s*\{/);
  });

  test('导出隔离：exportPng 只克隆卡片到全新 wrap，不带层根 class → 底纹不进 PNG', () => {
    // cloneForExport 构造的 wrap 只有 tw-canvas / tw-mode-notes，没有 scroll-typewriter-feature，
    // 故 .scroll-typewriter-feature.tw-bg-* 的选择器在导出树里一条都不命中。
    expect(EXPORT_JS).toMatch(/wrap\.className\s*=\s*'tw-canvas tw-mode-notes'/);
    expect(EXPORT_JS).not.toMatch(/scroll-typewriter-feature/);
    expect(EXPORT_JS).not.toMatch(/tw-bg-dots|tw-bg-grid/);
  });
});
