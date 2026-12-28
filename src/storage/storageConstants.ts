/**
 * 数据安全目录与保留策略常量（VaultStorage / VaultBackup / AutoRecovery 共用，防止目录名漂移）。
 */
export const SNAPSHOTS_FOLDER = '_snapshots';
export const TRASH_FOLDER = '_trash';
/** 软删除保留天数：超过此期限的回收项在快照维护时自动清理 */
export const TRASH_KEEP_DAYS = 30;
