/* 自定义图片图标的二级缓存：内存 Map + IndexedDB 持久化。
   真正的拉取、格式校验、SVG 清洗都在电脑端做（服务端 /icons/<key>），这里只负责
   把同一张图在重绘时零闪烁地贴回去——卡片每次重渲染都会重建 DOM，没有这层
   会看到图标闪一下。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});

    const URL_RE = /^https?:\/\/[^\s"'<>]+$/i;
    // 服务端下发的外链图标是 `/icons/<sha256 前 24 位>`：相对路径，跟着当前主机走。
    const CACHE_PATH_RE = /^\/icons\/[0-9a-f]{24}$/;
    const URL_MAX = 512;
    const DB_NAME = 'handeck_icon_cache_v1';
    const STORE_NAME = 'icons';
    const MAX_BYTES = 2 * 1024 * 1024;
    const MAX_ENTRIES = 200;

    // 内存一级缓存：url -> objectUrl，重渲染卡片时同步命中、零闪烁。
    const memCache = new Map();
    const inflight = new Map();
    let dbPromise = null;

    function isRemotePath(value) {
        return CACHE_PATH_RE.test(String(value || '').trim());
    }

    /** 是不是「自定义图片图标」：服务端缓存路径，或旧版本留下的直链。 */
    function isUrl(value) {
        const s = String(value || '').trim();
        if (!s) return false;
        if (isRemotePath(s)) return true;
        return s.length <= URL_MAX && URL_RE.test(s);
    }

    /** `/icons/<key>` 要补成当前这台电脑的地址：一控多机时主机 IP 是变的。 */
    function resolveUrl(value) {
        const s = String(value || '').trim();
        if (!isRemotePath(s)) return isUrl(s) ? s : '';
        const host = HD.state && HD.state.getActiveHost ? HD.state.getActiveHost() : null;
        const address = host && host.ip ? String(host.ip) : '';
        return address ? `http://${address}${s}` : '';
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
            if (rec && rec.blob) return rememberBlob(url, rec.blob);
            // 服务端已经按 URL 做过新鲜度管理，key 就是链接的哈希：换链接等于换 key，
            // 所以客户端这边不需要再拿时间戳去轮询刷新。
            const cached = await fetchAndCache(url);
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
        const url = resolveUrl(rawUrl);
        if (!slot || !url) {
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
