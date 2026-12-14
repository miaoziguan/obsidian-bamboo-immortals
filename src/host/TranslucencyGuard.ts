/**
 * TranslucencyGuard — 插件启用期间关闭 Obsidian 自带的半透明窗口效果。
 *
 * 动机（实测根因）：macOS 的「设置 → 外观 → 半透明效果」(appearance.json 的
 * `translucency`) 会让 Obsidian 窗口有一层原生 vibrancy 模糊。我们的 webapp 跑在
 * 透明 iframe 里、自带主题渐变背景；半透明开启时，原生模糊层 + iframe 背景 +
 * 明暗切换过渡三者叠加，导致顶部/侧栏色块、切换明暗闪烁/滞后、偶发色块——
 * 这些在关掉半透明后全部消失（用户实测确认）。
 *
 * 因此不再用 CSS 去对抗半透明，而是从源头处理：插件启用时关闭半透明；
 * 禁用/卸载时恢复用户原值（避免"关了插件却 permanent 关掉半透明"）。
 *
 * getConfig/setConfig 不在 obsidian.d.ts 公开类型里，但运行时可用，
 * 项目里已有同样的受限接口探测写法（AppAPI._switchObsidianTheme）。
 */
import type { App } from 'obsidian';

type ConfigVault = {
  getConfig?: (key: string) => unknown;
  setConfig?: (key: string, value: unknown) => void;
};

const KEY = 'translucency';

export class TranslucencyGuard {
  private saved: { had: boolean; value: unknown } | null = null;

  constructor(private readonly app: App) {}

  /** 插件加载：若半透明开启则记录原值并关闭；关闭时触发主题管线重算 */
  enable(): void {
    const vault = this.app.vault as ConfigVault;
    if (typeof vault.getConfig !== 'function' || typeof vault.setConfig !== 'function') return;
    let current: unknown;
    try {
      current = vault.getConfig(KEY);
    } catch {
      return; // 读不到就不干预
    }
    // 只需处理「开启」(true / 1 / 'true')；本来就是关的不动、也不记录
    const on = current === true || current === 1 || current === 'true';
    if (!on) return;
    this.saved = { had: true, value: current };
    try {
      vault.setConfig(KEY, false);
    } catch (e) {
      this.saved = null; // 写入失败：不当成"已由我们关闭"
      console.warn('[Bamboo] 关闭 Obsidian 半透明失败:', e instanceof Error ? e.message : e);
    }
  }

  /** 插件卸载：恢复启用前的半透明值（仅当我们确实关过） */
  disable(): void {
    if (!this.saved) return;
    const vault = this.app.vault as ConfigVault;
    try {
      vault.setConfig?.(KEY, this.saved.value);
    } catch (e) {
      console.warn('[Bamboo] 恢复 Obsidian 半透明失败:', e instanceof Error ? e.message : e);
    }
    this.saved = null;
  }
}
