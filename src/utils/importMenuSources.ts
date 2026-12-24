/**
 * 「画中卷：导入为新卡片组」允许出现的 file-menu 来源白名单。
 * 1.16.1 起 Obsidian 以各自 source 触发 file-menu（search / quick-switcher / bases-card /
 * bases-board / sync-history / properties / breadcrumb 等）。只放行明确是「选文件」的场景：
 * 排除 sync-history（导入读的是当前正文而非历史版本，会让用户误以为导入历史快照）
 * 与 properties（属性菜单混入导入入口是噪音）；breadcrumb 传文件夹，已被 TFile 过滤。
 */
export const IMPORT_MENU_SOURCES = new Set([
  'file-explorer-context-menu', // 文件树右键（经典入口）
  'more-options',               // 视图更多选项
  'quick-switcher',             // 1.16.1 Quick switcher 文件菜单
  'search',                     // 搜索结果右键
  'bases-card',                 // 1.16.1 Bases 卡片
  'bases-board',                // 1.16.1 Bases 看板
  'bookmarks',                  // 书签右键（旧版兼容）
]);
