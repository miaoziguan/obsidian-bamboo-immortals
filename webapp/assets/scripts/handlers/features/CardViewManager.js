// CardViewManager — 从 typewriterFeature 巨型单例（B1 解耦）抽出的子系统。
// 方法体逐字搬运，所有内部调用经 ctrl._xxx 由 feature 委托壳自动解析回原对象。
// 共享常量（裸名引用由本 import 提供；测试 harness 剥离 import 时由 twConfig 挂 globalThis 兜底）
import { ICON_FONT, ICON_GRID, ICON_PRINT, ICON_X, ICON_FONT_DOWN, ICON_FONT_UP, ICON_PAPER, ICON_EXPORT, ICON_EXPORT_PNG, ICON_PREVIEW, ICON_MOVE_UP, ICON_MOVE_DOWN, ICON_LV_UP, ICON_LV_DOWN, ICON_ROTATE, ICON_SPLIT } from './twConfig.js';
import { STACK_STEP, STACK_LEVELS, TYPE_SPEED, MAX_LEN, NOTE_CAP, WRITE_FLOW_GAP, SAVE_DEBOUNCE, LOD_DENSITY, ZOOM_MIN, ZOOM_MAX, ZOOM_STEP, PAPER_W_MIN, PAPER_W_MAX } from './twConfig.js';
import { FONT_SCALES, FONT_SCALE_DEFAULT_IDX, FONT_SCALE_LABELS } from './twConfig.js';
import { FONTS, FONT_LABELS, FONT_FEEDBACK, DEFAULT_FONT } from './twConfig.js';
import { PAPERS, PAPER_LABELS, PAPER_FEEDBACK, PAPER_TITLES, MARKET_PAPERS, LEGACY_PAPER_ALIAS } from './twConfig.js';
import { LEVELS, LEVEL_LABELS, LEVEL_FEEDBACK, LEVEL_GROUPS, LEVEL_LADDER } from './twConfig.js';
import { TypewriterStore } from '../../services/TypewriterStore.js';
import { SpatialIndex } from '../../services/SpatialIndex.js';
import { GeoCache } from '../../services/GeoCache.js';
import { CanvasViewport } from '../../services/CanvasViewport.js';
import { MindmapFeature } from './mindmapFeature.js';
import { LinkLayer } from '../../services/LinkLayer.js';
import { WritingDoc } from './writingDoc.js';
import { UndoStack } from '../../services/undoStack.js';
import { isFromTextEntry } from '../../utils/domRef.js';
import { fitCardText } from '../../utils/cardTextFit.js';
import { FLOWING_PAPER_SET, FONT_MAX_IDX_FIXED } from './twConfig.js';

// 与 mindmapFeature 同款：大纲 ⇄ 思维子弹双向转换按钮共用图标（测试 harness 剥离 import，故本地定义）
const ICON_OUTLINE_MIND = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h10M4 10h10M4 15h7"/><path d="M15 20v-8l5 4-5 4z"/></svg>';
// 便签档吸管：从另一张卡吸取纸样 + 字体（测试 harness 剥离 import，故本地定义）
// Lucide 官方 pipette 图标（与 ICON_X/ICON_LAYERS 等同一图标库的 path，不手写）
const ICON_EYEDROPPER = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 9-8.414 8.414A2 2 0 0 0 3 18.828v1.344a2 2 0 0 1-.586 1.414A2 2 0 0 1 3.828 21h1.344a2 2 0 0 0 1.414-.586L15 12"/><path d="m18 9 .4.4a1 1 0 1 1-3 3l-3.8-3.8a1 1 0 1 1 3-3l.4.4 3.4-3.4a1 1 0 1 1 3 3z"/><path d="m2 22 .414-.414"/></svg>';

export const CardViewManager = {
  // (was _createCardEl)
  createCardEl(ctx, note) {
    const { state, ctrl } = ctx;
    const id = note.id || Math.random().toString(36).slice(2, 8).toUpperCase();
    const font = note.font || DEFAULT_FONT;   // 默认字体：黑体
    const paper = note.paper || 'plain';
    const date = note.date || ctrl._now();
    const level = (LEVELS.indexOf(note.level) >= 0) ? note.level : 'p';   // 旧数据无 level → 正文
    const card = document.createElement('div');
    card.className = 'tw-card';
    card.setAttribute('role', 'note');
    card.dataset.id = id;
    card.dataset.font = font;
    card.dataset.paper = paper;
    card.dataset.date = date;
    card.dataset.level = level;
    // 目标规划卡：note.text 以规划标记开头。必须在 createCardEl 阶段就设好 data-tw-goalplan ——
    // 挂载顺序是 createCardEl（内部调 _makeWidthResizable）先于 renderCardText（renderGoalPlanCard
    // 才设该属性）；若等渲染时才设，_makeWidthResizable 的 isGoalPlan 判定为 false，宽度手柄永不挂上。
    // graduated:true 的是「专属便签」（只读格式便签），不设 goalplan 身份（否则宽度手柄/编辑守卫会被误挂）。
    if (typeof note.text === 'string' && note.text.indexOf('⟦BAMBOO_GOAL_PLAN⟧') === 0) {
      let graduated = false;
      try {
        const plan = JSON.parse(note.text.slice('⟦BAMBOO_GOAL_PLAN⟧'.length));
        graduated = !!(plan && plan.graduated);
      } catch (_) { /* 坏 JSON 按规划卡处理，渲染层会兜底 */ }
      if (graduated) card.setAttribute('data-tw-goalnote', '1');
      else card.setAttribute('data-tw-goalplan', '1');
    }
    // 【P4】写入档（MD可视化写作）是「文章视图」：画布自此降级为纯呈现层，
    // 旋转 / 纸样切换这些源于便签、与文章语义无关的维度一律禁用。
    // 只关呈现、不动模型（rot / paper 仍存原值），故切回便签档会各自恢复，绝不丢数据。
    const isWrite = ctrl._mode === 'write';
    // 手动缩放：读落盘值（旧数据无 zoom → 默认 1，观感与历史便签一致）。
    // 【O(1) 规范化】createCardEl 只写 DOM 呈现并夹取（clamp），规范化值回写 note 由
    // mountCard/调用方同步——建卡路径绝不逐卡走 WritingDoc.set* 的 O(N) 不可变重建
    // （N 张卡 = O(N²) 模型拷贝，恢复/撤销/切档的一次性长任务根源，见 2026-12-28 复盘 P1-1）。
    note.zoom = this.applyZoomDom(ctx, card, note.zoom);
    // 凭据卡独立宽度：读落盘值（旧数据无 paperW → 默认 1）；非凭据卡该变量不生效
    note.paperW = this.applyPaperWDom(ctx, card, note.paperW);
    if (isWrite) {
      // 文章里没有「斜放的段落」：呈现上归零。
      // 注意不能走 _applyRot —— 它会把角度回写进模型（WritingDoc.setRot），
      // 那样等于把用户存档的角度抹掉，违背「只关呈现、不动模型」。故此处只设呈现。
      card.dataset.rot = '0';
      card.style.setProperty('--tw-card-rot', '0deg');
    } else {
      note.rot = this.applyRotDom(ctx, card, note.rot);
    }
    card.innerHTML = `
      <div class="tw-card-edge tw-card-edge-top" aria-hidden="true"></div>
      <div class="tw-card-main">
        <div class="tw-card-noise" aria-hidden="true"></div>
        <div class="tw-card-head">
          <span class="tw-card-title">${PAPER_TITLES[paper] || PAPER_TITLES.plain}</span>
        </div>
        <div class="tw-card-meta">
          <span class="tw-card-date"></span>
        </div>
        <div class="tw-card-text"></div>
      </div>
      <div class="tw-card-edge tw-card-edge-bottom" aria-hidden="true"></div>
      <button type="button" class="tw-card-level" aria-label="切换结构级别"></button>
      <div class="tw-card-tools">
        <button type="button" class="tw-card-paper" aria-label="切换便签样式">${ICON_PAPER}</button>
        ${ctrl._mode === 'notes' ? '<button type="button" class="tw-card-eyedropper" aria-label="吸取样式" title="吸取另一张便签的纸样与字体">' + ICON_EYEDROPPER + '</button>' : ''}
        <button type="button" class="tw-card-move tw-card-move-up" aria-label="上移（文章顺序）">${ICON_MOVE_UP}</button>
        <button type="button" class="tw-card-move tw-card-move-down" aria-label="下移（文章顺序）">${ICON_MOVE_DOWN}</button>
        <button type="button" class="tw-card-lv tw-card-lv-up" aria-label="提升层级">${ICON_LV_UP}</button>
        <button type="button" class="tw-card-lv tw-card-lv-down" aria-label="降低层级">${ICON_LV_DOWN}</button>
        <button type="button" class="tw-card-font tw-card-font-down" aria-label="缩小字号">${ICON_FONT_DOWN}</button>
        <button type="button" class="tw-card-font tw-card-font-up" aria-label="放大字号">${ICON_FONT_UP}</button>
        <button type="button" class="tw-card-split" aria-label="按段落拆分">${ICON_SPLIT}</button>
        <button type="button" class="tw-card-export" aria-label="导出为 Markdown">${ICON_EXPORT}</button>
        ${ctrl._mode === 'write' ? '<button type="button" class="tw-card-to-mindmap" aria-label="生成思维子弹">' + ICON_OUTLINE_MIND + '</button>' : ''}
        <button type="button" class="tw-card-export-png" aria-label="导出为 PNG 图片" title="导出为 PNG 图片（点击选择方式 · 长按/右键按默认执行）">${ICON_EXPORT_PNG}</button>
        <button type="button" class="tw-card-del" aria-label="移除卡片">${ICON_X}</button>
      </div>`;

    // 工具条按钮/图标内联像素尺寸（与 apply() 中同策略），新卡片立即定型，
    // 不依赖 CSS 的 calc(var()) 在本环境是否可靠。
    const _ctScale = parseFloat(ctrl._el.style.getPropertyValue('--tw-scale')) || 1;
    card.querySelectorAll('button').forEach((b) => {
      // 级别钮是文字标签（「正文 / H1 / 引用」），宽度须自适应，不能钉成方钮
      if (b.classList.contains('tw-card-level')) return;
      b.style.width = (20 * _ctScale).toFixed(2) + 'px';
      b.style.height = (20 * _ctScale).toFixed(2) + 'px';
    });
    card.querySelectorAll('svg').forEach((s) => {
      s.style.width = (18 * _ctScale).toFixed(2) + 'px';
      s.style.height = (18 * _ctScale).toFixed(2) + 'px';
    });

    card.querySelector('.tw-card-date').textContent = date;
    // 【P4】纸样是便签维度（「信笺 / 夜航」等），文章里没有这个语义 → 写入档隐藏切换钮。
    // 隐藏而非删除：模型值保留，切回便签档按钮自然回来、纸样如旧。
    if (isWrite) {
      const pb = card.querySelector('.tw-card-paper');
      if (pb) pb.hidden = true;
      // 单卡字号是便签维度，写作档由「全局字号滑块 + 层级字阶」接管；
      // 缩放按钮已整体移除，单卡缩放只保留便签档右下角的拖拽手柄。
      ['tw-card-font-down', 'tw-card-font-up'].forEach((cls) => {
        const b = card.querySelector('.' + cls);
        if (b) b.hidden = true;
      });
    }

    // 纸样：写入抬头与按钮提示（显示当前纸样名）。O(1) 规范化回写 note（同 zoom/rot/paperW）。
    note.paper = this.applyPaperDom(ctx, card, note.paper);
    // 结构级别：写入 dataset 与按钮文字（仅MD可视化写作模式下该钮可见）
    ctrl._applyLevel(card, level);
    // 字级档位：旧数据无 fontScale → 落到默认档（1.0）
    ctrl._applyFontScale(card, ctrl._fontIdxOf(note.fontScale, paper));
    ctrl._bindFontSteps(card);
    ctrl._bindPaperSwitch(card);
    ctrl._bindLevelSwitch(card);
    ctrl._bindOrderSteps(card);
    ctrl._bindLevelSteps(card);
    ctrl._bindTools(card);
    ctrl._bindTips(card);
    ctrl._bindEdit(card);

    card.querySelector('.tw-card-del').addEventListener('click', (e) => {
      e.stopPropagation();
      // 单张删除同样要留档：这是最常用的删除入口，漏掉的话 Cmd+Z 就找不回来
      if (ctrl._undoStack) ctrl._undoStack.push();
      ctrl._removeCard(card);
      ctrl._scheduleSave();
    });
    const splitBtn = card.querySelector('.tw-card-split');
    if (splitBtn) splitBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      // 留档逻辑收口在 _splitCard 内（仅真正拆开时才 push，单段落卡不进撤销栈）
      ctrl._splitCard(card);
    });
    const expBtn = card.querySelector('.tw-card-export');
    if (expBtn) expBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      // hover 浮现的导出钮：把当前卡（或框选的多张）导出为 Markdown 落库 Vault
      Promise.resolve(ctrl._exportCard(card)).catch((e) => console.error('[PngMenu] 导出失败', e));   // 【P3】桥接失败可见，不 unhandled rejection
    });
    const eyedropBtn = card.querySelector('.tw-card-eyedropper');
    if (eyedropBtn) eyedropBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      ctrl._toggleEyedropper(card);
    });
    const toMmBtn = card.querySelector('.tw-card-to-mindmap');
    if (toMmBtn) toMmBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      ctrl._sendCardToMindmap(card);
    });
    const pngBtn = card.querySelector('.tw-card-export-png');
    if (pngBtn) {
      let pressTimer = null;
      let longPressed = false;
      const clearPress = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } };
      // 长按 / 右键：跳过菜单直接按「默认导出方式」执行（动作留空，由 _exportCardPng 读原生设置）
      const runDefault = () => { ctrl._hidePngMenu(); Promise.resolve(ctrl._exportCardPng(card)).catch((e) => console.error('[PngMenu] 导出失败', e)); };   // 【P3】桥接失败可见
      pngBtn.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        longPressed = false;
        clearPress();
        pressTimer = setTimeout(() => { longPressed = true; clearPress(); runDefault(); }, 450);
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => pngBtn.addEventListener(t, clearPress));
      pngBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (longPressed) { longPressed = false; return; }   // 长按已执行，别再弹菜单
        // 再点同一个按钮收起；否则展开三项选择菜单
        if (ctrl._pngMenu && !ctrl._pngMenu.hidden && ctrl._pngMenuCard === card) ctrl._hidePngMenu();
        else ctrl._showPngMenu(card, pngBtn);
      });
      pngBtn.addEventListener('contextmenu', (e) => {
        e.preventDefault(); e.stopPropagation(); clearPress(); runDefault();
      });
    }
    ctrl._makeDraggable(card);
    ctrl._makeResizable(card);
    if (!isWrite) ctrl._makeWidthResizable(card);   // 凭据卡右边缘宽度拖拽（内部按 paper 判定，非凭据直接返回）
    if (!isWrite) ctrl._makeRotatable(card);   // 【P4】写入档不提供旋转手柄
    ctrl._makeLinkable(card);
    ctrl._watchCardSize(card);
    return card;
  
  },
  // (was _detectWriteLevel) — 委托 WritingDoc.detectLevel（单一真源，避免两处各写一份正则）
  detectWriteLevel(ctx, raw) {
    return WritingDoc.detectLevel(raw);
  },
  /** 只写 DOM 呈现（不碰模型）：供多选整体缩放的批量提交逐卡调用，
   *  由调用方用 WritingDoc.setTransforms 单趟写回模型，避免逐卡 setZoom 的 O(n²)。 */
  applyZoomDom(ctx, card, zoom) {
    const { ctrl } = ctx;
    const z = ctrl._clampZoom(zoom);
    card.dataset.zoom = z.toFixed(3);
    if (z === 1) card.style.removeProperty('--tw-card-zoom');
    else card.style.setProperty('--tw-card-zoom', z.toFixed(3));
    // 唯一缩放入口：同步右下角常驻百分比胶囊。
    // 手柄由 makeResizable 挂上钩子；写作档无手柄时钩子不存在，静默跳过。
    if (typeof card._twSyncResizePct === 'function') card._twSyncResizePct(z);
    ctrl._invalidateGeo(card.dataset.id);   // 缩放改了卡片尺寸 → 几何失效（拖拽/双击复位都走这里）
    fitCardText(card);   // 卡片整体缩放后框与字号都变了 → 重算自适应比例
    return z;
  },
  /** 批量只写 DOM 呈现（多选整体缩放提交，等价于 N 次 applyZoomDom 但零逐卡强制回流）：
   *  先集中写 --tw-card-zoom / 胶囊 / 几何失效标记，再统一跑 fitCardText（只在此处读 scrollHeight）。 */
  applyZoomDomBatch(ctx, entries) {
    const { ctrl } = ctx;
    const cards = [];
    (entries || []).forEach(({ card, zoom }) => {
      if (!card) return;
      const z = ctrl._clampZoom(zoom);
      card.dataset.zoom = z.toFixed(3);
      if (z === 1) card.style.removeProperty('--tw-card-zoom');
      else card.style.setProperty('--tw-card-zoom', z.toFixed(3));
      if (typeof card._twSyncResizePct === 'function') card._twSyncResizePct(z);
      ctrl._invalidateGeo(card.dataset.id);
      cards.push(card);
    });
    cards.forEach((card) => fitCardText(card));
    return cards.length;
  },
  // (was _applyZoom)
  applyZoom(ctx, card, zoom) {
    const { state, ctrl } = ctx;
    const z = this.applyZoomDom(ctx, card, zoom);
    // 连续编辑改走 WritingDoc 原语：缩放即改规范模型（与落盘/撤销/导出同源）
    ctrl._notes = WritingDoc.setZoom(ctrl._notes, card.dataset.id, z);
    return z;
  
  },
  // (was _clampZoom)
  clampZoom(ctx, z) {
    const { state, ctrl } = ctx;
    const n = Number(z);
    if (!isFinite(n) || n <= 0) return 1;
    return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, n));
  
  },
  /** 只写 DOM 呈现（不碰模型）：建卡路径逐卡调用，避免 N 卡 × setPaperW 的 O(N²)。 */
  applyPaperWDom(ctx, card, paperW) {
    const { ctrl } = ctx;
    const w = ctrl._clampPaperW(paperW);
    card.dataset.paperW = w.toFixed(3);
    if (w === 1) card.style.removeProperty('--tw-paper-w');
    else card.style.setProperty('--tw-paper-w', w.toFixed(3));
    if (typeof card._twSyncWidth === 'function') card._twSyncWidth(w);
    ctrl._invalidateGeo(card.dataset.id);   // 宽度变了 → 几何失效
    ctrl._scheduleRenderLinks();            // 端点随宽度移动
    return w;
  },
  // (was _applyPaperW) — 凭据卡独立宽度：只写外框变量 --tw-paper-w，不碰字号(--rz)
  applyPaperW(ctx, card, paperW) {
    const { state, ctrl } = ctx;
    const w = this.applyPaperWDom(ctx, card, paperW);
    ctrl._notes = WritingDoc.setPaperW(ctrl._notes, card.dataset.id, w);
    return w;
  },
  // (was _clampPaperW)
  clampPaperW(ctx, w) {
    const { state, ctrl } = ctx;
    const n = Number(w);
    if (!isFinite(n) || n <= 0) return 1;
    return Math.min(PAPER_W_MAX, Math.max(PAPER_W_MIN, n));
  },
  /** 只写 DOM 呈现（不碰模型）：建卡路径逐卡调用（同 applyZoomDom，避免 O(N²)）。
   *  市场纸样启动竞态的「保留原值不回落」语义与本函数一致：无效纸样呈现原 key，
   *  模型回写由调用方决定（建卡路径 O(1) 同步原值；用户换纸样走 applyPaper 整表写）。 */
  applyPaperDom(ctx, card, paper) {
    const { ctrl } = ctx;
    // 旧内置六款（shuyan 等）已拆分到素材市场：读档/渲染时把遗留英文 id 迁移为同名中文素材，
    // 用户下载对应皮肤后卡片即自动命中其 CSS；未下载时按默认纸样呈现，不丢数据。
    const key = (typeof paper === 'string' && LEGACY_PAPER_ALIAS[paper]) || paper;
    const valid = PAPERS.indexOf(key) >= 0 || MARKET_PAPERS.indexOf(key) >= 0;
    // 【市场纸样持久化】未知纸样多见于「启动竞态」：素材注册 registerMarketPaper() 是异步的
    // （_restoreAll 不阻塞挂载），卡片往往先重建完。此时若回落 'plain' 并写回模型，
    // 会把已持久化的市场纸样覆盖掉 —— 这正是「梦珑皮肤重启后变默认」的根因。
    // 故：无效时保留原值（让其命中稍后注入的 CSS），且【不】写回模型，保住持久化值。
    const p = valid ? key : (key || 'plain');
    // createCardEl 在调本方法前已把 dataset.paper 设成目标纸样；此时只是初始化，
    // 不是用户换纸样。只有旧值确实不同才允许触发 rerenderCardText 的降级逻辑，
    // 否则每次重开 Obsidian 都会把 graduated 专属便签降级成纯文本普通便签。
    // 旧 id 迁移（shuyan→书燕）不是「用户换纸样」，归一后再比较，避免读档时误触发正文降级重渲染
    const oldPaper = (typeof card.dataset.paper === 'string' && LEGACY_PAPER_ALIAS[card.dataset.paper]) || card.dataset.paper;
    card.dataset.paper = p;
    const title = card.querySelector('.tw-card-title');
    if (title) title.textContent = PAPER_TITLES[p] || PAPER_TITLES.plain;
    const btn = card.querySelector('.tw-card-paper');
    if (btn) btn._tipText = `切换便签样式（当前：${PAPER_LABELS[p] || p}）`;
    ctrl._refreshTip();
    ctrl._invalidateGeo(card.dataset.id);   // 纸样改了 padding/比例 → 尺寸变，几何失效
    // 只有“用户主动换纸样”（旧值 != 新值）才走降级重渲染；建卡初始化不触发。
    if (oldPaper && oldPaper !== p && typeof ctrl._rerenderCardText === 'function') {
      ctrl._rerenderCardText(card);  // 小票/专属便签换普通纸样时降级为纯文本
    }
    return p;
  },
  // (was _applyPaper)
  applyPaper(ctx, card, paper) {
    const { state, ctrl } = ctx;
    const p = this.applyPaperDom(ctx, card, paper);
    ctrl._notes = ctrl._notes.map(n => n.id === card.dataset.id ? { ...n, paper: p } : n);
    return p;

  },
  // (was _bindPaperSwitch)
  bindPaperSwitch(ctx, card) {
    const { state, ctrl } = ctx;
    const btn = card.querySelector('.tw-card-paper');
    if (!btn) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const rawCur = card.dataset.paper || 'plain';
      const cur = LEGACY_PAPER_ALIAS[rawCur] || rawCur;
      const all = PAPERS.concat(MARKET_PAPERS);
      const next = all[(all.indexOf(cur) + 1) % all.length];
      ctrl._applyPaper(card, next);
      // ① 夹回新纸样的字级上限。读「权威持久值 fontScale」经 _fontIdxOf 派生索引（自带 isFinite 兜底），
      // 而非读派生的 fontIdx 缓存——避免 fontIdx 缺失时传入 NaN、被 applyFontScale 兜底成默认档并写回存储、静默写坏该卡字号。
      ctrl._applyFontScale(card, ctrl._fontIdxOf(card.dataset.fontScale, next));
      ctrl._scheduleRenderLinks();                                // ② 尺寸/比例变了，端点重算
      ctrl._scheduleSave();
    });
  
  },
  // (was _applyLevel)
  applyLevel(ctx, card, level) {
    const { state, ctrl } = ctx;
    const lv = (LEVELS.indexOf(level) >= 0) ? level : 'p';
    card.dataset.level = lv;
    const btn = card.querySelector('.tw-card-level');
    if (btn) {
      const label = LEVEL_LABELS[lv] || LEVEL_LABELS.p;
      btn.textContent = label;
      btn.title = '结构级别：' + (LEVEL_FEEDBACK[lv] || LEVEL_FEEDBACK.p) + '（点击切换）';
      btn.setAttribute('aria-label', '结构级别 ' + label + '，点击切换');
    }
    ctrl._refreshLevelSteps(card);   // 层级变了：± 钮的可用态与「→ 下一级」提示要跟着变
    ctrl._notes = WritingDoc.setLevel(ctrl._notes, card.dataset.id, lv);
    if (typeof ctrl._refreshToMindmap === 'function') ctrl._refreshToMindmap(card);   // 级别变了：转导图钮可用态跟着变
    ctrl._invalidateGeo(card.dataset.id);   // 级别改了 padding/行高/最大宽度 → 几何失效
    return lv;
  
  },
  // (was _bindLevelSteps)
  bindLevelSteps(ctx, card) {
    const { state, ctrl } = ctx;
    const step = (dir) => (e) => {
      e.stopPropagation();
      if (ctrl._mode !== 'write') return;
      const idx = LEVEL_LADDER.indexOf(card.dataset.level || 'p');
      if (idx < 0) return;
      const nxt = LEVEL_LADDER[idx + dir];
      if (!nxt || nxt === card.dataset.level) return;
      if (ctrl._undoStack) ctrl._undoStack.push();
      ctrl._applyLevel(card, nxt);
      ctrl._scheduleSave();
      ctrl._showScreenMsg('LEVEL: ' + (LEVEL_LABELS[nxt] || nxt), 1000);
    };
    const up = card.querySelector('.tw-card-lv-up');    // 提升 = 往 H1 方向 = 下标 -1
    const dn = card.querySelector('.tw-card-lv-down');  // 降低 = 往正文方向 = 下标 +1
    if (up) up.addEventListener('click', step(-1));
    if (dn) dn.addEventListener('click', step(1));
  
  },
  // (was _refreshLevelSteps)
  refreshLevelSteps(ctx, card) {
    const { state, ctrl } = ctx;
    const up = card.querySelector('.tw-card-lv-up');
    const dn = card.querySelector('.tw-card-lv-down');
    if (!up && !dn) return;
    const lv = card.dataset.level || 'p';
    const idx = LEVEL_LADDER.indexOf(lv);
    const cur = LEVEL_LABELS[lv] || lv;
    const off = idx < 0;
    const offTip = cur + ' 不参与层级升降（用类型菜单切换）';
    if (up) {
      const top = idx === 0;
      up.disabled = off || top;
      up._tipText = off ? offTip
        : (top ? '已是最高层级 H1' : `提升层级：${cur} → ${LEVEL_LABELS[LEVEL_LADDER[idx - 1]]}`);
    }
    if (dn) {
      const bottom = idx === LEVEL_LADDER.length - 1;
      dn.disabled = off || bottom;
      dn._tipText = off ? offTip
        : (bottom ? '已是最低（正文）' : `降低层级：${cur} → ${LEVEL_LABELS[LEVEL_LADDER[idx + 1]]}`);
    }
    ctrl._refreshTip();
  
  },
  // (was none) 写作档「生成思维子弹」钮的可用态：只有列表/待办卡（ul/ol/task）能解析成子弹，
  // 其余类型（正文/标题/引用/表格/代码）解析器认不出列表项，点了只会切档后报错 —— 置灰并说明原因。
  refreshToMindmap(ctx, card) {
    const { ctrl } = ctx;
    const btn = card.querySelector && card.querySelector('.tw-card-to-mindmap');
    if (!btn) return;
    const lv = card.dataset.level || 'p';
    const note = (ctrl._notes || []).find((n) => n.id === card.dataset.id);
    // 建卡瞬间模型/文本可能尚未落定：模型缺项时退回读卡内投影文本兜底
    const txt = note
      ? String(note.text || '').trim()
      : String((card.querySelector('.tw-card-text') || {}).textContent || '').trim();
    const ok = (lv === 'ul' || lv === 'ol' || lv === 'task') && !!txt;
    btn.disabled = !ok;
    if (ok) {
      btn._tipText = '把这张大纲卡转成一组思维子弹（新建导图组）';
    } else if (/^h[1-6]$/.test(lv)) {
      btn._tipText = '标题卡没有列表项，无法转成思维子弹（先点级别徽章切换为列表类型）';
    } else {
      const label = LEVEL_LABELS[lv] || lv;
      btn._tipText = '只有列表 / 待办卡能转成思维子弹（当前：' + label + '，点级别徽章可切换类型）';
    }
    if (typeof ctrl._refreshTip === 'function') ctrl._refreshTip();
  },
  // (was _bindLevelSwitch)
  bindLevelSwitch(ctx, card) {
    const { state, ctrl } = ctx;
    const btn = card.querySelector('.tw-card-level');
    if (!btn) return;
    // 徽章已移出工具条，直接挂在卡片下：挡掉 pointerdown，卡片拖拽与画布都不感知这次按下
    btn.addEventListener('pointerdown', (e) => e.stopPropagation());
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      // 同一张卡的菜单已开着 → 再点是收起，避免想关却只是重开
      if (ctrl._levelMenuCard === card && ctrl._levelMenu && !ctrl._levelMenu.hidden) {
        ctrl._hideLevelMenu();
        return;
      }
      ctrl._showLevelMenu(card, btn);
    });
  
  },
  // (was _ensureLevelMenu)
  ensureLevelMenu(ctx) {
    const { state, ctrl } = ctx;
    if (ctrl._levelMenu || !ctrl._el) return;
    // 浮层用 absolute 定位，需根元素作为定位基准；根元素若为 static 就补一个 relative
    if (getComputedStyle(ctrl._el).position === 'static') ctrl._el.style.position = 'relative';
    const menu = document.createElement('div');
    menu.className = 'tw-level-menu';
    menu.hidden = true;
    LEVEL_GROUPS.forEach((g) => {
      const row = document.createElement('div');
      row.className = 'tw-level-menu-group';
      const cap = document.createElement('span');
      cap.className = 'tw-level-menu-cap';
      cap.textContent = g.label;
      row.appendChild(cap);
      g.items.forEach((lv) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'tw-level-menu-item';
        b.dataset.level = lv;
        // 圆点颜色交给 CSS 的 --lv-* 变量（见 notes.css），此处不写死色值
        b.innerHTML = '<i class="tw-level-dot" data-level="' + lv + '"></i>'
          + '<span>' + (LEVEL_LABELS[lv] || lv) + '</span>';
        row.appendChild(b);
      });
      menu.appendChild(row);
    });
    // 浮层内的交互不冒泡到画布（否则会触发平移 / 框选）
    menu.addEventListener('pointerdown', (e) => e.stopPropagation());
    menu.addEventListener('click', (e) => {
      const item = e.target.closest('.tw-level-menu-item');
      const card = ctrl._levelMenuCard;
      if (!item || !card) return;
      const lv = item.dataset.level;
      ctrl._applyLevel(card, lv);
      ctrl._scheduleSave();
      ctrl._showScreenMsg('LEVEL: ' + (LEVEL_FEEDBACK[lv] || lv), 900);
      ctrl._hideLevelMenu();
    });
    ctrl._el.appendChild(menu);
    ctrl._levelMenu = menu;
  
  },
  // (was _showLevelMenu)
  showLevelMenu(ctx, card, btn) {
    const { state, ctrl } = ctx;
    ctrl._ensureLevelMenu();
    const menu = ctrl._levelMenu;
    if (!menu) return;
    ctrl._levelMenuCard = card;
    const cur = card.dataset.level || 'p';
    menu.querySelectorAll('.tw-level-menu-item').forEach((it) => {
      it.classList.toggle('is-on', it.dataset.level === cur);
    });
    menu.hidden = false;                       // 先显示再量：隐藏元素量不到尺寸
    const r = btn.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    const host = ctrl._el.getBoundingClientRect();
    const M = 8;                               // 视口安全边距
    let vt = r.bottom + 4;
    if (vt + mr.height > window.innerHeight - M) vt = Math.max(M, r.top - mr.height - 4);
    let vl = r.left;
    if (vl + mr.width > window.innerWidth - M) vl = Math.max(M, window.innerWidth - mr.width - M);
    menu.style.top = (vt - host.top) + 'px';
    menu.style.left = (vl - host.left) + 'px';
    // 打开期间接管：点空白处或按 Esc 收起（捕获阶段，确保早于画布的 pointerdown）
    if (!ctrl._levelMenuDocHandler) {
      ctrl._levelMenuDocHandler = (ev) => {
        if (ev.type === 'keydown' && ev.key !== 'Escape') return;
        if (ctrl._isInLevelMenu(ev)) return;
        ctrl._hideLevelMenu();
      };
    }
    document.addEventListener('pointerdown', ctrl._levelMenuDocHandler, true);
    document.addEventListener('keydown', ctrl._levelMenuDocHandler, true);
  
  },
  // (was _hideLevelMenu)
  hideLevelMenu(ctx) {
    const { state, ctrl } = ctx;
    if (ctrl._levelMenu) ctrl._levelMenu.hidden = true;
    ctrl._levelMenuCard = null;
    if (ctrl._levelMenuDocHandler) {
      document.removeEventListener('pointerdown', ctrl._levelMenuDocHandler, true);
      document.removeEventListener('keydown', ctrl._levelMenuDocHandler, true);
    }
  
  },
  // (was _isInLevelMenu)
  isInLevelMenu(ctx, ev) {
    const { state, ctrl } = ctx;
    const path = (typeof ev.composedPath === 'function') ? ev.composedPath() : [];
    for (let i = 0; i < path.length; i += 1) {
      const n = path[i];
      if (!n || n.nodeType !== 1 || !n.classList) continue;
      if (n.classList.contains('tw-level-menu')) return true;
      if (n.classList.contains('tw-card-level')) return true;
    }
    // 兜底：无 composedPath 的老环境退回 target
    return !!(ev.target && ev.target.closest && ev.target.closest('.tw-level-menu'));
  
  },

  // ===== 便签 PNG 导出方式菜单 =====
  // 与 level-menu 同范式：挂在功能根元素上的单个浮层（不塞进卡片，避免被
  // .tw-card-main 的 overflow:hidden 裁掉、被邻卡盖住、以及 hover 工具条移开即消失）。
  // 三项互斥动作：save 仅落盘 / copy 仅复制 / both 两者；默认项来自原生设置 pngExportAction。
  ensurePngMenu(ctx) {
    const { ctrl } = ctx;
    // 【P1-3 自愈】旧菜单已脱离 DOM（跨重挂载）：摘旧 document 监听后重建，防功能永久失效
    if (ctrl._pngMenu && !ctrl._pngMenu.isConnected) {
      if (ctrl._pngMenuDocHandler) {
        document.removeEventListener('pointerdown', ctrl._pngMenuDocHandler, true);
        document.removeEventListener('keydown', ctrl._pngMenuDocHandler, true);
        ctrl._pngMenuDocHandler = null;
      }
      ctrl._pngMenu = null;
    }
    if (ctrl._pngMenu || !ctrl._el) return;
    if (getComputedStyle(ctrl._el).position === 'static') ctrl._el.style.position = 'relative';
    const menu = document.createElement('div');
    menu.className = 'tw-png-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '便签 PNG 导出方式');
    menu.hidden = true;
    [
      { act: 'save', label: '导出到指定位置', sub: true },
      { act: 'copy', label: '复制 PNG 到剪贴板', sub: false },
      { act: 'both', label: '两者都要', sub: false },
    ].forEach((it) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tw-png-menu-item';
      b.setAttribute('role', 'menuitem');
      b.dataset.pngAct = it.act;
      const label = document.createElement('span');
      label.className = 'tw-png-menu-label';
      label.textContent = it.label;
      b.appendChild(label);
      const badge = document.createElement('em');
      badge.className = 'tw-png-menu-default';
      badge.textContent = '默认';
      badge.hidden = true;
      b.appendChild(badge);
      if (it.sub) {
        const sub = document.createElement('small');
        sub.className = 'tw-png-menu-sub';
        b.appendChild(sub);
      }
      menu.appendChild(b);
    });
    // 浮层内交互不冒泡到画布，避免触发平移 / 框选
    menu.addEventListener('pointerdown', (e) => e.stopPropagation());
    menu.addEventListener('click', (e) => {
      const item = e.target.closest('.tw-png-menu-item');
      const card = ctrl._pngMenuCard;
      if (!item || !card) return;
      e.stopPropagation();
      ctrl._hidePngMenu();
      ctrl._exportCardPng(card, item.dataset.pngAct);
    });
    menu.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const items = Array.from(menu.querySelectorAll('.tw-png-menu-item'));
      const root = menu.getRootNode();
      const cur = (root && root.activeElement) || document.activeElement;
      const i = items.indexOf(cur);
      const next = items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
      if (next) next.focus({ preventScroll: true });
    });
    ctrl._el.appendChild(menu);
    ctrl._pngMenu = menu;
    // 【机制】登记到浮层注册表：unmount 统一摘 document 监听 + 置空（新增浮层不再靠手写清理）
    if (typeof ctrl._registerOverlay === 'function') {
      ctrl._registerOverlay('pngMenu', () => {
        if (ctrl._pngMenuDocHandler) {
          document.removeEventListener('pointerdown', ctrl._pngMenuDocHandler, true);
          document.removeEventListener('keydown', ctrl._pngMenuDocHandler, true);
          ctrl._pngMenuDocHandler = null;
        }
        ctrl._pngMenu = null;
      });
    }
  },

  /** 给「默认导出方式」对应项打标（打开时先取同步快照，随后由异步校正） */
  markPngDefault(ctx, act) {
    const { ctrl } = ctx;
    const menu = ctrl._pngMenu;
    if (!menu) return;
    menu.querySelectorAll('.tw-png-menu-item').forEach((it) => {
      const on = it.dataset.pngAct === act;
      it.classList.toggle('is-default', on);
      const badge = it.querySelector('.tw-png-menu-default');
      if (badge) badge.hidden = !on;
    });
  },

  /** 「导出到指定位置」项显示当前目录，便于发现原生设置里的目录配置 */
  async updatePngFolder(ctx) {
    const { ctrl } = ctx;
    const menu = ctrl._pngMenu;
    const sub = menu && menu.querySelector('.tw-png-menu-sub');
    if (!sub) return;
    const sm = window.storageManager;
    let folder = (window.SettingsModal && window.SettingsModal.pngExportFolder) || '便签';
    try {
      if (sm && typeof sm.getExportFolder === 'function') folder = await sm.getExportFolder('pngExportFolder', folder);
    } catch (e) { /* 桥不可用：保留本地回退目录 */ }
    if (menu.isConnected) sub.textContent = '目录：' + (folder || '便签');
  },

  showPngMenu(ctx, card, btn) {
    const { ctrl } = ctx;
    ctrl._ensurePngMenu();
    const menu = ctrl._pngMenu;
    if (!menu) return;
    ctrl._pngMenuCard = card;
    const sm = window.storageManager;
    const syncAct = (sm && typeof sm.getExportActionSync === 'function')
      ? sm.getExportActionSync('pngExportAction', 'both')
      : ((window.SettingsModal && window.SettingsModal.pngExportAction) || 'both');
    ctrl._markPngDefault(syncAct);
    ctrl._updatePngFolder();
    // 原生设置可能在握手后被改动，用一次异步读取校正「默认」标注
    if (sm && typeof sm.getExportAction === 'function') {
      Promise.resolve(sm.getExportAction('pngExportAction', 'both'))
        .then((a) => { if (!menu.hidden) ctrl._markPngDefault(a); })
        .catch(() => { /* 桥不可用：沿用同步快照的标注 */ });
    }
    menu.hidden = false;                       // 先显示再量：隐藏元素量不到尺寸
    const r = btn.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    const host = ctrl._el.getBoundingClientRect();
    const M = 8;                               // 视口安全边距
    let vt = r.bottom + 4;
    if (vt + mr.height > window.innerHeight - M) vt = Math.max(M, r.top - mr.height - 4);
    let vl = r.left;
    if (vl + mr.width > window.innerWidth - M) vl = Math.max(M, window.innerWidth - mr.width - M);
    menu.style.top = (vt - host.top) + 'px';
    menu.style.left = (vl - host.left) + 'px';
    if (!ctrl._pngMenuDocHandler) {
      ctrl._pngMenuDocHandler = (ev) => {
        if (ev.type === 'keydown' && ev.key !== 'Escape') return;
        if (ctrl._isInPngMenu(ev)) return;
        ctrl._hidePngMenu();
      };
    }
    document.addEventListener('pointerdown', ctrl._pngMenuDocHandler, true);
    document.addEventListener('keydown', ctrl._pngMenuDocHandler, true);
    const def = menu.querySelector('.tw-png-menu-item.is-default');
    if (def) def.focus({ preventScroll: true });
  },

  hidePngMenu(ctx) {
    const { ctrl } = ctx;
    if (ctrl._pngMenu) ctrl._pngMenu.hidden = true;
    ctrl._pngMenuCard = null;
    if (ctrl._pngMenuDocHandler) {
      document.removeEventListener('pointerdown', ctrl._pngMenuDocHandler, true);
      document.removeEventListener('keydown', ctrl._pngMenuDocHandler, true);
    }
  },

  /** 事件是否发生在 PNG 菜单或它的触发按钮内部（Shadow DOM 必须用 composedPath） */
  isInPngMenu(ctx, ev) {
    const path = (typeof ev.composedPath === 'function') ? ev.composedPath() : [];
    for (let i = 0; i < path.length; i += 1) {
      const n = path[i];
      if (!n || n.nodeType !== 1 || !n.classList) continue;
      if (n.classList.contains('tw-png-menu') || n.classList.contains('tw-card-export-png')) return true;
    }
    return !!(ev.target && ev.target.closest && ev.target.closest('.tw-png-menu'));
  },
  // (was _maxFontIdx)
  maxFontIdx(ctx, paper) {
    const { state, ctrl } = ctx;
    // 定版纸样（市场插画皮肤）：文本区按比例预留、纸高固定，字放太大撑出留白区会破坏版式，故封顶 FONT_MAX_IDX_FIXED 档；
    // 流式纸样（素笺/夜光）字变大纸自然变长，可一路到最大档。固定集由 PAPERS 派生，新增定版纸样无需改这里。
    return (FLOWING_PAPER_SET.has(paper)) ? FONT_SCALES.length - 1 : FONT_MAX_IDX_FIXED;

  },
  // (was _fontIdxOf)
  fontIdxOf(ctx, scale, paper) {
    const { state, ctrl } = ctx;
    const max = ctrl._maxFontIdx(paper);
    const n = Number(scale);
    let idx = FONT_SCALE_DEFAULT_IDX;
    if (isFinite(n) && n > 0) {
      let bestD = Infinity;
      FONT_SCALES.forEach((s, i) => {
        if (i > max) return;
        const d = Math.abs(s - n);
        if (d < bestD) { bestD = d; idx = i; }
      });
    }
    return Math.min(max, idx);
  
  },
  // (was _applyFontScale)
  applyFontScale(ctx, card, idx) {
    const { state, ctrl } = ctx;
    const max = ctrl._maxFontIdx(card.dataset.paper);
    const raw = Number(idx);
    const i = Math.min(max, Math.max(0, isFinite(raw) ? raw : FONT_SCALE_DEFAULT_IDX));
    card.dataset.fontIdx = String(i);
    card.dataset.fontScale = String(FONT_SCALES[i]);
    card.style.setProperty('--tw-text-zoom', String(FONT_SCALES[i]));
    const down = card.querySelector('.tw-card-font-down');
    const up = card.querySelector('.tw-card-font-up');
    const label = FONT_SCALE_LABELS[i];
    if (down) {
      down.disabled = (i === 0);
      down._tipText = `缩小字号（当前：${label}）`;
    }
    if (up) {
      up.disabled = (i >= max);
      up._tipText = `放大字号（当前：${label}）`;
    }
    ctrl._refreshTip();
    ctrl._notes = WritingDoc.setFontScale(ctrl._notes, card.dataset.id, card.dataset.fontScale);
    ctrl._invalidateGeo(card.dataset.id);   // 字级改了文字尺寸 → 卡片高度随之变，几何失效
    fitCardText(card);   // 字级是「用户意图」，自适应在其之上再微调（先清回基准再量，不会叠加）
    return i;
  
  },
  // (was _bindFontSteps)
  bindFontSteps(ctx, card) {
    const { state, ctrl } = ctx;
    const step = (dir) => {
      const cur = Number(card.dataset.fontIdx);
      const next = isFinite(cur) ? cur + dir : FONT_SCALE_DEFAULT_IDX;
      const applied = ctrl._applyFontScale(card, next);
      if (applied === cur) return;   // 已达上下限，无变化
      ctrl._scheduleSave();
    };
    const down = card.querySelector('.tw-card-font-down');
    const up = card.querySelector('.tw-card-font-up');
    if (down) down.addEventListener('click', (e) => { e.stopPropagation(); step(-1); });
    if (up) up.addEventListener('click', (e) => { e.stopPropagation(); step(1); });
  
  },
  // (was _bindTools)
  bindTools(ctx, card) {
    const { ctrl } = ctx;
    // 悬停/聚焦仅按卡片与画布的相对位置决定工具条贴顶还是翻下（不再把卡片临时置顶）。
    // 工具条可见性由 CSS `.tw-card:hover/.is-pinned .tw-card-tools` 驱动，无需 z-index 提层，也无需搬 DOM 到浮层。
    const placeTools = () => {
      const canvas = ctrl._canvas;
      if (!canvas) return;
      const cr = canvas.getBoundingClientRect();
      const kr = card.getBoundingClientRect();
      card.classList.toggle('tw-tools-below', (kr.top - cr.top) < 46);
      // 写作档：级别徽章在左上、工具条在上方居中。仅当两者水平方向会相撞（卡片较窄）时，
      // 才给工具条加 .tw-tools-raised 上抬一行；卡片够宽时本就不重叠，保持工具条贴近卡片。
      // 纯 CSS 无法感知卡片宽度，故按两元素实际矩形判断。
      if (ctrl._mode === 'write' && !card.classList.contains('tw-tools-below')) {
        const lvl = card.querySelector('.tw-card-level');
        const tools = card.querySelector('.tw-card-tools');
        if (lvl && tools) {
          const lr = lvl.getBoundingClientRect();
          const tr = tools.getBoundingClientRect();
          card.classList.toggle('tw-tools-raised', lr.right > tr.left - 6);
        }
      } else {
        card.classList.remove('tw-tools-raised');
      }
    };
    card.addEventListener('mouseenter', placeTools);
    card.addEventListener('focusin', placeTools);
  },

  /** 只写 DOM 呈现（不碰模型）：建卡路径逐卡调用（同 applyZoomDom，避免 O(N²)）。 */
  applyRotDom(ctx, card, deg) {
    const { ctrl } = ctx;
    let d = Number(deg);
    if (!isFinite(d)) d = 0;
    d = ((d % 360) + 540) % 360 - 180;   // 归一到 (-180, 180]
    card.dataset.rot = d.toFixed(2);
    card.style.setProperty('--tw-card-rot', d + 'deg');
    return d;
  },
  // (was _applyRot)
  applyRot(ctx, card, deg) {
    const { state, ctrl } = ctx;
    const d = this.applyRotDom(ctx, card, deg);
    ctrl._notes = WritingDoc.setRot(ctrl._notes, card.dataset.id, d);
    return d;

  },
  // (was _applyKnobSize)
  applyKnobSize(ctx, el) {
    const { state, ctrl } = ctx;
    const scale = parseFloat(ctrl._el && ctrl._el.style.getPropertyValue('--tw-scale')) || 1;
    // 画布缩放补偿：圆钮是画布内元素，会随 transform 一起放大；除以缩放比让其屏幕尺寸恒定
    // （否则放大到 3x 时圆钮会大得离谱，缩小后又会小到点不中）。
    const cs = (typeof CanvasViewport !== 'undefined') ? CanvasViewport.getScale(ctrl) : 1;
    const px = Math.min(38, Math.max(26, 30 * scale)) / cs;
    const iconPx = Math.min(21, Math.max(15, 17 * scale)) / cs;
    el.style.width = px.toFixed(2) + 'px';
    el.style.height = px.toFixed(2) + 'px';
    el.style.minWidth = px.toFixed(2) + 'px';
    el.style.minHeight = px.toFixed(2) + 'px';
    const svg = el.querySelector('svg');
    if (svg) {
      svg.style.width = iconPx.toFixed(2) + 'px';
      svg.style.height = iconPx.toFixed(2) + 'px';
    }
  
  },
  // (was _ensureTip)
  ensureTip(ctx) {
    const { state, ctrl } = ctx;
    if (ctrl._tip && ctrl._tip.isConnected) return ctrl._tip;
    const tip = document.createElement('div');
    tip.className = 'tw-tip';
    tip.setAttribute('role', 'tooltip');
    ctrl._el.appendChild(tip);
    ctrl._tip = tip;
    return tip;
  
  },
  // (was _positionTip)
  positionTip(ctx, el) {
    const { state, ctrl } = ctx;
    const tip = ctrl._tip;
    if (!tip) return;
    const r = el.getBoundingClientRect();
    const tr = tip.getBoundingClientRect();
    const maxLeft = (window.innerWidth || document.documentElement.clientWidth) - tr.width - 6;
    let left = r.left + r.width / 2 - tr.width / 2;
    left = Math.max(6, Math.min(left, maxLeft));
    let top = r.top - tr.height - 6;
    if (top < 6) top = r.bottom + 6;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  
  },
  // (was _bindTips)
  bindTips(ctx, card) {
    const { state, ctrl } = ctx;
    const targets = [
      [card.querySelector('.tw-card-paper'), '切换便签样式'],
      [card.querySelector('.tw-card-move-up'), '上移（文章顺序）'],
      [card.querySelector('.tw-card-move-down'), '下移（文章顺序）'],
      [card.querySelector('.tw-card-lv-up'), '提升层级'],
      [card.querySelector('.tw-card-lv-down'), '降低层级'],
      [card.querySelector('.tw-card-font-down'), '缩小字号'],
      [card.querySelector('.tw-card-font-up'), '放大字号'],
      [card.querySelector('.tw-card-split'), '按段落拆分'],
      [card.querySelector('.tw-card-to-mindmap'), '把这张大纲卡转成一组思维子弹（新建导图组）'],
      [card.querySelector('.tw-card-del'), '移除便签'],
    ];
    targets.forEach(([el, fallback]) => {
      if (!el) return;
      const show = () => {
        const tip = ctrl._ensureTip();
        ctrl._tipEl = el;
        tip.textContent = el._tipText || fallback;
        tip.classList.add('on');
        ctrl._positionTip(el);
      };
      const hide = () => {
        if (ctrl._tipEl === el) ctrl._tipEl = null;
        if (ctrl._tip) ctrl._tip.classList.remove('on');
      };
      el.addEventListener('mouseenter', show);
      el.addEventListener('mouseleave', hide);
      el.addEventListener('focus', show);
      el.addEventListener('blur', hide);
      el.addEventListener('click', show); // 点完立刻用新文案重画
    });
  
  },
  // (was _refreshTip)
  refreshTip(ctx) {
    const { state, ctrl } = ctx;
    const tip = ctrl._tip;
    if (!tip || !ctrl._tipEl || !tip.classList.contains('on')) return;
    const el = ctrl._tipEl;
    const text = el._tipText || el.getAttribute('aria-label');
    if (!text) return;
    tip.textContent = text;
    ctrl._positionTip(el);
  
  },
  // (was _spawnAnchorCard)
  spawnAnchorCard(ctx, exclude) {
    const { state, ctrl } = ctx;
    const seq = ctrl._orderCards().filter((c) => c.el !== exclude);
    if (!seq.length) return null;
    const sel = ctrl._selected;
    let pick = null;
    if (sel && sel.size) {
      for (let i = seq.length - 1; i >= 0; i -= 1) {
        // 注意排除 el 为 null（被剔除）的项：sel 是元素集合，null 永远不命中
        if (seq[i].el && sel.has(seq[i].el)) { pick = seq[i]; break; }   // 选中组里最靠后的那张
      }
    }
    if (!pick) pick = seq[seq.length - 1];
    // 【修复「跳动」】文末卡很可能已被视口剔除（el === null）。旧实现直接 `return ...el`，
    // 于是返回 null → 调用方退化成「落到出纸口（画布中央）」，新卡凭空出现在视野中央，
    // 随后被 _ensureCardVisible 滚过去 —— 这就是卡片一多就「跳一下」的来源。
    // 现在即使没有 DOM，也按**模型坐标 + 几何缓存高度**接续文章流，成文流不再断。
    const el = pick.el;
    const g = ctrl._geo ? ctrl._geo.get(pick.id) : null;
    return {
      el,
      x: el ? (parseFloat(el.style.left) || 0) : (typeof pick.x === 'number' ? pick.x : 0),
      y: el ? (parseFloat(el.style.top) || 0) : (typeof pick.y === 'number' ? pick.y : 0),
      h: el ? (el.offsetHeight || 0) : (g ? (g.h || 0) : 0),
    };

  },
};