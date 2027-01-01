// 全文搜索控制器（异步分批搜索、分页增量渲染、正文与 PDF 高亮）

import { epubChapterText } from './epub.js';
import {
  searchUnits, findMatches, joinPdfTextItems, itemsForMatch,
  SEARCH_RESULT_LIMIT, SEARCH_PAGE_SIZE, nextSearchRenderCount,
} from './search.js';

export function createSearchController({
  $, els, getCurrent, showChapter, showPdfPage, layoutPages, gotoElementPage, toast,
}) {
  const state = {
    query: '', caseSensitive: false, results: [], active: -1,
    token: 0, truncated: false, renderedCount: 0,
  };

  function updateNav() {
    const n = state.results.length;
    $('search-count').textContent = n ? `${state.active + 1} / ${n}` : '';
    $('search-prev').disabled = n === 0;
    $('search-next').disabled = n === 0;
  }

  function reset() {
    state.query = '';
    state.results = [];
    state.active = -1;
    state.renderedCount = 0;
    state.token++;
    state.truncated = false;
    $('search-input').value = '';
    $('search-results').innerHTML = '';
    $('search-status').textContent = '';
    updateNav();
  }

  function open() {
    if (!getCurrent()) return;
    els.searchOverlay.hidden = false;
    const input = $('search-input');
    input.focus();
    input.select();
  }

  function buildUnits() {
    const current = getCurrent();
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

  function createResultEl(r, i) {
    const item = document.createElement('div');
    item.className = 'search-result' + (i === state.active ? ' active' : '');
    item.dataset.idx = String(i);
    item.innerHTML = `<div class="search-result-label"></div><div class="search-result-snippet"></div>`;
    item.querySelector('.search-result-label').textContent = r.unitLabel;
    const snip = item.querySelector('.search-result-snippet');
    snip.append(document.createTextNode(r.before));
    const mark = document.createElement('mark');
    mark.textContent = r.match;
    snip.append(mark, document.createTextNode(r.after));
    item.addEventListener('click', () => gotoResult(i));
    return item;
  }

  function updateLoadMoreBtn() {
    const box = $('search-results');
    const existing = box.querySelector('.search-load-more');
    const remaining = state.results.length - state.renderedCount;
    if (remaining <= 0) {
      existing?.remove();
      return;
    }
    const btn = existing || document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-load-more';
    const nextBatch = Math.min(SEARCH_PAGE_SIZE, remaining);
    btn.textContent = `加载更多 ${nextBatch} 条（已显示 ${state.renderedCount} / ${state.results.length}）`;
    if (!existing) {
      btn.addEventListener('click', () => {
        appendResults(nextSearchRenderCount(state.renderedCount, state.results.length));
      });
      box.appendChild(btn);
    }
  }

  function appendResults(targetCount) {
    const box = $('search-results');
    const end = Math.min(state.results.length, targetCount);
    if (end <= state.renderedCount) {
      updateLoadMoreBtn();
      return;
    }
    const loadMoreBtn = box.querySelector('.search-load-more');
    const frag = document.createDocumentFragment();
    for (let i = state.renderedCount; i < end; i++) {
      frag.appendChild(createResultEl(state.results[i], i));
    }
    if (loadMoreBtn) box.insertBefore(frag, loadMoreBtn);
    else box.appendChild(frag);
    state.renderedCount = end;
    updateLoadMoreBtn();
  }

  function syncActiveEl(prevIdx, nextIdx) {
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
    updateNav();
  }

  function renderResults() {
    const box = $('search-results');
    box.innerHTML = '';
    state.renderedCount = 0;
    appendResults(nextSearchRenderCount(0, state.results.length));
    updateNav();
  }

  function clearDomHighlights() {
    els.content.querySelectorAll('mark.search-hit').forEach((mark) => {
      mark.replaceWith(document.createTextNode(mark.textContent));
    });
    els.content.normalize();
  }

  function highlightDomMatches(matchIndex) {
    const current = getCurrent();
    clearDomHighlights();
    const query = state.query;
    if (!query || !current) return;
    const hay = (s) => (state.caseSensitive ? s : s.toLowerCase());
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
    layoutPages({ anchorOffset: current.anchorOffset || 0 });
    gotoElementPage(target);
  }

  function applyPdfHighlight() {
    const current = getCurrent();
    els.pdfTextLayer.querySelectorAll('span.search-hit').forEach((s) => s.classList.remove('search-hit', 'search-hit-current'));
    if (!current || current.book.format !== 'pdf' || !state.query || state.active < 0) return;
    const r = state.results[state.active];
    if (!r || r.unitIndex + 1 !== current.page) return;
    const spans = [...els.pdfTextLayer.querySelectorAll('span')].filter((s) => s.textContent);
    if (!spans.length) return;
    const { text, offsets } = joinPdfTextItems(spans.map((s) => ({ str: s.textContent, hasEOL: false })));
    const matches = findMatches(text, state.query, { caseSensitive: state.caseSensitive, limit: 1000 });
    const m = matches[Math.min(r.matchIndex, matches.length - 1)];
    if (!m) return;
    for (const mm of matches) {
      for (const idx of itemsForMatch(offsets, mm.index, mm.length)) spans[idx]?.classList.add('search-hit');
    }
    for (const idx of itemsForMatch(offsets, m.index, m.length)) spans[idx]?.classList.add('search-hit-current');
  }

  async function gotoResult(i, { keepPanel = false } = {}) {
    const current = getCurrent();
    const n = state.results.length;
    if (!n || !current) return;
    const prevIdx = state.active;
    const nextIdx = ((i % n) + n) % n;
    state.active = nextIdx;
    const r = state.results[nextIdx];
    if (nextIdx >= state.renderedCount) {
      const targetPageEnd = Math.ceil((nextIdx + 1) / SEARCH_PAGE_SIZE) * SEARCH_PAGE_SIZE;
      appendResults(targetPageEnd);
    }
    syncActiveEl(prevIdx, nextIdx);
    if (!keepPanel && window.innerWidth < 760) els.searchOverlay.hidden = true;
    if (current.book.format === 'pdf') {
      await showPdfPage(r.unitIndex + 1);
    } else {
      await showChapter(r.unitIndex);
      highlightDomMatches(r.matchIndex);
    }
  }

  async function run() {
    const current = getCurrent();
    if (!current) return;
    const query = $('search-input').value.trim();
    if (!query) { toast('请输入要搜索的关键词'); return; }
    const token = ++state.token;
    state.query = query;
    state.caseSensitive = $('search-case').checked;
    state.results = [];
    state.active = -1;
    state.renderedCount = 0;
    $('search-results').innerHTML = '';
    updateNav();
    const units = buildUnits();
    $('search-status').textContent = `正在搜索全书（共 ${units.length} ${current.book.format === 'pdf' ? '页' : '章'}）…`;
    const { results, truncated, cancelled } = await searchUnits(units, query, {
      caseSensitive: state.caseSensitive,
      limit: SEARCH_RESULT_LIMIT,
      chunkSize: current.book.format === 'pdf' ? 4 : 8,
      onProgress: (done, total) => {
        if (token === state.token) $('search-status').textContent = `正在搜索… ${done}/${total}`;
      },
      isCancelled: () => token !== state.token,
    });
    if (cancelled || token !== state.token) return;
    state.results = results;
    state.truncated = truncated;
    renderResults();
    $('search-status').textContent = results.length
      ? `找到 ${results.length} 处${truncated ? `（已达安全上限 ${SEARCH_RESULT_LIMIT} 处）` : ''}`
      : '没有找到匹配内容（扫描版 PDF 无文本层，无法搜索）';
    if (results.length) gotoResult(0, { keepPanel: true });
  }

  function clearHighlights() {
    const current = getCurrent();
    clearDomHighlights();
    if (current && current.book.format !== 'pdf') layoutPages({ anchorOffset: current.anchorOffset || 0 });
    els.pdfTextLayer.querySelectorAll('span.search-hit').forEach((s) => s.classList.remove('search-hit', 'search-hit-current'));
    const prevIdx = state.active;
    state.active = -1;
    syncActiveEl(prevIdx, -1);
    $('search-status').textContent = '高亮已清除';
  }

  function bindEvents() {
    $('search-btn').addEventListener('click', open);
    $('search-close').addEventListener('click', () => { els.searchOverlay.hidden = true; });
    els.searchOverlay.addEventListener('click', (e) => {
      if (e.target === els.searchOverlay) els.searchOverlay.hidden = true;
    });
    $('search-go').addEventListener('click', run);
    $('search-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (state.results.length && $('search-input').value.trim() === state.query) {
          gotoResult(state.active + 1, { keepPanel: true });
        } else {
          run();
        }
      }
    });
    $('search-prev').addEventListener('click', () => gotoResult(state.active - 1, { keepPanel: true }));
    $('search-next').addEventListener('click', () => gotoResult(state.active + 1, { keepPanel: true }));
    $('search-case').addEventListener('change', () => { if (state.query) run(); });
    $('search-clear').addEventListener('click', clearHighlights);
  }

  function searchText(query) {
    const q = String(query || '').trim().slice(0, 60);
    if (!q) return;
    open();
    $('search-input').value = q;
    run();
  }

  return {
    reset,
    open,
    searchText,
    applyPdfHighlight,
    clearHighlights,
    bindEvents,
  };
}
