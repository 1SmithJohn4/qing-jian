// EPUB 解析：container.xml → OPF（元数据/manifest/spine）→ nav 或 NCX 目录。
// 章节渲染含书内 CSS 加载（link 样式表 + 内联 <style> + @import 递归），
// 经 css-scope.js 作用域隔离后注入，书内样式不污染 App 界面。
// 依赖 JSZip 与 DOMParser（浏览器原生；Node 测试中注入 linkedom 的 DOMParser）。
import JSZip from 'jszip';
import { scopeCss, sanitizeInlineStyle, extractImports } from './css-scope.js';

export const EPUB_SCOPE = '.reader-content .epub-book';

export function resolvePath(baseDir, href) {
  const clean = decodeURIComponent((href || '').split('#')[0].split('?')[0]);
  if (!clean) return '';
  const parts = (baseDir ? baseDir.split('/') : []).concat(clean.split('/'));
  const out = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') out.pop();
    else out.push(p);
  }
  return out.join('/');
}

export function dirOf(path) {
  const i = path.lastIndexOf('/');
  return i >= 0 ? path.slice(0, i) : '';
}

function parseXml(text) {
  return new DOMParser().parseFromString(text, 'text/xml');
}

function elementsByLocalName(root, name) {
  let all = [];
  try { all = [...root.querySelectorAll('*')]; } catch { all = []; }
  if (!all.length && root.getElementsByTagName) all = [...root.getElementsByTagName('*')];
  return all.filter((el) => {
    const ln = (el.localName || el.tagName || '').split(':').pop();
    return ln && ln.toLowerCase() === name.toLowerCase();
  });
}

function firstText(root, name) {
  const els = elementsByLocalName(root, name);
  return els.length ? (els[0].textContent || '').trim() : '';
}

const MIME = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  svg: 'image/svg+xml', bmp: 'image/bmp', css: 'text/css',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
};
export function mimeOf(path) {
  return MIME[(path.split('.').pop() || '').toLowerCase()] || 'application/octet-stream';
}

export async function parseEpub(arrayBuffer) {
  const zip = await JSZip.loadAsync(arrayBuffer);
  const containerFile = zip.file('META-INF/container.xml');
  if (!containerFile) throw new Error('不是有效的 EPUB：缺少 META-INF/container.xml');
  const container = parseXml(await containerFile.async('text'));
  const rootfile = elementsByLocalName(container, 'rootfile')[0];
  const opfPath = rootfile && rootfile.getAttribute('full-path');
  if (!opfPath || !zip.file(opfPath)) throw new Error('不是有效的 EPUB：找不到 OPF 文件');
  const opfDir = dirOf(opfPath);
  const opf = parseXml(await zip.file(opfPath).async('text'));

  const title = firstText(opf, 'title');
  const author = firstText(opf, 'creator');
  const language = firstText(opf, 'language');
  const identifier = firstText(opf, 'identifier');

  // 固定版式（fixed-layout）：rendition:layout = pre-paginated
  const metas = elementsByLocalName(opf, 'meta');
  const layoutMeta = metas.find((m) => (m.getAttribute('property') || '') === 'rendition:layout');
  const fixedLayout = !!layoutMeta && (layoutMeta.textContent || '').trim() === 'pre-paginated';

  // manifest
  const manifest = new Map();
  for (const item of elementsByLocalName(opf, 'item')) {
    const id = item.getAttribute('id');
    const href = item.getAttribute('href') || '';
    manifest.set(id, {
      id,
      href: resolvePath(opfDir, href),
      mediaType: item.getAttribute('media-type') || '',
      properties: item.getAttribute('properties') || '',
    });
  }

  // spine
  const spineEl = elementsByLocalName(opf, 'spine')[0];
  const tocId = spineEl ? spineEl.getAttribute('toc') : null;
  const spine = [];
  for (const ref of elementsByLocalName(opf, 'itemref')) {
    const item = manifest.get(ref.getAttribute('idref'));
    if (item) spine.push({ ...item, linear: ref.getAttribute('linear') !== 'no' });
  }
  if (!spine.length) throw new Error('EPUB 的 spine 为空，无法阅读');

  // 目录：优先 EPUB3 nav，其次 NCX
  let toc = [];
  const navItem = [...manifest.values()].find((i) => i.properties.split(/\s+/).includes('nav'));
  if (navItem && zip.file(navItem.href)) {
    toc = parseNav(await zip.file(navItem.href).async('text'), dirOf(navItem.href), spine);
  }
  if (!toc.length && tocId && manifest.get(tocId) && zip.file(manifest.get(tocId).href)) {
    const ncx = manifest.get(tocId);
    toc = parseNcx(await zip.file(ncx.href).async('text'), dirOf(ncx.href), spine);
  }

  // 章节标题：目录优先，其次文档内标题
  const tocTitleByHref = new Map();
  for (const t of toc) if (!tocTitleByHref.has(t.href)) tocTitleByHref.set(t.href, t.title);
  for (let i = 0; i < spine.length; i++) {
    const item = spine[i];
    item.title = tocTitleByHref.get(item.href) || '';
    if (!item.title && zip.file(item.href)) {
      const html = await zip.file(item.href).async('text');
      const m = html.match(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/i) || html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (m) item.title = m[1].replace(/<[^>]+>/g, '').trim();
    }
    if (!item.title) item.title = `第 ${i + 1} 节`;
  }
  if (!toc.length) {
    toc = spine.map((s, i) => ({ title: s.title, href: s.href, fragment: '', spineIndex: i, level: 0 }));
  }

  // 封面
  let coverPath = '';
  const coverMeta = metas.find((m) => (m.getAttribute('name') || '') === 'cover');
  if (coverMeta && manifest.get(coverMeta.getAttribute('content'))) coverPath = manifest.get(coverMeta.getAttribute('content')).href;
  if (!coverPath) {
    const item = [...manifest.values()].find((i) => i.properties.split(/\s+/).includes('cover-image'))
      || [...manifest.values()].find((i) => /cover/i.test(i.id) && i.mediaType.startsWith('image/'))
      || [...manifest.values()].find((i) => /cover/i.test(i.href) && i.mediaType.startsWith('image/'));
    if (item) coverPath = item.href;
  }

  return { zip, title, author, language, identifier, fixedLayout, manifest, spine, toc, coverPath, opfPath };
}

function tocEntry(title, hrefRaw, baseDir, spine, level) {
  const [file, fragment = ''] = (hrefRaw || '').split('#');
  const href = resolvePath(baseDir, file);
  const spineIndex = spine.findIndex((s) => s.href === href);
  return { title: (title || '').trim(), href, fragment, spineIndex, level };
}

function parseNav(html, baseDir, spine) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const navs = [...doc.querySelectorAll('nav')];
  const nav = navs.find((n) => /toc/i.test(n.getAttribute('epub:type') || n.getAttribute('type') || '')) || navs[0];
  if (!nav) return [];
  const entries = [];
  const walk = (el, level) => {
    for (const child of el.children || []) {
      const tag = (child.tagName || '').toLowerCase();
      if (tag === 'a') {
        const e = tocEntry(child.textContent, child.getAttribute('href'), baseDir, spine, level);
        if (e.title && e.spineIndex >= 0) entries.push(e);
      } else if (tag === 'ol' || tag === 'ul') {
        walk(child, level + (el === nav ? 0 : 1));
      } else {
        walk(child, level);
      }
    }
  };
  walk(nav, 0);
  return entries;
}

function parseNcx(xml, baseDir, spine) {
  const doc = parseXml(xml);
  const entries = [];
  const walk = (el, level) => {
    for (const child of el.children || []) {
      const ln = (child.localName || child.tagName || '').toLowerCase();
      if (ln === 'navpoint') {
        const label = elementsByLocalName(child, 'text')[0];
        const content = elementsByLocalName(child, 'content')[0];
        const e = tocEntry(label ? label.textContent : '', content ? content.getAttribute('src') : '', baseDir, spine, level);
        if (e.title && e.spineIndex >= 0) entries.push(e);
        walk(child, level + 1);
      } else {
        walk(child, level);
      }
    }
  };
  walk(doc.documentElement || doc, 0);
  return entries;
}

/* ---------------- 书内样式加载 ---------------- */

const RESOURCE_MARKER = 'epub-res:';

/** 把 CSS 里的内部 url() 改写为 epub-res:<包内绝对路径> 标记，远程/data: 原样保留（后者由 scopeCss 剔除远程） */
function markCssUrls(css, baseDir) {
  return css.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\)/gi, (m, dq, sq, bare) => {
    const href = (dq ?? sq ?? bare ?? '').trim();
    if (!href || href.startsWith('#') || /^(?:data:|https?:|\/\/|[a-z][a-z0-9+.-]*:)/i.test(href)) return m;
    return `url("${RESOURCE_MARKER}${resolvePath(baseDir, href)}")`;
  });
}

/**
 * 递归内联 @import（防循环、限深度），返回已标记 url 的 CSS 文本。
 * 远程 @import 直接丢弃，避免外联。
 */
async function inlineImports(epub, css, baseDir, visited, depth = 0) {
  const imports = extractImports(css);
  if (!imports.length || depth > 8) return markCssUrls(css, baseDir);
  let out = '';
  let last = 0;
  for (const imp of imports) {
    out += markCssUrls(css.slice(last, imp.start), baseDir);
    last = imp.end;
    if (!imp.href || /^(?:https?:)?\/\//i.test(imp.href) || /^[a-z][a-z0-9+.-]*:/i.test(imp.href)) continue;
    const path = resolvePath(baseDir, imp.href);
    if (visited.has(path)) continue; // 防循环引用
    const file = epub.zip.file(path);
    if (!file) continue;
    visited.add(path);
    const inner = await inlineImports(epub, await file.async('text'), dirOf(path), visited, depth + 1);
    out += imp.media ? `@media ${imp.media} {\n${inner}\n}\n` : `${inner}\n`;
  }
  out += markCssUrls(css.slice(last), baseDir);
  return out;
}

/** 收集 CSS 中 epub-res: 标记指向的资源路径 */
function collectMarkedResources(css) {
  const paths = new Set();
  const re = new RegExp(`url\\("${RESOURCE_MARKER}([^"]+)"\\)`, 'g');
  let m;
  while ((m = re.exec(css))) paths.add(m[1]);
  return paths;
}

/**
 * 加载并作用域化一章的书内样式。
 * styleSources: [{kind:'link', path} | {kind:'inline', css, baseDir}]（文档顺序）
 * resolveResource(path) -> Promise<string> 资源 URL（blob URL）
 * 返回作用域化后的 CSS 文本（可直接放入 <style>）。
 */
export async function loadChapterCss(epub, styleSources, resolveResource, { scaleAbsoluteFontSize = true } = {}) {
  const chunks = [];
  for (const src of styleSources) {
    let css = '';
    if (src.kind === 'link') {
      const file = epub.zip.file(src.path);
      if (!file) continue;
      css = await inlineImports(epub, await file.async('text'), dirOf(src.path), new Set([src.path]));
    } else {
      css = await inlineImports(epub, src.css, src.baseDir, new Set());
    }
    if (!css.trim()) continue;
    // 预解析 url() 资源为 blob URL，供 scopeCss 同步替换
    const urlMap = new Map();
    await Promise.all([...collectMarkedResources(css)].map(async (path) => {
      try { urlMap.set(path, await resolveResource(path)); } catch { urlMap.set(path, ''); }
    }));
    chunks.push(scopeCss(css, {
      scope: EPUB_SCOPE,
      fontPrefix: 'nr-book',
      scaleAbsoluteFontSize,
      resolveUrl: (href) => (href.startsWith(RESOURCE_MARKER) ? (urlMap.get(href.slice(RESOURCE_MARKER.length)) || null) : null),
    }));
  }
  return chunks.filter(Boolean).join('\n');
}

/* ---------------- 章节渲染 ---------------- */

const DANGEROUS = new Set(['script', 'iframe', 'object', 'embed', 'form', 'link', 'meta', 'base', 'title', 'style', 'noscript', 'audio', 'video', 'source', 'button', 'input', 'textarea', 'select']);

/** 解析固定版式 viewport：<meta name="viewport" content="width=600, height=800"> */
export function parseViewport(doc) {
  const meta = [...doc.querySelectorAll('meta')].find((m) => (m.getAttribute('name') || '').toLowerCase() === 'viewport');
  if (!meta) return null;
  const content = meta.getAttribute('content') || '';
  const w = content.match(/width\s*=\s*(\d+(?:\.\d+)?)/i);
  const h = content.match(/height\s*=\s*(\d+(?:\.\d+)?)/i);
  if (!w) return null;
  return { width: Number(w[1]), height: h ? Number(h[1]) : Math.round(Number(w[1]) * 1.4) };
}

/**
 * 渲染某一 spine 章节。
 * options: { resolveResource(path)->Promise<string>, useBookStyles }
 * 返回 { html, css, bodyClass, bodyId, bodyStyle, viewport }
 *  - html 为正文 HTML（调用方包进 .epub-book 容器，并把 bodyClass/bodyId/bodyStyle 挂到容器上，
 *    使书内 body 选择器映射生效）；
 *  - css 为作用域化后的书内样式（useBookStyles 关闭时为空串，内联 style 也一并剥离）；
 *  - 内部链接改写为 data-spine-index / data-fragment；远程图片不加载（防外联追踪）。
 */
export async function renderEpubChapter(epub, index, { resolveResource, useBookStyles = true } = {}) {
  const item = epub.spine[index];
  const file = epub.zip.file(item.href);
  if (!file) return { html: '<p>（本章文件缺失）</p>', css: '', bodyClass: '', bodyId: '', bodyStyle: '', viewport: null };
  const raw = await file.async('text');
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  const body = doc.body || doc.documentElement;
  const baseDir = dirOf(item.href);
  const viewport = parseViewport(doc);

  // 按文档顺序收集样式来源（head 与 body 中的 link/style）
  const styleSources = [];
  if (useBookStyles) {
    for (const el of doc.querySelectorAll('link, style')) {
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'link') {
        const rel = (el.getAttribute('rel') || '').toLowerCase();
        const href = el.getAttribute('href') || '';
        if (rel.split(/\s+/).includes('stylesheet') && href && !/^(?:https?:)?\/\//i.test(href)) {
          styleSources.push({ kind: 'link', path: resolvePath(baseDir, href) });
        }
      } else if (el.textContent && el.textContent.trim()) {
        styleSources.push({ kind: 'inline', css: el.textContent, baseDir });
      }
    }
  }

  // 内联 style 里的 url() 资源预解析（供同步清洗时替换）
  const inlineUrlMap = new Map();
  if (useBookStyles && resolveResource) {
    const paths = new Set();
    for (const el of body.querySelectorAll('[style]')) {
      const marked = markCssUrls(el.getAttribute('style') || '', baseDir);
      collectMarkedResources(marked).forEach((p) => paths.add(p));
    }
    await Promise.all([...paths].map(async (path) => {
      try { inlineUrlMap.set(path, await resolveResource(path)); } catch { inlineUrlMap.set(path, ''); }
    }));
  }
  const resolveMarked = (href) => {
    if (href.startsWith(RESOURCE_MARKER)) return inlineUrlMap.get(href.slice(RESOURCE_MARKER.length)) || null;
    return null;
  };

  const imageJobs = [];
  const walk = (el) => {
    for (const child of [...(el.children || [])]) {
      const tag = (child.tagName || '').toLowerCase();
      if (DANGEROUS.has(tag)) { child.remove(); continue; }
      for (const attr of [...child.attributes]) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcset') child.removeAttribute(attr.name);
        else if (name === 'style') {
          if (!useBookStyles) child.removeAttribute(attr.name);
          else {
            const cleaned = sanitizeInlineStyle(markCssUrls(attr.value, baseDir), resolveMarked, !epub.fixedLayout);
            if (cleaned) child.setAttribute('style', cleaned);
            else child.removeAttribute('style');
          }
        }
      }
      if (tag === 'img' || tag === 'image') {
        const src = child.getAttribute('src') || child.getAttribute('href') || child.getAttribute('xlink:href') || '';
        if (src && /^(?:https?:)?\/\//i.test(src)) {
          // 远程图片不加载，避免外联追踪；保留 alt 占位
          child.removeAttribute('src');
          child.removeAttribute('href');
          child.removeAttribute('xlink:href');
          if (tag === 'img' && !child.getAttribute('alt')) child.setAttribute('alt', '（远程图片已拦截）');
        } else if (src && !/^(data:|blob:)/i.test(src) && resolveResource) {
          const path = resolvePath(baseDir, src);
          imageJobs.push(Promise.resolve(resolveResource(path)).then((url) => {
            if (tag === 'img') child.setAttribute('src', url);
            else { child.setAttribute('href', url); child.removeAttribute('xlink:href'); }
          }).catch(() => {}));
        }
        child.setAttribute('loading', 'lazy');
      }
      if (tag === 'a') {
        const href = child.getAttribute('href') || '';
        if (/^javascript:/i.test(href)) {
          child.removeAttribute('href');
        } else if (/^(https?:|mailto:)/i.test(href)) {
          child.setAttribute('target', '_blank');
          child.setAttribute('rel', 'noopener noreferrer');
        } else if (href) {
          const [f, fragment = ''] = href.split('#');
          const target = f ? resolvePath(baseDir, f) : item.href;
          const spineIndex = epub.spine.findIndex((s) => s.href === target);
          child.setAttribute('href', '#');
          if (spineIndex >= 0) {
            child.setAttribute('data-spine-index', String(spineIndex));
            if (fragment) child.setAttribute('data-fragment', fragment);
          }
        }
      }
      walk(child);
    }
  };
  walk(body);
  await Promise.all(imageJobs);

  const css = useBookStyles && resolveResource
    ? await loadChapterCss(epub, styleSources, resolveResource, { scaleAbsoluteFontSize: !epub.fixedLayout })
    : '';
  const bodyStyle = useBookStyles && body.getAttribute
    ? sanitizeInlineStyle(markCssUrls(body.getAttribute('style') || '', baseDir), resolveMarked, !epub.fixedLayout)
    : '';
  return {
    html: body.innerHTML,
    css,
    bodyClass: (body.getAttribute && body.getAttribute('class')) || '',
    bodyId: (body.getAttribute && body.getAttribute('id')) || '',
    bodyStyle,
    viewport,
  };
}

/** 提取某一章的纯文本（全文搜索用） */
export async function epubChapterText(epub, index) {
  const item = epub.spine[index];
  const file = epub.zip.file(item.href);
  if (!file) return '';
  const doc = new DOMParser().parseFromString(await file.async('text'), 'text/html');
  const body = doc.body || doc.documentElement;
  for (const el of body.querySelectorAll('script, style')) el.remove();
  return (body.textContent || '').replace(/[ \t]+/g, ' ');
}

export async function epubCoverBlob(epub) {
  if (!epub.coverPath) return null;
  const file = epub.zip.file(epub.coverPath);
  if (!file) return null;
  const buf = await file.async('arraybuffer');
  return new Blob([buf], { type: mimeOf(epub.coverPath) });
}

/** 包内任意资源（图片/字体/背景图）→ Blob */
export async function epubResourceBlob(epub, path) {
  const file = epub.zip.file(path);
  if (!file) return null;
  const buf = await file.async('arraybuffer');
  return new Blob([buf], { type: mimeOf(path) });
}

export const epubImageBlob = epubResourceBlob;
