/**
 * @jest-environment jsdom
 *
 * 「竹林修仙凭据」专属小票卡：结构化数据渲染、标记编解码、编辑回读保护、换肤降级。
 */
const { loadModule } = require('./__helpers__/testUtils');

loadModule('handlers/features/twConfig.js', []);
global.MindmapFeature = { isActive: () => false };
global.getStyleMount = () => document.head;

const { renderCardText, serializeRichText } = loadModule(
  'services/ViewportCuller.js',
  ['renderCardText', 'serializeRichText'],
);
const RECEIPT_MARK = '⟦BAMBOO_RECEIPT⟧';

const SAMPLE = {
  date: '2026-12-17',
  dateLabel: '12月17日',
  serial: 'NO.20261217-01',
  time: '21:06',
  count: 2,
  ean: '2026121700016',
  rows: [
    { taskText: '素材网上涨 - 绘制设计', time: '14:20', value: '8/10', percent: 80, hasTarget: true, progress: '8/10 · 80%' },
    { taskText: '学炒饭 - 理解牛排', time: '21:06', value: '已完成', percent: 0, hasTarget: false, progress: '已完成' },
  ],
};
const encoded = () => RECEIPT_MARK + JSON.stringify(SAMPLE);

function mkText() {
  const card = document.createElement('div');
  card.className = 'tw-card';
  const text = document.createElement('div');
  text.className = 'tw-card-text';
  card.appendChild(text);
  document.body.appendChild(card);
  return { card, text };
}

afterEach(() => { document.body.innerHTML = ''; });

describe('标记解析（经渲染间接验证）', () => {
  test('合法标记渲染成小票', () => {
    const { card } = mkText();
    renderCardText(card.querySelector('.tw-card-text'), { text: encoded(), level: 'p' });
    expect(card.getAttribute('data-tw-receipt')).toBe('1');
  });
  test('普通文本 / 坏 JSON 不当小票渲染', () => {
    for (const bad of ['今日完成', RECEIPT_MARK + '{bad']) {
      const { card } = mkText();
      renderCardText(card.querySelector('.tw-card-text'), { text: bad, level: 'p' });
      expect(card.getAttribute('data-tw-receipt')).toBeNull();
    }
  });
});

describe('小票 DOM 渲染', () => {
  test('渲染抬头/清单/点线/数值/合计/条码/落款', () => {
    const { card, text } = mkText();
    renderCardText(text, { text: encoded(), level: 'p' });
    expect(card.getAttribute('data-tw-receipt')).toBe('1');
    expect(text.querySelector('.rcpt-brand').textContent).toBe('竹林修仙凭据');
    expect(text.querySelector('.rcpt-title').textContent).toContain('共 2 项');
    const rows = text.querySelectorAll('.rcpt-row');
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector('.k').textContent).toContain('素材网上涨');
    expect(rows[0].querySelector('.dots')).not.toBeNull();
    expect(rows[0].querySelector('.v').textContent).toBe('8/10');
    expect(rows[1].classList.contains('no-v')).toBe(true);   // 无目标值不画点线
    expect(rows[1].querySelector('.dots')).toBeNull();
    expect(text.querySelector('.rcpt-total').textContent).toContain('2 项');
    expect(text.querySelector('.rcpt-barcode svg')).not.toBeNull();
    expect(text.querySelector('.rcpt-code').textContent).toBe('2 026121 700016');
    expect(text.querySelector('.rcpt-thanks').textContent).toContain('凭');
    expect(text.dataset.twReceipt).toBe('1');
  });

  test('条码 EAN-13 结构：起止护线居中、条数规律、数字与 data 同源', () => {
    const { text } = mkText();
    renderCardText(text, { text: encoded(), level: 'p' });
    const rects = text.querySelectorAll('.rcpt-barcode rect');
    expect(rects.length).toBeGreaterThan(20);
    expect([...rects].every((r) => r.getAttribute('y') === '0')).toBe(true);
    expect(text.querySelector('.rcpt-code').textContent).toBe(
      SAMPLE.ean.charAt(0) + ' ' + SAMPLE.ean.slice(1, 7) + ' ' + SAMPLE.ean.slice(7, 13),
    );
  });
});

describe('编辑回读保护', () => {
  test('小票卡编辑退出：原样回写标记串，不被 DOM 文本覆盖', () => {
    const { text } = mkText();
    const note = { text: encoded(), level: 'p' };
    renderCardText(text, note);
    text.textContent = '用户乱改的文本';
    expect(serializeRichText(text, note)).toBe(note.text);
  });
});

describe('凭据卡继承便签基础能力', () => {
  const fs = require('fs');
  const path = require('path');
  const vc = fs.readFileSync(path.join(__dirname, '../../styles/cardStructured.css'), 'utf8');

  test('字号/缩放/换纸样/吸管都保留；仅隐藏层级/排序/拆分等冲突按钮', () => {
    // tools 整块不再 display:none
    // 只拦「整块 tools 隐藏」；规划卡隐藏部分按钮的 .tw-card-tools button:not(...) 不算
    expect(vc).not.toMatch(/\.tw-card-tools\s*[,{][\s\S]{0,80}display\s*:\s*none/);
    // 凭据卡可主动换纸样、用吸管（吸到普通纸样即降级）
    expect(vc).not.toMatch(/\.tw-card-paper[\s\S]{0,200}display:none/);
    expect(vc).not.toMatch(/\.tw-card-eyedropper[\s\S]{0,200}display:none/);
    expect(vc).not.toMatch(/\.tw-card-font-up[^\n]*display:none/);
    expect(vc).not.toMatch(/\.tw-card-resize[^\n]*display:none/);
    // 冲突按钮仍隐藏
    expect(vc).toContain('.tw-card-level,');
    expect(vc).toContain('.tw-card-move,');
    expect(vc).toContain('.tw-card-split,');
  });

  test('字号与内部尺寸跟随卡片缩放（--rz = card-zoom × text-zoom），外框 width 仍留 calc', () => {
    // 回归锁（2026-12-18）：凭据卡内部原写死 px，缩放手柄拖大时外框变大、内容不变 →
    // 看起来「无法等比缩放」。修复：所有内部尺寸乘 --rz；外框 width calc 保留（offsetWidth 依赖）。
    expect(vc).toContain('--rz: calc(var(--tw-card-zoom, 1) * var(--tw-text-zoom, 1))');
    expect(vc).toContain('font-size:calc(12px * var(--rz))');
    expect(vc).toContain('height:calc(42px * var(--rz))');       // 条码跟随缩放
    expect(vc).toContain('padding:calc(26px * var(--rz))');       // padding 跟随缩放
    // 外框宽度 = 基数 × 等比缩放 × 独立宽度倍率（拖右边缘改宽度的能力保留，offsetWidth 依赖不破）
    expect(vc).toContain('width:calc(300px * var(--tw-card-zoom, 1) * var(--tw-paper-w, 1))');
    // 独立宽度倍率只走外框，绝不进 --rz（否则字号跟着变，违背「只改宽度」）
    const rzLine = (vc.match(/--rz:[^;]+;/) || [''])[0];
    expect(rzLine).not.toContain('paper-w');
    // 内部不应再有写死的裸 px 字号（除 letter-spacing/border 的细小项）
    expect(vc).not.toMatch(/\.rcpt-brand\{font-size:15px/);
  });
});

describe('换皮肤：凭据降级为普通文本', () => {
  test('非 receipt 纸样时渲染成可读纯文本，不再是小票结构', () => {
    const { card, text } = mkText();
    // 模拟用户拖皮肤后：note.paper 与 card.dataset.paper 都变成普通纸样
    card.dataset.paper = 'plain';
    const note = { text: encoded(), level: 'p', paper: 'plain' };
    renderCardText(text, note);
    expect(card.getAttribute('data-tw-receipt')).toBeNull();
    expect(text.dataset.twReceipt).toBeUndefined();
    expect(text.querySelector('.rcpt-row')).toBeNull();
    expect(text.querySelector('.rcpt-barcode')).toBeNull();
    expect(text.textContent).toContain('素材网上涨');      // 降级后是纯文本清单
    expect(text.textContent).toContain('进度 8/10 · 80%');
    expect(text.textContent).not.toContain('BAMBOO_RECEIPT');  // 标记串不外露
  });

  test('receipt 纸样仍是小票结构', () => {
    const { card, text } = mkText();
    card.dataset.paper = 'receipt';
    renderCardText(text, { text: encoded(), level: 'p', paper: 'receipt' });
    expect(card.getAttribute('data-tw-receipt')).toBe('1');
    expect(text.querySelectorAll('.rcpt-row').length).toBe(2);
  });
});

