import { App, Notice, TextComponent, normalizePath } from 'obsidian';

/**
 * 目录输入规范化：去空白、反斜杠转正斜杠、去首尾斜杠；空值或含 `..`（路径遍历）→ 返回 fallback。
 * 所有「目录类」输入框统一走这里，保证写入设置的值永远是安全的 Vault 相对子路径。
 */
export function normalizeDirInput(raw: string, fallback: string): string {
  const v = cleanDirInput(raw);
  if (!v) return fallback;
  return isSafeDirInput(raw) ? v : fallback;
}

/** 与 normalizeDirInput 共用同一套清洗规则，供输入时区分「主动留空」与「非法路径被回退」。 */
function cleanDirInput(raw: string): string {
  return (raw || '').trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
}

/** 是否是可接受的 Vault 相对子路径；空串视为合法（表示回退到全库/默认）。 */
export function isSafeDirInput(raw: string): boolean {
  const v = cleanDirInput(raw);
  if (!v) return true;
  if (v.includes('..')) return false;
  // 纯点号 / './' 开头一律拒绝：'.' 指向 Vault 根，「清空所有数据」会 rmdir('.') 删掉整个库
  return v !== '.' && !v.startsWith('./') && !/^\.+$/.test(v);
}

/**
 * 数据目录迁移（安全「复制」）。把旧数据目录 from 下的**全部内容（含子目录）**复制到新目录 to。
 *
 * 设计原则——零丢失优先：
 *  - 仅做「复制」、绝不删除旧目录，任何异常都不破坏现有数据；
 *  - 若目标目录已存在，跳过自动复制并提示手动合并，避免覆盖既有数据；
 *    merge=true 时改为「只补缺失文件」，同名文件一律保留目标侧，绝不覆盖；
 *  - 复制完成后提示用户重启插件（运行中各 View 的 AppAPI.storage 在构造时已固定旧路径，
 *    须重建视图才会切换到新目录）。
 *
 * 注意：Obsidian 的 adapter.list() 是**非递归**的（只返回直接子级，见 obsidian.d.ts），
 * 因此这里必须自行递归下钻，否则会漏掉 typewriter-writing / typewriter-notes /
 * typewriter-mindmap 等子目录里的档（换数据根目录后这些档会"凭空消失"）。
 */
export async function migrateDataDir(
  app: App,
  from: string,
  to: string,
  options: { merge?: boolean } = {}
): Promise<void> {
  const adapter = app.vault.adapter;
  const src = normalizePath(from);
  const dst = normalizePath(to);
  if (src === dst) return;
  if (!(await adapter.exists(src))) {
    new Notice(`源目录「${src}」不存在，无需迁移（可能是首次设置）。`);
    return;
  }
  const dstExists = await adapter.exists(dst);
  if (dstExists && !options.merge) {
    new Notice(`目标目录「${dst}」已存在，未自动复制以免覆盖。请手动合并后删除旧目录「${src}」。`);
    return;
  }

  let copied = 0;
  let failed = 0;
  let skipped = 0;
  const walk = async (curSrc: string, curDst: string): Promise<void> => {
    if (normalizePath(curSrc) === normalizePath(curDst)) return;
    const listed = await adapter.list(curSrc);
    await adapter.mkdir(curDst);
    // 先递归子目录（保留目录结构），再复制本层文件。
    // adapter.list() 的 folders 多数实现返回「完整 vault 相对路径」，但个别实现/测试桩只给目录名 ——
    // 两种都兼容，避免因路径形态差异漏拷子目录（数据安全优先）。
    for (const sub of listed.folders) {
      const subSrc = sub.includes('/') ? sub : `${curSrc}/${sub}`;
      // merge 且目标已存在时，目标目录可能就在源目录里；跳过它避免自嵌套无限递归。
      const normSub = normalizePath(subSrc);
      if (options.merge && (normSub === dst || normSub.startsWith(`${dst}/`))) continue;
      const name = subSrc.split('/').pop();
      if (!name) continue;
      await walk(subSrc, `${curDst}/${name}`);
    }
    for (const file of listed.files) {
      const name = file.split('/').pop();
      if (!name) continue;
      const target = `${curDst}/${name}`;
      try {
        if (options.merge && await adapter.exists(target)) {
          skipped++; // 同名文件保留目标侧，绝不覆盖
          continue;
        }
        const content = await adapter.read(file);
        // 原子复制：同目录临时文件 → 读回校验 → rename，避免中途中断留下 0 字节目标
        const tmp = normalizePath(`${target}.tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
        try {
          await adapter.write(tmp, content);
          if ((await adapter.read(tmp)) !== content) throw new Error('临时文件校验失败');
          if (typeof adapter.rename === 'function') await adapter.rename(tmp, target);
          else await adapter.write(target, content);
          copied++;
        } catch {
          await adapter.remove(tmp).catch(() => {});
          throw new Error('复制失败');
        }
      } catch {
        failed++; // 单文件失败跳过，不中断其余文件
      }
    }
  };

  try {
    await walk(src, dst);
  } catch (e) {
    new Notice(`迁移出错：${(e as Error)?.message || String(e)}。旧目录「${src}」未受影响，可重试。`);
    return;
  }

  const extra = skipped > 0 ? `，${skipped} 个同名文件保留目标侧未覆盖` : '';
  if (failed > 0) {
    new Notice(`已复制 ${copied} 个文件到「${dst}」${extra}，${failed} 个失败（旧目录「${src}」完整保留）。请重启插件并核对后再手动删除旧目录。`);
  } else {
    new Notice(`已将「${src}」的数据（含子目录）复制到「${dst}」${extra}。请重启插件以完全生效；旧目录可手动删除。`);
  }
}

/**
 * 目录类输入框的「提交式迁移」绑定：
 *  - 逐键只更新内存值（去抖落盘），【不】触发迁移；
 *  - 仅在失焦 / 回车提交时，若相对上次提交值发生变化，才执行迁移。
 * 避免逐键迁移创建一串中间目录、并反复整目录复制。
 */
export function bindFolderMigration(
  text: TextComponent,
  get: () => string,
  commit: (oldValue: string, newValue: string) => void | Promise<void>
): () => void {
  let last = get();
  const runCommit = (): void => {
    const now = get();
    if (now === last) return;
    const prev = last;
    last = now;
    Promise.resolve(commit(prev, now)).catch(() => { /* 迁移内部已自行提示，这里兜底吞掉 */ });
  };
  text.inputEl.addEventListener('blur', runCommit);
  text.inputEl.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      // 延后一个微任务：建议弹层也监听 Enter，先让它把「选中的完整路径」写进来，
      // 否则这里会先把输入中间态当成目标目录迁移。没有建议时同样会提交。
      void Promise.resolve().then(runCommit);
    }
  });
  // 供文件夹建议选中后显式调用：鼠标点建议时 Obsidian 可能先 blur 再派发 input，
  // 仅靠 blur 会读到旧值而漏迁移；建议选中后立即提交可覆盖这条路径。
  return runCommit;
}
