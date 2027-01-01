// 金句分享卡片弹窗控制器（实时预览、三套纸面主题、批注开关、保存/分享/复制图片）

import { renderQuoteCardToCanvas, normalizeQuoteCardTheme } from './quote-card.js';

export function createQuoteCardController({ $, getTheme, getFontFamily, toast }) {
  let state = {
    text: '',
    note: '',
    bookTitle: '',
    chapterTitle: '',
    theme: 'light',
    showNote: true,
  };

  const overlay = () => $('quote-card-overlay');
  const canvas = () => $('quote-card-canvas');
  const noteRow = () => $('quote-card-note-row');
  const noteCheck = () => $('quote-card-show-note');

  function draw() {
    const cv = canvas();
    if (!cv || !state.text) return;
    renderQuoteCardToCanvas(cv, {
      ...state,
      fontFamily: getFontFamily(),
    });
    const ov = overlay();
    if (ov) {
      ov.querySelectorAll('.qc-theme-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.qcTheme === state.theme);
      });
    }
  }

  function open(payload) {
    const ov = overlay();
    if (!ov || !payload?.text?.trim()) return;
    state = {
      text: payload.text.trim(),
      note: (payload.note || '').trim(),
      bookTitle: payload.bookTitle || '',
      chapterTitle: payload.chapterTitle || '',
      theme: normalizeQuoteCardTheme(getTheme()),
      showNote: Boolean((payload.note || '').trim()),
    };
    const nr = noteRow();
    const nc = noteCheck();
    if (nr) nr.hidden = !state.note;
    if (nc) nc.checked = state.showNote;
    ov.hidden = false;
    draw();
  }

  function close() {
    const ov = overlay();
    if (ov) ov.hidden = true;
  }

  function canvasToBlob() {
    const cv = canvas();
    return new Promise((resolve) => {
      if (!cv?.toBlob) { resolve(null); return; }
      cv.toBlob((blob) => resolve(blob), 'image/png');
    });
  }

  async function saveImage() {
    const blob = await canvasToBlob();
    if (!blob) { toast('生成图片失败', 2200); return; }
    const safeBook = (state.bookTitle || '青简摘录').replace(/[\\/:*?"<>|]/g, '_');
    const filename = `${safeBook}-金句.png`;
    // Android WebView / 移动浏览器优先调用系统分享（可直接存相册或发朋友）
    try {
      const file = new File([blob], filename, { type: 'image/png' });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: state.bookTitle || '青简金句' });
        return;
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast('已保存金句卡片 PNG', 2000);
  }

  async function copyImage() {
    const blob = await canvasToBlob();
    if (!blob) { toast('生成图片失败', 2200); return; }
    if (!window.ClipboardItem || !navigator.clipboard?.write) {
      toast('当前环境不支持复制图片，请点「保存图片」', 2600);
      return;
    }
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      toast('已复制图片到剪贴板', 1800);
    } catch {
      toast('复制失败，请改用「保存图片」', 2400);
    }
  }

  function bindEvents() {
    const ov = overlay();
    if (!ov) return;
    $('quote-card-close')?.addEventListener('click', close);
    ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
    ov.querySelectorAll('.qc-theme-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.theme = normalizeQuoteCardTheme(btn.dataset.qcTheme);
        draw();
      });
    });
    noteCheck()?.addEventListener('change', (e) => {
      state.showNote = e.target.checked;
      draw();
    });
    $('quote-card-save')?.addEventListener('click', saveImage);
    $('quote-card-copy')?.addEventListener('click', copyImage);
  }

  return {
    open,
    close,
    isOpen: () => Boolean(overlay() && !overlay().hidden),
    bindEvents,
  };
}
