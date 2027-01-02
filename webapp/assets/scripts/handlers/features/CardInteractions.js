// CardInteractions — 从 typewriterFeature 巨型单例（B1 解耦）抽出的子系统。
// 方法体逐字搬运，所有内部调用经 ctrl._xxx 由 feature 委托壳自动解析回原对象。
// 共享常量（裸名引用由本 import 提供；测试 harness 剥离 import 时由 twConfig 挂 globalThis 兜底）
import { ICON_LAYERS, ICON_FONT, ICON_GRID, ICON_PRINT, ICON_X, ICON_FONT_DOWN, ICON_FONT_UP, ICON_ZOOM_OUT, ICON_ZOOM_IN, ICON_PAPER, ICON_EXPORT, ICON_PREVIEW, ICON_MOVE_UP, ICON_MOVE_DOWN, ICON_LV_UP, ICON_LV_DOWN, ICON_ROTATE } from './twConfig.js';
import { STACK_STEP, STACK_LEVELS, TYPE_SPEED, MAX_LEN, NOTE_CAP, WRITE_FLOW_GAP, SAVE_DEBOUNCE, LOD_DENSITY, ZOOM_MIN, ZOOM_MAX, ZOOM_STEP } from './twConfig.js';
import { FONT_SCALES, FONT_SCALE_DEFAULT_IDX, FONT_SCALE_LABELS, CARD_SCALES, CARD_SCALE_LABELS, CARD_SCALE_DEFAULT_IDX } from './twConfig.js';
import { FONTS, FONT_LABELS, FONT_FEEDBACK } from './twConfig.js';
import { PAPERS, PAPER_LABELS, PAPER_FEEDBACK, PAPER_TITLES } from './twConfig.js';
import { LEVELS, LEVEL_LABELS, LEVEL_FEEDBACK, LEVEL_GROUPS, LEVEL_LADDER } from './twConfig.js';
import { TypewriterStore } from '../../services/TypewriterStore.js';
import { SpatialIndex } from '../../services/SpatialIndex.js';
import { GeoCache } from '../../services/GeoCache.js';
import { MindmapFeature } from './mindmapFeature.js';
import { LinkLayer } from '../../services/LinkLayer.js';
import { WritingDoc } from './writingDoc.js';
import { UndoStack } from '../../services/undoStack.js';
import { isFromTextEntry, deepActiveElement } from '../../utils/domRef.js';
import { fitCardText } from '../../utils/cardTextFit.js';
import { CanvasViewport } from '../../services/CanvasViewport.js';
import { CanvasGestures } from '../../services/CanvasGestures.js';
import { CanvasKeys } from '../../services/CanvasKeys.js';
// 三档差异真源（P2 · A 类）：卡片交互归属 / 连线定序，一律查表
import { ModePolicy } from './modePolicy.js';
import { GridSnap } from './gridSnap.js';
import { ObjectSnap } from './objectSnap.js';
import { SnapResolver } from './snapResolver.js';
// 拖拽期帧间隔探针：把「卡不卡」变成 p50/p90/max 的可报数样本（现场诊断用，见 utils/dragPerf.js）
import { DragPerf } from '../../utils/dragPerf.js';
import { plainifyCodeBlocks } from '../../utils/codeHighlight.js';
import { EditorSession } from './editorSession.js';

/** 【连线定序】新增连线时按 orderIds（连线优先 → 回退阅读序）重算一次 seq，并显式刷徽标。
 *  真值仍落在 seq 上（读取方 O(1)、不每帧现推），连线只在变更瞬间参与推导。
 *  是否启用由策略表决定（linksDefineOrder）—— 原先这条规则连同 _mode === 'write'
 *  在 addLink / removeLink / removeLinksOfData 里各写一遍，加档位时极易只改其中一处。
 *
 *  ⚠ 删连线**绝不能**走这条重算：orderIds 在「剩余连线为空」时会退化成按坐标 (y,x)
 *  排序，分幕多列布局下坐标序 ≠ 文章顺序；哪怕只在最后一条线时守住，中间逐条删线
 *  也已把 seq 覆写（实测 50 张卡错 21 位），随后点「一键排版」就会把错序坐实到画布。
 *  批量删线（_unlinkAll → _commitLinks）早已显式冻结 seq，单条/级联删线必须同一口径。 */
function reseqByLinks(ctrl) {
  if (!ModePolicy.linksDefineOrder(ctrl._mode)) return;
  ctrl._notes = WritingDoc.setOrder(ctrl._notes, WritingDoc.orderIds(ctrl._notes, ctrl._links));
  ctrl._refreshWriteOrder();
}

/** 删线后只刷徽标、冻结 seq：顺序真值不因「少了连线」而漂移。 */
function refreshOrderAfterUnlink(ctrl) {
  if (!ModePolicy.linksDefineOrder(ctrl._mode)) return;
  ctrl._refreshWriteOrder();
}


export const CardInteractions = {
  // 【EditorSession 委托壳】编辑会话（enterEdit/exitEdit/工具条/选区/表格/列表/粘贴）
  // 已抽到 editorSession.js（方法体逐字搬运，行为不变）；保留同名壳让 typewriterFeature
  // 委托壳与内部 onTaskToggle/insertImageFiles 调用零改动。
  enterEdit(ctx, card) { return EditorSession.enterEdit(ctx, card); },
  exitEdit(ctx, card) { return EditorSession.exitEdit(ctx, card); },
  toggleSource(ctx, card) { return EditorSession.toggleSource(ctx, card); },
  exitAllEdits(ctx) { return EditorSession.exitAllEdits(ctx); },
  bindEdit(ctx, card) { return EditorSession.bindEdit(ctx, card); },
  enforceEditLimit(ctx, text) { return EditorSession.enforceEditLimit(ctx, text); },
  onTaskToggle(ctrl, cb) { return EditorSession.onTaskToggle(ctrl, cb); },
  insertImageFiles(ctrl, card, files) { return EditorSession.insertImageFiles(ctrl, card, files); },
  _handleEditInput(ctrl, card, e) { return EditorSession._handleEditInput(ctrl, card, e); },
  _handleEditPaste(ctrl, card, e) { return EditorSession._handleEditPaste(ctrl, card, e); },
  // (was _makeDraggable)
  makeDraggable(ctx, card) {
    const { state, ctrl } = ctx;
    const onDown = (e) => {
      // 表单控件豁免：仅可编辑的目标规划卡（添加子项 / 日期面板 / 子项 chip 是它的输入控件）。
      // 目标专属便签里同名 span（.gp-chip 等）是只读文字，不能拦住拖动与双击（与凭据卡一致）。
      const isPlanForm = card.getAttribute('data-tw-goalplan') === '1';
      const guardSel = 'button, .tw-card-resize, .tw-card-rotate, .tw-card-link, input, select, textarea, .date-val, .gp-chip.date'
        + (isPlanForm ? ', .add, .gp-chip, .gp-date-pop' : '');
      // 抓手/空格态：不在卡片上起拖拽，让位给画布平移（对齐 Excalidraw 手工具）。
      // 卡片触点本就不进 CanvasGestures 的 ptrs；若这里不拦，会「卡片拖拽 + 画布平移」同时发生
      // （卡片 pointerdown 在卡片上先于根节点的 CanvasGestures 触发）。
      if (ctrl._hand && ctrl._hand.state && (ctrl._hand.state.handTool || ctrl._hand.state.spaceDown)) return;
      // 中键（滚轮键）= 画布平移意图，必须在卡片这一层早退：卡片 pointerdown 先于根节点的
      // CanvasGestures 触发，若不拦则「卡片拖拽 + 画布平移」同时生效，卡片相对画布漂移
      // （startGroupDrag 会 preventDefault 并改 left/top，平移又改 view，两者叠加）。
      if (e.pointerType === 'mouse' && e.button === 1) return;
      // 点任务卡清单（整行，含复选框与文字）：交给原生 toggle，不起拖拽、不进编辑、不改选区
      if (e.target.closest('.tw-task-row')) return;
      // 双击 → 编辑：原生 dblclick 被 startGroupDrag 的 e.preventDefault() 抑制，这里手动判定。
      // 命中即进入编辑并 return，不再起拖拽（避免一次手势同时触发「双击编辑 + 拖拽」）。
      // 此分支在上面的「抓手早退」之后，故抓手态仍走原生 dblclick（无 preventDefault）。
      if (CardInteractions.cardDoubleTapHit(ctrl, card.dataset.id) &&
          !card.classList.contains('editing') &&
          !e.target.closest(guardSel)) {
        ctrl._enterEdit(card);
        return;
      }
      if (e.target.closest(guardSel)) return; // 删除/字级/缩放/连线锚点/表单控件与日期入口不触发拖拽（含添加子项 .add、日期面板 .gp-date-pop）
      // 编辑态下点在文本区不拖拽（让浏览器处理选字/光标）；点标题或纸边仍可移动便签
      if (card.classList.contains('editing') && e.target.closest('.tw-card-text')) return;
      // Shift 点击 = 切换选中（不进入拖拽）；其余点击决定选择集
      if (e.shiftKey) { ctrl._toggleSelect(card); return; }
      // Alt 拖动复制：先待命，真实拖动超过阈值才克隆并拖副本（Alt+单击不凭空多出一张）。
      // 缩放手柄在 guardSel 内早退，故 Alt+缩放的锚点语义不受影响。
      if (e.altKey && (typeof ctrl._altCopyDrag === 'function' || typeof ctrl._altDragClone === 'function')) {
        if (typeof ctrl._altCopyDrag === 'function') ctrl._altCopyDrag(e, card);
        else CardInteractions.beginAltCopyDrag(ctx, e, card);
        return;
      }
      if (!ctrl._selected || !ctrl._selected.has(card)) ctrl._selectOnly(card);
      else if (typeof ctrl._blurInput === 'function') ctrl._blurInput();
      // 拖动集合 = 当前选中集（卡片 + 贴纸，统一选区）；startGroupDrag 内部处理整体平移与分类型落盘
      CardInteractions.startGroupDrag(ctx, e, card);
    };
    card.addEventListener('pointerdown', onDown);
  },

  /** Alt 拖动复制的「待命」阶段：按下 Alt 不立刻克隆（否则 Alt+单击就凭空多出一张、
   *  与拖拽手势割裂），等指针真正移动超过 4px 才克隆并把当前位移一次性交给 startGroupDrag，
   *  副本从按下点连续跟随光标，无闪回、无「先出结果再拖」的断裂感。
   *  未移动就抬手 = 普通单击，不产生副本。 */
  beginAltCopyDrag(ctx, e, primaryEl) {
    const ctrl = ctx.ctrl;
    if (typeof ctrl._altDragClone !== 'function') return;
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();   // 待命期就抑制选字/原生拖，避免真正起拖前已有文本选中
    const pointerId = e.pointerId;
    const startX = e.clientX, startY = e.clientY;
    let active = true;
    const cleanup = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      if (ctrl._cardGestureCancel === cancel) ctrl._cardGestureCancel = null;
    };
    const onMove = (ev) => {
      if (!active || (pointerId != null && ev.pointerId !== pointerId)) return;
      if (Math.abs(ev.clientX - startX) < 4 && Math.abs(ev.clientY - startY) < 4) return;
      active = false;
      cleanup();
      const clone = ctrl._altDragClone(primaryEl, { skipFlush: true });
      if (clone) CardInteractions.startGroupDrag(ctx, ev, clone, { skipUndo: true, startX, startY });
    };
    const onUp = () => { active = false; cleanup(); };
    const cancel = () => { active = false; cleanup(); };
    ctrl._cardGestureCancel = cancel;   // 第二指/捏合开始时取消待命
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  },

  /**
   * 统一选区的「整体拖动」：拖动 primaryEl 时把当前选中集（卡片 + 贴纸）一起平移。
   * 坐标在 .tw-canvas 内容空间（含 transform 平移 / 缩放），屏幕位移需除以缩放比。
   * 落盘分流：卡片 → WritingDoc.setPos + _scheduleSave；贴纸 → rec.x/rec.y + _saveStickers。
   * 供卡片（makeDraggable）与贴纸（MaterialMarket._makeStickerDraggable）共用，保证混合选区一视同仁。
   */
  startGroupDrag(ctx, e, primaryEl, opts) {
    const ctrl = ctx.ctrl;
    const skipUndo = !!(opts && opts.skipUndo);   // Alt 拖动复制已在克隆前压栈，拖拽首动不重复留档
    CanvasViewport.setInteracting && CanvasViewport.setInteracting(ctx, true);     // 交互期临时关毛玻璃，避免合成器每帧回读画布
    // 已有进行中的卡片手势（拖拽/缩放/旋转）：先取消，避免两套 document 监听并存
    // （第二根手指落在另一张卡上会再起一套 startGroupDrag → 两张卡一起跑）。
    if (typeof ctrl._cardGestureCancel === 'function') ctrl._cardGestureCancel();
    const mm = ctrl._materialMarket || null;
    // 【对齐 Excalidraw】只认起始这一根手指；第二指的 move/up 不得驱动或掐断本次拖拽。
    const dragPointerId = e.pointerId;
    const captureEl = ctrl._canvas || primaryEl;
    if (captureEl && captureEl.setPointerCapture && dragPointerId != null) {
      try { captureEl.setPointerCapture(dragPointerId); } catch (_) {}
    }
    const set = (ctrl._selected && ctrl._selected.size) ? ctrl._selected : new Set([primaryEl]);
    // 依附贴纸随父卡移动，坐标是「相对卡片 % / em」而非画布 px，绝不参与整体拖拽：
    // 否则松手 onUp 会把 parseFloat('60%')=60 当成 px 写回 style.left，贴纸瞬间弹飞。
    // 这里做第二道防线（第一道在 selectInRect / _makeStickerDraggable 禁止选中依附贴纸），
    // 防止历史残留或外部调用把依附贴纸塞进 _selected。
    const isAttachedSticker = (el) => !!(el && el.classList && el.classList.contains('bm-sticker')
      && mm && typeof mm.recForEl === 'function' && mm.recForEl(el) && mm.recForEl(el).parentId);
    if (ctrl._selected) {
      Array.from(set).forEach((el) => {
        if (el !== primaryEl && isAttachedSticker(el) && ctrl._selected.has(el)) {
          ctrl._selected.delete(el);
          el.classList.remove('selected');
        }
      });
    }
    // Alt 拖动复制传入按下点坐标：首次起拖即按累计位移落位，副本直接在光标下连续跟随
    const startX = (opts && Number.isFinite(opts.startX)) ? opts.startX : e.clientX;
    const startY = (opts && Number.isFinite(opts.startY)) ? opts.startY : e.clientY;
    let dragging = true, moved = false, dx = 0, dy = 0, raf = 0;
    let dragSet = Array.from(set).filter((el) => el === primaryEl || !isAttachedSticker(el)).map((el) => ({
      el,
      lx: parseFloat(el.style.left) || 0,
      ly: parseFloat(el.style.top) || 0,
    }));
    // 拖拽中：选中的卡钉在屏上、剔除跳过（贴纸不在剔除系统内，其 undefined id 自然忽略）
    ctrl._draggingSet = new Set(dragSet.map((d) => d.el.dataset && d.el.dataset.id).filter(Boolean));
    primaryEl.classList.add('dragging');
    primaryEl.style.willChange = 'transform';   // 仅拖拽期间临时提升，松手即撤
    // 多选整体拖动：非主元素同样每帧改 transform，需一并提升合成层并挂 .dragging
    // （贴纸的 .dragging 会把 drop-shadow 置 none，否则内容复杂的贴纸会掉帧）。
    dragSet.forEach((d) => {
      if (d.el === primaryEl) return;
      d.el.classList.add('dragging');
      d.el.style.willChange = 'transform';
    });
    primaryEl.style.zIndex = String(++ctrl._zTop);
    // 拖拽期帧间隔采样（p50/p90/max）。只挂一个 rAF，手势结束即收，零常驻成本；
    // 现场"跑一阵就卡"的反馈靠它取证，而不是靠"感觉顺不顺"。
    if (typeof DragPerf !== 'undefined' && DragPerf) DragPerf.begin();
    // 磁吸网格（便签档 + 显式开关）：实时卡格手感（对齐 OB Canvas 的"顿挫"）。
    // 原始指针位移 dx/dy 绝不污染，只在写显示位置与松手提交时叠加按起手卡左上角
    // 量化到 24px 世界格的共享 (dx,dy) —— 这正是 Excalidraw 的关键工程约束：
    // 若把吸附后的值送回下一次采样，物体会被反复拉回格线。
    const primaryDrag = dragSet.find((d) => d.el === primaryEl) || dragSet[0];
    // 对齐物体（OB 同款智能参考线，默认关）：起手一次性快照候选几何（视口内已挂载卡，
    // 排除当前拖拽集与依附贴纸），拖拽期只读快照 + 原始 dx/dy，吸附结果绝不回送下一次采样。
    const cardBounds = (el) => {
      const id = el && el.dataset && el.dataset.id;
      if (!id) return null;
      const g = ctrl._geo && typeof ctrl._geo.get === 'function' ? ctrl._geo.get(id) : null;
      return g
        ? { x: g.x, y: g.y, w: g.w, h: g.h }
        : { x: parseFloat(el.style.left) || 0, y: parseFloat(el.style.top) || 0, w: el.offsetWidth || 340, h: el.offsetHeight || 200 };
    };
    const boundsOf = (el) => {
      if (el && el.classList && el.classList.contains('bm-sticker')) {
        const rec = mm && mm.recForEl ? mm.recForEl(el) : null;
        if (!rec || rec.parentId) return null;    // 依附贴纸随父卡，不作候选
        return { x: Number(rec.x) || 0, y: Number(rec.y) || 0, w: Number(rec.w) || 120, h: Number(rec.h) || 120 };
      }
      return cardBounds(el);
    };
    const movingBounds = dragSet.map((d) => boundsOf(d.el)).filter(Boolean);
    // 候选目标含离屏近邻（_geo + SpatialIndex 限缩），起点一次性快照，拖拽中只读
    const union = movingBounds.reduce((acc, b) => {
      const x = Math.min(acc.x, b.x), y = Math.min(acc.y, b.y);
      return { x, y, w: Math.max(acc.x + acc.w, b.x + b.w) - x, h: Math.max(acc.y + acc.h, b.y + b.h) - y };
    }, movingBounds[0] || { x: 0, y: 0, w: 0, h: 0 });
    const dragSticker = dragSet.find((d) => d.el && d.el.classList && d.el.classList.contains('bm-sticker'));
    const targetBounds = ObjectSnap.targetsOf(ctrl, ctrl._draggingSet,
      dragSticker ? dragSticker.el : null, ObjectSnap.regionOf(union));
    const displayDelta = () => SnapResolver.resolveMove({
      ctrl, dx, dy, movingBounds, targetBounds,
      anchorLx: primaryDrag ? primaryDrag.lx : 0,
      anchorLy: primaryDrag ? primaryDrag.ly : 0,
      scale: CanvasViewport.getScale(ctrl),
      // OB 口径：x/y 两轴各自独立判吸附，纯垂直/水平移动时另一轴也能吸到邻近边缘
      allowX: true,
      allowY: true,
      allowGrid: !!primaryDrag,
    });
    const apply = () => {
      raf = 0;
      const dd = displayDelta();
      // 【性能】拖拽期只写 translate 变量：transform 走合成，不触发布局；
      // left/top 留到松手时一次性提交（见 onUp）。
      dragSet.forEach((d) => {
        d.el.style.setProperty('--tw-drag-x', dd.dx + 'px');
        d.el.style.setProperty('--tw-drag-y', dd.dy + 'px');
      });
      // 对齐物体参考线：与拖拽预览同帧刷新；命中消失时按需清空，避免每帧空操作
      if (dd.guides && dd.guides.length) {
        if (typeof ctrl._showSnapGuides === 'function') ctrl._showSnapGuides(dd.guides);
      } else if (ctrl._snapGuidesEl && typeof ctrl._hideSnapGuides === 'function') {
        ctrl._hideSnapGuides();
      }
      // 同一帧内同步重画连线：与卡片位移同帧完成，消除「卡片先动、连线冻住/慢一帧、松手才追」的滞后感
      if (ctrl._linkLayer && typeof ctrl._linkLayer.render === 'function') ctrl._linkLayer.render();
    };
    const onMove = (ev) => {
      if (!dragging) return;
      if (dragPointerId != null && ev.pointerId !== dragPointerId) return;   // 第二指不驱动本次拖拽
      if (!moved && (Math.abs(ev.clientX - startX) > 4 || Math.abs(ev.clientY - startY) > 4)) {
        moved = true;
        ctrl._lastCardTap = null;   // 真拖拽：作废刚记录的「单击」，否则拖完快速点一下会被误判成双击编辑
        if (ctrl._undoStack && !skipUndo) ctrl._undoStack.push();   // 变更前留档：拖动位置可撤销（Cmd+Z 不再回退更早快照）
      }
      // 无限画布：坐标相对 .tw-canvas（含其 transform 平移），不 clamp。
      // 画布带缩放后「屏幕位移 ≠ 局部位移」：必须除以缩放比，否则放大后拖不动、缩小后拖过头。
      const s = CanvasViewport.getScale(ctrl);
      dx = (ev.clientX - startX) / s;
      dy = (ev.clientY - startY) / s;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    // 系统取消指针（触控板手势接管 / 失焦 / 来电）时也必须走同一收尾路径：
    // 否则 _draggingSet 永不复位 → 卡片永久钉屏（剔除不再卸载）、document 监听残留。
    const onUp = (ev) => {
      if (!dragging) return;
      if (ev && dragPointerId != null && ev.pointerId !== dragPointerId) return;   // 只认起始指抬起；第二指抬起不得掐断拖拽
      const cancelled = !!(ev && ev.type === 'pointercancel');
      dragging = false;
      if (typeof ctrl._hideSnapGuides === 'function') ctrl._hideSnapGuides();
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      // 收采样并汇总（无有效帧时静默返回 null；超阈值才出声，每会话一次）
      if (typeof DragPerf !== 'undefined' && DragPerf) DragPerf.end();
      if (moved && dragSet) {
        // 松手提交与拖拽期预览同一份量化位移，视觉无缝落位（原始 dx/dy 仍未被污染）
        const dd = displayDelta();
        dx = dd.dx;
        dy = dd.dy;
        let stickerMoved = false;
        const autoAttached = [];
        dragSet.forEach((d) => {
          // 拖拽期位移在 --tw-drag-* 上，这里一次性提交为 left/top 并清空变量
          // （顺序不可反：先写 left/top 再清变量，避免视觉闪回。
          const nx = d.lx + dx;
          const ny = d.ly + dy;
          d.el.style.left = nx + 'px';
          d.el.style.top = ny + 'px';
          d.el.style.removeProperty('--tw-drag-x');
          d.el.style.removeProperty('--tw-drag-y');
          if (d.el.classList && d.el.classList.contains('bm-sticker')) {
            const rec = mm && mm.recForEl(d.el);
            if (rec && !rec.parentId) {   // 只提交自由态贴纸；依附态由父卡的 left/top 带过去，绝不覆写 % / em
              rec.x = nx; rec.y = ny; stickerMoved = true;
              // 自动挂：松手落点（贴纸中心）落在某张便签内 → 挂到该便签（「松手即贴」）。
              // 只认松手那一刻、不认拖动中途（避免路过便签就被吸走）。可经「取下」回到自由态。
              const sw = Number(rec.w) || d.el.offsetWidth || 0;
              const sh = Number(rec.h) || d.el.offsetHeight || 0;
              const card = CardInteractions._cardUnderPoint(ctrl, nx + sw / 2, ny + sh / 2);
              if (card && rec.parentId !== (card.dataset.id || null) && mm._attachSticker(rec, card)) {
                autoAttached.push(card);
              }
            }
          } else {
            const id = d.el.dataset && d.el.dataset.id;
            if (id) ctrl._notes = WritingDoc.setPos(ctrl._notes, id, nx, ny);
          }
        });
        // 卡片拖完重测几何 → 刷新 geo + 空间索引（修复剔除 / 连线端点陈旧）；贴纸不在剔除系统内，跳过
        dragSet.forEach((d) => { if (d.el.classList && !d.el.classList.contains('bm-sticker')) ctrl._measureCard(d.el); });
        ctrl._scheduleRenderLinks();   // 便签移动，连线端点跟随
        if (mm && stickerMoved) mm._saveStickers();
        if (autoAttached.length) {
          try { if (ctrl && typeof ctrl._showScreenMsg === 'function') ctrl._showScreenMsg('已贴到便签', 1100); }
          catch (_) { /* 屏幕未挂载则忽略通知，不影响已完成的挂载 */ }
        }
      }
      primaryEl.classList.remove('dragging');
      primaryEl.style.willChange = '';
      if (dragSet) dragSet.forEach((d) => {
        if (d.el === primaryEl) return;
        d.el.classList.remove('dragging');
        d.el.style.willChange = '';
      });
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      // 拖拽落位：结构性变更（位置即数据），跳过防抖立即写盘，避免松手即硬杀丢掉这次移动
      if (moved) {
        if (typeof ctrl._flushSave === 'function') ctrl._flushSave();
        else if (typeof ctrl._scheduleSave === 'function') ctrl._scheduleSave();
      }
      else if (!cancelled && primaryEl.classList.contains('tw-card')) ctrl._pinOnly(primaryEl);   // 轻点：钉住工具条（触屏无 hover 入口）；指针被取消时不钉
      ctrl._draggingSet = null;     // 拖拽结束：解除钉屏
      ctrl._scheduleCull();         // 重算挂载：被拖出视野的卡卸载
      // 兜底清空位移变量（无论是否真的移动过），避免残留 translate 造成「视觉位置 ≠ 模型 left/top」
      if (dragSet) {
        dragSet.forEach((d) => {
          if (d.el && d.el.style) {
            d.el.style.removeProperty('--tw-drag-x');
            d.el.style.removeProperty('--tw-drag-y');
          }
        });
      } else if (primaryEl && primaryEl.style) {
        primaryEl.style.removeProperty('--tw-drag-x');
        primaryEl.style.removeProperty('--tw-drag-y');
      }
      if (captureEl && captureEl.releasePointerCapture && dragPointerId != null && captureEl.hasPointerCapture && captureEl.hasPointerCapture(dragPointerId)) {
        try { captureEl.releasePointerCapture(dragPointerId); } catch (_) {}
      }
      if (ctrl._cardGestureCancel === cancel) ctrl._cardGestureCancel = null;
      CanvasViewport.setInteracting && CanvasViewport.setInteracting(ctx, false);
      dragSet = null;
    };
    // 供「第二指落下 / 捏合开始」取消：复用收尾路径（提交当前位置、不回弹），让位给捏合
    const cancel = () => { if (dragging) onUp({ type: 'pointercancel', pointerId: dragPointerId }); };
    e.preventDefault();
    ctrl._cardGestureCancel = cancel;
    // Alt 待命阶段已积累一段位移：此刻立即应用，副本从光标下连续起步（无需等下一帧 pointermove）
    if (opts && Number.isFinite(opts.startX)) {
      const s0 = CanvasViewport.getScale(ctrl);
      dx = (e.clientX - startX) / s0;
      dy = (e.clientY - startY) / s0;
      moved = true;
      ctrl._lastCardTap = null;
      apply();
    }
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  },

  /** 方向键微调：选中集（卡片 + 自由贴纸）整体位移 dx/dy 世界 px。
   *  卡片走 setPositions 单趟 O(N) 提交（避免逐卡 setPos 的 O(K·N)）；贴纸直接改 rec
   *  （只动自由态——依附态随父卡 left/top 走，覆写 %/em 会复现「松手弹飞」事故）。
   *  连按合并为一步撤销：距上次微调 ≤750ms 视为同一次连续微调，只在窗口起点前 push。
   *  落位即 flushSave（与拖拽松手同一口径：位置即数据，不压防抖窗口）。 */
  nudgeSelection(ctx, dx, dy) {
    const { state, ctrl } = ctx;
    const sel = ctrl._selected;
    if (!sel || !sel.size) return false;
    const now = Date.now();
    if (!ctrl._nudgeAt || (now - ctrl._nudgeAt) > 750) {
      if (ctrl._undoStack) ctrl._undoStack.push();
    }
    ctrl._nudgeAt = now;
    const moves = new Map();
    let stickerMoved = false;
    const mm = ctrl._materialMarket;
    sel.forEach((el) => {
      if (!el || !el.classList) return;
      if (el.classList.contains('bm-sticker')) {
        const rec = (mm && typeof mm.recForEl === 'function') ? mm.recForEl(el) : null;
        if (rec && !rec.parentId) {
          rec.x = (Number(rec.x) || 0) + dx;
          rec.y = (Number(rec.y) || 0) + dy;
          el.style.left = rec.x + 'px';
          el.style.top = rec.y + 'px';
          stickerMoved = true;
        }
        return;
      }
      const id = el.dataset && el.dataset.id;
      if (!id) return;
      const lx = parseFloat(el.style.left) || 0;
      const ly = parseFloat(el.style.top) || 0;
      el.style.left = (lx + dx) + 'px';
      el.style.top = (ly + dy) + 'px';
      moves.set(id, { x: lx + dx, y: ly + dy });
      if (typeof ctrl._invalidateGeo === 'function') ctrl._invalidateGeo(id);   // 几何失效 → 合帧重测
    });
    if (moves.size) {
      ctrl._notes = WritingDoc.setPositions(ctrl._notes, moves);
      ctrl._scheduleRenderLinks();   // 连线端点跟随
    }
    if (mm && stickerMoved && typeof mm._saveStickers === 'function') mm._saveStickers();
    if (typeof ctrl._updateSelBar === 'function') ctrl._updateSelBar();
    if (typeof ctrl._flushSave === 'function') ctrl._flushSave();
    else if (typeof ctrl._scheduleSave === 'function') ctrl._scheduleSave();
    return true;
  },

  /** 画布内容坐标 (x,y) 落在哪张便签内（取 z 最高、即最上层的那张）；无则 null。
   *  用卡片的 left/top/offsetWidth/offsetHeight —— 与贴纸自由态坐标同属画布内容坐标系。 */
  _cardUnderPoint(ctrl, x, y) {
    const canvas = ctrl && ctrl._canvas;
    if (!canvas || !canvas.querySelectorAll) return null;
    const cards = canvas.querySelectorAll('.tw-card');
    let hit = null, hitZ = -Infinity;
    for (let i = 0; i < cards.length; i += 1) {
      const c = cards[i];
      const left = parseFloat(c.style.left) || 0;
      const top = parseFloat(c.style.top) || 0;
      const w = c.offsetWidth || 0;
      const h = c.offsetHeight || 0;
      if (w <= 0 || h <= 0) continue;
      if (x < left || x > left + w || y < top || y > top + h) continue;
      const z = parseInt(c.style.zIndex, 10) || 0;
      if (z >= hitZ) { hitZ = z; hit = c; }
    }
    return hit;
  },

  // (was _makeCanvasDraggable)
  // 画布级手势（平移 / 双指捏合 / 空格抓手 / 滚轮）统一走共享 CanvasGestures（C3 机制收敛），
  // 模式专属的「卡片拖拽 / 框选」经 onEmptyPointerDown 回调注入，避免三模式各自维护一份漂移。
  makeCanvasDraggable(ctx) {
    const { state, ctrl } = ctx;
    const canvas = ctrl._canvas;
    const root = ctrl._el;
    if (!canvas || !root) return;
    // 幂等重挂载：先销毁上一次的共享接线（指针手势 / 滚轮 / 空格抓手）。
    // 关键：installSpaceHand 挂的是 document 级 keydown，不销毁会随 mount 次数叠加。
    if (ctrl._gestureDetach) { ctrl._gestureDetach(); ctrl._gestureDetach = null; }
    if (ctrl._wheelDetach) { ctrl._wheelDetach(); ctrl._wheelDetach = null; }
    if (ctrl._hand && typeof ctrl._hand.destroy === 'function') { ctrl._hand.destroy(); ctrl._hand = null; }

    // 双击空白：归位所有便签到视野中心(fit-all)；无便签则复位画布
    root.addEventListener('dblclick', (e) => {
      // 导图有自己文档与手势：归位交互归导图，卡片侧不接手（判据查表，与 undo / 排版守卫同源）
      if (!ModePolicy.usesCardInteractions(ctrl._mode)) return;
      if (e.target.closest('.tw-card, .tw-beeper, button, .tw-card-resize, input, textarea')) return;
      ctrl._recenterNotes();
    });

    // 任务卡勾选框：toggle 即回写 markdown（见 onTaskToggle）。幂等挂载：先撤上一次的接线，
    // 避免 makeCanvasDraggable 被多次调用时 change 监听叠加、一次点击触发多次回写。
    if (ctrl._taskChangeDetach) { ctrl._taskChangeDetach(); ctrl._taskChangeDetach = null; }
    const onTaskChange = (e) => {
      const cb = e.target && e.target.closest && e.target.closest('.tw-task-cb');
      if (!cb) return;
      // 编辑态由无语法编辑的序列化统一回写，避免 onTaskToggle 与退出编辑重复改模型
      const card = cb.closest ? cb.closest('.tw-card') : null;
      if (card && card.classList.contains('editing')) return;
      CardInteractions.onTaskToggle(ctrl, cb);
    };
    root.addEventListener('change', onTaskChange);
    // 任务行是 div（不用 <label>，否则编辑态焦点会被复选框劫持），
    // 这里用委托补回「点文字也能勾选」：非编辑态点行内任意位置即可切换。
    const onTaskRowClick = (e) => {
      const t = e.target;
      if (!t || !t.closest) return;
      if (t.closest('.tw-task-cb')) return;              // 复选框本身走原生 change
      const row = t.closest('.tw-task-row');
      if (!row) return;
      const card = t.closest('.tw-card');
      if (card && card.classList.contains('editing')) return;  // 编辑态点文字＝定位光标，不勾选
      const cb = row.querySelector('.tw-task-cb');
      if (!cb) return;
      cb.checked = !cb.checked;
      cb.dispatchEvent(new window.Event('change', { bubbles: true }));
    };
    root.addEventListener('click', onTaskRowClick);
    // 目标规划卡：表单控件改动 / 同步 / AI细化 走委托，避免逐卡挂载遗漏与重复
    const onGoalPlan = (e) => {
      const textEl = e.target && e.target.closest && e.target.closest('.tw-card-text[data-tw-goalplan="1"]');
      if (!textEl) return;
      const card = textEl.closest('.tw-card');
      if (!card) return;
      if (e.type === 'gpchange') {
        if (typeof ctrl._commitGoalPlan === 'function') ctrl._commitGoalPlan(card, textEl._goalPlan);
      } else if (e.type === 'gpsync') {
        if (typeof ctrl._syncGoalPlan === 'function') ctrl._syncGoalPlan(card, textEl._goalPlan);
      } else if (e.type === 'gpai') {
        if (typeof ctrl._aiRefineGoalPlan === 'function') ctrl._aiRefineGoalPlan(card, textEl._goalPlan);
      } else if (e.type === 'gpgraduate') {
        if (typeof ctrl._graduateGoalPlanCard === 'function') ctrl._graduateGoalPlanCard(card, textEl._goalPlan);
      }
    };
    root.addEventListener('gpchange', onGoalPlan);
    root.addEventListener('gpsync', onGoalPlan);
    root.addEventListener('gpai', onGoalPlan);
    root.addEventListener('gpgraduate', onGoalPlan);
    ctrl._taskChangeDetach = () => {
      root.removeEventListener('change', onTaskChange);
      root.removeEventListener('click', onTaskRowClick);
      root.removeEventListener('gpchange', onGoalPlan);
      root.removeEventListener('gpsync', onGoalPlan);
      root.removeEventListener('gpai', onGoalPlan);
      root.removeEventListener('gpgraduate', onGoalPlan);
    };

    // 空格=临时抓手 / Hand 工具：统一接线（含状态对象 state，供 attach 读取）
    const hand = CanvasGestures.installSpaceHand(root, { isActive: () => ModePolicy.usesCardInteractions(ctrl._mode) });
    ctrl._hand = hand;

    // 滚轮：统一接线（⌘/Ctrl=缩放、Shift=横移、普通=平移；Alt+滚轮也走正常平移，单卡缩放快捷键已移除）
    ctrl._wheelDetach = CanvasGestures.installWheel(root, {
      isActive: () => ModePolicy.usesCardInteractions(ctrl._mode),
      getView: () => ({
        x: CanvasViewport.getOffset(ctrl).x,
        y: CanvasViewport.getOffset(ctrl).y,
        scale: CanvasViewport.getScale(ctrl),
      }),
      zoomAt: (cx, cy, f) => CanvasViewport.zoomAt(ctx, cx, cy, f),
      panBy: (dx, dy) => CanvasViewport.panBy(ctx, dx, dy),
    });

    // 平移 / 捏合 / 空白判定：统一接管；空缺点交给便签的「清选 + 框选」
    let panning = false;
    const detach = CanvasGestures.attach(root, {
      isActive: () => ModePolicy.usesCardInteractions(ctrl._mode),
      state: hand.state,
      getView: () => ({
        x: CanvasViewport.getOffset(ctrl).x,
        y: CanvasViewport.getOffset(ctrl).y,
        scale: CanvasViewport.getScale(ctrl),
      }),
      // 平移/捏合期间只改视野不改文档数据：跳过每帧防抖定时器，松手/捏合结束统一落盘一次
      setView: (v) => CanvasViewport.set(ctx, v.x, v.y, v.scale, { silent: panning }),
      getScale: () => CanvasViewport.getScale(ctrl),
      zoomAt: (cx, cy, f) => CanvasViewport.zoomAt(ctx, cx, cy, f),
      panBy: (dx, dy) => CanvasViewport.panBy(ctx, dx, dy),
      onPointerDownAny: () => { if (ctrl._pinOnly) ctrl._pinOnly(null); },   // 点空白清钉
      onBeforePan: () => { if (ctrl._clearSelection) ctrl._clearSelection(); },
      onPanStart: () => {
        panning = true;
        CanvasViewport.setInteracting && CanvasViewport.setInteracting({ ctrl }, true);
        ctrl._setLodDragging(true);                 // 平移期间降级（对标 tldraw 相机移动时简化）
        canvas.style.willChange = 'transform';      // 仅平移期间临时提升合成层，松手即撤
        root.classList.add('dragging');
      },
      onPanEnd: () => {
        panning = false;
        CanvasViewport.setInteracting && CanvasViewport.setInteracting({ ctrl }, false);
        ctrl._setLodDragging(false);                // 松手即恢复满细节
        root.classList.remove('dragging');
        canvas.style.willChange = '';               // 撤掉合成层提升，避免常驻巨型层拖垮整页合成器
        ctrl._scheduleSave();                       // 持久化画布偏移
      },
      onPinchWillStart: () => {
        // 二指起捏合：取消框选 + 取消进行中的卡片拖拽/缩放/旋转，让位给捏合
        if (typeof ctrl._cardGestureCancel === 'function') ctrl._cardGestureCancel();
        if (ctrl._cancelMarquee) ctrl._cancelMarquee();
      },
      onPinchStart: () => {
        panning = true;
        CanvasViewport.setInteracting && CanvasViewport.setInteracting({ ctrl }, true);
        ctrl._setLodDragging(true);
        canvas.style.willChange = 'transform';
      },
      onPinchEnd: () => {
        panning = false;
        CanvasViewport.setInteracting && CanvasViewport.setInteracting({ ctrl }, false);
        ctrl._setLodDragging(false);
        canvas.style.willChange = '';
        ctrl._scheduleSave();
      },
      onEmptyPointerDown: (e) => {
        // 第二根手指落在空白时若正在拖卡片/缩放/旋转：取消该手势并让位，绝不起框选、绝不吞掉选中。
        // （卡片在 CONTROL_SEL 内，其触点不进 ptrs；第二指落空白凑不成双指，会走到这里。）
        if (typeof ctrl._cardGestureCancel === 'function') { ctrl._cardGestureCancel(); return; }
        // Excalidraw 语义：拖空白 = 框选（Shift = 追加）；平移改由 空格/中键/抓手/滚轮/双指 承担
        // 阻止默认：避免拖拽触发原生「文本选择 / 自动滚动」与画布 transform 打架（表现为画面跳动）
        if (e.cancelable !== false && typeof e.preventDefault === 'function') e.preventDefault();
        if (typeof ctrl._blurInput === 'function') ctrl._blurInput();
        if (!e.shiftKey && ctrl._clearSelection) ctrl._clearSelection();
        ctrl._startMarquee(e, e.shiftKey);
      },
    });
    ctrl._gestureDetach = detach;

    // 【根因修复·退不出编辑态】编辑态下，点便签文本/控件以外的任意处即退出编辑（捕获阶段，
    // 先于画布平移的 preventDefault 生效——否则 preventDefault 会抑制默认失焦、导致 blur 兜底失效）。
    root.addEventListener('pointerdown', (e) => {
      const editing = ctrl._canvas && ctrl._canvas.querySelector('.tw-card.editing');
      if (!editing) return;
      const targetCard = e.target && e.target.closest ? e.target.closest('.tw-card') : null;
      // 点到另一张卡（哪怕正文）或空白，都要收掉旧编辑态；否则 A 还挂着 .editing，
      // 选中 B 后 Delete 会被快捷键守卫误吞（偶发删不掉卡）。
      if (targetCard !== editing) { ctrl._exitAllEdits(); return; }
      if (e.target.closest('.tw-card-text')) return;            // 同一张卡文本内：继续编辑
      if (e.target.closest('button, .tw-card-resize, .tw-card-rotate, .tw-card-link, input, textarea')) return;
      ctrl._exitAllEdits();
    }, true);
  },
  // (was _setCanvasOffset)
  setCanvasOffset(ctx, x, y, opts) {
    const { state, ctrl } = ctx;
    // 只改平移、保留当前缩放比：缩放由 CanvasViewport.set / zoomAt 单独管理，
    // 避免「重排后居中」等只传 x/y 的调用把用户的缩放级别抹回 100%。
    CanvasViewport.set(ctx, x, y, CanvasViewport.getScale(ctrl), opts);
  },
  // (was _applyCanvasTransform)
  applyCanvasTransform(ctx) {
    const { state, ctrl } = ctx;
    if (!ctrl._canvas) return;
    // 平移 + 缩放的唯一写入口（内部已含 _scheduleCull 重算挂载）
    CanvasViewport.apply(ctx);
  
  },
  // (was _selectOnly)
  selectOnly(ctx, card) {
    const { state, ctrl } = ctx;
    if (!ctrl._selected) ctrl._selected = new Set();
    ctrl._selected.forEach((c) => { if (c !== card) c.classList.remove('selected'); });
    ctrl._selected.clear();
    if (card) { ctrl._selected.add(card); card.classList.add('selected'); ctrl._blurInput(); }
    if (ctrl._syncPaperGlowSelection) ctrl._syncPaperGlowSelection(card || null);
    if (ctrl._updateSelBar) ctrl._updateSelBar();

  },
  /** Cmd/Ctrl+A：全选当前已挂载的卡片（便签/写作）。
   *  只认 DOM 里在场的卡，不把视口剔除卸载的卡拉回来 —— 选择是视图层行为，不该触发批量挂载。
   *  贴纸不进选区：它们是装饰物，没有合并/连线语义。 */
  selectAll(ctx) {
    const { ctrl } = ctx;
    const cv = ctrl._canvas;
    if (!cv) return;
    const cards = Array.from(cv.querySelectorAll('.tw-card'))
      .filter((c) => !c.classList.contains('editing'));
    if (!cards.length) return;
    const keep = new Set(cards);
    if (!ctrl._selected) ctrl._selected = new Set();
    ctrl._selected.forEach((c) => { if (!keep.has(c)) c.classList.remove('selected'); });
    ctrl._selected.clear();
    cards.forEach((c) => { c.classList.add('selected'); ctrl._selected.add(c); });
    if (ctrl._blurInput) ctrl._blurInput();
    if (ctrl._syncPaperGlowSelection) ctrl._syncPaperGlowSelection(cards, cards.length > 1);
    if (ctrl._updateSelBar) ctrl._updateSelBar();
  },
  // (was _toggleSelect)
  toggleSelect(ctx, card) {
    const { state, ctrl } = ctx;
    if (!ctrl._selected) ctrl._selected = new Set();
    if (ctrl._selected.has(card)) { ctrl._selected.delete(card); card.classList.remove('selected'); }
    else { ctrl._selected.add(card); card.classList.add('selected'); ctrl._blurInput(); }
    if (ctrl._syncPaperGlowSelection) {
      const selected = Array.from(ctrl._selected);
      ctrl._syncPaperGlowSelection(selected, selected.length > 1);
    }
    if (ctrl._updateSelBar) ctrl._updateSelBar();

  },
  // (was _blurInput)
  blurInput(ctx) {
    const { state, ctrl } = ctx;
    const active = typeof deepActiveElement === 'function' ? deepActiveElement() : document.activeElement;
    if (ctrl._input && active === ctrl._input) { ctrl._input.blur(); return; }
    if (!active || typeof active.blur !== 'function') return;
    const activeCard = active.closest ? active.closest('.tw-card') : null;
    if (!activeCard) return;
    // 选中卡自己的表单控件要保留焦点（正在填背景/日期）；只是选中别的卡时必须收掉，
    // 否则 isFromTextEntry 会吞掉 Delete/Backspace，表现为选中了也删不掉。
    const selected = ctrl._selected || null;
    if (selected && selected.size && selected.has(activeCard)) return;
    active.blur();
  },
  // (was _clearSelection)
  clearSelection(ctx) {
    const { state, ctrl } = ctx;
    // 连线选中态随卡片选区一起清（点空白清选区时同步取消选中的连线）
    if (ctrl._linkLayer && typeof ctrl._linkLayer.clearSelection === 'function') ctrl._linkLayer.clearSelection();
    if (!ctrl._selected) return;
    ctrl._selected.forEach((c) => c.classList.remove('selected'));
    ctrl._selected.clear();
    if (ctrl._syncPaperGlowSelection) ctrl._syncPaperGlowSelection(null);
    if (ctrl._updateSelBar) ctrl._updateSelBar();
  
  },
  // (was _removeCard)
  removeCard(ctx, card) {
    const { state, ctrl } = ctx;
    if (!card) return;
    // 【P2·批量撤销】本函数当前唯一调用方是 deleteSelected（单删/批删统一入口），
    // 外层已 push 一次「整批快照」。此前这里逐卡再 push：批量删 N 张 = 撤销裂成 N 步
    // 「删到一半」的中间态，且 20 步栈被中间态冲掉、更早历史整体丢失（与外层注释
    // 「整批一次快照：撤销时一起回来」直接矛盾）。撤销快照只留外层这一处。
    ctrl._removeNoteById(card.dataset.id);
    if (ctrl._updateSelBar) ctrl._updateSelBar();   // 删后刷新浮动条计数，避免残留「合并 N 张」
    // 删除卡片是结构性变更：此前这里完全不落盘，要等下一次任意保存才把「删除」写进去，
    // 期间硬杀就会让被删的卡片「复活」。改为跳过防抖立即写盘。
    if (typeof ctrl._flushSave === 'function') ctrl._flushSave();
    else if (typeof ctrl._scheduleSave === 'function') ctrl._scheduleSave();
  },
  // (was _deleteSelected)
  deleteSelected(ctx) {
    const { state, ctrl } = ctx;
    const mm = ctrl._materialMarket || null;
    if (!ctrl._selected || !ctrl._selected.size) return false;
    if (ctrl._undoStack) ctrl._undoStack.push();   // 整批一次快照：撤销时一起回来
    // 先快照成数组再删：_removeCard / removeStickerEl 会改动 _selected 或 DOM，边遍历 Set 边删会漏
    // 统一选区：卡片走 _removeCard（含连线/子卡级联），贴纸走 MaterialMarket.removeStickerEl
    Array.from(ctrl._selected).forEach((el) => {
      if (el.classList && el.classList.contains('bm-sticker')) {
        if (mm) mm.removeStickerEl(el);
      } else {
        ctrl._removeCard(el);
      }
    });
    ctrl._clearSelection();
    if (typeof ctrl._flushSave === 'function') ctrl._flushSave();
    else if (typeof ctrl._scheduleSave === 'function') ctrl._scheduleSave();
    return true;

  },
  // (was _marqueeEdgeDir) 框选时指针相对「视口(固定、不随画布平移)」的边缘方向（Figma 式自动平移触发）
  //   ⚠️ 必须用视口 rect，绝不能用被 transform 的画布 rect：画布 rect 含 canvasOffset 偏移，
  //      偏移一偏触发区就错位 → 拖到视口内就误触发、且越平移越靠内 → 整块画布失控漂移。
  marqueeEdgeDir(clientX, clientY, vp, edge) {
    const lx = clientX - vp.left, ly = clientY - vp.top;
    let dx = 0, dy = 0;
    if (lx < edge) dx = 1; else if (lx > vp.width - edge) dx = -1;
    if (ly < edge) dy = 1; else if (ly > vp.height - edge) dy = -1;
    return (dx || dy) ? { dx, dy } : null;
  },
  /** 边缘自动平移的「方向 + 步长」：步长随「深入边缘区的程度」渐变。
   *  刚跨入边缘区约 1px/帧，贴到边缘才到 max —— 避免 0→全速 的阶跃
   *  （阶跃会让画布看起来"跳/被甩走"，是框选时画布乱动的直接原因）。
   *  传 dtMs 时 max 为「最大速度 px/s」，按 rAF 时间戳积分而非每帧固定像素：
   *  帧率掉到 20fps 时速度仍恒定，不会出现「越卡越慢」；dt clamp 50ms 防切后台瞬移。 */
  marqueeEdgeStep(clientX, clientY, vp, edge, max, dtMs) {
    const d = CardInteractions.marqueeEdgeDir(clientX, clientY, vp, edge);
    if (!d) return null;
    const lx = clientX - vp.left;
    const ly = clientY - vp.top;
    const depth = (v, dir, size) => {
      if (!dir) return 0;
      const gap = dir > 0 ? v : (size - v);        // 距所选侧边缘的距离
      return Math.min(1, Math.max(0, (edge - gap) / edge));
    };
    const k = Math.max(depth(lx, d.dx, vp.width), depth(ly, d.dy, vp.height));
    const m = Number(max) || 0;
    const step = dtMs == null
      ? Math.max(1, Math.round(m * k))
      : m * k * Math.min(50, Math.max(0, Number(dtMs) || 0)) / 1000;
    return { dx: d.dx, dy: d.dy, step };
  },
  // (was _startMarquee)  additive=true 表示 Shift 追加框选（不清空已有选中）
  startMarquee(ctx, e, additive) {
    const { state, ctrl } = ctx;
    const canvas = ctrl._canvas;
    if (!canvas) return;
    ctrl._marqueeCancelled = false;
    if (ctrl._marquee) ctrl._marquee.remove();
    const m = document.createElement('div');
    m.className = 'tw-marquee';
    const badge = document.createElement('span');
    badge.className = 'tw-marquee-count';
    m.appendChild(badge);
    canvas.appendChild(m);
    ctrl._marquee = m;
    ctrl._marqueeRect = null;
    if (typeof ctrl._updateSelBox === 'function') ctrl._updateSelBox();   // 框选期间收起四角缩放手柄

    // 框选起点（画布内容坐标，恒定）：走统一换算，自动扣除缩放比
    const p0 = CanvasViewport.screenToCanvas(ctx, e.clientX, e.clientY);
    const sx0 = p0.x;
    const sy0 = p0.y;
    // 视口（固定、不随画布平移）：边缘判定必须基于它，不能用被 transform 的画布 rect
    const vpRect = (canvas.parentElement || canvas).getBoundingClientRect();
    let lastX = e.clientX, lastY = e.clientY;
    let rafId = 0;         // 自动平移动画
    let refreshRaf = 0;    // 框选矩形刷新（rAF 合帧，与拖拽/缩放/选区条一致）

    const EDGE = 48;   // 距视口边缘多近开始自动平移
    const MAX = 900;   // 最大平移速度 px/s（贴到边缘时；60fps 下约 15px/帧，与旧 14px/帧手感一致，
                       // 但按时间积分，低帧率下速度不掉档 —— 旧「每帧固定像素」会越卡越慢）

    // 用当前屏幕坐标刷新框选矩形：画布随平移移动后，内容坐标会自然外扩 → 框得够画布外
    const refresh = () => {
      const p1 = CanvasViewport.screenToCanvas(ctx, lastX, lastY);
      const sx1 = p1.x, sy1 = p1.y;   // 终点内容坐标（已按缩放比换算）
      const x = Math.min(sx0, sx1), y = Math.min(sy0, sy1);
      const w = Math.abs(sx1 - sx0), h = Math.abs(sy1 - sy0);
      m.style.left = x + 'px'; m.style.top = y + 'px';
      m.style.width = w + 'px'; m.style.height = h + 'px';
      const r = { x, y, w, h };
      ctrl._marqueeRect = r;
      badge.textContent = (ctrl._countInRect ? ctrl._countInRect(r) : 0) + '';
    };

    // rAF 合帧刷新：把一帧内多次 pointermove 收敛为一次 refresh（读 canvas rect + 写 4 样式 + 计数查询），
    // 与 group-drag/resize/选区条同模式，消除框选逐事件的 read-after-write 强制回流。
    const scheduleRefresh = () => { if (refreshRaf) return; refreshRaf = requestAnimationFrame(() => { refreshRaf = 0; refresh(); }); };

    // 指针是否贴「视口」边缘 → 自动平移方向 + 随深度渐变的速度（dtMs 缺省按旧每帧口径，兼容既有断言）
    const edgeStep = (dtMs) => CardInteractions.marqueeEdgeStep(lastX, lastY, vpRect, EDGE, MAX, dtMs);

    // 贴边时持续平移（Figma 式）：画布滚动、矩形内容坐标外扩，松手即选中画布外那片。
    // 按 rAF 时间戳积分位移，平移期间静默缩放条同步与防抖保存（两者对纯平移无意义，
    // 却每帧触碰 10+ 按钮/定时器），松手补一次即可。
    let lastTickTs = 0;
    let panned = false;
    const tick = (ts) => {
      rafId = 0;
      const now = ts || performance.now();
      const dt = lastTickTs ? now - lastTickTs : 16.67;
      lastTickTs = now;
      const s = edgeStep(dt);
      if (s && s.step > 0) {
        // 用「实际生效的偏移」getOffset（与 apply 写 transform 同源）：canvasOffset 初值为 null，
        // 若用 state.canvasOffset || {0,0} 兜底，第一帧会把画布直接搬到 (step,step) 附近 → 跳变。
        const off = CanvasViewport.getOffset(ctrl);
        ctrl._setCanvasOffset(off.x + s.dx * s.step, off.y + s.dy * s.step, { silent: true });
        panned = true;
        if (refreshRaf) { cancelAnimationFrame(refreshRaf); refreshRaf = 0; }
        refresh();
      }
      if (s) rafId = requestAnimationFrame(tick);
      else lastTickTs = 0;
    };

    const move = (ev) => {
      lastX = ev.clientX; lastY = ev.clientY;
      scheduleRefresh();
      if (edgeStep() && !rafId) rafId = requestAnimationFrame(tick);
    };
    // 指针被系统取消 → 中止本次框选（不把半途矩形当成选中结果），并走统一收尾
    const onCancel = () => { ctrl._marqueeCancelled = true; up(); };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('pointercancel', onCancel);
      if (rafId) cancelAnimationFrame(rafId);
      if (refreshRaf) { cancelAnimationFrame(refreshRaf); refreshRaf = 0; }
      refresh();   // 松手前同步刷一次，保证 _marqueeRect 反映最新指针位置（_selectInRect 依赖它）
      if (ctrl._marquee) { ctrl._marquee.remove(); ctrl._marquee = null; }
      if (panned) {   // 把平移期静默的 UI 同步与保存补回一次
        if (typeof ctrl._syncZoomUI === 'function') ctrl._syncZoomUI();
        if (ctrl._scheduleSave) ctrl._scheduleSave();
        panned = false;
      }
      // 被双指捏合接管（_cancelMarquee）：不做任何选中变更，避免捏合时把已选清空
      if (ctrl._marqueeCancelled) { ctrl._marqueeCancelled = false; ctrl._marqueeRect = null; return; }
      ctrl._selectInRect(ctrl._marqueeRect || { x: sx0, y: sy0, w: 0, h: 0 }, additive);
      ctrl._marqueeRect = null;
      if (ctrl._revealSelection) ctrl._revealSelection();   // 兜底：选区超视口则平移露出
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', onCancel);
    refresh();
  },
  // (was _countInRect) 统计落在矩形内（含画布外）的卡片数，供框选实时数量提示（不挂载、不选中）
  countInRect(ctx, r) {
    const { state, ctrl } = ctx;
    const sp = ctrl._spatial;
    const hits = sp ? sp.queryRect(r.x, r.y, r.x + r.w, r.y + r.h) : [];
    const noteIdx = ctrl._noteIndex ? ctrl._noteIndex() : null;
    let n = 0;
    hits.forEach((id) => {
      const g = ctrl._geo ? ctrl._geo.get(id) : null;
      const note = noteIdx ? noteIdx.get(id) : null;
      const lx = g ? g.x : (note ? note.x : 0);
      const ly = g ? g.y : (note ? note.y : 0);
      const w = g ? g.w : (note && note.w ? note.w : 340);
      const h = g ? g.h : (note && note.h ? note.h : 120);
      if (lx + w >= r.x && lx <= r.x + r.w && ly + h >= r.y && ly <= r.y + r.h) n++;
    });
    return n;
  },
  // (was _selectInRect)
  selectInRect(ctx, r, additive) {
    const { state, ctrl } = ctx;
    if (!ctrl._spatial) ctrl._spatial = new SpatialIndex(512);
    // 候选由空间索引 queryRect 给出（O(命中)），不再全量读 DOM。关键点：空间索引在剔除卸载时
    // 不清空，故**候选含离屏卡**。离屏卡无 DOM，无法被选中 —— 先按需挂载（进入 _selected 后即被
    // pinnedIds 钉住，后续剔除不会再卸载它），再判相交选中。这样 Shift 框选就能覆盖视口之外的内容。
    const hits = ctrl._spatial.queryRect(r.x, r.y, r.x + r.w, r.y + r.h);
    if (!additive) ctrl._clearSelection();   // Shift 追加框选：保留已有选中
    if (!ctrl._mountedCards) return;
    const noteIdx = ctrl._noteIndex ? ctrl._noteIndex() : null;
    // 【性能·两趟】第一趟：把离屏候选批量挂载（defer 测量）。
    // 旧实现是「挂一张 → 立刻读 offsetWidth 判相交」→ 每张离屏卡一次同步重排（N 次）。
    let deferredAny = false;
    if (noteIdx) {
      hits.forEach((id) => {
        if (ctrl._mountedCards.get(id)) return;
        const note = noteIdx.get(id);
        if (!note) return;
        const mounted = ctrl._mountCard ? ctrl._mountCard(note, { defer: true }) : null;
        if (mounted) deferredAny = true;
      });
    }
    // 集中量一次：所有新挂载卡在同一批里写入 _geo（只付一次 reflow）
    if (deferredAny && typeof ctrl._flushMountMeasure === 'function') ctrl._flushMountMeasure();

    // 第二趟：只用 _geo 判相交（零 DOM 读取）；仅当缓存缺失时才回退读 style/offset
    hits.forEach((id) => {
      const card = ctrl._mountedCards.get(id);
      if (!card) return;
      const g = ctrl._geo ? ctrl._geo.get(id) : null;
      const lx = g ? g.x : (parseFloat(card.style.left) || 0);
      const ly = g ? g.y : (parseFloat(card.style.top) || 0);
      const w = g ? g.w : (card.offsetWidth || 0);
      const h = g ? g.h : (card.offsetHeight || 0);
      if (lx + w >= r.x && lx <= r.x + r.w && ly + h >= r.y && ly <= r.y + r.h) {
        if (!ctrl._selected) ctrl._selected = new Set();
        ctrl._selected.add(card);
        card.classList.add('selected');
      }
    });
    // 贴纸：与卡片同一内容坐标系，矩形相交即纳入统一选区（便签档专属装饰，非便签档不挂载故无需判定档位）。
    // 依附贴纸随父卡移动、坐标是相对卡片的 % / em（rec.x/rec.y 是挂载前的旧画布坐标，不能参与框选），
    // 必须排除；否则框选卡片时顺带选中它，随后整体拖动松手会按 px 覆写它的 left/top 而弹飞。
    const mm = ctrl._materialMarket;
    if (mm && mm._canvasStickers) {
      for (const rec of mm._canvasStickers) {
        if (!rec.el || rec.parentId) continue;
        const ix = rec.x + rec.w >= r.x && rec.x <= r.x + r.w && rec.y + rec.h >= r.y && rec.y <= r.y + r.h;
        if (ix) {
          if (!ctrl._selected) ctrl._selected = new Set();
          ctrl._selected.add(rec.el);
          rec.el.classList.add('selected');
        }
      }
    }
    if (ctrl._syncPaperGlowSelection) {
      const selected = Array.from(ctrl._selected || []);
      ctrl._syncPaperGlowSelection(selected, selected.length > 1);
    }
    if (ctrl._updateSelBar) ctrl._updateSelBar();

  },
  // (was _revealSelection)
  // 框选松手后「不」自动平移画布：选择期间画布保持原位，视野外被选中的内容由用户手动平移查看 ——
  // 彻底消除「松手瞬间整块移动」（此前的居中 / 最小平移都会让画面跳）。仅刷新选区工具条
  // （计数 / 合并入口随选中集变化），不触碰 canvasOffset。
  revealSelection(ctx) {
    const { ctrl } = ctx;
    if (ctrl._updateSelBar) ctrl._updateSelBar();
  },
  // (was _bindSelectionKeys)
  bindSelectionKeys(ctx) {
    const { state, ctrl } = ctx;
    const root = ctrl._el;
    if (!root) return;
    // 幂等：重复绑定时先摘掉旧监听，避免 document 级 keydown 叠加。
    if (ctrl._selKeyHandler) { document.removeEventListener('keydown', ctrl._selKeyHandler); ctrl._selKeyHandler = null; }
    ctrl._selKeyHandler = (e) => {
      // 不能直接判 e.target.tagName：机身输入框在 shadow 树内，事件穿出 shadow 边界后
      // target 会被重定向成 host(div)，该守卫会失效 → 在输入框里按退格会误删选中的便签、
      // 按 F 会触发归位。改用 composedPath() 取真实路径判定。
      if (isFromTextEntry(e)) {
        // 例外：焦点在全局打印框（twInput）且已选中卡片、且打印框为空时，
        // Delete/Backspace 视作「删卡」指令（空打印框退格本无意义）。
        // 打印框非空（正在打字）则保留原意：拦掉、让浏览器删字，避免误删选中的卡。
        // 主路径由「选中卡片时 _blurInput 让打印框失焦」保证，这里只是兜底。
        if ((e.key === 'Delete' || e.key === 'Backspace') && ctrl._selected && ctrl._selected.size) {
          const inp = ctrl._input;
          const inPrint = inp && e.composedPath && e.composedPath().some((n) => n === inp);
          if (inPrint && !inp.value) { e.preventDefault(); ctrl._deleteSelected(); }
        }
        return;
      }
      // 撤销 / 重做：Cmd/Ctrl+Z、Cmd/Ctrl+Shift+Z。
      // 导图模式下让位给 MindmapFeature（它有自己的文档与历史），否则一次按键会被两边各撤一次。
      if ((e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'Z')) {
        if (!ModePolicy.usesCardInteractions(ctrl._mode)) return;
        e.preventDefault();
        ctrl._undoRedo(e.shiftKey ? 'redo' : 'undo');
        return;
      }
      // ⌘±/0、Shift+1/2、H 等「画布缩放/适应/抓手」键已统一收口到 CanvasKeys（C2）：
      // 便签与导图各注册一份、命中且本模式激活时 stopImmediatePropagation，杜绝双响。
      // 以下仅处理便签模式专属键（撤销/重做、删除、F 归位）。

      const cv = ctrl._canvas;
      if (!cv || !cv.isConnected || cv.getBoundingClientRect().width < 2) return;
      // 只让「当前选中卡」的编辑态让位给文本输入；别的卡在编辑不该全局禁用删卡快捷键。
      // 旧写法 cv.querySelector('.tw-card.editing') 会在 A 编辑中选中 B 后把 Delete 也吞掉。
      const editingSelected = Array.from(ctrl._selected || [])
        .some((c) => c && c.classList && c.classList.contains('editing'));
      if (editingSelected) return;
      // Cmd/Ctrl+A：全选当前卡片档已挂载的卡；输入框/编辑态已在上面让位给文本全选。
      if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
        if (!ModePolicy.usesCardInteractions || !ModePolicy.usesCardInteractions(ctrl._mode)) return;
        e.preventDefault();
        if (typeof ctrl._selectAll === 'function') ctrl._selectAll();
        return;
      }
      // Esc：清掉选区。光效面板/搜索等浮层有自己的 Esc 处理，**打开中**时不抢。
      // 【P2】此前判 `_cardSearchEl` 存在即让位 —— 搜索浮层只隐藏不销毁，元素一旦创建
      // 就永真，导致用过一次搜索后 Esc 清选区快捷键永久失效（静默直到整页重载）。
      if (e.key === 'Escape') {
        if (ctrl._lightPanel) return;
        if (ctrl._cardSearchEl && !ctrl._cardSearchEl.hidden) return;
        if (ctrl._selected && ctrl._selected.size) { e.preventDefault(); ctrl._clearSelection(); }
        return;
      }
      // 删除选中（仅当选中非空）
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (ctrl._selected && ctrl._selected.size) { e.preventDefault(); ctrl._deleteSelected(); }
        return;
      }
      // 方向键微调选中集（行业标配：tldraw / Excalidraw / Figma 同款）：1 世界 px，Shift=10px。
      // 带 ⌘/Ctrl/Alt 的组合键不放行给系统/宿主；拖拽中、抓手平移中不劫持。
      if (e.key.length > 5 && e.key.lastIndexOf('Arrow', 0) === 0 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (!ModePolicy.usesCardInteractions(ctrl._mode)) return;
        if (ctrl._draggingSet || ctrl._cardGestureCancel) return;
        const sel = ctrl._selected;
        if (!sel || !sel.size) return;
        const step = e.shiftKey ? 10 : 1;
        const dx = (e.key === 'ArrowLeft') ? -step : (e.key === 'ArrowRight') ? step : 0;
        const dy = (e.key === 'ArrowUp') ? -step : (e.key === 'ArrowDown') ? step : 0;
        if (!dx && !dy) return;
        e.preventDefault();
        CardInteractions.nudgeSelection(ctx, dx, dy);
        return;
      }
      // F：便签被拖出视野后，重新归位到视野中心（Cmd/Ctrl+F 是宿主查找快捷键，必须放行，不在此拦截）
      if ((e.key === 'f' || e.key === 'F') && !e.metaKey && !e.ctrlKey) { e.preventDefault(); ctrl._recenterNotes(); }
    };
    document.addEventListener('keydown', ctrl._selKeyHandler);

    // 通用画布键位（⌘±/0、Shift+1/2、H）统一收口到 CanvasKeys（C2）：与导图共用同一份逻辑，
    // 命中且便签激活时 stopImmediatePropagation，避免事件继续到导图处理器造成双响。
    // 幂等：CanvasKeys 挂 document 级捕获监听，重复绑定会叠加（且旧 handler 先执行并
    // stopImmediatePropagation，会把新 handler 挡掉），故先销毁旧的。
    if (ctrl._canvasKeysDetach) { ctrl._canvasKeysDetach(); ctrl._canvasKeysDetach = null; }
    ctrl._canvasKeysDetach = CanvasKeys.bind({
      isActive: () => ModePolicy.usesCardInteractions(ctrl._mode),
      zoomByCenter: (f) => ctrl._zoomByCenter(f),
      zoomReset: () => ctrl._zoomReset(),
      fitView: () => ctrl._fitNotesToView(),
      fitSelection: () => ctrl._fitSelectionToView(),
      toggleHand: () => ctrl._hand.toggleHand(),
      zoomStep: 1.25,
    });
  },
  // (was _makeResizable)
  makeResizable(ctx, card) {
    const { state, ctrl } = ctx;
    // 写作档（MD可视化写作）：卡片尺寸由内容决定，不提供拖角缩放手柄——
    // 单卡缩放是便签维度，文章里没有这语义（与纸样 / 旋转在写作档被隐藏 / 归零同理）。
    if (!ModePolicy.manualCardSize(ctrl._mode)) return;
    const handle = document.createElement('div');
    handle.className = 'tw-card-resize';
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-label', '调整便签大小');
    handle.setAttribute('aria-valuemin', String(Math.round(ZOOM_MIN * 100)));
    handle.setAttribute('aria-valuemax', String(Math.round(ZOOM_MAX * 100)));
    handle.title = '拖动调整大小 · 双击复位 100%';

    // 非 100% 时常驻、拖动中恒显；胶囊本体跟卡片旋转，读数用内层 span 反向旋转保持水平。
    const pct = document.createElement('span');
    pct.className = 'tw-card-resize-pct';
    pct.setAttribute('role', 'button');
    pct.setAttribute('aria-label', '点击复位到 100%');
    pct.title = '点击复位到 100%';
    pct.tabIndex = 0;
    const pctText = document.createElement('span');
    pctText.className = 'tw-card-resize-pct-text';
    pctText.textContent = '100%';
    pct.appendChild(pctText);
    handle.appendChild(pct);
    card.appendChild(handle);

    // aria/tabindex 跟随「缩放非 100% 或正在拖动」；真正的可见性还受
    // 选中 / 编辑 / 多选约束，由 CSS 选择器把关（见 .tw-card-resize-pct）。
    const syncPctA11y = (z) => {
      const shown = Math.abs(z - 1) > 0.005 || card.classList.contains('is-resizing');
      pct.setAttribute('aria-hidden', String(!shown));
      pct.tabIndex = shown ? 0 : -1;
    };
    const setPct = (value) => {
      const raw = Number(value);
      const z = typeof ctrl._clampZoom === 'function'
        ? ctrl._clampZoom(raw)
        : (Number.isFinite(raw) && raw > 0 ? raw : 1);
      const label = `${Math.round(z * 100)}%`;
      if (pctText.textContent !== label) pctText.textContent = label;
      pct.dataset.zoom = String(z);
      // 非 100% 时给卡片打标：CSS 据此让胶囊在选中状态下常驻。
      card.classList.toggle('tw-card-resized', Math.abs(z - 1) > 0.005);
      handle.setAttribute('aria-valuenow', String(Math.round(z * 100)));
      handle.setAttribute('aria-valuetext', label);
      syncPctA11y(z);
    };
    setPct(Number(card.dataset.zoom) || 1);
    // 供外部缩放入口（工具条档位按钮 / 撤销 / 读档）同步胶囊：
    // 这些路径也走 _applyZoom，但不会经过本文件的拖拽/双击收尾。
    card._twSyncResizePct = setPct;

    let resizing = false;
    let resizePointerId = null;
    let startX = 0;
    let startY = 0;
    let baseW = 1;      // zoom=1 时的卡片宽度：拖拽位移统一折算到这个基准上
    let cosRot = 1;     // 起手时的卡片旋转，用于把屏幕位移投影回卡片局部坐标
    let sinRot = 0;
    let startZoom = 1;
    // 【帧预算】缩放是重活：_applyZoom 会写 style + WritingDoc.setZoom（全量模型重写）
    // + 百分比胶囊同步（DOM 查询）。pointermove 可达 120Hz，照原样每个事件同步跑一次
    // 会远超帧预算。故与旋转手势同一策略：目标值在本次手势内本地累计，rAF 合帧后每帧只落一次
    // （对标 tldraw 的 batched store updates）。
    let pendingZoom = 1;
    let raf = 0;
    let startGeo = null;       // 起手几何（用于缩放吸附预览）
    let resizeTargets = [];    // 起手快照：其它卡片 + 自由贴纸
    // 双击复位：**不能用原生 dblclick**。
    // 下面 pointerdown 里的 setPointerCapture 会把后续 pointer 事件的 target 定向到 canvas，
    // 而 dblclick 由 pointer 事件序列合成 —— handle 上的原生 dblclick 永远收不到。
    // 这与旋转手柄是同一坑，故同样在 pointerdown 里手动判定双击。
    const RESET_TAP_MS = 320;
    const TAP_MOVE_PX = 4;
    let lastTapAt = 0;
    let lastTapMoved = false;
    let tapStartX = 0;
    let tapStartY = 0;
    // 该次双击已被缩放手柄消费的时刻：阻止 setPointerCapture 把 dblclick 的 target
    // 改成 canvas 后，泄漏到 makeCanvasDraggable 触发「双击空白 → 全卡归位」。
    let lastResetAt = 0;
    // 【P2】同款时间戳同步到 ctrl 级：层根的吞双击监听已单例化（每卡不再各挂一份），
    // 它读的是 ctrl._rotResetAt（rotate 与 resize 两手柄都可能触发复位）。
    const syncResetAt = () => { ctrl._rotResetAt = lastResetAt; };
    // ⌘/Ctrl+滚轮缩放同理：触控板可在一帧内连发多次，需合帧
    const apply = () => {
      raf = 0;
      const applied = ctrl._applyZoom(card, pendingZoom);
      setPct(typeof applied === 'number' ? applied : pendingZoom);
      ctrl._scheduleRenderLinks();   // 尺寸变化会移动端点
    };
    const onMove = (e) => {
      if (!resizing) return;
      if (resizePointerId != null && e.pointerId !== resizePointerId) return;   // 第二指不驱动本次缩放
      // 只有「没拖动」的两次按下才算双击；否则快速连续拖两次会被误判成复位。
      if (!lastTapMoved && Math.abs(e.clientX - tapStartX) + Math.abs(e.clientY - tapStartY) > TAP_MOVE_PX) {
        lastTapMoved = true;
      }
      // 对角手势：沿卡片自身的右下方向拖 = 放大。
      // 必须先绕 -rot 把屏幕位移转回卡片局部坐标；否则旋转卡片上拖右下，
      // 屏幕 x/y 与纸面 x/y 不一致，灵敏度会随角度漂移。
      const sdx = e.clientX - startX;
      const sdy = e.clientY - startY;
      const delta = (sdx * cosRot + sdy * sinRot) + (-sdx * sinRot + sdy * cosRot);
      pendingZoom = ((baseW + delta) / baseW) * startZoom;
      // 网格 + 对齐物体按轴互补（OB 同款：调整大小时也吸附并画参考线）；等比缩放只取一个轴
      if (startGeo && (SnapResolver.gridOn(ctrl) || SnapResolver.objectOn(ctrl))) {
        const ratio = pendingZoom / startZoom;
        const preview = { x: startGeo.x, y: startGeo.y, w: startGeo.w * ratio, h: startGeo.h * ratio };
        const s = SnapResolver.resolveResize({
          ctrl, box: preview, targetBounds: resizeTargets,
          scale: CanvasViewport.getScale(ctrl),
          anchorX: 'left', anchorY: 'top', ratioLocked: true,
        });
        SnapResolver.showGuides(ctrl, s.guides);
        if (s.snappedX || s.snappedY) {
          const snappedRatio = s.snappedX ? (s.w / (startGeo.w || 1)) : (s.h / (startGeo.h || 1));
          pendingZoom = startZoom * snappedRatio;
        }
      } else {
        SnapResolver.clearGuides(ctrl);
      }
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const onUp = (e) => {
      if (!resizing) return;
      if (e && resizePointerId != null && e.pointerId !== resizePointerId) return;   // 只认起始指抬起
      resizing = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (typeof ctrl._hideSnapGuides === 'function') ctrl._hideSnapGuides();
      const applied = ctrl._applyZoom(card, pendingZoom);   // 补写最后一帧，避免丢掉末尾增量
      setPct(typeof applied === 'number' ? applied : pendingZoom);
      card.classList.remove('is-resizing');
      syncPctA11y(Number(pct.dataset.zoom) || 1);
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      const capEl = ctrl._canvas || card;
      if (capEl && capEl.releasePointerCapture && resizePointerId != null && capEl.hasPointerCapture && capEl.hasPointerCapture(resizePointerId)) {
        try { capEl.releasePointerCapture(resizePointerId); } catch (_) {}
      }
      if (ctrl._cardGestureCancel === cancel) ctrl._cardGestureCancel = null;
      ctrl._measureCard(card); // 缩放手势结束重测几何→刷新 geo+空间索引
      ctrl._scheduleSave(); // 落盘新尺寸
    };
    // 供「第二指落下 / 捏合开始」取消：复用收尾路径（在当前位置定住），让位给捏合
    const cancel = () => { if (resizing) onUp({ type: 'pointercancel', pointerId: resizePointerId }); };

    // 双击圆点与点击/敲胶囊共用同一条复位收尾：模型 → 读数 → 几何 → 连线 → 落盘。
    // 单独抽出来是为了避免两个入口各写一份、将来只改其中一个。
    const resetZoom = () => {
      lastTapAt = 0;
      lastTapMoved = false;
      lastResetAt = Date.now();
      syncResetAt();   // 【P2】同步给层根单例吞双击监听（它读 ctrl._rotResetAt）
      if (resizing) onUp({ type: 'pointerup', pointerId: resizePointerId });
      ctrl._applyZoom(card, 1);
      setPct(1);
      ctrl._measureCard(card);
      ctrl._scheduleRenderLinks();
      ctrl._scheduleSave();
    };

    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();

      // 胶囊是显式的「复位到 100%」按钮，单击即复位；不要顺带启动缩放拖拽。
      if (pct.contains(e.target)) {
        resetZoom();
        return;
      }

      const nowTap = Date.now();
      if (nowTap - lastTapAt < RESET_TAP_MS && !lastTapMoved) {
        resetZoom();
        return;
      }
      lastTapAt = nowTap;
      lastTapMoved = false;
      tapStartX = e.clientX;
      tapStartY = e.clientY;

      if (typeof ctrl._cardGestureCancel === 'function') ctrl._cardGestureCancel();   // 取消其他进行中的手势
      const captureEl = ctrl._canvas || card;
      resizePointerId = e.pointerId;
      if (captureEl && captureEl.setPointerCapture && resizePointerId != null) {
        try { captureEl.setPointerCapture(resizePointerId); } catch (_) {}
      }
      resizing = true;
      startX = e.clientX;
      startY = e.clientY;
      startZoom = ctrl._clampZoom(card.dataset.zoom);
      pendingZoom = startZoom;
      setPct(startZoom);
      // 基准 = 卡片自身的布局宽度 × 画布缩放。
      // 不能用 getBoundingClientRect().width：旋转后那是 AABB，会把卡片的视觉宽度算大，
      // 导致旋转卡片缩放灵敏度偏低。offsetWidth 不受旋转影响，再乘画布 scale 得到屏幕宽度。
      const rotRad = (Number(card.dataset.rot) || 0) * Math.PI / 180;
      cosRot = Math.cos(rotRad);
      sinRot = Math.sin(rotRad);
      baseW = (card.offsetWidth || 340) * CanvasViewport.getScale(ctrl);
      const noteId = card.dataset.id;
      startGeo = (ctrl._geo && typeof ctrl._geo.get === 'function' && noteId) ? ctrl._geo.get(noteId) : null;
      resizeTargets = (typeof ObjectSnap !== 'undefined' && ObjectSnap.targetsOf)
        ? ObjectSnap.targetsOf(ctrl, new Set(noteId ? [noteId] : []), null,
          ObjectSnap.regionOf(startGeo || { x: 0, y: 0, w: 340, h: 200 })) : [];
      card.classList.add('is-resizing');
      syncPctA11y(startZoom);   // 拖动中即使正好 100%，胶囊也要可读可敲
      card.style.zIndex = String(++ctrl._zTop);
      ctrl._cardGestureCancel = cancel;   // 供第二指/捏合取消
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onUp);   // 系统取消指针时同样收尾，避免监听残留
    });

    // 胶囊也支持键盘：Enter / Space 与单击同义（tabindex 由缩放状态管理）。
    pct.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();
      resetZoom();
    });

    // 原生 dblclick 不能再绑定：setPointerCapture 会让它永远到不了 handle。
    // 复位已由「胶囊点击/键盘」+ pointerdown 手动双击两路承担。
    // 但那次 dblclick 不会消失，只是 target 变成 canvas 后继续冒泡；
    // 在捕获阶段吞掉它，避免双击手柄又触发画布的「双击空白归位」。
    // 【P2·泄漏修复】此监听此前每卡挂一份（makeRotatable 每卡执行）且永不移除——
    // 大文档 cull churn 下层根累积数百个捕获监听 + 对已卸载卡的闭包强引用。
    // 改为 ctrl 级单例：监听只挂一次，双击时间戳提到 ctrl 上由所有卡共享，
    // unmount 时经 _rotDblclickOff 对称摘除。
    if (!ctrl._rotDblclickOff) {
      const rootEl = ctrl._el || ctrl._canvas;
      if (rootEl) {
        const swallow = (e) => {
          if (Date.now() - (ctrl._rotResetAt || 0) < 400) { e.stopPropagation(); e.preventDefault(); }
        };
        rootEl.addEventListener('dblclick', swallow, true);
        ctrl._rotDblclickOff = () => { rootEl.removeEventListener('dblclick', swallow, true); ctrl._rotDblclickOff = null; };
      }
    }

    // 卡片滚轮快捷键已全部移除：
    //   · Alt+滚轮（单卡缩放）—— 移除，改由卡片上的 S/M/L/XL 档位按钮操作；
    //   · Shift+滚轮（调字号）—— 移除，改由卡片上的「放大/缩小字号」圆钮或右侧字号面板操作。
    // 所有滚轮事件一律放行给画布层做平移/缩放，卡片不再拦截滚轮。
  
  },

  /** 结构化卡（凭据 / 目标规划）右边缘宽度拖拽（只改外框宽度、字号不变；与右下角等比缩放手柄独立）。
   *  仅便签档 + 凭据卡或规划卡挂手柄，其它卡片直接返回。hover 提示由 CSS .tw-card-width 负责。 */
  makeWidthResizable(ctx, card) {
    const { ctrl } = ctx;
    if (!ModePolicy.manualCardSize(ctrl._mode)) return;
    const isReceipt = card.dataset.paper === 'receipt' || card.getAttribute('data-tw-receipt') === '1';
    const isGoalPlan = card.getAttribute('data-tw-goalplan') === '1';
    if (!isReceipt && !isGoalPlan) return;
    const handle = document.createElement('div');
    handle.className = 'tw-card-width';
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-label', isGoalPlan ? '调整规划卡宽度' : '调整凭据宽度');
    handle.setAttribute('aria-valuemin', '60');
    handle.setAttribute('aria-valuemax', '240');
    handle.title = '左右拖动调整宽度 · 双击复位';
    const syncW = (w) => {
      handle.setAttribute('aria-valuenow', String(Math.round(w * 100)));
      handle.setAttribute('aria-valuetext', Math.round(w * 100) + '%');
    };
    syncW(Number(card.dataset.paperW) || 1);
    card._twSyncWidth = syncW;
    card.appendChild(handle);

    let dragging = false, pid = null, startX = 0, startY = 0, cosRot = 1, sinRot = 0, baseW = 1, startW = 1, pendingW = 1, raf = 0;
    let lastTapAt = 0, lastTapMoved = false, tapX = 0, tapY = 0;
    const apply = () => { raf = 0; ctrl._applyPaperW(card, pendingW); };
    const onMove = (e) => {
      if (!dragging || (pid != null && e.pointerId !== pid)) return;
      if (!lastTapMoved && Math.abs(e.clientX - tapX) + Math.abs(e.clientY - tapY) > 4) lastTapMoved = true;
      // 只取卡片局部 X 方向位移（忽略 Y）→ 只改宽度，字号/高度不变
      const sdx = e.clientX - startX, sdy = e.clientY - startY;
      const lx = sdx * cosRot + sdy * sinRot;
      pendingW = ((baseW + lx) / baseW) * startW;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const onUp = (e) => {
      if (!dragging || (e && pid != null && e.pointerId !== pid)) return;
      dragging = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      ctrl._applyPaperW(card, pendingW);
      card.classList.remove('is-width-resizing');
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      const capEl = ctrl._canvas || card;
      if (capEl && capEl.releasePointerCapture && pid != null && capEl.hasPointerCapture && capEl.hasPointerCapture(pid)) {
        try { capEl.releasePointerCapture(pid); } catch (_) {}
      }
      if (ctrl._cardGestureCancel === cancel) ctrl._cardGestureCancel = null;
      ctrl._measureCard(card);
      ctrl._scheduleSave();
    };
    const cancel = () => { if (dragging) onUp({ type: 'pointercancel', pointerId: pid }); };
    const reset = () => { ctrl._applyPaperW(card, 1); ctrl._measureCard(card); ctrl._scheduleSave(); };

    handle.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const now = Date.now();
      if (now - lastTapAt < 320 && !lastTapMoved) { reset(); return; }
      lastTapAt = now; lastTapMoved = false; tapX = e.clientX; tapY = e.clientY;
      if (typeof ctrl._cardGestureCancel === 'function') ctrl._cardGestureCancel();
      const capEl = ctrl._canvas || card;
      pid = e.pointerId;
      if (capEl && capEl.setPointerCapture && pid != null) { try { capEl.setPointerCapture(pid); } catch (_) {} }
      dragging = true;
      startX = e.clientX; startY = e.clientY;
      startW = ctrl._clampPaperW(card.dataset.paperW);
      pendingW = startW;
      const rotRad = (Number(card.dataset.rot) || 0) * Math.PI / 180;
      cosRot = Math.cos(rotRad); sinRot = Math.sin(rotRad);
      // offsetWidth = 基数(凭据300/规划340) × zoom × paperW（布局 px）；除以 paperW 再乘画布 scale
      // = paperW=1 时的屏幕宽度 = paperW 每 +1 对应的屏幕位移基准（基数与 zoom 已含在 offsetWidth 里）
      baseW = (card.offsetWidth || 300) / (Number(card.dataset.paperW) || 1) * CanvasViewport.getScale(ctrl);
      syncW(startW);
      card.classList.add('is-width-resizing');
      card.style.zIndex = String(++ctrl._zTop);
      ctrl._cardGestureCancel = cancel;
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onUp);
    });
  },
  // (was _makeRotatable)
  makeRotatable(ctx, card) {
    const { state, ctrl } = ctx;
    const handle = document.createElement('div');
    handle.className = 'tw-card-rotate';
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-label', '旋转便签');
    handle.title = '拖动旋转 · Shift 吸附 15° · 双击归零';
    handle.innerHTML = ICON_ROTATE;
    ctrl._applyKnobSize(handle);   // 内联像素：与右侧连线锚点严格等大
    card.appendChild(handle);

    let rotating = false;
    let rotatePointerId = null;
    let lastAngle = 0;
    // 【性能】旋转是绕卡片中心的，中心在旋转下不变 → pointerdown 时取一次即可复用。
    // 原先每次 move 都 getBoundingClientRect()，且与 _applyRot 的写入交替 → 强制同步重排。
    let cx0 = 0;
    let cy0 = 0;
    // 目标角度在本次手势内本地累计：合帧后 _applyRot 每帧才写一次 dataset，
    // 若仍像原先那样「读 dataset.rot + 增量」，一帧内的第二个事件会读到未更新的旧值 → 丢增量。
    let pendingDeg = 0;
    let raf = 0;
    const angleOf = (ax, ay, px, py) => Math.atan2(py - ay, px - ax) * 180 / Math.PI;
    const apply = () => {
      raf = 0;
      ctrl._applyRot(card, pendingDeg);
      ctrl._scheduleRenderLinks();   // 旋转后端点沿旋转矩形重算
    };
    const onMove = (e) => {
      if (!rotating) return;
      if (rotatePointerId != null && e.pointerId !== rotatePointerId) return;   // 第二指不驱动本次旋转
      const a = angleOf(cx0, cy0, e.clientX, e.clientY);
      let delta = a - lastAngle;
      // 跨越 ±180° 时 atan2 会跳变，归一化增量避免「猛地多转一圈」
      if (delta > 180) delta -= 360;
      else if (delta < -180) delta += 360;
      lastAngle = a;
      pendingDeg += delta;
      // Shift 吸附到 15° 网格；吸附值写回累计量，保证松手后不回弹
      if (e.shiftKey) pendingDeg = Math.round(pendingDeg / 15) * 15;
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const onUp = (e) => {
      if (!rotating) return;
      if (e && rotatePointerId != null && e.pointerId !== rotatePointerId) return;   // 只认起始指抬起
      rotating = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      ctrl._applyRot(card, pendingDeg);   // 补写最后一帧，避免丢掉末尾增量
      ctrl._measureCard(card);            // 旋转手势结束重测几何→刷新 geo+空间索引
      ctrl._scheduleRenderLinks();
      card.classList.remove('is-rotating');
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      const capEl = ctrl._canvas || card;
      if (capEl && capEl.releasePointerCapture && rotatePointerId != null && capEl.hasPointerCapture && capEl.hasPointerCapture(rotatePointerId)) {
        try { capEl.releasePointerCapture(rotatePointerId); } catch (_) {}
      }
      if (ctrl._cardGestureCancel === cancel) ctrl._cardGestureCancel = null;
      ctrl._scheduleSave();   // 落盘新角度
    };
    // 供「第二指落下 / 捏合开始」取消：复用收尾路径（在当前位置定住），让位给捏合
    const cancel = () => { if (rotating) onUp({ type: 'pointercancel', pointerId: rotatePointerId }); };
    // 双击归零：**不能用原生 dblclick**。
    // 下面 pointerdown 里的 setPointerCapture 会把后续 pointer 事件的 target 定向到 canvas，
    // 而 dblclick 是由 pointer 事件序列合成的 —— 于是 handle 上的原生 dblclick 永远收不到。
    // 实测（Chromium）：仅 preventDefault 时 dblclick=1；再加上 setPointerCapture 后 dblclick=0。
    // 故在 pointerdown 里手动判定双击，与 mindmapFeature._handleDoubleTap 同一范式。
    const ZERO_TAP_MS = 320;
    let lastTapAt = 0;
    // 本次双击「已被旋转手柄消费」的时刻。用于阻止该次原生 dblclick 泄漏到画布：
    // setPointerCapture 会把 dblclick 的 target 定向到 canvas，从而绕过
    // makeCanvasDraggable 里的守卫（e.target.closest('.tw-card, ...') 判定不到手柄），
    // 于是每次双击手柄都会连带触发 _recenterNotes —— 把全部便签归位到视野中心。
    let lastZeroAt = 0;
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();

      const nowTap = Date.now();
      if (nowTap - lastTapAt < ZERO_TAP_MS) {
        lastTapAt = 0;
        lastZeroAt = nowTap;
        // 双击语义：归零并落盘，且不启动这次旋转手势
        if (rotating) onUp({ type: 'pointerup', pointerId: rotatePointerId });
        ctrl._applyRot(card, 0);
        ctrl._measureCard(card);
        ctrl._scheduleRenderLinks();
        ctrl._scheduleSave();
        return;
      }
      lastTapAt = nowTap;

      if (typeof ctrl._cardGestureCancel === 'function') ctrl._cardGestureCancel();   // 取消其他进行中的手势
      const captureEl = ctrl._canvas || card;
      rotatePointerId = e.pointerId;
      if (captureEl && captureEl.setPointerCapture && rotatePointerId != null) {
        try { captureEl.setPointerCapture(rotatePointerId); } catch (_) {}
      }
      rotating = true;
      const r = card.getBoundingClientRect();
      cx0 = r.left + r.width / 2;
      cy0 = r.top + r.height / 2;
      pendingDeg = Number(card.dataset.rot) || 0;
      lastAngle = angleOf(cx0, cy0, e.clientX, e.clientY);
      card.classList.add('is-rotating');
      card.style.zIndex = String(++ctrl._zTop);
      ctrl._cardGestureCancel = cancel;   // 供第二指/捏合取消
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onUp);   // 系统取消指针时同样收尾，避免监听残留
    });
    // 这里曾监听原生 dblclick 做「双击归零」，但它从未生效（setPointerCapture 吞掉了 dblclick，
    // 见上方 pointerdown 里的说明）。归零逻辑已并入 pointerdown 的手动双击判定，此处不再重复绑定。

    // 但那次 dblclick 并不会消失 —— 它只是换了 target（canvas）继续冒泡，于是绕过画布守卫
    // 触发 _recenterNotes，把全部便签归位。捕获阶段吞掉它：归零已由手动判定完成，
    // 这一次 dblclick 不应再产生任何全局副作用。
    const rootEl = ctrl._el || ctrl._canvas;
    if (rootEl) {
      rootEl.addEventListener('dblclick', (e) => {
        if (Date.now() - lastZeroAt < 400) { e.stopPropagation(); e.preventDefault(); }
      }, true);   // 捕获阶段：赶在画布的 dblclick（冒泡阶段）之前拦截
    }
  
  },
  /**
   * 双击进入编辑的手动判定（绕开被抑制的原生 dblclick）。
   * startGroupDrag 在 pointerdown 上 e.preventDefault() —— 浏览器因此不再派发原生 dblclick，
   * 卡片上的「双击编辑」入口（bindEdit 的 dblclick 监听）在普通模式下永远不触发
   * （表现为「双击进不去编辑」，而开启抓手工具后因早退、没有 preventDefault，原生 dblclick 反而生效）。
   * 这里用「时间点 + 同卡片」手动判定；命中返回 true（调用方进入编辑并跳过拖拽）。
   * 抓手/空格态不走 makeDraggable 的 onDown（早退让位平移），那路没有 preventDefault，
   * 原生 dblclick 仍有效，故该态不依赖本判定。
   */
  cardDoubleTapHit(ctrl, id) {
    const now = Date.now();
    const last = ctrl._lastCardTap;
    if (last && last.id === id && (now - last.t) < 350) {
      ctrl._lastCardTap = null;
      return true;
    }
    ctrl._lastCardTap = { id, t: now };
    return false;
  },
  // (was _pinOnly)
  pinOnly(ctx, card) {
    const { ctrl } = ctx;
    const canvas = ctrl._canvas;
    if (!canvas) return;
    // 取消其它卡片的钉住（不再把任何便签临时置顶；工具条可见性由 CSS `.is-pinned` 驱动）
    Array.from(canvas.querySelectorAll('.tw-card')).forEach((c) => {
      if (c === card) return;
      c.classList.remove('is-pinned');
    });
    if (!card) return;
    // 便签档的工具条由 .selected 驱动，不再需要钉住；
    // 否则每次轻点都会加 is-pinned，触发主题色描边，看起来像选中框。
    if (ctrl._mode === 'notes') {
      card.classList.remove('is-pinned');   // 清掉模式切换/旧版本遗留的钉住态
      return;
    }
    card.classList.add('is-pinned');
  },
  // (was _addLink)
  addLink(ctx, fromId, toId) {
    const { state, ctrl } = ctx;
    if (!fromId || !toId || fromId === toId) return false;
    const dup = ctrl._links.some((l) =>
      (l.from === fromId && l.to === toId) || (l.from === toId && l.to === fromId));
    if (dup) return false;
    // 单条连线新增同样是一步可撤销操作（与导图档 _mutate 对齐）：变更前留档，
    // reseqByLinks 不碰撤销栈，整条 add 只入栈一次。
    if (ctrl._undoStack) ctrl._undoStack.push();
    ctrl._links.push({ from: fromId, to: toId, route: 'bezier', bend: 0, dash: 'solid' });
    reseqByLinks(ctrl);   // 顺序真变了（连线定序）→ 重算 seq 并刷徽标
    return true;
  
  },
  // (was _removeLink)
  removeLink(ctx, fromId, toId) {
    const { state, ctrl } = ctx;
    const exists = ctrl._links.some((l) =>
      (l.from === fromId && l.to === toId) || (l.from === toId && l.to === fromId));
    if (!exists) return;                       // 没有该连线 → 不留空撤销帧
    if (ctrl._undoStack) ctrl._undoStack.push();
    ctrl._links = ctrl._links.filter((l) =>
      !((l.from === fromId && l.to === toId) || (l.from === toId && l.to === fromId)));
    // 【顺序真值冻结】删线不改 seq，只刷徽标 —— 与批量 _commitLinks 同口径；
    // 否则 orderIds 的 (y,x) 兜底会在分幕多列布局下把文章顺序打乱。
    refreshOrderAfterUnlink(ctrl);
  
  },
  // (was _removeLinksOfData)
  removeLinksOfData(ctx, cardId) {
    const { state, ctrl } = ctx;
    if (!cardId) return;
    ctrl._links = ctrl._links.filter((l) => l.from !== cardId && l.to !== cardId);
    // 【顺序真值冻结】级联删线同样不改 seq，只刷徽标（单一实现）
    refreshOrderAfterUnlink(ctrl);
  
  },
  // (was _ensureNotesVisible)
  ensureNotesVisible(ctx) {
    const { state, ctrl } = ctx;
    const canvas = ctrl._canvas;
    if (!canvas || ctrl._fitDone) return;
    const VW = canvas.clientWidth, VH = canvas.clientHeight;
    if (!VW || !VH) {
      if (ctrl._fitRo || typeof ResizeObserver === 'undefined') return;
      ctrl._fitRo = new ResizeObserver(() => {
        const r = canvas.getBoundingClientRect();
        if (!r.width || !r.height) return;
        if (ctrl._fitRo) { ctrl._fitRo.disconnect(); ctrl._fitRo = null; }
        ctrl._ensureNotesVisible();
      });
      ctrl._fitRo.observe(canvas);
      return;
    }
    ctrl._fitDone = true;
    const cards = Array.from(canvas.querySelectorAll('.tw-card'));
    if (!cards.length) return;
    // 始终按当前视野宽高把便签群居中：侧边栏↔中央 重建后宽度变化，旧偏移不再适配，
    // 必须重新居中（否则便签偏在一侧，需手动双击空白才能归位）。
    // 运行中手动平移因 _fitDone 已置真、本函数不再触发，故视角仍被保留。
    ctrl._recenterNotes();
  
  },
  // (was _recenterNotes)
  recenterNotes(ctx) {
    const { state, ctrl } = ctx;
    const canvas = ctrl._canvas;
    if (!canvas) return;
    const VW = canvas.clientWidth, VH = canvas.clientHeight;
    // 【P8 视口剔除】必须按模型真源算包围盒：离屏卡不在 DOM，querySelectorAll 只得到可见卡 → 居中偏掉。
    // 尺寸取几何缓存（已测量），未测量（罕见）回退默认尺寸。
    if (!ctrl._notes || !ctrl._notes.length) { ctrl._setCanvasOffset(0, 0); return; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of ctrl._notes) {
      const x = (typeof n.x === 'number') ? n.x : 0;
      const y = (typeof n.y === 'number') ? n.y : 0;
      const g = ctrl._geo ? ctrl._geo.get(n.id) : null;
      const w = g ? g.w : 340, h = g ? g.h : 200;
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + w); maxY = Math.max(maxY, y + h);
    }
    const bcx = (minX + maxX) / 2, bcy = (minY + maxY) / 2;
    // 缩放后：可见区宽（画布坐标）= 布局宽 / s。平移量 tx 作用在 scale 之前，
    // 基准为窗口几何中心（层根 .scroll-typewriter-feature 布局盒中心），
    // 并扣除 .tw-canvas 在层根内的布局原点 (offsetLeft, offsetTop)：
    // 内容包围盒中心落在窗口绝对中央，而非打字机机身上方的半屏中心。
    const s = CanvasViewport.getScale(ctrl);
    const root = ctrl._el;
    const RW = (root && root.clientWidth) || VW;
    const RH = (root && root.clientHeight) || VH;
    const ox = canvas.offsetLeft || 0, oy = canvas.offsetTop || 0;
    ctrl._setCanvasOffset(RW / 2 - ox - s * bcx, RH / 2 - oy - s * bcy);
  
  },
  // (was _arrangeNotes)
  arrangeNotes(ctx) {
    const { state, ctrl } = ctx;
    const canvas = ctrl._canvas;
    if (!canvas) return;
    // 导图有自己的文档与布局，排版只管便签：导图模式下直接提示，不静默切换模式（更不再丢弃导图）
    if (!ModePolicy.usesCardInteractions(ctrl._mode)) { ctrl._showScreenMsg('先拨回便签画布再排版', 1200); return; }
    const seq = ctrl._orderCards();                        // 全部卡（模型，剔除态完整）
    const selCount = ctrl._selected ? ctrl._selected.size : 0;
    // 只有选中 ≥2 张才「对选中组」排版；选中 0 张或仅 1 张，都按全局排版处理。
    // 选中单张不再报错拒绝：单张排版本身没有意义（只会把它独自拽到网格原点），
    // 而用户在这个状态下点排版，意图多半是「整理整体」，直接排全部更符合预期。
    const selIds = new Set();
    if (selCount >= 2 && ctrl._selected) {
      ctrl._selected.forEach((c) => { const id = c.dataset && c.dataset.id; if (id) selIds.add(id); });
    }
    const target = (selCount >= 2) ? seq.filter((c) => selIds.has(c.id)) : seq;
    if (!target.length) { ctrl._showScreenMsg('无便签可排版', 1000); return; }

    // 一键排版会覆盖用户手工摆好的自由布局（位置即数据），不可逆 ——
    // 必须在任何变更（缩放 / 旋转 / 坐标）之前留档。此处所有提前 return 都已走完。
    if (ctrl._undoStack) ctrl._undoStack.push();
    // 重排即「标准化」：把每张便签的尺寸档位与旋转归零到标准态（S/M/L/XL→M、角度→0），
    // 让网格按统一标准尺寸排布；先复位再量尺寸，列宽/间距才准确。
    // 【P8 视口剔除】挂载卡走 DOM（_applyZoom/_applyRot 会重测几何），离屏卡只改模型，
    // 重挂载时按模型重建 —— 保证全部卡（含离屏）都被标准化、进网格。
    target.forEach((c) => {
      if (c.el) { ctrl._applyZoom(c.el, 1); ctrl._applyRot(c.el, 0); }
      ctrl._notes = WritingDoc.setZoom(ctrl._notes, c.id, 1);
      ctrl._notes = WritingDoc.setRot(ctrl._notes, c.id, 0);
    });

    const GAP = 24;                                       // 统一间距(px)
    const sizes = target.map((c) => {
      const g = ctrl._geo ? ctrl._geo.get(c.id) : null;
      return { w: (g ? g.w : (c.el ? c.el.offsetWidth : 340)) || 340, h: (g ? g.h : (c.el ? c.el.offsetHeight : 200)) || 200 };
    });
    const colW = Math.max(1, ...sizes.map((s) => s.w));   // 等宽网格：列宽取最大卡宽
    // 宽度自适应：按当前画布可用宽推算可容纳列数，窄栏自然落 1 列（竖排），
    // 宽栏在「√n」上限内尽量多列，避免单行铺太长。
    const availW = canvas.clientWidth || (colW + GAP);
    const fitCols = Math.max(1, Math.floor((availW + GAP) / (colW + GAP)));
    const cols = Math.min(fitCols, Math.max(1, Math.ceil(Math.sqrt(target.length))));

    let x = 0, y = 0, rowMaxH = 0;
    target.forEach((c, i) => {
      ctrl._notes = WritingDoc.setPos(ctrl._notes, c.id, x, y);  // 位置即数据：同步模型（含离屏卡）
      if (c.el) { c.el.style.left = x + 'px'; c.el.style.top = y + 'px'; }  // 在屏卡同步 DOM
      rowMaxH = Math.max(rowMaxH, sizes[i].h);
      if ((i + 1) % cols === 0 || i === target.length - 1) {   // 行末 → 换行
        x = 0;
        y += rowMaxH + GAP;
        rowMaxH = 0;
      } else {
        x += colW + GAP;
      }
    });

    ctrl._syncLayoutGeo();                          // 网格位置已改写 → 几何缓存/空间索引同步（否则连线端点指向幽灵位置）
    ctrl._scheduleRenderLinks();                            // 连线端点随位置更新
    ctrl._scheduleSave();                                  // 持久化新位置
    ctrl._scheduleCull();                                  // 网格排版后重算挂载：移出视野的卡卸载

    // 居中到排版后的便签群（按模型网格坐标 + 缓存尺寸算包围盒，含离屏卡）
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    x = 0; y = 0; rowMaxH = 0;
    target.forEach((c, i) => {
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + sizes[i].w); maxY = Math.max(maxY, y + sizes[i].h);
      rowMaxH = Math.max(rowMaxH, sizes[i].h);
      if ((i + 1) % cols === 0 || i === target.length - 1) { x = 0; y += rowMaxH + GAP; rowMaxH = 0; }
      else { x += colW + GAP; }
    });
    const VW = canvas.clientWidth, VH = canvas.clientHeight;
    // 【缩放标准化】一键排版即「回归标准态」：当前缩放只要不是 100%（无论放大或缩小，
    // 用户约定「偏离 100% 都算」），排版后把缩放比也拉回 100%。
    // 顺序关键：先 _zoomReset() 把 scale 拉回 1（保持视口中心内容点不动），再按 100% 居中排版后内容。
    // 不可先居中后重置——旧居中公式未乘 scale，在 scale≠1 时会算错位移，_zoomReset 再把错误中心锁死，
    // 导致要再点一次才归位（recenterNotes 的正确写法即居中需乘 s；scale=1 时 *s 等价本公式）。
    if (Math.abs(CanvasViewport.getScale(ctrl) - 1) > 1e-3) ctrl._zoomReset();
    // 此刻 scale=1，居中公式无需乘 s；基准同为窗口几何中心（与双击归位一致）
    const root = ctrl._el;
    const RW = (root && root.clientWidth) || VW;
    const RH = (root && root.clientHeight) || VH;
    const ox = canvas.offsetLeft || 0, oy = canvas.offsetTop || 0;
    ctrl._setCanvasOffset(RW / 2 - ox - (minX + maxX) / 2, RH / 2 - oy - (minY + maxY) / 2);

    // 明确作用范围：单张/未选中时其实动了全部，不说明会让人困惑「我只选了一张，怎么全动了」
    const scope = selCount >= 2 ? '选中的 ' : '全部 ';
    ctrl._showScreenMsg('已排版' + scope + target.length + ' 张便签（尺寸/旋转已归零）', 1200);
  
  },
  // (was _moveCardInOrder)
  moveCardInOrder(ctx, card, dir) {
    const { state, ctrl } = ctx;
    if (!ctrl._canvas || ctrl._mode !== 'write') return;
    const seq = ctrl._orderCards();
    const i = seq.findIndex((c) => c.el === card);
    if (i < 0) return;
    const j = i + dir;
    if (j < 0 || j >= seq.length) {
      ctrl._showScreenMsg(dir < 0 ? '已经是最前面一张' : '已经是最后面一张', 1200);
      return;
    }
    const a = seq[i], b = seq[j];
    if (ctrl._undoStack) ctrl._undoStack.push();
    // 写作档开启视口剔除：相邻卡可能离屏（el === null）。位置即数据 —— 先交换模型坐标（含离屏卡），
    // 在屏卡再同步 DOM；离屏卡交由剔除按新模型坐标挂回，绝不手工搬（原代码直接读 b.style 会空指针崩溃）。
    const next = seq.slice();
    next[i] = seq[j]; next[j] = seq[i];       // 新顺序 = 相邻两位互换（供 _rewireChain 重接整条链）
    // 【顺序一等数据】顺序真值是 seq：坐标已退化为纯呈现，只换坐标不足以改变顺序，
    // 必须显式重写 seq，否则徽标 / 导出 / 预览仍按旧顺序（_orderCards 现按 seq 排序）。
    ctrl._notes = WritingDoc.setOrder(ctrl._notes, next.map((c) => c.id));
    const ax = a.x, ay = a.y, bx = b.x, by = b.y;
    ctrl._notes = WritingDoc.setPos(ctrl._notes, a.id, bx, by);
    ctrl._notes = WritingDoc.setPos(ctrl._notes, b.id, ax, ay);
    if (a.el && b.el) {
      const al = a.el.style.left, at = a.el.style.top;
      a.el.style.left = b.el.style.left; a.el.style.top = b.el.style.top;
      b.el.style.left = al; b.el.style.top = at;
    } else if (a.el) {
      a.el.style.left = bx + 'px'; a.el.style.top = by + 'px';   // a 在屏→搬去 b 的模型坐标
    } else if (b.el) {
      b.el.style.left = ax + 'px'; b.el.style.top = ay + 'px';   // b 在屏→搬去 a 的模型坐标
    }
    ctrl._syncLayoutGeo();                          // 两张卡位置互换 → 几何缓存/空间索引同步（否则连线端点指向幽灵位置）
    ctrl._rewireChain(next);
    ctrl._scheduleRenderLinks();
    ctrl._scheduleSave();
    ctrl._refreshWriteOrder();                // 徽标 + 上移/下移可用态
    ctrl._scheduleCull();                     // 上移/下移后重算挂载
    ctrl._showScreenMsg((dir < 0 ? '已上移到第 ' : '已下移到第 ') + (j + 1) + ' 位', 1400);
  
  },
  // (was _rewireChain)
  rewireChain(ctx, seq) {
    const { state, ctrl } = ctx;
    const L = ctrl._links || [];
    if (L.length < 1 || seq.length < 2) return false;
    const out = new Map(), inn = new Map();
    for (const l of L) {
      out.set(l.from, (out.get(l.from) || 0) + 1);
      inn.set(l.to, (inn.get(l.to) || 0) + 1);
      if (out.get(l.from) > 1 || inn.get(l.to) > 1) return false;   // 有分叉 → 不擅自动
    }
    const route = L[0].route || 'bezier';
    const dash = L[0].dash || 'solid';
    ctrl._links = seq.slice(0, -1).map((c, k) => ({
      from: seq[k].id, to: seq[k + 1].id, route, bend: 0, dash,
    }));
    return true;
  
  },
  // (was _bindOrderSteps)
  bindOrderSteps(ctx, card) {
    const { state, ctrl } = ctx;
    const go = (dir) => (e) => { e.stopPropagation(); ctrl._moveCardInOrder(card, dir); };
    const up = card.querySelector('.tw-card-move-up');
    const dn = card.querySelector('.tw-card-move-down');
    if (up) up.addEventListener('click', go(-1));
    if (dn) dn.addEventListener('click', go(1));
  
  },
};