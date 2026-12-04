import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMockApp, Setting } from '../../../test/mocks/obsidian';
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
});
