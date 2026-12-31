/**
 * @jest-environment jsdom
 */
// 回归锁：UI 偏好归一化单一入口（dataIO.js 的 normalizeUiPreferences + UI_PREFERENCE_KEYS）。
// 四处导出兜底 / 导入恢复必须同源，禁止再各抄一份映射导致 userThemeChosen / autoSaveInterval 漂移。
const { loadModule } = require('./__helpers__/testUtils');

function load(globals = {}) {
  return loadModule(
    'handlers/dataIO.js',
    ['normalizeUiPreferences', 'UI_PREFERENCE_KEYS', 'DataIO'],
    Object.assign({
      DATA_VERSION: 1,
      store: {
        getState: () => ({ ui: {} }), getDateKey: () => '2026-12-30',
        loadFromStorage: async () => {}, _recalibrateStats: () => {},
      },
      storageManager: {
        putSetting: async () => {}, importData: async () => {},
        getAllSettings: async () => ({}), exportAllData: async () => ({}),
      },
    }, globals),
  );
}

const BASE_UI = {
  isDarkMode: true,
  currentTheme: 'lotus',
  autoSyncTheme: false,
  userThemeChosen: true,
  weatherEnabled: false,
  weatherCity: '杭州',
  weatherExpanded: false,
  quoteSource: 'custom',
  quoteEnabled: false,
  displayWidth: '1200',
  displayFontScale: '1.1',
  displayGapScale: '1.2',
  displayHue: '30',
  displayLightness: '0.5',
  displayBackgroundEnabled: 'true',
};

describe('normalizeUiPreferences —— 唯一归一化入口', () => {
  test('键集合与 UI_PREFERENCE_KEYS 严格一致（新增偏好必须同时登记键表）', () => {
    const { normalizeUiPreferences, UI_PREFERENCE_KEYS } = load();
    const pref = normalizeUiPreferences({ ui: BASE_UI });
    expect(Object.keys(pref).sort()).toEqual([...UI_PREFERENCE_KEYS].sort());
  });

  test('布尔偏好落成字符串 true/false，明暗与主题按 ui 字段映射', () => {
    const { normalizeUiPreferences } = load();
    const pref = normalizeUiPreferences({ ui: BASE_UI });
    expect(pref.theme).toBe('dark');
    expect(pref.colorTheme).toBe('lotus');
    expect(pref.autoSyncTheme).toBe('false');
    expect(pref.userThemeChosen).toBe('true');
    expect(pref.weatherEnabled).toBe('false');
    expect(pref.weatherExpanded).toBe('false');
    expect(pref.quoteEnabled).toBe('false');
    expect(pref.autoSaveInterval).toBe('2000');
    expect(pref.weatherCity).toBe('杭州');
    expect(pref.displayWidth).toBe('1200');
  });

  test('缺省状态给出安全默认值，空 state 不抛错', () => {
    const { normalizeUiPreferences } = load();
    expect(normalizeUiPreferences(null)).toEqual(normalizeUiPreferences({ ui: {} }));
    const pref = normalizeUiPreferences({ ui: {} });
    expect(pref.theme).toBe('light');
    expect(pref.colorTheme).toBe('bamboo');
    // 缺省项与 store.js 初始 ui 的默认开启项一致
    expect(pref.autoSyncTheme).toBe('true');
    expect(pref.weatherEnabled).toBe('true');
    expect(pref.weatherExpanded).toBe('true');
    expect(pref.quoteEnabled).toBe('true');
    expect(pref.userThemeChosen).toBe('false');
    expect(pref.weatherCity).toBe('');
    expect(pref.displayFontScale).toBe('');
  });

  test('单文件导入 settings 时保留 userThemeChosen 与 autoSaveInterval（不再写成空串）', async () => {
    const written = {};
    const storageManager = { putSetting: async (k, v) => { written[k] = v; } };
    const { DataIO } = load({
      storageManager,
      store: { getState: () => ({ ui: BASE_UI }) },
    });
    await DataIO._importSingleType('settings', null, {
      theme: 'light', userThemeChosen: 'false', autoSaveInterval: '999', balance: 42,
    });
    expect(written.theme).toBe('dark');
    expect(written.userThemeChosen).toBe('true');
    expect(written.autoSaveInterval).toBe('2000');
    expect(written.balance).toBe(42);
  });

  test('单文件导出 settings 兜底与归一化入口同源', async () => {
    const capture = captureDownload();
    const state = { ui: BASE_UI, balance: 77, stats: { totalSpent: 3 } };
    const { DataIO, normalizeUiPreferences } = load({
      store: { getState: () => state, getDateKey: () => '2026-12-30' },
      storageManager: { getAllSettings: async () => ({}) },
    });
    await DataIO._exportSingle('settings', 'settings');
    expect(JSON.parse(capture())).toEqual({
      ...normalizeUiPreferences(state), balance: 77, shopStats: { totalSpent: 3 },
    });
  });

  test('整包导出 state 兜底与归一化入口同源', async () => {
    const capture = captureDownload();
    const state = { ui: BASE_UI, data: {}, globalGoals: [], balance: 77, stats: { totalSpent: 3 }, purchaseHistory: {}, incomeHistory: {} };
    const { DataIO, normalizeUiPreferences } = load({
      store: { getState: () => state, getDateKey: () => '2026-12-30' },
      storageManager: { exportAllData: async () => ({}) },
    });
    await DataIO._doExport('daily-review-data', 'all');
    const exported = JSON.parse(capture());
    expect(exported.settings).toEqual({
      ...normalizeUiPreferences(state), balance: 77, shopStats: { totalSpent: 3 },
    });
  });

  test('整包导入恢复 UI 偏好与归一化入口同源（含 userThemeChosen）', async () => {
    const written = {};
    let imported = false;
    const state = { ui: BASE_UI };
    const { DataIO, normalizeUiPreferences } = load({
      store: { getState: () => state, loadFromStorage: async () => {}, _recalibrateStats: () => {} },
      storageManager: {
        importData: async () => { imported = true; },
        putSetting: async (k, v) => { written[k] = v; },
      },
    });
    const res = await DataIO.importData({
      settings: { theme: 'light', userThemeChosen: 'false', autoSaveInterval: '999', balance: 1 },
      days: { '2026-12-30': {} },
    }, { strategy: 'overwrite', scope: 'all' });
    expect(res.success).toBe(true);
    expect(imported).toBe(true);
    expect(written).toEqual(normalizeUiPreferences(state));
  });
});

/** 拦截 jsdom 的 Blob / URL.createObjectURL / a.click，返回读取最近一次下载 JSON 的函数 */
function captureDownload() {
  let last = '';
  const RealBlob = global.Blob;
  global.Blob = class {
    constructor(parts) { last = parts.join(''); }
  };
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = () => {};
  return () => {
    global.Blob = RealBlob;
    HTMLAnchorElement.prototype.click = click;
    return last;
  };
}
