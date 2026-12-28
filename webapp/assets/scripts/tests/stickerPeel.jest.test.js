/**
 * @jest-environment jsdom
 */
// 贴纸拟物撕拉的回归锁：折叠几何（折痕/镜像/阈值）+ 语义（撕下=取下、贴回=挂上）+ DOM 接线。
//
// 契约：
//  ① 几何纯函数：折痕垂直拖拽方向、背胶沿折痕镜像、progress 0..1、阈值判定；
//  ② 撕下走 _detachSticker（数据语义不变），贴回走 _attachSticker；
//  ③ 撕拉层是内容层的兄弟，只写自身 clip/transform，绝不碰外层 transform 唯一真源；
//  ④ 撕角仅附着态可见，自由态带 bm-sticker-loose；reduced-motion 有 CSS 降级。
const { loadModule } = require('./__helpers__/testUtils');

const { peelGeometry, shouldDetach, restGeometry, DEFAULT_THRESHOLD } = loadModule(
  'utils/stickerPeel.js', ['peelGeometry', 'shouldDetach', 'restGeometry', 'DEFAULT_THRESHOLD']
);

describe('撕拉几何（纯函数）', () => {
  test('零位移返回 null；有位移算出 progress / frontClip / backInnerClip / box / backMatrix', () => {
    expect(peelGeometry({ w: 100, h: 100, ax: 0, ay: 100, px: 0, py: 100 })).toBeNull();
    const g = peelGeometry({ w: 100, h: 100, ax: 0, ay: 100, px: 60, py: 40 });
    expect(g).not.toBeNull();
    expect(g.progress).toBeGreaterThan(0);
    expect(g.progress).toBeLessThanOrEqual(1);
    expect(g.frontClip).toMatch(/^polygon\(/);
    expect(g.backInnerClip).toMatch(/^polygon\(/);
    expect(g.backMatrix).toMatch(/^matrix\(-?[\d.]+, -?[\d.]+, -?[\d.]+, -?[\d.]+, -?[\d.]+, -?[\d.]+\)$/);
    // 行业结构：背胶外层 bbox 是有限正数，内层偏移为负值（图案全尺寸对齐 bbox）
    expect(g.box.width).toBeGreaterThan(0);
    expect(g.box.height).toBeGreaterThan(0);
    expect(g.innerOffset.x).toBeCloseTo(-g.box.left, 3);
    expect(g.innerOffset.y).toBeCloseTo(-g.box.top, 3);
  });

  test('只朝贴纸内部撕：往外拉返回 null', () => {
    // 抓取点左下角(0,100)，往外（更左下）拖 —— 与「指向中心」反向
    expect(peelGeometry({ w: 100, h: 100, ax: 0, ay: 100, px: -30, py: 130 })).toBeNull();
  });

  test('折痕法向量 = 拖拽方向；背胶矩阵是对合（镜像两次回到原处）', () => {
    const g = peelGeometry({ w: 120, h: 90, ax: 0, ay: 90, px: 90, py: 10 });
    // 拖拽向量 (90, -80) 归一化
    expect(g.nx).toBeCloseTo(90 / Math.hypot(90, 80), 5);
    expect(g.ny).toBeCloseTo(-80 / Math.hypot(90, 80), 5);
    // 镜像矩阵 M = I - 2nnᵀ 是对合：M·M ≈ I
    const [a, b, , d] = g.backMatrix.match(/-?[\d.]+/g).map(Number);
    const m2a = a * a + b * b;
    const m2b = b * a + d * b;
    expect(m2a).toBeCloseTo(1, 3);      // M² 的 a 项
    expect(m2b).toBeCloseTo(0, 3);      // M² 的 b 项
  });

  test('progress 随拖拽距离单调增并钳在 0..1', () => {
    const g1 = peelGeometry({ w: 100, h: 100, ax: 0, ay: 100, px: 10, py: 90 });
    const g2 = peelGeometry({ w: 100, h: 100, ax: 0, ay: 100, px: 30, py: 70 });
    const g3 = peelGeometry({ w: 100, h: 100, ax: 0, ay: 100, px: 500, py: -400 });
    expect(g2.progress).toBeGreaterThan(g1.progress);
    expect(g3.progress).toBe(1);
  });

  test('翻起幅度封顶：指针拖到极远，progress 停在 1、bbox 不超出贴纸', () => {
    // 贴纸 100×100，抓左下角(0,100)，指针拖到极远的 (400,-300)
    const g = peelGeometry({ w: 100, h: 100, ax: 0, ay: 100, px: 400, py: -300 });
    expect(g.progress).toBe(1);
    // 行业上限 1.6*max(w,h)：bbox 落在贴纸局部坐标范围内（含 2px 放宽）
    expect(g.box.left).toBeGreaterThanOrEqual(-3);
    expect(g.box.top).toBeGreaterThanOrEqual(-3);
    expect(g.box.left + g.box.width).toBeLessThanOrEqual(103);
    expect(g.box.top + g.box.height).toBeLessThanOrEqual(103);
  });

  test('阈值判定：低于阈值弹回、超过则撕下', () => {
    expect(shouldDetach(DEFAULT_THRESHOLD - 0.01)).toBe(false);
    expect(shouldDetach(DEFAULT_THRESHOLD)).toBe(true);
    expect(shouldDetach(0.9, 0.5)).toBe(true);
    expect(shouldDetach(null)).toBe(false);
  });

  test('restGeometry 给出完整正面 + 零进度', () => {
    const r = restGeometry(120, 80);
    expect(r.frontClip).toContain('120px 0');
    expect(r.progress).toBe(0);
  });
});

describe('撕拉 DOM 接线与语义', () => {
  const peelGeometryRaw = loadModule('utils/stickerPeel.js', ['peelGeometry']).peelGeometry;
  function setup(opts = {}) {
    const canvas = document.createElement('div');
    document.body.appendChild(canvas);
    const card = document.createElement('div');
    card.className = 'tw-card'; card.dataset.id = 'n1';
    Object.defineProperty(card, 'offsetWidth', { value: 400, configurable: true });
    Object.defineProperty(card, 'offsetHeight', { value: 300, configurable: true });
    card.style.fontSize = '16px';
    canvas.appendChild(card);

    const domref = loadModule('utils/domRef.js', ['getStyleMount', 'byId']);
    const isolateMod = loadModule('utils/stickerIsolateCache.js', ['isolateStickerHtml']);
    const svgMod = loadModule('utils/svgIsolate.js', ['SvgIsolate']);
    const peelMod = loadModule('utils/stickerPeel.js', ['peelGeometry', 'shouldDetach', 'restGeometry']);
    const { MaterialMarket } = loadModule('handlers/features/materialMarket.js', ['MaterialMarket'], {
      byId: domref.byId, getStyleMount: domref.getStyleMount,
      isolateStickerHtml: isolateMod.isolateStickerHtml, SvgIsolate: svgMod.SvgIsolate,
      peelGeometry: opts.peelSpy || peelMod.peelGeometry, shouldDetach: peelMod.shouldDetach, restGeometry: peelMod.restGeometry,
      SnapResolver: loadModule('handlers/features/snapResolver.js', ['SnapResolver']).SnapResolver,
    });
    const ctrl = { _canvas: canvas, _zTop: 0 };
    MaterialMarket._ctrl = ctrl;
    MaterialMarket._installed = {};
    MaterialMarket._canvasStickers = [];
    MaterialMarket._saveStickers = () => {};
    MaterialMarket._ensureDecoLayer = () => canvas;
    MaterialMarket._playPeelSound = () => {};

    const matId = opts.matId || 'test';
    const material = opts.material || { name: 'test', render: () => '<svg viewBox="0 0 100 100"><rect width="100" height="100"/></svg>' };
    const rec = { id: 's1', material: matId, x: 10, y: 10, z: 1, w: 100, h: 100, rot: 0, el: null };
    if (opts.installed) MaterialMarket._installed[matId] = material;
    const el = MaterialMarket._buildStickerEl(ctrl, material, rec);
    canvas.appendChild(el);
    MaterialMarket._canvasStickers.push(rec);
    return { MaterialMarket, ctrl, canvas, card, rec, el, restore: () => canvas.remove() };
  }

  /** 触发撕角 pointerdown（进入 ensureBuilt / 撕拉态） */
  function pressPeelTab(el, pointerId = 7) {
    const tab = el.querySelector('.bm-sticker-peel-tab');
    const down = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
    Object.defineProperty(down, 'pointerId', { value: pointerId });
    Object.defineProperty(down, 'pointerType', { value: 'mouse' });
    tab.dispatchEvent(down);
  }

  test('撕拉层是内容层兄弟；撕角只对附着态显示，自由态带 loose 标识', () => {
    const { MaterialMarket, rec, el, card, restore } = setup();
    try {
      const content = el.querySelector('.bm-sticker-content');
      const layer = el.querySelector('.bm-sticker-peel');
      expect(content.nextElementSibling).toBe(layer);   // 兄弟而非父子
      const tab = el.querySelector('.bm-sticker-peel-tab');
      // 自由态：无撕角（撕下=取下，自由态没有可撕的对象）+ loose
      expect(tab.hidden).toBe(true);
      expect(el.classList.contains('bm-sticker-loose')).toBe(true);
      // 挂到便签后：撕角显现 + 去 loose
      MaterialMarket._attachSticker(rec, card);
      expect(tab.hidden).toBe(false);
      expect(el.classList.contains('bm-sticker-loose')).toBe(false);
      expect(el.dataset.attached).toBe('1');
    } finally { restore(); }
  });

  test('撕下走 _detachSticker：parentId 清空、DOM 回装饰层、重新带 loose', () => {
    const { MaterialMarket, rec, el, card, canvas, restore } = setup();
    try {
      MaterialMarket._attachSticker(rec, card);
      expect(card.contains(el)).toBe(true);
      MaterialMarket._detachSticker(rec);
      expect(rec.parentId).toBeFalsy();
      expect(canvas.contains(el)).toBe(true);
      expect(el.classList.contains('bm-sticker-loose')).toBe(true);
      expect(el.querySelector('.bm-sticker-peel-tab').hidden).toBe(true);
    } finally { restore(); }
  });

  test('撕下后强制置顶：贴纸 z 高于便签(z20)，不钻到便签后面', () => {
    // 回归锁（2026-12-18）：detach 时 rec.z 留有旧值(≤20) → _applyStickerBox 沿用旧 z →
    // 被 z-index:20 的便签盖住。修复：detach 清 rec.z=0 强制 ++_zTop。
    const { MaterialMarket, ctrl, rec, el, card, restore } = setup();
    try {
      // 模拟真实环境：卡片创建时占用一个 _zTop（真实卡片 z 都来自 ++_zTop）
      ctrl._zTop = 10;
      card.style.zIndex = String(++ctrl._zTop);   // 卡片 z = 11
      rec.z = 5;   // 模拟落画布时的旧 z（低于卡片）
      MaterialMarket._attachSticker(rec, card);
      expect(Number(el.style.zIndex)).toBe(30);   // 附着态卡片内层级
      MaterialMarket._detachSticker(rec);
      const z = Number(el.style.zIndex);
      expect(z).toBeGreaterThan(Number(card.style.zIndex));  // 必须压过便签
      expect(z).toBe(rec.z);                      // 且写回记录
      expect(ctrl._zTop).toBe(z);                 // 取自最新 ++_zTop
    } finally { restore(); }
  });

  test('自由态按下撕角不进入撕拉态；附着态才展开撕拉层', () => {
    const { MaterialMarket, rec, el, card, restore } = setup();
    try {
      const tab = el.querySelector('.bm-sticker-peel-tab');
      const layer = el.querySelector('.bm-sticker-peel');
      expect(rec.parentId).toBeFalsy();
      expect(tab.hidden).toBe(true);
      // 自由态：撕角隐藏且按下被守卫拦下，不进入撕拉态
      pressPeelTab(el);
      expect(el.classList.contains('is-peeling')).toBe(false);
      expect(layer.hidden).toBe(true);
      // 挂到便签后：撕角显现，按下进入撕拉态
      MaterialMarket._attachSticker(rec, card);
      expect(tab.hidden).toBe(false);
      pressPeelTab(el);
      expect(el.classList.contains('is-peeling')).toBe(true);
      expect(layer.hidden).toBe(false);
      // 收尾：取消会话，避免残留 window 监听
      const up = new window.MouseEvent('pointerup', { bubbles: true, cancelable: true });
      Object.defineProperty(up, 'pointerId', { value: 7 });
      window.dispatchEvent(up);
      expect(el.classList.contains('is-peeling')).toBe(false);
    } finally { restore(); }
  });

  test('撕角按钮内含最小纯色三角 SVG（单 path、无渐变/折痕、无文字）', () => {
    const { el, restore } = setup();
    try {
      const svg = el.querySelector('.bm-sticker-peel-tab svg');
      expect(svg).not.toBeNull();
      expect(svg.querySelectorAll('path').length).toBe(1);   // 就一个三角
      expect(svg.querySelector('defs')).toBeNull();          // 无渐变定义
      expect(svg.querySelector('linearGradient')).toBeNull();
      expect(el.querySelector('.bm-sticker-peel-tab').textContent.trim()).toBe('');  // 无文字
    } finally { restore(); }
  });

  test('撕拉层初始空壳（惰性构建），普通贴纸不付隔离成本', () => {
    const { el, restore } = setup();
    try {
      const face = el.querySelector('.bm-sticker-peel-face');
      const inner = el.querySelector('.bm-sticker-peel-inner');
      expect(face.innerHTML).toBe('');
      expect(inner.innerHTML).toBe('');   // 背胶图案也是首撕才构建
    } finally { restore(); }
  });

  test('撕拉层用 material.render() 方法调用（保 this）：依赖 this.preview 的素材不渲染成 undefined', () => {
    // 回归锁（2026-12-18 实测截图）：ensureBuilt 曾把 render 解构出来单独调用 → 丢 this →
    // 素材 render() 里的 this.preview 变 undefined → face/inner 渲染成「undefined」文字，
    // 内容层又被 is-peeling 隐藏 → 撕拉过程中贴纸看起来「消失」。必须保持方法调用形式。
    const material = {
      name: '妙', preview: '<svg viewBox="0 0 100 100"><rect width="100" height="100" fill="#0d1a12"/></svg>',
      render() { return '<div class="bm-sticker-妙">' + this.preview + '</div>'; },
    };
    const { MaterialMarket, rec, el, card, restore } = setup({ material, matId: '妙', installed: true });
    try {
      MaterialMarket._attachSticker(rec, card);   // 撕角只对附着态生效，先挂上
      pressPeelTab(el);
      const face = el.querySelector('.bm-sticker-peel-face');
      const inner = el.querySelector('.bm-sticker-peel-inner');
      // 撕拉层必须真的渲染出素材 SVG（含 preview 内容），而不是「undefined」
      expect(face.innerHTML).toContain('<svg');
      expect(face.innerHTML).not.toContain('undefined');
      expect(inner.innerHTML).toContain('<svg');
      expect(inner.innerHTML).not.toContain('undefined');
      // 收尾 cancel，避免残留 window 监听
      const up = new window.MouseEvent('pointerup', { bubbles: true, cancelable: true });
      Object.defineProperty(up, 'pointerId', { value: 7 });
      window.dispatchEvent(up);
    } finally { restore(); }
  });

  test('贴回触发 just-stuck 动画 class', () => {
    const { MaterialMarket, rec, el, card, restore } = setup();
    try {
      MaterialMarket._attachSticker(rec, card);
      expect(el.classList.contains('just-stuck')).toBe(true);
    } finally { restore(); }
  });

  // 贴纸操作反馈走打字机屏幕（全屏绿屏闪），素材市场管理类仍走 Toast。
  test('_stickerNotice 优先调 ctrl._showScreenMsg（短时长 1100ms）', () => {
    const { MaterialMarket, ctrl, restore } = setup();
    try {
      const screen = jest.fn();
      ctrl._showScreenMsg = screen;
      MaterialMarket._stickerNotice('已撕下');
      expect(screen).toHaveBeenCalledWith('已撕下', 1100);
    } finally { restore(); }
  });

  test('屏幕不可用时回退 Toast', () => {
    const { MaterialMarket, ctrl, restore } = setup();
    try {
      const toast = jest.fn();
      global.Toast = { showToast: toast };
      // ctrl 无 _showScreenMsg → 回退
      MaterialMarket._stickerNotice('已删除');
      expect(toast).toHaveBeenCalledWith('已删除', 'success');
      delete global.Toast;
    } finally { restore(); }
  });

  test('撕拉几何用布局尺寸（非旋转包围盒），旋转贴纸不会把撕起的纸放大', () => {
    // 回归锁（2026-12-18）：apply 曾用 getBoundingClientRect().width 当尺寸，贴纸转 45° 时
    // 120×120 的包围盒是 170×170（放大 1.41 倍）→ 撕起的纸明显比贴纸大。
    // 修复：尺寸用 offsetWidth/Height（布局尺寸），指针绕中心反旋转回局部系。
    const calls = [];
    const spy = (args) => { calls.push(args); return peelGeometryRaw(args); };
    const { MaterialMarket, rec, el, card, restore } = setup({ peelSpy: spy });
    try {
      rec.rot = 45;   // 贴纸旋转 45°
      MaterialMarket._attachSticker(rec, card);
      const content = el.querySelector('.bm-sticker-content');
      // 模拟旋转放大：布局 100×100，但包围盒 141×141
      Object.defineProperty(content, 'offsetWidth', { value: 100, configurable: true });
      Object.defineProperty(content, 'offsetHeight', { value: 100, configurable: true });
      content.getBoundingClientRect = () => ({ left: 0, top: 0, width: 141.42, height: 141.42, right: 141.42, bottom: 141.42 });

      const tab = el.querySelector('.bm-sticker-peel-tab');
      const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
      Object.defineProperty(down, 'pointerId', { value: 7 });
      Object.defineProperty(down, 'pointerType', { value: 'mouse' });
      tab.dispatchEvent(down);
      const move = new MouseEvent('pointermove', { bubbles: true, cancelable: true });
      Object.defineProperty(move, 'pointerId', { value: 7 });
      Object.defineProperty(move, 'clientX', { value: 50 });
      Object.defineProperty(move, 'clientY', { value: 50 });
      window.dispatchEvent(move);

      expect(calls.length).toBeGreaterThan(0);
      expect(calls[0].w).toBe(100);   // 布局尺寸，不是 141
      expect(calls[0].h).toBe(100);
      // 收尾
      const up = new MouseEvent('pointerup', { bubbles: true, cancelable: true });
      Object.defineProperty(up, 'pointerId', { value: 7 });
      window.dispatchEvent(up);
    } finally { restore(); }
  });

  test('撕下操作确实触发屏幕通知（而非 Toast）', () => {
    const { MaterialMarket, ctrl, rec, el, card, restore } = setup();
    try {
      const screen = jest.fn();
      const toast = jest.fn();
      ctrl._showScreenMsg = screen;
      global.Toast = { showToast: toast };
      MaterialMarket._attachSticker(rec, card);
      pressPeelTab(el);
      // 拖过阈值再松手
      const move = new window.MouseEvent('pointermove', { bubbles: true, cancelable: true });
      Object.defineProperty(move, 'pointerId', { value: 7 });
      Object.defineProperty(move, 'clientX', { value: 80 });
      Object.defineProperty(move, 'clientY', { value: 0 });
      window.dispatchEvent(move);
      const up = new window.MouseEvent('pointerup', { bubbles: true, cancelable: true });
      Object.defineProperty(up, 'pointerId', { value: 7 });
      window.dispatchEvent(up);
      expect(screen).toHaveBeenCalledWith('已撕下', 1100);
      expect(toast).not.toHaveBeenCalled();
      delete global.Toast;
    } finally { restore(); }
  });

  test('用户缩放后的自由贴纸贴到便签：尺寸保持不变（rw 按卡宽换算后显示宽=原 px）', () => {
    const { MaterialMarket, rec, el, card, restore } = setup();
    try {
      rec.w = 60; rec.h = 60;   // 用户已缩到 60×60
      MaterialMarket._attachSticker(rec, card);
      // 卡片 offsetWidth=400 → rw=15% → 显示宽应等于原 60px
      expect(rec.rw).toBeCloseTo(15, 1);
      expect(rec.rh).toBeCloseTo(60 / 16, 1);   // rh 也必须按当前卡字号算
      expect(rec.w).toBe(60); expect(rec.h).toBe(60);   // px 快照保留
      expect(el.style.width).toBe('15%');
      // 解绑再挂：尺寸仍稳定（不再因 rh 未更新而跳变）
      MaterialMarket._detachSticker(rec);
      expect(rec.w).toBe(60); expect(rec.h).toBe(60);
      MaterialMarket._attachSticker(rec, card);
      expect(rec.w).toBe(60); expect(rec.h).toBe(60);
    } finally { restore(); }
  });

  test('附着态缩放后取下：尺寸尊重用户调整（rw/rh 同步更新，不跳回旧高度）', () => {
    // 回归锁（2026-12-18）：附着态缩放 apply 只写 rw + rec.w/h、漏写 rh，
    // 取下时 _detachSticker 用旧 rh*fs 换算 → 高度跳回缩放前（200×200 缩到 60×60，取下变 60×200）。
    const { MaterialMarket, rec, el, card, restore } = setup();
    const prevRaf = global.requestAnimationFrame;
    global.requestAnimationFrame = (cb) => { cb(0); return 0; };  // 同步 rAF 让 apply 立即落定
    try {
      rec.w = 200; rec.h = 200;
      MaterialMarket._attachSticker(rec, card);
      // 通过真实缩放手柄驱动：按下起点 (500,500)，移动 dx=-120 dy=-120 → w/h 缩到 80
      const handle = el.querySelector('.bm-sticker-resize');
      const down = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true });
      Object.defineProperty(down, 'clientX', { value: 500 });
      Object.defineProperty(down, 'clientY', { value: 500 });
      handle.dispatchEvent(down);
      const move = new window.MouseEvent('pointermove', { bubbles: true, cancelable: true });
      Object.defineProperty(move, 'clientX', { value: 380 });
      Object.defineProperty(move, 'clientY', { value: 380 });
      document.dispatchEvent(move);
      const up = new window.MouseEvent('pointerup', { bubbles: true, cancelable: true });
      document.dispatchEvent(up);
      // 缩放后 rw 与 rh 必须同步（不能 rh 停留在挂载时的旧值）
      expect(rec.rh).toBeCloseTo(rec.h / 16, 1);
      const scaledW = rec.w, scaledH = rec.h;
      MaterialMarket._detachSticker(rec);
      // 取下后尺寸应等于用户缩放的尺寸（±1px 取整误差）
      expect(rec.w).toBeCloseTo(scaledW, 0);
      expect(rec.h).toBeCloseTo(scaledH, 0);
    } finally {
      global.requestAnimationFrame = prevRaf;
      restore();
    }
  });
});

// 撕角＝纸角卷起的物理提示（而非绿色圆按钮）。
// 方向 B：未选中/悬停时平躺无痕；选中/悬停才露出。三角由 ::after 用纯 CSS 渐变画（无 clip-path，
// 避开 Obsidian 官方审核对 clip-path 的部分支持告警）、投影挂在按钮本身上（filter 与三角同元素会被裁）。
describe('撕角样式：物理卷角 + 按需露出（方向 B）', () => {
  const fs = require('fs');
  const path = require('path');
  const CSS = fs.readFileSync(path.join(__dirname, '../../styles/notes.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleOf = (selector) => {
    const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return (CSS.match(new RegExp(esc + '\\s*\\{([^}]*)\\}')) || [])[1] || '';
  };

  test('默认隐藏（opacity:0 + 不可点），选中/悬停才显现', () => {
    const tab = ruleOf('.bm-sticker-peel-tab');
    expect(tab).toMatch(/opacity:\s*0\b/);
    expect(tab).toMatch(/pointer-events:\s*none/);
    const show = (CSS.match(/\.bm-sticker\.selected \.bm-sticker-peel-tab,\s*\.bm-sticker:hover \.bm-sticker-peel-tab\s*\{([^}]*)\}/) || [])[1] || '';
    expect(show).toMatch(/opacity:\s*1/);
    expect(show).toMatch(/pointer-events:\s*auto/);
  });

  test('撕角小巧(18px)、纯白三角+淡投影、无描边、无 clip-path', () => {
    const tab = ruleOf('.bm-sticker-peel-tab');
    const svg = ruleOf('.bm-sticker-peel-tab svg');
    const path = ruleOf('.bm-sticker-peel-tab path');
    expect(tab).toMatch(/width:\s*18px/);
    expect(tab).toMatch(/height:\s*18px/);
    expect(svg).toMatch(/width:\s*100%/);
    expect(path).toMatch(/fill:\s*var\(--white\)/);
    expect(path).not.toMatch(/stroke/);              // 不要描边
    expect(tab).toMatch(/filter:\s*drop-shadow\(/);  // 投影挂在按钮上（非描边）
    // 全 CSS 无 clip-path 声明（Obsidian 官方审核对它的部分支持会持续告警）
    expect(CSS).not.toMatch(/clip-path\s*:/);
  });

  test('不再是绿色圆按钮：无背景圆钮、无文字、压过全局 44px 触控地板', () => {
    const tab = ruleOf('.bm-sticker-peel-tab');
    expect(tab).not.toMatch(/background:\s*rgba\(var\(--bamboo-primary-rgb\)/);
    expect(tab).not.toMatch(/border-radius:\s*50%/);
    expect(tab).toMatch(/min-width:\s*0/);
    expect(tab).toMatch(/min-height:\s*0/);
  });

  test('通用 display:block 规则排除撕拉层（否则 hidden 被覆盖 → 撕下后双层重影）', () => {
    // 回归锁（2026-12-18 实测截图）：.bm-sticker > div:not(.bm-sticker-menu) 特异性 (0,2,1)
    // 高于 .bm-sticker-peel[hidden] (0,2,0)，若不排除会把撕拉层 display:none 覆盖成 block，
    // face 完整 SVG 一直叠在 content 上 → 撕下后贴纸双层重影。
    // 通用规则必须排除 peel（新增 :not(.bm-sticker-peel)）
    expect(CSS).toMatch(/\.bm-sticker\s*>\s*div:not\(\.bm-sticker-menu\):not\(\.bm-sticker-peel\)/);
    // 源码里不应再有「不排除 peel」的旧版通用规则
    expect(CSS).not.toMatch(/\.bm-sticker\s*>\s*div:not\(\.bm-sticker-menu\)\s*,\s*\.bm-sticker-content/);
  });
});
