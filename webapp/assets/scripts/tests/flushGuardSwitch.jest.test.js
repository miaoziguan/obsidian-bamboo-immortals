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
