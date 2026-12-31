/**
 * 画布缩放条「呼吸感 + 语义分组」回归锁。
 *
 * 背景：便签 / 写作 / 导图三档各自开启磁吸网格、对齐物体、底纹、光效等开关后，
 * 原先扁平按钮串的激活圆底相互贴死（用户截图实证），失去视觉呼吸。
 * 主流密集工具栏（Excalidraw / tldraw / FigJam）的做法是同组 2px、组间细线 + 留白、
 * 按钮填色内缩 2px，且分隔线随整组显隐（不留孤立竖线）。
 * 本文件锁住「分组 DOM 顺序不变、事件仍生效、CSS 呼吸与状态阶差」三层契约。
 */
const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils.js');

const { CanvasZoomUI } = loadModule('services/CanvasZoomUI.js', ['CanvasZoomUI'], {
  CanvasViewport: { scaleOf: () => 1 },
});
const NOTES_CSS = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');

function rules(css) {
  // 注释里含 `[hidden]{display:none}` 这类带花括号的说明，必须先剥注释再切规则
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean))) {
    out.push({ selector: m[1].trim(), body: m[2] });
  }
  return out;
}
const cssRules = rules(NOTES_CSS);
const ruleOf = (sel) => cssRules.find((r) => r.selector === sel);

/** 三档全量 adapter：覆盖 CanvasZoomUI 所有可选按钮，验证一个按钮都不丢、不重排 */
function fullAdapter() {
  return {
    getView: () => ({ x: 0, y: 0, scale: 0.8 }),
    zoomAtCenter: jest.fn(),
    reset: jest.fn(),
    fit: jest.fn(),
    onGoalPlan: jest.fn(),
    onImport: jest.fn(),
    onSharePng: jest.fn(),
    onToggleAllNotes: jest.fn(),
    onTint: jest.fn(),
    onHand: jest.fn(),
    onMarket: jest.fn(),
    onDocGroups: jest.fn(),
    onLinkToggle: jest.fn(),
    onToggleOrderBadges: jest.fn(),
    onBg: jest.fn(),
    onSnapGrid: jest.fn(),
    onSnapObjects: jest.fn(),
    onFloat: jest.fn(),
    onLight: jest.fn(),
    onSearch: jest.fn(),
    isHandActive: () => false,
    isTintActive: () => false,
    isAllNotesOpen: () => false,
    isLinked: () => false,
    isOrderBadgesVisible: () => true,
    getBgMode: () => 'none',
    isSnapGridActive: () => true,
    isSnapObjectsActive: () => true,
    isFloatActive: () => true,
    isLightOn: () => true,
    isDocGroupsActive: () => false,
  };
}

describe('缩放条语义分组 DOM', () => {
  test('恰好三组，顺序固定为 tools → zoom → canvas，且按钮仍是 bar 的唯一直接子元素', () => {
    const host = document.createElement('div');
    const ui = CanvasZoomUI.mount(host, fullAdapter());
    const bar = ui.el;
    const groups = Array.from(bar.children);

    expect(groups.map((g) => g.className)).toEqual([
      'tw-zoom-group tw-zoom-group--tools',
      'tw-zoom-group tw-zoom-group--zoom',
      'tw-zoom-group tw-zoom-group--canvas',
    ]);
    // bar 下不残留裸按钮，事件委托仍走 bar.addEventListener('click')
    expect(bar.querySelectorAll(':scope > button')).toHaveLength(0);
    expect(groups.every((g) => g.querySelectorAll(':scope > button').length > 0)).toBe(true);
  });

  test('按钮分组顺序固定，素材市场置于 canvas 组最末（便签档工具栏最右）', () => {
    const host = document.createElement('div');
    const bar = CanvasZoomUI.mount(host, fullAdapter()).el;
    const acts = Array.from(bar.querySelectorAll('button')).map((b) => b.dataset.act);

    expect(acts).toEqual([
      'goalplan', 'import', 'share-png', 'notes', 'tint', 'hand',
      'out', 'reset', 'in', 'fit',
      'doc-groups', 'link-toggle', 'order-badges', 'bg', 'snap-grid', 'snap-objects', 'float', 'light', 'search', 'market',
    ]);
    expect(new Set(acts).size).toBe(acts.length);
  });

  test('分组不破坏点击委托与 sync 高亮（嵌套 button 的 closest 依然命中）', () => {
    const host = document.createElement('div');
    const a = fullAdapter();
    const ui = CanvasZoomUI.mount(host, a);
    const bar = ui.el;

    const click = (act) => {
      const btn = bar.querySelector(`[data-act="${act}"]`);
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    };
    click('snap-grid');
    click('snap-objects');
    click('in');
    expect(a.onSnapGrid).toHaveBeenCalledTimes(1);
    expect(a.onSnapObjects).toHaveBeenCalledTimes(1);
    expect(a.zoomAtCenter).toHaveBeenCalledWith(CanvasZoomUI.STEP);
    expect(bar.querySelector('.tw-zoom-val').textContent).toBe('100%');

    ui.sync();
    expect(bar.querySelector('.tw-zoom-snap').classList.contains('active')).toBe(true);
    expect(bar.querySelector('.tw-zoom-snap-objects').classList.contains('active')).toBe(true);
    expect(bar.querySelector('.tw-zoom-light').classList.contains('active')).toBe(true);
  });

  test('窄面板溢出时纵向滚轮转横向滚动，未溢出时不拦截画布滚轮', () => {
    const host = document.createElement('div');
    const bar = CanvasZoomUI.mount(host, fullAdapter()).el;
    Object.defineProperty(bar, 'scrollWidth', { configurable: true, value: 354 });
    Object.defineProperty(bar, 'clientWidth', { configurable: true, value: 200 });
    const wheel = (deltaY) => {
      const e = new WheelEvent('wheel', { bubbles: true, deltaY, cancelable: true });
      bar.dispatchEvent(e);
      return e.defaultPrevented;
    };

    expect(wheel(40)).toBe(true);
    expect(bar.scrollLeft).toBe(40);
    expect(wheel(30)).toBe(true);
    expect(bar.scrollLeft).toBe(70);

    // 宽面板未溢出：只挡冒泡，不 preventDefault（画布滚轮行为不变）
    Object.defineProperty(bar, 'clientWidth', { configurable: true, value: 354 });
    expect(wheel(40)).toBe(false);
    expect(bar.scrollLeft).toBe(70);
  });
});

describe('缩放条呼吸感 CSS 契约', () => {
  test('容器内边距与组距：外层 4/8、组内 4、组间 6 + 1px 分隔线', () => {
    const bar = ruleOf('.tw-zoom-bar');
    const group = ruleOf('.tw-zoom-group');
    const next = ruleOf('.tw-zoom-group + .tw-zoom-group');
    const line = ruleOf('.tw-zoom-group + .tw-zoom-group::before');

    expect(bar.body).toMatch(/padding:\s*var\(--space-4\)\s+var\(--space-8\)/);
    expect(bar.body).toMatch(/gap:\s*0/);
    expect(group.body).toMatch(/gap:\s*var\(--space-4\)/);
    expect(next.body).toMatch(/margin-left:\s*var\(--space-6\)/);
    expect(line.body).toMatch(/width:\s*1px/);
    expect(line.body).toMatch(/height:\s*16px/);
    expect(line.body).toMatch(/margin-right:\s*var\(--space-6\)/);
  });

  test('整组全隐藏时分隔线随组消失：用 group[hidden] 兜底，不用 :has（Obsidian lint 告警）', () => {
    const hide = ruleOf('.tw-zoom-group[hidden]');
    expect(hide).toBeDefined();
    expect(hide.body).toMatch(/display:\s*none/);
    expect(cssRules.some((r) => /:has\(/.test(r.selector))).toBe(false);
    // 分隔线必须定义在组容器伪元素上，而非挂在某个按钮上
    expect(cssRules.some((r) => /button::before/.test(r.selector))).toBe(false);
  });

  test('按钮填色内缩 2px、6px 小圆角，百分比键不被 content-box 夹窄', () => {
    const btn = ruleOf('.tw-zoom-bar button');
    const val = ruleOf('.tw-zoom-bar .tw-zoom-val');
    expect(btn.body).toMatch(/padding:\s*2px/);
    expect(btn.body).toMatch(/background-clip:\s*content-box/);
    expect(btn.body).toMatch(/border-radius:\s*var\(--radius-2xs\)/);
    expect(btn.body).not.toMatch(/border-radius:\s*var\(--radius-pill\)/);
    expect(val.body).toMatch(/background-clip:\s*padding-box/);
  });

  test('开启态只用颜色表达：图标主题色、无底色无描边；hover/按下才有浅底阶差', () => {
    const active = ruleOf('.tw-zoom-bar button.active');
    const alphaOf = (sel) => {
      const m = ruleOf(sel).body.match(/rgba\(var\(--primary-rgb\),\s*([\d.]+)\)/);
      return m ? Number(m[1]) : NaN;
    };
    expect(active.body).toMatch(/color:\s*rgb\(var\(--primary-rgb\)\)/);
    expect(active.body).toMatch(/background:\s*transparent/);
    expect(active.body).toMatch(/outline:\s*none/);
    expect(alphaOf('.tw-zoom-bar button.active:hover')).toBeLessThan(
      alphaOf('.tw-zoom-bar button.active:active')
    );
    expect(alphaOf('.tw-zoom-bar button:hover')).toBe(alphaOf('.tw-zoom-bar button.active:hover'));
    expect(ruleOf('.tw-zoom-bar button:focus-visible').body).toMatch(/outline:\s*2px solid/);
  });

  test('素材市场按钮不再常绿：激活态与其余键同套颜色规则，默认 aria-pressed=false', () => {
    expect(NOTES_CSS).not.toMatch(/\.tw-zoom-bar \.tw-zoom-market\s*\{[^}]*color:/);
    const host = document.createElement('div');
    const bar = CanvasZoomUI.mount(host, fullAdapter()).el;
    const market = bar.querySelector('.tw-zoom-market');
    expect(market.getAttribute('aria-pressed')).toBe('false');
    expect(market.classList.contains('active')).toBe(false);
  });

  test('分组后原有 [hidden] 兜底规则全部保留', () => {
    for (const sel of [
      '.tw-zoom-bar[hidden]',
      '.tw-zoom-bar .tw-zoom-market[hidden]',
      '.tw-zoom-bar .tw-zoom-tint[hidden]',
      '.tw-zoom-bar .tw-zoom-link-toggle[hidden]',
      '.tw-zoom-bar .tw-zoom-order[hidden]',
    ]) {
      expect(ruleOf(sel)).toBeDefined();
      expect(ruleOf(sel).body).toMatch(/display:\s*none/);
    }
    expect(NOTES_CSS).toMatch(/\.tw-zoom-bar \.tw-zoom-goalplan\[hidden\],\s*\.tw-zoom-bar \.tw-zoom-snap\[hidden\],\s*\.tw-zoom-bar \.tw-zoom-snap-objects\[hidden\]\s*\{\s*display:\s*none/);
  });

  test('窄面板恒单行横向滚动：不折行、不藏入口、胶囊高度稳定', () => {
    const pager = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'scroll-pager.css'), 'utf8');
    // 不再给功能根加 container-type（.tw-canvas 自身原有的 cqi 容器不受影响）
    expect(pager.match(/\.scroll-typewriter-feature\s*\{[^}]*\}/)[0]).not.toMatch(/container-type/);
    const bar = ruleOf('.tw-zoom-bar').body;
    expect(bar).toMatch(/flex-wrap:\s*nowrap/);
    expect(bar).toMatch(/justify-content:\s*safe center/);
    expect(bar).toMatch(/overflow-x:\s*auto/);
    expect(bar).toMatch(/overflow-y:\s*hidden/);
    expect(bar).toMatch(/touch-action:\s*pan-x/);
    expect(bar).toMatch(/scrollbar-width:\s*none/);
    expect(bar).toMatch(/mask-image:\s*linear-gradient/);
    expect(bar).not.toMatch(/row-gap/);
    expect(ruleOf('.tw-zoom-bar::-webkit-scrollbar').body).toMatch(/display:\s*none/);
    // 组不被压缩，且分隔线在单行滚动下继续标示分组边界（不再有 @container 隐藏竖线）
    expect(ruleOf('.tw-zoom-group').body).toMatch(/flex:\s*0 0 auto/);
    expect(ruleOf('.tw-zoom-group + .tw-zoom-group').body).toMatch(/margin-left:\s*var\(--space-6\)/);
    expect(NOTES_CSS).not.toMatch(/@container/);
  });

  test('角控件已撤：不再有 .tw-doc-corner / 同排留位样式，文件组入口改到工具栏', () => {
    expect(ruleOf('.tw-doc-corner')).toBeUndefined();
    expect(ruleOf('.tw-zoom-bar.is-corner-reserved')).toBeUndefined();
    expect(cssRules.some((r) => /\.tw-doc-corner\b/.test(r.selector))).toBe(false);
    const host = document.createElement('div');
    const bar = CanvasZoomUI.mount(host, fullAdapter()).el;
    const btn = bar.querySelector('.tw-zoom-docgroups');
    expect(btn).not.toBeNull();
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    // 入口同在 canvas 组内：文件组在组首、素材市场调到组末（便签档工具栏最右）
    const acts = Array.from(bar.querySelectorAll('.tw-zoom-group--canvas button')).map((b) => b.dataset.act);
    expect(acts[0]).toBe('doc-groups');
    expect(acts[acts.length - 1]).toBe('market');
  });
});

describe('文件组工具栏入口', () => {
  test('点击触发 onDocGroups；sync 按 isDocGroupsActive 写 .active / aria-pressed', () => {
    const host = document.createElement('div');
    let on = false;
    const a = Object.assign(fullAdapter(), {
      onDocGroups: jest.fn(),
      isDocGroupsActive: () => on,
    });
    const ui = CanvasZoomUI.mount(host, a);
    const btn = ui.el.querySelector('.tw-zoom-docgroups');

    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(a.onDocGroups).toHaveBeenCalledTimes(1);

    on = true;
    ui.sync();
    expect(btn.classList.contains('active')).toBe(true);
    expect(btn.getAttribute('aria-pressed')).toBe('true');

    on = false;
    ui.sync();
    expect(btn.classList.contains('active')).toBe(false);
    expect(btn.getAttribute('aria-pressed')).toBe('false');
  });

  test('未传 onDocGroups 的 bar（如旧导图 bar）不生成该键；传了才生成', () => {
    const host = document.createElement('div');
    const a = fullAdapter();
    delete a.onDocGroups;
    const bar = CanvasZoomUI.mount(host, a).el;
    expect(bar.querySelector('.tw-zoom-docgroups')).toBeNull();

    const host2 = document.createElement('div');
    const bar2 = CanvasZoomUI.mount(host2, fullAdapter()).el;
    expect(bar2.querySelector('.tw-zoom-docgroups')).not.toBeNull();
  });
});
