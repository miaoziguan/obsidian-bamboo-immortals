import { describe, it, expect } from 'vitest';
import { mergeGoalPlan } from '../handlers/goalPlanMerge';
import type { GoalItem } from '../../types/data';

const existingGoal = (): GoalItem => ({
    id: 'g_existing', title: '已有目标', sourceRef: 'manual',
    items: [{ name: '已有子项', percent: 0 }],
});

function plan(overrides: Record<string, unknown> = {}) {
    return {
        v: 1, title: '新目标', category: 'work',
        startDate: '2026-01-01', endDate: '2026-02-01', priority: 'medium',
        items: [
            { name: '子项A', targetValue: '100', dailyMin: '10', startDate: '2026-01-01', endDate: '2026-02-01' },
            { name: '子项B', targetValue: '50', dailyMin: '', startDate: '', endDate: '' },
        ],
        ...overrides,
    };
}

describe('mergeGoalPlan（v9：字段对齐产品 UI，只新建）', () => {
    it('新建目标：补默认字段、带 sourceRef、稳定 id', () => {
        const r = mergeGoalPlan([], plan());
        expect(r.ok).toBe(true);
        const goals = r.goals!;
        expect(goals).toHaveLength(1);
        expect(goals[0].title).toBe('新目标');
        expect(goals[0].sourceRef).toBe('goalplan');
        expect(goals[0].id).toMatch(/^goal_/);
        expect(goals[0].items).toHaveLength(2);
        expect(goals[0].items![0].targetValue).toBe('100');
        expect(goals[0].items![0].dailyMin).toBe('10');
    });

    it('规划场景当前值从 0 起（用户不填 currentValue）', () => {
        const r = mergeGoalPlan([], plan());
        expect(r.goals![0].items![0].currentValue).toBe('0');
    });

    it('不覆盖已有目标：原有目标保留', () => {
        const r = mergeGoalPlan([existingGoal()], plan());
        expect(r.ok).toBe(true);
        expect(r.goals).toHaveLength(2);
        expect(r.goals!.some((g) => g.id === 'g_existing')).toBe(true);
    });

    it('幂等：同标题重复同步不新增重复目标，子项按名去重', () => {
        const first = mergeGoalPlan([], plan());
        const second = mergeGoalPlan(first.goals!, plan());
        expect(second.goals).toHaveLength(1);
        expect(second.goals![0].items).toHaveLength(2);
        expect(second.added).toBe(0);
    });

    it('同标题再次同步带新子项：合并进已有目标（保留旧子项）', () => {
        const first = mergeGoalPlan([], plan());
        const r = mergeGoalPlan(first.goals!, plan({ items: [
            { name: '子项A', targetValue: '100' },
            { name: '子项C', dailyMin: '5' },
        ] }));
        expect(r.goals).toHaveLength(1);
        expect(r.goals![0].items!.map((it) => it.name)).toEqual(['子项A', '子项B', '子项C']);
    });

    it('空标题 / 无有效子项 → 失败', () => {
        expect(mergeGoalPlan([], plan({ title: '' })).ok).toBe(false);
        expect(mergeGoalPlan([], plan({ items: [{ name: '' }] })).ok).toBe(false);
        expect(mergeGoalPlan([], plan({ items: 'bad' })).ok).toBe(false);
    });

    it('分类自由文本、优先级只接受 high/medium/low', () => {
        const r = mergeGoalPlan([], plan({ category: '修行', priority: 'high' }));
        expect(r.goals![0].category).toBe('修行');
        expect(r.goals![0].priority).toBe('high');
        const r2 = mergeGoalPlan([], plan({ priority: 'weird' }));
        expect(r2.goals![0].priority).toBe('medium');
    });

    it('子项未设日期时继承目标级日期范围；手动设过的保留自己的', () => {
        const r = mergeGoalPlan([], plan({
            startDate: '2026-01-01', endDate: '2026-02-01',
            items: [
                { name: '继承日期的子项', targetValue: '100' },
                { name: '手动日期的子项', targetValue: '50', startDate: '2026-02-02', endDate: '2026-02-20' },
            ],
        }));
        expect(r.ok).toBe(true);
        const items = r.goals![0].items!;
        expect(items[0].startDate).toBe('2026-01-01');
        expect(items[0].endDate).toBe('2026-02-01');
        expect(items[1].startDate).toBe('2026-02-02');
        expect(items[1].endDate).toBe('2026-02-20');
    });

    it('重新发送：同名子项更新计划字段但保留进度，目标级字段同步更新', () => {
        const first = mergeGoalPlan([], { cardId: 'card-1', plan: plan() });
        const prev = first.goals![0];
        prev.category = 'work';
        prev.priority = 'low';
        prev.items![0] = { ...prev.items![0], currentValue: '30', percent: 30, startValue: '0' };
        const r = mergeGoalPlan([prev], {
            cardId: 'card-1',
            plan: plan({
                category: '修行', priority: 'high', startDate: '2026-02-01', endDate: '2026-03-01',
                items: [
                    { name: '子项A', targetValue: '200', dailyMin: '20' },
                    { name: '子项C', targetValue: '10', dailyMin: '1' },
                ],
            }),
        });
        expect(r.ok).toBe(true);
        expect(r.mode).toBe('update');
        expect(r.updated).toBe(1);
        expect(r.added).toBe(1);
        const goal = r.goals![0];
        expect(goal.category).toBe('修行');
        expect(goal.priority).toBe('high');
        expect(goal.startDate).toBe('2026-02-01');
        expect(goal.endDate).toBe('2026-03-01');
        const a = goal.items!.find((it) => it.name === '子项A')!;
        expect(a.targetValue).toBe('200');
        expect(a.dailyMin).toBe('20');
        expect(a.currentValue).toBe('30');
        expect(a.percent).toBe(30);
        expect(a.startValue).toBe('0');
        expect(goal.items!.map((it) => it.name)).toEqual(['子项A', '子项B', '子项C']);
    });

    it('已发送目标改名：宿主拒绝，不允许借重新发送新建/失联', () => {
        const first = mergeGoalPlan([], { cardId: 'card-2', plan: plan() });
        const r = mergeGoalPlan(first.goals!, { cardId: 'card-2', plan: plan({ title: '换方向了' }) });
        expect(r.ok).toBe(false);
        expect(r.error).toContain('已发送的目标不可改名');
    });

    it('首次发送记录 sourceCardId，后续按卡片身份找到目标', () => {
        const first = mergeGoalPlan([], { cardId: 'card-3', plan: plan() });
        expect(first.goals![0].sourceCardId).toBe('card-3');
        const r = mergeGoalPlan(first.goals!, { cardId: 'card-3', plan: plan({ items: [{ name: '新子项' }] }) });
        expect(r.ok).toBe(true);
        expect(r.mode).toBe('update');
    });
});
