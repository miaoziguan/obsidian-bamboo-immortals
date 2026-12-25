/**
 * 头部天气「国内优先 + 手填城市/默认北京 + 内存节流 + 节气降级」回归锁。
 *
 * 覆盖：
 *   · 手动城市为唯一依据；清空手动城市回落到默认「北京」（不做 IP 自动定位）；
 *   · uapis.cn 失败时降级 wttr.in / open-meteo（始终带城市名）；
 *   · 同 iframe 生命周期内 2h 内存节流，forceRefresh 与切城市均绕过/失效；
 *   · 全源失败返回 null → 显示本地节气/物候文案，不出现 ⚠、不编造温度；
 *   · 渲染层对外部城市名做 HTML 转义；节气态双击改城市不被单击重试抢先；
 *   · 节气态取消编辑回到节气态（不恢复过期天气）。
 */
const { loadModule } = require('./__helpers__/testUtils');

const { WeatherService } = loadModule('utils/weatherService.js', ['WeatherService']);
loadModule('utils/htmlUtils.js', ['HTMLUtils']);
const domRef = loadModule('utils/domRef.js', ['byId', 'eventInTargets']);
Object.assign(global, domRef);
const { WeatherRenderer } = loadModule(
    'handlers/weatherModal.js',
    ['WeatherRenderer'],
    { WeatherService }
);

const UAPI_OK = {
    province: '浙江省',
    city: '杭州市',
    district: '西湖区',
    adcode: '330106',
    weather: '晴',
    weather_icon: '100',
    temperature: 6.6,
    humidity: 90,
    wind_direction: '西北风',
    wind_power: '3级',
    report_time: '2026-12-25 02:10:00',
    alerts: [],
    source: 'uapis.cn',
    ipLocated: false,
};

function stubHost(impl) {
    const kv = new Map();
    global.storageManager = { _send: jest.fn(impl) };
    global.store = { state: { ui: { weatherCity: null, weatherEnabled: true, weatherExpanded: true } } };
    global.StorageAdapter = {
        get: (k) => kv.get(k) || null,
        set: (k, v) => kv.set(k, v),
        remove: (k) => kv.delete(k),
    };
    global.StorageKeys = { WEATHER_CITY: 'weatherCity' };
}

beforeEach(() => {
    jest.restoreAllMocks();
    global.fetch = jest.fn(() => Promise.reject(new Error('offline')));
    stubHost(() => Promise.resolve(UAPI_OK));
    // 每例重置内存节流（模块内闭包，借 setManualCity 的失效语义实现）
    WeatherService.setManualCity(null);
});

describe('WeatherService 城市优先级与数据源编排', () => {
    test('手动城市为唯一依据，并透传中文城市名给宿主代理', async () => {
        global.store.state.ui.weatherCity = '西湖区';
        const data = await WeatherService.getWeather();
        expect(global.storageManager._send).toHaveBeenCalledWith(
            'app:fetchWeather',
            { city: '西湖区' },
            5000
        );
        expect(data.source).toBe('uapis.cn');
        expect(data.cityName).toBe('杭州市 · 西湖区');
    });

    test('未填城市时按设计固定用默认「北京」，不使用 IP 自动定位', async () => {
        const data = await WeatherService.getWeather();
        expect(global.storageManager._send).toHaveBeenCalledWith('app:fetchWeather', { city: '北京' }, 5000);
        expect(data.source).toBe('uapis.cn');
    });

    test('清空手动城市后回落默认北京', async () => {
        WeatherService.setManualCity('上海');
        await WeatherService.getWeather();
        expect(global.storageManager._send.mock.calls[0][1]).toEqual({ city: '上海' });
        WeatherService.setManualCity(null);
        await WeatherService.getWeather();
        expect(global.storageManager._send.mock.calls[1][1]).toEqual({ city: '北京' });
    });

    test('uapis 失败时降级到 wttr.in，始终带城市名（默认北京）', async () => {
        stubHost(() => Promise.reject(new Error('uapis down')));
        global.fetch = jest.fn(() => Promise.resolve({
            ok: true,
            json: () => Promise.resolve({
                current_condition: [{
                    temp_C: '12', FeelsLikeC: '10', humidity: '55',
                    windspeedKmph: '9', weatherCode: '113',
                }],
                weather: [{ maxtempC: '15', mintempC: '7' }],
                nearest_area: [{ areaName: [{ value: '北京' }], region: [{ value: '北京' }] }],
            }),
        }));
        const data = await WeatherService.getWeather();
        expect(data.source).toBe('wttr.in');
        expect(data.temperature).toBe(12);
        expect(global.fetch.mock.calls[0][0]).toBe('https://wttr.in/' + encodeURIComponent('北京') + '?format=j1');
        expect(global.fetch.mock.calls.some((c) => c[0].includes('geocoding-api.open-meteo.com'))).toBe(false);
    });

    test('uapis 与 wttr 均失败才走 open-meteo 按城市名查询', async () => {
        stubHost(() => Promise.reject(new Error('uapis down')));
        global.store.state.ui.weatherCity = '西湖区';
        global.fetch = jest.fn((url) => {
            if (url.includes('wttr.in')) return Promise.reject(new Error('wttr down'));
            if (url.includes('geocoding-api.open-meteo.com')) {
                return Promise.resolve({
                    ok: true,
                    json: () => Promise.resolve({ results: [{ latitude: 30.27, longitude: 120.15, name: '杭州' }] }),
                });
            }
            return Promise.resolve({
                ok: true,
                json: () => Promise.resolve({
                    current: { temperature_2m: 7, weather_code: 0, apparent_temperature: 5, relative_humidity_2m: 80, wind_speed_10m: 8 },
                    daily: { temperature_2m_max: [11], temperature_2m_min: [2] },
                }),
            });
        });
        const data = await WeatherService.getWeather();
        expect(data.source).toBe('open-meteo');
        expect(data.cityName).toBe('杭州');
        expect(global.fetch.mock.calls.some((c) => c[0].includes('name=' + encodeURIComponent('西湖区')))).toBe(true);
    });

    test('内存节流 2h 内复用结果；forceRefresh 与切城市绕过/失效', async () => {
        const first = await WeatherService.getWeather();
        const second = await WeatherService.getWeather();
        expect(second).toBe(first);
        expect(global.storageManager._send).toHaveBeenCalledTimes(1);

        await WeatherService.getWeather({ forceRefresh: true });
        expect(global.storageManager._send).toHaveBeenCalledTimes(2);

        WeatherService.setManualCity('上海');
        await WeatherService.getWeather();
        expect(global.storageManager._send).toHaveBeenCalledTimes(3);
        expect(global.storageManager._send.mock.calls[2][1]).toEqual({ city: '上海' });
    });

    test('全源失败返回 null，交给节气降级（不依赖 localStorage）', async () => {
        stubHost(() => Promise.reject(new Error('offline')));
        const data = await WeatherService.getWeather({ forceRefresh: true });
        expect(data).toBeNull();
    });
});

describe('节气 / 物候降级态', () => {
    test('无数据时 formatSummary 返回节气，不含 ⚠ 与温度数字', () => {
        const s = WeatherService.formatSummary(null);
        expect(s.isSolar).toBe(true);
        expect(s.icon).toBe('🌿');
        expect(s.temperature).toBeNull();
        expect(s.text).not.toContain('⚠');
        expect(s.label).toMatch(/^(小寒|大寒|立春|雨水|惊蛰|春分|清明|谷雨|立夏|小满|芒种|夏至|小暑|大暑|立秋|处暑|白露|秋分|寒露|霜降|立冬|小雪|大雪|冬至)$/);
        expect(WeatherService.formatDetail(null).phrase.length).toBeGreaterThan(0);
    });

    test('渲染层用节气文案替代 ⚠ 获取失败，点击展开区延迟重试', async () => {
        jest.useFakeTimers();
        try {
            stubHost(() => Promise.reject(new Error('offline')));
            document.body.innerHTML = '<div id="weatherWidget"></div>';
            await WeatherRenderer.refresh(true);
            const widget = document.getElementById('weatherWidget');
            expect(widget.innerHTML).not.toContain('⚠');
            expect(widget.innerHTML).not.toContain('获取失败');
            expect(widget.innerHTML).toContain('天气暂不可用，点此重试');
            expect(WeatherRenderer._expanded).toBe(true);
            expect(widget.classList.contains('weather-open')).toBe(true);

            const retry = jest.spyOn(WeatherRenderer, 'refresh').mockResolvedValue();
            widget.querySelector('.weather-expand').click();
            expect(retry).not.toHaveBeenCalled();
            jest.advanceTimersByTime(300);
            expect(retry).toHaveBeenCalledWith(true);
        } finally {
            jest.useRealTimers();
            jest.restoreAllMocks();
        }
    });

    test('正常态对外部城市名转义，不再出现 IP 推测标记', () => {
        const widget = document.getElementById('weatherWidget');
        WeatherRenderer._renderNormal(widget, {
            ...UAPI_OK,
            cityName: '<img src=x onerror=alert(1)>',
            icon: '☀️',
            label: '晴',
            temperature: 6,
        });
        expect(widget.innerHTML).not.toContain('<img');
        expect(widget.innerHTML).toContain('&lt;img');
        expect(widget.innerHTML).not.toContain('IP 推测');
        expect(widget.innerHTML).not.toContain('缓存');
    });

    test('节气态保留双击改城市，取消后回到节气态而不是停在输入框', async () => {
        stubHost(() => Promise.reject(new Error('offline')));
        document.body.innerHTML = '<div id="weatherWidget"></div>';
        await WeatherRenderer.refresh(true);
        const widget = document.getElementById('weatherWidget');
        expect(typeof widget.ondblclick).toBe('function');
        widget.ondblclick({ stopPropagation: () => {} });
        expect(widget.querySelector('.weather-city-inline')).not.toBeNull();
        widget.querySelector('[data-role="cancel-city"]').click();
        expect(widget.querySelector('.weather-city-inline')).toBeNull();
        expect(widget.innerHTML).toContain('天气暂不可用');
    });

    test('节气态双击改城市不被单击重试抢先，输入框内双击不重建编辑器', async () => {
        jest.useFakeTimers();
        try {
            stubHost(() => Promise.reject(new Error('offline')));
            document.body.innerHTML = '<div id="weatherWidget"></div>';
            await WeatherRenderer.refresh(true);
            const widget = document.getElementById('weatherWidget');
            const retry = jest.spyOn(WeatherRenderer, 'refresh').mockResolvedValue();
            const expand = widget.querySelector('.weather-expand');
            expand.click();
            expand.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
            jest.advanceTimersByTime(300);
            expect(retry).not.toHaveBeenCalled();
            const input = widget.querySelector('.weather-city-inline');
            expect(input).not.toBeNull();
            input.value = '杭州';
            input.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
            jest.advanceTimersByTime(300);
            expect(widget.querySelector('.weather-city-inline')).toBe(input);
            expect(input.value).toBe('杭州');
        } finally {
            jest.useRealTimers();
            jest.restoreAllMocks();
        }
    });

    test('展开态下双击核心区改城市时保证展开，且编辑中点击不刷新冲掉输入', async () => {
        jest.useFakeTimers();
        try {
            stubHost(() => Promise.reject(new Error('offline')));
            document.body.innerHTML = '<div id="weatherWidget"></div>';
            await WeatherRenderer.refresh(true);
            const widget = document.getElementById('weatherWidget');
            const core = widget.querySelector('.weather-core');
            // 模拟真实双击核心区：click(detail=1) → click(detail=2) → dblclick
            core.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
            expect(widget.classList.contains('weather-open')).toBe(false);
            core.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
            core.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
            // 第一次 click 收起了展开区，进编辑器时必须重新展开，否则输入框不可见
            expect(widget.classList.contains('weather-open')).toBe(true);
            const input = widget.querySelector('.weather-city-inline');
            expect(input).not.toBeNull();
            input.value = '杭州';
            const retry = jest.spyOn(WeatherRenderer, 'refresh').mockResolvedValue();
            widget.querySelector('.weather-expand').click();
            jest.advanceTimersByTime(300);
            expect(retry).not.toHaveBeenCalled();
            expect(widget.querySelector('.weather-city-inline').value).toBe('杭州');
        } finally {
            jest.useRealTimers();
            jest.restoreAllMocks();
        }
    });

    test('成功显示过天气后失效进入节气态，取消编辑不恢复过期数据', async () => {
        document.body.innerHTML = '<div id="weatherWidget"></div>';
        await WeatherRenderer.refresh(true);
        const widget = document.getElementById('weatherWidget');
        expect(widget.innerHTML).toContain('晴');

        stubHost(() => Promise.reject(new Error('offline')));
        await WeatherRenderer.refresh(true);
        expect(widget.innerHTML).toContain('天气暂不可用');
        widget.ondblclick({ stopPropagation: () => {} });
        widget.querySelector('[data-role="cancel-city"]').click();
        expect(widget.innerHTML).toContain('天气暂不可用');
        expect(widget.innerHTML).not.toContain('晴');
    });
});

describe('出门带伞 / 官方预警', () => {
    test('雨雪雷给出带伞建议，官方预警归一化为简短标签', async () => {
        stubHost(() => Promise.resolve({
            ...UAPI_OK,
            weather: '小雨',
            weather_icon: '300',
            alerts: [{ title: '2026年12月24日北京市气象台发布寒潮蓝色预警信号', type: '寒潮', level: '蓝色', text: '长正文', guidance: ['指引'] }],
        }));
        const data = await WeatherService.getWeather();
        const d = WeatherService.formatDetail(data);
        expect(d.umbrella).toBe(true);
        expect(d.alert).toEqual({ text: '寒潮蓝色预警', title: '2026年12月24日北京市气象台发布寒潮蓝色预警信号' });

        const widget = document.getElementById('weatherWidget') || document.body.appendChild(document.createElement('div'));
        widget.id = 'weatherWidget';
        WeatherRenderer._renderNormal(widget, data);
        expect(widget.innerHTML).toContain('☂');
        expect(widget.innerHTML).toContain('⚠');
        expect(widget.innerHTML).toContain('带伞');
        expect(widget.innerHTML).toContain('寒潮蓝色预警');
    });

    test('晴且无预警时无带伞/预警角标', () => {
        const d = WeatherService.formatDetail({ ...UAPI_OK, weatherType: 'clear', weatherText: '晴', alerts: [] });
        expect(d.umbrella).toBe(false);
        expect(d.alert).toBeNull();
    });

    test('预警标签单点归一化：上游自带「预警」不重复拼接，仅给标题也能取到标签', () => {
        const alertsOf = (a) => WeatherService.formatDetail({
            ...UAPI_OK, weatherType: 'clear', weatherText: '晴', alerts: [a],
        }).alert;

        expect(alertsOf({ title: '某地寒潮蓝色预警信号', type: '寒潮预警', level: '蓝色' }).text)
            .toBe('寒潮蓝色预警');
        expect(alertsOf({ title: '某地寒潮蓝色预警信号', type: '寒潮', level: '蓝色预警信号' }).text)
            .toBe('寒潮蓝色预警');
        expect(alertsOf({ title: '2026年12月24日22时呼和浩特市气象台发布大风蓝色预警信号' }).text)
            .toBe('大风蓝色预警');
        // 标题里没有可提取的预警名时兜底为通用标签，不出现空文本
        expect(alertsOf({ title: '气象部门提示' }).text).toBe('气象预警');
    });
});

describe('交互与总预算边界', () => {
    test('正常态展开区双击只刷新一次，不因第二下点击重复请求', async () => {
        document.body.innerHTML = '<div id="weatherWidget"></div>';
        await WeatherRenderer.refresh(true);
        const widget = document.getElementById('weatherWidget');
        const retry = jest.spyOn(WeatherRenderer, 'refresh').mockResolvedValue();
        const blank = widget.querySelector('.weather-label');
        blank.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
        expect(retry).toHaveBeenCalledTimes(1);
        blank.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
        expect(retry).toHaveBeenCalledTimes(1);
        retry.mockRestore();
    });

    test('总预算 8s 硬上限：uapis 耗尽后兜底源按剩余预算收紧，预算用尽不再发起后续源', async () => {
        jest.useFakeTimers();
        try {
            stubHost((type, payload, timeoutMs) => new Promise((_, reject) => {
                setTimeout(() => reject(new Error('Bridge request timeout')), timeoutMs);
            }));
            global.fetch = jest.fn((url, init) => {
                return new Promise((_, reject) => {
                    const abort = () => reject(new Error('aborted'));
                    if (init && init.signal) {
                        if (init.signal.aborted) { abort(); return; }
                        init.signal.addEventListener('abort', abort);
                    }
                    setTimeout(abort, 4000);
                });
            });
            const pending = WeatherService.getWeather({ forceRefresh: true });
            await jest.advanceTimersByTimeAsync(5000); // uapis 自身 5s 超时失败
            await jest.advanceTimersByTimeAsync(3000); // 剩余 3s 预算被耗尽
            expect(await pending).toBeNull();
            const urls = global.fetch.mock.calls.map((c) => String(c[0]));
            expect(urls.filter((u) => u.includes('wttr.in')).length).toBe(1);
            expect(urls.some((u) => u.includes('open-meteo'))).toBe(false);
        } finally {
            jest.useRealTimers();
            jest.restoreAllMocks();
        }
    });
});
