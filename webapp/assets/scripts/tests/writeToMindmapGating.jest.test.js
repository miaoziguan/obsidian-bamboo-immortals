/**
 * @jest-environment jsdom
 */
// 写作档「生成思维子弹」钮可用态：只有列表 / 待办卡（ul/ol/task）可转，
// 其余类型置灰并给出原因提示（避免点了切档后才报错）。
const { loadModule } = require('./__helpers__/testUtils.js');

loadModule('handlers/features/twConfig.js', []);
const { CardViewManager } = loadModule('handlers/features/CardViewManager.js', ['CardViewManager'], {
  TypewriterStore: function () {}, SpatialIndex: function () {}, GeoCache: function () {},
  WritingDoc: {}, byId: () => null, num: (x) => x,
});

function mkCard(id, level) {
  const card = document.createElement('div');
  card.className = 'tw-card';
  card.dataset.id = id;
  card.dataset.level = level;
  const btn = document.createElement('button');
  btn.className = 'tw-card-to-mindmap';
  card.appendChild(btn);
  const text = document.createElement('div');
  text.className = 'tw-card-text';
  card.appendChild(text);
  return { card, btn, text };
}
function ctx(notes) {
  return { state: {}, ctrl: { _notes: notes, _refreshTip: jest.fn() } };
}

describe('refreshToMindmap', () => {
  test.each(['ul', 'ol', 'task'])('%s 卡有正文 → 可用', (lv) => {
    const { card, btn } = mkCard('a', lv);
    const c = ctx([{ id: 'a', level: lv, text: '- 项' }]);
    CardViewManager.refreshToMindmap(c, card);
    expect(btn.disabled).toBe(false);
    expect(btn._tipText).toContain('转成一组思维子弹');
  });

  test('正文卡 / 引用 / 代码 → 置灰并说明原因', () => {
    ['p', 'quote', 'code', 'table'].forEach((lv) => {
      const { card, btn } = mkCard('a', lv);
      CardViewManager.refreshToMindmap(ctx([{ id: 'a', level: lv, text: '一段正文' }]), card);
      expect(btn.disabled).toBe(true);
      expect(btn._tipText).toContain('只有列表 / 待办卡能转成思维子弹');
    });
  });

  test('标题卡 → 置灰并提示先切换为列表类型', () => {
    const { card, btn } = mkCard('a', 'h2');
    CardViewManager.refreshToMindmap(ctx([{ id: 'a', level: 'h2', text: '标题' }]), card);
    expect(btn.disabled).toBe(true);
    expect(btn._tipText).toContain('标题卡');
  });

  test('ul 卡但正文为空 → 置灰', () => {
    const { card, btn } = mkCard('a', 'ul');
    CardViewManager.refreshToMindmap(ctx([{ id: 'a', level: 'ul', text: '   ' }]), card);
    expect(btn.disabled).toBe(true);
  });

  test('模型暂缺该卡时退回 DOM 文本兜底', () => {
    const { card, btn, text } = mkCard('a', 'ul');
    text.textContent = '- 项';
    CardViewManager.refreshToMindmap(ctx([]), card);
    expect(btn.disabled).toBe(false);
  });
});
