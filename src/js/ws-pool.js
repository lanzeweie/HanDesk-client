/* 连接池：每条主机一条 WebSocket，负责鉴权握手与心跳。
   断了不排定时重连：掉线后由界面弹出「当前设备未连接」供手动点「立即连接」，
   只在回到前台或网络恢复时补一次（离线设备直接试连，假在线探活判死后顺手补连一次）。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});

    /** 取译文。i18n 缺失时退回原文。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    // 掉线要在 5 秒内被发现：2 秒一枪 PING、1.2 秒不回算丢、连续丢两次 ≈ 4 秒判定。
    // 局域网里一次 PING 只有几十字节，2 秒一次的代价远小于「界面假装在线」。
    const PING_INTERVAL_MS = 2000;
    const PONG_TIMEOUT_MS = 1200;
    const MAX_PONG_MISS = 2;
    // 建连到鉴权完成的总预算。电脑睡眠/关机时 TCP 连接可能既不成功也不报错，
    // 没有这个看门狗，用户点完「立即连接」就只能对着转圈干等。
    const CONNECT_TIMEOUT_MS = 6000;
    const AUTH_HMAC_MISMATCH = 1002;
    const DEVICE_NOT_PAIRED = 1003;
    const DEVICE_REVOKED = 1004;

    const sockets = new Map(); // hostId -> WebSocket
    const sessions = new Map(); // hostId -> 每条主机的连接会话（见下方 session()）

    function getSocket(hostId) {
        return sockets.get(hostId) || null;
    }

    function session(hostId) {
        if (!sessions.has(hostId)) {
            sessions.set(hostId, {
                pingTimer: null,
                missCount: 0,
                connectTimer: null,
                // 最后一次收到帧的时刻：这是「这台电脑还活着」唯一可信的证据。
                // 掉线时刻按它算，不能按「发现掉线」的时刻算。
                lastSeenAt: 0,
                // 同一时刻只允许一枪心跳在飞，否则两条等待者会抢同一个 PONG。
                pinging: false,
                // 这一次是用户自己点的「立即连接」：失败要当场告诉他，不能静默。
                manualAttempt: false,
                // 仅由回到前台/网络恢复触发的验活置位：本轮判死后补连一次，用完即清。
                recoverOnFail: false,
            });
        }
        return sessions.get(hostId);
    }

    /** 记一次存活证据。收到任何帧都算，PONG 只是其中最准时的一种。 */
    function touch(hostId) {
        session(hostId).lastSeenAt = Date.now();
    }

    function clearConnectTimer(hostId) {
        const state = session(hostId);
        if (state.connectTimer) {
            clearTimeout(state.connectTimer);
            state.connectTimer = null;
        }
    }

    function isReady(hostId) {
        const host = HD.state.getHost(hostId);
        const ws = getSocket(hostId);
        return !!(host && host.online && ws && ws.readyState === WebSocket.OPEN);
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
            session(host.id).manualAttempt = false;
            HD.state.patchHost(host.id, { online: false, needsRepair: true });
            return;
        }

        const state = session(host.id);
        const url = `ws://${host.ip}/ws`;
        let ws;
        try {
            ws = new WebSocket(url);
        } catch (err) {
            trace('WS_CREATE_FAILED', { url, message: String((err && err.message) || err) });
            console.warn('[pool] 建立连接失败', err);
            teardown(host, null);
            return;
        }
        trace('WS_CONNECT', { url });
        sockets.set(host.id, ws);
        HD.state.patchHost(host.id, { connectionState: 'connecting' });
        // 建连 + 鉴权一起看：open 了但拿不到 AUTH_OK 同样是死连接。
        clearConnectTimer(host.id);
        state.connectTimer = setTimeout(() => {
            if (sockets.get(host.id) !== ws) return;
            if (HD.state.getHost(host.id)?.online) return;
            trace('WS_CONNECT_TIMEOUT', { url });
            console.warn('[pool] 建连超时，放弃这条连接', url);
            teardown(host, ws);
        }, CONNECT_TIMEOUT_MS);

        ws.addEventListener('open', () => {
            trace('WS_OPEN', { url });
            HD.state.patchHost(host.id, { connectionState: 'challenge_wait' });
        });

        ws.addEventListener('message', (event) => {
            touch(host.id);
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
            teardown(host, ws);
        });

        ws.addEventListener('error', () => {
            // onclose 会随后触发，错误本身无需额外处理
        });
    }

    /** 电脑名与版本以服务端为准：AUTH_OK 与 SERVER_INFO 共用同一套比对。 */
    function serverIdentity(host, payload) {
        const version = payload.server_version || null;
        const name = String(payload.server_name || '').trim();
        // patchHost 会就地改同一个对象，所以变化必须在 patch 之前算出来。
        return {
            version,
            name,
            versionChanged: !!version && version !== host.version,
            nameChanged: !!name && name !== host.name,
        };
    }

    /** 电脑改名 / 升级版本后对齐本地记录，并让顶栏当场跟着变。 */
    function applyServerIdentity(host, identity) {
        if (!identity.nameChanged && !identity.versionChanged) return;
        HD.state.patchHost(host.id, {
            ...(identity.versionChanged ? { version: identity.version } : {}),
            ...(identity.nameChanged ? { name: identity.name } : {}),
        });
        // 名字和版本号跟着主机一起存，下次打开 App 连上之前也能显示对。
        HD.store.saveHosts(HD.state.get().hosts).catch(() => {});
        if (HD.ui && HD.ui.hosts) {
            HD.ui.hosts.render();
            HD.ui.hosts.syncHeader();
        }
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
            const identity = serverIdentity(host, frame.payload || {});
            HD.state.patchHost(host.id, {
                online: true,
                connectionState: 'ready',
                needsRepair: false,
                offlineAt: 0,
                version: identity.version,
                ...(identity.nameChanged ? { name: identity.name } : {}),
            });
            clearConnectTimer(host.id);
            touch(host.id);
            if (identity.nameChanged || identity.versionChanged) {
                HD.store.saveHosts(HD.state.get().hosts).catch(() => {});
            }
            if (HD.ui && HD.ui.hosts) {
                HD.ui.hosts.render();
                HD.ui.hosts.syncHeader();
            }
            if (HD.ui && HD.ui.sliders) HD.ui.sliders.syncFromState();
            session(host.id).manualAttempt = false;
            session(host.id).recoverOnFail = false;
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

        if (type === 'SERVER_INFO') {
            // 电脑上改了名：连接不动，顶栏当场跟着变，不用等重连。
            applyServerIdentity(host, serverIdentity(host, frame.payload || {}));
            return;
        }

        if (type === 'AUTH_FAIL') {
            session(host.id).recoverOnFail = false;
            const code = frame.code;
            if (code === DEVICE_NOT_PAIRED || code === DEVICE_REVOKED) {
                HD.state.patchHost(host.id, { online: false, needsRepair: true, connectionState: 'disconnected' });
                if (HD.ui && HD.ui.toast) {
                    HD.ui.toast.show(t('这台电脑已解除授权，请重新配对'), 'warn');
                }
                if (HD.ui && HD.ui.hosts) HD.ui.hosts.render();
                return;
            }
            if (code === AUTH_HMAC_MISMATCH) {
                HD.state.patchHost(host.id, { online: false, needsRepair: true });
                if (HD.ui && HD.ui.toast) HD.ui.toast.show(t('鉴权失败，会话密钥不一致，请重新配对'), 'warn');
                return;
            }
            return;
        }

        if (type === 'SERVER_CLOSING') {
            // 电脑端托盘退出了：标离线，提示用户，等他手动再连。
            session(host.id).recoverOnFail = false;
            HD.state.patchHost(host.id, {
                online: false,
                connectionState: 'disconnected',
                offlineAt: session(host.id).lastSeenAt || Date.now(),
            });
            if (HD.ui && HD.ui.toast) HD.ui.toast.show(t('电脑端已下线'), 'warn');
            if (HD.ui && HD.ui.hosts) {
                HD.ui.hosts.render();
                HD.ui.hosts.syncHeader();
            }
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
        state.pingTimer = setInterval(() => pingOnce(hostId), PING_INTERVAL_MS);
    }

    /**
     * 打一枪心跳。同一台电脑同时只允许一枪在飞：两条等待者会抢同一个 PONG，
     * 先到的那条结算，另一条必然超时——白白多算一次丢包。
     *
     * `strict` 是给「回到前台立即验活」用的：那一枪是刻意打的，
     * 没回就当场判死，不用再等下一个心跳周期凑够两次。
     */
    async function pingOnce(hostId, strict) {
        const host = HD.state.getHost(hostId);
        if (!host) return;
        const state = session(hostId);
        if (state.pinging) return;
        const ws = getSocket(hostId);
        if (!ws || ws.readyState !== WebSocket.OPEN) {
            teardown(host, ws);
            return;
        }
        state.pinging = true;
        try {
            const pong = HD.protocol.waitFor(hostId, (f) => f.event === 'PONG', PONG_TIMEOUT_MS);
            // 发送失败时这条等待者就没人 await 了，先挂一个空 catch，
            // 免得超时后变成一条没人处理的拒绝。
            pong.catch(() => {});
            await HD.protocol.sendTo(host, 'PING', { client_ts: Date.now() }, { silent: true });
            await pong;
            state.missCount = 0;
            state.recoverOnFail = false;
        } catch (err) {
            state.missCount += 1;
            if (strict || state.recoverOnFail || state.missCount >= MAX_PONG_MISS) {
                console.warn('[pool] 收不到 PONG，判定掉线', hostId);
                teardown(host, ws);
            }
        } finally {
            state.pinging = false;
        }
    }

    function stopHeartbeat(hostId) {
        const state = session(hostId);
        if (state.pingTimer) {
            clearInterval(state.pingTimer);
            state.pingTimer = null;
        }
    }

    /**
     * 一条连接作废：清心跳/看门狗、踢出池子、标离线。
     * close 事件、心跳丢包、建连超时三个来源都走这里，收尾只有一条路径。
     *
     * 这里**不排定时重连**：断了就是断了，界面弹「当前设备未连接」等用户点「立即连接」，
     * 只在回到前台或网络恢复时补一次，绝不每几秒自己爬起来轮询。
     *
     * 被服务端顶替的旧连接也会触发 close，若它也删 socket、清心跳，
     * 会把新连接一起带走（实测每 8~17 秒掉一次），所以必须认准「当前这条」。
     */
    function teardown(host, ws) {
        const current = sockets.get(host.id);
        if (ws && current !== ws) return;
        const state = session(host.id);
        const shouldRecover = state.recoverOnFail;
        state.recoverOnFail = false;
        clearConnectTimer(host.id);
        stopHeartbeat(host.id);
        sockets.delete(host.id);
        const stale = ws || current;
        if (stale) {
            try {
                stale.close();
            } catch (err) {
                /* 已经废了的连接，关不上也无所谓 */
            }
        }
        // 胶囊上的字只在真的换挡时才重画：重试早就停了，这里是每次掉线唯一的一次。
        const before = HD.state.getHost(host.id) || {};
        const labelChanged = !!before.online || before.connectionState !== 'disconnected';
        // 掉线时刻按「最后一次收到帧」算：检测本身要花两三秒，拿发现时刻当起点会让提示晚一拍。
        // 本来就没连上的机器（例如用户点了「立即连接」又失败）沿用原来的时刻，
        // 否则每点一次就重新等 5 秒，提示卡片会莫名其妙消失一阵。
        const offlineAt = before.online
            ? state.lastSeenAt || Date.now()
            : Number(before.offlineAt) || Date.now();
        HD.state.patchHost(host.id, {
            online: false,
            connectionState: 'disconnected',
            offlineAt,
        });
        // 断线后状态条不能留着上一次的数字：那些值已经过期了，
        // 显示成 "--%" 比显示一个假数字诚实。
        HD.state.patchHostState(host.id, {
            cpu: null,
            mem: null,
            gpu: null,
            gpu_temp: null,
            cpu_temp: null,
        });
        if (HD.ui && HD.ui.hosts) {
            if (labelChanged) HD.ui.hosts.render();
            HD.ui.hosts.syncHeader();
        }
        // 用户自己点的连接没连上，要当场说一声；后台检测到的掉线只走提示卡片。
        if (state.manualAttempt) {
            state.manualAttempt = false;
            if (HD.ui && HD.ui.toast) {
                HD.ui.toast.show(t('连不上「{name}」，确认电脑端在运行', { name: host.name }), 'warn');
            }
        }
        // 只在回到前台或网络恢复时补一次：假在线的半开连接本轮探活判死后顺手重连。
        if (shouldRecover) {
            const latest = HD.state.getHost(host.id);
            if (latest && latest.sessionKey && !latest.needsRepair) {
                connect(latest);
            }
        }
    }

    function disconnect(hostId) {
        const state = session(hostId);
        state.manualAttempt = false;
        state.recoverOnFail = false;
        clearConnectTimer(hostId);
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

    /** 用户点「立即连接」：只连这一次，连不上就停下等人。 */
    function reconnectNow(hostId) {
        const host = HD.state.getHost(hostId);
        if (!host) return;
        const state = session(hostId);
        state.missCount = 0;
        state.manualAttempt = true;
        state.recoverOnFail = false;
        connect(host, { force: true });
    }

    /**
     * 验一次活：只查「自称在线」的机器，不负责重连。
     * 不能只看 online——TCP 半开时浏览器可能几分钟都不报 close，
     * 界面上还是绿的，实际早死了。
     */
    function probe(hostId) {
        const host = HD.state.getHost(hostId);
        if (!host || !host.online) return;
        const ws = getSocket(hostId);
        if (!ws || ws.readyState !== WebSocket.OPEN) {
            teardown(host, ws);
            return;
        }
        pingOnce(hostId, true);
    }

    /** 回到前台或网络恢复：在线的验一次活（判死后补连一次），离线且有密钥的顺手重连一次（失败不弹提示）。 */
    function handleVisibility() {
        if (document.visibilityState !== 'visible') return;
        for (const host of HD.state.orderedHosts()) {
            if (host.online) {
                if (host.sessionKey && !host.needsRepair) {
                    session(host.id).recoverOnFail = true;
                }
                probe(host.id);
            } else if (host.sessionKey && !host.needsRepair) {
                connect(host);
            }
        }
    }

    function bootstrap() {
        for (const host of HD.state.orderedHosts()) {
            if (host.sessionKey) connect(host);
        }
    }

    HD.pool = {
        getSocket,
        isReady,
        connect,
        disconnect,
        reconnectNow,
        probe,
        handleVisibility,
        bootstrap,
    };
})(window);
