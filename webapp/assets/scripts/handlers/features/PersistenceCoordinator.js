// PersistenceCoordinator — 从 typewriterFeature 巨型单例（B1 解耦）抽出的子系统。
// 方法体逐字搬运，所有内部调用经 ctrl._xxx 由 feature 委托壳自动解析回原对象。
// 共享常量（裸名引用由本 import 提供；测试 harness 剥离 import 时由 twConfig 挂 globalThis 兜底）
import { ICON_LAYERS, ICON_FONT, ICON_GRID, ICON_PRINT, ICON_X, ICON_FONT_DOWN, ICON_FONT_UP, ICON_ZOOM_OUT, ICON_ZOOM_IN, ICON_PAPER, ICON_EXPORT, ICON_PREVIEW, ICON_MOVE_UP, ICON_MOVE_DOWN, ICON_LV_UP, ICON_LV_DOWN, ICON_ROTATE } from './twConfig.js';
import { STACK_STEP, STACK_LEVELS, TYPE_SPEED, MAX_LEN, NOTE_CAP, WRITE_FLOW_GAP, SAVE_DEBOUNCE, SAVE_MAX_WAIT, LOD_DENSITY, ZOOM_MIN, ZOOM_MAX, ZOOM_STEP } from './twConfig.js';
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
import { isFromTextEntry } from '../../utils/domRef.js';
import { Perf } from '../../utils/perf.js';

// 比例坐标(v1)→绝对px(v2)换算：旧版 x/y 是「相对画布宽高的比例」，画布尺寸一变便签就被按比例甩出视野。
// 按当前画布尺寸换算成绝对 px 后即以 v2 落盘。此函数在「恢复」与「热切档」两条加载路径共用，
// 避免切档路径漏换算导致卡片飞出视野。
function convertRatioCoords(notes, version, w, h) {
  if ((Number(version) || 1) >= 2) return Array.isArray(notes) ? notes : [];
  return (Array.isArray(notes) ? notes : []).map((n) => Object.assign({}, n, {
    x: (typeof n.x === 'number') ? n.x * w : n.x,
    y: (typeof n.y === 'number') ? n.y * h : n.y,
  }));
}

export const PersistenceCoordinator = {
  /** 落盘串行链：防抖保存 / 结构性立即保存 / 切档前持久化都可能撞在一起，
   *  并发写同一个文档文件会让「后完成的旧内容」覆盖「先完成的新内容」。所有出口统一排队。 */
  _saveChain: Promise.resolve(),
  /** 把一次落盘任务排进串行链（失败不阻断后续任务） */
  _enqueue(task) {
    const p = PersistenceCoordinator._saveChain.then(task, task);
    PersistenceCoordinator._saveChain = p.catch(() => {});
    return p;
  },
  /** 排队执行一次「当前档」落盘，带错误面 */
  _enqueueSave(ctx) {
    const { ctrl } = ctx;
    return PersistenceCoordinator._enqueue(() => Promise.resolve(ctrl._saveNow()).catch((e) => {
      console.error('[Typewriter] 落盘失败', e);
      ctrl._showSaveFailed(PersistenceCoordinator.modeLabel(ctrl._mode));
    }));
  },
  // (was _scheduleSave)
  scheduleSave(ctx) {
    const { ctrl } = ctx;
    // 切档窗口内丢弃落盘：_setMode 先把 _mode 翻成新档、_loadDoc 的 await 才把 _notes 换成新档，
    // 这段窗口内触发的 save 会用「新档 key + 旧档数据」盖写新档（档位串味）。
    // 旧档已在 _persistDoc(prev) 完整落盘，故直接丢弃窗口内的 save 安全。
    if (ctrl._switching) return;
    if (ctrl._saveTimer) clearTimeout(ctrl._saveTimer);
    ctrl._saveTimer = setTimeout(() => {
      ctrl._saveTimer = null;
      // 【切档窗口守卫】切档前已武装的防抖 timer 可能在窗口中途到点：此刻 _mode 已翻新档、
      // _notes 还是旧档，照常落盘会用「新档 key + 旧档数据」盖写新档（档位串味）。
      // 与 scheduleSave / flushSave / 卸载 flush guard 同一口径：窗口内丢弃——
      // 旧档已由 _persistDoc(prev) 完整落盘；顺带清掉 deadline，窗口内不再有任何延迟写。
      if (ctrl._switching) { PersistenceCoordinator.clearSaveTimers(ctx); return; }
      // 防抖先到先落盘：撤掉最迟落盘闸，同一次变更不落盘两次（deadline 只兜「防抖永远到不了」的场）
      if (ctrl._saveDeadlineTimer) { clearTimeout(ctrl._saveDeadlineTimer); ctrl._saveDeadlineTimer = null; }
      // 【防丢数据】防抖回调同样要有错误面：saveNow 内部的 catch 只覆盖落盘本身，
      // 这里的 .catch 兜住 _collectNotes 等前置步骤抛错的情况，避免 unhandled rejection。
      PersistenceCoordinator._enqueueSave(ctx);
    }, SAVE_DEBOUNCE);
    // 【最迟落盘闸·第二道防线】上面的防抖会被连续输入不断重置——持续打字期间若进程被
    // 硬杀（无 pagehide / visibilitychange / beforeDetach 兜底机会），自上次停顿以来的
    // 全部输入都会丢（复盘 P1，2026-12-28）。故在防抖之外补一道「最迟 SAVE_MAX_WAIT
    // 必须落盘」的兜底闸，与数据安全体系的耦合点：
    // · deadline 只在「无待触发 deadline」时置位，绝不被连续输入重置（这正是它的意义）；
    // · 触发后走同一条串行保存队列 _enqueueSave——不绕过原子写 / 哨兵 / 读失败暂停任何一环；
    // · 切档丢弃窗口内触发直接丢弃（旧档已由 _persistDoc 完整落盘，同 scheduleSave 口径）；
    // · flushSave / 各切档与卸载清理点统一走 clearSaveTimers，不会留下延迟写。
    if (ctrl._saveDeadlineTimer == null) {
      ctrl._saveDeadlineTimer = setTimeout(() => {
        ctrl._saveDeadlineTimer = null;
        if (ctrl._switching) return;
        if (ctrl._saveTimer) { clearTimeout(ctrl._saveTimer); ctrl._saveTimer = null; }
        PersistenceCoordinator._enqueueSave(ctx);
      }, SAVE_MAX_WAIT);
    }

  },
  /** 清掉防抖与最迟落盘两个 timer：立即落盘 / 切档 / 卸载前统一调用，防止遗留延迟写
   *  （旧的 7 处「只清 _saveTimer」清理点对 deadline 漏网，会变成脱离口径的孤儿写）。 */
  clearSaveTimers(ctx) {
    const { ctrl } = ctx;
    if (ctrl._saveTimer) { clearTimeout(ctrl._saveTimer); ctrl._saveTimer = null; }
    if (ctrl._saveDeadlineTimer) { clearTimeout(ctrl._saveDeadlineTimer); ctrl._saveDeadlineTimer = null; }
  },
  /** 结构性变更立即落盘（跳过防抖）。
   *  新增/删除卡片、拖拽落位这类「一次操作就改变数据集合」的改动，若压在 350ms 防抖窗口里，
   *  恰好被硬杀/断电就是永久丢失；而这类操作频率远低于打字，立即写盘的成本可以忽略。
   *  （只缩小窗口，不可能归零 —— 硬杀那一刻正在写的字节仍然会丢。） */
  flushSave(ctx) {
    const { ctrl } = ctx;
    if (ctrl._switching) return Promise.resolve();   // 切档窗口内仍丢弃（旧档已由 persistDoc 落盘）
    PersistenceCoordinator.clearSaveTimers(ctx);
    return PersistenceCoordinator._enqueueSave(ctx);
  },
  // (was _saveNow)
  /** 【P1-1】画布不可测时的模型兜底：collectNotes 自 P8 起只返回 _notes 的深拷贝
   *  （模型由 T0c 连续编辑原语实时保鲜，即唯一真源），null 仅仅因为画布 hidden/未布局。
   *  hidden 期间无任何交互，模型 = 最后可见状态 —— 直接以非空模型兜底落盘，与
   *  collectNotes 的返回值完全等价。否则「编辑 → 立即隐藏视图（切工作区/折叠）→ 关闭」
   *  复合场景下防抖/deadline/beforeDetach flush 全部静默 no-op，防抖窗口内的编辑永久丢失
   *  （挂起待补存救不了这个场景：卸载后 iframe 销毁，永远没有「重新可见」）。
   *  守卫：恢复中不兜底（_notes 可能还是旧档）；空模型不兜底（无可丢内容，且避免
   *  用未载入的空模型覆盖磁盘真数据——「真实空文档」本就无编辑可丢）。 */
  _modelFallbackNotes(ctx) {
    const { ctrl } = ctx;
    if (ctrl._restoring) return null;
    if (!Array.isArray(ctrl._notes) || !ctrl._notes.length) return null;
    return ctrl._notes.map((n) => Object.assign({}, n));
  },
  async saveNow(ctx) {
    const { state, ctrl } = ctx;
    if (!ctrl._canvas || ctrl._mode === 'mindmap') return;
    const notes = ctrl._collectNotes() || PersistenceCoordinator._modelFallbackNotes(ctx);
    // 画布不可测且无可靠模型（恢复中/空模型）：跳过，避免写入失真数据覆盖好数据
    if (!notes) return;
    // 存储契约收敛到 TypewriterStore：自管 schema(putSetting)，画布偏移独立 KV。
    // 彻底绕开只认数组的 putTypewriterNotes，TS 端再也无法因结构假设清空数据。
    const off = ctrl._canvasOffset || { x: 0, y: 0 };
    // 收敛：write/notes 走同一套 saveDoc（mindmap 已在顶部 return，不至此）
    // 【防丢数据】落盘是静默自动行为，失败必须让用户看见：此前此处无 try/catch，
    // 失败只表现为 unhandled rejection，用户直到下次打开才发现数据少了一块。
    // 【P1-5】落盘耗时基线（按模式分桶：notes / write）
    const stopPerf = Perf.start('save:' + ctrl._mode);
    try {
      await TypewriterStore.saveDoc(ctrl._mode, notes, off, ctrl._links);
    } catch (e) {
      console.error('[Typewriter] 便签/写作落盘失败', e);
      ctrl._showSaveFailed(PersistenceCoordinator.modeLabel(ctrl._mode));
    } finally {
      stopPerf();
    }

  },
  // (was _persistDoc)
  async persistDoc(ctx, mode) {
    const { state, ctrl } = ctx;
    if (!ctrl._canvas) return;
    const notes = ctrl._collectNotes() || PersistenceCoordinator._modelFallbackNotes(ctx);
    if (!notes) return;   // 画布未布局且无可靠模型：跳过，绝不写入失真数据
    const off = ctrl._canvasOffset || { x: 0, y: 0 };
    // 【错误面】saveDoc 现在会在「写入被暂停 / 拒绝写空内容 / 写后校验不一致」时抛错
    // （不再静默降级到旧 key）。这条路服务于切组/切档/关闭前落盘，若不在这里接住，
    // 异常会以 unhandled rejection 形式消失在事件回调里 —— 用户既没提示也不知道没落盘。
    try {
      // 入队：切组/切档前的这次持久化必须排在所有进行中的自动保存之后，
      // 否则两次写入并发，后完成的可能是旧内容（把刚写好的新内容盖回去）。
      await PersistenceCoordinator._enqueue(
        () => TypewriterStore.saveDoc(mode, notes, off, ctrl._links),
      ); // write/notes 两档（mindmap 不走 persistDoc）
    } catch (e) {
      console.error('[Typewriter] 便签/写作落盘失败（persistDoc）', e);
      ctrl._showSaveFailed(PersistenceCoordinator.modeLabel(mode));
    }
  },
  /** 档位中文短名（提示文案用）。此前 saveNow / 防抖回调一律传「便签」，
   *  而这两个出口同时服务 write 与 notes → 写作档保存失败却提示「便签保存失败」。 */
  modeLabel(mode) {
    if (mode === 'write') return '写作';
    if (mode === 'mindmap') return '思维子弹';
    return '便签';
  },

  // (was _loadDoc)
  async loadDoc(ctx, mode) {
    const { state, ctrl } = ctx;
    const canvas = ctrl._canvas;
    if (!canvas) return;
    const data = await TypewriterStore.loadDoc(mode);
    // 读失败 ≠ 空档：此时 data 是空 notes，落盘已被 TypewriterStore 阻断（防覆盖真实数据），
    // 但用户必须知道「这不是真的为空」，否则会以为卡片丢了、并继续徒劳地编辑。
    if (TypewriterStore.docLoadFailed && TypewriterStore.docLoadFailed(mode)) {
      const label = PersistenceCoordinator.modeLabel(mode);
      const text = label + '读取失败（内容未加载），已暂停自动保存以防覆盖，请重新打开视图';
      try {
        if (typeof Toast !== 'undefined' && Toast && typeof Toast.showToast === 'function') {
          Toast.showToast(text, 'error');
        }
      } catch (_) { /* Toast 不可用则仅记日志 */ }
      console.error('[Typewriter] ' + text);
    }
    const cr = canvas.getBoundingClientRect();
    const w = cr.width || 1;
    const h = cr.height || 1;
    const notes = convertRatioCoords(data.notes || [], data.version, w, h);
    // 不再在此处全量清卡：buildCards(:91) 会清 mountedCards/geo 并移除 .tw-card，此处重复纯属多一次 O(N) 遍历
    ctrl._clearSelection();
    // 信任边界：读档数据经 WritingDoc.normalize 净化；从此 ctrl._notes 为规范模型
    const doc = WritingDoc.normalize(notes, data.links || [], data.canvasOffset || { x: 0, y: 0 });
    ctrl._notes = doc.notes;
    ctrl._seedSpatial(); // 【P8 空间索引】加载后重建索引
    ctrl._links = doc.links;
    ctrl._canvasOffset = doc.canvasOffset;
    ctrl._applyCanvasTransform();
    ctrl._buildCards(ctrl._notes, false, w, h);
    ctrl._renderLinks();          // 卡片就位后再画连线（端点依赖布局尺寸）
    ctrl._ensureNotesVisible();   // 卡片若在视野外自动归位，避免出现「空画布」的错觉
    // 比例→px 换算完成后立刻以 v2 落盘，避免每次切档都重算（与 restore 一致）
    if ((Number(data.version) || 1) < 2 && ctrl._notes.length) ctrl._scheduleSave();
  },
  // (was _initUndo)
  initUndo(ctx) {
    const { state, ctrl } = ctx;
    ctrl._undoStack = new UndoStack({
      capture: () => ctrl._snapshot(),
      restore: (s) => ctrl._restoreSnapshot(s),
      onChange: () => ctrl._scheduleSave(),
    });
  
  },
  // (was _snapshot)
  snapshot(ctx) {
    const { state, ctrl } = ctx;
    const notes = ctrl._collectNotes();
    if (!notes) return null;
    return {
      notes,
      links: ctrl._links.map((l) => Object.assign({}, l)),
      offset: Object.assign({}, ctrl._canvasOffset || { x: 0, y: 0 }),
      // 贴纸独立持久化（不入便签模型），但批量缩放/删除会同时改动它；
      // 纳入快照才能让「撤销一步」把卡片与贴纸一起还原，不出现半回滚。
      stickers: (ctrl._materialMarket && typeof ctrl._materialMarket.captureState === 'function')
        ? ctrl._materialMarket.captureState() : null,
    };
  
  },
  // (was _restoreSnapshot)
  restoreSnapshot(ctx, s) {
    const { state, ctrl } = ctx;
    if (!s || !ctrl._canvas) return;
    // 【P3-3】不再此处先全量移除 .tw-card：_buildCards(:138) 内部会再清一遍 mountedCards/geo 并移除 .tw-card，
    // 原写法等于对每张卡做两次 remove() + 两次强制重排（撤销/重做每步都付一次多余 O(N) 开销）。
    ctrl._clearSelection();
    ctrl._links = (s.links || []).map((l) => Object.assign({}, l));
    ctrl._canvasOffset = Object.assign({}, s.offset || { x: 0, y: 0 });
    ctrl._applyCanvasTransform();
    // 【预筛前提】先回填规范模型 + 重建空间索引，再 buildCards——预筛建卡依赖
    // 「state.notes 已是新文档 + spatial 已按模型播种」，否则会按撤销前的陈旧索引筛卡。
    ctrl._notes = (s.notes || []).slice();   // 撤销恢复后回填规范模型，使保存/计数与 DOM 一致
    ctrl._seedSpatial();
    const cr = ctrl._canvas.getBoundingClientRect();
    ctrl._buildCards(s.notes || [], false, cr.width || 1, cr.height || 1);
    // 贴纸必须在 _buildCards 之后恢复（依附贴纸要找宿便签）。
    // 仅当快照确实带了 stickers 字段才恢复：旧快照/无素材市场上下文不得清空现存贴纸。
    if (Array.isArray(s.stickers) && ctrl._materialMarket && typeof ctrl._materialMarket.restoreState === 'function') {
      ctrl._materialMarket.restoreState(s.stickers);
    }
    ctrl._scheduleRenderLinks();
    if (typeof PrivacyMode !== 'undefined') PrivacyMode.markText();
  
  },
  // (was _undoRedo)
  undoRedo(ctx, kind) {
    const { state, ctrl } = ctx;
    const stack = ctrl._undoStack;
    if (!stack) return;
    const ok = (kind === 'redo') ? stack.redo() : stack.undo();
    if (!ok) {
      ctrl._showScreenMsg(kind === 'redo' ? '没有可重做的操作' : '没有可撤销的操作', 1400);
      return;
    }
    ctrl._showScreenMsg(kind === 'redo' ? '已重做' : '已撤销', 900);
  
  },
  // (was _restore)
  async restore(ctx) {
    const { state, ctrl } = ctx;
    if (ctrl._restored) return;
    ctrl._restored = true;   // 先占位防重入，成功后保持；失败时回滚（见下）
    // 存储契约收敛到 TypewriterStore：便签(新 schema) + 画布偏移，含版本/校验/备份/读后校验
    let loaded;
    try {
      loaded = await TypewriterStore.loadNotes();
    } catch (e) {
      // 【可恢复性】原先 _restored 在 await 之前就已置位，loadNotes 一旦 reject
      // （宿主桥超时 / 迁移路径异常），本次会话再也进不来 restore —— 便签画布永久空白，
      // 用户只能刷新页面。失败时回滚占位，让下一次打开/切档仍可重试。
      ctrl._restored = false;
      console.warn('[Typewriter] 便签恢复失败，画布保持空白并允许重试：', e);
      return;
    }
    const { notes, canvasOffset, links, version } = loaded;
    const canvas = ctrl._canvas;
    const cr = canvas.getBoundingClientRect();
    const w = cr.width || 1;
    const h = cr.height || 1;
    // v1 的 x/y 是「相对画布宽高的比例」：画布尺寸一变，便签就按比例被甩出视野。
    // 按当前画布尺寸换算成绝对 px（与 _loadDoc 热切档路径共用 convertRatioCoords）。
    const absNotes = convertRatioCoords(notes, version, w, h);
    // 信任边界：读档数据经 WritingDoc.normalize 净化（补齐缺省、枚举/范围校正、丢非法项、
    // 连线去自环/悬空/重复），从此 ctrl._notes 为便签的规范模型；_buildCards 再用它建 DOM。
    const doc = WritingDoc.normalize(absNotes, links || [], canvasOffset || { x: 0, y: 0 });
    ctrl._notes = doc.notes;
    ctrl._seedSpatial(); // 【P8 空间索引】恢复后重建索引（_buildCards 会逐个测量→精确入格）
    ctrl._links = doc.links;
    ctrl._canvasOffset = doc.canvasOffset;
    // 先读上次退出档位：若在写作/思维子弹，跳过便签档的建卡/画线/归位——
    // 否则启动会先建一整档便签 DOM、随即又被下面的 _setMode 拆掉重建，白付一倍成本并闪一下便签。
    const savedMode = await TypewriterStore.getMode();
    // 市场素材 CSS（市场纸样/字体）必须在建卡前注入完；否则已带样式的便签会先按基础纸样渲染，
    // 等素材恢复完再突然变正常 —— 重启时闪一下普通便签。素材恢复与读便签并行，只在这里汇合。
    if (ctrl._materialsReady) await ctrl._materialsReady;
    const skipNotesBuild = (savedMode === 'write' || savedMode === 'mindmap');
    if (!skipNotesBuild) {
      ctrl._buildCards(ctrl._notes, false, w, h);   // 坐标已是绝对 px
      ctrl._applyCanvasTransform();
      ctrl._renderLinks();   // 便签就位后再画连线（端点依赖布局尺寸）
      ctrl._ensureNotesVisible();  // 便签若在视野外，自动归位（不必再手动双击空白）
      // 迁移：比例→px 换算完成后立刻以 v2 落盘，避免每次打开都重算
      if ((Number(version) || 1) < 2 && ctrl._notes.length) ctrl._scheduleSave();
    }

    // 子模式持久化：恢复上次退出时的档位（默认便签）。复用 setMode 完整切换逻辑，
    // 顺带激活导图/载入对应文档/刷新 chrome/重置撤销栈——避免与手动切换分叉。
    if (savedMode !== 'notes') {
      // ctrl 是 TypewriterFeature 实例，对外暴露的是 _setMode(mode)（见 typewriterFeature.js），
      // 不存在 setMode(ctx, mode)——旧写法会抛「e.setMode is not a function」导致打字机挂载失败。
      await ctrl._setMode(savedMode);
    }
  },
  // (was _buildCards)
  buildCards(ctx, notes, ratioCoords, w, h) {
    const { state, ctrl } = ctx;
    const canvas = ctrl._canvas;
    // 全量重建：清掉旧 DOM + 挂载表 + 几何缓存，避免残留/串档
    if (!ctrl._mountedCards) ctrl._mountedCards = new Map();
    if (!ctrl._geo) ctrl._geo = new GeoCache();
    ctrl._mountedCards.clear();
    ctrl._geo.clear();
    Array.from(canvas.querySelectorAll('.tw-card')).forEach((c) => c.remove());
    // 【预筛建卡】大文档恢复/撤销/切档只建视口内(+剔除边距)的卡：视口外交给剔除
    // 按空间索引进屏挂载（updateCulling），消除「先建满 N 张再全拆」的一次性长任务
    // （复盘 P1-1：建卡本身含逐卡 O(N) 模型写回 → 全量建是 O(N²)）。plan 为 null
    // （文档不大 / 本档不剔除 / 画布不可测）时回退全量建，行为与旧版一致。
    const plan = (typeof ctrl._prescreenBuildPlan === 'function') ? ctrl._prescreenBuildPlan() : null;
    let skipped = 0;
    notes.forEach((n) => {
      const nn = Object.assign({}, n);
      // v1 比例坐标 → 绝对 px（坐标已是 px 后由 _mountCard 直接落位）
      if (ratioCoords) {
        nn.x = (typeof n.x === 'number') ? n.x * w : (w - 340) / 2;
        nn.y = (typeof n.y === 'number') ? n.y * h : 24;
      }
      if (plan && !plan.has(nn.id)) { skipped++; return; }
      ctrl._mountCard(nn, { defer: true });   // 批量测量：先全挂完再统一测，避免「挂 N 卡 = N 次强制重排」
      // mountCard 已把夹取后的 zoom/rot/paper/paperW O(1) 同步进 nn；同步回真源模型，
      // 保证落盘值与 DOM 呈现一致（旧行为经 set* 整表写回同值，语义不变、复杂度 O(N²)→O(N)）。
      if (nn.zoom !== n.zoom) n.zoom = nn.zoom;
      if (nn.rot !== n.rot) n.rot = nn.rot;
      if (nn.paper !== n.paper) n.paper = nn.paper;
      if (nn.paperW !== n.paperW) n.paperW = nn.paperW;
    });
    ctrl._flushMountMeasure();               // 统一补做本批几何测量（一次 reflow 摊销，恢复/切档/撤销更顺滑）
    ctrl._applyLod();
    if (skipped && typeof ctrl._scheduleCull === 'function') ctrl._scheduleCull();   // 预筛兜底：漏网进屏卡由剔除补挂
    // 【顺序徽标】DOM 全量重建后必须重建徽标：.tw-card-order 不是卡片模板的一部分，
    // 而是 refreshWriteOrder 事后动态贴的；_mountCard（ViewportCuller）只建 DOM / 测量，不刷徽标。
    // 原本只有 _spawn（打印新卡）与 updateCulling 的 changed 分支会刷，于是冷启动
    // restore → _setMode('write') → loadDoc → buildCards 这条链一次都不刷 —— 表现为
    // 「重启 Obsidian 后数字徽章全不见，打印一张新卡又全出来」（层级徽章是模板自带，一直在）。
    // 在建卡收口处补一次，覆盖 restore / loadDoc / 切档清卡 / 撤销恢复 全部重建路径。
    // typeof 守卫兼容测试桩 / 早期挂载（此时还没有委托壳）。
    if (typeof ctrl._refreshWriteOrder === 'function') ctrl._refreshWriteOrder();

  },
  // (was _collectNotes)
  collectNotes(ctx) {
    const { state, ctrl } = ctx;
    if (!ctrl._canvas) return null;
    // 画布未布局（功能页被隐藏 / 刚挂载）时不落盘：返回 null 让调用方跳过，
    // 否则会存进「空便签列表」把已有数据覆盖掉。
    const cr = ctrl._canvas.getBoundingClientRect();
    if (cr.width < 2 || cr.height < 2) return null;
    // 【P8 视口剔除】卡片 DOM 会被卸载，故不再从 DOM 收集；模型由 T0c 连续编辑原语实时保鲜，即唯一真源。
    // 深拷贝：避免撤销快照与活动模型共享引用（历史行为 _collectNotes 本就返回新数组）。
    return ctrl._notes.map((n) => Object.assign({}, n));
  
  },
  // (was _saveSnapshot)
  async saveSnapshot(ctx) {
    const { state, ctrl } = ctx;
    if (!ctrl._canvas || ctrl._mode !== 'write') return;
    const ordered = ctrl._orderCards();
    if (!ordered.length) { ctrl._showScreenMsg('画布上还没有卡片', 1400); return; }
    const content = ctrl._buildCardsMarkdown(ordered);
    if (!content.trim()) { ctrl._showScreenMsg('卡片都是空的', 1400); return; }
    const g = await TypewriterStore.getCurrentWritingGroup();
    const base = (g.title || '未命名草稿')
      .replace(/[\\/:*?"<>|]/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^[.\s]+|[.\s]+$/g, '')
      .slice(0, 40) || '未命名草稿';
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const ts = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}.${p2(d.getMinutes())}.${p2(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
    const snapName = `${base} 快照 ${ts}`;
    // 写作模式整篇快照的导出目录：以原生「导出」页的设置为唯一真源，读不到再回退设置面板字段/默认
    const fsBridge = window.storageManager;
    const folder = (fsBridge && typeof fsBridge.getExportFolder === 'function')
      ? await fsBridge.getExportFolder('writeExportFolder', 'MD可视化写作')
      : ((window.SettingsModal && window.SettingsModal.writeExportFolder) || 'MD可视化写作').replace(/^\/+/, '');
    const snapPath = `${folder}/${snapName}.md`;
    ctrl._showScreenMsg('SAVING SNAPSHOT...', 1200);
    try {
      const sm = window.storageManager;
      if (sm && typeof sm.exportMindmap === 'function') {
        const res = await sm.exportMindmap(snapPath, content);
        if (res && res.ok) {
          ctrl._showScreenMsg('已保存快照：' + snapName, 2200);
          // 与思维子弹导出对齐：保存后自动打开这份快照笔记，便于立即查看/续写
          try { if (sm.openFile) await sm.openFile(snapPath); } catch (_) { /* 打开失败不影响落库 */ }
          return;
        }
      }
      throw new Error('bridge 不可用');
    } catch (e) {
      ctrl._downloadMarkdown(snapPath, content);
      ctrl._showScreenMsg('已下载快照 .md（桥未连接）', 2000);
    }
  
  },
  // (was _reflowWriteOrder)
  reflowWriteOrder(ctx, opts) {
    const { state, ctrl } = ctx;
    if (!ctrl._canvas) return;
    // 排之前必须先同步重测在屏卡几何：几何失效走的是 rAF 合帧（invalidateGeo →
    // scheduleGeoFlush），而本函数是同步的。刚打完字 / 刚换字号就点「排版轮换」，
    // 会拿到编辑前的旧宽高算落点 —— 长卡被当短卡，下一张压上来（信息被遮挡），
    // 分幕列宽也按旧尺寸留白（间距不贴合内容）。_syncLayoutGeo 批量量所有挂载卡，
    // measureCard 只读 offset*，整批一次布局；离屏卡沿用缓存尺寸。
    if (typeof ctrl._syncLayoutGeo === 'function') ctrl._syncLayoutGeo();
    const seq = ctrl._orderCards();                 // 全部卡（模型派生，剔除态也完整）
    if (!seq.length) { ctrl._showScreenMsg('画布上还没有卡片', 1000); return; }
    const selCount = ctrl._selected ? ctrl._selected.size : 0;
    // 机身键的「排版轮换」是整篇文章的动作：框选后若没手动取消选区，旧的「只排选中卡」
    // 会把这几张从 (0,0) 重新铺起，正好压在留在原位的其它卡上。故该入口忽略选区。
    const useSelection = selCount >= 2 && !(opts && opts.ignoreSelection);
    // 选中集以 DOM 元素为键：映射回 id（剔除态下能选中的必是可见卡）
    const selIds = new Set();
    if (useSelection && ctrl._selected) {
      ctrl._selected.forEach((c) => { const id = c.dataset && c.dataset.id; if (id) selIds.add(id); });
    }
    const target = useSelection ? seq.filter((c) => selIds.has(c.id)) : seq;
    if (target.length < 2) { ctrl._showScreenMsg('至少两张卡片才能顺流', 1500); return; }

    if (ctrl._undoStack && !(opts && opts.skipUndo)) ctrl._undoStack.push();   // 重排覆盖手工布局，提前留档（撤销可还原）；拆卡等已自行留档的调用方传 skipUndo 避免重复入栈

    // 【P8 视口剔除】重排必须作用于全部卡（含离屏），不能只排可见 DOM：模型位置对所有卡更新，
    // 在屏卡再同步 DOM；离屏卡用几何缓存尺寸累计高度（未测量回退默认），保证整列顺序与高度正确。
    const GAP = WRITE_FLOW_GAP;                     // 与新卡落点同一间距，重排后接着打也不错位
    // 尺寸读取统一走「几何缓存 → DOM 实测 → 默认」，且**只改位置不改尺寸**，
    // 故几何缓存全程有效、连线端点不会漂移。
    const sizeOf = (c) => {
      const el = c.el;
      const g = ctrl._geo ? ctrl._geo.get(c.id) : null;
      return {
        w: (g ? g.w : (el ? el.offsetWidth : 0)) || 340,
        h: (g ? g.h : (el ? el.offsetHeight : 0)) || 200,
      };
    };

    // ===== 分幕：先按标题层级把序列切成「幕」，再对每幕分别布列 =====
    const acts = this.splitActs(ctx, target);
    const useActs = (ctrl._layoutMode === 'acts') && acts && acts.level > 0;
    let totalW = 0, totalH = 0;

    if (!useActs) {
      // ① 顺流竖排：左对齐 x=0，y 按各卡实际高度累加
      let y = 0, maxW = 0;
      const pos = new Map();   // 本批新位置：先算完，循环后单趟写回模型（O(n)，取代逐卡 setPos 的 O(n²)）
      target.forEach((c) => {
        const s = sizeOf(c);
        pos.set(c.id, { x: 0, y });                                   // 位置即数据（含离屏卡）
        const el = c.el;
        if (el) {
          el.style.left = '0px'; el.style.top = y + 'px';            // 在屏卡同步 DOM
          if (el.dataset) el.dataset.act = '0';                      // 单幕：清掉分幕底色
        }
        maxW = Math.max(maxW, s.w);
        y += s.h + GAP;
      });
      ctrl._notes = WritingDoc.setPositions(ctrl._notes, pos);
      totalW = maxW; totalH = y - GAP;
    } else {
      // ② 分幕：每幕先量块宽/块高 → 网格换行 → 幕内竖流（y 仍按 seq 累加，顺序不破）
      acts.groups.forEach((a) => {
        let w = 0, h = 0;
        a.cards.forEach((c) => { const s = sizeOf(c); w = Math.max(w, s.w); h += s.h + GAP; });
        a.w = w; a.h = Math.max(0, h - GAP);
      });
      // 幕间距自适应：以卡间距 GAP 为基准，随「本幕实测宽度」放大 —— 宽幕（表格 / 长标题）
      // 需要更多留白才分隔得开，窄卡若也用大间距会显得空。夹在 [2GAP, 4GAP]：
      // 常规 340px 卡仍是 48px（与原固定值一致），880px 表格卡走到 96px 上限。
      const ACT_GAP_MIN = GAP * 2, ACT_GAP_MAX = GAP * 4;
      const actGapOf = (w) => Math.round(Math.min(Math.max(ACT_GAP_MIN, w * 0.12), ACT_GAP_MAX));
      // 列位置按**各幕实测宽度**推进，不再用全局最宽卡的等宽块：短幕列后面紧跟下一幕，
      // 不会留一大片「假间距」；宽幕则按自身体量拿更多留白（间距随内容自适应）。
      // 无限画布：列数仍由幕数决定 —— 一幕一列、整排向右铺开，超宽靠平移浏览。
      const cols = Math.max(1, acts.groups.length);
      let x = 0, y = 0, rowH = 0, col = 0;
      acts.groups.forEach((a, ai) => {
        const gap = actGapOf(a.w);
        a.x = x; a.y = y;
        rowH = Math.max(rowH, a.h);                          // 行高取该行最高幕
        col += 1;
        // 只在「后面还有幕」时换行：最后一组也清零 rowH 会让 totalH 凭空多算一个幕间距。
        if (col >= cols) {
          if (ai < acts.groups.length - 1) { col = 0; x = 0; y += rowH + gap; rowH = 0; }
        } else {
          x += a.w + gap;
        }
      });
      totalW = Math.max(0, ...acts.groups.map((a) => a.x + a.w));
      totalH = y + rowH;

      const pos = new Map();   // 同顺流：先算完所有落点，循环后单趟写回模型（O(n)）
      acts.groups.forEach((a, ai) => {
        let cy = a.y;
        a.cards.forEach((c) => {
          const s = sizeOf(c);
          pos.set(c.id, { x: a.x, y: cy });
          const el = c.el;
          if (el) {
            el.style.left = a.x + 'px'; el.style.top = cy + 'px';
            // 交替明暗：只加一个 data-act 属性标出幕的边界，零新增 DOM（见 notes.css）
            if (el.dataset) el.dataset.act = String(ai % 2);
          }
          cy += s.h + GAP;
        });
      });
      ctrl._notes = WritingDoc.setPositions(ctrl._notes, pos);
    }

    ctrl._syncLayoutGeo();                          // 位置已改写 → 几何缓存/空间索引同步（否则连线端点指向重排前的幽灵位置）
    ctrl._scheduleRenderLinks();                    // 连线端点随位置更新（原有连线保留）
    ctrl._scheduleSave();                           // 持久化新位置
    ctrl._refreshWriteOrder();                      // 顺序徽标随新位置刷新
    ctrl._scheduleCull();                           // 重排后重算挂载：移出视野的卡卸载

    const VW = ctrl._canvas.clientWidth, VH = ctrl._canvas.clientHeight;
    // 缩放后：可见区宽（画布坐标）= 布局宽 / s，且平移量 tx 作用在 scale 之前 → 需乘 s。
    // 否则重排居中的落点在缩放状态下会偏出去。
    const _off0 = ctrl._canvasOffset;
    const _s = (_off0 && Number(_off0.scale)) || 1;
    // 内容比视口宽/高时，从原点(0,0)起排，避免把开头推到屏外（平移去探索其余部分），与顺流竖排一致
    ctrl._setCanvasOffset(Math.max(0, VW / 2 - _s * totalW / 2), Math.max(0, VH / 2 - _s * totalH / 2));

    const scope = (target.length < seq.length) ? '选中的 ' : '全部 ';
    if (useActs) {
      // 幕计数只数「以幕级标题起头的真幕」，把首个幕级标题之前的「引子」块排除在外
      // （引子通常无标题、语义上不属于任何一幕，见 splitActs 的 !cur 首块）。
      const { actCount, hasIntro } = this.actCountInfo(acts);
      const tail = (hasIntro ? `（含引子共 ${acts.groups.length} 块）` : '') + `（${scope}${target.length} 张，文章顺序不变）`;
      ctrl._showScreenMsg(`已分幕排版：按 H${acts.level} 分为 ${actCount} 幕${tail}`, 2200);
    } else if (ctrl._layoutMode === 'acts') {
      ctrl._showScreenMsg('未检测到 2 个以上同级标题，暂用顺流竖排', 2000);
    } else {
      ctrl._showScreenMsg('已顺流重排' + scope + target.length + ' 张（文章顺序，尺寸不变）', 1800);
    }
  
  },

  /** 分幕切分：取「出现次数 ≥2 的**最浅**标题层级」作为幕层级。
   *  为什么不是固定 H1：多数文章只有一个 H1（标题），按 H1 分会得到「一整幕」= 没分。
   *  自动探测能自适应（1 个 H1 + 若干 H2 → 用 H2；若干 H1 → 用 H1）。
   *  首个幕级标题之前的卡归入「引子」块（通常是没有标题的开头/前言）。
   *  @returns {{level:number, groups:Array<{cards:Array}>}} level=0 表示无可分层级 */
  splitActs(ctx, target) {
    const { ctrl } = ctx;
    const noteIdx = ctrl._noteIndex();
    const levelOf = (lv) => (/^h([1-6])$/.test(lv) ? Number(lv.slice(1)) : 0);
    const counts = new Map();
    target.forEach((c) => {
      const n = noteIdx.get(c.id);
      const k = n ? levelOf(n.level) : 0;
      if (k) counts.set(k, (counts.get(k) || 0) + 1);
    });
    let level = 0;
    for (let n = 1; n <= 6; n += 1) { if ((counts.get(n) || 0) >= 2) { level = n; break; } }
    if (!level) return { level: 0, groups: [] };
    const groups = [];
    let cur = null;
    target.forEach((c) => {
      const n = noteIdx.get(c.id);
      const k = n ? levelOf(n.level) : 0;
      // 把「幕级标题」的 level 挂到每幕首卡：actCountInfo 据此数真幕（排除引子块）。
      // 此前直接读 g.cards[0].level，但 cards 是 _orderCards 派生的 {el,id,seq,x,y}，本无 level → 恒 undefined → 幕数恒 0。
      if (k === level || !cur) {
        cur = { cards: [{ id: c.id, el: c.el, seq: c.seq, x: c.x, y: c.y, level: (n ? n.level : null) }] };
        groups.push(cur);
      } else {
        cur.cards.push(c);
      }
    });
    return { level, groups };
  },

  /** 幕计数：只数「以幕级标题起头的真幕」，把首个幕级标题之前的「引子」块排除在幕数之外。
   *  @returns {{actCount:number, hasIntro:boolean}} */
  actCountInfo(acts) {
    const actCount = acts.groups.filter((g) => g.cards[0].level === ('h' + acts.level)).length;
    return { actCount, hasIntro: actCount < acts.groups.length };
  },
  // (was _refreshWriteOrder)
  refreshWriteOrder(ctx) {
    const { state, ctrl } = ctx;
    if (!ctrl._canvas) return;
    if (ctrl._mode !== 'write') {
      ctrl._canvas.querySelectorAll('.tw-card-order').forEach((b) => b.remove());
      return;
    }
    const ordered = ctrl._orderCards();
    const placed = new Set();
    ordered.forEach((c, i) => {
      if (!c.el) return;   // 离屏（被剔）卡片无 DOM：跳过徽标/可用态，重挂载时 _updateCulling 会再刷
      const el = c.el;
      // 【性能】徽标首次查到后挂到卡片上缓存：本函数在剔除/挂载变化时被高频调用，
      // 每卡一次 querySelector 是纯浪费（DOM 结构不变）。卡片重建 / 徽标被摘时按 parentNode 判定失效重查。
      let badge = el._orderBadge;
      if (badge && badge.parentNode !== el) badge = null;
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'tw-card-order';
        el.appendChild(badge);
        el._orderBadge = badge;
      }
      // 【性能】序号未变则不写 DOM：本函数在剔除/挂载时被高频调用（见 ViewportCuller），
      // 无条件全量写 textContent 会造成 O(N) 次 DOM 写 + 随后的强制重排 → 卡片一多就跳动闪烁。
      const txt = String(i + 1);
      if (badge.textContent !== txt) badge.textContent = txt;
      placed.add(el);
    });
    // 兜底：清掉不在序列里的（极端时序保护，正常不会进 here）。
    // 改为遍历挂载表 + 缓存引用，不再做整画布 querySelectorAll —— 后者每次调用都要全量匹配 class。
    if (ctrl._mountedCards) {
      ctrl._mountedCards.forEach((el) => {
        if (!el || placed.has(el)) return;
        const b = el._orderBadge;
        if (b && b.parentNode === el) b.remove();
        if (b) el._orderBadge = null;
      });
    }
    // 上移/下移的可用态跟着顺序走：首位不能上移、末位不能下移。
    // 放在这里统一刷 —— _refreshWriteOrder 已覆盖增删卡/连线/拖动/切档全部时机。
    ordered.forEach((c, k) => {
      // 【P0 修复】此处原本漏了 el 空值守卫，而上面那个循环有。结果：写入档一旦有卡片被
      // 视口剔除（el === null），本函数即抛异常；ViewportCuller 在剔除变化后无 try/catch 调用它，
      // 异常冲出 updateCulling，致其后的 _applyLod/_perfEnd 被跳过、剔除 pass 半途而废 ——
      // 表现为「卡片建多了就开始跳动闪烁」（卡片少时全在屏不崩，多到开始剔除就每帧崩）。
      // 此前 typewriterFeature 有一处调用被 try/catch 包住，是本崩溃的先兆，今从根上修掉。
      if (!c.el) return;   // 离屏（被剔）卡片无 DOM：跳过，与上面循环同一守卫
      const el = c.el;
      // 【性能】上移/下移按钮同样缓存到卡片上（同徽标：按 parentNode 判定失效）
      let up = el._moveUpBtn;
      if (up && up.parentNode !== el) up = null;
      if (!up) { up = el.querySelector('.tw-card-move-up'); el._moveUpBtn = up; }
      let dn = el._moveDownBtn;
      if (dn && dn.parentNode !== el) dn = null;
      if (!dn) { dn = el.querySelector('.tw-card-move-down'); el._moveDownBtn = dn; }
      const wantUp = (k === 0);
      const wantDn = (k === ordered.length - 1);
      // 【完全幂等】只在值真的变了才写。拖动画布会让卡不断进出视口 → 剔除变化 → 本函数被
      // 高频调用；若无条件全量写 disabled/_tipText，等于每帧对 N 张卡做数百次属性写并触发
      // 样式失效重算，直接表现为拖动画布时的闪烁/卡顿。值未变则零写入。
      // 另外：位置序号没变时连模板字符串都不拼（_tipIdx 标记）—— 原先每卡每次都无条件拼一次。
      if (up) {
        if (up.disabled !== wantUp) up.disabled = wantUp;
        if (up._tipIdx !== k) {
          up._tipIdx = k;
          const tu = wantUp ? '已在最前' : `上移（文章顺序，当前第 ${k + 1} 位）`;
          if (up._tipText !== tu) up._tipText = tu;
        }
      }
      if (dn) {
        if (dn.disabled !== wantDn) dn.disabled = wantDn;
        if (dn._tipIdx !== k) {
          dn._tipIdx = k;
          const td = wantDn ? '已在最后' : `下移（文章顺序，当前第 ${k + 1} 位）`;
          if (dn._tipText !== td) dn._tipText = td;
        }
      }
    });
    ctrl._refreshScreenMeta();   // 右上角「卡片 N · 连线 M」随之刷新
  
  },
  // (was _cardsByReadingOrder)
  cardsByReadingOrder(ctx) {
    const { state, ctrl } = ctx;
    // 【P8】离屏卡已被剔除（不在 DOM），顺序必须改从模型派生：x/y 取模型真值，
    // el 解析自挂载表（离屏卡为 null，但顺序计算不受其影响）。
    if (!ctrl._notes || !ctrl._notes.length) return [];
    // 【顺序一等数据】一律按 seq 排序（真值）；x/y 仅在「尚未升维」的旧数据上作兜底。
    // 缺 seq 者排序到**末尾**（而非 0/最前）：缺 seq 永远是上游漏写，排到第 1 位会把新卡
    // 顶到文章开头、破坏顺序最严重（曾因手写建卡漏 seq 导致新卡徽标显示 1）。排末尾是最小伤害。
    // 正常路径不会有缺 seq：读档必过 WritingDoc.normalize → normalizeSeq 全量补齐。
    return ctrl._notes.map((n) => ({
      el: ctrl._mountedCards ? ctrl._mountedCards.get(n.id) || null : null,
      id: n.id,
      seq: Number.isFinite(n.seq) ? n.seq : Number.MAX_SAFE_INTEGER,
      x: (typeof n.x === 'number') ? n.x : 0,
      y: (typeof n.y === 'number') ? n.y : 0,
    })).sort((a, b) => (a.seq - b.seq) || (a.y - b.y) || (a.x - b.x));
  
  },
  // (was _orderCards)
  orderCards(ctx) {
    const { state, ctrl } = ctx;
    // 【顺序一等数据】文章顺序的真值是 seq，不再由连线/坐标现推。
    // 推导只发生在「升维」那一次（WritingDoc.normalize → normalizeSeq 按 orderIds 冻结：
    // 连线优先 → 回退阅读序），故既有文章的顺序在升维瞬间被完整保留、此后不再漂移。
    // 收益：读取退化为一次按 seq 的排序，剔除/挂载不再触发全量重排 ——
    // 这正是「卡片建多了就跳动闪烁」的根治点（ViewportCuller 每次 cull 变化都会调本函数）。
    return ctrl._cardsByReadingOrder();
  
  },
};