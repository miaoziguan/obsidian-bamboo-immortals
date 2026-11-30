/**
 * 分享卡纸色工具：OKLCH 感知均匀色彩空间 + 预设色 + 色名搜索。
 *
 * 纸张是低彩度表面，所以自定义只暴露「明度 L + 色相 H」两条滑条，
 * 彩度固定为小额值（0.045），这样调明度不会偏色（HSL 会有黄亮蓝暗的问题）。
 * 零依赖，OKLab 转换矩阵来自 Björn Ottosson 的公开公式。
 */

export const OKLCH_CHROMA = 0.045;

export interface PaperPreset { name: string; hex: string; }

/** 8 个常驻预设：淡色系，覆盖冷暖与主色相 */
export const PAPER_PRESETS: PaperPreset[] = [
  { name: '宣纸白', hex: '#fafdfb' },
  { name: '月白', hex: '#e6f0f2' },
  { name: '天青', hex: '#dce8ec' },
  { name: '竹青', hex: '#e4ecdf' },
  { name: '鹅黄', hex: '#f6efd8' },
  { name: '藕荷', hex: '#efe2e8' },
  { name: '胭脂', hex: '#f4e2e0' },
  { name: '牙色', hex: '#f3ead9' },
];

/**
 * 色名检索表：中文传统色名 + 常用英文描述 → hex。仅做候选提示，不当权威色值。
 * 中国传统色没有统一标准（同名在不同资料站色值差异大），这里只做「输入友好」的候选。
 */
const NAME_MAP: Record<string, string> = {
  // 白/灰系
  '宣纸白': '#fafdfb', '象牙白': '#fffff0', '米白': '#f5f5e6', '素色': '#f2f0e6',
  '霜色': '#eef2f5', '月白': '#e6f0f2', '雪白': '#f9f9fb', '铅白': '#f4f4f4',
  '银灰': '#e3e5e6', '雾灰': '#d8dcdf', '烟灰': '#c9cdcf', '淡墨': '#b8bcbc',
  // 青/蓝系
  '天青': '#dce8ec', '竹青': '#e4ecdf', '苍色': '#c2d5c4', '松花绿': '#d9e8d2',
  '豆绿': '#c8dcc0', '艾绿': '#b9d3b0', '水蓝': '#d6e9f0', '湖蓝': '#bcdbe6',
  '霁蓝': '#c2d4e8', '雪青': '#e6e6f5', '淡藤紫': '#eee6f0', '藕荷': '#efe2e8',
  // 黄/橙系
  '鹅黄': '#f6efd8', '缃色': '#f5e3b3', '牙色': '#f3ead9', '杏黄': '#f5e0bd',
  '蜜色': '#f2ddb8', '秋香色': '#e5d9a9', '沙色': '#e8dcc3', '驼色': '#d9c7a8',
  // 红/粉系
  '胭脂': '#f4e2e0', '藕荷粉': '#f0dfe4', '妃色': '#f2d9d9', '海棠红': '#e8c8c8',
  '豆沙': '#d9b8b8', '绛色': '#c99a9a', '赭石': '#c9a88e', '檀色': '#d4b5a0',
  // 英文常用
  'sage': '#e4ecdf', 'mint': '#e6f0f2', 'cream': '#f6efd8', 'blush': '#f4e2e0',
  'ivory': '#fafdfb', 'lilac': '#efe2e8', 'sky': '#dce8ec', 'sand': '#f3ead9',
  'gray': '#e3e5e6', 'grey': '#e3e5e6', 'slate': '#d8dcdf', 'beige': '#e8dcc3',
  'peach': '#f2d9d9', 'rose': '#f0dfe4', 'olive': '#e5d9a9', 'lavender': '#eee6f0',
};

/**
 * 按色名/描述搜索候选。
 * - 直接 #RRGGBB：作为「自定义」候选返回（调用方回车即生效）
 * - 色名/描述：子串匹配 + 标签匹配（如「淡绿」命中所有绿系浅色）
 */
export function searchPapers(query: string): PaperPreset[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: PaperPreset[] = [];
  const push = (name: string, hex: string): void => {
    if (!out.some((p) => p.hex === hex)) out.push({ name, hex });
  };
  // 描述词 → 一组相关色（标签匹配）
  const tags: Record<string, string[]> = {
    '淡绿': ['竹青', '苍色', '松花绿', '豆绿', '艾绿'],
    '浅绿': ['竹青', '苍色', '松花绿', '豆绿'],
    '绿': ['竹青', '苍色', '松花绿', '豆绿', '艾绿'],
    '蓝': ['天青', '水蓝', '湖蓝', '霁蓝', '月白'],
    '灰': ['银灰', '雾灰', '烟灰', '淡墨', '铅白'],
    '白': ['宣纸白', '象牙白', '米白', '雪白', '铅白', '素色'],
    '粉': ['胭脂', '藕荷粉', '妃色', '海棠红', '藕荷'],
    '红': ['胭脂', '妃色', '海棠红', '豆沙', '绛色'],
    '黄': ['鹅黄', '缃色', '杏黄', '蜜色', '秋香色'],
    '紫': ['雪青', '淡藤紫', '藕荷', '藕荷粉', 'lavender'],
    '暖': ['牙色', '杏黄', '蜜色', '驼色', '檀色', '沙色'],
    '冷': ['月白', '天青', '水蓝', '湖蓝', '霁蓝'],
  };
  for (const [tag, names] of Object.entries(tags)) {
    if (q.includes(tag)) for (const n of names) { const hex = NAME_MAP[n]; if (hex) push(n, hex); }
  }
  for (const [name, hex] of Object.entries(NAME_MAP)) {
    if (name.toLowerCase().includes(q)) push(name, hex);
  }
  if (/^#[0-9a-fA-F]{6}$/.test(q)) push('自定义', q);
  return out.slice(0, 8);
}

/* ── OKLCH ↔ sRGB ── */

const srgbToLin = (v: number): number =>
  v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
const linToSrgb = (v: number): number =>
  v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
const clamp255 = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));

export interface OKLCH { l: number; c: number; h: number; } // l:0~100, c:0~0.37, h:0~360

/** #RRGGBB → OKLCH（l 0~100） */
export function hexToOklch(hex: string): OKLCH {
  const n = parseInt(hex.replace('#', ''), 16);
  const r = srgbToLin(((n >> 16) & 255) / 255);
  const g = srgbToLin(((n >> 8) & 255) / 255);
  const b = srgbToLin((n & 255) / 255);
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const bb = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
  const c = Math.sqrt(a * a + bb * bb);
  let h = Math.atan2(bb, a) * 180 / Math.PI;
  if (h < 0) h += 360;
  return { l: L * 100, c, h };
}

function oklchToRgbRaw(L: number, C: number, H: number): [number, number, number] {
  const a = C * Math.cos(H * Math.PI / 180);
  const b = C * Math.sin(H * Math.PI / 180);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

const inGamut = (rgb: [number, number, number]): boolean =>
  rgb.every((v) => v >= -0.0001 && v <= 1.0001);

/**
 * OKLCH → #RRGGBB。超出 sRGB 时逐步降低彩度（保持 L/H），
 * 这是 CSS Color 4 推荐的色域映射方式，比直接裁剪 RGB 通道更稳。
 */
export function oklchToRgbBytes({ l, c, h }: OKLCH): [number, number, number] {
  const L = l / 100;
  let cc = c;
  let rgb = oklchToRgbRaw(L, cc, h);
  for (let i = 0; i < 30 && !inGamut(rgb); i++) {
    cc *= 0.95;
    rgb = oklchToRgbRaw(L, cc, h);
  }
  return rgb.map((v) => clamp255(linToSrgb(Math.max(0, Math.min(1, v))) * 255)) as [number, number, number];
}

export function oklchToHex({ l, c, h }: OKLCH): string {
  return '#' + oklchToRgbBytes({ l, c, h }).map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** 固定低彩度，只用 L/H 生成纸色 */
export function paperFromHueLightness(hue: number, lightness: number): string {
  return oklchToHex({ l: lightness, c: OKLCH_CHROMA, h: ((hue % 360) + 360) % 360 });
}
