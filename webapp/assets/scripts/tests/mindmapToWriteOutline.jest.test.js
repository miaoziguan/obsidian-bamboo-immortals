/**
 * @jest-environment jsdom
 */
// 思维子弹选区 → 写作模式「一张大纲卡」：工具条动作 + 单块注入编排。
// 关键契约：单块 chunks（恰好一张 ul 卡）、切档前抓完选区快照、长选区先确认。
const { loadModule } = require('./__helpers__/testUtils');

loadModule('handlers/features/twConfig.js', []);
const { MindmapFeature } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature']);

const { WritingDoc } = loadModule('handlers/features/writingDoc.js', ['WritingDoc']);
global.WritingDoc = WritingDoc;
global.prepareImport = (raw) => ({ text: String(raw || ''), truncated: false });

global.ModeController = {
  setMode: jest.fn(async (ctx, mode) => { ctx.ctrl._mode = mode; }),
  createWritingGroup: jest.fn(async () => true),
};
const { TypewriterFeature } = loadModule('handlers/features/typewriterFeature.js', ['TypewriterFeature'], {
  FONTS: ['modern'], PAPERS: ['plain'], MARKET_FONTS: [],
  Toast: { showToast: jest.fn() },
  ViewportCuller: { setGeom: jest.fn(), removeGeom: jest.fn() },
  CanvasViewport: { scaleOf: () => 1, clamp: (v) => v, getScale: () => 1 },
  MindmapFeature: { teardown: jest.fn() },
  TypewriterStore: { invalidateWritingIndex: jest.fn() },
  MaterialMarket: { toggle: jest.fn() },
});

function mmFake(ids, content = '- 根\n  - 子', title = '根') {
  const mm = {
    _selId: null,
    _selSet: new Set(),
    getSelectedIds: jest.fn(() => ids),
    buildOutlineCard: jest.fn(() => ({ content, title })),
    _msg: jest.fn(),
    _ctrl: { _sendMindmapOutlineToWrite: jest.fn(async () => true) },
  };
  return mm;
}

describe('MindmapFeature._sendToWriteOutline（选区工具条动作）', () => {
  afterEach(() => {
    if (window.confirm && window.confirm.mockRestore) window.confirm.mockRestore();
  });

  test('无选中：提示且不调用委托', async () => {
    const mm = mmFake([]);
    expect(await MindmapFeature._sendToWriteOutline.call(mm)).toBe(false);
    expect(mm.buildOutlineCard).not.toHaveBeenCalled();
    expect(mm._ctrl._sendMindmapOutlineToWrite).not.toHaveBeenCalled();
    expect(mm._msg).toHaveBeenCalledWith('请先选中要发送的子弹');
  });

  test('正常发送：大纲正文/标题透传给委托，成功提示', async () => {
    const mm = mmFake(['a', 'b']);
    expect(await MindmapFeature._sendToWriteOutline.call(mm)).toBe(true);
    expect(mm.buildOutlineCard).toHaveBeenCalledWith(['a', 'b']);
    expect(mm._ctrl._sendMindmapOutlineToWrite).toHaveBeenCalledWith('- 根\n  - 子', '根·大纲', 2);
    expect(mm._msg).not.toHaveBeenCalled();   // 成功提示由委托方在组建好后给出
  });

  test('长选区：用户取消则不发送', async () => {
    const long = '- 根\n' + Array.from({ length: 300 }, (_, i) => '  - 子弹' + i).join('\n');
    const mm = mmFake(['a'], long);
    window.confirm = jest.fn(() => false);
    expect(await MindmapFeature._sendToWriteOutline.call(mm)).toBe(false);
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('不自动拆分'));
    expect(mm._ctrl._sendMindmapOutlineToWrite).not.toHaveBeenCalled();
  });

  test('长选区：用户确认后照常发送', async () => {
    const long = '- 根\n' + Array.from({ length: 300 }, (_, i) => '  - 子弹' + i).join('\n');
    const mm = mmFake(['a'], long);
    window.confirm = jest.fn(() => true);
    expect(await MindmapFeature._sendToWriteOutline.call(mm)).toBe(true);
    expect(mm._ctrl._sendMindmapOutlineToWrite).toHaveBeenCalledWith(long, '根·大纲', 1);
  });

  test('委托抛错：不外抛，给出失败提示', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const mm = mmFake(['a']);
    mm._ctrl._sendMindmapOutlineToWrite.mockImplementationOnce(async () => { throw new Error('boom'); });
    expect(await MindmapFeature._sendToWriteOutline.call(mm)).toBe(false);
    expect(mm._msg).toHaveBeenCalledWith('发送失败，画布可能正忙');
    warn.mockRestore();
  });
});

describe('TypewriterFeature._sendMindmapOutlineToWrite（单块注入编排）', () => {
  function fake(mode) {
    return {
      _mode: mode, _state: {}, _showScreenMsg: jest.fn(), _el: {},
      _whenMounted: jest.fn(async () => true),
    };
  }
  beforeEach(() => {
    global.ModeController.setMode.mockClear();
    global.ModeController.createWritingGroup.mockClear();
  });

  test('已在写作档：不切档，chunks 恰好一块且为 ul，标题透传', async () => {
    const c = fake('write');
    const md = '- 根\n  - 备注：细节\n  - 子';
    expect(await TypewriterFeature._sendMindmapOutlineToWrite.call(c, md, '我的大纲')).toBe(true);
    expect(global.ModeController.setMode).not.toHaveBeenCalled();
    const opts = global.ModeController.createWritingGroup.mock.calls[0][1];
    expect(opts.title).toBe('我的大纲');
    expect(opts.notePath).toBe(null);
    expect(opts.chunks).toEqual([{ text: md, level: 'ul' }]);   // 一张大纲卡，不切块
    expect(c._showScreenMsg).toHaveBeenCalledWith(expect.stringContaining('已新建写作组〈我的大纲〉：1 张大纲卡'), 1800);
  });

  test('用户文本原样保留（不经过 HTML 剥离）', async () => {
    const c = fake('write');
    await TypewriterFeature._sendMindmapOutlineToWrite.call(c, '- <重点> 与 <细节>', 't');
    const opts = global.ModeController.createWritingGroup.mock.calls[0][1];
    expect(opts.chunks[0].text).toBe('- <重点> 与 <细节>');
  });

  test('不在写作档：先切档再建组', async () => {
    const c = fake('notes');
    expect(await TypewriterFeature._sendMindmapOutlineToWrite.call(c, '- 根', 't')).toBe(true);
    expect(global.ModeController.setMode).toHaveBeenCalledWith({ state: c._state, ctrl: c }, 'write');
    expect(global.ModeController.createWritingGroup).toHaveBeenCalled();
    expect(global.ModeController.setMode.mock.invocationCallOrder[0])
      .toBeLessThan(global.ModeController.createWritingGroup.mock.invocationCallOrder[0]);
  });

  test('空大纲：提示且不建组', async () => {
    const c = fake('write');
    expect(await TypewriterFeature._sendMindmapOutlineToWrite.call(c, '  \n ', 't')).toBe(false);
    expect(c._showScreenMsg).toHaveBeenCalled();
    expect(global.ModeController.createWritingGroup).not.toHaveBeenCalled();
  });

  test('切档被拒 / 建组被拒：不谎报成功', async () => {
    const c1 = fake('notes');
    global.ModeController.setMode.mockImplementationOnce(async () => { /* 忙碌被拒，_mode 未变 */ });
    expect(await TypewriterFeature._sendMindmapOutlineToWrite.call(c1, '- 根', 't')).toBe(false);
    expect(global.ModeController.createWritingGroup).not.toHaveBeenCalled();

    const c2 = fake('write');
    global.ModeController.createWritingGroup.mockImplementationOnce(async () => false);
    expect(await TypewriterFeature._sendMindmapOutlineToWrite.call(c2, '- 根', 't')).toBe(false);
    expect(c2._showScreenMsg).toHaveBeenCalled();
  });

  test('尚未挂载：不切档也不建组', async () => {
    const c = fake('write');
    c._whenMounted = jest.fn(async () => false);
    expect(await TypewriterFeature._sendMindmapOutlineToWrite.call(c, '- 根', 't')).toBe(false);
    expect(global.ModeController.createWritingGroup).not.toHaveBeenCalled();
    expect(global.ModeController.setMode).not.toHaveBeenCalled();
  });
});
