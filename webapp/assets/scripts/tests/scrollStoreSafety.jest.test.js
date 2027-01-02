/**
 * @jest-environment jsdom
 */
// 画中卷·打字机存储安全回归锁（对应一次系统性审查的 P1 结论）：
//  1. 索引「读取失败」与「索引不存在」必须分开处理 —— 读失败时绝不能构造空索引回写，
//     否则磁盘上全部卡片组条目会被「只含当前组」的新索引覆盖（数据文件还在，却成孤儿）。
//  2. 首启迁移必须只在目标组文件不存在时才写 —— 否则索引丢失导致迁移重跑时，
//     会把已积累的内容回滚成迁移前的旧快照（不可逆丢数据）。
//  3. 反向锁定：正常路径下索引更新依然生效（防护不能把功能整条关掉）。
const { loadModule } = require('./__helpers__/testUtils');
const { TypewriterStore } = loadModule('services/TypewriterStore.js', ['TypewriterStore']);

describe('TypewriterStore 索引读失败不覆盖磁盘索引', () => {
  let mem;
  let failGet;

  beforeEach(() => {
    mem = {};
    failGet = false;
    TypewriterStore.invalidateWritingIndex();
    global.window = global.window || {};
    global.window.storageManager = {
      getSetting: jest.fn(async (k) => {
        if (failGet) throw new Error('bridge down');
        return mem[k];
      }),
      putSetting: jest.fn(async (k, v) => { mem[k] = JSON.parse(JSON.stringify(v)); }),
      // 写作档文档（每组独立文件）
      putTypewriterWritingDoc: jest.fn(async (id, doc) => { mem[`wdoc:${id}`] = JSON.parse(JSON.stringify(doc)); }),
      getTypewriterWritingDoc: jest.fn(async (id) => mem[`wdoc:${id}`] || null),
      // 便签组文档
      putTypewriterNotesDoc: jest.fn(async (id, doc) => { mem[`ndoc:${id}`] = JSON.parse(JSON.stringify(doc)); }),
      getTypewriterNotesDoc: jest.fn(async (id) => mem[`ndoc:${id}`] || null),
      getTypewriterNotes: jest.fn(async () => []),
    };
  });

  test('索引读失败：保留磁盘上的多组索引，不回写只含当前组的新索引', async () => {
    mem['typewriter:writing-index'] = {
      version: 1,
      current: 'a',
      groups: { a: { id: 'a', title: 'A', updatedAt: 1 }, b: { id: 'b', title: 'B', updatedAt: 2 } },
    };
    TypewriterStore.invalidateWritingIndex();
    failGet = true;

    await TypewriterStore.saveWriting([{ id: 'n1' }], { x: 0, y: 0 }, [], 'c');

    // 磁盘索引纹丝不动：b 组仍在（若按旧逻辑会被覆盖成只有 c 组）
    expect(mem['typewriter:writing-index'].groups).toHaveProperty('b');
    expect(mem['typewriter:writing-index'].groups).toHaveProperty('a');
    expect(window.storageManager.putSetting).not.toHaveBeenCalledWith(
      'typewriter:writing-index',
      expect.anything()
    );
    // 文档本体仍然照常落盘（索引失败不阻断主写入）
    expect(mem['wdoc:c'].notes).toHaveLength(1);
  });

  test('索引读失败：ensureWritingIndex 返回内存占位索引，但绝不落盘', async () => {
    TypewriterStore.invalidateWritingIndex();
    failGet = true;
    const idx = await TypewriterStore.ensureWritingIndex();
    expect(idx && idx.groups).toBeTruthy();                       // 契约不变：仍返回对象
    expect(window.storageManager.putSetting).not.toHaveBeenCalled();
  });

  test('反向锁定：索引正常时，新组照常写入索引且保留既有组', async () => {
    mem['typewriter:writing-index'] = {
      version: 1,
      current: 'a',
      groups: { a: { id: 'a', title: 'A', updatedAt: 1 } },
    };
    TypewriterStore.invalidateWritingIndex();

    await TypewriterStore.saveWriting([{ id: 'n1' }], { x: 0, y: 0 }, [], 'b');

    expect(mem['typewriter:writing-index'].groups).toHaveProperty('a');
    expect(mem['typewriter:writing-index'].groups).toHaveProperty('b');
  });
});

describe('TypewriterStore 迁移不覆盖已存在的组文档（防数据回滚）', () => {
  let mem;

  beforeEach(() => {
    mem = {};
    TypewriterStore.invalidateWritingIndex();
    global.window = global.window || {};
    global.window.storageManager = {
      getSetting: jest.fn(async (k) => mem[k]),
      putSetting: jest.fn(async (k, v) => { mem[k] = JSON.parse(JSON.stringify(v)); }),
      putTypewriterNotesDoc: jest.fn(async (id, doc) => { mem[`ndoc:${id}`] = JSON.parse(JSON.stringify(doc)); }),
      getTypewriterNotesDoc: jest.fn(async (id) => mem[`ndoc:${id}`] || null),
      getTypewriterNotes: jest.fn(async () => mem.__legacyArray || []),
    };
  });

  test('default 组文档已存在：只补索引 + 清旧 key，不覆盖现有内容', async () => {
    mem[`ndoc:default`] = { version: 2, notes: [{ id: 'new1' }], links: [], canvasOffset: null };
    mem[TypewriterStore.KEY_NOTES] = { version: 2, notes: [{ id: 'old1' }] };

    const moved = await TypewriterStore._migrateLegacyNotes();

    expect(moved).toBe(true);
    // 关键：现有内容未被迁移前的旧快照回滚
    expect(mem[`ndoc:default`].notes.map((n) => n.id)).toEqual(['new1']);
    expect(mem[TypewriterStore.KEY_NOTES]).toBeNull();   // 旧 key 已清理
  });

  test('default 组文档不存在：正常迁移旧数据进独立文件', async () => {
    mem[TypewriterStore.KEY_NOTES] = { version: 2, notes: [{ id: 'old1' }] };

    const moved = await TypewriterStore._migrateLegacyNotes();

    expect(moved).toBe(true);
    expect(mem[`ndoc:default`].notes.map((n) => n.id)).toEqual(['old1']);
  });

  test('旧数据读取抛错时迁移安全返回 false，不冲穿调用方', async () => {
    window.storageManager.getSetting = jest.fn(async () => { throw new Error('bridge down'); });
    await expect(TypewriterStore._migrateLegacyNotes()).resolves.toBe(false);
  });
});

// ── P0 三重防线：索引「读失败」必须贯通到 gid 解析与全部索引写回 ──────────
// 背景（全量审计 P0-2/3/4）：此前只护住了「索引更新」这一半，另三处缺口都能造成真实数据丢失：
// ① currentId() 失败回落 'default' → 当前组内容被写进 default 组文件（跨组覆盖）；
// ② 组管理 API 拿到读失败占位索引后无条件写回 → 磁盘索引被「只含 default」覆盖，全部组孤儿化；
// ③ 导图索引读失败被吞成 null → 误判首次运行 → 空 legacy 覆写 default 组文件 + 覆写索引。
describe('P0：索引失联时绝不写 default 组、绝不孤儿化索引', () => {
  let mem;
  let failGet;

  beforeEach(() => {
    mem = {};
    failGet = false;
    TypewriterStore._writingIdxCache = null;
    TypewriterStore._notesIdxCache = null;
    TypewriterStore._mindmapIdxLoadFailed = false;
    TypewriterStore._idxFailWarned = null;
    global.window = global.window || {};
    global.window.storageManager = {
      getSetting: jest.fn(async (k) => {
        if (failGet) throw new Error('bridge down');
        return mem[k];
      }),
      putSetting: jest.fn(async (k, v) => { mem[k] = JSON.parse(JSON.stringify(v)); }),
      putTypewriterWritingDoc: jest.fn(async (id, doc) => { mem[`wdoc:${id}`] = JSON.parse(JSON.stringify(doc)); }),
      getTypewriterWritingDoc: jest.fn(async (id) => mem[`wdoc:${id}`] || null),
      putTypewriterNotesDoc: jest.fn(async (id, doc) => { mem[`ndoc:${id}`] = JSON.parse(JSON.stringify(doc)); }),
      getTypewriterNotesDoc: jest.fn(async (id) => mem[`ndoc:${id}`] || null),
      putTypewriterMindmapDoc: jest.fn(async (id, doc) => { mem[`mdoc:${id}`] = JSON.parse(JSON.stringify(doc)); }),
      getTypewriterMindmapDoc: jest.fn(async (id) => mem[`mdoc:${id}`] || null),
      getTypewriterNotes: jest.fn(async () => []),
    };
  });

  test('P0-2 索引读失败：saveDoc（无显式组 id）拒写任何组文件，绝不回落 default 覆盖真实数据', async () => {
    mem['typewriter:writing-index'] = { version: 1, current: 'c', groups: { c: { id: 'c', title: 'C', updatedAt: 1 } } };
    TypewriterStore.invalidateWritingIndex();
    failGet = true;

    await TypewriterStore.saveWriting([{ id: 'n1' }], { x: 0, y: 0 }, []);   // 无 id → currentId → null

    expect(mem['wdoc:c']).toBeUndefined();        // 当前组也未写（落点未知，宁可不写）
    expect(mem['wdoc:default']).toBeUndefined();  // 【关键】绝不把当前组内容写进 default
  });

  test('P0-3 索引读失败：createWritingGroup 拒写占位索引，磁盘索引与既有组条目保持原样', async () => {
    mem['typewriter:writing-index'] = {
      version: 1,
      current: 'a',
      groups: { a: { id: 'a', title: 'A', updatedAt: 1 }, b: { id: 'b', title: 'B', updatedAt: 2 } },
    };
    TypewriterStore.invalidateWritingIndex();
    failGet = true;

    await TypewriterStore.createWritingGroup('新组');

    const disk = mem['typewriter:writing-index'];
    expect(Object.keys(disk.groups).sort()).toEqual(['a', 'b']);   // 【关键】磁盘索引未被「default+新组」覆盖
    expect(window.storageManager.putSetting).not.toHaveBeenCalledWith('typewriter:writing-index', expect.anything());
  });

  test('P0-4 导图索引读失败：ensureMindmapIndex 返回 degraded 占位，不迁移、不清空 default 组文件、不写回索引', async () => {
    mem['typewriter:mindmap-index'] = {
      version: 1, current: 'g1',
      groups: { g1: { id: 'g1', title: '主图', updatedAt: 1 }, g2: { id: 'g2', title: '另一张', updatedAt: 2 } },
      docMigrated: true, notePathCleared: true, bakCleaned: true,
    };
    failGet = true;

    const idx = await TypewriterStore.ensureMindmapIndex();

    expect(idx._degraded).toBe(true);
    // 【关键】旧实现会误判首次运行 → saveMindmapGroupDoc('default', 空) 覆盖真实主图
    expect(window.storageManager.putTypewriterMindmapDoc).not.toHaveBeenCalled();
    expect(window.storageManager.putSetting).not.toHaveBeenCalledWith('typewriter:mindmap-index', expect.anything());
    expect(mem['typewriter:mindmap-index'].groups).toHaveProperty('g1');   // 磁盘索引纹丝不动
  });

  test('配套正向锁定：索引恢复可读后，读写全部放行（防护不过杀）', async () => {
    mem['typewriter:writing-index'] = { version: 1, current: 'c', groups: { c: { id: 'c', title: 'C', updatedAt: 1 } } };
    TypewriterStore.invalidateWritingIndex();

    await TypewriterStore.saveWriting([{ id: 'n1' }], { x: 0, y: 0 }, []);

    expect(mem['wdoc:c'].notes).toHaveLength(1);   // 正常落盘到当前组
    const mmIdx = await TypewriterStore.ensureMindmapIndex();
    expect(mmIdx._degraded).toBeUndefined();       // 导图索引正常读取不被误标记
  });
});

// ── P1-2：降级路径（宿主缺组文档桥）禁多组写旧 key、降级期间不建索引 ──────
// 背景（全量审计 P1-1/P1-2）：降级桶（旧 key）只有一份，多组会把彼此覆盖（静默串组）；
// 且降级期间建立的索引会让宿主升级后旧 key 数据不可达（loadDoc 走桥读到 null，
// legacy 兜底被跳过 → 表现为便签全空）。
describe('P1-2：降级路径禁多组串写、不建索引', () => {
  let mem;

  beforeEach(() => {
    mem = {};
    TypewriterStore._writingIdxCache = null;
    TypewriterStore._notesIdxCache = null;
    TypewriterStore._legacyWarned = null;
    global.window = global.window || {};
    // 故意不提供 putTypewriterNotesDoc / getTypewriterNotesDoc：模拟宿主过旧缺桥
    global.window.storageManager = {
      getSetting: jest.fn(async (k) => mem[k]),
      putSetting: jest.fn(async (k, v) => { mem[k] = JSON.parse(JSON.stringify(v)); }),
      getTypewriterNotes: jest.fn(async () => []),
    };
  });

  test('多组（索引含 2 组）→ 拒写旧 key：KEY_NOTES 纹丝不动，索引保持原样', async () => {
    mem['typewriter:notes-index'] = {
      version: 1, current: 'g1',
      groups: { g1: { id: 'g1', title: '一', updatedAt: 1 }, g2: { id: 'g2', title: '二', updatedAt: 2 } },
    };

    await TypewriterStore.saveDoc('notes', [{ id: 'n1' }], { x: 0, y: 0 }, []);

    expect(mem['typewriter:notes']).toBeUndefined();   // 【关键】旧 key 未被当前组内容写入
    const disk = mem['typewriter:notes-index'];
    expect(Object.keys(disk.groups).sort()).toEqual(['g1', 'g2']);   // 索引原样（无降级污染）
  });

  test('唯一/default 组 → 允许降级写旧 key，但不建索引（防升级后数据不可达）', async () => {
    // 磁盘无索引（首次使用）：ensureNotesIndex 建内存占位 default 并正常落盘（非 degraded）
    await TypewriterStore.saveDoc('notes', [{ id: 'n1' }], { x: 0, y: 0 }, []);

    expect(mem['typewriter:notes']).toBeTruthy();      // 降级写成功（唯一组无覆盖对象）
    // 【关键】数据在旧 key 里，索引不得建立 —— 否则宿主升级后 loadDoc 走桥读 null，
    // legacy 兜底被跳过，旧数据永久不可达
    expect(mem['typewriter:notes-index']).toBeUndefined();
  });
});
