import { describe, it, expect } from 'vitest';
import { planIframe, planSandbox, withAutoplayOff } from '../iframeNormalize';

describe('协议相对 URL 会让 iframe 必然加载失败（src 需补 https）', () => {
  it('//player.xxx 补成 https://player.xxx', () => {
    expect(planIframe('//player.bilibili.com/player.html?bvid=X', null, null).src).toBe(
      'https://player.bilibili.com/player.html?bvid=X&autoplay=0',
    );
  });

  it('已带协议的 URL 保持不动', () => {
    expect(planIframe('https://example.com/a', null, null).src).toBeUndefined();
    expect(planIframe('http://example.com/a', null, null).src).toBeUndefined();
  });

  it('data: / about: / 相对路径不动', () => {
    expect(planIframe('data:text/html,x', null, null).src).toBeUndefined();
    expect(planIframe('about:blank', null, null).src).toBeUndefined();
    expect(planIframe('videos/a.mp4', null, null).src).toBeUndefined();
  });

  it('空值与 null 不报错', () => {
    expect(planIframe(null, null, null).src).toBeUndefined();
    expect(planIframe('', null, null).src).toBeUndefined();
  });
});

describe('把属性宽高转成 aspect-ratio，避免压窄后纵向拉伸', () => {
  it('竖屏 720×1280 → 生成比例字符串', () => {
    expect(planIframe(null, '720', '1280')).toEqual({ aspectRatio: '720 / 1280' });
  });

  it('横屏 560×315 同样处理', () => {
    expect(planIframe(null, '560', '315')).toEqual({ aspectRatio: '560 / 315' });
  });

  it('无宽高属性 → 不推导（交给 CSS 兜底）', () => {
    expect(planIframe(null, null, null)).toEqual({});
    expect(planIframe(null, '', '')).toEqual({});
  });

  it('带单位的百分比不算数值 → 不推导（否则会算出 NaN 比例）', () => {
    expect(planIframe(null, '100%', '100%')).toEqual({});
    expect(planIframe(null, '100%', '315')).toEqual({});
  });

  it('非数字同样不推导', () => {
    expect(planIframe(null, 'abc', '315')).toEqual({});
  });

  it('协议相对 + 宽高：两项同时给出', () => {
    expect(planIframe('//player.example.com/x', '720', '1280')).toEqual({
      src: 'https://player.example.com/x',
      aspectRatio: '720 / 1280',
      sandboxSameOrigin: true,
    });
  });

  it('0 或负数不推导', () => {
    expect(planIframe(null, '0', '315')).toEqual({});
    expect(planIframe(null, '-560', '315')).toEqual({});
  });
});

describe('视频平台分享代码不带宽高时补 16:9（实战样本：B 站新版 embed）', () => {
  // 真实样本：B 站分享面板复制出来的 iframe 只有 src，没有 width/height
  const BILI =
    'https://player.bilibili.com/player.html?isOutside=true&aid=117529716462011&bvid=BV1Pnxq6yEov&cid=43181605861&p=1';

  it('B 站无宽高 → 16:9（否则浏览器退化成 300x150，播放器不可用）', () => {
    expect(planIframe(BILI, null, null)).toEqual({
      src: BILI + '&autoplay=0',
      aspectRatio: '16 / 9',
      sandboxSameOrigin: true,
    });
  });

  it('B 站协议相对 + 无宽高 → 同时补 https 与 16:9', () => {
    expect(planIframe('//player.bilibili.com/player.html?bvid=X', null, null)).toEqual({
      src: 'https://player.bilibili.com/player.html?bvid=X&autoplay=0',
      aspectRatio: '16 / 9',
      sandboxSameOrigin: true,
    });
  });

  it('YouTube / Vimeo 同样识别（src 不动，但要补沙箱）', () => {
    expect(planIframe('https://www.youtube.com/embed/abc', null, null)).toEqual({
      aspectRatio: '16 / 9', sandboxSameOrigin: true,
    });
    expect(planIframe('https://player.vimeo.com/video/123', null, null)).toEqual({
      aspectRatio: '16 / 9', sandboxSameOrigin: true,
    });
  });

  it('普通网页 iframe 不擅自改比例（沙箱仍需补齐）', () => {
    expect(planIframe('https://example.com/form', null, null))
      .toEqual({ sandboxSameOrigin: true });
    expect(planIframe('https://map.example.com/embed', null, null))
      .toEqual({ sandboxSameOrigin: true });
  });

  it('视频源若自带宽高，以属性为准而不是 16:9', () => {
    expect(planIframe(BILI, '720', '1280')).toEqual({
      src: BILI + '&autoplay=0',
      aspectRatio: '720 / 1280',
      sandboxSameOrigin: true,
    });
  });
});

describe('已被解析成 app:// 的视频 src 还原为 https（否则黑框）', () => {
  it('app://player.bilibili.com 还原成 https，并保留查询串', () => {
    expect(
      planIframe('app://player.bilibili.com/player.html?isOutside=true&bvid=BV1', null, null),
    ).toEqual({
      src: 'https://player.bilibili.com/player.html?isOutside=true&bvid=BV1&autoplay=0',
      aspectRatio: '16 / 9',
      sandboxSameOrigin: true,
    });
  });

  it('不改 vault 资源与 Obsidian 自身地址', () => {
    expect(planIframe('app://obsidian.md/notes/a.md', null, null)).toEqual({});
    expect(planIframe('app://0b1c2d3e/images/a.png', null, null)).toEqual({});
  });

  it('非视频域名的 app:// 保持原样', () => {
    expect(planIframe('app://example.com/page', null, null)).toEqual({});
  });

  it('已是 https 的 B 站 src 只补 autoplay=0，不改协议', () => {
    expect(planIframe('https://player.bilibili.com/player.html?bvid=X', null, null))
      .toEqual({
        src: 'https://player.bilibili.com/player.html?bvid=X&autoplay=0',
        aspectRatio: '16 / 9',
        sandboxSameOrigin: true,
      });
  });
});

describe('协议相对 URL 会被渲染层判成同源 → sandbox 缺 allow-same-origin', () => {
  const SANDBOX_LACKING = 'allow-forms allow-presentation allow-scripts allow-modals';

  it('协议相对 src 需补 allow-same-origin（否则对方脚本读 cookie 抛 SecurityError）', () => {
    expect(planIframe('//player.bilibili.com/player.html?bvid=X', null, null).sandboxSameOrigin)
      .toBe(true);
  });

  it('外部 https 站点同样补沙箱（实测 YouTube 缺 allow-popups）', () => {
    expect(planIframe('https://www.youtube.com/embed/abc', null, null).sandboxSameOrigin).toBe(true);
    expect(planIframe('https://player.bilibili.com/player.html?bvid=X', null, null).sandboxSameOrigin)
      .toBe(true);
  });

  it('同源与特殊协议不补（不该获得外链权限）', () => {
    expect(planIframe('app://obsidian.md/notes/a.md', null, null).sandboxSameOrigin).toBeUndefined();
    expect(planIframe('data:text/html,x', null, null).sandboxSameOrigin).toBeUndefined();
    expect(planIframe('about:blank', null, null).sandboxSameOrigin).toBeUndefined();
    expect(planIframe('videos/a.mp4', null, null).sandboxSameOrigin).toBeUndefined();
  });

  it('缺的权限一次补齐到 Obsidian 外链那套（含 allow-popups）', () => {
    expect(planSandbox(SANDBOX_LACKING, true)).toBe(
      SANDBOX_LACKING + ' allow-popups allow-same-origin',
    );
  });

  it('补齐全套：不论原来缺几项，最终等于 Obsidian 外链权限集', () => {
    expect(planSandbox('allow-scripts allow-same-origin', true)).toBe(
      'allow-scripts allow-same-origin' +
      ' allow-forms allow-modals allow-popups allow-presentation',
    );
  });

  it('权限已齐全时不改动', () => {
    expect(
      planSandbox(
        'allow-forms allow-modals allow-popups allow-presentation allow-same-origin allow-scripts',
        true,
      ),
    ).toBeUndefined();
  });

  it('没有 sandbox 属性时不动（不受限，无需添加）', () => {
    expect(planSandbox(null, true)).toBeUndefined();
    expect(planSandbox('', true)).toBeUndefined();
  });

  it('未要求时不改动', () => {
    expect(planSandbox(SANDBOX_LACKING, false)).toBeUndefined();
    expect(planSandbox(SANDBOX_LACKING, undefined)).toBeUndefined();
  });
});

describe('B 站播放器默认不自动播放（autoplay 默认 true，需补 autoplay=0）', () => {
  it('无 autoplay 参数 → 补 autoplay=0', () => {
    expect(withAutoplayOff('https://player.bilibili.com/player.html?bvid=X'))
      .toBe('https://player.bilibili.com/player.html?bvid=X&autoplay=0');
  });

  it('完全没有查询串时用 ? 引出', () => {
    expect(withAutoplayOff('https://player.bilibili.com/player.html'))
      .toBe('https://player.bilibili.com/player.html?autoplay=0');
  });

  it('已是 autoplay=0 时幂等', () => {
    const src = 'https://player.bilibili.com/player.html?bvid=X&autoplay=0';
    expect(withAutoplayOff(src)).toBe(src);
  });

  it('作者显式写 autoplay=1 时尊重，不覆盖', () => {
    const src = 'https://player.bilibili.com/player.html?bvid=X&autoplay=1';
    expect(withAutoplayOff(src)).toBe(src);
  });

  it('保留 hash 片段的位置', () => {
    expect(withAutoplayOff('https://player.bilibili.com/player.html?bvid=X#t=30'))
      .toBe('https://player.bilibili.com/player.html?bvid=X&autoplay=0#t=30');
  });

  it('非 B 站地址一律不动（YouTube / 通用网页）', () => {
    const yt = 'https://www.youtube.com/embed/abc';
    const site = 'https://example.com/form';
    expect(withAutoplayOff(yt)).toBe(yt);
    expect(withAutoplayOff(site)).toBe(site);
  });

  it('不误伤仿冒域名', () => {
    const fake = 'https://player.bilibili.com.evil.test/player.html?bvid=X';
    expect(withAutoplayOff(fake)).toBe(fake);
  });
});
