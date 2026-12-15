// EPUB 书内 CSS 的作用域隔离与安全清洗（纯函数，可单元测试）。
//
// 思路：不把书内样式表原样塞进页面，而是逐条重写：
//  - 每条选择器都加上作用域前缀（阅读内容容器），html/body/:root 映射到容器本身，
//    因此书内样式只能影响正文，污染不了 App 界面；
//  - @media/@supports 递归处理内部规则；@font-face 保留但字体名加前缀防冲突，
//    正文里引用该字体的 font-family 同步改名；@keyframes 改名并同步 animation 引用；
//  - url() 内部资源（字体/背景图）经 resolveUrl 回调换成 blob URL；
//    远程 http(s)://、协议相对 //、javascript: 等一律剔除，防止外联追踪与注入；
//  - expression()、-moz-binding、behavior 等危险声明剔除；position:fixed 改 absolute；
//  - font-size 的绝对 px/pt 换算为 em（以 16px 为基准），这样用户字号设置
//    作为容器基准字号时，书内相对字号层级会整体缩放，字号滑杆依然有效。

const REMOTE_RE = /^(?:https?:)?\/\//i;
const DANGEROUS_VALUE_RE = /expression\s*\(|javascript:|vbscript:|-moz-binding|behavior\s*:/i;

/** 去掉 CSS 注释（不处理字符串内的 /*，EPUB 样式里极少见） */
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** 按顶层分隔符切分（忽略括号/方括号/字符串内的分隔符） */
export function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0, bracket = 0, quote = null, cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      cur += ch;
      if (ch === '\\') { cur += text[++i] ?? ''; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket = Math.max(0, bracket - 1);
    if (ch === separator && depth === 0 && bracket === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

/**
 * 把 CSS 文本切成顶层规则：[{prelude, body|null}]
 * body 为 null 表示以分号结束的语句（如 @import，已由加载层内联，这里直接丢弃）。
 */
export function splitRules(css) {
  const rules = [];
  let i = 0;
  const n = css.length;
  while (i < n) {
    // 跳过空白与游离分号
    while (i < n && /[\s;]/.test(css[i])) i++;
    if (i >= n) break;
    let prelude = '', quote = null, depth = 0;
    while (i < n) {
      const ch = css[i];
      if (quote) {
        prelude += ch; i++;
        if (ch === '\\') { prelude += css[i] ?? ''; i++; }
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; prelude += ch; i++; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (depth === 0 && (ch === '{' || ch === ';')) break;
      prelude += ch; i++;
    }
    prelude = prelude.trim();
    if (i >= n) { if (prelude) rules.push({ prelude, body: null }); break; }
    if (css[i] === ';') { i++; if (prelude) rules.push({ prelude, body: null }); continue; }
    // css[i] === '{'：找配对的 }
    i++;
    let body = '', brace = 1;
    quote = null;
    while (i < n && brace > 0) {
      const ch = css[i];
      if (quote) {
        body += ch; i++;
        if (ch === '\\') { body += css[i] ?? ''; i++; }
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; body += ch; i++; continue; }
      if (ch === '{') brace++;
      else if (ch === '}') { brace--; if (brace === 0) { i++; break; } }
      body += ch; i++;
    }
    if (prelude) rules.push({ prelude, body });
  }
  return rules;
}

/** 解析声明块为 [{prop, value}]，剔除危险声明 */
export function parseDeclarations(body) {
  const decls = [];
  for (const part of splitTopLevel(body || '', ';')) {
    const idx = part.indexOf(':');
    if (idx < 0) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    const value = part.slice(idx + 1).trim();
    if (!prop || !value) continue;
    if (prop === 'behavior' || prop === '-moz-binding') continue;
    if (DANGEROUS_VALUE_RE.test(value)) continue;
    decls.push({ prop, value });
  }
  return decls;
}

/**
 * 重写声明值里的 url()：
 *  - data: 保留；内部相对路径交给 resolveUrl(href) 同步返回替代 URL（或 null 表示剔除）；
 *  - 远程/协议相对/javascript: 等返回 null。
 * 返回 null 表示整条声明应剔除。
 */
function rewriteUrls(value, resolveUrl) {
  let ok = true;
  const out = value.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\)/gi, (m, dq, sq, bare) => {
    const href = (dq ?? sq ?? bare ?? '').trim();
    if (/^data:/i.test(href)) return m;
    if (!href || REMOTE_RE.test(href) || /^(?:javascript|vbscript):/i.test(href)) { ok = false; return 'none'; }
    // 先交给调用方解析（内部相对路径 / epub-res: 标记），解析不了的带协议 URL 一律剔除
    const replaced = resolveUrl ? resolveUrl(href) : null;
    if (!replaced) { ok = false; return 'none'; }
    return `url("${replaced}")`;
  });
  return ok ? out : null;
}

/** font-size 绝对单位 → em，使书内字号随用户基准字号缩放 */
function scaleFontSize(value) {
  return value.replace(/(-?\d+(?:\.\d+)?)(px|pt)\b/gi, (m, num, unit) => {
    const px = unit.toLowerCase() === 'pt' ? Number(num) * 96 / 72 : Number(num);
    const em = Math.round((px / 16) * 1000) / 1000;
    return `${em}em`;
  });
}

function rewriteDeclarations(body, ctx) {
  const out = [];
  for (const { prop, value } of parseDeclarations(body)) {
    let v = value;
    if (/url\(/i.test(v)) {
      v = rewriteUrls(v, ctx.resolveUrl);
      if (v === null) continue;
    }
    if (prop === 'font-size' && ctx.scaleAbsoluteFontSize !== false) v = scaleFontSize(v);
    if (prop === 'position' && /^fixed\b/i.test(v)) v = v.replace(/^fixed/i, 'absolute');
    if ((prop === 'font-family' || prop === 'font') && ctx.fontRenames.size) {
      for (const [orig, renamed] of ctx.fontRenames) {
        const re = new RegExp(`(["']?)${orig.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\1(?=\\s*(?:,|$|!))`, 'gi');
        v = v.replace(re, `"${renamed}"`);
      }
    }
    if ((prop === 'animation' || prop === 'animation-name') && ctx.keyframeRenames.size) {
      for (const [orig, renamed] of ctx.keyframeRenames) {
        v = v.replace(new RegExp(`(?<![\\w-])${orig.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'g'), renamed);
      }
    }
    out.push(`${prop}:${v}`);
  }
  return out.join(';');
}

/**
 * 重写单个选择器：html/body/:root 开头映射到作用域容器，其余加作用域前缀。
 * 例：body -> .scope；body.verse p -> .scope.verse p；html>body>p -> .scope>p；p -> .scope p
 */
export function scopeSelector(selector, scope) {
  let sel = selector.trim();
  if (!sel) return '';
  // 反复剥离开头的 html/body/:root 复合段（可带 class/id/属性/伪类），保留其后缀挂到容器上
  let suffix = '';
  for (;;) {
    const m = sel.match(/^(html|body|:root)((?:[.#][\w-]+|\[[^\]]*\]|::?[a-z-]+(?:\([^)]*\))?)*)(?=$|[\s>+~])/i);
    if (!m) break;
    suffix += m[2] || '';
    sel = sel.slice(m[0].length).trimStart();
    if (sel.startsWith('>') || sel.startsWith('+') || sel.startsWith('~')) {
      // html > body > p 这类链：组合符后若仍是 html/body 继续剥离，否则保留组合符
      const rest = sel.slice(1).trimStart();
      if (/^(html|body|:root)(?=$|[\s>+~.#[:])/i.test(rest)) { sel = rest; continue; }
      return `${scope}${suffix} ${sel}`;
    }
    if (!sel) break;
  }
  if (!sel) return `${scope}${suffix}`;
  if (suffix) return `${scope}${suffix} ${sel}`;
  return `${scope} ${sel}`;
}

function scopeRuleList(css, ctx) {
  const out = [];
  for (const { prelude, body } of splitRules(css)) {
    if (body === null) continue; // @import/@charset/@namespace 等语句：丢弃（@import 已由加载层内联）
    const at = prelude.match(/^@([\w-]+)\s*([\s\S]*)$/);
    if (at) {
      const name = at[1].toLowerCase();
      const arg = at[2].trim();
      if (name === 'media' || name === 'supports' || name === 'layer') {
        const inner = scopeRuleList(body, ctx);
        if (inner) out.push(`@${name} ${arg}{${inner}}`);
      } else if (name === 'font-face') {
        const decls = rewriteDeclarations(body, { ...ctx, fontRenames: new Map() });
        // 字体名改名，避免与系统/其他书字体冲突
        const renamed = decls.replace(/font-family\s*:\s*(?:"([^"]+)"|'([^']+)'|([^;]+))/i, (m, dq, sq, bare) => {
          const fam = (dq ?? sq ?? bare ?? '').trim();
          const next = ctx.fontRenames.get(fam.toLowerCase()) || fam;
          return `font-family:"${next}"`;
        });
        if (/src\s*:/i.test(renamed)) out.push(`@font-face{${renamed}}`);
      } else if (name.endsWith('keyframes')) {
        const orig = arg.split(/\s+/)[0].replace(/^["']|["']$/g, '');
        const renamed = ctx.keyframeRenames.get(orig) || orig;
        const frames = [];
        for (const frame of splitRules(body)) {
          if (frame.body === null) continue;
          frames.push(`${frame.prelude}{${rewriteDeclarations(frame.body, ctx)}}`);
        }
        if (frames.length) out.push(`@${name} ${renamed}{${frames.join('')}}`);
      }
      // @page/@viewport 等其余 at 规则直接丢弃，避免影响 App 页面
      continue;
    }
    const selectors = splitTopLevel(prelude, ',').map((s) => scopeSelector(s, ctx.scope)).filter(Boolean);
    if (!selectors.length) continue;
    const decls = rewriteDeclarations(body, ctx);
    if (!decls) continue;
    out.push(`${selectors.join(',')}{${decls}}`);
  }
  return out.join('\n');
}

/**
 * 主入口：把一份书内 CSS 重写为作用域隔离后的 CSS 文本。
 * options: { scope, resolveUrl(href)->string|null, fontPrefix }
 * resolveUrl 收到的是样式表内的原始相对 href（调用方负责按样式表路径解析并换 blob URL，
 * 因此同一份 CSS 在不同目录下要分别处理——epub.js 的加载层保证这一点）。
 */
export function scopeCss(cssText, { scope, resolveUrl = null, fontPrefix = 'nr-book', scaleAbsoluteFontSize = true } = {}) {
  const css = stripComments(String(cssText || ''));
  // 第一遍：收集 @font-face 字体名与 @keyframes 名，准备改名映射
  const fontRenames = new Map();
  const keyframeRenames = new Map();
  const collect = (text) => {
    for (const { prelude, body } of splitRules(text)) {
      if (body === null) continue;
      const at = prelude.match(/^@([\w-]+)\s*([\s\S]*)$/);
      if (!at) continue;
      const name = at[1].toLowerCase();
      if (name === 'font-face') {
        const m = body.match(/font-family\s*:\s*(?:"([^"]+)"|'([^']+)'|([^;]+))/i);
        const fam = m && (m[1] ?? m[2] ?? m[3] ?? '').trim();
        if (fam && !fontRenames.has(fam.toLowerCase())) {
          fontRenames.set(fam.toLowerCase(), `${fontPrefix}-${fam}`);
        }
      } else if (name.endsWith('keyframes')) {
        const orig = at[2].trim().split(/\s+/)[0].replace(/^["']|["']$/g, '');
        if (orig && !keyframeRenames.has(orig)) keyframeRenames.set(orig, `${fontPrefix}-${orig}`);
      } else if (name === 'media' || name === 'supports' || name === 'layer') {
        collect(body);
      }
    }
  };
  collect(css);
  return scopeRuleList(css, { scope, resolveUrl, fontRenames, keyframeRenames, scaleAbsoluteFontSize });
}

/**
 * 清洗元素上的内联 style 属性：剔除危险/远程引用，font-size 绝对值同样换算 em。
 * 返回清洗后的 style 文本（空串表示应移除该属性）。
 */
export function sanitizeInlineStyle(styleText, resolveUrl = null, scaleAbsoluteFontSize = true) {
  return rewriteDeclarations(String(styleText || ''), {
    resolveUrl, fontRenames: new Map(), keyframeRenames: new Map(), scaleAbsoluteFontSize,
  });
}

/**
 * 提取 CSS 顶层的 @import 目标（供加载层递归内联），返回
 * [{href, media, start, end}]，start/end 为原文中的位置区间。
 */
export function extractImports(cssText) {
  const css = String(cssText || '');
  const imports = [];
  const re = /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\)|"([^"]*)"|'([^']*)')\s*([^;]*);/gi;
  let m;
  while ((m = re.exec(css))) {
    const href = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim();
    imports.push({ href, media: (m[6] || '').trim(), start: m.index, end: m.index + m[0].length });
  }
  return imports;
}
