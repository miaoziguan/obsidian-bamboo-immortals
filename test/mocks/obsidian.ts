/**
 * 测试用 obsidian 内存 mock。
 * 提供 VaultStorage 实际用到的 API：normalizePath、TFile、parseYaml、stringifyYaml，
 * 以及内存版 vault.adapter。通过 vitest alias 注入，避免依赖真实 Obsidian 运行时。
 */
import { parse, stringify } from 'yaml';

export class TFile {
  path: string;
  constructor(path?: string) {
    this.path = path ?? '';
  }
}

export function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '');
}

/** YAML 解析/序列化（镜像 obsidian 的 parseYaml/stringifyYaml，测试用 yaml 包实现） */
/**
 * 测试桩：真实实现是 Obsidian 内置的 turndown 转换器（Tables/TaskList 等规则齐全）。
 * 单测只需要验证「宿主把 html 交给了它、并把返回值回传」这条链路，故只做最小标签剥离。
 */
export function htmlToMarkdown(html: string): string {
    return String(html == null ? '' : html).replace(/<[^>]+>/g, '').trim();
}

export function parseYaml(s: string): any {
  return parse(s);
}

export function stringifyYaml(obj: Record<string, unknown>): string {
  return stringify(obj, { lineWidth: -1, aliasDuplicateObjects: false });
}

/** requestUrl mock：默认抛错，测试可通过 __setRequestUrlHandler 注入行为 */
export interface RequestUrlResponse {
  status: number;
  arrayBuffer: ArrayBuffer;
  headers: Record<string, string>;
}
type RequestUrlHandler = (opts: { url: string; method?: string }) => Promise<RequestUrlResponse>;
let requestUrlHandler: RequestUrlHandler = async () => {
  throw new Error('requestUrl 未在测试中注入');
};
export function __setRequestUrlHandler(fn: RequestUrlHandler): void {
  requestUrlHandler = fn;
}
export function requestUrl(opts: { url: string; method?: string }): Promise<RequestUrlResponse> {
  return requestUrlHandler(opts);
}

/** 内存文件系统，按路径存字符串内容 */
export class MemoryAdapter {
  private store = new Map<string, string>();
  private binStore = new Map<string, ArrayBuffer>();

  async exists(p: string): Promise<boolean> {
    const n = normalizePath(p);
    return (
      this.store.has(n) ||
      this.binStore.has(n) ||
      [...this.store.keys()].some((k) => k.startsWith(n + '/'))
    );
  }

  async mkdir(p: string): Promise<void> {
    this.store.set(normalizePath(p), '__dir__');
  }

  async rmdir(p: string, recursive = false): Promise<void> {
    const n = normalizePath(p);
    if (recursive) {
      for (const k of [...this.store.keys()]) {
        if (k === n || k.startsWith(n + '/')) this.store.delete(k);
      }
    } else {
      this.store.delete(n);
    }
  }

  async read(p: string): Promise<string> {
    const n = normalizePath(p);
    const v = this.store.get(n);
    if (v === undefined) throw new Error('File not found: ' + n);
    return v;
  }

  async write(p: string, content: string): Promise<void> {
    this.store.set(normalizePath(p), content);
  }

  async rename(from: string, to: string): Promise<void> {
    const src = normalizePath(from), dst = normalizePath(to);
    if (!this.store.has(src)) throw new Error('File not found: ' + src);
    this.store.set(dst, this.store.get(src)!);
    this.store.delete(src);
  }

  async remove(p: string): Promise<void> {
    const n = normalizePath(p);
    this.store.delete(n);
    this.binStore.delete(n);
  }

  async writeBinary(p: string, data: ArrayBuffer): Promise<void> {
    this.binStore.set(normalizePath(p), data);
  }

  async readBinary(p: string): Promise<ArrayBuffer> {
    const n = normalizePath(p);
    const v = this.binStore.get(n);
    if (v === undefined) throw new Error('File not found: ' + n);
    return v;
  }

  async stat(p: string): Promise<{ type: 'file' | 'folder'; size: number } | null> {
    const n = normalizePath(p);
    if (this.binStore.has(n)) return { type: 'file', size: this.binStore.get(n)!.byteLength };
    const v = this.store.get(n);
    if (v === undefined) return null;
    if (v === '__dir__') return { type: 'folder', size: 0 };
    return { type: 'file', size: v.length };
  }

  async list(p: string): Promise<{ files: string[]; folders: string[] }> {
    const n = normalizePath(p);
    const files: string[] = [];
    const folders: string[] = [];
      for (const k of this.store.keys()) {
        if (k === n) continue;
        const v = this.store.get(k);
        if (v === '__dir__') {
          if (!k.startsWith(n + '/')) continue;
          const rest = k.slice(n.length + 1);
          // 对齐真实 Obsidian DataAdapter.list()：folders 返回完整 vault 相对路径（与 files 同形态），
          // 而不是目录名；这样测试才能暴露「把 folders 当目录名拼接」的路径 bug。
          if (!rest.includes('/')) folders.push(k);
          continue;
        }
        if (k.startsWith(n + '/')) {
          const rest = k.slice(n.length + 1);
          if (rest.includes('/')) folders.push(normalizePath(`${n}/${rest.split('/')[0]}`));
          else files.push(k);
        }
      }
    return { files, folders: [...new Set(folders)] };
  }

  /** 测试辅助：直接读结构 */
  snapshot(): Record<string, string> {
    return Object.fromEntries(this.store.entries());
  }
}

export class Plugin {
  app: any;
  manifest: any;
  constructor(app?: any, manifest?: any) { this.app = app; this.manifest = manifest; }
  async loadData(): Promise<unknown> { return null; }
  async saveData(_data: unknown): Promise<void> {}
  registerInterval(id: number): number { return id; }
  registerEvent(_ref: unknown): void {}
}

/** 最小 Modal 桩：仅保存 app，contentEl 提供无副作用的 DOM 方法 */
export class Modal {
  app: any;
  contentEl: any = {
    empty() {},
    addClass() {},
    createEl() {
      return {};
    },
    createDiv() {
      return {};
    },
  };
  scope: any;
  constructor(app: any) {
    this.app = app;
  }
  onOpen(): void {}
  onClose(): void {}
  close(): void {}
}

/** 最小 Notice 桩 */
export class Notice {
  /** 测试辅助：记录弹窗文案，便于断言去重与提示内容 */
  static messages: string[] = [];
  constructor(message?: string) { Notice.messages.push(message || ''); }
  static reset(): void { Notice.messages = []; }
}

/** App 类型桩（值导入场景下仅占位） */
export class App {}

/**
 * 最小设置控件桩：仅供设置页测试驱动真实 ResourcePage 的 onChange / blur / Enter 链路。
 * inputEl 提供 addEventListener/blur/dispatch，正好满足 bindFolderMigration 的契约。
 */
export class TextComponent {
  value = '';
  inputEl: any;
  constructor() {
    const listeners: Record<string, Array<(e?: any) => void>> = {};
    const dispatch = (type: string, e?: any) => (listeners[type] || []).forEach((fn) => fn(e));
    const self = this;
    this.inputEl = {
      get value() { return self.value; },
      set value(v: string) { self.value = v; },
      addEventListener: (type: string, fn: (e?: any) => void) => {
        (listeners[type] ||= []).push(fn);
      },
      blur: () => dispatch('blur'),
      dispatch: dispatch,
      dispatchEvent: (evt: { type: string }) => dispatch(evt.type, evt),
    };
  }
  setPlaceholder(_placeholder: string) { return this; }
  setValue(v: string) { this.value = v; return this; }
  onChange(fn: (value: string) => void) {
    this.inputEl.addEventListener('input', () => fn(this.value));
    return this;
  }
  /** 测试辅助：模拟用户逐键输入（Obsidian 每键触发一次 input 事件） */
  simulateInput(v: string) { this.value = v; this.inputEl.dispatchEvent({ type: 'input' }); }
}

/** 文件夹建议桩：记录实例，供测试验证目录框都已绑定并驱动选中回调 */
export class AbstractInputSuggest<T> {
  static created: AbstractInputSuggest<any>[] = [];
  /** 仅用于保留泛型参数（真实类 typing 需要） */
  readonly suggestType?: T;
  inputEl: any;
  /** 对应真实 PopoverSuggest.suggestEl，供建议弹层 mousedown 守卫绑事件 */
  suggestEl: any;
  constructor(_app: any, inputEl: any) {
    this.inputEl = inputEl;
    const listeners: Record<string, Array<(e?: any) => void>> = {};
    this.suggestEl = {
      addEventListener: (type: string, fn: (e?: any) => void) => {
        (listeners[type] ||= []).push(fn);
      },
      dispatch: (type: string, e?: any) => (listeners[type] || []).forEach((fn) => fn(e)),
    };
    AbstractInputSuggest.created.push(this);
  }
  setValue(v: string) { this.inputEl.value = v; }
  getValue(): string { return this.inputEl.value; }
  open() {}
  close() {}
}

export class TFolder {
  path: string;
  constructor(path = '') { this.path = path; }
  isRoot(): boolean { return this.path === ''; }
}

/** 最小 Setting 桩：记录实例与名字，测试据此取到「主题动效文件夹」的输入框 */
export class Setting {
  static created: Setting[] = [];
  name = '';
  desc = '';
  text?: TextComponent;
  constructor(_containerEl?: any) { Setting.created.push(this); }
  setName(name: string) { this.name = name; return this; }
  setDesc(desc: string) { this.desc = desc; return this; }
  setHeading() { return this; }
  addText(cb: (text: TextComponent) => void) {
    this.text = new TextComponent();
    cb(this.text);
    return this;
  }
  addToggle(cb: (t: any) => void) {
    cb({ setValue() { return this; }, onChange() { return this; } });
    return this;
  }
  addButton(cb: (b: any) => void) {
    cb({ setButtonText() { return this; }, onClick() { return this; } });
    return this;
  }
  addDropdown(cb: (d: any) => void) {
    cb({ addOption() { return this; }, setValue() { return this; }, onChange() { return this; } });
    return this;
  }
  then(fn: (s: Setting) => void) { fn(this); return this; }
}

export class SettingPage {
  title = '';
  containerEl: any = {
    addClass() {}, empty() {}, createEl() { return {}; }, createDiv() { return {}; },
  };
  display(): void {}
}

export class PluginSettingTab {
  constructor(_app: any, _plugin: any) {}
  hide(): void {}
}

export class ItemView {
  containerEl: any = {
    addClass() {}, empty() {}, createEl() { return {}; }, createDiv() { return {}; },
  };
  constructor(_leaf?: any) {}
}

/** 构造一个挂载了 MemoryAdapter 的伪 App */
export function createMockApp() {
  const adapter = new MemoryAdapter();
  const app = {
    vault: {
      adapter,
      getAllLoadedFiles: () => [],
      getAbstractFileByPath: () => null,
      process: async (file: unknown, fn: (data: string) => string) => {
        const p = (file as any)?.path ?? (file as string);
        const current = (await adapter.exists(p)) ? await adapter.read(p) : '{}';
        const next = fn(current);
        await adapter.write(p, next);
        return next;
      },
      create: async (p: string, content: string) => {
        adapter.write(p, content);
      },
    },
  };
  return { app, adapter };
}
