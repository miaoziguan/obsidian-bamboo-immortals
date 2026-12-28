/**
 * @jest-environment jsdom
 */
/**
 * DragKernel（Pointer Capture + rAF 合帧 + 读写分离）回归锁。
 * 保证拖拽跟手：几何只在 pointerdown 读一次、每帧最多写一次、取消与失捕都能收口。
 */
const { loadModule } = require('./__helpers__/testUtils');
const { DragKernel } = loadModule('services/DragKernel.js', ['DragKernel']);

function fire(el, type, x, y, extra = {}) {
    const e = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    Object.assign(e, extra);
    el.dispatchEvent(e);
    return e;
}

describe('DragKernel', () => {
    let prevRaf, prevCancel;
    let rafQueue;
    beforeEach(() => {
        prevRaf = global.requestAnimationFrame;
        prevCancel = global.cancelAnimationFrame;
        rafQueue = [];
        global.requestAnimationFrame = (cb) => { rafQueue.push(cb); return rafQueue.length; };
        global.cancelAnimationFrame = () => { rafQueue = []; };
    });
    afterEach(() => {
        global.requestAnimationFrame = prevRaf;
        global.cancelAnimationFrame = prevCancel;
    });

    const flush = () => { const q = rafQueue; rafQueue = []; q.forEach((cb) => cb()); };

    test('捕获指针、只在按下时读一次几何、过阈值后每次 move 立即直写（不额外排 rAF）', () => {
        const el = document.createElement('div');
        el.setPointerCapture = jest.fn();
        el.releasePointerCapture = jest.fn();
        let reads = 0;
        const frames = [];
        const onEnd = jest.fn();
        DragKernel.bind(el, {
            onStart: () => { reads++; return { w: 100 }; },
            onFrame: (pt, g) => frames.push([pt.x, pt.y, g.w]),
            onEnd,
        });

        fire(el, 'pointerdown', 10, 10, { pointerId: 7, isPrimary: true });
        expect(el.setPointerCapture).toHaveBeenCalledWith(7);
        expect(reads).toBe(1);

        fire(el, 'pointermove', 11, 10, { pointerId: 7 }); // 未过阈值
        expect(frames).toHaveLength(0);
        expect(rafQueue).toHaveLength(0);
        fire(el, 'pointermove', 30, 20, { pointerId: 7 });
        fire(el, 'pointermove', 40, 25, { pointerId: 7 });
        expect(frames).toEqual([[30, 20, 100], [40, 25, 100]]);
        expect(rafQueue).toHaveLength(0);
        expect(reads).toBe(1);

        fire(el, 'pointerup', 40, 25, { pointerId: 7 });
        expect(el.releasePointerCapture).toHaveBeenCalledWith(7);
        expect(onEnd).toHaveBeenCalledTimes(1);
        expect(onEnd.mock.calls[0][0]).toBe(true);
    });

    test('未过阈值时 onEnd(moved=false)，不产生 onFrame', () => {
        const el = document.createElement('div');
        const onFrame = jest.fn();
        const onEnd = jest.fn();
        DragKernel.bind(el, { onFrame, onEnd });
        fire(el, 'pointerdown', 10, 10, { pointerId: 1 });
        fire(el, 'pointermove', 11, 11, { pointerId: 1 });
        flush();
        fire(el, 'pointerup', 11, 11, { pointerId: 1 });
        expect(onFrame).not.toHaveBeenCalled();
        expect(onEnd).toHaveBeenCalledWith(false, expect.any(Object));
    });

    test('支持 pointerrawupdate 时优先监听并取 getCoalescedEvents 最新采样点', () => {
        const el = document.createElement('div');
        el.onpointerrawupdate = null; // 模拟 Chromium/Electron 支持
        el.setPointerCapture = jest.fn();
        const frames = [];
        DragKernel.bind(el, { onFrame: (pt) => frames.push([pt.x, pt.y]) });

        fire(el, 'pointerdown', 10, 10, { pointerId: 9 });
        const ev = new window.MouseEvent('pointerrawupdate', { bubbles: true, button: 0, clientX: 20, clientY: 20 });
        Object.assign(ev, {
            pointerId: 9,
            getCoalescedEvents: () => [
                { clientX: 30, clientY: 30 },
                { clientX: 42, clientY: 48 },
            ],
        });
        el.dispatchEvent(ev);
        expect(frames).toEqual([[42, 48]]);
        fire(el, 'pointerup', 42, 48, { pointerId: 9 });
    });

    test('pointercancel 与 lostpointercapture 都能收口且只调用一次 onEnd', () => {
        for (const endType of ['pointercancel', 'lostpointercapture']) {
            const el = document.createElement('div');
            const onEnd = jest.fn();
            DragKernel.bind(el, { onEnd });
            fire(el, 'pointerdown', 10, 10, { pointerId: 2 });
            fire(el, 'pointermove', 50, 50, { pointerId: 2 });
            fire(el, endType, 50, 50, { pointerId: 2 });
            fire(el, 'pointerup', 50, 50, { pointerId: 2 }); // 重复收口应被幂等忽略
            expect(onEnd).toHaveBeenCalledTimes(1);
            expect(onEnd.mock.calls[0][0]).toBe(true);
        }
    });
});
