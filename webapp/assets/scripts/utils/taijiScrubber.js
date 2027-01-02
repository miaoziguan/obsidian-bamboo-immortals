/**
 * taijiScrubber.js — 垂直「太极滑轨」组件（与横向货架同一套「发丝轨 + 玉质太极钮」语言）
 *
 * 滑块与横向 .bm-market-shelf-scrubber 完全同源（26px 玉质半球太极钮 + 16px 太极 SVG），
 * 只是行走方向改为纵向（translateY 行程 = 轨高 − 珠径）。
 * 竖向的关键坑是「珠被边缘挡住」：滑轨贴右缘（right: 6px）+ 珠半径 13px → 珠右侧伸出
 * 容器 6px 被 overflow 裁掉。解法见 CSS：滑轨内移到 right: var(--space-16)（16px，珠右缘
 * 距容器右缘 3px 完整显示），同时给滚动容器右侧留「安全带」padding-right（珠不压内容）。
 * 几何/交互与横向同构：
 *  - 细轨贴宿主右缘（top/bottom 留边），珠在轨上纵向行走（translateY 行程）；
 *  - 几何与拖拽/键盘/scroll/RO 同步逻辑与横向 _bindShelfScrubber/_syncShelfScrubber 同构；
 *  - host 加 has-taiji-scrubber 类，CSS 据此做「悬停宿主才显形」；内容不足一屏 is-idle 隐藏；
 *  - setScroller 支持滚动容器换代（文件画廊每次重渲 replaceChildren 换 body 节点）；
 *  - destroy 幂等清理全部监听/RO/DOM（生命周期闸门要求对称）。
 *
 * 状态字段与监听引用都收在返回句柄内部，不污染宿主对象。
 */
const SVG_TAIJI =
  '<svg viewBox="0 0 64 64" aria-hidden="true">' +
    '<circle class="tw-taiji-field" cx="32" cy="32" r="30"></circle>' +
    '<path class="tw-taiji-yin" d="M32 2 A30 30 0 0 0 32 62 A15 15 0 0 1 32 32 A15 15 0 0 0 32 2 Z"></path>' +
    '<circle class="tw-taiji-eye-light" cx="32" cy="17" r="4"></circle>' +
    '<circle class="tw-taiji-eye-dark" cx="32" cy="47" r="4"></circle>' +
  '</svg>';

export const TaijiScrubber = {
  /**
   * 在宿主容器内挂一条垂直太极滑轨。
   * @param {{ host: HTMLElement, scroller: HTMLElement, label?: string }} opts
   * @returns {{ el: HTMLElement, setScroller: (s: HTMLElement) => void, sync: () => void, destroy: () => void }}
   */
  attachVertical(opts) {
    const o = opts || {};
    const host = o.host;
    let scroller = o.scroller || null;
    if (!host) return { el: null, setScroller() {}, sync() {}, destroy() {} };
    host.classList.add('has-taiji-scrubber');

    const bar = document.createElement('div');
    bar.className = 'bm-taiji-scrubber is-vertical';
    bar.setAttribute('role', 'slider');
    bar.tabIndex = 0;
    bar.setAttribute('aria-label', o.label || '滚动滑轨');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', '0');
    const thumb = document.createElement('div');
    thumb.className = 'bm-taiji-scrubber-thumb';
    thumb.innerHTML = SVG_TAIJI;   // 常量 SVG（与横向货架同一图案），无用户数据
    bar.appendChild(thumb);
    host.appendChild(bar);

    const TW = 26;   // 太极珠固定直径，与 CSS 一致
    // 【对齐滚动区】滑轨此前相对宿主 top/bottom 12px 贯穿整容器——会盖住抽屉/画廊
    // 头部工具条（观感差、且可能挡按钮）。改为对齐滚动容器（body）的上下边界：
    // 顶 = scroller.offsetTop + 8，高 = scroller.clientHeight - 16（RO/换代/窗口 resize 时重算）。
    const place = () => {
      if (!scroller) return;
      const top = scroller.offsetTop || 0;
      const h = scroller.clientHeight || 0;
      if (h <= 0) { bar.style.top = '0px'; bar.style.height = '0px'; return; }
      bar.style.top = (top + 8) + 'px';
      bar.style.height = Math.max(0, h - 16) + 'px';
      bar.style.bottom = 'auto';
    };
    const geometry = () => {
      const bh = bar.clientHeight || 1;
      const travel = Math.max(0, bh - TW);
      const maxScroll = scroller ? Math.max(0, scroller.scrollHeight - scroller.clientHeight) : 0;
      return { bh, travel, maxScroll };
    };
    const sync = () => {
      if (!bar.isConnected) return;
      const g = geometry();
      // 仅当确实有可滚动余量时才夹取：maxScroll=0（布局未就绪/隐藏中测量为 0）时不能
      // 把真实 scrollTop 清 0（否则内容渲染前的一次 sync 会抹掉滚动位置）。
      if (scroller && g.maxScroll > 0 && scroller.scrollTop > g.maxScroll) scroller.scrollTop = g.maxScroll;
      bar.classList.toggle('is-idle', g.maxScroll <= 0);
      const ratio = g.maxScroll > 0 ? Math.max(0, Math.min(1, (scroller ? scroller.scrollTop : 0) / g.maxScroll)) : 0;
      thumb.style.transform = 'translateY(' + Math.round(ratio * g.travel) + 'px)';
      bar.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
    };
    const applyRatio = (ratio) => {
      const g = geometry();
      if (!scroller || g.maxScroll <= 0) return;
      scroller.scrollTop = Math.max(0, Math.min(1, ratio)) * g.maxScroll;
      sync();
    };

    // ── 拖拽 / 点轨（与横向货架滑轨同构：setPointerCapture + pointercancel 对称收尾）──
    let drag = null;
    const onDown = (e) => {
      if (e.button != null && e.button !== 0) return;
      const g = geometry();
      if (g.maxScroll <= 0) return;
      const rect = bar.getBoundingClientRect();
      const y = e.clientY - rect.top;
      const curTop = parseFloat((thumb.style.transform || '').replace(/[^0-9.-]/g, '')) || 0;
      const onThumb = y >= curTop && y <= curTop + TW;
      drag = { id: e.pointerId, grab: onThumb ? y - curTop : TW / 2 };
      try { bar.setPointerCapture(e.pointerId); } catch (_) { /* 忽略 */ }
      bar.classList.add('is-dragging');
      applyRatio((y - drag.grab) / Math.max(1, g.travel));
    };
    const onMove = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const rect = bar.getBoundingClientRect();
      applyRatio((e.clientY - rect.top - drag.grab) / Math.max(1, geometry().travel));
    };
    const onEnd = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      bar.classList.remove('is-dragging');
      try { bar.releasePointerCapture(e.pointerId); } catch (_) { /* 忽略 */ }
    };
    const onKey = (e) => {
      const step = 120;
      if (!scroller) return;
      if (e.key === 'ArrowDown') scroller.scrollTop += step;
      else if (e.key === 'ArrowUp') scroller.scrollTop -= step;
      else if (e.key === 'Home') scroller.scrollTop = 0;
      else if (e.key === 'End') scroller.scrollTop = scroller.scrollHeight;
      else return;
      e.preventDefault();
      sync();
    };
    const onBlur = () => { drag = null; bar.classList.remove('is-dragging'); };
    const onResize = () => { place(); sync(); };
    bar.addEventListener('pointerdown', onDown);
    bar.addEventListener('pointermove', onMove);
    bar.addEventListener('pointerup', onEnd);
    bar.addEventListener('pointercancel', onEnd);
    bar.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onResize);

    // ── 滚动容器绑定（可换代：setScroller 摘旧绑新）──
    const onScroll = () => sync();
    let ro = null;
    const bindScroller = (next) => {
      if (scroller === next) return;
      if (scroller) scroller.removeEventListener('scroll', onScroll);
      if (ro) { ro.disconnect(); ro = null; }
      scroller = next || null;
      if (scroller) {
        scroller.addEventListener('scroll', onScroll, { passive: true });
        // 容器尺寸变化（窗口/侧栏/抽屉开合）与内容高度变化（RO 观察容器盒 + 内容首子级）都补一次同步
        if (typeof ResizeObserver === 'function') {
          ro = new ResizeObserver(() => { place(); sync(); });
          ro.observe(scroller);
          if (scroller.firstElementChild) ro.observe(scroller.firstElementChild);
        }
      }
      place();
      sync();
    };
    if (scroller) scroller.addEventListener('scroll', onScroll, { passive: true });
    if (scroller && typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => { place(); sync(); });
      ro.observe(scroller);
      if (scroller.firstElementChild) ro.observe(scroller.firstElementChild);
    }
    place();
    sync();

    return {
      el: bar,
      setScroller(next) { bindScroller(next); },
      sync,
      destroy() {
        bar.removeEventListener('pointerdown', onDown);
        bar.removeEventListener('pointermove', onMove);
        bar.removeEventListener('pointerup', onEnd);
        bar.removeEventListener('pointercancel', onEnd);
        bar.removeEventListener('keydown', onKey);
        window.removeEventListener('blur', onBlur);
        window.removeEventListener('resize', onResize);
        if (scroller) scroller.removeEventListener('scroll', onScroll);
        if (ro) { ro.disconnect(); ro = null; }
        if (bar.parentNode) bar.parentNode.removeChild(bar);
        host.classList.remove('has-taiji-scrubber');
        scroller = null;
      },
    };
  },
};

// 与 TypewriterStore 同款自挂：loadModule 测试环境剥离 import 后靠全局解析
if (typeof window !== 'undefined') window.TaijiScrubber = TaijiScrubber;
