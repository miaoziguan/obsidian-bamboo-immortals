import { describe, it, expect, beforeEach } from 'vitest';
import { createMockApp, __setRequestUrlHandler } from '../../../test/mocks/obsidian';
import { AppAPI } from '../AppAPI';

/**
 * 头部天气宿主代理回归锁：
 *   · 固定域名 uapis.cn，只接受清洗后的 city / adcode，不做开放代理；
 *   · 无参时由服务端按 IP 定位（ipLocated=true）；
 *   · 非 2xx / 坏 JSON 走 respondError，由前端降级到境外源或节气。
 */
describe('AppAPI 头部天气代理', () => {
  let api: AppAPI;
  let captured: { id: string; payload?: any; error?: string } | null = null;
  let lastUrl = '';

  const call = async (method: string, id: string, payload: unknown): Promise<{ id: string; payload?: any; error?: string } | null> => {
    captured = null;
    await (api as unknown as Record<string, (...a: unknown[]) => Promise<void>>)[method](id, payload);
    return captured as { id: string; payload?: any; error?: string } | null;
  };

  beforeEach(() => {
    const mock = createMockApp();
    api = new AppAPI(mock.app as any, {} as any, async () => {}, 'noise', '.obsidian', { isActive: () => false } as any);
    (api as any).iframe = {
      contentWindow: {
        postMessage: (msg: { id: string; payload?: any; error?: string }) => { captured = msg; },
      },
    };
    lastUrl = '';
    __setRequestUrlHandler(async (opts: any) => {
      lastUrl = opts.url;
      return {
        status: 200,
        json: {
          province: '浙江省', city: '杭州市', district: '西湖区', adcode: '330106',
          weather: '晴', weather_icon: '100', temperature: 6.6, humidity: 90,
          wind_direction: '西北风', wind_power: '3级', report_time: '2026-12-25 02:10:00',
          alerts: [{ title: '寒潮蓝色预警', type: '寒潮', level: '蓝色', text: '长正文', guidance: ['指引'] }],
        },
        arrayBuffer: new ArrayBuffer(0),
        headers: {},
      };
    });
  });

  it('中文城市名经 requestUrl 代理并归一化回传', async () => {
    const res = await call('handleFetchWeather', 'w1', { city: '西湖区' });
    expect(res!.error).toBeUndefined();
    expect(lastUrl).toContain('https://uapis.cn/api/v1/misc/weather?');
    expect(lastUrl).toContain('city=' + encodeURIComponent('西湖区'));
    // 只请求免注册基础字段，不依赖 Pro 参数（forecast / extended）
    expect(lastUrl).not.toContain('forecast=');
    expect(lastUrl).not.toContain('extended=');
    expect(res!.payload.city).toBe('杭州市');
    expect(res!.payload.temperature).toBe(6.6);
    expect(res!.payload.ipLocated).toBe(false);
    expect(res!.payload.source).toBe('uapis.cn');
    // 预警只回传展示所需的简短字段，不跨 iframe 传长正文/防御指引
    expect(res!.payload.alerts).toEqual([{ title: '寒潮蓝色预警', type: '寒潮', level: '蓝色' }]);
  });

  it('adcode 优先于 city，非法 adcode 被忽略', async () => {
    await call('handleFetchWeather', 'w2', { city: '西湖区', adcode: '330106' });
    expect(lastUrl).toContain('adcode=330106');
    expect(lastUrl).not.toContain('city=');

    await call('handleFetchWeather', 'w3', { adcode: 'not-a-code' });
    expect(lastUrl).not.toContain('adcode=');
  });

  it('无城市参数时由服务端 IP 定位，标记 ipLocated', async () => {
    const res = await call('handleFetchWeather', 'w4', {});
    expect(res!.payload.ipLocated).toBe(true);
    expect(lastUrl).not.toContain('city=');
    expect(lastUrl).not.toContain('adcode=');
  });

  it('非 2xx 与坏 JSON 走 respondError，不抛未捕获异常', async () => {
    __setRequestUrlHandler(async () => ({ status: 503, json: null, arrayBuffer: new ArrayBuffer(0), headers: {} }));
    const res1 = await call('handleFetchWeather', 'w5', {});
    expect(res1!.error).toContain('HTTP 503');

    __setRequestUrlHandler(async () => ({ status: 200, json: { reason: 'bad' }, arrayBuffer: new ArrayBuffer(0), headers: {} }));
    const res2 = await call('handleFetchWeather', 'w6', {});
    expect(res2!.error).toContain('数据格式无效');
  });

  it('app:fetchWeather 消息经 host 路由表分发到处理器', async () => {
    await (api as any).handleMessage('app:fetchWeather', 'w7', { city: '北京' });
    expect(captured!.id).toBe('w7');
    expect(captured!.payload.temperature).toBe(6.6);
  });
});
