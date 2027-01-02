/**
 * pointerSession.js — 统一指针手势会话（move / up / cancel 三通道 + 幂等清理）
 *
 * 背景（2027-01-01 全量审计的教训）：手势代码手写 document.addEventListener 三件套时
 * 反复漏掉 pointercancel（素材拖拽/旋转/缩放、连线拖出、框选共 5 处），后果从监听残留、
 * 预览线悬挂到「取消后下一次任意 pointerup 在旧落点误建连线」。统一收口后：
 *  - 三通道强制成对注册与清理（不再依赖每处人肉对称）；
 *  - onCancel 缺省回落到 onUp（收尾语义），需要「取消不执行副作用」的手势显式传 onCancel；
 *  - 返回 handle.cancel() 供外部主动取消（如双指捏合让位给缩放），语义与 pointercancel 一致。
 *
 * 已知取舍：只收 document 级监听（手势都挂在 document 上）；target 参数留给需要挂
 * 特定元素的场景。不处理 pointercapture（由调用方自己 setPointerCapture/release）。
 */
export const PointerSession = {
  /**
   * @param {object} opts
   * @param {(e: PointerEvent) => void} opts.onMove   移动回调
   * @param {(e?: PointerEvent) => void} opts.onUp    松手收尾（必传：正常结束与缺省 cancel 都走它）
   * @param {(e?: PointerEvent) => void} [opts.onCancel] 取消收尾；缺省=onUp（收尾提交型手势）
   * @param {boolean} [opts.passive]  pointermove 是否 passive（默认 false；不调 preventDefault 时传 true 省合成器等待）
   * @param {EventTarget} [opts.target] 监听目标（默认 document）
   * @returns {{ cancel: () => void }} 幂等句柄：cancel() 清理监听并走 onCancel 语义
   */
  start(opts) {
    const o = opts || {};
    const target = o.target || document;
    let done = false;
    const onMove = (e) => { if (!done && o.onMove) o.onMove(e); };
    const finish = (e, isCancel) => {
      if (done) return;
      done = true;
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onCancel);
      if (isCancel) {
        if (o.onCancel) o.onCancel(e);
        else if (o.onUp) o.onUp(e);
      } else if (o.onUp) {
        o.onUp(e);
      }
    };
    const onUp = (e) => finish(e, false);
    const onCancel = (e) => finish(e, true);
    target.addEventListener('pointermove', onMove, o.passive ? { passive: true } : undefined);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onCancel);
    return { cancel: () => finish(null, true) };
  },
};

// 与 TypewriterStore 同款自挂：loadModule 测试环境剥离 import 后靠全局解析
if (typeof window !== 'undefined') window.PointerSession = PointerSession;
