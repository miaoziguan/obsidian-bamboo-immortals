/**
 * @jest-environment jsdom
 *
 * 思维子弹工具条 PNG 按钮的语义回归锁：
 *  单击 = 打开预览浮层；复制只走浮层按钮，不落库、不读目录；展开态决定哪些备注进图。
 */
const { loadModule } = require('./__helpers__/testUtils');

global.noteCardBox = loadModule('handlers/features/mindmapNoteCard.js', ['noteCardBox']).noteCardBox;
const { MindmapFeature } = loadModule('handlers/features/mindmapFeature.js', ['MindmapFeature']);

function makeMM() {
  const mm = Object.create(MindmapFeature);
  mm._ctrl = { _exportMindmapPng: jest.fn(async () => ({ ok: true })) };
  mm._selId = 'a';
  mm._selSet = new Set(['a', 'b']);
  // 收起卡片会从 _noteCards 删除；未展开备注留在节点模型 n.note 里
  mm._nodes = [
    { id: 'a', text: '甲方', note: '展开的备注' },
    { id: 'b', text: '乙方', note: '未展开不进图' },
  ];
  mm._noteCards = new Map([
    ['a', { open: true, input: { value: '展开的备注' } }],
  ]);
  mm._msg = jest.fn();
  mm._nodeById = function (id) { return this._nodes.find((n) => n.id === id); };
  return mm;
}

test('分享卡预览浮层层级高于节点笔记浮层', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(__dirname, '../../styles/mindmap.css'), 'utf8');
  const noteZ = Number(css.match(/\.tw-mm-note-pop\s*\{[^}]*z-index:\s*(\d+)/)[1]);
  const previewZ = Number(css.match(/\.tw-mm-png-preview\s*\{[^}]*z-index:\s*(\d+)/)[1]);
  expect(previewZ).toBeGreaterThan(noteZ);
});

test('工具条点击显式传 action=copy：不落库、不读目录，只交给复制链路', async () => {
  const mm = makeMM();
  await mm._exportSelectionPng();
  expect(mm._ctrl._exportMindmapPng).toHaveBeenCalledTimes(1);
  const payload = mm._ctrl._exportMindmapPng.mock.calls[0][0];
  expect(payload.action).toBe('copy');
  expect(payload.selectedIds).toEqual(['a', 'b']);
  expect(payload.title).toBe('甲方');
  expect(payload.noteTexts.get('a')).toBe('展开的备注');
  expect(payload.noteTexts.has('b')).toBe(false);
  expect(payload.collapsedNoteCount).toBe(1);
  expect(payload.theme).toBeUndefined();
});

test('未展开备注计数只算选区内、非空、未展开的备注', async () => {
  const mm = makeMM();
  mm._nodes = [
    { id: 'a', text: '甲方', note: '' },
    { id: 'b', text: '乙方', note: '' },
    { id: 'c', text: '丙方', note: '选区外，不算' },
  ];
  mm._noteCards.clear();
  await mm._exportSelectionPng();
  const payload = mm._ctrl._exportMindmapPng.mock.calls[0][0];
  expect(payload.collapsedNoteCount).toBe(0);
  expect(payload.noteTexts.size).toBe(0);
});

test('卡片收起后仍能从节点模型数出未展开备注', async () => {
  const mm = makeMM();
  mm._noteCards.clear();   // 全部收起：真实运行时卡片会从 Map 删除
  await mm._exportSelectionPng();
  const payload = mm._ctrl._exportMindmapPng.mock.calls[0][0];
  expect(payload.collapsedNoteCount).toBe(2);
  expect(payload.noteTexts.size).toBe(0);
});

test('临时标题覆盖分享卡标题，但不写回节点文本', async () => {
  const mm = makeMM();
  mm._pngTitleOverride = '季度复盘';
  await mm._exportSelectionPng();
  const payload = mm._ctrl._exportMindmapPng.mock.calls[0][0];
  expect(payload.title).toBe('季度复盘');
  expect(mm._nodes[0].text).toBe('甲方');
});

test('预览里改标题：更新 payload 并防抖刷新预览', () => {
  jest.useFakeTimers();
  try {
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const mm = makeMM();
    mm._el = layer;
    mm._renderPngPreview = jest.fn();
    mm._pngPreviewPayload = mm._collectPngPayload();
    const pop = mm._ensurePngPreview();
    const input = pop.querySelector('.tw-mm-png-preview-title');
    expect(input).not.toBeNull();
    expect(input.maxLength).toBe(24);
    input.value = '  自定义标题  ';
    input.dispatchEvent(new Event('input'));
    expect(mm._pngTitleOverride).toBe('自定义标题');
    expect(mm._pngPreviewPayload.title).toBe('自定义标题');
    jest.advanceTimersByTime(199);
    expect(mm._renderPngPreview).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(mm._renderPngPreview).toHaveBeenCalledTimes(1);
    document.body.replaceChildren();
  } finally { jest.useRealTimers(); }
});

test('标题留空回退默认标题，且缓存 key 随标题变化', async () => {
  const layer = document.createElement('div');
  document.body.appendChild(layer);
  const mm = makeMM();
  mm._el = layer;
  mm._ctrl._renderMindmapPngPreview = jest.fn(async () => 'data:image/png;base64,QUJD');
  mm._pngPreviewPayload = mm._collectPngPayload();
  const pop = mm._ensurePngPreview();
  pop.hidden = false;
  await mm._renderPngPreview();
  const key1 = mm._pngPreviewCache.key;
  mm._pngPreviewPayload.title = '另一个标题';
  await mm._renderPngPreview();
  expect(mm._pngPreviewCache.key).not.toBe(key1);
  mm._pngTitleOverride = '';
  expect(mm._collectPngPayload().title).toBe('甲方');
  mm._closePngPreview();
  document.body.replaceChildren();
});

test('每次打开预览都重置临时标题', () => {
  const layer = document.createElement('div');
  document.body.appendChild(layer);
  const mm = makeMM();
  mm._el = layer;
  mm._ctrl._renderMindmapPngPreview = jest.fn(async () => 'data:image/png;base64,QUJD');
  mm._pngTitleOverride = '上次的标题';
  mm._openPngPreview();
  expect(mm._pngTitleOverride).toBe('');
  expect(mm._pngPreviewTitle.value).toBe('');
  expect(mm._pngPreviewTitle.placeholder).toContain('甲方');
  expect(mm._pngPreviewHint.hidden).toBe(false);
  expect(mm._pngPreviewHint.textContent).toContain('1 条未展开备注未进图');
  mm._closePngPreview();
  document.body.replaceChildren();
});

test('没有未展开备注时预览不显示提示行', () => {
  const layer = document.createElement('div');
  document.body.appendChild(layer);
  const mm = makeMM();
  mm._el = layer;
  mm._noteCards.clear();
  mm._nodes.forEach((n) => { n.note = ''; });
  mm._ctrl._renderMindmapPngPreview = jest.fn(async () => 'data:image/png;base64,QUJD');
  mm._openPngPreview();
  expect(mm._pngPreviewHint.hidden).toBe(true);
  mm._closePngPreview();
  document.body.replaceChildren();
});

test('标题刷新时保留旧图，新图就绪再替换（不闪空白）', async () => {
  const layer = document.createElement('div');
  document.body.appendChild(layer);
  const mm = makeMM();
  mm._el = layer;
  let resolveRender;
  mm._ctrl._renderMindmapPngPreview = jest.fn(() => new Promise((r) => { resolveRender = r; }));
  mm._pngPreviewPayload = mm._collectPngPayload();
  const pop = mm._ensurePngPreview();
  pop.hidden = false;
  const img = pop.querySelector('.tw-mm-png-preview-img');
  img.setAttribute('src', 'data:image/png;base64,OLD');
  const pending = mm._renderPngPreview();
  expect(img.getAttribute('src')).toBe('data:image/png;base64,OLD');
  expect(img.classList.contains('is-refreshing')).toBe(true);
  resolveRender('data:image/png;base64,NEW');
  await pending;
  expect(img.getAttribute('src')).toBe('data:image/png;base64,NEW');
  expect(img.classList.contains('is-refreshing')).toBe(false);
  mm._closePngPreview();
  document.body.replaceChildren();
});

test('单击 PNG 按钮打开预览，不直接复制', () => {
  const layer = document.createElement('div');
  document.body.appendChild(layer);
  const mm = makeMM();
  mm._openPngPreview = jest.fn();
  mm._exportSelectionPng = jest.fn();
  mm._initToolbar(layer);
  layer.querySelector('button[data-act="png"]').click();
  expect(mm._openPngPreview).toHaveBeenCalledTimes(1);
  expect(mm._exportSelectionPng).not.toHaveBeenCalled();
  document.body.replaceChildren();
});

test('再次单击 PNG 按钮仍保持打开（与搜索键一致），点浮层外才关闭', () => {
  const layer = document.createElement('div');
  document.body.appendChild(layer);
  const mm = makeMM();
  mm._el = layer;
  mm._ctrl._renderMindmapPngPreview = jest.fn(async () => 'data:image/png;base64,QUJD');
  mm._initToolbar(layer);
  const btn = layer.querySelector('button[data-act="png"]');
  btn.click();
  expect(mm._pngPreview.hidden).toBe(false);
  // 真实事件里外部 pointerdown 会先关闭，随后 click 再打开 → 重开；此处直接 click 视为再打开
  btn.click();
  expect(mm._pngPreview.hidden).toBe(false);
  // 点浮层外关闭（document 捕获阶段）
  const outside = document.createElement('div');
  document.body.appendChild(outside);
  outside.dispatchEvent(new window.Event('pointerdown', { bubbles: true, composed: true }));
  expect(mm._pngPreview.hidden).toBe(true);
  mm._closePngPreview();
  document.body.replaceChildren();
});

test('预览浮层只有显式复制按钮，点缩略图不复制', () => {
  const layer = document.createElement('div');
  document.body.appendChild(layer);
  const mm = makeMM();
  mm._el = layer;
  mm._exportSelectionPng = jest.fn();
  const pop = mm._ensurePngPreview();
  expect(pop.querySelector('[data-corner], [data-theme]')).toBeNull();
  const copyBtn = pop.querySelector('button.tw-mm-png-preview-copy');
  expect(copyBtn).not.toBeNull();
  expect(copyBtn.textContent).toBe('复制 PNG 到剪贴板');
  copyBtn.click();
  expect(mm._exportSelectionPng).toHaveBeenCalledTimes(1);
  pop.querySelector('.tw-mm-png-preview-img').click();
  expect(mm._exportSelectionPng).toHaveBeenCalledTimes(1);
  document.body.replaceChildren();
});

test('无选区时回退整图导出（与 Markdown / Mermaid 同口径）', async () => {
  const mm = makeMM();
  mm._selId = null;
  mm._selSet = new Set();
  await mm._exportSelectionPng();
  expect(mm._ctrl._exportMindmapPng).toHaveBeenCalledTimes(1);
  const payload = mm._ctrl._exportMindmapPng.mock.calls[0][0];
  expect(payload.selectedIds).toEqual(['a', 'b']);
  expect(payload.title).toBe('甲方');
  expect(payload.noteTexts.get('a')).toBe('展开的备注');
  expect(payload.collapsedNoteCount).toBe(1);
});

test('整图回退跳过无正文节点；画布上没有可导出子弹时只给可操作提示', async () => {
  const mm = makeMM();
  mm._selId = null;
  mm._selSet = new Set();
  mm._nodes = [
    { id: 'a', text: '甲方' },
    { id: 'blank', text: '   ' },
    { id: 'b', text: '乙方' },
  ];
  mm._noteCards.clear();
  await mm._exportSelectionPng();
  const payload = mm._ctrl._exportMindmapPng.mock.calls[0][0];
  expect(payload.selectedIds).toEqual(['a', 'b']);

  mm._ctrl._exportMindmapPng.mockClear();
  mm._nodes = [{ id: 'blank', text: '   ' }];
  await mm._exportSelectionPng();
  expect(mm._ctrl._exportMindmapPng).not.toHaveBeenCalled();
  expect(mm._msg).toHaveBeenCalledWith('还没有可导出的子弹');
});

test('缩放条 onSharePng 常驻入口：传了才生成，点击切换预览浮层', () => {
  global.CanvasViewport = { scaleOf: () => 1, clamp: (v) => v, getScale: () => 1 };
  const { CanvasZoomUI } = loadModule('services/CanvasZoomUI.js', ['CanvasZoomUI']);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const onSharePng = jest.fn();
  const adapter = {
    getCanvas: () => document.createElement('div'),
    getView: () => ({ x: 0, y: 0, scale: 1 }),
    setView: () => {}, zoomAtCenter: () => {}, reset: () => {}, fit: () => {},
    onSharePng,
  };
  const ui = CanvasZoomUI.mount(host, adapter);
  const btn = ui.el.querySelector('[data-act="share-png"]');
  expect(btn).not.toBeNull();
  btn.click();
  expect(onSharePng).toHaveBeenCalledTimes(1);

  // 未传 onSharePng（便签/写作档）→ 不生成该键
  const host2 = document.createElement('div');
  document.body.appendChild(host2);
  const adapter2 = Object.assign({}, adapter);
  delete adapter2.onSharePng;
  const ui2 = CanvasZoomUI.mount(host2, adapter2);
  expect(ui2.el.querySelector('[data-act="share-png"]')).toBeNull();
  document.body.replaceChildren();
});
