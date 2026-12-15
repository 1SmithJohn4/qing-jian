// TXT 解码与自动分章（纯函数，可在浏览器与 Node 测试中复用）

export function decodeTxt(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  // UTF-16 BOM
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  // 先严格尝试 UTF-8，失败则按 GB18030（兼容 GBK）解码
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const bad = (text.match(/�/g) || []).length;
    if (bad <= Math.max(2, text.length * 0.001)) return text.replace(/^﻿/, '');
  } catch { /* 落入 GB18030 */ }
  return new TextDecoder('gb18030').decode(bytes).replace(/^﻿/, '');
}

const CHAPTER_RE = /^\s*(?:第\s*[0-9０-９零〇一二三四五六七八九十百千万两]+\s*[章节回卷部篇集话幕](?:\s*[:：、.\-—]?\s*.*)?|Chapter\s+\d+(?:\s*[:：.\-—]?\s*.*)?|CHAPTER\s+\d+(?:\s*[:：.\-—]?\s*.*)?|序章|楔子|引子|前言|后记|尾声|番外(?:篇|章)?(?:\s*[:：、.\-—]?\s*.*)?|终章)\s*$/;

export function isChapterTitle(line) {
  const t = line.trim();
  if (!t || t.length > 60) return false;
  return CHAPTER_RE.test(t);
}

/** 把全文拆成章节数组 [{title, paragraphs:[string]}] */
export function splitChapters(text) {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const chapters = [];
  let current = null;
  const pushPara = (line) => {
    const t = line.trim();
    if (!t) return;
    if (!current) {
      current = { title: '正文', paragraphs: [] };
      chapters.push(current);
    }
    current.paragraphs.push(t);
  };
  for (const line of lines) {
    if (isChapterTitle(line)) {
      current = { title: line.trim(), paragraphs: [] };
      chapters.push(current);
    } else {
      pushPara(line);
    }
  }
  // 去掉只有标题没有正文、且后面还有章节的空章（保留标题信息合并到下一章前不必要，直接丢弃空壳）
  const cleaned = chapters.filter((c, i) => c.paragraphs.length > 0 || i === chapters.length - 1);
  const hasRealChapters = cleaned.some((c) => isChapterTitle(c.title));
  if (hasRealChapters) {
    // 开头无标题的“正文”若很短（多为书名/作者信息），改名为“卷首”
    if (cleaned[0] && cleaned[0].title === '正文') cleaned[0].title = '卷首';
    return cleaned;
  }
  // 无章节标题：按约 6000 字分段，避免单章过长
  const paras = cleaned.flatMap((c) => c.paragraphs);
  if (!paras.length) return [{ title: '正文', paragraphs: ['（空文件）'] }];
  const parts = [];
  let buf = [], len = 0;
  for (const p of paras) {
    buf.push(p); len += p.length;
    if (len >= 6000) { parts.push(buf); buf = []; len = 0; }
  }
  if (buf.length) parts.push(buf);
  if (parts.length === 1) return [{ title: '正文', paragraphs: parts[0] }];
  return parts.map((paragraphs, i) => ({ title: `第 ${i + 1} 部分`, paragraphs }));
}

export function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function chapterToHtml(chapter) {
  return chapter.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n');
}
