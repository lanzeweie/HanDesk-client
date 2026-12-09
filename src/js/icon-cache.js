/* 自定义 URL 图标缓存：内存 Map + IndexedDB 持久化，CORS 受限时自动退回原生 img 缓存。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});

    const URL_RE = /^https?:\/\/[^\s"'<>]+$/i;
    const URL_MAX = 512;
    const DB_NAME = 'handeck_icon_cache_v1';
    const STORE_NAME = 'icons';
    const MAX_BYTES = 2 * 1024 * 1024;
    const MAX_ENTRIES = 200;
    const TTL_MS = 7 * 24 * 60 * 60 * 1000;

    // 内存一级缓存：url -> objectUrl，重渲染卡片时同步命中、零闪烁。
    const memCache = new Map();
    const inflight = new Map();
    let dbPromise = null;

    function isUrl(value) {
        const s = String(value || '').trim();
        return s.length > 0 && s.length <= URL_MAX && URL_RE.test(s);
    }

    function openDb() {
        if (dbPromise) return dbPromise;
        if (!global.indexedDB) return Promise.resolve(null);
        dbPromise = new Promise((resolve) => {
            try {
                const req = global.indexedDB.open(DB_NAME, 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(STORE_NAME)) {
                        const store = db.createObjectStore(STORE_NAME, { keyPath: 'url' });
                        store.createIndex('updatedAt', 'updatedAt', { unique: false });
                    }
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
        return dbPromise;
    }

    async function readRecord(url) {
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE_NAME, 'readonly');
                const req = tx.objectStore(STORE_NAME).get(url);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
    }

    async function writeRecord(url, blob) {
        const db = await openDb();
        if (!db) return;
        await new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE_NAME, 'readwrite');
                tx.objectStore(STORE_NAME).put({ url, blob, updatedAt: Date.now() });
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            } catch (_) {
                resolve();
            }
        });
        pruneDb(db);
    }

    function pruneDb(db) {
        try {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            const store = tx.objectStore(STORE_NAME);
            const countReq = store.count();
            countReq.onsuccess = () => {
                const overflow = countReq.result - MAX_ENTRIES;
                if (overflow <= 0) return;
                let toDelete = overflow + 20;
                const idx = store.index('updatedAt');
                const cursorReq = idx.openCursor();
                cursorReq.onsuccess = () => {
                    const cursor = cursorReq.result;
                    if (!cursor || toDelete <= 0) return;
                    cursor.delete();
                    toDelete -= 1;
                    cursor.continue();
                };
            };
        } catch (_) {
            // 清理失败不影响主流程
        }
    }

    function rememberBlob(url, blob) {
        const prev = memCache.get(url);
        const next = URL.createObjectURL(blob);
        memCache.set(url, next);
        if (prev && prev !== next) {
            // 延迟释放旧 URL，避免正在切换的 img 出现瞬时破图
            setTimeout(() => URL.revokeObjectURL(prev), 3000);
        }
        return next;
    }

    async function fetchAndCache(url) {
        try {
            const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
            if (!res.ok) return null;
            const ctype = String(res.headers.get('content-type') || '').toLowerCase();
            if (ctype && !ctype.startsWith('image/') && !ctype.includes('octet-stream')) {
                return null;
            }
            const blob = await res.blob();
            if (!blob || !blob.size || blob.size > MAX_BYTES) return null;
            await writeRecord(url, blob);
            return rememberBlob(url, blob);
        } catch (_) {
            return null;
        }
    }

    function resolveSrc(url) {
        if (memCache.has(url)) return Promise.resolve(memCache.get(url));
        if (inflight.has(url)) return inflight.get(url);

        const task = (async () => {
            const rec = await readRecord(url);
            if (rec && rec.blob) {
                const objectUrl = rememberBlob(url, rec.blob);
                // 超期在后台静默刷新，不阻塞当前展示
                if (Date.now() - (rec.updatedAt || 0) > TTL_MS) {
                    fetchAndCache(url).catch(() => {});
                }
                return objectUrl;
            }
            const cached = await fetchAndCache(url);
            // 图床不开放 CORS 时，退回原始 URL 走 <img> 与浏览器原生 HTTP 缓存
            return cached || url;
        })().finally(() => {
            inflight.delete(url);
        });

        inflight.set(url, task);
        return task;
    }

    function fallback(slot, fallbackHtml) {
        if (!slot || !slot.isConnected) return;
        slot.innerHTML = fallbackHtml || '<i data-lucide="circle" class="w-5 h-5 text-miTextSub"></i>';
        if (global.lucide) global.lucide.createIcons({ nodes: [slot] });
    }

    function mount(slot, rawUrl, fallbackHtml) {
        const url = String(rawUrl || '').trim();
        if (!slot || !isUrl(url)) {
            fallback(slot, fallbackHtml);
            return;
        }

        const img = document.createElement('img');
        img.className = 'w-full h-full object-contain block';
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.decoding = 'async';
        img.onerror = () => fallback(slot, fallbackHtml);

        slot.innerHTML = '';
        slot.appendChild(img);

        if (memCache.has(url)) {
            img.src = memCache.get(url);
            return;
        }

        resolveSrc(url).then((src) => {
            if (!img.isConnected) return;
            img.src = src || url;
        });
    }

    HD.iconCache = { isUrl, mount };
})(window);
