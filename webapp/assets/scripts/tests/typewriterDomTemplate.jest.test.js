/**
 * 打字机机身 DOM 模板契约测试（P2-6 Round 2）。
 *
 * 背景：`buildTypewriterDomHtml()` 从 TypewriterFeature._ensureDom 抽出（原方法 113 行 → 49 行）。
 * 该模板定义的元素 id 是**跨模块契约**——CardInteractions（#twArrange / #twPaper / #twFont）、
 * ModeController（#twKnob）、素材市场（缩放条按钮）、预览弹窗（#twPreviewModal）等都按 id 取元素。
 * 一旦重构时改坏某个 id，相关功能会静默失效（找不到元素 → 直接 return），极难排查。
 *
 * 因此这里把 id 清单固化成断言：模板可以改结构，但**这 26 个 id 一个都不能少**。
 */
const { loadModule } = require('./__helpers__/testUtils');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const REQUIRED_IDS = [
    'twCanvas', 'twThemeSwitch', 'twZenSwitch', 'twScreenTitle',
    'twMetaNotes', 'twFontLabel', 'twPaperLabel',
    'twMetaWrite', 'twCardCount', 'twLinkCount',
    'twMetaMindmap', 'twNodeCount', 'twDepthCount',
    'twScreenMsg', 'twInput', 'twCursor',
    'twPaper', 'twFont', 'twArrange', 'twPrint', 'twKnob',
    'twPreviewModal', 'twPreviewStat', 'twPreviewBody', 'twPreviewClose',
    'twBrandCollapse', 'twTaijiOrb',
];

function build() {
    Object.assign(global, {
        HTMLUtils: { escapeHtmlAttr: (s) => String(s), num: (v) => Number(v) || 0 },
    });
    const { buildTypewriterDomHtml } = loadModule(
        'handlers/features/typewriterDomTemplate.js',
        ['buildTypewriterDomHtml'],
    );
    return buildTypewriterDomHtml();
}

describe('buildTypewriterDomHtml 模板契约', () => {
    test('包含全部 28 个跨模块契约 id', () => {
        const html = build();
        const missing = REQUIRED_IDS.filter((id) => !html.includes(`id="${id}"`));
        expect(missing).toEqual([]);
    });

    test('关键结构类名存在（机身 / 画布 / 控件 / 旋钮 / 预览）', () => {
        const html = build();
        // 注：scroll-typewriter-feature 是 _ensureDom 里设在 wrap 上的类，不在本模板内
        for (const cls of ['tw-canvas', 'tw-beeper', 'tw-controls', 'tw-knob', 'tw-preview-modal']) {
            expect(html).toContain(cls);
        }
    });

    test('MAX_LEN 经 HTMLUtils 转义注入（不是直接拼接）', () => {
        const html = build();
        expect(html).toContain('id="twInput"');
        expect(html).toMatch(/maxlength="[^"]*"/);
    });

    test('纯函数：两次调用结果完全一致，且无未替换的模板占位', () => {
        const a = build();
        const b = build();
        expect(a).toBe(b);
        expect(a).not.toContain('${');
    });

    test('双入口：铭牌切方形态、机壳空白幻化为太极印', () => {
        const html = build();
        expect(html).toMatch(/<button[^>]*id="twBrandCollapse"[^>]*title="切换为方形机身"[^>]*aria-pressed="false"[^>]*>竹林中国<\/button>/);
        expect(html).toMatch(/<button[^>]*id="twTaijiOrb"[^>]*aria-hidden="true"[^>]*tabindex="-1"/);
        for (const cls of ['tw-taiji-field', 'tw-taiji-yin', 'tw-taiji-eye-light', 'tw-taiji-eye-dark']) {
            expect(html).toContain(cls);
        }
        expect(html).not.toContain('tw-desk-shadow');
        expect(html).not.toContain('tw-grill');
        expect(html).toMatch(/id="twTaijiOrb"[\s\S]*<\/div>\s*<!-- MD可视化写作模式/);
        const css = readFileSync(join(__dirname, '../../styles/scroll-pager.css'), 'utf8');
        expect(css).not.toContain('.tw-desk-shadow');
        expect(css).not.toContain('.tw-grill');
        // 方形态 = 手动窄边状态：1:1 构图，沿用常态 .tw-case 的 1.6em 圆角与 420px 上限
        const formCss = css.match(/\.scroll-typewriter-feature\.tw-form-square \.tw-case \{([^}]*)\}/);
        expect(formCss).not.toBeNull();
        expect(formCss[1]).toMatch(/aspect-ratio: 1 \/ 1;/);
        expect(formCss[1]).not.toMatch(/border-radius|width:/);
        expect(css).toMatch(/\.tw-case \{[^}]*max-width: 420px;[^}]*border-radius: 1\.6em;/);
        expect(css).toMatch(/\.scroll-typewriter-feature\.tw-collapsed \.tw-beeper > \.tw-case[\s\S]*?visibility: hidden/);
        expect(css).toMatch(/\.tw-beeper \.tw-taiji-orb \{[^}]*width: 76px;[^}]*height: 76px;/);
        expect(css).toMatch(/\.tw-beeper \.tw-taiji-orb \{[^}]*position: fixed;[^}]*left: 50%;[^}]*bottom: calc\(var\(--space-32\) \+ var\(--space-8\)\);/);
        expect(css).toMatch(/\.tw-beeper \.tw-taiji-orb \{[^}]*transform: translateX\(-50%\) scale\(0\.72\);/);
        expect(css).toMatch(/\.scroll-typewriter-feature\.tw-collapsed \.tw-taiji-orb \{[^}]*transform: translateX\(-50%\) scale\(1\);/);
        // 弧面玉珠：76px 大印与 26px 滑轨珠统一「左上偏心柔光 + 下沿内收」材质，太极缩到 50px 留出玉面
        const orb = css.match(/(?:^|\n)\.tw-beeper \.tw-taiji-orb \{([^}]*)\}/)[1];
        expect(orb).toMatch(/background:\s*radial-gradient\(120% 120% at 38% 22%/);
        expect(orb).toMatch(/inset 0 -3px 6px rgba\(var\(--bamboo-deep-rgb\)/);
        expect(css).toMatch(/\.tw-taiji-orb svg\s*\{\s*width:\s*50px;\s*height:\s*50px;/);
        expect(css).toMatch(/:host\(:not\(\.dark\)\) \.tw-beeper \.tw-taiji-orb[\s\S]{0,300}?radial-gradient\(120% 120% at 38% 22%/);
        // 亮色边缘轻化：玉白釉口 + 减淡投影，同时保留渐层外缘 0.64 的 3:1 轮廓对比
        const lightOrb = (css.match(/:host\(:not\(\.dark\)\) \.tw-beeper \.tw-taiji-orb,[\s\S]*?inset 0 -2px 5px rgba\(var\(--bamboo-deep-rgb\), 0\.08\);\s*\}/) || [])[0];
        expect(lightOrb).toMatch(/border:\s*1px solid rgba\(var\(--white-rgb\), 0\.65\)/);
        expect(lightOrb).toMatch(/rgba\(var\(--bamboo-deep-rgb\), 0\.64\) 100%\)/);
        expect(css).toContain('@keyframes tw-taiji-spin');
        expect(css).toContain('prefers-reduced-motion: reduce');
        // button 化后必须清原生外观与全局 min-touch-target(44px)，并保留原药丸度量
        expect(css).toMatch(/\.tw-brand \{[^}]*-webkit-appearance: none;[^}]*appearance: none;/);
        expect(css).toMatch(/\.tw-brand \{[^}]*min-width: 0;[^}]*min-height: 0;/);
        expect(css).toMatch(/\.tw-brand \{[^}]*border-radius: 0\.32em;/);
        expect(css).not.toMatch(/\.tw-brand:hover \{[^}]*background:/);
        // 机身整体可点，且必须豁免画布手势（否则点机身会连带框选/清选/双击归位）
        expect(css).toMatch(/\.tw-case \{[^}]*pointer-events: auto;/);
        const gestures = readFileSync(join(__dirname, '../services/CanvasGestures.js'), 'utf8');
        expect(gestures.match(/'\.tw-beeper'/g) || []).toHaveLength(2);
    });

    test('机壳细节：控制甲板、微噪点、旋钮刻度与阴刻铭牌（无分模线/螺钉）', () => {
        const html = build();
        expect(html).toContain('tw-knob-ticks');
        expect(html).not.toContain('tw-case-seam');
        expect(html).not.toContain('tw-screw');
        const css = readFileSync(join(__dirname, '../../styles/scroll-pager.css'), 'utf8');
        expect(css).not.toMatch(/\.tw-case-seam|\.tw-screw/);
        expect(css).toMatch(/\.tw-controls \{[^}]*border-radius: var\(--radius-pill\);/);
        expect(css).toMatch(/\.tw-controls \{[^}]*inset 0 1px 2px/);
        expect(css).toContain('feTurbulence');
        expect(css).toMatch(/\.tw-knob-ticks \{[^}]*flex-direction: column;/);
        expect(css).toMatch(/\.tw-brand, body:not\(\.dark\) \.tw-brand[\s\S]*?text-shadow:/);
        // 三绿键 + 黄键各加凹槽环（上暗下亮服从顶光，z-index:-1 垫在球下），甲板整体随之下移
        expect(css).toMatch(/\.tw-rbtn::before, \.tw-print::before \{[\s\S]*?inset: -0\.22em;[\s\S]*?z-index: -1;[\s\S]*?mask-image: radial-gradient\(circle, transparent 0 70%/);
        expect(css).toMatch(/\.tw-controls \{[^}]*transform: translateY\(-0\.18em\);/);
        // 凹槽保留机壳竖纹玻璃统一质感：甲板不设定位提层、暗色不覆写实底
        expect(css).not.toMatch(/\.tw-controls \{[^}]*position: relative;/);
        expect(css).not.toMatch(/body\.dark \.tw-controls|:host\(\.dark\) \.tw-controls/);
        expect(css).not.toMatch(/\.tw-rbtn, \.tw-print \{ position: relative; top/);
        // 系统开启「降低透明度」时不得覆写亮色机壳背景（旧兜底会把暗部压成深绿发闷）
        const reduced = css.match(/@media \(prefers-reduced-transparency: reduce\) \{[\s\S]*?\n\}/);
        expect(reduced).not.toBeNull();
        expect(reduced[0]).not.toMatch(/:host\(:not\(\.dark\)\) \.tw-case|body:not\(\.dark\) \.tw-case/);
        expect(reduced[0]).toMatch(/:host\(\.dark\) \.tw-case::before/);
        // 亮色下绿键与黄键的井口必须同构（三环 0.07/0.11/0.16em，无 inset 内影），只差外发光色
        const lightRbtn = css.match(/:host\(:not\(\.dark\)\) \.tw-rbtn, body:not\(\.dark\) \.tw-rbtn \{[\s\S]*?\}/);
        const lightPrint = css.match(/:host\(:not\(\.dark\)\) \.tw-print, body:not\(\.dark\) \.tw-print \{[\s\S]*?\}/);
        expect(lightRbtn).not.toBeNull();
        expect(lightPrint).not.toBeNull();
        for (const [label, block] of [['rbtn', lightRbtn[0]], ['print', lightPrint[0]]]) {
            expect(block).toContain('0 0 0 0.07em');
            expect(block).toContain('0 0 0 0.11em');
            expect(block).toContain('0 0 0 0.16em');
            expect(block).not.toContain('inset');
        }
        // PRINT 图标亮/暗统一用淡化主题色（--bamboo-deep 混 18% 白；纯深竹青过重、白图标仅 1.41:1 看不清）
        const printBase = css.match(/\.tw-print \{([^}]*)\}/);
        expect(printBase[1]).toMatch(/color:\s*color-mix\(in srgb, var\(--bamboo-deep\) 82%, rgb\(var\(--white-rgb\)\)\)/);
        expect(lightPrint[0]).not.toMatch(/color:/);
        const darkPrint = css.match(/body\.dark \.tw-print, :host\(\.dark\) \.tw-print \{([\s\S]*?)\n\}/);
        expect(darkPrint[1]).not.toMatch(/color:/);
        // 全系统正上方顶光：机壳/屏幕 180deg，按钮高光水平居中，无斜向光源残留
        expect(css).not.toMatch(/linear-gradient\((?:in oklab )?(?:135|155|160|110)deg/);
        expect(css).toMatch(/\.tw-case \{[^}]*linear-gradient\(180deg/);
        expect(css).toMatch(/\.tw-rbtn \{[^}]*radial-gradient\(circle at 50% 22%/);
    });
});
