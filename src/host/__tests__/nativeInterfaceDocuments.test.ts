import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createMockApp } from '../../../test/mocks/obsidian';
import { AppAPI } from '../AppAPI';

/**
 * 手机 Native interface 多 document 回归锁。
 *
 * 1.16.x 起设置页在独立 document、侧边栏可跑在独立 web view（各自独立 window）。
 * bridge.js 以 iframe.contentWindow.parent 为目标并校验 event.source，
 * 宿主 message 监听只挂主 window 会漏掉侧边栏视图的 app:ready 与 detach 落盘回执。
 */

function winStub() {
  const listeners = new Set<(ev: any) => void>();
  return {
    listeners,
    addEventListener(type: string, fn: any) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type: string, fn: any) {
      if (type === 'message') listeners.delete(fn);
    },
    emit(data: unknown, source: unknown) {
      listeners.forEach((fn) => fn({ data, source }));
    },
  };
}

describe('AppAPI 侧边栏独立 web view 的 message 监听', () => {
  let api: AppAPI;
  let sandboxWin: ReturnType<typeof winStub>;
  let mainWin: ReturnType<typeof winStub>;
  let sidebarWin: ReturnType<typeof winStub>;
  let iframeContentWindow: { postMessage: (msg: unknown) => void };
  let posted: any[];

  beforeEach(() => {
    vi.useFakeTimers();
    sandboxWin = winStub();
    mainWin = winStub();
    sidebarWin = winStub();
    (globalThis as any).window = {
      ...sandboxWin,
      setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
      clearTimeout: (id: any) => clearTimeout(id),
    };
    (globalThis as any).activeDocument = { defaultView: mainWin };

    const mock = createMockApp();
    posted = [];
    iframeContentWindow = { postMessage: (msg: any) => { posted.push(msg); } };
    api = new AppAPI(mock.app as any, {} as any, async () => {}, 'noise', '.obsidian', {
      isActive: () => false,
    } as any);
    (api as any).themeBridge = { attachIframe: () => {}, detachIframe: () => {}, pushTheme: () => {} };
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as any).window;
    delete (globalThis as any).activeDocument;
  });

  it('bindIframe 补挂 iframe.contentWindow.parent（侧边栏独立 window），且去重', () => {
    api.startListening();
    expect(mainWin.listeners.size).toBe(1);
    expect(sandboxWin.listeners.size).toBe(1);
    expect(sidebarWin.listeners.size).toBe(0);

    const iframe = { contentWindow: { ...iframeContentWindow, parent: sidebarWin } } as any;
    api.bindIframe(iframe);
    api.bindIframe(iframe); // 重复绑定不重复挂监听
    expect(sidebarWin.listeners.size).toBe(1);
  });

  it('侧边栏 window 到达的 detach 落盘回执能放行 detach（不丢最后一次编辑）', async () => {
    api.startListening();
    const iframe = { contentWindow: { ...iframeContentWindow, parent: sidebarWin } } as any;
    api.bindIframe(iframe);

    const p = api.detach();
    expect(posted.some((m) => m.type === 'app:beforeDetach')).toBe(true);
    // 模拟 bridge.js 从侧边栏 window 发出、source 为 iframe.contentWindow 的回执
    sidebarWin.emit({ type: 'app:beforeDetachDone', id: 'done-sidebar' }, iframe.contentWindow);
    await expect(p).resolves.toBeUndefined();
  });

  it('detach 收尾后三个 window 的监听全部对称摘除', async () => {
    api.startListening();
    api.bindIframe({ contentWindow: { ...iframeContentWindow, parent: sidebarWin } } as any);
    expect(mainWin.listeners.size + sandboxWin.listeners.size + sidebarWin.listeners.size).toBe(3);

    const p = api.detach();
    await vi.advanceTimersByTimeAsync(1600); // DETACH_FLUSH_MAX_MS 兜底
    await p;
    await vi.advanceTimersByTimeAsync(500); // DETACH_FLUSH_GRACE_MS
    expect(mainWin.listeners.size).toBe(0);
    expect(sandboxWin.listeners.size).toBe(0);
    expect(sidebarWin.listeners.size).toBe(0);
  });

  it('startListening 重建监听不会被上一次 detach 的延迟摘除误删', async () => {
    api.startListening();
    api.bindIframe({ contentWindow: { ...iframeContentWindow, parent: sidebarWin } } as any);
    const p = api.detach(); // 排入延迟摘除（带上旧 handler）
    api.startListening(); // 同一轮立即重建
    const freshHandler = (api as any).messageHandler;

    await vi.advanceTimersByTimeAsync(1600);
    await p;
    await vi.advanceTimersByTimeAsync(500);
    // 旧 handler 已摘除，新 handler 挂在主窗口沙箱；随后 bindIframe 会补挂侧边栏 window
    expect(mainWin.listeners.size).toBe(1);
    expect(sandboxWin.listeners.size).toBe(1);
    expect([...mainWin.listeners][0]).toBe(freshHandler);
    expect(sidebarWin.listeners.size).toBe(0);
    api.bindIframe({ contentWindow: { ...iframeContentWindow, parent: sidebarWin } } as any);
    expect([...sidebarWin.listeners][0]).toBe(freshHandler);
  });
});
