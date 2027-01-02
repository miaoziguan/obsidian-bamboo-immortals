/**
 * TypewriterStore — 画中卷·打字机便签的「单一存储契约」
 *
 * 设计目标（回应一次「传错结构导致便签被清空」的事故）：
 *  1. 存储契约单一来源在此处，功能代码只调 load()/save()，永远不知道底层 JSON 长相；
 *  2. 底层只用通用 KV（storageManager.putSetting/getSetting，透传任意 JSON），
 *     刻意绕开只认数组的专用 putTypewriterNotes —— TS 端不再持有任何结构假设，
 *     从根上杜绝「结构不匹配 → 静默清空」；
 *  3. 自带 schema 校验 + 版本号 + 写前备份 + read-after-write，损坏可感知、可回滚。
 */
// 写作文档 schema 版本：单一真源在 twConfig.WRITING_SCHEMA_VERSION（与 WritingDoc.VERSION 同值）。
import { WRITING_SCHEMA_VERSION } from '../handlers/features/twConfig.js';
import { CanvasViewport } from './CanvasViewport.js';
export const TypewriterStore = {
  KEY_NOTES: 'typewriter:notes',         // 新格式：{ version, notes }
  KEY_CANVAS: 'typewriterCanvas',        // 画布平移偏移（独立 key，绝不混入便签数组）
  KEY_NOTES_BAK: 'typewriter:notes:bak', // 写前备份
  KEY_LINKS: 'typewriter:links',     // 便签连线（独立 key：与便签数组分存，互不影响）
  // 便签多组（与写作/导图同构）：每组独立文件 typewriter-notes/<id>.json + 轻量索引（仅 groups 元信息）放 settings.json
  KEY_NOTES_INDEX: 'typewriter:notes-index',
  // 思维子弹是**独立文档**（与便签彻底分家）：便签只管便签的卡片/位置/连线，
  // 导图只管自己的节点树与视野。两边各自增删改，互不可见 —— 详见 mindmapFeature.js 顶部说明。
  KEY_MINDMAP: 'typewriter:mindmap',
  KEY_MINDMAP_BAK: 'typewriter:mindmap:bak',
  // v1：父子树（parent + 自动布局）—— 已废弃
  // v2：自由子弹（{id,text,x,y}）+ 自由连线（{from,to} 多对多）
  MINDMAP_VERSION: 2,
  // MD可视化写作是**第三份独立文档**（便签 / 写作 / 子弹三者彻底分家）：
  // 便签是随手记的自由画布，写作是有结构的成文草稿 —— 卡片、位置、连线、级别互不可见。
  // 卡片结构与便签同源（同一套 _sanitizeNotes），只是多一个 level 字段。
  // 【存储现状】每组卡片现已存独立文件 typewriter-writing/<id>.json（见 _migrateLegacyWriting / saveWriting）；
  // 下列 KEY_WRITING* 仅用于「首启迁移」旧版整组数据（从 settings.json 搬到独立文件后清空），日常读写不再使用。
  KEY_WRITING: 'typewriter:writing',
  KEY_WRITING_BAK: 'typewriter:writing:bak',
  KEY_WRITING_LINKS: 'typewriter:writing:links',
  KEY_WRITING_CANVAS: 'typewriter:writing:canvas',
  WRITING_VERSION: WRITING_SCHEMA_VERSION,
  // 【性能】写作索引「刷新 updatedAt」的节流窗口(ms)。纯内容保存（拖卡/打字，防抖 350ms 一次）
  // 若每次都刷 updatedAt，就变成每 350ms 一次 settings.json 整文件 read-modify-write，
  // 只为更新时间戳，得不偿失 —— 故只在窗口到期 / 新建组 / current 变化时才写一次索引。
  WRITING_INDEX_THROTTLE: 30000,
  // v1：便签 x/y 存「相对画布宽高的比例」——画布尺寸一变，便签就被按比例甩到视野外。
  // v2：x/y 与画布偏移统一为「绝对 px」，量纲一致，画布缩放不再带偏便签位置。
  VERSION: 2,
  VERSION_RATIO_COORDS: 1,   // 旧版本标记：需按比例→px 迁移

  /**
   * 读取便签 + 画布偏移。
   * 便签优先读新 schema(putSetting)；若不存在，则从旧 typewriter-notes.json 裸数组自动迁移。
   * @returns {{notes: Array, canvasOffset: {x:number,y:number}|null, links: Array}}
   */
  async load() {
    const sm = window.storageManager;
    const result = { notes: [], canvasOffset: null, links: [], version: this.VERSION };
    if (!sm) return result;
    try {
      // 1) 新格式（自管 schema）
      if (typeof sm.getSetting === 'function') {
        const wrapped = await sm.getSetting(this.KEY_NOTES);
        if (wrapped && Array.isArray(wrapped.notes)) {
          result.notes = this._sanitizeNotes(wrapped.notes);
          // 无 version 字段即为最早期数据：x/y 是比例，需迁移
          result.version = Number(wrapped.version) || this.VERSION_RATIO_COORDS;
        } else if (typeof sm.getTypewriterNotes === 'function') {
          // 2) 迁移旧格式：typewriter-notes.json 裸数组
          const legacy = await sm.getTypewriterNotes();
          if (Array.isArray(legacy)) {
            result.notes = this._sanitizeNotes(legacy);
            result.version = this.VERSION_RATIO_COORDS;  // 旧裸数组 = 比例坐标
            // 首次读即迁到新格式，但仍标记为 v1（比例），由功能层按画布尺寸转成 px 后再升 v2
            if (result.notes.length) await this._writeNotes(result.notes, this.VERSION_RATIO_COORDS);
          }
        }
        // 画布偏移（独立 key，缩放与偏移同存）
        const off = await sm.getSetting(this.KEY_CANVAS);
        if (off && (typeof off.x === 'number' || typeof off.y === 'number')) {
          result.canvasOffset = { x: Number(off.x) || 0, y: Number(off.y) || 0, scale: Number(off.scale) || 1 };
        }
        // 连线（独立 key）：存的是 {from,to} 便签 id 对，坐标实时算、不入档
        const links = await sm.getSetting(this.KEY_LINKS);
        if (Array.isArray(links)) result.links = this._sanitizeLinks(links);
      }
    } catch (e) {
      console.warn('[TypewriterStore] 读取失败：', e);
    }
    return result;
  },

  /**
   * 落盘便签 + 画布偏移。带写前备份 + read-after-write 校验。
   * 任何一步失败都只告警、绝不把已有数据静默清空。
   */
  async save(notes, canvasOffset, links) {
    const sm = window.storageManager;
    if (!sm) return;
    try {
      if (Array.isArray(notes)) await this._writeNotes(notes);
      if (canvasOffset) {
        await sm.putSetting(this.KEY_CANVAS, {
          x: Number(canvasOffset.x) || 0,
          y: Number(canvasOffset.y) || 0,
          // 画布缩放比：按文档持久化视口（对齐 Excalidraw 的 scrollX/scrollY/zoom）；
          // 非法值由读取侧（CanvasViewport.clamp）钳制回 1
          scale: Number(canvasOffset.scale) || 1,
        });
      }
      // 连线独立 key：与便签数组分离，连线出错也绝不波及便签
      if (Array.isArray(links)) {
        await sm.putSetting(this.KEY_LINKS, this._sanitizeLinks(links));
      }
    } catch (e) {
      console.warn('[TypewriterStore] 保存失败：', e);
      if (typeof Toast !== 'undefined') Toast.showToast('便签保存失败（离线）', 'warning');
    }
  },

  /**
   * 读取思维子弹文档（独立 key，与便签零耦合）。
   * 只做**形状**净化：v2 是「自由子弹 + 自由连线」，没有任何结构约束；
   * v1（父子树）的 parent 字段原样带出，交给功能层做一次性迁移。
   * @returns {{nodes: Array, links: Array, view: {x:number,y:number}|null, version: number}}
   */
  async loadMindmap() {
    const sm = window.storageManager;
    const result = { nodes: [], links: [], view: null, version: this.MINDMAP_VERSION, style: 0 };
    if (!sm || typeof sm.getSetting !== 'function') return result;
    try {
      const doc = await sm.getSetting(this.KEY_MINDMAP);
      if (doc && Array.isArray(doc.nodes)) {
        result.nodes = this._sanitizeNodes(doc.nodes);
        result.links = this._sanitizeLinks(doc.links);
        result.version = Number(doc.version) || this.MINDMAP_VERSION;
        if (doc.view && (typeof doc.view.x === 'number' || typeof doc.view.y === 'number')) {
          result.view = { x: Number(doc.view.x) || 0, y: Number(doc.view.y) || 0 };
        }
        if (typeof doc.style === 'number') result.style = doc.style;
        // 视口反序列化统一走唯一入口（恢复 scale）
        if (CanvasViewport) result.view = CanvasViewport.viewFromStore(doc.view);
      }
    } catch (e) {
      console.warn('[TypewriterStore] 思维子弹读取失败：', e);
    }
    return result;
  },

  /** 落盘思维子弹文档（写前备份 + 读后校验条数），与便签写入同一套护栏 */
  async saveMindmap(nodes, links, view, style) {
    const sm = window.storageManager;
    if (!sm || typeof sm.putSetting !== 'function') return;
    const clean = this._sanitizeNodes(nodes);
    const wires = this._sanitizeLinks(links);
    try {
      const prev = await sm.getSetting(this.KEY_MINDMAP);
      if (prev !== undefined && prev !== null) await sm.putSetting(this.KEY_MINDMAP_BAK, prev);
    } catch (_) { /* 备份失败不阻断主写入 */ }
    try {
      await sm.putSetting(this.KEY_MINDMAP, {
        version: this.MINDMAP_VERSION,
        nodes: clean,
        links: wires,
        view: CanvasViewport ? CanvasViewport.viewToStore(view) : (view ? { x: Number(view.x) || 0, y: Number(view.y) || 0 } : null),
        style: (typeof style === 'number') ? style : 0,
      });
      const back = await sm.getSetting(this.KEY_MINDMAP);
      if (!back || !Array.isArray(back.nodes) || back.nodes.length !== clean.length) {
        console.warn('[TypewriterStore] 思维子弹 read-after-write 不一致：期望', clean.length,
          '颗，实得', (back && back.nodes) ? back.nodes.length : '非数组');
      }
    } catch (e) {
      console.warn('[TypewriterStore] 思维子弹保存失败：', e);
    }
  },

  // ---- 写作档：多组卡片，每组独立文件 + 轻量索引 ----
  // 设计（回应「单组无上限 + 未来多组」的性能隐患）：
  //  - 索引(仅 groups 元信息 + current)放 settings.json 的 typewriter:writing-index（极小）；
  //  - 每组卡片(重，且无上限)放独立文件 typewriter-writing/<id>.json，保存只重写该组文件，
  //    不再把多组卡片塞进 settings.json 导致每次保存全量重写。
  // 旧版曾把整组塞进 settings.json 的 typewriter:writing，首启自动迁到新结构（见 _migrateLegacyWriting）。
  // 【性能】上次真正写写作索引的时间戳（配合 WRITING_INDEX_THROTTLE，见 saveWriting）
  _writingIdxTs: 0,
  // 【性能】写作索引内存缓存：读走缓存，避免每次保存都把 settings.json 整份读出来 JSON.parse
  //（那份还含便签等其它 key，解析成本随便签数增长）。
  // 所有索引写入都收敛在 _saveWritingIndex 这一出口，故缓存不会失真；
  // 外部整体改写 settings（数据导入/恢复）后需调 invalidateWritingIndex() 丢弃。
  _writingIdxCache: null,
  // 【数据安全】索引「读取失败」标记：与「确实没有索引」严格区分。
  // 二者在返回值上都表现为 null，但语义完全不同——读失败时若照常走「构造空索引并立刻回写」，
  // 磁盘上原有的所有组条目会被只含当前组的新索引整体覆盖（各组数据文件还在，却成了无人引用的
  // 孤儿，UI 里表现为「我的卡片组全没了」）。调用方必须据此跳过索引更新。
  _writingLoadFailed: false,
  _notesIdxCache: null,
  _notesLoadFailed: false,
  // 【数据安全】正文「读取失败」标记：与上面的索引级标记同类，但作用于 **notes/nodes 正文**。
  // 正文读失败时 _loadCardDoc 返回的是空 notes，若照常落盘，就会用空数组覆盖磁盘上的真实数据
  // —— 索引级护栏早已存在（_saveCardDoc 跳过索引更新），但正文这一半此前漏了。
  _writingDocFailed: false,
  _notesDocFailed: false,
  _mindmapDocFailed: false,
  // 【P0】导图索引读失败标记（notes/write 有 _xxxLoadFailed，导图此前漏配 → 读失败被吞成
  // 「不存在」，误触发首启迁移把空文档写进 default 组文件）。与 _idxFailWarned 同生命周期。
  _mindmapIdxLoadFailed: false,

  /** 【P0 配套】索引失联的用户可见提示（去重）：自动保存/组管理可能高频命中，Toast 只报一次，
   *  任意索引读成功后复位（_loadWritingIndex/_loadNotesIndex/ensureMindmapIndex 的成功分支）。 */
  _idxFailWarned: null,
  _toastIndexFailOnce() {
    if (this._idxFailWarned) return;
    this._idxFailWarned = true;
    try {
      if (typeof Toast !== 'undefined' && Toast.showToast) {
        Toast.showToast('组索引暂不可读，已暂停读写以防写错组；恢复后会自动继续', 'warning');
      }
    } catch (_) { /* 忽略 */ }
  },

  /** 【P1-2 配套】降级路径多组拒写的用户提示（去重） */
  _legacyWarned: null,
  _toastLegacyOnce() {
    if (this._legacyWarned) return;
    this._legacyWarned = true;
    try {
      if (typeof Toast !== 'undefined' && Toast.showToast) {
        Toast.showToast('宿主版本过旧：多个组的内容暂无法安全保存，请升级 Obsidian 后重载插件', 'warning');
      }
    } catch (_) { /* 忽略 */ }
  },

  async _loadWritingIndex() {
    if (this._writingIdxCache) { this._writingLoadFailed = false; this._idxFailWarned = null; return this._writingIdxCache; }
    const sm = window.storageManager;
    if (!sm || typeof sm.getSetting !== 'function') return null;
    try {
      const raw = await sm.getSetting('typewriter:writing-index');
      this._writingLoadFailed = false;
      this._idxFailWarned = null;
      if (raw && typeof raw === 'object' && raw.groups) {
        this._writingIdxCache = raw;
        return raw;
      }
    } catch (_) { this._writingLoadFailed = true; }
    return null;
  },
  async _saveWritingIndex(idx) {
    // 【P0·防孤儿化】索引失联期间的占位索引（_degraded）绝不落盘：否则「只含 default」的
    // 占位会覆盖磁盘上全部组条目，各组文件成为无人引用的孤儿（UI 表现为组全没了）。
    if (idx && idx._degraded) {
      console.error('[TypewriterStore] 组索引读取失败期间拒绝写回（防孤儿化）');
      this._toastIndexFailOnce();
      return false;
    }
    this._writingIdxCache = idx || null;
    const sm = window.storageManager;
    if (!sm || typeof sm.putSetting !== 'function') return;
    try { await sm.putSetting('typewriter:writing-index', idx); } catch (_) { /* 忽略 */ }
  },
  /** 丢弃写作索引缓存：数据导入/恢复或卸载重挂后调用，下次读取重新落库读取 */
  invalidateWritingIndex() {
    this._writingIdxCache = null;
    this._writingIdxTs = 0;
    this._writingLoadFailed = false;
    this._notesIdxCache = null;
    this._notesLoadFailed = false;
    // 正文级失败标记一并复位：重挂载后应允许重新读取、并在读成功后解除落盘封锁
    this._writingDocFailed = false;
    this._notesDocFailed = false;
    this._mindmapDocFailed = false;
  },
  async _writingCurrentId() {
    const idx = await this._loadWritingIndex();
    // 【P0·防跨组覆盖】索引失联时 current 未知：返回 null 让 _saveCardDoc/_loadCardDoc 拒读写。
    // 绝不能回落 'default' —— 否则当前组内容会被写进 default 组文件，真实数据被覆盖。
    if (this._writingLoadFailed) return null;
    return (idx && typeof idx.current === 'string' && idx.current) ? idx.current : 'default';
  },
  /** 首启迁移：把旧版 settings.json 里的整组写作数据搬进独立文件 + 索引（仅一次） */
  async _migrateLegacyWriting() {
    const sm = window.storageManager;
    if (!sm || typeof sm.getSetting !== 'function') return false;
    let legacy = null;
    try { const raw = await sm.getSetting(this.KEY_WRITING); if (raw && Array.isArray(raw.notes)) legacy = raw; } catch (_) {}
    if (!legacy) return false;   // 无旧数据 → 无需迁移（首次使用）
    const notes = this._sanitizeNotes(legacy.notes);
    let links = [];
    try { const lk = await sm.getSetting(this.KEY_WRITING_LINKS); if (Array.isArray(lk)) links = this._sanitizeLinks(lk); } catch (_) {}
    let canvasOffset = null;
    try {
      const off = await sm.getSetting(this.KEY_WRITING_CANVAS);
      if (off && (typeof off.x === 'number' || typeof off.y === 'number')) canvasOffset = { x: Number(off.x) || 0, y: Number(off.y) || 0 };
    } catch (_) {}
    const id = 'default';
    let moved = false;
    if (sm.putTypewriterWritingDoc) {
      // 【防数据回滚】与便签迁移同原则：只在目标组文件尚不存在时才写。
      // 索引丢失会让迁移重跑，无条件覆盖会把已积累的 default 组内容回滚成迁移前旧快照。
      let exists = false;
      if (typeof sm.getTypewriterWritingDoc === 'function') {
        try { exists = !!(await sm.getTypewriterWritingDoc(id)); } catch (_) { exists = false; }
      }
      if (!exists) {
        try {
          await sm.putTypewriterWritingDoc(id, { version: this.WRITING_VERSION, notes, links, canvasOffset });
          moved = true;
        } catch (e) { console.warn('[TypewriterStore] 旧写作数据迁移写文件失败，保留旧 key 不清理：', e); }
      } else {
        moved = true;
      }
    }
    // 【修复】只有确认已落到独立文件才建索引并清旧 key；
    // 否则会「新位置没写成功 + 旧数据被清空」→ 静默丢数据（下次进来会重试迁移）。
    if (!moved) return false;
    await this._saveWritingIndex({ version: 1, current: id, groups: { [id]: { id, title: '未命名草稿', updatedAt: Date.now() } } });
    // 清掉旧 key：置 null 即不再被读取，亦不再占用 settings.json 体积
    try { await sm.putSetting(this.KEY_WRITING, null); await sm.putSetting(this.KEY_WRITING_LINKS, null); await sm.putSetting(this.KEY_WRITING_CANVAS, null); } catch (_) {}
    return true;
  },

  /**
   * 读取MD可视化写作文档（按组独立文件，与便签零耦合）。
   * 卡片结构与便签同源，故直接复用 _sanitizeNotes；level 字段原样带出。
   * @param {string} [id] 组 id，省略则用当前组（索引.current，缺省 'default'）。
   * @returns {{notes: Array, canvasOffset: {x:number,y:number}|null, links: Array, version: number}}
   */
  // ---- 卡片档（写作/便签）收敛：write 与 notes 仅「桥方法名 / version / 索引 / 缺省标题」不同，
  // 由 _docDesc 描述符参数化，共用 _saveCardDoc/_loadCardDoc，杜绝「改一档漏一档」（正是几何不一致类 bug 的根因）。
  // 思维导图数据模型不同（nodes/links/view/style），单走 saveMindmap/loadMindmap，不在此收敛。
  _docDesc(kind) {
    const write = kind === 'write';
    return {
      kind: write ? 'write' : 'notes',
      version: write ? this.WRITING_VERSION : this.VERSION,
      putBridge: write ? 'putTypewriterWritingDoc' : 'putTypewriterNotesDoc',
      getBridge: write ? 'getTypewriterWritingDoc' : 'getTypewriterNotesDoc',
      legacyFallback: !write,                         // 便签档：桥不可用退化回旧单文档 key（写作档不退化，仅告警）
      newTitle: write ? '未命名草稿' : '未命名便签',
      extraGroupFields: write ? { notePath: null } : {},
      currentId: () => (write ? this._writingCurrentId() : this._notesCurrentId()),
      loadIndex: () => (write ? this._loadWritingIndex() : this._loadNotesIndex()),
      // 上一次 loadIndex 是否「读取失败」（而非索引不存在）。失败时调用方必须跳过索引更新。
      loadFailed: () => (write ? !!this._writingLoadFailed : !!this._notesLoadFailed),
      // 正文读失败标记（同上，但作用于 notes）：读失败后必须阻断落盘，防空数组覆盖真实数据。
      docFailed: () => (write ? !!this._writingDocFailed : !!this._notesDocFailed),
      markDocFailed: (v) => { if (write) this._writingDocFailed = !!v; else this._notesDocFailed = !!v; },
      saveIndex: (i) => (write ? this._saveWritingIndex(i) : this._saveNotesIndex(i)),
      getIdxTs: () => (write ? this._writingIdxTs : this._notesIdxTs),
      setIdxTs: (n) => { if (write) this._writingIdxTs = n; else this._notesIdxTs = n; },
      migrate: () => (write ? this._migrateLegacyWriting() : this._migrateLegacyNotes()),
    };
  },
  // kind 只支持 'write' / 'notes'（卡片档）。思维导图数据模型不同（nodes/links/view/style），
  // 单独走 saveMindmapGroupDoc / loadMindmapGroupDoc（见 handlers/features/mindmapFeature.js）。
  // 历史上这里有两个 `kind === 'mindmap'` 分支：参数按卡片档顺序传（canvasOffset→links、
  // links→view、id→style），接线即写坏导图视野与样式；且全仓无调用方（ModeController /
  // PersistenceCoordinator 只传 write|notes），已移除。
  async saveDoc(kind, notes, canvasOffset, links, id) {
    return this._saveCardDoc(this._docDesc(kind), notes, canvasOffset, links, id);
  },
  async loadDoc(kind, id) {
    return this._loadCardDoc(this._docDesc(kind), id);
  },
  /** 上一次「读正文」是否失败（档位：write / notes / mindmap）。
   *  读失败 ≠ 空档：此时模型是空的，落盘已由本模块自身阻断（_saveCardDoc / saveMindmapGroupDoc），
   *  调用方据此给用户可见提示，并避免把「读失败」误当成「这个档本来就是空的」。 */
  docLoadFailed(kind) {
    if (kind === 'mindmap') return !!this._mindmapDocFailed;
    const desc = this._docDesc(kind);
    return !!(desc.docFailed && desc.docFailed());
  },
  /** 组文档成功落盘后的失效订阅：画廊缩略图缓存按组精确标脏，
   *  避免搜索每次按键都把所有组重读一遍。返回退订函数供 unmount 对称摘除。 */
  onDocSaved(cb) {
    if (typeof cb !== 'function') return () => {};
    if (!this._docSavedHooks) this._docSavedHooks = new Set();
    this._docSavedHooks.add(cb);
    return () => { if (this._docSavedHooks) this._docSavedHooks.delete(cb); };
  },
  _emitDocSaved(kind, id) {
    if (!this._docSavedHooks || !id) return;
    for (const cb of this._docSavedHooks) {
      try { cb(kind, id); } catch (_) { /* 单个订阅者失败不阻断落盘 */ }
    }
  },
  async _saveCardDoc(desc, notes, canvasOffset, links, id) {
    const sm = window.storageManager;
    if (!sm || typeof sm.putSetting !== 'function') return;
    const gid = id || (await desc.currentId());
    // 【P0·防跨组覆盖】索引失联 → 当前组 id 未知：宁可不写，也不能把内容写进 default 覆盖真实数据。
    if (!gid) {
      console.error('[TypewriterStore] 组索引读取失败，跳过本次落盘以防写错组：', desc.getBridge);
      this._toastIndexFailOnce();
      return;
    }
    // 【数据安全】上一次「读正文」失败：磁盘真实内容未知（读失败时模型是空数组），
    // 此时落盘等于用空内容覆盖真实数据。成功读取后由 _loadCardDoc 自动解除封锁。
    if (desc.docFailed && desc.docFailed()) {
      console.error('[TypewriterStore] 上次读取失败，跳过本次落盘以防覆盖真实数据：', desc.getBridge);
      return;
    }
    const clean = this._sanitizeNotes(notes);
    const wires = this._sanitizeLinks(links);
    const doc = { version: desc.version, notes: clean, links: wires, canvasOffset };
    let wroteDoc = false;
    let writeFailed = null;
    if (sm[desc.putBridge]) {
      try { await sm[desc.putBridge](gid, doc); wroteDoc = true; this._emitDocSaved(desc.kind, gid); }
      catch (e) { writeFailed = e; console.warn('[TypewriterStore] 卡片档写入失败：', e); }
    } else {
      // 【防静默丢数据】宿主未提供该桥（webapp 版本新于宿主 / 宿主较旧）时，
      // 原先连一行 warn 都没有就正常返回，调用方以为「已保存」，实际每次落盘都是空操作。
      console.error('[TypewriterStore] 卡片档写入桥缺失，本次未落盘：', desc.putBridge);
      if (typeof Toast !== 'undefined' && Toast.showToast) Toast.showToast('卡片档保存失败（宿主桥缺失）', 'warning');
    }
    // 【绝不降级到旧 key】桥存在、但写入被拒或失败（含「读取失败已暂停落盘」「拒绝写空内容」）：
    // 直接向上抛。旧 fallback 的定位只服务「宿主没有这个桥」（webapp 比宿主新 / 宿主过旧），
    // 若把「写入失败」也一并降级，就会把本组数据塞进 typewriter:notes 这套另一格式的旧单文档里 ——
    // 用户下次仍读新文件、仍是空的，表现为「数据丢了」，而没人知道它躺在旧 key 里。
    if (writeFailed) throw writeFailed;
    let fellBack = false;
    if (!wroteDoc && desc.legacyFallback) {
      // 【P1-2】降级桶（旧 key）只有一份，多组会把彼此覆盖：A 组保存后切到 B 组，
      // B 组的 persistDoc 又把 B 内容写进同一份旧 key → 索引里组列表齐全，
      // 每组读到的却都是「最后一次保存的组」，静默串组。
      // 故仅当「当前组是唯一/default 组」才允许降级写；多组时跳过并提示宿主过旧。
      const idxForFallback = await desc.loadIndex().then((v) => v).catch(() => null);
      const groupCount = (idxForFallback && idxForFallback.groups) ? Object.keys(idxForFallback.groups).length : 0;
      const singleGroup = !idxForFallback || groupCount <= 1 || gid === 'default';
      if (!singleGroup) {
        console.error('[TypewriterStore] 宿主缺少组文档桥，且已存在 ' + groupCount + ' 个组：跳过降级写入以防多组互相覆盖（请升级 Obsidian/插件后重试）');
        this._toastLegacyOnce();
        return false;
      }
      try {
        await this._writeNotes(clean, desc.version);
        if (canvasOffset) await sm.putSetting(this.KEY_CANVAS, { x: Number(canvasOffset.x) || 0, y: Number(canvasOffset.y) || 0, scale: Number(canvasOffset.scale) || 1 });
        if (Array.isArray(wires)) await sm.putSetting(this.KEY_LINKS, wires);
        wroteDoc = true;
        fellBack = true;
        this._emitDocSaved(desc.kind, gid);
      } catch (e) { console.warn('[TypewriterStore] 卡片档降级写入失败：', e); }
    }
    // 【P1-2 配套】降级写入期间（数据躺在旧 key）不建/不更新索引：索引一旦建立，
    // 宿主升级后 loadDoc 走桥读到 null（组文件从未写过）→ legacy 兜底被跳过 → 旧数据不可达。
    if (fellBack) {
      console.error('[TypewriterStore] 降级写入期间跳过索引更新（数据在旧 key，建索引会让升级后数据不可达）');
      return wroteDoc;
    }
    // 索引更新：先读一次，「读取失败」与「索引不存在」必须分开处理。
    // 失败时（离线 / vault 只读 / 宿主异常）若照常走 `|| 空索引` 分支，
    // 会用「只含当前组」的新索引覆盖磁盘上原有的全部组条目——各组数据文件还在，
    // 却成了无人引用的孤儿，UI 里表现为「我的卡片组全没了」。故直接跳过本次索引更新。
    const idx = await desc.loadIndex();
    if (desc.loadFailed()) return wroteDoc;
    try {
      const target = idx || { version: 1, current: gid, groups: {} };
      target.groups = target.groups || {};
      const isNew = !target.groups[gid];
      if (isNew) target.groups[gid] = Object.assign({ id: gid, title: desc.newTitle, updatedAt: Date.now() }, desc.extraGroupFields);
      const curChanged = target.current !== gid;
      const now = Date.now();
      if (isNew || curChanged || (now - (desc.getIdxTs() || 0)) > this.WRITING_INDEX_THROTTLE) {
        target.current = gid;
        target.groups[gid].updatedAt = now;
        await desc.saveIndex(target);
        desc.setIdxTs(now);
      }
    } catch (_) { /* 索引失败不阻断主写入 */ }
    return wroteDoc;
  },
  async _loadCardDoc(desc, id) {
    const sm = window.storageManager;
    const result = { notes: [], canvasOffset: null, links: [], version: desc.version };
    if (!sm || typeof sm.getSetting !== 'function') return result;
    const gid = id || (await desc.currentId());
    // 【P0】索引失联时「当前组」语义未知：返回空模型（写路径同样被拒），绝不误读 default 组内容
    if (!gid) return result;
    // 只有「明确没有索引」才跑首启迁移；读失败时跳过——此时无从判断该不该迁移，
    // 盲目迁移可能在下一次读取恢复后与目标文档打架（迁移本身已加存在性护栏，此处再省一次往返）。
    const idx0 = id ? {} : await desc.loadIndex();
    if (!id && !idx0 && !desc.loadFailed()) await desc.migrate();
    let doc = null;
    if (sm[desc.getBridge]) {
      try { doc = await sm[desc.getBridge](gid); }
      catch (_) { doc = null; desc.markDocFailed(true); }   // 读失败 ≠ 空档：置位以阻断后续落盘
    }
    if (doc && Array.isArray(doc.notes)) {
      desc.markDocFailed(false);   // 读成功：解除落盘封锁
      result.notes = this._sanitizeNotes(doc.notes);
      result.version = Number(doc.version) || desc.version;
      if (doc.canvasOffset && (typeof doc.canvasOffset.x === 'number' || typeof doc.canvasOffset.y === 'number')) {
        result.canvasOffset = { x: Number(doc.canvasOffset.x) || 0, y: Number(doc.canvasOffset.y) || 0, scale: Number(doc.canvasOffset.scale) || 1 };
      }
      result.links = Array.isArray(doc.links) ? this._sanitizeLinks(doc.links) : [];
      return result;
    }
    if (desc.legacyFallback && !sm[desc.getBridge]) {
      const legacy = await this.load();
      result.notes = legacy.notes;
      result.canvasOffset = legacy.canvasOffset;
      result.links = legacy.links;
      result.version = legacy.version;
    }
    return result;
  },


  /** 落盘MD可视化写作文档（每组独立文件 + 轻量索引，与便签零耦合）。
   *  只重写该组文件，绝不波及 settings.json 里的其他组 / 便签；索引仅更新轻量元信息。
   *  @param {Array} notes  @param {{x:number,y:number}} canvasOffset  @param {Array} links  @param {string} [id] 组 id（省略=当前组） */
  async saveWriting(notes, canvasOffset, links, id) {
    return this._saveCardDoc(this._docDesc('write'), notes, canvasOffset, links, id);
  },

  /** 净化子弹：逐条过滤非法项，绝不整体清空（与便签同一条原则）。
   *  正常只有 {id,text,x,y}；parent 是 v1 遗留字段，仅在迁移时透传，迁移后不再写入。 */
  _sanitizeNodes(nodes) {
    if (!Array.isArray(nodes)) return [];
    const out = [];
    nodes.forEach((n) => {
      if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id) return;
      const item = {
        id: n.id,
        text: typeof n.text === 'string' ? n.text : '',
        x: Number.isFinite(n.x) ? n.x : 0,
        y: Number.isFinite(n.y) ? n.y : 0,
        color: typeof n.color === 'string' ? n.color : '',   // 每颗子弹可单独着色（'' = 默认），写/读都会过此净化，勿漏
        note: typeof n.note === 'string' ? n.note : '',      // 备注：不显示在画布，导出时作为缩进引用；写/读同过此净化
      };
      if (typeof n.parent === 'string' && n.parent) item.parent = n.parent;   // v1 → v2 迁移通道
      out.push(item);
    });
    return out;
  },

  /** 写入便签：写前备份上一版 + 写新格式 + 读后校验
   *  @param {number} [version] 显式指定版本号（迁移旧数据时传 VERSION_RATIO_COORDS） */
  async _writeNotes(notes, version) {
    const sm = window.storageManager;
    const clean = this._sanitizeNotes(notes);
    const payload = { version: version || this.VERSION, notes: clean };
    // 写前备份（保留上一版，损坏可回滚）
    try {
      const prev = await sm.getSetting(this.KEY_NOTES);
      if (prev !== undefined && prev !== null) await sm.putSetting(this.KEY_NOTES_BAK, prev);
    } catch (_) { /* 备份失败不阻断主写入 */ }
    await sm.putSetting(this.KEY_NOTES, payload);
    // read-after-write：写后读回比对条数，不一致即告警（不静默吞掉）
    try {
      const back = await sm.getSetting(this.KEY_NOTES);
      if (!back || !Array.isArray(back.notes) || back.notes.length !== clean.length) {
        console.warn('[TypewriterStore] read-after-write 不一致：期望', clean.length,
          '条，实得', (back && back.notes) ? back.notes.length : '非数组');
      }
    } catch (_) { /* 校验失败仅告警 */ }
  },

  /**
   * 净化便签数组：仅保留结构合法的项（含 string 类型 id），绝不整体清空。
   * 即便混入脏数据也逐条过滤，而非把整个数组扔掉。
   */
  _sanitizeNotes(notes) {
    if (!Array.isArray(notes)) return [];
    return notes.filter((n) => n && typeof n === 'object' && typeof n.id === 'string');
  },

  /** 净化连线数组：只保留 from/to 均为 string 的合法项；非法项逐条丢弃而非整体清空 */
  _sanitizeLinks(links) {
    if (!Array.isArray(links)) return [];
    return links.filter((l) => l && typeof l === 'object'
      && typeof l.from === 'string' && typeof l.to === 'string');
  },

  // ---- 写作档：分组（多份卡片组，每份独立文件）管理 ----
  // 索引(轻量)放 settings.json；分组切换 = 换当前组 id。以下方法供 UI 调用。
  async ensureWritingIndex() {
    // _degraded 标记「这是读失败降级的内存占位」：_saveWritingIndex 会拒绝写回它（防孤儿化）
    const placeholder = () => ({ version: 1, current: 'default', groups: { default: { id: 'default', title: '未命名草稿', updatedAt: Date.now(), notePath: null } }, _degraded: true });
    let idx = await this._loadWritingIndex();
    // 【数据安全】读失败 ≠ 没有索引。此时若照常回写「只含 default 的空索引」，
    // 会把磁盘上全部写作组条目覆盖掉（各组数据文件还在，却成了无人引用的孤儿，
    // UI 里表现为「我的卡片组全没了」）。故返回内存占位索引供 UI 渲染，但绝不落盘。
    if (this._writingLoadFailed) return placeholder();
    if (!idx) {
      idx = { version: 1, current: 'default', groups: { default: { id: 'default', title: '未命名草稿', updatedAt: Date.now(), notePath: null } } };
      await this._saveWritingIndex(idx);
    }
    return idx;
  },
  /** 列出全部写作卡片组（按更新时间倒序），供切换面板渲染 */
  async listWritingGroups() {
    const idx = await this.ensureWritingIndex();
    return Object.keys(idx.groups)
      .map((id) => idx.groups[id])
      .map((g) => ({ id: g.id, title: (g && g.title) || '未命名草稿', updatedAt: (g && g.updatedAt) || 0, notePath: (g && g.notePath) || null }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  },
  /** 当前所在的写作卡片组 {id, title}（无索引时退回 default） */
  async getCurrentWritingGroup() {
    const idx = await this.ensureWritingIndex();
    const id = (idx.current && idx.groups[idx.current]) ? idx.current : 'default';
    const g = idx.groups[id] || { id, title: '未命名草稿', notePath: null };
    return { id, title: g.title || '未命名草稿', notePath: g.notePath || null };
  },
  /** 新建一个空白写作卡片组，并设为当前组；返回 {id, title}
   *  notePath 只做溯源（组来自哪篇笔记，删组时可提示），**不是同步钩子** ——
   *  导入是快照，不做重新导入/覆盖。 */
  async createWritingGroup(title, notePath) {
    const idx = await this.ensureWritingIndex();
    const id = 'doc-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const cleanTitle = (title && String(title).trim()) || '未命名草稿';
    idx.groups[id] = {
      id, title: cleanTitle, updatedAt: Date.now(), notePath: notePath || null,
    };
    idx.current = id;
    await this._saveWritingIndex(idx);
    return { id, title: cleanTitle };
  },
  /** 重命名某组（空名退回原值） */
  async renameWritingGroup(id, title) {
    const idx = await this.ensureWritingIndex();
    if (!idx.groups[id]) return;
    const v = (title && String(title).trim());
    if (v) idx.groups[id].title = v;
    idx.groups[id].updatedAt = Date.now();
    await this._saveWritingIndex(idx);
  },
  /** 切换当前组（不载入画布，载入由调用方负责） */
  async setWritingCurrent(id) {
    const idx = await this.ensureWritingIndex();
    if (!idx.groups[id]) return;
    idx.current = id;
    await this._saveWritingIndex(idx);
  },
  /** 删除一个写作卡片组：从索引移除 + 删其卡片数据文件；若删的是当前组则退回剩余首组（无剩余则重建 default）。
   *  @returns {Promise<{ok:boolean, id:string, notePath:?string, current:string}>} current 为删除后应载入的组 */
  async deleteWritingGroup(id) {
    const idx = await this.ensureWritingIndex();
    if (!idx.groups[id]) return { ok: false, id, notePath: null, current: (await this._writingCurrentId()) };
    const notePath = idx.groups[id].notePath || null;
    delete idx.groups[id];
    const remaining = Object.keys(idx.groups);
    if (idx.current === id) {
      if (remaining.length === 0) {
        const nid = 'default';
        idx.groups[nid] = { id: nid, title: '未命名草稿', updatedAt: Date.now(), notePath: null };
        idx.current = nid;
      } else {
        idx.current = remaining[0];
      }
    }
    await this._saveWritingIndex(idx);
    // 删该组卡片数据文件（scoped 到 typewriter-writing，安全）
    const sm = window.storageManager;
    try { if (sm && typeof sm.deleteTypewriterWritingDoc === 'function') await sm.deleteTypewriterWritingDoc(id); } catch (_) { /* 忽略 */ }
    return { ok: true, id, notePath, current: idx.current };
  },

  // ---- 便签：分组（多份便签组，每份独立文件）管理 ----
  // 与写作/导图同构：索引(轻量)放 settings.json 的 typewriter:notes-index；每组便签(重，无上限)放独立文件
  // typewriter-notes/<id>.json，保存只重写该组文件，不撑大 settings.json。
  // 旧版单文档(typewriter:notes / typewriterCanvas / typewriter:links)首启自动迁到 default 组文件（见 _migrateLegacyNotes）。
  // 与写作档索引对称：加内存缓存，避免每次保存都把 settings.json 整份读出来 JSON.parse
  //（那份还含便签等其它 key，解析成本随数据量增长）。写入同样收敛在 _saveNotesIndex 单一出口。
  async _loadNotesIndex() {
    if (this._notesIdxCache) { this._notesLoadFailed = false; this._idxFailWarned = null; return this._notesIdxCache; }
    const sm = window.storageManager;
    if (!sm || typeof sm.getSetting !== 'function') return null;
    try {
      const raw = await sm.getSetting(this.KEY_NOTES_INDEX);
      this._notesLoadFailed = false;
      this._idxFailWarned = null;
      if (raw && typeof raw === 'object' && raw.groups) {
        this._notesIdxCache = raw;
        return raw;
      }
    } catch (_) { this._notesLoadFailed = true; }
    return null;
  },
  async _saveNotesIndex(idx) {
    // 【P0·防孤儿化】与 _saveWritingIndex 同口径：degraded 占位绝不落盘。
    if (idx && idx._degraded) {
      console.error('[TypewriterStore] 组索引读取失败期间拒绝写回（防孤儿化）');
      this._toastIndexFailOnce();
      return false;
    }
    this._notesIdxCache = idx || null;
    const sm = window.storageManager;
    if (!sm || typeof sm.putSetting !== 'function') return;
    try { await sm.putSetting(this.KEY_NOTES_INDEX, idx); } catch (_) { /* 忽略 */ }
  },
  async _notesCurrentId() {
    const idx = await this._loadNotesIndex();
    // 【P0·防跨组覆盖】与 _writingCurrentId 同口径：索引失联不猜 default。
    if (this._notesLoadFailed) return null;
    return (idx && typeof idx.current === 'string' && idx.current) ? idx.current : 'default';
  },
  async ensureNotesIndex() {
    // _degraded 标记与 ensureWritingIndex 同口径：读失败占位绝不写回（防孤儿化）
    const placeholder = () => ({ version: 1, current: 'default', groups: { default: { id: 'default', title: '未命名便签', updatedAt: Date.now() } }, _degraded: true });
    let idx = await this._loadNotesIndex();
    // 与 ensureWritingIndex 同原则：读失败 ≠ 没有索引，返回内存占位索引、绝不落盘。
    if (this._notesLoadFailed) return placeholder();
    if (!idx) {
      idx = { version: 1, current: 'default', groups: { default: { id: 'default', title: '未命名便签', updatedAt: Date.now() } } };
      await this._saveNotesIndex(idx);
    }
    return idx;
  },
  /** 读取上次退出时的档位（notes/write/mindmap），缺省便签。 */
  async getMode() {
    const sm = window.storageManager;
    if (!sm || typeof sm.getSetting !== 'function') return 'notes';
    try {
      const m = await sm.getSetting('typewriter:mode');
      return (m === 'write' || m === 'mindmap') ? m : 'notes';
    } catch (_) { return 'notes'; }
  },
  /** 记录当前档位，下次启动恢复。best-effort：失败静默，不影响切换本身。 */
  async setMode(mode) {
    const sm = window.storageManager;
    if (!sm || typeof sm.putSetting !== 'function') return;
    try { await sm.putSetting('typewriter:mode', mode); } catch (_) { /* 忽略 */ }
  },
  /** 首启迁移：把旧版单文档便签搬进 default 组独立文件 + 索引（仅一次）。
   *  与写作(_migrateLegacyWriting)同原则：只有确认落盘到独立文件才建索引并清旧 key，否则保留旧数据。 */
  async _migrateLegacyNotes() {
    const sm = window.storageManager;
    if (!sm || typeof sm.getSetting !== 'function') return false;
    let notes = [];
    let links = [];
    let canvasOffset = null;
    let version = this.VERSION_RATIO_COORDS;   // 旧数据默认可疑为比例坐标
    // 读取旧数据的每一步都必须容错：宿主 _send 走 postMessage，超时/错误会 reject。
    // 原先这几处是裸 await，一次异常就会冲穿 restore()（其 _restored 已提前置位），
    // 导致本次会话便签画布永久空白、只能刷新页面。
    // 1) 新格式 KEY_NOTES（{version, notes}）
    try {
      const wrapped = await sm.getSetting(this.KEY_NOTES);
      if (wrapped && Array.isArray(wrapped.notes)) {
        notes = this._sanitizeNotes(wrapped.notes);
        version = Number(wrapped.version) || this.VERSION_RATIO_COORDS;
        try {
          const lk = await sm.getSetting(this.KEY_LINKS);
          if (Array.isArray(lk)) links = this._sanitizeLinks(lk);
        } catch (_) { /* 连线读失败不影响便签本体迁移 */ }
        try {
          const off = await sm.getSetting(this.KEY_CANVAS);
          if (off && (typeof off.x === 'number' || typeof off.y === 'number')) {
            canvasOffset = { x: Number(off.x) || 0, y: Number(off.y) || 0, scale: Number(off.scale) || 1 };
          }
        } catch (_) { /* 偏移读失败同上 */ }
      } else if (typeof sm.getTypewriterNotes === 'function') {
        // 2) 更早的裸数组 typewriter-notes.json
        const legacy = await sm.getTypewriterNotes();
        if (Array.isArray(legacy)) {
          notes = this._sanitizeNotes(legacy);
          version = this.VERSION_RATIO_COORDS;   // 裸数组 = 比例坐标
        }
      }
    } catch (e) {
      console.warn('[TypewriterStore] 旧便签读取失败，本次跳过迁移：', e);
      return false;
    }
    if (!notes.length && !links.length) return false;   // 无旧数据 → 无需迁移
    const id = 'default';
    let moved = false;
    if (sm.putTypewriterNotesDoc) {
      // 【防数据回滚】迁移只在「目标组文件尚不存在」时才写。
      // 旧裸数组文件 typewriter-notes.json 迁移后从未被删除，若索引因故丢失导致迁移重跑，
      // 无条件覆盖会把已积累的 default 组内容回滚到迁移前的旧快照 —— 不可逆地丢数据。
      // 目标文件已存在说明迁移早就成功过，此处只补索引 + 清旧 key 即可。
      let exists = false;
      if (typeof sm.getTypewriterNotesDoc === 'function') {
        try { exists = !!(await sm.getTypewriterNotesDoc(id)); } catch (_) { exists = false; }
      }
      if (!exists) {
        try {
          await sm.putTypewriterNotesDoc(id, { version, notes, links, canvasOffset });
          moved = true;
        } catch (e) { console.warn('[TypewriterStore] 旧便签迁移写文件失败，保留旧 key 不清理：', e); }
      } else {
        moved = true;
      }
    }
    if (!moved) return false;   // 桥不可用：保留旧 key，下次重试
    await this._saveNotesIndex({ version: 1, current: id, groups: { [id]: { id, title: '未命名便签', updatedAt: Date.now() } } });
    // 只有确认落盘成功才清旧 key（避免静默丢数据）
    try { await sm.putSetting(this.KEY_NOTES, null); await sm.putSetting(this.KEY_LINKS, null); await sm.putSetting(this.KEY_CANVAS, null); } catch (_) {}
    return true;
  },
  /** 读取便签组文档（按组独立文件，多组同构）。
   *  @param {string} [id] 组 id，省略则用当前组（索引.current，缺省 'default'）。
   *  @returns {{notes: Array, canvasOffset: {x:number,y:number}|null, links: Array, version: number}} */
  async loadNotes(id) {
    return this._loadCardDoc(this._docDesc('notes'), id);
  },
  async listNotesGroups() {
    const idx = await this.ensureNotesIndex();
    return Object.keys(idx.groups)
      .map((id) => idx.groups[id])
      .map((g) => ({ id: g.id, title: (g && g.title) || '未命名便签', updatedAt: (g && g.updatedAt) || 0 }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  },
  async getCurrentNotesGroup() {
    const idx = await this.ensureNotesIndex();
    const id = (idx.current && idx.groups[idx.current]) ? idx.current : 'default';
    const g = idx.groups[id] || { id, title: '未命名便签' };
    return { id, title: g.title || '未命名便签' };
  },
  async createNotesGroup(title) {
    const idx = await this.ensureNotesIndex();
    const id = 'note-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const cleanTitle = (title && String(title).trim()) || '未命名便签';
    idx.groups[id] = { id, title: cleanTitle, updatedAt: Date.now() };
    idx.current = id;
    await this._saveNotesIndex(idx);
    return { id, title: cleanTitle };
  },
  async renameNotesGroup(id, title) {
    const idx = await this.ensureNotesIndex();
    if (!idx.groups[id]) return;
    const v = (title && String(title).trim());
    if (v) idx.groups[id].title = v;
    idx.groups[id].updatedAt = Date.now();
    await this._saveNotesIndex(idx);
  },
  async setNotesCurrent(id) {
    const idx = await this.ensureNotesIndex();
    if (!idx.groups[id]) return;
    idx.current = id;
    await this._saveNotesIndex(idx);
  },
  /** 删除一个便签组：从索引移除 + 删其文档文件；若删当前组则退回剩余首组（无剩余则重建 default）。 */
  async deleteNotesGroup(id) {
    const idx = await this.ensureNotesIndex();
    if (!idx.groups[id]) return { ok: false, id, current: (await this._notesCurrentId()) };
    delete idx.groups[id];
    const remaining = Object.keys(idx.groups);
    if (idx.current === id) {
      if (remaining.length === 0) {
        const nid = 'default';
        idx.groups[nid] = { id: nid, title: '未命名便签', updatedAt: Date.now() };
        idx.current = nid;
      } else {
        idx.current = remaining[0];
      }
    }
    await this._saveNotesIndex(idx);
    const sm = window.storageManager;
    try { if (sm && typeof sm.deleteTypewriterNotesDoc === 'function') await sm.deleteTypewriterNotesDoc(id); } catch (_) { /* 忽略 */ }
    return { ok: true, id, current: idx.current };
  },

  // ---- 思维子弹：分组（多份思维导图，每份独立文档）管理 ----
  // 索引(轻量)放 settings.json；每组文档存独立文件 typewriter-mindmap/<id>.json（与写作档同构，不进 settings.json）。
  // 首次运行会把旧的单文档（KEY_MINDMAP）与旧版 settings 里的 typewriter:mindmap:<id> 一并迁到独立文件，保证存量数据不丢。
  KEY_MINDMAP_INDEX: 'typewriter:mindmap-index',

  // （原 _loadSetting 已删：它是「catch 吞成 null」的通用读工具，正是 P0-4 的根源——
  //  「读失败」与「不存在」被合并。索引读取必须区分两者，各自带失败标记，不再有通用形态。）
  async _saveSetting(key, val) {
    const sm = window.storageManager;
    if (!sm || typeof sm.putSetting !== 'function') return;
    try { await sm.putSetting(key, val); } catch (_) { /* 忽略 */ }
  },

  /** 导图索引唯一写出口：【P0·防孤儿化】读失败降级占位（_degraded）绝不落盘 —— 否则一次瞬时
   *  读失败就会把「只含 default」的空索引覆盖到磁盘，全部导图组孤儿化。 */
  async _saveMindmapIndex(idx) {
    if (idx && idx._degraded) {
      console.error('[TypewriterStore] 导图组索引读取失败期间拒绝写回（防孤儿化）');
      this._toastIndexFailOnce();
      return false;
    }
    await this._saveSetting(this.KEY_MINDMAP_INDEX, idx);
  },

  async ensureMindmapIndex() {
    // 【P0】读失败 ≠ 不存在：getSetting 抛错时置位 _mindmapIdxLoadFailed，降级为带 _degraded
    // 的内存占位并提前返回 —— 跳过首启迁移与全部清理写回（那些分支会把空文档写进 default
    // 组文件、把空索引写回磁盘）。读成功即解除标记。
    const sm = window.storageManager;
    let idx = null;
    try {
      idx = (sm && typeof sm.getSetting === 'function') ? await sm.getSetting(this.KEY_MINDMAP_INDEX) : null;
    } catch (_) {
      idx = null;
      this._mindmapIdxLoadFailed = true;
    }
    if (idx && typeof idx === 'object' && idx.groups) {
      this._mindmapIdxLoadFailed = false;
      this._idxFailWarned = null;
    }
    if (!idx || typeof idx !== 'object' || !idx.groups) {
      if (this._mindmapIdxLoadFailed) {
        this._toastIndexFailOnce();
        return { groups: {}, current: null, _degraded: true };
      }
      idx = { groups: {}, current: null };
    }
    // 首次：把旧单文档迁入 default 组
    if (Object.keys(idx.groups).length === 0) {
      const legacy = await this.loadMindmap();
      const nid = 'default';
      idx.groups[nid] = { id: nid, title: '未命名思维导图', updatedAt: Date.now(), notePath: null };
      idx.current = nid;
      await this.saveMindmapGroupDoc(nid, legacy);
      await this._saveMindmapIndex(idx);
      await this._saveSetting(this.KEY_MINDMAP, null);   // 旧单键已并入 default 组，清掉避免混淆
    }
    // 迁移：把旧版(settings.json 里的 typewriter:mindmap:<id> 每文档)搬到独立文件，只做一次
    if (!idx.docMigrated) {
      await this._migrateLegacyMindmapGroups(idx);
      idx.docMigrated = true;
      await this._saveMindmapIndex(idx);
    }
    // 清理历史脏数据：早期版本导图导出会绑定一篇「组名=笔记名」的源笔记(notePath)。
    // 现导图已改为纯快照导出、不再绑定任何笔记，故一次性清空全部残留 notePath，
    // 只解除引用、**不删笔记文件本身**（那些已是库里的普通笔记，内容仍在）。
    if (!idx.notePathCleared) {
      Object.keys(idx.groups).forEach((k) => {
        if (idx.groups[k] && idx.groups[k].notePath) idx.groups[k].notePath = null;
      });
      idx.notePathCleared = true;
      await this._saveMindmapIndex(idx);
    }
    // 【修复】清理历史脏数据：早期迁移曾把备份键(typewriter:mindmap:bak)误判成 id='bak' 的分组，
    // 已生成幽灵分组与孤儿文件 typewriter-mindmap/bak.json。此处一次性摘除该组并删除其文件。
    if (!idx.bakCleaned) {
      if (idx.groups['bak']) {
        delete idx.groups['bak'];
        if (idx.current === 'bak') idx.current = Object.keys(idx.groups)[0] || null;
        const smBak = window.storageManager;
        try {
          if (smBak && typeof smBak.deleteTypewriterMindmapDoc === 'function') await smBak.deleteTypewriterMindmapDoc('bak');
        } catch (_) { /* 文件本就不存在亦无妨 */ }
      }
      idx.bakCleaned = true;
      await this._saveMindmapIndex(idx);
    }
    return idx;
  },
  /** 一次性迁移：把旧版(settings.json 里的 typewriter:mindmap:<id> 每文档)搬到独立文件 typewriter-mindmap/<id>.json，
   *  并清掉旧 settings key，避免多组文档长期堆在 settings.json 拖慢每次保存。idx 原地更新（新增的组补进索引）。 */
  async _migrateLegacyMindmapGroups(idx) {
    const sm = window.storageManager;
    if (!sm || typeof sm.getAllSettings !== 'function' || typeof sm.putSetting !== 'function') return;
    let all;
    try { all = await sm.getAllSettings(); } catch (_) { return; }
    if (!all || typeof all !== 'object') return;
    const prefix = 'typewriter:mindmap:';
    // 【修复】必须排除备份键 KEY_MINDMAP_BAK（'typewriter:mindmap:bak'）：它同样以冒号前缀开头，
    // 否则会被当成 id='bak' 的分组文档 → 凭空生成幽灵分组 + 孤儿文件 typewriter-mindmap/bak.json。
    // （KEY_MINDMAP_INDEX 是连字符 'typewriter:mindmap-index'，本就不匹配冒号前缀，保留排除仅为语义明确。）
    const keys = Object.keys(all).filter(
      (k) => k.startsWith(prefix) && k !== this.KEY_MINDMAP_INDEX && k !== this.KEY_MINDMAP_BAK
    );
    if (!keys.length) return;
    idx.groups = idx.groups || {};
    for (const k of keys) {
      const id = k.slice(prefix.length);
      const doc = all[k];
      if (!id || !doc || typeof doc !== 'object') { try { await sm.putSetting(k, null); } catch (_) {} continue; }
      const moved = await this.saveMindmapGroupDoc(id, doc);   // true = 确实落到了独立文件
      if (!idx.groups[id]) idx.groups[id] = { id, title: '未命名思维导图', updatedAt: Date.now(), notePath: null };
      // 【修复】只有确认已搬到独立文件才清旧 settings key；
      // 否则会出现「新位置没写成功 + 旧数据被清空」的静默丢数据。
      if (moved) { try { await sm.putSetting(k, null); } catch (_) {} }
    }
    if (!idx.current && Object.keys(idx.groups).length) idx.current = Object.keys(idx.groups)[0];
  },

  async saveMindmapGroupDoc(id, doc) {
    const sm = window.storageManager;
    // 【数据安全】与卡片档同原则：上一次读失败时磁盘真实内容未知（模型是空 nodes），
    // 此时落盘等于用空内容覆盖真实数据。成功读取后由 loadMindmapGroupDoc 解除封锁。
    if (this._mindmapDocFailed) {
      console.error('[TypewriterStore] 思维子弹上次读取失败，跳过本次落盘以防覆盖真实数据');
      return false;
    }
    const payload = {
      version: this.MINDMAP_VERSION,
      nodes: this._sanitizeNodes(doc.nodes),
      links: this._sanitizeLinks(doc.links),
      // 视口序列化统一走 CanvasViewport.viewToStore：scale 不会再被某一层手写时漏掉（修复 P0-2）
      view: CanvasViewport.viewToStore(doc.view),
      style: (typeof doc.style === 'number') ? doc.style : 0,
    };
    // 主路径：每组独立文件（与写作档同构），不撑大 settings.json、保存只重写该组文件
    // 返回 true 表示确实落到了独立文件；false 表示退化回 settings —— 调用方据此决定是否可安全清理旧 key
    if (sm && typeof sm.putTypewriterMindmapDoc === 'function') {
      try { await sm.putTypewriterMindmapDoc(id, payload); this._emitDocSaved('mindmap', id); return true; }
      catch (e) { console.warn('[TypewriterStore] 思维子弹组文件写入失败，退化 settings：', e); }
    }
    // 兜底：桥未实现时退回 settings（不应走到）。写失败不能完全静默 —— 上层只 catch 主
    // promise，此处 _saveSetting 自吞错会让「本次未落盘」对用户完全不可见（failure-visible）。
    try {
      await this._saveSetting('typewriter:mindmap:' + id, payload);
      this._emitDocSaved('mindmap', id);
    } catch (e) {
      console.error('[TypewriterStore] 导图组降级写入失败（本次未落盘）:', e);
      if (typeof Toast !== 'undefined' && Toast.showToast) Toast.showToast('导图保存失败（vault 只读或宿主异常）', 'error');
    }
    return false;
  },
  async loadMindmapGroupDoc(id) {
    const sm = window.storageManager;
    // 主路径：读独立文件（与写作档同构）
    let doc = null;
    if (sm && typeof sm.getTypewriterMindmapDoc === 'function') {
      try { doc = await sm.getTypewriterMindmapDoc(id); }
      catch (_) { doc = null; this._mindmapDocFailed = true; }   // 读失败 ≠ 空档：置位阻断落盘
    }
    // 兜底：兼容尚未迁移的旧 settings key（不依赖桥也能恢复存量）
    if (!doc && sm && typeof sm.getSetting === 'function') {
      try { doc = await sm.getSetting('typewriter:mindmap:' + id); } catch (_) { doc = null; }
    }
    if (!doc) return { nodes: [], links: [], view: null, style: 0, version: this.MINDMAP_VERSION };
    this._mindmapDocFailed = false;   // 读成功：解除落盘封锁
    return {
      nodes: this._sanitizeNodes(doc.nodes),
      links: this._sanitizeLinks(doc.links),
      // 读档反序列化同样走唯一入口：缺失/非法一律回退（scale 缺省 1）
      view: CanvasViewport.viewFromStore(doc.view),
      style: (typeof doc.style === 'number') ? doc.style : 0,
      version: Number(doc.version) || this.MINDMAP_VERSION,
    };
  },
  async listMindmapGroups() {
    const idx = await this.ensureMindmapIndex();
    return Object.keys(idx.groups)
      .map((id) => idx.groups[id])
      .map((g) => ({ id: g.id, title: (g && g.title) || '未命名思维导图', updatedAt: (g && g.updatedAt) || 0, notePath: (g && g.notePath) || null }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  },
  async getCurrentMindmapGroup() {
    const idx = await this.ensureMindmapIndex();
    const id = (idx.current && idx.groups[idx.current]) ? idx.current : Object.keys(idx.groups)[0];
    const g = (id && idx.groups[id]) || { id: id || 'default', title: '未命名思维导图', notePath: null };
    return { id: g.id || 'default', title: g.title || '未命名思维导图', notePath: g.notePath || null };
  },
  async createMindmapGroup(title) {
    const idx = await this.ensureMindmapIndex();
    const id = 'mm-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const t = (title && String(title).trim()) || '未命名思维导图';
    idx.groups[id] = { id, title: t, updatedAt: Date.now(), notePath: null };
    idx.current = id;
    await this._saveMindmapIndex(idx);
    return { id, title: t };
  },
  async renameMindmapGroup(id, title) {
    const idx = await this.ensureMindmapIndex();
    if (!idx.groups[id]) return;
    const v = (title && String(title).trim());
    if (v) idx.groups[id].title = v;
    idx.groups[id].updatedAt = Date.now();
    await this._saveMindmapIndex(idx);
  },
  async setMindmapCurrent(id) {
    const idx = await this.ensureMindmapIndex();
    if (!idx.groups[id]) return;
    idx.current = id;
    await this._saveMindmapIndex(idx);
  },
  /** 删除一个思维导图组：从索引移除 + 清其文档键；若删当前组则退回剩余首组（无剩余则重建 default）。
   *  @returns {Promise<{ok:boolean, id:string, notePath:?string, current:string}>} */
  async deleteMindmapGroup(id) {
    const idx = await this.ensureMindmapIndex();
    if (!idx.groups[id]) return { ok: false, id, notePath: null, current: (idx.current || 'default') };
    const notePath = idx.groups[id].notePath || null;
    delete idx.groups[id];
    const remaining = Object.keys(idx.groups);
    if (idx.current === id) {
      if (remaining.length === 0) {
        const nid = 'default';
        idx.groups[nid] = { id: nid, title: '未命名思维导图', updatedAt: Date.now(), notePath: null };
        idx.current = nid;
      } else {
        idx.current = remaining[0];
      }
    }
    await this._saveMindmapIndex(idx);
    const sm = window.storageManager;
    try {
      if (sm && typeof sm.deleteTypewriterMindmapDoc === 'function') await sm.deleteTypewriterMindmapDoc(id);
      else await this._saveSetting('typewriter:mindmap:' + id, null);
    } catch (_) { /* 忽略 */ }
    return { ok: true, id, notePath, current: idx.current };
  },
};

// 双保险：打包器若未解析 import，运行时也能通过 window 取到（与 import 绑定二选一）
if (typeof window !== 'undefined') window.TypewriterStore = TypewriterStore;
