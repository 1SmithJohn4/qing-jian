// 预计剩余阅读时间纯逻辑（无 DOM 依赖，可单元测试）

export const DEFAULT_CHARS_PER_MINUTE = 420; // 中文网文常见舒适阅读速度

/** 统计可读字数（中文字符计 1，英文单词按 1.5 字折算） */
export function countReadableChars(text) {
  if (!text) return 0;
  const s = String(text);
  const cjk = (s.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  const nonCjk = s.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, ' ');
  const words = (nonCjk.match(/[A-Za-z0-9]+/g) || []).length;
  if (cjk === 0 && words === 0) return s.replace(/\s+/g, '').length;
  return Math.round(cjk + words * 1.5);
}

/** 估算本章剩余阅读分钟数 */
export function estimateRemainingMinutes({
  totalChars,
  pageIndex = 0,
  pageCount = 1,
  charsPerMinute = DEFAULT_CHARS_PER_MINUTE,
}) {
  const chars = Math.max(0, Number(totalChars) || 0);
  if (chars <= 0) return 0;
  const count = Math.max(1, Math.floor(Number(pageCount) || 1));
  const idx = Math.max(0, Math.min(count - 1, Math.floor(Number(pageIndex) || 0)));
  const remainingRatio = (count - idx) / count;
  const remainingChars = chars * remainingRatio;
  const cpm = Math.max(120, Number(charsPerMinute) || DEFAULT_CHARS_PER_MINUTE);
  const mins = remainingChars / cpm;
  if (mins <= 0) return 0;
  if (mins < 0.8) return 0.5; // 代表 "<1 分钟"
  return Math.max(1, Math.round(mins));
}

/** 格式化预计剩余时间文案 */
export function formatRemainingTime(minutes, { compact = false } = {}) {
  const m = Number(minutes) || 0;
  if (m <= 0) return '';
  if (m < 1) return compact ? '约<1分' : '约剩 <1 分钟';
  if (m < 60) {
    const n = Math.round(m);
    return compact ? `约${n}分` : `约剩 ${n} 分钟`;
  }
  const h = Math.floor(m / 60);
  const rem = Math.round(m % 60);
  if (compact) return rem ? `约${h}时${rem}分` : `约${h}时`;
  return rem ? `约剩 ${h} 小时 ${rem} 分钟` : `约剩 ${h} 小时`;
}
