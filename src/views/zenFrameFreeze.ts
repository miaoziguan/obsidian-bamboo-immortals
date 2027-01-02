/**
 * zenFrameFreeze.ts — 「一键全屏」动画期 iframe 尺寸冻结
 *
 * 根因（实测）：Obsidian 的侧栏折叠/展开（`leftSplit.collapse()/expand()`）是逐帧宽度动画
 * （约 300ms）—— 主区宽度每帧都在变。若 iframe 跟着逐帧 resize，浏览器每帧都要重建
 * iframe 的排版与光栅（Playwright 实测 ~20ms/帧，16 帧合计 ~360ms 主线程忙，扣掉内容后
 * 依然 ~24ms/帧）；肉眼就是整段切换掉到 15~20fps 的卡顿。
 *
 * 策略：折叠/展开动画开始前把 iframe 冻结成当前像素尺寸（绝对定位居中、容器 overflow:hidden），
 * 用 ResizeObserver 盯容器宽度，等「尺寸稳定 settleMs」后一次性解冻回 100% 宽 ——
 * 整段动画只发生一次 iframe 重排（实测 ~10ms，对比逐帧 360ms）。
 *
 * 为什么必须居中锚定（left:50% + translateX(-50%)）而不是左锚定（left:0）：
 * 真实 Obsidian 采样（705px → 1470px 容器）：容器左边界随左侧栏折叠移动 ~344px，
 * 而容器中心只移动 ~38px。左锚定会让 iframe 跟着容器左边界一次跳 344px（漂移更严重）；
 * 居中锚定让 iframe 中心跟随容器中心平移 ~38px，且与解冻后 iframe 中心重合 ——
 * 配合全屏态机身宽度锁定（scroll:zen-frame），打字机机身中心全程零跳变。
 *
 * 动画期间 iframe 内部完全不 resize（也不会触发 webapp 里 `_cullRo`/`_observeScale` 的逐帧重活）。
 * 容器若根本没有尺寸变化（两侧栏本就折叠等），settleMs 后即解冻，无副作用。
 */

/** 只声明本模块实际用到的窗口能力（DOM 的 timer 返回 number；避免与 Node 类型冲突） */
export interface FreezeWindow {
  ResizeObserver?: new (cb: () => void) => ResizeObserver;
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
}

export interface ZenFrameFreezeDeps {
  /** 当前 iframe（可能为 null：挂载中 / 已销毁） */
  getIframe: () => HTMLElement | null;
  /** iframe 的父容器（`bamboo-scroll-container`） */
  getContainer: () => HTMLElement | null;
  /** 兜底窗口（iframe/ownerDocument 不可用时回退用） */
  win?: FreezeWindow;
}

export interface ZenFrameFreezeOptions {
  /** 容器尺寸「稳定」判定窗口（ms）：末次变化后超过该时长视为动画结束 */
  settleMs?: number;
  /** 解冻上限（ms）：容器尺寸异常持续变化（连点/窗口一直抖）也保证解冻 */
  maxMs?: number;
  /** 解冻完成回调：退出全屏时可在布局恢复后解除宿主内部的内容锁定 */
  onThaw?: () => void;
}

export interface ZenFrameFreezer {
  /** 冻结 iframe 到当前像素尺寸并开始等待尺寸稳定；已在冻结态则只重置等待计时 */
  freeze(): void;
  /** 立即解冻并恢复 iframe 的流内 100% 宽（一次性 resize） */
  thaw(): void;
  /** 只清理观察器/定时器、不恢复样式（视图关闭 / 重载 iframe 时用） */
  dispose(): void;
  isFrozen(): boolean;
}

interface FreezeSession {
  win: FreezeWindow;
  ro: ResizeObserver | null;
  settleTimer: number | null;
  maxTimer: number | null;
  frozenHeight: number;
}

const DEFAULT_SETTLE_MS = 120;
const DEFAULT_MAX_MS = 900;
/** 主题装饰性底部留白（如 Bamboo China 的 .mod-root padding-bottom 8px）的最大补偿幅度；
 *  超过此值视为真实布局变化（如窗口调整/标题栏显隐），不再锁高度。 */
const HEIGHT_COMPENSATE_MAX = 16;

function setProps(el: HTMLElement, props: Record<string, string>): void {
  for (const k of Object.keys(props)) el.style.setProperty(k, props[k]);
}

function clearProps(el: HTMLElement, props: string[]): void {
  for (const k of props) el.style.removeProperty(k);
}

export function createZenFrameFreezer(
  deps: ZenFrameFreezeDeps,
  opts: ZenFrameFreezeOptions = {}
): ZenFrameFreezer {
  const settleMs = typeof opts.settleMs === 'number' ? opts.settleMs : DEFAULT_SETTLE_MS;
  const maxMs = typeof opts.maxMs === 'number' ? opts.maxMs : DEFAULT_MAX_MS;
  let session: FreezeSession | null = null;
  /** 解冻后高度补偿的解除句柄（容器真实高度变化时释放，视图关闭时清理） */
  let heightGuard: (() => void) | null = null;

  /** 重设「尺寸稳定后解冻」的防抖定时器（每次容器尺寸变化都会调用） */
  const arm = (): void => {
    const s = session;
    if (!s) return;
    if (s.settleTimer !== null) {
      try { s.win.clearTimeout(s.settleTimer); } catch { /* 窗口已销毁忽略 */ }
    }
    s.settleTimer = s.win.setTimeout(() => {
      if (!session) return;
      session.settleTimer = null;
      thaw();
    }, settleMs);
  };

  /** 解冻上限计时（从冻结时刻起算的绝对上限，不随容器抖动重置；连点重新冻结时重置） */
  const resetMaxTimer = (): void => {
    const s = session;
    if (!s) return;
    if (s.maxTimer !== null) {
      try { s.win.clearTimeout(s.maxTimer); } catch { /* 同上 */ }
    }
    s.maxTimer = s.win.setTimeout(() => {
      if (!session) return;
      session.maxTimer = null;
      thaw();
    }, maxMs);
  };

  /** 拆除会话（断开观察器 + 清定时器 + 释放高度补偿），返回被拆的会话 */
  const teardown = (): FreezeSession | null => {
    const s = session;
    if (!s) return null;
    session = null;
    try { if (s.ro) s.ro.disconnect(); } catch { /* 忽略 */ }
    try { if (s.settleTimer !== null) s.win.clearTimeout(s.settleTimer); } catch { /* 忽略 */ }
    try { if (s.maxTimer !== null) s.win.clearTimeout(s.maxTimer); } catch { /* 忽略 */ }
    if (heightGuard) { heightGuard(); heightGuard = null; }
    s.ro = null;
    s.settleTimer = null;
    s.maxTimer = null;
    return s;
  };

  const thaw = (): void => {
    const s = teardown();
    if (!s) return;
    const container = deps.getContainer();
    const iframe = deps.getIframe();
    if (container) clearProps(container, ['position', 'overflow']);
    if (iframe) {
      // 恢复 _mountWebapp 里设定的流内样式（flex:1 1 auto; width:100%），一次性完成新宽度布局
      clearProps(iframe, ['position', 'left', 'top', 'transform', 'height']);
      setProps(iframe, { width: '100%', flex: '1 1 auto' });
      // 主题（如 Bamboo China）按侧栏开合改 .mod-root 的 padding-bottom（8px↔0），
      // 会让 iframe 高度在进出全屏时跳 ±8px、机身垂直居中随之上/下移。
      // 小幅装饰差以冻结前高度为准锁住，使画布与打字机全程零垂直位移；
      // 真实容器高度变化（窗口 resize）超过阈值时自动释放，不阻碍自适应。
      const natural = iframe.getBoundingClientRect().height;
      const diff = natural - s.frozenHeight;
      if (natural > 0 && Math.abs(diff) > 0.5 && Math.abs(diff) <= HEIGHT_COMPENSATE_MAX) {
        setProps(iframe, { height: `${s.frozenHeight}px`, flex: '0 0 auto' });
        // 【P2】高度补偿释放守卫改用 freeze 时解析出的真实窗口（session.win）：此前用
        // deps.win?.ResizeObserver，而生产调用方从不传 deps.win（测试显式传了，掩盖缺口）
        // → 守卫在生产环境永不创建，补偿高度锁一旦挂上就没有任何释放路径，
        // 窗口 resize 后画布高度永久停在冻结值（裁切/死区），直到下一次 freeze/thaw。
        const RO = (s.win && s.win.ResizeObserver) ? s.win.ResizeObserver : deps.win?.ResizeObserver;
        const baseH = container ? container.getBoundingClientRect().height : 0;
        if (container && RO) {
          const guardRO = new RO(() => {
            if (Math.abs(container.getBoundingClientRect().height - baseH) > HEIGHT_COMPENSATE_MAX) {
              clearProps(iframe, ['height']);
              setProps(iframe, { flex: '1 1 auto' });
              guardRO.disconnect();
              heightGuard = null;
            }
          });
          guardRO.observe(container);
          heightGuard = () => { guardRO.disconnect(); heightGuard = null; };
        }
      }
    }
    if (opts.onThaw) opts.onThaw();
  };

  const freeze = (): void => {
    if (session) { resetMaxTimer(); arm(); return; }
    const iframe = deps.getIframe();
    const container = deps.getContainer();
    if (!iframe || !container) return;
    const rect = iframe.getBoundingClientRect();
    if (!(rect.width > 0) || !(rect.height > 0)) return;
    const win = ((iframe.ownerDocument && iframe.ownerDocument.defaultView) || deps.win) as
      unknown as FreezeWindow | null;
    if (!win) return;
    // 容器：相对定位（作绝对定位包含块）+ 裁切；iframe：居中并锁定当前像素宽高
    // 居中锚定使 iframe 中心跟随容器中心，解冻后中心重合，不随侧栏左边界跳变
    setProps(container, { position: 'relative', overflow: 'hidden' });
    setProps(iframe, {
      position: 'absolute',
      left: '50%',
      top: '0',
      transform: 'translateX(-50%)',
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      flex: 'none',
    });
    session = { win, ro: null, settleTimer: null, maxTimer: null, frozenHeight: rect.height };
    if (typeof win.ResizeObserver === 'function') {
      session.ro = new win.ResizeObserver(() => arm());
      session.ro.observe(container);
    }
    resetMaxTimer();
    arm();
  };

  const dispose = (): void => { teardown(); };

  return { freeze, thaw, dispose, isFrozen: () => !!session };
}

/** Obsidian 侧栏对象的最小契约（collapse/expand 是逐帧宽度动画的入口） */
export interface SidebarSplit {
  collapse?: (...args: unknown[]) => unknown;
  expand?: (...args: unknown[]) => unknown;
}

/** 在侧栏 collapse/expand 启动前挂钩冻结 iframe：把冻结机制从「一键全屏专属」提升为
 *  任意侧栏折叠动画通用，避免原生单独折叠左栏时 iframe 逐帧 resize 引发布局跳变/掉帧。
 *  返回解绑函数（视图关闭时恢复原方法）；重复包装同一 split 时以最外层为准，解按 LIFO 生效。 */
const WRAPPER_ORIG = Symbol('zenFreezeWrapOrig');

export function wrapSidebarAnimation(
  split: SidebarSplit | null | undefined,
  onBefore: () => void
): () => void {
  if (!split) return () => { /* 无侧栏对象无需解绑 */ };
  const unwraps: Array<() => void> = [];
  for (const key of ['collapse', 'expand'] as const) {
    const orig = split[key];
    if (typeof orig !== 'function') continue;
    const wrapped = function (this: unknown, ...args: unknown[]): unknown {
      onBefore();
      return orig.apply(this, args);
    };
    (wrapped as unknown as { [key: symbol]: unknown })[WRAPPER_ORIG] = orig;
    split[key] = wrapped;
    // 【P3·双 leaf】双画中卷并存时按打开顺序（FIFO）关闭：此前 unwrap 只认「自己仍是栈顶」，
    // 先关的视图空转、后关的把已关闭视图的包装函数还原回 split（死闭包永久持有旧实例）。
    // 改为沿包装链向内找最近一层仍是「我包装的」的层并解一层 —— 与打开顺序无关。
    unwraps.push(() => {
      let cur: unknown = split[key];
      // 自己的包装还在当前槽位 → 直接解
      if (cur === wrapped) { split[key] = orig; return; }
      // 否则沿链找「标记着 orig === 我原函数」的包装层，把它替换回 orig（穿透多层包装）
      let guard = 0;
      while (cur && typeof cur === 'function' && guard < 16) {
        const innerOrig = (cur as unknown as { [key: symbol]: unknown })[WRAPPER_ORIG];
        if (innerOrig === orig) { split[key] = orig; return; }
        cur = typeof innerOrig === 'function' ? innerOrig : undefined;
        guard += 1;
      }
    });
  }
  return () => { for (const u of unwraps) u(); };
}
