
/**
 * ThemeBridge - 监听 Obsidian 明暗变化，推送到 iframe
 *              + 反向：接收 webapp 调色值，注入 Obsidian 原生界面
 */
export class ThemeBridge {
    /** 所有 ThemeBridge 实例注册表：用于跨视图广播应用内主题切换（如悬浮菜单夜间模式） */
    private static registry = new Set<ThemeBridge>();
    /** 所有已绑定 iframe 的集合：pushTheme 向其中每一个广播 theme:changed，
     *  确保同时打开的多个独立视图（模块宿主 / 画中卷 / 归档）都跟随色相/明度调色，
     *  而非只有最后绑定的那个（此前单例只记录最后一个 this.iframe，导致先开的视图收不到）。 */
    private static iframes = new Set<HTMLIFrameElement>();

    /** CSS 变量写入根：优先 <html>（避开 Obsidian 主题对 body.style 的整体重写），
     *  无 documentElement（测试 mock / 异常上下文）时回退 body。 */
    private static cssRoot(): CSSStyleDeclaration {
      const d = activeDocument;
      return (d.documentElement && d.documentElement.style) || d.body.style;
    }

    private iframe: HTMLIFrameElement | null = null;
    private _paletteSyncTimer: number | null = null;
    /** Leading-edge 标记：防抖窗口内首次调用已立即应用，后续 trailing 合并（UI Audit 4.5.3）*/
    private _paletteLeading = false;
    /** 主题解析缓存签名：相同签名复用已解析 payload，跳过重复 getComputedStyle 解析（UI Audit 4.5.3）*/
    private _themeCacheKey: string | null = null;
    private _themeCachePayload: { isDark: boolean; hue?: number; lightnessOffset?: number; saturation?: number } | null = null;

    /** 存储注入的 CSS 变量键名，用于 restoreDefaults 清理 */
    private static readonly INJECTED_VARS = [
      '--interactive-accent',
      '--interactive-accent-hover',
      '--text-accent',
      '--background-primary',
      '--background-secondary',
      '--text-normal',
      '--text-muted',
    ];

    /** 防抖竞态标记：restoreDefaults 被调用后设为 true，阻止延迟回调覆写（实例级，避免分屏多实例互相干扰 H9） */
    private _suppressed = false;
    /** 最近一次 applyPalette 的调色值，用于 Obsidian 切换明暗时以新模式重算行内变量 */
    private _lastPalette: { hue: number; lightnessOffset: number; saturation: number; isDark: boolean } | null = null;

  attachIframe(iframe: HTMLIFrameElement): void {
    this.iframe = iframe;
    ThemeBridge.registry.add(this);
    ThemeBridge.iframes.add(iframe);
  }

  /** 进程级共享的最新调色：调色发生在主视图实例，但模块/画中卷等独立视图在 bindIframe
   *  时用的是自己的 AppAPI.themeBridge（其 _lastPalette 为空），若只读实例字段则首帧
   *  pushTheme 不带 hue → 依赖 payload.hue 的模块（窗帘/滤水）停在兜底色、不跟随配色。
   *  故把"最近一次调色"提升为静态共享，任一实例 applyPalette 都写入，所有实例首帧共享。 */
  private static _sharedPalette: { hue: number; lightnessOffset: number; saturation: number; isDark: boolean } | null = null;

  /** 最近一次由 webapp 同步来的应用内调色（色相/明度），供初始推送/重放时补齐。
   *  优先本实例缓存，回退进程级共享值——保证新打开的视图首帧即跟随已有调色。 */
  get currentPalette(): { hue: number; lightnessOffset: number; saturation: number; isDark: boolean } | null {
    return this._lastPalette ?? ThemeBridge._sharedPalette;
  }

  detachIframe(iframe?: HTMLIFrameElement): void {
    const target = iframe ?? this.iframe;
    if (target) ThemeBridge.iframes.delete(target);
    this.iframe = null;
    ThemeBridge.registry.delete(this);
    // 最后一个实例解绑（插件卸载 / 测试清理）时，清空 iframe 集合，避免跨会话/跨用例残留
    if (ThemeBridge.registry.size === 0) ThemeBridge.iframes.clear();
    // iframe 解绑 → 新上下文需重新推送主题，清除解析缓存
    this._themeCacheKey = null;
    this._themeCachePayload = null;
  }

  /** 获取当前 Obsidian 明暗状态（仅内部使用） */
  private isDarkMode(): boolean {
    return activeDocument.body.classList.contains('theme-dark');
  }

  /**
   * 解析 CSS 颜色字符串 → [r, g, b]（0–255 整数）
   * 支持 rgb()/rgba()/#hex（3 或 6 位）/hsl()/hsla()；无法解析返回 null
   */
  static parseColorToRgb(color: string): [number, number, number] | null {
    if (!color) return null;
    const c = color.trim();
    let r: number, g: number, b: number;

    const rgbMatch = c.match(/rgba?\(([^)]+)\)/i);
    if (rgbMatch) {
      // 兼容逗号 / 空格分隔：rgb(255, 128, 64) 与 rgb(255 128 64)（H1/M2）
      const parts = rgbMatch[1]
        .trim()
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((s) => parseFloat(s));
      if (parts.length < 3) return null;
      [r, g, b] = parts;
    } else if (c[0] === '#') {
      let hex = c.slice(1).trim();
      // 支持 3/4/6/8 位：#abc、#abcd（每字符重复）、#aabbcc、#aabbccdd（H1/M2）
      if (hex.length === 3 || hex.length === 4) {
        hex = hex.split('').map((ch) => ch + ch).join('');
      }
      if (hex.length !== 6 && hex.length !== 8) return null;
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    } else {
      const hslMatch = c.match(/hsla?\(([^)]+)\)/i);
      if (hslMatch) {
        const parts = hslMatch[1]
          .trim()
          .split(/[\s,/]+/)
          .filter(Boolean)
          .map((s) => parseFloat(s));
        if (parts.length < 3) return null;
        const [h, s, l] = parts;
        if ([h, s, l].some((v) => isNaN(v))) return null;
        [r, g, b] = ThemeBridge.hslToRgb(h, s, l);
      } else {
        return null;
      }
    }

    if ([r, g, b].some((v) => isNaN(v))) return null;
    return [Math.round(r), Math.round(g), Math.round(b)];
  }

  /**
   * HSL → RGB（0–255 整数）
   * h 支持任意角度（deg 已剥离），s/l 支持 0–100 或 0–1
   */
  private static hslToRgb(h: number, s: number, l: number): [number, number, number] {
    const hn = ((h % 360) + 360) % 360 / 360;
    const sn = s > 1 ? s / 100 : s;
    const ln = l > 1 ? l / 100 : l;

    const hue2rgb = (p: number, q: number, t: number): number => {
      let tt = t;
      if (tt < 0) tt += 1;
      if (tt > 1) tt -= 1;
      if (tt < 1 / 6) return p + (q - p) * 6 * tt;
      if (tt < 1 / 2) return q;
      if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
      return p;
    };

    let r: number, g: number, b: number;
    if (sn === 0) {
      r = g = b = ln;
    } else {
      const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
      const p = 2 * ln - q;
      r = hue2rgb(p, q, hn + 1 / 3);
      g = hue2rgb(p, q, hn);
      b = hue2rgb(p, q, hn - 1 / 3);
    }

    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  }

  /**
   * RGB → HSL；输出 h(0–360)、s(0–100)、l(0–100)
   */
  private static rgbToHsl(r: number, g: number, b: number): [number, number, number] {
    const rn = r / 255, gn = g / 255, bn = b / 255;
    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
    const d = max - min;
    let h = 0;
    let s = 0;
    const l = (max + min) / 2;

    if (d !== 0) {
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case rn:
          h = (gn - bn) / d + (gn < bn ? 6 : 0);
          break;
        case gn:
          h = (bn - rn) / d + 2;
          break;
        case bn:
          h = (rn - gn) / d + 4;
          break;
      }
      h /= 6;
    }

    return [Math.round(h * 360), Math.round(s * 100), Math.round(l * 100)];
  }

  /**
   * WCAG 2.1 相对亮度（sRGB gamma 校正）
   */
  static luminance(rgb: [number, number, number]): number {
    const [r, g, b] = rgb;
    const channel = (v: number): number => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  }

  /**
   * 计算两个 RGB 三元组的 WCAG 对比度
   */
  static contrastRatio(rgb1: [number, number, number], rgb2: [number, number, number]): number {
    const l1 = ThemeBridge.luminance(rgb1);
    const l2 = ThemeBridge.luminance(rgb2);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
  }

  /**
   * 当对比度不足时，通过调整前景色明度（向背景反方向加深/提亮）
   * 直到满足 targetRatio 或达到安全边界（L 0–100）。
   * 返回调整后的 RGB 三元组。
   */
  private static ensureContrastRgb(
    fg: [number, number, number],
    bg: [number, number, number],
    targetRatio = 4.5
  ): [number, number, number] {
    if (ThemeBridge.contrastRatio(fg, bg) >= targetRatio) return fg;

    const [h, s, l] = ThemeBridge.rgbToHsl(fg[0], fg[1], fg[2]);
    const bgLum = ThemeBridge.luminance(bg);
    // 背景偏亮时把前景压暗，背景偏暗时把前景提亮
    const darken = bgLum > 0.18;
    const step = darken ? -1 : 1;
    let newL = l;

    for (let i = 0; i < 100; i++) {
      newL = darken ? Math.max(0, newL + step) : Math.min(100, newL + step);
      const adjusted = ThemeBridge.hslToRgb(h, s, newL);
      if (ThemeBridge.contrastRatio(adjusted, bg) >= targetRatio || newL === 0 || newL === 100) {
        return adjusted;
      }
    }
    return ThemeBridge.hslToRgb(h, s, newL);
  }

  /**
   * 识别颜色字符串的格式类型（hex / rgb / hsl）。
   */
  private static detectColorFormat(color: string): 'hex' | 'rgb' | 'hsl' | 'unknown' {
    const c = color.trim();
    if (c[0] === '#') return 'hex';
    if (/^rgba?\(/i.test(c)) return 'rgb';
    if (/^hsla?\(/i.test(c)) return 'hsl';
    return 'unknown';
  }

  /**
   * 将 RGB 三元组按指定格式输出；尽量保持与原始颜色字符串同格式。
   */
  private static formatRgb(
    rgb: [number, number, number],
    format: 'hex' | 'rgb' | 'hsl' | 'unknown'
  ): string {
    const [r, g, b] = rgb;
    switch (format) {
      case 'hex':
        return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
      case 'rgb':
        return `rgb(${r}, ${g}, ${b})`;
      case 'hsl':
        return ThemeBridge.hslString(...ThemeBridge.rgbToHsl(r, g, b));
      default:
        return `rgb(${r}, ${g}, ${b})`;
    }
  }

  /**
   * 如果 color 与 background 的对比度不满足 targetRatio，自动调整 color 的明度
   * （提升或降低 L）直到满足。返回调整后的颜色字符串，尽量保持原格式。
   * 纯函数，不依赖 Obsidian API。
   */
  static ensureContrast(color: string, background: string, targetRatio = 4.5): string {
    const fg = ThemeBridge.parseColorToRgb(color);
    const bg = ThemeBridge.parseColorToRgb(background);
    if (!fg || !bg) return color;

    if (ThemeBridge.contrastRatio(fg, bg) >= targetRatio) return color;

    const adjusted = ThemeBridge.ensureContrastRgb(fg, bg, targetRatio);
    const format = ThemeBridge.detectColorFormat(color);
    return ThemeBridge.formatRgb(adjusted, format);
  }

  /**
   * 解析 CSS 颜色字符串 → HSL 色相 H（0–360）
   * 用于把 Obsidian 主题的 --interactive-accent 反推为插件的 --accent-hue
   */
  static rgbToHue(color: string): number | null {
    const rgb = ThemeBridge.parseColorToRgb(color);
    if (!rgb) return null;
    const [r, g, b] = rgb;

    const rn = r / 255, gn = g / 255, bn = b / 255;
    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;
    if (d === 0) return 0;

    let h: number;
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;

    h = Math.round(h * 60);
    return h < 0 ? h + 360 : h;
  }

  /**
   * 解析 CSS 颜色字符串 → "r, g, b" 三元组字符串
   * 用于把 Obsidian 侧边栏背景 --background-secondary 同步为插件卡片底色，
   * 让插件卡片色温贴近 Obsidian 原生界面
   */
  static rgbToRgbString(color: string): string | null {
    const rgb = ThemeBridge.parseColorToRgb(color);
    if (!rgb) return null;
    return rgb.join(', ');
  }

  /**
   * 向 iframe 推送当前主题状态（仅明暗 + 应用内调色）。
   *
   * 「跟随 Obsidian 强调色/色温」已移除：跨 iframe（主视图 / 画中卷 / 归档 / 模块）
   * 与模块沙箱的适配成本高、收益低，且曾多次引发配色回退类缺陷。
   * 当前语义：isDark 跟随 Obsidian 明暗；hue/明度/饱和度只来自应用内调色（palette）。
   *
   * @param forceIsDark 若传入 boolean，强制使用指定的明暗（用于应用内切换主题时，
   *        广播给所有视图，不依赖 Obsidian 当前主题状态）
   * @param palette 应用内调色（悬浮菜单色相/明度滑块的当前值）。传入时会随
   *        theme:changed 一并发给 iframe，使画中卷等「无 DisplayManager」的
   *        独立 iframe 视图也能跟随主视图配色。
   */
  pushTheme(
    forceIsDark?: boolean,
    palette?: { hue: number; lightnessOffset: number; saturation?: number }
  ): void {
    // 目标 iframe 集合 = 已注册集合 ∪ 文档内所有 .bamboo-review-frame 视图。
    // 模块宿主等独立视图即便已 attachIframe 注册，仍可能因注册实例/时机差异
    // 未真正进入可广播集合，现象是「主视图跟随调色、模块视图不跟随」。
    // 这里以 DOM 全量兜底，保证所有已打开的 webapp 视图（主/画中卷/归档/模块）
    // 都能收到 theme:changed。
    const targets = new Set<HTMLIFrameElement>(ThemeBridge.iframes);
    activeDocument
      .querySelectorAll<HTMLIFrameElement>('.bamboo-review-frame')
      .forEach((f) => targets.add(f));
    if (targets.size === 0) return;

    type ThemePayload = { isDark: boolean; hue?: number; lightnessOffset?: number; saturation?: number };

    // 一次性读取 getComputedStyle，复用同一对象读取全部变量（原实现重复调用 4 次）
    const isDark = typeof forceIsDark === 'boolean' ? forceIsDark : this.isDarkMode();

    // 签名缓存：调色值必须纳入签名，否则用户只改色相/明度/饱和度时会命中旧缓存，新值不下发。
    const paletteKey = palette ? `${palette.hue}|${palette.lightnessOffset}|${palette.saturation ?? ''}` : '';
    const signature = `${isDark}|${paletteKey}`;

    let payload: ThemePayload;
    if (signature === this._themeCacheKey && this._themeCachePayload) {
      payload = this._themeCachePayload;
    } else {
      payload = { isDark };
      // 应用内调色（色相/明度/饱和度滑块）必须下发：画中卷等独立 iframe 视图内没有
      // DisplayManager，只能靠这些 CSS 变量驱动整盘配色（variables.css 中
      // --bg-gradient-* 等全部由它们派生）。
      if (palette && Number.isFinite(palette.hue)) payload.hue = palette.hue;
      if (palette && Number.isFinite(palette.lightnessOffset)) payload.lightnessOffset = palette.lightnessOffset;
      if (palette && Number.isFinite(palette.saturation)) payload.saturation = palette.saturation;
      this._themeCacheKey = signature;
      this._themeCachePayload = payload;
    }

    targets.forEach((iframe) => {
      if (!iframe.contentWindow) return;
      iframe.contentWindow.postMessage(
        {
          type: 'theme:changed',
          id: 'theme_push_' + Date.now(),
          payload,
        },
        '*'
      );
    });
  }

  /**
   * 通用广播：向所有已打开的 webapp 视图投递一条宿主主动消息。
   * 目标枚举与 pushTheme 完全一致（已注册 iframe ∪ 文档内 .bamboo-review-frame），
   * 保证主视图 / 画中卷 / 归档 / 模块宿主都能收到。
   * 用途举例：主题装/卸后补发一份最新清单（清单原本只在 app:ready 握手时下发）。
   */
  broadcastRaw(type: string, payload?: unknown): void {
    const targets = new Set<HTMLIFrameElement>(ThemeBridge.iframes);
    activeDocument
      .querySelectorAll<HTMLIFrameElement>('.bamboo-review-frame')
      .forEach((f) => targets.add(f));
    if (targets.size === 0) return;
    targets.forEach((iframe) => {
      if (!iframe.contentWindow) return;
      iframe.contentWindow.postMessage({ type, id: `${type}_${Date.now()}`, payload }, '*');
    });
  }

  /** 供外部调用：Obsidian 明暗变化时触发（只同步 isDark，不推配色） */
  onThemeChanged(): void {
    this.pushTheme();
  }

  /**
   * 广播应用内主题切换给所有已打开视图（日报/画中卷/归档等各自独立 iframe）。
   * 当悬浮菜单切换夜间模式时，应用主题改变但 Obsidian 主题未必改变（未开启调色同步），
   * 需主动把所有视图的 iframe 统一为同一明暗，确保画中卷等独立视图跟随。
   */
  static broadcastTheme(isDark: boolean, palette?: { hue: number; lightnessOffset: number; saturation?: number }): void {
    ThemeBridge.registry.forEach((bridge) => {
      bridge.pushTheme(isDark, palette);
    });
  }

  // ===== 双向调色 =====

  /**
   * 将 HSL 分量格式化为 CSS hsl() 字符串
   */
  private static hslString(h: number, s: number, l: number): string {
    return `hsl(${Math.round(h)}, ${Math.round(s)}%, ${Math.round(l)}%)`;
  }

  /**
   * 计算 webapp 色相/明度 → Obsidian CSS 变量映射
   * 仅覆盖 3 类核心色（强调/背景/文字），其余由 Obsidian 当前主题推算。
   * 文字色会与背景色做 WCAG 对比度保护。
   *
   * 暗色模式饱和度/亮度策略（审计 4.7.1 复核结论：已覆盖，无逻辑缺口）：
   * - 亮度差异：accentL（暗 50+lo / 亮 40+lo）、bgL（暗 12 / 亮 94）、
   *   textNormalL（暗 88 / 亮 12）、textMutedL（暗 55 / 亮 45）均按 isDark 分支。
   * - 饱和度差异：bgS 暗色 8 / 亮色 12（暗色背景降饱和避免泥浊）。
   * - 强调色 accentS 固定 40：暗色下强调色需更高亮度（accentL 已提亮）而非降饱和，
   *   且单测 ThemeBridge.test.ts 锁定暗色 `hsl(120, 40%, 50%)`，故不随模式变化。
   * - webapp 自身的暗色降饱和（--ink-* / --text-* 在 variables.css 暗色段降低 S）
   *   由 CSS 层负责，与本函数（Obsidian 原生变量注入）职责分离。
   */
  static computeObsidianVars(hue: number, lightnessOffset: number, isDark: boolean, saturation = 100): Record<string, string> {
    const h = Math.round(hue);
    const lo = Math.max(-30, Math.min(30, lightnessOffset));
    // 饱和度 = 缩放系数（100 = 原样）。各分量按系数缩放后必须 clamp 到 100，
    // 否则高饱和分量会被截断成纯色（与主题侧 min(100%, …) 同策略）。
    const sat = Math.max(40, Math.min(140, Number.isFinite(saturation) ? saturation : 100)) / 100;
    const sScale = (s: number) => Math.min(100, Math.round(s * sat));

    // 强调色：明度偏移 lo 同步作用于强调色，使 webapp 的「明度」滑块
    // 在 Obsidian 原生界面同样可见（与 webapp 侧 --accent-lightness-offset 方向一致：正值提亮）。
    const accentS = sScale(40);
    const accentL = isDark
      ? Math.max(30, Math.min(80, 50 + lo))
      : Math.max(15, Math.min(70, 40 + lo));
    const accent = `hsl(${h}, ${accentS}%, ${accentL}%)`;
    const accentHover = `hsl(${h}, ${accentS}%, ${Math.min(95, accentL + 5)}%)`;

    // 背景色
    const bgS = sScale(isDark ? 8 : 12);
    const bgL = isDark
      ? Math.max(5, 12 + lo * 0.3)
      : Math.min(98, 94 + lo * 0.15);
    const bgSecondaryL = isDark ? bgL + 3 : bgL - 2;
    const bgPrimary = `hsl(${h}, ${bgS}%, ${bgL}%)`;
    const bgSecondary = `hsl(${h}, ${bgS}%, ${bgSecondaryL}%)`;

    // 文字色：与主背景做 WCAG 对比度保护
    // textNormal 满足 AA 4.5:1
    const textNormalH = h;
    const textNormalS = sScale(6);
    const textNormalL = isDark ? 88 : 12;
    const textNormal = ThemeBridge.ensureContrast(
      ThemeBridge.hslString(textNormalH, textNormalS, textNormalL),
      bgPrimary,
      4.5
    );

    // textMuted 满足 AA 3:1（大文字/辅助文字最低标准）
    const textMutedH = h;
    const textMutedS = sScale(4);
    const textMutedL = isDark ? 55 : 45;
    const textMuted = ThemeBridge.ensureContrast(
      ThemeBridge.hslString(textMutedH, textMutedS, textMutedL),
      bgPrimary,
      3.0
    );

    return {
      '--interactive-accent': accent,
      '--interactive-accent-hover': accentHover,
      '--text-accent': accent,
      '--background-primary': bgPrimary,
      '--background-secondary': bgSecondary,
      '--text-normal': textNormal,
      '--text-muted': textMuted,
    };
  }

  // ===== 插件自有视图（竹杖芒鞋阅读视图）调色 =====

  /**
   * 阅读视图（BambooReaderView）竹青强调色所依赖的两个宿主变量。
   *
   * 与 INJECTED_VARS 分开管理：那 7 个是「Obsidian 原生界面」变量，受
   * syncPaletteToObsidian 开关控制；这两个是**插件自有视图**变量，始终跟随
   * webapp 的色相/明度滑块，故 restoreDefaults / restoreAllDefaults 都不碰它们
   * （否则用户关掉「将调色同步到 Obsidian」时会把阅读视图的跟随一并关掉）。
   */
  private static readonly READER_VARS = ['--bm-hue', '--bm-lightness-offset', '--bm-saturation-scale'];

  /** 最近一次写入阅读视图的调色，用于跳过重复 DOM 写，并在 clear 时判断是否需要清理 */
  private static _lastReaderPalette: { hue: number; lightnessOffset: number; saturation: number } | null = null;

  /**
   * 把 webapp 调色值写入宿主 body，供阅读视图 CSS 派生竹青强调色。
   *
   * 与 applyPalette 的区别是**不受 syncPaletteToObsidian 开关约束**：该开关语义为
   * 「是否把调色写回 Obsidian 原生界面」，而阅读视图是插件自己的界面；「所有视图
   * 跟随主视图调色」属插件内部一致性要求（与 AppAPI 的 theme:syncPalette 分支里
   * 无条件 broadcastTheme 同理）。变量写在 body 上，已打开的阅读视图即时生效——
   * CSS 变量变更会触发重算与重绘，无需重渲染或重开视图。
   *
   * @param hue 色相 0–360
   * @param lightnessOffset 明度偏移百分比（滑块范围 ±15），内部夹紧到 ±30 防御异常值
   */
  static applyReaderPalette(hue: number, lightnessOffset: number, saturation = 100): void {
    if (!Number.isFinite(hue) || !Number.isFinite(lightnessOffset)) return;
    const lo = Math.max(-30, Math.min(30, lightnessOffset));
    const sat = Math.round(Math.max(40, Math.min(140, Number.isFinite(saturation) ? saturation : 100)));
    const h = ((Math.round(hue) % 360) + 360) % 360;
    const last = ThemeBridge._lastReaderPalette;
    if (last && last.hue === h && last.lightnessOffset === lo && last.saturation === sat) return;
    ThemeBridge._lastReaderPalette = { hue: h, lightnessOffset: lo, saturation: sat };
    // 写 <html> 而非 body：Obsidian 官方主题切明暗时会重写整个 body.style
    // （updateTheme→updateStatus→enhance.js），夹带抹掉插件变量造成闪烁；html.style 不被主题碰。
    ThemeBridge.cssRoot().setProperty('--bm-hue', String(h));
    ThemeBridge.cssRoot().setProperty('--bm-lightness-offset', lo + '%');
    ThemeBridge.cssRoot().setProperty('--bm-saturation-scale', String(sat / 100));
  }

  /** 清除阅读视图调色变量（插件卸载时调用，避免在 Obsidian body 上留残留行内变量） */
  static clearReaderPalette(): void {
    if (!ThemeBridge._lastReaderPalette) return;
    ThemeBridge._lastReaderPalette = null;
    for (const key of ThemeBridge.READER_VARS) {
      ThemeBridge.cssRoot().removeProperty(key);
      activeDocument.body.style.removeProperty(key); // 兼容清理历史写在 body 上的旧值
    }
  }

  /**
   * 应用调色到 Obsidian 原生界面
   * Leading-edge + trailing 防抖：首次调用立即应用（消除滑块拖拽首帧延迟），
   * 后续高频调用 50ms 合并，避免 DOM 抖动（UI Audit 4.5.3）
   */
  applyPalette(hue: number, lightnessOffset: number, isDark: boolean, saturation = 100): void {
    if (this._paletteSyncTimer) window.clearTimeout(this._paletteSyncTimer);
    this._suppressed = false; // 新调色请求到来 → 解除抑制
    this._lastPalette = { hue, lightnessOffset, saturation, isDark }; // 缓存，供 Obsidian 切换明暗时重算
    ThemeBridge._sharedPalette = { hue, lightnessOffset, saturation, isDark }; // 共享给新打开视图首帧

    // Leading edge：窗口内首次调用立即应用（消除滑块拖拽首帧延迟）
    if (!this._paletteLeading) {
      this._paletteLeading = true;
      this._applyPaletteNow(hue, lightnessOffset, isDark, saturation);
      // 单次调色（非拖拽）场景下，leading 已写入最新值，trailing 只需复位标记，
      // 无需再写一次相同值（消除冗余 DOM 写）；拖拽中（窗口内再次调用）会刷新
      // 下方定时器，由它写入最后一次变形的值。
      this._paletteSyncTimer = window.setTimeout(() => {
        this._paletteLeading = false;
        this._paletteSyncTimer = null;
      }, 50);
      return;
    }

    // Trailing edge：窗口内已有调用（拖拽中）→ 50ms 后应用最后一次变形的值并复位 leading 标记。
    // 明暗取「触发时的当前值」而非闭包里的 isDark：若这 50ms 内发生明暗切换，
    // 回调用的必须是新模式的颜色，否则会把旧 isDark 的颜色写回 body → 偶发闪烁。
    this._paletteSyncTimer = window.setTimeout(() => {
      this._paletteLeading = false;
      this._paletteSyncTimer = null;
      this._applyPaletteNow(hue, lightnessOffset, this.isDarkMode(), saturation);
    }, 50);
  }

  /**
   * Obsidian 明暗切换时重算调色（仅在「将调色同步到 Obsidian」开启时由宿主调用）。
   * applyPalette 写入的 7 个 CSS 变量是行内样式，优先级高于 Obsidian 主题 CSS；
   * 若不随明暗重算，旧模式算出的颜色会残留并覆盖新主题，导致切换「失效」。
   */
  reapplyOnThemeChange(isDark: boolean): void {
    if (!this._lastPalette) return;
    this._lastPalette.isDark = isDark;
    this._applyPaletteNow(this._lastPalette.hue, this._lastPalette.lightnessOffset, isDark, this._lastPalette.saturation);
  }

  /** 明令不写 body 的变量：窗口整体底色交给 Obsidian 主题自己管。
   *  computeObsidianVars 仍需算它们做文字对比度，但不能以行内样式锁死——
   *  官方主题切明暗自带过渡，行内 --background-* 会覆盖主题色造成「颜色跟不上趟」，
   *  而 4 个视图各写一次更会加剧滞后。强调色/文字色仍由调色同步负责。 */
  private static readonly NO_WRITE_VARS = [
    '--background-primary', '--background-secondary',
    // 文字色也交回 Obsidian 主题：行内 --text-normal/--text-muted 在明暗切换时要等
    // css-change 重算，期间旧文字色配新背景 → 顶部 tab 等区域出现「颜色断层」。
    '--text-normal', '--text-muted',
  ] as const;

  /** 立即写入 7 个调色变量（受 _suppressed 抑制）。
   *  写 <html> 而非 body：Obsidian 官方主题切明暗会整体重写 body.style，
   *  夹带其中的插件变量被反复抹掉/写回会造成闪烁；html.style 不受主题 rewrite 影响。
   *  清除 body 上的同名历史值，避免旧值残留覆盖新写入。 */
  private _applyPaletteNow(hue: number, lightnessOffset: number, isDark: boolean, saturation = 100): void {
    if (this._suppressed) return; // restoreDefaults 在防抖窗口内被调用
    const vars = ThemeBridge.computeObsidianVars(hue, lightnessOffset, isDark, saturation);
    const html = ThemeBridge.cssRoot();
    for (const [key, value] of Object.entries(vars)) {
      html.setProperty(key, value);
      activeDocument.body.style.removeProperty(key); // 清理历史写在 body 上的旧值
    }
  }

  /** 一次性清理历史遗留的原生颜色行内变量。
   *  插件已彻底停止往 Obsidian 原生界面写色，这里把老版本写过的一切变量从 html/body 清掉，
   *  让原生配色完全回到 Obsidian 主题手上（消除明暗切换断层/闪烁/色块）。 */
  static clearLegacyBackgroundVars(): void {
    if (typeof activeDocument === 'undefined' || !activeDocument.body) return;
    const all = new Set<string>([
      ...ThemeBridge.INJECTED_VARS,
      ...ThemeBridge.NO_WRITE_VARS,
      ...ThemeBridge.READER_VARS,
      '--bm-hue', '--bm-lightness-offset', '--bm-saturation-scale',
    ]);
    for (const key of all) {
      ThemeBridge.cssRoot().removeProperty(key);
      activeDocument.body.style.removeProperty(key);
      if (activeDocument.documentElement) {
        activeDocument.documentElement.style.removeProperty(key);
      }
    }
  }

  /** 清除注入的 CSS 变量，恢复 Obsidian 主题默认值 */
  restoreDefaults(): void {
    this._suppressed = true;
    // 清除挂起的 trailing 定时器并复位 leading 标记，确保下次 applyPalette 首帧立即生效
    if (this._paletteSyncTimer) {
      window.clearTimeout(this._paletteSyncTimer);
      this._paletteSyncTimer = null;
    }
    this._paletteLeading = false;
    this._lastPalette = null; // 清空调色缓存：同步关闭后不再随主题切换重算
    for (const key of ThemeBridge.INJECTED_VARS) {
      ThemeBridge.cssRoot().removeProperty(key);
      activeDocument.body.style.removeProperty(key); // 兼容清理历史 body 旧值
    }
  }

  /** 进程级单例，供 onunload 等无实例上下文处恢复默认（与 AppAPI 持有的实例相互独立，避免 _suppressed 跨实例干扰 H9） */
  private static _default: ThemeBridge | null = null;
  static get default(): ThemeBridge {
    return (this._default ??= new ThemeBridge());
  }

  /**
   * 恢复【全部】实例注入的 CSS 变量（设置面板关闭「将调色同步到 Obsidian」/ 插件 onunload 时调用）。
   *
   * 修复：原先仅调 ThemeBridge.default.restoreDefaults()，但每个视图（主复盘/画中卷/归档）
   * 的 AppAPI 各持有独立 ThemeBridge 实例，applyPalette 的 leading/trailing 防抖状态
   * （_paletteSyncTimer / _paletteLeading / _suppressed）互不相通。若用户在拖动色相后的
   * 50ms 防抖窗口内关闭同步开关，default 单例的清理无法取消 AppAPI 实例的 trailing
   * 定时器——其 _applyPaletteNow 会在变量被清空后重新写回 body（Obsidian 界面闪回调色态）。
   * 此方法遍历 registry 清理全部实例，再兜底清理 default 单例（default 从不 applyPalette，
   * 属防御性调用，保持与旧行为兼容）。
   */
  static restoreAllDefaults(): void {
    ThemeBridge.registry.forEach((bridge) => bridge.restoreDefaults());
    ThemeBridge.default.restoreDefaults();
    ThemeBridge._sharedPalette = null; // 同步关闭：清掉共享调色，新视图首帧不再带旧调色
  }

  /**
   * 明暗切换时统一重算：4 个视图各有一个 ThemeBridge 实例，若每个都各自
   * reapplyOnThemeChange，会连续写 4 次 body 行内变量，且各自 50ms trailing 定时器
   * 可能在切换后才回写旧色 → 偶发闪烁 + 颜色断层。这里取消所有实例的 pending 定时器，
   * 再用「当前 body 明暗」只写一次，消除竞态。
   */
  private static _reapplyScheduled = false;
  static reapplyAllOnThemeChange(): void {
    // 4 个视图的 css-change 会在同一帧各调一次：合并到 microtask，只执行一次写入
    if (ThemeBridge._reapplyScheduled) return;
    ThemeBridge._reapplyScheduled = true;
    queueMicrotask(() => {
      ThemeBridge._reapplyScheduled = false;
      ThemeBridge._reapplyAllNow();
    });
  }

  private static _reapplyAllNow(): void {
    const isDark = activeDocument.body.classList.contains('theme-dark');
    const all = new Set<ThemeBridge>(ThemeBridge.registry);
    all.add(ThemeBridge.default);
    // 先取消所有实例的防抖定时器，防止切换后旧 isDark 的 trailing 回写
    all.forEach((bridge) => {
      if (bridge._paletteSyncTimer) {
        window.clearTimeout(bridge._paletteSyncTimer);
        bridge._paletteSyncTimer = null;
      }
      bridge._paletteLeading = false;
    });
    // 只用最近一次调色值写一次（取任一有缓存的实例）
    let src: ThemeBridge | null = null;
    for (const bridge of all) if (bridge._lastPalette) { src = bridge; break; }
    if (!src || !src._lastPalette) return;
    const p = src._lastPalette;
    all.forEach((bridge) => { bridge._lastPalette = { ...p, isDark }; });
    src._applyPaletteNow(p.hue, p.lightnessOffset, isDark, p.saturation);
  }
}
