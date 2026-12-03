/* 连接池：每条主机一条 WebSocket，负责鉴权握手、心跳、指数退避重连。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});

    /** 取译文。i18n 缺失时退回原文。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    const PING_INTERVAL_MS = 15000;
    const PONG_TIMEOUT_MS = 5000;
    const MAX_PONG_MISS = 2;
    const BACKOFF_BASE_MS = 1000;
    const BACKOFF_FACTOR = 1.5;
    const BACKOFF_MAX_MS = 15000;
    const AUTH_HMAC_MISMATCH = 1002;
    const DEVICE_NOT_PAIRED = 1003;
    const DEVICE_REVOKED = 1004;

    const sockets = new Map(); // hostId -> WebSocket
    const sessions = new Map(); // hostId -> { pingTimer, missCount, manualClose }

    function getSocket(hostId) {
        return sockets.get(hostId) || null;
    }

    function session(hostId) {
        if (!sessions.has(hostId)) {
            sessions.set(hostId, { pingTimer: null, missCount: 0, manualClose: false, retryTimer: null });
        }
        return sessions.get(hostId);
    }

    function isReady(hostId) {
        const host = HD.state.getHost(hostId);
        const ws = getSocket(hostId);
        return !!(host && host.online && ws && ws.readyState === WebSocket.OPEN);
    }

    function backoffDelay(attempt) {
        const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * Math.pow(BACKOFF_FACTOR, attempt));
        return base * (0.8 + 0.4 * Math.random());
    }

    function trace(event, data) {
        if (HD.ui && HD.ui.debug) HD.ui.debug.append('RX', Object.assign({ event }, data || {}));
    }

    async function connect(host, options) {
        const opts = options || {};
        if (!host) return;
        const current = getSocket(host.id);
        if (current && (current.readyState === WebSocket.OPEN || current.readyState === WebSocket.CONNECTING)) {
            if (!opts.force) return;
            try {
                current.close();
            } catch (err) {
                /* 忽略 */
            }
        }

        if (!host.sessionKey) {
            host.sessionKey = await HD.store.loadSessionKey(host.id);
        }
        if (!host.sessionKey) {
            trace('WS_NO_KEY', { host: host.name });
            HD.state.patchHost(host.id, { online: false, needsRepair: true });
            return;
        }

        const state = session(host.id);
        state.manualClose = false;
        if (state.retryTimer) {
            clearTimeout(state.retryTimer);
            state.retryTimer = null;
        }

        const url = `ws://${host.ip}/ws`;
        let ws;
        try {
            ws = new WebSocket(url);
        } catch (err) {
            trace('WS_CREATE_FAILED', { url, message: String((err && err.message) || err) });
            console.warn('[pool] 建立连接失败', err);
            scheduleReconnect(host);
            return;
        }
        trace('WS_CONNECT', { url });
        sockets.set(host.id, ws);
        HD.state.patchHost(host.id, { connectionState: 'connecting' });

        ws.addEventListener('open', () => {
            trace('WS_OPEN', { url });
            HD.state.patchHost(host.id, { connectionState: 'challenge_wait' });
        });

        ws.addEventListener('message', (event) => {
            let frame;
            try {
                frame = JSON.parse(event.data);
            } catch (err) {
                console.warn('[pool] 收到非 JSON 帧');
                return;
            }
            handleFrame(host, ws, frame);
        });

        ws.addEventListener('close', (event) => {
            trace('WS_CLOSED', { code: event.code, reason: event.reason, wasClean: event.wasClean });
            // 只有「当前这条」socket 的关闭才代表状态真的掉了。被服务端顶替的旧连接
            // 也会触发 close，若它也删 socket、清心跳、再排重连，就会把新连接一起带走，
            // 形成「越重连越断」的自激循环（实测每 8~17 秒掉一次）。
            if (sockets.get(host.id) !== ws) return;
            stopHeartbeat(host.id);
            sockets.delete(host.id);
            const wasOnline = !!HD.state.getHost(host.id)?.online;
            HD.state.patchHost(host.id, { online: false, connectionState: 'disconnected' });
            // 断线后状态条不能留着上一次的数字：那些值已经过期了，
            // 显示成 "--%" 比显示一个假数字诚实。
            HD.state.patchHostState(host.id, {
                cpu: null,
                mem: null,
                gpu: null,
                gpu_temp: null,
                cpu_temp: null,
            });
            if (wasOnline && HD.ui && HD.ui.hosts) {
                HD.ui.hosts.render();
                HD.ui.hosts.syncHeader();
            }
            if (!session(host.id).manualClose && !HD.state.getHost(host.id)?.needsRepair) {
                scheduleReconnect(host);
            }
        });

        ws.addEventListener('error', () => {
            // onclose 会随后触发，错误本身无需额外处理
        });
    }

    async function handleFrame(host, ws, frame) {
        const type = frame.event;

        if (type === 'AUTH_CHALLENGE') {
            HD.state.patchHost(host.id, { connectionState: 'auth_verifying' });
            const challenge = (frame.payload || {}).challenge;
            const payload = {
                device_id: host.id,
                hmac: await HD.auth.buildAuthResponse(host.sessionKey, challenge),
            };
            const ts = Date.now();
            const nonce = HD.auth.randomNonce(8);
            HD.protocol.sendRaw(ws, {
                type: 'AUTH_RESPONSE',
                payload,
                nonce,
                ts,
                sig: await HD.auth.computeSignature(host.sessionKey, 'AUTH_RESPONSE', payload, ts, nonce),
            });
            return;
        }

        if (type === 'AUTH_OK') {
            const payload = frame.payload || {};
            const serverVersion = payload.server_version || null;
            const serverName = String(payload.server_name || '').trim();
            // 电脑名永远以服务端为准：电脑上改名后手机连一次就跟着变。
            const nameChanged = !!serverName && serverName !== host.name;
            // 下面 patchHost 会就地改同一个对象，所以版本/名字的变化要提前算。
            const versionChanged = !!serverVersion && serverVersion !== host.version;
            HD.state.patchHost(host.id, {
                online: true,
                connectionState: 'ready',
                needsRepair: false,
                version: serverVersion,
                ...(nameChanged ? { name: serverName } : {}),
            });
            // 名字和版本号跟着主机一起存，下次打开 App 连上之前也能显示对。
            if (nameChanged || versionChanged) {
                HD.store.saveHosts(HD.state.get().hosts).catch(() => {});
            }
            if (HD.ui && HD.ui.hosts) {
                HD.ui.hosts.render();
                HD.ui.hosts.syncHeader();
            }
            if (HD.ui && HD.ui.sliders) HD.ui.sliders.syncFromState();
            // 真的连上了就把退避计数器清零：只在 scheduleReconnect 里自增的话，
            // 断过几次网之后退避就固化在 15 秒，之后每次重连都白等这么久。
            session(host.id).retryAttempt = 0;
            startHeartbeat(host.id);
            // 就绪后拉一次完整状态与指令列表
            HD.protocol
                .sendTo(host, 'GET_HW_STATE', {}, { expect: (f) => f.event === 'HW_STATE_SYNC', silent: true })
                .catch(() => {});
            HD.protocol
                .sendTo(host, 'GET_ORDERLIST', {}, { expect: (f) => f.event === 'ORDERLIST_PUSH', silent: true })
                .catch(() => {});
            if (HD.ui && HD.ui.toast) {
                const isActive = HD.state.getActiveHost()?.id === host.id;
                if (isActive) HD.ui.toast.show(t('已连接「{name}」', { name: host.name }), 'success');
            }
            return;
        }

        if (type === 'AUTH_FAIL') {
            const code = frame.code;
            if (code === DEVICE_NOT_PAIRED || code === DEVICE_REVOKED) {
                HD.state.patchHost(host.id, { online: false, needsRepair: true, connectionState: 'disconnected' });
                session(host.id).manualClose = true;
                if (HD.ui && HD.ui.toast) {
                    HD.ui.toast.show(t('这台电脑已解除授权，请重新配对'), 'warn');
                }
                if (HD.ui && HD.ui.hosts) HD.ui.hosts.render();
                return;
            }
            if (code === AUTH_HMAC_MISMATCH) {
                HD.state.patchHost(host.id, { online: false, needsRepair: true });
                session(host.id).manualClose = true;
                if (HD.ui && HD.ui.toast) HD.ui.toast.show(t('鉴权失败，会话密钥不一致，请重新配对'), 'warn');
                return;
            }
            return;
        }

        if (type === 'SERVER_CLOSING') {
            session(host.id).manualClose = true;
            HD.state.patchHost(host.id, { online: false, connectionState: 'disconnected' });
            if (HD.ui && HD.ui.toast) HD.ui.toast.show(t('电脑端已下线'), 'warn');
            if (HD.ui && HD.ui.hosts) HD.ui.hosts.render();
            return;
        }

        if (type === 'PONG') {
            // 只用来续命：之前每收到一次 PONG 就重算延迟并重建整条胶囊栏，
            // 相当于每个心跳周期白跑一次 DOM + lucide 全页扫描。延迟数字已经不上屏了。
            session(host.id).missCount = 0;
        }

        HD.protocol.dispatch(host.id, frame);
    }

    function startHeartbeat(hostId) {
        stopHeartbeat(hostId);
        const state = session(hostId);
        state.missCount = 0;
        state.pingTimer = setInterval(async () => {
            const host = HD.state.getHost(hostId);
            if (!host || !host.online) return;
            try {
                const pong = HD.protocol.waitFor(
                    hostId,
                    (f) => f.event === 'PONG',
                    PONG_TIMEOUT_MS
                );
                await HD.protocol.sendTo(host, 'PING', { client_ts: Date.now() }, { silent: true });
                await pong;
            } catch (err) {
                state.missCount += 1;
                if (state.missCount >= MAX_PONG_MISS) {
                    console.warn('[pool] 心跳连续丢失，主动断开重连', hostId);
                    const ws = getSocket(hostId);
                    if (ws) {
                        try {
                            ws.close();
                        } catch (closeErr) {
                            /* 忽略 */
                        }
                    }
                }
            }
        }, PING_INTERVAL_MS);
    }

    function stopHeartbeat(hostId) {
        const state = session(hostId);
        if (state.pingTimer) {
            clearInterval(state.pingTimer);
            state.pingTimer = null;
        }
    }

    function scheduleReconnect(host) {
        const hostId = host.id;
        const state = session(hostId);
        if (state.retryTimer || state.manualClose) return;
        if (HD.state.getHost(hostId)?.needsRepair) return;
        const attempt = state.retryAttempt || 0;
        const delay = backoffDelay(attempt);
        state.retryAttempt = attempt + 1;
        HD.state.patchHost(hostId, { connectionState: 'reconnecting' });
        state.retryTimer = setTimeout(() => {
            state.retryTimer = null;
            connect(HD.state.getHost(hostId));
        }, delay);
    }

    function disconnect(hostId) {
        const state = session(hostId);
        state.manualClose = true;
        if (state.retryTimer) {
            clearTimeout(state.retryTimer);
            state.retryTimer = null;
        }
        stopHeartbeat(hostId);
        const ws = getSocket(hostId);
        if (ws) {
            try {
                ws.close();
            } catch (err) {
                /* 忽略 */
            }
        }
        sockets.delete(hostId);
        HD.state.patchHost(hostId, { online: false, connectionState: 'disconnected' });
    }

    function reconnectNow(hostId) {
        const host = HD.state.getHost(hostId);
        if (!host) return;
        const state = session(hostId);
        state.retryAttempt = 0;
        state.missCount = 0;
        state.manualClose = false;
        if (state.retryTimer) {
            clearTimeout(state.retryTimer);
            state.retryTimer = null;
        }
        connect(host, { force: true });
    }

    /** App 从后台切回前台：重置退避并立即探测一次。 */
    function handleVisibility() {
        if (document.visibilityState !== 'visible') return;
        for (const host of HD.state.get().hosts) {
            if (host.online) continue;
            // 待重配的机器没有可用密钥，连多少次都是白打一轮鉴权失败，
            // 切回前台还要弹一条「请重新配对」来骚扰用户。
            if (host.needsRepair) continue;
            const state = session(host.id);
            state.retryAttempt = 0;
            reconnectNow(host.id);
        }
    }

    function bootstrap() {
        for (const host of HD.state.get().hosts) {
            if (host.sessionKey) connect(host);
        }
    }

    HD.pool = {
        getSocket,
        isReady,
        connect,
        disconnect,
        reconnectNow,
        handleVisibility,
        bootstrap,
    };
})(window);
