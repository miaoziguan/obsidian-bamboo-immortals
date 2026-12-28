import type { VaultStorage } from './VaultStorage';

/**
 * Obsidian 1.16.2 起 Plugin.loadData() 对「超时/锁文件/无权限/非法 JSON」仅打印控制台日志
 * 并返回 undefined（而不是文档承诺的 null）。若照官方示例 Object.assign({}, DEFAULT, await loadData())，
 * 会把默认值当作设置、下一次 saveData() 静默覆盖完好的 data.json。
 *
 * 本模块沉淀「区分 null（首次运行）与 undefined（读取失败）」及「安全副本自动恢复」纯逻辑，
 * 供 main.ts 与单测共用。
 */
export function resolveLoadedSettings<T extends object>(
  saved: unknown,
  defaults: T
): { settings: T; loadFailed: boolean } {
  if (saved === undefined) {
    return { settings: Object.assign({}, defaults), loadFailed: true };
  }
  return { settings: Object.assign({}, defaults, (saved || {}) as Partial<T>), loadFailed: false };
}

/** 把当前设置原子写到 bamboo-review/_settings_safe.json（不直接碰 .obsidian/plugins/.../data.json） */
export async function writeSettingsSafeCopy(
  storage: VaultStorage, path: string, settings: object
): Promise<void> {
  try {
    await storage.atomicWriteText(path, JSON.stringify(settings, null, 2));
  } catch { /* 副本失败不阻断主流程，主档仍由 saveData 落盘 */ }
}

/** data.json 读取失败时，仅从安全副本提取 dataPath，把自动恢复器/快照器对准自定义数据目录 */
export function resolveDataPathFromSafeCopy(saved: unknown): string | null {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null;
  const p = (saved as Record<string, unknown>).dataPath;
  return typeof p === 'string' && p.trim() ? p.trim() : null;
}

/** 从安全副本读取设置对象；任何异常返回 null（交给上层决定是否暂停写入） */
export async function readSettingsSafeCopy(
  storage: VaultStorage, path: string
): Promise<Record<string, unknown> | null> {
  try {
    const raw = await storage.vaultAdapter.read(path).catch(() => null);
    if (!raw || !raw.trim()) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}
