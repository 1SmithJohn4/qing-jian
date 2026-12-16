import './styles.css';
import { decodeTxt, splitChapters, chapterToHtml, escapeHtml } from './txt.js';
import { parseEpub, renderEpubChapter, epubCoverBlob, epubResourceBlob, epubChapterText } from './epub.js';
import * as db from './db.js';
import { clampFontSize, stepFontSize, clickZone, isDragDistance, FONT_SIZE_MIN, FONT_SIZE_MAX,
  pageCountFromScrollWidth, clampPage, pageForX, turnPageTarget, pageForOffset,
  ratioToOffset, offsetToRatio, migrateProgress, swipeDirection,
  flipPlan, flipShadeOpacity, flipRequestDecision,
  normalizeFlipSpeed, flipDurationMs, FLIP_STRIPS, flipStripAngles, curlGeometry } from './paging.js';
import { searchUnits, findMatches, joinPdfTextItems, itemsForMatch, makeExcerpt, SEARCH_RESULT_LIMIT } from './search.js';
import { SAMPLE_TITLE, SAMPLE_TEXT } from './sample.js';

const $ = (id) => document.getElementById(id);
const els = {
  shelf: $('shelf-view'), reader: $('reader-view'), grid: $('book-grid'), empty: $('shelf-empty'),
  fileInput: $('file-input'), scroll: $('reader-scroll'), content: $('reader-content'),
  pdfWrap: $('pdf-wrap'), pdfCanvas: $('pdf-canvas'), pdfBar: $('pdf-bar'), pdfTextLayer: $('pdf-text-layer'),
  title: $('reader-title'), progress: $('reader-progress'),
  prev: $('prev-btn'), next: $('next-btn'),
  tocOverlay: $('toc-overlay'), tocList: $('toc-list'), bookmarkList: $('bookmark-list'),
  settingsOverlay: $('settings-overlay'), searchOverlay: $('search-overlay'),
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
  serif: '"Noto Serif SC","Songti SC","STSong","SimSun",serif',
  sans: '"PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif',
  kai: '"Kaiti SC","KaiTi","STKaiti","楷体",serif',
  system: '-apple-system,"PingFang SC","Microsoft YaHei",sans-serif',
};
const settings = Object.assign(
  { theme: 'light', fontSize: 18, lineHeight: 1.9, pageWidth: 720, font: 'serif', epubBookStyles: true, flipAnimation: true, flipSpeed: 'gentle' },
  JSON.parse(localStorage.getItem('novel-reader-settings') || '{}'),
);
function applySettings() {
  settings.fontSize = clampFontSize(settings.fontSize);
  document.body.dataset.theme = settings.theme;
  const r = document.documentElement.style;
  r.setProperty('--font-size', settings.fontSize + 'px');
  r.setProperty('--line-height', settings.lineHeight);
  r.setProperty('--page-width', settings.pageWidth + 'px');
  r.setProperty('--reader-font', FONT_STACKS[settings.font] || FONT_STACKS.serif);
  localStorage.setItem('novel-reader-settings', JSON.stringify(settings));
  $('font-size').value = settings.fontSize;
  $('line-height').value = settings.lineHeight;
  $('page-width').value = settings.pageWidth;
  $('font-family').value = settings.font;
  $('epub-book-styles').checked = settings.epubBookStyles !== false;
  $('flip-animation').checked = settings.flipAnimation !== false;
  settings.flipSpeed = normalizeFlipSpeed(settings.flipSpeed); // 旧设置无此项/损坏值 → 舒缓
  document.querySelectorAll('.flip-speed-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.flipSpeed === settings.flipSpeed);
    b.disabled = settings.flipAnimation === false;
  });
  $('flip-speed-row').classList.toggle('disabled', settings.flipAnimation === false);
  // 字号直观显示：设置面板内大数值、A−/A＋ 边界状态、实时预览（字号+字体+行距）；工具栏按钮只显示「设置」
  $('font-size-value').textContent = settings.fontSize;
  $('font-size-dec').disabled = settings.fontSize <= FONT_SIZE_MIN;
  $('font-size-inc').disabled = settings.fontSize >= FONT_SIZE_MAX;
  const preview = $('font-size-preview');
  preview.style.fontSize = settings.fontSize + 'px';
  preview.style.lineHeight = settings.lineHeight;
  preview.style.fontFamily = FONT_STACKS[settings.font] || FONT_STACKS.serif;
  $('line-height-label').textContent = Number(settings.lineHeight).toFixed(1);
  $('page-width-label').textContent = settings.pageWidth + 'px';
  document.querySelectorAll('.theme-btn').forEach((b) => b.classList.toggle('active', b.dataset.theme === settings.theme));
  // 字号/行距/页宽/字体/主题变化后按新窗口排版重新分页，锚点保持当前页首字
  const layoutKey = [settings.fontSize, settings.lineHeight, settings.pageWidth, settings.font, settings.theme].join('|');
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
  return !els.tocOverlay.hidden || !els.settingsOverlay.hidden || !els.searchOverlay.hidden;
}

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

/* ---------------- 书架 ---------------- */
async function renderShelf() {
  const books = await db.listBooks();
  els.grid.innerHTML = '';
  els.empty.hidden = books.length > 0;
  for (const book of books) {
    const card = document.createElement('div');
    card.className = 'book-card';
    const pct = Math.round(book.progress?.percent || 0);
    const unitLabel = book.format === 'pdf' ? `共 ${book.totalUnits} 页` : `共 ${book.totalUnits} 章`;
    card.innerHTML = `
      <div class="book-cover${book.cover ? ' has-cover' : ''}">${book.cover ? `<img alt="封面" src="${book.cover}">` : `<span class="cover-title"></span><span class="cover-format">${escapeHtml(book.format.toUpperCase())}</span>`}</div>
      <div class="book-meta">
        <div class="book-title"></div>
        <div class="book-author"></div>
        <div class="progress-bar"><div style="width:${pct}%"></div></div>
        <div class="book-tags">
          <span class="format-badge">${book.format.toUpperCase()}</span>
          <span class="tag-unit">${unitLabel}</span>
          <span class="tag-status">${pct <= 0 ? '未开始' : pct >= 100 ? '已读完' : `已读 ${pct}%`}</span>
        </div>
      </div>
      <button class="book-delete" title="删除" aria-label="删除">✕</button>`;
    card.querySelector('.book-title').textContent = book.title;
    const coverTitle = card.querySelector('.cover-title');
    if (coverTitle) coverTitle.textContent = book.title;
    card.querySelector('.book-author').textContent = book.author || '';
    card.addEventListener('click', () => openBook(book));
    card.querySelector('.book-delete').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (confirm(`确定删除《${book.title}》吗？阅读进度与书签也会一并删除。`)) {
        await db.deleteBook(book.id);
        await renderShelf();
        toast('已删除');
      }
    });
    els.grid.appendChild(card);
  }
}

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
    showTapHint();
    const isPdf = book.format === 'pdf';
    els.pdfBar.hidden = !isPdf;
    document.querySelector('.reader-footer').hidden = isPdf;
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
  if (flipState) { const st = flipState; flipState = null; st.pending.length = 0; st.finish(); }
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
  if (flipState?.phase === 'animating') flipState.finish(); // 窗口/排版变化：活页尺寸失效，立即落页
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
  const fitWidth = Math.min(availW, settings.pageWidth + 160);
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

/** 页码指示（底部留白区常显）+ 底栏进度文案 */
function updatePageUI() {
  if (!current) return;
  const pct = Math.round(currentPercent());
  if (current.book.format === 'pdf') {
    els.progress.textContent = `第 ${current.page} / ${current.pdf.numPages} 页 · ${pct}%`;
    els.pageIndicator.textContent = `第 ${current.page} / ${current.pdf.numPages} 页`;
  } else {
    els.progress.textContent = `${currentChapterTitle()} · 第 ${current.chapterIndex + 1}/${totalChapters()} 章 · 本章第 ${current.pageIndex + 1}/${current.pageCount} 页 · ${pct}%`;
    els.pageIndicator.textContent = `本章第 ${current.pageIndex + 1}/${current.pageCount} 页 · ${pct}%`;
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
function showTapHint() {
  els.tapHint.hidden = false;
  els.tapHint.classList.remove('fade-out');
  clearTimeout(tapHintTimer);
  tapHintTimer = setTimeout(() => {
    els.tapHint.classList.add('fade-out');
    tapHintTimer = setTimeout(() => { els.tapHint.hidden = true; }, 600);
  }, 3500);
}

let chapterTurning = false;

/* ---------------- 仿真翻页（v0.5，v0.5.1 放慢柔化）：活页绕书脊 3D 翻转 ----------------
 * 下一页：克隆当前页为活页覆盖，底层先切到目标页（页内/跨章/PDF 均可），
 *         活页绕左边缘（书脊）0°→-180° 翻走，露出目标页。
 * 上一页：当前页快照作底层盖住，底层切到目标页后克隆目标页为活页，
 *         活页 -180°→0° 从书脊左侧翻回落页。
 * v0.5.1：默认 900ms 舒缓（设置三档速度）；活页分条链式弯曲成弧、页尖滞后，
 * 角度曲线起手轻缓/落页减速；书脊宽幅柔和明暗渐显渐隐，底层受光高光带扫过。
 * 纸背为纸纹 + 淡淡透字（镜像克隆低透明度）；纸面明暗与投影随角度变化。
 * 连点：底层切换中排队（上限 3），动画中打断即落页再翻下一页，不错页、不残留覆盖层。
 * 设置「仿真翻页」关 / 系统减少动态效果 / PDF 放大时，退回原平移翻页。 */
let flipState = null; // {phase:'switching'|'animating', startedAt, pending:[], finish()}
let flipStage = null;

function flipEnabled() {
  if (settings.flipAnimation === false) return false;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
  if (current?.book.format === 'pdf' && current.zoom > 1) return false; // 放大时滚动查看，不仿真
  return true;
}

function ensureFlipStage() {
  if (!flipStage) {
    flipStage = document.createElement('div');
    flipStage.className = 'flip-stage';
    flipStage.setAttribute('aria-hidden', 'true');
    els.reader.appendChild(flipStage);
  }
  return flipStage;
}

/**
 * 当前页快照：{rect（相对阅读器）, makeContent(back) 生成正面/纸背内容元素}
 * TXT/EPUB（含固定版式）克隆正文容器（多栏偏移随克隆保留，恰为当前页）；
 * PDF 复制 canvas 位图。克隆仅存活于动画期间，结束即移除。
 */
function snapshotPage() {
  const readerRect = els.reader.getBoundingClientRect();
  if (current.book.format === 'pdf') {
    const box = els.pdfWrap.querySelector('.pdf-page-box');
    const r = box.getBoundingClientRect();
    const snap = document.createElement('canvas');
    snap.width = els.pdfCanvas.width;
    snap.height = els.pdfCanvas.height;
    snap.getContext('2d').drawImage(els.pdfCanvas, 0, 0);
    return {
      rect: { left: r.left - readerRect.left, top: r.top - readerRect.top, width: r.width, height: r.height },
      makeContent(back) {
        const c = document.createElement('canvas');
        c.className = 'flip-pdf-img' + (back ? ' flip-back-clone' : '');
        c.width = snap.width;
        c.height = snap.height;
        c.getContext('2d').drawImage(snap, 0, 0);
        return c;
      },
    };
  }
  const r = els.content.getBoundingClientRect();
  const clone = els.content.cloneNode(true);
  clone.removeAttribute('id');
  clone.hidden = false;
  return {
    rect: { left: r.left - readerRect.left, top: r.top - readerRect.top, width: r.width, height: r.height },
    makeContent(back) {
      const el = clone.cloneNode(true);
      el.classList.add('flip-clone');
      if (back) el.classList.add('flip-back-clone');
      el.querySelectorAll('.page-flow').forEach((f) => { f.style.transition = 'none'; });
      return el;
    },
  };
}

function placeFlipEl(el, rect) {
  el.style.left = rect.left + 'px';
  el.style.top = rect.top + 'px';
  el.style.width = rect.width + 'px';
  el.style.height = rect.height + 'px';
  return el;
}

/**
 * 由快照组装活页（v0.5.1 分条弯曲）：横向切成 FLIP_STRIPS 条链式嵌套，
 * 条 i 定位在条 i-1 右边缘、绕自身左边缘转，逐条转角渐变使纸面成弧、
 * 页尖滞后，不再像硬板绕固定轴转。每条含正面（页内容切片）+ 纸背
 * （透字纸纹切片）+ 明暗层；切片靠内层整页克隆横向偏移对齐，
 * 明暗渐变以整页宽为背景尺寸逐条偏移，保证跨条连续、无缝隙。
 */
function buildFlipLeaf(snap, direction) {
  const leaf = placeFlipEl(document.createElement('div'), snap.rect);
  leaf.className = 'flip-leaf';
  const stripW = snap.rect.width / FLIP_STRIPS;
  const startAngles = flipStripAngles(0, direction);
  const strips = [];
  let parent = leaf;
  for (let i = 0; i < FLIP_STRIPS; i++) {
    const strip = document.createElement('div');
    strip.className = 'flip-strip'
      + (i === 0 ? ' flip-spine-strip' : '')
      + (i === FLIP_STRIPS - 1 ? ' flip-tip-strip' : '');
    strip.style.left = i === 0 ? '0px' : '100%';
    strip.style.width = i === 0 ? stripW + 'px' : '100%';
    strip.style.transform = `rotateY(${startAngles[i]}deg)`;
    for (const back of [false, true]) {
      const face = document.createElement('div');
      face.className = 'flip-face' + (back ? ' flip-back' : '');
      const inner = document.createElement('div');
      inner.className = 'flip-strip-inner';
      inner.style.width = snap.rect.width + 'px';
      // 正面切片偏移 -i 条宽；纸背面经 rotateY(180) 镜像，偏移取对称条
      inner.style.left = (-(back ? FLIP_STRIPS - 1 - i : i) * stripW) + 'px';
      inner.appendChild(snap.makeContent(back));
      face.appendChild(inner);
      const shade = document.createElement('div');
      shade.className = 'flip-shade';
      shade.style.backgroundSize = snap.rect.width + 'px 100%';
      shade.style.backgroundPositionX = (-(back ? FLIP_STRIPS - 1 - i : i) * stripW) + 'px';
      face.appendChild(shade);
      strip.appendChild(face);
    }
    parent.appendChild(strip);
    parent = strip;
    strips.push(strip);
  }
  return { leaf, strips };
}


/** v0.6.0 仿真卷页：斜向折线扫过页面，正面裁剪、纸背镜像反射（起点式卷角） */
function buildCurlLeaf(snap, direction) {
  const leaf = placeFlipEl(document.createElement('div'), snap.rect);
  leaf.className = 'flip-leaf curl-leaf';
  const frontWrap = document.createElement('div');
  frontWrap.className = 'curl-front';
  frontWrap.appendChild(snap.makeContent(false));
  const frontShade = document.createElement('div');
  frontShade.className = 'curl-front-shade';
  frontWrap.appendChild(frontShade);
  const shadow = document.createElement('div');
  shadow.className = 'curl-shadow';
  const backWrap = document.createElement('div');
  backWrap.className = 'curl-back-wrap';
  const backClip = document.createElement('div');
  backClip.className = 'curl-back-clip';
  const backInner = document.createElement('div');
  backInner.className = 'curl-back-inner';
  backInner.appendChild(snap.makeContent(true));
  backClip.appendChild(backInner);
  const backShade = document.createElement('div');
  backShade.className = 'curl-back-shade';
  backClip.appendChild(backShade);
  backWrap.appendChild(backClip);
  leaf.append(frontWrap, shadow, backWrap);
  const W = snap.rect.width;
  const H = snap.rect.height;
  const poly = (pts) => pts.length
    ? `polygon(${pts.map((pt) => `${pt.x.toFixed(1)}px ${pt.y.toFixed(1)}px`).join(',')})`
    : 'polygon(0 0,0 0,0 0)';
  function render(progress) {
    const g = curlGeometry(progress, W, H, direction);
    frontWrap.style.clipPath = poly(g.front);
    backClip.style.clipPath = poly(g.back);
    const [a, b, c, d, e, f] = g.matrix;
    backInner.style.transform = `matrix(${a},${b},${c},${d},${e},${f})`;
    const strength = flipShadeOpacity(progress);
    backShade.style.background =
      `linear-gradient(${g.shadeAngle.toFixed(1)}deg,` +
      `rgba(38,30,20,${(0.34 * strength).toFixed(3)}) 0%,` +
      `rgba(255,252,244,${(0.20 * strength).toFixed(3)}) 42%,` +
      `rgba(38,30,20,${(0.22 * strength).toFixed(3)}) 78%,` +
      `rgba(38,30,20,${(0.30 * strength).toFixed(3)}) 100%)`;
    frontShade.style.background =
      `linear-gradient(${g.shadeAngle.toFixed(1)}deg,` +
      `transparent 55%,rgba(38,30,20,${(0.16 * strength).toFixed(3)}) 100%)`;
    shadow.style.transform =
      `translate(${g.foldMid.x}px,${g.foldMid.y}px) rotate(${(g.foldAngle - 90).toFixed(1)}deg) translate(-50%,-50%)`;
    shadow.style.opacity = String(strength);
    // 末段纸背越过书脊后淡出，避免落页瞬间跳变
    backWrap.style.opacity = progress > 0.85 ? String(Math.max(0, (1 - progress) / 0.15)) : '1';
  }
  render(direction > 0 ? 0 : 1);
  return { leaf, render };
}

/**
 * 执行一次仿真翻页：switchFn 负责把底层切到目标页（进度以目标页为准保存）。
 * 返回 Promise，动画结束/被打断后 resolve；覆盖层必定清理。
 */
function runFlip(direction, switchFn) {
  const plan = flipPlan(direction);
  const stage = ensureFlipStage();
  const state = {
    phase: 'switching', startedAt: Date.now(), pending: [], finish: null,
    durationMs: flipDurationMs(settings.flipSpeed),
  };
  flipState = state;
  let leaf = null;
  let underlay = null;
  let raf = 0;
  let done = false;
  return new Promise((resolve) => {
    const cleanup = () => {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      leaf?.remove();
      underlay?.remove();
      const flow = pageFlowEl();
      if (flow) flow.style.transition = '';
      resolve();
    };
    state.finish = cleanup; // 打断 = 立即落页（底层已是目标页）并清理覆盖层
    (async () => {
      try {
        const flow = pageFlowEl();
        if (flow) flow.style.transition = 'none';
        let curl = null;
        if (plan.leafSource === 'current') {
          curl = buildCurlLeaf(snapshotPage(), direction);
          leaf = curl.leaf;
          stage.appendChild(leaf);
        } else {
          const snap = snapshotPage();
          underlay = placeFlipEl(document.createElement('div'), snap.rect);
          underlay.className = 'flip-underlay flip-face';
          underlay.appendChild(snap.makeContent(false));
          stage.appendChild(underlay);
        }
        await switchFn();
        if (done) return;
        if (plan.leafSource === 'target') {
          curl = buildCurlLeaf(snapshotPage(), direction);
          leaf = curl.leaf;
          stage.appendChild(leaf);
        }
        state.phase = 'animating';
        state.startedAt = Date.now();
        const t0 = performance.now();
        await new Promise((animDone) => {
          const frame = (now) => {
            if (done) { animDone(); return; }
            const p = Math.min(1, (now - t0) / state.durationMs);
            curl.render(direction > 0 ? p : 1 - p);
            if (p < 1) raf = requestAnimationFrame(frame);
            else animDone();
          };
          raf = requestAnimationFrame(frame);
        });
      } catch (e) {
        console.error('仿真翻页失败，已落页', e);
      } finally {
        cleanup();
      }
    })();
  });
}

/** 翻一页：TXT/EPUB 在本章页间翻，章末/章首跨章；PDF 按页翻。仿真开启时走活页动画 */
async function turnPage(direction) {
  if (!current) return;
  if (flipState) {
    const decision = flipRequestDecision({
      phase: flipState.phase,
      elapsedMs: Date.now() - flipState.startedAt,
      pendingCount: flipState.pending.length,
      durationMs: flipState.durationMs,
    });
    if (decision === 'queue') { flipState.pending.push(direction); return; }
    if (decision === 'drop') return;
    if (decision === 'interrupt') flipState.finish(); // 立即落页，随后从目标页继续翻
  }
  if (chapterTurning) return;
  let switchFn = null;
  if (current.book.format === 'pdf') {
    const target = current.page + direction;
    if (target < 1) { toast('已是第一页'); return; }
    if (target > current.pdf.numPages) { toast('已是最后一页'); return; }
    switchFn = () => showPdfPage(target);
  } else {
    const result = turnPageTarget({
      page: current.pageIndex, pageCount: current.pageCount,
      chapterIndex: current.chapterIndex, totalChapters: totalChapters(), direction,
    });
    if (result.action === 'page') {
      switchFn = () => setPage(result.page);
    } else if (result.action === 'next-chapter' || result.action === 'prev-chapter') {
      const atEnd = result.action === 'prev-chapter';
      const targetChapter = current.chapterIndex + (atEnd ? -1 : 1);
      switchFn = async () => {
        chapterTurning = true;
        try { await showChapter(targetChapter, { atEnd }); } finally { chapterTurning = false; }
      };
    } else if (result.action === 'at-end') {
      toast('已是全书最后一页');
      return;
    } else if (result.action === 'at-start') {
      toast('已是全书第一页');
      return;
    }
  }
  if (!switchFn) return;
  if (!flipEnabled()) { await switchFn(); return; }
  const flipping = runFlip(direction, switchFn);
  const myState = flipState;
  await flipping;
  if (flipState !== myState) {
    // 本次动画被连点打断且已被下一次翻页接管：把先前排队的请求转交新状态，不丢页
    if (flipState && myState.pending.length) flipState.pending.unshift(...myState.pending);
    return;
  }
  // 处理动画/切换期间排队的连点，依次翻完
  const pending = myState.pending.splice(0);
  flipState = null;
  for (const dir of pending) await turnPage(dir);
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

/* ---------------- 全文搜索 ---------------- */
const searchState = { query: '', caseSensitive: false, results: [], active: -1, token: 0, truncated: false };

function resetSearch() {
  searchState.query = '';
  searchState.results = [];
  searchState.active = -1;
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

async function runSearch() {
  if (!current) return;
  const query = $('search-input').value.trim();
  if (!query) { toast('请输入要搜索的关键词'); return; }
  const token = ++searchState.token;
  searchState.query = query;
  searchState.caseSensitive = $('search-case').checked;
  searchState.results = [];
  searchState.active = -1;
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
    ? `找到 ${results.length} 处${truncated ? `（已达上限 ${SEARCH_RESULT_LIMIT} 处，请缩小关键词）` : ''}，点击结果跳转，高亮会保留`
    : '没有找到匹配内容（扫描版 PDF 无文本层，无法搜索）';
  if (results.length) gotoSearchResult(0, { keepPanel: true });
}

function renderSearchResults() {
  const box = $('search-results');
  box.innerHTML = '';
  searchState.results.forEach((r, i) => {
    const item = document.createElement('div');
    item.className = 'search-result' + (i === searchState.active ? ' active' : '');
    item.innerHTML = `<div class="search-result-label"></div><div class="search-result-snippet"></div>`;
    item.querySelector('.search-result-label').textContent = r.unitLabel;
    const snip = item.querySelector('.search-result-snippet');
    snip.append(document.createTextNode(r.before));
    const mark = document.createElement('mark');
    mark.textContent = r.match;
    snip.append(mark, document.createTextNode(r.after));
    item.addEventListener('click', () => gotoSearchResult(i));
    box.appendChild(item);
  });
  updateSearchNav();
}

async function gotoSearchResult(i, { keepPanel = false } = {}) {
  const n = searchState.results.length;
  if (!n || !current) return;
  searchState.active = ((i % n) + n) % n;
  const r = searchState.results[searchState.active];
  renderSearchResults();
  const activeEl = $('search-results').children[searchState.active];
  if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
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
  searchState.active = -1;
  updateSearchNav();
  renderSearchResults();
  $('search-status').textContent = '高亮已清除';
}

/* ---------------- 事件 ---------------- */
$('import-btn').addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', () => { importFiles(els.fileInput.files); els.fileInput.value = ''; });
$('back-btn').addEventListener('click', closeBook);
els.prev.addEventListener('click', () => showChapter(current.chapterIndex - 1));
els.next.addEventListener('click', () => showChapter(current.chapterIndex + 1));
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
$('page-width').addEventListener('input', (e) => { settings.pageWidth = Number(e.target.value); applySettings(); });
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

$('flip-animation').addEventListener('change', (e) => {
  settings.flipAnimation = e.target.checked;
  applySettings();
  if (!settings.flipAnimation && flipState) flipState.finish();
  toast(settings.flipAnimation ? '已开启仿真翻页' : '已关闭仿真翻页，使用平移翻页');
});
document.querySelectorAll('.flip-speed-btn').forEach((b) =>
  b.addEventListener('click', () => {
    settings.flipSpeed = normalizeFlipSpeed(b.dataset.flipSpeed);
    applySettings();
    toast(`翻页速度：${b.textContent.trim()}`);
  }));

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
els.scroll.addEventListener('mousemove', (e) => {
  if (e.pointerType === 'touch') return;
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

/* ---------------- 启动 ---------------- */
applySettings();
seedSampleIfNeeded().then(renderShelf);
