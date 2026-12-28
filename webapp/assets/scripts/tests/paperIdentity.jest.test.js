/**
 * 纸样身份契约 —— 防「id 与中文名认反」与「内置回潮」的回归锁。
 *
 * 历史事故：曾把 plain 与 shuyan 认反（误以为 素笺=shuyan），把「素笺定宽不定高」
 * 改到了 shuyan（书燕）身上，摘掉了画里包住正文的矩形框、改了装饰画绘制方式。
 *
 * 2026-12 拆分：原内置的六款装饰纸样已上架素材市场（书燕/红绸/若水/腾云/举火/映月），
 * 插件端只保留流式两类 plain/night；LEGACY_PAPER_ALIAS 仅作旧 id → 市场中文名的读档迁移，
 * 不得重新把它们的 CSS 内置回 notes.css。
 */
const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils');

const NOTES_CSS = fs.readFileSync(path.join(__dirname, '../../styles/notes.css'), 'utf8');
const { PAPERS, PAPER_LABELS, LEGACY_PAPER_ALIAS } = loadModule('handlers/features/twConfig.js', ['PAPERS', 'PAPER_LABELS', 'LEGACY_PAPER_ALIAS']);

function parseRules(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean))) out.push({ sel: m[1].replace(/\s+/g, ' ').trim(), body: m[2] });
  return out;
}
const RULES = parseRules(NOTES_CSS);
function rulesMatching(selector) {
  return RULES.filter((r) => r.sel.split(',').some((s) => s.trim() === selector));
}
function decl(body, prop) {
  const m = body.match(new RegExp('(?:^|;|\\n)\\s*' + prop + '\\s*:\\s*([^;]+)'));
  return m ? m[1].trim() : null;
}
const valsOf = (selector, prop) => rulesMatching(selector).map((r) => decl(r.body, prop)).filter(Boolean);

describe('内置纸样收敛为流式两类', () => {
  test('PAPERS = plain / night，中文名映射准确', () => {
    expect(PAPERS).toEqual(['plain', 'night']);
    expect(PAPER_LABELS.plain).toBe('素笺');
    expect(PAPER_LABELS.night).toBe('夜光');
  });

  test('原内置六款不再有 notes.css 规则，也不在 PAPERS / PAPER_LABELS 中', () => {
    for (const key of Object.keys(LEGACY_PAPER_ALIAS)) {
      expect(PAPERS).not.toContain(key);
      expect(PAPER_LABELS[key]).toBeUndefined();
      expect(NOTES_CSS).not.toContain(`[data-paper="${key}"]`);
    }
  });
});

describe('旧内置 id → 素材市场中文名迁移映射', () => {
  test('六个旧 id 精确映射到上架的中文素材名', () => {
    expect(LEGACY_PAPER_ALIAS).toEqual({
      shuyan: '书燕', redsilk: '红绸', ruoshui: '若水',
      tengyun: '腾云', juhuo: '举火', yingyue: '映月',
    });
  });
});

describe('素笺 / 夜光：定宽不定高（不得加定高或把正文钉进框里）', () => {
  ['plain', 'night'].forEach((p) => {
    test(`${p} 的卡片无 height / aspect-ratio 约束`, () => {
      expect(valsOf(`.tw-card[data-paper="${p}"]`, 'aspect-ratio')).toEqual([]);
      expect(valsOf(`.tw-card[data-paper="${p}"]`, 'height')).toEqual([]);
    });

    test(`${p} 的正文在常规流（不绝对定位、不滚动）`, () => {
      expect(valsOf(`.tw-card[data-paper="${p}"] .tw-card-text`, 'position')).not.toContain('absolute');
      expect(valsOf(`.tw-card[data-paper="${p}"] .tw-card-text`, 'overflow')).toEqual([]);
    });
  });
});
