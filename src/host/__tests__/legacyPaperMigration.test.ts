import { describe, it, expect, beforeEach } from 'vitest';
import { __setRequestUrlHandler, createMockApp } from '../../../test/mocks/obsidian';
import { VaultStorage } from '../../storage/VaultStorage';
import {
  ensureLegacyMarketPapers,
  LEGACY_MARKET_PAPERS,
  LEGACY_MARKET_PAPER_VERSION,
  MATERIAL_DIR,
  migrateLegacyMarketPapers,
} from '../legacyPaperMigration';
import type { BambooReviewSettings } from '../../settings/PluginSettings';

function makeSettings(overrides: Partial<BambooReviewSettings> = {}): BambooReviewSettings {
  return {
    materialInstalled: {},
    legacyPapersMigrated: false,
    ...overrides,
  } as BambooReviewSettings;
}

function fakeCode(name: string): string {
  return `window.__bamboo_material_${name} = { type: 'paper', name: '${name}' };`;
}

describe('旧内置六款纸样更新后静默安装', () => {
  beforeEach(() => {
    __setRequestUrlHandler(async () => { throw new Error('未注入'); });
  });

  it('全新迁移：六款全部拉齐落盘、记版本、置完成标记，无需要素之外的数据', async () => {
    const files = new Map<string, string>();
    const settings = makeSettings();
    let saves = 0;
    const urls: string[] = [];
    __setRequestUrlHandler(async (opts) => {
      urls.push(opts.url);
      const m = decodeURIComponent(opts.url).match(/\/materials\/(.+)\.js/);
      const name = m ? m[1] : '';
      if (!LEGACY_MARKET_PAPERS.includes(name as typeof LEGACY_MARKET_PAPERS[number])) {
        throw new Error('404');
      }
      return { status: 200, text: fakeCode(name), headers: {}, arrayBuffer: new ArrayBuffer(0) };
    });

    const res = await migrateLegacyMarketPapers({
      settings,
      saveSettings: async () => { saves++; },
      writeText: async (p, c) => { files.set(p, c); },
    });

    expect(res.done).toBe(true);
    expect(res.installed).toEqual([...LEGACY_MARKET_PAPERS]);
    expect(res.failed).toEqual([]);
    expect(settings.legacyPapersMigrated).toBe(true);
    expect(saves).toBe(1);
    for (const name of LEGACY_MARKET_PAPERS) {
      expect(files.get(`${MATERIAL_DIR}/${name}.js`)).toBe(fakeCode(name));
      expect(settings.materialInstalled?.[name]).toMatchObject({ version: LEGACY_MARKET_PAPER_VERSION });
    }
    // 走多源首选 GitHub API（Accept: raw），而非被污染的 raw 直连
    expect(urls[0]).toContain('api.github.com/repos/miaoziguan/bamboo-material-market/contents/materials/');
  });

  it('已完成迁移时不再联网、不写盘', async () => {
    const settings = makeSettings({ legacyPapersMigrated: true });
    let calls = 0;
    __setRequestUrlHandler(async () => { calls++; throw new Error('不应联网'); });
    const res = await ensureLegacyMarketPapers({
      settings,
      saveSettings: async () => { throw new Error('不应保存'); },
      writeText: async () => { throw new Error('不应写盘'); },
    });
    expect(res.done).toBe(true);
    expect(calls).toBe(0);
  });

  it('用户已手动安装的素材跳过且保留其版本，其余照常补齐', async () => {
    const settings = makeSettings({
      materialInstalled: { 书燕: { version: '1.0.9', installedAt: 123 } },
    });
    const files = new Map<string, string>();
    __setRequestUrlHandler(async (opts) => {
      const name = decodeURIComponent(opts.url).match(/\/materials\/(.+)\.js/)?.[1] || '';
      return { status: 200, text: fakeCode(name), headers: {}, arrayBuffer: new ArrayBuffer(0) };
    });

    const res = await migrateLegacyMarketPapers({
      settings,
      saveSettings: async () => {},
      writeText: async (p, c) => { files.set(p, c); },
    });

    expect(res.skipped).toEqual(['书燕']);
    expect(res.installed).toHaveLength(5);
    expect(settings.materialInstalled?.书燕.version).toBe('1.0.9');
    expect(files.has(`${MATERIAL_DIR}/书燕.js`)).toBe(false);
    expect(settings.legacyPapersMigrated).toBe(true);
  });

  it('部分失败：成功项落盘并保存，但不置完成标记，下次只重试失败项', async () => {
    const settings = makeSettings();
    const files = new Map<string, string>();
    __setRequestUrlHandler(async (opts) => {
      const name = decodeURIComponent(opts.url).match(/\/materials\/(.+)\.js/)?.[1] || '';
      if (name === '红绸') throw new Error('网络不可达');
      return { status: 200, text: fakeCode(name), headers: {}, arrayBuffer: new ArrayBuffer(0) };
    });
    const deps = {
      settings,
      saveSettings: async () => {},
      writeText: async (p: string, c: string) => { files.set(p, c); },
    };

    const first = await migrateLegacyMarketPapers(deps);
    expect(first.done).toBe(false);
    expect(first.failed).toEqual(['红绸']);
    expect(first.installed).toHaveLength(5);
    expect(settings.legacyPapersMigrated).toBe(false);
    expect(files.size).toBe(5);

    __setRequestUrlHandler(async (opts) => {
      const name = decodeURIComponent(opts.url).match(/\/materials\/(.+)\.js/)?.[1] || '';
      return { status: 200, text: fakeCode(name), headers: {}, arrayBuffer: new ArrayBuffer(0) };
    });
    const second = await migrateLegacyMarketPapers(deps);
    expect(second.done).toBe(true);
    expect(second.installed).toEqual(['红绸']);
    expect(second.skipped).toHaveLength(5);
    expect(settings.legacyPapersMigrated).toBe(true);
  });

  it('素材内容校验失败时不写盘、计入失败', async () => {
    const settings = makeSettings();
    const files = new Map<string, string>();
    __setRequestUrlHandler(async (opts) => {
      const name = decodeURIComponent(opts.url).match(/\/materials\/(.+)\.js/)?.[1] || '';
      const text = name === '映月' ? 'const material = {};' : fakeCode(name);
      return { status: 200, text, headers: {}, arrayBuffer: new ArrayBuffer(0) };
    });
    const res = await migrateLegacyMarketPapers({
      settings,
      saveSettings: async () => {},
      writeText: async (p, c) => { files.set(p, c); },
    });
    expect(res.failed).toEqual(['映月']);
    expect(files.has(`${MATERIAL_DIR}/映月.js`)).toBe(false);
    expect(settings.materialInstalled?.映月).toBeUndefined();
  });

  it('目录不存在时经 VaultStorage.atomicWriteText 自动建目录并落盘六款', async () => {
    const { app, adapter } = createMockApp();
    const storage = new VaultStorage(app as any, 'bamboo-review');
    __setRequestUrlHandler(async (opts) => {
      const name = decodeURIComponent(opts.url).match(/\/materials\/(.+)\.js/)?.[1] || '';
      return { status: 200, text: fakeCode(name), headers: {}, arrayBuffer: new ArrayBuffer(0) };
    });
    const res = await migrateLegacyMarketPapers({
      settings: makeSettings(),
      saveSettings: async () => {},
      writeText: (p, c) => storage.atomicWriteText(p, c),
    });
    expect(res.done).toBe(true);
    expect(await adapter.exists(`${MATERIAL_DIR}/书燕.js`)).toBe(true);
    expect(await adapter.read(`${MATERIAL_DIR}/书燕.js`)).toContain('__bamboo_material_书燕');
  });

  it('覆盖已有同名素材时留有 .bak，且无临时残件', async () => {
    const { app, adapter } = createMockApp();
    const storage = new VaultStorage(app as any, 'bamboo-review');
    const p = `${MATERIAL_DIR}/书燕.js`;
    await adapter.write(p, '用户手工修改过的旧素材');
    __setRequestUrlHandler(async (opts) => {
      const name = decodeURIComponent(opts.url).match(/\/materials\/(.+)\.js/)?.[1] || '';
      return { status: 200, text: fakeCode(name), headers: {}, arrayBuffer: new ArrayBuffer(0) };
    });
    const res = await migrateLegacyMarketPapers({
      settings: makeSettings(),
      saveSettings: async () => {},
      writeText: (path, c) => storage.atomicWriteText(path, c),
    });
    expect(res.done).toBe(true);
    expect(await adapter.read(p)).toContain('__bamboo_material_书燕');
    expect(await adapter.read(p + '.bak')).toBe('用户手工修改过的旧素材');
    expect(Object.keys(adapter.snapshot()).some((k) => k.includes('.tmp-'))).toBe(false);
  });

  it('ensureLegacyMarketPapers 并发调用去重：只拉一次', async () => {
    const settings = makeSettings();
    let calls = 0;
    __setRequestUrlHandler(async (opts) => {
      calls++;
      const name = decodeURIComponent(opts.url).match(/\/materials\/(.+)\.js/)?.[1] || '';
      return { status: 200, text: fakeCode(name), headers: {}, arrayBuffer: new ArrayBuffer(0) };
    });
    const deps = {
      settings,
      saveSettings: async () => {},
      writeText: async () => {},
    };
    const [a, b] = await Promise.all([ensureLegacyMarketPapers(deps), ensureLegacyMarketPapers(deps)]);
    expect(a.done).toBe(true);
    expect(b.done).toBe(true);
    expect(calls).toBe(6); // 六款各一次成功源，无重复拉取
  });
});
