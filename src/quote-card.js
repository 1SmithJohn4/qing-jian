// 金句分享卡片：纸感主题配色、中英文混排折行与 Canvas 渲染（完全本地，零联网）

export const QUOTE_CARD_THEMES = {
  light: {
    label: '暖白',
    bg: '#FAF9F5',
    bgInner: '#F6F4EC',
    text: '#141413',
    muted: '#5E5D59',
    subtle: '#8A8880',
    border: '#E6E2D6',
    accent: '#D97757',
  },
  sepia: {
    label: '素青',
    bg: '#F1F3EE',
    bgInner: '#EAECE5',
    text: '#242926',
    muted: '#555C57',
    subtle: '#7D847E',
    border: '#D7DDD2',
    accent: '#B86B4E',
  },
  dark: {
    label: '墨夜',
    bg: '#191816',
    bgInner: '#201E1B',
    text: '#EFECE4',
    muted: '#BEB8AC',
    subtle: '#8B8579',
    border: '#34302A',
    accent: '#E08B6B',
  },
};

export function normalizeQuoteCardTheme(theme) {
  return Object.prototype.hasOwnProperty.call(QUOTE_CARD_THEMES, theme) ? theme : 'light';
}

/** 按像素宽度折行（支持手动换行、中文逐字断行与英文整词折行） */
export function wrapQuoteLines(text, maxWidth, measureWidth) {
  const raw = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!raw) return [];
  const paragraphs = raw.split('\n');
  const lines = [];
  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    let line = '';
    const tokens = para.match(/[A-Za-z0-9'’-]+|\s+|./g) || [];
    for (const token of tokens) {
      const candidate = line + token;
      if (!line && /^\s+$/.test(token)) continue;
      if (measureWidth(candidate) <= maxWidth) {
        line = candidate;
      } else if (line) {
        // 中文避头点（逗号/句号/右引号等不出现在行首）
        if (/^[，。！？；：、）》」』”’…,.!?;:)]+$/.test(token)) {
          line = candidate;
          continue;
        }
        lines.push(line.trimEnd());
        line = /^\s+$/.test(token) ? '' : token;
      } else {
        // 单个超长英文词兜底按字符切分
        let part = '';
        for (const ch of token) {
          if (part && measureWidth(part + ch) > maxWidth) {
            lines.push(part);
            part = ch;
          } else {
            part += ch;
          }
        }
        line = part;
      }
    }
    if (line.trim()) lines.push(line.trimEnd());
  }
  return lines;
}

/** 规范化金句文本（裁剪超长引用，防止单张图片过高） */
export function trimQuoteText(text, maxChars = 420) {
  const clean = String(text || '').trim();
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, maxChars).trimEnd() + '…';
}

/**
 * 将金句渲染到指定 Canvas（1080px 宽，高按内容自适应并钳制在 1080..1920）
 */
export function renderQuoteCardToCanvas(canvas, {
  text,
  note = '',
  bookTitle = '',
  chapterTitle = '',
  theme = 'light',
  showNote = true,
  fontFamily = '"Source Serif 4","Noto Serif SC","Songti SC","STSong",Georgia,serif',
}) {
  const palette = QUOTE_CARD_THEMES[normalizeQuoteCardTheme(theme)];
  const W = 1080;
  const padX = 112;
  const padTop = 132;
  const padBottom = 116;
  const innerW = W - padX * 2;
  const bodySize = text.length > 180 ? 38 : text.length > 90 ? 44 : 50;
  const bodyLineH = Math.round(bodySize * 1.75);
  const noteSize = 28;
  const noteLineH = 46;

  const ctx = canvas.getContext('2d');
  const displayQuote = trimQuoteText(text, 420);
  const displayNote = showNote ? String(note || '').trim() : '';

  // 第一遍测量行高
  ctx.font = `400 ${bodySize}px ${fontFamily}`;
  const quoteLines = wrapQuoteLines(displayQuote, innerW, (s) => ctx.measureText(s).width);
  let noteLines = [];
  if (displayNote) {
    ctx.font = `400 ${noteSize}px "Inter",-apple-system,"PingFang SC","Noto Sans SC",sans-serif`;
    noteLines = wrapQuoteLines(displayNote, innerW - 36, (s) => ctx.measureText(s).width);
  }

  const quoteMarkH = 72;
  const bodyH = Math.max(bodyLineH, quoteLines.length * bodyLineH);
  const noteBlockH = noteLines.length ? (48 + noteLines.length * noteLineH + 28) : 0;
  const footerH = 128;
  const H = Math.max(1080, Math.min(1920, padTop + quoteMarkH + bodyH + noteBlockH + footerH + padBottom));

  canvas.width = W;
  canvas.height = H;

  // 背景纸面
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);

  // 柔和微渐变增添纸张层次（同色系透明端点，避免混入灰黑）
  const isDark = normalizeQuoteCardTheme(theme) === 'dark';
  const grad = ctx.createRadialGradient(W * 0.18, H * 0.12, 40, W * 0.5, H * 0.5, W * 0.95);
  grad.addColorStop(0, isDark ? 'rgba(255,248,236,0.035)' : 'rgba(255,255,255,0.45)');
  grad.addColorStop(1, isDark ? 'rgba(25,24,22,0)' : 'rgba(250,249,245,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // 细线装帧框
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 2;
  ctx.strokeRect(48, 48, W - 96, H - 96);

  // 顶部陶土橙细短标记
  ctx.fillStyle = palette.accent;
  ctx.fillRect(padX, 48 + 38, 44, 4);

  // 垂直居中主体内容（排除页脚）
  const contentH = quoteMarkH + bodyH + noteBlockH;
  const availableH = H - padTop - padBottom - footerH;
  let y = padTop + Math.max(0, Math.round((availableH - contentH) * 0.42));

  // 大号极简引号
  ctx.fillStyle = palette.accent;
  ctx.globalAlpha = 0.72;
  ctx.font = `600 108px Georgia, "Source Serif 4", serif`;
  ctx.fillText('“', padX - 8, y + 66);
  ctx.globalAlpha = 1;
  y += quoteMarkH + bodySize;

  // 正文金句
  ctx.fillStyle = palette.text;
  ctx.font = `400 ${bodySize}px ${fontFamily}`;
  ctx.textBaseline = 'alphabetic';
  for (const line of quoteLines) {
    if (y > H - padBottom - footerH) break;
    if (line) ctx.fillText(line, padX, y);
    y += bodyLineH;
  }

  // 可选批注块
  if (noteLines.length && y + 64 < H - padBottom - footerH) {
    y += 28;
    const barTop = y - 16;
    const barH = noteLines.length * noteLineH + 14;
    ctx.fillStyle = palette.accent;
    ctx.globalAlpha = 0.6;
    ctx.fillRect(padX, barTop, 4, barH);
    ctx.globalAlpha = 1;
    ctx.fillStyle = palette.muted;
    ctx.font = `400 ${noteSize}px "Inter",-apple-system,"PingFang SC","Noto Sans SC",sans-serif`;
    let ny = y + noteSize - 8;
    for (const line of noteLines) {
      if (ny > H - padBottom - footerH) break;
      ctx.fillText(line, padX + 26, ny);
      ny += noteLineH;
    }
  }

  // 底部细线与落款
  const footY = H - padBottom - 74;
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(padX, footY);
  ctx.lineTo(W - padX, footY);
  ctx.stroke();

  const metaLeft = padX;
  const maxMetaW = innerW - 140;
  ctx.fillStyle = palette.text;
  ctx.font = `600 28px "Source Serif 4","Noto Serif SC","Songti SC",Georgia,serif`;
  const titleText = bookTitle ? `《${bookTitle}》` : '摘录';
  ctx.fillText(truncateCanvasText(ctx, titleText, maxMetaW), metaLeft, footY + 48);

  if (chapterTitle) {
    ctx.fillStyle = palette.subtle;
    ctx.font = `400 23px "Inter",-apple-system,"PingFang SC","Noto Sans SC",sans-serif`;
    ctx.fillText(truncateCanvasText(ctx, chapterTitle, maxMetaW), metaLeft, footY + 84);
  }

  // 右下角「青简」水印落款
  ctx.fillStyle = palette.subtle;
  ctx.textAlign = 'right';
  ctx.font = `500 24px "Source Serif 4","Noto Serif SC","Songti SC",serif`;
  ctx.fillText('青简', W - padX, footY + 56);
  ctx.fillStyle = palette.accent;
  ctx.globalAlpha = 0.85;
  ctx.fillRect(W - padX - 48, footY + 70, 48, 2.5);
  ctx.globalAlpha = 1;
  ctx.textAlign = 'left';

  return { width: W, height: H };
}

function truncateCanvasText(ctx, text, maxWidth) {
  const s = String(text || '');
  if (ctx.measureText(s).width <= maxWidth) return s;
  let out = s;
  while (out.length > 1 && ctx.measureText(out + '…').width > maxWidth) {
    out = out.slice(0, -1);
  }
  return out + '…';
}
