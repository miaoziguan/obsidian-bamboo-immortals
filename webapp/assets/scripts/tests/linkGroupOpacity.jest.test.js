/**
 * @jest-environment jsdom
 */
// 连线半透明割裂的根治：线身/圆点/箭头装进同一个 <g>，全用实心同色绘制，
// 只在 <g> 上统一 opacity。组内重叠区先合成成不透明图再整体透明 → 不叠深色斑块。
// 本文件锁住这个 DOM 结构与 CSS 契约。
const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils');

const { LinkLayer } = loadModule('services/LinkLayer.js', ['LinkLayer']);
const CSS = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'notes.css'), 'utf8');

function makeLayer() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const links = [{ from: 'a', to: 'b' }];
  const layer = new LinkLayer({
    container,
    nodeSelector: '.tw-card',
    getLinks: () => links,
    setLinks: () => {},
    addLink: () => true,
    removeLink: () => {},
    removeLinksOf: () => {},
    onChange: () => {},
  });
  const svg = layer.ensureLayer();
  const it = {
    l: links[0],
    ga: { cx: 0, cy: 0, hw: 20, hh: 10, rot: 0 },
    gb: { cx: 200, cy: 0, hw: 20, hh: 10, rot: 0 },
  };
  return { layer, svg, it };
}

describe('buildLink 组结构', () => {
  test('线身/圆点/箭头同处一个 <g>，透明命中层留在外', () => {
    const { layer, svg, it } = makeLayer();
    const g = layer.buildLink(svg, it, layer.linkGeom(it));
    expect(g.group.parentNode).toBe(svg);
    expect(g.path.parentNode).toBe(g.group);
    expect(g.src.parentNode).toBe(g.group);
    expect(g.arrow.parentNode).toBe(g.group);
    expect(g.hit.parentNode).toBe(svg);          // hit 不进组：不参与视觉、独立收事件
    expect(g.group.classList.contains('tw-link-group')).toBe(true);
  });

  test('setActive 把 is-active 挂到组上（提亮走组级 opacity）', () => {
    const { layer, svg, it } = makeLayer();
    const g = layer.buildLink(svg, it, layer.linkGeom(it));
    layer._byPair = new Map([['a>b', [g.group, g.hit]]]);
    layer.setActive('a', 'b', true);
    expect(g.group.classList.contains('is-active')).toBe(true);
    layer.setActive('a', 'b', false);
    expect(g.group.classList.contains('is-active')).toBe(false);
  });

  test('线身止于箭头底边，不穿到尖端（线不超出箭头）', () => {
    const { layer, it } = makeLayer();
    const geo = layer.linkGeom(it);
    // 默认直线模式：b 左边缘锚点 B.p.x=180（箭头尖端），箭头高 8 → 底边 x=172。
    // 线身应止于 172（底边），不再画到 180（尖端）。
    const nums = geo.d.match(/[-+]?\d*\.?\d+/g).map(Number);
    const endX = nums[nums.length - 2];
    expect(endX).toBeCloseTo(172, 1);
    // 箭头三角从尖端 180 指向底边 172
    expect(geo.arrowD).toMatch(/^M 180 0 L 172 /);
  });

  test('bezier 模式同样止于箭头底边', () => {
    const { layer, it } = makeLayer();
    it.l = { from: 'a', to: 'b', route: 'bezier' };
    const geo = layer.linkGeom(it);
    const nums = geo.d.match(/[-+]?\d*\.?\d+/g).map(Number);
    const ex = nums[nums.length - 2], ey = nums[nums.length - 1];
    // 终点到箭头尖端锚点 (180,0) 的距离 ≈ 箭头高 8（止于底边，不穿到尖端）
    expect(Math.hypot(180 - ex, 0 - ey)).toBeCloseTo(8, 0);
  });
});

describe('组级 opacity CSS 契约', () => {
  test('组用统一 opacity、激活态到 1，三元素用实心 stroke-hi', () => {
    expect(CSS).toMatch(/\.tw-link-group\s*\{[^}]*opacity:\s*var\(--bm-link-opacity\)/);
    expect(CSS).toMatch(/\.tw-link-group\.is-active\s*\{[^}]*opacity:\s*1/);
    expect(CSS).toMatch(/--bm-link-opacity:\s*([\d.]+);/);
    const op = Number((CSS.match(/--bm-link-opacity:\s*([\d.]+);/) || [])[1]);
    expect(op).toBeGreaterThan(0.5);   // 比早先元素级 0.42 清晰
    expect(op).toBeLessThan(1);        // 仍保留柔和感
    // 线身/圆点/箭头都用实心 hi（不再是半透明的 --tw-link-stroke）
    const linkRule = (CSS.match(/(?:^|\n)\.tw-link\s*\{[^}]*\}/) || [''])[0];
    expect(linkRule).toMatch(/stroke:\s*var\(--tw-link-stroke-hi\)/);
    expect(CSS).toMatch(/\.tw-link-dot-src\s*\{[^}]*fill:\s*var\(--tw-link-stroke-hi\)/);
    expect(CSS).toMatch(/\.tw-link-arrow-end\s*\{[^}]*fill:\s*var\(--tw-link-stroke-hi\)/);
  });
});
