/**
 * protocol.ts — host 侧协议类型镜像
 *
 * 本文件是 webapp/assets/scripts/utils/protocol.js 的 TypeScript 并行副本。
 * 两端必须保持 PROTOCOL_VERSION 与 ALL_MESSAGE_TYPES 同步。
 *
 * 职责：
 * - PROTOCOL_VERSION：协议版本号（两端一致）；
 * - ALL_MESSAGE_TYPES：webapp↔host 双向全部已知消息类型的单一事实源；
 * - INBOUND_PREFIXES：host 侧 onMessage 白名单；
 * - CommandType：导航/Action 指令联合类型（WebappController 使用）。
 */

// ============================================================
//  协议版本 — 须与 webapp/assets/scripts/utils/protocol.js 同步
// ============================================================
export const PROTOCOL_VERSION = 1;

// ============================================================
//  消息前缀（host 侧 onMessage 来源前缀白名单）
// ============================================================
export const INBOUND_PREFIXES = [
  'storage:',
  'app:',
  'file:',
  'theme:',
  'market:',
  // 竹林模块系统：按需下载的模块经 module:* 与宿主通信（清单/安装/卸载/加载/能力调用）
  'module:',
  // 便签素材市场：贴纸/皮肤/字体/模板经 material:* 与宿主通信（清单/安装/读回）
  'material:',
] as const;

// ============================================================
//  全部已知 message type（双向）
// ============================================================
export const ALL_MESSAGE_TYPES = [
  // ---- webapp → host ----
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
  // 竹林模块：悬浮菜单点模块按钮 → 宿主打开该模块视图
  'app:openModule',
  // 画中卷·打字机「一键全屏」：折叠/恢复 Obsidian 左右侧栏，最大化画面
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
  // storage:*（20 个子类型）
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
  'file:readImage',    // 图片投影：vault 图片 → data URL（webview 里拿不到 app:// 资源地址）
  'file:writeBinary',  // 粘贴/拖入的图片：base64 → 画中卷/assets/ 下的二进制文件
  // 备份 / 授权 / 设置：此前未登记，仅靠 INBOUND_PREFIXES 的前缀放行才跑通。
  // app:* 没有前缀兜底（webapp 侧的已知类型判定只对 storage/file/market/module/material
  // 前缀放行），因此这些类型必须精确登记 —— 漏登记时 host → webapp 方向会被静默丢弃。
  'app:activateLicense', // 激活码校验（用户输入码）
  'app:exportBackup',    // 导出备份码
  'app:importBackup',    // 导入备份码解锁
  'app:getSettings',     // 按需读取全量设置（app:ready 之外的补读路径）
  'storage:putSettings', // 批量写设置（前缀兜底可放行，登记以保证契约完整）
  'theme:load',          // 按名取回外部主题代码（懒加载）

  // ---- host → webapp ----
  'app:beforeDetach', // 视图销毁前的最后通牒：webapp 收到后立即落盘（防丢防抖窗口内的编辑）
  'app:beforeDetachDone', // 上一条的回执（webapp → host）：落盘真的写完后才发，宿主据此才销毁 iframe
  'goals:changed',
  'theme:changed',
  'theme:manifests', // 主题装/卸后宿主补发最新外部主题清单（原本只在 app:ready 下发）
  // 画中卷：宿主在 iframe load / app:ready 时把「功能选型 / 停靠位 / 真实全屏态」注入 webapp
  'scroll:location',
  'scroll:feature',
  'scroll:zen',
  'scroll:zen-frame',     // 一键全屏期机身宽度锁定开关（宿主 → webapp）
  'scroll:zen-recenter',  // 世界中心点守恒：capture=冻结瞬间记锚 / 否则解冻恢复（宿主 → webapp）
  'theme:syncPaletteEnabled',
  'theme:nativeBgChanged', // 悬浮菜单「显示原色」：webapp 点击后请求宿主广播给所有视图
  'nav:prevDay',
  'nav:nextDay',
  'nav:today',
  'action:openStats',
  'action:openSettings',
  'app:revealed',     // 视图已移到中央并绘制完成（webapp 据此折叠右栏，避免空白闪烁）
  'app:importNote',   // 把一篇笔记作为快照导入画布（文件右键菜单触发；只读一次、不回写）
  // 复盘面板「打印」：今日完成汇总（webapp→host 请求；host→画中卷 webapp 送达）
  'app:createGoalFromPlan', // 画中卷目标规划卡 → 宿主写入目标板块
  'app:printDailyCompleted',
  'app:renderDailyCompleted',
  'storage:response', // 存储请求的统一响应（payload 与 error 二选一）
  // ---- 主题市场（webapp → host）----
  'market:manifest',
  'market:install',
  'market:uninstall',
  // ---- 竹林模块系统（webapp → host）----
  'module:market:manifest', // 拉取模块市场清单（宿主侧 requestUrl）
  'module:install',         // 下载模块 .js 写入模块目录
  'module:uninstall',       // 删除模块 .js
  'module:list',            // 已安装模块清单（id → version）
  'module:load',            // 按 id 取回模块代码（同 theme:load 懒加载）
  'module:saveData',        // 模块自持久化数据写入（data: URL 下无 localStorage）
  'module:loadData',        // 模块自持久化数据读取
  'module:listFiles',       // 列出指定目录下的 markdown 文件
  'module:readFile',        // 读取 vault 文件正文
  'module:openFile',        // 用 Obsidian 原生视图打开文件
  'module:renderMarkdown',  // 把 markdown 渲染成 HTML（侧栏内置阅读视图）
  'module:htmlToMarkdown',  // 剪贴板 HTML → Markdown（Obsidian 官方转换器；输入框整篇粘贴用）
  'module:writeFile',       // 写入 vault 文件（博客模块「一键应用排版」用）
  'module:graduate',        // 资料毕业：伴生笔记转正归档 + 原文移入回收站（专用原子操作）
  'module:openReader',      // 在宿主自建中央阅读视图打开文章
  'module:resolveResource', // 把 vault 内文件路径解析成 webview 可加载的资源 URL（头像/封面等）
  'module:toggleTheme',     // 模块切换 Obsidian 基础明暗（博客模块「快门」改作明暗开关用）
  // ---- 竹林模块系统（host → webapp）----
  'module:context',         // 宿主注入当前 leaf 承载的 moduleId
  // ---- 资料箱（host → webapp，广播给模块侧栏）----
  'dossier:status-changed', // 阅读视图改了 bamboo-dossier.status 后广播，模块静默刷新该条
  'dossier:vault-changed',  // vault 内资料目录增删改名/改动后广播（500ms 防抖），模块静默刷新列表
  // ---- 便签素材市场（webapp → host）----
  'material:manifest',      // 拉取素材市场清单（宿主侧 requestUrl）
  'material:install',       // 下载素材 .js 写入素材目录，并回传源码供 webapp 立即沙箱执行
  'material:load',          // 按 id 取回已安装素材源码（重载后恢复本地库）
] as const;

export type AppMessageType = (typeof ALL_MESSAGE_TYPES)[number];

/** nav: / action: 指令类型（WebappController 使用） */
export type CommandType = Extract<AppMessageType, `nav:${string}` | `action:${string}`>;
