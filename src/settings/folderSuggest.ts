import { AbstractInputSuggest, App, TextComponent, TFolder } from 'obsidian';

/** 目录输入框的提交时机提示：输入过程只改内存值，回车/失焦才落盘并触发迁移。 */
export const FOLDER_COMMIT_HINT = '输入时不会改动目录；按回车或离开输入框后生效。';

/** 带上统一的提交提示，避免用户把「输入中间态」误认为数据丢失。 */
export function withFolderHint(desc: string): string {
  return `${desc} ${FOLDER_COMMIT_HINT}`;
}

/**
 * Obsidian 原生文件夹建议：只提示 Vault 里已存在的文件夹。
 * 选中时用一次 setValue 填入完整路径并派发 input，沿用 TextComponent 既有的
 * onChange（内存更新 + 去抖落盘）；目录迁移仍由 blur/Enter 一次性提交，
 * 因此不会产生 B / Ba 之类的中间目录。
 */
export class FolderInputSuggest extends AbstractInputSuggest<TFolder> {
  private readonly inputEl: HTMLInputElement;
  private readonly folders: TFolder[];

  constructor(app: App, inputEl: HTMLInputElement) {
    super(app, inputEl);
    this.inputEl = inputEl;
    this.folders = app.vault
      .getAllLoadedFiles()
      .filter((f): f is TFolder => f instanceof TFolder && !f.isRoot())
      .sort((a, b) => a.path.localeCompare(b.path));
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
  }
}

/** 给目录输入框挂上文件夹建议，并把提交时机写进原生 title（悬停即可见）。 */
export function bindFolderSuggest(app: App, text: TextComponent): void {
  text.inputEl.title = FOLDER_COMMIT_HINT;
  new FolderInputSuggest(app, text.inputEl);
}
