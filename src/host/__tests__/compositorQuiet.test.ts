// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMockApp } from '../../../test/mocks/obsidian';
import { AppAPI } from '../AppAPI';

// 【P2·popout】AppAPI 改用 Obsidian 全局 activeDocument（消息所属文档）匹配 iframe；
// 纯 jsdom 单窗口测试里该全局不存在，指回 document（与单窗口语义一致）。
(globalThis as unknown as { activeDocument: Document }).activeDocument = document;

describe('宿主合成静默：仅由 iframe 交互信令触发（样式写在 styles.css，不动态建 style）', () => {
  afterEach(() => {
    document.body.classList.remove('bamboo-canvas-interacting');
  });

  it('收到本插件 iframe 的 true/false 信令时只切换 body class，样式由 styles.css 承载', async () => {
    const mock = createMockApp();
    const api = new AppAPI(mock.app as any, {} as any, async () => {}, 'noise', '.obsidian', {
      isActive: () => false,
    } as any);
    const frame = document.createElement('iframe');
    frame.className = 'bamboo-review-frame';
    document.body.appendChild(frame);
    (api as any).iframe = frame;
    const msg = (payload: boolean) => ({
      data: { type: 'bamboo:canvas-interacting', payload },
      source: frame.contentWindow,
    });

    await (api as any).onMessage(msg(true));
    expect(document.body.classList.contains('bamboo-canvas-interacting')).toBe(true);
    // Obsidian 审核禁区：宿主侧禁止创建/挂载 <style> 元素
    expect(document.head.querySelectorAll('style')).toHaveLength(0);

    const css = fs.readFileSync(path.join(__dirname, '../../../styles.css'), 'utf8');
    const block = css.match(/body\.bamboo-canvas-interacting\.bamboo-canvas-interacting[^{]*\{([^}]*)\}/);
    expect(block).not.toBeNull();
    expect(block![1]).toMatch(/backdrop-filter:\s*none/);
    expect(block![1]).toMatch(/animation:\s*none/);
    expect(block![1]).toMatch(/transition:\s*none/);
    expect(block![1]).not.toMatch(/!important/);

    await (api as any).onMessage(msg(false));
    expect(document.body.classList.contains('bamboo-canvas-interacting')).toBe(false);
  });

  it('忽略非本插件 iframe 来源的同类信令', async () => {
    const mock = createMockApp();
    const api = new AppAPI(mock.app as any, {} as any, async () => {}, 'noise', '.obsidian', {
      isActive: () => false,
    } as any);
    const frame = document.createElement('iframe');
    frame.className = 'bamboo-review-frame';
    document.body.appendChild(frame);
    (api as any).iframe = frame;
    await (api as any).onMessage({
      data: { type: 'bamboo:canvas-interacting', payload: true },
      source: { postMessage: () => {} },
    });
    expect(document.body.classList.contains('bamboo-canvas-interacting')).toBe(false);
  });
});
