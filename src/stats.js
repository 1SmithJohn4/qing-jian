// 本地阅读时长统计纯逻辑（无 DOM 依赖，可单元测试）

export const IDLE_TIMEOUT_MS = 120_000; // 超过 2 分钟无操作自动暂停计时
export const MAX_TICK_SECONDS = 30;     // 单次计时上限，防止设备休眠唤醒后跳变

/** 本地时区日期键：YYYY-MM-DD */
export function dateKey(ts = Date.now()) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 任意输入（缺失/损坏）→ 规范化统计对象 */
export function normalizeStats(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const daily = {};
  if (obj.daily && typeof obj.daily === 'object') {
    for (const [k, v] of Object.entries(obj.daily)) {
      const n = Math.floor(Number(v));
      if (/^\d{4}-\d{2}-\d{2}$/.test(k) && Number.isFinite(n) && n > 0) daily[k] = n;
    }
  }
  const books = {};
  if (obj.books && typeof obj.books === 'object') {
    for (const [k, v] of Object.entries(obj.books)) {
      const n = Math.floor(Number(v));
      if (k && Number.isFinite(n) && n > 0) books[k] = n;
    }
  }
  const total = Math.floor(Number(obj.totalSeconds));
  return {
    totalSeconds: Number.isFinite(total) && total > 0 ? total : 0,
    daily,
    books,
  };
}

/** 累加阅读秒数（原地返回新对象），自动跳过非法/非正数 */
export function addReadingSeconds(stats, seconds, bookId = '', now = Date.now()) {
  const s = Math.floor(Number(seconds));
  const cur = normalizeStats(stats);
  if (!Number.isFinite(s) || s <= 0) return cur;
  const key = dateKey(now);
  cur.totalSeconds += s;
  cur.daily[key] = (cur.daily[key] || 0) + s;
  if (bookId) cur.books[bookId] = (cur.books[bookId] || 0) + s;
  return cur;
}

/** 清理过旧的按日记录（默认保留最近 365 天） */
export function pruneOldDaily(stats, keepDays = 365, now = Date.now()) {
  const cur = normalizeStats(stats);
  const cutoff = new Date(now);
  cutoff.setHours(0, 0, 0, 0);
  cutoff.setDate(cutoff.getDate() - Math.max(1, keepDays));
  const cutoffKey = dateKey(cutoff.getTime());
  for (const k of Object.keys(cur.daily)) {
    if (k < cutoffKey) delete cur.daily[k];
  }
  return cur;
}

/** 格式化时长为简洁中文文案 */
export function formatDuration(seconds, { compact = false } = {}) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  if (s === 0) return compact ? '0 分钟' : '0 分钟';
  if (s < 60) return compact ? '<1 分钟' : '不足 1 分钟';
  if (s < 3600) {
    const m = Math.floor(s / 60);
    return `${m} 分钟`;
  }
  const h = s / 3600;
  const rounded = Math.round(h * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)} 小时`;
}

/** 近 7 天每日时长数组（由旧到新，最后一项为今日） */
export function last7Days(stats, now = Date.now()) {
  const cur = normalizeStats(stats);
  const base = new Date(now);
  base.setHours(12, 0, 0, 0); // 用正午避免夏令时跨日偏移
  const out = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(base);
    d.setDate(d.getDate() - i);
    const key = dateKey(d.getTime());
    const label = i === 0 ? '今日' : `${d.getMonth() + 1}/${d.getDate()}`;
    out.push({ key, label, seconds: cur.daily[key] || 0, isToday: i === 0 });
  }
  return out;
}

/** 近 7 天累计秒数 */
export function weekSeconds(stats, now = Date.now()) {
  return last7Days(stats, now).reduce((sum, d) => sum + d.seconds, 0);
}

/** 今日阅读秒数 */
export function todaySeconds(stats, now = Date.now()) {
  return normalizeStats(stats).daily[dateKey(now)] || 0;
}

/** 连续阅读天数（若今日暂未阅读但昨日有阅读，从昨日向前计算以免清零） */
export function streakDays(stats, now = Date.now()) {
  const cur = normalizeStats(stats);
  const d = new Date(now);
  d.setHours(12, 0, 0, 0);
  if (!cur.daily[dateKey(d.getTime())]) {
    d.setDate(d.getDate() - 1);
  }
  let streak = 0;
  while (cur.daily[dateKey(d.getTime())] > 0) {
    streak++;
    d.setDate(d.getDate() - 1);
  }
  return streak;
}
