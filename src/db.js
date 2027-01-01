// IndexedDB 存储：书籍元数据、文件本体、书签分离存储。
// 若环境不支持 IndexedDB（如某些 file:// 场景），降级为内存存储并给出标记。

const DB_NAME = 'novel-reader';
const DB_VERSION = 4; // v2 bookmarks；v3 highlights；v4 fonts 自定义字体
let dbPromise = null;
let memoryFallback = null; // {books:Map, files:Map, bookmarks:Map, highlights:Map, fonts:Map}

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (!('indexedDB' in globalThis)) { resolve(null); return; }
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch { resolve(null); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('bookmarks')) {
        const store = db.createObjectStore('bookmarks', { keyPath: 'id' });
        store.createIndex('bookId', 'bookId', { unique: false });
      }
      if (!db.objectStoreNames.contains('highlights')) {
        const hlStore = db.createObjectStore('highlights', { keyPath: 'id' });
        hlStore.createIndex('bookId', 'bookId', { unique: false });
      }
      if (!db.objectStoreNames.contains('fonts')) {
        db.createObjectStore('fonts', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  }).then((db) => {
    if (!db && !memoryFallback) {
      memoryFallback = {
        books: new Map(), files: new Map(), bookmarks: new Map(), highlights: new Map(), fonts: new Map(),
      };
    }
    return db;
  });
  return dbPromise;
}

export async function storageIsPersistent() {
  return !!(await openDb());
}

function tx(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listBooks() {
  const db = await openDb();
  const books = db ? await tx(db, 'books', 'readonly', (s) => s.getAll()) : [...memoryFallback.books.values()];
  return books.sort((a, b) => (b.lastReadAt || b.addedAt) - (a.lastReadAt || a.addedAt));
}

export async function getBook(id) {
  const db = await openDb();
  return db ? tx(db, 'books', 'readonly', (s) => s.get(id)) : memoryFallback.books.get(id);
}

export async function saveBook(book, blob) {
  const db = await openDb();
  if (db) {
    await tx(db, 'books', 'readwrite', (s) => s.put(book));
    if (blob) await tx(db, 'files', 'readwrite', (s) => s.put({ id: book.id, blob }));
  } else {
    memoryFallback.books.set(book.id, book);
    if (blob) memoryFallback.files.set(book.id, blob);
  }
}

export async function updateBook(book) {
  const db = await openDb();
  if (db) await tx(db, 'books', 'readwrite', (s) => s.put(book));
  else memoryFallback.books.set(book.id, book);
}

export async function getBookFile(id) {
  const db = await openDb();
  if (db) {
    const rec = await tx(db, 'files', 'readonly', (s) => s.get(id));
    return rec ? rec.blob : null;
  }
  return memoryFallback.files.get(id) || null;
}

export async function deleteBook(id) {
  const db = await openDb();
  if (db) {
    await tx(db, 'books', 'readwrite', (s) => s.delete(id));
    await tx(db, 'files', 'readwrite', (s) => s.delete(id));
    // 一并清理该书的书签与划线批注
    const marks = await listBookmarks(id);
    for (const m of marks) await tx(db, 'bookmarks', 'readwrite', (s) => s.delete(m.id));
    const hls = await listHighlights(id);
    for (const h of hls) await tx(db, 'highlights', 'readwrite', (s) => s.delete(h.id));
  } else {
    memoryFallback.books.delete(id);
    memoryFallback.files.delete(id);
    for (const [mid, m] of memoryFallback.bookmarks) {
      if (m.bookId === id) memoryFallback.bookmarks.delete(mid);
    }
    for (const [hid, h] of memoryFallback.highlights) {
      if (h.bookId === id) memoryFallback.highlights.delete(hid);
    }
  }
}

/* ---------------- 书签（本地持久化） ---------------- */
// bookmark: {id, bookId, chapterIndex, page, scrollRatio, percent,
//            chapterTitle, excerpt, note, createdAt}

export async function listBookmarks(bookId) {
  const db = await openDb();
  let marks;
  if (db) {
    marks = await new Promise((resolve, reject) => {
      const t = db.transaction('bookmarks', 'readonly');
      const req = bookId
        ? t.objectStore('bookmarks').index('bookId').getAll(bookId)
        : t.objectStore('bookmarks').getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } else {
    marks = [...memoryFallback.bookmarks.values()].filter((m) => !bookId || m.bookId === bookId);
  }
  return marks.sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveBookmark(mark) {
  const db = await openDb();
  if (db) await tx(db, 'bookmarks', 'readwrite', (s) => s.put(mark));
  else memoryFallback.bookmarks.set(mark.id, mark);
  return mark;
}

export async function deleteBookmark(id) {
  const db = await openDb();
  if (db) await tx(db, 'bookmarks', 'readwrite', (s) => s.delete(id));
  else memoryFallback.bookmarks.delete(id);
}

/* ---------------- 正文划线摘录 / 批注（本地持久化） ---------------- */
// highlight: {id, bookId, chapterIndex, chapterTitle, startOffset, endOffset,
//             text, note, color, createdAt}

export async function listHighlights(bookId) {
  const db = await openDb();
  let items;
  if (db) {
    items = await new Promise((resolve, reject) => {
      const t = db.transaction('highlights', 'readonly');
      const req = bookId
        ? t.objectStore('highlights').index('bookId').getAll(bookId)
        : t.objectStore('highlights').getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } else {
    items = [...memoryFallback.highlights.values()].filter((h) => !bookId || h.bookId === bookId);
  }
  return items.sort((a, b) => (a.chapterIndex - b.chapterIndex) || (a.startOffset - b.startOffset) || (b.createdAt - a.createdAt));
}

export async function saveHighlight(hl) {
  const db = await openDb();
  if (db) await tx(db, 'highlights', 'readwrite', (s) => s.put(hl));
  else memoryFallback.highlights.set(hl.id, hl);
  return hl;
}

export async function deleteHighlight(id) {
  const db = await openDb();
  if (db) await tx(db, 'highlights', 'readwrite', (s) => s.delete(id));
  else memoryFallback.highlights.delete(id);
}

/* ---------------- 自定义字体（本地持久化） ---------------- */
// font: {id, name, family, size, createdAt, data: ArrayBuffer}

export async function listFonts() {
  const db = await openDb();
  const items = db
    ? await tx(db, 'fonts', 'readonly', (s) => s.getAll())
    : [...memoryFallback.fonts.values()];
  return items.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

export async function saveFont(font) {
  const db = await openDb();
  if (db) await tx(db, 'fonts', 'readwrite', (s) => s.put(font));
  else memoryFallback.fonts.set(font.id, font);
  return font;
}

export async function deleteFont(id) {
  const db = await openDb();
  if (db) await tx(db, 'fonts', 'readwrite', (s) => s.delete(id));
  else memoryFallback.fonts.delete(id);
}

export function newId() {
  return (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(36).slice(2));
}
