/**
 * 分享卡纸纹算法（Canvas 2D，零依赖）。
 *
 * 纸 ≠ 噪点：专业方案把纸拆成四层场——
 *   formation（纸浆絮聚的低频云团）、fibre（ridged 纤维）、
 *   tooth（细颗粒）、fleck（草筋/料块）。
 * 单纯多尺度噪点只会得到电子噪点；纤维必须有方向、ridged 剖面、域扭曲。
 *
 * 三种纹理：宣纸（草筋+洇色）、网格纸（清晰可见的稿纸网格）、点阵纸（规则圆点阵）。
 * 全部可播种——同一内容多次导出纹理一致。
 */

export type PaperTexture = 'none' | 'xuan' | 'grid' | 'dot';

/** 网格线峰值强度（供渲染侧按纸色补偿网格色，必须与下方 tile 生成保持一致） */
export const GRID_MAJOR_SHADE = 0.094;
export const GRID_MINOR_SHADE = 0.055;

/** 可播种 PRNG（mulberry32） */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a: number, b: number, t: number): number => a + t * (b - a);

/** 可播种 value noise（置换表固定，与种子无关；种子只影响随机细节） */
function makeNoise(): (x: number, y: number) => number {
  const rnd = mulberry32(12345);
  const P = new Uint8Array(512);
  for (let i = 0; i < 256; i++) P[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = (rnd() * (i + 1)) | 0;
    const tmp = P[i]; P[i] = P[j]; P[j] = tmp;
  }
  for (let i = 0; i < 256; i++) P[i + 256] = P[i];
  const grad = (h: number, x: number, y: number): number => {
    switch (h & 3) {
      case 0: return x + y;
      case 1: return -x + y;
      case 2: return x - y;
      default: return -x - y;
    }
  };
  return (x: number, y: number): number => {
    const X = Math.floor(x) & 255, Y = Math.floor(y) & 255;
    x -= Math.floor(x); y -= Math.floor(y);
    const u = fade(x), v = fade(y), A = P[X] + Y, B = P[X + 1] + Y;
    return lerp(
      lerp(grad(P[A], x, y), grad(P[B], x - 1, y), u),
      lerp(grad(P[A + 1], x, y - 1), grad(P[B + 1], x - 1, y - 1), u),
      v,
    ) * 0.5 + 0.5;
  };
}

const noise2 = makeNoise();
/** ridged 剖面：把噪声脊线锐化成细亮/细暗纤维 */
const ridged = (v: number): number => Math.pow(1 - Math.abs(2 * v - 1), 18);
/** fbm（分形叠加） */
function fbm(x: number, y: number, oct = 4): number {
  let s = 0, a = 0.5;
  for (let i = 0; i < oct; i++) {
    s += a * noise2(x, y);
    const nx = x * 0.877 - y * 0.479 + 100, ny = x * 0.479 + y * 0.877 + 100;
    x = nx * 2; y = ny * 2; a *= 0.5;
  }
  return s;
}

/** 网格纸双图层：大格/细格独立 alpha 遮罩 + 纸浆底噪，combined 保持旧 textureTile 行为 */
export interface GridTileData {
  combined: Int8Array;
  major: Uint8Array;
  minor: Uint8Array;
  noise: Int8Array;
}

function gridLineWeight(v: number, pitch: number): number {
  const d = Math.abs(v / pitch - Math.round(v / pitch)) * pitch;
  return d < 1.1 ? 1 - d / 1.1 : 0;
}

/** 生成网格纸的可分别着色图层；线条笔直、格距 size/3 与 size/6，tile 首尾无缝。 */
export function gridTileData(size = 128): GridTileData {
  const combined = new Int8Array(size * size);
  const major = new Uint8Array(size * size);
  const minor = new Uint8Array(size * size);
  const noise = new Int8Array(size * size);
  const rnd = mulberry32(20261128);
  const clampByte = (v: number): number => Math.max(-127, Math.min(127, Math.round(v)));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = x / size, ny = y / size;
      const majorW = Math.max(gridLineWeight(x, size / 3), gridLineWeight(y, size / 3));
      const minorW = Math.max(gridLineWeight(x, size / 6), gridLineWeight(y, size / 6));
      const minorOnlyW = minorW * (1 - majorW);
      const crossing = Math.max(gridLineWeight(x, size / 3), gridLineWeight(x, size / 6))
        * Math.max(gridLineWeight(y, size / 3), gridLineWeight(y, size / 6));
      const n = rnd() * 0.006 + (fbm(nx * 3 + 20, ny * 3 + 20, 3) - 0.5) * 0.012;
      const line = Math.max(majorW, minorW * (GRID_MINOR_SHADE / GRID_MAJOR_SHADE)) * GRID_MAJOR_SHADE
        + crossing * 0.022;
      const i = y * size + x;
      combined[i] = clampByte((n - line) * 255);
      major[i] = Math.min(255, Math.round(Math.min(1, majorW + crossing * 0.25) * 255));
      minor[i] = Math.min(255, Math.round(Math.min(1, minorOnlyW + crossing * (1 - majorW) * 0.35) * 255));
      noise[i] = clampByte(n * 255);
    }
  }
  return { combined, major, minor, noise };
}

/** 点阵纸双图层：大点/小点独立 alpha 遮罩，combined 保持旧 textureTile 行为 */
export interface DotTileData {
  combined: Int8Array;
  major: Uint8Array;
  minor: Uint8Array;
  noise: Int8Array;
}

/** 规则点阵：大点间距 size/3、小点间距 size/6，圆点抗锯齿且 tile 首尾无缝。 */
export function dotTileData(size = 128, radiusScale = 1): DotTileData {
  const combined = new Int8Array(size * size);
  const major = new Uint8Array(size * size);
  const minor = new Uint8Array(size * size);
  const noise = new Int8Array(size * size);
  const rnd = mulberry32(20261129);
  const clampByte = (v: number): number => Math.max(-127, Math.min(127, Math.round(v)));
  const distToCenter = (v: number, pitch: number): number =>
    Math.abs(v / pitch - Math.round(v / pitch)) * pitch;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = x / size, ny = y / size;
      const dMaj = Math.hypot(distToCenter(x, size / 3), distToCenter(y, size / 3));
      const dMin = Math.hypot(distToCenter(x, size / 6), distToCenter(y, size / 6));
      const majorW = Math.max(0, 1 - dMaj / (2.4 * radiusScale));
      const minorW = Math.max(0, 1 - dMin / (1.6 * radiusScale)) * (1 - majorW);
      const n = rnd() * 0.005 + (fbm(nx * 3 + 20, ny * 3 + 20, 3) - 0.5) * 0.010;
      const i = y * size + x;
      combined[i] = clampByte((n - majorW * GRID_MAJOR_SHADE - minorW * GRID_MINOR_SHADE) * 255);
      major[i] = Math.round(majorW * 255);
      minor[i] = Math.round(minorW * 255);
      noise[i] = clampByte(n * 255);
    }
  }
  return { combined, major, minor, noise };
}

/** 生成纹理 tile 的灰度调制图（返回 0~255 的明暗偏移，-128=最暗） */
export function textureTile(kind: PaperTexture, size = 128): Int8Array | null {
  if (kind === 'none') return null;
  const out = new Int8Array(size * size);
  const rnd = mulberry32(20261128);
  const gridData = kind === 'grid' ? gridTileData(size) : null;
  const dotData = kind === 'dot' ? dotTileData(size) : null;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = x / size, ny = y / size;
      let shade = 0; // 正值 = 往 grain 方向偏移（暗底提亮、浅底压暗）
      if (kind === 'xuan') {
        // 宣纸：低频洇色（×3）+ 细纤维 + 极稀疏草筋
        const form = (noise2(nx * 4 + 10, ny * 4 + 10) - 0.5) * 0.075;
        shade += form + rnd() * 0.018;
        // 细纤维：ridged 交织，比网格纸更轻，给宣纸「纸」的纤维感而不只是云斑
        const fib = ridged(noise2(nx * 38 + 3, ny * 3 + 3)) + ridged(noise2(nx * 3 + 9, ny * 42 + 9));
        shade -= fib * 0.025;
        const slow = noise2(nx * 12 + 30, ny * 12 + 30);
        if (slow > 0.93 || rnd() < 0.0008) shade += 0.05 + rnd() * 0.035;
      } else if (kind === 'grid' && gridData) {
        shade = gridData.combined[y * size + x] / 255;
      } else if (kind === 'dot' && dotData) {
        shade = dotData.combined[y * size + x] / 255;
      }
      out[y * size + x] = Math.max(-127, Math.min(127, Math.round(shade * 255)));
    }
  }
  return out;
}

export const PAPER_TEXTURE_LABELS: Record<PaperTexture, string> = {
  none: '无纹理', xuan: '宣纸', grid: '网格纸', dot: '点阵纸',
};
