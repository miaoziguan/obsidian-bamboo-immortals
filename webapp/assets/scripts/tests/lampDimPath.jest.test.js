/**
 * 灯光「独照一隅」遮罩 SVG 坐标契约。
 *
 * 背景：_syncLampDim 用 pctX/pctY 把像素换算成百分比，原先它们返回 toFixed(2) 字符串，
 * 而 centerPct + pctX(...) 用的是 + —— number + string 变成字符串拼接，
 * 生成 "50.00-1.83" 这类非法 path，浏览器控制台报
 * `<path> attribute d: Expected number`。这里锁住坐标必须是合法数字。
 */
const { loadModule } = require('./__helpers__/testUtils');

const { TypewriterFeature } = loadModule(
    'handlers/features/typewriterFeature.js',
    ['TypewriterFeature'],
);

function makeFeature({ rootW = 1200, rootH = 800, coneLeft = 570, coneW = 480, coneTop = 90, coneH = 600, lampWidth = 60 } = {}) {
    const path = { setAttribute: jest.fn() };
    const dim = {
        querySelector: () => path,
        getBoundingClientRect: () => ({ width: 0, height: 0, left: 0, top: 0 }),
    };
    const cone = {
        getBoundingClientRect: () => ({ width: coneW, height: coneH, left: coneLeft, top: coneTop }),
    };
    const el = {
        clientWidth: rootW,
        clientHeight: rootH,
        getBoundingClientRect: () => ({ width: rootW, height: rootH, left: 0, top: 0 }),
    };
    const feature = Object.create(TypewriterFeature);
    feature._el = el;
    feature._lightLampDim = dim;
    feature._lightLampCone = cone;
    feature._light = { lamp: { width: lampWidth, beam: 40, reach: 70, softness: 1 } };
    jest.spyOn(global, 'getComputedStyle').mockImplementation(() => ({ getPropertyValue: () => '' }));
    return { feature, path };
}

function coords(d) {
    return d.match(/-?\d+(?:\.\d+)?/g) || [];
}

function drawnPath(feature, path) {
    feature._syncLampDim();
    expect(path.setAttribute).toHaveBeenCalledTimes(1);
    expect(path.setAttribute.mock.calls[0][0]).toBe('d');
    return path.setAttribute.mock.calls[0][1];
}

describe('_syncLampDim SVG path 坐标', () => {
    afterEach(() => jest.restoreAllMocks());

    test('常规布局：四个角坐标均为合法的两位小数', () => {
        const { feature, path } = makeFeature();
        const d = drawnPath(feature, path);
        expect(d).toMatch(/^M0 0H100V100H0Z M-?\d+\.\d{2} -?\d+\.\d{2}L-?\d+\.\d{2} -?\d+\.\d{2}L-?\d+\.\d{2} -?\d+\.\d{2}L-?\d+\.\d{2} -?\d+\.\d{2}Z$/);
        expect(coords(d).every((n) => Number.isFinite(Number(n)))).toBe(true);
    });

    test('灯口宽度小于 44（topHalf 为负）时右边界是数值加法而非字符串拼接', () => {
        const { feature, path } = makeFeature({ lampWidth: 0, coneLeft: 600.3 });
        const d = drawnPath(feature, path);
        // 回归：旧实现里 centerPct + "-1.83" 会拼成 "70.03-1.83"
        expect(d).not.toMatch(/\d-\d/);
        expect(coords(d).every((n) => Number.isFinite(Number(n)))).toBe(true);
    });

    test('光锥位置异常远时中心值被 clamp，不产生天文数字', () => {
        const { feature, path } = makeFeature({ coneLeft: 53901412.85 });
        const d = drawnPath(feature, path);
        for (const n of coords(d)) {
            expect(Math.abs(Number(n))).toBeLessThanOrEqual(1000);
        }
    });
});
