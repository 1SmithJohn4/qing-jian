// PDF 阅读：基于 pdfjs-dist，canvas 渲染 + TextLayer 文本层（可选字/复制/搜索高亮）。
// worker 以 inline 方式打包，使单文件预览版与 Electron/Capacitor 离线环境都能工作。
import * as pdfjs from 'pdfjs-dist';
import PdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker&inline';

pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker();

export async function openPdf(arrayBuffer) {
  const task = pdfjs.getDocument({ data: new Uint8Array(arrayBuffer) });
  const doc = await task.promise;
  let title = '';
  let author = '';
  try {
    const meta = await doc.getMetadata();
    title = (meta.info && meta.info.Title) || '';
    author = (meta.info && meta.info.Author) || '';
  } catch { /* 元数据可选 */ }
  return { doc, numPages: doc.numPages, title, author, destroy: () => task.destroy() };
}

/** PDF outline → [{title, page(1-based), level}]，无目录时返回 [] */
export async function pdfOutline(doc) {
  let outline = null;
  try { outline = await doc.getOutline(); } catch { return []; }
  if (!outline || !outline.length) return [];
  const entries = [];
  const walk = async (items, level) => {
    for (const item of items) {
      let page = null;
      try {
        const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest;
        if (Array.isArray(dest) && dest[0]) page = (await doc.getPageIndex(dest[0])) + 1;
      } catch { /* 忽略坏链接 */ }
      if (item.title) entries.push({ title: item.title, page, level });
      if (item.items && item.items.length) await walk(item.items, level + 1);
    }
  };
  await walk(outline, 0);
  return entries;
}

/**
 * 把第 pageNum 页渲染到 canvas，并把文本层渲染进 textLayerEl（可选字/复制）。
 * fitWidth/fitHeight 为容器可用宽高(px)，zoom 为额外缩放倍数。返回实际 CSS 尺寸。
 * 文本层与 canvas 同尺寸叠放；扫描版 PDF 无文本时文本层为空，不影响阅读。
 */
export async function renderPdfPage(doc, pageNum, canvas, fitWidth, zoom = 1, textLayerEl = null, fitHeight = Infinity) {
  const page = await doc.getPage(pageNum);
  const base = page.getViewport({ scale: 1 });
  // 整页适配：宽高同时受限，zoom=1 时一页恰好填满窗口、无需滑动；zoom>1 为主动放大
  const widthByHeight = Number.isFinite(fitHeight) && fitHeight > 0
    ? fitHeight * (base.width / base.height) : Infinity;
  const cssWidth = Math.max(160, Math.min(Math.max(200, fitWidth), widthByHeight)) * zoom;
  const cssHeight = cssWidth * (base.height / base.width);
  const scale = cssWidth / base.width;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const viewport = page.getViewport({ scale: scale * dpr });
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  canvas.style.width = `${Math.floor(cssWidth)}px`;
  canvas.style.height = `${Math.floor(cssHeight)}px`;
  const ctx = canvas.getContext('2d');
  const renderPromise = page.render({ canvasContext: ctx, viewport }).promise;

  let textLayerPromise = Promise.resolve();
  if (textLayerEl) {
    textLayerEl.innerHTML = '';
    textLayerEl.style.width = `${Math.floor(cssWidth)}px`;
    textLayerEl.style.height = `${Math.floor(cssHeight)}px`;
    // pdf.js 文本层靠 --scale-factor 计算字号与定位
    textLayerEl.style.setProperty('--scale-factor', String(scale));
    textLayerEl.style.setProperty('--total-scale-factor', String(scale));
    const textLayer = new pdfjs.TextLayer({
      textContentSource: page.streamTextContent(),
      container: textLayerEl,
      viewport: page.getViewport({ scale }),
    });
    textLayerPromise = textLayer.render().catch(() => { /* 无文本层时静默 */ });
  }
  await Promise.all([renderPromise, textLayerPromise]);
  return { width: cssWidth, height: cssHeight };
}

/** 取某页文本项（搜索用）：[{str, hasEOL}]，扫描版返回空数组 */
export async function pdfPageTextItems(doc, pageNum) {
  const page = await doc.getPage(pageNum);
  const content = await page.getTextContent();
  return content.items.filter((i) => typeof i.str === 'string');
}
