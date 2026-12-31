import { byId, getStyleMount } from '../utils/domRef.js';
import { HTMLUtils } from '../utils/htmlUtils.js';

/**
 * 移动端（触摸且无 hover 的设备）检测：用于把满血动效竹林降级为静态绘制。
 * 用媒体查询而非 bridge 时序标志，避免初始化早于 __bambooIsMobile 赋值而漏判。
 * 桌面（fine pointer + hover）不会命中，故桌面特效完全不变。
 */
const _isMobileEnv = () => {
  try {
    if (window.__bambooIsMobile === true) return true;
    if (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse) and (hover: none)').matches
    )
      return true;
  } catch (e) {}
  return false;
};

export const BambooGarden = {
    container: null,
    _leafIntervalId: null,
    _leafCount: 0,
    _MAX_LEAVES: 15,
    _isPageVisible: true,
    _visibilityHandler: null,
    // 飘落竹叶对象池：复用固定数量的 DOM 节点，避免反复创建/销毁导致的重排与 GC
    _leafPool: [],
    _leafPoolInit: false,
    _initialized: false,

    /**
     * 按当前布局模式重渲染诗词卡（切换纵向/横向/看板时调用）。
     * 原因：布局切换只改 CSS 类名、不重建诗词 DOM，否则看板里会残留进看板前
     * 渲染的 horizontal 模板（带「——」、无 meta 容器），导致破折号删不掉、
     * 作者无法绝对定位贴底。这里就地替换 .bamboo-poem-strip 节点。
     */
    rerenderPoem() {
        try {
            const strip = document.querySelector('#themeEffectSection .bamboo-poem-strip');
            if (!strip || typeof BambooPoem === 'undefined') return;
            // 横向模式已移除：诗词区只在看板下显示（纵向时 strip 是 display:none）。
            // 非看板直接返回，避免退出看板时白重建一次隐藏节点。
            if (!(typeof LayoutMode !== 'undefined' && LayoutMode.isKanban && LayoutMode.isKanban())) return;
            const mode = 'kanban';
            // 幂等：已是目标模式则直接返回。切换布局时 _enter 会手动调用一次、
            // sectionsContainer 的 class 变化又会经 MutationObserver 再调一次，
            // 没有这层判断就会把诗词卡 DOM 重建两遍（切换卡顿来源之一）。
            if (strip.getAttribute('data-poem-mode') === mode) return;
            const tmp = document.createElement('div');
            tmp.innerHTML = BambooPoem.render(mode);
            const next = tmp.querySelector('.bamboo-poem-strip');
            if (next) {
                next.setAttribute('data-poem-mode', mode);
                strip.replaceWith(next);
            }
        } catch (e) {
            console.warn('[BambooGarden] rerenderPoem failed', e);
        }
    },

    render() {
        return `
            <div class="bamboo-garden-container" id="bambooGardenContainer" role="region">
                <div class="moon"></div>
                <div class="mist-layer-1"></div>
                <div class="mist-layer-2"></div>
                <div class="mist-layer-3"></div>
                <div class="distant-mountains" id="distantMountains">
                    <div class="mountain-layer mountain-3"></div>
                    <div class="mountain-layer mountain-2"></div>
                    <div class="mountain-layer mountain-1"></div>
                    <div class="mountain-mist"></div>
                </div>
                <div class="boat-container">
                    <div class="boat"></div>
                </div>
                <div class="bamboo-forest" id="bambooForest">
                    <div class="bamboo-layer bamboo-far" id="farBamboo"></div>
                    <div class="bamboo-layer bamboo-mid" id="midBamboo"></div>
                    <div class="bamboo-layer bamboo-near" id="nearBamboo"></div>
                </div>
                <div class="forest-floor"></div>
                <div class="foreground-haze"></div>
                <div id="leafContainer"></div>
            </div>
        `;
    },

    init() {
        // 防止重复初始化（主题切换时会先 destroy 再 init）
        if (this._initialized) this.destroy();
        this._initialized = true;

        this.createBambooForest();
        // 移动端：用纯 CSS 落叶（3 片，无 JS setInterval / 无强制重排）；桌面走 JS 对象池
        if (_isMobileEnv()) this._createMobileDriftLeaves();
        else this.startLeafAnimation();
        this._setupVisibilityGuard();
        this._initPerfHud();
        // 初始即按当前明暗模式应用大背景（避免依赖 CSS :host(.dark) 在个别 webview 下未命中）
        this.updateTheme();
        // 明暗切换由 ThemeEffects 统一观察者驱动（合并 observer，避免重复监听 documentElement.class）

        // 看板布局只改 CSS 类名、不重建诗词 DOM，会导致看板里残留进看板前的
        // horizontal 模板（带「——」、无 meta 容器）。监听 sectionsContainer 的
        // class 变化：一旦切到 kanban-layout 就按看板模板重渲染诗词卡。
        this._observeLayoutChange();
    },

    _observeLayoutChange() {
        const sc = byId('sectionsContainer');
        if (!sc || typeof MutationObserver === 'undefined') return;
        if (this._layoutObserver) this._layoutObserver.disconnect();
        this._layoutObserver = new MutationObserver(() => {
            if (sc.classList.contains('kanban-layout')) this.rerenderPoem();
        });
        this._layoutObserver.observe(sc, { attributes: true, attributeFilter: ['class'] });
        // 初始即处于看板也渲染一次
        if (sc.classList.contains('kanban-layout')) this.rerenderPoem();
    },

    /**
     * 调试 HUD：桌面按 P 键、触屏长按约 0.7 秒 切换。显示实时 FPS 与 DOM 节点数，
     * 用于真机验证性能修复（如移动端动效降级）是否生效。
     * 注：日复盘跑在 data: iframe 内，URL query 不可达，且平板无键盘无法按 P，
     * 故同时提供长按触发（手指不移动并持续按住即呼出/收起）。仅在用户主动触发时挂载，零运行时成本。
     */
    _initPerfHud() {
        try {
            const self = this;
            const toggle = () => {
                const existing = byId('__perfHud');
                if (existing) {
                    existing.remove();
                    // 关闭 HUD：必须停掉 rAF 循环，否则循环在 detached 节点上永久空转
                    if (self._perfHudRaf) { cancelAnimationFrame(self._perfHudRaf); self._perfHudRaf = 0; }
                    return;
                }
                const box = document.createElement('div');
                box.id = '__perfHud';
                box.style.cssText =
                    'position:fixed;right:8px;bottom:8px;z-index:2147483647;background:rgba(0,0,0,.8);' +
                    'color:#3f6;font:12px/1.45 monospace;padding:6px 9px;border-radius:6px;pointer-events:none;white-space:pre';
                (document.body || document.documentElement).appendChild(box);
                let frames = 0, last = performance.now();
                const loop = (t) => {
                    frames++;
                    if (t - last >= 1000) {
                        const fps = Math.round((frames * 1000) / (t - last));
                        frames = 0; last = t;
                        const n = document.getElementsByTagName('*').length;
                        box.textContent = `FPS ${fps}\nDOM ${n}\nmobile ${_isMobileEnv() ? 'Y' : 'N'}`;
                    }
                    self._perfHudRaf = requestAnimationFrame(loop);
                };
                self._perfHudRaf = requestAnimationFrame(loop);
            };
            // 桌面（有键盘）：按 P 键切换
            const onKey = (e) => {
                if (e.key && e.key.toLowerCase() === 'p') toggle();
            };
            // 触屏设备（平板/手机无键盘，P 键不可达）：长按约 0.7 秒呼出/收起
            let lpTimer = null, lpStart = null;
            const onTouchStart = (e) => {
                if (!e.touches || !e.touches[0]) return;
                lpStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
                lpTimer = setTimeout(toggle, 700);
            };
            const onTouchMove = (e) => {
                if (lpTimer && lpStart && e.touches && e.touches[0]) {
                    const dx = e.touches[0].clientX - lpStart.x;
                    const dy = e.touches[0].clientY - lpStart.y;
                    if (Math.hypot(dx, dy) > 12) { clearTimeout(lpTimer); lpTimer = null; }
                }
            };
            const onTouchEnd = () => {
                if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
                lpStart = null;
            };
            // 长按时不弹出系统右键菜单
            const onContext = (e) => { if (lpStart) e.preventDefault(); };
            // 保存引用：destroy() 必须逐一移除，否则每次主题切换都会累加一批 document 级监听（泄漏）
            this._perfHudHandlers = { onKey, onTouchStart, onTouchMove, onTouchEnd, onContext };
            document.addEventListener('keydown', onKey);
            document.addEventListener('touchstart', onTouchStart, { passive: true });
            document.addEventListener('touchmove', onTouchMove, { passive: true });
            document.addEventListener('touchend', onTouchEnd);
            document.addEventListener('contextmenu', onContext);
        } catch (e) {}
    },

    _setupVisibilityGuard() {        // 移除旧的监听器（如果存在）
        if (this._visibilityHandler) {
            document.removeEventListener('visibilitychange', this._visibilityHandler);
        }
        this._visibilityHandler = () => {
            this._isPageVisible = !document.hidden;
            if (this._isPageVisible) {
                this.startLeafAnimation();
            } else {
                this.stopLeafAnimation();
            }
        };
        document.addEventListener('visibilitychange', this._visibilityHandler);
    },

    stopLeafAnimation() {
        if (this._leafIntervalId) {
            clearInterval(this._leafIntervalId);
            this._leafIntervalId = null;
        }
    },

    destroy() {
        this.stopLeafAnimation();
        const container = byId('leafContainer');
        if (container) container.innerHTML = '';
        this._leafCount = 0;
        this._initialized = false;

        // 清空对象池（DOM 已随 innerHTML 清空，同步重置池状态以便重建）
        this._leafPool = [];
        this._leafPoolInit = false;

        // 移除 visibilitychange 监听器
        if (this._visibilityHandler) {
            document.removeEventListener('visibilitychange', this._visibilityHandler);
            this._visibilityHandler = null;
        }

        // 移除调试 HUD 的 document 级监听（每次 init 都会重新挂一批，不移除会随主题切换累加）
        if (this._perfHudHandlers) {
            const h = this._perfHudHandlers;
            document.removeEventListener('keydown', h.onKey);
            document.removeEventListener('touchstart', h.onTouchStart);
            document.removeEventListener('touchmove', h.onTouchMove);
            document.removeEventListener('touchend', h.onTouchEnd);
            document.removeEventListener('contextmenu', h.onContext);
            this._perfHudHandlers = null;
        }
        // 停掉 HUD 的 rAF 循环（即使 HUD 盒子已被用户关闭，循环也可能仍在空转）
        if (this._perfHudRaf) {
            if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._perfHudRaf);
            this._perfHudRaf = 0;
        }
        const hud = byId('__perfHud');
        if (hud) hud.remove();

        // 清理动态创建的 style 元素
        ['bambooSwayStyles', 'windLeafStyles'].forEach(id => {
            const el = byId(id);
            if (el) el.remove();
        });

        // 断开布局监听
        if (this._layoutObserver) {
            this._layoutObserver.disconnect();
            this._layoutObserver = null;
        }
    },
    
    createBambooForest() {
        const farLayer = byId('farBamboo');
        const midLayer = byId('midBamboo');
        const nearLayer = byId('nearBamboo');
        // 移动端：全部竹子静态（不 sway），消除成百上千节点的常驻动画开销
        
        if (!farLayer || !midLayer || !nearLayer) return;
        
        // 高度按设计画布 480×480 等比放大（原 480×300 基准 ×1.6），保证竹林竖向占比与方形构图一致
        farLayer.innerHTML = this.createBambooStalks(30, 448, 608, 2, 0.28, true);
        midLayer.innerHTML = this.createBambooStalks(22, 512, 672, 4, 0.5, true);
        nearLayer.innerHTML = this.createBambooStalks(14, 608, 768, 6, 0.72, false);
    },

    /**
     * 移动端 lite 落叶：纯 CSS 飘落（leafDrift），不依赖 JS setInterval 与
     * 强制重排。仅 3 片、无限循环 + 错峰 delay，营造「几片落叶飘过」的轻动效。
     * 真在动的只有这 3 个元素（加月亮共 4 个），合成器友好（仅 transform/opacity）。
     * 桌面端不走这里 —— 桌面用 startLeafAnimation 的 JS 对象池（更密更灵动）。
     */
    _createMobileDriftLeaves() {
        const container = byId('leafContainer');
        if (!container) return;
        const specs = [
            { left: 8,  dur: 7,   delay: 0 },
            { left: 30, dur: 8.5, delay: 3 },
            { left: 54, dur: 9.5, delay: 6 },
        ];
        let html = '';
        for (const s of specs) {
            html += `<div class="drifting-leaf" style="left:${num(s.left)}%; animation: leafDrift ${num(s.dur)}s linear infinite ${num(s.delay)}s both;"></div>`;
        }
        container.innerHTML = html;
    },

    createBambooStalks(count, minH, maxH, width, opacity, leftFade, staticRatio = 0.5) {
        let html = '';
        // 移动端（触摸无 hover 设备）：强制全部静态，彻底关闭 sway 动画
        if (_isMobileEnv()) staticRatio = 1;
        // 随机均匀：恰好 staticRatio 比例的竹子为静态（洗牌保证位置随机均匀），
        // 静态竹子不做 sway，竹叶也不 tremble —— 动画负载减半，竹林密度不变。
        const isStatic = this._buildStaticMask(count, staticRatio);
        for (let i = 0; i < count; i++) {
            let left;
            if (i < count * 0.7) {
                left = 35 + (i / (count * 0.7)) * 60 + Math.random() * (30 / count);
            } else {
                left = ((i - count * 0.7) / (count * 0.3)) * 35 + Math.random() * (20 / count);
            }
            
            const height = minH + Math.random() * (maxH - minH);
            
            let stalkOpacity = opacity;
            if (leftFade) {
                if (left < 25) {
                    stalkOpacity = opacity * (0.25 + (left / 25) * 0.4);
                } else if (left < 45) {
                    stalkOpacity = opacity * (0.65 + (left - 25) / 20 * 0.25);
                } else {
                    stalkOpacity = opacity * (0.9 + (left - 45) / 55 * 0.15);
                }
            } else {
                if (left < 35) {
                    stalkOpacity = opacity * (0.4 + (left / 35) * 0.45);
                } else if (left < 55) {
                    stalkOpacity = opacity * (0.85 + (left - 35) / 20 * 0.15);
                } else {
                    stalkOpacity = opacity * (1);
                }
            }
            
            const lean = (Math.random() - 0.5) * 2;
            const nodeCount = Math.floor(height / 50);
            // 竹节不再逐节生成 div（原先每根 9~15 个、66 根合计 ≈700 个节点：面板从 display:none
            // 恢复可见时要逐个参与布局与绘制，是展开侧栏卡顿的大头之一）。改用 .bamboo-inner::before
            // 一条重复线性渐变画完，节距（height/(count+1)）经 --node-gap 传入，DOM 节点归零。
            const nodeGap = height / (nodeCount + 1);
            
            const layerMultiplier = width <= 2 ? 1.3 : (width <= 4 ? 1 : 0.8);
            const swaySpeed = (6 + Math.random() * 4) * layerMultiplier;
            // 原名 static：static 是严格模式保留字，而 ES module 恒为严格模式 ——
            // 该文件作为模块单独加载时会整段解析失败（生产包因 esbuild 重命名才侥幸没炸）。
            const isStaticOne = isStatic[i];
            const innerAnim = isStaticOne ? '' : ` animation-name: bambooSway${i % 6}; animation-duration: ${swaySpeed}s;`;
            
            html += `
                <div class="bamboo-stalk" style="left: ${num(left)}%; height: ${num(height)}px; width: ${num(width)}px; opacity: ${num(stalkOpacity)}; transform: rotate(${num(lean)}deg);">
                    <div class="bamboo-inner" style="--node-gap: ${num(nodeGap)}px;${HTMLUtils.escapeHtmlAttr(innerAnim)}">
                        ${this.createLeafCluster(height, isStaticOne)}
                    </div>
                </div>
            `;
        }
        
        if (!byId('bambooSwayStyles')) {
            const s = document.createElement('style');
            s.id = 'bambooSwayStyles';
            let swayStyles = '';
            for (let i = 0; i < 6; i++) {
                const amp1 = 0.2 + Math.random() * 0.3;
                const amp2 = 0.3 + Math.random() * 0.35;
                const amp3 = 0.15 + Math.random() * 0.2;
                const amp4 = 0.25 + Math.random() * 0.25;
                swayStyles += `
                    @keyframes bambooSway${i} {
                        0% { transform: rotate(0deg); }
                        18% { transform: rotate(${-amp1}deg); }
                        38% { transform: rotate(${amp2}deg); }
                        58% { transform: rotate(${-amp3}deg); }
                        78% { transform: rotate(${amp4}deg); }
                        100% { transform: rotate(0deg); }
                    }
                `;
            }
            s.textContent = swayStyles;
            getStyleMount().appendChild(s);
        }
        
        return html;
    },

    /** 构建恰好 staticRatio 比例的静态掩码（Fisher-Yates 洗牌，位置随机且均匀） */
    _buildStaticMask(count, staticRatio) {
        const staticCount = Math.max(0, Math.floor(count * staticRatio));
        const mask = [];
        for (let i = 0; i < count; i++) mask.push(i < staticCount);
        for (let i = count - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const tmp = mask[i]; mask[i] = mask[j]; mask[j] = tmp;
        }
        return mask;
    },

    // 竹节绘制已迁到 CSS（bamboo-garden.css 的 .bamboo-inner::before，按 --node-gap 重复渐变），
    // 不再逐节生成 div —— 见 createBambooStalks 里对节点数的说明。

    createLeafCluster(height, isStatic = false) {
        // 移动端：叶子全部静态，不挂 tremble 无限动画
        if (_isMobileEnv()) isStatic = true;
        const count = 6 + Math.floor(Math.random() * 7);
        let html = '';
        
        for (let i = 0; i < count; i++) {
            const h = 11 + Math.random() * 13;
            const angle = -75 + i * 26 + (Math.random() - 0.5) * 28;
            const t = -48 - Math.random() * 22;
            const l = -12 + i * 3.5 + (Math.random() - 0.5) * 11;
            const delay = Math.random() * 1.2;
            const dur = 1.6 + Math.random() * 1.2;
            
            html += `
                <div class="bamboo-leaf-tip" style="
                    top: ${num(t)}px;
                    left: ${num(l)}px;
                    height: ${num(h)}px;
                    --r: ${num(angle)}deg;
                    opacity: ${0.38 + Math.random() * 0.32};
                    ${isStatic ? '' : `animation: leafTremble ${num(dur)}s ease-in-out infinite ${num(delay)}s;`}
                "></div>
            `;
        }
        
        return html;
    },

    startLeafAnimation() {
        // 移动端走纯 CSS 落叶（_createMobileDriftLeaves），不启 JS 对象池 / setInterval
        if (_isMobileEnv()) return;
        // 避免重复创建 interval
        if (this._leafIntervalId) return;

        // 初始化对象池（仅首次；主题切换 destroy 后池已清理，会重新建立）
        this._initLeafPool();

        // 确保飘落 keyframes 已注入
        this._ensureLeafKeyframes();

        // 初始几片叶子
        for (let i = 0; i < 3; i++) {
            setTimeout(() => this._spawnLeaf(), i * 300);
        }

        this._leafIntervalId = setInterval(() => {
            if (!this._isPageVisible) return;
            this._spawnLeaf();
            if (Math.random() > 0.6) {
                setTimeout(() => this._spawnLeaf(), 200);
            }
        }, 750);
    },

    /**
     * 预创建固定数量的叶子 DOM 到对象池（display:none 占位）。
     * 复用节点代替反复 createElement/removeChild，消除重排与 GC 抖动，
     * 视觉效果与重建版一致（每片叶子仍独立随机起点/速度/缩放）。
     */
    _initLeafPool() {
        const container = byId('leafContainer');
        if (!container || this._leafPoolInit) return;
        this._leafPoolInit = true;
        // 确保 keyframes 先注入，池节点首次激活即可引用
        this._ensureLeafKeyframes();
        for (let i = 0; i < this._MAX_LEAVES; i++) {
            const leaf = document.createElement('div');
            leaf.className = 'drifting-leaf';
            leaf.style.display = 'none';
            container.appendChild(leaf);
            this._leafPool.push(leaf);
        }
    },

    /** 注入飘落叶子的 keyframes（仅在首次生成时） */
    _ensureLeafKeyframes() {
        if (_isMobileEnv()) return;
        if (byId('windLeafStyles')) return;
        const s = document.createElement('style');
        s.id = 'windLeafStyles';
        s.textContent = `
            @keyframes leafDrift0 {
                0% { transform: translate(0, -112px) rotate(0deg); opacity: 0; }
                12% { opacity: 0.45; }
                40% { transform: translate(45px, 144px) rotate(150deg); }
                70% { transform: translate(90px, 336px) rotate(300deg); }
                88% { opacity: 0.3; }
                100% { transform: translate(135px, 576px) rotate(480deg); opacity: 0; }
            }
            @keyframes leafDrift1 {
                0% { transform: translate(0, -112px) rotate(0deg); opacity: 0; }
                15% { opacity: 0.45; }
                35% { transform: translate(30px, 112px) rotate(100deg); }
                55% { transform: translate(75px, 240px) rotate(220deg); }
                80% { transform: translate(110px, 432px) rotate(360deg); }
                85% { opacity: 0.3; }
                100% { transform: translate(140px, 576px) rotate(500deg); opacity: 0; }
            }
            @keyframes leafDrift2 {
                0% { transform: translate(0, -112px) rotate(0deg); opacity: 0; }
                10% { opacity: 0.45; }
                25% { transform: translate(55px, 80px) rotate(180deg); }
                45% { transform: translate(95px, 208px) rotate(320deg); }
                65% { transform: translate(125px, 368px) rotate(460deg); }
                85% { opacity: 0.28; }
                100% { transform: translate(150px, 576px) rotate(600deg); opacity: 0; }
            }
            @keyframes leafDrift3 {
                0% { transform: translate(0, -112px) rotate(0deg); opacity: 0; }
                15% { opacity: 0.45; }
                30% { transform: translate(20px, 96px) rotate(80deg); }
                50% { transform: translate(60px, 240px) rotate(180deg); }
                70% { transform: translate(100px, 384px) rotate(290deg); }
                85% { opacity: 0.28; }
                100% { transform: translate(130px, 576px) rotate(400deg); opacity: 0; }
            }
        `;
        getStyleMount().appendChild(s);
    },

    /**
     * 从对象池取一片空闲叶子并播放一次随机飘落。
     * 池满则跳过（同屏最多 _MAX_LEAVES 片，与原逻辑一致）。
     */
    _spawnLeaf() {
        const leaf = this._leafPool.find(l => l.style.display === 'none');
        if (!leaf) return; // 池满，视觉上与重建版"达到上限"等价

        // 随机参数（与原 createLeaf 一致，保证视觉效果不变）
        const startX = -5 + Math.random() * 40;
        const duration = 4.5 + Math.random() * 3.5;
        const delay = Math.random() * 1;
        const scale = 0.55 + Math.random() * 0.65;
        const animationIndex = Math.floor(Math.random() * 4);

        // 重启叶片动画，但不做强制同步布局。
        // 回收时（见下方 setTimeout）已把 animationName 置为 none，所以这里的赋值本身就是
        // 「新建动画、从 0 开始」；再用 Web Animations 把 currentTime 归零作为保险。
        // 旧写法 `void leaf.offsetWidth` 会在每次生成时强制同步重排（约 1.3 次/秒）—— 已移除。
        leaf.style.left = startX + '%';
        leaf.style.animationDuration = duration + 's';
        leaf.style.animationDelay = delay + 's';
        leaf.style.transform = `scale(${scale})`;
        leaf.style.display = '';
        leaf.style.animationName = `leafDrift${animationIndex}`;
        if (typeof leaf.getAnimations === 'function') {
            leaf.getAnimations().forEach((a) => { try { a.currentTime = 0; a.play(); } catch (e) { /* 忽略 */ } });
        }

        // 本次飘落结束后回收复用（保留原有时间节奏，动画为 infinite，不能依赖 animationend）
        const self = this;
        setTimeout(() => {
            if (leaf.style.display !== 'none') {
                leaf.style.animationName = 'none';
                leaf.style.display = 'none';
            }
        }, (duration + delay) * 1000 + 700);
    },

    updateTheme() {
        const container = byId('bambooGardenContainer');
        if (!container) return;
        
        const isDark = document.documentElement.classList.contains('dark');
        const bg = isDark 
            ? 'linear-gradient(180deg, hsl(var(--accent-hue), 47%, calc(7% + var(--accent-lightness-offset))) 0%, hsl(var(--accent-hue), 21%, calc(6% + var(--accent-lightness-offset))) 20%, hsl(var(--accent-hue), 38%, calc(7% + var(--accent-lightness-offset))) 50%, hsl(var(--accent-hue), 50%, calc(4% + var(--accent-lightness-offset))) 100%)'
            : 'linear-gradient(180deg, hsl(var(--accent-hue), 36%, calc(95% + var(--accent-lightness-offset))) 0%, hsl(var(--accent-hue), 29%, calc(92% + var(--accent-lightness-offset))) 20%, hsl(var(--accent-hue), 26%, calc(88% + var(--accent-lightness-offset))) 50%, hsl(var(--accent-hue), 22%, calc(82% + var(--accent-lightness-offset))) 100%)';
        
        container.style.background = bg;
    }
};

window.BambooGarden = BambooGarden;