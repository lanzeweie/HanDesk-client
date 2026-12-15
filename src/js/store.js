/* 持久化：Tauri Store（无 npm 构建时走 window.__TAURI__.store），浏览器调试期降级 localStorage。
   主机列表与会话密钥分开存，密钥按 device_id 单独一个 key。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});

    const STORE_FILE = 'handeck.json';
    const HOSTS_KEY = 'hosts';
    const ACTIVE_KEY = 'activeHostId';
    const SESSION_PREFIX = 'sessionKey:';
    const LS_KEY = 'handeck_state_v1';

    let storePromise = null;

    function tauriStoreApi() {
        return global.__TAURI__ && global.__TAURI__.store ? global.__TAURI__.store : null;
    }

    async function getStore() {
        const api = tauriStoreApi();
        if (!api) return null;
        if (!storePromise) {
            storePromise = api.load(STORE_FILE, { autoSave: 300 }).catch((err) => {
                console.warn('[store] Tauri Store 不可用，改用 localStorage', err);
                storePromise = null;
                return null;
            });
        }
        return storePromise;
    }

    function readLocal() {
        try {
            return JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {};
        } catch (err) {
            console.warn('[store] localStorage 解析失败', err);
            return {};
        }
    }

    function writeLocal(data) {
        try {
            localStorage.setItem(LS_KEY, JSON.stringify(data));
        } catch (err) {
            console.warn('[store] localStorage 写入失败', err);
        }
    }

    function stripRuntimeFields(host) {
        return {
            id: host.id,
            name: host.name,
            ip: host.ip,
            // 电脑的稳定标识：换 IP 后靠它认出同一台，不能只存地址。
            serverId: host.serverId || null,
            version: host.version || null,
            state: host.state || {},
            useCount: Number(host.useCount) || 0,
            lastUsedAt: Number(host.lastUsedAt) || 0,
        };
    }

    async function loadHosts() {
        const store = await getStore();
        if (store) {
            try {
                const hosts = await store.get(HOSTS_KEY);
                if (Array.isArray(hosts)) return hosts;
                return [];
            } catch (err) {
                console.warn('[store] 读取主机列表失败', err);
            }
        }
        const local = readLocal();
        return Array.isArray(local.hosts) ? local.hosts : [];
    }

    // 串行化 hosts 落盘：并发调用按发起顺序排队写，避免旧快照反过来覆盖新状态。
    let hostsWriteQueue = Promise.resolve();

    async function saveHosts(hosts) {
        const payload = hosts.map(stripRuntimeFields);
        const task = hostsWriteQueue.then(async () => {
            const store = await getStore();
            if (store) {
                try {
                    await store.set(HOSTS_KEY, payload);
                    await store.save();
                    return;
                } catch (err) {
                    console.warn('[store] 写入主机列表失败，落回 localStorage', err);
                }
            }
            const local = readLocal();
            local.hosts = payload;
            writeLocal(local);
        });
        // 队列尾巴吞掉异常避免后续写入卡死，返回给调用方的 task 照常向上抛错。
        hostsWriteQueue = task.catch(() => {});
        return task;
    }

    async function loadSessionKey(deviceId) {
        const store = await getStore();
        if (store) {
            try {
                const key = await store.get(SESSION_PREFIX + deviceId);
                if (key) return key;
            } catch (err) {
                console.warn('[store] 读取会话密钥失败', err);
            }
        }
        const local = readLocal();
        return (local.keys && local.keys[deviceId]) || null;
    }

    async function saveSessionKey(deviceId, sessionKey) {
        const store = await getStore();
        if (store) {
            try {
                await store.set(SESSION_PREFIX + deviceId, sessionKey);
                await store.save();
                return;
            } catch (err) {
                console.warn('[store] 写入会话密钥失败，落回 localStorage', err);
            }
        }
        const local = readLocal();
        local.keys = local.keys || {};
        local.keys[deviceId] = sessionKey;
        writeLocal(local);
    }

    async function deleteSessionKey(deviceId) {
        const store = await getStore();
        if (store) {
            try {
                await store.delete(SESSION_PREFIX + deviceId);
                await store.save();
            } catch (err) {
                console.warn('[store] 删除会话密钥失败', err);
            }
        }
        const local = readLocal();
        if (local.keys) delete local.keys[deviceId];
        writeLocal(local);
    }

    async function loadActiveHostId() {
        const store = await getStore();
        if (store) {
            try {
                const id = await store.get(ACTIVE_KEY);
                if (id) return String(id);
            } catch (err) {
                console.warn('[store] 读取上次选中的设备失败', err);
            }
        }
        const local = readLocal();
        return typeof local.activeHostId === 'string' ? local.activeHostId : null;
    }

    async function saveActiveHostId(hostId) {
        const id = hostId ? String(hostId) : '';
        const store = await getStore();
        if (store) {
            try {
                await store.set(ACTIVE_KEY, id);
                await store.save();
                return;
            } catch (err) {
                console.warn('[store] 写入上次选中的设备失败，落回 localStorage', err);
            }
        }
        const local = readLocal();
        local.activeHostId = id;
        writeLocal(local);
    }

    HD.store = {
        loadHosts,
        saveHosts,
        loadActiveHostId,
        saveActiveHostId,
        loadSessionKey,
        saveSessionKey,
        deleteSessionKey,
    };
})(window);
