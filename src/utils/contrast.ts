/**
 * 分享卡前景色自适应（OKLCH 同色系派生 + WCAG 对比度闸门）。
 *
 * 纸色由用户任意指定（#RRGGBB），整套前景色从纸色的色相派生：
 *  - 正文/页脚：同色相、彩度略提、明度按对比度目标反解 —— 墨绿纸得深墨绿字，
 *    胭脂纸得深赭红字，不再是中性黑白配彩色纸；
 *  - 出处：竹青色相，按纸色明暗调明度，对比度达标；
 *  - 横线/纸纹：从正文同色派生。
 *
 * 任何派生色都必须过 WCAG AA（≥4.5:1）；同色相不达标时逐步降彩度趋近中性，
 *  直到达标。依据：WCAG 2.1 相对亮度与对比度定义。
 */

import { hexToOklch, oklchToHex } from './paperColor';

/** 十六进制 → RGB（0~255） */
export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number): string => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** WCAG 2.1 相对亮度（0=黑, 1=白） */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  const lin = (v: number): number => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 对比度（1~21） */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a), lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** RGB → HSL（h:0~360, s/l:0~100） */
function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l * 100];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d) % 6;
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [(h * 60 + 360) % 360, s * 100, l * 100];
}

function hue2rgb(p: number, q: number, t: number): number {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

/** HSL → RGB */
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 360) + 360) % 360 / 360;
  const sn = s / 100, ln = l / 100;
  if (sn === 0) return [ln * 255, ln * 255, ln * 255];
  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  return [hue2rgb(p, q, hn + 1 / 3) * 255, hue2rgb(p, q, hn) * 255, hue2rgb(p, q, hn - 1 / 3) * 255];
}

/**
 * 保留色相，调整明度直到与 bg 的对比度 ≥ minRatio。
 * 向「远离纸色亮度」的方向调整：浅底往暗调，深底往亮调。
 * 最多迭代 40 步（明度步进 2.5%），极端情况兜底为纯黑/纯白。
 */
export function ensureContrast(color: string, bg: string, minRatio = 4.5): string {
  if (contrastRatio(color, bg) >= minRatio) return color;
  const [r, g, b] = hexToRgb(color);
  const [h, s, l] = rgbToHsl(r, g, b);
  const bgLum = relativeLuminance(bg);
  const dir = bgLum > 0.35 ? -1 : 1; // 浅底调暗，深底调亮
  for (let i = 1; i <= 40; i++) {
    const l2 = Math.max(0, Math.min(100, l + dir * i * 2.5));
    const [rr, gg, bb] = hslToRgb(h, s, l2);
    const candidate = rgbToHex(rr, gg, bb);
    if (contrastRatio(candidate, bg) >= minRatio) return candidate;
  }
  // 兜底：极端色相下仍不达标，用纯黑/纯白保证对比度
  return contrastRatio('#000000', bg) >= minRatio ? '#000000' : '#ffffff';
}

/** 纸色亮度阈值：低于此值视为暗色纸，切亮色系前景 */
export const DARK_PAPER_THRESHOLD = 0.35;

export interface CardPalette {
  ink: string;       // 正文
  inkSoft: string;   // 页脚/日期
  bamboo: string;    // 出处（保留色相，动态调明度）
  rule: string;      // 横线（淡墨/淡白）
  grain: string;     // 纸纹颗粒色
}

/**
 * 从纸色派生同色系前景色：固定色相 H，调整明度 L 直到对比度达标。
 * 彩度 C 先提到下限（让同色系可辨），不达标再逐步降低（趋近中性）直到过闸门。
 *
 * @param hue 目标色相（纸色色相）
 * @param baseChroma 基础彩度
 * @param minChroma 彩度下限（保证同色系辨识度）
 * @param bg 纸色
 * @param targetRatio 对比度目标
 * @param darker 浅底往暗调、深底往亮调
 */
function deriveInk(
  hue: number, baseChroma: number, minChroma: number, bg: string,
  targetRatio: number, darker: boolean,
): string {
  // 从极端明度往回收：浅底从黑往亮找，深底从白往暗找
  const startL = darker ? 8 : 96;
  const step = darker ? 1 : -1;
  for (let c = Math.max(baseChroma, minChroma); c >= 0; c -= 0.015) {
    for (let i = 0; i <= 90; i++) {
      const l = startL + step * i;
      if (l < 0 || l > 100) break;
      const candidate = oklchToHex({ l, c, h: hue });
      if (contrastRatio(candidate, bg) >= targetRatio) return candidate;
    }
    if (c === 0) break;
  }
  // 数学兜底（中灰等极端背景无法达高对比度）
  return darker ? '#000000' : '#ffffff';
}

/**
 * 根据纸色生成整套同色系前景色。
 * 正文/页脚从纸色色相派生（不再固定中性黑白）；出处保留竹青语义。
 */
export function paletteForPaper(paper: string): CardPalette {
  const { h, c: paperC } = hexToOklch(paper);
  const dark = relativeLuminance(paper) < DARK_PAPER_THRESHOLD;

  // 正文：同色相、彩度提到至少 0.04（让墨绿/赭红可辨），目标对比度 7（AAA，达不到时 AA 兜底）
  let ink = deriveInk(h, Math.max(paperC * 1.4, 0.04), 0.04, paper, 7, !dark);
  if (contrastRatio(ink, paper) < 4.5) ink = deriveInk(h, 0.04, 0.02, paper, 4.5, !dark);
  // 页脚：同色相、彩度更低、对比度 4.5（比正文柔和）
  const inkSoft = deriveInk(h, Math.max(paperC * 0.8, 0.02), 0.015, paper, 4.5, !dark);
  // 出处：竹青色相（暗底用亮竹青），对比度 4.5
  const bamboo = ensureContrast(dark ? '#8fc9a3' : '#4a7c59', paper, 4.5);
  // 横线/纸纹：同色系
  const inkRgb = hexToRgb(ink);
  return {
    ink,
    inkSoft,
    bamboo,
    rule: `rgba(${inkRgb[0]},${inkRgb[1]},${inkRgb[2]},0.28)`,
    grain: String(Math.round((inkRgb[0] + inkRgb[1] + inkRgb[2]) / 3)),
  };
}
