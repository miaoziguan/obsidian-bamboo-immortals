import { App, normalizePath, TFile, Notice, parseYaml, stringifyYaml, type DataAdapter } from 'obsidian';
import { SNAPSHOTS_FOLDER, TRASH_FOLDER } from './storageConstants';

/** 自动恢复器结构契约（避免 VaultStorage 反向依赖 AutoRecovery 造成模块环） */
export interface RecoveryProvider {
  recoverFromCandidates(path: string, silent?: boolean): Promise<boolean>;
}
import { ImportValidator } from './ImportValidator';
import { assertSafeAssetId } from '../utils/assetId';
import type {
  DayData,
  GoalItem,
  AppSettings,
  PurchaseHistory,
  IncomeHistory,
  ExportShape,
  CustomTemplate,
} from '../types/data';

/**
 * 文档 id 安全校验（画中卷·写作档 / 思维子弹 / 便签组）。
 *
 * id 直接参与文件路径拼接（`typewriter-writing/<id>.json` 等），而 Obsidian 的
 * normalizePath 只做斜杠归一、不解析 `..`。若不加约束，形如 `../../.obsidian/x`
 * 或 `a/b` 的 id 会拼出越界路径 —— 读写删都可能落在「画中卷数据目录」之外
 * （路径遍历）。此处统一收敛为「仅字母数字、下划线、短横线，1~64 字符」，
 * 非法 id 一律抛错（fail-fast，与 putTypewriterNotes 的契约一致）。
 */
export function assertSafeDocId(id: string): string {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new Error(`非法文档 id：${typeof id === 'string' ? JSON.stringify(id) : String(id)}`);
  }
  return id;
}

/**
 * 日期键安全校验（每日数据 `data/<dateKey>.json`）。
 *
 * dateKey 同样直接参与路径拼接，且来自 webapp 传参（storage:readDay / writeDay /
 * deleteDay）—— 与文档 id 是同一类风险：`../../x` 会拼出越界路径，
 * **读可读到库内任意 .json，删更可直接删掉任意 .json**。
 *
 * 字符集与 assertSafeDocId 一致：放行 `2026-01-05`（以及 `2026-1-5` 这类手建文件名），
 * 拦掉斜杠、点号等一切可构成路径的成分。getAllDays / getDayKeys 等是直接读文件名、
 * 不经本函数，故历史上手建的怪文件名仍能被正常列出。
 */
function assertSafeDateKey(dateKey: string): string {
  if (typeof dateKey !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(dateKey)) {
    throw new Error(`非法 dateKey：${typeof dateKey === 'string' ? JSON.stringify(dateKey) : String(dateKey)}`);
  }
  return dateKey;
}

/** 将 unknown 收窄为普通对象（含字符串索引），非对象/数组/null 返回 null */
function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

/** 合并日数据时的宽松视图类型（时间线条目字段不固定） */
interface MergeItem {
  id?: string;
  time?: string;
  task?: string;
  text?: string;
  eval?: string;
  [k: string]: unknown;
}
interface MergePeriod {
  period: string;
  items?: MergeItem[];
  [k: string]: unknown;
}
interface GoalCompMap {
  [gid: string]: Record<string, boolean>;
}

/** 滚动备份文件后缀：`<原文件名>.bak`，与主文件同目录，便于用户自己找到。 */
const BAK_SUFFIX = '.bak';

/**
 * VaultStorage - 封装 Obsidian Vault adapter 的文件操作
 *
 * Vault 目录结构:
 *   {basePath}/
 *     data/          -> 每日 JSON 数据
 *     goals.json     -> 全局目标
 *     settings.json  -> 应用设置
 *     themes/        -> 自定义主题 (预留)
 *     reports/       -> 报告 (预留)
 */
export class VaultStorage {
  private app: App;
  private basePath: string;
  /** 便签档存储目录（相对 basePath 的子目录），由 AppAPI 注入，默认 typewriter-notes */
  private _notesFolder: string;
  /** 思维子弹档存储目录（相对 basePath 的子目录），由 AppAPI 注入，默认 typewriter-mindmap */
  private _mindmapFolder: string;
  /** 写守卫：已警告过的路径，第二次写入放行（用户确认意图） */
  private _warnedPaths = new Set<string>();
  /**
   * 「存在但读不出来」的路径集合。推广自 18199922 画中卷的 docFailed 范式：
   * adapter.read 抛错而 exists 为 true 时置位，读成功自动解除（不会永久锁死保存）。
   * 置位期间禁止写入该文件 —— 读不出内容就无法留档，此时写入即不可逆覆盖。
   */
  /** 同一 vault 的所有 VaultStorage 实例共享 sentinel 集合与设置写队列：
   *  sentinel 文件在磁盘上是全局单份，实例级集合会互相覆写（A 解除标记时用自己内存里的集合
   *  覆盖 B 刚写进 sentinel 的标记）；以 adapter 为 WeakMap 键，测试中每个 createMockApp()
   *  新建 adapter 天然隔离，不污染跨用例状态。 */
  private static readonly _sentinelSets = new WeakMap<object, Map<string, Set<string>>>();
  private static readonly _sentinelChains = new WeakMap<object, Map<string, Promise<void>>>();
  private static readonly _sentinelCorrupt = new WeakMap<object, Set<string>>();
  private static _settingsChain: Promise<unknown> = Promise.resolve();

  private get _ioFailedPaths(): Set<string> {
    const adapter = this.app.vault.adapter;
    let byPath = VaultStorage._sentinelSets.get(adapter);
    if (!byPath) { byPath = new Map(); VaultStorage._sentinelSets.set(adapter, byPath); }
    const key = this._ioFailedSentinelPath();
    let set = byPath.get(key);
    if (!set) { set = new Set(); byPath.set(key, set); }
    return set;
  }
  private static readonly _noticedSets = new WeakMap<object, Set<string>>();
  private get _ioNoticed(): Set<string> {
    const adapter = this.app.vault.adapter;
    let set = VaultStorage._noticedSets.get(adapter);
    if (!set) { set = new Set(); VaultStorage._noticedSets.set(adapter, set); }
    return set;
  }
  private _recovery: RecoveryProvider | null = null;
  private _onWritten: (() => void) | null = null;
  /** 全局自动恢复器：覆盖各 View 自建的 VaultStorage 实例（插件启动后注册一次） */
  private static _globalRecovery: RecoveryProvider | null = null;
  private static _globalOnWritten: ((path: string) => void) | null = null;

  static setGlobalRecovery(provider: RecoveryProvider | null): void {
    VaultStorage._globalRecovery = provider;
  }

  static setGlobalOnWritten(fn: ((path: string) => void) | null): void {
    VaultStorage._globalOnWritten = fn;
  }

  /** 关键写盘后回调（VaultBackup 据此秒级生成快照，缩短「写入→可回退」窗口） */
  setOnWritten(fn: (() => void) | null): void {
    this._onWritten = fn;
  }

  private notifyWritten(path: string): void {
    if (path.includes(`/${SNAPSHOTS_FOLDER}/`) || path.includes(`/${TRASH_FOLDER}/`)) return;
    this._onWritten?.();
    VaultStorage._globalOnWritten?.(path);
  }

  /** 自动恢复器（插件启动后由 main.ts 注入，type-only 契约避免模块环） */
  get recovery(): RecoveryProvider {
    return this._recovery || VaultStorage._globalRecovery || {
      recoverFromCandidates: async () => false,
    };
  }

  /** 读失败标记持久化 sentinel：重启插件后仍禁止覆盖读失败的坏档，直到用户修复或删除 */
  private _ioFailedSentinelPath(): string {
    return normalizePath(`${this.basePath}/_io_failed.json`);
  }

  /** 写前区分「文件不存在」与「文件存在但读不出来」：后者内容无法确认，任何写入都是不可逆覆盖
   *  （原始事故链即 settings.json 读失败后被 putSettings 抹成单键）。返回 true 表示应中止写入。 */
  private async _guardUnreadableExisting(path: string, content: string | null): Promise<boolean> {
    if (content !== null) return false;
    const exists = await this.app.vault.adapter.exists(path).catch(() => true);
    if (!exists) return false;
    await this._markIoFailed(path);
    if (!this._ioNoticed.has(path)) {
      this._ioNoticed.add(path);
      new Notice(`⚠️ 无法读取「${path.slice(path.lastIndexOf('/') + 1)}」，已暂停写入以防覆盖真实内容。`);
    }
    return true;
  }

  /** 同一 (adapter, sentinel 路径) 的写/重载串行队列：杜绝多实例并发落盘乱序与重载丢失标记 */
  private _enqueueSentinel(fn: () => Promise<void>): Promise<void> {
    const adapter = this.app.vault.adapter;
    const key = this._ioFailedSentinelPath();
    let byPath = VaultStorage._sentinelChains.get(adapter);
    if (!byPath) { byPath = new Map(); VaultStorage._sentinelChains.set(adapter, byPath); }
    const prev = byPath.get(key) || Promise.resolve();
    const next = prev.then(fn, fn).catch(() => {});
    byPath.set(key, next);
    return next;
  }

  private _isSentinelCorrupt(): boolean {
    const adapter = this.app.vault.adapter;
    return VaultStorage._sentinelCorrupt.get(adapter)?.has(this._ioFailedSentinelPath()) ?? false;
  }

  /** sentinel 损坏时从最近快照找回上一份合法标记（_snapshots 快照包含 _io_failed.json） */
  private async _readSentinelFromSnapshots(): Promise<string[] | null> {
    const root = normalizePath(`${this.basePath}/${SNAPSHOTS_FOLDER}`);
    const adapter = this.app.vault.adapter;
    try {
      const { folders } = await adapter.list(root);
      const names = (folders || []).map((f) => f.slice(f.lastIndexOf('/') + 1)).sort().reverse();
      for (const d of names) {
        const raw = await adapter.read(normalizePath(`${root}/${d}/_io_failed.json`)).catch(() => null);
        if (!raw || !raw.trim()) continue;
        let arr: unknown = null;
        try { arr = JSON.parse(raw); } catch { continue; }
        if (Array.isArray(arr) && arr.every((p) => typeof p === 'string')) return arr;
      }
    } catch { /* 无快照目录 */ }
    return null;
  }

  /** 每次进入写路径都从磁盘重读 sentinel（入队保证不覆盖在飞写）：
   *  磁盘是 sentinel 的唯一真源，兼容 Obsidian Sync 合并或外部写入新增的标记。 */
  private _hydrateIoFailed(): Promise<void> {
    return this._enqueueSentinel(async () => {
      const adapter = this.app.vault.adapter;
      const key = this._ioFailedSentinelPath();
      const raw = await adapter.read(key).catch(() => null);
      this._ioFailedPaths.clear();
      const corruptSet = VaultStorage._sentinelCorrupt.get(adapter);
      if (!raw) { corruptSet?.delete(key); return; }
      let arr: unknown = null;
      try { arr = JSON.parse(raw); } catch { /* 损坏分支见下 */ }
      if (Array.isArray(arr) && arr.every((p) => typeof p === 'string')) {
        corruptSet?.delete(key);
        this._ioNoticed.delete(key); // 修复后允许未来再损坏时重新提示
        arr.forEach((p) => this._ioFailedPaths.add(p));
        return;
      }
      // sentinel 损坏 = 全部读失败保护同时失效：先尝试从快照自愈，否则归档现场并暂停全部写入
      const recovered = await this._readSentinelFromSnapshots();
      if (recovered) {
        recovered.forEach((p) => this._ioFailedPaths.add(p));
        if (!(await this._atomicWrite(key, JSON.stringify(recovered, null, 2)))) {
          await adapter.write(key, JSON.stringify(recovered, null, 2)).catch(() => {});
        }
        corruptSet?.delete(key);
        new Notice('已自动恢复上次保存的读失败保护标记');
        return;
      }
      let set = corruptSet;
      if (!set) { set = new Set(); VaultStorage._sentinelCorrupt.set(adapter, set); }
      set.add(key);
      if (!this._ioNoticed.has(key)) {
        this._ioNoticed.add(key);
        new Notice(`⚠️ 读失败保护标记「${key}」损坏且无可用快照，已暂停写入以防覆盖受保护的文件；` +
          '修复或删除该文件后会自动恢复保存。');
      }
      await this.archiveCorrupt(key, raw).catch(() => {});
    });
  }

  /** 自动恢复后从磁盘重读 sentinel（同上，磁盘即真源） */
  private _reloadIoFailedSentinel(): Promise<void> {
    return this._hydrateIoFailed();
  }

  private async _persistIoFailedNow(): Promise<void> {
    // sentinel 损坏期间绝不覆写：保留现场，等用户修复或快照自愈
    if (this._isSentinelCorrupt()) return;
    const key = this._ioFailedSentinelPath();
    const payload = JSON.stringify(Array.from(this._ioFailedPaths), null, 2);
    // 原子替换：sentinel 一旦写成半截，读侧会静默忽略，全部读失败保护随之失效
    if (!(await this._atomicWrite(key, payload))) {
      await this.app.vault.adapter.write(key, payload).catch(() => {});
    }
  }

  private _persistIoFailed(): Promise<void> {
    return this._enqueueSentinel(() => this._persistIoFailedNow());
  }

  /** 供 AutoRecovery 等待 sentinel 落盘（避免异步竞态导致重启仍读到旧标记） */
  async flushIoFailedSentinel(): Promise<void> {
    await this._persistIoFailed();
  }

  private _markIoFailed(path: string): Promise<void> {
    const p = normalizePath(path);
    this._ioFailedPaths.add(p);
    return this._persistIoFailed();
  }

  private _unmarkIoFailed(path: string): Promise<void> {
    const p = normalizePath(path);
    this._ioFailedPaths.delete(p);
    // 总是刷新 sentinel：全局恢复器可能绑定另一个实例、那里标记了 p
    return this._persistIoFailed();
  }

  constructor(
    app: App,
    basePath = 'bamboo-review',
    writingFolder = 'typewriter-writing',
    notesFolder = 'typewriter-notes',
    mindmapFolder = 'typewriter-mindmap'
  ) {
    this.app = app;
    // 兜底：basePath 绝不允许为空 / '.' / '/' —— 那等于指向 Vault 根，
    // 届时 clearAll() 的 rmdir(basePath, true) 会把整个库删掉（数据安全红线）。
    const bp = normalizePath(basePath || 'bamboo-review');
    this.basePath = !bp || bp === '.' || bp === '/' ? 'bamboo-review' : bp;
    this._writingFolder = normalizePath(writingFolder || 'typewriter-writing');
    this._notesFolder = normalizePath(notesFolder || 'typewriter-notes');
    this._mindmapFolder = normalizePath(mindmapFolder || 'typewriter-mindmap');
  }

  /**
   * 逐级创建目录：adapter.mkdir 只建最后一层，祖先不存在时会失败。
   *
   * dataPath 允许嵌套（如「画中卷/数据」——normalizeDirInput 明确放行、设置页也宣称
   * 支持任意 Vault 相对路径），若只用单层 mkdir，首次 ensureStructure / vaultWrite
   * 就会因祖先目录缺失而抛错，整个数据根建不起来。
   * 与 AppAPI.mkdirP 同一套防护（即便某些版本 mkdir 本身递归，本函数也只是无害空转）。
   */
  private async mkdirP(dir: string): Promise<void> {
    const n = normalizePath(dir);
    if (!n || n === '.') return;
    const parts = n.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const d = parts.slice(0, i).join('/');
      if (await this.app.vault.adapter.exists(d)) continue;
      try { await this.app.vault.adapter.mkdir(d); } catch { /* 已存在则忽略 */ }
    }
  }

  /** 确保目录存在 */
  private async ensureDir(dir: string): Promise<void> {
    await this.mkdirP(normalizePath(`${this.basePath}/${dir}`));
  }

  /** 确保基础目录结构存在 */
  async ensureStructure(): Promise<void> {
    await this.mkdirP(this.basePath);
    await this.ensureDir('data');
    await this.ensureDir('templates');
    await this._hydrateIoFailed();
  }

  /**
   * 原子方式写入 vault 文件（替代 adapter.write）。
   * - 文件已在 vault 缓存 → vault.process（原子更新，避免竞态丢数据）
   * - 新文件 → vault.create（同时写入磁盘和 Obsidian 缓存）
   * - 历史遗留（磁盘有但缓存无）→ adapter.remove + vault.create（迁移进缓存）
   */
  /** 供 VaultBackup 等协作者只读访问适配器与数据根目录（避免 any 穿透） */
  get vaultAdapter(): DataAdapter {
    return this.app.vault.adapter;
  }

  get dataBasePath(): string {
    return this.basePath;
  }

  /** 原子写：同目录临时文件 → 读回校验 → rename 覆盖（POSIX/Electron 原子替换）；
   *  失败清理临时文件并返回 false，由调用方回退兼容路径。 */
  private async _atomicWrite(path: string, content: string): Promise<boolean> {
    const normalized = normalizePath(path);
    const adapter = this.app.vault.adapter;
    if (typeof adapter.rename !== 'function') return false;
    const tmp = normalizePath(`${normalized}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    try {
      await adapter.write(tmp, content);
      if ((await adapter.read(tmp)) !== content) throw new Error('临时文件读回校验失败');
      await adapter.rename(tmp, normalized);
      if ((await adapter.read(normalized)) !== content) throw new Error('替换后读回校验失败');
      return true;
    } catch {
      await adapter.remove(tmp).catch(() => {});
      return false;
    }
  }

  /**
   * 唯一的写入汇聚点。返回 false = 本次写入被守卫拦截（未落盘）。
   *
   * 守卫 ⓪（读失败保护）：文件存在、但上一次读取抛错 —— 内容无法确认，且读不出来所以无法留档，
   * 此时写入就是不可逆覆盖。旧实现把「读失败」与「不存在/空白」一视同仁当成「可安全写入」，
   * 于是读盘失败（权限 / 并发删除 / 同步冲突）后的任意一次自动保存都会抹掉真实数据。
   * 与 18199922 的 docFailed 一致：读成功即解除，不会永久锁死保存。
   */
  private async vaultWrite(path: string, content: string): Promise<boolean> {
    const normalized = normalizePath(path);

    // 守卫 ⓐ（空内容拒写）：内容不是「非空字符串」→ 直接抛，绝不落盘。
    // 0 字节文件不是「空档」，而是「一次没写完的写入」：读侧会把它判成损坏并隔离
    // （备份同样是 0 字节，等于没有任何可恢复内容），用户看到的是「数据损坏」，
    // 而真实数据在写入失败那一刻就已经没了。历史事故链：
    //   putTypewriterNotesDoc(id, undefined) → JSON.stringify(undefined) 返回 undefined →
    //   vault.create(path, undefined) 建出 0 字节占位 → 下次读取 JSON.parse('') 抛错 → 判损坏。
    if (typeof content !== 'string' || !content.trim()) {
      console.error('[VaultStorage] 拒绝写入空内容（上游数据异常）：', normalized, typeof content);
      throw new Error('拒绝写入空内容：' + normalized);
    }

    await this._hydrateIoFailed();
    if (this._isSentinelCorrupt()) {
      console.error('[VaultStorage] 读失败保护标记损坏，拒绝写入以防覆盖受保护文件：', normalized);
      return false;
    }

    if (this._ioFailedPaths.has(normalized)) {
      // 【自动重试】sentinel 路径先尝试从 .bak / 快照自动恢复；成功则解除暂停继续写入
      await this.recovery.recoverFromCandidates(normalized);
      // 恢复器可能是全局实例（绑定另一个 VaultStorage）：从磁盘重读 sentinel 同步解除共享状态
      await this._reloadIoFailedSentinel();
    }
    if (this._ioFailedPaths.has(normalized)) {
      // 【可解除】文件已被用户按提示删掉（或读失败后消失）→ 解除暂停，本次按「新建」处理。
      // 少了这一步，用户删掉 0 字节空文件后仍会被内存里的标记永久挡住，只能重启插件才恢复保存。
      const stillThere = await this.app.vault.adapter.exists(normalized).catch(() => true);
      if (!stillThere) {
        await this._unmarkIoFailed(normalized);
        this._ioNoticed.delete(normalized);
      } else {
        if (!this._ioNoticed.has(normalized)) {
          this._ioNoticed.add(normalized);
          new Notice(
            `⚠️ 无法读取 ${normalized.slice(normalized.lastIndexOf('/') + 1)}，已暂停写入以防覆盖。` +
              '\n请检查文件权限或是否被其它程序占用，恢复后会自动继续保存。',
          );
        }
        return false;
      }
    }

    const parentPath = normalized.substring(0, normalized.lastIndexOf('/'));
    if (parentPath) await this.mkdirP(parentPath);
    const abstract = this.app.vault.getAbstractFileByPath(normalized);

    /* 【写前原子滚动备份】取消 64KB 跳过阈值：任何非空旧内容都用 tmp→校验→rename 留一份 .bak，
       避免备份写一半把唯一恢复点一起毁掉。备份失败不阻断主写入。 */
    const prevContent = await this.app.vault.adapter.read(normalized).catch(() => null);
    if (await this._guardUnreadableExisting(normalized, prevContent)) return false;
    if (prevContent && prevContent.trim()) {
      if (!(await this._atomicWrite(normalized + BAK_SUFFIX, prevContent))) {
        try { await this.app.vault.adapter.write(normalized + BAK_SUFFIX, prevContent); } catch { /* 不阻断 */ }
      }
    }

    // 主路径：原子替换（tmp → 校验 → rename），彻底消除 vault.process 的截断重写窗口
    if (await this._atomicWrite(normalized, content)) {
      this.notifyWritten(normalized);
      return true;
    }

    // 兼容回退（移动端 / 不支持 rename 覆盖的适配器）：保留写后校验与 .bak
    if (abstract instanceof TFile) {
      await this.app.vault.process(abstract, () => content);
      // 【写后校验】process 内部是「读 → 回调 → 截断重写」，进程在重写阶段被杀会留下
      // 半截或空文件；半截 JSON 下次读取照样判损坏（进而被隔离），所以这里当场确认内容落地。
      // 不一致先原样重写一次（瞬时故障多半可恢复），仍不一致就抛错交给上层提示，
      // 绝不把「没写完整」当成功返回。代价是每次保存多一次读（文档档 2–50 KB，可忽略）。
      let back = await this.app.vault.adapter.read(normalized).catch(() => null);
      if (back !== content) {
        console.warn('[VaultStorage] 写后校验不一致，重试一次：', normalized,
          (back === null ? 'null' : back.length), 'vs', content.length);
        await this.app.vault.process(abstract, () => content);
        back = await this.app.vault.adapter.read(normalized).catch(() => null);
      }
      if (back !== content) {
        throw new Error('写入校验失败（内容与预期不一致）：' + normalized);
      }
      this.notifyWritten(normalized);
      return true;
    }

    // 历史遗留分支（磁盘有文件但 Obsidian 缓存没有）：vault.create 要求目标不存在，故先 remove。
    // 但「先删后建」一旦 create 失败（磁盘满 / 权限），原内容就没了 —— 先读出兜底，
    // 失败时立即恢复，把丢失窗口从「原文件已删」缩到「恢复也失败」这一极端情况。
    let prev: string | null = null;
    if (await this.app.vault.adapter.exists(normalized)) {
      prev = await this.app.vault.adapter.read(normalized).catch(() => null);
      await this.app.vault.adapter.remove(normalized);
    }
    try {
      await this.app.vault.create(normalized, content);
    } catch (e) {
      if (prev !== null) {
        try { await this.app.vault.adapter.write(normalized, prev); } catch { /* 恢复也失败：只能抛给上层 */ }
      } else {
        // 首次创建失败：Obsidian 的 create 是「先建文件、再写内容」，中途失败/中断会留下
        // 0 字节残件。不清掉的话，下次读取会被误判成「文件损坏」——把「保存失败」
        // 讲成「数据损坏」，还顺带把真正的失败原因藏起来。
        await this.removeIfEmpty(normalized);
      }
      throw e;
    }
    // 写后校验（仅新建分支）：create 成功但内容没落地（进程中断 / 磁盘异常）时，
    // 盘上同样是 0 字节或半截。校验不过就清残件再抛，保证「要么完整写入，要么不留痕」。
    // 已存在文件走 vault.process（Obsidian 的读改写出口），不再重复读回，避免每次保存多一次 IO。
    const back = await this.app.vault.adapter.read(normalized).catch(() => null);
    if (back !== content) {
      await this.removeIfEmpty(normalized);
      throw new Error('写入校验失败（内容与预期不一致）：' + normalized);
    }
    this.notifyWritten(normalized);
    return true;
  }

  /** 公共原子写文本入口（供 VaultBackup、AppAPI file:write 等旁路复用同一条安全写路径） */
  async atomicWriteText(path: string, content: string): Promise<void> {
    this.assertWritten(await this.vaultWrite(path, content), '文本文件', path);
  }

  /** 供 AutoRecovery 等直接写回主档的协作者通知全局写盘回调，使增量快照立即标脏 */
  notifyExternalWrite(path: string): void {
    this.notifyWritten(path);
  }

  /** 供 AutoRecovery 查询/解除读失败 sentinel */
  hasIoFailed(path: string): boolean {
    return this._ioFailedPaths.has(normalizePath(path));
  }

  async unmarkIoFailed(path: string): Promise<void> {
    await this._unmarkIoFailed(path);
  }

  /** 损坏主文件自动留档为 .corrupt-*（在 AutoRecovery 写回前调用）；同样走原子写 */
  async archiveCorrupt(path: string, content: string): Promise<void> {
    const normalized = normalizePath(path);
    const dir = normalized.slice(0, normalized.lastIndexOf('/'));
    const originalName = normalized.slice(normalized.lastIndexOf('/') + 1);
    // 同一原文件只留一份现场：同秒多次损坏时避免后一次覆盖前一次的留档
    let already = false;
    try {
      const listed = await this.app.vault.adapter.list(dir);
      already = (listed.files || []).some((f) => f.includes(originalName + '.corrupt-'));
    } catch { /* 列目录失败：宁可多写一份，绝不丢现场 */ }
    if (already) return;
    const backup = normalizePath(`${normalized}.corrupt-${this.corruptStamp(new Date())}`);
    if (!(await this._atomicWrite(backup, content))) {
      await this.app.vault.adapter.write(backup, content).catch(() => {});
    }
  }

  /** 删除「存在但内容为空」的残件 —— 写入失败留下的占位文件。
   *  只删空文件：有内容说明是真实数据（哪怕不完整），绝不在这里碰。
   *  读失败（null）同样删：读都读不出来、又没有可用内容，留着只会干扰后续判断。 */
  private async removeIfEmpty(path: string): Promise<void> {
    try {
      const normalized = normalizePath(path);
      if (!(await this.app.vault.adapter.exists(normalized))) return;
      const cur = await this.app.vault.adapter.read(normalized).catch(() => null);
      if (cur === null || cur === '') await this.app.vault.adapter.remove(normalized);
    } catch { /* 清理失败不能掩盖原始异常 */ }
  }

  /** `vaultWrite` 返回 false = 被守卫拦截（此前读取失败 / 内容异常，已暂停落盘）。
   *  必须抛错而不是静默返回：`put*Doc` 的签名是 `Promise<void>`，把 false 吞掉会让
   *  `_saveCardDoc` 认为「已保存」（wroteDoc = true），用户继续编辑、每次都被拦，
   *  直到重启才发现这一档根本没落盘 —— 「守卫保护数据」反而变成了「静默丢编辑」。 */
  private assertWritten(ok: boolean, kind: string, path: string): void {
    if (ok) return;
    console.error(`[VaultStorage] ${kind}写入被拦截（已暂停落盘）：`, path);
    throw new Error(`写入被暂停（该文件此前读取失败，为防止覆盖已暂停落盘）：${kind} ${path}`);
  }

  /** 文档写入前的参数硬校验：doc 必须是普通对象。
   *  历史事故：doc 为 undefined 时 `JSON.stringify` 返回 undefined（不是字符串），
   *  写入层拿到非字符串就会建出 0 字节文件，下次读取被判「损坏」。
   *  这里提前抛错，把「静默产出一个坏文件」变成「当次保存显式失败」（走 saveErrorSurface 提示）。 */
  private assertDocObject(kind: string, doc: unknown): void {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      const t = Array.isArray(doc) ? 'array' : (doc === null ? 'null' : typeof doc);
      console.error(`[VaultStorage] ${kind}写入参数非法（doc 类型 ${t}），已拒绝：`, doc);
      throw new Error(`refuse-to-write-invalid-doc: ${kind} (${t})`);
    }
  }

  // ---- 每日数据 (days) ----

  private dayPath(dateKey: string): string {
    // dateKey 来自 webapp 传参，必须先校验再拼路径（防路径遍历：读/写/删越界 .json）
    return normalizePath(`${this.basePath}/data/${assertSafeDateKey(dateKey)}.json`);
  }

  async getDay(dateKey: string): Promise<DayData | null> {
    const path = this.dayPath(dateKey);
    if (!(await this.app.vault.adapter.exists(path))) {
      return null;
    }
    // 解析失败先隔离留档，再按「无数据」返回：
    // 否则 webapp 拿到 null 后会当新数据写入，把损坏内容静默覆盖掉。
    const parsed = await this.readJsonFile(path, '日数据');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as DayData;
  }

  async getAllDays(): Promise<Record<string, DayData>> {
    await this.ensureDir('data');
    const dataDir = normalizePath(`${this.basePath}/data`);
    const files = await this.app.vault.adapter.list(dataDir);
    const days: Record<string, DayData> = {};

    const reads = files.files
      .filter(f => f.endsWith('.json'))
      .map(async (file) => {
        const dateKey = file.split('/').pop()?.replace('.json', '');
        if (!dateKey) return;
        // 与 getDay 一致：解析失败先隔离留档，避免「看不见又被静默覆盖」
        const parsed = await this.readJsonFile(file, '日数据');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          days[dateKey] = parsed as DayData;
        }
      });

    await Promise.all(reads);
    return days;
  }

  /**
   * 只读 fromKey（含）之后的日记文件。
   *
   * 与 getAllDays() 的唯一差别是**先按 key 过滤、再读内容**：
   * getAllDays 会把 vault 里全部日记逐个读进来，调用方再在窗口外丢弃 —— 使用年限越长
   * 浪费越大（几百上千次 IPC）。此处只 list 一次拿到 key 集合，筛出落在窗口内的才发起
   * 读取。返回内容与 getAllDays 的对应子集完全一致（键取自文件名，解析失败同样跳过）。
   */
  async getDaysSince(fromKey: string): Promise<Record<string, DayData>> {
    if (!fromKey) return this.getAllDays();
    await this.ensureDir('data');
    const dataDir = normalizePath(`${this.basePath}/data`);
    const files = await this.app.vault.adapter.list(dataDir);
    const days: Record<string, DayData> = {};
    const targets = files.files.filter((f) => {
      if (!f.endsWith('.json')) return false;
      const dateKey = f.split('/').pop()?.replace('.json', '');
      return typeof dateKey === 'string' && dateKey >= fromKey;
    });

    const reads = targets.map(async (file) => {
      const dateKey = file.split('/').pop()?.replace('.json', '');
      if (!dateKey) return;
      try {
        const content: string = await this.app.vault.adapter.read(file);
        days[dateKey] = JSON.parse(content) as DayData;
      } catch {
        // 解析失败跳过该文件（与 getAllDays 行为一致）
      }
    });

    await Promise.all(reads);
    return days;
  }

  /** 获取所有日期 key（按日期降序，最新在前） */
  async getDayKeys(): Promise<string[]> {
    await this.ensureDir('data');
    const dataDir = normalizePath(`${this.basePath}/data`);
    const files = await this.app.vault.adapter.list(dataDir);
    const keys: string[] = [];
    for (const file of files.files) {
      if (file.endsWith('.json')) {
        const dateKey = file.split('/').pop()?.replace('.json', '');
        if (dateKey) keys.push(dateKey);
      }
    }
    keys.sort().reverse(); // 降序：最新日期在前
    return keys;
  }

  /**
   * 分页加载日期数据
   * @param page 页码（从 0 开始）
   * @param pageSize 每页数量
   * @returns { days, total, page, pageSize, hasMore }
   */
  async getDaysPaginated(page = 0, pageSize = 30): Promise<{
    days: Record<string, DayData>;
    keys: string[];
    total: number;
    page: number;
    pageSize: number;
    hasMore: boolean;
  }> {
    // 入参归一化：pageSize=0 / 负数 / 非数字会导致 slice 返回空页却 hasMore=true → 前端分页死循环（H4）
    page = Math.max(0, Math.floor(Number(page)) || 0);
    pageSize = Math.max(1, Math.floor(Number(pageSize)) || 30);
    const allKeys = await this.getDayKeys();
    const total = allKeys.length;
    const start = page * pageSize;
    const pageKeys = allKeys.slice(start, start + pageSize);
    const days: Record<string, DayData> = {};

    const reads = pageKeys.map(async (dateKey) => {
      try {
        const data = await this.getDay(dateKey);
        if (data) days[dateKey] = data;
      } catch {
        // 加载失败跳过该日
      }
    });
    await Promise.all(reads);

    return {
      days,
      keys: pageKeys,
      total,
      page,
      pageSize,
      hasMore: start + pageKeys.length < total,
    };
  }

  /**
   * 计算单日「有效内容量」：时间线条目数 + 待办勾选项数 + 目标进度项 + 有值指标 + 备注。
   * 用于 putDay 写守卫，判断一次写入是否为「空壳」（会覆盖磁盘真实数据）。
   * 注意：weather 等装饰字段不计入内容，故纯天气写入在守卫中视为空壳，不会覆盖有内容的当日文件。
   */
  private dayContentScore(day: Partial<DayData> | null | undefined): number {
    if (!day || typeof day !== 'object') return 0;
    let score = 0;

    // 时间线：所有时段(period)下的 items 总数（timeline 本身按时段分组，最多 9 段，不能用其 length 判空）
    const timeline = day.timeline;
    if (Array.isArray(timeline)) {
      for (const period of timeline) {
        const items = period.items;
        if (Array.isArray(items)) score += items.length;
      }
    }

    // 待办勾选：按 key 存在计数（含 false —— 代表用户显式操作过，不能丢）
    const gtc = asPlainObject(day.goalTaskCompletions);
    if (gtc) {
      for (const gid of Object.keys(gtc)) {
        const sub = asPlainObject(gtc[gid]);
        if (sub) score += Object.keys(sub).length;
      }
    }

    // 目标进度快照
    const gp = asPlainObject(day.goalProgress);
    if (gp) score += Object.keys(gp).length;

    // 指标(metrics)是衍生/汇总值(时间线、待办完成等),不作为内容判断依据；
    // 否则 createEmptyDayData 的默认占位值("--:--"/"0/0"/"0h"/"0")会使写守卫失效,
    // 导致空壳覆盖磁盘真实数据(周末待办丢失根因)。

    // 备注
    const note = day.note;
    if (typeof note === 'string' && note.trim() !== '') score += 1;

    return score;
  }

  async putDay(dayData: DayData): Promise<void> {
    await this.ensureDir('data');
    const dateKey = dayData.date;
    if (!dateKey) {
      throw new Error('DayData must have a date field');
    }
    const path = this.dayPath(dateKey);

    // 写守卫（修复「时间线/待办卡片今日活动丢失」根因）：
    // 旧实现用 timeline.length > 10 作阈值，但 timeline 是按时段(period)分组的数组、最多 9 段，
    // 该条件恒为 false → 守卫从不触发 → 空壳数据每次都能覆盖磁盘真实数据。
    // 新实现：按「有效内容量」判断——当本次写入为空壳(score=0)、而磁盘现有文件有内容(score>0)时，
    // 拦截写入，避免时间线/待办勾选被空数据覆盖丢失。
    const newScore = this.dayContentScore(dayData);
    // 【IPC 合并】原实现对同一个文件发起两轮 exists + read（一轮判空壳、一轮判合并），
    // 单次 putDay 最多 5 次 IPC。这里只读磁盘一次，两份守卫共用这一份内容。
    // 两条失败路径的语义分别保留：
    //   · 文件缺失（exists=false）→ existing 为 null，写流程照常往下走（可新建文件）；
    //   · 文件损坏（exists=true 但读取/解析抛错）→ newScore===0 时绝不写（保护现有文件，
    //     留给人工/备份修复），newScore>0 时用本次数据落库（本次内容优先）。
    let existing: DayData | null = null;
    let readFailed = false;
    try {
      if (await this.app.vault.adapter.exists(path)) {
        existing = JSON.parse(await this.app.vault.adapter.read(path)) as DayData;
      }
    } catch {
      readFailed = true;
      existing = null;
    }
    const existingScore = existing ? this.dayContentScore(existing) : 0;

    // 写守卫（空壳拦截）：本次为空壳、而磁盘现有文件有内容 → 拦下，
    // 避免当日时间线/待办勾选被「吃到一半的内存态」清空。
    if (newScore === 0) {
      if (readFailed) return;
      if (existingScore > 0) {
        if (!this._warnedPaths.has(path)) {
          new Notice(
            `⚠️ 已拦截 ${dateKey} 的空数据覆盖（现有 ${existingScore} 项内容 → 空），已保护当日时间线/待办不丢失。`
          );
          this._warnedPaths.add(path);
        }
        return;
      }
    }

    // 本次有内容时，若磁盘已有内容，则「合并」而非整文件替换——
    // 防止 webapp 内存态变成磁盘的子集(部分丢失)时，把磁盘上多出的时间线/待办勾选静默抹掉。
    let finalData: DayData = dayData;
    if (newScore > 0 && existing && existingScore > 0) {
      finalData = this.mergeDayData(dayData, existing);
    }

    this.assertWritten(await this.vaultWrite(path, JSON.stringify(finalData, null, 2)), '日数据', path);
  }

  /**
   * 合并两次日数据：以 incoming 为准，但保留磁盘(existing)中「incoming 未提及」的内容，
   * 避免部分写入覆盖导致已存在的时间线/待办勾选被静默丢弃。
   * - timeline：按 (period, time, task/text) 并集去重，incoming 已有条目以 incoming 为准
   * - goalTaskCompletions / goalProgress：并集 key，incoming 提及的 key 以 incoming 为准
   * - note：incoming 为空则沿用磁盘
   * - 其余字段(metrics/weekday/weather/date)以 incoming 为准
   */
  private mergeDayData(incoming: DayData, existing: DayData): DayData {
    const inv = incoming as unknown as {
      timeline?: MergePeriod[];
      goalTaskCompletions?: GoalCompMap;
      goalProgress?: GoalCompMap;
      note?: string;
    };
    const exv = existing as unknown as {
      timeline?: MergePeriod[];
      goalTaskCompletions?: GoalCompMap;
      goalProgress?: GoalCompMap;
      note?: string;
    };

    const result: DayData = { ...(incoming as object) } as DayData;

    const inTimeline: MergePeriod[] = Array.isArray(inv.timeline) ? inv.timeline : [];
    const exTimeline: MergePeriod[] = Array.isArray(exv.timeline) ? exv.timeline : [];
    if (exTimeline.length > 0) {
      const merged: MergePeriod[] = inTimeline.map((p) => ({ ...p, items: [...(p.items ?? [])] }));
      const seen = new Set<string>();
      const keyOf = (period: string, it: MergeItem): string =>
        `${period}|${it?.time ?? ''}|${it?.task ?? it?.text ?? ''}`;
      for (const p of merged) {
        for (const it of (p.items ?? [])) seen.add(keyOf(p.period, it));
      }
      for (const p of exTimeline) {
        let target: MergePeriod | undefined = merged.find((m) => m.period === p.period);
        if (!target) {
          // 新建时段 items 留空，由下方循环统一追加，避免与既有 items 重复
          target = { ...p, items: [] };
          merged.push(target);
        }
        for (const it of (p.items ?? [])) {
          const k = keyOf(p.period, it);
          if (!seen.has(k)) {
            seen.add(k);
            target.items = [...(target.items ?? []), it];
          }
        }
      }
      (result as unknown as { timeline?: MergePeriod[] }).timeline = merged;
    }

    (result as unknown as { goalTaskCompletions?: GoalCompMap }).goalTaskCompletions =
      this.mergeGoalRecord(inv.goalTaskCompletions, exv.goalTaskCompletions);
    (result as unknown as { goalProgress?: GoalCompMap }).goalProgress =
      this.mergeGoalRecord(inv.goalProgress, exv.goalProgress);

    const inNote = inv.note;
    if ((!inNote || !`${inNote}`.trim()) && exv.note) {
      (result as unknown as { note?: string }).note = exv.note;
    }

    return result;
  }

  /** 并集目标记录：incoming 提及的 key 以 incoming 为准，磁盘独有 key 保留 */
  private mergeGoalRecord(
    incoming: GoalCompMap | undefined,
    existing: GoalCompMap | undefined,
  ): GoalCompMap {
    const i = asPlainObject(incoming) as GoalCompMap | null;
    const e = asPlainObject(existing) as GoalCompMap | null;
    const out: GoalCompMap = i ? { ...i } : {};
    if (e) {
      for (const gid of Object.keys(e)) {
        const subE = asPlainObject(e[gid]) as Record<string, boolean> | null;
        if (!subE) continue;
        const subI = asPlainObject(out[gid]) as Record<string, boolean> | null;
        const mergedSub: Record<string, boolean> = subI ? { ...subI } : {};
        for (const k of Object.keys(subE)) {
          if (!(k in mergedSub)) mergedSub[k] = subE[k];
        }
        out[gid] = mergedSub;
      }
    }
    return out;
  }

  async deleteDay(dateKey: string): Promise<void> {
    const path = this.dayPath(dateKey);
    if (await this.app.vault.adapter.exists(path)) {
      await this.app.vault.adapter.remove(path);
    }
  }

  /** 数组档（goals / typewriter-notes）损坏或空档时的无感自愈：
   *  先尝试 .bak / _snapshots 恢复，成功返回恢复后的数组；失败返回 null 交调用方走原兜底。 */
  private async reviveArrayDoc(path: string): Promise<unknown[] | null> {
    if (!(await this.recovery.recoverFromCandidates(path, true))) return null;
    const raw = await this.app.vault.adapter.read(path).catch(() => null);
    if (!raw || !raw.trim()) return null;
    let parsed: unknown = null;
    try { parsed = JSON.parse(raw); } catch { /* 写回仍不可解析：交调用方走原兜底 */ }
    return Array.isArray(parsed) ? parsed : null;
  }

  // ---- 全局目标 (goals) ----

  private goalsPath(): string {
    return normalizePath(`${this.basePath}/goals.json`);
  }

  async getGoals(): Promise<GoalItem[]> {
    const path = this.goalsPath();
    if (!(await this.app.vault.adapter.exists(path))) {
      return [];
    }

    let content: string;
    try {
      content = await this.app.vault.adapter.read(path);
    } catch {
      // 读盘失败（权限 / 并发删除）：先尝试 .bak / 快照自愈，仍失败才按空返回并标记不可写入 ——
      // 调用方（runDiagnosis 的合并写入就会）拿空数组做基底后回写，等于覆盖读不出来的真实数据。
      const revived = await this.reviveArrayDoc(path);
      if (revived) return revived as GoalItem[];
      await this._markIoFailed(path);
      return [];
    }
    await this._unmarkIoFailed(path);
    if (!content.trim()) {
      // 空文件 ≠ 损坏：它是「上次写入被中断」留下的占位，与 readJsonFile 口径一致 ——
      // 先自愈，仍失败则保留原文件、只标记暂停写入，不隔离、不删原文件、不误报「已损坏」。
      const revived = await this.reviveArrayDoc(path);
      if (revived) return revived as GoalItem[];
      await this._markIoFailed(path);
      return [];
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      // 截断/语法损坏：绝不抛错——exportAllData / importData / runDiagnosis 都直接 await 本方法，
      // 一处 SyntaxError 会连锁拖垮「导出备份 / 导入 / AI 诊断」（H11 只兜住了「非数组」）。
      // 先无感自愈；仍失败才把原文件一字不改地隔离留档后返回空，既不丢数据也不中断调用方。
      const revived = await this.reviveArrayDoc(path);
      if (revived) return revived as GoalItem[];
      await this.quarantineCorruptGoals(path, content);
      return [];
    }

    // 损坏为非数组（null/{}数字）时返回 []，避免下游 as GoalItem[] 后 .map/.length 抛错（H11）
    return Array.isArray(parsed) ? (parsed as GoalItem[]) : [];
  }

  async putGoals(goals: GoalItem[]): Promise<void> {
    const path = this.goalsPath();
    const existing = await this.readExistingGoalsText(path);

    if (existing !== null) {
      let parsed: unknown;
      let corrupt = false;
      try {
        parsed = JSON.parse(existing);
      } catch {
        corrupt = true;
      }

      // 守卫 ①（损坏保护）：文件存在但无法解析 → 绝不覆盖。
      // 旧实现把这种情况写在 catch 里、注释「文件损坏或不存在，继续正常写入」，把「损坏」误判成「不存在」：
      // 于是任何一次写入（含 load 拿到空数组后的迁移回写）都会把用户目标永久抹掉。
      // 这里改为：隔离留档后跳过本次写入，交由用户修复，或由下次读取拿到空数据后重建。
      if (corrupt) {
        await this.quarantineCorruptGoals(path, existing);
        return;
      }

      // 守卫 ②：检测数据量悬崖（N条目标 → 空数组）
      if (goals.length === 0 && Array.isArray(parsed) && parsed.length > 0 && !this._warnedPaths.has(path)) {
        new Notice(
          `⚠️ 检测到目标数据异常清空（${parsed.length} 条 → 空），已自动拦截。\n如果确实要清空所有目标，请再次操作。`
        );
        this._warnedPaths.add(path);
        return;
      }
    }

    this.assertWritten(await this.vaultWrite(path, JSON.stringify(goals, null, 2)), '目标数据', path);
  }

  /** 读取既有 goals.json 原文；不存在/读取失败/空白内容返回 null（空白视为无数据，可安全写入） */
  private async readExistingGoalsText(path: string): Promise<string | null> {
    try {
      if (!(await this.app.vault.adapter.exists(path))) return null;
      const raw = await this.app.vault.adapter.read(path);
      // 空文件是「上次写入被中断」的占位，不是可读的合法内容：保持/置位 sentinel，
      // 否则 putGoals 会先解除保护再覆盖掉空占位（与 readJsonFile 空文件口径一致）
      if (!raw.trim()) {
        await this._markIoFailed(path);
        return null;
      }
      await this._unmarkIoFailed(path);
      return raw;
    } catch {
      // 与「不存在 / 空白」区分开：那两种可以安全写入，读失败不行 ——
      // 内容无法确认，且读不出来所以连隔离留档都做不了，写入即不可逆覆盖。
      await this._markIoFailed(path);
      return null;
    }
  }

  /**
   * 把「存在但无法解析」的 goals.json 隔离留档为 goals.json.corrupt-<时间戳>。
   *
   * 为什么不能只「返回 []」了事：GoalService.load() 拿到空数组会走 day 数据迁移 → _save() 回写，
   * 而旧守卫的 catch 又把损坏当「不存在」放行 → 损坏文件被覆盖，用户目标永久丢失。
   * 所以先写备份、再移除原文件：内容一字不改地留在 vault 里（用户可手动找回），
   * 规范路径腾空后，读取不再反复报错、写入也不再冒险覆盖。
   */
  private async quarantineCorruptGoals(path: string, content: string): Promise<void> {
    await this.quarantineCorruptFile(path, content, '目标数据');
  }

  /**
   * 把「存在但无法解析」的文件隔离留档为 <path>.corrupt-<时间戳>，再移除原文件。
   *
   * 泛化自 goals 的处理。完整 rationale（goals 专属，保留备查）：
   *   为什么不能只「返回 []」了事 —— GoalService.load() 拿到空数组会走 day 数据迁移 → _save() 回写，
   *   而旧守卫的 catch 又把损坏当「不存在」放行 → 损坏文件被覆盖，用户目标永久丢失。
   * 所以：先写备份、再移除原文件。内容一字不改地留在 vault 里（用户可手动找回），
   * 规范路径腾空后，读取不再反复报错、写入也不再冒险覆盖。
   *
   * 备份失败时**不删原文件**（宁可重复留一份，也不冒险丢内容）。
   *
   * @param keepOriginal 文档档（便签/写作/思维子弹）专用：**保留原文件**，不删。
   *   这些档由 `_ioFailedPaths` 暂停写入兜底（用户删掉/修好文件即恢复），保留原文件能让
   *   Obsidian「文件恢复」与人工修复都有对照物；最坏结果是「这一档卡住待处理」，
   *   而不是「文件凭空消失」。而 goals / settings / 日数据是**单一全局文件**，损坏后必须能
   *   继续重建（否则整个插件瘫掉），且备份已留档，故仍维持「备份 + 移除原文件」以解除阻塞。
   */
  private async quarantineCorruptFile(
    path: string, content: string, label: string, keepOriginal = false,
  ): Promise<boolean> {
    const normalized = normalizePath(path);
    const backup = normalizePath(`${normalized}.corrupt-${this.corruptStamp(new Date())}`);
    const name = backup.slice(backup.lastIndexOf('/') + 1);
    const originalName = normalized.slice(normalized.lastIndexOf('/') + 1);
    try {
      // 同一原文件只留一份现场：文档档保留原文件后，每次启动都会再读到损坏，
      // 若每次都写新备份就会无限堆积 .corrupt-* 文件。
      let already = false;
      try {
        const dir = normalized.slice(0, normalized.lastIndexOf('/'));
        const list = await this.app.vault.adapter.list(dir);
        already = list.files.some((f) => f.includes(originalName + '.corrupt-'));
      } catch { /* 列目录失败：按「没有备份」处理，宁可多写一份 */ }
      if (!already) {
        // 损坏现场是唯一留档，必须原子落盘（tmp → 读回校验 → rename），
        // 绝不能裸写 backup：写一半失败会把现场也毁掉。
        if (!(await this._atomicWrite(backup, content))) {
          await this.app.vault.adapter.write(backup, content);
        }
      }
      if (!keepOriginal) await this.app.vault.adapter.remove(normalized);
      new Notice(keepOriginal
        ? `⚠️ ${label}「${originalName}」无法解析，已留档备份为 ${name}。` +
          '\n原文件**保留在原处**（未做任何改动），该档写入已暂停以免覆盖，请核对后再处理。'
        : `⚠️ ${label}文件已损坏（无法解析），原文件已备份为 ${name}。`);
      return true;
    } catch {
      // 隔离失败：绝不按空对象继续写，标记该路径暂停写入（且持久化到 sentinel）
      await this._markIoFailed(normalized);
      new Notice(`⚠️ ${label}文件已损坏（无法解析），且自动备份失败；已暂停写入以防覆盖，请手动检查 ${originalName}。`);
      return false;
    }
  }

  /**
   * 读并解析一个 JSON 文件；读失败或解析失败一律返回 null。
   * 与裸 read+JSON.parse 的关键区别：**解析失败会先把原文件隔离留档**，
   * 否则调用方按「无数据」处理后，下一次写入会把损坏内容静默覆盖 → 永久丢失且无从恢复。
   */
  private async readJsonFile(path: string, label: string, pauseOnCorrupt = false): Promise<unknown> {
    let content: string;
    try {
      content = await this.app.vault.adapter.read(path);
    } catch {
      // 读失败分两种：「文件不存在」可安全写入；「存在但读不出来」绝不可覆盖。
      // 诚实标注：当前 7 个调用方在调用本方法前都已先查 exists，所以这条 catch
      // 实际只会遇到后者，下面的 exists 判断属于防御未来 —— 一旦有人新增调用方时漏查
      // exists，无条件标记就会让「首次写入」被守卫⓪ 静默拦下（用户第一次保存凭空消失）。
      // 该防御分支因此无法被测试覆盖（不可达），不要误以为它有回归保护。
      const stillExists = await this.app.vault.adapter.exists(path).catch(() => false);
      if (stillExists) await this._markIoFailed(path);
      return null;
    }
    // 空文件 ≠ 损坏：它是「上次写入没写完」留下的占位（写入失败 / 进程中断 / 磁盘异常）。
    // 此前把它当损坏隔离，会同时犯两个错：
    //   ① 备份 0 字节毫无可恢复内容，却对用户宣称「已损坏、已备份」—— 把「保存失败」
    //      讲成「文件损坏」，真正原因被藏起来；
    //   ② 原文件被删后，Obsidian 的「文件恢复」快照也就失去了对照路径。
    // 现在的处理：不隔离、不删原文件，只标记「读不可用」阻止写入（否则加载出的空档
    // 会在下一次自动保存时被写成「看起来正常的空组」，用户再也分不清是丢了还是本来就空）。
    if (!content || !content.trim()) {
      const normalized = normalizePath(path);
      /* 【自愈】空文件几乎总是「上次写入被中断」（vault.process 非原子，见 vaultWrite 的写前备份）。
         若 `.bak` 里有上一份非空且能解析的内容，直接写回主文件并恢复 —— 用户不必再手工
         去「文件恢复」里翻，更不会因为「已暂停写入」而丢掉后续编辑。 */
      const rv = await this.tryReviveFromBackup(normalized, label);
      if (rv.ok) return rv.data;

      await this._markIoFailed(normalized);
      if (!this._ioNoticed.has(normalized)) {
        this._ioNoticed.add(normalized);
        const name = path.slice(path.lastIndexOf('/') + 1);
        new Notice(
          `⚠️ ${label}「${name}」内容为空（上次保存可能被中断），已暂停写入以防覆盖。` +
            `\n未找到可用的 .bak / ${SNAPSHOTS_FOLDER} 恢复版本；可检查 ${SNAPSHOTS_FOLDER} 目录，或确认后删除该空文件再重新保存。`,
        );
      }
      return null;
    }
    await this._unmarkIoFailed(path);
    try {
      return JSON.parse(content) as unknown;
    } catch {
      // 【自动恢复】非空损坏先静默尝试 .bak / 最近快照，成功则直接返回恢复后的内容，用户无感
      if (await this.recovery.recoverFromCandidates(normalizePath(path), true)) {
        const restored = await this.app.vault.adapter.read(normalizePath(path)).catch(() => null);
        if (restored && restored.trim()) {
          try { return JSON.parse(restored) as unknown; } catch { /* 落入下方隔离 */ }
        }
      }
      await this.quarantineCorruptFile(path, content, label, pauseOnCorrupt);
      // 文档档：保留原文件的同时必须暂停写入 —— 否则「加载成空档」的模型会在下一次自动保存时
      // 把刚保留下来的那份损坏内容覆盖掉，等于换了种方式丢数据（只是死得更安静）。
      if (pauseOnCorrupt) await this._markIoFailed(path);
      return null;
    }
  }

  /** 空文件自愈：委托 AutoRecovery 从 `.bak` → 最近快照恢复上一版并原子写回主文件。
   *  返回 `{ ok: true, data }` 表示已恢复；`{ ok: false }` 时调用方继续走「暂停写入」守卫。
   *  写回失败绝不能谎报成功：否则内存里拿到恢复后的模型，下次保存又写不进去。 */
  private async tryReviveFromBackup(
    normalized: string,
    label: string,
  ): Promise<{ ok: boolean; data?: unknown }> {
    if (!(await this.recovery.recoverFromCandidates(normalized))) return { ok: false };
    const raw = await this.app.vault.adapter.read(normalized).catch(() => null);
    if (!raw || !raw.trim()) return { ok: false };
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return { ok: false }; }
    this._ioNoticed.delete(normalized);
    void label;
    return { ok: true, data: parsed };
  }

  /** 备份文件名的本地时间戳：YYYYMMDD-HHmmss */
  private corruptStamp(d: Date): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  // ---- AI 规划侧车索引（plans-map.json）----
  // 结构：{ "<vaultPath>#<contentHash>": string[] (goalIds) }
  // 用途：同一笔记重复规划时按 contentHash 幂等，避免目标重复追加。

  private plansIndexPath(): string {
    return normalizePath(`${this.basePath}/plans-map.json`);
  }

  // ---- 画中卷·便签（typewriter notes）----
  // 独立 JSON 文件，与 settings/goals 解耦，避免大数组膨胀配置；上限由 webapp 侧控制。
  private typewriterNotesPath(): string {
    return normalizePath(`${this.basePath}/typewriter-notes.json`);
  }

  async getTypewriterNotes(): Promise<Record<string, unknown>[]> {
    const path = this.typewriterNotesPath();
    if (!(await this.app.vault.adapter.exists(path))) return [];
    let content: string;
    try {
      content = await this.app.vault.adapter.read(path);
    } catch {
      const revived = await this.reviveArrayDoc(path);
      if (revived) return revived as Record<string, unknown>[];
      await this._markIoFailed(path);
      return [];
    }
    if (!content.trim()) {
      // 空文件几乎总是「上次写入被中断」：先自愈，绝不当成正常空档并解除 sentinel
      const revived = await this.reviveArrayDoc(path);
      if (revived) return revived as Record<string, unknown>[];
      await this._markIoFailed(path);
      return [];
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      const revived = await this.reviveArrayDoc(path);
      if (revived) return revived as Record<string, unknown>[];
      await this._markIoFailed(path);
      return [];
    }
    await this._unmarkIoFailed(path);
    return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : [];
  }

  async putTypewriterNotes(notes: unknown): Promise<void> {
    // fail-fast：非法输入直接抛错，绝不静默降级为 []（否则会清空用户便签且无感知）。
    // 正常调用方应传数组；契约由 webapp 的 TypewriterStore 收敛保证。
    if (!Array.isArray(notes)) {
      throw new Error(`putTypewriterNotes: payload must be an array, got ${notes == null ? 'null' : typeof notes}`);
    }
    this.assertWritten(await this.vaultWrite(this.typewriterNotesPath(), JSON.stringify(notes, null, 2)), '便签总档', this.typewriterNotesPath());
  }

  // ---- 画中卷·写作档（多组卡片：每组独立文件 + 轻量索引）----
  // 索引(仅 groups 元信息：id/title/updatedAt/current)放 settings.json 的 typewriter:writing-index（极小）；
  // 每组卡片(重，且无上限)放独立文件 typewriter-writing/<id>.json。
  // 这样「保存」只重写该组文件，不再把多组卡片塞进 settings.json 导致每次保存全量重写（性能隐患的根源）。
  // 旧版曾把整组写作数据塞进 settings.json 的 typewriter:writing，由 webapp 侧首启自动迁移（见 TypewriterStore._migrateLegacyWriting）。
  // 写作档存储目录：原生设置 writeStoreFolder（相对 basePath 的子目录，默认 typewriter-writing），
  // 由 AppAPI 构造时注入（与 dataPath 同源）。兼容上一版直接写入 bamboo-review/settings.json 的旧值（getSetting 回退）。
  private _writingFolder: string;           // 注入值（已 normalizePath）
  private _writingFolderResolved = false;   // 旧键回退是否已尝试
  private _writingMigrated = false;

  /** 解析写作档存储目录（相对 basePath 的子路径）；注入值优先，缺省/默认态回落上一版遗留键。 */
  private async resolveWritingFolder(): Promise<string> {
    if (this._writingFolder && this._writingFolder !== 'typewriter-writing') return this._writingFolder;
    // 回落：上一版曾把 writeStoreFolder 直接写入 bamboo-review/settings.json，沿用旧值避免孤儿档
    if (!this._writingFolderResolved) {
      this._writingFolderResolved = true;
      try {
        const s = await this.getSetting('writeStoreFolder');
        const norm = typeof s === 'string' && s.trim() ? this.safeSubFolder(s.trim()) : '';
        if (norm && norm !== 'typewriter-writing') this._writingFolder = norm;
      } catch { /* 读不到就用注入的默认值 */ }
    }
    return this._writingFolder || 'typewriter-writing';
  }

  /** 把用户填写的目录收敛为安全子路径：去反斜杠/前导斜杠、禁 ..、去尾斜杠；非法返回 '' */
  private safeSubFolder(name: string): string {
    const n = name.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!n || n.includes('..')) return '';
    return n;
  }

  /**
   * 目录切换时把旧默认目录 typewriter-writing/ 里的写作档复制到新目录（一次性，会话内只跑一次）。
   * 只搬「新目录里还没有」的文件，已存在则跳过 —— 可重复执行、幂等。复制式（不删旧档），零丢失优先。
   */
  private async ensureWritingFolderMigrated(): Promise<void> {
    if (this._writingMigrated) return;
    this._writingMigrated = true;
    try {
      const folder = await this.resolveWritingFolder();
      if (folder === 'typewriter-writing') return; // 默认目录，无需迁移
      const base = normalizePath(this.basePath);
      const oldDir = normalizePath(`${base}/typewriter-writing`);
      if (!(await this.app.vault.adapter.exists(oldDir))) return;
      const list = await this.app.vault.adapter.list(oldDir);
      for (const oldPath of list.files) {
        if (!oldPath.endsWith('.json')) continue;
        const id = oldPath.split('/').pop()?.replace(/\.json$/, '');
        if (!id) continue;
        let safeId: string;
        try { safeId = assertSafeDocId(id); } catch { continue; }
        const newPath = normalizePath(`${base}/${folder}/${safeId}.json`);
        if (await this.app.vault.adapter.exists(newPath)) continue;
        try {
          const content = await this.app.vault.adapter.read(oldPath);
          await this.vaultWrite(newPath, content); // 仅复制，不删旧档（零丢失）
        } catch { /* 单档失败跳过 */ }
      }
    } catch { /* 迁移不应阻断正常读写 */ }
  }

  private async typewriterWritingDocPath(id: string): Promise<string> {
    const folder = await this.resolveWritingFolder();
    return normalizePath(`${this.basePath}/${folder}/${assertSafeDocId(id)}.json`);
  }

  async getTypewriterWritingIndex(): Promise<unknown> {
    return this.getSetting('typewriter:writing-index');
  }

  async putTypewriterWritingIndex(idx: unknown): Promise<void> {
    await this.putSetting('typewriter:writing-index', idx);
  }

  async getTypewriterWritingDoc(id: string): Promise<{ version: number; notes: unknown[]; links: unknown[]; canvasOffset: { x: number; y: number } | null } | null> {
    await this.ensureWritingFolderMigrated();
    const path = await this.typewriterWritingDocPath(id);
    if (!(await this.app.vault.adapter.exists(path))) return null;
    // 解析失败先隔离留档：否则 webapp 会按「无此档」新建并覆盖，损坏内容永久丢失
    const parsed = await this.readJsonFile(path, '写作档', true);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as Record<string, unknown>).notes)) return null;
    return parsed as { version: number; notes: unknown[]; links: unknown[]; canvasOffset: { x: number; y: number } | null };
  }

  async putTypewriterWritingDoc(id: string, doc: unknown): Promise<void> {
    this.assertDocObject('写作档', doc);
    // vaultWrite 会自动创建不存在的父目录（可配置目录），无需预先 mkdir
    await this.ensureWritingFolderMigrated();
    const path = await this.typewriterWritingDocPath(id);
    this.assertWritten(await this.vaultWrite(path, JSON.stringify(doc, null, 2)), '写作档', path);
  }

  private async softRemove(path: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(path))) return;
    const name = path.slice(path.lastIndexOf('/') + 1);
    const trash = normalizePath(`${this.basePath}/${TRASH_FOLDER}`);
    await this.mkdirP(trash);
    const dest = normalizePath(`${trash}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${name}`);
    try {
      if (typeof adapter.rename === 'function') {
        await adapter.rename(path, dest);
        return;
      }
    } catch { /* 回退到「先复制再删」 */ }
    const content = await adapter.read(path).catch(() => null);
    if (content !== null && content.trim()) await this.atomicWriteText(dest, content);
    await adapter.remove(path);
  }

  /** 公共软删除入口（供 AppAPI file:delete 复用）：移入 _trash 而非永久删除 */
  async softDelete(path: string): Promise<void> {
    await this.softRemove(normalizePath(path));
  }

  async deleteTypewriterWritingDoc(id: string): Promise<void> {
    await this.softRemove(await this.typewriterWritingDocPath(id));
  }

  // ---- 画中卷·思维子弹（多组导图：每组独立文件 + 轻量索引）----
  // 与写作档完全同构：索引(轻量)走 settings.json；每组文档放独立文件 <mindmapFolder>/<id>.json，
  // 避免多组 + 大文档把 settings.json 撑大、每次保存整文件重写（性能悬崖）。
  // 存储目录：原生设置 mindmapStoreFolder（相对 basePath 的子目录，默认 typewriter-mindmap），由 AppAPI 注入。
  private typewriterMindmapDocPath(id: string): string {
    return normalizePath(`${this.basePath}/${this._mindmapFolder}/${assertSafeDocId(id)}.json`);
  }

  async getTypewriterMindmapDoc(id: string): Promise<{ version: number; nodes: unknown[]; links: unknown[]; view: { x: number; y: number } | null; style: number } | null> {
    const path = this.typewriterMindmapDocPath(id);
    if (!(await this.app.vault.adapter.exists(path))) return null;
    // 解析失败先隔离留档（与写作档一致）
    const parsed = await this.readJsonFile(path, '思维子弹档', true);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as Record<string, unknown>).nodes)) return null;
    return parsed as { version: number; nodes: unknown[]; links: unknown[]; view: { x: number; y: number } | null; style: number };
  }

  async putTypewriterMindmapDoc(id: string, doc: unknown): Promise<void> {
    this.assertDocObject('思维子弹档', doc);
    // vaultWrite 会自动创建不存在的父目录（mindmapStoreFolder 目录），无需预先 mkdir
    const path = this.typewriterMindmapDocPath(id);
    this.assertWritten(await this.vaultWrite(path, JSON.stringify(doc, null, 2)), '思维子弹档', path);
  }

  async deleteTypewriterMindmapDoc(id: string): Promise<void> {
    await this.softRemove(this.typewriterMindmapDocPath(id));
  }

  // 便签组文档：每组独立文件，索引(轻量)放 settings.json（与写作/导图同构）
  // 存储目录：原生设置 notesStoreFolder（相对 basePath 的子目录，默认 typewriter-notes），由 AppAPI 注入。
  private typewriterNotesDocPath(id: string): string {
    return normalizePath(`${this.basePath}/${this._notesFolder}/${assertSafeDocId(id)}.json`);
  }
  async getTypewriterNotesDoc(id: string): Promise<{ version: number; notes: unknown[]; links: unknown[]; canvasOffset: { x: number; y: number; scale?: number } | null } | null> {
    const path = this.typewriterNotesDocPath(id);
    if (!(await this.app.vault.adapter.exists(path))) return null;
    // 解析失败先隔离留档（与写作档一致）
    const parsed = await this.readJsonFile(path, '便签档', true);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as Record<string, unknown>).notes)) return null;
    return parsed as { version: number; notes: unknown[]; links: unknown[]; canvasOffset: { x: number; y: number; scale?: number } | null };
  }
  async putTypewriterNotesDoc(id: string, doc: unknown): Promise<void> {
    this.assertDocObject('便签档', doc);
    const path = this.typewriterNotesDocPath(id);
    this.assertWritten(await this.vaultWrite(path, JSON.stringify(doc, null, 2)), '便签档', path);
  }
  async deleteTypewriterNotesDoc(id: string): Promise<void> {
    await this.softRemove(this.typewriterNotesDocPath(id));
  }

  async getPlansIndex(): Promise<Record<string, string[]>> {
    const path = this.plansIndexPath();
    if (!(await this.app.vault.adapter.exists(path))) return {};
    try {
      const content = await this.app.vault.adapter.read(path);
      const parsed = JSON.parse(content) as unknown;
      if (parsed && typeof parsed === 'object') return parsed as Record<string, string[]>;
      return {};
    } catch {
      return {};
    }
  }

  async putPlansIndex(map: Record<string, string[]>): Promise<void> {
    this.assertWritten(await this.vaultWrite(this.plansIndexPath(), JSON.stringify(map, null, 2)), '规划索引', this.plansIndexPath());
  }

  // ---- 设置 (settings) ----

  private settingsPath(): string {
    return normalizePath(`${this.basePath}/settings.json`);
  }

  /**
   * 三档组索引从全局 settings.json 拆为独立文件：任一索引损坏/写入中断
   * 只影响该档，不会像 2026-12-28 那样一次设置竞态连坐三档。
   */
  private indexPathOf(key: string): string | null {
    const map: Record<string, string> = {
      'typewriter:notes-index': 'typewriter-notes-index.json',
      'typewriter:writing-index': 'typewriter-writing-index.json',
      'typewriter:mindmap-index': 'typewriter-mindmap-index.json',
    };
    const name = map[key];
    return name ? normalizePath(`${this.basePath}/${name}`) : null;
  }

  /** 串行执行 settings/index 的读-改-写（含读），全实例共享一条队列，杜绝跨实例并发覆盖 */
  private _enqueueSettings<T>(fn: () => Promise<T>): Promise<T> {
    const next = VaultStorage._settingsChain.then(fn, fn);
    VaultStorage._settingsChain = next.catch(() => {});
    return next;
  }

  /** 读独立索引；首次自动从 settings.json 旧键迁移并清掉旧键 */
  private async _readIndex(key: string, indexPath: string): Promise<unknown> {
    const parsed = await this.readJsonFile(indexPath, '组索引');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    const legacy = await this.getAllSettings();
    const val = legacy[key];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      this.assertWritten(await this.vaultWrite(indexPath, JSON.stringify(val, null, 2)), '组索引', indexPath);
      // 迁移成功后清掉 settings.json 里的旧键，避免双写分歧
      const path = this.settingsPath();
      const cur = await this.app.vault.adapter.read(path).catch(() => null);
      if (cur && cur.trim()) {
        try {
          const obj: unknown = JSON.parse(cur);
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            const base = obj as Record<string, unknown>;
            if (key in base) {
              delete base[key];
              this.assertWritten(await this.vaultWrite(path, JSON.stringify(base, null, 2)), '设置', path);
            }
          }
        } catch { /* 损坏已由 getAllSettings 隔离，不动 */ }
      }
      return val;
    }
    return null;
  }

  async getSetting(key: string): Promise<unknown> {
    const idxPath = this.indexPathOf(key);
    if (idxPath) return this._enqueueSettings(() => this._readIndex(key, idxPath));
    const settings = await this.getAllSettings();
    return settings[key] ?? null;
  }

  /**
   * 统一设置写入：全部收口到 vaultWrite（空内容拒写 / 读失败暂停 / .bak 滚动备份 / 写后校验），
   * 并在内存队列里串行化「读盘 → 合并 → 整体写」，不再使用 app.vault.process 的
   * 截断回调（历史上多次在此处把整份 settings.json 抹成单键）。
   * 三档组索引另存独立文件，写索引时完全不碰 settings.json。
   */
  async putSetting(key: string, value: unknown): Promise<void> {
    return this.putSettings({ [key]: value });
  }

  async putSettings(values: Record<string, unknown>): Promise<void> {
    const entries = Object.entries(values || {});
    if (entries.length === 0) return;
    await this._enqueueSettings(async () => {
      const settingsFile = this.settingsPath();
      const indexEntries = entries.filter(([k]) => !!this.indexPathOf(k));
      const normalEntries = entries.filter(([k]) => !this.indexPathOf(k));
      for (const [k, v] of indexEntries) {
        const p = this.indexPathOf(k)!;
        this.assertWritten(await this.vaultWrite(p, JSON.stringify(v, null, 2)), '组索引', p);
      }
      if (!normalEntries.length) return;
      const cur = await this.app.vault.adapter.read(settingsFile).catch(() => null);
      if (await this._guardUnreadableExisting(settingsFile, cur)) {
        throw new Error('设置文件读取失败，已暂停写入以防覆盖其它设置');
      }
      let base: Record<string, unknown> = {};
      if (cur !== null && cur.trim()) {
        try {
          const p: unknown = JSON.parse(cur);
          if (p && typeof p === 'object' && !Array.isArray(p)) {
            base = p as Record<string, unknown>;
          } else {
            throw new Error('settings not plain object');
          }
        } catch {
          const quarantined = await this.quarantineCorruptFile(settingsFile, cur, '设置');
          if (!quarantined) throw new Error('设置文件损坏且隔离备份失败，已暂停写入以防覆盖');
          base = {};
        }
      }
      for (const [k, v] of normalEntries) base[k] = v;
      this.assertWritten(await this.vaultWrite(settingsFile, JSON.stringify(base, null, 2)), '设置', settingsFile);
    });
  }

  async getAllSettings(): Promise<AppSettings> {
    const path = this.settingsPath();
    if (!(await this.app.vault.adapter.exists(path))) {
      return {};
    }
    // 解析失败先隔离留档再按空设置返回：否则 putSetting 会把其它设置键一起抹掉
    const parsed = await this.readJsonFile(path, '设置');
    // parse 成功但非对象（如 "abc" / 数字 / 数组）会被 {...existing} 展开导致合并错乱，按损坏兜底
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as AppSettings;
  }

  /**
   * 解析历史文件内容，保证返回结构的 `records` 始终为数组。
   * 磁盘文件损坏（JSON 解析失败 / 非对象 / records 非数组）时归一化为空记录，
   * 以免 webapp 遍历 records 抛出 "s.records is not iterable" 而使首页全空白。
   */
  private static normalizeHistory(parsed: unknown): PurchaseHistory | IncomeHistory {
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      && Array.isArray((parsed as Record<string, unknown>).records)) {
      return parsed as PurchaseHistory;
    }
    return { records: [] };
  }

  // ---- 购买历史 (purchase-history.json) ----

  private purchaseHistoryPath(): string {
    return normalizePath(`${this.basePath}/purchase-history.json`);
  }

  async getPurchaseHistory(): Promise<PurchaseHistory | null> {
    const path = this.purchaseHistoryPath();
    if (!(await this.app.vault.adapter.exists(path))) {
      return null;
    }
    // 解析失败先隔离留档再归一化为空记录：否则下次 putPurchaseHistory 会静默覆盖掉损坏内容
    return VaultStorage.normalizeHistory(await this.readJsonFile(path, '购买历史'));
  }

  async putPurchaseHistory(data: PurchaseHistory): Promise<void> {
    const path = this.purchaseHistoryPath();
    this.assertWritten(await this.vaultWrite(path, JSON.stringify(data, null, 2)), '购买历史', path);
  }

  // ---- 收入历史 (income-history.json) ----

  private incomeHistoryPath(): string {
    return normalizePath(`${this.basePath}/income-history.json`);
  }

  async getIncomeHistory(): Promise<IncomeHistory | null> {
    const path = this.incomeHistoryPath();
    if (!(await this.app.vault.adapter.exists(path))) {
      return null;
    }
    // 解析失败先隔离留档再归一化为空记录（同上，避免被静默覆盖）
    return VaultStorage.normalizeHistory(await this.readJsonFile(path, '收入历史'));
  }

  async putIncomeHistory(data: IncomeHistory): Promise<void> {
    const path = this.incomeHistoryPath();
    this.assertWritten(await this.vaultWrite(path, JSON.stringify(data, null, 2)), '收入历史', path);
  }

  // ---- 导出/导入 ----

  /** 读出指定目录下全部 .json 文档：key = 文件名去扩展名，value = 解析后的对象（单个损坏文件跳过） */
  private async readDocsIn(folder: string): Promise<Record<string, unknown>> {
    const dir = normalizePath(`${this.basePath}/${folder}`);
    if (!(await this.app.vault.adapter.exists(dir))) return {};
    const list = await this.app.vault.adapter.list(dir);
    const out: Record<string, unknown> = {};
    for (const file of list.files) {
      if (!file.endsWith('.json')) continue;
      const id = file.split('/').pop()?.replace(/\.json$/, '') ?? '';
      if (!id) continue;
      try {
        const parsed: unknown = JSON.parse(await this.app.vault.adapter.read(file));
        if (parsed && typeof parsed === 'object') out[id] = parsed;
      } catch { /* 单个文件损坏：跳过，不阻塞整包导出 */ }
    }
    return out;
  }

  /**
   * 删除目录下「不在 keep 集合中」的指定扩展名文件。
   *
   * 用于「先写后清」的收尾：先把新数据全部写入（同名自然覆盖），再删掉备份里没有的旧文件。
   * 相比「先清后写」（rmdir 整个目录再逐条写），中途失败的最坏结果从
   * 「旧数据已删、新数据未写完 → 净丢失」降级为「新旧混合、一条不丢」。
   */
  private async removeStaleIn(dir: string, keep: Set<string>, ext: string): Promise<void> {
    if (!(await this.app.vault.adapter.exists(dir))) return;
    const list = await this.app.vault.adapter.list(dir);
    await Promise.all(
      list.files
        .filter((f) => f.toLowerCase().endsWith(ext))
        .map((f) => {
          const name = f.split('/').pop()?.replace(new RegExp(`\\${ext}$`, 'i'), '') ?? '';
          if (!name || keep.has(name)) return Promise.resolve();
          return this.app.vault.adapter.remove(f).catch(() => { /* 已删除则忽略 */ });
        })
    );
  }

  async exportAllData(): Promise<ExportShape> {
    const writingFolder = await this.resolveWritingFolder();
    const [
      days, goals, settings, purchaseHistory, incomeHistory, customTemplates,
      typewriterWritingDocs, typewriterNotesDocs, typewriterMindmapDocs, typewriterNotes,
    ] = await Promise.all([
      this.getAllDays(),
      this.getGoals(),
      this.getAllSettings(),
      this.getPurchaseHistory(),
      this.getIncomeHistory(),
      this.getCustomTemplates(),
      this.readDocsIn(writingFolder),
      this.readDocsIn(this._notesFolder),
      this.readDocsIn(this._mindmapFolder),
      this.getTypewriterNotes(),
    ]);

    return {
      version: '3.0',
      exportedAt: new Date().toISOString(),
      storageType: 'vault',
      days,
      goals,
      settings,
      purchaseHistory,
      incomeHistory,
      customTemplates,
      // 画中卷三模式的程序数据（此前备份完全不含，重置/换设备后无法恢复 —— 历史缺口）
      typewriterWritingDocs,
      typewriterNotesDocs,
      typewriterMindmapDocs,
      typewriterNotes,
    };
  }

  async importData(data: unknown, options: { strategy?: 'overwrite' | 'merge' } = {}): Promise<void> {
    await this.ensureStructure();
    const strategy = options.strategy ?? 'overwrite';

    // P2：导入前校验 + 字段补齐；损坏文件在此被拒绝，不污染 Vault
    const record = ImportValidator.validate(data);

    if (record.days !== undefined) {
      // 防御：days 必须是对象；空对象表示清空全部日数据（仅 overwrite 语义下允许）
      const days = (record.days && typeof record.days === 'object' && !Array.isArray(record.days))
        ? record.days
        : {};
      // 先写后清：overwrite 语义 = 「最终只剩备份里的这些天」。
      // 旧实现先 rmdir(data) 再逐条写，中途失败（磁盘满 / 重载 / 某天异常）会留下
      // 「旧数据已删、新数据未写完」的净丢失；先写后清最坏只是新旧混合，一条不丢。
      for (const day of Object.values(days)) {
        await this.putDay(day);
      }
      if (strategy === 'overwrite') {
        await this.removeStaleIn(normalizePath(`${this.basePath}/data`), new Set(Object.keys(days)), '.json');
      }
    }

    if (record.goals !== undefined) {
      const incoming: GoalItem[] = Array.isArray(record.goals) ? record.goals : [];
      if (strategy === 'merge') {
        // 合并：保留现有目标，导入目标按 id 覆盖；空数组不触发清空
        const existing = (await this.getGoals()) || [];
        const merged = new Map(existing.map((g) => [g.id, g]));
        for (const goal of incoming) {
          if (goal && goal.id) merged.set(goal.id, goal);
        }
        await this.putGoals(Array.from(merged.values()));
      } else {
        // overwrite：整体替换（空数组 = 清空，符合预期语义）
        await this.putGoals(incoming);
      }
    }

    if (record.settings !== undefined && record.settings && typeof record.settings === 'object') {
      const incoming = record.settings;
      let toWrite: AppSettings;
      if (strategy === 'merge') {
        const existing = (await this.getAllSettings()) || {};
        toWrite = { ...existing, ...incoming };
      } else {
        toWrite = incoming;
      }
      this.assertWritten(await this.vaultWrite(this.settingsPath(), JSON.stringify(toWrite, null, 2)), '设置', this.settingsPath());
    }

    if (record.purchaseHistory !== undefined) {
      await this.putPurchaseHistory(record.purchaseHistory);
    }
    if (record.incomeHistory !== undefined) {
      await this.putIncomeHistory(record.incomeHistory);
    }

    if (record.customTemplates !== undefined) {
      const incoming: CustomTemplate[] = Array.isArray(record.customTemplates)
        ? record.customTemplates
        : [];
      // 先写后清（同上：避免「已删未写」的净丢失）
      for (const tpl of incoming) {
        if (tpl && tpl.id) await this.putCustomTemplate(tpl);
      }
      if (strategy === 'overwrite') {
        await this.removeStaleIn(this.templateDir(), new Set(incoming.map((t) => t.id)), '.md');
      }
    }

    // ── 画中卷三模式的程序数据（早期版本备份完全不含这些，属历史缺口）──
    // id 由 ImportValidator.normalizeDocMap 收敛为安全字符集；put* 内部还会再 assert 一次。
    const writingFolder = await this.resolveWritingFolder();
    if (record.typewriterWritingDocs !== undefined) {
      const docs = ImportValidator.normalizeDocMap(record.typewriterWritingDocs);
      // 先写后清（同上）
      for (const [id, doc] of Object.entries(docs)) {
        await this.putTypewriterWritingDoc(id, doc);
      }
      if (strategy === 'overwrite') {
        await this.removeStaleIn(normalizePath(`${this.basePath}/${writingFolder}`), new Set(Object.keys(docs)), '.json');
      }
    }
    if (record.typewriterNotesDocs !== undefined) {
      const docs = ImportValidator.normalizeDocMap(record.typewriterNotesDocs);
      for (const [id, doc] of Object.entries(docs)) {
        await this.putTypewriterNotesDoc(id, doc);
      }
      if (strategy === 'overwrite') {
        await this.removeStaleIn(normalizePath(`${this.basePath}/${this._notesFolder}`), new Set(Object.keys(docs)), '.json');
      }
    }
    if (record.typewriterMindmapDocs !== undefined) {
      const docs = ImportValidator.normalizeDocMap(record.typewriterMindmapDocs);
      for (const [id, doc] of Object.entries(docs)) {
        await this.putTypewriterMindmapDoc(id, doc);
      }
      if (strategy === 'overwrite') {
        await this.removeStaleIn(normalizePath(`${this.basePath}/${this._mindmapFolder}`), new Set(Object.keys(docs)), '.json');
      }
    }
    if (record.typewriterNotes !== undefined) {
      // 旧版单文件便签存储：仅接受数组；非数组视为无数据，避免把盘上内容覆盖成 null
      await this.putTypewriterNotes(Array.isArray(record.typewriterNotes) ? record.typewriterNotes : []);
    }

    // 导入代表一次全新数据集合，旧 plans-map.json 的 contentHash→goalIds 映射已不可信；
    // 重置幂等索引，避免「AI 规划显示已规划却不写入目标」的孤儿阻塞（H3）
    await this.putPlansIndex({});
  }

  async clearAll(): Promise<void> {
    if (await this.app.vault.adapter.exists(this.basePath)) {
      await this.app.vault.adapter.rmdir(this.basePath, true);
    }
    await this.ensureStructure();
  }

  // ---- 自定义目标模板 (templates/<id>.md，frontmatter) ----

  private templateDir(): string {
    return normalizePath(`${this.basePath}/templates`);
  }

  private templatePath(id: string): string {
    // id 直接参与路径拼接：模板 id 可能来自外部消息，未校验则 `../x` 可越界写/删任意 .md
    return normalizePath(`${this.templateDir()}/${assertSafeAssetId(id, '模板 id')}.md`);
  }

  /** 解析模板 markdown 的 frontmatter；损坏/无 frontmatter 返回 null */
  private parseTemplateFrontMatter(content: string): Partial<CustomTemplate> | null {
    const m = content.match(/^---\n([\s\S]*?)\n---\n?/);
    if (!m) return null;
    try {
      return parseYaml(m[1]) as Partial<CustomTemplate>;
    } catch {
      // 可安全返回空：frontmatter 语法损坏时视为「没有元数据」，模板正文仍在文件里，
      // 这里只影响元数据解析，不会触发回写覆盖
      return null;
    }
  }

  /** 读取全部自定义模板（按 createdAt 升序），桥接不可用时返回 [] */
  async getCustomTemplates(): Promise<CustomTemplate[]> {
    const dir = this.templateDir();
    if (!(await this.app.vault.adapter.exists(dir))) return [];
    const list = await this.app.vault.adapter.list(dir);
    const tpls: CustomTemplate[] = [];
    const reads = list.files
      .filter((f) => f.endsWith('.md'))
      .map(async (file) => {
        try {
          const content = await this.app.vault.adapter.read(file);
          const parsed = this.parseTemplateFrontMatter(content);
          if (parsed && parsed.id) {
            tpls.push(parsed as CustomTemplate);
          }
        } catch {
          // 损坏文件跳过
        }
      });
    await Promise.all(reads);
    tpls.sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
    return tpls;
  }

  /** 写入/覆盖一个自定义模板（frontmatter + 可读正文） */
  async putCustomTemplate(t: CustomTemplate): Promise<void> {
    await this.ensureDir('templates');
    const front = ['---', stringifyYaml(t), '---', '', `# ${t.name}`, '', t.desc || '', ''].join('\n');
    this.assertWritten(await this.vaultWrite(this.templatePath(t.id), front), '自定义模板', this.templatePath(t.id));
  }

  /** 删除一个自定义模板 */
  async deleteCustomTemplate(id: string): Promise<void> {
    const path = this.templatePath(id);
    if (await this.app.vault.adapter.exists(path)) {
      await this.app.vault.adapter.remove(path);
    }
  }

}
