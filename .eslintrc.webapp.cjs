/**
 * webapp 前端 JS 的 ESLint 配置（独立于根 .eslintrc.cjs，使用 --no-eslintrc 单独加载）。
 *
 * 为什么独立：根配置面向宿主 TS（type-aware、no-explicit-any 等），而 webapp 是
 * 被 bundle-webapp.mjs 打包的普通浏览器 JS，两套规则不可混用。
 *
 * 为什么是「窄规则集」而不是 eslint:recommended：
 *   - webapp 各模块大量依赖「文件尾挂 window」的隐式全局契约（loadModule 会剥离
 *     import/export），no-undef 会系统性误报 1635 处（74 个符号来自 window 清单）；
 *   - no-unused-vars 存量 322 处，直接开会制造噪音并逼人 disable。
 * 因此这里只启用「与全局无关、确定性、现存 0 违规」的规则；后续收紧（接入
 * window 清单作为 globals、清理存量未用变量）应单独评审，不一次全开。
 *
 * 注意：npm run lint:webapp 刻意不带 --report-unused-disable-directives —— webapp
 * 里既有 4 条 disable 注释（no-console x3 / no-await-in-loop x1），指向的规则本配置
 * 未启用，带上会把这 4 条误报成「无用指令」。等对应规则正式启用时再加回。
 */
module.exports = {
  root: true,
  parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
  env: { browser: true, es2022: true },
  rules: {
    'no-dupe-keys': 'error',
    'no-duplicate-case': 'error',
    'no-unreachable': 'error',
    'no-const-assign': 'error',
    'no-redeclare': 'error',
    'no-func-assign': 'error',
    'no-import-assign': 'error',
    'no-dupe-class-members': 'error',
    'no-dupe-args': 'error',
    'no-cond-assign': ['error', 'except-parens'],
    'no-self-assign': 'error',
    'no-unsafe-finally': 'error',
    'no-unsafe-negation': 'error',
    'no-unsafe-optional-chaining': 'error',
    'no-compare-neg-zero': 'error',
    'no-fallthrough': 'error',
    'no-setter-return': 'error',
    'for-direction': 'error',
    'getter-return': 'error',
    'no-empty-pattern': 'error',
    'no-undef-init': 'error',
  },
  overrides: [
    {
      // 测试文件跑在 jest 环境（tests 目录与配套 __helpers__）
      files: ['**/tests/**'],
      env: { jest: true, node: true },
    },
  ],
};
