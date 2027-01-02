/**
 * protocol.js — webapp 侧协议单一事实源（阶段3 · 契约化 第一批）
 *
 * - APP_MESSAGE_TYPES：所有已知 postMessage type 的集中清单（替代散落的字符串字面量）；
 * - parseAppMessage(event, expectedSource)：统一「来源校验 + type 合法性」，
 *   替代散落在 bridge.js 三处、AppAPI 等各处的裸 event.source 比较；
 * - PROTOCOL_VERSION：协议版本号，供后续 host↔webapp 版本协商
 *   （直击「main.js 升级但 webapp 缓存旧版」发布失配风险）。
 *
 * 注意：本模块为「加性」基础设施，不改变任何消息语义；
 * 沙箱边界（themeAudit）不受影响。host 侧 TS 将并行维护一份类型镜像。
 */

export const PROTOCOL_VERSION = 1;

// 已知消息类型（来源：docs/plans/2026-07-14-architecture-roadmap.md §1）
export const APP_MESSAGE_TYPES = [
  // webapp → host
  'app:ready',
  'app:close',
  'app:saveSectionConfig',
  'app:saveCustomNoises',
  'app:theme:sync',
  'theme:syncPalette',
  'theme:appDarkMode',
  // 画中卷·打字机机身明暗开关：请求宿主切换 Obsidian 基础主题（moonstone ↔ obsidian）
  'app:toggleObsidianTheme',
  'app:listVaultAudioFiles',
  'app:readVaultFile',
  'app:readLocalFile',
  'app:proxyAudioUrl',
  'app:fetchWeather', // 头部天气：宿主 requestUrl 代拉国内免注册源（iframe 源为 null/app:// 会被 CORS 拦）
  'app:aiImproveGoal',
  'app:aiRefineGoalPlan', // 画中卷目标规划卡：AI 细化目标名 → 可量化子项
  // 布局板块：侧边栏 ↔ 中央工作区迁移 + 折叠/展开右侧栏为多列腾宽
  'app:moveToCenter',
  'app:moveToSidebar',
  'app:openArchive',
  'app:openScroll',
  'app:openScrollLeftSidebar',
  'app:moveScroll',
  // 画中卷·打字机「一键全屏」：折叠/恢复 Obsidian 左右侧栏
  'app:toggleZen',
  'app:collapseRightSidebar',
  'app:expandRightSidebar',
  'app:openFile',
  'app:exportMindmap',
  'app:exportPng',
  'app:copyPng',
  'app:getHealthOverview',
  'app:getCultivationRealm',
  'app:getBambooCoinBalance',
  'app:getBambooCoinAvailableBalance',
  // storage:*（17 个子类型，运行期统一按前缀匹配）
  'storage:readDay',
  'storage:writeDay',
  'storage:listDays',
  'storage:deleteDay',
  'storage:getSetting',
  'storage:putSetting',
  'storage:getAllSettings',
  'storage:getGoals',
  'storage:putGoals',
  'storage:getPurchaseHistory',
  'storage:putPurchaseHistory',
  'storage:getIncomeHistory',
  'storage:putIncomeHistory',
  'storage:getDayKeys',
  'storage:getDaysPaginated',
  'storage:exportAll',
  'storage:importAll',
  'storage:clearAll',
  'storage:getCustomTemplates',
  'storage:putCustomTemplate',
  'storage:deleteCustomTemplate',
  // 画中卷·打字机（便签 / 写作档 / 思维子弹 / 便签组）：每组独立文件 + 轻量索引
  'storage:getTypewriterNotes',
  'storage:putTypewriterNotes',
  'storage:getTypewriterWritingIndex',
  'storage:putTypewriterWritingIndex',
  'storage:getTypewriterWritingDoc',
  'storage:putTypewriterWritingDoc',
  'storage:deleteTypewriterWritingDoc',
  'storage:getTypewriterMindmapDoc',
  'storage:putTypewriterMindmapDoc',
  'storage:deleteTypewriterMindmapDoc',
  'storage:getTypewriterNotesDoc',
  'storage:putTypewriterNotesDoc',
  'storage:deleteTypewriterNotesDoc',
  // file:*（画中卷文本文件协议：list / get / write / delete；图片读 / 写二进制）
  'file:list',
  'file:get',
  'file:write',
  'file:delete',
  'file:readImage',
  'file:writeBinary',
  // 备份 / 授权 / 设置：与宿主侧协议数组保持镜像
  'app:activateLicense',
  'app:exportBackup',
  'app:importBackup',
  'app:getSettings',
  'storage:putSettings',
  'theme:load',
  // host → webapp
  'goals:changed',
  // 【防丢数据】宿主即将销毁本 iframe（关闭视图 / 插件重载）→ 通知 webapp 立即落盘。
  // 关闭视图不触发 pagehide，若不通知，主存储防抖窗口（默认 2s）内的最后一次改动会丢失。
  'app:beforeDetach',
  // 回执（webapp → host）：落盘真的写完后才发，宿主等到它才销毁 iframe
  'app:beforeDetachDone',
  'app:importNote',
  // 复盘面板「打印」：今日完成汇总 → 宿主 → 画中卷便签档出一张汇总卡
  'app:createGoalFromPlan', // 画中卷目标规划卡 → 宿主写入目标板块
  'app:printDailyCompleted',
  'app:renderDailyCompleted',
  'theme:changed',
  'theme:manifests',
  // 画中卷：宿主注入「停靠位 / 功能选型 / 真实全屏态」
  'scroll:location',
  'scroll:feature',
  'scroll:zen',
  'scroll:zen-frame',     // 一键全屏期机身宽度锁定开关（宿主 → webapp）
  'scroll:zen-recenter',  // 世界中心点守恒：capture=冻结瞬间记锚 / 否则解冻恢复（宿主 → webapp）
  'theme:syncPaletteEnabled',
  // 悬浮菜单「显示原色」：webapp → host 请求广播；host → 所有 webapp 广播，各视图立即同步
  'theme:nativeBgChanged',
  'nav:prevDay',
  'nav:nextDay',
  'nav:today',
  'action:openStats',
  'action:openSettings',
  'app:revealed',
  'storage:response',
  // ---- 主题市场（webapp → host）----
  'market:manifest',
  'market:install',
  'market:uninstall',
  // ---- 竹林模块系统（webapp → host）----
  'module:market:manifest',
  'module:install',
  'module:uninstall',
  'module:list',
  'module:load',
  'module:saveData',
  'module:loadData',
  'module:listFiles',
  'module:readFile',
  'module:openFile',
  'module:resolveResource',
  'module:renderMarkdown',
  'module:htmlToMarkdown',
  'module:writeFile',
  'module:openReader',
  'module:toggleTheme',
  // 资料毕业：伴生笔记转正归档 + 原文移入回收站（宿主原子操作，模块不持有删除权限）
  'module:graduate',
  // 悬浮菜单点模块按钮 → 宿主打开该模块视图
  'app:openModule',
  // ---- 竹林模块系统（host → webapp）----
  'module:context',
  // 资料箱状态变更（host → webapp）：阅读视图改了 frontmatter 后广播，模块据此静默刷新
  'dossier:status-changed',
  'dossier:vault-changed',
  // ---- 便签素材市场（webapp → host）----
  'material:manifest',
  'material:install',
  'material:load',
];

const KNOWN = new Set(APP_MESSAGE_TYPES);

/** type 是否合法：精确命中集合，或 storage:/file:/market:/module: 前缀（子类型众多，按前缀放行） */
export function isKnownType(type) {
  if (typeof type !== 'string') return false;
  if (KNOWN.has(type)) return true;
  return (
    type.startsWith('storage:') ||
    type.startsWith('file:') ||
    type.startsWith('market:') ||
    type.startsWith('module:') ||
    type.startsWith('material:')
  );
}

/**
 * 统一解析 / 校验一条 postMessage 事件。
 * @param {MessageEvent} event
 * @param {Window} expectedSource 期望来源（通常是 window.parent）
 * @returns {null | {
 *   type: string,
 *   id?: string,
 *   payload?: any,
 *   protocolVersion?: number,
 * }}
 *   非法（来源不符 / 无 data / type 未知）一律返回 null。
 */
export function parseAppMessage(event, expectedSource) {
  if (!event || event.source !== expectedSource) return null;
  const data = event.data;
  if (!data || typeof data.type !== 'string') return null;
  if (!isKnownType(data.type)) return null;
  return {
    type: data.type,
    id: typeof data.id === 'string' ? data.id : undefined,
    payload: data.payload,
    protocolVersion:
      typeof data.protocolVersion === 'number' ? data.protocolVersion : undefined,
  };
}

// 供入口 / 其他模块直接使用
if (typeof window !== 'undefined') {
  window.AppProtocol = {
    PROTOCOL_VERSION,
    APP_MESSAGE_TYPES,
    parseAppMessage,
    isKnownType,
  };
}
