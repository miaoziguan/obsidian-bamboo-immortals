/**
 * @jest-environment jsdom
 */
/**
 * SnapResolver（网格吸附 + 对齐物体统一决策）与参考线 DOM 复用回归锁。
 * 覆盖：移动/缩放按轴互补、缩放网格活动边、等比单轴、参考线节点复用。
 */
const { loadModule } = require('./__helpers__/testUtils');
const { SnapResolver } = loadModule('handlers/features/snapResolver.js', ['SnapResolver']);
const { TypewriterFeature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature']);

const ctrlOf = (snapGrid, snapObjects) => ({
  _snapGrid: snapGrid,
  _snapObjects: snapObjects,
  _mode: 'notes',
});

describe('SnapResolver', () => {
  test('移动：物体命中轴用物体、未命中轴由网格兜底', () => {
    const ctrl = ctrlOf(true, true);
    const r = SnapResolver.resolveMove({
      ctrl, dx: 12, dy: 20,
      movingBounds: [{ x: 0, y: 0, w: 100, h: 100 }],
      targetBounds: [{ x: 14, y: 0, w: 100, h: 100 }],
      anchorLx: 0, anchorLy: 0, scale: 1,
    });
    expect(r.snappedX !== false).toBe(true);
    expect(r.dx).toBe(14);        // X 吸到物体左边缘 14
    expect(r.dy).toBe(24);        // Y 未命中物体 → 网格 24px
    expect(r.guides[0].axis).toBe('x');
  });

  test('缩放：网格吸活动边到 24px 格线，不强制宽高为 24 倍数', () => {
    const ctrl = ctrlOf(true, false);
    const r = SnapResolver.resolveResize({
      ctrl, box: { x: 0, y: 0, w: 100, h: 90 },
      targetBounds: [], scale: 1, anchorX: 'left', anchorY: 'top',
    });
    expect(r.snappedX).toBe(true);
    expect(r.snappedY).toBe(true);
    expect(r.w).toBe(96);
    expect(r.h).toBe(96);
    expect(r.guides).toEqual([]);   // 网格吸附不画参考线
  });

  test('缩放：物体优先于网格，等比只取偏差较小单轴', () => {
    const ctrl = ctrlOf(true, true);
    const r = SnapResolver.resolveResize({
      ctrl, box: { x: 0, y: 0, w: 143, h: 90 },
      // 物体 x=140 距离 3px；网格 x=144 距离 1px → 物体优先按 OB 口径命中物体
      targetBounds: [{ x: 140, y: 0, w: 100, h: 100 }],
      scale: 1, anchorX: 'left', anchorY: 'top', ratioLocked: true,
    });
    expect(r.snappedX).toBe(true);
    expect(r.w).toBe(140);
    expect(r.h).toBeCloseTo(90 * (140 / 143), 4);
    expect(r.guides[0].axis).toBe('x');
  });

  test('固定右下角时网格向左上吸附活动边', () => {
    const ctrl = ctrlOf(true, false);
    const r = SnapResolver.resolveResize({
      ctrl, box: { x: 10, y: 0, w: 100, h: 100 },
      targetBounds: [], scale: 1, anchorX: 'right', anchorY: 'bottom',
    });
    expect(r.snappedX).toBe(true);
    expect(r.w).toBe(110);   // 活动左边 10 → 最近格线 0，宽度 +10
    expect(r.snappedY).toBe(false);
  });
});

describe('_showSnapGuides 节点复用', () => {
  test('连续两帧复用 line / circle 节点，只更新属性并移除多余节点', () => {
    const canvas = document.createElement('div');
    const view = Object.assign(Object.create(TypewriterFeature), { _canvas: canvas });
    const guides = [{ axis: 'x', coord: 100, from: 0, to: 80, points: [{ x: 100, y: 0 }, { x: 100, y: 80 }] }];
    TypewriterFeature._showSnapGuides.call(view, guides);
    const svg = view._snapGuidesEl;
    const line = svg.querySelector('line');
    const dots = Array.from(svg.querySelectorAll('circle'));
    expect(svg.querySelectorAll('line')).toHaveLength(1);
    expect(dots).toHaveLength(2);

    TypewriterFeature._showSnapGuides.call(view, guides);
    expect(svg.querySelector('line')).toBe(line);
    expect(Array.from(svg.querySelectorAll('circle'))[0]).toBe(dots[0]);
    expect(svg.querySelectorAll('circle')).toHaveLength(2);

    // 第二帧点更少：多余圆点移除，不残留
    TypewriterFeature._showSnapGuides.call(view, [
      { axis: 'y', coord: 50, from: 0, to: 100, points: [{ x: 0, y: 50 }] },
    ]);
    expect(svg.querySelectorAll('line')).toHaveLength(1);
    expect(svg.querySelectorAll('circle')).toHaveLength(1);
    expect(svg.querySelector('line').getAttribute('y1')).toBe('50');
  });
});
