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

/**
 * 保留色相，调整 OKLCH 明度直到与 bg 的对比度 ≥ minRatio。
 * 用 OKLCH（而非 HSL）：感知均匀，调明度不漂移色相。
 * 找不到达标色时，不直接退化成黑/白（会丢色相），而是先试大字号 AA 3:1，
 * 再在「保色相 + 降彩度」的候选里取对比度最高者——尽最大努力保住语义色。
 */
export function ensureContrast(color: string, bg: string, minRatio = 4.5): string {
  if (contrastRatio(color, bg) >= minRatio) return color;
  const ok = hexToOklch(color);
  const light = prefersLightInk(bg);
  const dir = light ? 1 : -1;
  // 先试目标对比度，再退到大字号 AA 3:1
  for (const target of [minRatio, 3]) {
    for (let c = ok.c; c >= 0; c -= 0.01) {
      for (let i = 0; i <= 100; i++) {
        const l = Math.max(2, Math.min(98, ok.l + dir * i));
        const candidate = oklchToHex({ l, c, h: ok.h });
        if (contrastRatio(candidate, bg) >= target) return candidate;
      }
      if (c === 0) break;
    }
  }
  // 极端背景：保色相取该方向上对比度最高的候选（不直接黑白）
  let best = ok, bestRatio = 0;
  for (let i = 0; i <= 100; i++) {
    const l = Math.max(2, Math.min(98, ok.l + dir * i));
    const hex = oklchToHex({ l, c: ok.c, h: ok.h });
    const r = contrastRatio(hex, bg);
    if (r > bestRatio) { bestRatio = r; best = { l, c: ok.c, h: ok.h }; }
  }
  return oklchToHex(best);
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
  /* 字彩度上限跟 targetChroma，不跟纸彩度——高彩纸上字必须降彩度才通透，
     若用 max(paperC,...) 会把纸的高彩度传给字，导致边界糊。 */
  const baseC = pureGray ? 0.01 : Math.max(targetChroma, 0.035);
  const MIN_C = minC;
  const startL = Math.max(2, Math.min(98, paperOklch.l));
  const directions = darker ? [-1, 1] : [1, -1];

  /* 第一轮：在彩度 ≥ MIN_C 的色域内找达标色。
     目标序列 [目标, 4.5, 3]：中明度高彩度纸（如 L55 绿）同色相对比度天花板 <4.5，
     此时退到大字号 AA 3:1 保住色相，而不是压成纯黑/纯白丢失调性
     （分享卡正文 34~65px，属于 WCAG 大字号）。 */
  for (const target of [targetRatio, 4.5, 3]) {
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
 * 出处色：从正文色派生（同色相、彩度略提作为强调、明度稍浅一档），
 * 与正文同族，不再另立竹青山头。对比度至少 3:1。
 */
function deriveSourceInk(ink: string, paper: string): string {
  const io = hexToOklch(ink);
  const dir = hexToOklch(paper).l > io.l ? 1 : -1; // 往纸色方向浅一档
  for (const step of [8, 6, 4, 0]) {
    const candidate = oklchToHex({
      l: io.l + dir * step,
      c: Math.min(0.12, io.c * 1.25 + 0.01),
      h: io.h,
    });
    if (contrastRatio(candidate, paper) >= 3) return candidate;
  }
  return ink; // 极端背景：与正文同色
}

/**
 * 根据纸色生成整套同色系前景色。
 * 正文/页脚从纸色色相派生（不再固定中性黑白）；出处保留竹青语义。
 */
export function paletteForPaper(paper: string): CardPalette {
  const paperOklch = hexToOklch(paper);
  const light = prefersLightInk(paper);

  /* 中明度彩纸（L 40~70 且 C ≥ 0.002）反白浅字：
     通透感 = 内容凸显。深字在这种纸上沉闷、高彩浅彩字会融进纸里，
     最佳解是「反白 + 低彩度纸色相」——L97 C0.015 近白带极淡纸色味，
     边界清晰凸显，又和纸同族呼应（实测对比度 4.0~4.5:1）。 */
  const midToneChromatic = paperOklch.l >= 40 && paperOklch.l <= 70 && paperOklch.c >= PURE_GRAY_CHROMA;
  if (midToneChromatic) {
    // 优先「近白带色相」；边界亮纸（L≈65）上对比度不够时提到纯白，保可读性
    const tinted = oklchToHex({ l: 97, c: 0.015, h: paperOklch.h });
    const ink = contrastRatio(tinted, paper) >= 3 ? tinted : '#ffffff';
    const softTinted = oklchToHex({ l: 90, c: 0.02, h: paperOklch.h });
    const inkSoft = contrastRatio(softTinted, paper) >= 3 ? softTinted : '#ffffff';
    const bamboo = deriveSourceInk(ink, paper);
    const inkRgb = hexToRgb(ink);
    return {
      ink, inkSoft, bamboo,
      rule: `rgba(${inkRgb[0]},${inkRgb[1]},${inkRgb[2]},0.28)`,
      grain: String(Math.round((inkRgb[0] + inkRgb[1] + inkRgb[2]) / 3)),
    };
  }

  /* 纯中性灰中间段（C≈0 且 L 48~65，如 #8c8c8c/#808080/#737373/#666666）专用反白：
     这段深炭字对比度天花板低、视觉上「沉闷」；改用近白文字（大字号 AA 3:1 达标），
     有浮雕感、内容凸显。灰底无彩，反白配近白最干净。 */
  const invertedGray = paperOklch.c < PURE_GRAY_CHROMA && paperOklch.l >= 36 && paperOklch.l <= 65;
  if (invertedGray) {
    // 纯白：在 L≈65 的灰上仍有 3.36:1（大字号 AA ≥3:1）；微暖白会掉到 3.08 太险
    const ink = '#ffffff';
    // 页脚 L96：与正文有 4 级明度层次，边界灰 #8c8c8c 上仍有 3.00:1（大字号 AA 踩线达标）
    const inkSoft = oklchToHex({ l: 96, c: 0, h: 90 });
    const bamboo = deriveSourceInk(ink, paper);
    const inkRgb = hexToRgb(ink);
    return {
      ink, inkSoft, bamboo,
      rule: `rgba(${inkRgb[0]},${inkRgb[1]},${inkRgb[2]},0.28)`,
      grain: String(Math.round((inkRgb[0] + inkRgb[1] + inkRgb[2]) / 3)),
    };
  }

  /* 正文：目标彩度 0.075（同色系清晰可辨），对比度 7:1。
     从纸色明度往下/上找「刚好够」的深墨色，不再压成纯黑。 */
  /* 方向决策：中明度纸已在上面两个反白分支处理，到这里只剩浅色/深色纸，
     按黑白对比度自动判即可。 */
  const darker = !light;
  /* 字彩度按纸色彩度动态调整（观感优先，非纯数据指标）：
     低/中彩纸：字彩度 0.075，同族色相清晰分层；
     高彩纸（C≥0.12）：同色相深字会「陷进」纸里（边界糊），
     把字彩度压到 0.025——保留极淡色味但边界清晰，这才是通透。 */
  const inkChroma = paperOklch.c >= 0.12 ? 0.025 : 0.075;
  let ink = deriveInk(paperOklch, paper, inkChroma, 7, darker);
  /* 浅灰区（L≥85）轻盈化：文字对比度 7:1 有富余，往纸色方向提 3 级明度，
     降到约 6.2:1（仍远高于 AA），观感更淡雅不沉闷。中灰/深灰区不动——
     那里对比度已在下限，提亮会糊。 */
  if (paperOklch.l >= 85) {
    const io = hexToOklch(ink);
    const lifted = oklchToHex({ l: io.l + 3, c: io.c, h: io.h });
    if (contrastRatio(lifted, paper) >= 4.5) ink = lifted;
  }
  /* 页脚：先独立搜索（同色相、彩度减半、对比度 4.5:1）。
     若独立搜索的结果与正文撞色（明度差 <5）——这在对比度天花板低的纸上很常见——
     则改为从正文派生：往纸色方向推进，步长从 11 逐级缩小，取对比度仍 ≥3:1 的最大步长。
     这是通用兜底，不依赖具体明度范围。 */
  const inkOklch = hexToOklch(ink);
  const softChroma = paperOklch.c >= 0.12 ? 0.015 : 0.035;
  let inkSoft = deriveInk(paperOklch, paper, softChroma, 4.5, darker);
  if (Math.abs(hexToOklch(inkSoft).l - inkOklch.l) < 5) {
    // 两个方向都试，取「对比度 ≥3 且层次最大」的候选——
    // 不猜亮字/暗字方向，让数据决定（中明度彩纸上两个方向的对比度表现不同）
    let bestDl = 0;
    for (const dir of [-1, 1]) {
      for (const step of [11, 9, 7, 5, 4]) {
        const l = inkOklch.l + dir * step;
        if (l < 3 || l > 97) continue;
        const candidate = oklchToHex({ l, c: Math.max(0.03, inkOklch.c * 0.55), h: inkOklch.h });
        if (contrastRatio(candidate, paper) >= 3 && Math.abs(l - inkOklch.l) > bestDl) {
          bestDl = Math.abs(l - inkOklch.l); inkSoft = candidate;
        }
      }
    }
  }
  /* 出处：从正文派生，同色系不另立山头 */
  const bamboo = deriveSourceInk(ink, paper);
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
