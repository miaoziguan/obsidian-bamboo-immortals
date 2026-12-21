/**
 * @jest-environment jsdom
 */
// 便签吸管：进入/退出模式、取材纸样+字体（含市场素材非破坏性写模型）、Esc/点自己取消。
const { loadModule } = require('./__helpers__/testUtils');

loadModule('handlers/features/twConfig.js', []);
const { WritingDoc } = loadModule('handlers/features/writingDoc.js', ['WritingDoc']);
global.WritingDoc = WritingDoc;
global.prepareImport = (raw) => ({ text: String(raw || ''), truncated: false });
global.isFromTextEntry = () => false;
global.ModeController = { setMode: jest.fn(), createWritingGroup: jest.fn() };
const { TypewriterFeature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], {
  FONTS: ['modern'], PAPERS: ['plain', 'bamboo'], MARKET_FONTS: [],
  PAPER_TITLES: { plain: '素笺', bamboo: '竹' },
  MindmapFeature: {},
  Toast: { showToast: jest.fn() },
  ViewportCuller: { setGeom: jest.fn(), removeGeom: jest.fn() },
  CanvasViewport: { scaleOf: () => 1, clamp: (v) => v, getScale: () => 1 },
  TypewriterStore: { invalidateWritingIndex: jest.fn() },
  MaterialMarket: { toggle: jest.fn() },
});

function card(id, paper, font) {
  const el = document.createElement('div');
  el.className = 'tw-card';
  el.dataset.id = id;
  el.dataset.paper = paper;
  el.dataset.font = font;
  const title = document.createElement('span');
  title.className = 'tw-card-title';
  el.appendChild(title);
  return el;
}

function ctrl(target, notes) {
  const canvas = document.createElement('div');
  canvas.appendChild(target);
  document.body.appendChild(canvas);
  return {
    _mode: 'notes', _canvas: canvas, _notes: notes,
    _eyedrop: null, _eyedropGuard: null,
    _mountedCards: new Map(),
    _showScreenMsg: jest.fn(), _scheduleSave: jest.fn(),
    _invalidateGeo: jest.fn(), _scheduleRenderLinks: jest.fn(), _refreshTip: jest.fn(),
  };
}

describe('吸管模式进入/退出', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  test('点工具条钮进入：记发起卡 + 画布/目标卡 class + 提示', () => {
    const c = card('a', 'plain', 'modern');
    const ctx = ctrl(c, [{ id: 'a', paper: 'plain', font: 'modern' }]);
    expect(TypewriterFeature._toggleEyedropper.call(ctx, c)).toBe(true);
    expect(ctx._eyedrop.targetId).toBe('a');
    expect(ctx._canvas.classList.contains('tw-eyedrop-on')).toBe(true);
    expect(c.classList.contains('tw-eyedrop-target')).toBe(true);
  });

  test('再点同卡 / Esc 退出，class 清除', () => {
    const c = card('a', 'plain', 'modern');
    const ctx = ctrl(c, []);
    TypewriterFeature._toggleEyedropper.call(ctx, c);
    expect(TypewriterFeature._toggleEyedropper.call(ctx, c)).toBe(false);
    expect(ctx._eyedrop).toBe(null);
    expect(ctx._canvas.classList.contains('tw-eyedrop-on')).toBe(false);
    expect(c.classList.contains('tw-eyedrop-target')).toBe(false);
  });

  test('非便签档不进入', () => {
    const c = card('a', 'plain', 'modern');
    const ctx = ctrl(c, []);
    ctx._mode = 'write';
    expect(TypewriterFeature._toggleEyedropper.call(ctx, c)).toBe(false);
    expect(ctx._eyedrop).toBe(null);
  });
});

describe('吸管取材', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  test('来源纸样+字体落到目标卡并写模型、落盘；字号/旋转/缩放不动', () => {
    const target = card('a', 'plain', 'modern');
    const source = card('b', 'bamboo', 'kai');
    const ctx = ctrl(target, [
      { id: 'a', paper: 'plain', font: 'modern', fontScale: 1.4, rot: 12, zoom: 1.2 },
      { id: 'b', paper: 'bamboo', font: 'kai' },
    ]);
    ctx._canvas.appendChild(source);
    expect(TypewriterFeature._applyEyedropStyle.call(ctx, target, source)).toBe(true);
    expect(target.dataset.paper).toBe('bamboo');
    expect(target.dataset.font).toBe('kai');
    const a = ctx._notes.find((n) => n.id === 'a');
    expect(a.paper).toBe('bamboo');
    expect(a.font).toBe('kai');
    expect(a.fontScale).toBe(1.4);   // 不在吸取范围
    expect(a.rot).toBe(12);
    expect(a.zoom).toBe(1.2);
    expect(ctx._scheduleSave).toHaveBeenCalled();
  });

  test('市场素材原值直写模型（不回落 plain）', () => {
    const target = card('a', 'plain', 'modern');
    const source = card('b', 'dream-long', 'market-font');
    const ctx = ctrl(target, [{ id: 'a', paper: 'plain', font: 'modern' }]);
    TypewriterFeature._applyEyedropStyle.call(ctx, target, source);
    expect(target.dataset.paper).toBe('dream-long');   // 即使不在内置 PAPERS 也保留
    expect(ctx._notes[0].paper).toBe('dream-long');
  });

  test('点击委托：进入模式后点另一张卡，经 composedPath 取材并自动退出', () => {
    const target = card('a', 'plain', 'modern');
    const source = card('b', 'bamboo', 'kai');
    const ctx = ctrl(target, [
      { id: 'a', paper: 'plain', font: 'modern' },
      { id: 'b', paper: 'bamboo', font: 'kai' },
    ]);
    ctx._canvas.appendChild(source);
    ctx._mountedCards.set('a', target);
    ctx._mountedCards.set('b', source);
    TypewriterFeature._bindEyedropper.call(ctx);
    TypewriterFeature._toggleEyedropper.call(ctx, target);
    source.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(target.dataset.paper).toBe('bamboo');
    expect(target.dataset.font).toBe('kai');
    expect(ctx._eyedrop).toBe(null);
    TypewriterFeature._unbindEyedropper.call(ctx);
  });

  test('点空白取消，不误吸', () => {
    const target = card('a', 'plain', 'modern');
    const ctx = ctrl(target, [{ id: 'a', paper: 'plain', font: 'modern' }]);
    ctx._mountedCards.set('a', target);
    TypewriterFeature._bindEyedropper.call(ctx);
    TypewriterFeature._toggleEyedropper.call(ctx, target);
    target.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(ctx._eyedrop).toBe(null);
    expect(target.dataset.paper).toBe('plain');
    TypewriterFeature._unbindEyedropper.call(ctx);
  });

  test('监听解绑：卸载后不残留激活态', () => {
    const target = card('a', 'plain', 'modern');
    const ctx = ctrl(target, []);
    ctx._eyedrop = { targetId: 'a', targetCard: target };
    ctx._canvas.classList.add('tw-eyedrop-on');
    ctx._eyedropGuard = {
      onClick: jest.fn(), onKey: jest.fn(),
    };
    // 真实 document 监听在此由 _bindEyedropper 挂；这里只验证 _unbind 清状态
    TypewriterFeature._unbindEyedropper.call(ctx);
    expect(ctx._eyedrop).toBe(null);
    expect(ctx._eyedropGuard).toBe(null);
    expect(ctx._canvas.classList.contains('tw-eyedrop-on')).toBe(false);
  });
});

describe('取材监听落点（回归：必须挂卡片自身）', () => {
  test('进入模式时给每张挂载卡挂 pointerdown 监听，退出时摘除', () => {
    const target = card('a', 'plain', 'modern');
    const source = card('b', 'bamboo', 'kai');
    const ctx = ctrl(target, []);
    ctx._mountedCards.set('a', target);
    ctx._mountedCards.set('b', source);
    TypewriterFeature._toggleEyedropper.call(ctx, target);
    expect(ctx._eyedrop.picks).toHaveLength(2);   // 两张卡都挂了
    TypewriterFeature._exitEyedropper.call(ctx);
    expect(ctx._eyedrop).toBe(null);
    // 退出后点来源卡不再触发取材
    source.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(target.dataset.paper).toBe('plain');
  });
});

describe('吸管钮 UI 位置', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '../handlers/features/CardViewManager.js'), 'utf8');

  test('吸管钮紧跟在纸样钮之后（样式组），不在导出组', () => {
    const paper = src.indexOf('class="tw-card-paper"');
    const eye = src.indexOf('class="tw-card-eyedropper"');
    const exp = src.indexOf('class="tw-card-export"');
    expect(eye).toBeGreaterThan(paper);
    expect(eye).toBeLessThan(exp);
  });
});

describe('禁止吸取凭据专用样式', () => {
  test('_applyEyedropStyle：来源 paper=receipt 直接拒绝，目标样式不变', () => {
    const target = card('a', 'plain', 'modern');
    const source = card('b', 'receipt', 'modern');   // 凭据卡作为来源
    const ctx = ctrl(target, [
      { id: 'a', paper: 'plain', font: 'modern' },
      { id: 'b', paper: 'receipt', font: 'modern' },
    ]);
    const ok = TypewriterFeature._applyEyedropStyle.call(ctx, target, source);
    expect(ok).toBe(false);
    expect(target.dataset.paper).toBe('plain');
    expect(ctx._notes[0].paper).toBe('plain');
  });

  test('点到凭据来源卡：提示不可吸取并退出吸管模式，目标样式不变', () => {
    const target = card('a', 'plain', 'modern');
    const receipt = card('b', 'receipt', 'modern');
    receipt.setAttribute('data-tw-receipt', '1');
    const ctx = ctrl(target, [
      { id: 'a', paper: 'plain', font: 'modern' },
      { id: 'b', paper: 'receipt', font: 'modern' },
    ]);
    ctx._mountedCards.set('a', target);
    ctx._mountedCards.set('b', receipt);
    TypewriterFeature._toggleEyedropper.call(ctx, target);
    receipt.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    expect(ctx._eyedrop).toBe(null);
    expect(ctx._showScreenMsg).toHaveBeenCalledWith('凭据样式不可吸取', 1600);
    expect(target.dataset.paper).toBe('plain');
  });
});

describe('禁止吸取目标专属便签样式', () => {
  test('_applyEyedropStyle：来源带 data-tw-goalnote 直接拒绝，目标样式不变', () => {
    const target = card('a', 'plain', 'modern');
    const source = card('b', 'bamboo', 'kai');
    source.setAttribute('data-tw-goalnote', '1');
    const ctx = ctrl(target, [
      { id: 'a', paper: 'plain', font: 'modern' },
      { id: 'b', paper: 'bamboo', font: 'kai' },
    ]);
    const ok = TypewriterFeature._applyEyedropStyle.call(ctx, target, source);
    expect(ok).toBe(false);
    expect(target.dataset.paper).toBe('plain');
    expect(ctx._notes[0].paper).toBe('plain');
  });

  test('_applyEyedropStyle：模型回退路径也拦（来源 text 为 graduated 规划卡）', () => {
    const target = card('a', 'plain', 'modern');
    const source = card('b', 'bamboo', 'kai');   // 离屏卡可能没有 data 属性，仅靠模型判定
    const ctx = ctrl(target, [
      { id: 'a', paper: 'plain', font: 'modern' },
      { id: 'b', paper: 'bamboo', font: 'kai', text: '⟦BAMBOO_GOAL_PLAN⟧{"v":1,"title":"x","graduated":true,"items":[]}' },
    ]);
    const ok = TypewriterFeature._applyEyedropStyle.call(ctx, target, source);
    expect(ok).toBe(false);
    expect(target.dataset.paper).toBe('plain');
  });

  test('点到专属便签来源卡：提示不可吸取并退出吸管模式，目标样式不变', () => {
    const target = card('a', 'plain', 'modern');
    const goalnote = card('b', 'bamboo', 'kai');
    goalnote.setAttribute('data-tw-goalnote', '1');
    const ctx = ctrl(target, [
      { id: 'a', paper: 'plain', font: 'modern' },
      { id: 'b', paper: 'bamboo', font: 'kai' },
    ]);
    ctx._mountedCards.set('a', target);
    ctx._mountedCards.set('b', goalnote);
    TypewriterFeature._toggleEyedropper.call(ctx, target);
    goalnote.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    expect(ctx._eyedrop).toBe(null);
    expect(ctx._showScreenMsg).toHaveBeenCalledWith('专属便签样式不可吸取', 1600);
    expect(target.dataset.paper).toBe('plain');
  });
});

describe('凭据卡可作为吸管发起方', () => {
  test('凭据卡吸普通便签样式：成功、paper 改掉（降级由 rerender 钩子处理）', () => {
    const target = card('r', 'receipt', 'modern');   // 凭据卡作为目标（发起方）
    target.setAttribute('data-tw-receipt', '1');
    const source = card('a', 'bamboo', 'kai');
    const ctx = ctrl(target, [
      { id: 'r', paper: 'receipt', font: 'modern' },
      { id: 'a', paper: 'bamboo', font: 'kai' },
    ]);
    ctx._rerenderCardText = jest.fn();
    const ok = TypewriterFeature._applyEyedropStyle.call(ctx, target, source);
    expect(ok).toBe(true);
    expect(target.dataset.paper).toBe('bamboo');
    expect(target.dataset.font).toBe('kai');
    expect(ctx._notes[0].paper).toBe('bamboo');
    expect(ctx._rerenderCardText).toHaveBeenCalledWith(target);  // 触发降级重渲染
  });
});

describe('目标专属便签吸取普通便签样式 → 降级为普通便签', () => {
  const { goalPlanToPlainText } = loadModule('services/ViewportCuller.js', ['goalPlanToPlainText']);

  test('_applyEyedropStyle 后 rerender：清 data-tw-goalnote、模型 text 变纯文本摘要、按普通便签重渲染', () => {
    global.ViewportCuller.goalPlanToPlainText = goalPlanToPlainText;
    const target = card('g', 'plain', 'modern');
    target.setAttribute('data-tw-goalnote', '1');
    const textEl = document.createElement('div');
    textEl.className = 'tw-card-text';
    textEl.dataset.twGoalnote = '1';
    textEl.dataset.twRich = '1';
    target.appendChild(textEl);
    const source = card('a', 'bamboo', 'kai');
    const plan = {
      v: 1, title: '练气期修行', category: '修行', priority: 'medium',
      startDate: '2026-01-01', endDate: '2026-03-01', synced: true, graduated: true,
      items: [{ name: '打坐', targetValue: '90', dailyMin: '30' }],
    };
    const text = '⟦BAMBOO_GOAL_PLAN⟧' + JSON.stringify(plan);
    const ctx = ctrl(target, [
      { id: 'g', paper: 'plain', font: 'modern', text },
      { id: 'a', paper: 'bamboo', font: 'kai' },
    ]);
    // 真 _rerenderCardText + 捕获最终渲染参数
    ctx._rerenderCardText = TypewriterFeature._rerenderCardText;
    ctx._applyCardText = jest.fn();

    const ok = TypewriterFeature._applyEyedropStyle.call(ctx, target, source);
    expect(ok).toBe(true);
    // 样式真的吸过去了
    expect(target.dataset.paper).toBe('bamboo');
    expect(target.dataset.font).toBe('kai');
    // 降级：专属便签身份清掉、模型变纯文本（无标记）
    expect(target.getAttribute('data-tw-goalnote')).toBeNull();
    expect(textEl.dataset.twGoalnote).toBeUndefined();
    expect(textEl.dataset.twRich).toBeUndefined();
    expect(ctx._notes[0].text).not.toContain('BAMBOO_GOAL_PLAN');
    expect(ctx._notes[0].text).toContain('练气期修行');
    expect(ctx._notes[0].text).toContain('每日 30');
    expect(ctx._notes[0].text.indexOf('练气期修行')).toBe(0);   // 开头是目标名（不再是「目标规划」）
    // 最终按普通便签（纯文本）重渲染
    expect(ctx._applyCardText).toHaveBeenCalledTimes(1);
    expect(ctx._applyCardText.mock.calls[0][1].text).toContain('练气期修行');
    expect(ctx._applyCardText.mock.calls[0][1].text).not.toContain('BAMBOO_GOAL_PLAN');
  });
});
