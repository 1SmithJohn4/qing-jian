// 本地阅读时长统计控制器（防挂机计时、书架入口文案、统计抽屉渲染与重置）

import * as db from './db.js';
import {
  IDLE_TIMEOUT_MS, MAX_TICK_SECONDS, normalizeStats, addReadingSeconds,
  pruneOldDaily, formatDuration, last7Days, weekSeconds, todaySeconds, streakDays,
} from './stats.js';

const READING_STATS_KEY = 'novel-reader-reading-stats';
const STATS_TICK_MS = 10_000;

export function createStatsController({ $, els, getCurrent, toast }) {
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

  function persist() {
    try {
      localStorage.setItem(READING_STATS_KEY, JSON.stringify(readingStats));
    } catch { /* ignore storage errors */ }
  }

  function updateShelfLabel() {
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

  function markActivity() {
    statsLastActiveAt = Date.now();
  }

  function flushTick() {
    const now = Date.now();
    const current = getCurrent();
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
    persist();
    updateShelfLabel();
  }

  function startTimer() {
    const now = Date.now();
    statsLastActiveAt = now;
    statsLastTickAt = now;
    statsRemainderMs = 0;
    clearInterval(statsTimer);
    statsTimer = setInterval(flushTick, STATS_TICK_MS);
  }

  function stopTimer() {
    flushTick();
    clearInterval(statsTimer);
    statsTimer = null;
    statsRemainderMs = 0;
  }

  async function renderDrawer() {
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

  function bindEvents() {
    ['pointerdown', 'wheel', 'keydown', 'touchstart'].forEach((ev) => {
      document.addEventListener(ev, () => {
        const current = getCurrent();
        if (current && !els.reader.hidden) markActivity();
      }, { passive: true, capture: true });
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushTick();
      } else {
        const now = Date.now();
        statsLastTickAt = now;
        statsLastActiveAt = now;
      }
    });
    window.addEventListener('pagehide', flushTick);

    $('stats-btn')?.addEventListener('click', () => {
      flushTick();
      els.statsOverlay.hidden = false;
      renderDrawer();
    });
    $('stats-close')?.addEventListener('click', () => { els.statsOverlay.hidden = true; });
    els.statsOverlay?.addEventListener('click', (e) => {
      if (e.target === els.statsOverlay) els.statsOverlay.hidden = true;
    });
    $('stats-reset')?.addEventListener('click', () => {
      if (!confirm('确定清除本机所有阅读时长统计吗？')) return;
      readingStats = normalizeStats(null);
      persist();
      updateShelfLabel();
      renderDrawer();
      toast('统计记录已清除');
    });
  }

  return {
    getStats: () => readingStats,
    setStats(next) {
      readingStats = pruneOldDaily(normalizeStats(next));
      persist();
      updateShelfLabel();
    },
    flushTick,
    startTimer,
    stopTimer,
    updateShelfLabel,
    renderDrawer,
    bindEvents,
  };
}
