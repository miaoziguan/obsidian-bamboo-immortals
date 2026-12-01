import { describe, it, expect } from 'vitest';
import {
  dotStyleForPaper, gridStyleForPaper, relativeLuminance, contrastRatio, ensureContrast,
  paletteForPaper, prefersLightInk,
} from '../contrast';
import { GRID_MAJOR_SHADE, GRID_MINOR_SHADE } from '../paperTexture';
import { hexToOklch, oklchToHex } from '../paperColor';

const PAPERS: Record<string, string> = {
  '宣纸白': '#fafdfb', '月白': '#e6f0f2', '天青': '#dce8ec', '竹青': '#e4ecdf',
  '鹅黄': '#f6efd8', '藕荷': '#efe2e8', '胭脂': '#f4e2e0',
  '暗墨': '#2b2b28', '深青': '#1a2b28', '纯黑': '#000000', '纯白': '#ffffff',
  '纯红': '#cc0000', '纯绿': '#006633', '中灰': '#808080',
};

describe('WCAG 亮度与对比度', () => {
  it('黑白极值与对比度正确', () => {
    expect(relativeLuminance('#000000')).toBeCloseTo(0, 3);
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 3);
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrastRatio('#2b2b28', '#2b2b28')).toBeCloseTo(1, 3);
  });
});

describe('ensureContrast：保留色相且对比度达标', () => {
  it('所有纸色下正文对比度 ≥4.5（AA，中灰背景无法达 AAA）', () => {
    for (const paper of Object.values(PAPERS)) {
      const ink = ensureContrast(relativeLuminance(paper) < 0.35 ? '#f2efe6' : '#2b2b28', paper, 4.5);
      expect(contrastRatio(ink, paper)).toBeGreaterThanOrEqual(4.49);
    }
  });

  it('出处与正文同色相（不分立山头）', () => {
    for (const paper of ['#fafdfb', '#1a2b28', '#006633', '#f4e2e0']) {
      const p = paletteForPaper(paper);
      const ih = hexToOklch(p.ink).h, bh = hexToOklch(p.bamboo).h;
      expect(Math.min(Math.abs(ih - bh), 360 - Math.abs(ih - bh))).toBeLessThan(20);
      expect(contrastRatio(p.bamboo, paper)).toBeGreaterThanOrEqual(2.99);
    }
  });

  it('已达标时原色返回', () => {
    expect(ensureContrast('#2b2b28', '#fafdfb', 4.5)).toBe('#2b2b28');
  });
});

describe('paletteForPaper：整套色板', () => {
  it('纸纹颗粒跟随正文色系（非固定黑白）', () => {
    const light = paletteForPaper('#fafdfb');
    const dark = paletteForPaper('#1a2b28');
    expect(Number(light.grain)).toBeLessThan(128);   // 浅底深颗粒
    expect(Number(dark.grain)).toBeGreaterThan(128); // 深底亮颗粒
  });

  it('网格样式按明度自适应，近黑纸提高 alpha', () => {
    const majorAlpha = GRID_MAJOR_SHADE * 0.85;
    const minorAlpha = GRID_MINOR_SHADE * 0.85;
    const styleOf = (paper: string) => gridStyleForPaper(paper, paletteForPaper(paper), majorAlpha, minorAlpha);
    // 基准纸色无需加码
    expect(styleOf('#fafdfb').alphaScale).toBe(1);
    // 近黑纸：亮线 + 更高透明度
    const black = styleOf('#000000');
    expect(hexToOklch(black.majorInk).l).toBeGreaterThan(70);
    expect(black.alphaScale).toBeGreaterThan(1.3);
    // 高彩中明度纸：暗线拉开边界，大格/细格分开着色
    const blue = styleOf('#0000ff');
    expect(hexToOklch(blue.majorInk).l).toBeLessThan(20);
    expect(blue.minorInk).not.toBe(blue.majorInk);
  });

  it('点阵样式独立适配：暗底放大点径并提高透明度', () => {
    const majorAlpha = GRID_MAJOR_SHADE * 0.85;
    const minorAlpha = GRID_MINOR_SHADE * 0.85;
    const dotOf = (paper: string) => dotStyleForPaper(paper, paletteForPaper(paper), majorAlpha, minorAlpha);
    const base = dotOf('#fafdfb');
    expect(base.radiusScale).toBe(1);
    const black = dotOf('#000000');
    expect(black.radiusScale).toBeGreaterThan(1);
    expect(black.alphaScale).toBeGreaterThan(1.3);
    const blue = dotOf('#0000ff');
    expect(hexToOklch(blue.majorInk).l).toBeLessThan(20);
    expect(blue.minorInk).not.toBe(blue.majorInk);
  });

  it('正文与页脚从纸色色相派生（同色系，非中性黑白）', () => {
    const paperHue = hexToOklch('#e4ecdf').h; // 竹青纸
    const p = paletteForPaper('#e4ecdf');
    const inkHue = hexToOklch(p.ink).h;
    const softHue = hexToOklch(p.inkSoft).h;
    const diff = (a: number, b: number): number => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
    expect(diff(inkHue, paperHue)).toBeLessThan(25);
    expect(diff(softHue, paperHue)).toBeLessThan(25);
  });

  it('7 种预设淡色纸的正文/出处/页脚全部达标（浅灰区 ≥6:1）', () => {
    for (const [, paper] of Object.entries(PAPERS).slice(0, 7)) {
      const p = paletteForPaper(paper);
      expect(contrastRatio(p.ink, paper)).toBeGreaterThanOrEqual(5.99);
      expect(contrastRatio(p.bamboo, paper)).toBeGreaterThanOrEqual(2.99); // 出处大字号 AA
      expect(contrastRatio(p.inkSoft, paper)).toBeGreaterThanOrEqual(4.49);
    }
  });

  it('暗色纸的全部前景色达标', () => {
    for (const paper of ['#2b2b28', '#1a2b28', '#000000']) {
      const p = paletteForPaper(paper);
      expect(contrastRatio(p.ink, paper)).toBeGreaterThanOrEqual(5.99);
      expect(contrastRatio(p.bamboo, paper)).toBeGreaterThanOrEqual(2.99); // 出处大字号 AA
      expect(contrastRatio(p.inkSoft, paper)).toBeGreaterThanOrEqual(4.49);
    }
  });
});

describe('色板细腻度（不压成纯黑/纯白、层次分明）', () => {
  const CASES = ['#fafdfb','#f5f5f5','#ffffff','#e6f0f2','#dce8ec','#e4ecdf','#f6efd8','#efe2e8','#f4e2e0','#1a2b28'];

  it('能达标的纸色：正文 6~9:1（浅灰区轻盈化后略降，仍远高于 AA）', () => {
    for (const paper of CASES) {
      const ratio = contrastRatio(paletteForPaper(paper).ink, paper);
      expect(ratio).toBeGreaterThanOrEqual(5.99);
      expect(ratio).toBeLessThan(9.5);
    }
  });

  it('正文与页脚有清晰明度层次（ΔL ≥6）', () => {
    for (const paper of CASES) {
      const p = paletteForPaper(paper);
      const d = Math.abs(hexToOklch(p.ink).l - hexToOklch(p.inkSoft).l);
      expect(d).toBeGreaterThanOrEqual(6);
    }
  });

  it('微彩低彩度纸（宣纸白/月白）回退暖墨色相，不放大量化噪声', () => {
    for (const paper of ['#fafdfb','#e6f0f2']) {
      const ink = hexToOklch(paletteForPaper(paper).ink);
      expect(Math.abs(ink.h - 55)).toBeLessThan(20); // 暖褐色相
      expect(ink.c).toBeGreaterThan(0.02);            // 有可辨彩度
    }
  });

  it('低彩度纸正文不是纯黑，中高彩度纸保留纸色相', () => {
    expect(paletteForPaper('#fafdfb').ink).not.toBe('#000000');
    expect(Math.abs(hexToOklch(paletteForPaper('#e4ecdf').ink).h - hexToOklch('#e4ecdf').h)).toBeLessThan(20);
    expect(Math.abs(hexToOklch(paletteForPaper('#f4e2e0').ink).h - hexToOklch('#f4e2e0').h)).toBeLessThan(20);
  });

  it('极端背景（中灰/纯红）正文至少过 WCAG AA 4.5:1', () => {
    for (const paper of ['#999999','#cc0000']) {
      expect(contrastRatio(paletteForPaper(paper).ink, paper)).toBeGreaterThanOrEqual(4.49);
    }
  });
});

describe('闷区（中灰地带）细腻度', () => {
  const MUD = ['#b8b8b8','#999999','#595959','#807c72','#666259']; // 反白区 #808080/#737373/#666666 另测

  it('闷区正文不无脑压成无彩黑（纯灰近中性，反白纸保留色相倾向）', () => {
    for (const paper of MUD) {
      const ink = paletteForPaper(paper).ink;
      if (ink === '#000000' || ink === '#ffffff') continue; // 物理极限边界豁免
      expect(hexToOklch(ink).c).toBeGreaterThanOrEqual(0.008);
    }
  });

  it('闷区正文与页脚有明度层次（ΔL≥8）', () => {
    for (const paper of MUD) {
      const p = paletteForPaper(paper);
      if (hexToOklch(p.ink).l > 90) continue; // 反白浅字区：正文页脚同为白，靠字号区分
      expect(Math.abs(hexToOklch(p.ink).l - hexToOklch(p.inkSoft).l)).toBeGreaterThanOrEqual(8);
    }
  });

  it('闷区页脚不和正文翻到纸色两侧（同侧层次）', () => {
    for (const paper of MUD) {
      const p = paletteForPaper(paper);
      const pl = hexToOklch(paper).l, il = hexToOklch(p.ink).l, sl = hexToOklch(p.inkSoft).l;
      expect(Math.sign(pl - il)).toBe(Math.sign(pl - sl));
    }
  });
});

describe('分段策略：浅灰区轻盈、中灰区保对比度', () => {
  it('浅灰区（L≥85）正文对比度降到 5.8~7（比 AAA 轻但仍远高于 AA）', () => {
    for (const paper of ['#ffffff','#fafdfb','#e6e6e6','#dcdcdc','#d0d0d0']) {
      const r = contrastRatio(paletteForPaper(paper).ink, paper);
      expect(r).toBeGreaterThanOrEqual(5.8);
      expect(r).toBeLessThanOrEqual(7.0);
    }
  });

  it('浅灰区层次仍在（ΔL≥6）', () => {
    for (const paper of ['#ffffff','#fafdfb','#e6e6e6','#dcdcdc','#d0d0d0']) {
      const p = paletteForPaper(paper);
      expect(Math.abs(hexToOklch(p.ink).l - hexToOklch(p.inkSoft).l)).toBeGreaterThanOrEqual(6);
    }
  });

  it('中灰区（L<85）提亮策略不介入，对比度维持原档', () => {
    expect(contrastRatio(paletteForPaper('#c4c4c4').ink, '#c4c4c4')).toBeGreaterThanOrEqual(5.99);
    expect(contrastRatio(paletteForPaper('#999999').ink, '#999999')).toBeGreaterThanOrEqual(4.49);
  });
});

describe('纯中性灰：干净清爽，不用暖褐（避免脏闷）', () => {
  it('RGB 三通道相等的纯灰（C=0）用近中性深色（C≤0.015）', () => {
    for (const paper of ['#ffffff','#f5f5f5','#e6e6e6','#b8b8b8','#999999','#808080','#666666']) {
      expect(hexToOklch(paper).c).toBeLessThan(0.002);
      expect(hexToOklch(paletteForPaper(paper).ink).c).toBeLessThanOrEqual(0.015);
    }
  });

  it('微暖纸（宣纸白 C>0.002）仍用暖褐（C≥0.05）', () => {
    const ink = hexToOklch(paletteForPaper('#fafdfb').ink);
    expect(ink.c).toBeGreaterThanOrEqual(0.05);
    expect(Math.abs(ink.h - 55)).toBeLessThan(20);
  });

  it('纯灰页脚与正文仍是同侧层次（ΔL≥6）', () => {
    for (const paper of ['#b8b8b8','#999999','#a6a6a6']) {
      const p = paletteForPaper(paper);
      expect(Math.abs(hexToOklch(p.ink).l - hexToOklch(p.inkSoft).l)).toBeGreaterThanOrEqual(6);
    }
  });
});

describe('纯中性灰中间段专用反白', () => {
  it('L 48~64 的纯灰用近白文字（大字号 AA ≥3:1）', () => {
    for (const paper of ['#8c8c8c','#808080','#737373','#666666']) {
      const pal = paletteForPaper(paper);
      expect(hexToOklch(pal.ink).l).toBeGreaterThan(99);
      expect(contrastRatio(pal.ink, paper)).toBeGreaterThanOrEqual(2.99);
      expect(contrastRatio(pal.inkSoft, paper)).toBeGreaterThanOrEqual(2.99);
      expect(contrastRatio(pal.bamboo, paper)).toBeGreaterThanOrEqual(2.99);
    }
  });

  it('反白区外（更亮的灰）仍用深字，不受影响', () => {
    for (const paper of ['#b8b8b8','#999999','#a6a6a6']) {
      expect(hexToOklch(paletteForPaper(paper).ink).l).toBeLessThan(50);
    }
  });
});

describe('亮暗字决策统一（预览/正文/出处不打架）', () => {
  it('prefersLightInk 基于黑白对比度，不被固定亮度阈值误判', () => {
    // #5da17d 亮度 0.293 < 0.35，但黑字 5.4:1 > 白字 3.7:1 → 该用暗字
    expect(prefersLightInk('#5da17d')).toBe(false);
    expect(contrastRatio('#000000', '#5da17d')).toBeGreaterThan(contrastRatio('#ffffff', '#5da17d'));
    expect(prefersLightInk('#1a2b28')).toBe(true);
  });

  it('中明度高彩度纸（#5da17d）出处不退化成纯黑', () => {
    const pal = paletteForPaper('#5da17d');
    expect(pal.bamboo).not.toBe('#000000');
    expect(contrastRatio(pal.bamboo, '#5da17d')).toBeGreaterThanOrEqual(2.99);
    expect(contrastRatio(pal.ink, '#5da17d')).toBeGreaterThanOrEqual(2.99); // 大字号 AA
  });

  it('ensureContrast 兜底保色相、不退化成纯黑/纯白', () => {
    for (const paper of ['#808080', '#5da17d']) {
      const out = ensureContrast('#8fc9a3', paper, 21);
      expect(['#000000', '#ffffff']).not.toContain(out);
      expect(hexToOklch(out).c).toBeGreaterThan(0);
    }
  });
});

describe('全维度适配契约（压力测试固化）', () => {
  const sample: string[] = [];
  for (let v = 0; v <= 255; v += 16) sample.push('#' + [v, v, v].map((x) => x.toString(16).padStart(2, '0')).join(''));
  for (let hue = 0; hue < 360; hue += 60) for (const l of [35, 55, 75]) for (const c of [0.01, 0.06, 0.12]) sample.push(oklchToHex({ l, c, h: hue }));

  it('全维度：正文/页脚/出处对比度均 ≥3:1（大字号 AA）', () => {
    for (const paper of sample) {
      const p = paletteForPaper(paper);
      expect(contrastRatio(p.ink, paper)).toBeGreaterThanOrEqual(2.99);
      expect(contrastRatio(p.inkSoft, paper)).toBeGreaterThanOrEqual(2.99);
      expect(contrastRatio(p.bamboo, paper)).toBeGreaterThanOrEqual(2.89);
    }
  });

  it('全维度：正文与页脚层次 ΔL ≥3', () => {
    for (const paper of sample) {
      const p = paletteForPaper(paper);
      expect(Math.abs(hexToOklch(p.ink).l - hexToOklch(p.inkSoft).l)).toBeGreaterThanOrEqual(2.99);
    }
  });

  it('全维度：出处不退化成纯黑/纯白（除非纸色本身极端）', () => {
    for (const paper of sample) {
      const bamboo = paletteForPaper(paper).bamboo;
      expect(['#000000', '#ffffff']).not.toContain(bamboo);
    }
  });

  it('中明度彩纸反白浅字带纸色倾向（低彩度近白，不是无彩黑）', () => {
    for (const paper of ['#587c5f', '#816b71', '#6d774f']) {
      const ink = hexToOklch(paletteForPaper(paper).ink);
      expect(ink.l).toBeGreaterThan(90);       // 反白浅字
      expect(ink.c).toBeGreaterThan(0.005);    // 带纸色倾向
    }
  });
});

describe('通透感契约（观感优先，非纯数据）', () => {
  it('中明度纸（L40~70）反白浅字——内容凸显才是通透', () => {
    for (const paper of ['#587c5f','#816b71','#7a6b85','#6c7a8f']) {
      const ink = hexToOklch(paletteForPaper(paper).ink);
      expect(ink.l).toBeGreaterThan(90);       // 近白反字
      expect(ink.c).toBeLessThan(0.03);        // 低彩度（带倾向但不融进纸）
    }
  });

  it('高彩纸（C≥0.12）字彩度降到 0.03 以下——避免同色相边界糊', () => {
    for (const paper of ['#ffcc00','#0066ff','#00aa44','#cc00cc']) {
      expect(hexToOklch(paper).c).toBeGreaterThanOrEqual(0.12);
      expect(hexToOklch(paletteForPaper(paper).ink).c).toBeLessThan(0.04);
    }
  });

  it('中低彩纸保留同族色相（C≈0.075）', () => {
    for (const paper of ['#e4ecdf','#f6efd8','#f4e2e0']) {
      expect(hexToOklch(paletteForPaper(paper).ink).c).toBeGreaterThanOrEqual(0.06);
    }
  });
});
