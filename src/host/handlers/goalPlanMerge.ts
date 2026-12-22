/**
 * 目标规划卡 → 目标板块的合并逻辑（纯函数，无 I/O）。
 *
 * 身份：标题在首次发送后锁定（前端禁用 + 宿主校验），按 sourceRef+title 派生稳定 id；
 *       同时记录 sourceCardId，防止卡片被绕过前端改名后失联。
 * 重发语义：更新计划字段（分类/优先级/日期/子项目标值/每日量/日期），保留进度字段
 *         （currentValue / percent / startValue 等）；新名字子项追加，已删除子项不自动移除。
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
    mode?: 'create' | 'update';
    added?: number;
    updated?: number;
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
    // 兼容两种入参：旧调用直接传 plan；新调用传 { plan, cardId }（带卡片身份）。
    const envelope = (raw && typeof raw === 'object' && 'plan' in (raw as Record<string, unknown>))
        ? (raw as { plan: unknown; cardId?: unknown })
        : { plan: raw, cardId: '' };
    const plan = (envelope.plan && typeof envelope.plan === 'object') ? (envelope.plan as Record<string, unknown>) : null;
    if (!plan) return { ok: false, error: '规划数据为空' };
    const cardId = typeof envelope.cardId === 'string' ? envelope.cardId.trim() : '';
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

    // 先按标题派生 id 找；找不到再按首次发送时记录的卡片 id 找（兼容标题被绕过前端强行改掉的情况）。
    let found = finalGoals.findIndex((g) => g.id === id);
    if (found < 0 && cardId) found = finalGoals.findIndex((g) => g.sourceCardId === cardId);
    if (found >= 0) {
        const prev = finalGoals[found];
        // 标题是同步契约：已同步的目标不允许改名，改名等于换方向，必须新建规划卡。
        if (String(prev.title || '').trim() !== title) {
            return { ok: false, error: '已发送的目标不可改名，请新建规划卡' };
        }
        if (cardId && prev.sourceCardId && prev.sourceCardId !== cardId) {
            return { ok: false, error: '该目标已被另一张规划卡同步，请新建规划卡' };
        }
        const cur = Array.isArray(prev.items) ? prev.items.slice() : [];
        const byName = new Map<string, number>();
        cur.forEach((it, i) => byName.set(String(it.name || '').trim(), i));
        let added = 0;
        let updated = 0;
        for (const it of cleanItems) {
            const key = String(it.name || '').trim();
            const at = byName.get(key);
            if (at === undefined) {
                cur.push(it);
                byName.set(key, cur.length - 1);
                added++;
            } else {
                // 同名子项：更新计划字段，保留进度字段（currentValue / percent / startValue 等）。
                const old = cur[at];
                cur[at] = {
                    ...old,
                    targetValue: it.targetValue !== undefined ? it.targetValue : old.targetValue,
                    dailyMin: it.dailyMin !== undefined ? it.dailyMin : old.dailyMin,
                    startDate: it.startDate !== undefined ? it.startDate : old.startDate,
                    endDate: it.endDate !== undefined ? it.endDate : old.endDate,
                };
                updated++;
            }
        }
        const cat = typeof plan.category === 'string' && plan.category.trim() ? plan.category.trim() : prev.category;
        const pr = typeof plan.priority === 'string' && ['high', 'medium', 'low'].includes(plan.priority)
            ? plan.priority : (prev.priority || 'medium');
        finalGoals[found] = {
            ...prev,
            category: cat,
            priority: pr,
            startDate: typeof plan.startDate === 'string' ? plan.startDate : (prev.startDate || ''),
            endDate: typeof plan.endDate === 'string' ? plan.endDate : (prev.endDate || ''),
            sourceRef: SOURCE_REF,
            sourceCardId: cardId || prev.sourceCardId,
            items: cur,
        };
        return { ok: true, goals: finalGoals, id: prev.id, mode: 'update', added, updated };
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
    if (cardId) seeded.sourceCardId = cardId;
    finalGoals.push(seeded);
    return { ok: true, goals: finalGoals, id, mode: 'create', added: cleanItems.length, updated: 0 };
}
