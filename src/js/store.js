/* 持久化：Tauri 壳走原生原子落盘（handeck.json + 备份），浏览器调试期降级 localStorage。
   原生侧整份快照读写；主机列表、会话密钥、上次选中的设备共用一条写队列，按发起顺序落盘。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});

    const HOSTS_KEY = 'hosts';
    const ACTIVE_KEY = 'activeHostId';
    const SESSION_PREFIX = 'sessionKey:';
    const LS_KEY = 'handeck_state_v1';

    let nativeData = null;
    let nativeLoading = null;

    /** Tauri 外壳的原生桥；浏览器预览里是 null。 */
    function nativeCore() {
        const core = global.__TAURI__ && global.__TAURI__.core;
        return core && typeof core.invoke === 'function' ? core : null;
    }

    function readLocal() {
        try {
            const parsed = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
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

    /**
     * 旧版本曾在原生存储不可用时把整份数据写进 localStorage。
     * 只有原生文件里根本没有主机列表时才接管，避免把用户主动删空后的陈旧备份复活。
     */
    function migrateLegacyLocal(core, data) {
        if (Array.isArray(data[HOSTS_KEY])) return Promise.resolve(data);
        const local = readLocal();
        const hosts = Array.isArray(local.hosts)
            ? local.hosts.filter((host) => host && typeof host === 'object')
            : [];
        if (!hosts.length) return Promise.resolve(data);

        data[HOSTS_KEY] = hosts;
        if (local.keys && typeof local.keys === 'object' && !Array.isArray(local.keys)) {
            const ids = new Set(hosts.map((host) => host.id).filter(Boolean));
            for (const id of ids) {
                const key = local.keys[id];
                if (typeof key === 'string' && key) data[SESSION_PREFIX + id] = key;
            }
        }
        if (typeof local.activeHostId === 'string' && local.activeHostId) {
            data[ACTIVE_KEY] = local.activeHostId;
        }
        return core
            .invoke('storage_save', { data })
            .then(() => {
                // 已经安全落进原生存储：旧版滞留的 localStorage 孤岛撤销，避免以后再被旧数据干扰。
                try {
                    localStorage.removeItem(LS_KEY);
                } catch (err) {
                    /* 清理失败不影响已成功的迁移 */
                }
                return data;
            })
            .catch((err) => {
                console.warn('[store] 迁移 localStorage 旧数据失败', err);
                return data;
            });
    }

    /** 原生存储进程内只读一次盘；读失败不缓存空结果，更不能当成「没有配对过」。 */
    function loadNative() {
        const core = nativeCore();
        if (!core) return Promise.resolve(null);
        if (nativeData) return Promise.resolve(nativeData);
        if (!nativeLoading) {
            nativeLoading = core
                .invoke('storage_load')
                .then((loaded) => {
                    const data =
                        loaded && typeof loaded === 'object' && !Array.isArray(loaded) ? loaded : {};
                    return migrateLegacyLocal(core, data);
                })
                .then((ready) => {
                    nativeData = ready;
                    return ready;
                })
                .catch((err) => {
                    nativeLoading = null;
                    throw err;
                });
        }
        return nativeLoading;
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

    /** 在快照副本上改动，落盘成功才替换内存缓存；写盘失败时内存与磁盘保持一致。 */
    async function commitNative(core, mutate) {
        const next = Object.assign({}, await loadNative());
        mutate(next);
        try {
            await core.invoke('storage_save', { data: next });
        } catch (err) {
            console.warn('[store] 写入本地数据失败', err);
            throw err;
        }
        nativeData = next;
    }

    // 串行化整份快照落盘：并发调用按发起顺序排队写，避免旧快照反过来覆盖新状态。
    let writeQueue = Promise.resolve();

    function enqueueWrite(task) {
        const run = writeQueue.then(task);
        // 队列尾巴吞掉异常避免后续写入卡死，返回给调用方的 run 照常向上抛错。
        writeQueue = run.catch(() => {});
        return run;
    }

    async function loadHosts() {
        const core = nativeCore();
        if (core) {
            try {
                const data = await loadNative();
                return Array.isArray(data[HOSTS_KEY]) ? data[HOSTS_KEY] : [];
            } catch (err) {
                console.warn('[store] 读取主机列表失败', err);
                return [];
            }
        }
        const local = readLocal();
        return Array.isArray(local.hosts) ? local.hosts : [];
    }

    async function saveHosts(hosts) {
        const payload = hosts.map(stripRuntimeFields);
        return enqueueWrite(async () => {
            const core = nativeCore();
            if (core) {
                await commitNative(core, (data) => {
                    data[HOSTS_KEY] = payload;
                });
                return;
            }
            const local = readLocal();
            local.hosts = payload;
            writeLocal(local);
        });
    }

    async function loadSessionKey(deviceId) {
        const core = nativeCore();
        if (core) {
            try {
                const data = await loadNative();
                const key = data[SESSION_PREFIX + deviceId];
                return typeof key === 'string' && key ? key : null;
            } catch (err) {
                console.warn('[store] 读取会话密钥失败', err);
                return null;
            }
        }
        const local = readLocal();
        return (local.keys && local.keys[deviceId]) || null;
    }

    async function saveSessionKey(deviceId, sessionKey) {
        return enqueueWrite(async () => {
            const core = nativeCore();
            if (core) {
                await commitNative(core, (data) => {
                    data[SESSION_PREFIX + deviceId] = sessionKey;
                });
                return;
            }
            const local = readLocal();
            local.keys = local.keys || {};
            local.keys[deviceId] = sessionKey;
            writeLocal(local);
        });
    }

    async function deleteSessionKey(deviceId) {
        return enqueueWrite(async () => {
            const core = nativeCore();
            if (core) {
                await commitNative(core, (data) => {
                    delete data[SESSION_PREFIX + deviceId];
                });
                return;
            }
            const local = readLocal();
            if (local.keys) delete local.keys[deviceId];
            writeLocal(local);
        });
    }

    async function loadActiveHostId() {
        const core = nativeCore();
        if (core) {
            try {
                const data = await loadNative();
                const id = data[ACTIVE_KEY];
                return id ? String(id) : null;
            } catch (err) {
                console.warn('[store] 读取上次选中的设备失败', err);
                return null;
            }
        }
        const local = readLocal();
        return typeof local.activeHostId === 'string' ? local.activeHostId : null;
    }

    async function saveActiveHostId(hostId) {
        const id = hostId ? String(hostId) : '';
        return enqueueWrite(async () => {
            const core = nativeCore();
            if (core) {
                await commitNative(core, (data) => {
                    data[ACTIVE_KEY] = id;
                });
                return;
            }
            const local = readLocal();
            local.activeHostId = id;
            writeLocal(local);
        });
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
