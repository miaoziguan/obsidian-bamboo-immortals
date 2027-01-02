import type { HostContext, RouteHandler } from './hostContext';

/**
 * 视图导航 / Vault 文件类消息处理器（从 AppAPI.handleMessage 拆出）。
 *
 * 约定：宿主侧涉及 Obsidian API 的动作（取文件、开 leaf、建目录写盘）都收敛在
 * HostContext 里，handler 只做「取参数 → 校验 → 调用 → 回执」，
 * 并且**保留原有错误文案**（这些文案会直接显示给用户，迁移中不得改变）。
 */
export type ViewFileHost = Pick<HostContext,
    | 'respond'
    | 'respondError'
    | 'openArchive'
    | 'openScroll'
    | 'openScrollLeftSidebar'
    | 'moveScroll'
    | 'openModule'
    | 'printDailyCompleted'
    | 'syncGoalPlan'
    | 'openVaultFileByPath'
    | 'safeModulePath'
    | 'writeVaultText'
    | 'writeVaultBinary'
    | 'copyImageToClipboard'
    >;

/** 目标归档：打开独立归档页 */
const handleOpenArchive: RouteHandler<ViewFileHost> = async (ctx, id) => {
    ctx.openArchive();
    ctx.respond(id, { ok: true });
};

/** 画中卷：打开独立中央视图（不影响日报） */
const handleOpenScroll: RouteHandler<ViewFileHost> = async (ctx, id, payload) => {
    const feature = typeof payload.feature === 'string' ? payload.feature : undefined;
    ctx.openScroll(feature);
    ctx.respond(id, { ok: true });
};

/** 画中卷：打开到左侧边栏（百宝箱首个功能，默认形态） */
const handleOpenScrollLeftSidebar: RouteHandler<ViewFileHost> = async (ctx, id, payload) => {
    const feature = typeof payload.feature === 'string' ? payload.feature : undefined;
    ctx.openScrollLeftSidebar(feature);
    ctx.respond(id, { ok: true });
};

/** 画中卷：画布内 3-dot 请求切换停靠位置 */
const handleMoveScroll: RouteHandler<ViewFileHost> = async (ctx, id, payload) => {
    const loc = payload.location;
    ctx.moveScroll(typeof loc === 'string' ? loc : undefined);
    ctx.respond(id, { ok: true });
};

/** 竹林模块：悬浮菜单点模块按钮 → 打开该模块视图 */
const handleOpenModule: RouteHandler<ViewFileHost> = async (ctx, id, payload) => {
    const moduleId = typeof payload.moduleId === 'string' ? payload.moduleId : '';
    if (!moduleId) {
        ctx.respondError(id, 'app:openModule 缺少 moduleId');
        return;
    }
    const loc = payload.location;
    const location = loc === 'left' || loc === 'center' || loc === 'right' ? loc : undefined;
    ctx.openModule(moduleId, location);
    ctx.respond(id, { ok: true });
};

/** 在 Obsidian 原生打开指定 vault 文件（画中卷便签 → 原生 md 编辑器） */
const handleOpenFile: RouteHandler<ViewFileHost> = async (ctx, id, payload) => {
    try {
        const raw = payload.path;
        const p: string = typeof raw === 'string' ? raw : '';
        if (!p) {
            ctx.respondError(id, '未提供文件路径');
            return;
        }
        await ctx.openVaultFileByPath(p);
        ctx.respond(id, { ok: true });
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '打开文件失败');
    }
};

/** 思维子弹导出为 Markdown：写入 Vault 相对路径 */
const handleExportMindmap: RouteHandler<ViewFileHost> = async (ctx, id, payload) => {
    try {
        const raw = typeof payload.path === 'string' ? payload.path.trim() : '';
        if (!raw) throw new Error('未提供文件路径');
        // 【P1-4】写路径红线与 assertSafeModulePath 同一威胁模型：分段 '..' 判定
        // （原 includes('..') 会误伤「笔记..md」类合法文件名）+ 用户配置目录红线。
        // 调用方是 iframe 内代码（含市场素材），此桥此前可写 Vault 任意文件（含 .obsidian），
        // 是该沙箱唯一的落盘出口 —— 红线必须在此收口，不能只留给 module:* 桥。
        const safePath = ctx.safeModulePath(raw, '导出文件路径');
        const content = typeof payload.content === 'string' ? payload.content : '';
        const full = await ctx.writeVaultText(safePath, content);
        ctx.respond(id, { ok: true, path: full });
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '导出失败');
    }
};

/** 便签导出 PNG：把 webapp 侧 canvas 产出的 base64 还原成二进制写入 Vault */
const handleExportPng: RouteHandler<ViewFileHost> = async (ctx, id, payload) => {
    try {
        const raw = typeof payload.path === 'string' ? payload.path.trim() : '';
        if (!raw) throw new Error('未提供文件路径');
        if (!raw.toLowerCase().endsWith('.png')) throw new Error('导出文件必须是 .png');
        // 【P1-4】与 exportMindmap 同口径：分段 '..' + 配置目录红线（替代 includes 误伤判定）
        const safePath = ctx.safeModulePath(raw, '导出文件路径');
        const base64 = typeof payload.base64 === 'string' ? payload.base64 : '';
        if (!base64) throw new Error('图片数据为空');
        // 上限 8MB：防止异常 payload 打满内存 / 移动端大 buffer 写入挂起
        if (base64.length > 8 * 1024 * 1024) throw new Error('图片数据过大');
        if (!/^[A-Za-z0-9+/=]+$/.test(base64)) throw new Error('图片数据格式非法');
        const full = await ctx.writeVaultBinary(safePath, base64);
        ctx.respond(id, { ok: true, path: full });
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '导出 PNG 失败');
    }
};

/** 便签 PNG 复制到系统剪贴板：校验同 exportPng，成功后回传实际通道 */
const handleCopyPng: RouteHandler<ViewFileHost> = async (ctx, id, payload) => {
    try {
        const base64 = typeof payload.base64 === 'string' ? payload.base64 : '';
        if (!base64) throw new Error('图片数据为空');
        // 与 exportPng 同一上限，防止异常 payload 打满内存
        if (base64.length > 8 * 1024 * 1024) throw new Error('图片数据过大');
        if (!/^[A-Za-z0-9+/=]+$/.test(base64)) throw new Error('图片数据格式非法');
        const via = await ctx.copyImageToClipboard(base64);
        ctx.respond(id, { ok: true, via });
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '复制到剪贴板失败');
    }
};

/** 复盘面板「打印」：把今日完成凭据（文本 + 结构化数据）送到画中卷便签档 */
const handlePrintDailyCompleted: RouteHandler<ViewFileHost> = async (ctx, id, payload) => {
    const text = typeof payload.text === 'string' ? payload.text : '';
    if (!text) {
        ctx.respondError(id, '今日完成内容为空');
        return;
    }
    const receipt = payload.receipt && typeof payload.receipt === 'object' ? payload.receipt : undefined;
    ctx.printDailyCompleted(text, receipt);
    ctx.respond(id, { ok: true });
};

/** 画中卷目标规划卡 → 目标板块：宿主读回合并/去重/写回并通知刷新 */
const handleCreateGoalFromPlan: RouteHandler<ViewFileHost> = async (ctx, id, payload) => {
    const res = await ctx.syncGoalPlan(payload);
    ctx.respond(id, res);
};

export const viewFileRoutes: Record<string, RouteHandler<ViewFileHost>> = {
    'app:printDailyCompleted': handlePrintDailyCompleted,
    'app:createGoalFromPlan': handleCreateGoalFromPlan,
    'app:openArchive': handleOpenArchive,
    'app:openScroll': handleOpenScroll,
    'app:openScrollLeftSidebar': handleOpenScrollLeftSidebar,
    'app:moveScroll': handleMoveScroll,
    'app:openModule': handleOpenModule,
    'app:openFile': handleOpenFile,
    'app:exportMindmap': handleExportMindmap,
    'app:exportPng': handleExportPng,
    'app:copyPng': handleCopyPng,
};
