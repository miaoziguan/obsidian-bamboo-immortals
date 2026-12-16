/**
 * 正交路由（orth）单测：routePath 产出横平竖直折线、MindmapDoc.normalize 保留 orth。
 */
const { loadModule } = require('./__helpers__/testUtils');
const { LinkLayer } = loadModule('services/LinkLayer.js', ['LinkLayer']);
const { MindmapDoc } = loadModule('handlers/features/mindmapDoc.js', ['MindmapDoc']);

describe('routePath orth 正交折线', () => {
  const layer = Object.create(LinkLayer.prototype);

  test('水平出边 → 正交折线拐点倒圆角（含 Q），终点正确', () => {
    const { d, tip } = layer.routePath(
      { x: 0, y: 0 }, { x: 1, y: 0 },   // 从右侧出
      { x: 200, y: 100 }, { x: -1, y: 0 }, // 从左侧入
      'orth', 0
    );
    expect(d.startsWith('M 0 0')).toBe(true);
    expect(d).toContain(' Q ');                              // 圆角用二次贝塞尔
    expect(d.match(/Q /g).length).toBeGreaterThanOrEqual(2); // 两个拐点都倒圆角
    expect(d.trim().endsWith('200 100')).toBe(true);
    // 入线方向 = 终点法线反向（ub=(-1,0) → tip=(1,0)）
    expect(tip.x).toBeCloseTo(1);
  });

  test('垂直出边 → 同样倒圆角（验证 horiz 分支）', () => {
    const { d } = layer.routePath(
      { x: 0, y: 0 }, { x: 0, y: 1 },   // 从下侧出
      { x: 100, y: 200 }, { x: 0, y: -1 },
      'orth', 0
    );
    expect(d).toContain(' Q ');
    expect(d.trim().endsWith('100 200')).toBe(true);
  });
});

describe('MindmapDoc.normalize 保留 orth', () => {
  test('route=orth 不被打成 straight', () => {
    const out = MindmapDoc.normalize(
      [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }],
      [{ from: 'a', to: 'b', route: 'orth' }]
    );
    expect(out.links[0].route).toBe('orth');
  });

  test('未知 route 回落 straight', () => {
    const out = MindmapDoc.normalize(
      [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }],
      [{ from: 'a', to: 'b', route: 'weird' }]
    );
    expect(out.links[0].route).toBe('straight');
  });
});
