/* 全局状态：唯一数据源。
   其它模块只通过 setter 修改，禁止直接改写字段，避免"哪些地方在动状态"变成谜。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});

    // 客户端自己的版本号：与 src-tauri/tauri.conf.json 的 `version` 保持一致，
    // 浏览器预览没有构建产物可读，只能在这里写死一份。
    HD.VERSION = '4.0.4';

    // 界面品牌名恒为 HanDeck。中文名「涵涵轻控」只出现在安装包信息里
    // （exe 文件属性 / 安装器 / Android launcher 名称），不进界面文案。
    HD.APP_NAME = 'HanDeck';

    // 这台设备自己的名字：配对时随 PAIR_HELLO 上报，电脑端只用它做显示标签。
    // 身份永远是 device_id（UUID），同名不会互相顶替，只是列表里分不清谁是谁。
    const DEVICE_NAME_KEY = 'handeck_device_name';
    let deviceNameCache = null;

    function platformLabel() {
        const ua = (global.navigator && global.navigator.userAgent) || '';
        if (/iPhone/i.test(ua)) return 'iPhone';
        if (/iPad/i.test(ua)) return 'iPad';
        if (/Android/i.test(ua)) return 'Android';
        if (/Windows/i.test(ua)) return 'Windows';
        if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
        if (/Linux/i.test(ua)) return 'Linux';
        return HD.i18n ? HD.i18n.t('浏览器') : '浏览器';
    }

    /** 4 位短码：同一台设备只生成一次，存在本地，重启不变。 */
    function shortCode() {
        const bytes = new Uint8Array(2);
        if (global.crypto && global.crypto.getRandomValues) {
            global.crypto.getRandomValues(bytes);
        } else {
            bytes[0] = Math.floor(Math.random() * 256);
            bytes[1] = Math.floor(Math.random() * 256);
        }
        return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    }

    function rememberName(name) {
        deviceNameCache = name;
        try {
            localStorage.setItem(DEVICE_NAME_KEY, name);
        } catch (err) {
            /* 隐私模式写不进去也无所谓，本次运行内存里那份够用 */
        }
    }

    /** 同步取名字：Tauri 还没答复时也能立刻拿到一个能区分的标签。 */
    function deviceNameSync() {
        if (deviceNameCache) return deviceNameCache;
        let saved = '';
        try {
            saved = localStorage.getItem(DEVICE_NAME_KEY) || '';
        } catch (err) {
            saved = '';
        }
        if (!saved) saved = `${platformLabel()} · ${shortCode()}`;
        rememberName(saved);
        return saved;
    }

    /** 优先问原生拿真名（Android 型号 / iOS 设备名 / 桌面主机名），拿不到就用「平台 · 短码」。 */
    async function deviceName() {
        const core = global.__TAURI__ && global.__TAURI__.core;
        if (core && typeof core.invoke === 'function') {
            try {
                const native = await core.invoke('device_name');
                const text = String(native || '').trim();
                if (text) rememberName(text);
            } catch (err) {
                // 原生命令还没实现：安静退回到本地生成的短码名。
            }
        }
        return deviceNameSync();
    }

    HD.deviceName = deviceName;
    HD.deviceNameSync = deviceNameSync;

    const appState = {
        hosts: [],
        activeHostId: null,
        currentTab: 'trackpad',
        isDpadMode: false,
        // host.id → 该电脑的自定指令卡片。一台一份：切设备时列表跟着换，
        // 不会拿 A 机的卡片去发给 B 机（服务端只会回「没有配置该动作」）。
        orderListByHost: {},
    };

    const listeners = new Set();

    function emit(reason) {
        for (const listener of listeners) {
            try {
                listener(reason, appState);
            } catch (err) {
                console.error('[state] listener failed', err);
            }
        }
    }

    function on(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
    }

    /** `get()` 返回整个状态；`get('hosts')` 取单个字段（后者是为了避免调用方再拆一层）。
        `get('orderList')` 是给还没换成 getOrderList 的老调用兜一下：按当前主机取。 */
    function get(key) {
        if (typeof key === 'string') {
            if (key === 'orderList') return getOrderList(appState.activeHostId);
            return appState[key];
        }
        return appState;
    }

    function getActiveHost() {
        const active = appState.hosts.find((h) => h.id === appState.activeHostId);
        return active || orderedHosts()[0] || null;
    }

    function getHost(hostId) {
        return appState.hosts.find((h) => h.id === hostId) || null;
    }

    /** 按「在线优先 → 使用次数 → 最近使用 → 原序」返回副本，不改 appState.hosts 的存储顺序。 */
    function orderedHosts() {
        return appState.hosts
            .map((host, index) => ({ host, index }))
            .sort((a, b) => {
                const onlineDiff = (b.host.online ? 1 : 0) - (a.host.online ? 1 : 0);
                if (onlineDiff !== 0) return onlineDiff;
                const countDiff = (Number(b.host.useCount) || 0) - (Number(a.host.useCount) || 0);
                if (countDiff !== 0) return countDiff;
                const usedDiff = (Number(b.host.lastUsedAt) || 0) - (Number(a.host.lastUsedAt) || 0);
                if (usedDiff !== 0) return usedDiff;
                return a.index - b.index;
            })
            .map((item) => item.host);
    }

    function setHosts(hosts) {
        appState.hosts = Array.isArray(hosts) ? hosts : [];
        if (!appState.hosts.some((h) => h.id === appState.activeHostId)) {
            const first = orderedHosts()[0];
            appState.activeHostId = first ? first.id : null;
        }
        emit('hosts');
    }

    function addHost(host) {
        appState.hosts = appState.hosts.filter((h) => h.id !== host.id);
        appState.hosts.unshift(host);
        appState.activeHostId = host.id;
        persistActive(host.id);
        emit('hosts');
        return host;
    }

    function removeHost(hostId) {
        appState.hosts = appState.hosts.filter((h) => h.id !== hostId);
        if (appState.activeHostId === hostId) {
            const first = orderedHosts()[0];
            appState.activeHostId = first ? first.id : null;
            persistActive(appState.activeHostId);
        }
        emit('hosts');
    }

    function setActiveHost(hostId) {
        if (appState.activeHostId === hostId) return;
        appState.activeHostId = hostId;
        persistActive(hostId);
        emit('activeHost');
    }

    function persistActive(hostId) {
        if (HD.store && typeof HD.store.saveActiveHostId === 'function') {
            HD.store.saveActiveHostId(hostId).catch(() => {});
        }
    }

    function patchHost(hostId, patch) {
        const host = getHost(hostId);
        if (!host) return null;
        Object.assign(host, patch);
        emit('host');
        return host;
    }

    function patchHostState(hostId, patch) {
        const host = getHost(hostId);
        if (!host) return null;
        host.state = Object.assign({}, host.state, patch);
        emit('hostState');
        return host;
    }

    function setOrderList(hostId, items) {
        if (!hostId) return;
        appState.orderListByHost[hostId] = Array.isArray(items) ? items : [];
        emit('orderList');
    }

    function getOrderList(hostId) {
        if (!hostId) return [];
        return appState.orderListByHost[hostId] || [];
    }

    /** 设备被移除：它那份列表一起删，别在内存里留一台已经不存在的电脑。 */
    function forgetOrderList(hostId) {
        if (!hostId || !(hostId in appState.orderListByHost)) return;
        delete appState.orderListByHost[hostId];
        emit('orderList');
    }

    function setTab(tab) {
        appState.currentTab = tab === 'matrix' ? 'matrix' : 'trackpad';
        emit('tab');
    }

    function setDpadMode(flag) {
        appState.isDpadMode = !!flag;
        emit('dpad');
    }

    HD.state = {
        appState,
        on,
        emit,
        get,
        getActiveHost,
        getHost,
        orderedHosts,
        setHosts,
        addHost,
        removeHost,
        setActiveHost,
        patchHost,
        patchHostState,
        setOrderList,
        getOrderList,
        forgetOrderList,
        setTab,
        setDpadMode,
    };
})(window);
