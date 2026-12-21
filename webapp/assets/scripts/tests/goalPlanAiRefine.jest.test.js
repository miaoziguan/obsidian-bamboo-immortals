/**
 * @jest-environment jsdom
 *
 * 目标规划卡「AI 细化」：目标名 → 宿主 AI → 可量化子项回填卡片。
 * 覆盖：空目标名拦截、成功合并（保已有+按名去重）、错误提示、无新增提示。
 */
const { loadModule } = require('./__helpers__/testUtils');
const { dateKeyOf } = loadModule('utils/dateUtils.js', ['dateKeyOf']);

function loadTw() {
  return loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], {
    dateKeyOf,
    FONTS: [], PAPERS: [], MARKET_FONTS: [], MARKET_PAPERS: [],
    Toast: { showToast: jest.fn() },
    ViewportCuller: { setGeom: jest.fn(), applyCardText: () => {} },
    CanvasViewport: { getScale: () => 1 },
    ModeController: { setMode: jest.fn() },
  });
}

function makeCard() {
  const card = document.createElement('div');
  card.className = 'tw-card';
  const textEl = document.createElement('div');
  textEl.className = 'tw-card-text';
  const msg = document.createElement('div');
  msg.className = 'gp-msg';
  textEl.appendChild(msg);
  card.appendChild(textEl);
  document.body.appendChild(card);
  return { card, textEl, msg };
}

function mkCtrl() {
  return {
    _commitGoalPlan: jest.fn(),
    _showScreenMsg: jest.fn(),
    _applyCardText: jest.fn(),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => { document.body.innerHTML = ''; delete window.storageManager; });

describe('TypewriterFeature._aiRefineGoalPlan', () => {
  test('未填目标名 → 提示先填，不发请求', () => {
    const { TypewriterFeature } = loadTw();
    const { card, msg } = makeCard();
    window.storageManager = { aiRefineGoalPlan: jest.fn() };
    const ctrl = mkCtrl();
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, card, { title: '', category: '修行', startDate: '2026-01-01', endDate: '2026-03-01', items: [] });
    expect(window.storageManager.aiRefineGoalPlan).not.toHaveBeenCalled();
    expect(msg.textContent).toContain('请先填完基础信息：目标');
  });

  test('背景给出时长：AI 返回日期建议 → 回写目标级日期范围并提示', async () => {
    const { TypewriterFeature } = loadTw();
    const { card, msg } = makeCard();
    window.storageManager = {
      aiRefineGoalPlan: jest.fn(async () => ({
        ok: true,
        items: [{ name: '读完正文(页)', targetValue: '300', dailyMin: '10' }],
        startDate: '2026-01-01', endDate: '2026-01-31',   // 背景里「花一个月读完」
      })),
    };
    const ctrl = mkCtrl();
    const plan = {
      title: '阅读《科幻世界》杂志', category: '学习', startDate: '2026-01-01', endDate: '2026-12-31',
      hint: '这本书有300页，我打算从今天开始花一个月时间读完', items: [],
    };
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, card, plan);
    await flush();
    const next = ctrl._commitGoalPlan.mock.calls[0][1];
    expect(next.startDate).toBe('2026-01-01');
    expect(next.endDate).toBe('2026-01-31');
    expect(msg.textContent).toContain('已按背景把日期范围调整为 2026-01-01 至 2026-01-31');
  });

  test('AI 未返回日期建议 → 目标级区间保持不变', async () => {
    const { TypewriterFeature } = loadTw();
    const { card } = makeCard();
    window.storageManager = {
      aiRefineGoalPlan: jest.fn(async () => ({ ok: true, items: [{ name: '读完正文(页)' }] })),
    };
    const ctrl = mkCtrl();
    const plan = { title: '阅读', category: '学习', startDate: '2026-01-01', endDate: '2026-12-31', items: [] };
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, card, plan);
    await flush();
    const next = ctrl._commitGoalPlan.mock.calls[0][1];
    expect(next.startDate).toBe('2026-01-01');
    expect(next.endDate).toBe('2026-12-31');
  });

  test('AI 补充透传：用户写的补充要求随请求发给宿主', async () => {
    const { TypewriterFeature } = loadTw();
    const { card } = makeCard();
    window.storageManager = { aiRefineGoalPlan: jest.fn(async () => ({ ok: true, items: [{ name: '论文(篇)', targetValue: '10', dailyMin: '1' }] })) };
    const ctrl = mkCtrl();
    const plan = {
      title: '读科幻杂志', category: '学习', startDate: '2026-01-01', endDate: '2026-12-31',
      hint: '重点读论文，不要时长统计', items: [],
    };
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, card, plan);
    await flush();
    expect(window.storageManager.aiRefineGoalPlan).toHaveBeenCalledWith(expect.objectContaining({
      hint: '重点读论文，不要时长统计',
    }));
  });

  test('基础信息门禁：分类或起点日期没填 → 提示缺什么、不发请求', () => {
    const { TypewriterFeature } = loadTw();
    window.storageManager = { aiRefineGoalPlan: jest.fn() };
    const ctrl = mkCtrl();
    // 缺分类 + 缺起点
    const { card: c1, msg: m1 } = makeCard();
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, c1, { title: '练气', items: [] });
    expect(m1.textContent).toContain('分类');
    expect(m1.textContent).toContain('起点日期');
    // 只缺起点（截图里的场景）
    const { card: c2, msg: m2 } = makeCard();
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, c2, { title: '练气', category: '修行', items: [] });
    expect(m2.textContent).toContain('起点日期');
    expect(m2.textContent).not.toContain('分类');
    expect(window.storageManager.aiRefineGoalPlan).not.toHaveBeenCalled();
  });

  test('许愿式目标：虚构身份/纯金额/暴富 → 不请求 AI，提示拒绝拆解', () => {
    const { TypewriterFeature } = loadTw();
    window.storageManager = { aiRefineGoalPlan: jest.fn() };
    const ctrl = mkCtrl();
    const wishes = [
      { title: '我想成为海贼王' },
      { title: '我要当海贼王', hint: '每天看航海知识' },
      { title: '我想赚100万' },
      { title: '我想赚100万元' },
      { title: '我想一夜暴富' },
      { title: '打捞海水过滤器', hint: '通过打捞海水过滤器，住上高级避难所。' },
      { title: '打捞海水净化器' },
    ];
    wishes.forEach((wish) => {
      const { card, msg } = makeCard();
      TypewriterFeature._aiRefineGoalPlan.call(ctrl, card, {
        title: wish.title, category: '学习', startDate: '2026-12-21', hint: wish.hint || '', items: [],
      });
      expect(msg.textContent).toBe('该目标过于离谱，未通过审核，不建议继续浪费token ');
    });
    expect(window.storageManager.aiRefineGoalPlan).not.toHaveBeenCalled();
  });

  test('正常目标与带具体背景的赚钱目标不被误拦', async () => {
    const { TypewriterFeature } = loadTw();
    window.storageManager = {
      aiRefineGoalPlan: jest.fn(async () => ({ ok: true, items: [{ name: '客户访谈(次)' }] })),
    };
    const ctrl = mkCtrl();
    const { card: c1 } = makeCard();
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, c1, {
      title: '我想成为医生', category: '学习', startDate: '2026-12-21', items: [],
    });
    await flush();
    const { card: c2 } = makeCard();
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, c2, {
      title: '我想赚100万', category: '工作', startDate: '2026-12-21',
      hint: '计划6个月通过老客户转介绍和每周20通电话拿到100万订单', items: [],
    });
    await flush();
    const { card: c3 } = makeCard();
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, c3, {
      title: '通过每周存钱住上大房子', category: '生活', startDate: '2026-12-21',
      hint: '计划每周存500元，先攒首付再看房源', items: [],
    });
    await flush();
    expect(window.storageManager.aiRefineGoalPlan).toHaveBeenCalledTimes(3);
  });

  test('起点已默认今天、终点留空 → 允许 AI 细化，终点由背景或用户补', async () => {
    const { TypewriterFeature } = loadTw();
    const { card, msg } = makeCard();
    window.storageManager = {
      aiRefineGoalPlan: jest.fn(async () => ({ ok: true, items: [{ name: '读完(页)' }] })),
    };
    const ctrl = mkCtrl();
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, card, {
      title: '阅读', category: '学习', startDate: '2026-12-21', endDate: '', items: [],
    });
    await flush();
    expect(window.storageManager.aiRefineGoalPlan).toHaveBeenCalledWith(expect.objectContaining({
      startDate: '2026-12-21', endDate: '',
    }));
    expect(ctrl._commitGoalPlan).toHaveBeenCalledTimes(1);
    expect(msg.textContent).not.toContain('请先填完基础信息');
  });

  test('新建规划卡：起点默认本地今天（按天粒度），终点留空', () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 11, 21, 0, 30).getTime());
    try {
      const { TypewriterFeature } = loadTw();
      const ctrl = { ...mkCtrl(), _spawn: jest.fn() };
      TypewriterFeature._spawnGoalPlanCard.call(ctrl);
      const raw = ctrl._spawn.mock.calls[0][0];
      const plan = JSON.parse(raw.slice('⟦BAMBOO_GOAL_PLAN⟧'.length));
      expect(plan.startDate).toBe('2026-12-21');
      expect(plan.endDate).toBe('');
    } finally {
      jest.useRealTimers();
    }
  });

  test('空卡直接生成：一次点击发请求（existingItems:[]），提交并重渲染', async () => {
    const { TypewriterFeature } = loadTw();
    const { card, msg } = makeCard();
    window.storageManager = {
      aiRefineGoalPlan: jest.fn(async () => ({
        ok: true,
        items: [
          { name: '打坐', targetValue: '90', dailyMin: '30' },
          { name: '读经', targetValue: '81', dailyMin: '1' },
        ],
      })),
    };
    const ctrl = mkCtrl();
    const plan = {
      title: '练气期修行', category: '修行', startDate: '2026-01-01', endDate: '2026-03-01',
      items: [{ name: '', targetValue: '100', dailyMin: '' }],
    };
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, card, plan);
    expect(window.storageManager.aiRefineGoalPlan).toHaveBeenCalledWith({
      title: '练气期修行', category: '修行', startDate: '2026-01-01', endDate: '2026-03-01', hint: '', existingItems: [],
    });
    await flush();
    expect(ctrl._commitGoalPlan).toHaveBeenCalledTimes(1);
    const next = ctrl._commitGoalPlan.mock.calls[0][1];
    expect(next.items.map((i) => i.name)).toEqual(['打坐', '读经']);
    expect(next.items.every((i) => i.origin === 'ai')).toBe(true);
    expect(ctrl._showScreenMsg).toHaveBeenCalled();
    expect(ctrl._applyCardText).toHaveBeenCalledTimes(1);
    expect(msg.textContent).toContain('AI 已细化出 2 个子项');
  });

  test('AI 返回错误 → 显示错误，不提交', async () => {
    const { TypewriterFeature } = loadTw();
    const { card, msg } = makeCard();
    window.storageManager = { aiRefineGoalPlan: jest.fn(async () => ({ ok: false, error: '未配置 AI API Key' })) };
    const ctrl = mkCtrl();
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, card, { title: '练气', category: '修行', startDate: '2026-01-01', endDate: '2026-03-01', items: [] });
    await flush();
    expect(ctrl._commitGoalPlan).not.toHaveBeenCalled();
    expect(msg.textContent).toBe('未配置 AI API Key');
  });

  test('有子项时首次点击只武装确认，不发请求、不提交', async () => {
    const { TypewriterFeature } = loadTw();
    const { card, msg } = makeCard();
    window.storageManager = { aiRefineGoalPlan: jest.fn(async () => ({ ok: true, items: [{ name: '新方案' }] })) };
    const ctrl = mkCtrl();
    const plan = { title: '练气', category: '修行', startDate: '2026-01-01', endDate: '2026-03-01', items: [{ name: '已有项', origin: 'manual' }] };
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, card, plan);
    await flush();
    expect(window.storageManager.aiRefineGoalPlan).not.toHaveBeenCalled();
    expect(ctrl._commitGoalPlan).not.toHaveBeenCalled();
    expect(card._aiRefineArmed).toBe(true);
    expect(msg.textContent).toContain('确认复盘并重新生成');
  });

  test('重新细化（二次点击）：带已有子项复盘；替换 ai 项、保留 manual 项、同名跳过', async () => {
    const { TypewriterFeature } = loadTw();
    const { card, msg } = makeCard();
    window.storageManager = {
      aiRefineGoalPlan: jest.fn(async () => ({
        ok: true,
        items: [
          { name: '新AI项', targetValue: '90', dailyMin: '30' },
          { name: '手动项', targetValue: '10', dailyMin: '1' },   // 与 manual 同名 → 跳过
        ],
      })),
    };
    const ctrl = { ...mkCtrl(), _undoStack: { push: jest.fn() } };
    const plan = {
      title: '练气', category: '修行', startDate: '2026-01-01', endDate: '2026-03-01',
      items: [
        { name: '旧AI项', targetValue: '50', dailyMin: '5', origin: 'ai' },
        { name: '手动项', targetValue: '8', dailyMin: '2', origin: 'manual' },
        { name: '', targetValue: '100', dailyMin: '' },
      ],
    };
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, card, plan);   // 首次：确认
    TypewriterFeature._aiRefineGoalPlan.call(ctrl, card, plan);   // 二次：执行
    await flush();
    expect(window.storageManager.aiRefineGoalPlan).toHaveBeenCalledWith({
      title: '练气', category: '修行', startDate: '2026-01-01', endDate: '2026-03-01',
      existingItems: [
        { name: '旧AI项', dailyMin: '5', targetValue: '50' },
        { name: '手动项', dailyMin: '2', targetValue: '8' },
      ],
      hint: '',
    });
    expect(ctrl._undoStack.push).toHaveBeenCalledTimes(1);        // 批量替换单独留撤销快照
    const next = ctrl._commitGoalPlan.mock.calls[0][1];
    expect(next.items.map((i) => i.name)).toEqual(['手动项', '新AI项']);
    expect(next.items[0]).toMatchObject({ origin: 'manual', targetValue: '8' });
    expect(next.items[1]).toMatchObject({ origin: 'ai', targetValue: '90' });
    expect(msg.textContent).toContain('已复盘重新生成 1 项，保留 1 项手动');
    expect(msg.textContent).toContain('目标板块内容需重新发送');
  });
});

describe('规划卡「转为便签」→ 目标专属便签（只读格式便签，_graduateGoalPlanCard）', () => {
  test('模型保留结构化数据（graduated:true）；切到专属便签身份并清宽度手柄；按便签重渲染', () => {
    const { TypewriterFeature } = loadTw();
    const { card, textEl } = makeCard();
    card.dataset.id = 'gp1';
    card.dataset.level = 'p';
    card.setAttribute('data-tw-goalplan', '1');
    card.dataset.paperW = '1.400';
    card.style.setProperty('--tw-paper-w', '1.4');
    textEl.dataset.twGoalplan = '1';
    textEl.dataset.twRich = '1';
    textEl._goalPlan = { title: 'x' };
    const handle = document.createElement('div');
    handle.className = 'tw-card-width';
    card.appendChild(handle);

    const ctrl = {
      _notes: [{ id: 'gp1', level: 'p', paper: 'plain', paperW: 1.4, text: '⟦BAMBOO_GOAL_PLAN⟧{"title":"x"}' }],
      _applyCardText: jest.fn(),
      _measureCard: jest.fn(),
      _scheduleSave: jest.fn(),
      _showScreenMsg: jest.fn(),
    };
    const plan = {
      v: 1, title: '练气期修行', category: '修行', priority: 'medium',
      startDate: '2026-01-01', endDate: '2026-03-01',
      items: [
        { name: '每日打坐 30 分钟', targetValue: '90', dailyMin: '30' },
        { name: '诵读《道德经》', targetValue: '81', dailyMin: '1' },
      ],
    };
    TypewriterFeature._graduateGoalPlanCard.call(ctrl, card, plan);

    // 模型：结构化数据保留（同一份 JSON + graduated:true），宽度倍率归 1
    const note = ctrl._notes[0];
    expect(note.text.indexOf('⟦BAMBOO_GOAL_PLAN⟧')).toBe(0);
    const saved = JSON.parse(note.text.slice('⟦BAMBOO_GOAL_PLAN⟧'.length));
    expect(saved.graduated).toBe(true);
    expect(saved.title).toBe('练气期修行');
    expect(saved.items.length).toBe(2);
    expect(note.paperW).toBe(1);

    // 卡片：从规划卡身份切到专属便签身份；宽度手柄（规划卡专用）移除
    expect(card.getAttribute('data-tw-goalplan')).toBeNull();
    expect(card.getAttribute('data-tw-goalnote')).toBe('1');
    expect(card.querySelector('.tw-card-width')).toBeNull();
    expect(card.dataset.paperW).toBe('1');
    expect(card.style.getPropertyValue('--tw-paper-w')).toBe('');
    expect(textEl.dataset.twGoalplan).toBeUndefined();
    expect(textEl._goalPlan).toBeNull();

    // 按专属便签重渲染（graduated 文本）+ 量几何 + 落盘 + 提示
    expect(ctrl._applyCardText).toHaveBeenCalledTimes(1);
    expect(ctrl._applyCardText.mock.calls[0][1]).toMatchObject({ level: 'p' });
    expect(ctrl._applyCardText.mock.calls[0][1].text.indexOf('⟦BAMBOO_GOAL_PLAN⟧')).toBe(0);
    expect(ctrl._applyCardText.mock.calls[0][1].text).toContain('"graduated":true');
    expect(ctrl._measureCard).toHaveBeenCalledWith(card);
    expect(ctrl._scheduleSave).toHaveBeenCalledTimes(1);
    expect(ctrl._showScreenMsg).toHaveBeenCalled();
  });

  test('渲染专属便签：只读格式（无输入控件/无规划按钮），带目标/子项内容', () => {
    const { renderCardText } = loadModule('services/ViewportCuller.js', ['renderCardText']);
    const card = document.createElement('div');
    card.className = 'tw-card';
    const text = document.createElement('div');
    text.className = 'tw-card-text';
    card.appendChild(text);
    document.body.appendChild(card);
    const gradPlan = {
      v: 1, title: '练气期修行', category: '修行', priority: 'medium',
      startDate: '2026-01-01', endDate: '2026-03-01', synced: true, graduated: true,
      items: [
        { name: '每日打坐 30 分钟', targetValue: '90', dailyMin: '30' },
        { name: '诵读《道德经》', targetValue: '81', dailyMin: '1' },
      ],
    };
    renderCardText(text, { text: '⟦BAMBOO_GOAL_PLAN⟧' + JSON.stringify(gradPlan), level: 'p', paper: 'plain' });
    // 身份：专属便签，不再是规划卡
    expect(card.getAttribute('data-tw-goalnote')).toBe('1');
    expect(card.getAttribute('data-tw-goalplan')).toBeNull();
    expect(text.dataset.twGoalnote).toBe('1');
    expect(text.dataset.twGoalplan).toBeUndefined();
    // 只读：没有任何输入控件/按钮（AI 细化、同步、添加/删除子项、日期弹窗、日期 chip 都不存在）
    expect(text.querySelectorAll('input, select, textarea, button').length).toBe(0);
    // 格式内容在
    expect(text.querySelector('.gp-readonly')).not.toBeNull();
    expect(text.querySelectorAll('.gp-item').length).toBe(2);
    expect(text.textContent).toContain('练气期修行');
    expect(text.textContent).toContain('每日打坐 30 分钟');
    expect(text.textContent).toContain('2026-01-01 至 2026-03-01');
    // 标题用目标具体事件（不是通用「目标规划」），且不再重复出现「目标」字段行
    expect(text.querySelector('.gp-head .title').textContent).toBe('练气期修行');
    const labs = Array.from(text.querySelectorAll('.gp-fields .lab')).map((n) => n.textContent);
    expect(labs).toContain('分类');
    expect(labs).not.toContain('目标');   // 标题已是目标名，不再重复「目标」字段行
  });

  test('标题缺省时回退「目标」', () => {
    const { renderCardText } = loadModule('services/ViewportCuller.js', ['renderCardText']);
    const card = document.createElement('div');
    card.className = 'tw-card';
    const text = document.createElement('div');
    text.className = 'tw-card-text';
    card.appendChild(text);
    document.body.appendChild(card);
    const plan = { v: 1, title: '', category: '修行', priority: 'medium', graduated: true, items: [] };
    renderCardText(text, { text: '⟦BAMBOO_GOAL_PLAN⟧' + JSON.stringify(plan), level: 'p', paper: 'plain' });
    expect(text.querySelector('.gp-head .title').textContent).toBe('目标');
  });

  test('_syncGoalPlan 成功后不自动转为专属便签：保留规划卡（synced=true），由用户自行决定', async () => {
    const { TypewriterFeature } = loadTw();
    const { card, textEl } = makeCard();
    card.dataset.id = 'gp2';
    window.storageManager = { createGoalFromPlan: jest.fn(async () => ({ ok: true })) };
    const ctrl = {
      _notes: [{ id: 'gp2', level: 'p', paper: 'plain', paperW: 1, text: '⟦BAMBOO_GOAL_PLAN⟧{}' }],
      _graduateGoalPlanCard: jest.fn(),
      _commitGoalPlan: jest.fn(),
      _showScreenMsg: jest.fn(),
      _applyCardText: jest.fn(),
    };
    TypewriterFeature._syncGoalPlan.call(ctrl, card, {
      title: '练气期修行', priority: 'medium', items: [{ name: '打坐', targetValue: '90', dailyMin: '30' }],
    });
    await flush();
    // 不自动转便签（不可逆操作必须由用户点「转为便签」）
    expect(ctrl._graduateGoalPlanCard).not.toHaveBeenCalled();
    // 保留规划卡：提交 synced=true 并重绘（露出「重新发送」+「转为便签」两个按钮）
    expect(ctrl._commitGoalPlan).toHaveBeenCalledTimes(1);
    expect(ctrl._commitGoalPlan.mock.calls[0][1].synced).toBe(true);
    expect(ctrl._applyCardText).toHaveBeenCalledTimes(1);
  });

  test('已同步的规划卡渲染出「转为便签」按钮，点击派发 gpgraduate', () => {
    const { renderCardText } = loadModule('services/ViewportCuller.js', ['renderCardText']);
    const card = document.createElement('div');
    card.className = 'tw-card';
    const text = document.createElement('div');
    text.className = 'tw-card-text';
    card.appendChild(text);
    document.body.appendChild(card);
    const syncedPlan = {
      v: 1, title: '练气期修行', category: '修行', priority: 'medium',
      startDate: '2026-01-01', endDate: '2026-03-01', synced: true,
      items: [{ name: '打坐', targetValue: '90', dailyMin: '30' }],
    };
    renderCardText(text, { text: '⟦BAMBOO_GOAL_PLAN⟧' + JSON.stringify(syncedPlan), level: 'p', paper: 'plain' });
    const btns = text.querySelectorAll('.gp-actions button');
    expect(btns.length).toBe(2);
    expect(btns[0].textContent).toContain('重新发送');
    const grad = Array.from(btns).find((b) => b.textContent.includes('转为便签'));
    expect(grad).toBeTruthy();
    let fired = 0;
    text.addEventListener('gpgraduate', () => { fired++; });
    grad.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    expect(fired).toBe(1);
  });
});
