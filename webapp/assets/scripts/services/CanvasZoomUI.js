/**
 * CanvasZoomUI — 画布缩放控件（便签画布与思维子弹共用同一套）
 *
 * 为什么必须有（不是"锦上添花"）：
 *  · **无障碍硬要求**：WCAG 2.5.1 规定多点手势（双指捏合）必须提供单指替代方案，
 *    只有捏合而没有按钮，在做无障碍合规时是不合格的；
 *  · **平板现实**：平板没有键盘，若只有 ⌘/Ctrl+滚轮，等于缩放入口不存在。
 *
 * 本组件只负责 UI 与事件，具体视口读写全部经 adapter 注入，
 * 因此便签（ctrl._canvasOffset）与思维子弹（_view）两套存储都能复用。
 */
import { CanvasViewport } from './CanvasViewport.js';

export const CanvasZoomUI = {
  STEP: 1.25,   // 每点一档的缩放倍率（与常见画布一致）

  /**
   * @param {HTMLElement} host    挂载容器（各模式的层根，控件绝对定位于其右下角）
   * @param {object} adapter      { getCanvas(), getView(), setView(v), zoomAtCenter(f), reset(), fit() }
   * @returns {{el: HTMLElement, sync: Function}|null}
   */
  mount(host, adapter) {
    if (!host || !adapter || typeof document === 'undefined') return null;
    // 幂等：只认「本宿主直接挂载」的那条。
    // 不能用 querySelector('.tw-zoom-bar')：它连后代一起搜，而导图层(.tw-mm)就挂在便签 wrap 里，
    // 于是便签侧会把导图先插好的缩放条误判成自己的 → 便签的缩放条永远不会被创建
    // （表现为「只有思维子弹模式看得到缩放控件」）。
    for (let i = 0; i < host.children.length; i++) {
      const c = host.children[i];
      if (c && c.classList && c.classList.contains('tw-zoom-bar')) return null;
    }

    const bar = document.createElement('div');
    bar.className = 'tw-zoom-bar';
    // 文件组入口（三档共用）：原右上角 .tw-doc-corner 已撤掉 —— 顶部只留工具栏一个浮层，
    // 点击开/关右侧文件组抽屉（骨架复用素材市场抽屉；两者互斥）。图标用「文件夹」，
    // 与素材市场的「柜格」图标明确区分。只有 adapter 提供 onDocGroups 才生成。
    const docGroupsBtn = (typeof adapter.onDocGroups === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-docgroups" data-act="doc-groups" aria-pressed="false" title="文件组：展开 / 收起组列表" aria-label="文件组"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 11h18"/></svg></button>'
      : '';
    // 素材市场按钮：仅当 adapter 提供 onMarket 回调时才生成（导图层那条 bar 不传 → 不生成按钮，
    // 从根上避免「同一 wrap 下多条形 bar，querySelector 命中错按钮」的问题）。
    const marketBtn = (typeof adapter.onMarket === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-market" data-act="market" aria-pressed="false" title="素材市场" aria-label="素材市场"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 9v12"/></svg></button>'
      : '';
    // 抓手（平移）按钮：仅当 adapter 提供 onHand 时才生成 —— 目前只有思维子弹传
    // （便签档没有 handTool 机制，不传 → 不出现）。图标沿用缩放条既有内联 SVG 规范
    // （viewBox 0 0 24 24 / width、height 18 / stroke 1.7 / currentColor），与素材市场键同款。
    const handBtn = (typeof adapter.onHand === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-hand" data-act="hand" title="抓手：拖动画布平移（移动端替代双指捏合）" aria-label="抓手 / 平移画布"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2"/><path d="M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></svg></button>'
      : '';
    // 层级配色开关（写作档专属）：所有层级卡按 data-level 铺低饱和底色。
    // 只有 adapter 提供 onTint 时才生成 —— 便签/导图不传 → 不出现；即便出现，
    // applyModeChrome 也会按档位 hidden（写作档才露出），避免「模式开关混在缩放组里」。
    // 图标：六段色环 —— 六段分别是色板里的 h1/h3/h4/h5/h6/quote 色相，直接用业务色板绘制。
    // 为什么不是「三条递减横线」：那读起来是「列表/对齐」，说不到「颜色」上；用户明确要求图标
    // 要跟配色对得上。色环的六段就是卡面实际会出现的色相，图标即功能预览。
    // 描边 2（其余图标 1.7）——色环是多段共圆，笔画太细会在 18px 上被切成虚线。
    // stroke 用 var(--bm-tint-*) 而非 currentColor：暗色块换了提亮版色板，图标自动跟随。
    const tintBtn = (typeof adapter.onTint === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-tint" data-act="tint" title="层级配色：按卡片级别（H1–H6 / 引用 / 列表）铺不同底色（默认关）" aria-label="层级配色开关"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke-width="2" stroke-linecap="round"><path d="M19.78 12.54A7.8 7.8 0 0 1 16.36 18.47" stroke="var(--bm-tint-h1)"/><path d="M15.42 19.01A7.8 7.8 0 0 1 8.58 19.01" stroke="var(--bm-tint-h3)"/><path d="M7.64 18.47A7.8 7.8 0 0 1 4.22 12.54" stroke="var(--bm-tint-h4)"/><path d="M4.22 11.46A7.8 7.8 0 0 1 7.64 5.53" stroke="var(--bm-tint-h5)"/><path d="M8.58 4.99A7.8 7.8 0 0 1 15.42 4.99" stroke="var(--bm-tint-h6)"/><path d="M16.36 5.53A7.8 7.8 0 0 1 19.78 11.46" stroke="var(--bm-tint-quote)"/></svg></button>'
      : '';
    // 全部节点笔记（思维子弹专属）：一键展开/收起所有带笔记的节点卡片。
    // 只有导图 adapter 传 onToggleAllNotes → 其它档不生成（便签/写作没有节点笔记）。
    // 图标用「带折角的文稿」，刻意不同于工具条那枚纯横线的「节点笔记」键：
    // 工具条管「当前选中的这一个」，这里管「全部一起」，文稿轮廓表示「一批」。
    // 位置放在最左（与写作档的层级配色键同槽）——两个键互斥出现，视觉位置一致。
    const notesBtn = (typeof adapter.onToggleAllNotes === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-notes" data-act="notes" title="全部节点笔记：一键展开 / 收起（只含有笔记的节点）" aria-label="展开或收起全部节点笔记"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M13.5 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9.2z"/><path d="M13.5 3.5v4.2a1.5 1.5 0 0 0 1.5 1.5h4.2"/><path d="M8.8 13h6.4M8.8 16.4h4.2"/></svg></button>'
      : '';
    // 文章连线（写作档专属）：一个 toggle 键管「一键成链 ⇄ 一键清空」。
    // 为什么不是一个动作一个键：全篇粒度下「有连线 / 无连线」本就是互斥两态，
    // 两个并列按钮等于把同一个开关的两态摊成两个键，既占位又要读两遍才能决定点谁。
    // 图标随状态切换（未连线=链条，已连线=断链），title / aria-label 同步——点之前就知道会做什么。
    // 与 onTint 同一套 adapter 协议：只有传回调的档位才生成按钮，导图/便签的 bar 天然没有。
    const linkToggleBtn = (typeof adapter.onLinkToggle === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-link-toggle" data-act="link-toggle" title="一键连线：按文章顺序把全部卡片连成一条链（可撤销）" aria-label="一键连线">'
        + '<svg class="tw-zoom-icon-link" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a4 4 0 0 0 5.66 0l2-2a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 11a4 4 0 0 0-5.66 0l-2 2A4 4 0 0 0 12 18.66l1-1"/></svg>'
        + '<svg class="tw-zoom-icon-unlink" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a4 4 0 0 0 5.66 0l2-2a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 11a4 4 0 0 0-5.66 0l-2 2A4 4 0 0 0 12 18.66l1-1"/><path d="M3 3l18 18"/></svg>'
        + '</button>'
      : '';
    // 卡片/节点模糊跳转（便签 / 写作 / 导图）：打开画布内的搜索浮层。
    // 只有传 onSearch 的档位才生成该键。
    const searchBtn = (typeof adapter.onSearch === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-search" data-act="search" title="跳转卡片：按内容模糊搜索并定位" aria-label="搜索并跳转卡片"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/></svg></button>'
      : '';
    // 画布底纹开关（三档共用）：无 → 点阵 → 网格 三态循环。
    // 只有 adapter 提供 onBg 的档位才生成；主 bar 与导图 bar 各有一枚，共用同一份设置。
    // 三态图标对应三种 data-bg（none/dots/grid），CSS 按属性切换显隐；当前态高亮由 sync 写 .active。
    // 图标：none=空框加斜线（无底纹），dots=3×3 点阵，grid=十字网格 —— 图标即功能预览。
    const bgBtn = (typeof adapter.onBg === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-bg" data-act="bg" data-bg="none" title="画布底纹：无（点击切换 点阵 / 网格）" aria-label="画布底纹开关（当前：无）">'
        + '<svg class="tw-zoom-icon-bg-none" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M4 20 20 4"/></svg>'
        + '<svg class="tw-zoom-icon-bg-dots" viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><circle cx="6" cy="6" r="1.6"/><circle cx="12" cy="6" r="1.6"/><circle cx="18" cy="6" r="1.6"/><circle cx="6" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18" cy="12" r="1.6"/><circle cx="6" cy="18" r="1.6"/><circle cx="12" cy="18" r="1.6"/><circle cx="18" cy="18" r="1.6"/></svg>'
        + '<svg class="tw-zoom-icon-bg-grid" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="1"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/></svg>'
        + '</button>'
      : '';
    // 磁吸网格开关（便签档专属）：只有 adapter 提供 onSnapGrid 才生成。
    // 与底纹键相邻但语义独立 —— 底纹是纯视觉三态，吸附是拖拽落位行为，默认关。
    // 图标：3×3 网格 + 右下角磁吸 U（与纯网格图标明确区分），.active 复用缩放条既有高亮。
    const snapBtn = (typeof adapter.onSnapGrid === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-snap" data-act="snap-grid" title="磁吸网格：已关闭，点击开启（拖拽便签吸附到 24px 底纹格）" aria-label="磁吸网格开关（当前：关闭）">'
        + '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3v15M15 3v15M3 9h15M3 15h15"/><path d="M17.2 21v-3.2a2.3 2.3 0 0 1 4.6 0V21" stroke-width="2"/><path d="M17.2 18.6h4.6" stroke-width="2"/></svg>'
        + '</button>'
      : '';
    // 对齐物体开关（便签/写作两档）：独立第二枚，默认关；只有 adapter 提供 onSnapObjects 才生成。
    // 图标画「两张卡 + 一条对齐参考线」，与磁吸网格的「网格 + 磁铁」明确区分。
    const snapObjBtn = (typeof adapter.onSnapObjects === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-snap-objects" data-act="snap-objects" title="对齐物体：已关闭，点击开启（拖拽靠近其它卡片时显示对齐参考线并吸附）" aria-label="对齐物体开关（当前：关闭）">'
        + '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="7" height="9" rx="1"/><rect x="14.5" y="10" width="7" height="9" rx="1"/><path d="M12 2v20" stroke-width="1.4" stroke-dasharray="2 2"/></svg>'
        + '</button>'
      : '';
    // 机身浮动模式开关（三档共用，默认关）：只有点此键开启后，机身空白处才可拖动移位；
    // 图标画「四向移动箭头」，一眼可读「拖着走」，与抓手（平移画布）明确区分。
    const floatBtn = (typeof adapter.onFloat === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-float" data-act="float" title="机身浮动：已关闭，点击开启（拖拽打字机到画布任意位置）" aria-label="机身浮动开关（当前：关闭）"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v20M2 12h20"/><path d="m9 5 3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3"/></svg></button>'
      : '';
    // 光效入口（三档共用）：顶光 / 底光参数浮层的唯一开关。
    // 只有 adapter 提供 onLight 时才生成；主 bar 与导图 bar 各有一枚，共用同一份状态与浮层。
    const lightBtn = (typeof adapter.onLight === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-light" data-act="light" title="画中卷雨幕系统：调节画布光影" aria-label="打开画中卷雨幕系统"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg></button>'
      : '';
    // 数字徽章开关（写作档专属）：一键显示 / 隐藏卡片右下角的顺序编号。
    // 与 onTint / onLinkToggle 同一套 adapter 协议 —— 只有传回调的档位才生成按钮。
    // 两态图标（徽章 / 划掉的徽章）随 sync 的 .active 切换，点之前就能读出当前状态；
    // 图标画的是「圆角徽章里一个 1」，与画布上那枚编号徽章同形，不做成列表/排序的歧义图标。
    const orderBtn = (typeof adapter.onToggleOrderBadges === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-order" data-act="order-badges" title="数字徽章：正在显示卡片顺序编号，点击隐藏" aria-label="隐藏数字徽章">'
        + '<svg class="tw-zoom-icon-order-on" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="4"/><path d="M10 9.5 12 8v8"/></svg>'
        + '<svg class="tw-zoom-icon-order-off" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="4"/><path d="M10 9.5 12 8v8"/><path d="M3.5 20.5 20.5 3.5"/></svg>'
        + '</button>'
      : '';
    // 从 Mermaid 导入（思维子弹专属）：打开粘贴浮层，把文本解析成子弹追加到画布。
    // 与 onNotes 同一套 adapter 协议 —— 只有传 onImport 的档位才生成，其它档不出现。
    // 为什么放在缩放条而不是浮动工具条：工具条**无选中即隐藏**，而「导出到笔记→改完贴回来」
    // 时画布往往非空且没有选中，入口会消失；常驻的缩放条才覆盖得到这个主流程。
    const importBtn = (typeof adapter.onImport === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-import" data-act="import" title="从 Mermaid 文本导入（追加到当前画布）" aria-label="从 Mermaid 文本导入"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11v6"/><path d="m9 14 3 3 3-3"/></svg></button>'
      : '';
    // 分享卡 PNG（思维子弹专属）：常驻入口 —— 选区工具条无选中即隐藏，
    // 「未框选时导出整图」的入口只能放在常驻的缩放条上（同 onImport 的动机）。
    // 只有 adapter 传 onSharePng 时才生成，便签/写作档不出现该键。
    const sharePngBtn = (typeof adapter.onSharePng === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-share-png" data-act="share-png" title="分享卡 PNG：框选后导出选区，未框选时导出整图" aria-label="导出分享卡 PNG"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 18 5-5 4 4 3-3 4 4"/></svg></button>'
      : '';
    // 目标规划卡（便签档专属）：直接生成一张可编辑的目标规划卡（免打 /目标规划 口令）。
    // 只有 adapter 传 onGoalPlan 才生成；applyModeChrome 按档位 hidden（便签档才露出）。
    const goalPlanBtn = (typeof adapter.onGoalPlan === 'function')
      ? '<button type="button" class="tw-zoom-btn tw-zoom-goalplan" data-act="goalplan" title="新建目标规划卡：填标题/子项/每日量，一键发送到目标板块" aria-label="新建目标规划卡"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.6"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/></svg></button>'
      : '';
    // 分组语义（顺序与原有按钮完全一致，不挪动入口，只加呼吸与分隔）：
    //   · tools  档位专属操作 / 视图工具（目标规划 / 导入 / 分享PNG / 全部笔记 / 层级配色 / 抓手）
    //   · zoom   视图缩放（− 80% + 适应内容）
    //   · canvas 画布开关与检索（素材市场 / 连线 / 数字徽章 / 底纹 / 磁吸网格 / 对齐物体 / 光效 / 搜索）
    // 分隔线挂在分组容器上（.tw-zoom-group + .tw-zoom-group::before），随组显隐，
    // 不会出现「某档位按钮被 hidden 后残留孤立竖线」的问题。
    // 分组类名全部写成静态字面量（属性转义闸门禁止把变量插进 class 属性）：三组各自独立拼接，
    // 组内按钮片段用 pack 过滤空串后连接。
    const pack = (...parts) => parts.filter(Boolean).join('');
    bar.innerHTML =
      '<div class="tw-zoom-group tw-zoom-group--tools">'
      + pack(goalPlanBtn, importBtn, sharePngBtn, notesBtn, tintBtn, handBtn)
      + '</div>'
      + '<div class="tw-zoom-group tw-zoom-group--zoom">'
      + pack(
        '<button type="button" class="tw-zoom-btn" data-act="out"  title="缩小" aria-label="缩小">−</button>',
        '<button type="button" class="tw-zoom-val" data-act="reset" title="点击重置为 100%" aria-label="重置缩放为 100%">100%</button>',
        '<button type="button" class="tw-zoom-btn" data-act="in"   title="放大" aria-label="放大">+</button>',
        '<button type="button" class="tw-zoom-btn" data-act="fit"  title="适应内容" aria-label="适应内容">⤢</button>')
      + '</div>'
      + '<div class="tw-zoom-group tw-zoom-group--canvas">'
      // 素材市场排在 canvas 组最末：它是便签档专属入口（ModeController 仅 ownsStickers 时露出），
      // 于是便签档工具栏的最右一枚就是素材市场，其余档位隐藏不占位。
      + pack(docGroupsBtn, linkToggleBtn, orderBtn, bgBtn, snapBtn, snapObjBtn, floatBtn, lightBtn, searchBtn, marketBtn)
      + '</div>';
    host.appendChild(bar);

    const valEl = bar.querySelector('.tw-zoom-val');
    const handEl = bar.querySelector('.tw-zoom-hand');
    const tintEl = bar.querySelector('.tw-zoom-tint');
    const notesEl = bar.querySelector('.tw-zoom-notes');
    const linkEl = bar.querySelector('.tw-zoom-link-toggle');
    const orderEl = bar.querySelector('.tw-zoom-order');
    const bgEl = bar.querySelector('.tw-zoom-bg');
    const snapEl = bar.querySelector('.tw-zoom-snap');
    const snapObjEl = bar.querySelector('.tw-zoom-snap-objects');
    const floatEl = bar.querySelector('.tw-zoom-float');
    const lightEl = bar.querySelector('.tw-zoom-light');
    const docGroupsEl = bar.querySelector('.tw-zoom-docgroups');
    const sync = () => {
      const s = CanvasViewport.scaleOf(adapter.getView());
      const txt = Math.round(s * 100) + '%';
      if (valEl.textContent !== txt) valEl.textContent = txt;
      // 抓手开启态：由 adapter 提供 isHandActive（导图传 handTool 真值），复用同一 sync 刷新
      if (handEl && typeof adapter.isHandActive === 'function') {
        handEl.classList.toggle('active', !!adapter.isHandActive());
      }
      // 层级配色开启态：与抓手同一套 .active 高亮（notes.css 的 .tw-zoom-bar button.active）
      if (tintEl && typeof adapter.isTintActive === 'function') {
        tintEl.classList.toggle('active', !!adapter.isTintActive());
      }
      // 全部笔记开启态：「所有带笔记的节点都展开着」才算开（局部展开不亮，避免误读）
      if (notesEl && typeof adapter.isAllNotesOpen === 'function') {
        notesEl.classList.toggle('active', !!adapter.isAllNotesOpen());
      }
      // 连线 toggle：有连线 → 断链图标（点击清空）；无连线 → 链条图标（点击成链）。
      // 图标与 title 一起切，避免「看着是连、点下去却是断」。
      if (linkEl && typeof adapter.isLinked === 'function') {
        const linked = !!adapter.isLinked();
        linkEl.classList.toggle('is-linked', linked);
        const label = linked ? '一键删除连线' : '一键连线';
        if (linkEl.getAttribute('aria-label') !== label) {
          linkEl.setAttribute('aria-label', label);
          linkEl.title = linked
            ? '一键删除连线：清空所有连线，文章顺序保持不变（可撤销）'
            : '一键连线：按文章顺序把全部卡片连成一条链（可撤销）';
        }
      }
      // 数字徽章开关：.active = 正在显示编号。图标（CSS 按 .active 切两态）与
      // title / aria-label 一起换，避免「看着是显示、点下去却变成显示」。
      if (orderEl && typeof adapter.isOrderBadgesVisible === 'function') {
        const shown = !!adapter.isOrderBadgesVisible();
        orderEl.classList.toggle('active', shown);
        const label = shown ? '隐藏数字徽章' : '显示数字徽章';
        if (orderEl.getAttribute('aria-label') !== label) {
          orderEl.setAttribute('aria-label', label);
          orderEl.title = shown
            ? '数字徽章：正在显示卡片顺序编号，点击隐藏'
            : '数字徽章：已隐藏，点击显示卡片顺序编号';
        }
      }
      // 画布底纹：三态循环，按钮显当前态（data-bg 驱动图标）、title/aria 说明「点下去会切到哪一态」。
      // 非 none 即视为「底纹开」→ 高亮。当前态取自 adapter.getBgMode()。
      if (bgEl && typeof adapter.getBgMode === 'function') {
        const BG_LABELS = { none: '无', dots: '点阵', grid: '网格' };
        const NEXT_LABELS = { none: '点阵', dots: '网格', grid: '无' };
        const mode = adapter.getBgMode();
        const cur = BG_LABELS[mode] ? mode : 'none';
        if (bgEl.dataset.bg !== cur) bgEl.dataset.bg = cur;
        bgEl.classList.toggle('active', cur !== 'none');
        const label = '画布底纹开关（当前：' + BG_LABELS[cur] + '）';
        if (bgEl.getAttribute('aria-label') !== label) bgEl.setAttribute('aria-label', label);
        bgEl.title = '画布底纹：' + BG_LABELS[cur] + '（点击切换为 ' + NEXT_LABELS[cur] + '）';
      }
      // 磁吸网格：独立开关，.active = 已开启；title/aria 随状态翻，点之前就知道会做什么。
      if (snapEl && typeof adapter.isSnapGridActive === 'function') {
        const on = !!adapter.isSnapGridActive();
        snapEl.classList.toggle('active', on);
        const label = '磁吸网格开关（当前：' + (on ? '开启' : '关闭') + '）';
        if (snapEl.getAttribute('aria-label') !== label) snapEl.setAttribute('aria-label', label);
        snapEl.title = '磁吸网格：' + (on ? '已开启（点击关闭）' : '已关闭，点击开启') + '，拖拽便签吸附到 24px 底纹格';
      }
      // 对齐物体：独立开关，.active = 已开启；与磁吸网格按轴互补，可同时开启。
      if (snapObjEl && typeof adapter.isSnapObjectsActive === 'function') {
        const on = !!adapter.isSnapObjectsActive();
        snapObjEl.classList.toggle('active', on);
        const label = '对齐物体开关（当前：' + (on ? '开启' : '关闭') + '）';
        if (snapObjEl.getAttribute('aria-label') !== label) snapObjEl.setAttribute('aria-label', label);
        snapObjEl.title = '对齐物体：' + (on ? '已开启（点击关闭）' : '已关闭，点击开启') + '，拖拽靠近其它卡片时显示对齐参考线并吸附';
      }
      // 机身浮动模式：独立开关，.active = 已开启；title/aria 随状态翻。
      if (floatEl && typeof adapter.isFloatActive === 'function') {
        const on = !!adapter.isFloatActive();
        floatEl.classList.toggle('active', on);
        const label = '机身浮动开关（当前：' + (on ? '开启' : '关闭') + '）';
        if (floatEl.getAttribute('aria-label') !== label) floatEl.setAttribute('aria-label', label);
        floatEl.title = '机身浮动：' + (on ? '已开启（点击关闭并归位）' : '已关闭，点击开启')
          + '，拖拽打字机到画布任意位置';
      }
      // 光效开启态：顶光或底光任一开启即高亮，面板开关与按钮状态同源
      if (lightEl && typeof adapter.isLightOn === 'function') {
        lightEl.classList.toggle('active', !!adapter.isLightOn());
      }
      // 文件组抽屉开合态：与开关同一套颜色语义；title/aria 由 ModeController.refreshDocBtnLabel
      // 按「当前组名」维护，这里只同步开合视觉，不覆盖标题。
      if (docGroupsEl && typeof adapter.isDocGroupsActive === 'function') {
        const on = !!adapter.isDocGroupsActive();
        docGroupsEl.classList.toggle('active', on);
        docGroupsEl.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    };

    // 控件上的指针事件不得冒泡到画布：否则点按钮会同时触发平移/取消选中
    bar.addEventListener('pointerdown', (e) => e.stopPropagation());
    // 窄面板单行溢出时，桌面纵向滚轮转为工具栏横向滚动（冒泡已挡住，不会触发画布缩放）；
    // 未溢出时只挡冒泡，不拦截默认事件。
    bar.addEventListener('wheel', (e) => {
      e.stopPropagation();
      if (bar.scrollWidth > bar.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        bar.scrollLeft += e.deltaY;
      }
    }, { passive: false });
    bar.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      const act = btn.dataset.act;
      try {
        if (act === 'in') adapter.zoomAtCenter(this.STEP);
        else if (act === 'out') adapter.zoomAtCenter(1 / this.STEP);
        else if (act === 'reset') adapter.reset();
        else if (act === 'fit') adapter.fit();
        else if (act === 'doc-groups' && typeof adapter.onDocGroups === 'function') adapter.onDocGroups();
        else if (act === 'market' && typeof adapter.onMarket === 'function') adapter.onMarket();
        else if (act === 'hand' && typeof adapter.onHand === 'function') adapter.onHand();
        else if (act === 'tint' && typeof adapter.onTint === 'function') adapter.onTint();
        else if (act === 'notes' && typeof adapter.onToggleAllNotes === 'function') adapter.onToggleAllNotes();
        else if (act === 'link-toggle' && typeof adapter.onLinkToggle === 'function') adapter.onLinkToggle();
        else if (act === 'order-badges' && typeof adapter.onToggleOrderBadges === 'function') adapter.onToggleOrderBadges();
        else if (act === 'bg' && typeof adapter.onBg === 'function') adapter.onBg();
        else if (act === 'snap-grid' && typeof adapter.onSnapGrid === 'function') adapter.onSnapGrid();
        else if (act === 'snap-objects' && typeof adapter.onSnapObjects === 'function') adapter.onSnapObjects();
        else if (act === 'float' && typeof adapter.onFloat === 'function') adapter.onFloat();
        else if (act === 'light' && typeof adapter.onLight === 'function') adapter.onLight();
        else if (act === 'search' && typeof adapter.onSearch === 'function') adapter.onSearch();
        else if (act === 'import' && typeof adapter.onImport === 'function') adapter.onImport();
        else if (act === 'share-png' && typeof adapter.onSharePng === 'function') adapter.onSharePng();
        else if (act === 'goalplan' && typeof adapter.onGoalPlan === 'function') adapter.onGoalPlan();
      } catch (err) { /* 缩放控件失败不应影响画布 */ }
      sync();
    });

    sync();
    return { el: bar, sync };
  },
};

// 测试 harness（loadModule 剥离 import）兼容：挂到 globalThis。
if (typeof globalThis !== 'undefined') {
  globalThis.CanvasZoomUI = CanvasZoomUI;
}
