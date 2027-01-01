// 自定义字体本地管理控制器（IndexedDB 存储 + FontFace 动态加载 + 设置面板下拉联动）

import * as db from './db.js';

const FONT_EXT_RE = /\.(ttf|otf|woff2?)$/i;
const MAX_FONT_BYTES = 25 * 1024 * 1024; // 25 MB 软上限

export function isSupportedFontFile(name) {
  return FONT_EXT_RE.test(String(name || '').trim());
}

export function deriveFontDisplayName(name) {
  const base = String(name || '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  return (base || '自定义字体').slice(0, 32);
}

export function createFontsController({ $, onFontsChanged, getActiveFont, resetActiveFont, toast }) {
  let fonts = []; // [{id, name, family, size, createdAt}]
  const loadedFaces = new Map(); // id -> FontFace

  async function registerFace(rec) {
    if (!rec?.data || typeof FontFace !== 'function' || !document.fonts?.add) return false;
    try {
      const face = new FontFace(rec.family, rec.data);
      const loaded = await face.load();
      const prev = loadedFaces.get(rec.id);
      if (prev) document.fonts.delete?.(prev);
      document.fonts.add(loaded);
      loadedFaces.set(rec.id, loaded);
      return true;
    } catch (e) {
      console.warn('字体加载失败:', rec.name, e);
      return false;
    }
  }

  function renderControls() {
    const sel = $('font-family');
    if (sel) {
      sel.querySelector('optgroup[data-custom-fonts="1"]')?.remove();
      if (fonts.length) {
        const grp = document.createElement('optgroup');
        grp.label = '自定义字体';
        grp.dataset.customFonts = '1';
        for (const f of fonts) {
          const opt = document.createElement('option');
          opt.value = `custom:${f.id}`;
          opt.textContent = f.name;
          grp.appendChild(opt);
        }
        sel.appendChild(grp);
      }
      const active = getActiveFont();
      if (active) sel.value = active;
    }
    const list = $('custom-fonts-list');
    if (list) {
      list.innerHTML = '';
      list.hidden = !fonts.length;
      for (const f of fonts) {
        const chip = document.createElement('span');
        chip.className = 'custom-font-chip';
        const mb = (f.size / (1024 * 1024)).toFixed(1);
        chip.innerHTML = `<span class="custom-font-name"></span><span class="custom-font-size">${mb}MB</span><button type="button" class="custom-font-del" aria-label="删除字体">✕</button>`;
        chip.querySelector('.custom-font-name').textContent = f.name;
        chip.querySelector('.custom-font-del').addEventListener('click', async () => {
          if (!confirm(`确定移除自定义字体「${f.name}」吗？`)) return;
          await removeFont(f.id);
        });
        list.appendChild(chip);
      }
    }
  }

  async function init() {
    try {
      const records = await db.listFonts();
      fonts = [];
      for (const rec of records) {
        const ok = await registerFace(rec);
        if (ok) {
          fonts.push({ id: rec.id, name: rec.name, family: rec.family, size: rec.size || 0, createdAt: rec.createdAt || 0 });
        }
      }
    } catch (e) {
      console.warn('初始化自定义字体失败:', e);
    }
    renderControls();
    onFontsChanged();
  }

  async function importFontFile(file) {
    if (!file) return;
    if (!isSupportedFontFile(file.name)) {
      toast('仅支持 .ttf / .otf / .woff / .woff2 字体文件', 2800);
      return;
    }
    if (file.size > MAX_FONT_BYTES) {
      toast('字体文件过大（上限 25MB），请换用子集或 woff2 版本', 3200);
      return;
    }
    toast(`正在导入字体「${deriveFontDisplayName(file.name)}」…`, 10000);
    try {
      const data = await file.arrayBuffer();
      const id = db.newId();
      const family = `qj-font-${id.replace(/[^a-z0-9]/gi, '').slice(0, 10)}`;
      const rec = {
        id,
        name: deriveFontDisplayName(file.name),
        family,
        size: file.size,
        createdAt: Date.now(),
        data,
      };
      const ok = await registerFace(rec);
      if (!ok) {
        toast('无法解析该字体文件，请确认文件未损坏', 3200);
        return;
      }
      await db.saveFont(rec);
      fonts.push({ id: rec.id, name: rec.name, family: rec.family, size: rec.size, createdAt: rec.createdAt });
      renderControls();
      onFontsChanged(`custom:${rec.id}`);
      toast(`已导入并启用「${rec.name}」`, 2200);
    } catch (e) {
      toast(`字体导入失败：${e.message || e}`, 3200);
    }
  }

  async function removeFont(id) {
    await db.deleteFont(id);
    const face = loadedFaces.get(id);
    if (face) {
      document.fonts?.delete?.(face);
      loadedFaces.delete(id);
    }
    fonts = fonts.filter((f) => f.id !== id);
    const wasActive = getActiveFont() === `custom:${id}`;
    renderControls();
    if (wasActive) resetActiveFont();
    else onFontsChanged();
    toast('已移除字体', 1600);
  }

  function resolveFontStack(key, fallback) {
    if (typeof key === 'string' && key.startsWith('custom:')) {
      const id = key.slice(7);
      const found = fonts.find((f) => f.id === id);
      if (found) return `"${found.family}","Noto Serif SC","Songti SC",Georgia,serif`;
    }
    return fallback;
  }

  function bindEvents() {
    const btn = $('font-import-btn');
    const input = $('font-file-input');
    btn?.addEventListener('click', () => input?.click());
    input?.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.value = '';
      if (file) await importFontFile(file);
    });
  }

  return {
    init,
    resolveFontStack,
    hasFontKey: (key) => typeof key === 'string' && key.startsWith('custom:') && fonts.some((f) => `custom:${f.id}` === key),
    bindEvents,
  };
}
