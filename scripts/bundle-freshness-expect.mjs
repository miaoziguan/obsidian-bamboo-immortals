/**
 * 产物关键实现字面量清单（唯一真源）。
 *
 * 由 check-bundle-freshness.mjs（事后产物巡检）与 esbuild.config.mjs（onEnd 产物守卫）
 * 共同引用，避免两处各维护一份、新增关键字面量时漏同步。
 * 每条都要能回答「它消失了我怎么知道」；只用 ASCII 字面量（esbuild charset=ascii 不改写）。
 */
export const EXPECT = {
  'main.js': [
    // quarantineCorruptFile 的路径模板 `${path}.corrupt-${stamp}`：损坏文件隔离留档。
    // 它曾从产物中消失过一次（7116613c），后果是防数据丢失机制静默失效且无人察觉。
    '.corrupt-',
    // app:ready 版本协商读取的 payload 键。曾长期「定义了但没人读」，是装饰品。
    'protocolVersion',
  ],
  'webapp/app.html': [
    'protocolVersion',
    // 协议注册表的补登记项（曾 8 个类型两边都漏登）；兼作「webapp 产物确实重建过」的探针
    'app:revealed',
  ],
  'webapp/scroll.html': [
    'protocolVersion',
    // 横向素材市场可点折叠的竖排系列按钮；缺失即货架折叠入口未进运行时产物
    'bm-shelf-series',
  ],
  'webapp/archive.html': ['protocolVersion'],
};
