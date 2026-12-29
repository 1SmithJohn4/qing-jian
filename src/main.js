import './styles.css';
import { decodeTxt, splitChapters, chapterToHtml, escapeHtml } from './txt.js';
import { parseEpub, renderEpubChapter, epubCoverBlob, epubResourceBlob, epubChapterText } from './epub.js';
import * as db from './db.js';
import { clampFontSize, stepFontSize, clickZone, isDragDistance, FONT_SIZE_MIN, FONT_SIZE_MAX,
  pageCountFromScrollWidth, clampPage, pageForX, turnPageTarget, pageForOffset,
  ratioToOffset, offsetToRatio, migrateProgress, swipeDirection } from './paging.js';
import { searchUnits, findMatches, joinPdfTextItems, itemsForMatch, makeExcerpt, SEARCH_RESULT_LIMIT, SEARCH_PAGE_SIZE, nextSearchRenderCount } from './search.js';
import { normalizeShelfSort, sortBooks, formatBookProgress } from './shelf.js';
import { IDLE_TIMEOUT_MS, MAX_TICK_SECONDS, normalizeStats, addReadingSeconds, pruneOldDaily,
  formatDuration, last7Days, weekSeconds, todaySeconds, streakDays } from './stats.js';
import { SAMPLE_TITLE, SAMPLE_TEXT } from './sample.js';

const $ = (id) => document.getElementById(id);
const els = {
  shelf: $('shelf-view'), reader: $('reader-view'), grid: $('book-grid'), empty: $('shelf-empty'),
  fileInput: $('file-input'), scroll: $('reader-scroll'), content: $('reader-content'),
  pdfWrap: $('pdf-wrap'), pdfCanvas: $('pdf-canvas'), pdfBar: $('pdf-bar'), pdfTextLayer: $('pdf-text-layer'),
  title: $('reader-title'), progress: $('reader-progress'),
  chapterBar: $('chapter-bar'), chapterSlider: $('chapter-slider'),
  prev: $('prev-btn'), next: $('next-btn'),
  tocOverlay: $('toc-overlay'), tocList: $('toc-list'), bookmarkList: $('bookmark-list'),
  settingsOverlay: $('settings-overlay'), searchOverlay: $('search-overlay'), statsOverlay: $('stats-overlay'),
  toast: $('toast'), dropMask: $('drop-mask'), tapHint: $('tap-hint'), pageIndicator: $('page-indicator'),
};
// 书内样式注入点（内容已作用域隔离到 .epub-book，见 css-scope.js）
const bookStyleEl = document.createElement('style');
bookStyleEl.id = 'epub-book-style';
document.head.appendChild(bookStyleEl);

/* ---------------- 设置 ---------------- */
let prevLayoutKey = null;
let repaginateTimer = null;
const FONT_STACKS = {
  serif: '"Source Serif 4","Noto Serif SC","Songti SC","STSong",Georgia,serif',
  sans: '"Inter",-apple-system,BlinkMacSystemFont,"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif',
  kai: '"Kaiti SC","KaiTi","STKaiti","楷体","Noto Serif SC",serif',
  system: '-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif',
};
const DEFAULT_PAGE_WIDTH = 720;
const settings = Object.assign(
  { theme: 'light', fontSize: 18, lineHeight: 1.9, font: 'serif', epubBookStyles: true },
  JSON.parse(localStorage.getItem('novel-reader-settings') || '{}'),
);
function applySettings() {
  settings.fontSize = clampFontSize(settings.fontSize);
  document.body.dataset.theme = settings.theme;
  window.AndroidTheme?.setDark(settings.theme === 'dark');
  const r = document.documentElement.style;
  r.setProperty('--font-size', settings.fontSize + 'px');
  r.setProperty('--line-height', settings.lineHeight);
  r.setProperty('--page-width', DEFAULT_PAGE_WIDTH + 'px');
  r.setProperty('--reader-font', FONT_STACKS[settings.font] || FONT_STACKS.serif);
  localStorage.setItem('novel-reader-settings', JSON.stringify(settings));
  $('font-size').value = settings.fontSize;
  $('line-height').value = settings.lineHeight;
  $('font-family').value = settings.font;
  $('epub-book-styles').checked = settings.epubBookStyles !== false;
  $('font-size-dec').disabled = settings.fontSize <= FONT_SIZE_MIN;
  $('font-size-inc').disabled = settings.fontSize >= FONT_SIZE_MAX;
  const preview = $('font-size-preview');
  preview.style.fontSize = settings.fontSize + 'px';
  preview.style.lineHeight = settings.lineHeight;
  preview.style.fontFamily = FONT_STACKS[settings.font] || FONT_STACKS.serif;
  $('line-height-label').textContent = Number(settings.lineHeight).toFixed(1);
  document.querySelectorAll('.theme-btn').forEach((b) => b.classList.toggle('active', b.dataset.theme === settings.theme));
  // 字号/行距/字体/主题变化后按新窗口排版重新分页，锚点保持当前页首字
  const layoutKey = [settings.fontSize, settings.lineHeight, settings.font, settings.theme].join('|');
  const layoutChanged = prevLayoutKey !== null && layoutKey !== prevLayoutKey;
  prevLayoutKey = layoutKey;
  if (layoutChanged && current) scheduleRepaginate(180);
}
function setFontSize(value) {
  settings.fontSize = clampFontSize(value);
  applySettings();
}

/* ---------------- 工具 ---------------- */
let toastTimer = null;
function toast(msg, ms = 3200) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, ms);
}
function formatOf(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (['epub', 'pdf', 'txt'].includes(ext)) return ext;
  if (file.type === 'application/pdf') return 'pdf';
  if (file.type === 'application/epub+zip') return 'epub';
  if (file.type.startsWith('text/')) return 'txt';
  return null;
}
function baseName(name) { return name.replace(/\.[^.]+$/, ''); }
function anyOverlayOpen() {
  return !els.tocOverlay.hidden || !els.settingsOverlay.hidden || !els.searchOverlay.hidden || !els.statsOverlay.hidden;
}

// 供 Android 原生返回手势/返回键调用：先关抽屉，再从阅读页回到书架，已在书架则交给系统退出
window.handleAppBack = () => {
  if (!els.statsOverlay.hidden) { els.statsOverlay.hidden = true; return true; }
  if (!els.settingsOverlay.hidden) { els.settingsOverlay.hidden = true; scheduleRepaginate(0); return true; }
  if (!els.searchOverlay.hidden) { els.searchOverlay.hidden = true; return true; }
  if (!els.tocOverlay.hidden) { els.tocOverlay.hidden = true; return true; }
  if (!els.reader.hidden) { closeBook(); return true; }
  return false;
};

async function coverToDataUrl(blob) {
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, 240 / bmp.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } catch {
    return await new Promise((res) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => res('');
      r.readAsDataURL(blob);
    });
  }
}

/* ---------------- 导入 ---------------- */
async function importFile(file) {
  const format = formatOf(file);
  if (!format) throw new Error(`《${file.name}》格式不支持，仅支持 EPUB / PDF / TXT`);
  const buf = await file.arrayBuffer();
  const book = {
    id: db.newId(), title: baseName(file.name), author: '', format,
    size: file.size, addedAt: Date.now(), lastReadAt: Date.now(),
    totalUnits: 0, cover: '',
    progress: { chapterIndex: 0, scrollRatio: 0, page: 1, percent: 0 },
  };
  if (format === 'txt') {
    book.totalUnits = splitChapters(decodeTxt(buf)).length;
  } else if (format === 'epub') {
    const epub = await parseEpub(buf);
    book.title = epub.title || book.title;
    book.author = epub.author || '';
    book.totalUnits = epub.spine.length;
    const cover = await epubCoverBlob(epub);
    if (cover) book.cover = await coverToDataUrl(cover);
  } else if (format === 'pdf') {
    const { openPdf } = await import('./pdf.js');
    const pdf = await openPdf(buf);
    book.title = pdf.title || book.title;
    book.author = pdf.author || '';
    book.totalUnits = pdf.numPages;
    pdf.destroy();
  }
  await db.saveBook(book, file);
  return book;
}

async function importFiles(files) {
  const list = [...files];
  if (!list.length) return;
  toast(`正在导入 ${list.length} 本书…`, 60000);
  let ok = 0;
  const errors = [];
  for (const f of list) {
    try { await importFile(f); ok++; } catch (e) { errors.push(e.message || String(e)); }
  }
  await renderShelf();
  if (errors.length) toast(`成功导入 ${ok} 本；失败：${errors.join('；')}`, 6000);
  else toast(`已导入 ${ok} 本书`);
}

/* ---------------- 书架（支持排序方式切换 + 长按拖拽排序） ---------------- */
const SHELF_SORT_KEY = 'novel-reader-shelf-sort';
const SHELF_ORDER_KEY = 'novel-reader-shelf-order';
let shelfSortMode = normalizeShelfSort(localStorage.getItem(SHELF_SORT_KEY));
let shelfCustomOrder = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(SHELF_ORDER_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
})();
function saveShelfSort(mode) {
  shelfSortMode = normalizeShelfSort(mode);
  try { localStorage.setItem(SHELF_SORT_KEY, shelfSortMode); } catch { /* ignore */ }
  const sel = $('shelf-sort');
  if (sel) sel.value = shelfSortMode;
}
function saveShelfOrder(ids) {
  shelfCustomOrder = ids;
  try { localStorage.setItem(SHELF_ORDER_KEY, JSON.stringify(ids)); } catch { /* ignore */ }
}

let suppressCardClickUntil = 0;

async function renderShelf() {
  const rawBooks = await db.listBooks();
  const books = sortBooks(rawBooks, shelfSortMode, shelfCustomOrder);
  const sortSel = $('shelf-sort');
  if (sortSel) sortSel.value = shelfSortMode;
  els.grid.innerHTML = '';
  els.empty.hidden = books.length > 0;
  const countEl = $('shelf-count');
  if (countEl) countEl.textContent = books.length ? `${books.length} 卷藏书` : '0 卷';
  updateShelfStatsLabel();
  for (const book of books) {
    const card = document.createElement('div');
    card.className = 'book-card';
    card.dataset.bookId = book.id;
    const pct = Math.round(book.progress?.percent || 0);
    const unitLabel = formatBookProgress(book);
    card.innerHTML = `
      <div class="book-cover${book.cover ? ' has-cover' : ''}">${book.cover ? `<img alt="封面" src="${book.cover}" draggable="false">` : `<span class="cover-title"></span>`}</div>
      <div class="book-meta">
        <div class="book-title"></div>
        <div class="book-author"></div>
        <div class="progress-bar"><div style="width:${pct}%"></div></div>
        <div class="book-tags">
          <span class="tag-unit">${unitLabel}</span>
          <span class="tag-status">${pct <= 0 ? '未读' : pct >= 100 ? '已读完' : `${pct}%`}</span>
        </div>
      </div>
      <button class="book-delete" type="button" title="删除" aria-label="删除">✕</button>`;
    card.querySelector('.book-title').textContent = book.title;
    const coverTitle = card.querySelector('.cover-title');
    if (coverTitle) coverTitle.textContent = book.title;
    card.querySelector('.book-author').textContent = book.author || '佚名';
    card.addEventListener('click', () => {
      if (Date.now() < suppressCardClickUntil) return;
      openBook(book);
    });
    card.querySelector('.book-delete').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (confirm(`确定删除《${book.title}》吗？阅读进度与书签也会一并删除。`)) {
        await db.deleteBook(book.id);
        saveShelfOrder(shelfCustomOrder.filter((id) => id !== book.id));
        await renderShelf();
        toast('已删除');
      }
    });
    els.grid.appendChild(card);
  }
}

// 书架排序下拉切换
$('shelf-sort')?.addEventListener('change', (e) => {
  saveShelfSort(e.target.value);
  renderShelf();
});

// 长按拖拽排序（支持触摸长按与鼠标长按）
let shelfDrag = null; // { card, pointerId, startX, startY, curX, curY, originLeft, originTop, active, timer, startOrder }
const LONG_PRESS_MS = 360;

function clearShelfDragTimer() {
  if (shelfDrag?.timer) {
    clearTimeout(shelfDrag.timer);
    shelfDrag.timer = null;
  }
}

function updateShelfDragTransform() {
  if (!shelfDrag?.active) return;
  const dx = shelfDrag.curX - shelfDrag.startX + (shelfDrag.startOffsetLeft - shelfDrag.card.offsetLeft);
  const dy = shelfDrag.curY - shelfDrag.startY + (shelfDrag.startOffsetTop - shelfDrag.card.offsetTop);
  shelfDrag.card.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.025)`;
}

function finishShelfDrag(cancelled = false) {
  if (!shelfDrag) return;
  const state = shelfDrag;
  shelfDrag = null;
  clearShelfDragTimer();
  if (!state.active) return;
  els.grid.classList.remove('is-sorting');
  state.card.classList.remove('dragging');
  state.card.style.transform = '';
  suppressCardClickUntil = Date.now() + 450;
  if (cancelled) {
    renderShelf();
    return;
  }
  const newOrder = [...els.grid.querySelectorAll('.book-card')].map((el) => el.dataset.bookId);
  const changed = newOrder.join('|') !== state.startOrder;
  saveShelfOrder(newOrder);
  if (changed) {
    saveShelfSort('custom');
    toast('已更新书架排序', 1800);
  }
}

els.grid.addEventListener('pointerdown', (e) => {
  if (e.button > 0) return;
  if (e.target.closest('.book-delete')) return;
  const card = e.target.closest('.book-card');
  if (!card || els.grid.querySelectorAll('.book-card').length < 2) return;
  const state = {
    card, pointerId: e.pointerId,
    startX: e.clientX, startY: e.clientY,
    curX: e.clientX, curY: e.clientY,
    startOffsetLeft: card.offsetLeft, startOffsetTop: card.offsetTop,
    active: false, timer: null,
    startOrder: [...els.grid.querySelectorAll('.book-card')].map((el) => el.dataset.bookId).join('|'),
  };
  shelfDrag = state;
  state.timer = setTimeout(() => {
    if (shelfDrag !== state) return;
    state.active = true;
    state.startOffsetLeft = card.offsetLeft;
    state.startOffsetTop = card.offsetTop;
    els.grid.classList.add('is-sorting');
    card.classList.add('dragging');
    try { card.setPointerCapture?.(state.pointerId); } catch { /* ignore */ }
    navigator.vibrate?.(18);
    updateShelfDragTransform();
  }, LONG_PRESS_MS);
});

els.grid.addEventListener('pointermove', (e) => {
  if (!shelfDrag || e.pointerId !== shelfDrag.pointerId) return;
  shelfDrag.curX = e.clientX;
  shelfDrag.curY = e.clientY;
  if (!shelfDrag.active) {
    if (Math.hypot(e.clientX - shelfDrag.startX, e.clientY - shelfDrag.startY) > 8) {
      clearShelfDragTimer();
      shelfDrag = null;
    }
    return;
  }
  const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest('.book-card');
  if (hit && hit !== shelfDrag.card && hit.parentElement === els.grid) {
    const cards = [...els.grid.children];
    const fromIdx = cards.indexOf(shelfDrag.card);
    const toIdx = cards.indexOf(hit);
    if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
      els.grid.insertBefore(shelfDrag.card, fromIdx < toIdx ? hit.nextSibling : hit);
    }
  }
  updateShelfDragTransform();
});

els.grid.addEventListener('touchmove', (e) => {
  if (shelfDrag?.active) e.preventDefault();
}, { passive: false });

els.grid.addEventListener('pointerup', (e) => {
  if (shelfDrag && e.pointerId === shelfDrag.pointerId) finishShelfDrag(false);
});
els.grid.addEventListener('pointercancel', (e) => {
  if (shelfDrag && e.pointerId === shelfDrag.pointerId) finishShelfDrag(true);
});
els.grid.addEventListener('contextmenu', (e) => {
  if (e.target.closest('.book-card') && (shelfDrag?.active || shelfDrag?.timer)) {
    e.preventDefault();
  }
});

async function seedSampleIfNeeded() {
  const persistent = await db.storageIsPersistent();
  $('storage-warning').hidden = persistent;
  const books = await db.listBooks();
  if (books.some((b) => b.id === 'sample-book')) return;
  if (persistent && localStorage.getItem('novel-reader-sample-seeded')) return;
  const blob = new Blob([SAMPLE_TEXT], { type: 'text/plain;charset=utf-8' });
  await db.saveBook({
    id: 'sample-book', title: SAMPLE_TITLE, author: '示例', format: 'txt',
    size: blob.size, addedAt: Date.now(), lastReadAt: Date.now(),
    totalUnits: splitChapters(SAMPLE_TEXT).length, cover: '',
    progress: { chapterIndex: 0, scrollRatio: 0, page: 1, percent: 0 },
  }, blob);
  localStorage.setItem('novel-reader-sample-seeded', '1');
}

const PAGE_GAP = 48; // 分页栏间距（页与页之间的空白，翻页平移步长 = 页宽 + 栏距）

/* ---------------- 阅读器状态 ---------------- */
let current = null; // {book, chapters?, toc, epub?, pdf?, chapterIndex, page, zoom, imageUrls:Map, renderToken, textCache, pdfTextCache, fixedViewport}

async function openBook(book) {
  const blob = await db.getBookFile(book.id);
  if (!blob) { toast('找不到书籍文件，可能已被清理'); return; }
  toast('正在打开…', 60000);
  try {
    const buf = await blob.arrayBuffer();
    const saved = migrateProgress(book.progress); // 兼容旧版滚动进度
    current = {
      book, toc: [], chapterIndex: saved.chapterIndex,
      page: saved.page, zoom: 1, imageUrls: new Map(), renderToken: 0, chapterToken: 0,
      textCache: new Map(), pdfTextCache: new Map(), fixedViewport: null, fixedNoticeShown: false,
      pageIndex: 0, pageCount: 1, pageStartOffsets: [0], anchorOffset: 0,
      chapterPlainText: '', columnWidth: 0, pageGap: PAGE_GAP,
    };
    resetSearch();
    if (book.format === 'txt') {
      current.chapters = splitChapters(decodeTxt(buf));
      current.toc = current.chapters.map((c, i) => ({ title: c.title, spineIndex: i, level: 0 }));
    } else if (book.format === 'epub') {
      current.epub = await parseEpub(buf);
      current.toc = current.epub.toc;
      current.chapters = current.epub.spine;
    } else if (book.format === 'pdf') {
      const pdfMod = await import('./pdf.js');
      current.pdfMod = pdfMod;
      current.pdf = await pdfMod.openPdf(buf);
      current.toc = await pdfMod.pdfOutline(current.pdf.doc);
    }
    book.lastReadAt = Date.now();
    await db.updateBook(book);
    els.shelf.hidden = true;
    els.reader.hidden = false;
    els.reader.classList.remove('chrome-hidden');
    els.title.textContent = book.title;
    startReadingTimer();
    showTapHint();
    const isPdf = book.format === 'pdf';
    els.pdfBar.hidden = !isPdf;
    els.chapterBar.hidden = isPdf;
    els.pdfWrap.hidden = !isPdf;
    els.content.hidden = isPdf;
    els.pageIndicator.hidden = false;
    els.content.classList.remove('fixed-mode');
    if (!isPdf) bookStyleEl.textContent = '';
    switchDrawerTab('toc');
    renderToc();
    if (isPdf) await showPdfPage(current.page);
    else await showChapter(current.chapterIndex, { anchorOffset: saved.anchorOffset, anchorRatio: saved.chapterRatio });
    els.toast.hidden = true;
  } catch (e) {
    console.error(e);
    toast(`打开失败：${e.message || e}`, 6000);
    current = null;
  }
}

function closeBook() {
  stopReadingTimer();
  saveProgress();
  if (current?.pdf) current.pdf.destroy();
  if (current) for (const url of current.imageUrls.values()) URL.revokeObjectURL(url);
  current = null;
  bookStyleEl.textContent = '';
  resetSearch();
  els.searchOverlay.hidden = true;
  els.tocOverlay.hidden = true;
  els.settingsOverlay.hidden = true;
  els.reader.hidden = true;
  els.pageIndicator.hidden = true;
  els.content.classList.remove('fixed-mode');
  els.shelf.hidden = false;
  renderShelf();
}

function totalChapters() { return current?.chapters?.length || 0; }
function currentChapterTitle() {
  if (!current) return '';
  if (current.book.format === 'pdf') return `第 ${current.page} 页`;
  if (current.book.format === 'txt') return current.chapters[current.chapterIndex]?.title || '';
  return current.epub.spine[current.chapterIndex]?.title || '';
}

/**
 * 显示一章并按当前窗口大小真分页。
 * 定位方式（优先级）：atEnd（上一章末页）> fragment（目录/内部链接锚点）
 * > anchorOffset（页首字符偏移）> anchorRatio（章内比例，旧进度迁移）。
 */
async function showChapter(index, { anchorOffset = null, anchorRatio = null, atEnd = false, fragment = '' } = {}) {
  if (!current) return;
  const token = ++current.chapterToken;
  index = Math.max(0, Math.min(index, totalChapters() - 1));
  current.chapterIndex = index;
  current.fixedViewport = null;
  current.pageIndex = 0;
  current.pageCount = 1;
  current.pageStartOffsets = [0];
  current.anchorOffset = 0;
  current.chapterPlainText = '';
  const book = current.book;
  let flow = null;
  if (book.format === 'txt') {
    bookStyleEl.textContent = '';
    const ch = current.chapters[index];
    flow = document.createElement('div');
    flow.className = 'page-flow';
    flow.innerHTML = `<h2 class="chapter-heading">${escapeHtml(ch.title)}</h2>` + chapterToHtml(ch);
    els.content.classList.remove('fixed-mode');
    els.content.replaceChildren(flow);
  } else if (book.format === 'epub') {
    const resolveResource = async (path) => {
      if (!current.imageUrls.has(path)) {
        const blob = await epubResourceBlob(current.epub, path);
        current.imageUrls.set(path, blob ? URL.createObjectURL(blob) : '');
      }
      return current.imageUrls.get(path);
    };
    const rendered = await renderEpubChapter(current.epub, index, {
      resolveResource,
      useBookStyles: settings.epubBookStyles !== false,
    });
    if (token !== current.chapterToken) return;
    bookStyleEl.textContent = rendered.css;
    const bookEl = document.createElement('div');
    bookEl.className = 'epub-book' + (rendered.bodyClass ? ' ' + rendered.bodyClass : '');
    if (rendered.bodyId) bookEl.id = rendered.bodyId;
    if (rendered.bodyStyle) bookEl.style.cssText = rendered.bodyStyle;
    bookEl.innerHTML = rendered.html;
    if (current.epub.fixedLayout && rendered.viewport) {
      // 固定版式：按 viewport 尺寸排版，整体缩放适配窗口（宽高都受限，整页可见）
      current.fixedViewport = rendered.viewport;
      const wrap = document.createElement('div');
      wrap.className = 'epub-fixed-wrap';
      bookEl.style.width = rendered.viewport.width + 'px';
      bookEl.style.height = rendered.viewport.height + 'px';
      bookEl.style.position = 'relative';
      bookEl.style.overflow = 'hidden';
      wrap.appendChild(bookEl);
      els.content.classList.add('fixed-mode');
      els.content.replaceChildren(wrap);
      if (!current.fixedNoticeShown) {
        current.fixedNoticeShown = true;
        toast('本书为固定版式 EPUB，已按页面尺寸缩放显示；字号调节对固定版式影响有限', 4500);
      }
    } else {
      flow = document.createElement('div');
      flow.className = 'page-flow';
      flow.appendChild(bookEl);
      els.content.classList.remove('fixed-mode');
      els.content.replaceChildren(flow);
    }
  }
  els.prev.disabled = index <= 0;
  els.next.disabled = index >= totalChapters() - 1;
  // 图片未加载完时高度未知，先短暂等一等再分页，减少分页跳动；迟到的图片加载后自动重分页
  await waitForImages(els.content);
  if (token !== current.chapterToken) return;
  await nextFrame();
  if (token !== current.chapterToken) return;
  layoutPages({ anchorOffset, anchorRatio, atEnd, fragment });
  if (document.fonts && document.fonts.status === 'loading') {
    document.fonts.ready.then(() => { if (token === current.chapterToken) scheduleRepaginate(60); });
  }
  renderTocActive();
  saveProgress();
}

function nextFrame() {
  return new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
}

function waitForImages(root) {
  const imgs = [...root.querySelectorAll('img')];
  for (const img of imgs) {
    if (!img.complete) img.addEventListener('load', () => scheduleRepaginate(80), { once: true });
  }
  const pending = imgs.filter((img) => !img.complete);
  if (!pending.length) return Promise.resolve();
  const loaded = Promise.all(pending.map((img) => new Promise((res) => {
    img.addEventListener('load', res, { once: true });
    img.addEventListener('error', res, { once: true });
  })));
  return Promise.race([loaded, new Promise((res) => setTimeout(res, 700))]);
}

function pageFlowEl() { return els.content.querySelector('.page-flow'); }

function contentPadding() {
  const cs = getComputedStyle(els.content);
  return {
    top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0,
    left: parseFloat(cs.paddingLeft) || 0, right: parseFloat(cs.paddingRight) || 0,
  };
}

/**
 * 真分页核心：把正文多栏容器的栏宽设为正文区宽、栏高为窗口可用高，
 * 一栏即一页；测量总页数与每页首字偏移，再平移到目标页。
 * 无定位参数时以当前页首字偏移（anchorOffset）为锚点恢复位置，
 * 因此 resize / 改字号等重新分页后仍停在同一段文字处。
 */
function layoutPages({ anchorOffset = null, anchorRatio = null, atEnd = false, fragment = '' } = {}) {
  if (!current || current.book.format === 'pdf') return;
  if (current.fixedViewport) {
    current.pageCount = 1;
    current.pageIndex = 0;
    fitFixedLayout();
    updatePageUI();
    return;
  }
  const flow = pageFlowEl();
  if (!flow) return;
  const pad = contentPadding();
  const innerW = els.content.clientWidth - pad.left - pad.right;
  const innerH = els.content.clientHeight - pad.top - pad.bottom;
  if (innerW < 50 || innerH < 50) return;
  current.columnWidth = innerW;
  current.pageGap = PAGE_GAP;
  document.documentElement.style.setProperty('--page-height', innerH + 'px');
  flow.style.columnWidth = innerW + 'px';
  flow.style.columnGap = PAGE_GAP + 'px';
  flow.style.transition = 'none';
  flow.style.transform = 'none';
  void flow.offsetWidth; // 强制重排后再测量
  const pages = pageCountFromScrollWidth(flow.scrollWidth, innerW, PAGE_GAP);
  current.pageCount = pages;
  computePageStarts(flow, innerW, PAGE_GAP, pages);
  current.pageIndex = 0;
  let target = 0;
  if (atEnd) {
    target = pages - 1;
  } else if (fragment) {
    const el = els.content.querySelector(`[id="${CSS.escape(fragment)}"]`);
    if (el) target = elementPage(el, flow.getBoundingClientRect().left, 0);
  } else if (anchorOffset !== null && anchorOffset !== undefined) {
    target = pageForOffset(anchorOffset, current.pageStartOffsets);
  } else if (anchorRatio !== null && anchorRatio !== undefined) {
    target = pageForOffset(ratioToOffset(anchorRatio, current.chapterPlainText.length), current.pageStartOffsets);
  } else {
    target = pageForOffset(current.anchorOffset || 0, current.pageStartOffsets);
  }
  setPage(target);
  requestAnimationFrame(() => { flow.style.transition = ''; });
}

/**
 * 扫描文本节点，算出每页首字的字符偏移（位置锚点）与整章纯文本。
 * 偏移以整章文本节点拼接顺序计，与重分页/书签/进度共用同一坐标系。
 */
function computePageStarts(flow, columnWidth, gap, pages) {
  const starts = new Array(pages).fill(null);
  starts[0] = 0;
  const originX = flow.getBoundingClientRect().left;
  const walker = document.createTreeWalker(flow, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest('style, script')
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  let plain = '';
  let foundLast = pages <= 1;
  const range = document.createRange();
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const nodeStart = plain.length;
    plain += node.nodeValue;
    if (foundLast || !node.nodeValue.trim()) continue;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (!rect.width && !rect.height) continue;
      const col = pageForX(rect.left - originX, columnWidth, gap, pages);
      if (starts[col] === null) {
        starts[col] = nodeStart + charOffsetAtColumn(node, col, originX, columnWidth, gap, pages);
        if (col >= pages - 1) foundLast = true;
      }
    }
  }
  // 纯图片页等没有文本起点的页：用下一页首字填充（锚点落在该页之后仍能正确定位）
  let nextKnown = plain.length;
  for (let i = pages - 1; i >= 0; i--) {
    if (starts[i] === null) starts[i] = nextKnown;
    else nextKnown = starts[i];
  }
  for (let i = 1; i < pages; i++) starts[i] = Math.max(starts[i], starts[i - 1]);
  current.chapterPlainText = plain;
  current.pageStartOffsets = starts;
}

/** 文本节点内第一个落入第 col 页的字符下标（二分查找，节点可能跨多页） */
function charOffsetAtColumn(node, col, originX, columnWidth, gap, pages) {
  const len = node.nodeValue.length;
  if (len <= 1) return 0;
  const range = document.createRange();
  const columnOfChar = (i) => {
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    const rect = range.getBoundingClientRect();
    return pageForX(rect.left - originX, columnWidth, gap, pages);
  };
  if (columnOfChar(0) >= col) return 0;
  let lo = 0, hi = len - 1, ans = len - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (columnOfChar(mid) >= col) { ans = mid; hi = mid - 1; }
    else lo = mid + 1;
  }
  return ans;
}

/** 元素当前所在页：originX 为 basePage 那一页的左边缘横坐标 */
function elementPage(el, originX, basePage) {
  const rects = el.getClientRects ? el.getClientRects() : [];
  const rect = rects.length ? rects[0] : el.getBoundingClientRect();
  const step = (current.columnWidth || 1) + (current.pageGap || PAGE_GAP);
  const delta = Math.floor((rect.left - originX + 2) / step);
  return clampPage(basePage + delta, current.pageCount);
}

/** 跳到某元素（搜索命中/锚点）所在页 */
function gotoElementPage(el) {
  if (!current || current.fixedViewport) return;
  const pad = contentPadding();
  const originX = els.content.getBoundingClientRect().left + pad.left;
  setPage(elementPage(el, originX, current.pageIndex));
}

/** 切到本章第 page 页（平移多栏容器），更新锚点/页码/进度 */
function setPage(page) {
  if (!current) return;
  current.pageIndex = clampPage(page, current.pageCount);
  const flow = pageFlowEl();
  if (flow && !current.fixedViewport) {
    const step = (current.columnWidth || 0) + (current.pageGap || PAGE_GAP);
    flow.style.transform = `translateX(${-current.pageIndex * step}px)`;
  }
  current.anchorOffset = current.pageStartOffsets[current.pageIndex] ?? current.anchorOffset ?? 0;
  updatePageUI();
  saveProgress();
}

/** 防抖重新分页（resize、改设置、图片/字体迟到加载时调用），锚点保持当前页首字 */
function scheduleRepaginate(delay = 160) {
  clearTimeout(repaginateTimer);
  repaginateTimer = setTimeout(() => {
    if (!current || els.reader.hidden) return;
    if (current.book.format === 'pdf') { showPdfPage(current.page); return; }
    layoutPages();
  }, delay);
}

/** 固定版式缩放：整页同时适配阅读区宽与高，居中显示、无需滑动 */
function fitFixedLayout() {
  if (!current?.fixedViewport) return;
  const wrap = els.content.querySelector('.epub-fixed-wrap');
  const bookEl = wrap?.querySelector('.epub-book');
  if (!wrap || !bookEl) return;
  const { width, height } = current.fixedViewport;
  const pad = contentPadding();
  const availW = Math.max(200, els.content.clientWidth - pad.left - pad.right);
  const availH = Math.max(200, els.content.clientHeight - pad.top - pad.bottom);
  const scale = Math.min(availW / width, availH / height);
  bookEl.style.transform = `scale(${scale})`;
  wrap.style.width = Math.floor(width * scale) + 'px';
  wrap.style.height = Math.floor(height * scale) + 'px';
}

async function showPdfPage(page) {
  if (!current?.pdf) return;
  page = Math.max(1, Math.min(page, current.pdf.numPages));
  current.page = page;
  const token = ++current.renderToken;
  // 默认整页适配窗口：宽高同时受限，无需滑动即可看全（主动放大 zoom>1 时才滚动）
  const wrapCs = getComputedStyle(els.pdfWrap);
  const availW = els.pdfWrap.clientWidth - (parseFloat(wrapCs.paddingLeft) || 0) - (parseFloat(wrapCs.paddingRight) || 0);
  const availH = els.pdfWrap.clientHeight - (parseFloat(wrapCs.paddingTop) || 0) - (parseFloat(wrapCs.paddingBottom) || 0);
  const fitWidth = Math.min(availW, DEFAULT_PAGE_WIDTH + 160);
  await current.pdfMod.renderPdfPage(current.pdf.doc, page, els.pdfCanvas, fitWidth, current.zoom, els.pdfTextLayer, availH);
  if (token !== current.renderToken) return;
  els.pdfWrap.scrollTop = 0;
  els.pdfWrap.scrollLeft = 0;
  $('pdf-page-input').value = page;
  $('pdf-total').textContent = current.pdf.numPages;
  $('pdf-prev').disabled = page <= 1;
  $('pdf-next').disabled = page >= current.pdf.numPages;
  $('pdf-zoom-label').textContent = Math.round(current.zoom * 100) + '%';
  updateProgressLabel();
  renderTocActive();
  saveProgress();
  applyPdfSearchHighlight();
}

/** 章内阅读比例（0–1）：以当前页首字偏移计，翻到本章末页视为读完本章 */
function chapterRatio() {
  if (!current || current.book.format === 'pdf') return 0;
  if (current.pageIndex >= current.pageCount - 1) return 1;
  const len = current.chapterPlainText.length;
  if (!len) return current.pageCount > 1 ? current.pageIndex / (current.pageCount - 1) : 0;
  return offsetToRatio(current.anchorOffset, len);
}

function currentPercent() {
  if (!current) return 0;
  if (current.book.format === 'pdf') return (current.page / current.pdf.numPages) * 100;
  return Math.min(100, ((current.chapterIndex + chapterRatio()) / Math.max(1, totalChapters())) * 100);
}

/** 页码指示（底部留白区常显）+ 底栏进度文案 + 章节进度滑杆 */
function updatePageUI() {
  if (!current) return;
  const pct = Math.round(currentPercent());
  if (current.book.format === 'pdf') {
    els.progress.textContent = `第 ${current.page} / ${current.pdf.numPages} 页 · ${pct}%`;
    els.pageIndicator.textContent = `第 ${current.page} / ${current.pdf.numPages} 页`;
  } else {
    const total = Math.max(1, totalChapters());
    els.progress.textContent = `${currentChapterTitle()} · ${current.pageIndex + 1}/${current.pageCount} 页 · ${pct}%`;
    els.pageIndicator.textContent = `${current.pageIndex + 1}/${current.pageCount} 页 · ${pct}%`;
    els.chapterSlider.min = '1';
    els.chapterSlider.max = String(total);
    els.chapterSlider.value = String(Math.min(total, current.chapterIndex + 1));
    els.chapterSlider.disabled = total <= 1;
  }
}
function updateProgressLabel() { updatePageUI(); }

let saveTimer = null;
function saveProgress() {
  if (!current) return;
  const book = current.book;
  const ratio = chapterRatio();
  book.progress = {
    chapterIndex: current.chapterIndex,
    // 真分页位置：页首字符偏移锚点 + 章内比例 + 页码；scrollRatio 保留同值兼容旧版
    anchorOffset: current.anchorOffset || 0,
    chapterRatio: ratio,
    scrollRatio: ratio,
    pageIndex: current.pageIndex || 0,
    pageCount: current.pageCount || 1,
    page: current.page,
    percent: currentPercent(),
  };
  book.lastReadAt = Date.now();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => db.updateBook(book), 250);
}

/* ---------------- 点击翻页 ---------------- */
let tapHintTimer = null;
const TAP_HINT_KEY = 'novel-reader-tap-hint-seen';
function showTapHint() {
  try {
    if (localStorage.getItem(TAP_HINT_KEY)) {
      els.tapHint.hidden = true;
      return;
    }
    localStorage.setItem(TAP_HINT_KEY, '1');
  } catch { /* ignore storage errors */ }
  els.tapHint.hidden = false;
  els.tapHint.classList.remove('fade-out');
  clearTimeout(tapHintTimer);
  tapHintTimer = setTimeout(() => {
    els.tapHint.classList.add('fade-out');
    tapHintTimer = setTimeout(() => { els.tapHint.hidden = true; }, 600);
  }, 3800);
}

let chapterTurning = false;

/** 翻一页：TXT/EPUB 在本章页间翻（CSS 物理弹簧平移），章末/章首跨章；PDF 按页翻 */
async function turnPage(direction) {
  if (!current || chapterTurning) return;
  if (current.book.format === 'pdf') {
    const target = current.page + direction;
    if (target < 1) { toast('已是第一页'); return; }
    if (target > current.pdf.numPages) { toast('已是最后一页'); return; }
    await showPdfPage(target);
    return;
  }
  const result = turnPageTarget({
    page: current.pageIndex, pageCount: current.pageCount,
    chapterIndex: current.chapterIndex, totalChapters: totalChapters(), direction,
  });
  if (result.action === 'page') {
    setPage(result.page);
  } else if (result.action === 'next-chapter' || result.action === 'prev-chapter') {
    const atEnd = result.action === 'prev-chapter';
    const targetChapter = current.chapterIndex + (atEnd ? -1 : 1);
    chapterTurning = true;
    try { await showChapter(targetChapter, { atEnd }); } finally { chapterTurning = false; }
  } else if (result.action === 'at-end') {
    toast('已是全书最后一页');
  } else if (result.action === 'at-start') {
    toast('已是全书第一页');
  }
}

function toggleChrome() {
  els.reader.classList.toggle('chrome-hidden');
}

/* ---------------- 目录 / 书签抽屉 ---------------- */
function switchDrawerTab(tab) {
  $('tab-toc').classList.toggle('active', tab === 'toc');
  $('tab-bookmarks').classList.toggle('active', tab === 'bookmarks');
  els.tocList.hidden = tab !== 'toc';
  els.bookmarkList.hidden = tab !== 'bookmarks';
  if (tab === 'bookmarks') renderBookmarks();
}

function renderToc() {
  els.tocList.innerHTML = '';
  if (!current.toc.length) {
    els.tocList.innerHTML = '<div class="toc-empty">本书没有目录。</div>';
    return;
  }
  current.toc.forEach((entry) => {
    const btn = document.createElement('button');
    btn.className = `toc-item level-${Math.min(entry.level || 0, 2)}`;
    btn.textContent = entry.title;
    btn.dataset.spineIndex = entry.spineIndex ?? '';
    btn.dataset.page = entry.page ?? '';
    btn.addEventListener('click', async () => {
      els.tocOverlay.hidden = true;
      if (current.book.format === 'pdf') {
        if (entry.page) await showPdfPage(entry.page);
      } else if (entry.spineIndex >= 0) {
        await showChapter(entry.spineIndex, { fragment: entry.fragment || '' });
      }
    });
    els.tocList.appendChild(btn);
  });
  renderTocActive();
}
function renderTocActive() {
  if (!current) return;
  els.tocList.querySelectorAll('.toc-item').forEach((el) => {
    const active = current.book.format === 'pdf'
      ? Number(el.dataset.page) === current.page
      : Number(el.dataset.spineIndex) === current.chapterIndex;
    el.classList.toggle('active', active);
  });
}

/* ---------------- 书签（本地） ---------------- */
function visibleExcerpt() {
  // 当前页可见文本：从页首字锚点起摘录（固定版式无锚点时取整页文本）
  const plain = current.chapterPlainText || '';
  if (plain && !current.fixedViewport) {
    const slice = plain.slice(current.anchorOffset || 0, (current.anchorOffset || 0) + 500);
    if (slice.trim()) return makeExcerpt(slice);
  }
  return makeExcerpt(els.content.textContent || '');
}

async function addBookmark() {
  if (!current) return;
  const book = current.book;
  const ratio = book.format === 'pdf' ? 0 : chapterRatio();
  let excerpt = '';
  if (book.format === 'pdf') {
    try {
      const items = await current.pdfMod.pdfPageTextItems(current.pdf.doc, current.page);
      excerpt = makeExcerpt(items.map((i) => i.str).join(' '));
    } catch { /* 扫描版无文本 */ }
    if (!excerpt) excerpt = `第 ${current.page} 页`;
  } else {
    excerpt = visibleExcerpt();
  }
  const existing = await db.listBookmarks(book.id);
  const dup = existing.some((m) => (book.format === 'pdf'
    ? m.page === current.page
    : m.chapterIndex === current.chapterIndex && (Number.isFinite(m.anchorOffset)
      ? Math.abs(m.anchorOffset - (current.anchorOffset || 0)) < 20
      : Math.abs((m.chapterRatio ?? m.scrollRatio ?? 0) - ratio) < 0.01)));
  if (dup) { toast('这个位置已经有书签了'); return; }
  await db.saveBookmark({
    id: db.newId(), bookId: book.id,
    chapterIndex: current.chapterIndex, page: current.page,
    anchorOffset: current.anchorOffset || 0, chapterRatio: ratio, scrollRatio: ratio,
    pageIndex: current.pageIndex || 0, pageCount: current.pageCount || 1,
    percent: Math.round(currentPercent()),
    chapterTitle: currentChapterTitle(), excerpt, note: '',
    createdAt: Date.now(),
  });
  toast('已添加书签（在「目录 → 书签」中查看）');
  if (!els.bookmarkList.hidden) renderBookmarks();
}

async function renderBookmarks() {
  if (!current) return;
  const marks = await db.listBookmarks(current.book.id);
  els.bookmarkList.innerHTML = '';
  if (!marks.length) {
    els.bookmarkList.innerHTML = '<div class="bookmark-empty">还没有书签。<br>阅读时点工具栏「书签」或按 Ctrl/Cmd+D 即可添加。</div>';
    return;
  }
  for (const mark of marks) {
    const item = document.createElement('div');
    item.className = 'bookmark-item';
    const when = new Date(mark.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    item.innerHTML = `
      <div class="bookmark-head"><span class="bookmark-title"></span><span class="bookmark-time">${when} · ${mark.percent ?? 0}%</span></div>
      <div class="bookmark-excerpt"></div>
      ${mark.note ? '<div class="bookmark-note"></div>' : ''}
      <div class="bookmark-actions">
        <button data-act="note">✎ 备注</button>
        <button data-act="delete">删除</button>
      </div>`;
    item.querySelector('.bookmark-title').textContent = mark.chapterTitle || '书签';
    item.querySelector('.bookmark-excerpt').textContent = mark.excerpt || '';
    if (mark.note) item.querySelector('.bookmark-note').textContent = '备注：' + mark.note;
    item.addEventListener('click', async () => {
      els.tocOverlay.hidden = true;
      if (current.book.format === 'pdf') await showPdfPage(mark.page || 1);
      else await showChapter(mark.chapterIndex || 0, {
        anchorOffset: Number.isFinite(mark.anchorOffset) ? mark.anchorOffset : null,
        anchorRatio: mark.chapterRatio ?? mark.scrollRatio ?? 0,
      });
    });
    item.querySelector('[data-act="note"]').addEventListener('click', async (e) => {
      e.stopPropagation();
      const note = prompt('书签备注（留空清除）：', mark.note || '');
      if (note === null) return;
      mark.note = note.trim();
      await db.saveBookmark(mark);
      renderBookmarks();
    });
    item.querySelector('[data-act="delete"]').addEventListener('click', async (e) => {
      e.stopPropagation();
      await db.deleteBookmark(mark.id);
      renderBookmarks();
      toast('书签已删除');
    });
    els.bookmarkList.appendChild(item);
  }
}

/* ---------------- 全文搜索（分页增量渲染，支持上万条结果不卡顿） ---------------- */
const searchState = {
  query: '', caseSensitive: false, results: [], active: -1,
  token: 0, truncated: false, renderedCount: 0,
};

function resetSearch() {
  searchState.query = '';
  searchState.results = [];
  searchState.active = -1;
  searchState.renderedCount = 0;
  searchState.token++;
  searchState.truncated = false;
  $('search-input').value = '';
  $('search-results').innerHTML = '';
  $('search-status').textContent = '';
  updateSearchNav();
}

function updateSearchNav() {
  const n = searchState.results.length;
  $('search-count').textContent = n ? `${searchState.active + 1} / ${n}` : '';
  $('search-prev').disabled = n === 0;
  $('search-next').disabled = n === 0;
}

function openSearch() {
  if (!current) return;
  els.searchOverlay.hidden = false;
  const input = $('search-input');
  input.focus();
  input.select();
}

function buildSearchUnits() {
  const book = current.book;
  if (book.format === 'txt') {
    return current.chapters.map((ch, i) => ({
      key: i, label: ch.title, text: ch.title + '\n' + ch.paragraphs.join('\n'),
    }));
  }
  if (book.format === 'epub') {
    return current.epub.spine.map((item, i) => ({
      key: i, label: item.title,
      loadText: async () => {
        if (!current.textCache.has(i)) current.textCache.set(i, await epubChapterText(current.epub, i));
        return current.textCache.get(i);
      },
    }));
  }
  // PDF：逐页取文本（带缓存），大文件分批搜索不卡死
  return Array.from({ length: current.pdf.numPages }, (_, i) => ({
    key: i, label: `第 ${i + 1} 页`,
    loadText: async () => {
      if (!current.pdfTextCache.has(i + 1)) {
        const items = await current.pdfMod.pdfPageTextItems(current.pdf.doc, i + 1);
        current.pdfTextCache.set(i + 1, joinPdfTextItems(items));
      }
      return current.pdfTextCache.get(i + 1).text;
    },
  }));
}

function createSearchResultEl(r, i) {
  const item = document.createElement('div');
  item.className = 'search-result' + (i === searchState.active ? ' active' : '');
  item.dataset.idx = String(i);
  item.innerHTML = `<div class="search-result-label"></div><div class="search-result-snippet"></div>`;
  item.querySelector('.search-result-label').textContent = r.unitLabel;
  const snip = item.querySelector('.search-result-snippet');
  snip.append(document.createTextNode(r.before));
  const mark = document.createElement('mark');
  mark.textContent = r.match;
  snip.append(mark, document.createTextNode(r.after));
  item.addEventListener('click', () => gotoSearchResult(i));
  return item;
}

function updateSearchLoadMoreBtn() {
  const box = $('search-results');
  const existing = box.querySelector('.search-load-more');
  const remaining = searchState.results.length - searchState.renderedCount;
  if (remaining <= 0) {
    existing?.remove();
    return;
  }
  const btn = existing || document.createElement('button');
  btn.type = 'button';
  btn.className = 'search-load-more';
  const nextBatch = Math.min(SEARCH_PAGE_SIZE, remaining);
  btn.textContent = `加载更多 ${nextBatch} 条（已显示 ${searchState.renderedCount} / ${searchState.results.length}）`;
  if (!existing) {
    btn.addEventListener('click', () => {
      appendSearchResults(nextSearchRenderCount(searchState.renderedCount, searchState.results.length));
    });
    box.appendChild(btn);
  }
}

function appendSearchResults(targetCount) {
  const box = $('search-results');
  const end = Math.min(searchState.results.length, targetCount);
  if (end <= searchState.renderedCount) {
    updateSearchLoadMoreBtn();
    return;
  }
  const loadMoreBtn = box.querySelector('.search-load-more');
  const frag = document.createDocumentFragment();
  for (let i = searchState.renderedCount; i < end; i++) {
    frag.appendChild(createSearchResultEl(searchState.results[i], i));
  }
  if (loadMoreBtn) box.insertBefore(frag, loadMoreBtn);
  else box.appendChild(frag);
  searchState.renderedCount = end;
  updateSearchLoadMoreBtn();
}

function syncSearchActiveEl(prevIdx, nextIdx) {
  const box = $('search-results');
  if (prevIdx >= 0) {
    box.querySelector(`.search-result[data-idx="${prevIdx}"]`)?.classList.remove('active');
  }
  if (nextIdx >= 0) {
    const el = box.querySelector(`.search-result[data-idx="${nextIdx}"]`);
    if (el) {
      el.classList.add('active');
      el.scrollIntoView({ block: 'nearest' });
    }
  }
  updateSearchNav();
}

async function runSearch() {
  if (!current) return;
  const query = $('search-input').value.trim();
  if (!query) { toast('请输入要搜索的关键词'); return; }
  const token = ++searchState.token;
  searchState.query = query;
  searchState.caseSensitive = $('search-case').checked;
  searchState.results = [];
  searchState.active = -1;
  searchState.renderedCount = 0;
  $('search-results').innerHTML = '';
  updateSearchNav();
  const units = buildSearchUnits();
  $('search-status').textContent = `正在搜索全书（共 ${units.length} ${current.book.format === 'pdf' ? '页' : '章'}）…`;
  const { results, truncated, cancelled } = await searchUnits(units, query, {
    caseSensitive: searchState.caseSensitive,
    limit: SEARCH_RESULT_LIMIT,
    chunkSize: current.book.format === 'pdf' ? 4 : 8,
    onProgress: (done, total) => {
      if (token === searchState.token) $('search-status').textContent = `正在搜索… ${done}/${total}`;
    },
    isCancelled: () => token !== searchState.token,
  });
  if (cancelled || token !== searchState.token) return;
  searchState.results = results;
  searchState.truncated = truncated;
  renderSearchResults();
  $('search-status').textContent = results.length
    ? `找到 ${results.length} 处${truncated ? `（已达安全上限 ${SEARCH_RESULT_LIMIT} 处）` : ''}`
    : '没有找到匹配内容（扫描版 PDF 无文本层，无法搜索）';
  if (results.length) gotoSearchResult(0, { keepPanel: true });
}

function renderSearchResults() {
  const box = $('search-results');
  box.innerHTML = '';
  searchState.renderedCount = 0;
  appendSearchResults(nextSearchRenderCount(0, searchState.results.length));
  updateSearchNav();
}

async function gotoSearchResult(i, { keepPanel = false } = {}) {
  const n = searchState.results.length;
  if (!n || !current) return;
  const prevIdx = searchState.active;
  const nextIdx = ((i % n) + n) % n;
  searchState.active = nextIdx;
  const r = searchState.results[nextIdx];
  // 跳转目标超出当前已渲染分页时自动展开至目标所在页，无需重绘整个列表
  if (nextIdx >= searchState.renderedCount) {
    const targetPageEnd = Math.ceil((nextIdx + 1) / SEARCH_PAGE_SIZE) * SEARCH_PAGE_SIZE;
    appendSearchResults(targetPageEnd);
  }
  syncSearchActiveEl(prevIdx, nextIdx);
  // 窄屏时关掉面板才能看到正文；宽屏保留面板方便连续跳转
  if (!keepPanel && window.innerWidth < 760) els.searchOverlay.hidden = true;
  if (current.book.format === 'pdf') {
    await showPdfPage(r.unitIndex + 1); // showPdfPage 内会按当前命中高亮文本层
  } else {
    await showChapter(r.unitIndex);
    highlightDomMatches(r.matchIndex);
  }
}

/** TXT/EPUB：在当前章 DOM 中把全部命中包上 <mark>，滚动到第 matchIndex 个 */
function highlightDomMatches(matchIndex) {
  clearDomHighlights();
  const query = searchState.query;
  if (!query) return;
  const hay = (s) => (searchState.caseSensitive ? s : s.toLowerCase());
  const needle = hay(query);
  const walker = document.createTreeWalker(els.content, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) {
    if (walker.currentNode.nodeValue && hay(walker.currentNode.nodeValue).includes(needle)) {
      textNodes.push(walker.currentNode);
    }
  }
  const marks = [];
  for (const node of textNodes) {
    const text = node.nodeValue;
    const lowered = hay(text);
    const frag = document.createDocumentFragment();
    let from = 0;
    for (;;) {
      const idx = lowered.indexOf(needle, from);
      if (idx < 0) break;
      if (idx > from) frag.append(document.createTextNode(text.slice(from, idx)));
      const mark = document.createElement('mark');
      mark.className = 'search-hit';
      mark.textContent = text.slice(idx, idx + query.length);
      frag.append(mark);
      marks.push(mark);
      from = idx + query.length;
    }
    if (from < text.length) frag.append(document.createTextNode(text.slice(from)));
    node.replaceWith(frag);
  }
  if (!marks.length) return;
  const target = marks[Math.min(matchIndex, marks.length - 1)];
  target.classList.add('search-hit-current');
  // 插入 <mark> 可能微调排版，先按锚点重分页，再翻到命中所在页
  layoutPages({ anchorOffset: current.anchorOffset || 0 });
  gotoElementPage(target);
}

function clearDomHighlights() {
  els.content.querySelectorAll('mark.search-hit').forEach((mark) => {
    mark.replaceWith(document.createTextNode(mark.textContent));
  });
  els.content.normalize();
}

/** PDF：把当前页文本层中当前命中的 span 高亮（与搜索结果的页内序号对应） */
function applyPdfSearchHighlight() {
  els.pdfTextLayer.querySelectorAll('span.search-hit').forEach((s) => s.classList.remove('search-hit', 'search-hit-current'));
  if (!current || current.book.format !== 'pdf' || !searchState.query || searchState.active < 0) return;
  const r = searchState.results[searchState.active];
  if (!r || r.unitIndex + 1 !== current.page) return;
  const spans = [...els.pdfTextLayer.querySelectorAll('span')].filter((s) => s.textContent);
  if (!spans.length) return;
  const { text, offsets } = joinPdfTextItems(spans.map((s) => ({ str: s.textContent, hasEOL: false })));
  const matches = findMatches(text, searchState.query, { caseSensitive: searchState.caseSensitive, limit: 1000 });
  const m = matches[Math.min(r.matchIndex, matches.length - 1)];
  if (!m) return;
  // 本页全部命中浅高亮，当前命中深高亮
  for (const mm of matches) {
    for (const idx of itemsForMatch(offsets, mm.index, mm.length)) spans[idx]?.classList.add('search-hit');
  }
  for (const idx of itemsForMatch(offsets, m.index, m.length)) spans[idx]?.classList.add('search-hit-current');
}

function clearSearchHighlights() {
  clearDomHighlights();
  if (current && current.book.format !== 'pdf') layoutPages({ anchorOffset: current.anchorOffset || 0 });
  els.pdfTextLayer.querySelectorAll('span.search-hit').forEach((s) => s.classList.remove('search-hit', 'search-hit-current'));
  const prevIdx = searchState.active;
  searchState.active = -1;
  syncSearchActiveEl(prevIdx, -1);
  $('search-status').textContent = '高亮已清除';
}

/* ---------------- 事件 ---------------- */
$('import-btn').addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', () => { importFiles(els.fileInput.files); els.fileInput.value = ''; });
$('back-btn').addEventListener('click', closeBook);
els.prev.addEventListener('click', () => showChapter(current.chapterIndex - 1));
els.next.addEventListener('click', () => showChapter(current.chapterIndex + 1));
els.chapterSlider.addEventListener('input', () => {
  if (!current || current.book.format === 'pdf') return;
  const idx = Math.max(0, Math.min(totalChapters() - 1, Number(els.chapterSlider.value) - 1));
  const title = current.book.format === 'txt' ? current.chapters[idx]?.title : current.epub?.spine[idx]?.title;
  els.progress.textContent = `${title || `第 ${idx + 1} 章`} · 第 ${idx + 1}/${totalChapters()} 章`;
});
els.chapterSlider.addEventListener('change', () => {
  if (!current || current.book.format === 'pdf') return;
  const idx = Math.max(0, Math.min(totalChapters() - 1, Number(els.chapterSlider.value) - 1));
  showChapter(idx);
});
$('toc-btn').addEventListener('click', () => { els.tocOverlay.hidden = false; renderTocActive(); if (!els.bookmarkList.hidden) renderBookmarks(); });
$('toc-close').addEventListener('click', () => { els.tocOverlay.hidden = true; });
els.tocOverlay.addEventListener('click', (e) => { if (e.target === els.tocOverlay) els.tocOverlay.hidden = true; });
$('tab-toc').addEventListener('click', () => switchDrawerTab('toc'));
$('tab-bookmarks').addEventListener('click', () => switchDrawerTab('bookmarks'));
$('bookmark-btn').addEventListener('click', addBookmark);
$('settings-btn').addEventListener('click', () => { els.settingsOverlay.hidden = false; });
$('settings-close').addEventListener('click', () => { els.settingsOverlay.hidden = true; scheduleRepaginate(0); });
els.settingsOverlay.addEventListener('click', (e) => { if (e.target === els.settingsOverlay) els.settingsOverlay.hidden = true; });
$('search-btn').addEventListener('click', openSearch);
$('search-close').addEventListener('click', () => { els.searchOverlay.hidden = true; });
els.searchOverlay.addEventListener('click', (e) => { if (e.target === els.searchOverlay) els.searchOverlay.hidden = true; });
$('search-go').addEventListener('click', runSearch);
$('search-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    // 已有结果且关键词未变时回车跳到下一个命中，否则重新搜索
    if (searchState.results.length && $('search-input').value.trim() === searchState.query) {
      gotoSearchResult(searchState.active + 1, { keepPanel: true });
    } else runSearch();
  }
});
$('search-prev').addEventListener('click', () => gotoSearchResult(searchState.active - 1, { keepPanel: true }));
$('search-next').addEventListener('click', () => gotoSearchResult(searchState.active + 1, { keepPanel: true }));
$('search-case').addEventListener('change', () => { if (searchState.query) runSearch(); });
$('search-clear').addEventListener('click', clearSearchHighlights);

document.querySelectorAll('.theme-btn').forEach((b) =>
  b.addEventListener('click', () => { settings.theme = b.dataset.theme; applySettings(); }));
$('font-size').addEventListener('input', (e) => setFontSize(e.target.value));
$('font-size-dec').addEventListener('click', () => setFontSize(stepFontSize(settings.fontSize, -1)));
$('font-size-inc').addEventListener('click', () => setFontSize(stepFontSize(settings.fontSize, +1)));
$('line-height').addEventListener('input', (e) => { settings.lineHeight = Number(e.target.value); applySettings(); });
$('font-family').addEventListener('change', (e) => { settings.font = e.target.value; applySettings(); });
$('epub-book-styles').addEventListener('change', async (e) => {
  settings.epubBookStyles = e.target.checked;
  applySettings();
  toast(settings.epubBookStyles ? '已启用 EPUB 书内排版样式' : '已关闭书内样式，使用统一排版');
  if (current?.book.format === 'epub') {
    // 切换书内样式后重排版，以当前页首字锚点保持位置
    await showChapter(current.chapterIndex, { anchorOffset: current.anchorOffset || 0 });
  }
});

$('pdf-prev').addEventListener('click', () => showPdfPage(current.page - 1));
$('pdf-next').addEventListener('click', () => showPdfPage(current.page + 1));
$('pdf-page-input').addEventListener('change', (e) => showPdfPage(Number(e.target.value) || 1));
$('pdf-zoom-in').addEventListener('click', () => { current.zoom = Math.min(3, current.zoom + 0.25); showPdfPage(current.page); });
$('pdf-zoom-out').addEventListener('click', () => { current.zoom = Math.max(0.5, current.zoom - 0.25); showPdfPage(current.page); });

let lastWheelTurn = 0;
els.scroll.addEventListener('wheel', (e) => {
  if (!current || els.reader.hidden || anyOverlayOpen()) return;
  if (current.book.format === 'pdf' && current.zoom > 1) return; // 放大时滚轮滚动查看
  e.preventDefault();
  const delta = e.deltaY + e.deltaX;
  if (Math.abs(delta) < 8) return;
  const now = Date.now();
  if (now - lastWheelTurn < 480) return; // 触控板惯性滚动只翻一页
  lastWheelTurn = now;
  turnPage(delta > 0 ? 1 : -1);
}, { passive: false });

els.content.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-spine-index]');
  if (a) {
    e.preventDefault();
    showChapter(Number(a.dataset.spineIndex), { fragment: a.dataset.fragment || '' });
  }
});

// 点击页面翻页：记录指针按下位置，拖动后松开不触发点击翻页；左右横滑则滑动翻页
let pointerDownPos = null;
let suppressClickUntil = 0;
els.scroll.addEventListener('pointerdown', (e) => {
  pointerDownPos = { x: e.clientX, y: e.clientY };
}, { passive: true });
els.scroll.addEventListener('pointercancel', () => { pointerDownPos = null; }, { passive: true });
els.scroll.addEventListener('pointerup', (e) => {
  if (!pointerDownPos || !current || els.reader.hidden || anyOverlayOpen()) return;
  const dir = swipeDirection(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  if (!dir) return;
  if (current.book.format === 'pdf' && current.zoom > 1) return; // 放大时拖动查看，不翻页
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.toString().trim()) return; // 拖选文字不翻页
  suppressClickUntil = Date.now() + 400;
  turnPage(dir);
}, { passive: true });

els.scroll.addEventListener('click', (e) => {
  if (!current || els.reader.hidden) return;
  if (Date.now() < suppressClickUntil) return; // 刚完成滑动翻页，吞掉随后的 click
  if (anyOverlayOpen()) return; // 搜索/书签/设置面板打开时点击不翻页
  // 链接、按钮、表单等交互元素不翻页（EPUB 内部链接由上面的处理器负责）
  if (e.target.closest('a, button, input, select, textarea, label, [contenteditable]')) return;
  // 拖选文字后松开不翻页（PDF 文本层选字同样受此保护）
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.toString().trim()) return;
  // 触摸滑动/鼠标拖动滚动后不误翻页
  if (pointerDownPos && isDragDistance(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y)) return;
  pointerDownPos = null;
  const rect = els.scroll.getBoundingClientRect();
  const zone = clickZone(e.clientX - rect.left, rect.width);
  if (zone === 'left') turnPage(-1);
  else if (zone === 'right') turnPage(+1);
  else toggleChrome();
});

// 鼠标悬停左右区域时显示边缘箭头提示（触摸设备无悬停，不影响点击）
let hoverZone = '';
const hasFineHoverPointer = window.matchMedia?.('(hover: hover) and (pointer: fine)');
els.scroll.addEventListener('mousemove', (e) => {
  if (hasFineHoverPointer && !hasFineHoverPointer.matches) return;
  const rect = els.scroll.getBoundingClientRect();
  const zone = clickZone(e.clientX - rect.left, rect.width);
  if (zone === hoverZone) return;
  hoverZone = zone;
  els.reader.classList.toggle('hover-left', zone === 'left');
  els.reader.classList.toggle('hover-right', zone === 'right');
  els.scroll.style.cursor = zone === 'center' ? '' : 'pointer';
}, { passive: true });
els.scroll.addEventListener('mouseleave', () => {
  hoverZone = '';
  els.reader.classList.remove('hover-left', 'hover-right');
  els.scroll.style.cursor = '';
}, { passive: true });

document.addEventListener('keydown', (e) => {
  if (!current || els.reader.hidden) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    openSearch();
    return;
  }
  if (mod && (e.key.toLowerCase() === 'd' || e.key.toLowerCase() === 'b')) {
    e.preventDefault();
    addBookmark();
    return;
  }
  if (e.key === 'Escape') {
    els.tocOverlay.hidden = true;
    els.settingsOverlay.hidden = true;
    els.searchOverlay.hidden = true;
    els.statsOverlay.hidden = true;
    return;
  }
  if (e.target.matches('input, select, textarea')) return;
  if (anyOverlayOpen()) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') {
    e.preventDefault();
    turnPage(+1);
  } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
    e.preventDefault();
    turnPage(-1);
  }
});

window.addEventListener('resize', () => {
  // 窗口尺寸变化后按新窗口重新分页（锚点保持当前页首字）；PDF 重新整页适配
  if (current && !els.reader.hidden) scheduleRepaginate(220);
});

// 拖拽导入
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; els.dropMask.hidden = false; });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; els.dropMask.hidden = true; } });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.dropMask.hidden = true;
  if (e.dataTransfer?.files?.length) importFiles(e.dataTransfer.files);
});

/* ---------------- 本地阅读时长统计 ---------------- */
const READING_STATS_KEY = 'novel-reader-reading-stats';
const STATS_TICK_MS = 10_000;
let readingStats = (() => {
  try {
    return pruneOldDaily(normalizeStats(JSON.parse(localStorage.getItem(READING_STATS_KEY) || 'null')));
  } catch {
    return normalizeStats(null);
  }
})();
let statsTimer = null;
let statsLastTickAt = 0;
let statsLastActiveAt = 0;
let statsRemainderMs = 0;

function persistReadingStats() {
  try {
    localStorage.setItem(READING_STATS_KEY, JSON.stringify(readingStats));
  } catch { /* ignore storage errors */ }
}

function updateShelfStatsLabel() {
  const btn = $('stats-btn');
  if (!btn) return;
  const todaySec = todaySeconds(readingStats);
  const totalSec = readingStats.totalSeconds;
  if (totalSec <= 0) {
    btn.textContent = '阅读统计';
    return;
  }
  btn.textContent = `今日 ${formatDuration(todaySec, { compact: true })} · 累计 ${formatDuration(totalSec, { compact: true })}`;
}

function markReadingActivity() {
  statsLastActiveAt = Date.now();
}

function flushReadingTick() {
  const now = Date.now();
  if (!current || els.reader.hidden || document.visibilityState !== 'visible') {
    statsLastTickAt = now;
    return;
  }
  if (!statsLastTickAt) { statsLastTickAt = now; return; }
  const rawDeltaMs = Math.max(0, now - statsLastTickAt);
  statsLastTickAt = now;
  // 超过空闲阈值不计入时长；单次上限防止设备休眠唤醒跳变
  if (now - statsLastActiveAt > IDLE_TIMEOUT_MS) return;
  const cappedMs = Math.min(rawDeltaMs, MAX_TICK_SECONDS * 1000) + statsRemainderMs;
  const wholeSec = Math.floor(cappedMs / 1000);
  statsRemainderMs = cappedMs - wholeSec * 1000;
  if (wholeSec <= 0) return;
  readingStats = addReadingSeconds(readingStats, wholeSec, current.book?.id || '', now);
  persistReadingStats();
  updateShelfStatsLabel();
}

function startReadingTimer() {
  const now = Date.now();
  statsLastActiveAt = now;
  statsLastTickAt = now;
  statsRemainderMs = 0;
  clearInterval(statsTimer);
  statsTimer = setInterval(flushReadingTick, STATS_TICK_MS);
}

function stopReadingTimer() {
  flushReadingTick();
  clearInterval(statsTimer);
  statsTimer = null;
  statsRemainderMs = 0;
}

['pointerdown', 'wheel', 'keydown', 'touchstart'].forEach((ev) => {
  document.addEventListener(ev, () => {
    if (current && !els.reader.hidden) markReadingActivity();
  }, { passive: true, capture: true });
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    flushReadingTick();
  } else {
    const now = Date.now();
    statsLastTickAt = now;
    statsLastActiveAt = now;
  }
});
window.addEventListener('pagehide', flushReadingTick);

async function renderStatsDrawer() {
  const now = Date.now();
  $('stats-today').textContent = formatDuration(todaySeconds(readingStats, now));
  $('stats-week').textContent = formatDuration(weekSeconds(readingStats, now));
  $('stats-total').textContent = formatDuration(readingStats.totalSeconds);
  $('stats-streak').textContent = `${streakDays(readingStats, now)} 天`;

  const barsEl = $('stats-bars');
  barsEl.innerHTML = '';
  const days = last7Days(readingStats, now);
  const maxDaySec = Math.max(60, ...days.map((d) => d.seconds));
  for (const d of days) {
    const col = document.createElement('div');
    col.className = 'stats-bar-col' + (d.isToday ? ' is-today' : '') + (d.seconds > 0 ? ' has-data' : '');
    const pct = d.seconds > 0 ? Math.max(6, Math.round((d.seconds / maxDaySec) * 100)) : 4;
    const minText = d.seconds >= 60 ? `${Math.floor(d.seconds / 60)}m` : (d.seconds > 0 ? '<1m' : '');
    col.innerHTML = `
      <div class="stats-bar-track">
        <span class="stats-bar-val">${minText}</span>
        <div class="stats-bar-fill" style="height:${pct}%"></div>
      </div>
      <span class="stats-bar-label">${d.label}</span>`;
    barsEl.appendChild(col);
  }

  const booksEl = $('stats-books');
  booksEl.innerHTML = '';
  const libraryBooks = await db.listBooks();
  const titleById = new Map(libraryBooks.map((b) => [b.id, b.title]));
  const entries = Object.entries(readingStats.books)
    .filter(([, sec]) => sec > 0)
    .sort((a, b) => b[1] - a[1]);
  if (!entries.length) {
    booksEl.innerHTML = '<div class="stats-empty">暂无阅读记录，打开一本书开始计时。</div>';
    return;
  }
  const maxBookSec = entries[0][1];
  for (const [id, sec] of entries.slice(0, 12)) {
    const row = document.createElement('div');
    row.className = 'stats-book-row';
    const pct = Math.max(3, Math.round((sec / maxBookSec) * 100));
    row.innerHTML = `
      <div class="stats-book-head">
        <span class="stats-book-title"></span>
        <span class="stats-book-time">${formatDuration(sec)}</span>
      </div>
      <div class="stats-book-track"><div class="stats-book-fill" style="width:${pct}%"></div></div>`;
    row.querySelector('.stats-book-title').textContent = titleById.get(id) || '已移除书籍';
    booksEl.appendChild(row);
  }
}

$('stats-btn')?.addEventListener('click', () => {
  flushReadingTick();
  els.statsOverlay.hidden = false;
  renderStatsDrawer();
});
$('stats-close')?.addEventListener('click', () => { els.statsOverlay.hidden = true; });
els.statsOverlay?.addEventListener('click', (e) => { if (e.target === els.statsOverlay) els.statsOverlay.hidden = true; });
$('stats-reset')?.addEventListener('click', () => {
  if (!confirm('确定清除本机所有阅读时长统计吗？')) return;
  readingStats = normalizeStats(null);
  persistReadingStats();
  updateShelfStatsLabel();
  renderStatsDrawer();
  toast('统计记录已清除');
});

/* ---------------- 启动 ---------------- */
applySettings();
updateShelfStatsLabel();
seedSampleIfNeeded().then(renderShelf);
