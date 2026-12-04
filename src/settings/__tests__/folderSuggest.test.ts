import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AbstractInputSuggest, Setting, TFolder, TextComponent, createMockApp } from '../../../test/mocks/obsidian';
import { FolderInputSuggest, bindFolderSuggest, withFolderHint, FOLDER_COMMIT_HINT, NOISE_FOLDER_HINT } from '../folderSuggest';
import { PluginSettings } from '../PluginSettings';

/**
 * 目录输入框 UX：Obsidian 原生文件夹建议 + 提交时机提示。
 *
 * 设计约束：选中建议只做一次 setValue（派发 input → 走既有 onChange 写内存），
 * 迁移仍由 blur/Enter 提交 —— 不能因为「选择器」把逐键迁移的老 bug 带回来。
 */

function appWithFolders(paths: string[]): any {
  const { app } = createMockApp();
  (app.vault as any).getAllLoadedFiles = () => [...paths.map((p) => new TFolder(p)), new TFolder('')];
  return app;
}

const el = (): any => ({ text: '', setText(v: string) { this.text = v; return this; } });

describe('withFolderHint：把提交时机写进设置说明', () => {
  it('保留原描述并追加统一提示', () => {
    const desc = withFolderHint('原始说明');
    expect(desc).toContain('原始说明');
    expect(desc).toContain(FOLDER_COMMIT_HINT);
  });
});

describe('FolderInputSuggest：只提示已有文件夹，选中即一次写入', () => {
  it('过滤掉根目录与不匹配项', () => {
    const suggest = new FolderInputSuggest(appWithFolders(['00. Assets', '00. Assets/Bamboo', '日记']), {} as any);
    const all = (suggest as any).getSuggestions('');
    expect(all.map((f: TFolder) => f.path)).toEqual(['00. Assets', '00. Assets/Bamboo', '日记']);

    const hit = (suggest as any).getSuggestions('bamb');
    expect(hit.map((f: TFolder) => f.path)).toEqual(['00. Assets/Bamboo']);
  });

  it('renderSuggestion 显示完整路径', () => {
    const suggest = new FolderInputSuggest(appWithFolders(['00. Assets/Bamboo']), {} as any);
    const target = el();
    suggest.renderSuggestion(new TFolder('00. Assets/Bamboo') as any, target as any);
    expect(target.text).toBe('00. Assets/Bamboo');
  });

  it('选中建议 = 一次 setValue + 一次 input 事件（不会逐字符触发）', () => {
    const app = appWithFolders(['00. Assets/Bamboo']);
    const text = new TextComponent();
    const changes: string[] = [];
    text.onChange((v) => changes.push(v));

    bindFolderSuggest(app as any, text as any);
    const suggest = AbstractInputSuggest.created[AbstractInputSuggest.created.length - 1] as unknown as FolderInputSuggest;
    suggest.selectSuggestion(new TFolder('00. Assets/Bamboo') as any, {} as any);

    expect(text.value).toBe('00. Assets/Bamboo');
    expect(changes).toEqual(['00. Assets/Bamboo']);
  });

  it('选中建议后显式触发迁移提交（不依赖 blur）', () => {
    const app = appWithFolders(['00. Assets/Bamboo']);
    const text = new TextComponent();
    const onSelected = vi.fn();
    bindFolderSuggest(app as any, text as any, onSelected);
    const suggest = AbstractInputSuggest.created[AbstractInputSuggest.created.length - 1] as unknown as FolderInputSuggest;
    suggest.selectSuggestion(new TFolder('00. Assets/Bamboo') as any, {} as any);
    expect(onSelected).toHaveBeenCalledTimes(1);
  });

  it('建议弹层的 mousedown 被阻止，避免提前 blur 提交输入中间态', () => {
    const app = appWithFolders(['00. Assets/Bamboo']);
    const text = new TextComponent();
    bindFolderSuggest(app as any, text as any);
    const suggest = AbstractInputSuggest.created[AbstractInputSuggest.created.length - 1] as unknown as FolderInputSuggest;
    const preventDefault = vi.fn();
    ((suggest as any).suggestEl as any).dispatch('mousedown', { preventDefault });
    expect(preventDefault).toHaveBeenCalled();
  });

  it('绑定同时把提交提示写进输入框 title', () => {
    const text = new TextComponent();
    bindFolderSuggest(appWithFolders([]) as any, text as any);
    expect((text.inputEl as any).title).toBe(FOLDER_COMMIT_HINT);
  });
});

describe('设置面板：所有目录输入框都带选择器与提示', () => {
  beforeEach(() => {
    (Setting as any).created.length = 0;
    AbstractInputSuggest.created.length = 0;
    vi.stubGlobal('window', { setTimeout: () => 1, clearTimeout: () => {} });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('资源/数据/导出三个页面的目录框全部绑定，且说明里都有提交提示', () => {
    const { app } = createMockApp();
    const plugin = {
      app,
      settings: {
        themePath: '竹林动效主题', noisePath: '', dataPath: 'bamboo-review',
        writeStoreFolder: 'typewriter-writing', notesStoreFolder: 'typewriter-notes',
        mindmapStoreFolder: 'typewriter-mindmap', mmExportFolder: '思维子弹',
        noteExportFolder: '便签', writeExportFolder: 'MD可视化写作', pngExportFolder: '便签',
      },
      saveSettings: vi.fn(),
    };
    const tab = new PluginSettings(app as any, plugin as any);
    for (const page of ['资源', '数据', '导出']) {
      const def = (tab.getSettingDefinitions() as any[]).find((d) => d.name === page);
      def.page().display();
    }

    const inputs = (Setting as any).created.filter((s: any) => s.text);
    expect(inputs).toHaveLength(10); // 资源 2 + 数据 4 + 导出 4
    for (const s of inputs) {
      expect(AbstractInputSuggest.created).toContainEqual(
        expect.objectContaining({ inputEl: s.text.inputEl })
      );
      const hint = s.name === '白噪音文件夹' ? NOISE_FOLDER_HINT : FOLDER_COMMIT_HINT;
      expect(s.desc).toContain(hint);
      expect((s.text.inputEl as any).title).toBe(hint);
    }
  });
});
