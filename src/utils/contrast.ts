/**
 * 分享卡前景色自适应（WCAG 对比度驱动）。
 *
 * 纸色由用户任意指定（#RRGGBB），前景色必须随之适配：
 *  - 骨架：按 WCAG 相对亮度切「墨色系 / 亮色系」两套色板；
 *  - 严谨：强调色（竹青）保留色相，只调 HSL 明度直到对比度达标（≥4.5:1，AA）；
 *  - 纸纹颗粒跟随前景（暗底用白颗粒，浅底用墨颗粒），否则暗底纹理不可见。
 *
 * 依据：WCAG 2.1 相对亮度公式与对比度定义。
 */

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
 * 根据纸色生成整套前景色。
 * 浅色纸：暖墨色板（保持现有视觉）；暗色纸：暖白色板；
 * 出处竹青在任何纸色下都动态调明度保证 ≥4.5:1。
 */
export function paletteForPaper(paper: string): CardPalette {
  const dark = relativeLuminance(paper) < DARK_PAPER_THRESHOLD;
  const inkBase = dark ? '#f2efe6' : '#2b2b28';
  const softBase = dark ? '#c9c4b8' : '#5b574e';
  const bambooBase = dark ? '#8fc9a3' : '#4a7c59';
  return {
    ink: ensureContrast(inkBase, paper, 4.5),        // 正文 AA（中灰背景数学上无法达 7:1）
    inkSoft: ensureContrast(softBase, paper, 4.5),   // 页脚 AA
    bamboo: ensureContrast(bambooBase, paper, 4.5),  // 出处 AA，保留竹青色相
    rule: dark ? 'rgba(242,239,230,0.28)' : 'rgba(91,87,78,0.28)',
    grain: dark ? '255' : '30',                       // 纸纹颗粒的 RGB 灰度值
  };
}
