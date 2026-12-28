/**
 * 统一指针拖拽内核（行业基线：Pointer Events + setPointerCapture + 几何预缓存 + 立即直写）。
 *
 * 约定：
 *  · canStart(e) 判定是否接管本次 pointerdown；
 *  · onStart(e) 在按下瞬间一次性测量并缓存几何（此后拖拽中禁止 DOM 布局读取），
 *    返回的 geom 会连同 x0/y0 一起传给 onFrame；
 *  · onFrame(pt, geom) 在每次过阈值的指针更新立即执行（无额外 rAF 排队），
 *    只做纯计算 + 单元素合成层写入；优先监听 Chromium/Electron 的 pointerrawupdate
 *    （不经 rAF 合并、比 pointermove 更早送达）并用 getCoalescedEvents() 取最新坐标，
 *    不支持时退回 pointermove；
 *  · onEnd(moved, geom) 在 pointerup / pointercancel / lostpointercapture 三路收口时
 *    调用且仅调用一次；拖拽未过阈值（默认 3px，把手可设 0）时 moved=false，点击语义不受影响。
 */
const DragKernel = {
  bind(el, opts) {
    if (!el) return () => {};
    const threshold = opts.threshold == null ? 3 : opts.threshold;
    let session = null;

    const finish = (ev) => {
      if (!session) return;
      if (ev && ev.pointerId != null && ev.pointerId !== session.pid) return;
      const s = session;
      session = null;
      if (s.winCleanup) s.winCleanup();
      el.removeEventListener(s.moveType, s.onMove);
      el.removeEventListener('pointerup', finish);
      el.removeEventListener('pointercancel', finish);
      el.removeEventListener('lostpointercapture', finish);
      if (s.captured && typeof el.releasePointerCapture === 'function') {
        try { el.releasePointerCapture(s.pid); } catch (_) { /* 已自动释放 */ }
      }
      if (opts.onDragEnd) opts.onDragEnd(s.moved, s.geom);
      if (opts.onEnd) opts.onEnd(s.moved, s.geom);
    };

    const onDown = (e) => {
      if (session || e.isPrimary === false) return;
      if (typeof e.button === 'number' && e.button !== 0) return;
      if (opts.canStart && !opts.canStart(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const geom = Object.assign({ x0: e.clientX, y0: e.clientY }, opts.onStart ? opts.onStart(e) : null);
      let captured = false;
      // 捕获后即使指针移出元素/iframe 边界也持续收到 pointermove，避免快速拖动跟丢
      if (typeof el.setPointerCapture === 'function' && e.pointerId != null) {
        try { el.setPointerCapture(e.pointerId); captured = true; } catch (_) { /* 退回 window 监听 */ }
      }
      // pointerrawupdate 不经 rAF 合并，比 pointermove 更早送达；getCoalescedEvents 取最新采样点
      const moveType = ('onpointerrawupdate' in el) ? 'pointerrawupdate' : 'pointermove';
      const pick = (ev) => {
        if (typeof ev.getCoalescedEvents === 'function') {
          const evs = ev.getCoalescedEvents();
          if (evs && evs.length) return evs[evs.length - 1];
        }
        return ev;
      };
      const s = {
        pid: e.pointerId, geom, captured, moveType,
        last: { x: e.clientX, y: e.clientY },
        moved: false, winCleanup: null,
      };
      const onMove = (ev) => {
        if (ev.pointerId != null && ev.pointerId !== s.pid) return;
        const p = pick(ev);
        s.last = { x: p.clientX, y: p.clientY };
        if (!s.moved) {
          const dx = s.last.x - geom.x0;
          const dy = s.last.y - geom.y0;
          if (dx * dx + dy * dy <= threshold * threshold) return;
          s.moved = true;
          if (opts.onDragStart) opts.onDragStart(s.geom);
        }
        if (opts.onFrame) opts.onFrame(s.last, s.geom);
      };
      s.onMove = onMove;
      session = s;
      el.addEventListener(moveType, onMove);
      el.addEventListener('pointerup', finish);
      el.addEventListener('pointercancel', finish);
      el.addEventListener('lostpointercapture', finish);
      // 无 pointer capture 能力时补挂 window，确保移出元素/iframe 仍能收尾
      if (!captured) {
        const winUp = (ev) => finish(ev);
        window.addEventListener(moveType, onMove);
        window.addEventListener('pointerup', winUp);
        window.addEventListener('pointercancel', winUp);
        s.winCleanup = () => {
          window.removeEventListener(moveType, onMove);
          window.removeEventListener('pointerup', winUp);
          window.removeEventListener('pointercancel', winUp);
        };
      }
    };

    el.addEventListener('pointerdown', onDown);
    return () => {
      el.removeEventListener('pointerdown', onDown);
      if (session) finish();
    };
  },
};

if (typeof globalThis !== 'undefined') globalThis.DragKernel = DragKernel;
export { DragKernel };
