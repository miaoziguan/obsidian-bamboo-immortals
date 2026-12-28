/**
 * @jest-environment jsdom
 */
// 【方向键微调】回归锁（2026-12-28 行业对标补缺）：方向键整体移动选中集（卡片 + 自由贴纸）。
// 锁四件事：①卡片单趟 setPositions 提交且 DOM left/top 同步；②自由贴纸随动、依附贴纸
// 绝不覆写 %/em（「多选拖动贴纸弹飞」事故的口径延续）；③连按合并为一步撤销（≤750ms 窗口）；
// ④落位即 flushSave（与拖拽松手同口径）。键位接线（Arrow* 分支 + Shift 大步 + 修饰键放行）
// 以源码结构断言钉住。
const { loadModule } = require('./__helpers__/testUtils');
loadModule('handlers/features/twConfig.js', []);
global.WritingDoc = loadModule('handlers/features/writingDoc.js', ['WritingDoc']).WritingDoc;
global.ModePolicy = loadModule('handlers/features/modePolicy.js', ['ModePolicy']).ModePolicy;
const { CardInteractions } = loadModule('handlers/features/CardInteractions.js', ['CardInteractions']);
const fs = require('fs');
const path = require('path');

function makeEl(id, x, y, cls) {
  const el = {
    classList: { contains: (c) => c === cls },
    dataset: id ? { id } : {},
    style: { left: x + 'px', top: y + 'px' },
  };
  return el;
}

function makeCtx(notes, els, opts) {
  const o = opts || {};
  const undoPush = jest.fn();
  const flushSave = jest.fn();
  const ctrl = {
    _selected: new Set(els),
    _notes: notes,
    _undoStack: { push: undoPush },
    _materialMarket: o.mm || null,
    _nudgeAt: o.nudgeAt || 0,
    _scheduleRenderLinks: jest.fn(),
    _updateSelBar: jest.fn(),
    _invalidateGeo: jest.fn(),
    _flushSave: flushSave,
    _scheduleSave: jest.fn(),
  };
  return { ctx: { state: { mode: 'notes' }, ctrl }, undoPush, flushSave, ctrl };
}

test('方向键微调：卡片单趟提交，DOM 与模型同步，落位即 flushSave', () => {
  const notes = [
    { id: 'a', x: 100, y: 50, text: '' },
    { id: 'b', x: 200, y: 80, text: '' },
  ];
  const els = [makeEl('a', 100, 50, 'tw-card'), makeEl('b', 200, 80, 'tw-card')];
  const { ctx, undoPush, flushSave, ctrl } = makeCtx(notes, els);
  const ok = CardInteractions.nudgeSelection(ctx, 1, 0);
  expect(ok).toBe(true);
  expect(els[0].style.left).toBe('101px');
  expect(els[1].style.left).toBe('201px');
  expect(ctrl._notes[0].x).toBe(101);   // setPositions 不可变：新数组在 ctrl._notes
  expect(ctrl._notes[1].x).toBe(201);
  expect(ctrl._notes[0].y).toBe(50);   // y 不动
  expect(undoPush).toHaveBeenCalledTimes(1);   // 首次微调前留档
  expect(flushSave).toHaveBeenCalledTimes(1);  // 位置即数据 → 立即落盘
  expect(ctrl._scheduleRenderLinks).toHaveBeenCalled();
});

test('连按合并为一步撤销：≤750ms 内不再 push，仍照常移动', () => {
  const notes = [{ id: 'a', x: 0, y: 0, text: '' }];
  const els = [makeEl('a', 0, 0, 'tw-card')];
  const { ctx, undoPush, ctrl } = makeCtx(notes, els);
  CardInteractions.nudgeSelection(ctx, 1, 0);
  CardInteractions.nudgeSelection(ctx, 1, 0);
  CardInteractions.nudgeSelection(ctx, -1, 0);
  expect(undoPush).toHaveBeenCalledTimes(1);   // 三次连按 = 一步
  expect(els[0].style.left).toBe('1px');       // +1 +1 -1
  expect(ctrl._notes[0].x).toBe(1);
});

test('自由贴纸随动并落盘；依附贴纸绝不覆写（parentId 守卫）', () => {
  const recFree = { x: 10, y: 20, w: 60, h: 60, parentId: null };
  const recAttached = { x: '60%', y: '2em', parentId: 'a' };
  const elFree = { classList: { contains: (c) => c === 'bm-sticker' }, dataset: {}, style: {} };
  const elAttached = { classList: { contains: (c) => c === 'bm-sticker' }, dataset: {}, style: {} };
  const mm = {
    recForEl: (el) => (el === elFree ? recFree : recAttached),
    _saveStickers: jest.fn(),
  };
  const els = [elFree, elAttached];
  const { ctx } = makeCtx([], els, { mm });
  CardInteractions.nudgeSelection(ctx, 2, 3);
  expect(recFree.x).toBe(12);
  expect(recFree.y).toBe(23);
  expect(mm._saveStickers).toHaveBeenCalledTimes(1);
  expect(recAttached.x).toBe('60%');   // %/em 口径不被 px 覆写（弹飞事故回归点）
  expect(recAttached.y).toBe('2em');
});

test('键位接线：Arrow* 分支存在、Shift 大步、修饰键与拖拽态放行、输入态不劫持', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'handlers', 'features', 'CardInteractions.js'), 'utf8');
  expect(src).toMatch(/lastIndexOf\('Arrow', 0\)/);
  expect(src).toMatch(/nudgeSelection\(ctx, dx, dy\)/);
  expect(src).toMatch(/e\.shiftKey \? 10 : 1/);
  expect(src).toMatch(/!e\.metaKey && !e\.ctrlKey && !e\.altKey/);   // Alt 另有大用，组合键不劫持
  expect(src).toMatch(/ctrl\._draggingSet \|\| ctrl\._cardGestureCancel/);   // 拖拽/手势中不放行
});
