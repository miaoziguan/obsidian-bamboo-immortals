/**
 * @jest-environment jsdom
 */
// 连线选中态：点选锁定、持续高亮、控件常驻、取消/清选区/删线时正确清理。
const { loadModule } = require('./__helpers__/testUtils');
const { LinkLayer } = loadModule('services/LinkLayer.js', ['LinkLayer']);

// jsdom 不实现 SVG 几何接口；mock 掉让 renderControls 能构建控件
if (typeof SVGElement !== 'undefined') {
  SVGElement.prototype.getTotalLength = function () { return 100; };
  SVGElement.prototype.getPointAtLength = function (len) { return { x: len, y: len }; };
}

function makeLayer() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const links = [{ from: 'a', to: 'b', route: 'straight' }];
  const removed = jest.fn();
  const layer = new LinkLayer({
    container, nodeSelector: '.tw-card',
    getLinks: () => links, setLinks: () => {},
    addLink: () => true, removeLink: (f, t) => removed(f, t),
    removeLinksOf: () => {}, onChange: () => {},
  });
  const svg = layer.ensureLayer();
  const it = {
    l: links[0],
    ga: { cx: 0, cy: 0, hw: 20, hh: 10, rot: 0 },
    gb: { cx: 200, cy: 0, hw: 20, hh: 10, rot: 0 },
  };
  const g = layer.buildLink(svg, it, layer.linkGeom(it));
  layer._linkEls = [g];
  layer._byPair = new Map([['a>b', [g.group, g.hit]]]);
  return { layer, g, removed };
}

describe('连线点选态', () => {
  test('selectLink 加 is-selected、控件常驻（hover 离开不收起）', () => {
    const { layer, g } = makeLayer();
    layer.selectLink('a', 'b');
    expect(layer._selectedLink).toEqual({ from: 'a', to: 'b' });
    expect(g.group.classList.contains('is-selected')).toBe(true);
    // 鼠标离开该线：选中线的 endHover 直接 return，控件不收
    layer._hoverLink = { from: 'a', to: 'b' };
    layer.endHover();
    expect(layer._ctlEls).not.toBeNull();
    expect(layer._hoverLink).not.toBeNull();
  });

  test('再点同一条线 → 取消选中', () => {
    const { layer, g } = makeLayer();
    layer.selectLink('a', 'b');
    layer.selectLink('a', 'b');
    expect(layer._selectedLink).toBeNull();
    expect(g.group.classList.contains('is-selected')).toBe(false);
  });

  test('clearSelection 清选中与高亮（点空白清选区）', () => {
    const { layer, g } = makeLayer();
    layer.selectLink('a', 'b');
    layer.clearSelection();
    expect(layer._selectedLink).toBeNull();
    expect(g.group.classList.contains('is-selected')).toBe(false);
  });

  test('删除选中线 → 选中态不悬空', () => {
    const { layer, removed } = makeLayer();
    layer.selectLink('a', 'b');
    layer.removeLink('a', 'b');
    expect(layer._selectedLink).toBeNull();
    expect(removed).toHaveBeenCalledWith('a', 'b');
  });

  test('选中线但 hover 另一条：另一条仍可 hover（选中不阻塞）', () => {
    const { layer } = makeLayer();
    layer.selectLink('a', 'b');
    layer._hoverLink = { from: 'x', to: 'y' };
    layer.endHover();   // 非选中线 → 正常收起
    expect(layer._hoverLink).toBeNull();
  });
});
