import type { VaultStorage } from './VaultStorage';
import { SNAPSHOTS_FOLDER } from './storageConstants';
import { Notice, normalizePath } from 'obsidian';

/**
 * AutoRecovery — 非技术用户无感的自动恢复器。
 *
 * 原则：只在主文件「明确不可用」（空 / JSON 损坏 / 读失败）时自动恢复，
 * 绝不覆盖可读的主文件；候选必须过「非空 + JSON + 结构契约」三关；
 * 恢复前把损坏主文件自动留档为 .corrupt-*，恢复后自动解除 sentinel 并原子写回。
 *
 * 候选优先级：.bak → _snapshots/<最近代>/<同路径>（倒序）。
 * 护栏：同一路径 1 小时内最多自动恢复 1 次，避免坏候选反复抖动。
 */
export class AutoRecovery {
  /** 对「恢复失败」的路径短暂限频（避免坏候选反复抖动）；成功恢复不设冷却 */
  private _lastFailedAttempt = new Map<string, number>();
  private static readonly FAILURE_COOLDOWN_MS = 5 * 60 * 1000;

  constructor(private storage: VaultStorage) {}

  /** 按档位契约校验候选内容，防止把半截或错档数据写回 */
  private isValidCandidate(path: string, parsed: unknown): boolean {
    const name = path.slice(path.lastIndexOf('/') + 1);
    // 数组结构档（目标列表、旧版便签总档）：JSON.parse 已保证语法完整，
    // 这里只要求数组形态，否则 sentinel 命中后永远无法自愈、永久阻塞写入。
    if (name === 'goals.json' || name === 'typewriter-notes.json') return Array.isArray(parsed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const obj = parsed as Record<string, unknown>;
    if (name.endsWith('-index.json')) {
      return !!obj.groups && typeof obj.groups === 'object' && !Array.isArray(obj.groups);
    }
    if (name === 'settings.json' || name === '_settings_safe.json') return true;
    if (Array.isArray(obj.notes)) return true;
    if (Array.isArray(obj.nodes)) return true;
    return false;
  }

  /** 生成候选列表（按优先级） */
  private async candidatesFor(path: string): Promise<string[]> {
    const adapter = this.storage.vaultAdapter;
    const out: string[] = [normalizePath(`${path}.bak`)];
    const base = this.storage.dataBasePath;
    const rel = path.startsWith(base + '/') ? path.slice(base.length + 1) : null;
    if (rel) {
      const root = normalizePath(`${base}/${SNAPSHOTS_FOLDER}`);
      try {
        const listed = await adapter.list(root);
        // adapter.list() 的 folders 多数实现返回完整 vault 相对路径，个别测试桩只给目录名 —— 两种都兼容；
        // 同时从直属文件首段提取代名，避免目录项缺失（例如外部同步）时漏掉快照。
        const names = new Set<string>();
        for (const dir of listed.folders || []) {
          const name = dir.slice(dir.lastIndexOf('/') + 1);
          if (name) names.add(name);
        }
        for (const file of listed.files || []) {
          if (!file.startsWith(root + '/')) continue;
          const first = file.slice(root.length + 1).split('/')[0];
          if (first) names.add(first);
        }
        // 时间戳目录名排序即时间序，倒序取最近代
        for (const dir of [...names].sort().reverse()) {
          out.push(normalizePath(`${root}/${dir}/${rel}`));
        }
      } catch { /* 无快照目录 */ }
    }
    return out;
  }

  /**
   * 尝试从候选自动恢复主文件；成功返回 true。
   * @param silent 为 true 时只恢复不弹提示（如内部重试）
   */
  /** 同一路径并发恢复复用同一个 Promise（单飞），避免重复留档 / 通知 / 写回 */
  private readonly _inflight = new Map<string, Promise<boolean>>();

  async recoverFromCandidates(path: string, silent = false): Promise<boolean> {
    const normalized = normalizePath(path);
    const existing = this._inflight.get(normalized);
    if (existing) return existing;
    const task = this._doRecover(normalized, silent).finally(() => {
      this._inflight.delete(normalized);
    });
    this._inflight.set(normalized, task);
    return task;
  }

  private async _doRecover(normalized: string, silent: boolean): Promise<boolean> {
    const lastFail = this._lastFailedAttempt.get(normalized) || 0;
    if (Date.now() - lastFail < AutoRecovery.FAILURE_COOLDOWN_MS) return false;
    const adapter = this.storage.vaultAdapter;
    try {
      // 主文件若已自行恢复可读且通过契约校验，只解除 sentinel，绝不拿旧 .bak/快照回滚较新内容
      const current = await adapter.read(normalized).catch(() => null);
      if (current && current.trim()) {
        try {
          if (this.isValidCandidate(normalized, JSON.parse(current))) {
            await this.storage.unmarkIoFailed(normalized);
            await this.storage.flushIoFailedSentinel();
            return false;
          }
        } catch { /* 内容损坏，继续走候选恢复 */ }
      }
      for (const cand of await this.candidatesFor(normalized)) {
        const raw = await adapter.read(cand).catch(() => null);
        if (!raw || !raw.trim()) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(raw); } catch { continue; }
        if (!this.isValidCandidate(normalized, parsed)) continue;

        // 主文件若还有内容（损坏现场），先自动留档，再原子写回（直接走 adapter，不经 vaultWrite 的 sentinel 守卫，避免递归）
        const cur = await adapter.read(normalized).catch(() => null);
        if (cur && cur.trim() && cur !== raw) await this.storage.archiveCorrupt(normalized, cur);
        const tmp = normalizePath(`${normalized}.tmp-rec-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
        try {
          await adapter.write(tmp, raw);
          if ((await adapter.read(tmp)) !== raw) throw new Error('恢复临时文件校验失败');
          if (typeof adapter.rename === 'function') await adapter.rename(tmp, normalized);
          else await adapter.write(normalized, raw);
          if ((await adapter.read(normalized)) !== raw) throw new Error('恢复写回校验失败');
        } catch {
          await adapter.remove(tmp).catch(() => {});
          continue;
        }
        this._lastFailedAttempt.delete(normalized);
        await this.storage.unmarkIoFailed(normalized);
        await this.storage.flushIoFailedSentinel();
        // 恢复写回绕过 vaultWrite，这里补发写盘通知让增量快照立即标脏
        this.storage.notifyExternalWrite(normalized);
        if (!silent) new Notice('已自动恢复上次保存的内容');
        return true;
      }
      this._lastFailedAttempt.set(normalized, Date.now());
      return false;
    } catch {
      this._lastFailedAttempt.set(normalized, Date.now());
      return false;
    }
  }
}
