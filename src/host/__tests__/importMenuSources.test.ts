import { describe, it, expect } from 'vitest';
import { IMPORT_MENU_SOURCES } from '../../utils/importMenuSources';

/**
 * 1.16.1 起 file-menu 以多种 source 触发，导入入口只放行明确「选文件」的场景。
 * 排除 sync-history（cachedRead 读当前正文而非历史版本）与 properties（属性菜单噪音）。
 */

describe('file-menu 导入入口来源白名单', () => {
  it('放行经典与 1.16.1 明确选文件的来源', () => {
    for (const s of [
      'file-explorer-context-menu',
      'more-options',
      'quick-switcher',
      'search',
      'bases-card',
      'bases-board',
      'bookmarks',
    ]) {
      expect(IMPORT_MENU_SOURCES.has(s)).toBe(true);
    }
  });

  it('排除 sync-history、properties 与 breadcrumb', () => {
    for (const s of ['sync-history', 'properties', 'breadcrumb']) {
      expect(IMPORT_MENU_SOURCES.has(s)).toBe(false);
    }
  });
});
