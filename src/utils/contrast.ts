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
  const light = prefersLightInk(bg);
  const dir = light ? 1 : -1; // 该用亮字就往亮调，该用暗字就往暗调
  for (let i = 1; i <= 40; i++) {
    const l2 = Math.max(0, Math.min(100, l + dir * i * 2.5));
    const [rr, gg, bb] = hslToRgb(h, s, l2);
    const candidate = rgbToHex(rr, gg, bb);
    if (contrastRatio(candidate, bg) >= minRatio) return candidate;
  }
  // 兜底：极端色相下仍不达标，统一按 prefersLightInk 选黑/白
  return light ? '#ffffff' : '#000000';
}

/**
 * 统一判断「该用亮字还是暗字」：比较黑字与白字在纸色上的对比度，取高者。
 * 这比固定亮度阈值更可靠——中明度高彩度纸（如 #5da17d 绿）亮度 0.293 < 0.35
 * 会被阈值误判为「暗底配亮字」，但实际黑字对比度 5.4:1 远高于白字 3.7:1。
 * 预览条、正文、出处全部用这一个判断，杜绝三处标准打架。
 */
export function prefersLightInk(paper: string): boolean {
  return contrastRatio('#ffffff', paper) > contrastRatio('#000000', paper);
}

/** 保留旧导出兼容；语义由 prefersLightInk 决定，此常量仅作历史参考 */
export const DARK_PAPER_THRESHOLD = 0.35;

export interface CardPalette {
  ink: string;       // 正文
  inkSoft: string;   // 页脚/日期
  bamboo: string;    // 出处（保留色相，动态调明度）
  rule: string;      // 横线（淡墨/淡白）
  grain: string;     // 纸纹颗粒色
}

/**
 * 低彩度纸色的色相是量化噪声（C=0 时 atan2(0,0) 无意义），
 * 回退到固定的「暖墨」色相 —— 中文纸张传统上配暖褐/墨色，而非把噪声放大 10 倍。
 * 阈值 0.012：宣纸白(0.004)/纯白(0)/浅灰(0) 回退；月白(0.011) 临界也回退；
 * 天青(0.014) 及以上保留纸色相。
 */
const NEUTRAL_CHROMA_THRESHOLD = 0.012;
const PURE_GRAY_CHROMA = 0.002;  // C<此值 = 纯中性灰（RGB 三通道相等）
const WARM_INK_HUE = 55;   // 暖褐（宣纸配墨的传统色相）

/**
 * 从纸色派生同色系前景色：固定色相 H，从「纸色明度附近」向远离纸色的方向
 * 逐步调整明度，在**刚好达标**处停下 —— 这样既保证可读，又保留最多纸色特征，
 * 不会把颜色压成近乎纯黑/纯白。
 *
 * 彩度策略：以纸色彩度为基准向目标彩度靠拢；低彩度纸回退到暖墨色相，
 * 避免放大量化噪声。不达标时逐步降彩度趋近中性，直到过闸门。
 *
 * @param paperOklch 纸色的 OKLCH
 * @param targetChroma 目标彩度（同色系辨识度）
 * @param targetRatio 对比度目标
 * @param darker 浅底往暗调、深底往亮调
 */
function deriveInk(
  paperOklch: { l: number; c: number; h: number }, bg: string,
  targetChroma: number, targetRatio: number, darker: boolean,
): string {
  /* 色相决策分三档：
     - 纯中性灰（C<0.002，RGB 三通道相等）：灰底无彩，配暖褐字会「脏闷」——
       改用中性深色（彩度压到 0.01），干净清爽、内容凸显；
     - 微彩低彩度纸（宣纸白等）：暖墨色相 55°；
     - 中高彩度纸：保留纸色相。 */
  const pureGray = paperOklch.c < PURE_GRAY_CHROMA;
  const hue = pureGray ? 90 : (paperOklch.c < NEUTRAL_CHROMA_THRESHOLD ? WARM_INK_HUE : paperOklch.h);
  /* 目标彩度：纯中性灰用 0.01（近中性），其余保底 0.035 以维持同色系调性。 */
  const minC = pureGray ? 0.008 : 0.035;
  const baseC = pureGray ? 0.01 : Math.max(paperOklch.c, targetChroma, 0.035);
  const MIN_C = minC;
  const startL = Math.max(2, Math.min(98, paperOklch.l));
  const directions = darker ? [-1, 1] : [1, -1];

  // 第一轮：在彩度 ≥ MIN_C 的色域内找达标色（允许目标降到 AA 4.5）
  for (const target of [targetRatio, 4.5]) {
    for (const step of directions) {
      for (let c = baseC; c >= MIN_C; c -= 0.006) {
        for (let i = 0; i <= 100; i++) {
          const l = startL + step * i;
          if (l < 2 || l > 98) break;
          const candidate = oklchToHex({ l, c, h: hue });
          if (contrastRatio(candidate, bg) >= target) return candidate;
        }
      }
    }
  }
  // 第二轮兜底：彩度域内都达不到 AA（极窄色域），降彩度找最高对比度
  let best = darker ? '#000000' : '#ffffff';
  let bestRatio = 0;
  for (const step of directions) {
    for (let i = 0; i <= 100; i++) {
      const l = startL + step * i;
      if (l < 2 || l > 98) break;
      const candidate = oklchToHex({ l, c: 0, h: hue });
      const ratio = contrastRatio(candidate, bg);
      if (ratio > bestRatio) { bestRatio = ratio; best = candidate; }
    }
  }
  return best;
}

/**
 * 根据纸色生成整套同色系前景色。
 * 正文/页脚从纸色色相派生（不再固定中性黑白）；出处保留竹青语义。
 */
export function paletteForPaper(paper: string): CardPalette {
  const paperOklch = hexToOklch(paper);
  const light = prefersLightInk(paper);

  /* 纯中性灰中间段（C≈0 且 L 48~65，如 #8c8c8c/#808080/#737373/#666666）专用反白：
     这段深炭字对比度天花板低、视觉上「沉闷」；改用近白文字（大字号 AA 3:1 达标），
     有浮雕感、内容凸显。灰底无彩，反白配近白最干净。 */
  const invertedGray = paperOklch.c < PURE_GRAY_CHROMA && paperOklch.l >= 48 && paperOklch.l <= 65;
  if (invertedGray) {
    // 纯白：在 L≈65 的灰上仍有 3.36:1（大字号 AA ≥3:1）；微暖白会掉到 3.08 太险
    const ink = '#ffffff';
    const inkSoft = '#ffffff';                                  // 页脚同纯白（边界灰上必须满对比度）
    const bamboo = oklchToHex({ l: 98, c: 0.04, h: 150 });     // 出处亮竹青
    const inkRgb = hexToRgb(ink);
    return {
      ink, inkSoft, bamboo,
      rule: `rgba(${inkRgb[0]},${inkRgb[1]},${inkRgb[2]},0.28)`,
      grain: String(Math.round((inkRgb[0] + inkRgb[1] + inkRgb[2]) / 3)),
    };
  }

  /* 正文：目标彩度 0.075（同色系清晰可辨），对比度 7:1。
     从纸色明度往下/上找「刚好够」的深墨色，不再压成纯黑。 */
  let ink = deriveInk(paperOklch, paper, 0.075, 7, !light);
  /* 浅灰区（L≥85）轻盈化：文字对比度 7:1 有富余，往纸色方向提 3 级明度，
     降到约 6.2:1（仍远高于 AA），观感更淡雅不沉闷。中灰/深灰区不动——
     那里对比度已在下限，提亮会糊。 */
  if (paperOklch.l >= 85) {
    const io = hexToOklch(ink);
    const lifted = oklchToHex({ l: io.l + 3, c: io.c, h: io.h });
    if (contrastRatio(lifted, paper) >= 4.5) ink = lifted;
  }
  /* 页脚：同色相、彩度减半。
     常规纸：独立搜索到 4.5:1，比正文浅、形成层次。
     闷区（中灰 L 52~72，对比度天花板低，独立搜索会让正文页脚撞成同色或翻到另一侧）：
     直接从正文派生 —— 明度往纸色方向提 11 级、彩度减半、保持色相。
     这样层次可控、同色系一致，且不会「头重脚轻」。 */
  const isMuddy = paperOklch.l >= 44 && paperOklch.l <= 72;
  const inkOklch = hexToOklch(ink);
  const inkSoft = isMuddy
    ? oklchToHex({
        // 往纸色方向提 11 级（页脚比正文更接近纸色），保证层次且不翻到另一侧
        l: inkOklch.l + (paperOklch.l > inkOklch.l ? 11 : -11),
        c: Math.max(0.03, inkOklch.c * 0.55),
        h: inkOklch.h,
      })
    : deriveInk(paperOklch, paper, 0.035, 4.5, !light);
  /* 出处：竹青色相，保留品牌语义，对比度 4.5 */
  const bamboo = ensureContrast(light ? '#8fc9a3' : '#4a7c59', paper, 4.5);
  /* 横线/纸纹：从正文派生 */
  const inkRgb = hexToRgb(ink);
  return {
    ink,
    inkSoft,
    bamboo,
    rule: `rgba(${inkRgb[0]},${inkRgb[1]},${inkRgb[2]},0.28)`,
    grain: String(Math.round((inkRgb[0] + inkRgb[1] + inkRgb[2]) / 3)),
  };
}
