// 正文划线摘录 / 批注纯逻辑（色板校验、Markdown 导出、字符偏移与 DOM 渲染）

export const HIGHLIGHT_COLORS = ['amber', 'sage', 'slate', 'rose'];

export const HIGHLIGHT_COLOR_LABELS = {
  amber: '暖黄',
  sage: '青灰',
  slate: '雾蓝',
  rose: '淡陶',
};

export function normalizeHighlightColor(color) {
  return HIGHLIGHT_COLORS.includes(color) ? color : 'amber';
}

/**
 * 决定选区悬浮条的停靠方式，避免在触屏端被 Android/iOS 原生「复制/全选/分享」菜单或软键盘遮挡：
 * - 'top'：停靠顶部安全区（选区在下半屏，或正在输入批注时）
 * - 'bottom'：停靠底部安全区（选区在上半屏）
 * - 'anchor'：贴近选区/高亮位置（桌面端，或点击已有划线时无系统弹窗）
 */
export function computeSelectionBarMode({
  rectTop = 0,
  viewportHeight = 800,
  isTouch = false,
  isExistingMark = false,
  noteOpen = false,
} = {}) {
  if (noteOpen) return 'top';
  if (!isTouch || isExistingMark) return 'anchor';
  return rectTop >= viewportHeight * 0.45 ? 'top' : 'bottom';
}

export function normalizeHighlight(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || typeof raw.bookId !== 'string') return null;
  const start = Math.max(0, Math.floor(Number(raw.startOffset) || 0));
  const end = Math.max(start, Math.floor(Number(raw.endOffset) || start));
  const text = String(raw.text || '').trim();
  if (!text) return null;
  return {
    id: raw.id,
    bookId: raw.bookId,
    chapterIndex: Math.max(0, Math.floor(Number(raw.chapterIndex) || 0)),
    chapterTitle: String(raw.chapterTitle || ''),
    startOffset: start,
    endOffset: end,
    text,
    note: String(raw.note || '').trim(),
    color: normalizeHighlightColor(raw.color),
    createdAt: Number(raw.createdAt) || Date.now(),
  };
}

/** 导出为整洁的 Markdown 读书笔记（按章节分组） */
export function formatHighlightsMarkdown(bookTitle, highlights) {
  const title = String(bookTitle || '读书笔记').trim();
  const list = (Array.isArray(highlights) ? highlights : [])
    .map(normalizeHighlight)
    .filter(Boolean)
    .sort((a, b) => (a.chapterIndex - b.chapterIndex) || (a.startOffset - b.startOffset) || (a.createdAt - b.createdAt));

  const lines = [`# 《${title}》读书笔记`, ''];
  if (!list.length) {
    lines.push('暂无划线或批注。');
    return lines.join('\n');
  }
  lines.push(`共 ${list.length} 条摘录 · 导出于 ${new Date().toISOString().slice(0, 10)}`, '');
  let lastCh = null;
  for (const h of list) {
    const chLabel = h.chapterTitle || `第 ${h.chapterIndex + 1} 章`;
    if (chLabel !== lastCh) {
      lines.push(`## ${chLabel}`, '');
      lastCh = chLabel;
    }
    const quoted = h.text.split(/\r?\n/).map((l) => `> ${l}`).join('\n');
    lines.push(quoted);
    if (h.note) {
      lines.push('', `批注：${h.note}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** 计算 DOM Range 在容器内的字符起止偏移（用于跨重分页持久化定位） */
export function computeTextRangeOffsets(container, range) {
  if (!container || !range || !container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    return null;
  }
  try {
    const preStart = document.createRange();
    preStart.selectNodeContents(container);
    preStart.setEnd(range.startContainer, range.startOffset);
    const startOffset = preStart.toString().length;

    const preEnd = document.createRange();
    preEnd.selectNodeContents(container);
    preEnd.setEnd(range.endContainer, range.endOffset);
    const endOffset = preEnd.toString().length;

    if (endOffset <= startOffset) return null;
    return { startOffset, endOffset };
  } catch {
    return null;
  }
}

/** 移除容器内所有划线 <mark class="reader-hl"> 标签并合并文本节点 */
export function clearHighlightMarks(container) {
  if (!container) return;
  container.querySelectorAll('mark.reader-hl').forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
  });
  container.normalize();
}

/**
 * 将当前章节的划线记录按字符偏移包裹为 <mark class="reader-hl reader-hl-...">。
 * 安全拆分文本节点，支持跨多段/内联标签划线。
 */
export function applyHighlightMarks(container, highlightsForChapter) {
  if (!container || !Array.isArray(highlightsForChapter) || !highlightsForChapter.length) return 0;
  clearHighlightMarks(container);
  const valid = highlightsForChapter
    .filter((h) => h && Number.isFinite(h.startOffset) && Number.isFinite(h.endOffset) && h.endOffset > h.startOffset)
    .sort((a, b) => a.startOffset - b.startOffset);
  if (!valid.length) return 0;

  // 收集全部文本节点及其全局字符区间 [pos, pos + len)
  const nodes = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let node;
  while ((node = walker.nextNode())) {
    const len = node.nodeValue ? node.nodeValue.length : 0;
    if (len > 0) {
      nodes.push({ node, start: pos, end: pos + len });
      pos += len;
    }
  }
  if (!nodes.length) return 0;

  // 计算每段文本节点内的切割片段（从后往前改写 DOM 避免节点索引失效）
  let wrappedCount = 0;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const info = nodes[i];
    const hits = [];
    for (const h of valid) {
      const s = Math.max(info.start, h.startOffset);
      const e = Math.min(info.end, h.endOffset);
      if (e > s) {
        hits.push({ localStart: s - info.start, localEnd: e - info.start, hl: h });
      }
    }
    if (!hits.length) continue;

    // 去重/防重叠：按起点排序后裁掉重叠段
    hits.sort((a, b) => a.localStart - b.localStart);
    const merged = [];
    let cursor = 0;
    for (const hit of hits) {
      const s = Math.max(cursor, hit.localStart);
      if (hit.localEnd > s) {
        merged.push({ ...hit, localStart: s });
        cursor = hit.localEnd;
      }
    }
    if (!merged.length) continue;

    const text = info.node.nodeValue;
    const frag = document.createDocumentFragment();
    let idx = 0;
    for (const seg of merged) {
      if (seg.localStart > idx) {
        frag.appendChild(document.createTextNode(text.slice(idx, seg.localStart)));
      }
      const mark = document.createElement('mark');
      mark.className = `reader-hl reader-hl-${normalizeHighlightColor(seg.hl.color)}${seg.hl.note ? ' has-note' : ''}`;
      mark.dataset.hlId = seg.hl.id;
      if (seg.hl.note) mark.title = seg.hl.note;
      mark.textContent = text.slice(seg.localStart, seg.localEnd);
      frag.appendChild(mark);
      idx = seg.localEnd;
      wrappedCount++;
    }
    if (idx < text.length) {
      frag.appendChild(document.createTextNode(text.slice(idx)));
    }
    info.node.replaceWith(frag);
  }
  return wrappedCount;
}
