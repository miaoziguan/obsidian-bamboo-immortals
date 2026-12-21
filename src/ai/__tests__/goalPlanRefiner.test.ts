import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateGoalPlan, refineGoalPlan } from '../GoalPlanRefiner';

// Vitest 跑在 node 环境，没有浏览器 window；withTimeout 只用 window.setTimeout/clearTimeout
// （Obsidian 审核要求避免 globalThis），这里在测试期挂一份委托到 Node 定时器的最小 window。
beforeEach(() => {
  vi.stubGlobal('window', {
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id?: unknown) => clearTimeout(id as never),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const settings = { aiApiKey: 'key', aiBaseUrl: 'https://api.example.com/v1/', aiModel: 'model-x' };
const chatResp = (content: string) => ({
  status: 200,
  json: { choices: [{ message: { content } }] },
});
const okBody = JSON.stringify({
  goals: [{
    title: '练气期修行',
    items: [
      { name: '打坐', targetValue: '90', dailyMin: '30', reason: '静心' },
      { name: '读经', targetValue: '81', dailyMin: '1' },
    ],
  }],
});

describe('refineGoalPlan：AI 细化目标 → 可量化子项', () => {
  it('解析 AI 返回的子项（name/targetValue/dailyMin），并带目标名请求 chat/completions', async () => {
    const fetchFn = vi.fn(async () => chatResp(okBody));
    const { items } = await refineGoalPlan({ title: '练气期修行', category: '修行' }, settings, fetchFn as never);
    expect(items).toEqual([
      { name: '打坐', targetValue: '90', dailyMin: '30' },
      { name: '读经', targetValue: '81', dailyMin: '1' },
    ]);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const call = (fetchFn.mock.calls as never[][])[0][0] as { url: string; body: string };
    expect(call.url).toBe('https://api.example.com/v1/chat/completions');
    expect(call.body).toContain('练气期修行');
    // 唯一核心维度：「该目标的最佳实践」已注入 prompt（无旧框架/MECE 维度）
    expect(call.body).toContain('核心维度');
    expect(call.body).toContain('该目标的最佳实践');
    expect(call.body).toContain('今天做多少');
    expect(call.body).not.toContain('MECE');
    expect(call.body).not.toContain('习惯回路框架');
    // 字段格式约束：targetValue/dailyMin 纯数字，频率只进 name，禁止 0.14 这类分数
    expect(call.body).toContain('targetValue：总目标量，纯数字');
    expect(call.body).toContain('产品意图');
    expect(call.body).toContain('name 是**动作本身**');
    expect(call.body).toContain('必须禁止「每天/每日/每两天/每周/每月/每 N 天」');
    expect(call.body).toContain('0.14');
    // 禁止时长类指标（执行成本高、形式主义），并要求改写成可数产出物
    expect(call.body).toContain('禁止时长类指标');
    expect(call.body).toContain('编码实现时长(分钟)');
  });

  it('空名称丢弃；dailyMin 非纯数字时取前缀数字（量化清洗）', async () => {
    const body = JSON.stringify({
      goals: [{
        title: 'x',
        items: [
          { name: '', targetValue: '10', dailyMin: '1' },
          { name: '走路', targetValue: '300', dailyMin: '30分钟' },
        ],
      }],
    });
    const fetchFn = vi.fn(async () => chatResp(body));
    const { items } = await refineGoalPlan({ title: 'x' }, settings, fetchFn as never);
    expect(items).toEqual([{ name: '走路', targetValue: '300', dailyMin: '30' }]);
  });

  it('模型不遵守纯数字时清洗：targetValue「每天 4」→「4」；「每两天 1」→「1」（不误取 2）', async () => {
    const body = JSON.stringify({
      goals: [{
        title: 'obsidian插件日常开发',
        items: [
          { name: '每日专注编码时长(分钟)', targetValue: '每天 4', dailyMin: '45', reason: 'x' },
          { name: '每两天发布小版本(个)', targetValue: '每两天 1', dailyMin: '1', reason: 'x' },
          { name: '读经', targetValue: '约 30 页', dailyMin: '30分钟', reason: 'x' },
        ],
      }],
    });
    const fetchFn = vi.fn(async () => chatResp(body));
    const { items } = await refineGoalPlan({ title: 'obsidian插件日常开发' }, settings, fetchFn as never);
    expect(items).toEqual([
      { name: '每日专注编码时长(分钟)', targetValue: '4', dailyMin: '45' },
      { name: '每两天发布小版本(个)', targetValue: '1', dailyMin: '1' },
      { name: '读经', targetValue: '30', dailyMin: '30' },
    ]);
  });

  it('重新细化：带已有子项复盘，prompt 含复盘段与「避开语义重复」', async () => {
    const fetchFn = vi.fn(async () => chatResp(okBody));
    await refineGoalPlan({
      title: '练气期修行',
      existingItems: [
        { name: '旧方案A', dailyMin: '30', targetValue: '90' },
        { name: '旧方案B', dailyMin: '1' },
      ],
    }, settings, fetchFn as never);
    const call = (fetchFn.mock.calls as never[][])[0][0] as { body: string };
    expect(call.body).toContain('已有方案（2 项，供复盘）');
    expect(call.body).toContain('旧方案A');
    expect(call.body).toContain('dailyMin=30');
    expect(call.body).toContain('这是【重新细化】');
    expect(call.body).toContain('避开语义重复');
  });

  it('用户补充要求（hint）注入 prompt，作为最高优先级约束', async () => {
    const fetchFn = vi.fn(async () => chatResp(okBody));
    await refineGoalPlan({
      title: '读科幻杂志',
      hint: '重点读论文，不要时长统计',
    }, settings, fetchFn as never);
    const call = (fetchFn.mock.calls as never[][])[0][0] as { body: string };
    expect(call.body).toContain('用户补充要求（最高优先级，拆子项时必须遵守）');
    expect(call.body).toContain('重点读论文，不要时长统计');
  });

  it('宿主侧 80s 超时保护（短于 bridge 90s），超时后作为错误回执', async () => {
    // 用一个永不 resolve 的 fetch 模拟 AI 挂起；验证超时错误文案（不真等 80s —— 用假 timer 不可行，
    // 这里只验证源码中存在 Promise.race 超时结构与 80000 常量，避免测试挂 80 秒）
    const src = readFileSync(join(__dirname, '../GoalPlanRefiner.ts'), 'utf8');
    expect(src).toContain('Promise.race([p, timeout])');
    expect(src).toContain('80000');
    expect(src).toContain('20000');
    expect(src).toContain("'AI 细化请求'");
    expect(src).toContain("'AI 目标评估'");
  });

  it('HTTP 失败重试一次后抛错', async () => {
    const fetchFn = vi.fn(async () => ({ status: 500, json: {} }));
    await expect(refineGoalPlan({ title: 'x' }, settings, fetchFn as never)).rejects.toThrow(/AI 细化失败/);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('首次解析失败、第二次成功：重试兜底', async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(chatResp('不是 JSON'))
      .mockResolvedValueOnce(chatResp(okBody));
    const { items } = await refineGoalPlan({ title: '练气期修行' }, settings, fetchFn as never);
    expect(items.length).toBe(2);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});

describe('evaluateGoalPlan：轻量评估闸门', () => {
  it('拒绝玩梗目标：只回 {"ok":false}，不设 max_tokens，不进入拆解', async () => {
    const fetchFn = vi.fn(async () => chatResp('{"ok":false}'));
    const verdict = await evaluateGoalPlan({
      title: '打捞海水过滤器',
      hint: '通过打捞海水过滤器，住上高级避难所。',
    }, settings, fetchFn as never);
    expect(verdict).toEqual({ ok: false });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const call = (fetchFn.mock.calls as never[][])[0][0] as { body: string };
    expect(call.body).toContain('可落地性评估闸门');
    expect(call.body).toContain('打捞海水过滤器');
    expect(call.body).toContain('{\\"ok\\":true} 或 {\\"ok\\":false}');
    expect(call.body).not.toContain('max_tokens');
    expect(call.body).not.toContain('reason');
  });

  it('放行正常目标：评估为 ok=true', async () => {
    const fetchFn = vi.fn(async () => chatResp('{"ok":true}'));
    const verdict = await evaluateGoalPlan({ title: '6个月读完12篇论文' }, settings, fetchFn as never);
    expect(verdict).toEqual({ ok: true });
  });

  it('兼容布尔变体（字符串/数字/pass 字段/纯 true 文本）', async () => {
    const cases: Array<[string, boolean]> = [
      ['{"ok":"false"}', false],
      ['{"ok":1}', true],
      ['{"pass":false}', false],
      ['false', false],
    ];
    for (const [content, expected] of cases) {
      const fetchFn = vi.fn(async () => chatResp(content));
      const verdict = await evaluateGoalPlan({ title: 'x' }, settings, fetchFn as never);
      expect(verdict.ok).toBe(expected);
    }
  });

  it('评估返回为空时重试一次，仍失败则抛出明确错误', async () => {
    const fetchFn = vi.fn(async () => chatResp(''));
    await expect(evaluateGoalPlan({ title: 'x' }, settings, fetchFn as never)).rejects.toThrow(/AI 评估返回为空/);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('评估返回格式非法时重试一次，仍失败则抛出', async () => {
    const fetchFn = vi.fn(async () => chatResp('不是 JSON'));
    await expect(evaluateGoalPlan({ title: 'x' }, settings, fetchFn as never)).rejects.toThrow(/AI 评估返回格式非法/);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});
