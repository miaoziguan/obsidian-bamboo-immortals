import type { VaultStorage } from './VaultStorage';
import { SNAPSHOTS_FOLDER, TRASH_FOLDER, TRASH_KEEP_DAYS } from './storageConstants';
import { normalizePath, type DataAdapter } from 'obsidian';

/**
 * VaultBackup — 插件自建单向多代**增量**快照（官方 File recovery 仅覆盖 .md/.canvas，
 * 不保护 bamboo-review/ 下的 JSON，因此必须由插件自己提供可恢复的快照史）。
 *
 * 设计：
 *  · 单向：只从数据目录复制关键 JSON 到 _snapshots/<时间戳>/，绝不回写主档；
 *  · 增量：VaultStorage 写盘后 markDirty(path)，run() 只读取/哈希脏文件，
 *    每代目录只存该代变化的文件，连续自动保存不再全目录扫描复制；
 *  · 内容去重：脏文件内容与上次快照一致则跳过；
 *  · 多代压实：超出 KEEP 代时，先把待删目录里「保留代中不存在的文件」搬入最旧保留代，
 *    再删除老目录，避免增量模式下长期未变的文件随剪枝丢失；
 *  · 原子：快照文件经 tmp→读回校验→rename 落地，不触发全局写盘回调（防递归）。
 */
export class VaultBackup {
  static readonly FOLDER = SNAPSHOTS_FOLDER;
  static readonly KEEP = 20;
  static readonly INTERVAL_MS = 10 * 60 * 1000;

  private _signatureInited = false;
  private _running = false;
  private _dirtyPaths = new Set<string>();
  private _lastFiles = new Map<string, string>();

  constructor(private storage: VaultStorage) {}

  private get adapter(): DataAdapter {
    return this.storage.vaultAdapter;
  }

  private get basePath(): string {
    return this.storage.dataBasePath;
  }

  /** 写盘后标记脏路径（快照自身与回收站不参与） */
  markDirty(path: string): void {
    const p = normalizePath(path);
    if (p.includes(`/${SNAPSHOTS_FOLDER}/`) || p.includes(`/${TRASH_FOLDER}/`)) return;
    this._dirtyPaths.add(p);
  }

  /** 兼容 adapter.list() 的 folders 既可能是完整路径也可能是目录名，并杜绝自嵌套递归 */
  private static childDir(parent: string, entry: string): string {
    const full = entry.includes('/') ? normalizePath(entry) : normalizePath(`${parent}/${entry}`);
    const name = full.slice(full.lastIndexOf('/') + 1);
    if (!name || !full.startsWith(parent + '/')) return '';
    return normalizePath(`${parent}/${name}`);
  }

  private static basename(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
  }

  /** 列出需要快照的 JSON 主档路径（只列目录，不读内容） */
  private async sourceFiles(): Promise<string[]> {
    const adapter = this.adapter;
    const base = this.basePath;
    const out: string[] = [];
    const skipDirs = new Set([SNAPSHOTS_FOLDER, TRASH_FOLDER]);
    const scan = async (dir: string, depth: number) => {
      if (depth > 12) return;
      let list: { files: string[]; folders: string[] };
      try { list = await adapter.list(dir); } catch { return; }
      for (const full of list.files || []) {
        const name = VaultBackup.basename(full);
        if (!name.endsWith('.json')) continue;
        if (name.endsWith('.bak') || name.includes('.tmp-') || name.endsWith('.corrupt-')) continue;
        out.push(full);
      }
      for (const sub of list.folders || []) {
        if (skipDirs.has(VaultBackup.basename(sub))) continue;
        const child = VaultBackup.childDir(dir, sub);
        if (child) await scan(child, depth + 1);
      }
    };
    await scan(base, 0);
    return out.sort();
  }

  private static sigOf(content: string): string {
    return `${content.length}:${hash(content)}`;
  }

  /** 重启后从最新→最旧快照重建各路径的最新签名，避免重复生成一代 */
  private async initSignature(): Promise<void> {
    if (this._signatureInited) return;
    this._signatureInited = true;
    const adapter = this.adapter;
    const base = this.basePath;
    const root = normalizePath(`${base}/${SNAPSHOTS_FOLDER}`);
    try {
      const { folders } = await adapter.list(root);
      const names = (folders || []).map((f) => VaultBackup.basename(f)).sort().reverse();
      for (const dirName of names) {
        const dir = normalizePath(`${root}/${dirName}`);
        const walk = async (cur: string, prefix: string, depth: number) => {
          if (depth > 12) return;
          const { files, folders: subs } = await this.adapter.list(cur).catch(() => ({ files: [], folders: [] }));
          for (const full of files || []) {
            const name = VaultBackup.basename(full);
            const rel = prefix ? `${prefix}/${name}` : name;
            const path = normalizePath(`${base}/${rel}`);
            if (this._lastFiles.has(path)) continue;
            const content = await this.adapter.read(full).catch(() => null);
            if (content && content.trim()) this._lastFiles.set(path, VaultBackup.sigOf(content));
          }
          for (const sub of subs || []) {
            const child = VaultBackup.childDir(cur, sub);
            if (child) {
              const name = VaultBackup.basename(child);
              await walk(child, prefix ? `${prefix}/${name}` : name, depth + 1);
            }
          }
        };
        await walk(dir, '', 0);
      }
    } catch { /* 无快照目录时保持空签名 */ }
  }

  /** 生成一次快照；无变更、运行中或失败时返回 false（绝不抛错影响主功能） */
  async run(now = new Date()): Promise<boolean> {
    // 启动 / 10 分钟定时 / 写盘节流三路触发可能重叠：运行中直接跳过，
    // 脏标记保留到本次完成后由下一次触发补上，避免并发写同一代目录与并发 prune
    if (this._running) return false;
    this._running = true;
    try {
      // 回收站清理独立于是否产生新快照：长期无数据变更时也按 30 天清理
      await this.pruneTrash();
      await this.initSignature();
      const all = await this.sourceFiles();
      if (!all.length) return false;
      // 增量：有脏标记且已有快照基线时只检查脏文件；首次/无脏标记时仍可全量兜底
      const candidates = (this._dirtyPaths.size > 0 && this._lastFiles.size > 0)
        ? all.filter((p) => this._dirtyPaths.has(p))
        : all;
      const changed: Array<{ path: string; content: string; sig: string }> = [];
      for (const p of candidates) {
        const content = await this.adapter.read(p).catch(() => null);
        if (!content || !content.trim()) continue;
        const sig = VaultBackup.sigOf(content);
        if (this._lastFiles.get(p) === sig) continue;
        changed.push({ path: p, content, sig });
      }
      if (!changed.length) { this._dirtyPaths.clear(); return false; }

      const stamp = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0'),
        '-',
        String(now.getHours()).padStart(2, '0'),
        String(now.getMinutes()).padStart(2, '0'),
        String(now.getSeconds()).padStart(2, '0'),
      ].join('');
      const dir = normalizePath(`${this.basePath}/${VaultBackup.FOLDER}/${stamp}`);
      for (const { path, content } of changed) {
        const rel = path.slice(this.basePath.length + 1);
        await this.writeSnapshotFile(normalizePath(`${dir}/${rel}`), content);
      }
      for (const { path, sig } of changed) this._lastFiles.set(path, sig);
      // 脏标记仅在快照全部落盘后清除：中途写失败仍保留，下次 run 会重试
      this._dirtyPaths.clear();
      await this.prune();
      return true;
    } catch {
      return false;
    } finally {
      this._running = false;
    }
  }

  /** 原子写快照文件（不触发 VaultStorage 全局写盘回调，避免递归触发快照） */
  private async writeSnapshotFile(path: string, content: string): Promise<void> {
    // 逐级确保祖先目录（含 _snapshots/<stamp> 本身），否则多层相对路径在部分适配器上落盘失败，
    // 且剪枝无法从目录项发现该代快照。
    const parent = path.slice(0, path.lastIndexOf('/'));
    if (parent) {
      const parts = parent.split('/');
      for (let i = 1; i <= parts.length; i++) {
        const d = parts.slice(0, i).join('/');
        if (d.startsWith(this.basePath)) await this.adapter.mkdir(d).catch(() => {});
      }
    }
    const tmp = normalizePath(`${path}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    try {
      await this.adapter.write(tmp, content);
      if ((await this.adapter.read(tmp)) !== content) throw new Error('快照临时文件校验失败');
      if (typeof this.adapter.rename === 'function') await this.adapter.rename(tmp, path);
      else await this.adapter.write(path, content);
    } catch {
      await this.adapter.remove(tmp).catch(() => {});
      throw new Error('快照写入失败');
    }
  }

  /** 保留最近 KEEP 代；删除前把待删目录里保留代缺失的文件压实到最旧保留代 */
  async prune(): Promise<void> {
    const adapter = this.adapter;
    const root = normalizePath(`${this.basePath}/${VaultBackup.FOLDER}`);
    let list: { files: string[]; folders: string[] };
    try { list = await adapter.list(root); } catch { return; }
    // 目录项可能缺失（例如外部同步只带文件），同时从直属文件的首段路径提取代名
    const dirSet = new Set((list.folders || []).map((f) => VaultBackup.basename(f)));
    for (const file of list.files || []) {
      const rel = file.slice(root.length + 1);
      const first = rel.split('/')[0];
      if (first) dirSet.add(first);
    }
    const dirs = [...dirSet].sort();
    const toDelete = dirs.slice(0, Math.max(0, dirs.length - VaultBackup.KEEP));
    const retained = dirs.slice(dirs.length - VaultBackup.KEEP);
    if (toDelete.length && retained.length) {
      const target = normalizePath(`${root}/${retained[0]}`);
      const present = new Set<string>();
      // 递归列出快照代内所有相对路径（相对该代根目录，含 typewriter-notes/ 等子目录）
      const walkRel = async (dir: string, prefix: string, fn: (full: string, rel: string) => Promise<void>, depth: number) => {
        if (depth > 12) return;
        const { files, folders } = await this.adapter.list(dir).catch(() => ({ files: [], folders: [] }));
        for (const full of files || []) {
          const name = VaultBackup.basename(full);
          await fn(full, prefix ? `${prefix}/${name}` : name);
        }
        for (const sub of folders || []) {
          const child = VaultBackup.childDir(dir, sub);
          if (child) await walkRel(child, prefix ? `${prefix}/${VaultBackup.basename(child)}` : VaultBackup.basename(child), fn, depth + 1);
        }
      };
      for (const d of retained) {
        await walkRel(normalizePath(`${root}/${d}`), '', async (_full, rel) => { present.add(rel); }, 0);
      }
      for (const old of toDelete) {
        await walkRel(normalizePath(`${root}/${old}`), '', async (full, rel) => {
          if (present.has(rel)) return;
          const content = await this.adapter.read(full).catch(() => null);
          if (content && content.trim()) {
            await this.writeSnapshotFile(normalizePath(`${target}/${rel}`), content).catch(() => {});
            present.add(rel);
          }
        }, 0);
      }
    }
    for (const old of toDelete) {
      await adapter.rmdir(normalizePath(`${root}/${old}`), true).catch(() => {});
    }
    await this.pruneTrash();
  }

  /** 清理超过 TRASH_KEEP_DAYS 天的软删除回收项（文件名前缀为毫秒时间戳） */
  private async pruneTrash(): Promise<void> {
    const adapter = this.storage.vaultAdapter;
    const dir = normalizePath(`${this.storage.dataBasePath}/${TRASH_FOLDER}`);
    let list: { files: string[] };
    try { list = await adapter.list(dir); } catch { return; }
    const cutoff = Date.now() - TRASH_KEEP_DAYS * 24 * 60 * 60 * 1000;
    for (const file of list.files || []) {
      const name = VaultBackup.basename(file);
      const m = /^(\d{13})-/.exec(name);
      if (m && Number(m[1]) < cutoff) await adapter.remove(file).catch(() => {});
    }
  }
}

/** 轻量 FNV-1a 哈希（仅用于变更判定，不用于安全） */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}
