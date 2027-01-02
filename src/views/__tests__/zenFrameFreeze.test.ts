/**
 * 「一键全屏」动画期 iframe 尺寸冻结回归锁。
 *
 * 根因：Obsidian 侧栏折叠是逐帧宽度动画（~300ms），iframe 跟着逐帧 resize 每帧 ~20ms（16 帧 ~360ms），
 * 肉眼掉帧卡顿。冻结为当前像素尺寸、等容器尺寸稳定后一次性解冻（只发生一次 iframe resize）。
 * 冻结必须居中锚定（left:50% + translateX(-50%)）：真实宿主中容器左边界随侧栏折叠移动 ~344px，
 * 中心只移动 ~38px；左锚定会让 iframe 跟着左边界跳 344px（漂移更严重）。
 */
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { createZenFrameFreezer, wrapSidebarAnimation, type FreezeWindow, type SidebarSplit } from '../zenFrameFreeze';

class FakeRO {
  static instances: FakeRO[] = [];
  cb: () => void;
  observed: unknown = null;
  disconnected = false;
  constructor(cb: () => void) {
    this.cb = cb;
    FakeRO.instances.push(this);
  }
  observe(el: unknown): void { this.observed = el; }
  disconnect(): void { this.disconnected = true; }
  fire(): void { this.cb(); }
}

function fakeEl(rect: { width: number; height: number }) {
  const props = new Map<string, string>();
  return {
    props,
    getBoundingClientRect: () => rect,
    style: {
      setProperty: (k: string, v: string) => { props.set(k, v); },
      removeProperty: (k: string) => { props.delete(k); },
      getPropertyValue: (k: string) => props.get(k) || '',
    },
  };
}

function makeWin(): FreezeWindow {
  return {
    ResizeObserver: FakeRO as unknown as new (cb: () => void) => ResizeObserver,
    setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id: number) => globalThis.clearTimeout(id),
  };
}

function setup(rect = { width: 1100, height: 800 }, opts = {}) {
  const iframe = fakeEl(rect);
  const container = fakeEl({ width: rect.width, height: rect.height });
  const win = makeWin();
  const iframeEl = iframe as unknown as HTMLElement;
  (iframeEl as unknown as { ownerDocument: { defaultView: FreezeWindow } }).ownerDocument = { defaultView: win };
  const freezer = createZenFrameFreezer(
    { getIframe: () => iframeEl, getContainer: () => container as unknown as HTMLElement, win },
    opts
  );
  return { freezer, iframe, container, win, FakeRO };
}

describe('zenFrameFreeze：全屏动画期冻结 iframe 尺寸', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeRO.instances = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test('freeze 锁定当前像素宽高并居中锚定（避免随侧栏左边界跳变）；容器 relative+overflow hidden', () => {
    const { freezer, iframe, container } = setup();
    expect(freezer.isFrozen()).toBe(false);
    freezer.freeze();
    expect(freezer.isFrozen()).toBe(true);
    expect(container.props.get('position')).toBe('relative');
    expect(container.props.get('overflow')).toBe('hidden');
    expect(iframe.props.get('position')).toBe('absolute');
    expect(iframe.props.get('left')).toBe('50%');
    expect(iframe.props.get('transform')).toBe('translateX(-50%)');
    expect(iframe.props.get('width')).toBe('1100px');
    expect(iframe.props.get('height')).toBe('800px');
    expect(iframe.props.get('flex')).toBe('none');
    expect(FakeRO.instances).toHaveLength(1);
    expect(FakeRO.instances[0].observed).toBe(container);
  });

  test('容器尺寸稳定 settleMs 后自动解冻：恢复流内 100% 宽，观察器断开', () => {
    const { freezer, iframe, container } = setup();
    freezer.freeze();
    vi.advanceTimersByTime(119);
    expect(freezer.isFrozen()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(freezer.isFrozen()).toBe(false);
    expect(container.props.has('position')).toBe(false);
    expect(container.props.has('overflow')).toBe(false);
    expect(iframe.props.has('position')).toBe(false);
    expect(iframe.props.has('left')).toBe(false);
    expect(iframe.props.has('top')).toBe(false);
    expect(iframe.props.has('transform')).toBe(false);
    expect(iframe.props.has('height')).toBe(false);
    expect(iframe.props.get('width')).toBe('100%');
    expect(iframe.props.get('flex')).toBe('1 1 auto');
    expect(FakeRO.instances[0].disconnected).toBe(true);
  });

  test('动画期间容器持续变化（每 50ms 一次）不会提前解冻；停止 120ms 后才解冻', () => {
    const { freezer } = setup();
    freezer.freeze();
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(50);
      FakeRO.instances[0].fire();
      expect(freezer.isFrozen()).toBe(true);
    }
    vi.advanceTimersByTime(119);
    expect(freezer.isFrozen()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(freezer.isFrozen()).toBe(false);
  });

  test('尺寸异常持续抖动也受 maxMs 上限兜底解冻', () => {
    const { freezer } = setup({ width: 1100, height: 800 }, { settleMs: 120, maxMs: 400 });
    freezer.freeze();
    // 每 50ms 抖一次，settle 永远重置但 maxMs 到点强制解冻
    for (let i = 0; i < 10 && freezer.isFrozen(); i++) {
      vi.advanceTimersByTime(50);
      FakeRO.instances[0].fire();
    }
    expect(freezer.isFrozen()).toBe(false);
  });

  test('iframe 无尺寸（rect 全 0）时不冻结、不写样式', () => {
    const { freezer, iframe, container } = setup({ width: 0, height: 0 });
    freezer.freeze();
    expect(freezer.isFrozen()).toBe(false);
    expect(iframe.props.size).toBe(0);
    expect(container.props.size).toBe(0);
    expect(FakeRO.instances).toHaveLength(0);
  });

  test('重复 freeze（连点）：不覆盖首次冻结尺寸，只重置等待计时', () => {
    const { freezer, iframe } = setup();
    freezer.freeze();
    vi.advanceTimersByTime(100);
    // 冻结后 iframe 可能已被临时改样式（模拟居中），重复 freeze 以首次宽高为准
    iframe.props.set('width', '1100px');
    freezer.freeze();
    expect(FakeRO.instances).toHaveLength(1);
    expect(iframe.props.get('width')).toBe('1100px');
    vi.advanceTimersByTime(119);
    expect(freezer.isFrozen()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(freezer.isFrozen()).toBe(false);
  });

  test('dispose：只清理观察器/定时器不恢复样式（视图关闭/重载 iframe）；之后定时器不再解冻', () => {
    const { freezer, iframe, container } = setup();
    freezer.freeze();
    freezer.dispose();
    expect(freezer.isFrozen()).toBe(false);
    expect(FakeRO.instances[0].disconnected).toBe(true);
    // 样式保持冻结态（iframe 即将被替换/移除，不触发无谓 resize）
    expect(iframe.props.get('position')).toBe('absolute');
    expect(container.props.get('overflow')).toBe('hidden');
    vi.advanceTimersByTime(1000);
    expect(container.props.get('overflow')).toBe('hidden');
  });

  test('onThaw 回调在解冻完成后触发（供退出全屏恢复机身自适应宽度）', () => {
    const onThaw = vi.fn();
    const { freezer } = setup({ width: 1100, height: 800 }, { onThaw });
    freezer.freeze();
    expect(onThaw).not.toHaveBeenCalled();
    vi.advanceTimersByTime(120);
    expect(onThaw).toHaveBeenCalledTimes(1);
  });

  test('主题改 .mod-root padding-bottom 致 iframe 高度 ±8px：解冻时锁回冻结前高度，容器真实高度变化才释放', () => {
    const iframeRect = { width: 1100, height: 728 };
    const onThaw = vi.fn();
    const { freezer, iframe, container } = setup(iframeRect, { onThaw });
    freezer.freeze();
    // 模拟 Bamboo China 侧栏全折后 .mod-root padding-bottom 8→0，iframe 自然高度 728→736
    iframeRect.height = 736;
    vi.advanceTimersByTime(120);
    expect(iframe.props.get('height')).toBe('728px');
    expect(iframe.props.get('flex')).toBe('0 0 auto');
    expect(onThaw).toHaveBeenCalledTimes(1);
    // 高度守护 RO 挂在容器上；容器真实高度变化 >16px（窗口 resize）时释放锁定
    const guardRO = FakeRO.instances[FakeRO.instances.length - 1];
    expect(guardRO.observed).toBe(container);
    container.getBoundingClientRect = () => ({ width: 1100, height: 900 });
    guardRO.fire();
    expect(iframe.props.has('height')).toBe(false);
    expect(iframe.props.get('flex')).toBe('1 1 auto');
  });

  test('deps 不传 win（生产形态 ScrollView）：高度补偿守卫仍能创建并可释放（P2 回归锁）', () => {
    const iframeRect = { width: 1100, height: 728 };
    const iframe = fakeEl(iframeRect);
    const container = fakeEl({ width: 1100, height: 728 });
    const win = makeWin();
    const iframeEl = iframe as unknown as HTMLElement;
    (iframeEl as unknown as { ownerDocument: { defaultView: FreezeWindow } }).ownerDocument = { defaultView: win };
    // 关键差异：deps 不传 win —— 生产调用方（ScrollView.ts）就是这个形态；旧实现 thaw 里
    // 用 deps.win?.ResizeObserver 建释放守卫 → 生产环境守卫永不创建，高度锁无释放路径
    const freezer = createZenFrameFreezer(
      { getIframe: () => iframeEl, getContainer: () => container as unknown as HTMLElement },
      {}
    );
    freezer.freeze();
    iframeRect.height = 736;   // 模拟 Bamboo China 侧栏全折：主题装饰差 8px（≤16px 锁回冻结高度）
    vi.advanceTimersByTime(120);
    expect(iframe.props.get('height')).toBe('728px');
    expect(iframe.props.get('flex')).toBe('0 0 auto');
    const guardRO = FakeRO.instances[FakeRO.instances.length - 1];
    expect(guardRO.observed).toBe(container);   // 【关键】守卫存在（旧实现为空）
    container.getBoundingClientRect = () => ({ width: 1100, height: 900 } as DOMRect);
    guardRO.fire();
    expect(iframe.props.has('height')).toBe(false);
    expect(iframe.props.get('flex')).toBe('1 1 auto');
  });

  test('iframe 高度差超阈值（真实布局变化）不锁高度；无高度差不写 height', () => {
    const a = { width: 1100, height: 728 };
    const f1 = setup(a);
    f1.freezer.freeze();
    a.height = 800;
    vi.advanceTimersByTime(120);
    expect(f1.iframe.props.has('height')).toBe(false);
    expect(f1.iframe.props.get('flex')).toBe('1 1 auto');

    const b = { width: 1100, height: 728 };
    const f2 = setup(b);
    f2.freezer.freeze();
    vi.advanceTimersByTime(120);
    expect(f2.iframe.props.has('height')).toBe(false);
  });
});

describe('wrapSidebarAnimation：原生侧栏折叠动画前冻结 iframe', () => {
  test('collapse/expand 调用前触发 before，保留 this/参数/返回值；解绑后恢复原方法', () => {
    const order: string[] = [];
    const split: SidebarSplit = {
      collapse: function (this: { id: number }, ...args: unknown[]) { order.push(`collapse:${this.id}:${args[0]}`); return 42; },
      expand: function (this: { id: number }) { order.push(`expand:${this.id}`); },
    };
    const owner = { id: 7, split };
    const unwrap = wrapSidebarAnimation(owner.split, () => order.push('before'));
    expect(owner.split.collapse?.call(owner, 3)).toBe(42);
    owner.split.expand?.call(owner);
    expect(order).toEqual(['before', 'collapse:7:3', 'before', 'expand:7']);
    unwrap();
    order.length = 0;
    owner.split.collapse?.call(owner, 9);
    expect(order).toEqual(['collapse:7:9']);
  });

  test('空 split 与双实例嵌套解绑按 LIFO 恢复，不残留钩子', () => {
    expect(() => wrapSidebarAnimation(null, () => { /* 空对象 */ })()).not.toThrow();
    const orig = vi.fn();
    const split: SidebarSplit = { collapse: orig };
    const a = vi.fn(), b = vi.fn();
    const ua = wrapSidebarAnimation(split, a);
    const ub = wrapSidebarAnimation(split, b);
    split.collapse?.();
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).toHaveBeenCalledTimes(1);
    ub();
    split.collapse?.();
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).toHaveBeenCalledTimes(2);
    ua();
    split.collapse?.();
    expect(orig).toHaveBeenCalledTimes(3);
    expect(a).toHaveBeenCalledTimes(2);
  });
});
