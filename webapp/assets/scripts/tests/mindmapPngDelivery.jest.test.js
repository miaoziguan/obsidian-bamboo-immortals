/**
 * @jest-environment jsdom
 *
 * 思维子弹选区 PNG 的交付编排回归锁：
 *  - 目录必须读 mmExportFolder（与 Markdown 同目录键，不新增设置）；
 *  - save/copy/both 三项互不越界，复制失败不阻断落盘；
 *  - 生成失败要有可见提示，不能留下半个文件。
 */
const { loadModule } = require('./__helpers__/testUtils');

loadModule('handlers/features/twConfig.js', []);
global.ModePolicy = loadModule('handlers/features/modePolicy.js', ['ModePolicy']).ModePolicy;
global.renderMindmapPng = jest.fn(async () => ({ base64: 'QUJD', width: 800, height: 600 }));
const { ModeController } = loadModule('handlers/features/ModeController.js', ['ModeController']);
ModeController.downloadPng = jest.fn();

global.MindmapFeature = {
  _nodes: [{ id: 'a', text: '测试', x: 0, y: 0 }],
  _links: [],
  _style: 1,
};

function harness(overrides = {}) {
  const msgs = [];
  window.storageManager = {
    getExportAction: jest.fn(async () => 'both'),
    getExportFolder: jest.fn(async () => '画中卷/导图图片'),
    exportPng: jest.fn(async () => ({ ok: true })),
    copyPng: jest.fn(async () => ({ ok: true })),
    ...overrides,
  };
  window.SettingsModal = { mmExportFolder: '思维子弹', pngExportAction: 'both' };
  const ctrl = {
    _showScreenMsg: (m) => msgs.push(m),
    _stamp: () => '20260102-120000',
  };
  return { ctrl, msgs, sm: window.storageManager };
}

beforeEach(() => {
  global.renderMindmapPng.mockClear();
  global.renderMindmapPng.mockResolvedValue({ base64: 'QUJD', width: 800, height: 600 });
  ModeController.downloadPng.mockClear();
});

test('默认 both：渲染一次，落到 mmExportFolder 且时间戳命名，并复制到剪贴板', async () => {
  const { ctrl, msgs, sm } = harness();
  await ModeController.exportMindmapPng({ state: {}, ctrl }, {
    selectedIds: ['a'], noteTexts: new Map(), title: '测试',
  });
  expect(global.renderMindmapPng).toHaveBeenCalledTimes(1);
  const payload = global.renderMindmapPng.mock.calls[0][0];
  expect(payload.nodes).toBe(global.MindmapFeature._nodes);
  expect(payload.style).toBe(1);
  expect(sm.getExportFolder).toHaveBeenCalledWith('mmExportFolder', '思维子弹');
  expect(sm.exportPng).toHaveBeenCalledTimes(1);
  expect(sm.exportPng.mock.calls[0][0]).toBe('画中卷/导图图片/测试 分享 20260102-120000.png');
  expect(sm.copyPng).toHaveBeenCalledWith('QUJD');
  expect(msgs[msgs.length - 1]).toContain('已复制到剪贴板');
  expect(ModeController.downloadPng).not.toHaveBeenCalled();
});

test('预览走 1x 渲染，返回可直接显示的 data URL', async () => {
  const { ctrl } = harness();
  const url = await ModeController.renderMindmapPngPreview(
    { state: {}, ctrl },
    { selectedIds: ['a'], noteTexts: new Map(), title: '测试' },
  );
  expect(url).toBe('data:image/png;base64,QUJD');
  const [input, opts] = global.renderMindmapPng.mock.calls[0];
  expect(opts.scale).toBe(1);
  expect(input.title).toBe('测试');
  expect(input.selectedIds).toEqual(['a']);
  expect(input.layout).toBeUndefined();
});

test('仅复制：不读目录、不落盘，也不触发浏览器下载', async () => {
  const { ctrl, sm } = harness();
  await ModeController.exportMindmapPng({ state: {}, ctrl }, {
    action: 'copy', selectedIds: ['a'], noteTexts: new Map(), title: '测试',
  });
  expect(sm.getExportFolder).not.toHaveBeenCalled();
  expect(sm.exportPng).not.toHaveBeenCalled();
  expect(sm.copyPng).toHaveBeenCalledTimes(1);
  expect(ModeController.downloadPng).not.toHaveBeenCalled();
});

test('剪贴板失败不影响落盘，提示明说不可用', async () => {
  const { ctrl, msgs, sm } = harness({ copyPng: jest.fn(async () => null) });
  await ModeController.exportMindmapPng({ state: {}, ctrl }, {
    selectedIds: ['a'], noteTexts: new Map(), title: '测试',
  });
  expect(sm.exportPng).toHaveBeenCalledTimes(1);
  expect(msgs[msgs.length - 1]).toContain('剪贴板不可用');
});

test('生成失败：只给提示，不写盘也不复制', async () => {
  const { ctrl, msgs, sm } = harness();
  global.renderMindmapPng.mockRejectedValueOnce(new Error('导出尺寸不可用'));
  await ModeController.exportMindmapPng({ state: {}, ctrl }, {
    selectedIds: ['a'], noteTexts: new Map(), title: '测试',
  });
  expect(msgs[msgs.length - 1]).toContain('PNG 生成失败：导出尺寸不可用');
  expect(sm.exportPng).not.toHaveBeenCalled();
  expect(sm.copyPng).not.toHaveBeenCalled();
});

test('写盘失败回退浏览器下载', async () => {
  const { ctrl, msgs, sm } = harness({ exportPng: jest.fn(async () => ({ ok: false })) });
  await ModeController.exportMindmapPng({ state: {}, ctrl }, {
    selectedIds: ['a'], noteTexts: new Map(), title: '测试',
  });
  expect(ModeController.downloadPng).toHaveBeenCalledTimes(1);
  expect(msgs[msgs.length - 1]).toContain('已通过浏览器下载保存 PNG');
});
