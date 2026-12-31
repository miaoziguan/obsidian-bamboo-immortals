// 通用画布手势接线（C3 · 机制收敛）
// 滚轮 / 空格抓手 / 双指捏合 / 平移 三模式共享同一套实现，避免「给便签加了手势、导图漏了」的漂移。
// 模式专属逻辑（卡片/节点拖拽、框选、连线）经回调（adapter.onEmptyPointerDown）注入。
//
// 用法（每模式在初始化时调用）：
//   const hand = CanvasGestures.installSpaceHand(host, { isActive });
//   CanvasGestures.installWheel(host, { isActive, getView, zoomAt, panBy });
//   CanvasGestures.attach(host, {
//     isActive, state: hand.state,
//     getView, setView, getScale, zoomAt, panBy,
//     onEmptyPointerDown: (e) => { ...卡片/节点拖拽 或 框选... },
//     // 可选钩子：onPointerDownAny / onBeforePan / onPanStart / onPanMove / onPanEnd
//     //          onPinchWillStart / onPinchStart / onPinchEnd
//   });
import { CanvasViewport } from './CanvasViewport.js';
import { isFromTextEntry } from '../utils/domRef.js';

// 命中这些元素的指针按下：不触发画布平移/捏合/框选（交给控件自身，或交给 onEmptyPointerDown 之外的逻辑）。
// 注意：.tw-card / .tw-mm-node / .tw-link-anchor 不在其中——它们需要被 onEmptyPointerDown 拿到去拖拽/连线。
// 但 .tw-card 必须含入：点便签本体要回退给便签自己的拖拽/选中逻辑，绝不能触发画布框选或清选（editExit 回归点）。
const CONTROL_SEL = [
  'button', 'input', 'textarea', 'select',
  '.tw-zoom-bar', '.tw-beeper',
  '.tw-card', '.tw-card-resize', '.tw-card-rotate', '.tw-card-link', '.tw-card-delete',
  '.tw-links', '.tw-links-ctl',
  '.tw-mm-search', '.tw-mm-toolbar',
].join(',');

// 「真·交互控件」：即便处于抓手/空格/中键的平移意图下，也必须交还自身（点击/输入/拖角/连线锚点/缩放条）。
// 与 CONTROL_SEL 的差别：移除了 .tw-card / .tw-links —— 它们是「画布内容」，
// 抓手态下应可被平移抓住（对齐 Excalidraw 手工具：选中手工具后整块画布都能拖）。
const INTERACTIVE_SEL = [
  'button', 'input', 'textarea', 'select',
  '.tw-zoom-bar', '.tw-beeper',
  '.tw-card-resize', '.tw-card-rotate', '.tw-card-link', '.tw-card-delete',
  '.tw-links-ctl',
  '.tw-mm-search', '.tw-mm-toolbar',
].join(',');

// 浮层/控件上的滚轮：归其自身滚动（整篇预览只读框、素材抽屉、缩放条、模态对话/菜单），
// 不得被画布平移劫持 —— 与上面的 CONTROL_SEL（指针侧豁免）对称，补齐滚轮侧的同类豁免。
// 回归点：「整篇预览」弹窗在 wrap 内、其 .tw-preview-body 是 overflow:auto 的可滚只读框；
//        若滚轮在此被 preventDefault，预览框滚不动、反而整卷画布在动。
const WHEEL_EXEMPT_SEL = [
  '.tw-preview-modal', '.bm-market-drawer', '.tw-zoom-bar',
  '.tw-level-menu', '[role="dialog"]', '[role="menu"]',
].join(',');

export const CanvasGestures = {
  /** 滚轮：⌘/Ctrl=以光标为焦点缩放；Shift=横移；普通=平移。（单卡缩放快捷键已移除，Alt+滚轮按普通平移处理） */
  installWheel(host, a) {
    const onWheel = (e) => {
      if (!a.isActive()) return;
      // 浮层/控件内的滚轮交给其自身（可滚动只读框等），不驱动画布平移/缩放
      const t = e.target;
      if (t && typeof t.closest === 'function' && t.closest(WHEEL_EXEMPT_SEL)) return;
      // 滚动链：指针落在「可滚动祖先」里、且该方向还能继续滚 → 交给它自己滚，
      // 不抢画布平移。典型场景：纸样卡片 / 写作档的 .tw-card-text 是 overflow:auto 的长文区，
      // 原先滚轮一律被画布劫持，长文根本滚不动。
      {
        let n = t;
        while (n && n !== host && n.nodeType === 1) {
          const max = n.scrollHeight - n.clientHeight;
          if (max > 1) {
            const atTop = n.scrollTop <= 1;
            const atBottom = n.scrollTop >= max - 1;
            if ((e.deltaY < 0 && !atTop) || (e.deltaY > 0 && !atBottom)) return;
          }
          n = n.parentElement;
        }
      }
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) a.zoomAt(e.clientX, e.clientY, CanvasViewport.wheelFactor(e.deltaY));
      else if (e.shiftKey)        a.panBy(-e.deltaY, 0);
      else                        a.panBy(-e.deltaX, -e.deltaY);
    };
    host.addEventListener('wheel', onWheel, { passive: false });
    return () => host.removeEventListener('wheel', onWheel);
  },

  /** 空格=临时抓手 / Hand 工具。返回 { state, toggleHand, destroy }；state.spaceDown/handTool 供 attach 读取。 */
  installSpaceHand(host, a) {
    const state = { spaceDown: false, handTool: false };
    const onKeyDown = (e) => {
      if (e.code !== 'Space' || !a.isActive()) return;
      if (isFromTextEntry(e)) return;       // 输入框内不劫持空格
      state.spaceDown = true;
      if (host) host.classList.add('is-hand');
      e.preventDefault();                    // 避免空格滚动页面
    };
    const onKeyUp = (e) => {
      if (e.code !== 'Space') return;
      state.spaceDown = false;
      if (host && !state.handTool) host.classList.remove('is-hand');
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('keyup', onKeyUp, true);
    const toggleHand = () => {
      state.handTool = !state.handTool;
      if (host) host.classList.toggle('is-hand', state.handTool);
      return state.handTool;
    };
    return {
      state,
      toggleHand,
      destroy() {
        document.removeEventListener('keydown', onKeyDown, true);
        document.removeEventListener('keyup', onKeyUp, true);
      },
    };
  },

  /**
   * 接管画布级指针手势（平移 / 双指捏合 / 空白判定）。
   * @param {Element} host 监听 pointerdown 的元素（功能根或导图层）
   * @param {object} a 见文件头注释
   * @returns detach()
   */
  attach(host, a) {
    const ptrs = new Map();
    // 捏合会话的幂等标记。原判断是 `ptrs.size >= 2`：已有两指时第三根手指落下会再起一套
    // pinch —— 两套 window move/up 监听叠加，一次移动被处理两遍（缩放被连乘两次），
    // 松指时还可能同时触发两次 startPan（平移量也被加倍）。
    let pinchActive = false;
    let endPinch = null;      // 当前捏合会话的摘除函数（见 startPinch）
    let panEnd = null;        // 当前平移会话的摘除函数（见 startPan）；起捏合时用它让位

    const isPanIntent = (e) =>
      !!(a.state.spaceDown || a.state.handTool) ||
      (e.pointerType === 'mouse' && e.button === 1);

    const onDown = (e) => {
      if (!a.isActive()) return;
      const panIntent = isPanIntent(e);
      // 真控件永远交还自身（即便抓手态也不能被平移抢走）
      if (e.target.closest && e.target.closest(INTERACTIVE_SEL)) return;
      // 「抓手/空格/中键」优先于画布内容（卡片/连线）：抓在内容上也能平移；
      // 非平移意图时，画布内容仍交还自身（卡片拖拽 / 节点拖拽 / 连线锚点）。
      if (e.target.closest && e.target.closest(CONTROL_SEL) && !panIntent) return;
      // 仅放行左键(0)与中键(1)；右键等不参与（保留右键菜单）
      if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
      if (a.onPointerDownAny) a.onPointerDownAny(e);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (ptrs.size === 2 && !pinchActive) { // 恰好双指且未处于捏合 → 起捏合（接管，并取消可能已起的框选）
        if (a.onPinchWillStart) a.onPinchWillStart();
        startPinch();
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (panIntent) {                      // 空格/抓手/中键 → 平移（接管，阻止 onEmptyPointerDown 触发框选）
        if (a.onBeforePan) a.onBeforePan();
        startPan({ clientX: e.clientX, clientY: e.clientY, pointerId: e.pointerId });
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      // 普通左键空白 → 交给模式（卡片/节点拖拽 或 框选）
      if (a.onEmptyPointerDown) a.onEmptyPointerDown(e);
    };

    const startPan = (first) => {
      const v = a.getView();
      const x0 = first.clientX, y0 = first.clientY, vx0 = v.x, vy0 = v.y;
      const panPointerId = first.pointerId;
      if (a.onPanStart) a.onPanStart();
      // rAF 合帧：高刷/触控板 pointermove 可达 120~240Hz，一帧内只应用最新坐标一次，
      // 避免每次事件都跑完整视野更新（导图还含备注卡 rect 测量 → 强制同步布局）。
      let raf = 0, lastX = x0, lastY = y0;
      const apply = () => {
        raf = 0;
        a.setView({ x: vx0 + (lastX - x0), y: vy0 + (lastY - y0), scale: a.getScale() });
        if (a.onPanMove) a.onPanMove();
      };
      const move = (ev) => {
        // 只认起始这一根手指；第二指（捏合）的 move 不驱动平移，避免平移与缩放叠加
        if (panPointerId != null && ev.pointerId !== panPointerId) return;
        const raw = (typeof ev.getCoalescedEvents === 'function') ? ev.getCoalescedEvents() : null;
        const pt = (raw && raw.length) ? raw[raw.length - 1] : ev;
        lastX = pt.clientX; lastY = pt.clientY;
        if (!raf && typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(apply);
        else if (!raf) apply();   // 无 rAF 环境同步兜底
      };
      const up = (ev) => {
        // 只认起始指抬起；其他手指的 up 不得提前结束平移
        if (panPointerId != null && ev && ev.pointerId !== panPointerId) return;
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        if (lastX !== x0 || lastY !== y0) apply();   // 松手补一次终态，不丢最后一帧
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        panEnd = null;
        if (a.onPanEnd) a.onPanEnd();
      };
      panEnd = up;   // 供 startPinch 取消：二指起捏合时平移让位（否则平移 + 缩放同时生效）
      window.addEventListener('pointermove', move, { passive: true });
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    };

    const startPinch = () => {
      if (pinchActive) return;              // 幂等：绝不叠加第二套 move/up 监听
      if (panEnd) panEnd();                 // 平移让位给捏合，避免平移 + 缩放叠加
      pinchActive = true;
      if (a.onPinchStart) a.onPinchStart();
      let last = null;
      // 会话收尾函数：抬手 / 功能失活兜底 / detach 三条路径都要能整齐摘除，
      // 否则会留下摘不掉的 window 监听（原实现在「三指」等路径上就有这个洞）。
      const move = (ev) => {
        if (ptrs.has(ev.pointerId)) ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
        const ps = Array.from(ptrs.values());
        if (ps.length < 2) return;
        const dist = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y);
        const mid = { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2 };
        if (last && last.dist > 0) {
          // 以中点为焦点缩放 + 内容跟随中点移动（Excalidraw 手感）
          a.zoomAt(mid.x, mid.y, dist / last.dist);
          const v = a.getView();
          a.setView({ x: v.x + (mid.x - last.mid.x), y: v.y + (mid.y - last.mid.y), scale: a.getScale() });
        }
        last = { dist, mid };
      };
      const up = (ev) => {
        if (ptrs.has(ev.pointerId)) ptrs.delete(ev.pointerId);
        if (ptrs.size >= 2) return;          // 还有两指以上，继续捏合
        endPinch();                          // 摘监听 + 复位会话标记，允许下次重新起捏合
        if (a.onPinchEnd) a.onPinchEnd();
        if (ptrs.size === 1) {               // 松一指 → 剩一根续平移，避免「松一指就卡住」
          const p = Array.from(ptrs.values())[0];
          startPan({ clientX: p.x, clientY: p.y });
        }
      };
      endPinch = () => {
        pinchActive = false;
        endPinch = null;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
      };
      window.addEventListener('pointermove', move, { passive: true });
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    };

    // 兜底：任何抬起都从指针表移除（即便不是本次平移/捏合的手指），保证 ptrs.size 在收尾时正确
    const onUpGlobal = (ev) => {
      if (!a.isActive()) {
        ptrs.clear();
        // 功能失活时会话一并作废：否则 pinchActive 会卡在 true，下次捏合被幂等守卫挡住
        if (endPinch) endPinch();
        return;
      }
      ptrs.delete(ev.pointerId);
    };

    host.addEventListener('pointerdown', onDown);
    window.addEventListener('pointerup', onUpGlobal);
    window.addEventListener('pointercancel', onUpGlobal);

    return () => {
      if (endPinch) endPinch();   // 进行中的捏合会话随 attach 一起收尾，不留 window 监听
      host.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUpGlobal);
      window.removeEventListener('pointercancel', onUpGlobal);
    };
  },
};

// 测试 harness（loadModule 剥离 import）兼容：挂到 globalThis
if (typeof globalThis !== 'undefined') {
  globalThis.CanvasGestures = CanvasGestures;
}
