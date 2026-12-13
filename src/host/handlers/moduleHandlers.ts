import type { HostContext, RouteHandler } from './hostContext';
import { graduateNoteText, refineNotePath } from '../../utils/annotationNotes';

/**
 * 竹杖芒鞋「模块」相关消息处理器（从 AppAPI.handleMessage 拆出）。
 *
 * 覆盖：模块市场（清单/安装/卸载）、模块清单与按需加载、模块自持久化数据、
 * 模块文件能力（列目录/读/写/渲染 markdown/打开/资源 URL/阅读视图）。
 *
 * 迁移方式：**逐分支 1:1 搬运**，错误文案、上限常量、排序规则、校验顺序全部保持原样；
 * 行为等价性由 src/host/__tests__/appApiModuleRoutes.test.ts（迁移前先写的特征测试）保证。
 */
export type ModuleHost = Pick<HostContext,
    | 'respond'
    | 'respondError'
    // 模块市场
    | 'fetchMarketJson'
    | 'wantRefresh'
    | 'fetchMarketText'
    | 'safeAssetId'
    | 'moduleDir'
    | 'rescanModules'
    | 'ensureModuleFresh'
    | 'getModuleInstalled'
    | 'setModuleInstalled'
    | 'clearModuleRecords'
    // 模块清单 / 加载 / 数据
    | 'getModuleIds'
    | 'getModuleCode'
    | 'getModuleMeta'
    | 'getModuleData'
    | 'setModuleData'
    // 文件能力
    | 'safeModulePath'
    | 'normalizeVaultPath'
    | 'vaultFileExists'
    | 'listVaultDir'
    | 'statVaultFile'
    | 'readVaultText'
    | 'writeVaultText'
    | 'removeVaultFileIfExists'
    | 'trashVaultFile'
    | 'resolveModuleFile'
    | 'openVaultFileInTab'
    | 'resolveWikiLink'
    | 'resolveResourceUrl'
    | 'renderMarkdownToHtml'
    | 'htmlToMarkdown'
    | 'openReader'
    >;

/** 模块市场：拉取清单（附带已安装版本表，供 webapp 判定「可更新」） */
const handleModuleMarketManifest: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    try {
        const manifest = await ctx.fetchMarketJson('module', ctx.wantRefresh(payload));
        ctx.respond(id, { ok: true, manifest, installed: ctx.getModuleInstalled() });
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '模块市场清单拉取失败');
    }
};

/** 模块市场：安装（下载 .js 写入模块目录，触发重扫） */
const handleModuleInstall: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    const mid = typeof payload.id === 'string' ? payload.id : '';
    const url = typeof payload.url === 'string' ? payload.url : '';
    if (!mid || !url) {
        ctx.respondError(id, 'module:install 缺少 id 或 url');
        return;
    }
    try {
        const assetId = ctx.safeAssetId(mid, '模块 id');
        const code = await ctx.fetchMarketText(url);
        if (!code.includes('__bamboo_module_')) throw new Error('不是有效的竹林模块文件');
        // 首次安装时目录可能尚不存在：writeVaultText 内部逐级建目录后再写
        await ctx.writeVaultText(`${ctx.moduleDir()}/${assetId}.js`, code);
        await ctx.setModuleInstalled(assetId, {
            version: typeof payload.version === 'string' ? payload.version : '',
            installedAt: Date.now(),
        });
        await ctx.rescanModules();
        ctx.respond(id, { ok: true });
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '模块安装失败');
    }
};

/** 模块市场：卸载（删除模块 .js，连带清除其自持久化数据） */
const handleModuleUninstall: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    const mid = typeof payload.id === 'string' ? payload.id : '';
    if (!mid) {
        ctx.respondError(id, 'module:uninstall 缺少 id');
        return;
    }
    try {
        const assetId = ctx.safeAssetId(mid, '模块 id');
        await ctx.removeVaultFileIfExists(`${ctx.moduleDir()}/${assetId}.js`);
        // 安装记录 + 自持久化数据一并清除（clearModuleRecords 内合并为一次落盘）
        await ctx.clearModuleRecords(assetId);
        await ctx.rescanModules();
        ctx.respond(id, { ok: true });
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '模块卸载失败');
    }
};

/** 已安装模块清单（主应用据此把模块声明的按钮注入悬浮菜单） */
const handleModuleList: RouteHandler<ModuleHost> = async (ctx, id) => {
    await ctx.rescanModules();
    const installed = ctx.getModuleInstalled();
    ctx.respond(id, {
        ok: true,
        // 带上元数据（含 fab 按钮声明），主应用据此注入悬浮菜单按钮，无需执行模块代码
        modules: ctx.getModuleIds().map((mid) => {
            const meta = ctx.getModuleMeta(mid);
            return {
                id: meta?.id || mid,
                name: meta?.name || mid,
                // 版本以安装记录为准（市场装/卸时写入）；无记录（手工放入的文件）退回元数据声明
                version: installed[mid]?.version || meta?.version || '',
                fab: meta?.fab || null,
                location: meta?.location || 'left',
            };
        }),
    });
};

/** 按需加载模块代码（同 theme:load，避免全量下发 + 全量 new Function 执行） */
const handleModuleLoad: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    const mid = typeof payload.id === 'string' ? payload.id : '';
    if (!mid) {
        ctx.respondError(id, 'module:load 缺少 id');
        return;
    }
    /* 缓存为空 → 全量扫描；否则只检查该模块文件是否比缓存新（改磁盘免重启） */
    if (ctx.getModuleIds().length === 0) await ctx.rescanModules();
    else await ctx.ensureModuleFresh(mid);
    const code = ctx.getModuleCode(mid);
    if (code !== undefined) {
        ctx.respond(id, { ok: true, code });
    } else {
        ctx.respondError(id, 'MODULE_NOT_FOUND');
    }
};

/**
 * 模块自持久化数据：data: URL 下 localStorage/sessionStorage/indexedDB 读取即抛
 * SecurityError，故模块的用户数据统一由宿主存进插件设置。
 */
const handleModuleSaveData: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    const mid = typeof payload.id === 'string' ? payload.id : '';
    if (!mid) {
        ctx.respondError(id, 'module:saveData 缺少 id');
        return;
    }
    await ctx.setModuleData(mid, payload.data);
    ctx.respond(id, { ok: true });
};

const handleModuleLoadData: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    const mid = typeof payload.id === 'string' ? payload.id : '';
    ctx.respond(id, { ok: true, data: ctx.getModuleData(mid) || null });
};

/** 模块能力：列目录（仅 .md，上限 10000 文件 / 深度 20，按 mtime 倒序） */
const handleModuleListFiles: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    const rawFolder = typeof payload.folder === 'string' ? payload.folder : '';
    let folder: string;
    try {
        folder = ctx.safeModulePath(rawFolder.replace(/\/+$/, ''), '模块目录');
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '非法目录');
        return;
    }
    try {
        const out: { path: string; name: string; mtime: number; ctime: number; size: number }[] = [];
        /* 上限只是防病态（误把 vault 根当资料目录、或库有数万文件时一次性序列化打爆 IPC），
           不是给正常使用设的门槛：个人 vault 的 md 通常几百到几千，实测 773 个文件
           整个循环（含每文件 stat 内存查询）仅约 1ms，几乎零成本。
           原值 500/5 会在资料超过 500 篇时静默截断且无任何提示，已放宽到事实上不设限。 */
        const MAX_FILES = 10000;
        const MAX_DEPTH = 20;
        const queue: { p: string; d: number }[] = [{ p: folder, d: 0 }];
        while (queue.length > 0 && out.length < MAX_FILES) {
            const cur = queue.shift();
            if (!cur) break;
            const listed = await ctx.listVaultDir(cur.p);
            for (const f of listed.files) {
                if (!f.endsWith('.md')) continue;
                const np = ctx.normalizeVaultPath(f);
                const st = await ctx.statVaultFile(np);
                out.push({
                    path: np,
                    name: (np.split('/').pop() || np).replace(/\.md$/, ''),
                    mtime: st?.mtime ?? 0,
                    ctime: st?.ctime ?? 0,
                    size: st?.size ?? 0,
                });
                if (out.length >= MAX_FILES) break;
            }
            if (payload.recursive && cur.d + 1 < MAX_DEPTH) {
                for (const d of listed.folders) queue.push({ p: d, d: cur.d + 1 });
            }
        }
        out.sort((a, b) => b.mtime - a.mtime);
        ctx.respond(id, { ok: true, files: out });
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '目录读取失败');
    }
};

/** 模块能力：读取 vault 文件正文 */
const handleModuleReadFile: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    const p = typeof payload.path === 'string' ? payload.path : '';
    if (!p) {
        ctx.respondError(id, 'module:readFile 缺少 path');
        return;
    }
    try {
        const content = await ctx.readVaultText(ctx.safeModulePath(p, '模块文件路径'));
        ctx.respond(id, { ok: true, content });
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '文件读取失败');
    }
};

/** 模块能力：渲染 markdown 为 HTML（侧栏内置阅读视图，避免跳离模块） */
const handleModuleRenderMarkdown: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    let markdown = typeof payload.content === 'string' ? payload.content : null;
    const rawPath = typeof payload.path === 'string' ? payload.path : '';
    let sourcePath = typeof payload.sourcePath === 'string' ? payload.sourcePath : rawPath;

    if (markdown == null && rawPath) {
        // 与 module:readFile 同一套防护：拦路径遍历 + .obsidian 配置目录
        let target = ctx.safeModulePath(rawPath.split('#')[0], '模块文件路径');
        if (!(await ctx.vaultFileExists(target))) {
            // wikilink / 仅笔记名：按 basename 查找（模块内 [[笔记]] 跳转）
            const base = rawPath.split('#')[0].split('/').pop() || rawPath;
            const hit = ctx.resolveWikiLink(base, sourcePath);
            if (hit) target = hit.path;
        }
        try {
            markdown = await ctx.readVaultText(target);
            sourcePath = target;
        } catch (e) {
            ctx.respondError(id, e instanceof Error ? e.message : '文件读取失败');
            return;
        }
    }
    if (markdown == null) {
        ctx.respondError(id, 'module:renderMarkdown 缺少 content/path');
        return;
    }
    try {
        const html = await ctx.renderMarkdownToHtml(markdown, sourcePath);
        ctx.respond(id, { ok: true, html, sourcePath });
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '渲染失败');
    }
};

/**
 * 模块能力：把剪贴板里的 HTML 转成 Markdown —— 直接用 Obsidian 官方 htmlToMarkdown，
 * 不再自写白名单解析器（官方转换器带 Obsidian 方言：表格/任务列表/围栏/callout 都能转）。
 * 使用场景：写作档输入框「整篇粘贴」。输入框内容本来就是 md，转换完直接落进去，
 * 提交时由 splitDraft 拆卡定级；全程不经过投影层，所以没有「md 字符串没法插投影」的问题。
 */
const handleModuleHtmlToMarkdown: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    const html = (payload && typeof payload.html === 'string') ? payload.html : '';
    if (!html) {
        ctx.respondError(id, 'module:htmlToMarkdown 缺少 html');
        return;
    }
    // 上限：整页 DOM（几 MB）交给 turndown 遍历会卡住主线程 —— 超限直接拒绝，调用方降级纯文本
    if (html.length > 400000) {
        ctx.respondError(id, 'HTML 过大，请改用纯文本粘贴');
        return;
    }
    try {
        ctx.respond(id, { ok: true, markdown: ctx.htmlToMarkdown(html) });
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : 'HTML 转换失败');
    }
};

/**
 * 模块能力：用 Obsidian 原生阅读视图打开文件。
 * 模块视图常驻左侧栏，故文章一律在中央工作区新页签打开（不抢占模块视图所在的 leaf）。
 */
const handleModuleOpenFile: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    const p = typeof payload.path === 'string' ? payload.path : '';
    if (!p) {
        ctx.respondError(id, 'module:openFile 缺少 path');
        return;
    }
    const tf = ctx.resolveModuleFile(p);
    if (!tf) {
        ctx.respondError(id, '文件不存在：' + p);
        return;
    }
    await ctx.openVaultFileInTab(tf.path);
    ctx.respond(id, { ok: true });
};

/** 模块能力：写入 vault 文件（博客模块「一键应用竹杖芒鞋排版」用） */
const handleModuleWriteFile: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    const p = typeof payload.path === 'string' ? payload.path : '';
    if (!p || typeof payload.content !== 'string') {
        ctx.respondError(id, 'module:writeFile 缺少 path/content');
        return;
    }
    const np = ctx.safeModulePath(p, '模块文件路径');
    try {
        // writeVaultText 内部逐级建目录（原实现只建最后一层，嵌套路径会失败）
        await ctx.writeVaultText(np, payload.content);
        ctx.respond(id, { ok: true });
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '写入失败');
    }
};

/**
 * 模块能力：资料「毕业」——把已炼化的伴生笔记转正并移入归档目录，原文移入回收站。
 *
 * 这是一个专用原子操作，不是通用删除能力：宿主计算伴生笔记路径、清理工作流标记、
 * 写归档笔记、再把原文与旧笔记移进 Obsidian 回收站（可恢复）。
 * 模块只传原文路径与归档目录，拿不到通用 delete 权限。
 */
const handleModuleGraduate: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    const p = typeof payload.path === 'string' ? payload.path : '';
    if (!p) {
        ctx.respondError(id, 'module:graduate 缺少 path');
        return;
    }
    let np: string;
    try {
        np = ctx.safeModulePath(p, '原文路径');
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '非法路径');
        return;
    }
    const rawArchive = (typeof payload.archiveDir === 'string' && payload.archiveDir.trim())
        ? payload.archiveDir.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
        : '炼化成果';
    let archiveDir: string;
    let notePath: string;
    try {
        /* 安全红线：模块传来的归档目录不可信，必须和原文走同一套路径校验
           （拦截 .. 与 Obsidian 配置目录），否则第三方模块可借毕业路由越界写文件。
           伴生笔记路径由 moduleData 推导，同样要过校验——不能因为「是我们自己算的」就豁免。 */
        archiveDir = ctx.safeModulePath(rawArchive, '毕业归档目录');
        /* 伴生笔记路径与阅读视图同源：从 dossier 设置推导，避免两处算法漂移 */
        const dossier = (ctx.getModuleData('dossier') || {}) as { noteRoot?: string; rootFolder?: string };
        const noteRoot = typeof dossier.noteRoot === 'string' ? dossier.noteRoot.trim() : '';
        const rootFolder = typeof dossier.rootFolder === 'string' ? dossier.rootFolder.trim() : '';
        notePath = ctx.safeModulePath(refineNotePath(np, noteRoot, rootFolder), '伴生笔记路径');
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '非法归档路径');
        return;
    }
    try {
        if (!(await ctx.vaultFileExists(np))) {
            ctx.respondError(id, '原文不存在');
            return;
        }
        if (!(await ctx.vaultFileExists(notePath))) {
            ctx.respondError(id, '伴生笔记不存在，无法毕业');
            return;
        }

        /* 归档目标 = 归档目录 + 原文件名（去掉 .md），保留 basename 便于识别 */
        const base = (np.split('/').pop() || '').replace(/\.md$/i, '');
        const target = `${archiveDir}/${base}.md`;
        if (await ctx.vaultFileExists(target)) {
            ctx.respondError(id, '归档目录已存在同名笔记，请先处理');
            return;
        }

        const raw = await ctx.readVaultText(notePath);
        if (raw === null) {
            ctx.respondError(id, '读取伴生笔记失败');
            return;
        }
        /* 转换失败不落盘：原文与旧笔记都保持原样 */
        const graduated = graduateNoteText(raw);
        await ctx.writeVaultText(target, graduated);

        /* 归档写成功后才 trash 原件。trash 失败/文件已不存在时如实回报，
           不能静默吞掉还报 ok —— 否则用户以为毕业完成，实际留下重复内容且无法重试
           （重试会被上面的同名检查挡住）。partial=true 时 UI 要提示用户手动处理原件。 */
        const trashErrors: string[] = [];
        let sourceTrashed = false, noteTrashed = false;
        try {
            sourceTrashed = await ctx.trashVaultFile(np);
            if (!sourceTrashed) trashErrors.push('原文已不存在或不在 vault 内');
        } catch (e) {
            trashErrors.push('原文移入回收站失败：' + (e instanceof Error ? e.message : '未知错误'));
        }
        try {
            noteTrashed = await ctx.trashVaultFile(notePath);
            if (!noteTrashed) trashErrors.push('伴生笔记已不存在或不在 vault 内');
        } catch (e) {
            trashErrors.push('伴生笔记移入回收站失败：' + (e instanceof Error ? e.message : '未知错误'));
        }

        ctx.respond(id, {
            ok: true,
            target,
            sourceTrashed,
            noteTrashed,
            partial: trashErrors.length > 0,
            trashErrors,
        });
    } catch (e) {
        ctx.respondError(id, e instanceof Error ? e.message : '毕业失败');
    }
};

/**
 * 模块能力：把 vault 文件路径解析成 webview 可加载的资源 URL。
 * 模块运行在 webview 里，拿不到 Obsidian 的 getResourcePath；头像/封面等 vault 内图片
 * 必须经宿主换成 app:// 资源地址才能渲染。只读操作，不写盘。
 */
const handleModuleResolveResource: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    const p = typeof payload.path === 'string' ? payload.path : '';
    if (!p) {
        ctx.respondError(id, 'module:resolveResource 缺少 path');
        return;
    }
    const url = ctx.resolveResourceUrl(p);
    if (url === null) {
        ctx.respondError(id, '文件不存在');
        return;
    }
    ctx.respond(id, { ok: true, url });
};

/** 模块能力：在宿主自建的竹杖芒鞋式中央阅读视图打开文章 */
const handleModuleOpenReader: RouteHandler<ModuleHost> = async (ctx, id, payload) => {
    const p = typeof payload.path === 'string' ? payload.path : '';
    if (!p) {
        ctx.respondError(id, 'module:openReader 缺少 path');
        return;
    }
    ctx.openReader(p);
    ctx.respond(id, { ok: true });
};

export const moduleRoutes: Record<string, RouteHandler<ModuleHost>> = {
    'module:market:manifest': handleModuleMarketManifest,
    'module:install': handleModuleInstall,
    'module:uninstall': handleModuleUninstall,
    'module:list': handleModuleList,
    'module:load': handleModuleLoad,
    'module:saveData': handleModuleSaveData,
    'module:loadData': handleModuleLoadData,
    'module:listFiles': handleModuleListFiles,
    'module:readFile': handleModuleReadFile,
    'module:renderMarkdown': handleModuleRenderMarkdown,
    'module:htmlToMarkdown': handleModuleHtmlToMarkdown,
    'module:openFile': handleModuleOpenFile,
    'module:writeFile': handleModuleWriteFile,
    'module:graduate': handleModuleGraduate,
    'module:resolveResource': handleModuleResolveResource,
    'module:openReader': handleModuleOpenReader,
};
