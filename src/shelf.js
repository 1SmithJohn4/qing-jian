// 书架排序与自定义拖拽重排纯逻辑（无 DOM 依赖，可单元测试）

export const SHELF_SORT_MODES = ['recent', 'added', 'title', 'custom'];

/** 任意输入（旧设置/损坏值）→ 合法排序模式，默认 recent */
export function normalizeShelfSort(mode) {
  return SHELF_SORT_MODES.includes(mode) ? mode : 'recent';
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
