/**
 * @jest-environment jsdom
 *
 * 思维子弹选区 PNG（v1）回归锁：
 *  1) 选区口径：空文本节点不进图，跨界线不画半截；
 *  2) 展开备注：≤6 张贴节点气泡，>6 张转底部列表；真值来自传入的 noteTexts；
 *  3) 原样位置：节点留在世界坐标，只平移画布，连线交给同一个 LinkLayer 画；
 *  4) 装裱：主题实色、标题/日期/落款与 mmExportFolder 交付链路分离可测。
 */
const { loadModule } = require('./__helpers__/testUtils');

const SVGNS = 'http://www.w3.org/2000/svg';

global.noteCardBox = loadModule('handlers/features/mindmapNoteCard.js', ['noteCardBox']).noteCardBox;
global.getShadowRoot = () => null;
global.renderForeignObjectPng = jest.fn(async () => ({ base64: 'QUJD', width: 800, height: 600 }));
global.LinkLayer = class {
  constructor(o) { this.opts = o; this.destroyed = false; }
  render() {
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'tw-links');
    const title = document.createElementNS(SVGNS, 'title');
    title.textContent = '双击删除';
    svg.appendChild(title);
    const hit = document.createElementNS(SVGNS, 'path');
    hit.setAttribute('class', 'tw-link-hit');
    svg.appendChild(hit);
    const path = document.createElementNS(SVGNS, 'path');
    path.setAttribute('class', 'tw-link');
    svg.appendChild(path);
    this.opts.container.appendChild(svg);
  }
  destroy() { this.destroyed = true; }
};

const {
  selectScope, buildMindmapSnapshot, renderMindmapPng, MM_EXPORT_CSS, formatShareDate,
} = loadModule('handlers/features/mindmapExportPng.js', [
  'selectScope', 'buildMindmapSnapshot', 'renderMindmapPng', 'MM_EXPORT_CSS', 'formatShareDate',
]);

const NODES = [
  { id: 'a', text: '甲方', x: 120, y: 80, color: '' },
  { id: 'b', text: '乙方', x: 400, y: 200, color: '#e6b450' },
  { id: 'c', text: '   ', x: 700, y: 80, color: '' },
  { id: 'd', text: '丁方', x: 900, y: 300, color: '' },
];
const LINKS = [
  { from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'a', to: 'd' },
];

async function withHost(classes, fn) {
  const host = document.createElement('div');
  host.className = classes;
  document.body.appendChild(host);
  const sr = host.attachShadow({ mode: 'open' });
  const prev = global.getShadowRoot;
  global.getShadowRoot = () => sr;
  try { await fn(sr); } finally { global.getShadowRoot = prev; host.remove(); }
}

let origW, origH;
beforeEach(() => {
  global.renderForeignObjectPng.mockClear();
  origW = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
  origH = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() { return this.classList.contains('tw-mm-node') ? 100 : 240; },
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get() { return this.classList.contains('tw-mm-node') ? 40 : 80; },
  });
});
afterEach(() => {
  if (origW) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origW);
  if (origH) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origH);
  document.body.replaceChildren();
});

test('formatShareDate 输出中文年月日（不补零、不带时间）', () => {
  expect(formatShareDate(new Date(2026, 0, 2))).toBe('2026年1月2日');
  expect(formatShareDate(new Date(2026, 11, 25))).toBe('2026年12月25日');
});

test('未传 date 时分享卡默认用中文日期', () => {
  const snap = buildMindmapSnapshot({
    nodes: NODES, links: LINKS, selectedIds: ['a', 'b'], noteTexts: new Map(),
  });
  expect(snap.wrap.querySelector('.mm-x-date').textContent)
    .toMatch(/^\d{4}年\d{1,2}月\d{1,2}日$/);
});

test('导出快照：相邻节点的两张备注气泡不再互相盖住', () => {
  const nodes = [
    { id: 'a', text: '甲', x: 100, y: 100, color: '' },
    { id: 'b', text: '乙', x: 120, y: 100, color: '#5b9bff' },
  ];
  const snap = buildMindmapSnapshot({
    nodes, links: [], selectedIds: ['a', 'b'],
    noteTexts: new Map([['a', '备注甲'], ['b', '备注乙']]),
  });
  const els = Array.from(snap.wrap.querySelectorAll('.mm-x-note'))
    .sort((x, y) => parseFloat(x.style.left) - parseFloat(y.style.left));
  expect(els).toHaveLength(2);
  expect(els[0].dataset.side).toBe('below');
  expect(els[1].style.getPropertyValue('--mm-accent')).toBe('');
  const rects = els.map((el) => ({
    left: parseFloat(el.style.left), top: parseFloat(el.style.top),
    width: parseFloat(el.style.width), height: 80,
  }));
  const overlap = !(rects[0].left + rects[0].width + 8 <= rects[1].left ||
    rects[1].left + rects[1].width + 8 <= rects[0].left ||
    rects[0].top + rects[0].height + 8 <= rects[1].top ||
    rects[1].top + rects[1].height + 8 <= rects[0].top);
  expect(overlap).toBe(false);
  // 无论横向挪还是竖直错开，箭头都必须仍指向各自节点中心，不能把备注归给别的节点
  const caretOwner = (el) => parseFloat(el.style.left)
    + parseFloat(el.style.getPropertyValue('--caret-x'));
  expect(caretOwner(els.find((el) => el.textContent.includes('备注甲')))).toBeCloseTo(150, 0);
  expect(caretOwner(els.find((el) => el.textContent.includes('备注乙')))).toBeCloseTo(170, 0);
});

test('连线采样点参与避让：备注气泡不会压在连线上', () => {
  const origRender = global.LinkLayer.prototype.render;
  global.LinkLayer.prototype.render = function () {
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'tw-links');
    const path = document.createElementNS(SVGNS, 'path');
    path.setAttribute('class', 'tw-link');
    path.getTotalLength = () => 20;
    path.getPointAtLength = () => ({ x: 200, y: 180 });
    svg.appendChild(path);
    this.opts.container.appendChild(svg);
  };
  try {
    const snap = buildMindmapSnapshot({
      nodes: [{ id: 'a', text: '甲', x: 100, y: 100 }],
      links: [], selectedIds: ['a'],
      noteTexts: new Map([['a', '备注甲']]),
    });
    const el = snap.wrap.querySelector('.mm-x-note');
    const left = parseFloat(el.style.left);
    const top = parseFloat(el.style.top);
    const w = parseFloat(el.style.width);
    const coversLink = left <= 202 && left + w >= 198 && top <= 182 && top + 80 >= 178;
    expect(coversLink).toBe(false);
    // 横向避让后箭头仍指向自己的节点中心
    expect(left + parseFloat(el.style.getPropertyValue('--caret-x'))).toBeCloseTo(150, 0);
  } finally {
    global.LinkLayer.prototype.render = origRender;
  }
});

test('备注气泡宁可横向多挪，也不压住下方的其它节点', () => {
  const snap = buildMindmapSnapshot({
    nodes: [
      { id: 'a', text: '甲', x: 100, y: 100 },
      { id: 'b', text: '乙', x: 120, y: 200 },
    ],
    links: [], selectedIds: ['a', 'b'],
    noteTexts: new Map([['a', '备注甲']]),
  });
  const el = snap.wrap.querySelector('.mm-x-note');
  const left = parseFloat(el.style.left);
  const top = parseFloat(el.style.top);
  const w = parseFloat(el.style.width);
  // b 节点在 (120,200)，100×40（测试桩节点尺寸）
  const overlap = !(left + w + 8 <= 120 || 120 + 100 + 8 <= left ||
    top + 80 + 8 <= 200 || 200 + 40 + 8 <= top);
  expect(overlap).toBe(false);
  expect(parseFloat(el.style.getPropertyValue('--caret-x'))).toBeGreaterThanOrEqual(16);
});

test('selectScope：过滤空文本节点，只留两端都在选区内的连线', () => {
  const scope = selectScope(NODES, LINKS, ['a', 'b', 'c']);
  expect(scope.nodes.map((n) => n.id)).toEqual(['a', 'b']);
  expect(scope.links).toEqual([{ from: 'a', to: 'b' }]);
  expect(scope.ids.has('d')).toBe(false);
});

test('selectScope：空选区回退整图（与 Markdown 导出一致）', () => {
  const scope = selectScope(NODES, LINKS, []);
  expect(scope.nodes.map((n) => n.id)).toEqual(['a', 'b', 'd']);
  expect(scope.links).toHaveLength(2);  // 只剔掉连向空文本节点 c 的线
});

test('buildMindmapSnapshot：原样位置 + LinkLayer 画连线 + 剥掉命中层', () => {
  const snap = buildMindmapSnapshot({
    nodes: NODES, links: LINKS, selectedIds: ['a', 'b'],
    noteTexts: new Map([['a', '这是一条短备注']]),
    style: 1, title: '测试图', date: '2026-01-02',
  });
  expect(snap.scope.nodes.map((n) => n.id)).toEqual(['a', 'b']);
  expect(snap.wrap.className).toContain('tw-mm-style-1');
  expect(snap.wrap.className).toContain('mm-x-host');
  expect(snap.wrap.querySelector('.mm-x-frame').style.left).toBe('14px');
  const a = snap.wrap.querySelector('.tw-mm-node[data-id="a"]');
  const b = snap.wrap.querySelector('.tw-mm-node[data-id="b"]');
  expect(a.style.left).toBe('120px');
  expect(b.style.left).toBe('400px');
  expect(a.querySelector('.tw-mm-text').textContent).toBe('甲方');
  expect(a.querySelector('.tw-mm-note-mark')).not.toBeNull();
  const canvas = snap.wrap.querySelector('.tw-mm-canvas');
  expect(canvas.style.transform).toBe('translate(-96px,-56px)');
  const svg = snap.wrap.querySelector('svg.tw-links');
  expect(svg).not.toBeNull();
  expect(svg.querySelector('.tw-link-hit')).toBeNull();
  expect(svg.querySelector('title')).toBeNull();
  expect(svg.querySelector('.tw-link')).not.toBeNull();
  expect(snap.wrap.querySelector('.mm-x-title').textContent).toBe('测试图');
  const dateEl = snap.wrap.querySelector('.mm-x-date');
  expect(dateEl.textContent).toBe('2026-01-02');
  expect(dateEl.parentElement.classList.contains('mm-x-foot')).toBe(true);
  expect(snap.wrap.querySelector('.mm-x-head .mm-x-date')).toBeNull();
  expect(snap.wrap.querySelector('.mm-x-foot').textContent).toContain('2 颗子弹 / 1 条连线');
  expect(snap.bubbleCount).toBe(1);
  expect(snap.wrap.querySelector('.mm-x-note').textContent).toBe('这是一条短备注');
  expect(snap.wrap.querySelector('.mm-x-notes-list')).toBeNull();
});

test('展开备注 >6 张自动转底部列表，避免气泡互相盖住', () => {
  const nodes = Array.from({ length: 8 }, (_, i) => ({
    id: 'n' + i, text: '节点' + i, x: i * 160, y: 0,
  }));
  const noteTexts = new Map(nodes.map((n, i) => [n.id, '备注' + i]));
  const snap = buildMindmapSnapshot({ nodes, links: [], selectedIds: null, noteTexts, style: 3 });
  expect(snap.noteCount).toBe(8);
  expect(snap.bubbleCount).toBe(0);
  expect(snap.wrap.querySelectorAll('.mm-x-note')).toHaveLength(0);
  const rows = snap.wrap.querySelectorAll('.mm-x-notes-list-item');
  expect(rows).toHaveLength(8);
  expect(rows[0].textContent).toContain('节点0：备注0');
  expect(snap.wrap.querySelector('.mm-x-notes-list')).not.toBeNull();
});

test('renderMindmapPng 复用通用渲染器并追加导图装裱 CSS', async () => {
  const input = { nodes: NODES, links: LINKS, selectedIds: ['a', 'b'], noteTexts: new Map() };
  const out = await renderMindmapPng(input, { scale: 2 });
  expect(out).toEqual({ base64: 'QUJD', width: 800, height: 600 });
  expect(global.renderForeignObjectPng).toHaveBeenCalledTimes(1);
  const [wrap, opts] = global.renderForeignObjectPng.mock.calls[0];
  expect(wrap.classList.contains('mm-x-host')).toBe(true);
  expect(opts.scale).toBe(2);
  expect(opts.extraCss).toBe(MM_EXPORT_CSS);
  expect(opts.hostCls).toBe('');   // 无 shadow host 时无需额外主题 class
  expect(opts.extraCss).toContain('--surface-solid:var(--white)');
  expect(opts.extraCss).toContain('background:var(--surface-solid) !important');
  expect(opts.extraCss).toContain('border-radius:var(--radius-md)');
  expect(opts.extraCss).toContain('padding:var(--space-12);');
  expect(opts.extraCss).toContain('font-size:var(--type-sm)');
  expect(opts.extraCss).toContain('.mm-x-note[data-side="above"]::before');
  expect(opts.extraCss).not.toContain('.mm-x-note::after');
});

test('分享卡固定浅色：暗色宿主也被剥掉 dark/theme-dark', async () => {
  const input = { nodes: NODES, links: LINKS, selectedIds: ['a', 'b'], noteTexts: new Map() };
  await withHost('bamboo-shadow-host dark theme-dark platform-mobile', async () => {
    await renderMindmapPng(input);
    const wrap = global.renderForeignObjectPng.mock.calls[0][0];
    const hostCls = global.renderForeignObjectPng.mock.calls[0][1].hostCls;
    expect(wrap.classList.contains('dark')).toBe(false);
    expect(wrap.classList.contains('theme-dark')).toBe(false);
    expect(hostCls).not.toMatch(/\bdark\b/);
    expect(hostCls).not.toContain('theme-dark');
    expect(hostCls).toContain('platform-mobile');
  });
});
