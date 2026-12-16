/**
 * 连线路由纯几何单测：线段求交 + 交叉跳线拱桥。
 */
const { loadModule } = require('./__helpers__/testUtils');
const { LinkRouting, segmentCross } = loadModule('handlers/features/linkRouting.js', ['LinkRouting', 'segmentCross']);

const P = (x, y) => ({ x, y });

describe('segmentCross 线段求交', () => {
  test('真交叉 → 返回交点参数', () => {
    const r = segmentCross(P(0, 0), P(100, 100), P(0, 100), P(100, 0));
    expect(r).not.toBeNull();
    expect(r.t).toBeCloseTo(0.5);
    expect(r.x).toBeCloseTo(50);
    expect(r.y).toBeCloseTo(50);
  });

  test('平行 → null', () => {
    expect(segmentCross(P(0, 0), P(100, 0), P(0, 10), P(100, 10))).toBeNull();
  });

  test('端点附近相交不算（避开头尾误判）', () => {
    expect(segmentCross(P(0, 0), P(100, 0), P(2, -10), P(2, 10))).toBeNull();
  });
});

describe('LinkRouting.jumpover 交叉跳线', () => {
  function line(key, x1, y1, x2, y2, from, to) {
    return { key, d: `M ${x1} ${y1} L ${x2} ${y2}`, p1: P(x1, y1), p2: P(x2, y2), from, to, straight: true };
  }

  test('两条交叉的直线 → key 小的那条 path 插入拱桥（含 C 曲线），另一条不变', () => {
    const A = line('a>b', 0, 0, 100, 100, 'a', 'b');
    const B = line('c>d', 0, 100, 100, 0, 'c', 'd');
    const out = LinkRouting.jumpover([A, B]);
    expect(out.size).toBe(1);
    expect(out.get('a>b')).toMatch(/ C /);          // 单段贝塞尔半圆拱
    expect(out.get('a>b')).not.toBe(A.d);           // 确实被替换
  });


  test('共享端点的两条线不跳（同一节点的正常汇聚）', () => {
    const A = line('a>c', 0, 0, 100, 100, 'a', 'c');
    const B = line('b>c', 0, 100, 100, 0, 'b', 'c');
    const out = LinkRouting.jumpover([A, B]);
    expect(out.size).toBe(0);
  });

  test('bezier 线不参与跳线', () => {
    const A = line('a>b', 0, 0, 100, 100, 'a', 'b');
    A.straight = false;
    const B = line('c>d', 0, 100, 100, 0, 'c', 'd');
    const out = LinkRouting.jumpover([A, B]);
    expect(out.size).toBe(0);
  });

  test('三条线、两条与同一条交叉 → 仍只跳一次、结果稳定', () => {
    const base = line('m>n', 0, 50, 100, 50, 'm', 'n');   // 水平线
    const x1 = line('a>b', 30, 0, 30, 100, 'a', 'b');      // 竖线交 base
    const x2 = line('c>d', 70, 0, 70, 100, 'c', 'd');      // 另一竖线
    const out = LinkRouting.jumpover([base, x1, x2]);
    // base.key 'm>n' > 'a>b'/'c>d'，所以两条竖线跳；base 不跳
    expect([...out.keys()].sort()).toEqual(['a>b', 'c>d']);
  });
});
