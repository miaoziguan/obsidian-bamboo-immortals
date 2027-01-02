/**
 * @jest-environment jsdom
 */
// 落盘兜底守卫：切档窗口（_switching）内 pagehide/visibilitychange 不得 saveNow，
// 否则会用「新档 key + 旧档 notes」覆盖新档文件（setMode 的 _persistDoc(prev) 已落旧档，跳过安全）。
const { loadModule } = require('./__helpers__/testUtils');

global.MindmapFeature = { isActive: () => false, stats: () => ({ count: 0, depth: 0 }) };
// flush guard 现经 PersistenceCoordinator.clearSaveTimers 清双 timer，需注入供 eval 环境解析
const { PersistenceCoordinator } = loadModule('handlers/features/PersistenceCoordinator.js', ['PersistenceCoordinator']);
const { TypewriterFeature: feature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], { PersistenceCoordinator });

function fireHidden() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('落盘兜底的切档守卫', () => {
  afterEach(() => {
    feature._unbindFlushGuards.call({ _flushHandler: feature._flushHandler });
    feature._flushHandler = null;
  });

  test('_switching=true → 跳过 saveNow', () => {
    const saveNow = jest.fn(async () => {});
    const ctx = { _switching: true, _saveTimer: null, _saveNow: saveNow, _flushHandler: null };
    feature._bindFlushGuards.call(ctx);
    fireHidden();
    expect(saveNow).not.toHaveBeenCalled();
  });

  test('_switching=false → 正常 saveNow', () => {
    const saveNow = jest.fn(async () => {});
    const ctx = { _switching: false, _saveTimer: null, _saveNow: saveNow, _flushHandler: null };
    feature._bindFlushGuards.call(ctx);
    fireHidden();
    expect(saveNow).toHaveBeenCalledTimes(1);
  });

  test('visibilityState=visible → 不 saveNow（后台切回不算隐藏）', () => {
    const saveNow = jest.fn(async () => {});
    const ctx = { _switching: false, _saveTimer: null, _saveNow: saveNow, _flushHandler: null };
    feature._bindFlushGuards.call(ctx);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(saveNow).not.toHaveBeenCalled();
  });
});

// ── P1-1：画布不可测（hidden/未布局）时以非空模型兜底落盘 ───────────────
// 背景（全量审计 P1-1）：collectNotes 自 P8 起只返回 _notes 的深拷贝，null 仅仅因为画布
// 不可测；「编辑 → 立即隐藏视图 → 关闭」复合场景下防抖/deadline/beforeDetach flush 全部
// no-op，防抖窗口内的编辑永久丢失（挂起待补存救不了：卸载后 iframe 销毁，永远没有
// 「重新可见」）。模型即唯一真源，hidden 期间无交互 → 模型 = 最后可见状态，兜底安全。
describe('P1-1：画布不可测时以非空模型兜底落盘', () => {
  const realSave = jest.fn(async () => {});
  beforeEach(() => {
    global.TypewriterStore = { saveDoc: realSave, docLoadFailed: () => false };
    realSave.mockClear();
  });

  function mkCtx(over = {}) {
    const canvas = document.createElement('div');
    return { state: {}, ctrl: Object.assign({
      _canvas: canvas,                          // 只需 truthy（saveNow 顶部守卫）
      _mode: 'notes',
      _collectNotes: () => null,                // 画布不可测：collectNotes 返回 null
      _notes: [{ id: 'n1', text: '隐藏前的最后编辑' }],
      _links: [],
      _canvasOffset: { x: 1, y: 2 },
      _restoring: false,
      _showSaveFailed: jest.fn(),
    }, over) };
  }

  test('collectNotes null + 非空模型 → 以模型兜底走 saveDoc（notes 来自模型）', async () => {
    const ctx = mkCtx();
    await PersistenceCoordinator.saveNow(ctx);
    expect(realSave).toHaveBeenCalledTimes(1);
    expect(realSave.mock.calls[0][0]).toBe('notes');
    expect(realSave.mock.calls[0][1][0].id).toBe('n1');
    expect(realSave.mock.calls[0][1][0].text).toBe('隐藏前的最后编辑');
  });

  test('_restoring=true → 不兜底（_notes 可能还是旧档，兜底会写坏新档）', async () => {
    await PersistenceCoordinator.saveNow(mkCtx({ _restoring: true }));
    expect(realSave).not.toHaveBeenCalled();
  });

  test('空模型 → 不兜底（不用未载入的空模型覆盖磁盘真数据）', async () => {
    await PersistenceCoordinator.saveNow(mkCtx({ _notes: [] }));
    expect(realSave).not.toHaveBeenCalled();
  });

  test('persistDoc 同口径：画布不可测 + 非空模型 → 落盘', async () => {
    await PersistenceCoordinator.persistDoc(mkCtx(), 'notes');
    expect(realSave).toHaveBeenCalledTimes(1);
  });
});
