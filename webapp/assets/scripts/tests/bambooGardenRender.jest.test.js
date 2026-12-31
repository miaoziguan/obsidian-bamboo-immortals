const fs = require('fs');
const path = require('path');
const { loadModule } = require('./__helpers__/testUtils.js');

/**
 * 竹林主题渲染成本回归锁（「一键全屏 / 侧栏展开卡顿」根因修复）。
 *
 * 背景（实测）：侧栏展开时，复盘面板 iframe 要从 display:none 恢复，主题特效区
 * （#themeEffectSection，~1500 节点）会被整棵重新布局+绘制+建无障碍树：
 *   · 暗色下 66 根竹 + 数百片竹叶每个元素都带 filter: drop-shadow → 600+ 个滤镜元素，
 *     展开时集中栅格化，单次卡顿 487~651ms；去掉后降到 ~100~250ms。
 *   · 每根竹的竹节是 9~15 个绝对定位 div，66 根合计 ≈700 节点，纯为画几道横杠。
 *
 * 本测试锁定两点修复：
 *   ① 竹节改由 .bamboo-inner::before 的重复线性渐变绘制（节距经 --node-gap 传入）；
 *   ② 暗色下竹身/竹叶/落叶不再用逐元素 filter: drop-shadow，改用 box-shadow 近似发光。
 */

const CSS = fs.readFileSync(path.join(__dirname, '..', '..', 'styles', 'bamboo-garden.css'), 'utf8');
const JS = fs.readFileSync(path.join(__dirname, '..', 'modules', 'bamboo-garden.js'), 'utf8');

function block(selectorPart) {
    const i = CSS.indexOf(selectorPart);
    if (i < 0) return '';
    const start = CSS.indexOf('{', i);
    const end = CSS.indexOf('}', start);
    return CSS.slice(start + 1, end);
}

describe('竹林主题渲染成本：竹节渐变 + 去逐元素滤镜', () => {
    test('竹节用一条 ::before 重复线性渐变绘制，节距走 --node-gap', () => {
        expect(CSS).toMatch(/\.bamboo-inner::before\s*\{/);
        const b = block('.bamboo-inner::before');
        expect(b).toMatch(/repeating-linear-gradient\(/);
        expect(b).toMatch(/var\(--node-gap/);
        expect(b).toMatch(/hsla\(calc\(var\(--accent-hue\) \+ -9\), 26%, 26%, 0\.2\)/);
    });

    test('JS 不再逐节生成竹节 div；createBambooStalks 输出 --node-gap（节距 = 高/(节数+1)）', () => {
        expect(JS).not.toMatch(/createBambooNodes/);
        expect(JS).toMatch(/--node-gap:\s*\$\{num\(nodeGap\)\}px/);
        expect(JS).toMatch(/const nodeGap = height \/ \(nodeCount \+ 1\)/);

        // 真实跑一遍生成：竹节 div 消失，--node-gap 出现在每根竹身上
        const { BambooGarden } = loadModule('modules/bamboo-garden.js', ['BambooGarden'], {
            byId: () => null,
            getStyleMount: () => document.head,
            num: (x) => x,
        });
        const html = BambooGarden.createBambooStalks(4, 448, 608, 2, 0.28, true);
        expect(html).toMatch(/--node-gap:\s*[\d.]+px/);
        // 旧的竹节样式 div 必须消失（原先每节一个：left:-1px; right:-1px; top:Npx; height:3px）
        expect(html).not.toMatch(/left: -1px; right: -1px; top: [\d.]+px; height: 3px/);
        // 竹叶仍在（视觉不变）
        expect(html).toMatch(/bamboo-leaf-tip/);
    });

    test('暗色竹身/竹叶/落叶不再用逐元素 drop-shadow 滤镜，改用 box-shadow 发光', () => {
        // 三处逐元素 drop-shadow 必须消失（66 根竹 × (竹身 + 6~12 片叶) 的滤镜栅格化是展开卡顿主因）
        expect(CSS).not.toMatch(/drop-shadow\(\s*0 0 10px/);
        expect(CSS).not.toMatch(/drop-shadow\(\s*0 0 5px/);
        // 竹身：原有 box-shadow 光晕保留，且不得带 filter
        const stalk = block(':host(.dark) .bamboo-stalk');
        expect(stalk).toMatch(/box-shadow:/);
        expect(stalk).not.toMatch(/filter:/);
        // 竹叶：以 box-shadow 近似发光
        const leaf = block(':host(.dark) .bamboo-leaf-tip');
        expect(leaf).toMatch(/box-shadow:\s*0 0 5px/);
        expect(leaf).not.toMatch(/filter:/);
        // 落叶同理
        const drifting = block(':host(.dark) .drifting-leaf');
        expect(drifting).toMatch(/box-shadow:\s*0 0 8px/);
        expect(drifting).not.toMatch(/filter:/);
    });
});
