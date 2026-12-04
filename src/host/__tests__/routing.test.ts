import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockApp } from '../../../test/mocks/obsidian';
import { AppAPI } from '../AppAPI';
import { PROTOCOL_VERSION } from '../protocol';

/**
 * 锁定 AppAPI.postMessage 路由：来源校验 + 消息类型白名单。
 * 防止任意网页（非本插件 iframe）伪造消息读写 Vault 数据。
 */
describe('AppAPI 消息路由与来源校验', () => {
  let api: AppAPI;
  let adapter: ReturnType<typeof createMockApp>['adapter'];
  type Resp = { id: string; payload?: unknown; error?: string };
  let captured: Resp | null;
  let iframeContentWindow: { postMessage: (msg: Resp) => void };

  beforeEach(() => {
    // node 环境缺少 Obsidian 运行时全局：app:ready 路由会触发 theme:changed 广播
    // （ThemeBridge.pushTheme），其依赖 activeDocument / getComputedStyle 兜底定位所有 webapp 视图。
    // 提供最小 mock（与 ThemeBridge.test.ts / toggleObsidianTheme.test.ts 同款），避免 ReferenceError。
    vi.stubGlobal('activeDocument', {
      defaultView: {} as Window,
      querySelectorAll: () => [] as unknown as NodeListOf<Element>,
      createElement: () => ({ setAttribute: () => {}, classList: { add: () => {} }, appendChild: () => {} }),
      body: {
        classList: { contains: () => false },
        style: { setProperty: () => {}, removeProperty: () => {} },
      },
    });
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
    const mock = createMockApp();
    adapter = mock.adapter;
    captured = null;
    iframeContentWindow = {
      postMessage: (msg: Resp) => {
        captured = msg;
      },
    };
    api = new AppAPI(mock.app as any, {} as any, async () => {}, 'noise', '.obsidian', { isActive: () => false } as any);
    (api as any).iframe = { contentWindow: iframeContentWindow };
  });

  const send = (source: unknown, data: { type?: string; id?: string; payload?: unknown }) => {
    captured = null;
    return (api as any).onMessage({ data, source });
  };

  it('来源非 iframe 的消息被静默忽略', async () => {
    await send({}, { type: 'storage:listDays', id: 'x1', payload: {} });
    expect(captured).toBeNull();
  });

  it('白名单外的消息前缀被忽略', async () => {
    await send(iframeContentWindow, { type: 'evil:exfiltrate', id: 'x2', payload: {} });
    expect(captured).toBeNull();
  });

  it('缺少 type/id 的消息被忽略', async () => {
    await send(iframeContentWindow, { id: 'x3', payload: {} } as any);
    expect(captured).toBeNull();
    await send(iframeContentWindow, { type: 'storage:listDays', payload: {} } as any);
    expect(captured).toBeNull();
  });

  it('合法来源 + 合法前缀的消息被路由并响应', async () => {
    await send(iframeContentWindow, { type: 'storage:listDays', id: 'x4', payload: {} });
    expect(captured).not.toBeNull();
    expect(captured!.id).toBe('x4');
    expect(captured!.error).toBeUndefined();
  });

  it('app:ready 回传配置（含自定义主题清单/音源，主题仅下发清单不含代码）', async () => {
    api.setCustomThemes([{ name: 't', code: 'x' }]);
    (api as any).settings = { noiseItems: [{ name: 'n' }] };
    await send(iframeContentWindow, {
      type: 'app:ready',
      id: 'x5',
      payload: { protocolVersion: PROTOCOL_VERSION },
    });
    expect(captured!.error).toBeUndefined();
    const p = captured!.payload as any;
    expect(p.customThemes).toEqual([{ name: 't' }]); // 仅清单，不含代码
    expect(p.customNoises).toEqual([{ name: 'n' }]);
  });

  it('app:ready 随激活外部主题代码下发 activeTheme', async () => {
    api.setCustomThemes([{ name: 't', code: 'x' }]);
    (api as any).settings = { noiseItems: [], sectionConfig: { themes: { themeEffect: 't' } } };
    await send(iframeContentWindow, {
      type: 'app:ready',
      id: 'xActive',
      payload: { protocolVersion: PROTOCOL_VERSION },
    });
    expect(captured!.error).toBeUndefined();
    const p = captured!.payload as any;
    expect(p.activeTheme).toEqual({ name: 't', code: 'x' });
  });

  it('app:ready 激活主题为默认/无时不下发 activeTheme', async () => {
    api.setCustomThemes([{ name: 't', code: 'x' }]);
    (api as any).settings = { noiseItems: [], sectionConfig: { themeEffect: { theme: 'bamboo' } } };
    await send(iframeContentWindow, {
      type: 'app:ready',
      id: 'xNoActive',
      payload: { protocolVersion: PROTOCOL_VERSION },
    });
    const p = captured!.payload as any;
    expect(p.activeTheme).toBeNull();
  });

  it('theme:load 按需回传主题代码', async () => {
    api.setCustomThemes([{ name: 't', code: 'x' }]);
    await send(iframeContentWindow, { type: 'theme:load', id: 'xLoad', payload: { name: 't' } });
    expect(captured!.error).toBeUndefined();
    const p = captured!.payload as any;
    expect(p.ok).toBe(true);
    expect(p.code).toBe('x');
  });

  it('theme:load 未知主题返回 THEME_NOT_FOUND', async () => {
    api.setCustomThemes([{ name: 't', code: 'x' }]);
    await send(iframeContentWindow, { type: 'theme:load', id: 'xMiss', payload: { name: 'nope' } });
    expect(captured!.error).toBe('THEME_NOT_FOUND');
  });

  it('theme:load 缓存未命中时按当前 themePath 从磁盘回读', async () => {
    await adapter.write('竹林动效主题/newtheme.js', '__bamboo_theme__fresh');
    await send(iframeContentWindow, { type: 'theme:load', id: 'xDisk', payload: { name: 'newtheme' } });
    expect(captured!.error).toBeUndefined();
    expect((captured!.payload as any).code).toBe('__bamboo_theme__fresh');
  });

  // ---- 阶段3 · 契约化：版本协商 ----

  it('app:ready 协议版本匹配时不告警', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await send(iframeContentWindow, {
        type: 'app:ready',
        id: 'x6',
        payload: { protocolVersion: PROTOCOL_VERSION },
      });
      expect(captured!.error).toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('app:ready 协议版本不匹配时告警，但不阻断握手', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await send(iframeContentWindow, {
        type: 'app:ready',
        id: 'x7',
        payload: { protocolVersion: 999 },
      });
      // 告警必须发生：否则「老 webapp + 新 main.js」只能表现为功能无响应，无从定位
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('v999');
      // 但握手本身不能失败 —— 阻断会把用户锁进空白界面
      expect(captured!.error).toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  it('app:ready 无 protocolVersion（老版 webapp）时告警', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await send(iframeContentWindow, {
        type: 'app:ready',
        id: 'x8',
        payload: {},
      });
      // 老 webapp 根本不发这个字段 —— 正是「宿主已升级、资产没跟上」的形态，必须提示
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('未上报');
      expect(captured!.error).toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });
});
