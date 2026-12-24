import { describe, it, expect, vi, afterEach } from 'vitest';
import { BambooReaderView } from '../BambooReaderView';

/**
 * 手机 Native interface 下阅读视图独立 document 的回归锁。
 * Range/TreeWalker/元素必须与正文所属 document 一致，否则跨 document 会抛 WrongDocumentError。
 */

describe('BambooReaderView 独立 document 适配', () => {
  afterEach(() => {
    delete (globalThis as any).NodeFilter;
  });

  it('viewDoc/viewWin 取视图所属 document/window', () => {
    const view = Object.create(BambooReaderView.prototype);
    const sidebarWin = {};
    const sidebarDoc = { win: sidebarWin };
    view.containerEl = { doc: sidebarDoc, win: sidebarWin };
    expect(view.viewDoc).toBe(sidebarDoc);
    expect(view.viewWin).toBe(sidebarWin);
  });

  it('highlightTextInBody 全部使用 body.doc，不碰全局 document', () => {
    (globalThis as any).NodeFilter = { SHOW_TEXT: 4 };
    const view = Object.create(BambooReaderView.prototype);
    const mark: any = { className: '', setAttribute: vi.fn() };
    const range: any = { setStart: vi.fn(), setEnd: vi.fn(), surroundContents: vi.fn() };
    const textNode: any = { data: '你好世界', parentElement: null };
    const walker: any = { nextNode: vi.fn().mockReturnValueOnce(textNode).mockReturnValue(null) };
    const doc: any = {
      createTreeWalker: vi.fn(() => walker),
      createRange: vi.fn(() => range),
      createElement: vi.fn(() => mark),
    };
    const body: any = { doc, ownerDocument: doc };

    view.highlightTextInBody(body, '世界');
    expect(doc.createTreeWalker).toHaveBeenCalledWith(body, expect.anything());
    expect(doc.createRange).toHaveBeenCalledTimes(1);
    expect(doc.createElement).toHaveBeenCalledWith('mark');
    expect(mark.className).toBe('bm-anno-hl');
    expect(range.setStart).toHaveBeenCalledWith(textNode, 2);
    expect(range.setEnd).toHaveBeenCalledWith(textNode, 4);
    expect(range.surroundContents).toHaveBeenCalledWith(mark);
  });
});
