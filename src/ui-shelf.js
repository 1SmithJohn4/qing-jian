// 书架与书籍导入控制器（排序、筛选、长按拖拽重排、封面配色、去重导入）

import * as db from './db.js';
import { splitChapters } from './txt.js';
import { decodeTxt } from './txt.js';
import { parseEpub, epubCoverBlob } from './epub.js';
import {
  normalizeShelfSort, normalizeShelfStatus, sortBooks, filterBooks,
  coverToneForTitle, findDuplicateBook, formatBookProgress,
} from './shelf.js';
import { SAMPLE_TITLE, SAMPLE_TEXT } from './sample.js';

const SHELF_SORT_KEY = 'novel-reader-shelf-sort';
const SHELF_ORDER_KEY = 'novel-reader-shelf-order';
const LONG_PRESS_MS = 360;

function formatOf(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (['epub', 'pdf', 'txt'].includes(ext)) return ext;
  if (file.type === 'application/pdf') return 'pdf';
  if (file.type === 'application/epub+zip') return 'epub';
  if (file.type.startsWith('text/')) return 'txt';
  return null;
}

function baseName(name) {
  return name.replace(/\.[^.]+$/, '');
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

async function fileFingerprint(buf) {
  try {
    if (!crypto?.subtle?.digest) return '';
    const hash = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

export function createShelfController({ $, els, openBook, updateStatsLabel, toast }) {
  let shelfSortMode = normalizeShelfSort(localStorage.getItem(SHELF_SORT_KEY));
  let shelfFilterQuery = '';
  let shelfFilterStatus = 'all';
  let shelfCustomOrder = (() => {
    try {
      const raw = JSON.parse(localStorage.getItem(SHELF_ORDER_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch { return []; }
  })();
  let suppressCardClickUntil = 0;
  let shelfDrag = null;

  function saveSort(mode) {
    shelfSortMode = normalizeShelfSort(mode);
    try { localStorage.setItem(SHELF_SORT_KEY, shelfSortMode); } catch { /* ignore */ }
    const sel = $('shelf-sort');
    if (sel) sel.value = shelfSortMode;
  }

  function saveOrder(ids) {
    shelfCustomOrder = ids;
    try { localStorage.setItem(SHELF_ORDER_KEY, JSON.stringify(ids)); } catch { /* ignore */ }
  }

  async function importFile(file) {
    const format = formatOf(file);
    if (!format) throw new Error(`《${file.name}》格式不支持，仅支持 EPUB / PDF / TXT`);
    const buf = await file.arrayBuffer();
    const fingerprint = await fileFingerprint(buf);
    const book = {
      id: db.newId(), title: baseName(file.name), author: '', format,
      size: file.size, fingerprint, addedAt: Date.now(), lastReadAt: Date.now(),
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
    const existingBooks = await db.listBooks();
    const dup = findDuplicateBook(existingBooks, book);
    if (dup && !confirm(`《${dup.title}》似乎已在书架中，是否仍要再导入一份？`)) {
      return null;
    }
    await db.saveBook(book, file);
    return book;
  }

  async function importFiles(files) {
    const list = [...files];
    if (!list.length) return;
    toast(`正在导入 ${list.length} 本书…`, 60000);
    let ok = 0;
    let skipped = 0;
    const errors = [];
    for (const f of list) {
      try {
        const saved = await importFile(f);
        if (saved) ok++;
        else skipped++;
      } catch (e) {
        errors.push(e.message || String(e));
      }
    }
    await render();
    if (errors.length) toast(`成功导入 ${ok} 本；失败：${errors.join('；')}`, 6000);
    else if (ok === 0 && skipped > 0) toast('已跳过重复书籍');
    else if (skipped > 0) toast(`已导入 ${ok} 本书，跳过 ${skipped} 本重复`);
    else toast(`已导入 ${ok} 本书`);
  }

  async function render() {
    const rawBooks = await db.listBooks();
    const filterBar = $('shelf-filter-bar');
    if (filterBar) filterBar.hidden = rawBooks.length < 3 && !shelfFilterQuery && shelfFilterStatus === 'all';
    document.querySelectorAll('.shelf-status-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.status === shelfFilterStatus);
    });
    const sorted = sortBooks(rawBooks, shelfSortMode, shelfCustomOrder);
    const books = filterBooks(sorted, { query: shelfFilterQuery, status: shelfFilterStatus });
    const sortSel = $('shelf-sort');
    if (sortSel) sortSel.value = shelfSortMode;
    els.grid.innerHTML = '';
    const hasFilter = !!(shelfFilterQuery.trim() || shelfFilterStatus !== 'all');
    els.empty.hidden = books.length > 0;
    if (!els.empty.hidden && rawBooks.length > 0 && hasFilter) {
      els.empty.querySelector('.empty-title').textContent = '没有匹配的书籍';
      els.empty.querySelector('.empty-desc').textContent = '换个关键词或切换状态筛选试试。';
    } else {
      els.empty.querySelector('.empty-title').textContent = '书架尚空';
      els.empty.querySelector('.empty-desc').textContent = '点击右上角「导入书籍」，或将 EPUB / PDF / TXT 文件拖入页面即可开始阅读。';
    }
    const countEl = $('shelf-count');
    if (countEl) {
      countEl.textContent = hasFilter && rawBooks.length
        ? `${books.length}/${rawBooks.length} 卷藏书`
        : (rawBooks.length ? `${rawBooks.length} 卷藏书` : '0 卷');
    }
    updateStatsLabel();
    for (const book of books) {
      const card = document.createElement('div');
      card.className = 'book-card';
      card.dataset.bookId = book.id;
      const pct = Math.round(book.progress?.percent || 0);
      const unitLabel = formatBookProgress(book);
      const tone = coverToneForTitle(book.title);
      const coverStyle = book.cover ? '' : ` style="--cover-bg:${tone.bg};--cover-fg:${tone.fg};--cover-accent:${tone.accent}"`;
      card.innerHTML = `
        <div class="book-cover${book.cover ? ' has-cover' : ''}"${coverStyle}>${book.cover ? `<img alt="封面" src="${book.cover}" draggable="false">` : `<span class="cover-title"></span>`}</div>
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
        if (confirm(`确定删除《${book.title}》吗？阅读进度、书签与笔记也会一并删除。`)) {
          await db.deleteBook(book.id);
          saveOrder(shelfCustomOrder.filter((id) => id !== book.id));
          await render();
          toast('已删除');
        }
      });
      els.grid.appendChild(card);
    }
  }

  function clearDragTimer() {
    if (shelfDrag?.timer) {
      clearTimeout(shelfDrag.timer);
      shelfDrag.timer = null;
    }
  }

  function updateDragTransform() {
    if (!shelfDrag?.active) return;
    const dx = shelfDrag.curX - shelfDrag.startX + (shelfDrag.startOffsetLeft - shelfDrag.card.offsetLeft);
    const dy = shelfDrag.curY - shelfDrag.startY + (shelfDrag.startOffsetTop - shelfDrag.card.offsetTop);
    shelfDrag.card.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(1.025)`;
  }

  function finishDrag(cancelled = false) {
    if (!shelfDrag) return;
    const state = shelfDrag;
    shelfDrag = null;
    clearDragTimer();
    if (!state.active) return;
    els.grid.classList.remove('is-sorting');
    state.card.classList.remove('dragging');
    state.card.style.transform = '';
    suppressCardClickUntil = Date.now() + 450;
    if (cancelled) {
      render();
      return;
    }
    const newOrder = [...els.grid.querySelectorAll('.book-card')].map((el) => el.dataset.bookId);
    const changed = newOrder.join('|') !== state.startOrder;
    saveOrder(newOrder);
    if (changed) {
      saveSort('custom');
      toast('已更新书架排序', 1800);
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

  function bindEvents() {
    $('import-btn').addEventListener('click', () => els.fileInput.click());
    els.fileInput.addEventListener('change', () => {
      importFiles(els.fileInput.files);
      els.fileInput.value = '';
    });
    $('shelf-sort')?.addEventListener('change', (e) => {
      saveSort(e.target.value);
      render();
    });
    $('shelf-search')?.addEventListener('input', (e) => {
      shelfFilterQuery = e.target.value || '';
      render();
    });
    document.querySelectorAll('.shelf-status-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        shelfFilterStatus = normalizeShelfStatus(btn.dataset.status);
        render();
      });
    });

    els.grid.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      if (e.target.closest('.book-delete')) return;
      if (shelfFilterQuery.trim() || shelfFilterStatus !== 'all') return;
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
        updateDragTransform();
      }, LONG_PRESS_MS);
    });

    els.grid.addEventListener('pointermove', (e) => {
      if (!shelfDrag || e.pointerId !== shelfDrag.pointerId) return;
      shelfDrag.curX = e.clientX;
      shelfDrag.curY = e.clientY;
      if (!shelfDrag.active) {
        if (Math.hypot(e.clientX - shelfDrag.startX, e.clientY - shelfDrag.startY) > 8) {
          clearDragTimer();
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
      updateDragTransform();
    });

    els.grid.addEventListener('touchmove', (e) => {
      if (shelfDrag?.active) e.preventDefault();
    }, { passive: false });
    els.grid.addEventListener('pointerup', (e) => {
      if (shelfDrag && e.pointerId === shelfDrag.pointerId) finishDrag(false);
    });
    els.grid.addEventListener('pointercancel', (e) => {
      if (shelfDrag && e.pointerId === shelfDrag.pointerId) finishDrag(true);
    });
    els.grid.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.book-card') && (shelfDrag?.active || shelfDrag?.timer)) {
        e.preventDefault();
      }
    });

    // 全局拖拽导入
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
  }

  return {
    getSortMode: () => shelfSortMode,
    getCustomOrder: () => shelfCustomOrder,
    saveSort,
    saveOrder,
    importFile,
    importFiles,
    render,
    seedSampleIfNeeded,
    bindEvents,
  };
}
