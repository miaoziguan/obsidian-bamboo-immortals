// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { createMockApp } from '../../../test/mocks/obsidian';
import { AppAPI } from '../AppAPI';

// Obsidian 的 HTMLElement.createEl 扩展在 jsdom 中需最小兜底
(HTMLElement.prototype as any).createEl = function (tag: string, opts?: { attr?: { id?: string } }) {
  const el = document.createElement(tag);
  if (opts?.attr?.id) el.id = opts.attr.id;
  return el;
};

describe('宿主合成静默：仅由 iframe 交互信令触发（交互期临时冻结，松手恢复）', () => {
  afterEach(() => {
    document.body.classList.remove('bamboo-canvas-interacting');
    document.getElementById('bamboo-interacting-style')?.remove();
    document.body.replaceChildren();
  });

  it('收到本插件 iframe 的 true/false 信令时切换宿主 class 与高特异性样式', async () => {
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
    const style = document.getElementById('bamboo-interacting-style');
    expect(style).not.toBeNull();
    expect(style!.textContent).toMatch(/backdrop-filter:\s*none/);
    expect(style!.textContent).toMatch(/animation:\s*none/);
    expect(style!.textContent).toMatch(/transition:\s*none/);
    expect(style!.textContent).not.toMatch(/!important/);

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
