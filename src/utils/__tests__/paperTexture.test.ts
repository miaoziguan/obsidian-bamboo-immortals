import { describe, it, expect } from 'vitest';
import { textureTile, PAPER_TEXTURE_LABELS } from '../paperTexture';

describe('纸纹生成', () => {
  it('none 返回 null，其余三种返回 128×128 灰度调制', () => {
    expect(textureTile('none')).toBeNull();
    for (const k of ['xuan', 'washi', 'bamboo'] as const) {
      expect(textureTile(k)).toHaveLength(128 * 128);
    }
  });

  it('固定种子：同一纹理两次生成完全一致', () => {
    expect(textureTile('xuan')).toEqual(textureTile('xuan'));
    expect(textureTile('washi')).toEqual(textureTile('washi'));
  });

  it('三种纹理输出互不相同', () => {
    const xuan = textureTile('xuan')!, washi = textureTile('washi')!, bamboo = textureTile('bamboo')!;
    expect(xuan).not.toEqual(washi);
    expect(washi).not.toEqual(bamboo);
    expect(xuan).not.toEqual(bamboo);
  });

  it('标签齐全', () => {
    expect(PAPER_TEXTURE_LABELS.xuan).toBe('宣纸');
    expect(PAPER_TEXTURE_LABELS.washi).toBe('和纸');
    expect(PAPER_TEXTURE_LABELS.bamboo).toBe('竹纸');
  });
});
