// 核心逻辑测试：node tests/test.mjs（npm test）
import assert from 'node:assert';
import JSZip from 'jszip';
import { DOMParser } from 'linkedom';
globalThis.DOMParser = DOMParser;

const { decodeTxt, splitChapters, isChapterTitle } = await import('../src/txt.js');
const { parseEpub, renderEpubChapter, epubCoverBlob, epubChapterText, parseViewport, resolvePath } = await import('../src/epub.js');
const { SAMPLE_TEXT } = await import('../src/sample.js');

let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };

/* ---- TXT ---- */
console.log('TXT:');
{
  const chapters = splitChapters(SAMPLE_TEXT);
  const titles = chapters.map((c) => c.title);
  assert.ok(titles.includes('楔子') && titles.includes('第一章 雾中的灯') && titles.includes('尾声'), titles.join(','));
  assert.ok(chapters.every((c) => c.paragraphs.length > 0));
  ok(`示例小说分章 (${titles.join(' / ')})`);
}
{
  // GBK 编码样本（base64）：第一章 开始 / 你好，世界… / 第二章 继续 / 故事继续。
  const b64 = 'tdrSu9XCIL+qyrwKxOO6w6OsysC956Gj1eLKx9K7uPZHQkux4MLrtcSy4srUoaMKtdq2/tXCILzM0PgKucrKwrzM0Pihow==';
  const bytes = Buffer.from(b64, 'base64');
  const text = decodeTxt(bytes);
  assert.ok(text.includes('你好，世界'), text);
  const chapters = splitChapters(text);
  assert.deepStrictEqual(chapters.map((c) => c.title), ['第一章 开始', '第二章 继续']);
  ok('GBK 解码 + 分章');
}
{
  const text = 'Chapter 1 The Beginning\nHello world.\n\n第123回 大闹天宫\n话说……\n这是一句很长的正文，里面提到第一章的内容但不应被误判为标题，因为它太长了而且不是独立成行的标题格式啊啊啊。';
  const chapters = splitChapters(text);
  assert.deepStrictEqual(chapters.map((c) => c.title), ['Chapter 1 The Beginning', '第123回 大闹天宫']);
  assert.strictEqual(isChapterTitle('第一章'), true);
  ok('Chapter N / 第123回 识别，正文长句不误判');
}
{
  const long = Array.from({ length: 300 }, (_, i) => `这是第${i}段没有章节标题的正文内容，用来测试自动分段功能是否正常工作。`).join('\n');
  const chapters = splitChapters(long);
  assert.ok(chapters.length > 1 && chapters[0].title === '第 1 部分');
  ok(`无章节文本自动分段 (${chapters.length} 部分)`);
}

/* ---- EPUB ---- */
console.log('EPUB:');
async function makeSampleEpub() {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip');
  zip.file('META-INF/container.xml', `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">urn:uuid:test</dc:identifier>
    <dc:title>测试之书</dc:title><dc:creator>测试作者</dc:creator><dc:language>zh-CN</dc:language>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="cover-img" href="images/cover.jpg" media-type="image/jpeg" properties="cover-image"/>
    <item id="pic1" href="images/pic.png" media-type="image/png"/>
  </manifest>
  <spine><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>`);
  zip.file('OEBPS/nav.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>
    <li><a href="text/ch1.xhtml">第一章 起源</a></li>
    <li><a href="text/ch2.xhtml#sec1">第二章 发展</a></li></ol></nav></body></html>`);
  zip.file('OEBPS/text/ch1.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章</title></head><body>
    <h1>第一章 起源</h1><p>正文一。</p><img src="../images/pic.png" onerror="alert(1)"/>
    <script>alert('xss')</script><p><a href="ch2.xhtml#sec1">去第二章</a> <a href="javascript:alert(1)">坏链接</a></p></body></html>`);
  zip.file('OEBPS/text/ch2.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><body><h1 id="sec1">第二章 发展</h1><p>正文二。</p></body></html>`);
  zip.file('OEBPS/images/cover.jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
  zip.file('OEBPS/images/pic.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  return zip.generateAsync({ type: 'arraybuffer' });
}
{
  assert.strictEqual(resolvePath('OEBPS/text', '../images/pic.png'), 'OEBPS/images/pic.png');
  const epub = await parseEpub(await makeSampleEpub());
  assert.strictEqual(epub.title, '测试之书');
  assert.strictEqual(epub.author, '测试作者');
  assert.strictEqual(epub.spine.length, 2);
  assert.deepStrictEqual(epub.toc.map((t) => t.title), ['第一章 起源', '第二章 发展']);
  assert.strictEqual(epub.toc[1].spineIndex, 1);
  assert.strictEqual(epub.toc[1].fragment, 'sec1');
  assert.strictEqual(epub.spine[0].title, '第一章 起源');
  ok('container/OPF/nav 解析：标题、作者、spine、目录、锚点');

  const cover = await epubCoverBlob(epub);
  assert.ok(cover && cover.type === 'image/jpeg' && cover.size === 4);
  ok('封面提取');

  const { html } = await renderEpubChapter(epub, 0, { resolveResource: async (p) => 'blob:fake/' + p });
  assert.ok(html.includes('正文一'));
  assert.ok(!html.includes('<script') && !html.includes('onerror') && !html.includes('javascript:'), html);
  assert.ok(html.includes('blob:fake/OEBPS/images/pic.png'), html);
  assert.ok(html.includes('data-spine-index="1"') && html.includes('data-fragment="sec1"'), html);
  ok('章节渲染：图片改写、内部链接改写、脚本/事件/危险 URL 清理');
}

/* ---- PDF ---- */
console.log('PDF:');
function makeMinimalPdf() {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null, // content stream
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = 'BT /F1 24 Tf 72 720 Td (Hello Novel Reader) Tj ET';
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((body, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}
{
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: makeMinimalPdf() }).promise;
  assert.strictEqual(doc.numPages, 1);
  const page = await doc.getPage(1);
  const text = (await page.getTextContent()).items.map((i) => i.str).join(' ');
  assert.ok(text.includes('Hello Novel Reader'), text);
  const outline = await doc.getOutline();
  assert.ok(outline === null || Array.isArray(outline));
  ok(`pdfjs 加载样本 PDF：${doc.numPages} 页，文本可提取，outline API 可用`);
  await doc.destroy();
}

/* ---- 点击翻页 / 字号（v0.2） ---- */
console.log('点击翻页与字号:');
const { clickZone, isDragDistance, clampFontSize, stepFontSize } = await import('../src/paging.js');
{
  assert.strictEqual(clickZone(10, 900), 'left');
  assert.strictEqual(clickZone(299, 900), 'left');
  assert.strictEqual(clickZone(450, 900), 'center');
  assert.strictEqual(clickZone(601, 900), 'right');
  assert.strictEqual(clickZone(890, 900), 'right');
  assert.strictEqual(clickZone(0, 0), 'center');
  ok('点击分区：左 1/3 上一页、中间切换工具栏、右 1/3 下一页');
}
{
  assert.strictEqual(isDragDistance(3, 4), false);
  assert.strictEqual(isDragDistance(30, 40), true);
  assert.strictEqual(isDragDistance(0, 11), true);
  ok('拖动/滑动距离判定：小位移算点击，大位移不误翻页');
}
{
  assert.strictEqual(clampFontSize(20), 20);
  assert.strictEqual(clampFontSize(10), 14);
  assert.strictEqual(clampFontSize(99), 32);
  assert.strictEqual(clampFontSize('abc'), 18);
  assert.strictEqual(stepFontSize(18, 1), 19);
  assert.strictEqual(stepFontSize(18, -1), 17);
  assert.strictEqual(stepFontSize(32, 1), 32);
  assert.strictEqual(stepFontSize(14, -1), 14);
  ok('字号钳制与 A−/A＋ 步进：14–32px，到边界不越界');
}


/* ---- EPUB 书内样式（v0.3） ---- */
console.log('EPUB 书内样式:');
const { scopeCss, scopeSelector, sanitizeInlineStyle, extractImports } = await import('../src/css-scope.js');
{
  const S = '.reader-content .epub-book';
  assert.strictEqual(scopeSelector('p', S), `${S} p`);
  assert.strictEqual(scopeSelector('body', S), S);
  assert.strictEqual(scopeSelector('html', S), S);
  assert.strictEqual(scopeSelector(':root', S), S);
  assert.strictEqual(scopeSelector('body.verse p', S), `${S}.verse p`);
  assert.strictEqual(scopeSelector('html > body > p', S), `${S} > p`);
  assert.strictEqual(scopeSelector('*', S), `${S} *`);
  assert.strictEqual(scopeSelector('.note, #x', S), `${S} .note, #x`); // 列表在 scopeCss 里逐个处理
  ok('选择器作用域：普通选择器加前缀，html/body/:root 映射到容器');
}
{
  const css = `
    body { color: #333; font-size: 16px; }
    p.note, h1 { text-indent: 2em; font-size: 18px; line-height: 1.8; }
    .fixed-bar { position: fixed; top: 0; z-index: 9999; }
    @media (max-width: 600px) { p { font-size: 14px; } }
    @page { margin: 2cm; }
    .evil { width: expression(alert(1)); background: url(https://tracker.example/x.png); color: red; }
    .bg { background-image: url("../images/bg.png"); }
    @font-face { font-family: "BookFont"; src: url("../fonts/book.woff2") format("woff2"); }
    .fancy { font-family: "BookFont", serif; }
    @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
    .anim { animation: fade 1s; }
  `;
  const out = scopeCss(css, {
    scope: '.reader-content .epub-book',
    resolveUrl: (href) => 'blob:fake/' + href.replace('../', ''),
  });
  assert.ok(out.includes('.reader-content .epub-book{color:#333;font-size:1em}'), out);
  assert.ok(out.includes('.reader-content .epub-book p.note,.reader-content .epub-book h1{'), out);
  assert.ok(out.includes('font-size:1.125em'), out); // 18px -> 1.125em，随用户字号缩放
  assert.ok(out.includes('position:absolute'), out); // fixed 改 absolute，不盖住 App 界面
  assert.ok(out.includes('@media (max-width: 600px){.reader-content .epub-book p{font-size:0.875em}}'), out);
  assert.ok(!out.includes('@page'), out);
  assert.ok(!out.includes('expression') && !out.includes('tracker.example'), out); // 危险/远程剔除
  assert.ok(out.includes('url("blob:fake/images/bg.png")'), out);
  assert.ok(out.includes('@font-face{font-family:"nr-book-BookFont";src:url("blob:fake/fonts/book.woff2")'), out);
  assert.ok(out.includes('font-family:"nr-book-BookFont", serif'), out); // 引用同步改名
  assert.ok(out.includes('@keyframes nr-book-fade') && out.includes('animation:nr-book-fade 1s'), out);
  // 所有普通规则都带作用域前缀，没有裸选择器泄漏
  for (const line of out.split('\n')) {
    if (line.startsWith('@')) continue;
    assert.ok(line.startsWith('.reader-content .epub-book'), line);
  }
  ok('CSS 作用域重写：@media/@font-face/@keyframes、url 改写、远程与危险声明剔除、字号 px→em');
}
{
  assert.strictEqual(sanitizeInlineStyle('color:red; font-size:20px; background:url(https://x.example/a.png)'), 'color:red;font-size:1.25em');
  assert.strictEqual(sanitizeInlineStyle('width:expression(alert(1))'), '');
  const imps = extractImports('@import "a.css"; @import url(b.css) screen; p{color:red}');
  assert.deepStrictEqual(imps.map((i) => [i.href, i.media]), [['a.css', ''], ['b.css', 'screen']]);
  ok('内联 style 清洗与 @import 提取');
}
async function makeStyledEpub() {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip');
  zip.file('META-INF/container.xml', `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  zip.file('OEBPS/content.opf', `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid" version="3.0">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="bookid">urn:uuid:styled</dc:identifier>
    <dc:title>带样式之书</dc:title><dc:creator>作者</dc:creator>
    <meta property="rendition:layout">pre-paginated</meta></metadata>
    <manifest>
      <item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
      <item id="css1" href="styles/main.css" media-type="text/css"/>
      <item id="css2" href="styles/base.css" media-type="text/css"/>
    </manifest><spine><itemref idref="c1"/></spine></package>`);
  zip.file('OEBPS/styles/base.css', `@import "main.css"; .from-base { color: blue; background: url(../images/bg.png); }`);
  zip.file('OEBPS/styles/main.css', `@import "base.css"; p { color: green; } @font-face { font-family: F1; src: url(../fonts/f1.woff2); }`);
  zip.file('OEBPS/text/ch1.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head>
    <meta name="viewport" content="width=600, height=800"/>
    <link rel="stylesheet" href="../styles/base.css"/>
    <link rel="stylesheet" href="https://evil.example/x.css"/>
    <style>.inline-note { font-style: italic; }</style></head>
    <body class="chapter-one" id="ch1" style="margin: 0">
    <p class="from-base" style="font-size: 22px; color: purple">带样式的正文，关键词灯塔出现。</p>
    <img src="https://tracker.example/pixel.gif" alt="追踪像素"/>
    </body></html>`);
  zip.file('OEBPS/images/bg.png', new Uint8Array([0x89, 0x50]));
  zip.file('OEBPS/fonts/f1.woff2', new Uint8Array([0x77, 0x4f]));
  return zip.generateAsync({ type: 'arraybuffer' });
}
{
  const epub = await parseEpub(await makeStyledEpub());
  assert.strictEqual(epub.fixedLayout, true);
  const rendered = await renderEpubChapter(epub, 0, { resolveResource: async (p) => 'blob:fake/' + p, useBookStyles: true });
  assert.strictEqual(rendered.bodyClass, 'chapter-one');
  assert.strictEqual(rendered.bodyId, 'ch1');
  assert.deepStrictEqual(rendered.viewport, { width: 600, height: 800 });
  // @import 递归 + 防循环（base<->main 互引只展开一次），资源换 blob URL，远程样式表/图片拦截
  assert.ok(rendered.css.includes('.reader-content .epub-book .from-base'), rendered.css);
  assert.ok(rendered.css.includes('blob:fake/OEBPS/images/bg.png'), rendered.css);
  assert.ok(rendered.css.includes('blob:fake/OEBPS/fonts/f1.woff2'), rendered.css);
  assert.ok(rendered.css.includes('.reader-content .epub-book .inline-note'), rendered.css);
  assert.ok(!rendered.css.includes('evil.example'), rendered.css);
  assert.strictEqual((rendered.css.match(/color:green/g) || []).length, 1, rendered.css);
  assert.ok(!rendered.html.includes('tracker.example'), rendered.html);
  // 固定版式不做 px→em 换算，内联字号保持原值
  assert.ok(rendered.html.includes('font-size:22px'), rendered.html);
  ok('EPUB 书内样式加载：link+内联 style、@import 递归防循环、字体/背景 blob 化、远程拦截、固定版式识别');

  const plain = await renderEpubChapter(epub, 0, { resolveResource: async (p) => 'blob:fake/' + p, useBookStyles: false });
  assert.strictEqual(plain.css, '');
  assert.ok(!plain.html.includes('style='), plain.html);
  ok('关闭书内样式：不加载 CSS、剥离内联 style，回到统一排版');

  const text = await epubChapterText(epub, 0);
  assert.ok(text.includes('关键词灯塔'), text);
  ok('EPUB 章节纯文本提取（全文搜索用）');
}

/* ---- 全文搜索（v0.3） ---- */
console.log('全文搜索:');
const { findMatches, searchUnits, joinPdfTextItems, itemsForMatch, makeExcerpt,
  SEARCH_RESULT_LIMIT, SEARCH_PAGE_SIZE, nextSearchRenderCount } = await import('../src/search.js');
{
  const text = '灯塔亮了。他望着灯塔，心里想起 Light 与 light。';
  const all = findMatches(text, '灯塔');
  assert.strictEqual(all.length, 2);
  assert.ok(all[0].before === '' && all[0].match === '灯塔' && all[0].after.includes('亮了'));
  assert.strictEqual(findMatches(text, 'light').length, 2); // 默认不区分大小写
  assert.strictEqual(findMatches(text, 'light', { caseSensitive: true }).length, 1);
  assert.strictEqual(findMatches(text, '').length, 0);
  assert.strictEqual(findMatches('啊'.repeat(100), '啊', { limit: 5 }).length, 5);
  assert.ok(SEARCH_RESULT_LIMIT >= 10000);
  assert.strictEqual(SEARCH_PAGE_SIZE, 50);
  assert.strictEqual(nextSearchRenderCount(0, 120), 50);
  assert.strictEqual(nextSearchRenderCount(50, 120), 100);
  assert.strictEqual(nextSearchRenderCount(100, 120), 120);
  assert.strictEqual(nextSearchRenderCount(120, 120), 120);
  ok('findMatches：上下文片段、大小写选项、上限与分页加载计算');
}
{
  const units = [
    { key: 0, label: '第一章', text: '海边有灯塔。' },
    { key: 1, label: '第二章', loadText: async () => '灯塔下的人，灯塔上的光。' },
    { key: 2, label: '第三章', text: '没有关键词。' },
  ];
  let progress = [];
  const { results, truncated } = await searchUnits(units, '灯塔', { onProgress: (d, t) => progress.push([d, t]) });
  assert.strictEqual(results.length, 3);
  assert.deepStrictEqual(results.map((r) => [r.unitLabel, r.matchIndex]), [['第一章', 0], ['第二章', 0], ['第二章', 1]]);
  assert.strictEqual(truncated, false);
  assert.deepStrictEqual(progress.at(-1), [3, 3]);
  const capped = await searchUnits(units, '灯塔', { limit: 2 });
  assert.strictEqual(capped.results.length, 2);
  assert.strictEqual(capped.truncated, true);
  const cancelled = await searchUnits(units, '灯塔', { isCancelled: () => true });
  assert.strictEqual(cancelled.cancelled, true);
  ok('searchUnits：跨章/异步取文本、进度、上限截断、取消');
}
{
  const items = [{ str: 'Hello ', hasEOL: false }, { str: 'Novel', hasEOL: true }, { str: 'Reader', hasEOL: false }];
  const { text, offsets } = joinPdfTextItems(items);
  assert.ok(text.startsWith('Hello Novel'), text);
  const m = findMatches(text, 'Novel')[0];
  assert.deepStrictEqual(itemsForMatch(offsets, m.index, m.length), [1]);
  const cross = findMatches(text, 'lo Nov')[0];
  assert.deepStrictEqual(itemsForMatch(offsets, cross.index, cross.length), [0, 1]);
  assert.strictEqual(makeExcerpt('  多余   空白\n文本  '), '多余 空白 文本');
  assert.ok(makeExcerpt('长'.repeat(200)).endsWith('…'));
  ok('PDF 文本项拼接与命中→span 映射、书签摘录');
}


/* ---- 真分页（v0.3.1） ---- */
console.log('真分页:');
const { pageCountFromScrollWidth, clampPage, pageForX, turnPageTarget,
  pageForOffset, ratioToOffset, offsetToRatio, migrateProgress, swipeDirection } =
  await import('../src/paging.js');
{
  // 每页宽 672、栏距 48：scrollWidth = 页数*672 + (页数-1)*48
  assert.strictEqual(pageCountFromScrollWidth(672, 672, 48), 1);
  assert.strictEqual(pageCountFromScrollWidth(672 * 3 + 48 * 2, 672, 48), 3);
  assert.strictEqual(pageCountFromScrollWidth(672 * 10 + 48 * 9, 672, 48), 10);
  assert.strictEqual(pageCountFromScrollWidth(0, 672, 48), 1);
  assert.strictEqual(pageCountFromScrollWidth(5000, 0, 48), 1);
  assert.strictEqual(clampPage(5, 3), 2);
  assert.strictEqual(clampPage(-1, 3), 0);
  assert.strictEqual(pageForX(0, 672, 48, 5), 0);
  assert.strictEqual(pageForX(671, 672, 48, 5), 0);
  assert.strictEqual(pageForX(720, 672, 48, 5), 1); // 第二页左边缘 = 672+48
  assert.strictEqual(pageForX(720 * 9, 672, 48, 5), 4); // 不越界
  ok('页数推算（scrollWidth/页宽/栏距）、页码钳制、横坐标→页码');
}
{
  const base = { pageCount: 5, chapterIndex: 2, totalChapters: 10 };
  assert.deepStrictEqual(turnPageTarget({ ...base, page: 0, direction: 1 }), { action: 'page', page: 1 });
  assert.deepStrictEqual(turnPageTarget({ ...base, page: 4, direction: 1 }), { action: 'next-chapter' });
  assert.deepStrictEqual(turnPageTarget({ ...base, page: 0, direction: -1 }), { action: 'prev-chapter' });
  assert.deepStrictEqual(turnPageTarget({ page: 4, pageCount: 5, chapterIndex: 9, totalChapters: 10, direction: 1 }), { action: 'at-end' });
  assert.deepStrictEqual(turnPageTarget({ page: 0, pageCount: 5, chapterIndex: 0, totalChapters: 10, direction: -1 }), { action: 'at-start' });
  // 单页章节直接跨章
  assert.deepStrictEqual(turnPageTarget({ page: 0, pageCount: 1, chapterIndex: 0, totalChapters: 3, direction: 1 }), { action: 'next-chapter' });
  ok('翻页决策：页内翻页、章末进下一章、章首回上一章、全书首尾提示');
}
{
  const starts = [0, 800, 1650, 2400];
  assert.strictEqual(pageForOffset(0, starts), 0);
  assert.strictEqual(pageForOffset(799, starts), 0);
  assert.strictEqual(pageForOffset(800, starts), 1);
  assert.strictEqual(pageForOffset(2000, starts), 2);
  assert.strictEqual(pageForOffset(99999, starts), 3);
  assert.strictEqual(pageForOffset(100, []), 0);
  // 重新分页（字号变大、每页字数变少）后同一锚点偏移落到新页码，位置不丢
  const startsBigFont = [0, 500, 1020, 1500, 2050, 2600];
  assert.strictEqual(pageForOffset(1650, startsBigFont), 3);
  assert.strictEqual(ratioToOffset(0.5, 3200), 1600);
  assert.strictEqual(ratioToOffset(2, 3200), 3200);
  assert.strictEqual(offsetToRatio(1600, 3200), 0.5);
  assert.strictEqual(offsetToRatio(100, 0), 0);
  ok('字符偏移锚点：偏移→页码、重分页后锚点保持、比例↔偏移换算');
}
{
  // 旧版滚动进度迁移：只有 scrollRatio → 章内比例锚点，不丢进度
  const old = migrateProgress({ chapterIndex: 7, scrollRatio: 0.42, page: 1, percent: 35 });
  assert.strictEqual(old.chapterIndex, 7);
  assert.strictEqual(old.anchorOffset, null);
  assert.strictEqual(old.chapterRatio, 0.42);
  assert.strictEqual(old.percent, 35);
  // 新版进度原样保留
  const cur = migrateProgress({ chapterIndex: 3, anchorOffset: 1650, chapterRatio: 0.5, pageIndex: 2, pageCount: 6, page: 9, percent: 40 });
  assert.deepStrictEqual(cur, { chapterIndex: 3, anchorOffset: 1650, chapterRatio: 0.5, pageIndex: 2, pageCount: 6, page: 9, percent: 40 });
  // 损坏/缺失进度不报错
  assert.strictEqual(migrateProgress(null).chapterIndex, 0);
  assert.strictEqual(migrateProgress({ scrollRatio: 9 }).chapterRatio, 1);
  assert.strictEqual(migrateProgress('junk').page, 1);
  ok('进度迁移：旧版 scrollRatio→比例锚点、新版锚点保留、坏数据兜底');
}
{
  assert.strictEqual(swipeDirection(-120, 10), 1);  // 左滑下一页
  assert.strictEqual(swipeDirection(120, -10), -1); // 右滑上一页
  assert.strictEqual(swipeDirection(-30, 5), 0);    // 位移太小是点击
  assert.strictEqual(swipeDirection(-80, 90), 0);   // 纵向为主不算横滑
  ok('左右滑动手势判定');
}

/* ---- 书架排序 ---- */
console.log('书架排序:');
const { normalizeShelfSort, sortBooks, moveBookId, formatBookProgress } = await import('../src/shelf.js');
{
  const books = [
    { id: 'a', title: '轮回乐园', addedAt: 100, lastReadAt: 200 },
    { id: 'b', title: '传说管理局', addedAt: 300, lastReadAt: 100 },
    { id: 'c', title: '灯塔与信', addedAt: 200, lastReadAt: 300 },
  ];
  assert.strictEqual(normalizeShelfSort('invalid'), 'recent');
  assert.deepStrictEqual(sortBooks(books, 'recent').map((b) => b.id), ['c', 'a', 'b']);
  assert.deepStrictEqual(sortBooks(books, 'added').map((b) => b.id), ['b', 'c', 'a']);
  assert.deepStrictEqual(sortBooks(books, 'title').map((b) => b.id), ['b', 'c', 'a']);
  assert.deepStrictEqual(sortBooks(books, 'custom', ['a', 'b', 'c']).map((b) => b.id), ['a', 'b', 'c']);
  // 未在自定义列表中的新书排在最前
  assert.deepStrictEqual(sortBooks(books, 'custom', ['a', 'c']).map((b) => b.id), ['b', 'a', 'c']);
  assert.deepStrictEqual(moveBookId(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a']);
  assert.deepStrictEqual(moveBookId(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
  assert.strictEqual(formatBookProgress({ format: 'epub', totalUnits: 4151, progress: { chapterIndex: 0, percent: 0 } }), '0/4151 章');
  assert.strictEqual(formatBookProgress({ format: 'epub', totalUnits: 500, progress: { chapterIndex: 99, percent: 20 } }), '100/500 章');
  assert.strictEqual(formatBookProgress({ format: 'txt', totalUnits: 505, progress: { chapterIndex: 0, percent: 0.2 } }), '1/505 章');
  assert.strictEqual(formatBookProgress({ format: 'pdf', totalUnits: 240, progress: { page: 12, percent: 5 } }), '12/240 页');
  assert.strictEqual(formatBookProgress({ format: 'pdf', totalUnits: 240, progress: { page: 1, percent: 0 } }), '0/240 页');
  ok('书架排序与进度文案：最近阅读/导入时间/书名/自定义/新书置顶/章节进度');
}

/* ---- 阅读时长统计 ---- */
console.log('阅读时长统计:');
const { dateKey, normalizeStats, addReadingSeconds, formatDuration,
  last7Days, weekSeconds, todaySeconds, streakDays, pruneOldDaily } = await import('../src/stats.js');
{
  const day = new Date(2026, 11, 29, 10, 0, 0).getTime(); // 2026-12-29
  const yday = new Date(2026, 11, 28, 10, 0, 0).getTime();
  const prev2 = new Date(2026, 11, 27, 10, 0, 0).getTime();
  assert.strictEqual(dateKey(day), '2026-12-29');
  let st = normalizeStats(null);
  st = addReadingSeconds(st, 90, 'book-a', day);
  st = addReadingSeconds(st, 1800, 'book-a', yday);
  st = addReadingSeconds(st, 600, 'book-b', prev2);
  st = addReadingSeconds(st, -10, 'book-a', day); // 忽略非法值
  assert.strictEqual(st.totalSeconds, 2490);
  assert.strictEqual(todaySeconds(st, day), 90);
  assert.strictEqual(weekSeconds(st, day), 2490);
  assert.strictEqual(streakDays(st, day), 3);
  assert.strictEqual(st.books['book-a'], 1890);
  assert.strictEqual(st.books['book-b'], 600);
  const days = last7Days(st, day);
  assert.strictEqual(days.length, 7);
  assert.strictEqual(days[6].isToday, true);
  assert.strictEqual(days[6].seconds, 90);
  // 若今日未读但昨日已读，仍保留连续天数
  const tomorrow = new Date(2026, 11, 30, 10, 0, 0).getTime();
  assert.strictEqual(streakDays(st, tomorrow), 3);
  assert.strictEqual(formatDuration(0), '0 分钟');
  assert.strictEqual(formatDuration(45), '不足 1 分钟');
  assert.strictEqual(formatDuration(720), '12 分钟');
  assert.strictEqual(formatDuration(3600), '1 小时');
  assert.strictEqual(formatDuration(5400), '1.5 小时');
  // 清理过期记录
  const old = addReadingSeconds(st, 100, 'book-a', new Date(2020, 0, 1).getTime());
  assert.strictEqual(pruneOldDaily(old, 365, day).daily['2020-01-01'], undefined);
  ok('阅读时长统计：按日/按书累加、连续天数、7 日统计、时长格式化与过期清理');
}

/* ---- 书架筛选、去重与封面配色 ---- */
console.log('书架增强:');
const { coverToneForTitle, filterBooks, findDuplicateBook } = await import('../src/shelf.js');
{
  const tone1 = coverToneForTitle('灯塔与信');
  const tone2 = coverToneForTitle('灯塔与信');
  assert.deepStrictEqual(tone1, tone2);
  assert.match(tone1.bg, /^#[0-9A-Fa-f]{6}$/);
  assert.match(tone1.accent, /^#[0-9A-Fa-f]{6}$/);

  const lib = [
    { id: '1', title: '灯塔与信', author: '示例', format: 'txt', size: 1024, fingerprint: 'aaa', progress: { percent: 0 } },
    { id: '2', title: '三体', author: '刘慈欣', format: 'epub', size: 2048, fingerprint: 'bbb', progress: { percent: 45 } },
    { id: '3', title: '沙丘', author: 'Frank', format: 'pdf', size: 4096, fingerprint: '', progress: { percent: 100 } },
  ];
  assert.deepStrictEqual(filterBooks(lib, { status: 'all' }).map((b) => b.id), ['1', '2', '3']);
  assert.deepStrictEqual(filterBooks(lib, { status: 'unread' }).map((b) => b.id), ['1']);
  assert.deepStrictEqual(filterBooks(lib, { status: 'reading' }).map((b) => b.id), ['2']);
  assert.deepStrictEqual(filterBooks(lib, { status: 'done' }).map((b) => b.id), ['3']);
  assert.deepStrictEqual(filterBooks(lib, { query: '刘慈欣' }).map((b) => b.id), ['2']);
  assert.deepStrictEqual(filterBooks(lib, { query: 'frank' }).map((b) => b.id), ['3']);

  assert.strictEqual(findDuplicateBook(lib, { title: '换名', format: 'epub', size: 999, fingerprint: 'bbb' })?.id, '2');
  assert.strictEqual(findDuplicateBook(lib, { title: '沙丘', format: 'pdf', size: 4096, fingerprint: '' })?.id, '3');
  assert.strictEqual(findDuplicateBook(lib, { title: '新书', format: 'txt', size: 1024, fingerprint: 'zzz' }), null);
  ok('封面配色稳定性、状态/关键词筛选与导入去重检测');
}

/* ---- 繁转简 ---- */
console.log('繁转简:');
const { toSimplified } = await import('../src/zh-convert.js');
{
  assert.strictEqual(toSimplified('這是一本書，裡面寫滿了風雨與歸途。'), '这是一本书，里面写满了风雨与归途。');
  assert.strictEqual(toSimplified('Hello 123 · 靜心閱讀！'), 'Hello 123 · 静心阅读！');
  assert.strictEqual(toSimplified(''), '');
  ok('离线繁转简：常见小说繁体字转换，保留英文数字与标点');
}

/* ---- 本地备份 ---- */
console.log('本地备份:');
const { buildBackupPayload, parseBackupPayload } = await import('../src/backup.js');
{
  const payload = buildBackupPayload({
    appVersion: '1.0.3',
    settings: { theme: 'sepia', fontSize: 20 },
    shelfSort: 'custom',
    shelfOrder: ['b1', 'b2'],
    readingStats: { totalSeconds: 120, daily: { '2026-12-28': 120 }, books: { b1: 120 } },
    bookmarks: [{ id: 'm1', bookId: 'b1', excerpt: '灯塔亮了' }],
    highlights: [{ id: 'h1', bookId: 'b1', chapterIndex: 2, chapterTitle: '第一章', startOffset: 5, endOffset: 10, text: '灯塔亮了。', note: '开篇意象', color: 'sage', createdAt: 1000 }],
  });
  const parsed = parseBackupPayload(JSON.stringify(payload));
  assert.strictEqual(parsed.settings.theme, 'sepia');
  assert.strictEqual(parsed.shelfSort, 'custom');
  assert.deepStrictEqual(parsed.shelfOrder, ['b1', 'b2']);
  assert.strictEqual(parsed.readingStats.totalSeconds, 120);
  assert.strictEqual(parsed.bookmarks.length, 1);
  assert.strictEqual(parsed.highlights.length, 1);
  assert.strictEqual(parsed.highlights[0].color, 'sage');
  // 兼容旧版 v1 无 highlights 字段的备份
  const v1 = parseBackupPayload(JSON.stringify({ schema: 'qing-jian-backup', bookmarks: [] }));
  assert.deepStrictEqual(v1.highlights, []);
  assert.throws(() => parseBackupPayload('{bad json'), /JSON/);
  assert.throws(() => parseBackupPayload('{"schema":"other"}'), /青简/);
  ok('本地 JSON 备份：序列化、恢复校验、v1 兼容与损坏文件拦截');
}

/* ---- 正文划线摘录 / 批注 ---- */
console.log('划线批注:');
const { normalizeHighlight, normalizeHighlightColor, computeSelectionBarMode, formatHighlightsMarkdown } = await import('../src/highlights.js');
{
  assert.strictEqual(normalizeHighlightColor('invalid'), 'amber');
  assert.strictEqual(normalizeHighlightColor('rose'), 'rose');
  assert.strictEqual(normalizeHighlight({ id: 'x', bookId: 'b', text: '  ' }), null);
  assert.strictEqual(computeSelectionBarMode({ rectTop: 520, viewportHeight: 844, isTouch: true }), 'top');
  assert.strictEqual(computeSelectionBarMode({ rectTop: 200, viewportHeight: 844, isTouch: true }), 'bottom');
  assert.strictEqual(computeSelectionBarMode({ rectTop: 200, viewportHeight: 844, isTouch: true, noteOpen: true }), 'top');
  assert.strictEqual(computeSelectionBarMode({ rectTop: 520, viewportHeight: 844, isTouch: true, isExistingMark: true }), 'anchor');
  assert.strictEqual(computeSelectionBarMode({ rectTop: 520, viewportHeight: 844, isTouch: false }), 'anchor');
  const h = normalizeHighlight({
    id: 'h1', bookId: 'b1', chapterIndex: 1, chapterTitle: '第一章 雾中的灯',
    startOffset: 12, endOffset: 24, text: '灯塔在雾里亮了起来。', note: '伏笔', color: 'slate', createdAt: 100,
  });
  assert.strictEqual(h.color, 'slate');
  assert.strictEqual(h.note, '伏笔');
  const md = formatHighlightsMarkdown('灯塔与信', [
    h,
    { id: 'h2', bookId: 'b1', chapterIndex: 0, chapterTitle: '卷首', startOffset: 0, endOffset: 5, text: '序言句子。', note: '', color: 'amber', createdAt: 50 },
  ]);
  assert.ok(md.includes('# 《灯塔与信》读书笔记'));
  assert.ok(md.includes('## 卷首'));
  assert.ok(md.includes('> 灯塔在雾里亮了起来。'));
  assert.ok(md.includes('批注：伏笔'));
  assert.ok(md.indexOf('## 卷首') < md.indexOf('## 第一章 雾中的灯'));
  ok('划线批注：色板兜底、避让定位、字段规范化与 Markdown 分章导出');
}

/* ---- 预计剩余阅读时间 ---- */
console.log('预计剩余时间:');
const { countReadableChars, estimateRemainingMinutes, formatRemainingTime } = await import('../src/reading-time.js');
{
  assert.strictEqual(countReadableChars('  你好 世界  '), 4);
  assert.strictEqual(countReadableChars('hello world'), 3);
  assert.strictEqual(countReadableChars('夜色漫过窗台 hello'), 8);
  assert.strictEqual(estimateRemainingMinutes({ totalChars: 0, pageIndex: 0, pageCount: 1 }), 0);
  assert.strictEqual(estimateRemainingMinutes({ totalChars: 2100, pageIndex: 0, pageCount: 5, charsPerMinute: 420 }), 5);
  assert.strictEqual(estimateRemainingMinutes({ totalChars: 2100, pageIndex: 2, pageCount: 5, charsPerMinute: 420 }), 3);
  assert.strictEqual(estimateRemainingMinutes({ totalChars: 100, pageIndex: 0, pageCount: 1, charsPerMinute: 420 }), 0.5);
  assert.strictEqual(formatRemainingTime(0), '');
  assert.strictEqual(formatRemainingTime(0.5), '约剩 <1 分钟');
  assert.strictEqual(formatRemainingTime(0.5, { compact: true }), '约<1分');
  assert.strictEqual(formatRemainingTime(75), '约剩 1 小时 15 分钟');
  assert.strictEqual(formatRemainingTime(6, { compact: true }), '约6分');
  ok('预计剩余时间：中英文字数统计、页码折算与文案格式化');
}

/* ---- 金句分享卡片 ---- */
console.log('金句卡片:');
const { normalizeQuoteCardTheme, wrapQuoteLines, trimQuoteText } = await import('../src/quote-card.js');
{
  assert.strictEqual(normalizeQuoteCardTheme('sepia'), 'sepia');
  assert.strictEqual(normalizeQuoteCardTheme('unknown'), 'light');
  assert.strictEqual(trimQuoteText('短句', 10), '短句');
  assert.ok(trimQuoteText('一二三四五六七八九十甲乙', 8).endsWith('…'));
  const lines = wrapQuoteLines('一二三四\nhello world test', 8, (s) => s.length);
  assert.strictEqual(lines[0], '一二三四');
  assert.ok(lines.length >= 3);
  ok('金句卡片：纸面主题兜底、长文裁剪与中英文混排折行');
}

/* ---- 自定义字体校验 ---- */
console.log('自定义字体:');
const { isSupportedFontFile, deriveFontDisplayName } = await import('../src/ui-fonts.js');
{
  assert.strictEqual(isSupportedFontFile('SourceHanSerif.otf'), true);
  assert.strictEqual(isSupportedFontFile('my-font.woff2'), true);
  assert.strictEqual(isSupportedFontFile('font.TTF'), true);
  assert.strictEqual(isSupportedFontFile('malware.exe'), false);
  assert.strictEqual(deriveFontDisplayName('LXGW_WenKai-Regular.ttf'), 'LXGW WenKai Regular');
  assert.strictEqual(deriveFontDisplayName('.woff2'), '自定义字体');
  ok('自定义字体：格式校验与展示名称解析');
}

console.log(`\n全部 ${passed} 项测试通过 ✅`);
