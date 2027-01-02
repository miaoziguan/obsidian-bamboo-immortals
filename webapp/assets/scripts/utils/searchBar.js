/**
 * searchBar.js — 头部下方搜索条组件（两种表达，按容器分开对待）
 *
 * · 横向素材货架：头部 ⌕ 方钮触发，点击后搜索条在头行下方占一行展开
 *   （货架整行增高 40px，不压矮 134px 轨道）；再点 ⌕ / Esc / 空输入失焦收回。
 * · 竖向素材市场与文件管理（画廊/抽屉）：搜索条常驻显示、无 ⌕ 触发钮。
 *
 * 两处共用同一套 120ms 防抖 / Esc / × 清空 / 幂等绑定逻辑。
 */
const SEARCH_ICON =
  '<svg class="bm-market-search-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/>' +
  '</svg>';

export const SearchBar = {
  /** 头部 ⌕ 触发钮（工具栏同款方钮，始终可见） */
  buttonHtml(cls = 'bm-market-search-toggle') {
    return '<button type="button" class="' + cls + '" aria-label="搜索" aria-expanded="false" title="搜索">' + SEARCH_ICON + '</button>';
  },

  /** 头部下方搜索条（毛玻璃胶囊；alwaysVisible=true 时常驻，否则默认收起等 ⌕ 展开） */
  barHtml(o = {}) {
    const opts = o || {};
    const label = opts.label || '搜索';
    const placeholder = opts.placeholder || '搜索…';
    const extraCls = opts.cls ? ' ' + opts.cls : '';
    return '<div class="bm-market-searchbar' + extraCls + '"' + (opts.alwaysVisible ? '' : ' hidden') + '>' +
      SEARCH_ICON +
      '<input type="search" class="bm-market-search" aria-label="' + label + '" placeholder="' + placeholder + '" autocomplete="off" spellcheck="false">' +
      '<button type="button" class="bm-market-search-clear" aria-label="清空搜索" title="清空搜索" hidden>×</button>' +
      (opts.showCount ? '<span class="bm-market-result-count" aria-live="polite"></span>' : '') +
    '</div>';
  },

  /**
   * 绑定展开/收起 + 查询提交。
   * @param {{ host: HTMLElement, btn: HTMLElement, onQuery: (q:string)=>void,
   *           onDraft?: (q:string)=>void,
   *           getQuery?: ()=>string, setTimer?: (t:number)=>void, getTimer?: ()=>number,
   *           query?: string, debounceMs?: number, onOpenChange?: (open:boolean)=>void }} o
   * @returns {{ open: (flag?: boolean, clear?: boolean)=>void, isOpen: ()=>boolean, syncQuery: ()=>void }}
   */
  bind(o) {
    const opts = o || {};
    const host = opts.host;
    const btn = opts.btn;
    const bar = host && host.querySelector('.bm-market-searchbar');
    const input = bar && bar.querySelector('.bm-market-search');
    const clear = bar && bar.querySelector('.bm-market-search-clear');
    const count = bar && bar.querySelector('.bm-market-result-count');
    if (!host || !bar || !input) return { open() {}, isOpen: () => false, syncQuery() {} };
    const alwaysVisible = !!opts.alwaysVisible || !btn;   // 无 ⌕ 即常驻搜索条
    // 兼容 query / getQuery 两种传入名（四处调用统一用 query）
    const getQueryFn = opts.query || opts.getQuery;
    const query = () => (getQueryFn ? getQueryFn() : (host._docGroupQuery || ''));
    const setTimer = (t) => { if (opts.setTimer) opts.setTimer(t); else host._docGroupSearchTimer = t; };
    const getTimer = () => (opts.getTimer ? opts.getTimer() : host._docGroupSearchTimer);
    const debounceMs = opts.debounceMs == null ? 120 : opts.debounceMs;
    const commit = (q) => opts.onQuery(q);
    const submit = () => {
      const t = getTimer();
      if (t) { clearTimeout(t); setTimer(0); }
      commit((input.value || '').trim());
    };
    let pressingBtn = false;   // 点击 ⌕ 期间抑制 focusout 自动收起（见下方注释）
    const open = (flag = true, doClear = false, focusInput = true) => {
      const want = !!flag;
      bar.hidden = alwaysVisible ? false : !want;   // 常驻模式始终有站位
      if (btn) btn.setAttribute('aria-expanded', want ? 'true' : 'false');
      host.classList.toggle('is-search-bar-open', want && !alwaysVisible);   // 仅横版货架增高
      if (want) {
        input.value = query() || '';
        if (clear) clear.hidden = !input.value;
        if (focusInput) input.focus();   // 重渲恢复展开态不抢焦点（用户可能在点改色/排序）
      } else {
        if (getTimer()) { clearTimeout(getTimer()); setTimer(0); }
        if (doClear) { input.value = ''; if (clear) clear.hidden = true; commit(''); }
        else input.blur();
      }
      if (opts.onOpenChange) opts.onOpenChange(want);
    };
    const isOpen = () => !bar.hidden;
    const syncQuery = () => {
      const q = query() || '';
      input.value = q;
      if (clear) clear.hidden = !q;
      if (count) count.textContent = '';
    };
    syncQuery();
    // 展开态与 ⌕ 按钮共存于头部，点击始终可收起（幂等绑定）
    if (btn && btn.dataset.searchToggleBound !== '1') {
      btn.dataset.searchToggleBound = '1';
      // 点击 ⌕ 时 input 会先失焦并触发 focusout 的 setTimeout(0)：若空输入，
      // 那个回调会先把搜索条折叠，随后 click 看到 isOpen()===false 又重新展开 ——
      // 表现为「再次点 ⌕ 收不起」。pressingBtn 让 focusout 把收起权交给 click 的 toggle。
      btn.addEventListener('pointerdown', () => {
        pressingBtn = true;
        setTimeout(() => { pressingBtn = false; }, 150);   // 拖走取消点击时兜底复位（只需覆盖 focusout 的 setTimeout(0)）
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const want = !isOpen();
        pressingBtn = false;
        open(want, true);
      });
    }
    if (input.dataset.searchBound !== '1') {
      input.dataset.searchBound = '1';
      input.addEventListener('input', () => {
        if (clear) clear.hidden = !input.value;
        // 0ms 即时反馈（如结果数）：轻量计算，不触发重 DOM；完整重绘仍走下方防抖
        if (opts.onDraft) opts.onDraft((input.value || '').trim());
        const t = getTimer();
        if (t) clearTimeout(t);
        setTimer(setTimeout(() => { setTimer(0); submit(); }, debounceMs));
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.stopImmediatePropagation(); e.preventDefault();
          if (alwaysVisible) { input.value = ''; if (clear) clear.hidden = true; submit(); }  // 常驻：清空但不隐藏
          else open(false, true);
        } else e.stopPropagation();   // 搜索输入不触发画布快捷键
      });
      input.addEventListener('pointerdown', (e) => e.stopPropagation());
      input.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
      input.addEventListener('focusout', () => {
        setTimeout(() => {
          // focusout 回调持组件级 pressingBtn 引用：见上方 btn pointerdown 注释
          if (pressingBtn || alwaysVisible) return;   // 常驻搜索条失焦不隐藏
          if (isOpen() && !(input.value || '').trim() && !query()) open(false, true);
        }, 0);
      });
      if (clear) clear.addEventListener('click', (e) => {
        e.stopPropagation();
        input.value = '';
        clear.hidden = true;
        submit();
        input.focus();
      });
    }
    if (!alwaysVisible && query()) open(true, false, false);   // 仅展开模式：已有查询词时恢复展开态但不抢焦点
    return { open, isOpen, syncQuery };
  },
};

if (typeof window !== 'undefined') window.SearchBar = SearchBar;
