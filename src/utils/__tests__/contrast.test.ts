import { describe, it, expect } from 'vitest';
import {
  relativeLuminance, contrastRatio, ensureContrast, paletteForPaper,
} from '../contrast';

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

  it('竹青在深/浅底上都保留色相（绿通道最强）', () => {
    for (const paper of ['#fafdfb', '#1a2b28', '#006633']) {
      const bamboo = paletteForPaper(paper).bamboo;
      const hex = bamboo.replace('#', '');
      const [r, g] = [0, 2].map((i) => parseInt(hex.slice(i, i + 2), 16));
      expect(g).toBeGreaterThanOrEqual(r); // 绿色分量不低于红，仍是竹青系
      expect(contrastRatio(bamboo, paper)).toBeGreaterThanOrEqual(4.49);
    }
  });

  it('已达标时原色返回', () => {
    expect(ensureContrast('#2b2b28', '#fafdfb', 4.5)).toBe('#2b2b28');
  });
});

describe('paletteForPaper：整套色板', () => {
  it('浅色纸用墨色颗粒，暗色纸用白色颗粒', () => {
    expect(paletteForPaper('#fafdfb').grain).toBe('30');
    expect(paletteForPaper('#1a2b28').grain).toBe('255');
  });

  it('7 种预设淡色纸的正文/出处/页脚全部达标', () => {
    for (const [, paper] of Object.entries(PAPERS).slice(0, 7)) {
      const p = paletteForPaper(paper);
      expect(contrastRatio(p.ink, paper)).toBeGreaterThanOrEqual(6.99);
      expect(contrastRatio(p.bamboo, paper)).toBeGreaterThanOrEqual(4.49);
      expect(contrastRatio(p.inkSoft, paper)).toBeGreaterThanOrEqual(4.49);
    }
  });

  it('暗色纸的全部前景色达标', () => {
    for (const paper of ['#2b2b28', '#1a2b28', '#000000']) {
      const p = paletteForPaper(paper);
      expect(contrastRatio(p.ink, paper)).toBeGreaterThanOrEqual(6.99);
      expect(contrastRatio(p.bamboo, paper)).toBeGreaterThanOrEqual(4.49);
      expect(contrastRatio(p.inkSoft, paper)).toBeGreaterThanOrEqual(4.49);
    }
  });
});
