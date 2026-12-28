import fs from 'fs';
import path from 'path';
import { describe, expect, test } from 'vitest';

/**
 * 宿主 leaf 内边距回归锁：首页 / 模块 / 画中卷三个自建视图都必须清零
 * `.workspace-leaf-content .view-content` 的 Obsidian 默认内边距。
 *
 * 根因：Obsidian 核心 CSS 为普通 leaf 设了
 * `padding: var(--size-4-3) var(--size-4-3) var(--size-4-8)`，
 * 底部 --size-4-8=32px。bamboo-scroll 曾漏掉这条清零，iframe 底部露出 32px
 * 原生底色，暗色下与 webapp 主题渐变之间形成一道横贯底部的硬边暗影带。
 */
const HOST_CSS = fs.readFileSync(path.resolve(__dirname, '../../../styles.css'), 'utf8');

describe('宿主视图 leaf 内边距', () => {
  test.each(['bamboo-immortals', 'bamboo-module', 'bamboo-scroll'])(
    '%s 的 .view-content 清零 padding 与 margin',
    (viewType) => {
      const rule = HOST_CSS.match(
        new RegExp(
          `\\.workspace-leaf-content\\[data-type="${viewType}"\\]\\s+\\.view-content\\s*\\{([^}]*)\\}`
        )
      );
      expect(rule).not.toBeNull();
      expect(rule![1]).toMatch(/padding:\s*0\s*;/);
      expect(rule![1]).toMatch(/margin:\s*0\s*;/);
    }
  );
});
