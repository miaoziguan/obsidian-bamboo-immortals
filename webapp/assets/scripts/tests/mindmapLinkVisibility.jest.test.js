/**
 * @jest-environment jsdom
 */
// 导图连线漏画回归锁：连线可见性不能只读上次 cull 的 _visibleIds 快照。
// 手工拉线只 render 不 cull、节点刚拖进视口时快照过时 —— 旧实现会把
// 新连线两端误判「都不可见」而不画，动一下画布 cull 后才出现。
const { loadModule } = require('./__helpers__/testUtils');

const { MindmapFeature } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature']);

function mm(els, visibleIds) {
  return {
    _els: els,
    _visibleIds: visibleIds,
  };
}
function mountedEl() {
  const holder = document.createElement('div');
  const el = document.createElement('div');
  holder.appendChild(el);
  return el;
}
function detachedEl() {
  return document.createElement('div');   // 未挂进 document → parentNode 为空（被剔除卸载）
}

describe('_isLinkVisible（连线端点可见性）', () => {
  test('节点挂在 DOM 里即判可见 —— 即便 _visibleIds 快照过时', () => {
    const el = mountedEl();
    const ctx = mm(new Map([['a', el]]), new Set());   // 快照里没有 a
    expect(MindmapFeature._isLinkVisible.call(ctx, 'a')).toBe(true);
  });

  test('pin 保活的离屏节点（不在快照但在 DOM）也判可见', () => {
    const el = mountedEl();
    const ctx = mm(new Map([['p', el]]), new Set(['other']));
    expect(MindmapFeature._isLinkVisible.call(ctx, 'p')).toBe(true);
  });

  test('已卸载但快照仍含 → 回退到快照（兼容 cull 几何缓存画连线）', () => {
    const ctx = mm(new Map([['x', detachedEl()]]), new Set(['x']));
    expect(MindmapFeature._isLinkVisible.call(ctx, 'x')).toBe(true);
  });

  test('两端都真卸载且不在快照 → 不可见（剔除生效）', () => {
    const ctx = mm(new Map([['y', detachedEl()]]), new Set(['other']));
    expect(MindmapFeature._isLinkVisible.call(ctx, 'y')).toBe(false);
  });

  test('_visibleIds 为 null（小图全画）→ 恒可见', () => {
    const ctx = mm(new Map(), null);
    expect(MindmapFeature._isLinkVisible.call(ctx, 'anything')).toBe(true);
  });
});
