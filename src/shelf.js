// 书架排序、筛选、封面配色与章节进度纯逻辑（无 DOM 依赖，可单元测试）

export const SHELF_SORT_MODES = ['recent', 'added', 'title', 'custom'];
export const SHELF_STATUS_FILTERS = ['all', 'reading', 'unread', 'done'];

// 低饱和度纸感/水墨默认封面色板（保持暖白克制美学）
export const COVER_PALETTES = [
  { bg: '#26343A', fg: '#F4F2EC', accent: '#C87A5C' }, // 墨青
  { bg: '#4A3C35', fg: '#F5F2EC', accent: '#D08B6B' }, // 赭灰
  { bg: '#2F3D36', fg: '#F3F2EC', accent: '#C48466' }, // 苍绿
  { bg: '#2E3442', fg: '#F3F2EC', accent: '#CB8265' }, // 靛灰
  { bg: '#473133', fg: '#F5F2EC', accent: '#D48A6E' }, // 绛棕
  { bg: '#32312E', fg: '#F4F2EC', accent: '#D97757' }, // 砚灰
];

/** 根据书名稳定生成默认封面配色 */
export function coverToneForTitle(title) {
  const s = String(title || '');
  let hash = 2166136261;
  for (let i = 0; i < s.length; i++) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const idx = Math.abs(hash) % COVER_PALETTES.length;
  return COVER_PALETTES[idx];
}

/** 任意输入（旧设置/损坏值）→ 合法排序模式，默认 recent */
export function normalizeShelfSort(mode) {
  return SHELF_SORT_MODES.includes(mode) ? mode : 'recent';
}

/** 任意输入 → 合法状态筛选 */
export function normalizeShelfStatus(status) {
  return SHELF_STATUS_FILTERS.includes(status) ? status : 'all';
}

/** 书籍阅读状态分类 */
export function bookReadStatus(book) {
  const pct = Math.round(Number(book?.progress?.percent) || 0);
  if (pct >= 100) return 'done';
  if (pct > 0) return 'reading';
  return 'unread';
}

/** 按关键词与阅读状态筛选书籍 */
export function filterBooks(books, { query = '', status = 'all' } = {}) {
  const list = Array.isArray(books) ? books : [];
  const q = String(query || '').trim().toLowerCase();
  const st = normalizeShelfStatus(status);
  return list.filter((book) => {
    if (st !== 'all' && bookReadStatus(book) !== st) return false;
    if (!q) return true;
    const title = String(book?.title || '').toLowerCase();
    const author = String(book?.author || '').toLowerCase();
    return title.includes(q) || author.includes(q);
  });
}

/** 导入去重检测：优先按内容指纹，其次按格式+大小+书名 */
export function findDuplicateBook(books, candidate) {
  if (!Array.isArray(books) || !candidate) return null;
  const fp = candidate.fingerprint || '';
  if (fp) {
    const byFp = books.find((b) => b.fingerprint && b.fingerprint === fp);
    if (byFp) return byFp;
  }
  const title = String(candidate.title || '').trim();
  const size = Number(candidate.size) || 0;
  const format = candidate.format || '';
  if (size > 0 && format) {
    return books.find(
      (b) => b.format === format && Number(b.size) === size && String(b.title || '').trim() === title,
    ) || null;
  }
  return null;
}

/** 按模式排序书籍列表（不修改原数组） */
export function sortBooks(books, mode = 'recent', customOrder = []) {
  const list = Array.isArray(books) ? [...books] : [];
  const sortMode = normalizeShelfSort(mode);
  if (sortMode === 'title') {
    return list.sort((a, b) =>
      String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN', { numeric: true }),
    );
  }
  if (sortMode === 'added') {
    return list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  }
  if (sortMode === 'custom') {
    const rank = new Map();
    (Array.isArray(customOrder) ? customOrder : []).forEach((id, i) => rank.set(id, i));
    return list.sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id) : -1;
      const rb = rank.has(b.id) ? rank.get(b.id) : -1;
      if (ra !== rb) return ra - rb;
      // 未收录在自定义顺序中的新书排在最前（按添加/阅读时间倒序）
      return (b.addedAt || b.lastReadAt || 0) - (a.addedAt || a.lastReadAt || 0);
    });
  }
  // default: recent
  return list.sort((a, b) => (b.lastReadAt || b.addedAt || 0) - (a.lastReadAt || a.addedAt || 0));
}

/** 把 fromIdx 位置的元素移动到 toIdx 位置，返回新 ID 数组 */
export function moveBookId(ids, fromIdx, toIdx) {
  const list = Array.isArray(ids) ? [...ids] : [];
  if (fromIdx < 0 || fromIdx >= list.length || toIdx < 0 || toIdx >= list.length || fromIdx === toIdx) {
    return list;
  }
  const [item] = list.splice(fromIdx, 1);
  list.splice(toIdx, 0, item);
  return list;
}

/** 书架卡片进度文案：如「100/505 章」「0/4151 章」「12/240 页」 */
export function formatBookProgress(book) {
  const total = Math.max(0, Math.floor(Number(book?.totalUnits)) || 0);
  const isPdf = book?.format === 'pdf';
  const unit = isPdf ? '页' : '章';
  if (total === 0) return `0 ${unit}`;
  const p = book?.progress && typeof book.progress === 'object' ? book.progress : {};
  const pctRaw = Number(p.percent) || 0;
  const chIdx = Math.max(0, Math.floor(Number(p.chapterIndex)) || 0);
  const page = Math.max(1, Math.floor(Number(p.page)) || 1);
  const hasStarted = pctRaw > 0 || (isPdf ? page > 1 : chIdx > 0);
  if (!hasStarted) return `0/${total} ${unit}`;
  const current = isPdf ? Math.min(total, page) : Math.min(total, chIdx + 1);
  return `${current}/${total} ${unit}`;
}
