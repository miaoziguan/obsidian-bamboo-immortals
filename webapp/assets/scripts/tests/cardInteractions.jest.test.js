const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils.js');

// CardInteractions 从 domRef / WritingDoc / CanvasViewport / ModePolicy import，
// 被 loadModule 剥离后需由全局补回。
const setPos = jest.fn(() => 'notes-after');
const setText = jest.fn(() => []);
const fitCardText = jest.fn();
const cvOffset = { x: 0, y: 0, scale: 1 };
const cvSet = jest.fn((ctx, x, y, s) => { cvOffset.x = x; cvOffset.y = y; cvOffset.scale = s; });
const { CardInteractions } = loadModule('handlers/features/CardInteractions.js', ['CardInteractions'], {
  byId: (id) => document.getElementById(id),
  WritingDoc: { setPos, setText, setOrder: jest.fn(), orderIds: jest.fn(() => []) },
  CanvasViewport: {
    getScale: () => 1,
    getOffset: () => ({ ...cvOffset }),
    set: cvSet,
    screenToCanvas: (c, cx, cy) => ({ x: cx, y: cy }),
  },
  // cardMaxLen 与下面的 MAX_LEN 保持一致：这份测试只覆盖编辑输入/粘贴的挂钩点
  ModePolicy: { manualCardSize: (m) => m === 'notes', linksDefineOrder: () => false, cardMaxLen: () => 1000, usesCardInteractions: () => true, snapObjects: () => true },
  ObjectSnap: loadModule('handlers/features/objectSnap.js', ['ObjectSnap']).ObjectSnap,
  fitCardText,
  isFromTextEntry: () => false,
  deepActiveElement: () => document.activeElement,
  MAX_LEN: 1000,
});

let savedRAF = null;
let savedCAF = null;
beforeEach(() => {
  savedRAF = global.requestAnimationFrame;
  savedCAF = global.cancelAnimationFrame;
  cvOffset.x = 0; cvOffset.y = 0; cvOffset.scale = 1;
  cvSet.mockClear();
  global.requestAnimationFrame = (cb) => { cb(0); return 0; };
  global.cancelAnimationFrame = () => {};
});
afterEach(() => {
  if (savedRAF !== null) global.requestAnimationFrame = savedRAF;
  if (savedCAF !== null) global.cancelAnimationFrame = savedCAF;
});

describe('P3-#1 单卡删除：可撤销 + 刷新浮动条计数', () => {
  test('单删/批删统一入口 deleteSelected 外层 push 一次；removeCard 内层不再 push（P2 修批量撤销裂步）', () => {
    const undoStack = { push: jest.fn() };
    const ctrl = {
      _undoStack: undoStack,
      _removeNoteById: jest.fn(),
      _updateSelBar: jest.fn(),
      _selected: new Set(),
      _clearSelection: jest.fn(),
      _flushSave: jest.fn(),
      _scheduleSave: jest.fn(),
      _materialMarket: null,
      _removeCard: (card) => CardInteractions.removeCard({ state: {}, ctrl }, card),
    };
    const card = document.createElement('div');
    card.dataset.id = 'n1';
    // removeCard 是 deleteSelected 的内层原语：撤销快照只留外层一处
    //（此前内层逐卡 push，批量删 N 张裂成 N 步「删到一半」的中间态并冲掉 20 步栈旧历史）
    CardInteractions.removeCard({ state: {}, ctrl }, card);
    expect(undoStack.push).not.toHaveBeenCalled();
    expect(ctrl._removeNoteById).toHaveBeenCalledWith('n1');   // 真正删卡
    expect(ctrl._updateSelBar).toHaveBeenCalledTimes(1);       // 删后刷新浮动条

    ctrl._selected.add(card);
    CardInteractions.deleteSelected({ state: {}, ctrl });
    expect(undoStack.push).toHaveBeenCalledTimes(1);           // 统一入口：整批（含单张）一次快照
  });
});

describe('第4步 / P3 缩放门控：写作档不提供拖角缩放手柄', () => {
  test('便签档(_mode=notes) → 创建 .tw-card-resize 手柄', () => {
    const card = document.createElement('div');
    CardInteractions.makeResizable({ state: {}, ctrl: { _mode: 'notes' } }, card);
    expect(card.querySelector('.tw-card-resize')).not.toBeNull();
  });

  test('写作档(_mode=write) → 不创建手柄（尺寸由内容决定）', () => {
    const card = document.createElement('div');
    CardInteractions.makeResizable({ state: {}, ctrl: { _mode: 'write' } }, card);
    expect(card.querySelector('.tw-card-resize')).toBeNull();
  });

  test('缩放角标：32px 热区 + 半悬纸白圆点 + 拖动百分比胶囊', () => {
    const card = document.createElement('div');
    const ctrl = {
      _mode: 'notes',
      _zTop: 0,
      _clampZoom: (z) => Math.min(2, Math.max(0.5, Number(z) || 1)),
      _applyZoom: jest.fn((el, z) => { el.dataset.zoom = String(z); return z; }),
      _scheduleRenderLinks: jest.fn(),
      _measureCard: jest.fn(),
      _scheduleSave: jest.fn(),
    };
    card.className = 'tw-card selected';
    card.dataset.zoom = '1';
    CardInteractions.makeResizable({ state: {}, ctrl }, card);

    const handle = card.querySelector('.tw-card-resize');
    const pct = handle.querySelector('.tw-card-resize-pct');
    expect(pct).not.toBeNull();
    expect(pct.getAttribute('aria-hidden')).toBe('true');   // 100% 时胶囊不参与交互
    expect(pct.getAttribute('role')).toBe('button');
    expect(pct.title).toMatch(/100%/);
    expect(handle.getAttribute('aria-valuemin')).toBe('60');
    expect(handle.getAttribute('aria-valuemax')).toBe('240');
    expect(handle.title).not.toMatch(/滚轮/);

    const css = fs.readFileSync(path.resolve(__dirname, '../../styles/notes.css'), 'utf8');
    const block = css.match(/\.tw-card-resize \{([\s\S]*?)\n\}/)[1];
    expect(block).toMatch(/right:\s*-16px/);
    expect(block).toMatch(/bottom:\s*-16px/);
    expect(block).toMatch(/width:\s*32px/);
    expect(block).toMatch(/height:\s*32px/);
    expect(block).toMatch(/pointer-events:\s*none/);

    const dot = css.match(/\.tw-card-resize::before \{([\s\S]*?)\n\}/)[1];
    expect(dot).toMatch(/width:\s*10px/);
    expect(dot).toMatch(/height:\s*10px/);
    expect(dot).toMatch(/border-radius:\s*50%/);
    expect(dot).toMatch(/background:\s*var\(--white\)/);
    expect(dot).toMatch(/background-image:\s*radial-gradient/);
    expect(dot).not.toMatch(/--rice-paper/);
    expect(dot).toMatch(/border:\s*1px solid rgba\(var\(--deep-rgb\)/);
    expect(dot).toMatch(/box-shadow:/);
    expect(dot).not.toMatch(/linear-gradient/);
    // 选中且非 100% 常驻；拖动中恒显；两者都把 pointer-events 打开。
    expect(css).toMatch(/\.tw-card\.selected:not\(\.is-multi-active\):not\(\.editing\)\.tw-card-resized \.tw-card-resize-pct/);
    expect(css).toMatch(/\.tw-card\.is-resizing \.tw-card-resize-pct/);
    expect(css).toMatch(/visibility:\s*hidden/);
    expect(css).toMatch(/visibility:\s*visible/);
    expect(css).toMatch(/pointer-events:\s*auto/);
    // 百分比胶囊只显示倍率，不放「↺」复位图标（旋转语义会误读为旋转角度）
    expect(css).not.toMatch(/content:\s*"↺"/);
    expect(css).not.toMatch(/\.tw-card-resize-pct::before/);
    // 胶囊锚在圆点右侧、纸角外侧，用 top:50% + translateY(-50%) 真正按高度居中；
    // 不能再写 bottom:7px 猜高度，否则纸样/字体/缩放一变中心就漂。
    const pctBlock = css.match(/\.tw-card-resize-pct \{([\s\S]*?)\n\}/)[1];
    expect(pctBlock).toMatch(/left:\s*calc\(100% \+ 4px\)/);
    expect(pctBlock).toMatch(/top:\s*50%/);
    expect(pctBlock).not.toMatch(/bottom:/);
    expect(pctBlock).toMatch(/translateY\(-50%\)/);
    expect(pctBlock).toMatch(/transform-origin:\s*left center/);
    // 胶囊是 role=button，必须清零全局 44px 触控目标最小尺寸，否则会被撑高。
    expect(pctBlock).toMatch(/min-width:\s*0/);
    expect(pctBlock).toMatch(/min-height:\s*0/);
    expect(pctBlock).toMatch(/display:\s*inline-flex/);
    expect(pctBlock).toMatch(/align-items:\s*center/);
    // 胶囊整体反向旋转回屏幕水平；不能再只反向旋转内层读数，
    // 否则卡片转 90° 时水平文字会溢出竖向胶囊（截图里的错乱）。
    expect(pctBlock).toMatch(/translateY\(-50%\) rotate\(calc\(0deg - var\(--tw-card-rot\)\)\)/);
    expect(css).not.toMatch(/\.tw-card-resize-pct-text \{[^}]*rotate\(/);
    // 必须覆盖全局 [role=button]:active 的 --scale-click，否则按下时 translateY(-50%) 被冲掉。
    expect(css).toMatch(/\.tw-card-resize-pct:active \{[^}]*translateY\(-50%\)/);

    // 工具条不再有缩小/放大按钮：单卡缩放只保留右下角拖拽手柄 + 胶囊复位。
    const cardViewSrc = fs.readFileSync(
      path.resolve(__dirname, '../handlers/features/CardViewManager.js'), 'utf8'
    );
    expect(cardViewSrc).not.toMatch(/tw-card-zoom-(out|in)/);
    expect(css).not.toMatch(/tw-card-zoom-(out|in)/);

    // 拖动：横向 +100px，基准宽 340px → 1 → 约 129%
    handle.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true, cancelable: true }));
    document.dispatchEvent(new MouseEvent('pointermove', { clientX: 200, clientY: 100, bubbles: true }));
    expect(pct.textContent).toBe('129%');
    expect(handle.getAttribute('aria-valuenow')).toBe('129');
    document.dispatchEvent(new MouseEvent('pointerup', { clientX: 200, clientY: 100, bubbles: true }));
    expect(card.classList.contains('is-resizing')).toBe(false);
  });
});

describe('P2-#9 / P3-#2 拖拽：transform 提交 + 越阈入撤销栈', () => {
  function makeCtrl(card) {
    return {
      _undoStack: { push: jest.fn() },
      _notes: 'notes-before',
      _zTop: 0,
      _selected: new Set([card]),
      _materialMarket: null,
      _linkLayer: null,
      _scheduleRenderLinks: jest.fn(),
      _measureCard: jest.fn(),
      _scheduleSave: jest.fn(),
      _scheduleCull: jest.fn(),
      _pinOnly: jest.fn(),
    };
  }

  test('拖动：越阈 push 快照；拖拽中写 --tw-drag-*；松手提交 left/top 并清变量', () => {
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'n1';
    card.style.left = '10px';
    card.style.top = '20px';
    const ctrl = makeCtrl(card);
    const e = { clientX: 100, clientY: 100, target: card, shiftKey: false, preventDefault: jest.fn() };

    CardInteractions.startGroupDrag({ state: {}, ctrl }, e, card);

    // 模拟一次明显位移（> 4px，scale=1 → 局部位移 = 100px）
    const move = new Event('pointermove');
    move.clientX = 200; move.clientY = 100;
    document.dispatchEvent(move);

    // 拖拽中：先留档（越阈一次）→ 撤销栈 +1
    expect(ctrl._undoStack.push).toHaveBeenCalledTimes(1);
    // 拖拽中：位置走 translate 变量（合成层，不落 left/top）
    expect(card.style.getPropertyValue('--tw-drag-x')).toBe('100px');
    expect(card.style.getPropertyValue('--tw-drag-y')).toBe('0px');
    expect(card.style.left).toBe('10px');   // 松手前 left 未变

    // 松手：一次性提交为 left/top 并清变量
    const up = new Event('pointerup');
    document.dispatchEvent(up);
    expect(card.style.left).toBe('110px');   // 10 + 100
    expect(card.style.top).toBe('20px');     // 20 + 0
    expect(card.style.getPropertyValue('--tw-drag-x')).toBe('');   // 变量已清
    expect(setPos).toHaveBeenCalledWith('notes-before', 'n1', 110, 20);
    expect(ctrl._scheduleSave).toHaveBeenCalledTimes(1);
    expect(ctrl._draggingSet).toBeNull();   // 解除钉屏
  });

  test('轻点（未越阈）：不提交位移、不入撤销栈、走钉住路径', () => {
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'n2';
    card.style.left = '10px';
    card.style.top = '20px';
    const ctrl = makeCtrl(card);
    const e = { clientX: 100, clientY: 100, target: card, shiftKey: false, preventDefault: jest.fn() };

    CardInteractions.startGroupDrag({ state: {}, ctrl }, e, card);
    // 仅 1px 位移，不过阈
    const move = new Event('pointermove');
    move.clientX = 101; move.clientY = 100;
    document.dispatchEvent(move);
    const up = new Event('pointerup');
    document.dispatchEvent(up);

    expect(ctrl._undoStack.push).not.toHaveBeenCalled();
    expect(card.style.left).toBe('10px');   // 未提交
    expect(card.style.getPropertyValue('--tw-drag-x')).toBe('');
    expect(ctrl._draggingSet).toBeNull();
  });

  test('多选整体拖动：非主元素同样挂 .dragging（清贴纸投影）/ 写位移 / 松手清除', () => {
    const c1 = document.createElement('div');
    c1.className = 'bm-sticker';
    c1.dataset.id = 's1';
    c1.style.left = '10px'; c1.style.top = '20px';
    const c2 = document.createElement('div');
    c2.className = 'bm-sticker';
    c2.dataset.id = 's2';
    c2.style.left = '50px'; c2.style.top = '60px';
    const ctrl = makeCtrl(c1);
    ctrl._selected = new Set([c1, c2]);   // 两张贴纸一起选中
    const e = { clientX: 100, clientY: 100, target: c1, shiftKey: false, preventDefault: jest.fn() };

    CardInteractions.startGroupDrag({ state: {}, ctrl }, e, c1);
    // 按下即整个拖动集合都挂 .dragging（否则非主贴纸的 drop-shadow 会每帧重栅格化）
    expect(c1.classList.contains('dragging')).toBe(true);
    expect(c2.classList.contains('dragging')).toBe(true);

    const move = new Event('pointermove');
    move.clientX = 200; move.clientY = 100;
    document.dispatchEvent(move);
    // 非主贴纸也拿到同一批位移
    expect(c2.style.getPropertyValue('--tw-drag-x')).toBe('100px');

    const up = new Event('pointerup');
    document.dispatchEvent(up);
    expect(c1.classList.contains('dragging')).toBe(false);
    expect(c2.classList.contains('dragging')).toBe(false);
    expect(c1.style.willChange).toBe('');
    expect(c2.style.willChange).toBe('');
    expect(c2.style.left).toBe('150px');   // 50 + 100
  });

  // 【对齐 Excalidraw】卡片拖拽只认起始 pointerId：第二指 move 不驱动、第二指 up 不掐断
  test('拖拽只认起始 pointerId：第二指 move 不移动、第二指 up 不结束拖拽', () => {
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'n3';
    card.style.left = '10px';
    card.style.top = '20px';
    const ctrl = makeCtrl(card);
    const e = { clientX: 100, clientY: 100, pointerId: 1, target: card, shiftKey: false, preventDefault: jest.fn() };
    CardInteractions.startGroupDrag({ state: {}, ctrl }, e, card);

    const m2 = new Event('pointermove'); m2.pointerId = 2; m2.clientX = 400; m2.clientY = 400;
    document.dispatchEvent(m2);
    expect(card.style.getPropertyValue('--tw-drag-x')).toBe('');   // 第二指不驱动

    const m1 = new Event('pointermove'); m1.pointerId = 1; m1.clientX = 200; m1.clientY = 100;
    document.dispatchEvent(m1);
    expect(card.style.getPropertyValue('--tw-drag-x')).toBe('100px');   // 起始指驱动

    const u2 = new Event('pointerup'); u2.pointerId = 2;
    document.dispatchEvent(u2);
    expect(card.style.left).toBe('10px');                              // 第二指抬起不提交
    expect(typeof ctrl._cardGestureCancel).toBe('function');           // 拖拽仍在进行

    const u1 = new Event('pointerup'); u1.pointerId = 1;
    document.dispatchEvent(u1);
    expect(card.style.left).toBe('110px');                             // 起始指抬起才提交
    expect(ctrl._cardGestureCancel).toBeNull();
  });

  test('_cardGestureCancel：第二指落空白/捏合取消时，提交当前位置并清空句柄', () => {
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'n4';
    card.style.left = '10px';
    card.style.top = '20px';
    const ctrl = makeCtrl(card);
    const e = { clientX: 100, clientY: 100, pointerId: 1, target: card, shiftKey: false, preventDefault: jest.fn() };
    CardInteractions.startGroupDrag({ state: {}, ctrl }, e, card);

    const m1 = new Event('pointermove'); m1.pointerId = 1; m1.clientX = 200; m1.clientY = 100;
    document.dispatchEvent(m1);
    expect(card.style.getPropertyValue('--tw-drag-x')).toBe('100px');

    ctrl._cardGestureCancel();   // 让位给捏合：当前位置定住，不回弹
    expect(card.style.left).toBe('110px');
    expect(card.style.getPropertyValue('--tw-drag-x')).toBe('');
    expect(ctrl._cardGestureCancel).toBeNull();
  });

  test('makeDraggable：抓手/空格态下不在卡片上起拖拽（让位画布平移）', () => {
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'n5';
    const ctrl = makeCtrl(card);
    ctrl._hand = { state: { handTool: true } };
    CardInteractions.makeDraggable({ state: {}, ctrl }, card);
    card.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(ctrl._cardGestureCancel).toBeUndefined();   // 未起拖拽（让位给画布平移）
  });
});

describe('选中态 .selected 类（贴纸金色描边 A 的触发点）', () => {
  function mkCtrl(initial) {
    return { _selected: new Set(initial || []), _blurInput: jest.fn(), _updateSelBar: jest.fn() };
  }

  test('selectOnly：选中新贴纸加 .selected，旧选中移除', () => {
    const a = document.createElement('div'); a.className = 'bm-sticker'; a.classList.add('selected');
    const b = document.createElement('div'); b.className = 'bm-sticker';
    const ctrl = mkCtrl([a]);
    CardInteractions.selectOnly({ state: {}, ctrl }, b);
    expect(a.classList.contains('selected')).toBe(false);
    expect(b.classList.contains('selected')).toBe(true);
    expect(ctrl._selected.has(b)).toBe(true);
    expect(ctrl._selected.has(a)).toBe(false);
    expect(ctrl._updateSelBar).toHaveBeenCalled();
  });

  test('toggleSelect：再次点同一贴纸 → 取消选中，.selected 移除', () => {
    const a = document.createElement('div'); a.className = 'bm-sticker';
    const ctrl = mkCtrl();
    CardInteractions.toggleSelect({ state: {}, ctrl }, a);
    expect(a.classList.contains('selected')).toBe(true);
    CardInteractions.toggleSelect({ state: {}, ctrl }, a);
    expect(a.classList.contains('selected')).toBe(false);
  });
});

describe('编辑输入 · 组字期间也要字号自适应（「不够及时」的根因）', () => {
  function mkCard() {
    const card = document.createElement('div');
    card.dataset.id = 'n1';
    const text = document.createElement('div');
    text.className = 'tw-card-text';
    text.textContent = '你好';
    text.innerText = '你好';   // jsdom 未实现 innerText，这里补一个可读值供被测代码使用
    card.appendChild(text);
    return card;
  }
  function mkCtrl() {
    return { _notes: [], _scheduleSave: jest.fn(), _enforceEditLimit: jest.fn() };
  }

  test('isComposing=true（中文组字中）→ 不截断/不写模型，但 fitCardText 仍执行', () => {
    setText.mockClear();
    fitCardText.mockClear();
    const c = mkCtrl();
    CardInteractions._handleEditInput(c, mkCard(), { isComposing: true });
    expect(fitCardText).toHaveBeenCalledTimes(1);
    expect(setText).not.toHaveBeenCalled();
    expect(c._scheduleSave).toHaveBeenCalled();
  });

  test('isComposing=false → 写模型 + fitCardText', () => {
    setText.mockClear();
    fitCardText.mockClear();
    const c = mkCtrl();
    CardInteractions._handleEditInput(c, mkCard(), { isComposing: false });
    expect(setText).toHaveBeenCalled();
    expect(fitCardText).toHaveBeenCalledTimes(1);
  });
});

describe('字号自适应的挂钩点（粘贴 / 退出编辑）不被误删', () => {
  function mkCard2() {
    const card = document.createElement('div');
    card.dataset.id = 'n1';
    const text = document.createElement('div');
    text.className = 'tw-card-text';
    text.textContent = '你好';
    text.innerText = '你好';
    card.appendChild(text);
    return card;
  }

  test('粘贴后立即自适应（兜底 execCommand 不派发 input 的环境）', () => {
    fitCardText.mockClear();
    const oldExec = document.execCommand;
    const exec = jest.fn();
    document.execCommand = exec;
    try {
      CardInteractions._handleEditPaste({}, mkCard2(), {
        preventDefault: jest.fn(),
        clipboardData: { getData: () => '粘贴内容' },
      });
    } finally {
      document.execCommand = oldExec;
    }
    expect(exec).toHaveBeenCalled();
    expect(fitCardText).toHaveBeenCalledTimes(1);
  });

  test('退出编辑后自适应一次（兜住最后一次输入 / 组字收尾的布局变化）', () => {
    fitCardText.mockClear();
    setText.mockClear();
    const card = mkCard2();
    card.classList.add('editing');
    const text = card.querySelector('.tw-card-text');
    text.setAttribute('contenteditable', 'true');
    card._editHandlers = { onInput() {}, onKey() {}, onPaste() {} };
    const ctrl = { _notes: [], _editingId: 'n1', _scheduleSave: jest.fn(), _invalidateGeo: jest.fn() };

    CardInteractions.exitEdit({ state: {}, ctrl }, card);

    expect(fitCardText).toHaveBeenCalledTimes(1);
    expect(card.classList.contains('editing')).toBe(false);
    expect(text.hasAttribute('contenteditable')).toBe(false);
  });
});

describe('框选边缘自动平移：步长随深度渐变（防「画布跳走」）', () => {
  const vp = { left: 0, top: 0, width: 1000, height: 800 };

  test('不在边缘区 → null（完全不平移）', () => {
    expect(CardInteractions.marqueeEdgeStep(500, 400, vp, 48, 14)).toBeNull();
  });

  test('刚跨入边缘区 → 最小步长 1（不再"瞬间全速"）', () => {
    // 右侧：lx=953，距右边缘 47px（边缘区 48）
    expect(CardInteractions.marqueeEdgeStep(953, 400, vp, 48, 14)).toEqual({ dx: -1, dy: 0, step: 1 });
  });

  test('贴到边缘 → 步长达到上限', () => {
    const s = CardInteractions.marqueeEdgeStep(1000, 400, vp, 48, 14);
    expect(s.dx).toBe(-1);
    expect(s.step).toBe(14);
  });

  test('越靠边越快（单调不减，且不超过上限）', () => {
    const near = CardInteractions.marqueeEdgeStep(960, 400, vp, 48, 14).step;
    const nearer = CardInteractions.marqueeEdgeStep(990, 400, vp, 48, 14).step;
    expect(near).toBeGreaterThanOrEqual(1);
    expect(nearer).toBeGreaterThanOrEqual(near);
    expect(nearer).toBeLessThanOrEqual(14);
  });
});

describe('框选贴边自动平移：按时间积分（防低帧率越卡越慢）', () => {
  const vp = { left: 0, top: 0, width: 1000, height: 800 };
  const MAX_SPEED = 900;   // px/s

  test('传入 dtMs 时按速度×时间积分：帧时间翻倍则位移翻倍', () => {
    const a = CardInteractions.marqueeEdgeStep(1000, 400, vp, 48, MAX_SPEED, 16.67);
    const b = CardInteractions.marqueeEdgeStep(1000, 400, vp, 48, MAX_SPEED, 33.34);
    expect(a.dx).toBe(-1);
    expect(a.step).toBeCloseTo(15, 1);
    expect(b.step).toBeCloseTo(a.step * 2, 1);
  });

  test('dtMs clamp 到 50ms：切后台回来不瞬移', () => {
    const s = CardInteractions.marqueeEdgeStep(1000, 400, vp, 48, MAX_SPEED, 2000);
    expect(s.step).toBeCloseTo(MAX_SPEED * 0.05, 4);
  });

  test('仍保持深度渐变：刚跨入边缘区速度远低于贴边', () => {
    const near = CardInteractions.marqueeEdgeStep(953, 400, vp, 48, MAX_SPEED, 16.67).step;
    const edge = CardInteractions.marqueeEdgeStep(1000, 400, vp, 48, MAX_SPEED, 16.67).step;
    expect(near).toBeGreaterThan(0);
    expect(near).toBeLessThan(edge * 0.1);
  });

  test('startMarquee 贴边平移用 rAF 时间戳 + silent 帧，松手补一次 UI 同步与保存', () => {
    const canvas = document.createElement('div');
    const root = document.createElement('div');
    root.appendChild(canvas);
    document.body.appendChild(root);
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 });
    root.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 800 });

    const setCanvasOffset = jest.fn();
    const syncZoomUI = jest.fn(), scheduleSave = jest.fn(), selectInRect = jest.fn();
    const ctrl = {
      _canvas: canvas, _marquee: null, _marqueeRect: null, _marqueeCancelled: false,
      _setCanvasOffset: setCanvasOffset, _syncZoomUI: syncZoomUI, _scheduleSave: scheduleSave,
      _countInRect: () => 3, _selectInRect: selectInRect, _updateSelBox: jest.fn(),
    };
    const ctx = { state: {}, ctrl };
    const rafQueue = [];
    global.requestAnimationFrame = (cb) => { rafQueue.push(cb); return rafQueue.length; };
    global.cancelAnimationFrame = () => {};
    const flush = (ts) => { const q = rafQueue.splice(0); q.forEach((cb) => cb(ts)); };

    // 起点在右侧贴边：lx=1000（宽 1000）
    CardInteractions.startMarquee(ctx, { clientX: 1000, clientY: 400 }, false);
    // move 排一个 tick；第 1 帧 dt 默认 16.67
    document.dispatchEvent(Object.assign(new Event('pointermove'), { clientX: 1000, clientY: 400 }));
    flush(1000);
    expect(setCanvasOffset).toHaveBeenCalledTimes(1);
    expect(setCanvasOffset.mock.calls[0][2]).toEqual({ silent: true });
    // 第 2 帧 dt=32ms → 位移约为第 1 帧的 2 倍
    flush(1032);
    expect(setCanvasOffset).toHaveBeenCalledTimes(2);
    const d1 = setCanvasOffset.mock.calls[0][1] - 0;
    const d2 = setCanvasOffset.mock.calls[1][1] - setCanvasOffset.mock.calls[0][1];
    expect(d2).toBeCloseTo(d1 * 1.92, 1);
    expect(syncZoomUI).not.toHaveBeenCalled();
    expect(scheduleSave).not.toHaveBeenCalled();

    document.dispatchEvent(Object.assign(new Event('pointerup'), { clientX: 1000, clientY: 400 }));
    expect(syncZoomUI).toHaveBeenCalledTimes(1);
    expect(scheduleSave).toHaveBeenCalledTimes(1);
    expect(selectInRect).toHaveBeenCalledTimes(1);
    root.remove();
  });
});

describe('框选松手后不自动平移画布（保持原位，彻底消除松手移动）', () => {
  function mkRevealCtx(geo) {
    const canvas = document.createElement('div');
    Object.defineProperty(canvas, 'clientWidth', { value: 1000 });
    Object.defineProperty(canvas, 'clientHeight', { value: 800 });
    const card = document.createElement('div');
    card.dataset.id = 'n1';
    const ctrl = {
      _selected: new Set([card]),
      _canvas: canvas,
      _geo: { get: (id) => (id === 'n1' ? geo : null) },
      _setCanvasOffset: jest.fn(),
      _updateSelBar: jest.fn(),
    };
    return { state: {}, ctrl };
  }

  test('选区在视口内 → 完全不平移', () => {
    const ctx = mkRevealCtx({ x: 100, y: 100, w: 200, h: 100 });
    CardInteractions.revealSelection(ctx);
    expect(ctx.ctrl._setCanvasOffset).not.toHaveBeenCalled();
    expect(ctx.ctrl._updateSelBar).toHaveBeenCalled();   // 仍刷新选区工具条
  });

  test('选区超出右边界 → 也完全不平移（不再拉回、不再居中）', () => {
    const ctx = mkRevealCtx({ x: 1200, y: 100, w: 340, h: 100 });
    CardInteractions.revealSelection(ctx);
    expect(ctx.ctrl._setCanvasOffset).not.toHaveBeenCalled();
    expect(ctx.ctrl._updateSelBar).toHaveBeenCalled();
  });
});

// ── 双击进入编辑：原生 dblclick 被 startGroupDrag 的 preventDefault 抑制，须手动判定 ──
// 现象：普通模式双击进不去编辑，但开抓手工具后（早退、无 preventDefault）反而能 → 说明
// 双击编辑长期靠被吞掉的原生 dblclick 兜底，普通模式下彻底失效。
describe('双击进入编辑（绕开被抑制的原生 dblclick）', () => {
  test('cardDoubleTapHit：两次快速命中=双击；消费后重置；不同卡片 id 不配对', () => {
    const ctrl = { _lastCardTap: null };
    expect(CardInteractions.cardDoubleTapHit(ctrl, 'a')).toBe(false);   // 第一次 = 单击
    expect(CardInteractions.cardDoubleTapHit(ctrl, 'a')).toBe(true);    // 350ms 内第二次 = 双击
    expect(ctrl._lastCardTap).toBeNull();                              // 命中后已消费
    expect(CardInteractions.cardDoubleTapHit(ctrl, 'a')).toBe(false);   // 消费后下一次重新计数（单击）
    expect(CardInteractions.cardDoubleTapHit(ctrl, 'b')).toBe(false);   // 紧接刚点过 a，但 id 不同 → 不匹配（last.id='a'!='b'）
    expect(CardInteractions.cardDoubleTapHit(ctrl, 'b')).toBe(true);    // 同样的 b 再点一次（窗口内）= 双击
  });

  function makeEditCtrl(card) {
    const canvas = document.createElement('div');
    canvas.setPointerCapture = jest.fn();
    canvas.releasePointerCapture = jest.fn();
    canvas.hasPointerCapture = jest.fn(() => false);
    return {
      _mode: 'notes',
      _canvas: canvas,
      _hand: { state: { handTool: false, spaceDown: false } },   // 普通模式：走手动双击判定
      _selected: new Set(),
      _materialMarket: null,
      _linkLayer: null,
      _undoStack: { push: jest.fn() },
      _scheduleRenderLinks: jest.fn(),
      _measureCard: jest.fn(),
      _scheduleSave: jest.fn(),
      _scheduleCull: jest.fn(),
      _selectOnly: jest.fn(),
      _toggleSelect: jest.fn(),
      _pinOnly: jest.fn(),
      _enterEdit: jest.fn(),
    };
  }

  function pointerDown(target, id) {
    const e = new Event('pointerdown', { bubbles: true });
    e.clientX = 0; e.clientY = 0; e.pointerId = 1; e.pointerType = 'mouse'; e.button = 0;
    e.shiftKey = false; e.preventDefault = jest.fn(); e.target = target; e.currentTarget = target;
    target.dispatchEvent(e);
  }

  test('普通模式：双击卡片进入编辑，且第二次 pointerdown 不再起拖拽', () => {
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'n1';
    const ctrl = makeEditCtrl(card);
    const ctx = { state: {}, ctrl };
    CardInteractions.makeDraggable(ctx, card);
    CardInteractions.bindEdit(ctx, card);

    // 第一次 pointerdown：普通模式 → 起拖拽（startGroupDrag），随后 pointerup 正常收尾
    pointerDown(card, 'n1');
    expect(ctrl._enterEdit).not.toHaveBeenCalled();   // 单击不应进编辑
    const up = new Event('pointerup');
    up.pointerId = 1; document.dispatchEvent(up);

    // 第二次 pointerdown（同一毫秒，<350ms）：手动判定为双击 → 进编辑，不再拖拽
    pointerDown(card, 'n1');
    expect(ctrl._enterEdit).toHaveBeenCalledTimes(1);
    expect(ctrl._enterEdit).toHaveBeenCalledWith(card);
  });

  test('普通模式：单次点击（无第二次）不进编辑', () => {
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'n1';
    const ctrl = makeEditCtrl(card);
    CardInteractions.makeDraggable({ state: {}, ctrl }, card);
    CardInteractions.bindEdit({ state: {}, ctrl }, card);
    pointerDown(card, 'n1');
    const up = new Event('pointerup'); up.pointerId = 1; document.dispatchEvent(up);
    expect(ctrl._enterEdit).not.toHaveBeenCalled();
  });

  test('抓手态：原生 dblclick 仍生效，手动判定不被调用（路径对照）', () => {
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'n1';
    const ctrl = makeEditCtrl(card);
    ctrl._hand = { state: { handTool: true, spaceDown: false } };   // 抓手态：onDown 早退
    CardInteractions.makeDraggable({ state: {}, ctrl }, card);
    CardInteractions.bindEdit({ state: {}, ctrl }, card);
    // 在抓手态下，onDown 早退 → 不会写 _lastCardTap；模拟一次 pointerdown 后该字段仍为空
    pointerDown(card, 'n1');
    expect(ctrl._lastCardTap).toBeUndefined();   // 证明手动判定路径未被执行（让位给原生 dblclick）
  });
});

// 旋转手柄双击归零：必须走手动判定
// —— pointerdown 里的 setPointerCapture 会把后续 pointer 事件的 target 定向到 canvas，
//    而 dblclick 由 pointer 事件序列合成，导致 handle 上的原生 dblclick 永不触发。
//    实测（Chromium）：仅 preventDefault 时 dblclick=1；加 setPointerCapture 后 dblclick=0。
describe('旋转手柄双击归零（原生 dblclick 被 setPointerCapture 吞掉的回归）', () => {
  function makeRotCtrl(card, calls) {
    const canvas = document.createElement('div');
    canvas.setPointerCapture = () => {};
    canvas.releasePointerCapture = () => {};
    canvas.hasPointerCapture = () => false;
    return {
      _canvas: canvas,
      _zTop: 1,
      _applyRot: (c, d) => { calls.push(d); card.dataset.rot = String(d); },
      _measureCard: () => {},
      _scheduleRenderLinks: () => {},
      _scheduleSave: () => {},
      _applyKnobSize: () => {},
      _cardGestureCancel: null,
      _cards: new Map(),
    };
  }

  function fireDown(handle, x = 40, y = 40) {
    const e = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(e, 'pointerId', { value: 1 });
    handle.dispatchEvent(e);
  }

  it('两次 pointerdown 间隔 <320ms → 归零（rot=0）', () => {
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'c1';
    card.dataset.rot = '-7.00';
    document.body.appendChild(card);

    const calls = [];
    const ctrl = makeRotCtrl(card, calls);
    CardInteractions.makeRotatable({ state: {}, ctrl }, card);

    const handle = card.querySelector('.tw-card-rotate');
    expect(handle).not.toBeNull();

    fireDown(handle);
    fireDown(handle);          // 立即第二次 → 双击语义

    expect(calls).toContain(0);           // 归零被调用
    expect(card.dataset.rot).toBe('0');   // 角度回到 0
  });

  it('双击 A 的手柄只归零 A，不影响 B（双卡隔离）', () => {
    // ctrl._applyRot 用与 CardViewManager.applyRot 相同的语义：按 dataset.id 命中单篇文档
    const notes = [
      { id: 'a', rot: -10 },
      { id: 'b', rot: -20 },
    ];
    const cardA = document.createElement('div');
    cardA.className = 'tw-card'; cardA.dataset.id = 'a'; cardA.dataset.rot = '-10';
    const cardB = document.createElement('div');
    cardB.className = 'tw-card'; cardB.dataset.id = 'b'; cardB.dataset.rot = '-20';
    document.body.appendChild(cardA); document.body.appendChild(cardB);

    const ctrl = {
      _canvas: (() => { const c = document.createElement('div'); c.setPointerCapture = () => {}; c.releasePointerCapture = () => {}; c.hasPointerCapture = () => false; return c; })(),
      _zTop: 1,
      _notes: notes,
      _applyRot: (c, d) => {
        const id = c && c.dataset && c.dataset.id;
        ctrl._notes = ctrl._notes.map((n) => (n.id === id ? Object.assign({}, n, { rot: d }) : n));
        c.dataset.rot = String(d);
        return d;
      },
      _measureCard: () => {}, _scheduleRenderLinks: () => {}, _scheduleSave: () => {},
      _applyKnobSize: () => {}, _cardGestureCancel: null,
    };

    CardInteractions.makeRotatable({ state: {}, ctrl }, cardA);
    CardInteractions.makeRotatable({ state: {}, ctrl }, cardB);

    const hA = cardA.querySelector('.tw-card-rotate');
    fireDown(hA); fireDown(hA);   // 双击 A

    expect(ctrl._notes.find((n) => n.id === 'a').rot).toBe(0);     // A 归零
    expect(ctrl._notes.find((n) => n.id === 'b').rot).toBe(-20);   // B 必须保持原角度
    expect(cardB.dataset.rot).toBe('-20');
  });

  // setPointerCapture 让 dblclick 的 target 变成 canvas → 绕过 makeCanvasDraggable 的守卫
  // （守卫用 e.target.closest('.tw-card, button, .tw-card-resize, input, textarea') 判定，
  //  既漏了 .tw-card-rotate，又因 target 已是 canvas 而根本匹配不到卡片）
  // → 每次双击手柄都会连带触发 _recenterNotes，把全部便签归位到视野中心。
  it('双击手柄后，泄漏到画布的 dblclick 被拦截（不触发归位）', () => {
    const root = document.createElement('div');
    const canvas = document.createElement('div');
    const card = document.createElement('div');
    card.className = 'tw-card'; card.dataset.id = 'c3'; card.dataset.rot = '12';
    root.appendChild(canvas); root.appendChild(card);
    document.body.appendChild(root);

    let recenter = 0;
    const ctrl = makeRotCtrl(card, []);
    ctrl._el = root;
    ctrl._canvas = canvas;
    ctrl._recenterNotes = () => { recenter++; };

    // 复刻 makeCanvasDraggable 的双击守卫（冒泡阶段）
    root.addEventListener('dblclick', (e) => {
      if (e.target.closest('.tw-card, button, .tw-card-resize, input, textarea')) return;
      recenter++;
    });

    CardInteractions.makeRotatable({ state: {}, ctrl }, card);
    const handle = card.querySelector('.tw-card-rotate');
    fireDown(handle);
    fireDown(handle);            // 手柄的双击归零

    // 浏览器随后合成的 dblclick：target 已被 setPointerCapture 重定向到 canvas
    canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));

    expect(recenter).toBe(0);    // 被捕获阶段吞掉，画布不再响应
  });

  it('对照组：非手柄触发的画布 dblclick 仍然归位（拦截不是永久的）', () => {
    const root = document.createElement('div');
    const canvas = document.createElement('div');
    const card = document.createElement('div');
    card.className = 'tw-card'; card.dataset.id = 'c4';
    root.appendChild(canvas); root.appendChild(card);
    document.body.appendChild(root);

    let recenter = 0;
    const ctrl = makeRotCtrl(card, []);
    ctrl._el = root;
    ctrl._canvas = canvas;
    ctrl._recenterNotes = () => { recenter++; };
    root.addEventListener('dblclick', (e) => {
      if (e.target.closest('.tw-card, button, .tw-card-resize, input, textarea')) return;
      recenter++;
    });

    CardInteractions.makeRotatable({ state: {}, ctrl }, card);

    // 未发生手柄双击：直接双击画布空白 → 应正常归位
    canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));

    expect(recenter).toBe(1);
  });

  it('两次 pointerdown 间隔 >320ms → 不归零（单击/慢点两次不该触发）', () => {
    jest.useFakeTimers();
    try {
      const card = document.createElement('div');
      card.className = 'tw-card';
      card.dataset.id = 'c2';
      card.dataset.rot = '-7.00';
      document.body.appendChild(card);

      const calls = [];
      const ctrl = makeRotCtrl(card, calls);
      CardInteractions.makeRotatable({ state: {}, ctrl }, card);
      const handle = card.querySelector('.tw-card-rotate');

      fireDown(handle);
      jest.advanceTimersByTime(500);   // 超过 320ms
      fireDown(handle);

      expect(calls).not.toContain(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

// 缩放圆点双击复位：与旋转手柄同一个坑 —— setPointerCapture 吞掉原生 dblclick。
describe('缩放复位：双击圆点 + 常驻百分比胶囊', () => {
  function makeZoomCtrl(calls) {
    const canvas = document.createElement('div');
    canvas.setPointerCapture = () => {};
    canvas.releasePointerCapture = () => {};
    canvas.hasPointerCapture = () => false;
    return {
      _mode: 'notes',
      _canvas: canvas,
      _zTop: 1,
      _clampZoom: (z) => Math.min(2, Math.max(0.5, Number(z) || 1)),
      _applyZoom: (c, z) => { calls.push(z); c.dataset.zoom = String(z); return z; },
      _measureCard: jest.fn(),
      _scheduleRenderLinks: jest.fn(),
      _scheduleSave: jest.fn(),
      _cardGestureCancel: null,
    };
  }

  function fireDown(handle, x = 40, y = 40) {
    const e = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(e, 'pointerId', { value: 1 });
    handle.dispatchEvent(e);
  }
  function fireMove(x, y) {
    const e = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(e, 'pointerId', { value: 1 });
    document.dispatchEvent(e);
  }
  function fireUp() {
    const e = new MouseEvent('pointerup', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'pointerId', { value: 1 });
    document.dispatchEvent(e);
  }

  it('两次 pointerdown 间隔 <320ms → 缩放到 1（100%）', () => {
    const card = document.createElement('div');
    card.className = 'tw-card selected';
    card.dataset.id = 'r1';
    card.dataset.zoom = '1.75';
    document.body.appendChild(card);

    const calls = [];
    const ctrl = makeZoomCtrl(calls);
    CardInteractions.makeResizable({ state: {}, ctrl }, card);
    const handle = card.querySelector('.tw-card-resize');

    fireDown(handle);
    fireDown(handle);          // 立即第二次 → 双击语义

    expect(calls).toContain(1);
    expect(card.dataset.zoom).toBe('1');
  });

  it('双击 A 的圆点只复位 A，不影响 B（双卡隔离）', () => {
    const notes = [
      { id: 'a', zoom: 1.6 },
      { id: 'b', zoom: 1.2 },
    ];
    const cardA = document.createElement('div');
    cardA.className = 'tw-card'; cardA.dataset.id = 'a'; cardA.dataset.zoom = '1.6';
    const cardB = document.createElement('div');
    cardB.className = 'tw-card'; cardB.dataset.id = 'b'; cardB.dataset.zoom = '1.2';
    document.body.appendChild(cardA); document.body.appendChild(cardB);

    const ctrl = makeZoomCtrl([]);
    ctrl._notes = notes;
    ctrl._applyZoom = (c, z) => {
      const id = c && c.dataset && c.dataset.id;
      ctrl._notes = ctrl._notes.map((n) => (n.id === id ? Object.assign({}, n, { zoom: z }) : n));
      c.dataset.zoom = String(z);
      return z;
    };

    CardInteractions.makeResizable({ state: {}, ctrl }, cardA);
    CardInteractions.makeResizable({ state: {}, ctrl }, cardB);
    const hA = cardA.querySelector('.tw-card-resize');

    fireDown(hA); fireDown(hA);   // 双击 A

    expect(ctrl._notes.find((n) => n.id === 'a').zoom).toBe(1);
    expect(ctrl._notes.find((n) => n.id === 'b').zoom).toBe(1.2);
    expect(cardB.dataset.zoom).toBe('1.2');
  });

  it('第一次拖拽后紧接着再按下，不误判双击', () => {
    const card = document.createElement('div');
    card.className = 'tw-card selected';
    card.dataset.id = 'r2';
    card.dataset.zoom = '1.5';
    document.body.appendChild(card);

    const calls = [];
    const ctrl = makeZoomCtrl(calls);
    CardInteractions.makeResizable({ state: {}, ctrl }, card);
    const handle = card.querySelector('.tw-card-resize');

    fireDown(handle, 40, 40);
    fireMove(60, 60);          // 位移 40px → 这是一次拖拽，不是点击
    fireUp();
    fireDown(handle, 60, 60);  // 拖完立刻再按下，不应复位
    fireUp();

    expect(calls).not.toContain(1);
  });

  it('双击圆点后泄漏到画布的 dblclick 被拦截（不触发全卡归位）', () => {
    const root = document.createElement('div');
    const canvas = document.createElement('div');
    const card = document.createElement('div');
    card.className = 'tw-card'; card.dataset.id = 'r3'; card.dataset.zoom = '1.4';
    root.appendChild(canvas); root.appendChild(card);
    document.body.appendChild(root);

    let recenter = 0;
    const ctrl = makeZoomCtrl([]);
    ctrl._el = root;
    ctrl._canvas = canvas;
    root.addEventListener('dblclick', (e) => {
      if (e.target.closest('.tw-card, button, .tw-card-resize, input, textarea')) return;
      recenter++;
    });

    CardInteractions.makeResizable({ state: {}, ctrl }, card);
    const handle = card.querySelector('.tw-card-resize');
    fireDown(handle);
    fireDown(handle);          // 手柄双击复位

    // 浏览器随后合成的 dblclick：target 已被 setPointerCapture 重定向到 canvas
    canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    expect(recenter).toBe(0);

    root.remove();
  });

  it('两次 pointerdown 间隔 >320ms → 不复位', () => {
    jest.useFakeTimers();
    try {
      const card = document.createElement('div');
      card.className = 'tw-card selected';
      card.dataset.id = 'r4';
      card.dataset.zoom = '1.4';
      document.body.appendChild(card);

      const calls = [];
      const ctrl = makeZoomCtrl(calls);
      CardInteractions.makeResizable({ state: {}, ctrl }, card);
      const handle = card.querySelector('.tw-card-resize');

      fireDown(handle);
      fireUp();
      jest.advanceTimersByTime(500);   // 超过 320ms
      fireDown(handle);
      fireUp();

      expect(calls).not.toContain(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('非 100% → 卡片打标且胶囊可交互；100% → 不打标且不可交互', () => {
    const zoomed = document.createElement('div');
    zoomed.className = 'tw-card selected';
    zoomed.dataset.zoom = '1.35';
    const normal = document.createElement('div');
    normal.className = 'tw-card selected';
    normal.dataset.zoom = '1';
    document.body.appendChild(zoomed); document.body.appendChild(normal);

    const ctrl = makeZoomCtrl([]);
    CardInteractions.makeResizable({ state: {}, ctrl }, zoomed);
    CardInteractions.makeResizable({ state: {}, ctrl }, normal);

    const pctZoomed = zoomed.querySelector('.tw-card-resize-pct');
    const pctNormal = normal.querySelector('.tw-card-resize-pct');

    expect(zoomed.classList.contains('tw-card-resized')).toBe(true);
    expect(pctZoomed.getAttribute('aria-hidden')).toBe('false');
    expect(pctZoomed.tabIndex).toBe(0);
    expect(pctZoomed.textContent).toBe('135%');

    expect(normal.classList.contains('tw-card-resized')).toBe(false);
    expect(pctNormal.getAttribute('aria-hidden')).toBe('true');
    expect(pctNormal.tabIndex).toBe(-1);
  });

  it('单击胶囊复位 100%，且不启动缩放拖拽', () => {
    const card = document.createElement('div');
    card.className = 'tw-card selected';
    card.dataset.zoom = '1.6';
    document.body.appendChild(card);

    const calls = [];
    const ctrl = makeZoomCtrl(calls);
    CardInteractions.makeResizable({ state: {}, ctrl }, card);
    const pct = card.querySelector('.tw-card-resize-pct');

    const ev = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
    Object.defineProperty(ev, 'pointerId', { value: 1 });
    pct.dispatchEvent(ev);

    expect(calls).toContain(1);
    expect(card.dataset.zoom).toBe('1');
    expect(card.classList.contains('is-resizing')).toBe(false);
    expect(card.classList.contains('tw-card-resized')).toBe(false);
    expect(ctrl._measureCard).toHaveBeenCalledWith(card);
    expect(ctrl._scheduleRenderLinks).toHaveBeenCalled();
    expect(ctrl._scheduleSave).toHaveBeenCalled();
  });

  it('键盘 Enter / Space 复位 100%', () => {
    const card = document.createElement('div');
    card.className = 'tw-card selected';
    card.dataset.zoom = '1.8';
    document.body.appendChild(card);

    const calls = [];
    const ctrl = makeZoomCtrl(calls);
    CardInteractions.makeResizable({ state: {}, ctrl }, card);
    const pct = card.querySelector('.tw-card-resize-pct');

    ['Enter', ' '].forEach((key) => {
      pct.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });

    expect(calls.filter((z) => z === 1).length).toBe(2);
    expect(card.dataset.zoom).toBe('1');
  });

  it('旋转卡片沿纸面右下拖拽：用局部位移与布局宽度，不用 AABB', () => {
    const card = document.createElement('div');
    card.className = 'tw-card selected';
    card.dataset.id = 'r5';
    card.dataset.zoom = '1';
    card.dataset.rot = '-45';
    Object.defineProperty(card, 'offsetWidth', { value: 340, configurable: true });
    // 旋转后的 AABB 宽度故意给大：若代码回退到它，结果会明显偏小
    card.getBoundingClientRect = () => ({ width: 600, height: 500, left: 0, top: 0, right: 600, bottom: 500 });
    document.body.appendChild(card);

    const ctrl = makeZoomCtrl([]);
    ctrl._canvasOffset = { scale: 1 };
    CardInteractions.makeResizable({ state: {}, ctrl }, card);
    const handle = card.querySelector('.tw-card-resize');

    fireDown(handle, 100, 100);
    fireMove(200, 200);   // 屏幕对角 141px → 卡片局部对角 141px
    fireUp();

    // (340 + 141.42) / 340 = 1.4159；AABB 基准会是 1.2357，未投影屏幕位移会是 1.588
    expect(Number(card.dataset.zoom)).toBeCloseTo(1.416, 2);
  });

  it('画布放大 2× 时拖拽基准同步放大，灵敏度不翻倍', () => {
    const card = document.createElement('div');
    card.className = 'tw-card selected';
    card.dataset.id = 'r8';
    card.dataset.zoom = '1';
    card.dataset.rot = '0';
    Object.defineProperty(card, 'offsetWidth', { value: 340, configurable: true });
    document.body.appendChild(card);

    const ctrl = makeZoomCtrl([]);
    const cv = globalThis.CanvasViewport;
    const originalScale = cv.getScale;
    cv.getScale = () => 2;   // 本套件默认桩为 1，这里模拟画布放大 2×
    try {
      CardInteractions.makeResizable({ state: {}, ctrl }, card);
      const handle = card.querySelector('.tw-card-resize');

      fireDown(handle, 100, 100);
      fireMove(168, 100);   // 屏幕 68px = 卡片局部 34px；基准应为 340×2=680
      fireUp();
    } finally {
      cv.getScale = originalScale;
    }

    expect(Number(card.dataset.zoom)).toBeCloseTo(1.1, 2);
  });

  it('旋转卡片上单击胶囊仍复位 100%，不误触拖拽', () => {
    const card = document.createElement('div');
    card.className = 'tw-card selected';
    card.dataset.id = 'r6';
    card.dataset.zoom = '1.6';
    card.dataset.rot = '30';
    document.body.appendChild(card);

    const calls = [];
    const ctrl = makeZoomCtrl(calls);
    CardInteractions.makeResizable({ state: {}, ctrl }, card);
    const pct = card.querySelector('.tw-card-resize-pct');

    const ev = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
    Object.defineProperty(ev, 'pointerId', { value: 1 });
    pct.dispatchEvent(ev);

    expect(calls).toContain(1);
    expect(card.dataset.zoom).toBe('1');
    expect(card.classList.contains('is-resizing')).toBe(false);
    expect(ctrl._measureCard).toHaveBeenCalledWith(card);
  });

  it('旋转卡片上双击白圆点仍复位 100%', () => {
    const card = document.createElement('div');
    card.className = 'tw-card selected';
    card.dataset.id = 'r7';
    card.dataset.zoom = '1.5';
    card.dataset.rot = '-30';
    document.body.appendChild(card);

    const calls = [];
    const ctrl = makeZoomCtrl(calls);
    CardInteractions.makeResizable({ state: {}, ctrl }, card);
    const handle = card.querySelector('.tw-card-resize');

    fireDown(handle);
    fireDown(handle);

    expect(calls).toContain(1);
    expect(card.dataset.zoom).toBe('1');
  });

  it('外部缩放（工具条 / 读档 / 撤销）通过 _twSyncResizePct 同步胶囊', () => {
    const card = document.createElement('div');
    card.className = 'tw-card selected';
    card.dataset.zoom = '1';
    document.body.appendChild(card);

    const ctrl = makeZoomCtrl([]);
    CardInteractions.makeResizable({ state: {}, ctrl }, card);
    const handle = card.querySelector('.tw-card-resize');
    const pct = card.querySelector('.tw-card-resize-pct');

    expect(typeof card._twSyncResizePct).toBe('function');
    expect(pct.textContent).toBe('100%');

    card._twSyncResizePct(1.5);
    expect(pct.textContent).toBe('150%');
    expect(card.classList.contains('tw-card-resized')).toBe(true);
    expect(pct.getAttribute('aria-hidden')).toBe('false');
    expect(handle.getAttribute('aria-valuenow')).toBe('150');

    card._twSyncResizePct(1);
    expect(pct.textContent).toBe('100%');
    expect(card.classList.contains('tw-card-resized')).toBe(false);
    expect(pct.getAttribute('aria-hidden')).toBe('true');
  });

  it('拖动中即使正好 100% 胶囊也可交互，松手后恢复隐藏', () => {
    const card = document.createElement('div');
    card.className = 'tw-card selected';
    card.dataset.zoom = '1';
    document.body.appendChild(card);

    const ctrl = makeZoomCtrl([]);
    CardInteractions.makeResizable({ state: {}, ctrl }, card);
    const handle = card.querySelector('.tw-card-resize');
    const pct = card.querySelector('.tw-card-resize-pct');

    expect(pct.getAttribute('aria-hidden')).toBe('true');
    expect(pct.tabIndex).toBe(-1);

    fireDown(handle, 40, 40);
    expect(card.classList.contains('is-resizing')).toBe(true);
    expect(pct.getAttribute('aria-hidden')).toBe('false');
    expect(pct.tabIndex).toBe(0);

    fireUp();
    expect(card.classList.contains('is-resizing')).toBe(false);
    expect(pct.getAttribute('aria-hidden')).toBe('true');
    expect(pct.tabIndex).toBe(-1);
  });

  it('单卡缩放接入对齐物体参考线，命中显示、松手清空', () => {
    const card = document.createElement('div');
    card.className = 'tw-card'; card.dataset.id = 'a'; card.dataset.zoom = '1';
    document.body.appendChild(card);
    const target = document.createElement('div');
    target.className = 'tw-card'; target.dataset.id = 'b';
    const ctrl = makeZoomCtrl([]);
    ctrl._state = { mountedCards: new Map([['b', target]]) };
    ctrl._geo = { get: (id) => id === 'a' ? { x: 0, y: 0, w: 180, h: 100 } : { x: 200, y: 0, w: 100, h: 100 } };
    ctrl._snapObjects = true;
    ctrl._showSnapGuides = jest.fn();
    ctrl._hideSnapGuides = jest.fn();
    CardInteractions.makeResizable({ state: {}, ctrl }, card);
    const handle = card.querySelector('.tw-card-resize');
    fireDown(handle, 40, 40);
    fireMove(70, 70);
    expect(ctrl._showSnapGuides).toHaveBeenCalled();
    expect(ctrl._showSnapGuides.mock.calls[ctrl._showSnapGuides.mock.calls.length - 1][0][0].axis).toBe('x');
    fireUp(70, 70);
    expect(ctrl._hideSnapGuides).toHaveBeenCalled();
  });
});

describe('选择出口：Cmd/Ctrl+A 与 Esc', () => {
  let ctrl = null;
  afterEach(() => {
    if (ctrl && ctrl._selKeyHandler) document.removeEventListener('keydown', ctrl._selKeyHandler);
    if (global.CanvasKeys) delete global.CanvasKeys;
    ctrl = null;
    document.body.innerHTML = '';
  });

  const setup = () => {
    const canvas = document.createElement('div');
    canvas.className = 'tw-canvas';
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 });
    document.body.appendChild(canvas);
    const cards = [1, 2].map((i) => {
      const c = document.createElement('div');
      c.className = 'tw-card';
      c.dataset.id = 'n' + i;
      canvas.appendChild(c);
      return c;
    });
    ctrl = {
      _canvas: canvas,
      _el: document.body,
      _mode: 'write',
      _selected: new Set(),
      _blurInput: jest.fn(),
      _syncPaperGlowSelection: jest.fn(),
      _updateSelBar: jest.fn(),
      _clearSelection: jest.fn(),
      _deleteSelected: jest.fn(),
    };
    ctrl._selectAll = () => CardInteractions.selectAll({ state: {}, ctrl });
    global.CanvasKeys = { bind: () => () => {} };
    CardInteractions.bindSelectionKeys({ state: {}, ctrl });
    return { cards, canvas };
  };

  test('Cmd+A 全选已挂载卡片并同步多选视觉与浮动条', () => {
    const { cards } = setup();
    const ev = new KeyboardEvent('keydown', { key: 'a', metaKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(ctrl._selected.size).toBe(2);
    cards.forEach((c) => expect(c.classList.contains('selected')).toBe(true));
    expect(ctrl._syncPaperGlowSelection).toHaveBeenCalledWith(cards, true);
    expect(ctrl._updateSelBar).toHaveBeenCalled();
    expect(ctrl._blurInput).toHaveBeenCalled();
  });

  test('Esc 清选区；光效面板开着时让位给面板自己的 Esc', () => {
    const { cards } = setup();
    cards.forEach((c) => ctrl._selected.add(c));
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(ctrl._clearSelection).toHaveBeenCalledTimes(1);

    ctrl._clearSelection.mockClear();
    ctrl._lightPanel = document.createElement('div');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(ctrl._clearSelection).not.toHaveBeenCalled();
  });

  test('A 卡编辑中、选中 B 后 Delete 仍能删 B（旧全局 editing 守卫回归）', () => {
    const { cards } = setup();
    cards[0].classList.add('editing');
    ctrl._selected.add(cards[1]);
    const ev = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true });
    document.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(ctrl._deleteSelected).toHaveBeenCalledTimes(1);
  });

  test('选中卡自身处于编辑态时 Delete 仍让位给文本编辑', () => {
    const { cards } = setup();
    cards[0].classList.add('editing');
    ctrl._selected.add(cards[0]);
    const ev = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true });
    document.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(ctrl._deleteSelected).not.toHaveBeenCalled();
  });

  test('点另一张卡正文会退出旧编辑态（捕获阶段）', () => {
    const root = document.createElement('div');
    const canvas = document.createElement('div');
    canvas.className = 'tw-canvas';
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
    root.appendChild(canvas);
    document.body.appendChild(root);
    const a = document.createElement('div');
    a.className = 'tw-card editing';
    canvas.appendChild(a);
    const b = document.createElement('div');
    b.className = 'tw-card';
    const text = document.createElement('div');
    text.className = 'tw-card-text';
    b.appendChild(text);
    canvas.appendChild(b);
    const c = {
      _el: root,
      _canvas: canvas,
      _mode: 'notes',
      _exitAllEdits: jest.fn(),
      _clearSelection: jest.fn(),
      _startMarquee: jest.fn(),
      _setLodDragging: jest.fn(),
      _scheduleSave: jest.fn(),
    };
    const savedGestures = global.CanvasGestures;
    global.CanvasGestures = {
      installSpaceHand: () => ({ state: {} }),
      installWheel: () => {},
      attach: () => () => {},
    };
    try {
      CardInteractions.makeCanvasDraggable({ state: {}, ctrl: c });
      text.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      expect(c._exitAllEdits).toHaveBeenCalledTimes(1);
    } finally {
      if (savedGestures === undefined) delete global.CanvasGestures;
      else global.CanvasGestures = savedGestures;
    }
  });

  test('选中别的卡时收掉规划卡表单焦点（Delete 不再被 isFromTextEntry 吞掉）', () => {
    const gp = document.createElement('div');
    gp.className = 'tw-card';
    gp.setAttribute('data-tw-goalplan', '1');
    const hint = document.createElement('textarea');
    gp.appendChild(hint);
    document.body.appendChild(gp);
    const other = document.createElement('div');
    other.className = 'tw-card';
    other.dataset.id = 'b';
    document.body.appendChild(other);
    const c = {
      _canvas: document.body,
      _selected: new Set(),
      _syncPaperGlowSelection: jest.fn(),
      _updateSelBar: jest.fn(),
    };
    c._blurInput = () => CardInteractions.blurInput({ state: {}, ctrl: c });
    hint.focus();
    expect(document.activeElement).toBe(hint);
    CardInteractions.selectOnly({ state: {}, ctrl: c }, other);
    expect(document.activeElement).not.toBe(hint);
  });

  test('选中规划卡自身时保留其背景框焦点', () => {
    const gp = document.createElement('div');
    gp.className = 'tw-card';
    gp.setAttribute('data-tw-goalplan', '1');
    const hint = document.createElement('textarea');
    gp.appendChild(hint);
    document.body.appendChild(gp);
    const c = { _canvas: document.body, _selected: new Set([gp]) };
    hint.focus();
    CardInteractions.blurInput({ state: {}, ctrl: c });
    expect(document.activeElement).toBe(hint);
  });
});

describe('单条连线新增/删除可撤销', () => {
  function linkCtrl(mode, links) {
    return {
      _mode: mode,
      _links: links.slice(),
      _undoStack: { push: jest.fn() },
      _refreshWriteOrder: jest.fn(),
    };
  }

  test('addLink 入栈一次，且不重复建线', () => {
    const c = linkCtrl('notes', []);
    expect(CardInteractions.addLink({ state: {}, ctrl: c }, 'a', 'b')).toBe(true);
    expect(c._links).toHaveLength(1);
    expect(c._undoStack.push).toHaveBeenCalledTimes(1);
    // 重复 add 同一对：不入栈
    expect(CardInteractions.addLink({ state: {}, ctrl: c }, 'b', 'a')).toBe(false);
    expect(c._undoStack.push).toHaveBeenCalledTimes(1);
  });

  test('addLink 自连/空 id 不入栈', () => {
    const c = linkCtrl('notes', []);
    expect(CardInteractions.addLink({ state: {}, ctrl: c }, 'a', 'a')).toBe(false);
    expect(CardInteractions.addLink({ state: {}, ctrl: c }, '', 'b')).toBe(false);
    expect(c._undoStack.push).not.toHaveBeenCalled();
  });

  test('removeLink 入栈一次；无该连线不留空撤销帧', () => {
    const c = linkCtrl('notes', [{ from: 'a', to: 'b' }]);
    CardInteractions.removeLink({ state: {}, ctrl: c }, 'a', 'b');
    expect(c._links).toHaveLength(0);
    expect(c._undoStack.push).toHaveBeenCalledTimes(1);
    // 再删一次不存在：不入栈
    CardInteractions.removeLink({ state: {}, ctrl: c }, 'a', 'b');
    expect(c._undoStack.push).toHaveBeenCalledTimes(1);
  });
});

// 中键（滚轮键）拖动画布：卡片不得自身漂移。
// 历史 bug：makeDraggable 的 pointerdown 只让位空格/抓手，漏了中键 → 卡片的 startGroupDrag
// 先于根节点的 CanvasGestures 启动，与画布平移叠加，写坏 left/top（数据坐标漂移）。
describe('中键拖动画布：卡片不起自身拖拽', () => {
  function firePointer(el, button) {
    const e = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button });
    Object.defineProperty(e, 'pointerId', { value: 1 });
    Object.defineProperty(e, 'pointerType', { value: 'mouse' });
    el.dispatchEvent(e);
    return e;
  }

  test('中键按下：不选中、不启动拖拽、不吞事件；左键仍照常拖拽', () => {
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'middle-drag';
    card.style.left = '10px';
    const ctrl = { _hand: null, _selected: new Set(), _selectOnly: jest.fn(), _toggleSelect: jest.fn() };
    CardInteractions.makeDraggable({ state: {}, ctrl }, card);
    const drag = jest.spyOn(CardInteractions, 'startGroupDrag').mockImplementation(() => {});

    const middle = firePointer(card, 1);
    expect(middle.defaultPrevented).toBe(false);   // 不吞事件，才能冒泡到画布手势去平移
    expect(drag).not.toHaveBeenCalled();
    expect(ctrl._selectOnly).not.toHaveBeenCalled();
    expect(ctrl._selected.size).toBe(0);
    expect(card.style.left).toBe('10px');

    // 对照：左键不受影响，照常起拖拽
    firePointer(card, 0);
    expect(drag).toHaveBeenCalledTimes(1);
    expect(ctrl._selectOnly).toHaveBeenCalledTimes(1);
    drag.mockRestore();
  });
});

// 贴纸拖拽松手：落点（贴纸中心）落在便签内 → 自动挂到该便签（「松手即贴」）。
// 只认松手那一刻、不认拖动中途；可经「取下」回到自由态。
describe('贴纸拖拽：落点在便签内自动挂', () => {
  function setup() {
    const canvas = document.createElement('div');
    document.body.appendChild(canvas);
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'n1';
    card.style.left = '100px'; card.style.top = '100px';
    card.style.zIndex = '1';
    Object.defineProperty(card, 'offsetWidth', { value: 200, configurable: true });
    Object.defineProperty(card, 'offsetHeight', { value: 200, configurable: true });
    canvas.appendChild(card);

    const sticker = document.createElement('div');
    sticker.className = 'bm-sticker';
    sticker.style.left = '10px'; sticker.style.top = '10px';
    canvas.appendChild(sticker);

    const rec = { id: 's1', material: 'm', x: 10, y: 10, w: 50, h: 50, parentId: null, el: sticker };
    const attach = jest.fn(() => true);
    const mm = { recForEl: () => rec, _attachSticker: attach, _saveStickers: jest.fn() };
    const ctrl = {
      _canvas: canvas, _materialMarket: mm, _zTop: 0,
      _selected: new Set([sticker]),
      _undoStack: { push: jest.fn() },
      _scheduleRenderLinks: jest.fn(), _measureCard: jest.fn(),
      _scheduleSave: jest.fn(), _scheduleCull: jest.fn(), _pinOnly: jest.fn(),
    };
    return { canvas, card, sticker, rec, attach, ctrl, restore: () => canvas.remove() };
  }

  function dragBy(ctrl, sticker, dx, dy) {
    const e = { clientX: 0, clientY: 0, target: sticker, shiftKey: false, preventDefault: jest.fn() };
    CardInteractions.startGroupDrag({ state: {}, ctrl }, e, sticker);
    const move = new Event('pointermove');
    move.clientX = dx; move.clientY = dy;
    document.dispatchEvent(move);
    const up = new Event('pointerup');
    document.dispatchEvent(up);
  }

  test('落点在便签内 → 调 _attachSticker 挂上', () => {
    const { card, sticker, rec, attach, ctrl, restore } = setup();
    try {
      // 贴纸 (10,10) 50×50 中心 (35,35)；拖 (200,200) → 新中心 (235,235) 落在便签 (100..300) 内
      dragBy(ctrl, sticker, 200, 200);
      expect(attach).toHaveBeenCalledTimes(1);
      expect(attach).toHaveBeenCalledWith(rec, card);
    } finally { restore(); }
  });

  test('落点在便签外 → 不挂', () => {
    const { sticker, attach, ctrl, restore } = setup();
    try {
      // 拖 (10,10) → 新中心 (45,45) 在便签 (100..300) 之外
      dragBy(ctrl, sticker, 10, 10);
      expect(attach).not.toHaveBeenCalled();
    } finally { restore(); }
  });

  test('_cardUnderPoint 取最上层（z 最高）的便签', () => {
    const { canvas, ctrl, restore } = setup();
    try {
      const top = document.createElement('div');
      top.className = 'tw-card';
      top.style.left = '150px'; top.style.top = '150px'; top.style.zIndex = '9';
      Object.defineProperty(top, 'offsetWidth', { value: 100, configurable: true });
      Object.defineProperty(top, 'offsetHeight', { value: 100, configurable: true });
      canvas.appendChild(top);
      // (180,180) 同时落在两张便签内（底卡 100..300 / 顶卡 150..250）
      expect(CardInteractions._cardUnderPoint(ctrl, 180, 180)).toBe(top);
      // (120,120) 只在底卡内
      expect(CardInteractions._cardUnderPoint(ctrl, 120, 120).dataset.id).toBe('n1');
      // (50,50) 都不在
      expect(CardInteractions._cardUnderPoint(ctrl, 50, 50)).toBeNull();
    } finally { restore(); }
  });
});

// 凭据卡右边缘宽度拖拽：只改宽度、字号不变；非凭据卡不挂手柄
describe("凭据卡右边缘宽度拖拽（makeWidthResizable）", () => {
  const mkCtrl = (applyPaperW) => ({
    _mode: "notes",
    _zTop: 0,
    _clampPaperW: (w) => Math.min(2.4, Math.max(0.6, Number(w) || 1)),
    _applyPaperW: applyPaperW || jest.fn((el, w) => { el.dataset.paperW = String(w); return w; }),
    _cardGestureCancel: null,
    _scheduleRenderLinks: jest.fn(),
    _measureCard: jest.fn(),
    _scheduleSave: jest.fn(),
    _canvas: null,
    _el: null,
  });

  test("非凭据卡不挂手柄；凭据卡挂 .tw-card-width", () => {
    const plain = document.createElement("div");
    CardInteractions.makeWidthResizable({ state: {}, ctrl: mkCtrl() }, plain);
    expect(plain.querySelector(".tw-card-width")).toBeNull();

    const receipt = document.createElement("div");
    receipt.className = "tw-card";
    receipt.dataset.paper = "receipt";
    receipt.dataset.paperW = "1";
    CardInteractions.makeWidthResizable({ state: {}, ctrl: mkCtrl() }, receipt);
    expect(receipt.querySelector(".tw-card-width")).not.toBeNull();

    // 目标规划卡（结构化卡，非 receipt paper）也挂宽度手柄
    const plan = document.createElement("div");
    plan.className = "tw-card";
    plan.setAttribute("data-tw-goalplan", "1");
    plan.dataset.paperW = "1";
    CardInteractions.makeWidthResizable({ state: {}, ctrl: mkCtrl() }, plan);
    expect(plan.querySelector(".tw-card-width")).not.toBeNull();
    expect(plan.querySelector(".tw-card-width").getAttribute("aria-label")).toContain("规划卡");
  });

  test("拖 X 改宽度、拖 Y 不改（核心：字号/高度不变）", () => {
    const prevRaf = global.requestAnimationFrame;
    const prevCaf = global.cancelAnimationFrame;
    const prevVp = global.CanvasViewport;
    global.requestAnimationFrame = (cb) => { cb(0); return 1; };
    global.cancelAnimationFrame = () => {};
    global.CanvasViewport = { getScale: () => 1 };
    try {
      const apply = jest.fn((el, w) => { el.dataset.paperW = String(w); return w; });
      const ctrl = mkCtrl(apply);
      const card = document.createElement("div");
      card.className = "tw-card";
      card.dataset.paper = "receipt";
      card.dataset.paperW = "1";
      card.dataset.rot = "0";
      Object.defineProperty(card, "offsetWidth", { value: 300, configurable: true });
      CardInteractions.makeWidthResizable({ state: {}, ctrl }, card);
      const handle = card.querySelector(".tw-card-width");
      const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 });
      Object.defineProperty(down, "pointerId", { value: 1 });
      Object.defineProperty(down, "pointerType", { value: "mouse" });
      handle.dispatchEvent(down);
      // 向右拖 60px → paperW 变大；向下拖 100px（Y）不应影响
      const move = new MouseEvent("pointermove", { bubbles: true, cancelable: true });
      Object.defineProperty(move, "pointerId", { value: 1 });
      Object.defineProperty(move, "clientX", { value: 60 });
      Object.defineProperty(move, "clientY", { value: 100 });
      document.dispatchEvent(move);
      const up = new MouseEvent("pointerup", { bubbles: true, cancelable: true });
      Object.defineProperty(up, "pointerId", { value: 1 });
      document.dispatchEvent(up);
      expect(apply).toHaveBeenCalled();
      // 只按 X=60 算：pendingW = (300+60)/300*1 = 1.2；若误用了 Y=100 会更大
      const lastW = apply.mock.calls[apply.mock.calls.length - 1][1];
      expect(lastW).toBeCloseTo(1.2, 2);
    } finally {
      global.requestAnimationFrame = prevRaf;
      global.cancelAnimationFrame = prevCaf;
      global.CanvasViewport = prevVp;
    }
  });

  test("写作档不挂宽度手柄", () => {
    const ctrl = mkCtrl();
    ctrl._mode = "write";
    const card = document.createElement("div");
    card.dataset.paper = "receipt";
    CardInteractions.makeWidthResizable({ state: {}, ctrl }, card);
    expect(card.querySelector(".tw-card-width")).toBeNull();
  });
});

// 目标专属便签（只读格式便签）：默认整张可拖（同凭据卡）；单击选中（.selected）后正文放开
// 原生选字/复制，此时文本区不启动拖拽、不 preventDefault；拖动走留白/头部。
describe('目标专属便签：与凭据卡同交互（默认整卡可拖；双击进入编辑态选字复制）', () => {
  function mkCard() {
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.setAttribute('data-tw-goalnote', '1');
    card.dataset.id = 'gn-drag';
    const main = document.createElement('div');
    main.className = 'tw-card-main';
    const text = document.createElement('div');
    text.className = 'tw-card-text';
    const span = document.createElement('span');
    span.textContent = '练气期修行';
    text.appendChild(span);
    const chip = document.createElement('span');
    chip.className = 'gp-chip';       // 只读说明文字（目标规划卡里 .gp-chip 是输入控件）
    chip.textContent = '每日 30';
    text.appendChild(chip);
    main.appendChild(text);
    card.appendChild(main);
    document.body.appendChild(card);
    return { card, main, span, chip };
  }
  function fire(el, pid) {
    const e = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
    Object.defineProperty(e, 'pointerId', { value: pid });
    el.dispatchEvent(e);
    return e;
  }
  const mkCtrl = () => ({
    _hand: null, _selected: new Set(), _selectOnly: jest.fn(), _toggleSelect: jest.fn(), _enterEdit: jest.fn(),
  });

  test('默认（非编辑态）：文本区与 .gp-chip 只读 span 按下都启动拖拽（整卡可拖，像凭据卡）', () => {
    const { card, span, chip } = mkCard();
    const ctrl = mkCtrl();
    CardInteractions.makeDraggable({ state: {}, ctrl }, card);
    const drag = jest.spyOn(CardInteractions, 'startGroupDrag').mockImplementation(() => {});
    ctrl._lastCardTap = null;
    fire(span, 1);
    expect(drag).toHaveBeenCalledTimes(1);
    ctrl._lastCardTap = null;
    fire(chip, 2);                    // 专属便签不套规划卡的表单控件豁免
    expect(drag).toHaveBeenCalledTimes(2);
    drag.mockRestore();
    document.body.innerHTML = '';
  });

  test('双击文本区 → 进入编辑；编辑态下文本区不拖拽、不吞事件（可原生选字复制）', () => {
    const { card, span } = mkCard();
    const ctrl = mkCtrl();
    CardInteractions.makeDraggable({ state: {}, ctrl }, card);
    const drag = jest.spyOn(CardInteractions, 'startGroupDrag').mockImplementation(() => {});
    // 同一毫秒内两次 pointerdown = 双击 → cardDoubleTapHit → _enterEdit
    ctrl._lastCardTap = null;
    fire(span, 1);
    fire(span, 2);
    expect(ctrl._enterEdit).toHaveBeenCalledTimes(1);
    expect(ctrl._enterEdit).toHaveBeenCalledWith(card);
    drag.mockRestore();

    // 编辑态（contenteditable 取选区）：文本区不启动拖拽、不 preventDefault
    card.classList.add('editing');
    const drag2 = jest.spyOn(CardInteractions, 'startGroupDrag').mockImplementation(() => {});
    ctrl._lastCardTap = null;
    const inText = fire(span, 3);
    expect(drag2).not.toHaveBeenCalled();
    expect(inText.defaultPrevented).toBe(false);
    drag2.mockRestore();
    document.body.innerHTML = '';
  });
});

test('recenterNotes 以窗口几何中心为基准（扣除画布在层根内的布局原点）', () => {
  const root = { clientWidth: 1000, clientHeight: 900 };
  const canvas = { clientWidth: 900, clientHeight: 600, offsetLeft: 50, offsetTop: 0 };
  let off = null;
  const ctrl = {
    _canvas: canvas,
    _el: root,
    _notes: [{ id: 'a', x: 100, y: 100 }],
    _geo: new Map([['a', { x: 100, y: 100, w: 200, h: 100 }]]),
    _setCanvasOffset: (x, y) => { off = { x, y }; },
  };
  CardInteractions.recenterNotes({ state: {}, ctrl });
  expect(off).toEqual({ x: 250, y: 300 });
  // 内容包围盒中心 (200,150) 映射到层根坐标 = 窗口几何中心 (500,450)
  expect(canvas.offsetLeft + off.x + 200).toBe(root.clientWidth / 2);
  expect(canvas.offsetTop + off.y + 150).toBe(root.clientHeight / 2);
});

// ── P2 第一批：Escape 判浮层打开态 + 批量撤销只入栈一次 ─────────────────
describe('P2 第一批：Escape/批量撤销', () => {
  test('P2-A1：搜索浮层关闭后 Esc 恢复清选区（此前被「存在过」永久让位）', () => {
    const canvas = document.createElement('div');
    canvas.className = 'tw-canvas';
    document.body.appendChild(canvas);
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 });
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'n1';
    canvas.appendChild(card);
    const ctrl = {
      _canvas: canvas, _el: document.body, _mode: 'write',
      _selected: new Set([card]),
      _blurInput: jest.fn(),
      _syncPaperGlowSelection: jest.fn(),
      _updateSelBar: jest.fn(),
      _clearSelection: jest.fn(),
      _deleteSelected: jest.fn(),
      _cardSearchEl: document.createElement('div'),
    };
    ctrl._canvas = canvas;
    ctrl._cardSearchEl.hidden = true;   // 曾开过搜索：浮层元素保留但已关闭
    global.CanvasKeys = { bind: () => () => {} };
    CardInteractions.bindSelectionKeys({ state: {}, ctrl });

    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(ctrl._clearSelection).toHaveBeenCalledTimes(1);   // 【关键】恢复清选区

    ctrl._clearSelection.mockClear();
    ctrl._cardSearchEl.hidden = false;   // 打开中
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(ctrl._clearSelection).not.toHaveBeenCalled();     // 打开中仍让位
  });

  test('P2-A2：批量删除只入栈一次（整批快照；removeCard 内层不再逐卡 push）', () => {
    const cards = ['n1', 'n2'].map((id) => {
      const c = document.createElement('div');
      c.dataset.id = id;
      return c;
    });
    const ctrl = {
      _selected: new Set(cards),
      _materialMarket: null,
      _undoStack: { push: jest.fn(), reset: jest.fn() },
      _removeNoteById: jest.fn(),
      _updateSelBar: jest.fn(),
      _clearSelection: jest.fn(),
      _flushSave: jest.fn(),
      _scheduleSave: jest.fn(),
      // 走真实 removeCard：验证内层 push 已摘（此前 N 张 = N+1 次 push，撤销裂成 N 步）
      _removeCard: (card) => CardInteractions.removeCard({ state: {}, ctrl }, card),
    };
    CardInteractions.deleteSelected({ state: {}, ctrl });
    expect(ctrl._undoStack.push).toHaveBeenCalledTimes(1);   // 【关键】整批一次快照
    expect(ctrl._removeNoteById).toHaveBeenCalledTimes(2);
  });
});
