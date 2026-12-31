/**
 * @jest-environment jsdom
 */
// 【便签 + 贴纸原地粘贴】回归锁（2026-12-28）：
// 行业共识 = 粘贴不播入场动画、保多选相对构图、粘后立即选中、一次可撤销。
// ①复制载荷同时装便签与贴纸（含依附 pid）；②粘贴不经出纸口/吐纸音效/.tw-feed，
// 以最后指针/视口中心为锚点整体平移保相对布局；③贴纸 id 重映射、依附 pid 映射到新父卡、
// %/em 相对坐标绝不覆写；④粘贴即选中 + 一次撤销 + 指针监听对称解绑。
const { loadModule } = require('./__helpers__/testUtils');
const fs = require('fs');
const path = require('path');

loadModule('handlers/features/twConfig.js', []);
globalThis.fitCardText = loadModule('utils/cardTextFit.js', ['fitCardText']).fitCardText;
Object.assign(global, {
  HTMLUtils: { escapeHtmlAttr: (s) => String(s), num: (v) => Number(v) || 0 },
});
const { buildTypewriterDomHtml } = loadModule('handlers/features/typewriterDomTemplate.js', ['buildTypewriterDomHtml']);
const { WritingDoc } = loadModule('handlers/features/writingDoc.js', ['WritingDoc']);
const { GeoCache } = loadModule('services/GeoCache.js', ['GeoCache']);
const { SpatialIndex } = loadModule('services/SpatialIndex.js', ['SpatialIndex']);
const { CanvasViewport } = loadModule('services/CanvasViewport.js', ['CanvasViewport']);
const { ModePolicy } = loadModule('handlers/features/modePolicy.js', ['ModePolicy']);
const { MindmapFeature } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature']);
const { ViewportCuller } = loadModule('services/ViewportCuller.js', ['ViewportCuller']);
const { CardViewManager } = loadModule('handlers/features/CardViewManager.js', ['CardViewManager']);
const { CardInteractions } = loadModule('handlers/features/CardInteractions.js', ['CardInteractions']);
const { ModeController } = loadModule('handlers/features/ModeController.js', ['ModeController']);
const { PersistenceCoordinator } = loadModule('handlers/features/PersistenceCoordinator.js', ['PersistenceCoordinator']);
Object.assign(global, {
  WritingDoc, GeoCache, SpatialIndex, CanvasViewport, ModePolicy, MindmapFeature,
  ViewportCuller, CardViewManager, CardInteractions, ModeController, PersistenceCoordinator,
  isFromTextEntry: () => false,
});
const { TypewriterFeature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], {
  FONTS: ['modern'], PAPERS: ['plain'], MARKET_FONTS: [],
  MindmapFeature,
  Toast: { showToast: jest.fn() },
  CanvasViewport,
  ViewportCuller,
  MaterialMarket: { toggle: jest.fn() },
});

const MIME = 'application/x-bamboo-outline';
const PASTE_NUDGE = 16;

function boardEvent(type, initial) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  const store = Object.assign({}, initial || {});
  Object.defineProperty(e, 'clipboardData', {
    value: {
      store,
      setData(k, v) { this.store[k] = String(v); },
      getData(k) { return this.store[k] || ''; },
    },
  });
  return e;
}

function makeStickerEl(cls) {
  const el = document.createElement('div');
  el.className = cls || 'bm-sticker';
  return el;
}

/** 真实 _spawn + 精简贴纸管理器，覆盖完整粘贴链路 */
function fixture(opts) {
  const o = opts || {};
  document.body.innerHTML = '';
  const root = document.createElement('div');
  root.innerHTML = buildTypewriterDomHtml();
  document.body.appendChild(root);
  const canvas = root.querySelector('.tw-canvas');
  canvas.getBoundingClientRect = () => ({ left: 100, top: 100, width: 800, height: 600, right: 900, bottom: 700 });
  root.querySelector('.tw-beeper').getBoundingClientRect = () =>
    ({ left: 200, top: 800, width: 400, height: 200, right: 600, bottom: 1000 });

  const installed = { ink: { name: 'ink' }, lost: null };
  const mm = {
    _installed: { ink: { name: 'ink' } },
    _canvasStickers: [],
    recForEl: (el) => mm._canvasStickers.find((s) => s.el === el) || null,
    _rebuildStickersFromArray: jest.fn((arr, ctrl) => {
      arr.forEach((s) => {
        const el = makeStickerEl('bm-sticker');
        el.style.left = s.x + 'px';
        el.style.top = s.y + 'px';
        const rec = Object.assign({}, s, { parentId: s.pid || null, flipX: !!s.fx, flipY: !!s.fy, el });
        const host = rec.pid ? ctrl._mountedCards.get(rec.pid) : null;
        if (host) host.appendChild(el); else canvas.appendChild(el);
        mm._canvasStickers.push(rec);
      });
    }),
    _saveStickers: jest.fn(),
  };

  const c = Object.assign(Object.create(TypewriterFeature), {
    _el: root, _canvas: canvas, _input: root.querySelector('.tw-input') || document.createElement('input'),
    _mode: 'notes', _state: { mode: 'notes' }, _canvasOffset: { x: 0, y: 0, scale: 1 },
    _restored: true, _mountedCards: new Map(), _geo: new GeoCache(), _spatial: new SpatialIndex(512),
    _selected: new Set(), _notes: [], _links: [], _zTop: 0, _spawnIdx: 0,
    _materialMarket: mm, _undoStack: { push: jest.fn() },
    _showScreenMsg: jest.fn(), _playFeedSound: jest.fn(), _ensureAudio: jest.fn(),
    _flushSave: jest.fn(), _scheduleSave: jest.fn(), _scheduleRenderLinks: jest.fn(),
    _measureCard: jest.fn(), _refreshWriteOrder: jest.fn(), _enforceCap: jest.fn(), _applyLod: jest.fn(),
    _syncPaperGlowSelection: jest.fn(), _clearSelection: jest.fn(), _updateSelBar: jest.fn(),
    _linkLayer: new Proxy({}, { get: () => () => {} }),
    _lastPointerClient: o.pointer || null,
  });
  c._canvas.appendChild(c._input);
  c._input.focus = jest.fn();
  c._input.value = '保留输入';
  c._pasteAnchor = () => (o.anchor || { x: 500, y: 300 });
  return { root, canvas, c, mm, installed };
}

describe('复制载荷：便签 + 自由贴纸 + 依附贴纸', () => {
  test('三类对象一起进载荷；依附贴纸保留源卡 id 与 %/em 相对坐标', () => {
    const { c, mm } = fixture();
    const a = makeStickerEl('bm-sticker');
    const free = makeStickerEl('bm-sticker');
    const attached = makeStickerEl('bm-sticker');
    const cardEl = document.createElement('div');
    cardEl.className = 'tw-card';
    cardEl.dataset.id = 'n1';
    cardEl.style.left = '10px'; cardEl.style.top = '20px';
    c._canvas.appendChild(cardEl);
    c._notes.push({ id: 'n1', seq: 1, text: '甲乙', x: 10, y: 20, paper: 'plain', font: 'modern' });
    c._geo.set('n1', { x: 10, y: 20, w: 340, h: 200, rot: 0 });
    c._selected.add(cardEl); c._selected.add(free); c._selected.add(attached);
    Object.assign(mm, {
      _canvasStickers: [
        { id: 's1', material: 'ink', x: 200, y: 400, w: 120, h: 120, rot: 0, parentId: null, el: free },
        { id: 's2', material: 'ink', x: 0, y: 0, w: 60, h: 60, parentId: 'n1', rx: 60, ry: 2, rw: 25, rh: 10, el: attached },
      ],
    });

    const e = boardEvent('copy');
    expect(TypewriterFeature._onCardsBoardCopy.call(c, e, 'notes')).toBe(true);
    expect(e.clipboardData.getData('text/plain')).toBe('甲乙');
    const board = JSON.parse(e.clipboardData.getData(MIME));
    expect(board.kind).toBe('notes');
    expect(board.cards[0]).toMatchObject({ id: 'n1', x: 10, y: 20, w: 340, h: 200 });
    expect(board.stickers).toHaveLength(2);
    expect(board.stickers[0]).toMatchObject({ srcId: 's1', material: 'ink', x: 200, y: 400, pid: null });
    expect(board.stickers[1]).toMatchObject({ srcId: 's2', pid: 'n1', rx: 60, ry: 2, rw: 25, rh: 10 });
    expect(c._showScreenMsg).toHaveBeenCalledWith(expect.stringContaining('1 张便签 + 2 张贴纸'), 1400);
  });

  test('只选中贴纸也可复制（不被 _selectedIds 过滤掉）', () => {
    const { c, mm } = fixture();
    const el = makeStickerEl('bm-sticker');
    c._selected.add(el);
    mm._canvasStickers.push({ id: 's1', material: 'ink', x: 50, y: 60, w: 120, h: 120, parentId: null, el });
    const e = boardEvent('copy');
    expect(TypewriterFeature._onCardsBoardCopy.call(c, e, 'notes')).toBe(true);
    const board = JSON.parse(e.clipboardData.getData(MIME));
    expect(board.cards).toEqual([]);
    expect(board.stickers).toHaveLength(1);
    expect(e.clipboardData.getData('text/plain')).toBe('');
  });
});

describe('原地粘贴：不吐纸 + 保相对构图 + 贴纸保真', () => {
  test('便签 + 自由贴纸 + 依附贴纸整体平移到锚点；无吐纸动画/音效/抢焦点；粘后即选中、一步撤销', () => {
    const { c, mm } = fixture({ anchor: { x: 500, y: 300 } });
    const board = JSON.stringify({
      kind: 'notes',
      cards: [
        { id: 'srcA', text: '甲', level: 'p', x: 10, y: 20, w: 340, h: 200 },
        { id: 'srcB', text: '乙', level: 'p', x: 410, y: 220, w: 340, h: 200 },
      ],
      stickers: [
        { srcId: 's1', material: 'ink', x: 200, y: 400, w: 120, h: 120, pid: null, fx: 1, fy: 0 },
        { srcId: 's2', material: 'ink', rx: 60, ry: 2, rw: 25, rh: 10, pid: 'srcA', bh: 1 },
      ],
    });
    const e = boardEvent('paste', { [MIME]: board });
    expect(TypewriterFeature._onNotesBoardPaste.call(c, e)).toBe(true);

    // 源选区包围盒 [10,10..750,520]，中心 (380,270)；锚点 (500,300) + 16 → dx=136, dy=46
    // 同一偏移施加到所有对象，相对构图不变
    const dx = 500 + PASTE_NUDGE - 380, dy = 300 + PASTE_NUDGE - 270;
    const [a, b] = c._notes;
    expect(a.x).toBe(10 + dx); expect(a.y).toBe(20 + dy);
    expect(b.x).toBe(410 + dx); expect(b.y).toBe(220 + dy);
    expect(b.x - a.x).toBe(400);   // 相对构图不变
    expect(b.y - a.y).toBe(200);

    // 打印仪式全部跳过
    expect(c._playFeedSound).not.toHaveBeenCalled();
    expect(c._showScreenMsg).not.toHaveBeenCalledWith('TRANSMITTING...', 1500);
    expect(c._showScreenMsg).toHaveBeenCalledWith('已粘贴 2 张便签 + 2 张贴纸', 1600);
    const newCards = Array.from(c._mountedCards.values());
    expect(newCards.every((el) => !el.classList.contains('tw-feed'))).toBe(true);
    expect(c._input.focus).not.toHaveBeenCalled();
    expect(c._input.value).toBe('保留输入');
    expect(c._undoStack.push).toHaveBeenCalledTimes(1);

    // 贴纸：id 重映射、自由态平移、依附态 pid 映射到新父卡且 %/em 原样保留
    expect(mm._canvasStickers).toHaveLength(2);
    const free = mm._canvasStickers[0], attached = mm._canvasStickers[1];
    expect(free.id).not.toBe('s1');
    expect(free.x).toBe(200 + dx); expect(free.y).toBe(400 + dy);
    expect(free.parentId).toBe(null);
    expect(free.flipX).toBe(true);
    expect(attached.id).not.toBe('s2');
    expect(attached.parentId).toBe(a.id);   // srcA → 新卡 id
    expect(attached.rx).toBe(60); expect(attached.ry).toBe(2);
    expect(attached.rw).toBe(25); expect(attached.rh).toBe(10);
    expect(attached.bh).toBe(1);
    expect(mm._saveStickers).toHaveBeenCalledTimes(1);

    // 粘贴即选中（卡片 + 贴纸），一步可立刻微调
    expect(c._selected.size).toBe(4);
    expect(newCards.every((el) => el.classList.contains('selected'))).toBe(true);
    expect(mm._canvasStickers.every((s) => s.el.classList.contains('selected'))).toBe(true);
    expect(c._updateSelBar).toHaveBeenCalled();
  });

  test('素材未安装的贴纸跳过，不影响便签粘贴', () => {
    const { c, mm } = fixture();
    const board = JSON.stringify({
      kind: 'notes',
      cards: [{ id: 'srcA', text: '甲', level: 'p', x: 0, y: 0 }],
      stickers: [{ srcId: 's1', material: 'missing', x: 10, y: 10, pid: null }],
    });
    expect(TypewriterFeature._onNotesBoardPaste.call(c, boardEvent('paste', { [MIME]: board }))).toBe(true);
    expect(c._notes).toHaveLength(1);
    expect(mm._canvasStickers).toHaveLength(0);
    expect(mm._rebuildStickersFromArray).not.toHaveBeenCalled();
  });

  test('只粘贴贴纸：仍可原地落位并立即选中', () => {
    const { c, mm } = fixture({ anchor: { x: 500, y: 300 } });
    const board = JSON.stringify({
      kind: 'notes', cards: [],
      stickers: [{ srcId: 's1', material: 'ink', x: 100, y: 100, w: 120, h: 120, pid: null }],
    });
    expect(TypewriterFeature._onNotesBoardPaste.call(c, boardEvent('paste', { [MIME]: board }))).toBe(true);
    expect(c._notes).toHaveLength(0);
    expect(mm._canvasStickers).toHaveLength(1);
    // 单贴纸中心 (160,160) 对齐锚点 (500,300) + 16 → (456,256)
    expect(mm._canvasStickers[0].x).toBe(500 + PASTE_NUDGE - 60);
    expect(mm._canvasStickers[0].y).toBe(300 + PASTE_NUDGE - 60);
    expect(c._selected.size).toBe(1);
    expect(c._undoStack.push).toHaveBeenCalledTimes(1);
  });
});

describe('指针锚点采集与监听对称解绑', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  test('pointermove 记录最后指针，unbind 对称摘除', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const c = {
      _el: el, _mode: 'notes', _boardClipGuard: null,
      _onCardsBoardCopy: jest.fn(), _onNotesBoardPaste: jest.fn(),
    };
    TypewriterFeature._bindBoardClipboard.call(c);
    const mv = new Event('pointermove');
    Object.assign(mv, { clientX: 321, clientY: 234 });
    document.dispatchEvent(mv);
    expect(c._lastPointerClient).toEqual({ x: 321, y: 234 });
    TypewriterFeature._unbindBoardClipboard.call(c);
    expect(c._boardClipGuard).toBe(null);
    expect(c._lastPointerClient).toBe(null);
    const mv2 = new Event('pointermove');
    Object.assign(mv2, { clientX: 999, clientY: 999 });
    document.dispatchEvent(mv2);
    expect(c._lastPointerClient).toBe(null);
  });
});

describe('真实 _pasteAnchor 坐标口径（侧边栏偏移 + 平移/缩放）', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  test('统一输出画布内容坐标：无指针→可见视口中心，指针在窗口内→该点内容坐标', () => {
    const root = document.createElement('div');
    const canvas = document.createElement('div');
    root.appendChild(canvas);
    document.body.appendChild(root);
    // 层根窗口位于屏幕 (280,60)、800×600（Obsidian 侧边栏场景）；画布平移 (-400,-300)、缩放 2
    root.getBoundingClientRect = () => ({ left: 280, top: 60, width: 800, height: 600, right: 1080, bottom: 660 });
    Object.defineProperty(root, 'clientWidth', { value: 800 });
    Object.defineProperty(root, 'clientHeight', { value: 600 });
    canvas.getBoundingClientRect = () => ({ left: -120, top: -240, width: 1600, height: 1200, right: 1480, bottom: 960 });
    const c = Object.assign(Object.create(TypewriterFeature), {
      _el: root, _canvas: canvas, _state: { mode: 'notes' },
      _canvasOffset: { x: -400, y: -300, scale: 2 },
      _lastPointerClient: null,
    });
    // 可见视口中心屏幕 (680,360) → 内容坐标 ((680+120)/2, (360+240)/2) = (400,300)
    expect(TypewriterFeature._pasteAnchor.call(c)).toEqual({ x: 400, y: 300 });
    // 指针屏幕 (880,460) → 内容 ((880+120)/2, (460+240)/2) = (500,350)
    c._lastPointerClient = { x: 880, y: 460 };
    expect(TypewriterFeature._pasteAnchor.call(c)).toEqual({ x: 500, y: 350 });
  });

  test('画布大幅平移导致变换后 canvas rect 与可见窗口错位时，仍按可见窗口判定指针', () => {
    const root = document.createElement('div');
    const canvas = document.createElement('div');
    root.appendChild(canvas);
    document.body.appendChild(root);
    root.getBoundingClientRect = () => ({ left: 280, top: 60, width: 800, height: 600, right: 1080, bottom: 660 });
    Object.defineProperty(root, 'clientWidth', { value: 800 });
    Object.defineProperty(root, 'clientHeight', { value: 600 });
    // 画布平移 +1000 → 变换后 rect 远在右侧，可见窗口落在 rect 外
    canvas.getBoundingClientRect = () => ({ left: 1280, top: 60, width: 800, height: 600, right: 2080, bottom: 660 });
    const c = Object.assign(Object.create(TypewriterFeature), {
      _el: root, _canvas: canvas, _state: { mode: 'notes' },
      _canvasOffset: { x: 1000, y: 0, scale: 1 },
      _lastPointerClient: { x: 900, y: 400 },
    });
    // 指针在可见窗口内 → 内容坐标 (900-1280, 400-60) = (-380,340)
    expect(TypewriterFeature._pasteAnchor.call(c)).toEqual({ x: -380, y: 340 });
  });
});
