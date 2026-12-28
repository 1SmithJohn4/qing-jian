// 点击翻页与字号的纯逻辑（无 DOM 依赖，可单元测试）

export const FONT_SIZE_MIN = 14;
export const FONT_SIZE_MAX = 32;

/** 把任意输入钳制为合法字号（整数 px） */
export function clampFontSize(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 18;
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, n));
}

/** A− / A＋ 步进：delta 为 +1 / -1（或任意步数），到边界不再越界 */
export function stepFontSize(current, delta) {
  return clampFontSize(clampFontSize(current) + delta);
}

/**
 * 点击区域判定：左 1/3 上一页，右 1/3 下一页，中间 1/3 切换工具栏。
 * x 为相对阅读区左边缘的横坐标，width 为阅读区宽度。
 */
export function clickZone(x, width) {
  if (!width || width <= 0) return 'center';
  const ratio = x / width;
  if (ratio < 1 / 3) return 'left';
  if (ratio > 2 / 3) return 'right';
  return 'center';
}

/** 指针按下到松开的移动距离是否已构成拖动/滑动（构成则不应触发点击翻页） */
export function isDragDistance(dx, dy, threshold = 10) {
  return Math.hypot(dx, dy) > threshold;
}

/* ---------------- 真分页（v0.3.1）：按窗口大小分栏分页 ----------------
 * 实现方式：正文容器高度 = 阅读窗口高度，CSS 多栏（column-fill:auto）
 * 把一章切成若干「栏」，每栏宽 = 正文区宽、高 = 窗口高，恰好一页；
 * 翻页即把多栏容器横向平移一栏宽+栏距，页内无纵向滚动。
 * 以下为可单测的纯逻辑：页数/页码换算、字符偏移锚点、旧进度迁移。 */

/** 由多栏容器 scrollWidth 推算总页数（每页宽 columnWidth，页间距 gap） */
export function pageCountFromScrollWidth(scrollWidth, columnWidth, gap = 0) {
  if (!columnWidth || columnWidth <= 0) return 1;
  const step = columnWidth + gap;
  // scrollWidth = pages*columnWidth + (pages-1)*gap（末栏后无 gap）
  return Math.max(1, Math.round((scrollWidth + gap) / step));
}

/** 把页码钳制到 [0, pageCount-1] */
export function clampPage(page, pageCount) {
  const n = Math.max(1, Math.floor(pageCount) || 1);
  const p = Math.floor(Number(page)) || 0;
  return Math.min(n - 1, Math.max(0, p));
}

/** 某横坐标（相对第一页左边缘）落在第几页 */
export function pageForX(x, columnWidth, gap = 0, pageCount = Infinity) {
  if (!columnWidth || columnWidth <= 0) return 0;
  const page = Math.floor((x + 2) / (columnWidth + gap));
  return Math.max(0, Math.min(page, pageCount - 1));
}

/**
 * 翻页决策：页内翻页 / 跨章 / 已到全书首尾。
 * 返回 {action:'page', page} | {action:'next-chapter'} | {action:'prev-chapter'}
 *        | {action:'at-start'} | {action:'at-end'}
 */
export function turnPageTarget({ page, pageCount, chapterIndex, totalChapters, direction }) {
  const pages = Math.max(1, pageCount || 1);
  const p = clampPage(page, pages);
  if (direction > 0) {
    if (p < pages - 1) return { action: 'page', page: p + 1 };
    if (chapterIndex < totalChapters - 1) return { action: 'next-chapter' };
    return { action: 'at-end' };
  }
  if (p > 0) return { action: 'page', page: p - 1 };
  if (chapterIndex > 0) return { action: 'prev-chapter' };
  return { action: 'at-start' };
}

/** 字符偏移 → 所在页（pageStartOffsets 为每页首字偏移，升序） */
export function pageForOffset(offset, pageStartOffsets) {
  if (!pageStartOffsets || !pageStartOffsets.length) return 0;
  const target = Math.max(0, Number(offset) || 0);
  let lo = 0, hi = pageStartOffsets.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pageStartOffsets[mid] <= target) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return ans;
}

/** 章内比例（0–1）→ 字符偏移；旧版滚动进度按比例换算锚点时用 */
export function ratioToOffset(ratio, textLength) {
  const r = Math.min(1, Math.max(0, Number(ratio) || 0));
  return Math.round(r * Math.max(0, textLength || 0));
}

/** 字符偏移 → 章内比例（0–1） */
export function offsetToRatio(offset, textLength) {
  if (!textLength || textLength <= 0) return 0;
  return Math.min(1, Math.max(0, (Number(offset) || 0) / textLength));
}

const clampRatio = (v) => Math.min(1, Math.max(0, Number(v) || 0));

/**
 * 进度迁移：兼容旧版 {chapterIndex, scrollRatio, page, percent}（滚动式）
 * 与新版 {chapterIndex, anchorOffset, chapterRatio, pageIndex, pageCount, page, percent}。
 * 旧版只有 scrollRatio 时，把它当作章内比例锚点（anchorOffset=null，
 * 渲染后按比例换算字符偏移再定位到页），不丢进度、不报错。
 */
export function migrateProgress(progress) {
  const p = progress && typeof progress === 'object' ? progress : {};
  const hasAnchor = Number.isFinite(p.anchorOffset) && p.anchorOffset >= 0;
  const chapterRatio = clampRatio(
    Number.isFinite(p.chapterRatio) ? p.chapterRatio : p.scrollRatio,
  );
  return {
    chapterIndex: Math.max(0, Math.floor(Number(p.chapterIndex)) || 0),
    anchorOffset: hasAnchor ? Math.floor(p.anchorOffset) : null,
    chapterRatio,
    pageIndex: Math.max(0, Math.floor(Number(p.pageIndex)) || 0),
    pageCount: Math.max(1, Math.floor(Number(p.pageCount)) || 1),
    page: Math.max(1, Math.floor(Number(p.page)) || 1),
    percent: Math.min(100, Math.max(0, Number(p.percent) || 0)),
  };
}

/** 左右滑动手势判定：返回 +1（左滑，下一页）/ -1（右滑，上一页）/ 0（不是横滑） */
export function swipeDirection(dx, dy, threshold = 56) {
  if (Math.abs(dx) < threshold) return 0;
  if (Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  return dx < 0 ? 1 : -1;
}
