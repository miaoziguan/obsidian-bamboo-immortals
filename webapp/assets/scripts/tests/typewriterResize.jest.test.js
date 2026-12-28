/**
 * @jest-environment jsdom
 */
/**
 * 机壳四边+四角自由塑形（拖拽改宽高 + typewriter:formSize 持久化）回归锁。
 * 与「点铭牌切窄边方壳」「点机壳空白幻化太极印」是三条互不干扰的入口。
 */
const { loadModule } = require('./__helpers__/testUtils');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

Object.assign(global, {
    HTMLUtils: { escapeHtmlAttr: (s) => String(s), num: (v) => Number(v) || 0 },
});
const { buildTypewriterDomHtml } = loadModule(
    'handlers/features/typewriterDomTemplate.js',
    ['buildTypewriterDomHtml']
);
const { TypewriterFeature: feature } = loadModule(
    'handlers/features/typewriterFeature.js',
    ['TypewriterFeature']
);
const CSS = readFileSync(join(__dirname, '../../styles/scroll-pager.css'), 'utf8');

function fire(el, type, x, y) {
    const e = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    el.dispatchEvent(e);
    return e;
}

function fixture(w = 420, h = 260) {
    const root = document.createElement('div');
    root.className = 'scroll-typewriter-feature';
    root.innerHTML = buildTypewriterDomHtml();
    const caseEl = root.querySelector('.tw-case');
    caseEl.getBoundingClientRect = () => {
        const cw = parseFloat(caseEl.style.width) || w;
        const ch = parseFloat(caseEl.style.height) || h;
        return { width: cw, height: ch, x: 0, y: 0, top: 0, left: 0, right: cw, bottom: ch };
    };
    document.body.appendChild(root);
    const puts = [];
    const gets = [];
    window.storageManager = {
        putSetting: (k, v) => { puts.push([k, v]); return Promise.resolve(); },
        getSetting: (k) => { gets.push(k); return Promise.resolve(null); },
    };
    const view = Object.assign(Object.create(feature), {
        _el: root,
        _case: caseEl,
        _closeLightPanel: () => {},
        _hideDocPanel: () => {},
        _scheduleCull: () => {},
    });
    return {
        root, caseEl, view, puts, gets,
        cleanup: () => { root.remove(); delete window.storageManager; },
    };
}

describe('机壳边缘自由塑形', () => {
    test('模板有 8 枚四边+四角把手，贴在外侧且不覆写圆角', () => {
        const html = buildTypewriterDomHtml();
        for (const dir of ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se']) {
            expect(html).toMatch(new RegExp(`class="tw-rh tw-rh-${dir}" data-dir="${dir}"`));
            expect(CSS).toContain(`.tw-rh-${dir} `);
        }
        expect(CSS).toMatch(/\.tw-case\.tw-free-form \{[^}]*aspect-ratio: auto;[^}]*max-width: none;/);
        expect(CSS).toMatch(/\.tw-case\.tw-free-form \.tw-screen,[\s\S]{0,200}?\{[^}]*flex: 1 1 auto;/);
        expect(CSS).toMatch(/\.tw-case\.tw-free-form \.tw-screen-input-wrap,[\s\S]{0,200}?\{[^}]*height: auto;/);
        expect(CSS).toMatch(/\.tw-case\.tw-free-form \.tw-screen,[\s\S]{0,200}?\{[^}]*margin-bottom: 0\.27em;/);
        expect(CSS).toMatch(/\.tw-case\.tw-free-form \.tw-controls,[\s\S]{0,200}?\{[^}]*transform: none;/);
        expect(CSS).not.toMatch(/\.tw-rh-[nsew][^}]*border-radius:\s*0\.55em/);
        // 切档旋钮必须高于右侧塑形把手：否则齿轮右半边的点击/滚轮被把手截走
        const knobZ = Number((CSS.match(/\.tw-knob \{[^}]*z-index:\s*(\d+)/) || [])[1]);
        const handlesZ = Number((CSS.match(/\.tw-resize-handles \{[^}]*z-index:\s*(\d+)/) || [])[1]);
        expect(knobZ).toBeGreaterThan(handlesZ);
    });

    test('拖右边缘改宽、拖下边缘改高，松手落盘 typewriter:formSize', () => {
        const f = fixture();
        try {
            feature._bindResizeHandles.call(f.view);
            const east = f.root.querySelector('.tw-rh-e');
            fire(east, 'pointerdown', 420, 100);
            fire(window, 'pointermove', 500, 100);
            fire(window, 'pointerup', 500, 100);
            expect(f.caseEl.style.width).toBe('500px');
            expect(f.caseEl.style.height).toBe('260px');
            expect(f.caseEl.classList.contains('tw-free-form')).toBe(true);
            expect(f.caseEl.classList.contains('tw-resizing')).toBe(false);
            expect(f.puts).toEqual([['typewriter:formSize', { w: 500, h: 260 }]]);

            const south = f.root.querySelector('.tw-rh-s');
            fire(south, 'pointerdown', 300, 260);
            fire(window, 'pointermove', 300, 330);
            fire(window, 'pointerup', 300, 330);
            expect(f.caseEl.style.height).toBe('330px');
            expect(f.puts[1]).toEqual(['typewriter:formSize', { w: 500, h: 330 }]);
        } finally {
            f.cleanup();
        }
    });

    test('四角同时改宽高，且尺寸受最小/最大边界约束', () => {
        const f = fixture();
        try {
            feature._bindResizeHandles.call(f.view);
            const se = f.root.querySelector('.tw-rh-se');
            fire(se, 'pointerdown', 420, 260);
            fire(window, 'pointermove', -9999, -9999);
            fire(window, 'pointerup', -9999, -9999);
            expect(parseFloat(f.caseEl.style.width)).toBe(280);
            expect(parseFloat(f.caseEl.style.height)).toBe(240);

            const nw = f.root.querySelector('.tw-rh-nw');
            fire(nw, 'pointerdown', 0, 0);
            fire(window, 'pointermove', 9999, 9999);
            fire(window, 'pointerup', 9999, 9999);
            expect(parseFloat(f.caseEl.style.width)).toBeGreaterThanOrEqual(280);
            expect(parseFloat(f.caseEl.style.width)).toBeLessThanOrEqual(760);
        } finally {
            f.cleanup();
        }
    });

    test('专用把手首像素即响应，拖动后的 click 不误触发太极收敛', () => {
        const f = fixture();
        try {
            feature._bindBrandForm.call(f.view);
            feature._bindResizeHandles.call(f.view);
            fire(f.root.querySelector('.tw-rh-e'), 'pointerdown', 420, 100);
            fire(window, 'pointermove', 421, 100);
            fire(window, 'pointerup', 421, 100);
            expect(f.caseEl.style.width).toBe('421px');
            expect(f.puts).toEqual([['typewriter:formSize', { w: 421, h: 260 }]]);
            fire(f.root.querySelector('.tw-brand'), 'click', 0, 0);
            expect(f.root.classList.contains('tw-collapsed')).toBe(false);

            // 真实拖拽后立刻点铭牌：仅切窄边方壳，不收敛成太极印
            fire(f.root.querySelector('.tw-rh-e'), 'pointerdown', 420, 100);
            fire(window, 'pointermove', 460, 100);
            fire(window, 'pointerup', 460, 100);
            fire(f.root.querySelector('.tw-case'), 'click', 0, 0);
            expect(f.root.classList.contains('tw-collapsed')).toBe(false);
        } finally {
            f.cleanup();
        }
    });

    test('塑形拖拽期间抑制 _observeScale 二次重排，松手补跑一次', () => {
        const f = fixture();
        const prevRO = global.ResizeObserver;
        global.ResizeObserver = class { constructor() {} observe() {} disconnect() {} };
        try {
            f.view._invalidateGeoAll = jest.fn();
            feature._observeScale.call(f.view);
            feature._bindResizeHandles.call(f.view);

            fire(f.root.querySelector('.tw-rh-e'), 'pointerdown', 420, 100);
            fire(window, 'pointermove', 500, 100);
            expect(f.caseEl.classList.contains('tw-resizing')).toBe(true);
            expect(f.caseEl.style.width).toBe('500px');
            // 拖拽中 RO 回调不触发二次 fontSize / 按钮尺寸重写
            expect(f.view._lastCaseFontPx).toBe('14.50');
            fire(window, 'pointerup', 500, 100);
            expect(f.caseEl.classList.contains('tw-resizing')).toBe(false);
            expect(f.view._lastCaseFontPx).toBe('14.50'); // 500px 已超过 DESIGN=420，仍为 1x
        } finally {
            global.ResizeObserver = prevRO;
            f.cleanup();
        }
    });

    test('自由塑形不广播 --tw-scale 到画布，不触发卡片几何失效', () => {
        const f = fixture();
        const prevRO = global.ResizeObserver;
        let cb = null;
        global.ResizeObserver = class { constructor(fn) { cb = fn; } observe() {} disconnect() {} };
        try {
            const toolBtn = document.createElement('button');
            toolBtn.style.width = '20px';
            f.root.appendChild(toolBtn);
            f.view._invalidateGeoAll = jest.fn();
            f.view._applyKnobSize = jest.fn();
            f.root.style.setProperty('--tw-scale', '1.000');
            feature._observeScale.call(f.view);
            expect(cb).toBeTruthy();
            f.view._invalidateGeoAll.mockClear();

            feature._applyFreeFormSize.call(f.view, 300, 420);
            cb();  // 模拟拖拽中 RO 回调
            expect(f.root.style.getPropertyValue('--tw-scale')).toBe('1.000');
            expect(f.caseEl.style.getPropertyValue('--tw-scale')).toBe('0.750');
            expect(toolBtn.style.width).toBe('20px');
            expect(f.view._invalidateGeoAll).not.toHaveBeenCalled();
            expect(f.view._applyKnobSize).not.toHaveBeenCalled();

            // 退出自由形态并回到常态宽度后恢复画布联动
            f.caseEl.classList.remove('tw-free-form');
            f.caseEl.getBoundingClientRect = () => ({ width: 420, height: 260 });
            cb();
            expect(f.root.style.getPropertyValue('--tw-scale')).toBe('1.000');
            expect(f.view._invalidateGeoAll).toHaveBeenCalled();
        } finally {
            global.ResizeObserver = prevRO;
            f.cleanup();
        }
    });

    test('重启恢复 formSize；点铭牌清除自由尺寸与落盘记录', async () => {
        const f = fixture();
        try {
            window.storageManager.getSetting = () => Promise.resolve({ w: 520, h: 410 });
            await feature._loadFreeFormSize.call(f.view);
            expect(f.caseEl.style.width).toBe('520px');
            expect(f.caseEl.style.height).toBe('410px');
            expect(f.caseEl.classList.contains('tw-free-form')).toBe(true);

            feature._setTypewriterSquare.call(f.view, true);
            expect(f.caseEl.classList.contains('tw-free-form')).toBe(false);
            expect(f.caseEl.style.width).toBe('');
            expect(f.caseEl.style.height).toBe('');
            expect(f.root.classList.contains('tw-form-square')).toBe(true);
            expect(f.puts[f.puts.length - 1]).toEqual(['typewriter:formSize', null]);
        } finally {
            f.cleanup();
        }
    });
});
