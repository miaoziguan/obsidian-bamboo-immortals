/**
 * 边界禁区模式（唯一真源）。
 *
 * 由 pre-commit 待提交扫描（scripts/check-boundaries.mjs）与产物巡检
 * （scripts/check-bundle-freshness.mjs）共用，避免两处口径漂移。
 *
 * 真实形态 vs 测试桩：`BRI-SECRET` / `sk-secret` 仅允许出现在 tests/，
 * 长度与分组都远短于真实密钥，故下列正则天然放行桩、只拦真实形态。
 */

export const SECRET_PATTERNS = [
  { name: 'sk- 密钥', re: /sk-[A-Za-z0-9_-]{20,}/g },
  // 真实 BRI 码内容为十六进制；XXXX 占位模板与 BRI-SECRET 桩均不匹配
  { name: 'BRI- 激活码（分组形态）', re: /BRI-[0-9A-F]{4}(?:-[0-9A-F]{4}){5,}/gi },
  { name: 'BRI- 激活码（紧凑形态）', re: /BRI-[0-9A-F]{20,}/gi },
];

export const VAULT_PATH_PATTERNS = [
  { name: '用户 vault 绝对路径', re: /\/Users\/[^/\s"'`<>]+(?:\/[^/\s"'`<>]+)*\/obsidian-vault/g },
  { name: '用户插件目录绝对路径', re: /\/Users\/[^/\s"'`<>]+(?:\/[^/\s"'`<>]+)*\/\.obsidian\/plugins\/bamboo-immortals/g },
];

/** 顺序闸：--tags 会把所有标签（含镜像/备用通道标签）一次性推上线，抢在正式 Release 之前 */
export const ORDER_GATE_PATTERNS = [
  { name: '顺序闸违例（git push --tags 绕过正式 Release）', re: /git\s+push\b[^\n]*--tags/g },
];

export const ALL_TEXT_PATTERNS = [...SECRET_PATTERNS, ...VAULT_PATH_PATTERNS, ...ORDER_GATE_PATTERNS];

/** 禁区文件名：*.token / .env*（.env.example 除外） / 追踪 vault 内容 */
export function forbiddenPath(relPath) {
  const p = String(relPath).replace(/\\/g, '/');
  if (/(^|\/)obsidian-vault(\/|$)/.test(p)) return 'vault 内容不得进入代码仓';
  if (/\.token$/i.test(p)) return '*.token 令牌文件禁止入仓';
  if (/(^|\/)\.env(?:\..*)?$/.test(p) && !/(^|\/)\.env\.example$/.test(p)) return '.env 密钥文件禁止入仓';
  return null;
}

/** 日志脱敏：不把完整密钥或真实用户名写进 CI 日志 */
export function maskHit(text) {
  if (/^(sk-|BRI-)/.test(text)) return text.slice(0, 4) + '***' + text.slice(-2);
  return text.replace(/\/Users\/[^/]+\//, '/Users/<user>/');
}

/** 扫描任意文本，返回命中说明列表（空数组 = 通过） */
export function scanBoundaryText(text) {
  const hits = [];
  const src = String(text == null ? '' : text);
  for (const { name, re } of ALL_TEXT_PATTERNS) {
    for (const m of src.matchAll(re)) hits.push(`${name}: ${maskHit(m[0])}`);
  }
  return hits;
}
