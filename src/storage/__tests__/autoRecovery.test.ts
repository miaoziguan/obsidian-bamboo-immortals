import { describe, it, expect } from 'vitest';
import { createMockApp } from '../../../test/mocks/obsidian';
import { VaultStorage } from '../VaultStorage';
import { AutoRecovery } from '../AutoRecovery';
import { VaultBackup } from '../VaultBackup';

/** 无感自动恢复器回归锁 */
describe('AutoRecovery', () => {
  it('.bak 不可用时从最近 _snapshots 自动恢复非空损坏档，并解除 sentinel', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const ar = new AutoRecovery(storage);
    VaultStorage.setGlobalRecovery(ar);
    try {
      const p = 'bamboo-review/typewriter-writing/w1.json';
      await storage.putTypewriterWritingDoc('w1', { version: 2, notes: [{ id: 'good' }], links: [], canvasOffset: null });
      const saved = await mock.adapter.read(p);
      await new VaultBackup(storage).run(new Date(2026, 11, 28, 1, 0, 0));
      // 制造非空损坏 + 让 .bak 不可用
      await mock.adapter.write(p, '{ 截断');
      await mock.adapter.remove(p + '.bak');
      storage.unmarkIoFailed(p);
      await storage.putSetting('k', 'v'); // 触发全局 onWritten 前无 global hook

      const doc = await storage.getTypewriterWritingDoc('w1');
      expect(doc).toEqual({ version: 2, notes: [{ id: 'good' }], links: [], canvasOffset: null });
      expect(await mock.adapter.read(p)).toBe(saved);
    } finally {
      VaultStorage.setGlobalRecovery(null);
    }
  });

  it('真实 Obsidian adapter.list() 的 folders 返回完整路径时仍能从最近快照恢复', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const ar = new AutoRecovery(storage);
    VaultStorage.setGlobalRecovery(ar);
    try {
      const p = 'bamboo-review/typewriter-writing/w1.json';
      const docData = { version: 2, notes: [{ id: 'from-snapshot' }], links: [], canvasOffset: null };
      await storage.putTypewriterWritingDoc('w1', docData);
      await new VaultBackup(storage).run(new Date(2026, 11, 28, 1, 0, 0));
      await mock.adapter.write(p, '{ 截断');
      await mock.adapter.remove(p + '.bak');
      // 模拟真实 Obsidian：list(root).folders 返回完整 vault 相对路径而非目录名
      const realList = mock.adapter.list.bind(mock.adapter);
      mock.adapter.list = async (dir: string) => {
        const res = await realList(dir);
        return { ...res, folders: res.folders.map((f) => `${dir}/${f}`) };
      };
      expect(await storage.getTypewriterWritingDoc('w1')).toEqual(docData);
    } finally {
      VaultStorage.setGlobalRecovery(null);
    }
  });

  it('主文件已自行恢复可读时只解除 sentinel，不拿旧 .bak 回滚', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const ar = new AutoRecovery(storage);
    VaultStorage.setGlobalRecovery(ar);
    try {
      const p = 'bamboo-review/typewriter-writing/w1.json';
      const newer = JSON.stringify({ version: 2, notes: [{ id: 'newer' }], links: [], canvasOffset: null });
      await mock.adapter.write(p + '.bak', JSON.stringify({ version: 2, notes: [{ id: 'older' }], links: [], canvasOffset: null }));
      await mock.adapter.write(p, newer);
      await mock.adapter.write('bamboo-review/_io_failed.json', JSON.stringify([p]));
      expect(await ar.recoverFromCandidates(p, true)).toBe(false);
      expect(await mock.adapter.read(p)).toBe(newer);
      expect(await mock.adapter.read('bamboo-review/_io_failed.json')).not.toContain(p);
    } finally {
      VaultStorage.setGlobalRecovery(null);
    }
  });

  it('数组档（goals.json）sentinel 命中时可从 .bak 自愈并继续写入', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const ar = new AutoRecovery(storage);
    VaultStorage.setGlobalRecovery(ar);
    try {
      const p = 'bamboo-review/goals.json';
      await mock.adapter.write(p + '.bak', JSON.stringify([{ id: 'g1', title: '旧目标' }]));
      await mock.adapter.write(p, '');
      await mock.adapter.write('bamboo-review/_io_failed.json', JSON.stringify([p]));
      const fresh = new VaultStorage(mock.app as any, 'bamboo-review');
      await fresh.putGoals([{ id: 'g2', title: '新目标' }] as any);
      expect(await fresh.getGoals()).toEqual([{ id: 'g2', title: '新目标' }]);
      expect(await mock.adapter.read('bamboo-review/_io_failed.json')).not.toContain(p);
    } finally {
      VaultStorage.setGlobalRecovery(null);
    }
  });

  it('恢复写回后通知全局写盘回调，快照器立即标脏', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const ar = new AutoRecovery(storage);
    const hits: string[] = [];
    VaultStorage.setGlobalOnWritten((p) => hits.push(p));
    try {
      const p = 'bamboo-review/typewriter-writing/w1.json';
      await mock.adapter.write(p + '.bak', JSON.stringify({ version: 2, notes: [{ id: 'good' }], links: [], canvasOffset: null }));
      await mock.adapter.write(p, '{ 截断');
      expect(await ar.recoverFromCandidates(p, true)).toBe(true);
      expect(hits).toContain(p);
    } finally {
      VaultStorage.setGlobalOnWritten(null);
    }
  });

  it('goals.json 损坏时 getGoals 自动从 .bak 恢复，不再直接隔离清空', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const ar = new AutoRecovery(storage);
    VaultStorage.setGlobalRecovery(ar);
    try {
      const goals = [{ id: 'g1', title: '真实目标' }];
      await mock.adapter.write('bamboo-review/goals.json.bak', JSON.stringify(goals));
      await mock.adapter.write('bamboo-review/goals.json', '{ 截断');
      expect(await storage.getGoals()).toEqual(goals);
      expect(await mock.adapter.read('bamboo-review/goals.json')).toBe(JSON.stringify(goals));
    } finally {
      VaultStorage.setGlobalRecovery(null);
    }
  });

  it('typewriter-notes.json 空档时 getTypewriterNotes 自愈而非当空档放行', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const ar = new AutoRecovery(storage);
    VaultStorage.setGlobalRecovery(ar);
    try {
      const notes = [{ id: 'n1', text: '便签' }];
      const p = 'bamboo-review/typewriter-notes.json';
      await mock.adapter.write(p + '.bak', JSON.stringify(notes));
      await mock.adapter.write(p, '');
      expect(await storage.getTypewriterNotes()).toEqual(notes);
      expect(await mock.adapter.read(p)).toBe(JSON.stringify(notes));
    } finally {
      VaultStorage.setGlobalRecovery(null);
    }
  });

  it('同一路径并发恢复单飞：只执行一次写回', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const ar = new AutoRecovery(storage);
    const p = 'bamboo-review/typewriter-writing/w1.json';
    const saved = JSON.stringify({ version: 2, notes: [{ id: 'good' }], links: [], canvasOffset: null });
    await mock.adapter.write(p + '.bak', saved);
    await mock.adapter.write(p, '{ 坏');
    let writes = 0;
    const realWrite = mock.adapter.write.bind(mock.adapter);
    mock.adapter.write = async (q: string, c: string) => {
      if (q.startsWith(p) && !q.includes('.corrupt-')) writes++;
      await realWrite(q, c);
    };
    const [r1, r2] = await Promise.all([ar.recoverFromCandidates(p, true), ar.recoverFromCandidates(p, true)]);
    expect(r1).toBe(true);
    expect(r2).toBe(true);
    expect(await mock.adapter.read(p)).toBe(saved);
    expect(writes).toBe(1); // 仅一次 tmp 写 + rename，无重复恢复
  });

  it('成功恢复不设冷却：同一路径短时间二次损坏仍能自动恢复', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const ar = new AutoRecovery(storage);
    await mock.adapter.mkdir('bamboo-review/typewriter-writing');
    const p = 'bamboo-review/typewriter-writing/w1.json';
    const saved = JSON.stringify({ version: 2, notes: [{ id: 'good' }], links: [], canvasOffset: null });
    await mock.adapter.write(p + '.bak', saved);
    await mock.adapter.write(p, '{ 坏1');
    expect(await ar.recoverFromCandidates(p, true)).toBe(true);
    await mock.adapter.write(p, '{ 坏2');
    expect(await ar.recoverFromCandidates(p, true)).toBe(true);
    expect(await mock.adapter.read(p)).toBe(saved);
  });

  it('候选结构不符契约时拒绝恢复（不拿错档数据覆盖）', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const ar = new AutoRecovery(storage);
    await mock.adapter.mkdir('bamboo-review/typewriter-writing');
    const p = 'bamboo-review/typewriter-writing/w1.json';
    await mock.adapter.write(p + '.bak', JSON.stringify({ foo: 'bar' }));
    await mock.adapter.write(p, '{ 截断');
    expect(await ar.recoverFromCandidates(p)).toBe(false);
    expect(await mock.adapter.read(p)).toBe('{ 截断');
  });

  it('写盘遇 sentinel 时自动重试恢复，成功则继续写入而非拒绝', async () => {
    const mock = createMockApp();
    const storage = new VaultStorage(mock.app as any, 'bamboo-review');
    const ar = new AutoRecovery(storage);
    VaultStorage.setGlobalRecovery(ar);
    try {
      const p = 'bamboo-review/typewriter-writing/w1.json';
      await storage.putTypewriterWritingDoc('w1', { version: 2, notes: [{ id: 'old' }], links: [], canvasOffset: null });
      await mock.adapter.write(p + '.bak', JSON.stringify({ version: 2, notes: [{ id: 'old' }], links: [], canvasOffset: null }));
      await mock.adapter.write(p, '{ 截断');
      // 模拟重启后从 sentinel 恢复的暂停态
      await mock.adapter.write('bamboo-review/_io_failed.json', JSON.stringify([p]));
      const fresh = new VaultStorage(mock.app as any, 'bamboo-review');
      await fresh.putTypewriterWritingDoc('w1', { version: 2, notes: [{ id: 'new' }], links: [], canvasOffset: null });
      expect(await fresh.getTypewriterWritingDoc('w1')).toEqual({ version: 2, notes: [{ id: 'new' }], links: [], canvasOffset: null });
      expect(await mock.adapter.read('bamboo-review/_io_failed.json')).not.toContain(p);
    } finally {
      VaultStorage.setGlobalRecovery(null);
    }
  });
});
