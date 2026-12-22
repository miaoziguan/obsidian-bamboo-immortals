import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockApp } from '../../../test/mocks/obsidian';
import { evaluateGoalPlan, refineGoalPlan } from '../../ai/GoalPlanRefiner';
import { AppAPI } from '../AppAPI';
import { ALL_MESSAGE_TYPES } from '../protocol';

vi.mock('../../ai/GoalPlanRefiner', () => ({
  evaluateGoalPlan: vi.fn(),
  refineGoalPlan: vi.fn(),
}));

/**
 * 锁定「目标规划卡 → AI 细化」链路：
 * webapp 卡片点「AI 细化」→ postMessage(app:aiRefineGoalPlan) → AppAPI 路由到
 * ctx.refineGoalPlan（AppAPI._refineGoalPlanFromCard）→ 结果回给 webapp 卡片（不写库）。
 */
describe('AppAPI · app:aiRefineGoalPlan 路由', () => {
  type Resp = { id: string; payload?: unknown; error?: string };
  let captured: Resp | null;
  let iframeContentWindow: { postMessage: (msg: Resp) => void };
  let api: AppAPI;

  beforeEach(() => {
    const mock = createMockApp();
    captured = null;
    iframeContentWindow = { postMessage: (msg: Resp) => { captured = msg; } };
    api = new AppAPI(mock.app as any, { aiApiKey: '' } as any, async () => {}, 'noise', '.obsidian', { isActive: () => false } as any);
    (api as any).iframe = { contentWindow: iframeContentWindow };
    (api as any).settings.aiApiKey = 'key';
    vi.mocked(evaluateGoalPlan).mockReset();
    vi.mocked(refineGoalPlan).mockReset();
  });

  const send = (source: unknown, data: { type?: string; id?: string; payload?: unknown }) => {
    captured = null;
    return (api as any).onMessage({ data, source });
  };

  it('协议双向清单包含 app:aiRefineGoalPlan', () => {
    expect(ALL_MESSAGE_TYPES).toContain('app:aiRefineGoalPlan');
  });

  it('合法来源 → 路由到 refineGoalPlan 并把结果回给 webapp', async () => {
    (api as any)._refineGoalPlanFromCard = vi.fn(async () => ({
      ok: true,
      items: [{ name: '打坐', targetValue: '90', dailyMin: '30' }],
    }));
    await send(iframeContentWindow, { type: 'app:aiRefineGoalPlan', id: 'x1', payload: { title: '练气期修行' } });
    expect((api as any)._refineGoalPlanFromCard).toHaveBeenCalledTimes(1);
    expect(captured).not.toBeNull();
    expect(captured!.error).toBeUndefined();
    expect(captured!.payload).toEqual({ ok: true, items: [{ name: '打坐', targetValue: '90', dailyMin: '30' }] });
  });

  it('来源非 iframe → 忽略', async () => {
    await send({}, { type: 'app:aiRefineGoalPlan', id: 'x2', payload: { title: 'x' } });
    expect(captured).toBeNull();
  });

  it('空目标名 → 报错（不发 AI 请求）', async () => {
    const r = await (api as any)._refineGoalPlanFromCard({ title: '   ' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('请先填写目标名');
  });

  it('未配置 AI API Key → 提示去设置', async () => {
    (api as any).settings.aiApiKey = '';
    const r = await (api as any)._refineGoalPlanFromCard({ title: '练气期修行' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('AI API Key');
  });

  it('输入超长 → 宿主拒绝，不调用 AI', async () => {
    const r = await (api as any)._refineGoalPlanFromCard({ title: '练气期修行', hint: 'x'.repeat(2001) });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('背景不超过 2000 字');
    expect(evaluateGoalPlan).not.toHaveBeenCalled();
    expect(refineGoalPlan).not.toHaveBeenCalled();
  });

  it('评估闸门未通过 → 不进入细化，返回统一拒绝文案', async () => {
    vi.mocked(evaluateGoalPlan).mockResolvedValue({ ok: false });
    const r = await (api as any)._refineGoalPlanFromCard({ title: '打捞海水过滤器' });
    expect(r).toEqual({ ok: false, error: '该目标未通过评估，不建议继续浪费token ' });
    expect(refineGoalPlan).not.toHaveBeenCalled();
  });

  it('评估通过后 → 才调用细化并返回子项', async () => {
    vi.mocked(evaluateGoalPlan).mockResolvedValue({ ok: true });
    vi.mocked(refineGoalPlan).mockResolvedValue({
      items: [{ name: '读完(篇)', targetValue: '12', dailyMin: '1' }],
    });
    const r = await (api as any)._refineGoalPlanFromCard({ title: '6个月读完12篇论文' });
    expect(r.ok).toBe(true);
    expect(refineGoalPlan).toHaveBeenCalledTimes(1);
    expect(r.items).toHaveLength(1);
  });
});
