// 正文划线摘录 / 批注交互控制器（选区悬浮玻璃条、行内批注框、已划线点击编辑、抽屉「笔记」页与 Markdown 导出）

import * as db from './db.js';
import {
  HIGHLIGHT_COLORS, HIGHLIGHT_COLOR_LABELS, normalizeHighlightColor, computeSelectionBarMode,
  computeTextRangeOffsets, applyHighlightMarks, clearHighlightMarks, formatHighlightsMarkdown,
} from './highlights.js';

export function createHighlightsController({
  $, els, getCurrent, currentChapterTitle, showChapter, anyOverlayOpen, onCreateQuoteCard, onQuickSearch, toast,
}) {
  let bookHighlights = [];
  let pendingSelection = null; // { startOffset, endOffset, text, rect }
  let activeHighlight = null;  // existing highlight being edited via popover
  let lastRect = null;
  let lastIsExisting = false;
  let selTimer = null;

  const bar = () => $('selection-bar');
  const noteBox = () => $('hl-note-box');
  const noteInput = () => $('hl-note-input');
  const isTouchDevice = () => Boolean(
    window.matchMedia?.('(pointer: coarse)').matches || (navigator.maxTouchPoints || 0) > 0,
  );

  function hideBar() {
    const el = bar();
    if (el) {
      el.hidden = true;
      el.style.top = '';
      el.style.bottom = '';
    }
    const nb = noteBox();
    if (nb) nb.hidden = true;
    pendingSelection = null;
    activeHighlight = null;
    lastRect = null;
    lastIsExisting = false;
  }

  function positionBar(rect, { isExistingMark = false, noteOpen = false } = {}) {
    const el = bar();
    if (!el || !rect) return;
    lastRect = rect;
    lastIsExisting = isExistingMark;
    el.hidden = false;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const chromeHidden = els.reader.classList.contains('chrome-hidden');
    const mode = computeSelectionBarMode({
      rectTop: rect.top,
      viewportHeight: vh,
      isTouch: isTouchDevice(),
      isExistingMark,
      noteOpen,
    });
    const bw = Math.min(mode === 'anchor' ? 280 : 320, vw - 24);
    el.style.maxWidth = bw + 'px';
    el.style.transform = 'translateX(-50%)';
    if (mode === 'top') {
      // 停靠顶部安全区，避开系统选择菜单及软键盘
      el.style.left = '50%';
      el.style.bottom = '';
      el.style.top = chromeHidden ? 'calc(18px + var(--safe-top))' : 'calc(72px + var(--safe-top))';
      return;
    }
    if (mode === 'bottom') {
      // 停靠底部安全区（工具栏显示时浮在操作坞上方）
      el.style.left = '50%';
      el.style.top = '';
      el.style.bottom = chromeHidden ? 'calc(38px + var(--safe-bottom))' : 'calc(168px + var(--safe-bottom))';
      return;
    }
    // 桌面端或点击已有划线（无系统弹窗）：贴近文字位置
    el.style.bottom = '';
    let left = rect.left + rect.width / 2;
    left = Math.max(bw / 2 + 12, Math.min(vw - bw / 2 - 12, left));
    let top = rect.top - 52;
    if (top < 64) top = Math.min(vh - 96, rect.bottom + 12);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }

  function renderBarMode(mode, existing = null) {
    const el = bar();
    if (!el) return;
    const delBtn = $('hl-delete-btn');
    if (delBtn) delBtn.hidden = mode !== 'edit';
    const noteBtn = $('hl-note-btn');
    if (noteBtn) noteBtn.textContent = mode === 'edit' && existing?.note ? '改批注' : '批注';
    el.querySelectorAll('.hl-swatch').forEach((btn) => {
      btn.classList.toggle('active', mode === 'edit' && existing?.color === btn.dataset.color);
    });
  }

  async function loadForBook(bookId) {
    if (!bookId) { bookHighlights = []; return; }
    bookHighlights = await db.listHighlights(bookId);
  }

  function applyCurrentChapter() {
    const current = getCurrent();
    if (!current || current.book.format === 'pdf' || current.fixedViewport) return;
    const list = bookHighlights.filter((h) => h.chapterIndex === current.chapterIndex);
    if (!list.length) {
      clearHighlightMarks(els.content);
      return;
    }
    applyHighlightMarks(els.content, list);
  }

  async function saveNewHighlight(color, note = '') {
    const current = getCurrent();
    if (!current || !pendingSelection) return;
    const hl = {
      id: db.newId(),
      bookId: current.book.id,
      chapterIndex: current.chapterIndex,
      chapterTitle: currentChapterTitle(),
      startOffset: pendingSelection.startOffset,
      endOffset: pendingSelection.endOffset,
      text: pendingSelection.text,
      note: note.trim(),
      color: normalizeHighlightColor(color),
      createdAt: Date.now(),
    };
    await db.saveHighlight(hl);
    bookHighlights.push(hl);
    applyCurrentChapter();
    window.getSelection()?.removeAllRanges();
    hideBar();
    if (!$('highlights-list')?.hidden) renderList();
    toast(hl.note ? '已保存划线与批注' : '已添加划线（在「目录 → 笔记」中查看）', 2200);
  }

  async function updateActiveHighlight(patch) {
    if (!activeHighlight) return;
    Object.assign(activeHighlight, patch);
    await db.saveHighlight(activeHighlight);
    const idx = bookHighlights.findIndex((h) => h.id === activeHighlight.id);
    if (idx >= 0) bookHighlights[idx] = { ...activeHighlight };
    applyCurrentChapter();
    if (!$('highlights-list')?.hidden) renderList();
    hideBar();
    toast('已更新划线', 1800);
  }

  async function removeHighlightById(id) {
    await db.deleteHighlight(id);
    bookHighlights = bookHighlights.filter((h) => h.id !== id);
    applyCurrentChapter();
    if (!$('highlights-list')?.hidden) renderList();
  }

  function handleSelectionChange() {
    clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      const current = getCurrent();
      if (!current || current.book.format === 'pdf' || current.fixedViewport || els.reader.hidden || anyOverlayOpen()) {
        if (!noteBox()?.hidden) return;
        return;
      }
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) {
        if (pendingSelection && noteBox()?.hidden) hideBar();
        return;
      }
      const text = sel.toString().trim();
      if (!text) return;
      const range = sel.getRangeAt(0);
      if (!els.content.contains(range.commonAncestorContainer)) return;
      const offsets = computeTextRangeOffsets(els.content, range);
      if (!offsets) return;
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return;
      activeHighlight = null;
      pendingSelection = { ...offsets, text, rect };
      renderBarMode('new');
      positionBar(rect);
    }, 180);
  }

  async function renderList() {
    const listEl = $('highlights-list');
    const current = getCurrent();
    if (!listEl || !current) return;
    await loadForBook(current.book.id);
    listEl.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'hl-list-head';
    head.innerHTML = `<span class="hl-list-count">共 ${bookHighlights.length} 条</span><button type="button" class="hl-export-btn"${bookHighlights.length ? '' : ' disabled'}>导出 Markdown</button>`;
    head.querySelector('.hl-export-btn').addEventListener('click', exportMarkdown);
    listEl.appendChild(head);

    if (!bookHighlights.length) {
      const empty = document.createElement('div');
      empty.className = 'bookmark-empty';
      empty.innerHTML = '还没有划线或批注。<br>阅读正文时选中文字即可划线、写批注或复制摘录。';
      listEl.appendChild(empty);
      return;
    }

    for (const h of bookHighlights) {
      const item = document.createElement('div');
      item.className = `bookmark-item hl-item hl-item-${normalizeHighlightColor(h.color)}`;
      const when = new Date(h.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      item.innerHTML = `
        <div class="bookmark-head"><span class="bookmark-title"></span><span class="bookmark-time">${when} · ${HIGHLIGHT_COLOR_LABELS[normalizeHighlightColor(h.color)] || ''}</span></div>
        <div class="bookmark-excerpt hl-excerpt"></div>
        ${h.note ? '<div class="bookmark-note hl-note"></div>' : ''}
        <div class="bookmark-actions">
          <button data-act="card">制卡</button>
          <button data-act="note">✎ 批注</button>
          <button data-act="copy">复制</button>
          <button data-act="delete">删除</button>
        </div>`;
      item.querySelector('.bookmark-title').textContent = h.chapterTitle || `第 ${h.chapterIndex + 1} 章`;
      item.querySelector('.hl-excerpt').textContent = h.text;
      if (h.note) item.querySelector('.hl-note').textContent = h.note;
      item.addEventListener('click', async () => {
        els.tocOverlay.hidden = true;
        await showChapter(h.chapterIndex, { anchorOffset: h.startOffset });
      });
      item.querySelector('[data-act="card"]').addEventListener('click', (e) => {
        e.stopPropagation();
        els.tocOverlay.hidden = true;
        onCreateQuoteCard?.({
          text: h.text,
          note: h.note || '',
          bookTitle: current.book.title || '',
          chapterTitle: h.chapterTitle || `第 ${h.chapterIndex + 1} 章`,
        });
      });
      item.querySelector('[data-act="note"]').addEventListener('click', async (e) => {
        e.stopPropagation();
        const nextNote = prompt('编辑批注（留空清除）：', h.note || '');
        if (nextNote === null) return;
        h.note = nextNote.trim();
        await db.saveHighlight(h);
        applyCurrentChapter();
        renderList();
      });
      item.querySelector('[data-act="copy"]').addEventListener('click', async (e) => {
        e.stopPropagation();
        const payload = h.note ? `${h.text}\n——批注：${h.note}` : h.text;
        try {
          await navigator.clipboard.writeText(payload);
          toast('已复制到剪贴板', 1600);
        } catch {
          toast('复制失败，请手动选择', 2200);
        }
      });
      item.querySelector('[data-act="delete"]').addEventListener('click', async (e) => {
        e.stopPropagation();
        await removeHighlightById(h.id);
        toast('已删除划线', 1600);
      });
      listEl.appendChild(item);
    }
  }

  function exportMarkdown() {
    const current = getCurrent();
    if (!current || !bookHighlights.length) return;
    const md = formatHighlightsMarkdown(current.book.title, bookHighlights);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeTitle = (current.book.title || 'notes').replace(/[\\/:*?"<>|]/g, '_');
    a.href = url;
    a.download = `${safeTitle}-笔记.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已导出 Markdown 笔记');
  }

  function bindEvents() {
    document.addEventListener('selectionchange', handleSelectionChange);

    // 点击已有划线 <mark> 时弹出编辑条
    els.content.addEventListener('click', (e) => {
      const mark = e.target.closest?.('mark.reader-hl');
      if (!mark) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) return;
      const hl = bookHighlights.find((h) => h.id === mark.dataset.hlId);
      if (!hl) return;
      e.stopPropagation();
      pendingSelection = null;
      activeHighlight = hl;
      renderBarMode('edit', hl);
      positionBar(mark.getBoundingClientRect(), { isExistingMark: true });
    });

    const el = bar();
    if (!el) return;

    // 防止点击悬浮工具条时清空正文选区
    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('input, textarea')) return;
      e.preventDefault();
    });

    el.querySelectorAll('.hl-swatch').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const color = btn.dataset.color || HIGHLIGHT_COLORS[0];
        if (activeHighlight) {
          await updateActiveHighlight({ color });
        } else if (pendingSelection) {
          await saveNewHighlight(color, '');
        }
      });
    });

    $('hl-note-btn')?.addEventListener('click', () => {
      const nb = noteBox();
      const input = noteInput();
      if (!nb || !input) return;
      nb.hidden = false;
      if (lastRect) positionBar(lastRect, { isExistingMark: lastIsExisting, noteOpen: true });
      input.value = activeHighlight ? (activeHighlight.note || '') : '';
      input.focus();
    });

    $('hl-note-save')?.addEventListener('click', async () => {
      const val = noteInput()?.value || '';
      if (activeHighlight) {
        await updateActiveHighlight({ note: val.trim() });
      } else if (pendingSelection) {
        await saveNewHighlight('amber', val);
      }
    });

    $('hl-note-cancel')?.addEventListener('click', () => {
      const nb = noteBox();
      if (nb) nb.hidden = true;
      if (lastRect) positionBar(lastRect, { isExistingMark: lastIsExisting, noteOpen: false });
    });

    $('hl-card-btn')?.addEventListener('click', () => {
      const current = getCurrent();
      const text = activeHighlight?.text || pendingSelection?.text || '';
      if (!current || !text) return;
      const note = activeHighlight?.note || '';
      const chapterTitle = activeHighlight?.chapterTitle || currentChapterTitle();
      window.getSelection()?.removeAllRanges();
      hideBar();
      onCreateQuoteCard?.({
        text,
        note,
        bookTitle: current.book.title || '',
        chapterTitle,
      });
    });

    $('hl-search-btn')?.addEventListener('click', () => {
      const text = activeHighlight?.text || pendingSelection?.text || '';
      if (!text) return;
      window.getSelection()?.removeAllRanges();
      hideBar();
      onQuickSearch?.(text);
    });

    $('hl-copy-btn')?.addEventListener('click', async () => {
      const text = activeHighlight?.text || pendingSelection?.text || '';
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        toast('已复制摘录', 1600);
      } catch {
        toast('复制失败，请手动复制', 2200);
      }
      window.getSelection()?.removeAllRanges();
      hideBar();
    });

    $('hl-delete-btn')?.addEventListener('click', async () => {
      if (!activeHighlight) return;
      const id = activeHighlight.id;
      hideBar();
      await removeHighlightById(id);
      toast('已删除划线', 1600);
    });

    // 点外部区域收起悬浮条
    document.addEventListener('pointerdown', (e) => {
      if (el.hidden) return;
      if (el.contains(e.target) || e.target.closest?.('mark.reader-hl')) return;
      if (!noteBox()?.hidden) return;
      hideBar();
    });
  }

  return {
    loadForBook,
    applyCurrentChapter,
    renderList,
    hideBar,
    isBarOpen: () => !!(bar() && !bar().hidden),
    bindEvents,
  };
}
