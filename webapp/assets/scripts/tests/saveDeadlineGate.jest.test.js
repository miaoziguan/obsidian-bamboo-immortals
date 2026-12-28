/**
 * @jest-environment jsdom
 */
// 【最迟落盘闸】回归锁（复盘 P1，2026-12-28）：
// 连续输入会不断重置 350ms 防抖——持续打字期间若进程被硬杀（无 pagehide /
// visibilitychange / beforeDetach 兜底机会），自上次停顿以来的全部输入都会丢。
// 本闸保证：连续输入时最迟 SAVE_MAX_WAIT 必落盘一次；防抖先到则撤闸（不重复写）；
// 切档丢弃窗口内不写；flushSave / clearSaveTimers 双清不留孤儿写。
// 与数据安全体系的耦合口径：触发走同一条串行保存队列 _enqueueSave，
// 不绕过原子写 / 哨兵 / 读失败暂停任何一环（那些闸门在 _enqueueSave 下游，天然生效）。
const { loadModule } = require('./__helpers__/testUtils');
loadModule('handlers/features/twConfig.js', []);   // 副作用：全部共享常量挂 globalThis
const { PersistenceCoordinator } = loadModule('handlers/features/PersistenceCoordinator.js', ['PersistenceCoordinator']);

const DEBOUNCE = globalThis.SAVE_DEBOUNCE;
const MAX_WAIT = globalThis.SAVE_MAX_WAIT;

function makeCtx() {
  return { ctrl: { _switching: false, _saveTimer: null, _saveDeadlineTimer: null } };
}
function spyEnqueue() {
  return jest.spyOn(PersistenceCoordinator, '_enqueueSave').mockImplementation(() => Promise.resolve());
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

test('连续输入不断重置防抖：DEBOUNCE 内不落盘，deadline 于 MAX_WAIT 兜底恰好一次', () => {
  const ctx = makeCtx();
  const spy = spyEnqueue();
  try {
    for (let i = 0; i < 20; i++) {
      PersistenceCoordinator.scheduleSave(ctx);
      jest.advanceTimersByTime(100);   // 每 100ms 一次输入：防抖从未安静满 DEBOUNCE
    }
    expect(spy).not.toHaveBeenCalled();   // 2s 连续输入：防抖一直被重置 → 0 次（旧行为的丢失窗口）
    PersistenceCoordinator.scheduleSave(ctx);   // t=2000 再排一次（deadline 已于 t=0 置位、未被重置）
    jest.advanceTimersByTime(MAX_WAIT);         // 跨过 t=3000：deadline 到点
    expect(spy).toHaveBeenCalledTimes(1);
    expect(ctx.ctrl._saveTimer).toBeNull();           // 防抖被 deadline 撤掉
    expect(ctx.ctrl._saveDeadlineTimer).toBeNull();   // 闸触发后自清
    jest.advanceTimersByTime(5000);
    expect(spy).toHaveBeenCalledTimes(1);             // 不产生第二次写
  } finally { spy.mockRestore(); }
});

test('停顿 DEBOUNCE：防抖先落盘并撤掉 deadline，同一次变更不写两次', () => {
  const ctx = makeCtx();
  const spy = spyEnqueue();
  try {
    PersistenceCoordinator.scheduleSave(ctx);
    expect(ctx.ctrl._saveDeadlineTimer).not.toBeNull();   // 闸已武装
    jest.advanceTimersByTime(DEBOUNCE);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(ctx.ctrl._saveDeadlineTimer).toBeNull();       // 防抖先到 → 撤闸
    jest.advanceTimersByTime(MAX_WAIT + 1000);
    expect(spy).toHaveBeenCalledTimes(1);                 // 无重复写
  } finally { spy.mockRestore(); }
});

test('deadline 触发遇切档窗口：丢弃（旧档已由 _persistDoc 完整落盘）', () => {
  const ctx = makeCtx();
  const spy = spyEnqueue();
  try {
    PersistenceCoordinator.scheduleSave(ctx);
    ctx.ctrl._switching = true;
    jest.advanceTimersByTime(MAX_WAIT);
    expect(spy).not.toHaveBeenCalled();
    expect(ctx.ctrl._saveDeadlineTimer).toBeNull();
    // 窗口结束后的新输入重新武装双 timer，恢复正常落盘
    ctx.ctrl._switching = false;
    PersistenceCoordinator.scheduleSave(ctx);
    jest.advanceTimersByTime(DEBOUNCE);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally { spy.mockRestore(); }
});

test('flushSave 立即落盘并双清 timer，不留延迟写', () => {
  const ctx = makeCtx();
  const spy = spyEnqueue();
  try {
    PersistenceCoordinator.scheduleSave(ctx);
    PersistenceCoordinator.flushSave(ctx);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(ctx.ctrl._saveTimer).toBeNull();
    expect(ctx.ctrl._saveDeadlineTimer).toBeNull();
    jest.advanceTimersByTime(10000);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally { spy.mockRestore(); }
});

test('clearSaveTimers 双清：闸与防抖都不再触发', () => {
  const ctx = makeCtx();
  const spy = spyEnqueue();
  try {
    PersistenceCoordinator.scheduleSave(ctx);
    PersistenceCoordinator.clearSaveTimers(ctx);
    expect(ctx.ctrl._saveTimer).toBeNull();
    expect(ctx.ctrl._saveDeadlineTimer).toBeNull();
    jest.advanceTimersByTime(MAX_WAIT + DEBOUNCE);
    expect(spy).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); }
});
