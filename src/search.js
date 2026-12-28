// 全文搜索纯逻辑（TXT/EPUB/PDF 共用，可单元测试）

export const SEARCH_RESULT_LIMIT = 50000;
export const SEARCH_PAGE_SIZE = 50;

/** 计算分页渲染后的目标条数：每次增量加载 pageSize 条，不超过 total */
export function nextSearchRenderCount(currentCount, totalCount, pageSize = SEARCH_PAGE_SIZE) {
  const total = Math.max(0, Math.floor(Number(totalCount)) || 0);
  const size = Math.max(1, Math.floor(Number(pageSize)) || SEARCH_PAGE_SIZE);
  const cur = Math.max(0, Math.floor(Number(currentCount)) || 0);
  return Math.min(total, cur + size);
}

/**
 * 在一段文本中查找全部命中。
 * 返回 [{index, length, before, match, after}]，before/after 为上下文片段（带省略号）。
 */
export function findMatches(text, query, { caseSensitive = false, limit = SEARCH_RESULT_LIMIT, context = 36 } = {}) {
  const q = String(query || '');
  if (!q || !text) return [];
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? q : q.toLowerCase();
  const out = [];
  let from = 0;
  while (out.length < limit) {
    const idx = hay.indexOf(needle, from);
    if (idx < 0) break;
    const start = Math.max(0, idx - context);
    const end = Math.min(text.length, idx + q.length + context);
    out.push({
      index: idx,
      length: q.length,
      before: (start > 0 ? '…' : '') + text.slice(start, idx).replace(/\s+/g, ' '),
      match: text.slice(idx, idx + q.length),
      after: text.slice(idx + q.length, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : ''),
    });
    from = idx + Math.max(1, q.length);
  }
  return out;
}

/**
 * 分片搜索多个单元（章节/页），避免大书卡死 UI。
 * units: [{key, label, text}] 或异步取文本的 [{key, label, loadText: async () => string}]
 * options: {caseSensitive, limit, chunkSize, onProgress(done,total), isCancelled()}
 * 返回 {results: [{unitKey, unitLabel, unitIndex, matchIndex(单元内序号), index, before, match, after}],
 *       truncated: 是否因达到上限提前结束, cancelled}
 */
export async function searchUnits(units, query, options = {}) {
  const {
    caseSensitive = false, limit = SEARCH_RESULT_LIMIT,
    chunkSize = 8, onProgress = null, isCancelled = null,
  } = options;
  const results = [];
  let truncated = false;
  for (let i = 0; i < units.length; i++) {
    if (isCancelled && isCancelled()) return { results, truncated, cancelled: true };
    const unit = units[i];
    const text = unit.text != null ? unit.text : await unit.loadText();
    const remaining = limit - results.length;
    const matches = findMatches(text || '', query, { caseSensitive, limit: remaining + 1 });
    if (matches.length > remaining) truncated = true;
    matches.slice(0, remaining).forEach((m, j) => {
      results.push({
        unitKey: unit.key, unitLabel: unit.label, unitIndex: i,
        matchIndex: j, index: m.index, before: m.before, match: m.match, after: m.after,
      });
    });
    if (onProgress) onProgress(i + 1, units.length);
    if (truncated) break;
    // 每处理 chunkSize 个单元让出主线程，保持界面可响应/可取消
    if ((i + 1) % chunkSize === 0) await new Promise((r) => setTimeout(r, 0));
  }
  return { results, truncated, cancelled: false };
}

/**
 * PDF 文本项拼接：items 为 pdf.js textContent.items（{str, hasEOL}）。
 * 返回 {text, offsets:[{start,end}]}，offsets 与 items 一一对应，
 * 用于把搜索命中位置映射回文本层 span 做高亮。
 */
export function joinPdfTextItems(items) {
  let text = '';
  const offsets = [];
  for (const item of items) {
    const str = item.str || '';
    offsets.push({ start: text.length, end: text.length + str.length });
    text += str;
    if (item.hasEOL) text += '\n';
    else if (str && !/\s$/.test(str)) text += ' ';
  }
  return { text, offsets };
}

/** 命中区间 [index, index+length) 覆盖了哪些文本项（返回下标数组） */
export function itemsForMatch(offsets, index, length) {
  const end = index + length;
  const out = [];
  offsets.forEach((o, i) => {
    if (o.end > index && o.start < end && o.end > o.start) out.push(i);
  });
  return out;
}

/** 书签摘录：从一段文本里截取适合展示的片段 */
export function makeExcerpt(text, maxLen = 90) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, maxLen) + '…';
}
