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
                // 本轮是不是「拿 mDNS 候选地址试连」：试连失败不再重扫，免得原地打转。
                wasCandidate: false,
                // 服务端自己说「我要关了」：这是正常下线，不做重发现。
                serverClosing: false,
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
        state.serverClosing = false;
        // 候选地址只用于一次尝试：连上（并验签）才写回 host.ip，失败就丢掉。
        const target = String(opts.address || host.ip || '').trim();
        state.wasCandidate = !!opts.address;
        // 握手上下文只属于这一条连接：挑战值、nonce、候选地址都塞在闭包里，
        // 不走共享的 session —— 否则并发重连（force）会互相串台。
        const handshake = {
            candidate: opts.address ? target : null,
            challenge: '',
            nonce: '',
        };
        const url = `ws://${target}/ws`;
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
            handleFrame(host, ws, frame, handshake);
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

    async function handleFrame(host, ws, frame, handshake) {
        // 被顶替的旧连接迟到的帧一律丢掉：否则它能把新连接的状态改掉。
        if (sockets.get(host.id) !== ws) return;
        const type = frame.event;

        if (type === 'AUTH_CHALLENGE') {
            const payload = frame.payload || {};
            const challenge = payload.challenge;
            const serverId = String(payload.server_id || '');
            // 换地址的前提是「对面说得出的身份和记录一致」。它讲不出身份，
            // 就说明 mDNS 那条广告不足以信任，不能把凭据交给它。
            if (handshake.candidate && !serverId) {
                trace('WS_CANDIDATE_NO_ID', { host: host.name, address: handshake.candidate });
                teardown(host, ws);
                return;
            }
            // 旧 IP 被另一台（新版）HanDeck 占用：别把 device_id 和 HMAC 交给它。
            // 这一步只挡住诚实的同网段机器，挡不住复制 server_id 的冒牌主机——
            // 真正的门槛是 AUTH_OK 里的 server_hmac。
            if (host.serverId && serverId && host.serverId !== serverId) {
                trace('WS_WRONG_HOST', { host: host.name, expected: host.serverId, got: serverId });
                teardown(host, ws);
                return;
            }
            handshake.challenge = String(challenge || '');
            HD.state.patchHost(host.id, { connectionState: 'auth_verifying' });
            const authPayload = {
                device_id: host.id,
                hmac: await HD.auth.buildAuthResponse(host.sessionKey, challenge),
            };
            if (sockets.get(host.id) !== ws) return;
            const ts = Date.now();
            const nonce = HD.auth.randomNonce(8);
            handshake.nonce = nonce;
            const sig = await HD.auth.computeSignature(
                host.sessionKey,
                'AUTH_RESPONSE',
                authPayload,
                ts,
                nonce
            );
            if (sockets.get(host.id) !== ws) return;
            HD.protocol.sendRaw(ws, {
                type: 'AUTH_RESPONSE',
                payload: authPayload,
                nonce,
                ts,
                sig,
            });
            return;
        }

        if (type === 'AUTH_OK') {
            const payload = frame.payload || {};
            const proof = String(payload.server_hmac || '');
            const serverId = String(payload.server_id || '');

            // 带身份的 AUTH_OK 必须同时带证明（两者同版上线，缺一个就不正常）。
            if (serverId && !proof) {
                trace('WS_SERVER_ID_WITHOUT_PROOF', { host: host.name });
                teardown(host, ws);
                return;
            }
            // 换地址必须验签：没有证明的 AUTH_OK 一律不认，哪怕它自称在线。
            if (handshake.candidate && !proof) {
                trace('WS_CANDIDATE_NO_PROOF', { host: host.name, address: handshake.candidate });
                teardown(host, ws);
                return;
            }

            let verified = false;
            if (proof) {
                if (!handshake.challenge || !handshake.nonce) {
                    trace('WS_PROOF_WITHOUT_HANDSHAKE', { host: host.name });
                    teardown(host, ws);
                    return;
                }
                verified = await HD.auth.verifyServerAuth(
                    host.sessionKey,
                    `server:${handshake.challenge}:${handshake.nonce}`,
                    proof
                );
                if (sockets.get(host.id) !== ws) return;
                if (!verified) {
                    trace('WS_SERVER_PROOF_FAILED', { host: host.name });
                    teardown(host, ws);
                    return;
                }
            }

            // 记录里已经有身份，对面却报另一个：不是原来那台，断开去重发现。
            if (host.serverId && serverId && host.serverId !== serverId) {
                trace('WS_SERVER_ID_MISMATCH', { host: host.name, expected: host.serverId, got: serverId });
                teardown(host, ws);
                return;
            }

            const identity = serverIdentity(host, payload);
            // 身份回填只发生在「本地还没有 + 验签通过」；新地址同理，二者都不许凭空写。
            const nextServerId = !host.serverId && serverId && verified ? serverId : null;
            const nextIp =
                handshake.candidate && handshake.candidate !== host.ip && verified
                    ? handshake.candidate
                    : null;
            if (nextIp) trace('WS_REBIND', { host: host.name, from: host.ip, to: nextIp });
            HD.state.patchHost(host.id, {
                online: true,
                connectionState: 'ready',
                needsRepair: false,
                offlineAt: 0,
                version: identity.version,
                ...(identity.nameChanged ? { name: identity.name } : {}),
                ...(nextServerId ? { serverId: nextServerId } : {}),
                ...(nextIp ? { ip: nextIp } : {}),
            });
            session(host.id).wasCandidate = false;
            clearConnectTimer(host.id);
            touch(host.id);
            if (identity.nameChanged || identity.versionChanged || nextServerId || nextIp) {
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
            session(host.id).serverClosing = true;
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

    // 换 IP 后找回同一台电脑：单次扫描、按稳定标识认人、验签通过才改地址。
    // 冷却 + single-flight，绝不变成定时轮询（见文件头注释）。
    const REDISCOVER_COOLDOWN_MS = 30_000;
    const rediscoverAt = new Map(); // hostId -> 上次尝试时刻
    let scanPromise = null;

    function nativeCore() {
        const core = global.__TAURI__ && global.__TAURI__.core;
        return core && typeof core.invoke === 'function' ? core : null;
    }

    /** 多台电脑同时掉线只扫一次：扫一圈要好几秒，重复扫纯属浪费。 */
    function scanLanOnce() {
        if (scanPromise) return scanPromise;
        const core = nativeCore();
        if (!core) return Promise.resolve([]);
        try {
            scanPromise = core
                .invoke('scan_mdns')
                .catch(() => [])
                .then((found) => {
                    scanPromise = null;
                    return Array.isArray(found) ? found : [];
                });
        } catch (err) {
            console.warn('[pool] 局域网扫描不可用', err);
            scanPromise = null;
            return Promise.resolve([]);
        }
        return scanPromise;
    }

    /**
     * 同一台电脑可能同时挂着新旧两条 mDNS 广告（旧记录没收到 byebye），
     * 所以筛选条件里直接排掉旧地址，而不是取到第一条就放弃。
     */
    function rebindAddress(hostId, found) {
        const host = HD.state.getHost(hostId);
        if (!host || !host.serverId || host.online || host.needsRepair) return false;
        const match = found.find((item) => {
            if (!item || !item.ip || String(item.id || '') !== host.serverId) return false;
            const port = Number(item.port) || 0;
            return port > 0 && `${item.ip}:${port}` !== host.ip;
        });
        if (!match) return false;
        rebindTo(hostId, match.ip, Number(match.port));
        return true;
    }

    function rebindTo(hostId, ip, port) {
        const host = HD.state.getHost(hostId);
        if (!host || host.online || host.needsRepair) return;
        const address = `${ip}:${port}`;
        if (address === host.ip) return;
        trace('WS_REBIND_FOUND', { host: host.name, from: host.ip, to: address });
        connect(host, { address, force: true }).catch(() => {});
    }

    // ---- 网段兜底 ----
    // Windows 换 IP 后 zeroconf 重建的实例收不到组播查询（实测：重建前能扫到，
    // 重建后立刻扫不到），所以这台电脑的新地址不能只靠 mDNS 找。
    // 退而求其次：挨个握一遍同网段，谁报出同一个 server_id 就是它。
    const PROBE_TIMEOUT_MS = 600;
    const PROBE_CONCURRENCY = 32;

    /** 从 "192.168.0.7:5202" 拆出网段前缀与端口；不是 IPv4 就返回 null。 */
    function splitAddress(address) {
        const text = String(address || '');
        const idx = text.lastIndexOf(':');
        const ip = idx > 0 ? text.slice(0, idx) : text;
        const port = Number(idx > 0 ? text.slice(idx + 1) : 0) || 5202;
        const parts = ip.split('.');
        if (parts.length !== 4) return null;
        const valid = parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
        if (!valid) return null;
        return { prefix: `${parts[0]}.${parts[1]}.${parts[2]}.`, port };
    }

    /** 只读到 AUTH_CHALLENGE 就断开：这里只需要 server_id，不握完整的手。 */
    function probeHost(ip, port, expectedId) {
        return new Promise((resolve) => {
            let settled = false;
            let socket = null;
            let timer = null;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                try {
                    if (socket) socket.close();
                } catch (err) {
                    /* 忽略 */
                }
                resolve(value);
            };
            timer = setTimeout(() => finish(null), PROBE_TIMEOUT_MS);
            try {
                socket = new WebSocket(`ws://${ip}:${port}/ws`);
            } catch (err) {
                finish(null);
                return;
            }
            socket.addEventListener('message', (event) => {
                let frame;
                try {
                    frame = JSON.parse(event.data);
                } catch (err) {
                    return;
                }
                if (frame.event !== 'AUTH_CHALLENGE') return;
                const serverId = String((frame.payload || {}).server_id || '');
                finish(serverId && serverId === expectedId ? { ip, port } : null);
            });
            socket.addEventListener('error', () => finish(null));
            socket.addEventListener('close', () => finish(null));
        });
    }

    /**
     * 扫同网段 1~254，返回报出同一个 serverId 的那个地址。
     * 命中后置 found 让其余 worker 立即收手——通常头几个地址就能找到，
     * 没必要把剩下两百多个空地址各等满超时。
     */
    async function probeSubnet(hostId) {
        const host = HD.state.getHost(hostId);
        if (!host || !host.serverId || host.online || host.needsRepair) return null;
        const parts = splitAddress(host.ip);
        if (!parts) return null;
        const expectedId = host.serverId;
        let found = null;
        let next = 1;
        const workers = [];
        for (let i = 0; i < PROBE_CONCURRENCY; i += 1) {
            workers.push(
                (async () => {
                    while (!found && next <= 254) {
                        const ip = `${parts.prefix}${next}`;
                        next += 1;
                        if (`${ip}:${parts.port}` === host.ip) continue;
                        const hit = await probeHost(ip, parts.port, expectedId);
                        if (hit && !found) found = hit;
                    }
                })()
            );
        }
        await Promise.all(workers);
        if (!found) return null;
        // 扫的这几秒里状态可能变了：连上了、被撤销、或者记录被删掉。
        const latest = HD.state.getHost(hostId);
        if (!latest || latest.online || latest.needsRepair) return null;
        return found;
    }

    function rediscover(hostId) {
        const host = HD.state.getHost(hostId);
        if (!host || !host.serverId || host.online || host.needsRepair) return;
        // 浏览器预览没有扫描桥，别白白占掉冷却位。
        if (!nativeCore()) return;
        const last = rediscoverAt.get(hostId) || 0;
        if (Date.now() - last < REDISCOVER_COOLDOWN_MS) return;
        rediscoverAt.set(hostId, Date.now());
        // 先问 mDNS（几秒），问不到再挨个握手（同网段，最多再几秒）。
        scanLanOnce()
            .then((found) => {
                if (rebindAddress(hostId, found)) return null;
                return probeSubnet(hostId);
            })
            .then((hit) => {
                if (hit) rebindTo(hostId, hit.ip, hit.port);
            })
            .catch(() => {});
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
        const wasCandidate = state.wasCandidate;
        state.recoverOnFail = false;
        state.wasCandidate = false;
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
        // 旧地址失效（典型：笔记本换了 IP）：扫一次局域网，按 serverId 认回同一台。
        // 三种情况不扫：候选地址刚试过（避免原地打转）、服务端自己下线、已经需要重配。
        // 回到前台那条补连已经发起时也不扫——它还在打旧地址，这时候扫出来的新地址
        // 会被 CONNECTING 状态挡回去，白烧一次冷却。
        if (!state.serverClosing && !wasCandidate && !shouldRecover) rediscover(host.id);
    }

    function disconnect(hostId) {
        const state = session(hostId);
        state.manualAttempt = false;
        state.recoverOnFail = false;
        state.wasCandidate = false;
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
        // 用户显式重试：清掉冷却，否则他刚点完就被 30 秒门槛挡在外面。
        rediscoverAt.delete(hostId);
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
