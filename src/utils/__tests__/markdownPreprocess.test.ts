import { describe, it, expect } from 'vitest';
import { preprocessMarkdown } from '../markdownPreprocess';

const FULL_SANDBOX = 'allow-forms allow-modals allow-popups allow-presentation allow-same-origin allow-scripts';

const NARROW = String.fromCharCode(0x2009);

describe('preprocessMarkdown：语法片段不被窄空格污染', () => {
  it('中英混排文件名的嵌入保持原样（回归：曾把 ![[AI笔记]] 改成 ![[AI 笔记]]）', () => {
    const src = '![[AI笔记]]';
    expect(preprocessMarkdown(src)).toBe(src);
  });

  it('数字开头的文件名同样保持原样', () => {
    const src = '![[2024总结]]';
    expect(preprocessMarkdown(src)).toBe(src);
  });

  it('带锚点的嵌入保持原样（文件名与锚点都不能被改）', () => {
    const src = '![[AI笔记#第二节]]';
    expect(preprocessMarkdown(src)).toBe(src);
  });

  it('iframe 属性内不得插入窄空格（URL 中的中英交界必须保留）', () => {
    // URL 中刻意带中英交界（AI视频）：旧实现会改成 AI 视频，使资源加载失败
    const src =
      '<iframe src="https://player.example.com/v?title=AI视频&lang=zh" width="560" height="315"></iframe>';
    const out = preprocessMarkdown(src);
    expect(out).toContain('title=AI视频');
    expect(out).not.toContain(NARROW);
    expect(out).toContain('width="560"');
    expect(out).toContain('height="315"');
  });

  it('markdown 链接的 URL 内中文不被改写', () => {
    const src = '[链接](https://example.com/我的页面)';
    expect(preprocessMarkdown(src)).toBe(src);
  });

  it('行内代码与围栏代码块内容不被改写', () => {
    expect(preprocessMarkdown('`AI笔记`')).toBe('`AI笔记`');
    expect(preprocessMarkdown('```\nconst 甲=1;\n```')).toBe('```\nconst 甲=1;\n```');
  });
});

describe('preprocessMarkdown：窄空格功能本身仍然生效', () => {
  it('正文中的中英交界处插入窄空格', () => {
    const out = preprocessMarkdown('使用Obsidian写作');
    expect(out).toContain(NARROW);
    expect(out).toBe(`使用${NARROW}Obsidian${NARROW}写作`);
  });

  it('纯中文不带窄空格', () => {
    const src = '这是一段纯中文';
    expect(preprocessMarkdown(src)).toBe(src);
  });

  it('语法片段之外的正文仍会被处理（保护不等于整篇跳过）', () => {
    const out = preprocessMarkdown('看AI笔记里的[[AI笔记]]内容');
    // 正文两处中英交界被处理，wikilink 内部保持原样
    expect(out).toContain('[[AI笔记]]');
    expect(out).toContain(`看${NARROW}AI`);
    expect(out).toContain(`内容`);
  });
});

describe('B 站播放器：补 https 且默认不自动播放', () => {
  const BILI =
    '<iframe src="//player.bilibili.com/player.html?isOutside=true&bvid=BV1RaCczHE3r&cid=44277106293&p=1" scrolling="no"></iframe>';

  it('双引号 src 补成 https 并补 autoplay=0', () => {
    expect(preprocessMarkdown(BILI)).toContain(
      'src="https://player.bilibili.com/player.html?isOutside=true&bvid=BV1RaCczHE3r&cid=44277106293&p=1&autoplay=0"',
    );
  });

  it('单引号 src 同样补 https 与 autoplay=0', () => {
    expect(preprocessMarkdown("<iframe src='//player.bilibili.com/p.html'></iframe>"))
      .toContain("src='https://player.bilibili.com/p.html?autoplay=0'");
  });

  it('无引号 src 同样补 https 与 autoplay=0', () => {
    expect(preprocessMarkdown('<iframe src=//player.bilibili.com/p.html></iframe>'))
      .toContain('src=https://player.bilibili.com/p.html?autoplay=0');
  });

  it('已带 https 的地址只补 autoplay=0，不重复加协议', () => {
    const out = preprocessMarkdown('<iframe src="https://player.bilibili.com/p.html"></iframe>');
    expect(out).toContain('src="https://player.bilibili.com/p.html?autoplay=0"');
    expect(out).not.toContain('https://https://');
  });

  it('作者显式 autoplay=1 时尊重，不覆盖', () => {
    const src = '<iframe src="https://player.bilibili.com/p.html?autoplay=1"></iframe>';
    const out = preprocessMarkdown(src);
    expect(out).toContain('src="https://player.bilibili.com/p.html?autoplay=1"');
    expect(out).not.toContain('autoplay=0');
  });

  it('全链路之后正文里仍保留 iframe（不是占位卡）', () => {
    const out = preprocessMarkdown(BILI);
    expect(out).toContain('<iframe');
    expect(out).not.toContain('data-bm-src');
  });

  it('代码块里的 iframe 示例不被改写', () => {
    const md = '```html\n<iframe src="//player.bilibili.com/p.html"></iframe>\n```';
    expect(preprocessMarkdown(md)).toContain('src="//player.bilibili.com/p.html"');
  });
});

describe('非 B 站 iframe 仍做协议相对 URL 规范化', () => {
  it('双引号 src 补成 https', () => {
    expect(preprocessMarkdown('<iframe src="//example.com/embed"></iframe>'))
      .toContain('src="https://example.com/embed"');
  });

  it('单引号与无引号 src 同样补成 https', () => {
    expect(preprocessMarkdown("<iframe src='//example.com/e'></iframe>"))
      .toContain("src='https://example.com/e'");
    expect(preprocessMarkdown('<iframe src=//example.com/e></iframe>'))
      .toContain('src=https://example.com/e');
  });

  it('已带协议的 src 不改写（只补沙箱）', () => {
    const out = preprocessMarkdown('<iframe src="https://example.com/embed"></iframe>');
    expect(out).toContain('src="https://example.com/embed"');
    expect(out).toContain('sandbox="' + FULL_SANDBOX + '"');
  });

  it('非 iframe 标签不受影响', () => {
    const src = '<img src="//cdn.example.com/a.png">';
    expect(preprocessMarkdown(src)).toBe(src);
  });
});

describe('外链 iframe 在渲染前写入 sandbox', () => {
  it('YouTube（作者没写 sandbox）→ 补全套，含 allow-popups', () => {
    const md = '<iframe width="560" height="315" src="https://www.youtube.com/embed/bISFiP4P_hQ" title="YouTube" allowfullscreen></iframe>';
    const out = preprocessMarkdown(md);
    expect(out).toContain('sandbox="' + FULL_SANDBOX + '"');
    expect(out).toContain('src="https://www.youtube.com/embed/bISFiP4P_hQ"');
    expect(out).toContain('allowfullscreen');
  });

  it('B 站（协议相对）→ 补 https + autoplay=0 + 全套 sandbox', () => {
    const out = preprocessMarkdown('<iframe src="//player.bilibili.com/player.html?bvid=X"></iframe>');
    expect(out).toContain('src="https://player.bilibili.com/player.html?bvid=X&autoplay=0"');
    expect(out).toContain('sandbox="' + FULL_SANDBOX + '"');
  });

  it('作者已写宽松 sandbox 但漏 popups → 只补一项', () => {
    const out = preprocessMarkdown('<iframe src="https://www.youtube.com/embed/abc" sandbox="allow-scripts allow-same-origin"></iframe>');
    expect(out).toContain('sandbox="allow-scripts allow-same-origin allow-popups"');
  });

  it('作者刻意锁死（空 sandbox）→ 尊重，不放开', () => {
    const md = '<iframe src="https://example.com/x" sandbox=""></iframe>';
    expect(preprocessMarkdown(md)).toBe(md);
  });

  it('作者写了 allow-popups 时不重复添加', () => {
    const md = '<iframe src="https://example.com/x" sandbox="allow-popups allow-scripts"></iframe>';
    expect(preprocessMarkdown(md)).toBe(md);
  });

  it('同源 app:// iframe 不补沙箱', () => {
    const md = '<iframe src="app://obsidian.md/x"></iframe>';
    expect(preprocessMarkdown(md)).toBe(md);
  });

  it('自闭合标签也能正确插入属性', () => {
    const out = preprocessMarkdown('<iframe src="https://example.com/x" />');
    expect(out).toContain('sandbox="' + FULL_SANDBOX + '"');
    expect(out.trimEnd().endsWith('/>')).toBe(true);
  });

  it('代码块里的示例完全不动', () => {
    const md = '```html\n<iframe src="https://www.youtube.com/embed/abc"></iframe>\n```';
    expect(preprocessMarkdown(md)).not.toContain('sandbox=');
  });
});
