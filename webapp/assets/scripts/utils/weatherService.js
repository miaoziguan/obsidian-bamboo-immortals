/**
 * WeatherService — 头部天气（国内优先 + 境外兜底 + 节气降级）
 *
 *   1. 首选宿主代拉 uapis.cn（免注册、国内直连、中文城市/区县）：
 *      iframe 为 data:/blob: opaque origin，该源不对 null/app:// 返回 CORS 头，
 *      故经 storageManager._send('app:fetchWeather') 由宿主 requestUrl 代劳。
 *   2. 兜底 wttr.in → Open-Meteo。
 *   3. 全部失败返回 null，由 WeatherRenderer 显示本地节气/物候文案。
 *
 * 城市来源优先级：手动城市（store / StorageAdapter） > 默认「北京」。
 * 刻意不做 IP 自动定位：全局代理出口会让城市漂到境外，用户手填才是唯一真理；
 * 未手填时按设计固定展示北京，用户可在设置或双击城市名处覆盖。
 * 节流只在内存（同一 iframe 生命周期 2h），刻意不落盘：data: URL 下无 localStorage，
 * 且断网时的氛围降级由节气承担，不需要陈旧温度冒充实时。
 * 任何一步失败都不会阻塞页面，最差返回 null。
 */

// ---------- wttr.in weatherCode (World Weather Online) → 图标 ----------
// 参考：https://github.com/chubin/wttr.in/blob/master/lib/constants.py
export function wttrCodeToType(code) {
    const c = String(code);
    if (c === '113') return 'clear';
    if (c === '116') return 'partlyCloudy';
    if (c === '119' || c === '122') return 'cloudy';
    if (c === '143' || c === '248' || c === '260') return 'fog';
    // 雨 / 毛毛雨
    if (['176','182','185','263','266','281','284','293','296','299','302','305','308','311','314','317','320','353','356','359','362','365'].indexOf(c) >= 0) return 'rain';
    // 雪
    if (['179','227','230','323','326','329','332','335','338','350','368','371','374','377','392','395'].indexOf(c) >= 0) return 'snow';
    // 雷暴
    if (['200','386','389'].indexOf(c) >= 0) return 'thunderstorm';
    return 'unknown';
}

/** uapis.cn 的天气图标码（与和风编码体系同源）→ 内部图标类型 */
function uapisIconToType(icon, weatherText) {
    const code = parseInt(String(icon || ''), 10);
    if (Number.isFinite(code)) {
        if (code === 100 || code === 150 || code === 151) return 'clear';
        if (code >= 101 && code <= 103) return 'partlyCloudy';
        if (code === 104) return 'cloudy';
        if (code >= 200 && code <= 204) return 'fog';
        if (code >= 300 && code <= 399) return 'rain';
        if (code >= 400 && code <= 499) return 'snow';
        if (code >= 500 && code <= 599) return 'fog';
    }
    const t = String(weatherText || '');
    if (t.indexOf('雷') >= 0) return 'thunderstorm';
    if (t.indexOf('雪') >= 0) return 'snow';
    if (t.indexOf('雨') >= 0) return 'rain';
    if (t.indexOf('雾') >= 0 || t.indexOf('霾') >= 0 || t.indexOf('沙尘') >= 0) return 'fog';
    if (t.indexOf('阴') >= 0) return 'cloudy';
    if (t.indexOf('多云') >= 0) return 'partlyCloudy';
    if (t.indexOf('晴') >= 0) return 'clear';
    return 'unknown';
}

export const WEATHER_ICONS = {
    clear: '☀️',
    partlyCloudy: '⛅',
    cloudy: '☁️',
    fog: '🌫️',
    rain: '🌧️',
    snow: '❄️',
    thunderstorm: '⛈️',
    unknown: '🌤️'
};

export const WEATHER_LABELS = {
    clear: '晴',
    partlyCloudy: '多云',
    cloudy: '阴',
    fog: '雾',
    rain: '雨',
    snow: '雪',
    thunderstorm: '雷暴',
    unknown: ''
};

// ---------- 二十四节气 · 七十二候（纯本地，断网时兜底） ----------
// 日期为常见公历交节日（±1 天，仅作氛围文案，不冒充气象观测）
const SOLAR_TERMS = [
    [1, 5, '小寒', '雁北乡，鹊始巢'],
    [1, 20, '大寒', '鸡始乳，征鸟厉疾'],
    [2, 4, '立春', '东风解冻，蛰虫始振'],
    [2, 19, '雨水', '獭祭鱼，鸿雁来'],
    [3, 5, '惊蛰', '桃始华，仓庚鸣'],
    [3, 20, '春分', '玄鸟至，雷乃发声'],
    [4, 4, '清明', '桐始华，田鼠化鴽'],
    [4, 20, '谷雨', '萍始生，鸣鸠拂其羽'],
    [5, 5, '立夏', '蝼蝈鸣，蚯蚓出'],
    [5, 21, '小满', '苦菜秀，靡草死'],
    [6, 5, '芒种', '螳螂生，鵙始鸣'],
    [6, 21, '夏至', '鹿角解，蜩始鸣'],
    [7, 6, '小暑', '温风至，蟋蟀居宇'],
    [7, 22, '大暑', '腐草为萤，土润溽暑'],
    [8, 7, '立秋', '凉风至，白露降'],
    [8, 23, '处暑', '鹰乃祭鸟，天地始肃'],
    [9, 7, '白露', '鸿雁来，玄鸟归'],
    [9, 23, '秋分', '雷始收声，蛰虫坯户'],
    [10, 8, '寒露', '鸿雁来宾，菊有黄华'],
    [10, 23, '霜降', '草木黄落，蛰虫咸俯'],
    [11, 7, '立冬', '水始冰，地始冻'],
    [11, 22, '小雪', '虹藏不见，闭塞成冬'],
    [12, 6, '大雪', '鹖鴠不鸣，虎始交'],
    [12, 21, '冬至', '蚯蚓结，麋角解'],
];

/** 按设备本地日期取当前节气与物候短语；跨年（1/1~1/4）落到上一年冬至 */
function getSolarPhrase(date) {
    const d = (date instanceof Date) ? date : new Date();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    let picked = SOLAR_TERMS[SOLAR_TERMS.length - 1];
    for (let i = 0; i < SOLAR_TERMS.length; i++) {
        const term = SOLAR_TERMS[i];
        if (m > term[0] || (m === term[0] && day >= term[1])) picked = term;
        else break;
    }
    return { icon: '🌿', term: picked[2], phrase: picked[3] };
}

// ---------- 内存节流（同一 iframe 生命周期内 2h，不落盘）----------
const MEMO_TTL = 2 * 60 * 60 * 1000;
/** 未手填城市时的固定默认城市（设计约定，不做 IP 自动定位） */
const DEFAULT_CITY = '北京';
let _memo = null;
let _memoAt = 0;

function remember(result) {
    _memo = result;
    _memoAt = Date.now();
    return result;
}

function forget() {
    _memo = null;
    _memoAt = 0;
}

// ---------- 手动城市（优先读 store 持久化值，fallback 到 localStorage）----------
export function getManualCity() {
    try {
        // 优先从 store 读（经 storageManager 持久化，Obsidian 重启不丢失）
        if (typeof store !== 'undefined' && store.state && store.state.ui && store.state.ui.weatherCity) {
            return store.state.ui.weatherCity;
        }
        return StorageAdapter.get(StorageKeys.WEATHER_CITY) || null;
    } catch { return null; }
}
export function setManualCity(name) {
    try {
        if (name) StorageAdapter.set(StorageKeys.WEATHER_CITY, name);
        else StorageAdapter.remove(StorageKeys.WEATHER_CITY);
    } catch {}
    forget();
}

// ---------- 带超时的 fetch（境外兜底源）；deadline 为总预算绝对时刻，剩余不足时收紧 ----------
async function fetchWithTimeout(url, timeoutMs, deadline) {
    let budget = timeoutMs;
    if (typeof deadline === 'number') {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('天气总预算已用尽');
        budget = Math.min(timeoutMs, remaining);
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), budget);
    try {
        const res = await fetch(url, { signal: ctrl.signal });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return await res.json();
    } finally {
        clearTimeout(timer);
    }
}

// ---------- 后端 1（首选）：宿主代理 uapis.cn ----------
async function fetchFromUapis(opts) {
    if (typeof storageManager === 'undefined' || typeof storageManager._send !== 'function') return null;
    const payload = {};
    if (opts.adcode) payload.adcode = opts.adcode;
    else if (opts.city) payload.city = opts.city;
    // 始终显式传城市（手填或默认北京），不走服务端 IP 定位；超时 5s（宿主侧 4s）
    const raw = await storageManager._send('app:fetchWeather', payload, 5000);
    if (!raw || typeof raw.temperature !== 'number' || !Number.isFinite(raw.temperature)) return null;
    const type = uapisIconToType(raw.weather_icon, raw.weather);
    const cityParts = [raw.city, raw.district].filter(Boolean);
    return {
        cityName: cityParts.join(' · ') || raw.province || opts.city || '当前位置',
        province: raw.province || '',
        district: raw.district || '',
        temperature: Math.round(raw.temperature),
        apparentTemperature: null,
        weatherCode: raw.weather_icon || '',
        weatherType: type,
        humidity: typeof raw.humidity === 'number' ? raw.humidity : null,
        windSpeedKmph: null,
        windText: [raw.wind_direction, raw.wind_power].filter(Boolean).join(' '),
        weatherText: raw.weather || '',
        tempMax: null,
        tempMin: null,
        reportTime: raw.report_time || '',
        alerts: Array.isArray(raw.alerts) ? raw.alerts : [],
        fetchedAt: Date.now(),
        icon: WEATHER_ICONS[type] || WEATHER_ICONS.unknown,
        label: raw.weather || WEATHER_LABELS[type] || '',
        source: 'uapis.cn'
    };
}

// ---------- 后端 2：wttr.in（ACAO: *，中文城市名直查）----------
async function fetchFromWttr(cityName, deadline) {
    const encoded = encodeURIComponent(cityName || DEFAULT_CITY);
    const url = 'https://wttr.in/' + encoded + '?format=j1';
    try {
        const json = await fetchWithTimeout(url, 4000, deadline);
        const cur = json.current_condition && json.current_condition[0];
        if (!cur) return null;
        const today = json.weather && json.weather[0];
        const type = wttrCodeToType(cur.weatherCode);
        const nearest = json.nearest_area && json.nearest_area[0];
        const area = nearest && nearest.areaName && nearest.areaName[0];
        const region = nearest && nearest.region && nearest.region[0];
        return {
            cityName: cityName || (area && area.value) || (region && region.value) || '当前位置',
            temperature: parseInt(cur.temp_C, 10),
            apparentTemperature: parseInt(cur.FeelsLikeC, 10),
            weatherCode: cur.weatherCode,
            weatherType: type,
            humidity: parseInt(cur.humidity, 10),
            windSpeedKmph: parseInt(cur.windspeedKmph, 10),
            windText: '',
            weatherText: '',
            tempMax: today ? parseInt(today.maxtempC, 10) : null,
            tempMin: today ? parseInt(today.mintempC, 10) : null,
            reportTime: '',
            alerts: [],
            fetchedAt: Date.now(),
            icon: WEATHER_ICONS[type] || WEATHER_ICONS.unknown,
            label: WEATHER_LABELS[type] || '',
            source: 'wttr.in'
        };
    } catch (err) {
        return null;
    }
}

// ---------- 后端 3：open-meteo（ACAO: *，需经纬度）----------
async function fetchFromOpenMeteo(cityName, deadline) {
    try {
        const geoUrl = 'https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(cityName || DEFAULT_CITY) + '&count=1&language=zh';
        const geo = await fetchWithTimeout(geoUrl, 3000, deadline);
        if (!geo || !geo.results || !geo.results.length) return null;
        const loc = geo.results[0];
        const lat = loc.latitude, lon = loc.longitude;

        const fUrl = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon +
            '&current=temperature_2m,weather_code,apparent_temperature,relative_humidity_2m,wind_speed_10m' +
            '&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1';
        const f = await fetchWithTimeout(fUrl, 3000, deadline);
        const cur = f.current || {};
        const daily = f.daily || {};
        const c = parseInt(String(cur.weather_code), 10);
        let type = 'unknown';
        if (c === 0) type = 'clear';
        else if (c >= 1 && c <= 2) type = 'partlyCloudy';
        else if (c === 3) type = 'cloudy';
        else if (c === 45 || c === 48) type = 'fog';
        else if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) type = 'rain';
        else if (c >= 71 && c <= 77) type = 'snow';
        else if (c >= 95 && c <= 99) type = 'thunderstorm';
        return {
            cityName: loc.name || cityName || '',
            temperature: Math.round(cur.temperature_2m),
            apparentTemperature: Math.round(cur.apparent_temperature),
            weatherCode: cur.weather_code,
            weatherType: type,
            humidity: cur.relative_humidity_2m,
            windSpeedKmph: Math.round(cur.wind_speed_10m),
            windText: '',
            weatherText: '',
            tempMax: daily.temperature_2m_max ? Math.round(daily.temperature_2m_max[0]) : null,
            tempMin: daily.temperature_2m_min ? Math.round(daily.temperature_2m_min[0]) : null,
            reportTime: '',
            alerts: [],
            fetchedAt: Date.now(),
            icon: WEATHER_ICONS[type] || WEATHER_ICONS.unknown,
            label: WEATHER_LABELS[type] || '',
            source: 'open-meteo'
        };
    } catch (err) {
        return null;
    }
}

/** 雨/雪/雷天气给出「出门带伞」建议（uapis 基础响应无降水概率，按天气现象判断） */
function needsUmbrella(data) {
    const t = String(data.weatherText || data.label || '');
    if (/雨|雪|雷/.test(t)) return true;
    return ['rain', 'snow', 'thunderstorm'].indexOf(data.weatherType) >= 0;
}

/** 取首条官方气象预警的简短标签 + 完整标题（供悬停查看）。
 *  标签在此单点归一化，一律以单个「预警」结尾，渲染层直接使用、不再拼接后缀。 */
function firstAlert(alerts) {
    if (!Array.isArray(alerts)) return null;
    const a = alerts.find((x) => x && (x.title || x.type || x.level));
    if (!a) return null;
    // 上游可能把「预警/预警信号」写进 type，或只给 title，统一剥离后再拼一次
    const stripSuffix = (s) => String(s || '').replace(/(预警信号|预警)$/, '').trim();
    const head = [stripSuffix(a.type), stripSuffix(a.level)].filter(Boolean).join('');
    let text = head + '预警';
    if (!head) {
        const tail = String(a.title || '').split(/发布|解除|更新|继续/).pop() || '';
        const m = tail.match(/^(.{0,12}?)预警/);
        text = m && m[1].trim() ? m[1].trim() + '预警' : '气象预警';
    }
    return { text, title: a.title || text };
}

// ---------- 顶层：内存节流 → uapis → wttr → open-meteo → null（节气）----------
export const WeatherService = {
    async getWeather(opts) {
        const options = opts || {};
        if (!options.forceRefresh && _memo && Date.now() - _memoAt <= MEMO_TTL) {
            return _memo;
        }

        // 手填城市为唯一真理；未手填按设计固定用默认城市（北京），不做 IP 自动定位
        const city = options.manualCity || getManualCity() || DEFAULT_CITY;
        // 总预算 8s 为硬上限：剩余时间透传给兜底源做超时收紧，预算用尽即停止后续源
        const deadline = Date.now() + 8000;

        let result = null;
        try { result = await fetchFromUapis({ city, adcode: options.adcode }); } catch {}
        if (result) return remember(result);

        if (Date.now() < deadline) {
            result = await fetchFromWttr(city, deadline);
            if (result) return remember(result);
        }
        if (Date.now() < deadline) {
            result = await fetchFromOpenMeteo(city, deadline);
            if (result) return remember(result);
        }

        forget();
        return null;
    },

    formatSummary(data) {
        if (!data) {
            const solar = getSolarPhrase();
            return {
                icon: solar.icon,
                label: solar.term,
                temperature: null,
                text: solar.icon + ' ' + solar.term,
                isSolar: true
            };
        }
        return {
            icon: data.icon || WEATHER_ICONS.unknown,
            label: data.label || '',
            temperature: data.temperature,
            text: (data.icon || WEATHER_ICONS.unknown) + ' ' + data.temperature + '°',
            isSolar: false
        };
    },

    formatDetail(data) {
        if (!data) {
            const solar = getSolarPhrase();
            return {
                icon: solar.icon,
                label: solar.term,
                phrase: solar.phrase,
                umbrella: false,
                alert: null,
                isSolar: true
            };
        }
        return {
            icon: data.icon || WEATHER_ICONS.unknown,
            label: data.label || data.weatherText || '',
            temperature: data.temperature,
            apparentTemperature: data.apparentTemperature,
            tempMax: data.tempMax,
            tempMin: data.tempMin,
            humidity: data.humidity,
            windSpeed: data.windSpeedKmph || data.windSpeed,
            windText: data.windText || '',
            reportTime: data.reportTime || '',
            alerts: data.alerts || [],
            umbrella: needsUmbrella(data),
            alert: firstAlert(data.alerts),
            cityName: data.cityName || '',
            isSolar: false
        };
    },

    setManualCity(name) {
        setManualCity(name);
    },

    getManualCity() {
        return getManualCity();
    }
};

window.WeatherService = WeatherService;
