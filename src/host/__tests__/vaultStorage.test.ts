import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockApp, TFile } from '../../../test/mocks/obsidian';
import { VaultStorage } from '../../storage/VaultStorage';
import type { DayData, GoalItem } from '../../types/data';

/**
 * VaultStorage 集成测试（基于内存 obsidian mock）。
 * 锁定：日数据读写/分页、目标读写、设置读写、删除与清空。
 */
describe('VaultStorage 数据读写', () => {
  let storage: VaultStorage;

  beforeEach(() => {
    const mock = createMockApp();
    storage = new VaultStorage(mock.app as any, 'bamboo-review');
  });

  const makeDay = (date: string, note = 'ok'): DayData =>
    ({ date, weekday: '周三', note, metrics: {}, timeline: [] } as unknown as DayData);

  it('putDay → getDay 往返保留字段', async () => {
    const day = makeDay('2026-07-13', '今天不错');
    await storage.putDay(day);
    const back = await storage.getDay('2026-07-13');
    expect(back).not.toBeNull();
    expect(back!.date).toBe('2026-07-13');
    expect((back as any).note).toBe('今天不错');
  });

  it('getDay 对不存在日期返回 null', async () => {
    expect(await storage.getDay('1999-01-01')).toBeNull();
  });

  it('putDay 缺少 date 抛错', async () => {
    await expect(storage.putDay({} as DayData)).rejects.toThrow(/date/);
  });

  it('getAllDays 汇总所有日数据', async () => {
    await storage.putDay(makeDay('2026-07-13'));
    await storage.putDay(makeDay('2026-07-14'));
    const all = await storage.getAllDays();
    expect(Object.keys(all).sort()).toEqual(['2026-07-13', '2026-07-14']);
  });

  it('getDayKeys 按日期降序', async () => {
    await storage.putDay(makeDay('2026-07-11'));
    await storage.putDay(makeDay('2026-07-13'));
    await storage.putDay(makeDay('2026-07-12'));
    expect(await storage.getDayKeys()).toEqual(['2026-07-13', '2026-07-12', '2026-07-11']);
  });

  it('getDaysPaginated 分页 + hasMore', async () => {
    for (let i = 1; i <= 5; i++) {
      await storage.putDay(makeDay(`2026-07-0${i}`));
    }
    const page0 = await storage.getDaysPaginated(0, 2);
    expect(page0.total).toBe(5);
    expect(Object.keys(page0.days).length).toBe(2);
    expect(page0.hasMore).toBe(true);
    const page2 = await storage.getDaysPaginated(2, 2); // 第 3 页
    expect(Object.keys(page2.days).length).toBe(1);
    expect(page2.hasMore).toBe(false);
  });

  it('putGoals → getGoals 往返', async () => {
    const goals: GoalItem[] = [
      { id: 'g1', title: '读书', subItems: [], category: '学习' } as GoalItem,
    ];
    await storage.putGoals(goals);
    const back = await storage.getGoals();
    expect(back).toHaveLength(1);
    expect(back[0].id).toBe('g1');
  });

  it('getGoals 无文件时返回空数组', async () => {
    expect(await storage.getGoals()).toEqual([]);
  });

  it('putSetting → getSetting 读写', async () => {
    await storage.putSetting('theme', 'bamboo');
    expect(await storage.getSetting('theme')).toBe('bamboo');
  });

  it('putSetting：process 回调读到空内容时退回前置有效快照，不抹掉其它设置键', async () => {
    const mock = createMockApp();
    const path = 'bamboo-review/settings.json';
    const full = JSON.stringify({ theme: 'bamboo', goals: [1, 2], color: 'green' });
    await mock.app.vault.adapter.write(path, full);
    (mock.app.vault as any).getAbstractFileByPath = (p: string) =>
      p === path ? new TFile(path) : null;
    (mock.app.vault as any).process = async (_file: unknown, fn: (d: string) => string) => {
      const next = fn('');   // 模拟前置读与 process 之间的截断竞态
      await mock.app.vault.adapter.write(path, next);
    };
    const s = new VaultStorage(mock.app as any, 'bamboo-review');
    await s.putSetting('mode', 'mindmap');
    expect(await s.getAllSettings()).toMatchObject({
      theme: 'bamboo', goals: [1, 2], color: 'green', mode: 'mindmap',
    });
    // 写前留 .bak：即便写入中断，也能从备份自愈
    expect(await mock.app.vault.adapter.read(path + '.bak')).toBe(full);
  });

  it('三档组索引写入独立文件，写索引完全不碰 settings.json', async () => {
    const mock = createMockApp();
    const s = new VaultStorage(mock.app as any, 'bamboo-review');
    await s.putSetting('theme', 'bamboo');
    const settingsFile = 'bamboo-review/settings.json';
    const before = await mock.app.vault.adapter.read(settingsFile);
    const idx = { version: 1, current: 'default', groups: { default: { id: 'default' } } };
    await s.putSetting('typewriter:notes-index', idx);
    expect(await s.getSetting('typewriter:notes-index')).toEqual(idx);
    expect(await mock.app.vault.adapter.read(settingsFile)).toBe(before);
    expect(await mock.app.vault.adapter.read('bamboo-review/typewriter-notes-index.json')).toContain('"default"');
    const idx2 = { version: 1, current: 'default', groups: { default: { id: 'default' }, b: { id: 'b' } } };
    await s.putSetting('typewriter:notes-index', idx2);
    expect(await s.getSetting('typewriter:notes-index')).toEqual(idx2);
    expect(await mock.app.vault.adapter.exists('bamboo-review/typewriter-notes-index.json.bak')).toBe(true);
  });

  it('旧 settings.json 里的组索引自动迁移到独立文件并清掉旧键', async () => {
    const mock = createMockApp();
    const idx = { version: 1, current: 'g', groups: { g: { id: 'g', title: 'G' } } };
    await mock.app.vault.adapter.write('bamboo-review/settings.json',
      JSON.stringify({ theme: 'bamboo', 'typewriter:writing-index': idx }));
    const s = new VaultStorage(mock.app as any, 'bamboo-review');
    expect(await s.getSetting('typewriter:writing-index')).toEqual(idx);
    expect(await mock.app.vault.adapter.read('bamboo-review/typewriter-writing-index.json')).toContain('"G"');
    const after = JSON.parse(await mock.app.vault.adapter.read('bamboo-review/settings.json'));
    expect(after.theme).toBe('bamboo');
    expect(after['typewriter:writing-index']).toBeUndefined();
  });

  it('单个索引损坏不影响其它索引与全局设置', async () => {
    const mock = createMockApp();
    const s = new VaultStorage(mock.app as any, 'bamboo-review');
    await s.putSetting('theme', 'bamboo');
    await s.putSetting('typewriter:notes-index', { groups: { a: { id: 'a' } } });
    await s.putSetting('typewriter:mindmap-index', { groups: { m: { id: 'm' } } });
    await mock.app.vault.adapter.write('bamboo-review/typewriter-notes-index.json', 'not json');
    expect(await s.getSetting('typewriter:mindmap-index')).toEqual({ groups: { m: { id: 'm' } } });
    expect(await s.getSetting('theme')).toBe('bamboo');
  });

  it('并发 putSetting 串行化，不丢键', async () => {
    const mock = createMockApp();
    const s = new VaultStorage(mock.app as any, 'bamboo-review');
    await Promise.all(Array.from({ length: 12 }, (_, i) => s.putSetting('k' + i, i)));
    const all = await s.getAllSettings();
    for (let i = 0; i < 12; i++) expect(all['k' + i as keyof typeof all]).toBe(i);
  });

  it('原子写：主文件与 .bak 均通过 tmp→校验→rename，无临时文件残留', async () => {
    const mock = createMockApp();
    const s = new VaultStorage(mock.app as any, 'bamboo-review');
    const p = 'bamboo-review/typewriter-writing/doc-big.json';
    const big = JSON.stringify({ notes: Array.from({ length: 900 }, (_, i) => ({ id: 'n' + i, text: '内容' + i })) });
    await s.putTypewriterWritingDoc('doc-big', JSON.parse(big));
    await s.putTypewriterWritingDoc('doc-big', { version: 2, notes: [{ id: 'x' }] });
    expect(await mock.app.vault.adapter.read(p + '.bak')).toBe(JSON.stringify(JSON.parse(big), null, 2));
    const leftovers = Object.keys((mock.app.vault.adapter as any).snapshot()).filter((k) => k.includes('.tmp-'));
    expect(leftovers).toEqual([]);
  });

  it('rename 不可用时回退兼容写，主文件与 .bak 仍正确', async () => {
    const mock = createMockApp();
    const s = new VaultStorage(mock.app as any, 'bamboo-review');
    const p = 'bamboo-review/typewriter-writing/doc-fallback.json';
    await s.putTypewriterWritingDoc('doc-fallback', { version: 1, notes: [{ id: 'a' }] });
    (mock.app.vault.adapter as any).rename = async () => { throw new Error('rename unsupported'); };
    await s.putTypewriterWritingDoc('doc-fallback', { version: 2, notes: [{ id: 'b' }] });
    expect(await s.getTypewriterWritingDoc('doc-fallback')).toEqual({ version: 2, notes: [{ id: 'b' }] });
    expect(await mock.app.vault.adapter.read(p + '.bak')).toContain('"a"');
  });

  it('临时文件写入失败时主文件保持不变且不留残件', async () => {
    const mock = createMockApp();
    const s = new VaultStorage(mock.app as any, 'bamboo-review');
    const p = 'bamboo-review/typewriter-writing/doc-safe.json';
    await s.putTypewriterWritingDoc('doc-safe', { version: 1, notes: [{ id: 'keep' }] });
    const origWrite = (mock.app.vault.adapter as any).write.bind(mock.app.vault.adapter);
    (mock.app.vault.adapter as any).write = async (path: string, content: string) => {
      if (path.includes('.tmp-')) throw new Error('disk full');
      return origWrite(path, content);
    };
    (mock.app.vault as any).process = async () => { throw new Error('disk full'); };
    (mock.app.vault as any).create = async () => { throw new Error('disk full'); };
    await expect(s.putTypewriterWritingDoc('doc-safe', { version: 2, notes: [{ id: 'lost' }] })).rejects.toThrow();
    expect(await s.getTypewriterWritingDoc('doc-safe')).toEqual({ version: 1, notes: [{ id: 'keep' }] });
    expect(await mock.app.vault.adapter.exists(p)).toBe(true);
    const leftovers = Object.keys((mock.app.vault.adapter as any).snapshot()).filter((k) => k.includes('.tmp-'));
    expect(leftovers).toEqual([]);
  });

  it('删除文档改为软删除：移入 _trash，原内容可找回', async () => {
    const mock = createMockApp();
    const s = new VaultStorage(mock.app as any, 'bamboo-review');
    await s.putTypewriterNotesDoc('g1', { version: 2, notes: [{ id: 'keep' }], links: [], canvasOffset: null });
    await s.deleteTypewriterNotesDoc('g1');
    expect(await s.getTypewriterNotesDoc('g1')).toBeNull();
    const { files } = await mock.app.vault.adapter.list('bamboo-review/_trash');
    expect(files).toHaveLength(1);
    expect(await mock.app.vault.adapter.read(files[0])).toContain('"keep"');
  });

  it('读失败标记持久化到 sentinel，重启后仍禁止覆盖坏档', async () => {
    const mock = createMockApp();
    const path = 'bamboo-review/typewriter-writing/doc-corrupt.json';
    await mock.adapter.mkdir('bamboo-review/typewriter-writing');
    await mock.adapter.write(path, '');   // 空文件 → readJsonFile 标记读失败
    const first = new VaultStorage(mock.app as any, 'bamboo-review');
    await first.getTypewriterWritingDoc('doc-corrupt');
    expect(await mock.adapter.read('bamboo-review/_io_failed.json')).toContain(path);
    // 模拟重启：全新实例从 sentinel 恢复标记
    const second = new VaultStorage(mock.app as any, 'bamboo-review');
    await expect(second.putTypewriterWritingDoc('doc-corrupt', { version: 2, notes: [] }))
      .rejects.toThrow(/写入被暂停/);
    expect(await mock.adapter.read(path)).toBe('');
  });

  it('隔离备份失败时禁止用空对象覆盖损坏的 settings.json', async () => {
    const mock = createMockApp();
    const p = 'bamboo-review/settings.json';
    await mock.adapter.write(p, 'not json at all');
    const origWrite = mock.adapter.write.bind(mock.adapter);
    (mock.adapter as any).write = async (path: string, content: string) => {
      if (path.includes('.corrupt-')) throw new Error('backup failed');
      return origWrite(path, content);
    };
    const s = new VaultStorage(mock.app as any, 'bamboo-review');
    await expect(s.putSetting('k', 'v')).rejects.toThrow(/暂停写入/);
    expect(await mock.adapter.read(p)).toBe('not json at all');
  });

  it('deleteDay 移除指定日数据', async () => {
    await storage.putDay(makeDay('2026-07-13'));
    await storage.deleteDay('2026-07-13');
    expect(await storage.getDay('2026-07-13')).toBeNull();
  });

  it('clearAll 清空整个存储', async () => {
    await storage.putDay(makeDay('2026-07-13'));
    await storage.putGoals([{ id: 'g1' } as GoalItem]);
    await storage.clearAll();
    expect(await storage.getDay('2026-07-13')).toBeNull();
    expect(await storage.getGoals()).toEqual([]);
  });

  it('H11 getGoals：文件内容非数组（损坏）时返回 [] 不抛错', async () => {
    const path = (storage as any).goalsPath();
    await (storage as any).app.vault.adapter.write(path, '{"not":"an array"}');
    const back = await storage.getGoals();
    expect(Array.isArray(back)).toBe(true);
    expect(back).toEqual([]);
  });
});

describe('VaultStorage putDay 写守卫：空壳不覆盖真实内容（时间线/待办丢失根因）', () => {
  let storage: VaultStorage;
  beforeEach(() => {
    storage = new VaultStorage(createMockApp().app as any, 'bamboo-review');
  });

  const dayWithTimeline = (date: string): DayData =>
    ({
      date,
      weekday: '周三',
      metrics: {},
      timeline: [
        { period: 'lateNight', items: [{ id: 'a', text: '写作' }, { id: 'b', text: '阅读' }] },
        { period: 'morning', items: [{ id: 'c', text: '梳理章节' }] },
      ],
    } as unknown as DayData);

  const emptyShell = (date: string): DayData =>
    ({ date, weekday: '周三', metrics: {}, timeline: [] } as unknown as DayData);

  it('空壳(score=0) 不覆盖磁盘上有时间线内容的当日文件', async () => {
    await storage.putDay(dayWithTimeline('2026-07-24'));
    // 模拟启动/天气回调写回空壳
    await storage.putDay(emptyShell('2026-07-24'));
    const back = await storage.getDay('2026-07-24');
    expect(back).not.toBeNull();
    expect(Array.isArray(back!.timeline)).toBe(true);
    // 时间线仍在，未被空壳覆盖
    expect(back!.timeline!.length).toBe(2);
  });

  it('空壳不覆盖仅有 goalTaskCompletions(待办勾选) 的当日文件', async () => {
    const dayWithCompletions = {
      date: '2026-07-24', weekday: '周三', metrics: {}, timeline: [],
      goalTaskCompletions: { g1: { '0': true, '1': false } },
    } as unknown as DayData;
    await storage.putDay(dayWithCompletions);
    await storage.putDay(emptyShell('2026-07-24'));
    const back = await storage.getDay('2026-07-24');
    expect((back as any).goalTaskCompletions).toBeDefined();
    expect((back as any).goalTaskCompletions.g1['0']).toBe(true);
  });

  it('纯天气写入(无时间线/待办)视为空壳，不覆盖有内容的当日文件', async () => {
    await storage.putDay(dayWithTimeline('2026-07-24'));
    const weatherOnly = {
      date: '2026-07-24', weekday: '周三', metrics: {}, timeline: [],
      weather: { temperature: 30, weatherCode: 1, label: '晴', fetchedAt: Date.now() },
    } as unknown as DayData;
    await storage.putDay(weatherOnly);
    const back = await storage.getDay('2026-07-24');
    expect(back!.timeline!.length).toBe(2);
  });

  it('部分内容(仍非空)可正常覆盖：取消一个待办后仍保留 key，不被拦截', async () => {
    const before = {
      date: '2026-07-24', weekday: '周三', metrics: {}, timeline: [],
      goalTaskCompletions: { g1: { '0': true, '1': true } },
    } as unknown as DayData;
    await storage.putDay(before);
    const after = {
      date: '2026-07-24', weekday: '周三', metrics: {}, timeline: [],
      goalTaskCompletions: { g1: { '0': true, '1': false } }, // 取消一个，仍有内容
    } as unknown as DayData;
    await storage.putDay(after);
    const back = await storage.getDay('2026-07-24');
    expect((back as any).goalTaskCompletions.g1['1']).toBe(false);
  });

  it('空壳可写入不存在的当日文件（全新一天，无内容可丢）', async () => {
    await storage.putDay(emptyShell('2026-07-25'));
    const back = await storage.getDay('2026-07-25');
    expect(back).not.toBeNull();
    expect(back!.date).toBe('2026-07-25');
  });

  it('部分写入(磁盘子集) 合并而非覆盖：incoming 含磁盘没有的新条目，磁盘独有条目也被保留', async () => {
    // 先写入磁盘：lateNight[a] + morning[b]
    const onDisk = {
      date: '2026-07-26', weekday: '周日', metrics: {},
      timeline: [
        { period: 'lateNight', items: [{ id: 'a', text: '字库岩茶体' }] },
        { period: 'morning', items: [{ id: 'b', text: '阅读书籍' }] },
      ],
    } as unknown as DayData;
    await storage.putDay(onDisk);
    // 内存态退化：只拿到 lateNight[c]（与磁盘 a 不同），若整文件替换会丢 a 与 b
    const partial = {
      date: '2026-07-26', weekday: '周日', metrics: {},
      timeline: [
        { period: 'lateNight', items: [{ id: 'c', text: '字库轻风体' }] },
      ],
    } as unknown as DayData;
    await storage.putDay(partial);
    const back = await storage.getDay('2026-07-26');
    const allItems = (back!.timeline as any[]).flatMap((p) => p.items ?? []);
    // 并集：a、b（磁盘独有）保留，c（本次新）也写入，共 3 条，不丢不重
    expect(allItems.length).toBe(3);
    const texts = allItems.map((it: any) => it.text).sort();
    expect(texts).toEqual(['字库岩茶体', '字库轻风体', '阅读书籍']);
  });

  it('部分写入合并目标勾选：incoming 仅含 g1 且取消 g1.1，磁盘含 g1+g2 → g1 改动生效且 g2 保留', async () => {
    const onDisk = {
      date: '2026-07-27', weekday: '周一', metrics: {}, timeline: [],
      goalTaskCompletions: { g1: { '0': true, '1': true }, g2: { '0': true } },
    } as unknown as DayData;
    await storage.putDay(onDisk);
    const partial = {
      date: '2026-07-27', weekday: '周一', metrics: {}, timeline: [],
      goalTaskCompletions: { g1: { '0': true, '1': false } }, // 取消 g1.1，且未提及 g2
    } as unknown as DayData;
    await storage.putDay(partial);
    const gtc = (await storage.getDay('2026-07-27'))!.goalTaskCompletions as any;
    expect(gtc.g1['1']).toBe(false); // 本次改动生效
    expect(gtc.g2['0']).toBe(true);  // 磁盘独有 key 被合并保留
  });

  it('磁盘文件损坏时，本次有内容仍正常写入且不抛错（不丢本次、不冒险读损坏文件）', async () => {
    // 手工写入损坏 JSON 到日文件路径
    await (storage as any).vaultWrite((storage as any).dayPath('2026-07-28'), '{ bad json');
    const incoming = {
      date: '2026-07-28', weekday: '周二', metrics: {},
      timeline: [{ period: 'morning', items: [{ id: 'x', text: '晨间打卡' }] }],
    } as unknown as DayData;
    await expect(storage.putDay(incoming)).resolves.toBeUndefined();
    const back = await storage.getDay('2026-07-28');
    expect((back!.timeline as any[]).length).toBe(1);
  });
});

describe('VaultStorage goals 损坏容错：截断 JSON 不再连锁抛错（A7）', () => {
  let storage: VaultStorage;
  let mock: ReturnType<typeof createMockApp>;

  beforeEach(() => {
    mock = createMockApp();
    storage = new VaultStorage(mock.app as any, 'bamboo-review');
  });

  // 模拟写入中途被截断：合法 JSON 的前缀
  const TRUNCATED = '{"goals":[{"id":"g1","title":"读';
  const STAMP = '20261006-153012';

  /** 备份文件名含本地时间戳，固定系统时间以便断言 */
  const frozen = async <T>(fn: () => Promise<T>): Promise<T> => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 6, 15, 30, 12));
    try {
      return await fn();
    } finally {
      vi.useRealTimers();
    }
  };

  it('getGoals：截断 JSON 返回 [] 而非抛 SyntaxError（旧实现直接抛，拖垮导出/导入/诊断）', async () => {
    const path = (storage as any).goalsPath();
    await mock.adapter.write(path, TRUNCATED);
    await frozen(async () => {
      await expect(storage.getGoals()).resolves.toEqual([]);
    });
  });

  it('getGoals：损坏原文件被一字不改地备份为 goals.json.corrupt-<ts>，规范路径腾空', async () => {
    const path = (storage as any).goalsPath();
    await mock.adapter.write(path, TRUNCATED);
    await frozen(async () => {
      await storage.getGoals();
    });
    const backup = `${path}.corrupt-${STAMP}`;
    expect(await mock.adapter.exists(backup)).toBe(true);
    expect(await mock.adapter.read(backup)).toBe(TRUNCATED); // 内容留档，可人工找回
    expect(await mock.adapter.exists(path)).toBe(false); // 规范路径已腾空
  });

  it('putGoals：既有文件损坏时拒绝覆盖（即使本次是非空写入）', async () => {
    const path = (storage as any).goalsPath();
    await mock.adapter.write(path, TRUNCATED);
    await frozen(async () => {
      await storage.putGoals([{ id: 'new', title: '新目标', subItems: [], category: '学习' } as GoalItem]);
    });
    // 本次写入被跳过：规范路径未被写入新内容
    expect(await mock.adapter.exists(path)).toBe(false);
    // 原内容仍完整躺在备份里
    expect(await mock.adapter.read(`${path}.corrupt-${STAMP}`)).toBe(TRUNCATED);
  });

  it('隔离备份之后写入恢复正常（损坏不再卡死目标数据流）', async () => {
    const path = (storage as any).goalsPath();
    await mock.adapter.write(path, TRUNCATED);
    await frozen(async () => {
      await storage.getGoals(); // 触发隔离备份
      await storage.putGoals([{ id: 'g2', title: '恢复后的目标', subItems: [], category: '学习' } as GoalItem]);
      expect((await storage.getGoals()).map((g) => g.id)).toEqual(['g2']);
    });
  });

  it('重构后「数据量悬崖」守卫仍生效：2 条 → 空数组被拦截，用户确认后放行', async () => {
    await storage.putGoals([
      { id: 'g1', title: '读书', subItems: [], category: '学习' } as GoalItem,
      { id: 'g2', title: '跑步', subItems: [], category: '健康' } as GoalItem,
    ]);
    await storage.putGoals([]); // 第一次：拦截
    expect((await storage.getGoals()).length).toBe(2);
    await storage.putGoals([]); // 用户确认意图：放行
    expect(await storage.getGoals()).toEqual([]);
  });

  it('非数组内容（H11）仍返回 []，且不被误判为损坏而挪走文件', async () => {
    const path = (storage as any).goalsPath();
    await mock.adapter.write(path, '{"not":"an array"}');
    expect(await storage.getGoals()).toEqual([]);
    expect(await mock.adapter.exists(path)).toBe(true); // 合法 JSON 只是结构不符，保留原地
  });
});

describe('VaultStorage 自定义 basePath（dataPath 功能基础：数据目录可配置）', () => {
  it('自定义 basePath 时所有数据文件落在指定目录，而非默认 bamboo-review/', async () => {
    const { app, adapter } = createMockApp();
    const storage = new VaultStorage(app as any, 'my-custom-data');
    await storage.putDay({ date: '2026-01-01', weekday: '周三', note: 'x', metrics: {}, timeline: [] } as unknown as DayData);
    await storage.putGoals([{ id: 'g1', title: 't', subItems: [], category: '学习' } as unknown as GoalItem]);
    expect(await adapter.exists('my-custom-data/data/2026-01-01.json')).toBe(true);
    expect(await adapter.exists('my-custom-data/goals.json')).toBe(true);
    // 默认目录不应被写入
    expect(await adapter.exists('bamboo-review/data/2026-01-01.json')).toBe(false);
  });

  it('不传 basePath 时回落默认 bamboo-review（向后兼容，现有 vault 行为不变）', async () => {
    const { app, adapter } = createMockApp();
    const storage = new VaultStorage(app as any); // 不传，用默认
    await storage.putDay({ date: '2026-02-02', weekday: '周四', note: 'y', metrics: {}, timeline: [] } as unknown as DayData);
    expect(await adapter.exists('bamboo-review/data/2026-02-02.json')).toBe(true);
  });
});

describe('VaultStorage 跨实例共享 sentinel 与设置写队列', () => {
  it('实例 B 解除标记不会覆写实例 A 记录的读失败 sentinel', async () => {
    const { app, adapter } = createMockApp();
    const a = new VaultStorage(app as any, 'bamboo-review');
    const b = new VaultStorage(app as any, 'bamboo-review');
    const p = 'bamboo-review/typewriter-notes/g1.json';
    const q = 'bamboo-review/typewriter-notes/g2.json';
    await adapter.write(p, '');
    await adapter.write(q, '');
    await a.getTypewriterNotesDoc('g1'); // 空文件 → A 标记 p 读失败
    await b.getTypewriterNotesDoc('g2'); // 空文件 → B 标记 q 读失败
    b.unmarkIoFailed(q);
    expect(b.hasIoFailed(p)).toBe(true);
    expect(await adapter.read('bamboo-review/_io_failed.json')).toContain(p);
  });

  it('跨实例并发 putSettings 串行化，不互相覆盖设置键', async () => {
    const { app, adapter } = createMockApp();
    const a = new VaultStorage(app as any, 'bamboo-review');
    const b = new VaultStorage(app as any, 'bamboo-review');
    await Promise.all([a.putSetting('ka', 'va'), b.putSetting('kb', 'vb')]);
    const settings = JSON.parse(await adapter.read('bamboo-review/settings.json'));
    expect(settings.ka).toBe('va');
    expect(settings.kb).toBe('vb');
  });
});

describe('VaultStorage 读失败写前守门（原始事故复现路径）', () => {
  it('settings.json 存在但读失败时不抹成单键，并置 sentinel', async () => {
    const { app, adapter } = createMockApp();
    const storage = new VaultStorage(app as any, 'bamboo-review');
    await storage.putSettings({ ka: 'va', kb: 'vb' });
    const p = 'bamboo-review/settings.json';
    const original = await adapter.read(p);
    const realRead = adapter.read.bind(adapter);
    adapter.read = async (q: string) => {
      if (q === p) throw new Error('EACCES');
      return realRead(q);
    };
    await expect(storage.putSetting('kc', 'vc')).rejects.toThrow('读取失败');
    expect(await realRead(p)).toBe(original);
    expect(await realRead('bamboo-review/_io_failed.json')).toContain(p);
  });

  it('vaultWrite 遇到「文件存在但读不出来」直接拒写，不进入覆盖分支', async () => {
    const { app, adapter } = createMockApp();
    const storage = new VaultStorage(app as any, 'bamboo-review');
    await storage.putSetting('ka', 'va');
    const p = 'bamboo-review/settings.json';
    const original = await adapter.read(p);
    const realRead = adapter.read.bind(adapter);
    adapter.read = async (q: string) => {
      if (q === p) throw new Error('EACCES');
      return realRead(q);
    };
    await expect(storage.atomicWriteText(p, '{"kc":"vc"}')).rejects.toThrow('写入被暂停');
    expect(await realRead(p)).toBe(original);
  });
});

describe('VaultStorage sentinel 落盘串行化与原子替换', () => {
  it('跨实例并发标记/解除后 sentinel 与共享集合一致，且无临时残件', async () => {
    const { app, adapter } = createMockApp();
    const a = new VaultStorage(app as any, 'bamboo-review');
    const b = new VaultStorage(app as any, 'bamboo-review');
    const p1 = 'bamboo-review/typewriter-notes/p1.json';
    const p2 = 'bamboo-review/typewriter-notes/p2.json';
    a.unmarkIoFailed(p2);
    (a as any)._markIoFailed(p1);
    (b as any)._markIoFailed(p2);
    b.unmarkIoFailed(p1);
    await Promise.all([a.flushIoFailedSentinel(), b.flushIoFailedSentinel()]);
    expect(JSON.parse(await adapter.read('bamboo-review/_io_failed.json'))).toEqual([p2]);
    expect(a.hasIoFailed(p2)).toBe(true);
    expect(b.hasIoFailed(p2)).toBe(true);
    expect(Object.keys(adapter.snapshot()).some((k) => k.includes('_io_failed.json.tmp-'))).toBe(false);
  });

  it('sentinel 走原子替换：裸写 sentinel 路径被拒时仍能落盘', async () => {
    const { app, adapter } = createMockApp();
    const storage = new VaultStorage(app as any, 'bamboo-review');
    const realWrite = adapter.write.bind(adapter);
    adapter.write = async (p: string, content: string) => {
      if (p.includes('_io_failed.json') && !p.includes('.tmp-')) throw new Error('禁止裸写 sentinel');
      await realWrite(p, content);
    };
    (storage as any)._markIoFailed('bamboo-review/goals.json');
    await storage.flushIoFailedSentinel();
    expect(await adapter.read('bamboo-review/_io_failed.json')).toContain('bamboo-review/goals.json');
  });
});
