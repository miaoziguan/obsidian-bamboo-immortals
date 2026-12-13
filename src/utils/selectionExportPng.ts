/**
 * 博客选区 → 固定风格分享卡 PNG（纯 canvas 手绘，零依赖）。
 *
 * 视觉语言复用 obsidian-bamboo-walking 的「极简宣纸」分享卡：
 * 偏白竹绿底 + 极淡纸纤维质感、暖墨字、竹青署名、中文避头尾、两端对齐。
 * 不依赖 market paper / shadowRoot / foreignObject —— 宿主侧直接绘制即可。
 */

/* ── 极简宣纸设计 token（与 walking share.ts 一致） ── */
export const DEFAULT_PAPER = '#fafdfb';
const SERIF = "'PingFang SC','Microsoft YaHei',sans-serif";

import { typesetParagraph, drawTypesetLine, measureJustifyCost, NO_LINE_START } from './cjkTypeset';
import { normalizeMixedPunctuation } from './mixedPunctuation';
import {
  dotStyleForPaper, gridStyleForPaper, hexToRgb, paletteForPaper, type CardPalette,
} from './contrast';
import {
  GRID_MAJOR_SHADE, GRID_MINOR_SHADE, dotTileData, gridTileData, textureTile, type PaperTexture,
} from './paperTexture';

const GRAIN_ALPHA = 0.85;


function serif(weight: number, size: number): string {
  return `${weight} ${size}px ${SERIF}`;
}

/**
 * 极淡纸纤维质感：离屏生成 128×128 的噪点 tile，含两类纹理——
 * ① 细颗粒（模拟纸浆纤维的随机明暗）② 横向长丝（模拟宣纸的帘纹），
 * 以 2~3% 透明度平铺。肉眼几乎看不出，但纸面不再是一块死板的纯色。
 */
/**
 * 创建离屏 canvas。走 Obsidian 注入的 createEl（官方 prefer-create-el）——
 * document.body 元素带 createEl 增强；创建后立即从 DOM 摘除，canvas 对象本身仍可用于绘制。
 */
function offscreenCanvas(): HTMLCanvasElement {
  const el = document.body.createEl('canvas');
  el.remove();
  return el;
}

function paintPaperGrain(
  ctx: CanvasRenderingContext2D, w: number, h: number, grain: string, kind: PaperTexture = 'xuan',
): void {
  const tileData = textureTile(kind);
  if (!tileData) return; // none
  const T = 128;
  const tile = offscreenCanvas();
  tile.width = T; tile.height = T;
  const tctx = tile.getContext('2d');
  if (!tctx) return;
  const img = tctx.createImageData(T, T);
  const d = img.data;
  const g = Number(grain);
  for (let i = 0; i < T * T; i++) {
    // shade>0 = 往 grain 方向偏移；alpha 取绝对值控制强度
    const shade = tileData[i];
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = g;
    d[i * 4 + 3] = Math.min(255, Math.abs(shade));
  }
  tctx.putImageData(img, 0, 0);
  const pattern = ctx.createPattern(tile, 'repeat');
  if (!pattern) return;
  ctx.save();
  ctx.globalAlpha = GRAIN_ALPHA;
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

/** 将一条 alpha 遮罩以指定墨色平铺；mask[i] 已是 0~255 的 alpha 权重。 */
function paintGridMask(
  ctx: CanvasRenderingContext2D, w: number, h: number,
  mask: Uint8Array | Int8Array, ink: string, alphaScale: number, absolute = false,
): void {
  const T = 128;
  const tile = offscreenCanvas();
  tile.width = T; tile.height = T;
  const tctx = tile.getContext('2d');
  if (!tctx) return;
  const img = tctx.createImageData(T, T);
  const d = img.data;
  const rgb = hexToRgb(ink);
  for (let i = 0; i < T * T; i++) {
    const raw = mask[i];
    d[i * 4] = rgb[0]; d[i * 4 + 1] = rgb[1]; d[i * 4 + 2] = rgb[2];
    d[i * 4 + 3] = Math.min(255, Math.round((absolute ? Math.abs(raw) : raw) * alphaScale));
  }
  tctx.putImageData(img, 0, 0);
  const pattern = ctx.createPattern(tile, 'repeat');
  if (!pattern) return;
  ctx.save();
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

/** 网格纸：大格/细格分别着色，近黑纸自动提高 alpha；底噪沿用正文派生颗粒色。 */
function paintGrid(
  ctx: CanvasRenderingContext2D, w: number, h: number, paper: string, palette: CardPalette,
): void {
  const layers = gridTileData();
  const style = gridStyleForPaper(
    paper, palette, GRID_MAJOR_SHADE * GRAIN_ALPHA, GRID_MINOR_SHADE * GRAIN_ALPHA,
  );
  paintGridMask(ctx, w, h, layers.noise, palette.grain, GRAIN_ALPHA, true);
  paintGridMask(ctx, w, h, layers.minor, style.minorInk, GRID_MINOR_SHADE * GRAIN_ALPHA * style.alphaScale);
  paintGridMask(ctx, w, h, layers.major, style.majorInk, GRID_MAJOR_SHADE * GRAIN_ALPHA * style.alphaScale);
}

/** 点阵纸：独立自适应墨色/透明度/点径，圆点面积小但阈值不再借用网格纸。 */
function paintDotGrid(
  ctx: CanvasRenderingContext2D, w: number, h: number, paper: string, palette: CardPalette,
): void {
  const style = dotStyleForPaper(
    paper, palette, GRID_MAJOR_SHADE * GRAIN_ALPHA, GRID_MINOR_SHADE * GRAIN_ALPHA,
  );
  const layers = dotTileData(128, style.radiusScale);
  paintGridMask(ctx, w, h, layers.noise, palette.grain, GRAIN_ALPHA, true);
  paintGridMask(ctx, w, h, layers.minor, style.minorInk, GRID_MINOR_SHADE * GRAIN_ALPHA * style.alphaScale);
  paintGridMask(ctx, w, h, layers.major, style.majorInk, GRID_MAJOR_SHADE * GRAIN_ALPHA * style.alphaScale);
}

/**
 * 选区纯文本化：去 markdown 语法、压段内空白，但**保留段落分隔**（\\n）。
 * 两段文字被选区一起复制时，Obsidian 给出的 toString() 用空行分段；
 * 若把 \\s+ 一律压成空格，两段就会粘成一整块（实测分享卡丢掉分段结构）。
 */
export function selectionToPlain(text: string): string {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_~|]/g, ' ')
    // 段内空白压成单空格；连续空行收敛为单个段落分隔符
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

/** 供测试/复用：按宽度排版并应用避头尾与孤行合并 */
export function layoutLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const paras = text.split('\n').filter((p) => p.trim());
  // 段首禁则合并：被 DOM 切断的「段」以 ”/：/， 开头时并回前一段
  const merged: string[] = [];
  for (const p of paras) {
    const first = Array.from(p)[0];
    if (merged.length && NO_LINE_START.has(first)) merged[merged.length - 1] += p;
    else merged.push(p);
  }
  const lines: string[] = [];
  for (let i = 0; i < merged.length; i++) {
    if (i > 0) lines.push('');
    lines.push(...typesetParagraph(ctx, merged[i], maxWidth));
  }
  // 兜底：任何行仍以禁则标点开头，并入上一行
  for (let i = lines.length - 1; i > 0; i--) {
    if (!lines[i] || lines[i - 1] === '') continue;
    const arr = Array.from(lines[i]);
    let j = 0;
    // ASCII 引号在行首是合法的开引号（typesetParagraph 的行尾兜底会刻意挪到这里），
    // 不能并入上一行，否则与行尾禁则兜底形成来回搬的死循环。
    while (j < arr.length && NO_LINE_START.has(arr[j]) && !/['"]/.test(arr[j])) j++;
    if (j > 0) {
      lines[i - 1] += arr.slice(0, j).join('');
      lines[i] = arr.slice(j).join('');
      if (!lines[i]) lines.splice(i, 1);
    }
  }
  return lines;
}

/**
 * 日期格式模板 → 字符串。支持 token：YYYY MM DD HH mm ss M D。
 * 未识别的字面量原样保留（如「年」「月」「:」「·」），可自由组合。
 */
export function formatCardDate(date: Date, template: string): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  const vars: Record<string, string> = {
    YYYY: String(date.getFullYear()),
    MM: p(date.getMonth() + 1),
    DD: p(date.getDate()),
    HH: p(date.getHours()),
    mm: p(date.getMinutes()),
    ss: p(date.getSeconds()),
    M: String(date.getMonth() + 1),
    D: String(date.getDate()),
  };
  return template.replace(/YYYY|MM|DD|HH|mm|ss|M|D/g, (k) => vars[k]);
}

/** 画一条「—— 文案 ——」居中细线行（顶部日期与底部页脚共用，保证样式一致） */
function drawCenteredRuleLine(
  ctx: CanvasRenderingContext2D, text: string, y: number, size: number, w: number, pad: number,
  inkSoft: string, rule: string,
): void {
  ctx.font = serif(400, size);
  const textW = ctx.measureText(text).width;
  const gap = Math.round(size * 0.9);
  const lineStart = (w - textW) / 2 - gap;
  const lineEnd = (w + textW) / 2 + gap;
  const lineY = y - Math.round(size * 0.34);
  ctx.fillStyle = rule;   // 淡墨/淡白，低于文字对比度
  if (lineStart > pad) ctx.fillRect(pad, lineY, lineStart - pad, 1);
  if (lineEnd < w - pad) ctx.fillRect(lineEnd, lineY, (w - pad) - lineEnd, 1);
  ctx.fillStyle = inkSoft;
  ctx.textAlign = 'center';
  ctx.fillText(text, w / 2, y);
  ctx.textAlign = 'left';
}

/**
 * 生成固定风格分享卡 PNG。
 * @param selectedText 选区纯文本
 * @param sourceTitle 文章标题（作为出处署名）
 * @param opts 尺寸/页脚/日期：width 默认 1080；height 缺省时按内容自适应；
 *             footer 为空不渲染页脚行；dateFormat 为空或 dateEnabled=false 不渲染顶部日期
 */
export async function renderSelectionPng(
  selectedText: string,
  sourceTitle: string,
  opts?: {
    width?: number; height?: number; footer?: string;
    /** 纸张颜色：#RRGGBB，缺省为宣纸白 */
    paperColor?: string;
    /** 纸张纹理：宣纸/网格纸/点阵纸/无纹理，缺省宣纸 */
    texture?: PaperTexture;
    /** 顶部日期：默认显示，格式 YYYY年M月D日 HH:mm；dateEnabled=false 或格式为空则不画 */
    dateEnabled?: boolean; dateFormat?: string; date?: Date;
    /** 归一了 N 处西文标点时回调（供 UI 决定是否提示；N=0 不调用） */
    /** 附记（批注）：在出处下方以小字左对齐绘制，与金句正文分层；空则不画 */
    annotation?: string;
    onPunctNormalized?: (changes: number) => void;
  }
): Promise<{ base64: string; width: number; height: number }> {
  const plain = selectionToPlain(selectedText);
  if (!plain) throw new Error('选区内容为空');
  // 中文夹西文标点：只在导出的卡片文本里按语境归一，绝不改原文
  const norm = normalizeMixedPunctuation(plain);
  const text = norm.text;
  if (opts?.onPunctNormalized) opts.onPunctNormalized(norm.changes);

  const w = opts?.width ?? 1080;
  const pad = Math.round(w * 0.09);
  const maxW = w - pad * 2;

  // ── 第一步：离屏测量，搜索让两端对齐拉伸量最小的字号 ──
  // 不再用「按字数分三档」的粗粒度字号：半角字符会让某些行的自然宽度差近一字宽，
  // 只能靠拉字距补齐（视觉上字被压缩）。改为在 [w*0.032, w*0.06] 间逐 1px 试字号，
  // 选「非末行需拉伸总量」最小者，让字距尽量接近自然。
  const probe = offscreenCanvas().getContext('2d');
  if (!probe) throw new Error('canvas 2D 不可用');
  const minSize = Math.round(w * 0.032);
  const maxSize = Math.round(w * 0.06);
  let qSize = maxSize;
  let bestCost = Infinity;
  let bestLines: string[] = [];
  for (let size = maxSize; size >= minSize; size--) {
    probe.font = serif(700, size);
    const cost = measureJustifyCost(probe, text, maxW);
    const lines = layoutLines(probe, text, maxW);
    /* 字号惩罚：小字号天然让每行更接近满宽（cost 更低），搜索会系统性偏向小字，
       实测 35px 的 cost 仅比 56px 低 0.26，但可读性差得多（密密麻麻）。
       加 (maxSize-size)/maxSize 的惩罚，让「字距收益」必须与「字号损失」权衡。 */
    const sizePenalty = (maxSize - size) / maxSize;
    // 行数上限软约束：超过 12 行加惩罚，避免卡片过长
    const linePenalty = Math.max(0, lines.length - 12) * 0.5;
    const score = cost + sizePenalty + linePenalty;
    if (score < bestCost - 1e-6) {
      bestCost = score;
      qSize = size;
      bestLines = lines;
    }
  }
  probe.font = serif(700, qSize);
  const lines = bestLines.length ? bestLines : layoutLines(probe, text, maxW);

  const lineH = Math.round(qSize * 1.62);
  const sourceSize = Math.round(w * 0.026);   // 出处略收小，与正文拉开层级
  const footerSize = Math.round(w * 0.02);
  // 出处与正文的固定间距：至少 1.1 倍正文字号 + 一行出处高，不能被页脚上限挤掉
  const sourceGap = Math.round(qSize * 1.8);
  const footerGap = Math.round(pad * 1.1);
  /* 参考构图：正文从约 1/4 高度起、出处紧随其后，下方留约 30% 空白给页脚。
     画布 = 内容区 × 1.35（放大下部留白），正文起点 = 画布高 × 22%。 */
  const bodyH = lines.length * lineH + sourceGap + sourceSize * 1.6;
  /* 附记预算：每条批注按 2 行估（引用+想法），小字号；有附记时画布增高，避免压到页脚 */
  const annotationText = (opts?.annotation || '').trim();
  const annoSize = Math.round(w * 0.021);
  const annoLineH = Math.round(annoSize * 1.6);
  const annoLines = annotationText ? annotationText.split(/\n/).filter((l) => l.trim()).length : 0;
  const annoH = annotationText ? Math.round(sourceSize * 1.2 + annoSize * 0.5 + annoLines * annoLineH + annoSize) : 0;
  const contentH = Math.round(pad * 0.9 + bodyH + annoH + footerGap + footerSize);
  /* 高度完全由内容决定，不再设 w*1.6 上限 —— 上限会把 sourceY 顶出画布（出处消失）。
     长文本卡片变长是正确行为，短文本由下方 Math.max 保证不扁。 */
  const h = opts?.height ?? Math.max(Math.round(w * 0.9), Math.round(contentH * 1.35));
  const top = opts?.height ? Math.round(pad * 0.9) : Math.round(h * 0.22);

  // ── 第二步：正式绘制 ──
  const canvas = offscreenCanvas();
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2D 不可用');

  const paper = /^#[0-9a-fA-F]{6}$/.test(opts?.paperColor || '') ? (opts?.paperColor as string) : DEFAULT_PAPER;
  const palette = paletteForPaper(paper);
  const texture = opts?.texture ?? 'xuan';
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, w, h);
  // 网格纸/点阵纸走双图层自适应渲染；宣纸仍沿用正文派生的颗粒色
  if (texture === 'grid') paintGrid(ctx, w, h, paper, palette);
  else if (texture === 'dot') paintDotGrid(ctx, w, h, paper, palette);
  else paintPaperGrain(ctx, w, h, palette.grain, texture);

  // 顶部日期：与页脚同款「—— 文案 ——」，上下对称；默认开启
  const dateEnabled = opts?.dateEnabled ?? true;
  const dateFormat = (opts?.dateFormat ?? 'YYYY年M月D日 HH:mm').trim();
  if (dateEnabled && dateFormat) {
    const dateText = formatCardDate(opts?.date ?? new Date(), dateFormat);
    drawCenteredRuleLine(ctx, dateText, Math.round(pad * 0.45 + footerSize), footerSize, w, pad, palette.inkSoft, palette.rule);
  }

  const finalH = lines.length * lineH;
  const footerY = h - Math.round(pad * 0.45);
  /* 正文整体上移，贴着出处；出处与末行之间保留固定 sourceGap（高度已计入，不会被挤掉）。
     顶部留白 = 内容区剩余空间，短卡自然偏紧、长卡自然舒展，但间距恒定。 */
  // 兜底：出处不得越过页脚（即使调用方显式传了偏小的 height）
  const sourceY = Math.min(top + finalH + sourceGap, footerY - sourceSize * 2.5);
  let qy = top + lineH;

  for (let i = 0; i < lines.length; i++) {
    ctx.fillStyle = palette.ink;
    ctx.font = serif(700, qSize);
    const ln = lines[i];
    // 空串是段间占位：不画字，但推进一行高度，形成段落留白
    if (ln) {
      // 段末行也不能两端对齐：下一行是段间空串时，本行就是该段最后一行。
      // 原先只看「是否整个 lines 最后一行」，多段时首段末行被误判而拉散（「取 用 。」）。
      const isParaEnd = i === lines.length - 1 || lines[i + 1] === '';
      // 只有 1~2 字的行（多半是残留短句）不拉伸，否则孤零零被拉满很难看
      const justify = !isParaEnd && Array.from(ln).length > 2;
      drawTypesetLine(ctx, ln, pad, qy, maxW, justify);
    }
    qy += lineH;
  }

  // 出处（竹青小字）紧跟正文，页脚钉在底部
  ctx.fillStyle = palette.bamboo;
  ctx.font = serif(500, sourceSize);
  // 出处视觉锚点：24px 竹青细线 + 文字，让「正文 / 出处 / 页脚」三段有结构而非平铺
  const ruleW = Math.round(sourceSize * 1.6);
  const ruleY = sourceY - Math.round(sourceSize * 0.32);
  ctx.fillRect(pad, ruleY, ruleW, 1);
  const source = sourceTitle || '竹林博客';
  const sourceText = source.length > 30 ? source.slice(0, 29) + '…' : source;
  ctx.fillText(sourceText, pad + ruleW + Math.round(sourceSize * 0.7), sourceY);
  /* 附记（批注）：出处下方、页脚上方，小字左对齐；顶部一条细分隔线与金句正文分层 */
  if (annotationText) {
    const annoTop = sourceY + Math.round(sourceSize * 3);
    const annoFont = serif(400, annoSize);
    ctx.font = annoFont;
    ctx.fillStyle = palette.inkSoft;
    const annoMaxW = w - pad * 2;
    let ay = annoTop + Math.round(annoSize * 0.5);
    ctx.fillStyle = palette.inkSoft;
    for (const raw of annotationText.split(/\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const wrapped = layoutLines(ctx, line, annoMaxW);
      for (const wl of wrapped) {
        if (ay + annoLineH > footerY - footerSize) break;
        ctx.fillText(wl, pad, ay);
        ay += annoLineH;
      }
    }
  }
  const footer = (opts?.footer ?? '竹林修仙传 · 读书札记').trim();
  if (footer) drawCenteredRuleLine(ctx, footer, footerY, footerSize, w, pad, palette.inkSoft, palette.rule);

  const url = canvas.toDataURL('image/png');
  const comma = url.indexOf(',');
  if (comma < 0 || !url.startsWith('data:image/png')) throw new Error('PNG 生成失败');
  return { base64: url.slice(comma + 1), width: w, height: h };
}
