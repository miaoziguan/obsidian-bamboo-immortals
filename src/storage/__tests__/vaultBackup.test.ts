import { describe, it, expect } from 'vitest';
import { createMockApp } from '../../../test/mocks/obsidian';
import { VaultStorage } from '../VaultStorage';
import { VaultBackup } from '../VaultBackup';

describe('VaultBackup 单向多代快照', () => {
  it('有变更才生成快照；无变更跳过；只复制不回写主档', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const backup = new VaultBackup(storage);
    await storage.putTypewriterNotesDoc('g1', { version: 2, notes: [{ id: 'a' }], links: [], canvasOffset: null });
    const original = await mock.adapter.read('bamboo-review/typewriter-notes/g1.json');

    expect(await backup.run(new Date(2026, 11, 28, 1, 0, 0))).toBe(true);
    const snap = await mock.adapter.read('bamboo-review/_snapshots/20261228-010000/typewriter-notes/g1.json');
    expect(snap).toBe(original);
    expect(await backup.run(new Date(2026, 11, 28, 1, 10, 0))).toBe(false);

    await storage.putTypewriterNotesDoc('g1', { version: 2, notes: [{ id: 'b' }], links: [], canvasOffset: null });
    expect(await backup.run(new Date(2026, 11, 28, 1, 20, 0))).toBe(true);
    expect(await mock.adapter.read('bamboo-review/_snapshots/20261228-010000/typewriter-notes/g1.json')).toBe(original);
    expect(await mock.adapter.read('bamboo-review/typewriter-notes/g1.json')).toContain('"b"');
  });

  it('重启后从最新快照初始化签名，无变更时不重复生成一代', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    await storage.putSetting('k', 'v');
    await new VaultBackup(storage).run(new Date(2026, 11, 28, 1, 0, 0));
    // 模拟重启：全新实例 + 同一适配器的最新快照
    const fresh = new VaultBackup(storage);
    expect(await fresh.run(new Date(2026, 11, 28, 1, 10, 0))).toBe(false);
    const { folders } = await mock.adapter.list('bamboo-review/_snapshots');
    expect(folders.length).toBe(1);
  });

  it('重启后从嵌套快照重建签名，含子目录的便签档不重复生成一代', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    await storage.putTypewriterNotesDoc('g1', { version: 2, notes: [{ id: 'a' }], links: [], canvasOffset: null });
    await new VaultBackup(storage).run(new Date(2026, 11, 28, 1, 0, 0));
    const fresh = new VaultBackup(storage);
    expect(await fresh.run(new Date(2026, 11, 28, 1, 10, 0))).toBe(false);
    const { folders } = await mock.adapter.list('bamboo-review/_snapshots');
    expect(folders.length).toBe(1);
  });

  it('并发触发 run() 时跳过后来者，不重复写代且不丢脏标记', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const backup = new VaultBackup(storage);
    await storage.putSetting('k', 'v1');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const realList = mock.adapter.list.bind(mock.adapter);
    let gated = false;
    mock.adapter.list = async (p: string) => {
      if (!gated && p === 'bamboo-review') { gated = true; await gate; }
      return realList(p);
    };
    const first = backup.run(new Date(2026, 11, 28, 1, 0, 0));
    await new Promise((r) => setTimeout(r, 0)); // 让第一次 run 进入阻塞点
    expect(await backup.run(new Date(2026, 11, 28, 1, 1, 0))).toBe(false);
    release();
    expect(await first).toBe(true);
    const { folders } = await mock.adapter.list('bamboo-review/_snapshots');
    expect(folders).toHaveLength(1);
  });

  it('快照写盘失败时保留脏标记，恢复后下一次 run 仍能生成快照', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const backup = new VaultBackup(storage);
    await storage.putSetting('k', 'v1');
    const realWrite = mock.adapter.write.bind(mock.adapter);
    let fail = true;
    mock.adapter.write = async (p: string, c: string) => {
      if (fail && p.includes('_snapshots/') && p.includes('.tmp-')) throw new Error('disk full');
      await realWrite(p, c);
    };
    expect(await backup.run(new Date(2026, 11, 28, 1, 0, 0))).toBe(false);
    fail = false;
    expect(await backup.run(new Date(2026, 11, 28, 1, 10, 0))).toBe(true);
    expect(await mock.adapter.read('bamboo-review/_snapshots/20261228-011000/settings.json')).toContain('v1');
  });

  it('无快照变更时 run() 仍清理 30 天回收站', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const backup = new VaultBackup(storage);
    await storage.putSetting('k', 'v');
    await backup.run(new Date(2026, 11, 28, 1, 0, 0));
    await mock.adapter.mkdir('bamboo-review/_trash');
    const old = Date.now() - 31 * 24 * 60 * 60 * 1000;
    await mock.adapter.write(`bamboo-review/_trash/${old}-abcdef-old.json`, '{}');
    expect(await backup.run(new Date(2026, 11, 28, 1, 10, 0))).toBe(false);
    const { files } = await mock.adapter.list('bamboo-review/_trash');
    expect(files).toHaveLength(0);
  });

  it('清理超过 30 天的软删除回收项', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    await mock.adapter.mkdir('bamboo-review/_trash');
    const old = Date.now() - 31 * 24 * 60 * 60 * 1000;
    await mock.adapter.write(`bamboo-review/_trash/${old}-abcdef-old.json`, '{}');
    await mock.adapter.write(`bamboo-review/_trash/${Date.now()}-123456-new.json`, '{}');
    await new VaultBackup(storage).prune();
    const { files } = await mock.adapter.list('bamboo-review/_trash');
    expect(files.length).toBe(1);
    expect(files[0]).toContain('-123456-new.json');
  });

  it('增量快照只复制脏文件，未变文件不重复写入新代', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const backup = new VaultBackup(storage);
    await storage.putSetting('k', 'v1');
    await storage.putTypewriterNotesDoc('g1', { version: 2, notes: [{ id: 'a' }], links: [], canvasOffset: null });
    expect(await backup.run(new Date(2026, 11, 28, 1, 0, 0))).toBe(true);
    const first = await mock.adapter.list('bamboo-review/_snapshots/20261228-010000');
    expect(first.files.length).toBe(1);
    expect(first.folders).toEqual(['bamboo-review/_snapshots/20261228-010000/typewriter-notes']);
    expect(await mock.adapter.read('bamboo-review/_snapshots/20261228-010000/typewriter-notes/g1.json')).toContain('"a"');

    await storage.putSetting('k', 'v2');
    backup.markDirty('bamboo-review/settings.json');
    expect(await backup.run(new Date(2026, 11, 28, 1, 10, 0))).toBe(true);
    const second = await mock.adapter.list('bamboo-review/_snapshots/20261228-011000');
    expect(second.files).toEqual(['bamboo-review/_snapshots/20261228-011000/settings.json']);
  });

  it('剪枝时压实保留代缺失的文件，恢复器仍能找到长期未变的老档', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const backup = new VaultBackup(storage);
    await storage.putTypewriterNotesDoc('g1', { version: 2, notes: [{ id: 'old' }], links: [], canvasOffset: null });
    expect(await backup.run(new Date(2026, 11, 28, 1, 0, 0))).toBe(true);
    for (let i = 1; i <= VaultBackup.KEEP; i++) {
      await storage.putSetting('k', 'v' + i);
      backup.markDirty('bamboo-review/settings.json');
      expect(await backup.run(new Date(2026, 11, 28, 1 + i, 0, 0))).toBe(true);
    }
    const { folders } = await mock.adapter.list('bamboo-review/_snapshots');
    expect(folders.length).toBe(VaultBackup.KEEP);
    const oldest = folders.map((f) => f.slice(f.lastIndexOf('/') + 1)).sort()[0];
    expect(await mock.adapter.read(`bamboo-review/_snapshots/${oldest}/typewriter-notes/g1.json`)).toContain('"old"');
  });

  it('关键写盘后触发全局快照回调；快照自身写入不触发（防递归）', async () => {
    VaultStorage.setGlobalOnWritten(null);
    let hits = 0;
    VaultStorage.setGlobalOnWritten(() => { hits++; });
    try {
      const mock = createMockApp();
      const storage = new VaultStorage(mock.app as any, 'bamboo-review');
      const backup = new VaultBackup(storage);
      await storage.putSetting('k', 'v');
      expect(hits).toBe(1);
      await backup.run();
      expect(hits).toBe(1);
    } finally {
      VaultStorage.setGlobalOnWritten(null);
    }
  });

  it('保留最近 KEEP 代，清理更老快照', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const backup = new VaultBackup(storage);
    await storage.putSetting('k', 'v');
    for (let i = 0; i < VaultBackup.KEEP + 3; i++) {
      await storage.putSetting('k', 'v' + i);
      expect(await backup.run(new Date(2026, 0, 1, 0, i, 0))).toBe(true);
    }
    const { folders } = await mock.adapter.list('bamboo-review/_snapshots');
    expect(folders.length).toBe(VaultBackup.KEEP);
    expect(folders.some((f) => f.startsWith('20260101-000000'))).toBe(false);
  });
});
