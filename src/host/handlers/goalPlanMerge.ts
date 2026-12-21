/**
 * 目标规划卡 → 目标板块的合并逻辑（纯函数，无 I/O）。
 *
 * 第一期只做新建：按 sourceRef+title 派生稳定 id；同 id 已存在则按名合并子项
 * （不去重覆盖、保留已有进度），重复同步同一内容不产生重复目标/子项。
 *
 * 字段严格对齐产品目标板块 UI（用户能编辑的才收）：
 *  目标 = 标题 / 分类 / 优先级 / 开始 / 截止
 *  子项 = 名称 / 目标值(targetValue) / 每日量(dailyMin) / 起止日期
 * currentValue 由宿主补默认 '0'（规划时还没开始，用户不填）。
 */
import type { GoalItem, GoalSubItem } from '../../types/data';
import { validateGoals } from '../../ai/GoalCardValidator';
import { deriveStableGoalId } from '../../ai/goalId';

export interface GoalPlanMergeResult {
    ok: boolean;
    error?: string;
    goals?: GoalItem[];
    id?: string;
    added?: number;
}

const SOURCE_REF = 'goalplan';

/** 规划卡子项 → 产品 GoalSubItem：只保留 UI 有的字段，借校验器补 currentValue 等默认值。 */
function normalizePlanItems(raw: unknown): GoalSubItem[] {
    const items = Array.isArray(raw) ? raw : [];
    const picked = items
        .filter((it) => it && typeof it === 'object' && String((it as Record<string, unknown>).name || '').trim())
        .map((it) => {
            const o = it as Record<string, unknown>;
            const out: Record<string, unknown> = { name: String(o.name || '').trim() };
            if (o.targetValue !== undefined && o.targetValue !== '') out.targetValue = String(o.targetValue);
            if (o.dailyMin !== undefined && o.dailyMin !== '') out.dailyMin = String(o.dailyMin);
            if (typeof o.startDate === 'string') out.startDate = o.startDate;
            if (typeof o.endDate === 'string') out.endDate = o.endDate;
            return out;
        });
    const goals = validateGoals([{ id: 'tmp', title: '__goalplan_tmp__', items: picked }]);
    const result = (goals[0] && goals[0].items) || [];
    // 规划场景：当前值一律从 0 起（用户不填当前值）
    return result.map((it) => ({ ...it, currentValue: '0' }));
}

export function mergeGoalPlan(existing: GoalItem[], raw: unknown): GoalPlanMergeResult {
    const plan = (raw && typeof raw === 'object') ? (raw as Record<string, unknown>) : null;
    if (!plan) return { ok: false, error: '规划数据为空' };
    const cleanItems = normalizePlanItems(plan.items);
    if (!cleanItems.length) return { ok: false, error: '请至少填一个子项名称' };

    // 子项日期默认跟随目标级日期范围；子项自己已手动设置过日期的则保留自己的
    const goalStart = typeof plan.startDate === 'string' ? plan.startDate : '';
    const goalEnd = typeof plan.endDate === 'string' ? plan.endDate : '';
    if (goalStart || goalEnd) {
        for (const it of cleanItems) {
            if (!it.startDate && goalStart) it.startDate = goalStart;
            if (!it.endDate && goalEnd) it.endDate = goalEnd;
        }
    }

    const title = typeof plan.title === 'string' ? plan.title.trim() : '';
    if (!title) return { ok: false, error: '请填目标标题' };
    const id = deriveStableGoalId(`${SOURCE_REF}|${title}`);
    const finalGoals: GoalItem[] = (existing || []).map((g) => ({ ...g }));

    const found = finalGoals.findIndex((g) => g.id === id);
    if (found >= 0) {
        // 同标题已存在：按名合并子项，保留已有子项的进度
        const prev = finalGoals[found];
        const cur = Array.isArray(prev.items) ? prev.items.slice() : [];
        const names = new Set(cur.map((it) => String(it.name || '').trim()));
        let added = 0;
        for (const it of cleanItems) {
            const key = String(it.name || '').trim();
            if (names.has(key)) continue;
            cur.push(it);
            names.add(key);
            added++;
        }
        finalGoals[found] = { ...prev, items: cur };
        return { ok: true, goals: finalGoals, id, added };
    }

    const seeded = validateGoals([{
        id, title, sourceRef: SOURCE_REF,
        category: typeof plan.category === 'string' && plan.category.trim() ? plan.category.trim() : 'work',
        priority: ['high', 'medium', 'low'].includes(String(plan.priority)) ? String(plan.priority) : 'medium',
        startDate: typeof plan.startDate === 'string' ? plan.startDate : '',
        endDate: typeof plan.endDate === 'string' ? plan.endDate : '',
        items: cleanItems,
    }])[0];
    if (!seeded) return { ok: false, error: '目标构造失败' };
    // 分类是用户可自定义的动态值：校验器会把未知分类归为 'other'，这里保留规划卡填的原值
    const cat = typeof plan.category === 'string' ? plan.category.trim() : '';
    if (cat) seeded.category = cat;
    finalGoals.push(seeded);
    return { ok: true, goals: finalGoals, id, added: cleanItems.length };
}
