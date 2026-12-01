import { describe, it, expect } from 'vitest';
import { textureTile, PAPER_TEXTURE_LABELS } from '../paperTexture';

describe('纸纹生成', () => {
  it('none 返回 null，其余三种返回 128×128 灰度调制', () => {
    expect(textureTile('none')).toBeNull();
    for (const k of ['xuan', 'grid', 'dot'] as const) {
      expect(textureTile(k)).toHaveLength(128 * 128);
    }
  });

  it('固定种子：同一纹理两次生成完全一致', () => {
    expect(textureTile('xuan')).toEqual(textureTile('xuan'));
    expect(textureTile('grid')).toEqual(textureTile('grid'));
    expect(textureTile('dot')).toEqual(textureTile('dot'));
  });

  it('三种纹理输出互不相同', () => {
    const xuan = textureTile('xuan')!, grid = textureTile('grid')!, dot = textureTile('dot')!;
    expect(xuan).not.toEqual(grid);
    expect(grid).not.toEqual(dot);
    expect(xuan).not.toEqual(dot);
  });

  it('网格纸线条笔直、一眼可见，格距大于旧版细网格', () => {
    const tile = textureTile('grid')!;
    const majorColsAt = (y: number): number[] =>
      Array.from({ length: 128 }, (_, x) => tile[y * 128 + x])
        .map((v, x) => ({ v, x }))
        .filter(({ v }) => v <= -15)
        .map(({ x }) => x);
    const rows = [10, 30, 50, 70, 90, 110];
    const straight = majorColsAt(rows[0]);
    for (const y of rows.slice(1)) expect(majorColsAt(y)).toEqual(straight);
    expect(straight.length).toBeGreaterThanOrEqual(3);
    const gaps = straight.slice(1).map((x, i) => x - straight[i]);
    expect(Math.min(...gaps)).toBeGreaterThan(38);
    const vals = Array.from({ length: 128 }, (_, x) => tile[20 * 128 + x]);
    const background = vals.filter((v) => v > -15);
    expect(Math.min(...vals)).toBeLessThanOrEqual(-18);
    expect(Math.abs(Math.min(...vals))).toBeGreaterThan(Math.abs(Math.min(...background)) + 6);
  });

  it('点阵纸是离散圆点，不是连续网格线', () => {
    const tile = textureTile('dot')!;
    const valsAt = (y: number): number[] => Array.from({ length: 128 }, (_, x) => tile[y * 128 + x]);
    expect(Math.min(...valsAt(10))).toBeGreaterThan(-8); // 点行之间保持空白
    const dots = valsAt(0)
      .map((v, x) => ({ v, x }))
      .filter(({ v }) => v <= -15)
      .map(({ x }) => x);
    const starts = dots.filter((x, i, arr) => i === 0 || x - arr[i - 1] > 1);
    expect(starts.length).toBeGreaterThanOrEqual(3);
    const gaps = starts.slice(1).map((x, i) => x - starts[i]);
    expect(Math.min(...gaps)).toBeGreaterThan(38);
    expect(Math.min(...valsAt(0))).toBeLessThanOrEqual(-18);
  });

  it('标签齐全', () => {
    expect(PAPER_TEXTURE_LABELS.xuan).toBe('宣纸');
    expect(PAPER_TEXTURE_LABELS.grid).toBe('网格纸');
    expect(PAPER_TEXTURE_LABELS.dot).toBe('点阵纸');
  });
});
