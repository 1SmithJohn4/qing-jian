// 本地数据备份与恢复纯逻辑（导出/导入设置、排序、阅读时长统计、书签与划线批注）

import { normalizeStats, pruneOldDaily } from './stats.js';
import { normalizeShelfSort } from './shelf.js';
import { normalizeHighlight } from './highlights.js';

export const BACKUP_SCHEMA = 'qing-jian-backup';
export const BACKUP_VERSION = 2;

export function buildBackupPayload({
  appVersion = '1.0.3',
  settings = {},
  shelfSort = 'recent',
  shelfOrder = [],
  readingStats = null,
  bookmarks = [],
  highlights = [],
} = {}) {
  return {
    schema: BACKUP_SCHEMA,
    version: BACKUP_VERSION,
    appVersion,
    exportedAt: new Date().toISOString(),
    settings: { ...settings },
    shelfSort: normalizeShelfSort(shelfSort),
    shelfOrder: Array.isArray(shelfOrder) ? shelfOrder.filter((id) => typeof id === 'string') : [],
    readingStats: pruneOldDaily(normalizeStats(readingStats)),
    bookmarks: Array.isArray(bookmarks)
      ? bookmarks.filter((b) => b && typeof b.id === 'string' && typeof b.bookId === 'string')
      : [],
    highlights: Array.isArray(highlights)
      ? highlights.map(normalizeHighlight).filter(Boolean)
      : [],
  };
}

export function parseBackupPayload(rawText) {
  let data;
  try {
    data = JSON.parse(String(rawText || ''));
  } catch {
    throw new Error('备份文件不是有效的 JSON 格式');
  }
  if (!data || typeof data !== 'object' || data.schema !== BACKUP_SCHEMA) {
    throw new Error('不是青简导出的备份文件');
  }
  const settings = data.settings && typeof data.settings === 'object' ? { ...data.settings } : null;
  const shelfSort = normalizeShelfSort(data.shelfSort);
  const shelfOrder = Array.isArray(data.shelfOrder)
    ? data.shelfOrder.filter((id) => typeof id === 'string')
    : [];
  const readingStats = pruneOldDaily(normalizeStats(data.readingStats));
  const bookmarks = Array.isArray(data.bookmarks)
    ? data.bookmarks.filter((b) => b && typeof b.id === 'string' && typeof b.bookId === 'string')
    : [];
  const highlights = Array.isArray(data.highlights)
    ? data.highlights.map(normalizeHighlight).filter(Boolean)
    : [];
  return {
    appVersion: typeof data.appVersion === 'string' ? data.appVersion : '',
    exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : '',
    settings,
    shelfSort,
    shelfOrder,
    readingStats,
    bookmarks,
    highlights,
  };
}
