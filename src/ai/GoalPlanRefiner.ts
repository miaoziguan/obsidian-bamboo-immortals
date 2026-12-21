/**
 * 「AI 细化」：把目标规划卡里的一句目标名交给 AI，拆解为可量化子项。
 *
 * 复用 MarkdownPlanner 的 AI 基建（chat/completions、extractChatText、parseGoals）与
 * GoalCardValidator.validateGoals 的归一；输出只保留规划卡有的字段：
 * name / targetValue / dailyMin（与产品目标板块字段对齐）。
 *
 * 与规划台（PlanEditorView）的完整流程不同：这里不跳视图、不写库，只把 AI 结果
 * 原路回给 webapp 卡片，由用户在卡上确认/修改后再点「发送到目标板块」。
 */
import {
  AI_TEMPERATURE,
  extractChatText,
  obsidianRequestFetch,
  parseGoals,
  type AiFetchFn,
  type AiResponse,
} from './MarkdownPlanner';
import { validateGoals } from './GoalCardValidator';

export interface GoalPlanRefineInput {
  title: string;
  category?: string;
  startDate?: string;
  endDate?: string;
  /** 用户在规划卡上写的补充要求（偏好 / 排除 / 背景），AI 细化时优先参考 */
  hint?: string;
  /** 已有子项：非空时进入「复盘重规划」模式，AI 据此给出改进方案而非重复生成 */
  existingItems?: Array<{ name: string; dailyMin?: string; targetValue?: string }>;
}

export interface GoalPlanRefinedItem {
  name: string;
  targetValue: string;
  dailyMin: string;
}

/** AI 细化结果：子项 + 可选的目标级日期建议（背景里给出明确时长时回写） */
export interface GoalPlanRefineResult {
  items: GoalPlanRefinedItem[];
  startDate?: string;
  endDate?: string;
}

/** AI 前置评估结果：只有 ok=true 才允许进入真正拆解（省 token）。 */
export interface GoalPlanEvaluationResult {
  ok: boolean;
}

export interface GoalPlanRefineSettings {
  aiApiKey: string;
  aiBaseUrl: string;
  aiModel: string;
}

// 轻量评估闸门：只判断目标是否值得进入细化，绝不拆子项。
// 目的是用一次极短调用挡住玩梗/虚构/纯许愿，避免为此付完整拆解的 token。
const EVALUATION_SYSTEM_PROMPT = `你是目标规划的“可落地性评估闸门”。只评估，不拆解、不写子项、不给建议。

# 判定标准
- ok=true：现实目标，且存在可量化、可日推进的路径；背景即使简略也放行。
- ok=false：玩梗、虚构身份、纯许愿、无可执行路径、自指循环、只有金额或身份没有路径。
- 典型拒绝：打捞海水过滤器→住上高级避难所；成为海贼王；我想赚100万但没有路径；一夜暴富。
- 典型放行：6个月读完12篇论文；每周存500元攒首付；3个月完成一个插件的最小版本。
- 拿不准时按“可量化路径是否存在”判断，不要因为目标大就拒绝。

# 输出格式（只输出一个 JSON 对象，不要解释、不要理由、不要 markdown 围栏）
{"ok":true} 或 {"ok":false}`;

function buildEvaluationContent(input: GoalPlanRefineInput): string {
  const lines = [`目标名称：${input.title}`];
  if (input.category && input.category.trim()) lines.push(`分类：${input.category.trim()}`);
  if (input.startDate || input.endDate) lines.push(`周期：${input.startDate || '未定'} 至 ${input.endDate || '未定'}`);
  const hint = String(input.hint || '').trim();
  if (hint) lines.push(`背景：${hint}`);
  const existing = Array.isArray(input.existingItems) ? input.existingItems.filter((it) => it && String(it.name || '').trim()).length : 0;
  if (existing) lines.push(`已有子项：${existing} 项（说明用户已在推进，不要仅因目标宏大就拒绝）`);
  return lines.join('\n');
}

const SYSTEM_PROMPT = `你是目标规划助手，服务个人目标管理。用户给一个目标名称，请基于「该目标的最佳实践」把它拆成可量化、可执行的子项。

# 核心维度：该目标的最佳实践（最重要）
不要套模板，也不要堆砌相关词。拆解前先想清楚三件事：
1. 目标特性：这个目标是什么？属于什么领域、要实现什么、有哪些约束（周期、频率、总量、可投入时间）？
2. 该目标的最佳实践：在这个领域里，公认「要达成它、必须做对哪些关键事」？子项必须出自这些关键动作或指标，而不是泛泛的相关任务。
   · 健身/减重 → 热量缺口（饮食控制）+ 力量/有氧训练 + 恢复作息
   · 学习/备考/技能 → 主动回忆（做题）+ 间隔重复 + 输出应用
   · 写作/创作 → 阶段推进（大纲→初稿→修订→发布），按阶段的可数产出推进
   · 项目交付 → 可交付的里程碑 / 最小可行增量
   · 习惯养成 → 最小可行量 + 固定触发锚点 + 连续性
   · 财务储蓄 → 固定储蓄率/存额 + 支出上限
   · 其他领域 → 该领域公认的有效做法；不确定就先说明假设，再用通用拆法（总量 ÷ 可用时长）
3. 把最佳实践落成「今天做多少」的子项，并在 reason 里写明依据（采用哪条最佳实践 / 为什么这样拆），让用户可核验。

# 子项要求
- 可量化：每个子项都要能回答「今天做多少」——name 带可数维度（如 每天刷题(道)），dailyMin 是纯数字（不带单位）。
- 直接服务目标、不跑题；拒绝「努力/坚持/保持/提升」等无法核验的抽象词，改写成可数行为。
- 2-6 条，少而准，不凑数。
- 有周期/总量时用「总量 ÷ 可用天数」反推每日量（保守取值）；无法推断时按常识给保守值，别留空。
- 频率/周期不进 name，也不写进任何字段：name 表达动作，dailyMin 表达每日量，日期段由目标区间决定。

# 产品意图（先理解，再拆）
目标子项的本质是「每天推进的可数动作」：dailyMin 回答「今天做多少」，targetValue 回答「总共做多少」，
两者都是纯数字，驱动今日任务与进度。因此：
- name 是**动作本身**，不是排期字段 —— 必须禁止「每天/每日/每两天/每周/每月/每 N 天」等一切频率/周期词。
  · 正例（可数产出物/次数）：「git 提交(次)」「发布小版本(个)」「测试用例(个)」「代码评审(次)」「技术笔记(条)」
  · 反例（频率词）：「每天 git 提交」「每 7 天发布小版本」「每周代码评审」
- **禁止时长类指标**：name 含「时长/耗时/时间(分钟/小时)」这类计量（如「编码实现时长(分钟)」「阅读时长(小时)」）
  一律不许产出。理由：时长要用户精确计时、频繁手动记录，执行成本高、易失真，作为目标层级的量化指标是形式主义。
  必须改写成**可数产出物或次数**：「编码实现时长(分钟)」→「完成编码任务(个)」或「git 提交(次)」；
  「阅读时长(小时)」→「读完章节(节)」或「读书笔记(条)」。
- 周期动作不拆成日进度：无法每日推进的事（如「每周发布一次」）要么改写成可日推进的动作
  （如「推进发布准备(项)」），要么不产出 —— 禁止折算成 0.14 这类分数（每天做不到 0.14 个）。
- 单位可留在 name 的括号里（如「(个)」「(次)」「(条)」），表示 dailyMin 的计量单位；
  频率与时长绝不可进 name。

# 字段格式（三个字段都是字符串，targetValue/dailyMin 内容必须是纯数字）
- name：子项动作名（带可数单位括号可，禁止频率/周期词，禁止「时长/耗时/时间(分钟/小时)」类指标）。
- targetValue：总目标量，纯数字（如 "90"、"100"）。禁止「每天 4」「每两天 1」「约 30 页」这类带文字的值。
- dailyMin：每日推进量，纯数字且能执行（如 "30"、"1"），禁止 "0.14" 这类分数。
- reason：一句话依据（采用哪条最佳实践 / 为什么这样拆）。

# 背景里的日期信息（重要）
用户补充的「背景」如果给出明确时长或起止（如「花一个月读完」「从今天开始三个月」），
且与目标当前周期矛盾 —— 必须在输出里同时给出**建议的目标级日期范围**（startDate/endDate，YYYY-MM-DD），
按背景表述推算（「从今天开始」以 user 消息里的今天为起点）。不要只把时长折算进 dailyMin 而留下旧周期。
没有明确日期信息时，不要输出 startDate/endDate（保持目标当前区间不变）。

# 输出格式（严格 JSON，不要解释、不要 markdown 围栏）
{"goals":[{"title":"<目标名>","startDate":"YYYY-MM-DD 或留空","endDate":"YYYY-MM-DD 或留空","items":[{"name":"...","targetValue":"...","dailyMin":"...","reason":"..."}]}]}
- 每条子项都必须能回答「今天要做多少」。`;

function buildUserContent(input: GoalPlanRefineInput): string {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const lines = [`今天是 ${today}。`, `目标名称：${input.title}`];
  if (input.category && input.category.trim()) lines.push(`分类：${input.category.trim()}`);
  if (input.startDate || input.endDate) {
    lines.push(`周期：${input.startDate || '未定'} 至 ${input.endDate || '未定'}`);
  }
  const hint = String(input.hint || '').trim();
  if (hint) {
    lines.push('');
    lines.push('用户补充要求（最高优先级，拆子项时必须遵守）：');
    lines.push(hint);
  }
  const existing = Array.isArray(input.existingItems) ? input.existingItems.filter((it) => it && String(it.name || '').trim()) : [];
  if (existing.length) {
    lines.push('');
    lines.push(`已有方案（${existing.length} 项，供复盘）：`);
    existing.forEach((it, i) => {
      const bits = [`${i + 1}. ${String(it.name).trim()}`];
      if (it.dailyMin) bits.push(`dailyMin=${it.dailyMin}`);
      if (it.targetValue) bits.push(`targetValue=${it.targetValue}`);
      lines.push(bits.join('｜'));
    });
    lines.push('这是【重新细化】：请复盘上面已有的拆解，找出重复、不可日推进、跑题或量化不清的子项，给出改进版新方案。');
    lines.push('要求：避开语义重复；改进粒度（太碎合并、太粗细化）；子项名禁频率词；targetValue/dailyMin 纯数字。');
  } else {
    lines.push('请按方法论细化出子项。');
  }
  return lines.join('\n');
}

/** 从模型回执的字段值里抽出数值字符串：纯数字原样，含文字时取最后一段数字
 *  （「每天 4」→「4」、「每两天 1」→「1」、「每周 1」→「1」、「约 30 页」→「30」）。
 *  取最后一段是因为频率修饰在前、目标量在后；取前缀会把「每两天 1」误读成 21。 */
function numericOnly(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const t = raw.trim();
  if (!t) return '';
  const nums = t.match(/\d+(?:\.\d+)?/g);
  return nums && nums.length ? nums[nums.length - 1] : '';
}

/** 解析 AI 文本 → 子项 + 可选的目标级日期建议（空名称项丢弃）。
 *  注：parseGoals 会把缺名项补成「子项N」，故先按名称预过滤再交给 parseGoals。 */
function parseRefinedItems(text: string): GoalPlanRefineResult {
  let raw = text;
  try {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const obj = JSON.parse(text.slice(start, end + 1)) as {
        goals?: Array<{ items?: Array<Record<string, unknown>> }>;
      };
      const first = obj && Array.isArray(obj.goals) ? obj.goals[0] : undefined;
      if (first && Array.isArray(first.items)) {
        first.items = first.items
          .filter((it) => it && String(it.name || '').trim())
          .map((it) => ({
            ...it,
            // 模型不遵守「纯数字」时兜底：提取最后一段数字（「每两天 1」→ 1，而非误取 2）
            targetValue: numericOnly(it.targetValue),
            dailyMin: numericOnly(it.dailyMin),
          }));
        raw = JSON.stringify(obj);
      }
    }
  } catch { /* 结构非法 → 交给 parseGoals 抛错做重试 */ }
  const goals = validateGoals(parseGoals(raw));
  const goal = goals[0] || {};
  const items = (goal.items || [])
    .map((it) => ({
      name: String(it.name || '').trim(),
      targetValue: String(it.targetValue || '').trim(),
      dailyMin: String(it.dailyMin || '').trim(),
    }))
    .filter((it) => it.name);
  return {
    items,
    startDate: /^\d{4}-\d{2}-\d{2}$/.test(String(goal.startDate || '')) ? String(goal.startDate) : undefined,
    endDate: /^\d{4}-\d{2}-\d{2}$/.test(String(goal.endDate || '')) ? String(goal.endDate) : undefined,
  };
}

/** 统一 chat/completions 调用：两阶段共用，避免超时/重试口径漂移。 */
async function callAiChat(
  settings: GoalPlanRefineSettings,
  fetchFn: AiFetchFn,
  system: string,
  user: string,
  temperature: number,
  maxTokens?: number,
): Promise<AiResponse> {
  const url = `${settings.aiBaseUrl.replace(/\/+$/, '')}/chat/completions`;
  const resp = await fetchFn({
    url,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.aiApiKey}`,
    },
    body: JSON.stringify({
      model: settings.aiModel,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      response_format: { type: 'json_object' },
      temperature,
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
    }),
  });
  if (resp.status < 200 || resp.status >= 300) {
    throw new Error(`AI 服务返回 HTTP ${resp.status}`);
  }
  return resp;
}

/** Obsidian requestUrl 不支持 signal，统一用 Promise.race 做硬超时。 */
async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  const setTimer = typeof window !== 'undefined' && typeof window.setTimeout === 'function'
    ? window.setTimeout.bind(window) as typeof globalThis.setTimeout
    : globalThis.setTimeout;
  const clearTimer = typeof window !== 'undefined' && typeof window.clearTimeout === 'function'
    ? window.clearTimeout.bind(window) as typeof globalThis.clearTimeout
    : globalThis.clearTimeout;
  let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimer(() => reject(new Error(`${label}超时（${ms / 1000}s）`)), ms);
  });
  try { return await Promise.race([p, timeout]); }
  finally { if (timer !== undefined) clearTimer(timer); }
}

function parseEvaluation(text: string): GoalPlanEvaluationResult {
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new Error('AI 评估返回为空');
  // 兼容个别模型直接吐出 true/false 文本，不因包装差异误判为格式非法
  if (/^true$/i.test(trimmed)) return { ok: true };
  if (/^false$/i.test(trimmed)) return { ok: false };
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('AI 评估返回格式非法');
  let obj: { ok?: unknown; pass?: unknown };
  try {
    obj = JSON.parse(trimmed.slice(start, end + 1)) as { ok?: unknown; pass?: unknown };
  } catch {
    throw new Error('AI 评估返回格式非法');
  }
  const raw = obj.ok !== undefined ? obj.ok : obj.pass;
  if (typeof raw === 'boolean') return { ok: raw };
  if (typeof raw === 'string' && /^(true|false)$/i.test(raw.trim())) return { ok: raw.trim().toLowerCase() === 'true' };
  if (raw === 1 || raw === 0) return { ok: raw === 1 };
  throw new Error('AI 评估返回格式非法');
}

/**
 * 两段式第一步：轻量评估目标是否可落地。失败重试一次；任何异常都 fail-closed，
 * 不允许绕过评估直接进入细化。
 */
export async function evaluateGoalPlan(
  input: GoalPlanRefineInput,
  settings: GoalPlanRefineSettings,
  fetchFn: AiFetchFn = obsidianRequestFetch,
): Promise<GoalPlanEvaluationResult> {
  const run = async () => parseEvaluation(extractChatText(
    await withTimeout(
      callAiChat(settings, fetchFn, EVALUATION_SYSTEM_PROMPT, buildEvaluationContent(input), 0),
      20000,
      'AI 目标评估',
    ),
  ));
  try {
    return await run();
  } catch (first) {
    try {
      return await run();
    } catch {
      throw new Error(
        `AI 目标评估失败：${first instanceof Error ? first.message : '无法解析返回结果'}`,
      );
    }
  }
}

/**
 * 两段式第二步：评估通过后，调 AI 细化目标 → 可量化子项。失败重试一次。
 */
export async function refineGoalPlan(
  input: GoalPlanRefineInput,
  settings: GoalPlanRefineSettings,
  fetchFn: AiFetchFn = obsidianRequestFetch,
): Promise<GoalPlanRefineResult> {
  const run = async () => parseRefinedItems(extractChatText(
    await withTimeout(
      callAiChat(settings, fetchFn, SYSTEM_PROMPT, buildUserContent(input), AI_TEMPERATURE),
      80000,
      'AI 细化请求',
    ),
  ));
  try {
    return await run();
  } catch (first) {
    try {
      return await run();
    } catch {
      throw new Error(
        `AI 细化失败：${first instanceof Error ? first.message : '无法解析返回结果'}`,
      );
    }
  }
}
