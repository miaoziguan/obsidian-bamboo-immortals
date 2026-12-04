import { AbstractInputSuggest, App, TextComponent, TFolder } from 'obsidian';

/** 目录输入框的提交时机提示：输入过程只改内存值，回车/失焦才落盘并触发迁移。 */
export const FOLDER_COMMIT_HINT = '输入时不会改动目录；按回车或离开输入框后生效。';

/** 带上统一的提交提示，避免用户把「输入中间态」误认为数据丢失。 */
export function withFolderHint(desc: string): string {
  return `${desc} ${FOLDER_COMMIT_HINT}`;
}

/** 只做扫描过滤、不做目录迁移的输入框：值逐键保存，但已打开的视图需要重载才会重新取路径。 */
export const NOISE_FOLDER_HINT = '输入即保存到设置；新开视图生效，已打开视图请重载。';

/**
 * Obsidian 原生文件夹建议：只提示 Vault 里已存在的文件夹。
 * 选中时用一次 setValue 填入完整路径并派发 input，沿用 TextComponent 既有的
 * onChange（内存更新 + 去抖落盘），随后显式触发一次迁移提交。
 *
 * 两个必须同时存在的防护：
 *  - 建议弹层的 mousedown 要 preventDefault，否则 Obsidian 会先 blur 输入框，
 *    blur 提交读到的是输入中间态，会建出 B / Ba 之类前缀目录；
 *  - 选中后要显式提交，因为阻止 blur 后不会再有失焦事件来触发迁移。
 */
export class FolderInputSuggest extends AbstractInputSuggest<TFolder> {
  private readonly inputEl: HTMLInputElement;
  private readonly folders: TFolder[];
  private readonly onSelected?: () => void;
  private mousedownGuardBound = false;

  constructor(app: App, inputEl: HTMLInputElement, onSelected?: () => void) {
    super(app, inputEl);
    this.inputEl = inputEl;
    this.onSelected = onSelected;
    this.folders = app.vault
      .getAllLoadedFiles()
      .filter((f): f is TFolder => f instanceof TFolder && !f.isRoot())
      .sort((a, b) => a.path.localeCompare(b.path));
    this.bindMousedownGuard();
  }

  /** suggestEl 由 Obsidian 内部创建，官方 d.ts 未声明，运行时存在；弹层打开时再补绑一次。 */
  private bindMousedownGuard(): void {
    const el = (this as unknown as { suggestEl?: HTMLElement }).suggestEl;
    if (!el || this.mousedownGuardBound) return;
    this.mousedownGuardBound = true;
    el.addEventListener('mousedown', (e) => e.preventDefault());
  }

  open(): void {
    super.open();
    this.bindMousedownGuard();
  }

  protected getSuggestions(query: string): TFolder[] {
    const q = query.trim().toLowerCase();
    return this.folders
      .filter((folder) => !q || folder.path.toLowerCase().includes(q))
      .slice(0, 50);
  }

  renderSuggestion(folder: TFolder, el: HTMLElement): void {
    el.setText(folder.path);
  }

  selectSuggestion(folder: TFolder, _evt: MouseEvent | KeyboardEvent): void {
    this.setValue(folder.path);
    // Obsidian 的 AbstractInputSuggest.setValue 不派发 input，手动派发才能走 onChange。
    this.inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    this.close();
    // mousedown 已阻止 blur，这里必须显式提交，否则选完目录不会迁移。
    this.onSelected?.();
  }
}

/** 给目录输入框挂上文件夹建议，并把提交时机写进原生 title（悬停即可见）。 */
export function bindFolderSuggest(app: App, text: TextComponent, onSelected?: () => void): void {
  text.inputEl.title = FOLDER_COMMIT_HINT;
  new FolderInputSuggest(app, text.inputEl, onSelected);
}
