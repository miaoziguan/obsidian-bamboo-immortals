import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AbstractInputSuggest, TFolder, createMockApp, Setting } from '../../../test/mocks/obsidian';
import { FolderInputSuggest } from '../folderSuggest';
import { PluginSettings } from '../PluginSettings';

/**
 * 主题动效文件夹逐键迁移回归。
 *
 * 曾经的 bug：ResourcePage 的 themePath 输入框在 onChange（每敲一个字符）里直接
 * 调 migrateDataDir，把输入中间态当成目标目录 → 创建 B / Ba 之类前缀目录；
 * 且每次迁移都以「上一次的前缀」为源，异步链式依赖一旦某步早退，后续目录
 * 全部漏建（用户表述：只截取前面一部分，把 mboo 吞掉了）。
 * 修复：与数据目录一致，改用 bindFolderMigration，只在 blur/Enter 提交时迁移。
 */

/** 驱动真实设置页，拿到「主题动效文件夹」输入框（不用复制一份伪业务逻辑） */
function renderThemeInput(app: any, plugin: any): any {
  const tab = new PluginSettings(app, plugin);
  const resource = (tab.getSettingDefinitions() as any[]).find((d) => d.name === '资源');
  expect(resource).toBeDefined();
  (resource as any).page().display();
  const setting = (Setting as any).created.find((s: any) => s.name === '主题动效文件夹');
  expect(setting).toBeDefined();
  return setting.text;
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('主题动效文件夹：逐键输入不建目录，提交才迁移', () => {
  beforeEach(() => {
    (Setting as any).created.length = 0;
    (AbstractInputSuggest as any).created.length = 0;
    // scheduleSaveSettings 走 window.setTimeout；node 测试环境不需要真落盘
    vi.stubGlobal('window', { setTimeout: () => 1, clearTimeout: () => {} });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('逐键输入只更新内存值；中间前缀目录不被创建；blur 才一次性复制旧主题', async () => {
    const { app, adapter } = createMockApp();
    await adapter.mkdir('竹林动效主题');
    await adapter.write('竹林动效主题/old.js', '__bamboo_theme__');
    const plugin = { app, settings: { themePath: '竹林动效主题', noisePath: '' }, saveSettings: vi.fn() };
    const text = renderThemeInput(app, plugin);

    for (const v of [
      '00. Assets/B',
      '00. Assets/Ba',
      '00. Assets/Bam',
      '00. Assets/Bamb',
      '00. Assets/Bambo',
      '00. Assets/Bamboo',
    ]) {
      text.simulateInput(v);
    }
    await tick(); // 旧实现的异步迁移会在这段时间里建出 B / Ba

    expect(plugin.settings.themePath).toBe('00. Assets/Bamboo');
    expect(await adapter.exists('00. Assets/B')).toBe(false);
    expect(await adapter.exists('00. Assets/Ba')).toBe(false);
    expect(await adapter.exists('00. Assets/Bamboo')).toBe(false); // 提交前不迁移

    text.inputEl.blur();
    await tick();

    expect(await adapter.exists('00. Assets/Bamboo/old.js')).toBe(true);
    expect(await adapter.exists('竹林动效主题/old.js')).toBe(true); // 复制式：旧目录不删
    expect(await adapter.exists('00. Assets/B')).toBe(false);
    expect(await adapter.exists('00. Assets/Ba')).toBe(false);
  });

  it('回车提交与失焦等价，且值未变时不重复迁移', async () => {
    const { app, adapter } = createMockApp();
    await adapter.mkdir('竹林动效主题');
    await adapter.write('竹林动效主题/old.js', '__bamboo_theme__');
    const plugin = { app, settings: { themePath: '竹林动效主题', noisePath: '' }, saveSettings: vi.fn() };
    const text = renderThemeInput(app, plugin);

    text.simulateInput('00. Assets/Bamboo');
    await tick();
    expect(await adapter.exists('00. Assets/Bamboo')).toBe(false);

    text.inputEl.dispatch('keydown', { key: 'Enter', preventDefault() {} });
    await tick();
    expect(await adapter.exists('00. Assets/Bamboo/old.js')).toBe(true);

    const mkdirSpy = vi.spyOn(adapter, 'mkdir');
    text.inputEl.blur();
    await tick();
    expect(mkdirSpy).not.toHaveBeenCalled();
  });

  it('选中文件夹建议时直接提交最终路径，不产生输入中间态目录', async () => {
    const { app, adapter } = createMockApp();
    await adapter.mkdir('竹林动效主题');
    await adapter.write('竹林动效主题/old.js', '__bamboo_theme__');
    const plugin = { app, settings: { themePath: '竹林动效主题', noisePath: '' }, saveSettings: vi.fn() };
    const text = renderThemeInput(app, plugin);
    const suggest = AbstractInputSuggest.created.find((s: any) => s.inputEl === text.inputEl) as unknown as FolderInputSuggest;

    // 建议弹层的 mousedown 必须阻止默认行为，否则 Obsidian 会先 blur 输入框并误提交中间态。
    const preventDefault = vi.fn();
    ((suggest as any).suggestEl as any).dispatch('mousedown', { preventDefault });
    expect(preventDefault).toHaveBeenCalled();

    text.simulateInput('00. Assets/Bamb');
    suggest.selectSuggestion(new TFolder('00. Assets/Bamboo') as any, {} as any);
    await tick();

    expect(plugin.settings.themePath).toBe('00. Assets/Bamboo');
    expect(await adapter.exists('00. Assets/Bamb')).toBe(false);
    expect(await adapter.exists('00. Assets/Bamboo/old.js')).toBe(true);
  });

  it('建议弹层打开时按 Enter：先选中完整路径再提交，不迁移中间态', async () => {
    const { app, adapter } = createMockApp();
    await adapter.mkdir('竹林动效主题');
    await adapter.write('竹林动效主题/old.js', '__bamboo_theme__');
    const plugin = { app, settings: { themePath: '竹林动效主题', noisePath: '' }, saveSettings: vi.fn() };
    const text = renderThemeInput(app, plugin);
    const suggest = AbstractInputSuggest.created.find((s: any) => s.inputEl === text.inputEl) as unknown as FolderInputSuggest;

    text.simulateInput('00. Assets/Bamb');
    text.inputEl.dispatch('keydown', { key: 'Enter', preventDefault() {} });
    suggest.selectSuggestion(new TFolder('00. Assets/Bamboo') as any, {} as any); // Obsidian 的同次 keydown 处理
    await tick();

    expect(plugin.settings.themePath).toBe('00. Assets/Bamboo');
    expect(await adapter.exists('00. Assets/Bamb')).toBe(false);
    expect(await adapter.exists('00. Assets/Bamboo/old.js')).toBe(true);
  });

  it('建议框只会选已存在的目录：合并复制时同名文件保留目标侧', async () => {
    const { app, adapter } = createMockApp();
    await adapter.mkdir('竹林动效主题');
    await adapter.write('竹林动效主题/old.js', '__bamboo_theme__');
    await adapter.mkdir('00. Assets/Bamboo');
    await adapter.write('00. Assets/Bamboo/keep.js', 'target-version');
    const plugin = { app, settings: { themePath: '竹林动效主题', noisePath: '' }, saveSettings: vi.fn() };
    const text = renderThemeInput(app, plugin);

    text.simulateInput('00. Assets/Bamboo');
    text.inputEl.blur();
    await tick();

    expect(await adapter.read('00. Assets/Bamboo/keep.js')).toBe('target-version');
    expect(await adapter.read('00. Assets/Bamboo/old.js')).toBe('__bamboo_theme__');
  });
});
