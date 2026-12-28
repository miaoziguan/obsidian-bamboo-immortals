/**
 * 旧内置纸样拆分上架后的「更新即静默安装」迁移。
 *
 * 背景：原内置的六款装饰便签（书燕/红绸/若水/腾云/举火/映月）已从插件端移除，
 * 改为 bamboo-material-market 的 paper 素材（同名中文 id，v1.0.0，视觉 1:1）。
 * 既有用户的便签 paper 字段会在 webapp 侧从旧英文 id 迁移为中文名；
 * 若仅靠用户手动去素材市场下载，更新后旧便签会暂时变回默认素笺，体验倒退。
 *
 * 故在「画中卷」视图挂载 iframe 之前由宿主静默拉齐这六款并落盘 + 记入
 * materialInstalled：webapp 的 _restoreInstalled 随即按 id 读回源码、注入 CSS，
 * 旧便签无需用户操作即恢复原貌。全程无 Toast、无弹窗；失败不阻塞视图打开，
 * 且不置完成标记，下次打开自动重试。
 */
import { fetchMarketText } from './marketSources';
import type { BambooReviewSettings } from '../settings/PluginSettings';

/** 素材落盘目录（Vault 相对路径）：与 AppAPI 的素材安装目录同源 */
export const MATERIAL_DIR = '竹林便签素材';
/** 六款从内置拆出的 paper 素材名（与素材市场 id/name 一致） */
export const LEGACY_MARKET_PAPERS = ['书燕', '红绸', '若水', '腾云', '举火', '映月'] as const;
export const LEGACY_MARKET_PAPER_VERSION = '1.0.0';
const RAW_MATERIAL_BASE = 'https://raw.githubusercontent.com/miaoziguan/bamboo-material-market/main/materials/';

export interface LegacyPaperMigrationDeps {
  settings: BambooReviewSettings;
  saveSettings: () => Promise<void>;
  writeText: (path: string, content: string) => Promise<void>;
}

export interface LegacyPaperMigrationResult {
  installed: string[];
  skipped: string[];
  failed: string[];
  /** 六款全部齐备（含本次装好与先前已装） */
  done: boolean;
}

/** 并发去重：同一会话里多个画中卷 leaf 同时 onOpen 时只迁一次 */
let inflight: Promise<LegacyPaperMigrationResult> | null = null;

export function ensureLegacyMarketPapers(deps: LegacyPaperMigrationDeps): Promise<LegacyPaperMigrationResult> {
  if (deps.settings.legacyPapersMigrated) {
    return Promise.resolve({ installed: [], skipped: [...LEGACY_MARKET_PAPERS], failed: [], done: true });
  }
  if (inflight) return inflight;
  inflight = migrateLegacyMarketPapers(deps).finally(() => { inflight = null; });
  return inflight;
}

export async function migrateLegacyMarketPapers(deps: LegacyPaperMigrationDeps): Promise<LegacyPaperMigrationResult> {
  const { settings, saveSettings, writeText } = deps;
  if (settings.legacyPapersMigrated) {
    return { installed: [], skipped: [...LEGACY_MARKET_PAPERS], failed: [], done: true };
  }
  const installedMap = settings.materialInstalled || (settings.materialInstalled = {});

  const installed: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];

  await Promise.all(LEGACY_MARKET_PAPERS.map(async (name) => {
    // 用户已手动装过（可能已是更高版本）→ 保留其版本记录，不覆盖
    if (installedMap[name]) {
      skipped.push(name);
      return;
    }
    try {
      // 只传原始中文名：marketUrlCandidates 内部会对路径统一 encodeURI，勿在此提前编码（会双重编码成 %25E4…）
      const url = RAW_MATERIAL_BASE + name + '.js';
      const code = await fetchMarketText(url);
      if (!code.includes('__bamboo_material_' + name)) throw new Error('不是有效的竹林素材文件');
      await writeText(`${MATERIAL_DIR}/${name}.js`, code);
      installedMap[name] = {
        version: LEGACY_MARKET_PAPER_VERSION,
        installedAt: Date.now(),
      };
      installed.push(name);
    } catch (e) {
      failed.push(name);
      console.warn(`[LegacyPapers] 静默安装「${name}」失败:`, e instanceof Error ? e.message : e);
    }
  }));

  const done = failed.length === 0;
  if (done) settings.legacyPapersMigrated = true;
  if (installed.length > 0 || done) await saveSettings();
  return { installed, skipped, failed, done };
}
