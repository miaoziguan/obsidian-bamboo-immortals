import { describe, it, expect } from 'vitest';
import {
  hexToOklch, oklchToHex, paperFromHueLightness, searchPapers, PAPER_PRESETS,
} from '../paperColor';

describe('OKLCH 往返', () => {
  it('8 个预设色转换后误差 ≤2/255', () => {
    for (const { hex } of PAPER_PRESETS) {
      const back = oklchToHex(hexToOklch(hex));
      const a = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      const b = [1, 3, 5].map((i) => parseInt(back.slice(i, i + 2), 16));
      expect(Math.max(...a.map((v, i) => Math.abs(v - b[i])))).toBeLessThanOrEqual(2);
    }
  });

  it('极端色（纯黑/纯白/纯红）不崩且格式正确', () => {
    for (const hex of ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff']) {
      expect(oklchToHex(hexToOklch(hex))).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('低彩度纸色随明度单调变亮', () => {
    const a = hexToOklch(paperFromHueLightness(150, 80)).l;
    const b = hexToOklch(paperFromHueLightness(150, 92)).l;
    expect(b).toBeGreaterThan(a);
  });
});

describe('色名搜索', () => {
  it('中文名与英文名都能命中', () => {
    expect(searchPapers('月白').some((p) => p.hex === '#e6f0f2')).toBe(true);
    expect(searchPapers('sage').some((p) => p.hex === '#e4ecdf')).toBe(true);
  });

  it('描述词匹配一组相关色', () => {
    const greens = searchPapers('淡绿');
    expect(greens.length).toBeGreaterThan(2);
    expect(greens.some((p) => p.name === '竹青')).toBe(true);
    expect(searchPapers('暖').some((p) => p.name === '牙色')).toBe(true);
  });

  it('词表扩充后常见色名可命中', () => {
    expect(searchPapers('银灰').some((p) => p.hex === '#e3e5e6')).toBe(true);
    expect(searchPapers('olive').some((p) => p.name === 'olive')).toBe(true);
  });

  it('HEX 输入作为自定义候选', () => {
    expect(searchPapers('#123456')[0]).toEqual({ name: '自定义', hex: '#123456' });
  });

  it('空查询返回空', () => {
    expect(searchPapers('  ')).toEqual([]);
  });
});

