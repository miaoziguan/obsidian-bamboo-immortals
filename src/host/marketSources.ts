/**
 * 市场下载源：把 raw.githubusercontent.com 链接展开成「多源候选」。
 *
 * 背景：raw.githubusercontent.com 在部分网络环境（国内常见）被 DNS 污染解析到 0.0.0.0，
 * 直连立即失败 —— 表现为市场清单拉不到、主题/模块点安装后「安装失败，重试」。
 *
 * 排序原则：新鲜源优先，陈旧 CDN 垫底。2026-12-24 实测确认：jsDelivr 对 @main 分支引用的
 * 缓存**不会因 ?t=Date.now() 失效**——市场推送后仍返回旧清单（妙02 已发 1.1.0，jsDelivr 仍吐
 * 1.0.0，用户因此收不到「可更新」；窗台模块曾因此把 v0.2.1 当 v0.3.21 装回）。
 * 故 jsDelivr 绝不能排在任一新鲜源之前，只能作为全部实时源都不可达时的最后兜底；
 * 市场仓库的发布工作流会在 push 后自动 purge jsDelivr，双保险。顺序为：
 *
 *   1) GitHub API（api.github.com，Accept: raw）：实时无缓存，最新鲜；但常被限流，可能跳过。
 *   2) 实时代理镜像（ghproxy.net / gh-proxy.com）：直接代理 GitHub 原始文件、不做陈旧 CDN 缓存，
 *      国内可达且恒为最新——从根上规避「推送后 jsDelivr 仍吐旧版」的坑。
 *   3) 原 raw 链接：海外用户与有代理用户的直连新鲜源。
 *   4) jsDelivr CDN（@main）：仅当以上全部失败才用；保留 ?t= 参数，但不再指望它破除分支缓存。
 *
 * 任一源成功即止；原 raw 链接始终在 jsDelivr 之前。
 *
 * 候选展开为纯函数、零 Obsidian 依赖，便于单测（见 src/host/__tests__/marketSources.test.ts）；
 * 文本拉取 fetchMarketText 供市场处理器与旧内置纸样静默迁移共用同一套多源回退。
 */
import { requestUrl } from 'obsidian';

const RAW_RE = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/;

/**
 * 实时代理镜像：直接代理 GitHub 原始文件、不做陈旧 CDN 缓存。
 * 用于国内网络下绕过 jsDelivr @main 的缓存延迟，保证「推送即见」。
 * 顺序即优先级；2026-12-24 无代理实测 ghproxy.net 与 gh-proxy.com 均可达且返回最新 manifest。
 * 可按需增删（均应为「前缀 + 原始 raw URL」形态）。
 */
const LIVE_MIRRORS = [
  'https://ghproxy.net/',
  'https://gh-proxy.com/',
];

export function marketUrlCandidates(rawUrl: string): string[] {
  const out: string[] = [];
  const m = RAW_RE.exec(rawUrl);
  if (m) {
    const [, owner, repo, branch, rest] = m;
    // 主题/模块名可能是中文（如 荷塘鱼影.js），必须编码后才能作为 URL 路径使用
    const path = encodeURI(rest);
    const raw = `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path}`;
    // 1) GitHub API：实时无缓存，最新鲜（国内常因限流/阻断失败，作首选但可能跳过）
    out.push(`https://api.github.com/repos/${owner}/${repo}/contents/${path}?ref=${branch}`);
    // 2) 实时代理镜像：直接代理 GitHub、无陈旧缓存，国内可达且恒为最新
    for (const mirror of LIVE_MIRRORS) {
      out.push(`${mirror}${raw}`);
    }
    // 3) 原 raw 链接：海外 / 有代理用户的新鲜直连源，必须排在 jsDelivr 之前
    out.push(raw);
    // 4) jsDelivr @main：实测 ?t= 无法破除分支缓存，仅作全部实时源失败后的最后兜底
    out.push(`https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${path}?t=${Date.now()}`);
  }
  out.push(encodeURI(rawUrl));
  return out;
}

/** GitHub API 源默认返回 { content: base64 } 包装，加此 Accept 才回原始文件内容 */
export function isGithubApiUrl(url: string): boolean {
  return url.indexOf('api.github.com') !== -1;
}

export const GITHUB_RAW_ACCEPT = 'application/vnd.github.raw';

/** 依次尝试各源取回文本，任一成功即止；全部失败抛出含各源失败原因的错误 */
export async function fetchMarketText(rawUrl: string): Promise<string> {
  const failures: string[] = [];
  for (const url of marketUrlCandidates(rawUrl)) {
    try {
      const headers = isGithubApiUrl(url) ? { Accept: GITHUB_RAW_ACCEPT } : undefined;
      const resp = await requestUrl({ url, method: 'GET', headers });
      if (resp.status < 200 || resp.status >= 300) {
        failures.push(`${url} → HTTP ${resp.status}`);
        continue;
      }
      const text = resp.text;
      if (typeof text === 'string' && text.trim().length > 0) return text;
      failures.push(`${url} → 空响应`);
    } catch (e) {
      failures.push(`${url} → ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  throw new Error(`所有源均拉取失败（${failures.join('；')}）`);
}
