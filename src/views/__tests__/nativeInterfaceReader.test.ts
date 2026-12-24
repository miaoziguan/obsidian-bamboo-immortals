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

  it('highlightTextInBody 用 body.doc 建 Range/TreeWalker、用 body.createEl 建 mark', () => {
    (globalThis as any).NodeFilter = { SHOW_TEXT: 4 };
    const view = Object.create(BambooReaderView.prototype);
    const mark: any = { className: '', setAttribute: vi.fn(), remove: vi.fn() };
    const range: any = { setStart: vi.fn(), setEnd: vi.fn(), surroundContents: vi.fn() };
    const textNode: any = { data: '你好世界', parentElement: null };
    const walker: any = { nextNode: vi.fn().mockReturnValueOnce(textNode).mockReturnValue(null) };
    const doc: any = {
      createTreeWalker: vi.fn(() => walker),
      createRange: vi.fn(() => range),
    };
    const body: any = {
      doc,
      ownerDocument: doc,
      createEl: vi.fn((_tag: string, opts: any) => { mark.className = opts.cls; return mark; }),
    };

    view.highlightTextInBody(body, '世界');
    expect(doc.createTreeWalker).toHaveBeenCalledWith(body, expect.anything());
    expect(doc.createRange).toHaveBeenCalledTimes(1);
    expect(body.createEl).toHaveBeenCalledWith('mark', { cls: 'bm-anno-hl' });
    expect(mark.className).toBe('bm-anno-hl');
    expect(range.setStart).toHaveBeenCalledWith(textNode, 2);
    expect(range.setEnd).toHaveBeenCalledWith(textNode, 4);
    expect(range.surroundContents).toHaveBeenCalledWith(mark);
    expect(mark.remove).not.toHaveBeenCalled();
  });

  it('包围失败时摘除临时 mark，不留空高亮节点', () => {
    (globalThis as any).NodeFilter = { SHOW_TEXT: 4 };
    const view = Object.create(BambooReaderView.prototype);
    const mark: any = { className: '', setAttribute: vi.fn(), remove: vi.fn() };
    const range: any = {
      setStart: vi.fn(), setEnd: vi.fn(),
      surroundContents: vi.fn(() => { throw new Error('cross-document'); }),
    };
    const textNode: any = { data: '你好世界', parentElement: null };
    const walker: any = { nextNode: vi.fn().mockReturnValueOnce(textNode).mockReturnValue(null) };
    const doc: any = { createTreeWalker: vi.fn(() => walker), createRange: vi.fn(() => range) };
    const body: any = { doc, ownerDocument: doc, createEl: vi.fn(() => mark) };

    expect(() => view.highlightTextInBody(body, '世界')).not.toThrow();
    expect(mark.remove).toHaveBeenCalledTimes(1);
  });
});
