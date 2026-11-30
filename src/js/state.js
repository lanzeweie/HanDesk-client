/* 全局状态：唯一数据源。
   其它模块只通过 setter 修改，禁止直接改写字段，避免"哪些地方在动状态"变成谜。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});

    const appState = {
        hosts: [],
        activeHostId: null,
        currentTab: 'trackpad',
        isDpadMode: false,
        orderList: [],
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

    /** `get()` 返回整个状态；`get('hosts')` 取单个字段（后者是为了避免调用方再拆一层）。 */
    function get(key) {
        if (typeof key === 'string') return appState[key];
        return appState;
    }

    function getActiveHost() {
        const active = appState.hosts.find((h) => h.id === appState.activeHostId);
        return active || appState.hosts[0] || null;
    }

    function getHost(hostId) {
        return appState.hosts.find((h) => h.id === hostId) || null;
    }

    function setHosts(hosts) {
        appState.hosts = Array.isArray(hosts) ? hosts : [];
        if (!appState.hosts.some((h) => h.id === appState.activeHostId)) {
            appState.activeHostId = appState.hosts.length ? appState.hosts[0].id : null;
        }
        emit('hosts');
    }

    function addHost(host) {
        appState.hosts = appState.hosts.filter((h) => h.id !== host.id);
        appState.hosts.unshift(host);
        appState.activeHostId = host.id;
        emit('hosts');
        return host;
    }

    function removeHost(hostId) {
        appState.hosts = appState.hosts.filter((h) => h.id !== hostId);
        if (appState.activeHostId === hostId) {
            appState.activeHostId = appState.hosts.length ? appState.hosts[0].id : null;
        }
        emit('hosts');
    }

    function setActiveHost(hostId) {
        if (appState.activeHostId === hostId) return;
        appState.activeHostId = hostId;
        emit('activeHost');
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

    function setOrderList(items) {
        appState.orderList = Array.isArray(items) ? items : [];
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
        setHosts,
        addHost,
        removeHost,
        setActiveHost,
        patchHost,
        patchHostState,
        setOrderList,
        setTab,
        setDpadMode,
    };
})(window);
