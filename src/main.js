import './styles.css';
import { decodeTxt, splitChapters, chapterToHtml } from './txt.js';
import { parseEpub, renderEpubChapter, epubResourceBlob } from './epub.js';
import * as db from './db.js';
import {
  clampFontSize, stepFontSize, clickZone, isDragDistance, FONT_SIZE_MIN, FONT_SIZE_MAX,
  pageCountFromScrollWidth, clampPage, pageForX, turnPageTarget, pageForOffset,
  ratioToOffset, offsetToRatio, migrateProgress, swipeDirection,
} from './paging.js';
import { makeExcerpt } from './search.js';
import { convertElementToSimplified, toSimplified } from './zh-convert.js';
import { buildBackupPayload, parseBackupPayload } from './backup.js';
import { createStatsController } from './ui-stats.js';
import { createSearchController } from './ui-search.js';
import { createShelfController } from './ui-shelf.js';
import { createHighlightsController } from './ui-highlights.js';
import { createQuoteCardController } from './ui-quote-card.js';
import { createFontsController } from './ui-fonts.js';
import { countReadableChars, estimateRemainingMinutes, formatRemainingTime } from './reading-time.js';

const $ = (id) => document.getElementById(id);
const els = {
  shelf: $('shelf-view'), reader: $('reader-view'), grid: $('book-grid'), empty: $('shelf-empty'),
  fileInput: $('file-input'), scroll: $('reader-scroll'), content: $('reader-content'),
  pdfWrap: $('pdf-wrap'), pdfCanvas: $('pdf-canvas'), pdfBar: $('pdf-bar'), pdfTextLayer: $('pdf-text-layer'),
  title: $('reader-title'), progress: $('reader-progress'),
  chapterBar: $('chapter-bar'), chapterSlider: $('chapter-slider'),
  prev: $('prev-btn'), next: $('next-btn'),
  tocOverlay: $('toc-overlay'), tocList: $('toc-list'), bookmarkList: $('bookmark-list'), highlightsList: $('highlights-list'),
  settingsOverlay: $('settings-overlay'), searchOverlay: $('search-overlay'), statsOverlay: $('stats-overlay'),
  toast: $('toast'), dropMask: $('drop-mask'), tapHint: $('tap-hint'),
  chapterRunningHead: $('chapter-running-head'), pageIndicator: $('page-indicator'),
  jumpBackWrap: $('jump-back-wrap'), jumpBackBtn: $('jump-back-btn'),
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
const PAGE_GAP = 48; // 分页栏间距（页与页之间的空白，翻页平移步长 = 页宽 + 栏距）
const systemDarkQuery = window.matchMedia?.('(prefers-color-scheme: dark)');

const settings = Object.assign(
  {
    theme: 'light',
    fontSize: 18,
    lineHeight: 1.9,
    paragraphSpacing: 0.65,
    firstLineIndent: true,
    brightness: 100,
    font: 'serif',
    epubBookStyles: true,
    pdfNightInvert: true,
    toSimplified: false,
    keepScreenOn: true,
    volumeTurn: true,
  },
  JSON.parse(localStorage.getItem('novel-reader-settings') || '{}'),
);

let current = null; // {book, chapters?, toc, epub?, pdf?, chapterIndex, page, zoom, imageUrls:Map, renderToken, textCache, pdfTextCache, fixedViewport}

function resolveTheme(mode) {
  if (mode === 'auto') return systemDarkQuery?.matches ? 'dark' : 'light';
  return ['light', 'sepia', 'dark'].includes(mode) ? mode : 'light';
}

let wakeLockSentinel = null;
async function syncWakeLock() {
  const shouldKeep = !!(settings.keepScreenOn && current && !els.reader.hidden);
  window.AndroidNative?.setKeepScreenOn(shouldKeep);
  if (!navigator.wakeLock?.request) return;
  try {
    if (shouldKeep && !wakeLockSentinel) {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener('release', () => { wakeLockSentinel = null; });
    } else if (!shouldKeep && wakeLockSentinel) {
      await wakeLockSentinel.release();
      wakeLockSentinel = null;
    }
  } catch { /* ignore unsupported/denied wake lock */ }
}

function getResolvedFontStack() {
  const base = FONT_STACKS[settings.font] || FONT_STACKS.serif;
  return fontsCtrl ? fontsCtrl.resolveFontStack(settings.font, base) : base;
}

function applySettings() {
  settings.fontSize = clampFontSize(settings.fontSize);
  settings.paragraphSpacing = Math.max(0.2, Math.min(1.6, Number(settings.paragraphSpacing) || 0.65));
  settings.brightness = Math.max(55, Math.min(100, Number(settings.brightness) || 100));
  const resolvedTheme = resolveTheme(settings.theme);
  const resolvedFont = getResolvedFontStack();
  document.body.dataset.theme = resolvedTheme;
  document.body.classList.toggle('pdf-night-invert', settings.pdfNightInvert !== false);
  window.AndroidTheme?.setDark(resolvedTheme === 'dark');
  window.AndroidNative?.setVolumeTurnEnabled(settings.volumeTurn !== false);
  const r = document.documentElement.style;
  r.setProperty('--font-size', settings.fontSize + 'px');
  r.setProperty('--line-height', settings.lineHeight);
  r.setProperty('--paragraph-spacing', settings.paragraphSpacing.toFixed(2) + 'em');
  r.setProperty('--first-line-indent', settings.firstLineIndent !== false ? '2em' : '0');
  r.setProperty('--reader-dim-opacity', ((100 - settings.brightness) / 100 * 0.72).toFixed(3));
  r.setProperty('--page-width', DEFAULT_PAGE_WIDTH + 'px');
  r.setProperty('--reader-font', resolvedFont);
  localStorage.setItem('novel-reader-settings', JSON.stringify(settings));
  $('font-size').value = settings.fontSize;
  $('line-height').value = settings.lineHeight;
  const pSpaceEl = $('paragraph-spacing');
  if (pSpaceEl) pSpaceEl.value = settings.paragraphSpacing;
  const brightEl = $('reader-brightness');
  if (brightEl) brightEl.value = settings.brightness;
  const fontSel = $('font-family');
  if (fontSel && (!settings.font.startsWith('custom:') || fontsCtrl?.hasFontKey(settings.font))) {
    fontSel.value = settings.font;
  }
  $('epub-book-styles').checked = settings.epubBookStyles !== false;
  const indentEl = $('first-line-indent');
  if (indentEl) indentEl.checked = settings.firstLineIndent !== false;
  const simpEl = $('to-simplified');
  if (simpEl) simpEl.checked = !!settings.toSimplified;
  const pdfInvEl = $('pdf-night-invert');
  if (pdfInvEl) pdfInvEl.checked = settings.pdfNightInvert !== false;
  const wakeEl = $('keep-screen-on');
  if (wakeEl) wakeEl.checked = settings.keepScreenOn !== false;
  const volEl = $('volume-turn');
  if (volEl) volEl.checked = settings.volumeTurn !== false;
  $('font-size-dec').disabled = settings.fontSize <= FONT_SIZE_MIN;
  $('font-size-inc').disabled = settings.fontSize >= FONT_SIZE_MAX;
  const preview = $('font-size-preview');
  preview.style.fontSize = settings.fontSize + 'px';
  preview.style.lineHeight = settings.lineHeight;
  preview.style.fontFamily = resolvedFont;
  $('line-height-label').textContent = Number(settings.lineHeight).toFixed(1);
  const pSpaceLabel = $('paragraph-spacing-label');
  if (pSpaceLabel) pSpaceLabel.textContent = settings.paragraphSpacing.toFixed(1) + 'em';
  const brightLabel = $('reader-brightness-label');
  if (brightLabel) brightLabel.textContent = `${Math.round(settings.brightness)}%`;
  document.querySelectorAll('.theme-btn').forEach((b) => b.classList.toggle('active', b.dataset.theme === settings.theme));
  syncWakeLock();
  // 字号/行距/段距/缩进/字体/主题变化后按新窗口排版重新分页，锚点保持当前页首字
  const layoutKey = [settings.fontSize, settings.lineHeight, settings.paragraphSpacing, settings.firstLineIndent, settings.font, resolvedTheme].join('|');
  const layoutChanged = prevLayoutKey !== null && layoutKey !== prevLayoutKey;
  prevLayoutKey = layoutKey;
  if (layoutChanged && current) scheduleRepaginate(180);
}

systemDarkQuery?.addEventListener?.('change', () => {
  if (settings.theme === 'auto') applySettings();
});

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

/* ---------------- 跳转返回栈 ---------------- */
let jumpStack = [];
const MAX_JUMP_STACK = 8;

function renderJumpBack() {
  if (!els.jumpBackWrap || !els.jumpBackBtn) return;
  if (!jumpStack.length || !current || els.reader.hidden) {
    els.jumpBackWrap.hidden = true;
    return;
  }
  const top = jumpStack[jumpStack.length - 1];
  els.jumpBackBtn.textContent = `↩ 返回 ${top.label}`;
  els.jumpBackWrap.hidden = false;
}

function clearJumpStack() {
  jumpStack = [];
  renderJumpBack();
}

function pushJumpOrigin() {
  if (!current || els.reader.hidden) return;
  const isPdf = current.book.format === 'pdf';
  const entry = isPdf
    ? {
      format: 'pdf',
      page: current.page || 1,
      label: `第 ${current.page || 1} 页`,
    }
    : {
      format: current.book.format,
      chapterIndex: current.chapterIndex || 0,
      anchorOffset: current.anchorOffset || 0,
      chapterRatio: chapterRatio(),
      pageIndex: current.pageIndex || 0,
      label: `第 ${(current.chapterIndex || 0) + 1} 章`,
    };
  const last = jumpStack[jumpStack.length - 1];
  if (last && last.format === entry.format && (
    isPdf
      ? last.page === entry.page
      : (last.chapterIndex === entry.chapterIndex && last.pageIndex === entry.pageIndex)
  )) {
    return;
  }
  jumpStack.push(entry);
  if (jumpStack.length > MAX_JUMP_STACK) jumpStack.shift();
  renderJumpBack();
}

async function popAndJumpBack() {
  const entry = jumpStack.pop();
  renderJumpBack();
  if (!entry || !current) return;
  if (current.book.format === 'pdf') {
    await showPdfPage(entry.page || 1);
  } else {
    await showChapter(entry.chapterIndex || 0, {
      anchorOffset: entry.anchorOffset ?? null,
      anchorRatio: entry.chapterRatio ?? null,
    });
  }
}

async function jumpToChapter(index, opts = {}) {
  if (!current || current.book.format === 'pdf') return;
  const target = Math.max(0, Math.min(index, totalChapters() - 1));
  if (target !== current.chapterIndex || opts.anchorOffset != null || opts.fragment) {
    pushJumpOrigin();
  }
  await showChapter(target, opts);
}

async function jumpToPdfPage(page) {
  if (!current || current.book.format !== 'pdf') return;
  const target = Math.max(1, Math.min(page, current.pdf.numPages));
  if (target !== current.page) pushJumpOrigin();
  await showPdfPage(target);
}

function anyOverlayOpen() {
  return !els.tocOverlay.hidden || !els.settingsOverlay.hidden || !els.searchOverlay.hidden
    || !els.statsOverlay.hidden || quoteCardCtrl.isOpen() || shelfCtrl.isEditOpen();
}

/* ---------------- 控制器组装 ---------------- */
const fontsCtrl = createFontsController({
  $,
  getActiveFont: () => settings.font,
  resetActiveFont: () => {
    settings.font = 'serif';
    applySettings();
  },
  onFontsChanged: (selectKey) => {
    if (selectKey) settings.font = selectKey;
    applySettings();
  },
  toast,
});

const quoteCardCtrl = createQuoteCardController({
  $,
  getTheme: () => resolveTheme(settings.theme),
  getFontFamily: () => getResolvedFontStack(),
  toast,
});

const statsCtrl = createStatsController({
  $, els, getCurrent: () => current, toast,
});

const highlightsCtrl = createHighlightsController({
  $, els, getCurrent: () => current,
  currentChapterTitle: () => currentChapterTitle(),
  showChapter: (...args) => jumpToChapter(...args),
  anyOverlayOpen,
  onCreateQuoteCard: (payload) => quoteCardCtrl.open(payload),
  onQuickSearch: (text) => searchCtrl.searchText(text),
  toast,
});

const searchCtrl = createSearchController({
  $, els, getCurrent: () => current,
  showChapter: (...args) => jumpToChapter(...args),
  showPdfPage: (...args) => jumpToPdfPage(...args),
  layoutPages: (...args) => layoutPages(...args),
  gotoElementPage: (...args) => gotoElementPage(...args),
  toast,
});

const shelfCtrl = createShelfController({
  $, els,
  openBook: (book) => openBook(book),
  updateStatsLabel: () => statsCtrl.updateShelfLabel(),
  toast,
});

// 供 Android 原生返回手势/返回键调用：先关选区条与弹窗/抽屉，再回到书架，已在书架则交给系统退出
window.handleAppBack = () => {
  if (highlightsCtrl.isBarOpen()) { highlightsCtrl.hideBar(); return true; }
  if (quoteCardCtrl.isOpen()) { quoteCardCtrl.close(); return true; }
  if (shelfCtrl.isEditOpen()) { shelfCtrl.closeEditModal(); return true; }
  if (!els.statsOverlay.hidden) { els.statsOverlay.hidden = true; return true; }
  if (!els.settingsOverlay.hidden) { els.settingsOverlay.hidden = true; scheduleRepaginate(0); return true; }
  if (!els.searchOverlay.hidden) { els.searchOverlay.hidden = true; return true; }
  if (!els.tocOverlay.hidden) { els.tocOverlay.hidden = true; return true; }
  if (!els.reader.hidden) { closeBook(); return true; }
  return false;
};

/* ---------------- 阅读器生命周期 ---------------- */
let openToken = 0;

async function openBook(book) {
  const myOpenToken = ++openToken;
  const blob = await db.getBookFile(book.id);
  if (myOpenToken !== openToken) return;
  if (!blob) { toast('找不到书籍文件，可能已被清理'); return; }
  toast('正在打开…', 60000);
  let session = null;
  try {
    const buf = await blob.arrayBuffer();
    if (myOpenToken !== openToken) return;
    const saved = migrateProgress(book.progress);
    session = {
      book, toc: [], chapterIndex: saved.chapterIndex,
      page: saved.page, zoom: 1, imageUrls: new Map(), renderToken: 0, chapterToken: 0,
      textCache: new Map(), pdfTextCache: new Map(), fixedViewport: null, fixedNoticeShown: false,
      pageIndex: 0, pageCount: 1, pageStartOffsets: [0], anchorOffset: 0,
      chapterPlainText: '', columnWidth: 0, pageGap: PAGE_GAP,
    };
    if (book.format === 'txt') {
      session.chapters = splitChapters(decodeTxt(buf));
      session.toc = session.chapters.map((c, i) => ({ title: c.title, spineIndex: i, level: 0 }));
    } else if (book.format === 'epub') {
      const epub = await parseEpub(buf);
      if (myOpenToken !== openToken) return;
      session.epub = epub;
      session.toc = epub.toc;
      session.chapters = epub.spine;
    } else if (book.format === 'pdf') {
      const pdfMod = await import('./pdf.js');
      if (myOpenToken !== openToken) return;
      session.pdfMod = pdfMod;
      session.pdf = await pdfMod.openPdf(buf);
      if (myOpenToken !== openToken) { session.pdf.destroy(); return; }
      session.toc = await pdfMod.pdfOutline(session.pdf.doc);
      if (myOpenToken !== openToken) { session.pdf.destroy(); return; }
    }
    if (book.format !== 'pdf') {
      await highlightsCtrl.loadForBook(book.id);
      if (myOpenToken !== openToken) return;
    }
    // 切换全局 current 前先释放上一本的资源
    if (current?.pdf) current.pdf.destroy();
    if (current) for (const url of current.imageUrls.values()) URL.revokeObjectURL(url);
    current = session;
    searchCtrl.reset();
    highlightsCtrl.hideBar();
    book.lastReadAt = Date.now();
    await db.updateBook(book);
    if (myOpenToken !== openToken) return;
    els.shelf.hidden = true;
    els.reader.hidden = false;
    els.reader.classList.remove('chrome-hidden');
    els.title.textContent = book.title;
    window.AndroidNative?.setReaderActive(true);
    syncWakeLock();
    statsCtrl.startTimer();
    startReaderClock();
    showTapHint();
    const isPdf = book.format === 'pdf';
    els.pdfBar.hidden = !isPdf;
    els.chapterBar.hidden = isPdf;
    els.pdfWrap.hidden = !isPdf;
    els.content.hidden = isPdf;
    els.pageIndicator.hidden = false;
    clearJumpStack();
    if (els.chapterRunningHead) {
      els.chapterRunningHead.hidden = true;
      els.chapterRunningHead.textContent = '';
    }
    els.content.classList.remove('fixed-mode');
    if (!isPdf) bookStyleEl.textContent = '';
    switchDrawerTab('toc');
    renderToc();
    if (isPdf) await showPdfPage(current.page);
    else await showChapter(current.chapterIndex, { anchorOffset: saved.anchorOffset, anchorRatio: saved.chapterRatio });
    if (myOpenToken === openToken) els.toast.hidden = true;
  } catch (e) {
    if (myOpenToken !== openToken) {
      if (session?.pdf) session.pdf.destroy();
      return;
    }
    console.error(e);
    toast(`打开失败：${e.message || e}`, 6000);
    if (session?.pdf) session.pdf.destroy();
    current = null;
    window.AndroidNative?.setReaderActive(false);
    syncWakeLock();
  }
}

function closeBook() {
  openToken++;
  clearTimeout(repaginateTimer);
  clearChapterTransition();
  clearJumpStack();
  layoutToken++;
  lastLayoutSize = { w: 0, h: 0 };
  statsCtrl.stopTimer();
  stopReaderClock();
  highlightsCtrl.hideBar();
  saveProgress();
  if (current?.pdf) current.pdf.destroy();
  if (current) for (const url of current.imageUrls.values()) URL.revokeObjectURL(url);
  current = null;
  window.AndroidNative?.setReaderActive(false);
  syncWakeLock();
  bookStyleEl.textContent = '';
  searchCtrl.reset();
  els.searchOverlay.hidden = true;
  els.tocOverlay.hidden = true;
  els.settingsOverlay.hidden = true;
  els.reader.hidden = true;
  els.pageIndicator.hidden = true;
  if (els.chapterRunningHead) {
    els.chapterRunningHead.hidden = true;
    els.chapterRunningHead.textContent = '';
  }
  els.content.classList.remove('fixed-mode');
  els.shelf.hidden = false;
  shelfCtrl.render();
}

function totalChapters() { return current?.chapters?.length || 0; }
function currentChapterTitle() {
  if (!current) return '';
  if (current.book.format === 'pdf') return `第 ${current.page} 页`;
  const ch = current.chapters[current.chapterIndex];
  return ch?.title || `第 ${current.chapterIndex + 1} 章`;
}

async function showChapter(index, { anchorOffset = null, anchorRatio = null, atEnd = false, fragment = '' } = {}) {
  if (!current || current.book.format === 'pdf') return;
  clearTimeout(repaginateTimer);
  const targetIndex = Math.max(0, Math.min(index, totalChapters() - 1));
  const hasExplicitPos = anchorOffset !== null && anchorOffset !== undefined
    || anchorRatio !== null && anchorRatio !== undefined
    || atEnd
    || !!fragment;
  const resolvedAnchorOffset = anchorOffset !== null && anchorOffset !== undefined
    ? anchorOffset
    : (hasExplicitPos ? null : 0);
  // 切换章节时彻底清空上一章的分页状态，防止把上一章末尾的 anchorOffset 带入新章节
  current.chapterIndex = targetIndex;
  current.pageIndex = 0;
  current.pageCount = 1;
  current.pageStartOffsets = [0];
  current.chapterPlainText = '';
  current.anchorOffset = resolvedAnchorOffset ?? 0;
  current.fixedViewport = null;
  const token = ++current.chapterToken;
  highlightsCtrl.hideBar();
  index = targetIndex;
  let flow = null;
  if (current.book.format === 'txt') {
    bookStyleEl.textContent = '';
    els.content.classList.remove('fixed-mode');
    flow = document.createElement('div');
    flow.className = 'page-flow';
    flow.innerHTML = chapterToHtml(current.chapters[index]);
    els.content.replaceChildren(flow);
  } else if (current.book.format === 'epub') {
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
  if (settings.toSimplified) {
    convertElementToSimplified(els.content);
  }
  current.chapterCharCount = countReadableChars(els.content.textContent || '');
  highlightsCtrl.applyCurrentChapter();
  els.prev.disabled = index <= 0;
  els.next.disabled = index >= totalChapters() - 1;
  await waitForImages(els.content, token);
  if (token !== current.chapterToken) return;
  await nextFrame();
  if (token !== current.chapterToken) return;
  layoutPages({ anchorOffset: resolvedAnchorOffset, anchorRatio, atEnd, fragment });
  if (document.fonts && document.fonts.status === 'loading') {
    document.fonts.ready.then(() => { if (token === current.chapterToken) scheduleRepaginate(60); });
  }
  renderTocActive();
  saveProgress();
}

function nextFrame() {
  return new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
}

function waitForImages(root, chapterToken) {
  const imgs = [...root.querySelectorAll('img')];
  for (const img of imgs) {
    if (!img.complete) {
      img.addEventListener('load', () => {
        if (current && chapterToken === current.chapterToken) scheduleRepaginate(80);
      }, { once: true });
    }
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

let layoutToken = 0;
let lastLayoutSize = { w: 0, h: 0 };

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
  const thisLayout = ++layoutToken;
  lastLayoutSize = { w: els.content.clientWidth, h: els.content.clientHeight };
  els.scroll.scrollLeft = 0;
  els.content.scrollLeft = 0;
  current.columnWidth = innerW;
  current.pageGap = PAGE_GAP;
  document.documentElement.style.setProperty('--page-height', innerH + 'px');
  flow.style.columnWidth = innerW + 'px';
  flow.style.columnGap = PAGE_GAP + 'px';
  flow.style.transition = 'none';
  flow.style.transform = 'none';
  void flow.offsetWidth;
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
  // 强制提交目标页 transform，避免 Chromium 在恢复 transition 时从第 1 页飞速滑过十几页
  void flow.offsetWidth;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (thisLayout === layoutToken && flow.isConnected) {
        flow.style.transition = '';
      }
    });
  });
}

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
  let nextKnown = plain.length;
  for (let i = pages - 1; i >= 0; i--) {
    if (starts[i] === null) starts[i] = nextKnown;
    else nextKnown = starts[i];
  }
  for (let i = 1; i < pages; i++) starts[i] = Math.max(starts[i], starts[i - 1]);
  current.chapterPlainText = plain;
  current.pageStartOffsets = starts;
}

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

function elementPage(el, originX, basePage) {
  const rects = el.getClientRects ? el.getClientRects() : [];
  const rect = rects.length ? rects[0] : el.getBoundingClientRect();
  const step = (current.columnWidth || 1) + (current.pageGap || PAGE_GAP);
  const delta = Math.floor((rect.left - originX + 2) / step);
  return clampPage(basePage + delta, current.pageCount);
}

function gotoElementPage(el) {
  if (!current || current.fixedViewport) return;
  const pad = contentPadding();
  const originX = els.content.getBoundingClientRect().left + pad.left;
  setPage(elementPage(el, originX, current.pageIndex));
}

function setPage(page) {
  if (!current) return;
  els.scroll.scrollLeft = 0;
  els.content.scrollLeft = 0;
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

function scheduleRepaginate(delay = 160) {
  clearTimeout(repaginateTimer);
  repaginateTimer = setTimeout(() => {
    if (!current || els.reader.hidden) return;
    if (current.book.format === 'pdf') { showPdfPage(current.page); return; }
    layoutPages();
  }, delay);
}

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
  updatePageUI();
  renderTocActive();
  saveProgress();
  searchCtrl.applyPdfHighlight();
}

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

let readerClockTimer = null;
function formatClockTime(date = new Date()) {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
function startReaderClock() {
  stopReaderClock();
  readerClockTimer = setInterval(() => {
    if (current && !els.reader.hidden) updatePageUI();
  }, 30_000);
}
function stopReaderClock() {
  clearInterval(readerClockTimer);
  readerClockTimer = null;
}

function updatePageUI() {
  if (!current) return;
  const pct = Math.round(currentPercent());
  const clock = formatClockTime();
  if (current.book.format === 'pdf') {
    els.progress.textContent = `第 ${current.page} / ${current.pdf.numPages} 页 · ${pct}%`;
    els.pageIndicator.innerHTML = `<span>${clock}</span><span>第 ${current.page}/${current.pdf.numPages} 页 · ${pct}%</span>`;
    if (els.chapterRunningHead) {
      els.chapterRunningHead.hidden = true;
      els.chapterRunningHead.textContent = '';
    }
  } else {
    const total = Math.max(1, totalChapters());
    const rawTitle = currentChapterTitle();
    const displayTitle = settings.toSimplified ? toSimplified(rawTitle) : rawTitle;
    const remMins = !current.fixedViewport
      ? estimateRemainingMinutes({
        totalChars: current.chapterCharCount || 0,
        pageIndex: current.pageIndex,
        pageCount: current.pageCount,
      })
      : 0;
    const etaFull = formatRemainingTime(remMins);
    const etaCompact = formatRemainingTime(remMins, { compact: true });
    els.progress.textContent = `${displayTitle} · ${current.pageIndex + 1}/${current.pageCount} 页 · ${pct}%${etaFull ? ` · ${etaFull}` : ''}`;
    els.pageIndicator.innerHTML = `<span>${clock}</span><span>${current.chapterIndex + 1}/${total} 章 · ${current.pageIndex + 1}/${current.pageCount} 页 · ${pct}%${etaCompact ? ` · ${etaCompact}` : ''}</span>`;
    if (els.chapterRunningHead) {
      const showHead = !current.fixedViewport && current.pageIndex > 0 && Boolean(displayTitle);
      els.chapterRunningHead.hidden = !showHead;
      els.chapterRunningHead.textContent = showHead ? displayTitle : '';
    }
    els.chapterSlider.min = '1';
    els.chapterSlider.max = String(total);
    els.chapterSlider.value = String(Math.min(total, current.chapterIndex + 1));
    els.chapterSlider.disabled = total <= 1;
  }
}

let saveTimer = null;
function saveProgress() {
  if (!current) return;
  const book = current.book;
  const ratio = chapterRatio();
  book.progress = {
    chapterIndex: current.chapterIndex,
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
let activeChapterGhost = null;
let chapterSlideTimer = null;
let chapterSlideToken = 0;
const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');

function clearChapterTransition() {
  chapterSlideToken++;
  clearTimeout(chapterSlideTimer);
  chapterSlideTimer = null;
  if (activeChapterGhost) {
    activeChapterGhost.remove();
    activeChapterGhost = null;
  }
  els.content.classList.remove('chapter-sliding');
  els.content.style.transition = '';
  els.content.style.transform = '';
}

function createOutgoingGhost() {
  const ghost = els.content.cloneNode(true);
  ghost.removeAttribute('id');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.classList.add('chapter-ghost');
  ghost.classList.remove('chapter-sliding');
  ghost.style.transition = 'none';
  ghost.style.transform = 'translateX(0px)';
  const ghostFlow = ghost.querySelector('.page-flow');
  if (ghostFlow) ghostFlow.style.transition = 'none';
  return ghost;
}

async function turnPage(direction) {
  if (!current || chapterTurning) return;
  highlightsCtrl.hideBar();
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
    clearChapterTransition();
    setPage(result.page);
  } else if (result.action === 'next-chapter' || result.action === 'prev-chapter') {
    const dir = result.action === 'next-chapter' ? 1 : -1;
    const atEnd = dir < 0;
    const targetChapter = current.chapterIndex + dir;
    clearChapterTransition();
    const shouldAnimate = !prefersReducedMotion?.matches && !current.fixedViewport;
    if (!shouldAnimate) {
      chapterTurning = true;
      try { await showChapter(targetChapter, { atEnd }); } finally { chapterTurning = false; }
      return;
    }
    const step = (current.columnWidth || els.content.clientWidth || 360) + (current.pageGap || PAGE_GAP);
    const ghost = createOutgoingGhost();
    const mySlideToken = chapterSlideToken;
    activeChapterGhost = ghost;
    els.scroll.appendChild(ghost);
    chapterTurning = true;
    try {
      await showChapter(targetChapter, { atEnd });
      if (mySlideToken !== chapterSlideToken || !current) {
        clearChapterTransition();
        return;
      }
      // 让新章内容与旧章快照同时沿同一物理弹簧曲线滑入/滑出
      els.content.style.transition = 'none';
      els.content.style.transform = `translateX(${dir * step}px)`;
      els.content.classList.add('chapter-sliding');
      void els.content.offsetWidth;
      void ghost.offsetWidth;
      requestAnimationFrame(() => {
        if (mySlideToken !== chapterSlideToken) return;
        els.content.style.transition = '';
        ghost.style.transition = '';
        els.content.style.transform = 'translateX(0px)';
        ghost.style.transform = `translateX(${-dir * step}px)`;
        chapterSlideTimer = setTimeout(() => {
          if (mySlideToken === chapterSlideToken) clearChapterTransition();
        }, 520);
      });
    } catch (e) {
      clearChapterTransition();
      throw e;
    } finally {
      chapterTurning = false;
    }
  } else if (result.action === 'at-end') {
    toast('已是全书最后一页');
  } else if (result.action === 'at-start') {
    toast('已是全书第一页');
  }
}

function toggleChrome() {
  els.reader.classList.toggle('chrome-hidden');
}

/* ---------------- 目录 / 书签 / 笔记抽屉 ---------------- */
function switchDrawerTab(tab) {
  $('tab-toc').classList.toggle('active', tab === 'toc');
  $('tab-bookmarks').classList.toggle('active', tab === 'bookmarks');
  $('tab-highlights')?.classList.toggle('active', tab === 'highlights');
  els.tocList.hidden = tab !== 'toc';
  els.bookmarkList.hidden = tab !== 'bookmarks';
  if (els.highlightsList) els.highlightsList.hidden = tab !== 'highlights';
  if (tab === 'bookmarks') renderBookmarks();
  if (tab === 'highlights') highlightsCtrl.renderList();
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
        if (entry.page) await jumpToPdfPage(entry.page);
      } else if (entry.spineIndex >= 0) {
        await jumpToChapter(entry.spineIndex, { fragment: entry.fragment || '' });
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

function visibleExcerpt() {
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
      if (current.book.format === 'pdf') await jumpToPdfPage(mark.page || 1);
      else await jumpToChapter(mark.chapterIndex || 0, {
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

/* ---------------- 事件绑定 ---------------- */
$('back-btn').addEventListener('click', closeBook);
els.jumpBackBtn?.addEventListener('click', popAndJumpBack);
$('jump-back-dismiss')?.addEventListener('click', clearJumpStack);
els.prev.addEventListener('click', () => jumpToChapter(current.chapterIndex - 1));
els.next.addEventListener('click', () => jumpToChapter(current.chapterIndex + 1));
els.chapterSlider.addEventListener('input', () => {
  if (!current || current.book.format === 'pdf') return;
  const idx = Math.max(0, Math.min(totalChapters() - 1, Number(els.chapterSlider.value) - 1));
  const title = current.book.format === 'txt' ? current.chapters[idx]?.title : current.epub?.spine[idx]?.title;
  els.progress.textContent = `${title || `第 ${idx + 1} 章`} · 第 ${idx + 1}/${totalChapters()} 章`;
});
els.chapterSlider.addEventListener('change', () => {
  if (!current || current.book.format === 'pdf') return;
  const idx = Math.max(0, Math.min(totalChapters() - 1, Number(els.chapterSlider.value) - 1));
  jumpToChapter(idx);
});
$('toc-btn').addEventListener('click', () => {
  els.tocOverlay.hidden = false;
  renderTocActive();
  if (!els.bookmarkList.hidden) renderBookmarks();
  if (els.highlightsList && !els.highlightsList.hidden) highlightsCtrl.renderList();
});
$('toc-close').addEventListener('click', () => { els.tocOverlay.hidden = true; });
els.tocOverlay.addEventListener('click', (e) => { if (e.target === els.tocOverlay) els.tocOverlay.hidden = true; });
$('tab-toc').addEventListener('click', () => switchDrawerTab('toc'));
$('tab-bookmarks').addEventListener('click', () => switchDrawerTab('bookmarks'));
$('tab-highlights')?.addEventListener('click', () => switchDrawerTab('highlights'));
$('bookmark-btn').addEventListener('click', addBookmark);
$('settings-btn').addEventListener('click', () => { els.settingsOverlay.hidden = false; });
$('settings-close').addEventListener('click', () => { els.settingsOverlay.hidden = true; scheduleRepaginate(0); });
els.settingsOverlay.addEventListener('click', (e) => { if (e.target === els.settingsOverlay) els.settingsOverlay.hidden = true; });

document.querySelectorAll('.theme-btn').forEach((b) =>
  b.addEventListener('click', () => { settings.theme = b.dataset.theme; applySettings(); }));
$('font-size').addEventListener('input', (e) => setFontSize(e.target.value));
$('font-size-dec').addEventListener('click', () => setFontSize(stepFontSize(settings.fontSize, -1)));
$('font-size-inc').addEventListener('click', () => setFontSize(stepFontSize(settings.fontSize, +1)));
$('line-height').addEventListener('input', (e) => { settings.lineHeight = Number(e.target.value); applySettings(); });
$('paragraph-spacing')?.addEventListener('input', (e) => { settings.paragraphSpacing = Number(e.target.value); applySettings(); });
$('reader-brightness')?.addEventListener('input', (e) => { settings.brightness = Number(e.target.value); applySettings(); });
$('font-family').addEventListener('change', (e) => { settings.font = e.target.value; applySettings(); });
$('first-line-indent')?.addEventListener('change', (e) => { settings.firstLineIndent = e.target.checked; applySettings(); });
$('to-simplified')?.addEventListener('change', async (e) => {
  settings.toSimplified = e.target.checked;
  applySettings();
  toast(settings.toSimplified ? '已开启繁转简显示' : '已恢复原文显示');
  if (current && current.book.format !== 'pdf') {
    await showChapter(current.chapterIndex, { anchorOffset: current.anchorOffset || 0 });
  }
});
$('epub-book-styles').addEventListener('change', async (e) => {
  settings.epubBookStyles = e.target.checked;
  applySettings();
  toast(settings.epubBookStyles ? '已启用 EPUB 书内排版样式' : '已关闭书内样式，使用统一排版');
  if (current?.book.format === 'epub') {
    await showChapter(current.chapterIndex, { anchorOffset: current.anchorOffset || 0 });
  }
});
$('pdf-night-invert')?.addEventListener('change', (e) => { settings.pdfNightInvert = e.target.checked; applySettings(); });
$('keep-screen-on')?.addEventListener('change', (e) => { settings.keepScreenOn = e.target.checked; applySettings(); });
$('volume-turn')?.addEventListener('change', (e) => { settings.volumeTurn = e.target.checked; applySettings(); });

$('pdf-prev').addEventListener('click', () => showPdfPage(current.page - 1));
$('pdf-next').addEventListener('click', () => showPdfPage(current.page + 1));
$('pdf-page-input').addEventListener('change', (e) => jumpToPdfPage(Number(e.target.value) || 1));
$('pdf-zoom-in').addEventListener('click', () => { current.zoom = Math.min(3, current.zoom + 0.25); showPdfPage(current.page); });
$('pdf-zoom-out').addEventListener('click', () => { current.zoom = Math.max(0.5, current.zoom - 0.25); showPdfPage(current.page); });

let lastWheelTurn = 0;
els.scroll.addEventListener('wheel', (e) => {
  if (!current || els.reader.hidden || anyOverlayOpen()) return;
  if (current.book.format === 'pdf' && current.zoom > 1) return;
  e.preventDefault();
  const delta = e.deltaY + e.deltaX;
  if (Math.abs(delta) < 8) return;
  const now = Date.now();
  if (now - lastWheelTurn < 480) return;
  lastWheelTurn = now;
  turnPage(delta > 0 ? 1 : -1);
}, { passive: false });

els.content.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-spine-index]');
  if (a) {
    e.preventDefault();
    jumpToChapter(Number(a.dataset.spineIndex), { fragment: a.dataset.fragment || '' });
  }
});

let pointerDownPos = null;
let suppressClickUntil = 0;
els.scroll.addEventListener('pointerdown', (e) => {
  if (e.isPrimary === false) return;
  pointerDownPos = { x: e.clientX, y: e.clientY, id: e.pointerId };
}, { passive: true });
els.scroll.addEventListener('pointercancel', (e) => {
  if (!pointerDownPos || e.pointerId === pointerDownPos.id) pointerDownPos = null;
}, { passive: true });
els.scroll.addEventListener('pointerup', (e) => {
  if (!pointerDownPos || e.isPrimary === false || e.pointerId !== pointerDownPos.id) return;
  if (!current || els.reader.hidden || anyOverlayOpen()) { pointerDownPos = null; return; }
  const dir = swipeDirection(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
  if (!dir) return;
  if (current.book.format === 'pdf' && current.zoom > 1) { pointerDownPos = null; return; }
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.toString().trim()) { pointerDownPos = null; return; }
  pointerDownPos = null;
  suppressClickUntil = Date.now() + 400;
  turnPage(dir);
}, { passive: true });

els.scroll.addEventListener('click', (e) => {
  if (!current || els.reader.hidden) return;
  if (Date.now() < suppressClickUntil) { pointerDownPos = null; return; }
  if (anyOverlayOpen()) return;
  if (e.target.closest('a, button, input, select, textarea, label, [contenteditable], mark.reader-hl')) return;
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.toString().trim()) return;
  if (pointerDownPos && isDragDistance(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y)) {
    pointerDownPos = null;
    return;
  }
  pointerDownPos = null;
  const rect = els.scroll.getBoundingClientRect();
  const zone = clickZone(e.clientX - rect.left, rect.width);
  if (zone === 'left') turnPage(-1);
  else if (zone === 'right') turnPage(+1);
  else toggleChrome();
});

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
  if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); searchCtrl.open(); return; }
  if (mod && (e.key.toLowerCase() === 'd' || e.key.toLowerCase() === 'b')) { e.preventDefault(); addBookmark(); return; }
  if (e.key === 'Escape') {
    highlightsCtrl.hideBar();
    els.tocOverlay.hidden = true;
    els.settingsOverlay.hidden = true;
    els.searchOverlay.hidden = true;
    els.statsOverlay.hidden = true;
    return;
  }
  if (e.target.matches('input, select, textarea')) return;
  if (anyOverlayOpen()) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); turnPage(+1); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); turnPage(-1); }
});

window.addEventListener('resize', () => {
  if (!current || els.reader.hidden) return;
  if (current.book.format !== 'pdf') {
    const w = els.content.clientWidth;
    const h = els.content.clientHeight;
    if (Math.abs(w - lastLayoutSize.w) < 2 && Math.abs(h - lastLayoutSize.h) < 2) return;
  }
  scheduleRepaginate(220);
});

/* ---------------- 本地备份（导出 / 导入 JSON） ---------------- */
$('backup-export-btn')?.addEventListener('click', async () => {
  try {
    statsCtrl.flushTick();
    const [bookmarks, highlights] = await Promise.all([db.listBookmarks(), db.listHighlights()]);
    const appVersion = document.querySelector('.version-tag')?.textContent?.trim() || '';
    const payload = buildBackupPayload({
      appVersion,
      settings,
      shelfSort: shelfCtrl.getSortMode(),
      shelfOrder: shelfCtrl.getCustomOrder(),
      readingStats: statsCtrl.getStats(),
      bookmarks,
      highlights,
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `qing-jian-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('备份已导出');
  } catch (e) {
    toast(`导出失败：${e.message || e}`, 5000);
  }
});

$('backup-import-btn')?.addEventListener('click', () => {
  $('backup-file-input')?.click();
});

$('backup-file-input')?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const parsed = parseBackupPayload(await file.text());
    if (!confirm('导入备份将覆盖当前设置、排序、阅读统计，并合并书签与划线批注，是否继续？')) return;
    if (parsed.settings) {
      Object.assign(settings, parsed.settings);
      applySettings();
    }
    shelfCtrl.saveSort(parsed.shelfSort);
    shelfCtrl.saveOrder(parsed.shelfOrder);
    statsCtrl.setStats(parsed.readingStats);
    for (const mark of parsed.bookmarks) await db.saveBookmark(mark);
    for (const hl of parsed.highlights) await db.saveHighlight(hl);
    if (current && current.book.format !== 'pdf') {
      await highlightsCtrl.loadForBook(current.book.id);
      highlightsCtrl.applyCurrentChapter();
    }
    if (current && !els.bookmarkList.hidden) renderBookmarks();
    if (current && els.highlightsList && !els.highlightsList.hidden) highlightsCtrl.renderList();
    if (!els.statsOverlay.hidden) statsCtrl.renderDrawer();
    await shelfCtrl.render();
    toast(`备份已恢复（书签 ${parsed.bookmarks.length} 条 · 笔记 ${parsed.highlights.length} 条）`);
  } catch (err) {
    toast(`导入失败：${err.message || err}`, 5000);
  }
});

/* ---------------- Android 原生桥接：音量键翻页 & 外部文件打开 ---------------- */
window.handleVolumeKey = (dir) => {
  if (!settings.volumeTurn || !current || els.reader.hidden || anyOverlayOpen()) return false;
  turnPage(dir >= 0 ? 1 : -1);
  return true;
};

const handledNativeTokens = new Set();
let nativeImportChain = Promise.resolve();
window.handleNativeOpenFile = (meta) => {
  if (!meta || !meta.url || !meta.token || handledNativeTokens.has(meta.token)) return;
  handledNativeTokens.add(meta.token);
  try { window.AndroidNative?.takePendingImport(); } catch { /* ignore */ }
  nativeImportChain = nativeImportChain.then(async () => {
    try {
      toast(`正在导入《${meta.name || '书籍'}》…`, 60000);
      const res = await fetch(meta.url);
      if (!res.ok) throw new Error('无法读取外部文件');
      const blob = await res.blob();
      const file = new File([blob], meta.name || 'book', { type: meta.mime || blob.type || '' });
      const result = await shelfCtrl.importFile(file, { reuseExisting: true });
      await shelfCtrl.render();
      if (result?.book) {
        toast(result.reused ? `已在书架，正在打开《${result.book.title}》` : `已导入《${result.book.title}》`);
        await openBook(result.book);
      }
    } catch (e) {
      toast(`外部文件导入失败：${e.message || e}`, 6000);
    } finally {
      try { window.AndroidNative?.cleanupImportFile(meta.token); } catch { /* ignore */ }
    }
  });
};

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') syncWakeLock();
});

/* ---------------- 启动 ---------------- */
shelfCtrl.bindEvents();
searchCtrl.bindEvents();
statsCtrl.bindEvents();
highlightsCtrl.bindEvents();
fontsCtrl.bindEvents();
quoteCardCtrl.bindEvents();
applySettings();
fontsCtrl.init();
statsCtrl.updateShelfLabel();
shelfCtrl.seedSampleIfNeeded().then(async () => {
  await shelfCtrl.render();
  try {
    const pendingRaw = window.AndroidNative?.takePendingImport();
    if (pendingRaw) {
      const meta = JSON.parse(pendingRaw);
      if (meta?.url) window.handleNativeOpenFile(meta);
    }
  } catch { /* ignore */ }
});
