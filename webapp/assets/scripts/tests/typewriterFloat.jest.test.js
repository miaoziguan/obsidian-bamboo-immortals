/**
 * @jest-environment jsdom
 */
/**
 * 机身浮动模式（工具栏显式开启、默认关，视口层 translate）回归锁。
 * 与「点机身幻化太极圆」「四边四角自由塑形」三条入口互不干扰。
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
const { CanvasZoomUI } = loadModule('services/CanvasZoomUI.js', ['CanvasZoomUI'], {
    CanvasViewport: { scaleOf: () => 1 },
});
const CSS = readFileSync(join(__dirname, '../../styles/scroll-pager.css'), 'utf8');

function fire(el, type, x, y) {
    const e = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    el.dispatchEvent(e);
    return e;
}

function fixture() {
    const root = document.createElement('div');
    root.className = 'scroll-typewriter-feature';
    root.innerHTML = buildTypewriterDomHtml();
    const caseEl = root.querySelector('.tw-case');
    const beeper = root.querySelector('.tw-beeper');
    beeper.getBoundingClientRect = () => {
        const cur = (view._floatPos || { x: 0, y: 0 });
        return { left: 200 + cur.x, top: 200 + cur.y, width: 420, height: 260, right: 620 + cur.x, bottom: 460 + cur.y };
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
        _lastResizeAt: 0,
        _lastFloatDragAt: 0,
        _closeLightPanel: () => {},
        _hideDocPanel: () => {},
        _scheduleCull: () => {},
    });
    return {
        root, caseEl, beeper, view, puts, gets,
        cleanup: () => { root.remove(); delete window.storageManager; },
    };
}

describe('机身浮动模式', () => {
    test('工具栏入口仅在提供 onFloat 时生成，sync 高亮与 click 分派生效', () => {
        const host = document.createElement('div');
        const a = {
            getView: () => ({ x: 0, y: 0, scale: 1 }),
            zoomAtCenter: jest.fn(), reset: jest.fn(), fit: jest.fn(),
        };
        expect(CanvasZoomUI.mount(host, a).el.querySelector('.tw-zoom-float')).toBeNull();

        a.onFloat = jest.fn();
        let on = false;
        a.isFloatActive = () => on;
        const host2 = document.createElement('div');
        const ui = CanvasZoomUI.mount(host2, a);
        const btn = ui.el.querySelector('.tw-zoom-float');
        expect(btn).not.toBeNull();
        expect(btn.getAttribute('aria-label')).toContain('关闭');
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(a.onFloat).toHaveBeenCalledTimes(1);

        on = true;
        ui.sync();
        expect(btn.classList.contains('active')).toBe(true);
        expect(btn.getAttribute('aria-label')).toContain('开启');
    });

    test('默认关；开启后拖动移位并落盘，关闭归位并清落盘', () => {
        const f = fixture();
        try {
            feature._bindFloatDrag.call(f.view);
            feature._bindBrandForm.call(f.view);
            const brand = f.root.querySelector('#twBrandCollapse');

            // 未开启：拖机身空白不产生位移，点击仍幻化太极圆
            fire(f.caseEl, 'pointerdown', 300, 300);
            fire(window, 'pointermove', 400, 350);
            fire(window, 'pointerup', 400, 350);
            expect(f.view._floatPos).toBeUndefined();
            expect(f.root.classList.contains('tw-collapsed')).toBe(false);

            feature._setFloatMode.call(f.view, true);
            expect(f.root.classList.contains('tw-float-mode')).toBe(true);
            expect(f.puts[f.puts.length - 1]).toEqual(['typewriter:floatMode', { x: 0, y: 0 }]);

            fire(f.caseEl, 'pointerdown', 300, 300);
            fire(window, 'pointermove', 380, 260);
            fire(window, 'pointerup', 380, 260);
            expect(f.view._floatPos).toEqual({ x: 80, y: -40 });
            expect(f.beeper.style.transform).toBe('translate3d(80px, -40px, 0)');
            expect(f.puts[f.puts.length - 1]).toEqual(['typewriter:floatMode', { x: 80, y: -40 }]);

            // 拖动后的 click 不误触发太极收敛
            fire(f.caseEl, 'click', 0, 0);
            expect(f.root.classList.contains('tw-collapsed')).toBe(false);

            feature._setFloatMode.call(f.view, false);
            expect(f.root.classList.contains('tw-float-mode')).toBe(false);
            expect(f.beeper.style.transform).toBe('');
            expect(f.puts[f.puts.length - 1]).toEqual(['typewriter:floatMode', null]);
            expect(brand.getAttribute('aria-pressed')).toBe('false');
        } finally {
            f.cleanup();
        }
    });

    test('开启状态下纯点击仍幻化太极圆；输入框与把手豁免拖动', () => {
        const f = fixture();
        try {
            feature._setFloatMode.call(f.view, true);
            feature._bindFloatDrag.call(f.view);
            feature._bindBrandForm.call(f.view);
            feature._bindResizeHandles.call(f.view);

            f.root.querySelector('#twInput').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
            f.root.querySelector('.tw-rh-e').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
            fire(window, 'pointerup', 0, 0); // 收掉 resize 把手未完成的拖拽监听
            expect(f.root.classList.contains('tw-float-dragging')).toBe(false);

            fire(f.caseEl, 'pointerdown', 300, 300);
            fire(window, 'pointermove', 301, 300);
            fire(window, 'pointerup', 301, 300);
            fire(f.caseEl, 'click', 0, 0);
            expect(f.root.classList.contains('tw-collapsed')).toBe(true);
            expect(f.view._floatPos).toEqual({ x: 0, y: 0 });
        } finally {
            f.cleanup();
        }
    });

    test('浮动开启时太极圆可拖动，拖动后不误展开；纯点击仍展开', () => {
        const f = fixture();
        try {
            feature._setFloatMode.call(f.view, true);
            feature._bindFloatDrag.call(f.view);
            feature._bindBrandForm.call(f.view);
            const orb = f.root.querySelector('#twTaijiOrb');
            fire(f.caseEl, 'click', 0, 0); // 幻化为太极圆
            expect(f.root.classList.contains('tw-collapsed')).toBe(true);

            fire(orb, 'pointerdown', 500, 400);
            fire(window, 'pointermove', 560, 440);
            fire(window, 'pointerup', 560, 440);
            expect(f.view._floatPos).toEqual({ x: 60, y: 40 });
            expect(f.puts[f.puts.length - 1]).toEqual(['typewriter:floatMode', { x: 60, y: 40 }]);
            expect(f.root.classList.contains('tw-float-dragging')).toBe(false);

            fire(orb, 'click', 0, 0); // 拖后的 click 不触发展开
            expect(f.root.classList.contains('tw-collapsed')).toBe(true);

            // 等过拖拽守卫窗口后纯点击展开
            f.view._lastFloatDragAt = 0;
            fire(orb, 'click', 0, 0);
            expect(f.root.classList.contains('tw-collapsed')).toBe(false);
            expect(f.view._floatPos).toEqual({ x: 60, y: 40 });
        } finally {
            f.cleanup();
        }
    });

    test('重启恢复浮动位置；浮动时太极印随机身原地收敛（不反向抵消）', async () => {
        const f = fixture();
        try {
            window.storageManager.getSetting = () => Promise.resolve({ x: -120, y: 60 });
            await feature._loadFloatMode.call(f.view);
            expect(f.root.classList.contains('tw-float-mode')).toBe(true);
            expect(f.view._floatPos).toEqual({ x: -120, y: 60 });

            expect(CSS).toMatch(/\.tw-float-mode \.tw-beeper \{[^}]*transform: translate\(var\(--tw-float-x, 0px\), var\(--tw-float-y, 0px\)\);/);
            expect(CSS).toMatch(/\.tw-float-mode \.tw-beeper \{[^}]*will-change: transform;/);
            expect(CSS).toMatch(/\.tw-float-mode \.tw-beeper \.tw-taiji-orb \{[^}]*position: absolute;/);
            expect(CSS).not.toMatch(/\.tw-float-mode \.tw-beeper \.tw-taiji-orb \{[^}]*will-change:/);
            expect(CSS).toMatch(/\.tw-dragging \.tw-brand,\s*\.scroll-typewriter-feature\.tw-dragging \.tw-theme-switch \{[^}]*backdrop-filter: none;/);
            expect(CSS).toMatch(/\.tw-dragging \.tw-case-label \.tw-dot \{ animation-play-state: paused; \}/);
            expect(CSS).toMatch(/\.tw-dragging \.tw-rh \{ transition: none; \}/);
            expect(CSS).toMatch(/\.tw-dragging\.tw-collapsed \.tw-beeper > \.tw-case \{ display: none; \}/);
            expect(CSS).toMatch(/\.tw-dragging \.tw-beeper \.tw-taiji-orb \{ transition: none; \}/);
            expect(CSS).toMatch(/\.tw-dragging \.tw-taiji-orb svg \{[^}]*animation-play-state: paused;/);
            expect(CSS).not.toMatch(/calc\(-1 \* var\(--tw-float-x/);
        } finally {
            f.cleanup();
        }
    });

    test('三档通用：思维子弹缩放条有机身浮动键，开合与高亮态转发宿主 ctrl', () => {
        global.CanvasZoomUI = CanvasZoomUI;
        const { MindmapFeature } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature']);
        const host = document.createElement('div');
        document.body.appendChild(host);
        try {
            const ctrl = {
                _floatMode: false,
                _toggleFloatMode: jest.fn(() => { ctrl._floatMode = !ctrl._floatMode; }),
            };
            const mm = Object.assign(Object.create(MindmapFeature), { _el: host, _ctrl: ctrl });
            mm._mountZoomUI();
            const btn = host.querySelector('.tw-zoom-float');
            expect(btn).not.toBeNull();
            expect(btn.classList.contains('active')).toBe(false);
            btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            expect(ctrl._toggleFloatMode).toHaveBeenCalledTimes(1);
            mm._zoomUI.sync();
            expect(btn.classList.contains('active')).toBe(true);
            expect(btn.getAttribute('aria-label')).toContain('开启');
        } finally {
            host.remove();
        }
    });
});
