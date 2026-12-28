import { describe, it, expect } from 'vitest';
import { createMockApp } from '../../../test/mocks/obsidian';
import { VaultStorage } from '../../storage/VaultStorage';
import { resolveLoadedSettings, resolveDataPathFromSafeCopy, writeSettingsSafeCopy, readSettingsSafeCopy } from '../../storage/loadSettingsGuard';

/** Obsidian 1.16.2 loadData() 失败返回 undefined 的防护 + 安全副本自愈回归锁 */
describe('loadSettings 读失败守卫与安全副本自愈', () => {
  const defaults = { theme: 'light', balance: 0 };

  it('loadData 返回 undefined（读取失败）时置位 loadFailed 并回落默认，不合并任何残余', () => {
    const r = resolveLoadedSettings(undefined, defaults);
    expect(r.loadFailed).toBe(true);
    expect(r.settings).toEqual(defaults);
    expect(r.settings).not.toBe(defaults);
  });

  it('loadData 返回 null（首次运行）时允许正常保存', () => {
    const r = resolveLoadedSettings(null, defaults);
    expect(r.loadFailed).toBe(false);
    expect(r.settings).toEqual(defaults);
  });

  it('loadData 返回有效对象时合并默认值', () => {
    const r = resolveLoadedSettings({ theme: 'dark' }, defaults);
    expect(r.loadFailed).toBe(false);
    expect(r.settings).toEqual({ theme: 'dark', balance: 0 });
  });

  it('data.json 读失败时仅从安全副本提取 dataPath，非法值返回 null', () => {
    expect(resolveDataPathFromSafeCopy({ dataPath: '画中卷/数据', theme: 'dark' })).toBe('画中卷/数据');
    expect(resolveDataPathFromSafeCopy({ dataPath: '  画中卷/数据  ' })).toBe('画中卷/数据');
    expect(resolveDataPathFromSafeCopy({ dataPath: 123 })).toBeNull();
    expect(resolveDataPathFromSafeCopy({ dataPath: '   ' })).toBeNull();
    expect(resolveDataPathFromSafeCopy(['a'])).toBeNull();
    expect(resolveDataPathFromSafeCopy(null)).toBeNull();
  });

  it('安全副本写入后可自动读回，损坏时返回 null', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const p = 'bamboo-review/_settings_safe.json';
    await writeSettingsSafeCopy(storage, p, { theme: 'dark', balance: 42 });
    expect(await readSettingsSafeCopy(storage, p)).toEqual({ theme: 'dark', balance: 42 });
    await mock.adapter.write(p, '坏 JSON');
    expect(await readSettingsSafeCopy(storage, p)).toBeNull();
  });
});
