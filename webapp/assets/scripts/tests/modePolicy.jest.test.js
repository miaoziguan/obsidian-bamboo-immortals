/**
 * @jest-environment jsdom
 */
// P2：三档「差异真源」modePolicy —— 档位语义集中查表，不再散落 if (_mode === 'x')。
// 另实证 applyModeChrome 的抬头 / 元信息 / 机身键语义确实由表驱动。
const { loadModule } = require('./__helpers__/testUtils');

loadModule('handlers/features/twConfig.js', []);   // 副作用：ICON_* / MAX_LEN 等挂 globalThis
const mp = loadModule('handlers/features/modePolicy.js', ['ModePolicy', 'MODE_POLICY', 'META_IDS']);
global.ModePolicy = mp.ModePolicy;
global.MODE_POLICY = mp.MODE_POLICY;
global.META_IDS = mp.META_IDS;
const { ModePolicy, MODE_POLICY, META_IDS } = mp;

const { ModeController } = loadModule('handlers/features/ModeController.js', ['ModeController']);

test('三档齐备：文档种类 / 元信息条 / 机身键语义一档一套，互不重复', () => {
  const metas = [];
  ['notes', 'write', 'mindmap'].forEach((m) => {
    const p = MODE_POLICY[m];
    expect(p && p.id).toBe(m);
    expect(p.docKind).toBe(m);
    expect(META_IDS).toContain(p.meta);
    metas.push(p.meta);
    ['paper', 'font', 'arrange', 'print'].forEach((k) => {
      expect(typeof p.buttons[k].title).toBe('string');
      expect(p.buttons[k].title.length).toBeGreaterThan(0);
    });
  });
  expect(new Set(metas).size).toBe(3);       // 元信息条一档一条
});

test('装饰归属：贴纸只归便签档；写作档输入框用草稿箱上限', () => {
  expect(ModePolicy.ownsStickers('notes')).toBe(true);
  expect(ModePolicy.ownsStickers('write')).toBe(false);
  expect(ModePolicy.ownsStickers('mindmap')).toBe(false);
  expect(MODE_POLICY.write.input.maxLen).toBeGreaterThan(MODE_POLICY.notes.input.maxLen);
});

test('docKind / isMode / next 拨齿与兜底', () => {
  expect(ModePolicy.docKind('write')).toBe('write');
  expect(ModePolicy.docKind('nope')).toBe(null);
  expect(ModePolicy.isMode('notes')).toBe(true);
  expect(ModePolicy.isMode('nope')).toBe(false);
  expect(ModePolicy.next('notes', 1)).toBe('write');
  expect(ModePolicy.next('notes', -1)).toBe('mindmap');
  expect(ModePolicy.next('mindmap', 1)).toBe('notes');
  expect(ModePolicy.of('nope').id).toBe('notes');   // 未知档位回退便签
});

/** 把图标字符串过一遍 DOM 序列化，与 el.innerHTML 的表示对齐 */
function renderIcon(icon) {
  const d = document.createElement('div');
  d.innerHTML = icon;
  return d.innerHTML;
}

function fakeCtrl(mode) {
  const root = document.createElement('div');
  root.innerHTML =
    '<span id="twScreenTitle"></span>' +
    '<span id="twMetaNotes"></span><span id="twMetaWrite"></span><span id="twMetaMindmap"></span>' +
    '<button id="twPaper"></button><button id="twFont"></button><button id="twArrange"></button>' +
    '<button id="twPrint"></button>';
  document.body.appendChild(root);
  const input = document.createElement('input');
  return {
    _el: root, _mode: mode, _input: input, _draft: {}, _docPanel: null,
    _refreshDocBtnLabel: jest.fn().mockResolvedValue(undefined),
    _refreshScreenMeta: jest.fn(),
    _syncDecoLayer: jest.fn(),
    _getDocKind() { return ModePolicy.docKind(this._mode); },
  };
}

test('applyModeChrome：抬头 / 元信息 / 机身键语义由策略表驱动', () => {
  const cases = [
    ['notes', '凝墨成笺', '#twMetaNotes', '切换便签样式'],
    ['write', '列锦成文', '#twMetaWrite', '整篇预览'],
    ['mindmap', '枝连成图', '#twMetaMindmap', '切换子弹样式'],
  ];
  cases.forEach(([mode, title, metaId, paperAria]) => {
    document.body.innerHTML = '';
    const ctrl = fakeCtrl(mode);
    const P = MODE_POLICY[mode];
    ModeController.applyModeChrome({ state: {}, ctrl });

    expect(ctrl._el.querySelector('#twScreenTitle').textContent).toBe(title);
    // 元信息：当前档位那条可见，其余隐藏
    META_IDS.forEach((id) => {
      expect(ctrl._el.querySelector(id).hidden).toBe(id !== metaId);
    });
    // 机身键：纸样键的语义随档位变（aria 取自策略表）
    expect(ctrl._el.querySelector('#twPaper').getAttribute('aria-label')).toBe(paperAria);
    expect(P.buttons.paper.aria).toBe(paperAria);
    // 图标比对走同一套序列化（innerHTML 会把自闭合 <path/> 展开成 <path></path>）
    expect(ctrl._el.querySelector('#twPaper').innerHTML).toBe(renderIcon(P.buttons.paper.icon));
    expect(ctrl._el.querySelector('#twFont').innerHTML).toBe(renderIcon(P.buttons.font.icon));
    expect(ctrl._el.querySelector('#twArrange').innerHTML).toBe(renderIcon(P.buttons.arrange.icon));
    // 输入框随档位切换上限与 placeholder
    expect(ctrl._input.maxLength).toBe(P.input.maxLen);
    expect(ctrl._input.placeholder).toBe(P.screen.ph);
    expect(ctrl._syncDecoLayer).toHaveBeenCalled();   // 装饰层随档位同步（P1 接线仍在）
  });
});

test('导图档输入框上限足够装下中等规模 Mermaid（不会被 maxlength 静默截断连线）', () => {
  const mmCap = MODE_POLICY.mindmap.input.maxLen;
  // 用户实测样本：13 节点 / 12 连线的贴图共 583 字符，旧上限 500 会被截断
  const sample = `flowchart LR
  n0["竹林人皇幡模块设计思路"]
  style n0 fill:#b58cff
  n1["核心设计资产"]
  n2["幡首：兽含太极"]
  n3["幡体：列表本身"]
  n4["三段式流转"]
  n5["让每篇资料知道自己走到哪一步。"]
  n6["待炼化"]
  style n6 fill:#5ec8a0
  n7["炼化中"]
  style n7 fill:#5ec8a0
  n8["已炼化"]
  style n8 fill:#5ec8a0
  n9["特色"]
  style n9 fill:#5b9bff
  n10["伴生笔记导入画中卷MD可视化写作模式"]
  style n10 fill:#ef8a9c
  n11["炼化完成的笔记毕业成普通笔记，原文进回收站。"]
  style n11 fill:#ef8a9c
  n12["用户自主决定"]
  style n12 fill:#e6b450
  n0 --- n1
  n1 --- n2
  n1 --- n3
  n0 --- n4
  n4 --- n5
  n5 --- n6
  n5 --- n7
  n5 --- n8
  n0 --- n9
  n9 --- n10
  n9 --- n11
  n11 --- n12`;
  expect(sample.length).toBeGreaterThan(500);
  expect(mmCap).toBeGreaterThanOrEqual(sample.length);
  expect(MODE_POLICY.notes.input.maxLen).toBe(500);   // 便签档单卡上限不变
});

test('applyModeChrome：整组按钮全 hidden 时同步隐藏整组（替代 :has，连带分隔线不残留）', () => {
  const root = document.createElement('div');
  root.innerHTML =
    '<div class="tw-zoom-bar">' +
      '<div class="tw-zoom-group tw-zoom-group--tools"><button class="tw-zoom-goalplan"></button><button class="tw-zoom-tint"></button></div>' +
      '<div class="tw-zoom-group tw-zoom-group--zoom"><button class="tw-zoom-val"></button><button class="tw-zoom-btn"></button></div>' +
    '</div>';
  document.body.appendChild(root);
  try {
    // write 档：goalplan 隐藏、tint 可见 → tools 组保持显示
    const ctrl = Object.assign(fakeCtrl('write'), { _el: root });
    ModeController.applyModeChrome({ state: {}, ctrl });
    const groups = root.querySelectorAll('.tw-zoom-group');
    expect(root.querySelector('.tw-zoom-goalplan').hidden).toBe(true);
    expect(root.querySelector('.tw-zoom-tint').hidden).toBe(false);
    expect(groups[0].hidden).toBe(false);
    expect(groups[1].hidden).toBe(false);

    // mindmap 档：goalplan 与 tint 都隐藏 → tools 组两枚按钮全隐藏 → 整组 hidden
    const ctrl2 = Object.assign(fakeCtrl('mindmap'), { _el: root });
    ModeController.applyModeChrome({ state: {}, ctrl: ctrl2 });
    expect(root.querySelector('.tw-zoom-goalplan').hidden).toBe(true);
    expect(root.querySelector('.tw-zoom-tint').hidden).toBe(true);
    expect(groups[0].hidden).toBe(true);
    // zoom 组按钮永不按档位隐藏 → 连续切档后仍可见
    expect(groups[1].hidden).toBe(false);
  } finally { root.remove(); }
});
