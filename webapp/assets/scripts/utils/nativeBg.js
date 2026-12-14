/**
 * nativeBg — 「显示原色」：彻底关掉我们画的那层整个背景。
 *
 * 背景不是一层「光影」，而是一整片主题渐变：base.css 的 :host::after 用
 * --bg-gradient-* 画满屏，:host 再铺 --surface-solid 实底，画中卷工作台再画一遍。
 * 之前用 body.native-bg + :host(.native-bg) 选择器链，依赖 Shadow DOM 的
 * class 镜像，链路长、易失效（表现为「点了只关一层 / 没反应」）。
 *
 * 这里改成最直接、不依赖任何选择器镜像的做法：
 *   把 --bg-gradient-start/mid1/mid2/end 四个变量本身设为 transparent，
 *   --surface-solid 也设为 transparent —— 所有消费这些变量的地方一次性全变透明，
 *   iframe 真正无背景，露出底色。setGlobalCssVar 同时写 shadow host 与 <html>，
 *   是本项目既有的、经过验证的「正确根」写变量机制。
 *
 * 关闭时用 removeProperty，让变量回到 variables.css 的主题值。
 */
import { setGlobalCssVar, getCssVarRoot } from './domRef.js';

const VARS = [
    '--bg-gradient-start',
    '--bg-gradient-mid1',
    '--bg-gradient-mid2',
    '--bg-gradient-end',
    '--surface-solid',
];

/** on=true：关掉整个背景（变量设为 transparent，各层渐变一起消失） */
export function setNativeBg(on) {
    for (const name of VARS) {
        if (on) {
            setGlobalCssVar(name, 'transparent');
        } else {
            const root = getCssVarRoot();
            if (root && typeof root.style.removeProperty === 'function') {
                root.style.removeProperty(name);
            }
        }
    }
    // 保留 body class 供 CSS 里 :host(.native-bg) 的兜底规则与按钮态同步使用
    if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('native-bg', !!on);
        document.documentElement.classList.toggle('native-bg', !!on);
        syncModuleBackdrop(on);
    }
}

/**
 * 模块视图（module.html）无 Shadow DOM：:host(.native-bg) 规则不匹配，
 * 且博客/资料模块把整屏背景画在 .bm-wrap.bm-fx-on::before 的硬编码渐变上，
 * 不走 --bg-gradient-* 变量（tea 没有这层，所以 tea 本就能被关）。
 * 这里注入一条 static 样式，只在 nativeBg 开启时隐藏那层伪元素背景，
 * 让模块视图和 tea 一样露出 Obsidian 底色。幂等，on/off 切换只改 disabled。
 */
let moduleBackdropStyle = null;
function syncModuleBackdrop(on) {
    if (typeof document === 'undefined') return;
    if (!moduleBackdropStyle) {
        const style = document.createElement('style');
        style.id = 'bamboo-native-bg-module';
        style.textContent = 'html.native-bg .bm-wrap.bm-fx-on::before{display:none}';
        (document.head || document.documentElement).appendChild(style);
        moduleBackdropStyle = style;
    }
    moduleBackdropStyle.disabled = !on;
}

/** 读取当前是否已关背景 */
export function isNativeBg() {
    return typeof document !== 'undefined' && !!document.body &&
        document.body.classList.contains('native-bg');
}
