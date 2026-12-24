import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Setting, createMockApp } from '../../../test/mocks/obsidian';
import { PluginSettings } from '../PluginSettings';

/**
 * 手机 Native interface 下设置页独立 document 的回归锁。
 * 1.16.x 起设置页在独立 document、侧边栏可跑在独立 web view：
 *  - hide() 的 blur 必须取设置页自身 document 的 activeElement；
 *  - 向已打开视图广播消息必须覆盖所有 leaf 的 containerEl.doc，不能只扫主 document。
 */

function elStub(): any {
  const stub: any = {
    addClass: () => stub,
    createDiv: () => elStub(),
    createEl: () => elStub(),
    createSpan: () => elStub(),
    setCssStyles: () => stub,
    setText: () => stub,
    setDisabled: () => stub,
    setValue: () => stub,
    appendChild: (c: any) => c,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  return stub;
}

describe('PluginSettings 多 document 适配', () => {
  beforeEach(() => {
    Setting.created.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as any).activeDocument;
    delete (globalThis as any).window;
  });

  it('hide() 只 blur 设置页所属 document 的 activeElement，不碰主 document', () => {
    const mainBlur = vi.fn();
    const settingsBlur = vi.fn();
    (globalThis as any).activeDocument = { activeElement: { blur: mainBlur } };
    const { app } = createMockApp();
    const tab = new PluginSettings(app as any, { settings: {}, saveSettings: vi.fn() } as any);
    (tab as any).containerEl = { doc: { activeElement: { blur: settingsBlur } }, ownerDocument: {} };

    tab.hide();
    expect(settingsBlur).toHaveBeenCalledTimes(1);
    expect(mainBlur).not.toHaveBeenCalled();
  });

  it('切换「调色同步」时广播覆盖侧边栏独立 document 中的 iframe', async () => {
    const mainFrame = { contentWindow: { postMessage: vi.fn() } };
    const sidebarFrame = { contentWindow: { postMessage: vi.fn() } };
    const mainDoc = { querySelectorAll: () => [mainFrame] };
    const sidebarDoc = { querySelectorAll: () => [sidebarFrame] };
    (globalThis as any).activeDocument = mainDoc;
    (globalThis as any).window = {
      setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
      clearTimeout: (id: any) => clearTimeout(id),
    };

    const { app } = createMockApp();
    (app as any).workspace = {
      iterateAllLeaves: (cb: any) => {
        cb({}); // 尚未加载视图的 leaf：不能中断整次广播
        cb({ view: {} });
        cb({ view: { containerEl: { doc: mainDoc, ownerDocument: mainDoc } } });
        cb({ view: { containerEl: { doc: sidebarDoc, ownerDocument: sidebarDoc } } });
      },
    };

    let onPaletteToggle: ((v: boolean) => Promise<void> | void) | null = null;
    vi.spyOn(Setting.prototype, 'addToggle').mockImplementation(function (this: any, cb: any) {
      const setting = Setting.created[Setting.created.length - 1];
      cb({
        setValue() { return this; },
        onChange(fn: any) {
          if (setting?.name === '将调色同步到 Obsidian') onPaletteToggle = fn;
          return this;
        },
      });
      return this;
    });

    const tab = new PluginSettings(app as any, { app, settings: {}, saveSettings: vi.fn() } as any);
    (tab as any).app = app; // 真实 PluginSettingTab 基类会注入 app，mock 未设
    const def = tab.getSettingDefinitions().find((d: any) => d.name === '外观与交互') as any;
    const page = def.page();
    (page as any).containerEl = elStub();
    page.display();

    expect(onPaletteToggle).toBeTruthy();
    await onPaletteToggle!(true);
    expect(mainFrame.contentWindow.postMessage).toHaveBeenCalledTimes(1);
    expect(sidebarFrame.contentWindow.postMessage).toHaveBeenCalledTimes(1);
    expect(sidebarFrame.contentWindow.postMessage.mock.calls[0][0].type).toBe('theme:syncPaletteEnabled');
  });
});
