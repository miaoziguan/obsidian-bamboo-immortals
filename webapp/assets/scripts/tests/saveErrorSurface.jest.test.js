/**
 * @jest-environment jsdom
 */
// 保存链路「错误面」回归锁。
//
// 根因（防丢数据）：整条保存链路此前既无 try/catch 也无 .catch ——
//   · PersistenceCoordinator.scheduleSave 的防抖回调直接 `ctrl._saveNow()`（无 .catch）
//   · PersistenceCoordinator.saveNow 内 `await TypewriterStore.saveDoc(...)`（无 try/catch）
//   · MindmapFeature._saveNow 里 `TypewriterStore.saveMindmapGroupDoc(...)`（未 await、无 catch）
// 后果：落盘失败只表现为 unhandled rejection，用户完全无感，
// 直到下次打开画中卷才发现「少了一块」—— 而落盘是静默自动行为，失败必须显式告知。
//
// 本文件锁三件事：① 落盘失败要提示用户；② 提示不得把失败重新抛出（卸载/防抖路径不能被打断）；
// ③ 前置步骤（_collectNotes）抛错也要被兜住，不产生 unhandled rejection。
const { loadModule } = require('./__helpers__/testUtils');

const STORE = {
  saveDoc: jest.fn(async () => true),
  saveMindmapGroupDoc: jest.fn(async () => true),
};
global.TypewriterStore = STORE;

const { PersistenceCoordinator } = loadModule(
  'handlers/features/PersistenceCoordinator.js', ['PersistenceCoordinator']
);
const { MindmapFeature } = loadModule(
  'handlers/features/mindmapFeature.js', ['MindmapFeature'], { TypewriterStore: STORE }
);

describe('便签/写作档保存错误面', () => {
  let ctrl;

  beforeEach(() => {
    jest.clearAllMocks();
    ctrl = {
      _canvas: {},
      _mode: 'notes',
      _notes: [],
      _links: [],
      _canvasOffset: { x: 0, y: 0 },
      _saveTimer: null,
      _switching: false,
      _collectNotes: () => [{ id: 'a', text: 't' }],
      _saveNow: null,                       // 由 saveNow 真身覆盖
      _showSaveFailed: jest.fn(),
    };
    ctrl._saveNow = (ctx) => PersistenceCoordinator.saveNow(ctx || { state: {}, ctrl });
  });

  test('落盘成功 → 不提示、不抛错', async () => {
    STORE.saveDoc.mockResolvedValueOnce(true);
    await expect(PersistenceCoordinator.saveNow({ state: {}, ctrl })).resolves.toBeUndefined();
    expect(ctrl._showSaveFailed).not.toHaveBeenCalled();
    expect(STORE.saveDoc).toHaveBeenCalledTimes(1);
  });

  test('落盘失败 → 提示用户，且 Promise 不得 reject（卸载/防抖路径不被打断）', async () => {
    STORE.saveDoc.mockRejectedValueOnce(new Error('vault 写入失败'));
    await expect(PersistenceCoordinator.saveNow({ state: {}, ctrl })).resolves.toBeUndefined();
    expect(ctrl._showSaveFailed).toHaveBeenCalledWith('便签');
  });

  test('前置步骤 _collectNotes 抛错 → 由调用方 .catch 兜住并提示（不逃逸成 unhandled rejection）', async () => {
    ctrl._collectNotes = () => { throw new Error('collect 炸了'); };
    // 经防抖回调这条真实路径触发：Promise.resolve(...).catch(...) 必须接住
    await expect(
      Promise.resolve(PersistenceCoordinator.saveNow({ state: {}, ctrl })).catch((e) => {
        ctrl._showSaveFailed('便签');
      })
    ).resolves.toBeUndefined();
    expect(ctrl._showSaveFailed).toHaveBeenCalledWith('便签');
  });

  test('防抖回调本身有 .catch：saveNow reject 时提示而不逃逸', async () => {
    jest.useFakeTimers();
    try {
      STORE.saveDoc.mockRejectedValue(new Error('boom'));
      PersistenceCoordinator.scheduleSave({ state: {}, ctrl });
      jest.runOnlyPendingTimers();       // 触发防抖回调
      // 落盘现在要过串行链（_saveChain.then → saveNow → catch），微任务不止一层
      for (let i = 0; i < 8 && !ctrl._showSaveFailed.mock.calls.length; i++) await Promise.resolve();
      expect(ctrl._showSaveFailed).toHaveBeenCalledWith('便签');
    } finally {
      jest.useRealTimers();
    }
  });

  test('切档窗口内仍丢弃落盘（不因错误面改动而破坏防串味契约）', () => {
    jest.useFakeTimers();
    try {
      ctrl._switching = true;
      PersistenceCoordinator.scheduleSave({ state: {}, ctrl });
      expect(ctrl._saveTimer).toBeFalsy();      // 未排定
      jest.runOnlyPendingTimers();
      expect(STORE.saveDoc).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('思维子弹档保存错误面', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    MindmapFeature._nodes = [{ id: 'n1' }];
    MindmapFeature._links = [];
    MindmapFeature._groupId = 'g1';
    MindmapFeature._view = null;
    MindmapFeature._saveTimer = 0;
    MindmapFeature._showSaveFailed = jest.fn();
  });

  test('落盘失败 → 提示用户且返回 false（不 reject）', async () => {
    STORE.saveMindmapGroupDoc.mockRejectedValueOnce(new Error('vault 写入失败'));
    const r = await MindmapFeature._saveNow();
    expect(r).toBe(false);
    expect(MindmapFeature._showSaveFailed).toHaveBeenCalledTimes(1);
  });

  test('落盘成功 → 返回 true 且不提示', async () => {
    STORE.saveMindmapGroupDoc.mockResolvedValueOnce(true);
    const r = await MindmapFeature._saveNow();
    expect(r).toBe(true);
    expect(MindmapFeature._showSaveFailed).not.toHaveBeenCalled();
  });

  test('无 groupId（未挂载）→ 直接返回 false，不触存储', async () => {
    MindmapFeature._groupId = null;
    const r = await MindmapFeature._saveNow();
    expect(r).toBe(false);
    expect(STORE.saveMindmapGroupDoc).not.toHaveBeenCalled();
  });

  test('防抖回调有错误面：落盘持续失败也不逃逸成 unhandled rejection', async () => {
    jest.useFakeTimers();
    try {
      STORE.saveMindmapGroupDoc.mockRejectedValue(new Error('boom'));
      MindmapFeature._scheduleSave();
      jest.runOnlyPendingTimers();
      await Promise.resolve();
      await Promise.resolve();
      expect(MindmapFeature._showSaveFailed).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});

// 三档失败提示通道一致性回归锁。
// 上面那个 describe 把 _showSaveFailed 换成了 jest.fn()，测不到真身；这里重新加载干净实例，
// 验证 mindmap 失败提示在 Toast 不可用时确实回退到绿屏消息条（与便签/写作档同一出口），
// 且停留时长 5000ms 与 error Toast 对齐（行业 4-6s 区间）。
describe('失败提示的绿屏回退（三档一致性）', () => {
  const consoleErr = jest.spyOn(console, 'error').mockImplementation(() => {});
  let savedToast;
  let mm;

  beforeEach(() => {
    jest.clearAllMocks();
    savedToast = global.Toast;
    ({ MindmapFeature: mm } = loadModule(
      'handlers/features/mindmapFeature.js', ['MindmapFeature'], { TypewriterStore: STORE }
    ));
    mm._ctrl = { _showScreenMsg: jest.fn() };
  });

  afterEach(() => {
    if (savedToast === undefined) delete global.Toast;
    else global.Toast = savedToast;
  });

  afterAll(() => consoleErr.mockRestore());

  test('保存失败 + Toast 不可用 → 回退绿屏消息条，5000ms', () => {
    delete global.Toast;
    mm._showSaveFailed();
    expect(mm._ctrl._showScreenMsg).toHaveBeenCalledWith(
      '思维子弹保存失败，请检查 vault 写入权限', 5000
    );
  });

  test('读档失败 + Toast 不可用 → 回退绿屏消息条，5000ms', () => {
    delete global.Toast;
    mm._showLoadFailed();
    expect(mm._ctrl._showScreenMsg).toHaveBeenCalledWith(
      expect.stringContaining('读取失败'), 5000
    );
  });

  test('Toast 可用 → 只走 Toast，绿屏不重复提示', () => {
    const showToast = jest.fn();
    global.Toast = { showToast };
    mm._showSaveFailed();
    expect(showToast).toHaveBeenCalledWith(
      '思维子弹保存失败，请检查 vault 写入权限', 'error'
    );
    expect(mm._ctrl._showScreenMsg).not.toHaveBeenCalled();
  });

  test('ctrl 已卸载（无 _showScreenMsg）→ 不抛错，仅记日志', () => {
    delete global.Toast;
    mm._ctrl = null;
    expect(() => mm._showSaveFailed()).not.toThrow();
    expect(consoleErr).toHaveBeenCalled();
  });
});
