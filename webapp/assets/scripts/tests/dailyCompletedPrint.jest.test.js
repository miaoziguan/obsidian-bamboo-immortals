/**
 * @jest-environment jsdom
 *
 * 「打印今日完成」链路的两段纯逻辑：
 *   1) GoalService.buildDailyCompletedPrint —— 复盘面板按当日实际完成拼一卡汇总文本；
 *   2) TypewriterFeature._printDailyCompleted —— 画布侧等挂载、自动切便签档、出一张卡。
 */
const { loadModule } = require('./__helpers__/testUtils');

const KEY = '2026-12-17';

function loadGoalService({ goals = [], completions = {}, timeline = [] } = {}) {
    const dayData = { date: KEY, goalTaskCompletions: completions, timeline };
    const store = {
        getDateKey: jest.fn(() => KEY),
        peekDataByDate: jest.fn(() => dayData),
    };
    const { GoalService } = loadModule('services/GoalService.js', ['GoalService'], {
        store,
        GoalCalculations: {},
    });
    GoalService.getAll = jest.fn(() => goals);
    return { GoalService, store };
}

const goal = (id, items) => ({ id, title: id, items });

describe('buildDailyCompletedPrint：今日完成汇总文本', () => {
    test('无完成项时返回 null（不空打卡）', () => {
        const { GoalService } = loadGoalService({ goals: [goal('读书', [{ name: '第一章' }])], completions: {} });
        expect(GoalService.buildDailyCompletedPrint(KEY)).toBeNull();
    });

    test('按当天勾选完成的项生成清单，带 timeline 时间与目标进度', () => {
        const { GoalService } = loadGoalService({
            goals: [
                goal('素材网上涨', [{ name: '绘制设计', startValue: '0', currentValue: '8', targetValue: '10' }]),
                goal('学炒饭', [{ name: '理解牛排' }]),
                goal('未完成的', [{ name: '别列我', startValue: '0', currentValue: '1', targetValue: '10' }]),
            ],
            completions: { '素材网上涨': { 0: true }, '学炒饭': { 0: true } },
            timeline: [
                { period: 'afternoon', items: [{ time: '14:20', task: '素材网上涨 - 绘制设计', eval: '完成' }] },
                { period: 'evening', items: [{ time: '21:06', task: '学炒饭 - 理解牛排', eval: '完成' }] },
            ],
        });
        const r = GoalService.buildDailyCompletedPrint(KEY);
        expect(r.count).toBe(2);
        expect(r.text).toContain('今日完成 · 12月17日（共 2 项）');
        expect(r.text).toContain('14:20  素材网上涨 - 绘制设计');
        expect(r.text).toContain('进度 8/10 · 80%');
        expect(r.text).toContain('21:06  学炒饭 - 理解牛排');
        expect(r.text).toContain('进度 已完成');
        expect(r.text).not.toContain('别列我');
    });

    test('取消完成的项（completions=false）不列入', () => {
        const { GoalService } = loadGoalService({
            goals: [goal('A', [{ name: 'a' }])],
            completions: { A: { 0: false } },
            timeline: [{ period: 'evening', items: [{ time: '20:00', task: 'A - a', eval: '取消完成' }] }],
        });
        expect(GoalService.buildDailyCompletedPrint(KEY)).toBeNull();
    });

    test('timeline 无同名完成条目时仍列出，时间留空且不误取', () => {
        const { GoalService } = loadGoalService({
            goals: [goal('A', [{ name: 'a' }])],
            completions: { A: { 0: true } },
            timeline: [{ period: 'morning', items: [{ time: '09:00', task: '别的任务', eval: '完成' }] }],
        });
        const r = GoalService.buildDailyCompletedPrint(KEY);
        expect(r.text).toContain('A - a');
        expect(r.text).not.toContain('09:00');
    });

    test('超长清单不截断：40 项全部保留', () => {
        const goals = [];
        const completions = {};
        const timeline = [];
        for (let i = 0; i < 40; i++) {
            const gid = 'g' + i;
            goals.push({ id: gid, title: '目标' + i, items: [{ name: '子项' + String(i).padStart(2, '0') }] });
            completions[gid] = { 0: true };
            timeline.push({ items: [{ time: '10:00', task: `目标${i} - 子项${String(i).padStart(2, '0')}`, eval: '完成' }] });
        }
        const { GoalService } = loadModuleWith({ goals, completions, timeline });
        const r = GoalService.buildDailyCompletedPrint(KEY);
        expect(r.count).toBe(40);
        expect(r.text).toContain('子项39');              // 最后一项也在
        expect(r.text).not.toContain('仅列前若干');       // 无截断标注
        expect(r.text.length).toBeGreaterThan(500);      // 允许超过单卡上限
    });
});

function loadModuleWith({ goals, completions, timeline }) {
    const dayData = { date: KEY, goalTaskCompletions: completions, timeline };
    const store = { getDateKey: () => KEY, peekDataByDate: () => dayData };
    const { GoalService } = loadModule('services/GoalService.js', ['GoalService'], { store, GoalCalculations: {} });
    GoalService.getAll = jest.fn(() => goals);
    return { GoalService };
}

// ---- 画布侧：_printDailyCompleted ----
describe('TypewriterFeature._printDailyCompleted', () => {
    function makeCtrl({ mode = 'notes', mounted = true } = {}) {
        const ctrl = { _mode: mode, _el: {}, _showScreenMsg: jest.fn(), _spawn: jest.fn() };
        ctrl._whenMounted = jest.fn(async () => mounted);
        return ctrl;
    }

    test('便签档：直接出一张卡，文本原样交给 _spawn', async () => {
        const ctrl = makeCtrl({ mode: 'notes' });
        const setMode = jest.fn();
        const { TypewriterFeature } = loadModule(
            'handlers/features/typewriterFeature.js', ['TypewriterFeature'],
            {
                FONTS: [], PAPERS: [], MARKET_FONTS: [], MARKET_PAPERS: [],
                Toast: { showToast: jest.fn() },
                ViewportCuller: { setGeom: jest.fn() }, CanvasViewport: { getScale: () => 1 },
                ModeController: { setMode },
            },
        );
        await TypewriterFeature._printDailyCompleted.call(ctrl, { text: '今日完成\n14:20 甲 - 乙' });
        expect(ctrl._spawn).toHaveBeenCalledTimes(1);
        expect(ctrl._spawn).toHaveBeenCalledWith('今日完成\n14:20 甲 - 乙', 'p', { paper: 'receipt' });
        expect(setMode).not.toHaveBeenCalled();
    });

    test('非便签档：先切到 notes 再出卡', async () => {
        const ctrl = makeCtrl({ mode: 'write' });
        const setMode = jest.fn(async (ctx, mode) => { ctx.ctrl._mode = mode; });
        const { TypewriterFeature } = loadModule(
            'handlers/features/typewriterFeature.js', ['TypewriterFeature'],
            {
                FONTS: [], PAPERS: [], MARKET_FONTS: [], MARKET_PAPERS: [],
                Toast: { showToast: jest.fn() },
                ViewportCuller: { setGeom: jest.fn() }, CanvasViewport: { getScale: () => 1 },
                ModeController: { setMode },
            },
        );
        await TypewriterFeature._printDailyCompleted.call(ctrl, { text: '汇总' });
        expect(setMode).toHaveBeenCalledWith(expect.anything(), 'notes');
        expect(ctrl._spawn).toHaveBeenCalledWith('汇总', 'p', { paper: 'receipt' });
    });

    test('空文本 / 未挂载不出卡', async () => {
        const ctrl = makeCtrl({ mode: 'notes' });
        const { TypewriterFeature } = loadModule(
            'handlers/features/typewriterFeature.js', ['TypewriterFeature'],
            {
                FONTS: [], PAPERS: [], MARKET_FONTS: [], MARKET_PAPERS: [],
                Toast: { showToast: jest.fn() },
                ViewportCuller: { setGeom: jest.fn() }, CanvasViewport: { getScale: () => 1 },
                ModeController: { setMode: jest.fn() },
            },
        );
        expect(await TypewriterFeature._printDailyCompleted.call(ctrl, { text: '  ' })).toBe(false);
        expect(ctrl._spawn).not.toHaveBeenCalled();
        const ctrl2 = makeCtrl({ mode: 'notes', mounted: false });
        expect(await TypewriterFeature._printDailyCompleted.call(ctrl2, { text: 'x' })).toBe(false);
        expect(ctrl2._spawn).not.toHaveBeenCalled();
    });
});
