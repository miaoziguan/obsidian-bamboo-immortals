/**
 * @jest-environment jsdom
 *
 * 目标规划卡（v9 定稿）：字段对齐产品 UI、两层分级、日期快捷面板、标记解析、编辑保护。
 */
const { loadModule } = require('./__helpers__/testUtils');

loadModule('handlers/features/twConfig.js', []);
global.MindmapFeature = { isActive: () => false };
global.getStyleMount = () => document.head;

const { dateKeyOf } = loadModule('utils/dateUtils.js', ['dateKeyOf']);
const { renderCardText, serializeRichText } = loadModule(
  'services/ViewportCuller.js',
  ['renderCardText', 'serializeRichText'],
  { dateKeyOf },
);
const { CardInteractions } = loadModule('handlers/features/CardInteractions.js', ['CardInteractions']);

const MARK = '⟦BAMBOO_GOAL_PLAN⟧';
const PLAN = {
  v: 1, title: '练气期修行', category: '修行',
  startDate: '2026-01-01', endDate: '2026-03-01', priority: 'medium',
  synced: false,
  items: [
    { name: '每日打坐 30 分钟', targetValue: '90', dailyMin: '30', startDate: '2026-01-01', endDate: '2026-03-01' },
    { name: '诵读《道德经》', targetValue: '81', dailyMin: '1', startDate: '', endDate: '' },
  ],
};
const encoded = (p) => MARK + JSON.stringify(p || PLAN);

function mkCard() {
  const card = document.createElement('div');
  card.className = 'tw-card';
  card.dataset.id = 'gp1';
  card.dataset.paper = 'plain';
  const text = document.createElement('div');
  text.className = 'tw-card-text';
  card.appendChild(text);
  document.body.appendChild(card);
  return { card, text };
}

afterEach(() => { document.body.innerHTML = ''; });

describe('规划卡渲染（v9：字段对齐产品 UI）', () => {
  test('识别标记、设 data-tw-goalplan，抬头只有「目标规划」无状态标签', () => {
    const { card, text } = mkCard();
    renderCardText(text, { text: encoded(), level: 'p', paper: 'plain' });
    expect(card.getAttribute('data-tw-goalplan')).toBe('1');
    expect(text.dataset.twGoalplan).toBe('1');
    expect(text.querySelector('.gp-head .title').textContent).toBe('目标规划助手卡');
    expect(text.querySelector('.gp-head .tag')).toBeNull();
  });

  test('AI 细化在途：重绘时按钮保持「正在处理」且禁用', () => {
    const { card, text } = mkCard();
    card._aiRefineBusy = true;
    renderCardText(text, { text: encoded(), level: 'p', paper: 'plain' });
    const btn = text.querySelector('.gp-ai-inline');
    expect(btn.textContent).toBe('正在处理');
    expect(btn.disabled).toBe(true);
  });

  test('目标层字段：目标/分类/优先级/日期范围，无产品没有的字段', () => {
    const { text } = mkCard();
    renderCardText(text, { text: encoded(), level: 'p', paper: 'plain' });
    expect(text.querySelector('input[data-gp-key="title"]').value).toBe('练气期修行');
    expect(text.querySelector('input[data-gp-key="category"]').value).toBe('修行');
    expect(text.querySelector('select[data-gp-key="priority"]').value).toBe('medium');
    // 目标层「日期范围」直接摊开从/至两个 date 输入，不再弹窗筛选
    const dateInputs = text.querySelectorAll('.gp-field .date-val input[type="date"]');
    expect(dateInputs.length).toBe(2);
    expect(dateInputs[0].value).toBe('2026-01-01');
    expect(dateInputs[1].value).toBe('2026-03-01');
    expect(text.querySelector('.gp-field .lab').textContent).toBe('目标');
    expect(text.querySelector('[data-gp-key="taskDayType"]')).toBeNull();
    expect(text.querySelector('[data-gp-key="currentValue"]')).toBeNull();
    expect(text.querySelector('[data-gp-key="startValue"]')).toBeNull();
  });

  test('子项两层：主行=名称+总目标，次行=每日+日期（中文「至」）', () => {
    const { text } = mkCard();
    renderCardText(text, { text: encoded(), level: 'p', paper: 'plain' });
    const items = text.querySelectorAll('.gp-item');
    expect(items.length).toBe(2);
    expect(items[0].querySelector('.gp-item-core .name').value).toBe('每日打坐 30 分钟');
    expect(items[0].querySelector('.gp-item-core .goal input').value).toBe('90');
    expect(items[0].querySelector('.gp-item-core .goal .k').textContent).toBe('总目标');
    expect(items[0].querySelector('.gp-chip input[data-gp-key="dailyMin"]').value).toBe('30');
    const itemDates = items[0].querySelectorAll('.gp-chip.date input[type="date"]');
    expect(itemDates.length).toBe(2);
    expect(itemDates[0].value).toBe('2026-01-01');
    expect(itemDates[1].value).toBe('2026-03-01');
    // 子项日期前有「日期范围」文案
    expect(items[0].querySelector('.gp-chip.date .k').textContent).toBe('日期范围');
    // 子项自己没设日期 → 继承目标级日期范围
    const inherited = items[1].querySelectorAll('.gp-chip.date input[type="date"]');
    expect(inherited[0].value).toBe('2026-01-01');
    expect(inherited[1].value).toBe('2026-03-01');
  });


  test('子项手动设置的日期优先于目标级日期范围', () => {
    const { text } = mkCard();
    const p = {
      ...PLAN,
      startDate: '2026-01-01', endDate: '2026-03-01',
      items: [{ name: '手动日期的子项', targetValue: '10', dailyMin: '1', startDate: '2026-02-02', endDate: '2026-02-20' }],
    };
    renderCardText(text, { text: MARK + JSON.stringify(p), level: 'p', paper: 'plain' });
    const manual = text.querySelectorAll('.gp-item .gp-chip.date input[type="date"]');
    expect(manual[0].value).toBe('2026-02-02');
    expect(manual[1].value).toBe('2026-02-20');
  });

  test('日期范围无弹窗无快捷筛选：只有内联从/至输入', () => {
    const { text } = mkCard();
    renderCardText(text, { text: encoded(), level: 'p', paper: 'plain' });
    expect(text.querySelector('.gp-date-pop')).toBeNull();
    expect(text.querySelector('.gp-date-hint')).toBeNull();
    expect(text.querySelector('.quick')).toBeNull();
    expect(text.querySelector('.done')).toBeNull();
    expect(text.querySelectorAll('.gp-field .date-val input[type="date"]').length).toBe(2);
  });

  test('内联日期直接改值 → 回写 plan；目标级提交后子项继承新区间', () => {
    const { text } = mkCard();
    renderCardText(text, { text: encoded(), level: 'p', paper: 'plain' });
    let fired = 0;
    text.addEventListener('gpchange', () => { fired++; });
    const start = text.querySelector('.gp-field .date-val input[data-gp-key="startDate"]');
    start.value = '2026-02-01';
    start.dispatchEvent(new window.Event('input', { bubbles: true }));
    expect(fired).toBe(1);
    expect(text._goalPlan.startDate).toBe('2026-02-01');
    start.dispatchEvent(new window.Event('change', { bubbles: true }));
    // 第一条子项自己有日期，不该被覆盖；第二条空日期子项才继承新的目标起点
    const items = text.querySelectorAll('.gp-item');
    expect(items[0].querySelector('.gp-chip.date input[type="date"]').value).toBe('2026-01-01');
    expect(items[1].querySelector('.gp-chip.date input[type="date"]').value).toBe('2026-02-01');
  });

  test('普通文本不受影响', () => {
    const { card, text } = mkCard();
    renderCardText(text, { text: '普通便签', level: 'p', paper: 'plain' });
    expect(card.getAttribute('data-tw-goalplan')).toBeNull();
    expect(text.textContent).toBe('普通便签');
  });
});

describe('规划卡回写与编辑保护', () => {
  test('改标题 → 更新 _goalPlan 并派发 gpchange', () => {
    const { text } = mkCard();
    renderCardText(text, { text: encoded(), level: 'p', paper: 'plain' });
    let fired = 0;
    text.addEventListener('gpchange', () => { fired++; });
    const input = text.querySelector('input[data-gp-key="title"]');
    input.value = '筑基期';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    expect(fired).toBe(1);
    expect(text._goalPlan.title).toBe('筑基期');
    expect(text._goalPlan.items[0].name).toBe('每日打坐 30 分钟');
  });

  test('改总目标 → 回写 targetValue', () => {
    const { text } = mkCard();
    renderCardText(text, { text: encoded(), level: 'p', paper: 'plain' });
    const input = text.querySelector('.gp-item input[data-gp-key="targetValue"]');
    input.value = '100';
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
    expect(text._goalPlan.items[0].targetValue).toBe('100');
  });

  test('AI 细化按钮在「目标」行右侧（引导填写目标时使用），不在底部操作区', () => {
    const { text } = mkCard();
    renderCardText(text, { text: encoded(), level: 'p', paper: 'plain' });
    // 在「目标」字段行内
    const titleField = text.querySelector('.gp-fields .gp-field');
    expect(titleField.querySelector('.gp-ai-inline')).not.toBeNull();
    // 底部操作区只剩发送按钮
    const actionBtns = text.querySelectorAll('.gp-actions button');
    expect(actionBtns.length).toBe(1);
    expect(actionBtns[0].textContent).toContain('发送');
  });

  test('发送/AI 按钮派发事件', () => {
    const { text } = mkCard();
    renderCardText(text, { text: encoded(), level: 'p', paper: 'plain' });
    let sync = 0, ai = 0;
    text.addEventListener('gpsync', () => { sync++; });
    text.addEventListener('gpai', () => { ai++; });
    text.querySelector('.gp-btn:not(.ghost)').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    text.querySelector('.gp-btn.ghost').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    expect(sync).toBe(1);
    expect(ai).toBe(1);
  });

  test('「背景」字段在「目标」行正下方，是多行自增高 textarea，长文本完整保留', () => {
    const { text } = mkCard();
    const hint = '此书有12篇文章，我打算从今天开始花一个月读完；\n优先读科幻与社会学视角，别做逐字摘抄。';
    renderCardText(text, { text: encoded({ ...PLAN, hint }), level: 'p', paper: 'plain' });
    const rows = Array.from(text.querySelectorAll('.gp-fields > .gp-field, .gp-fields > .gp-field-row'));
    expect(rows[0].querySelector('.lab').textContent).toBe('目标');
    expect(rows[1].querySelector('.lab').textContent).toBe('背景');
    const hintInput = rows[1].querySelector('textarea[data-gp-key="hint"]');
    expect(hintInput).not.toBeNull();
    expect(hintInput.tagName).toBe('TEXTAREA');
    expect(hintInput.value).toBe(hint);
    expect(hintInput.placeholder).toBe('给AI看的具体背景信息。');
    const fs = require('fs');
    const path = require('path');
    const css = fs.readFileSync(path.join(__dirname, '../../styles/cardStructured.css'), 'utf8');
    expect(css).toContain('resize:none;overflow:hidden');
    expect(css).toContain('white-space:pre-wrap;word-break:break-word');
  });

  test('重启恢复：未挂载时渲染背景框不被压成 0px，挂载后下一帧重新增高', () => {
    // 复刻 ViewportCuller.mountCard 的顺序：renderCardText 先于 appendChild
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.dataset.id = 'detached';
    const text = document.createElement('div');
    text.className = 'tw-card-text';
    card.appendChild(text);
    const rafQueue = [];
    const originalRaf = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb) => { rafQueue.push(cb); return rafQueue.length; };
    try {
      renderCardText(text, { text: encoded({ ...PLAN, hint: '重启后仍要能编辑的背景长文本' }), level: 'p', paper: 'plain' });
      const hint = text.querySelector('textarea.gp-hint');
      expect(hint.style.height).not.toBe('0px');
      expect(hint.style.height).toBe('');
      // 模拟卡片已插入 DOM 后拿到的真实内容高度
      Object.defineProperty(hint, 'scrollHeight', { configurable: true, value: 42 });
      rafQueue.forEach((cb) => cb());
      expect(hint.style.height).toBe('42px');
    } finally {
      window.requestAnimationFrame = originalRaf;
    }
  });

  test('重新细化按钮文案：空卡=「AI 细化」，有已命名子项=「重新细化」', () => {
    const { text } = mkCard();
    renderCardText(text, { text: encoded({ ...PLAN, items: [{ name: '', targetValue: '100', dailyMin: '' }] }), level: 'p', paper: 'plain' });
    expect(text.querySelector('.gp-ai-inline').textContent).toBe('AI 细化');
    const { text: text2 } = mkCard();
    renderCardText(text2, { text: encoded(PLAN), level: 'p', paper: 'plain' });
    expect(text2.querySelector('.gp-ai-inline').textContent).toBe('重新细化');
  });

  test('编辑即认领：改子项任一字段 → 该子项 origin=manual（重新细化时保留）', () => {
    const { text } = mkCard();
    renderCardText(text, { text: encoded(PLAN), level: 'p', paper: 'plain' });
    const name = text.querySelector('.gp-item .name');
    name.value = '改名后的子项';
    name.dispatchEvent(new window.Event('input', { bubbles: true }));
    const plan = text._goalPlan;
    // 被编辑的第一个子项应当是 manual（PLAN 原本没有 origin）
    expect(plan.items[0].name).toBe('改名后的子项');
    expect(plan.items[0].origin).toBe('manual');
  });

  test('添加/删除子项 → 派发 gpchange 且列表数量变化', () => {
    const { text } = mkCard();
    renderCardText(text, { text: encoded(), level: 'p', paper: 'plain' });
    let fired = 0;
    text.addEventListener('gpchange', () => { fired++; });
    text.querySelector('.gp-items-hd .add').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    expect(text.querySelectorAll('.gp-item').length).toBe(3);
    expect(fired).toBe(1);
    text.querySelector('.gp-item .del').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    expect(text.querySelectorAll('.gp-item').length).toBe(2);
  });

  test('serializeRichText：规划卡退出编辑原样回写标记串', () => {
    const { text } = mkCard();
    const note = { text: encoded(), level: 'p', paper: 'plain' };
    renderCardText(text, note);
    text.textContent = '乱改';
    expect(serializeRichText(text, note)).toBe(note.text);
  });

  test('通用编辑入口屏蔽规划卡', () => {
    const { card } = mkCard();
    card.setAttribute('data-tw-goalplan', '1');
    const ctx = { _exitAllEdits: jest.fn() };
    CardInteractions.enterEdit(ctx, card);
    expect(ctx._exitAllEdits).not.toHaveBeenCalled();
    expect(card.classList.contains('editing')).toBe(false);
  });
});

describe('删除按钮（回归：规划卡必须能删除）', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '../../styles/cardStructured.css'), 'utf8');

  test('工具条未被整块隐藏，且其它按钮隐藏但删除按钮保留', () => {
    expect(css).not.toMatch(/\.tw-card\[data-tw-goalplan="1"\] \.tw-card-tools,\n/);
    expect(css).toContain('.tw-card-tools button:not(.tw-card-del){ display:none; }');
  });
});

describe('缩放等比（回归：外框必须随 zoom 放大，与内容 --rz 同步）', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '../../styles/cardStructured.css'), 'utf8');

  test('规划卡外框宽度含 --tw-card-zoom，内容与外框同尺', () => {
    expect(css).toMatch(/\.tw-card\[data-tw-goalplan="1"\]\{ width:calc\(340px \* var\(--tw-card-zoom[\s\S]{0,40}var\(--tw-paper-w/);
    expect(css).toContain('--rz: calc(var(--tw-card-zoom, 1) * var(--tw-text-zoom, 1))');
  });
});

describe('表单控件可编辑（不被卡片拖拽拦截）', () => {
  const fs = require('fs');
  const path = require('path');
  const ci = fs.readFileSync(path.join(__dirname, '../handlers/features/CardInteractions.js'), 'utf8');

  test('makeDraggable 守卫由 guardSel 统一：控件/日期入口必含，表单控件豁免仅限可编辑规划卡', () => {
    // 双击编辑分支与拖拽守卫两处都用同一个 guardSel，防止改一处漏一处
    expect(ci).toContain("const guardSel = 'button, .tw-card-resize, .tw-card-rotate, .tw-card-link, input, select, textarea, .date-val, .gp-chip.date'");
    expect(ci).toContain("(isPlanForm ? ', .add, .gp-chip, .gp-date-pop' : '')");
    const uses = ci.match(/e\.target\.closest\(guardSel\)/g) || [];
    expect(uses.length).toBeGreaterThanOrEqual(2);
  });

  test('规划卡表单控件（添加子项/日期面板/chip）豁免拖拽；专属便签同名 span 不豁免', () => {
    // 专属便签里的 .gp-chip 是只读 span，不能套用规划卡的输入控件豁免（否则拖不动、双击进不去）
    expect(ci).toContain("const isPlanForm = card.getAttribute('data-tw-goalplan') === '1';");
    expect(ci).toMatch(/isPlanForm \? ', \.add, \.gp-chip, \.gp-date-pop' : ''/);
  });
});

describe('目标专属便签：与凭据卡同交互（默认整卡可拖；双击进入编辑态选字复制）', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '../../styles/cardStructured.css'), 'utf8');

  test('CSS：正文不单独放开 user-select（继承 .tw-card 的 none → 整卡可拖），无 .selected 选字规则', () => {
    const base = css.match(/\.tw-card\[data-tw-goalnote="1"\] \.tw-card-text\{[\s\S]*?\}/);
    expect(base).not.toBeNull();
    expect(base[0]).not.toContain('user-select');
    expect(css).not.toContain('.tw-card[data-tw-goalnote="1"].selected .tw-card-text');
    const main = css.match(/\.tw-card\[data-tw-goalnote="1"\] \.tw-card-main\{[\s\S]*?\}/);
    expect(main).not.toBeNull();
    expect(main[0]).toContain('padding:');
  });
});
