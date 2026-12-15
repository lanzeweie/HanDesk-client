/* 连接池：每条主机一条 WebSocket，负责鉴权握手与心跳。
   掉线不排定时重连，但「回到前台」是一次有上限的恢复链：
   先问一句还活着吗（800ms）→ 活着就原地复用 → 不活就重建（4000ms）
   → 再不行才去局域网找它换了什么地址。整条链走完才承认离线。
   界面只在真正落定之后才变成「离线」，中间最多一个「连接中」。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});

    /** 取译文。i18n 缺失时退回原文。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    // 前台心跳：2 秒一枪 PING、1.2 秒不回算丢、连丢两次 ≈ 4 秒判定。
    // 局域网里一次 PING 只有几十字节，2 秒一次的代价远小于「界面假装在线」。
    const PING_INTERVAL_MS = 2000;
    const PONG_TIMEOUT_MS = 1200;
    const MAX_PONG_MISS = 2;
    // 手动点「立即连接」的建连预算。电脑睡眠/关机时 TCP 连接可能既不成功也不报错，
    // 没有这个看门狗，用户点完「立即连接」就只能对着转圈干等。
    const CONNECT_TIMEOUT_MS = 6000;
    // 回到前台先探活。500ms 是局域网 RTT（5~20ms）的二十多倍余量，足够覆盖
    // WebView 恢复主线程 + Wi-Fi 从省电模式唤醒；回不来就直接重建，不再多等。
    const ALIVE_TIMEOUT_MS = 500;
    // 「刚才还活着」那一档的建连预算：覆盖 TCP SYN 的 0s / 1s / 3s 三次重发。
    const LIVE_DIAL_TIMEOUT_MS = 3500;
    // 「已经确认离线」那一档只发一次轻单播：0s / 1s 两次 SYN，不等第三次。
    // 电脑真关着的时候，这样收手就是两个 60 字节的包，不值得为它再算四秒。
    const OFFLINE_DIAL_TIMEOUT_MS = 2500;
    // 切回前台时 visibilitychange / pageshow / online 会连着来，只认第一次。
    const RESUME_DEBOUNCE_MS = 150;
    // Android 刚醒网时首连常在几十毫秒内报 1006：等一会儿补一次。
    const QUICK_RETRY_DELAY_MS = 600;
    // 服务端 keepalive 是 180s + 30s：超过这个时长一帧都没收到，
    // 说明对面必然已经单方面踢了这条连接，探活那一枪都省了。
    const SERVER_KEEPALIVE_MS = 210_000;
    const AUTH_HMAC_MISMATCH = 1002;
    const DEVICE_NOT_PAIRED = 1003;
    const DEVICE_REVOKED = 1004;

    // connectionState 的取值与含义：
    //   connecting / challenge_wait / auth_verifying —— 正在建连与握手
    //   ready        —— 已鉴权，可收发控制帧
    //   background   —— App 在后台：心跳与恢复链都停了，连接本身没动
    //   recovering   —— 回到前台后的恢复链窗口（探活/重建），尚未重新 AUTH_OK
    //   disconnected —— 已确认离线，等人点「立即连接」
    // host.online 只表示「上一次确认过的可达结论」：ready 置 true、disconnected 置 false，
    // background / recovering 保持原值 —— 后台时连接是否还活着是未知，不是 false。
    const sockets = new Map(); // hostId -> WebSocket
    const sessions = new Map(); // hostId -> 每条主机的连接会话（见下方 session()）
    // focus 事件已说明页面回到前台，但部分 Android WebView 的 visibilityState 仍报 hidden。
    let focusActive = false;
    let lastVisible = document.visibilityState === 'visible';

    function isBackground() {
        return document.visibilityState === 'hidden' && !focusActive;
    }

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
                // 探活那另外一枪：和心跳分开上锁，两者会并发，共用一把锁只会互相踩掉。
                probing: false,
                // 这一次是用户自己点的「立即连接」：失败要当场告诉他，不能静默。
                manualAttempt: false,
                // 本轮是不是「拿 mDNS 候选地址试连」：试连失败不再重扫，免得原地打转。
                wasCandidate: false,
                // 服务端自己说「我要关了」：这是正常下线，不做重发现。
                serverClosing: false,
                // 恢复链的版本号：进后台、重新开始恢复都会递增，用来作废过期的异步回调。
                recoveryEpoch: 0,
                // 当前恢复阶段：'probe' / 'dial' / 'rediscover' / null。
                phase: null,
                // 这一次恢复是否已经用过「刚醒网」的那一次轻重试。
                fastFailRetried: false,
                retryTimer: null,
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

    function clearRecoveryTimers(hostId) {
        const state = session(hostId);
        if (state.retryTimer) {
            clearTimeout(state.retryTimer);
            state.retryTimer = null;
        }
        state.phase = null;
    }

    /** 只有「已鉴权且 socket 还开着」才算可用：握手窗口里 ws 也是 OPEN，不能拿它当就绪。 */
    function isReady(hostId) {
        const host = HD.state.getHost(hostId);
        const ws = getSocket(hostId);
        return !!(host && host.connectionState === 'ready' && ws && ws.readyState === WebSocket.OPEN);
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
            const state = session(host.id);
            state.manualAttempt = false;
            HD.state.patchHost(host.id, { online: false, needsRepair: true, connectionState: 'disconnected' });
            if (HD.ui && HD.ui.hosts) {
                HD.ui.hosts.render();
                HD.ui.hosts.syncHeader();
            }
            return;
        }

        const state = session(host.id);
        // 换一条新连接：旧心跳定时器必须先停，否则它下一拍会拿着新 socket
        // 去打一枪，然后把还没建好的连接判死。
        stopHeartbeat(host.id);
        // serverClosing 不在这里清：「电脑端要关了」这条事实得留到真的重新握手成功
        // （AUTH_OK）才算翻篇，否则它刚说完下线，手机又去折腾一轮重试。
        // 候选地址只用于一次尝试：连上（并验签）才写回 host.ip，失败就丢掉。
        const target = String(opts.address || host.ip || '').trim();
        state.wasCandidate = !!opts.address;
        // 握手上下文只属于这一条连接：挑战值、nonce、候选地址都塞在闭包里，
        // 不走共享的 session —— 否则并发重连（force）会互相串台。
        const handshake = {
            candidate: opts.address ? target : null,
            challenge: '',
            nonce: '',
            // 握手层的失败也要知道这次是不是恢复链发起的：是的话还得继续找，
            // 不能一遇到 AUTH 层拒绝就直接判离线。
            recovering: !!opts.recovering,
            // 「从已离线状态补连」那一档：失败就收手，不做醒网重试、不再找地址。
            offline: !!opts.offline,
            // 这条连接有没有真正走到 AUTH_OK。established 之后掉线属于「真掉线」，
            // 必须走 teardown 的统一收尾；否则会带着这次 connect 的 opts 误进恢复链。
            established: false,
            // 静默建连：connect 自己不改界面状态，由调用方决定在线恢复占住 recovering，
            // 还是离线补连保持 disconnected；只有 AUTH_OK 才切到 ready。
            quiet: !!opts.quiet,
        };
        const url = `ws://${target}/ws`;
        const startedAt = Date.now();
        let ws;
        try {
            ws = new WebSocket(url);
        } catch (err) {
            trace('WS_CREATE_FAILED', { url, message: String((err && err.message) || err) });
            console.warn('[pool] 建立连接失败', err);
            dialFailed(host, null, opts, startedAt);
            return;
        }
        trace('WS_CONNECT', { url });
        sockets.set(host.id, ws);
        // quiet：静默补连不把界面切到「连接中」，免得离线卡片或在线胶囊白闪一次。
        if (!opts.quiet) {
            HD.state.patchHost(host.id, { connectionState: 'connecting' });
            if (HD.ui && HD.ui.hosts) {
                HD.ui.hosts.syncHostStatus(host.id);
                HD.ui.hosts.syncHeader();
            }
        }
        // 建连 + 鉴权一起看：open 了但拿不到 AUTH_OK 同样是死连接。
        clearConnectTimer(host.id);
        const dialTimeout = Number(opts.timeout) > 0 ? Number(opts.timeout) : CONNECT_TIMEOUT_MS;
        state.connectTimer = setTimeout(() => {
            if (sockets.get(host.id) !== ws) return;
            // 这里必须问状态机，不能问 online —— 后台/恢复期 online 还保持着 true。
            if (isReady(host.id)) return;
            trace('WS_CONNECT_TIMEOUT', { url });
            console.warn('[pool] 建连超时，放弃这条连接', url);
            dialFailed(host, ws, opts, startedAt);
        }, dialTimeout);

        ws.addEventListener('open', () => {
            trace('WS_OPEN', { url });
            if (!handshake.quiet) HD.state.patchHost(host.id, { connectionState: 'challenge_wait' });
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
            const latest = HD.state.getHost(host.id);
            // 这条连接已经建成过了：现在是「本来就通的连接断了」，
            // 走 teardown 的统一收尾（含前台就地补一次恢复）。
            if (handshake.established) {
                if (latest && (latest.connectionState === 'background' || latest.connectionState === 'recovering')) {
                    // 后台期间被判死：不留痕，回前台直接重建就行。
                    // 恢复链探活期间旧连接被对端关掉：让探活自己失败后进入重建，
                    // 不能从这里落离线把正在进行的恢复踹死。
                    if (sockets.get(host.id) === ws) {
                        sockets.delete(host.id);
                        stopHeartbeat(host.id);
                    }
                    return;
                }
                teardown(host, ws);
                return;
            }
            // 尚未建成的新连接（包括静默恢复链）失败：必须交回 dialFailed，
            // 不能因为主机还显示 background/recovering 就被静默吞掉。
            dialFailed(host, ws, opts, startedAt);
        });

        ws.addEventListener('error', () => {
            // onclose 会随后触发，错误本身无需额外处理
        });
    }

    /**
     * 一条连接没立起来。
     * 手动连接照旧收尾；恢复链里则分层处理：先吸收「刚醒网」的秒失败，
     * 再认离线——找新地址这件事挪到离线之后异步去做，不挡界面。
     */
    function dialFailed(host, ws, opts, startedAt) {
        if (ws && sockets.get(host.id) !== ws) return;
        clearConnectTimer(host.id);
        clearRecoveryTimers(host.id);
        const state = session(host.id);
        if (!opts.recovering) {
            teardown(host, ws);
            return;
        }

        // 人已经切走了：这一枪作废，回前台重新来过。绝不在后台里补连。
        if (isBackground()) {
            detachSocketQuietly(host.id, ws);
            return;
        }

        // 没有建连起始时刻（握手层直接判失败）就不算「秒失败」，别给它醒网重试的机会。
        const elapsed = startedAt ? Date.now() - startedAt : Infinity;
        // 醒网轻重试只给「刚才还活着」那一档，而且必须是刚醒网就秒失败、
        // 对面没主动下线、也没有在试候选地址。已确认离线的主机试一次就够了。
        const mayRetry =
            !opts.offline &&
            !state.fastFailRetried &&
            !state.serverClosing &&
            !state.wasCandidate &&
            elapsed < 1000;
        if (mayRetry) {
            state.fastFailRetried = true;
            // 重试期间保持「正在恢复」：否则 600ms 窗口里再来一次前台事件会起第二条链。
            state.phase = 'dial';
            detachSocketQuietly(host.id, ws);
            const epoch = state.recoveryEpoch;
            state.retryTimer = setTimeout(() => {
                state.retryTimer = null;
                if (state.recoveryEpoch !== epoch || isReady(host.id)) return;
                if (isBackground()) return;
                connect(host, {
                    force: true,
                    timeout: LIVE_DIAL_TIMEOUT_MS,
                    recovering: true,
                    quiet: !!opts.quiet,
                }).catch(() => {});
            }, QUICK_RETRY_DELAY_MS);
            return;
        }

        detachSocketQuietly(host.id, ws);
        failRecovery(host, !opts.offline);
    }

    /** 恢复链走完了：这才是真的离线。`live` 由发起方明确给出——别从这个状态反推。 */
    function failRecovery(host, live) {
        const state = session(host.id);
        clearRecoveryTimers(host.id);
        clearConnectTimer(host.id);
        stopHeartbeat(host.id);
        detachSocketQuietly(host.id, getSocket(host.id));
        state.recoveryEpoch += 1;
        const offlineAt = state.lastSeenAt || Date.now();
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
            HD.ui.hosts.syncHostStatus(host.id);
            HD.ui.hosts.syncHeader();
        }
        // 只对「刚才还活着」的那一档再找一次地址；已经确认离线的主机不该被反复打扰。
        if (live && !state.serverClosing && !state.wasCandidate) scheduleRediscover(host.id);
    }

    /**
     * 离线卡已经出来了，后台再问一次局域网：它要是只是换了个 IP，
     * 找到就悄悄连回来；找不到就什么都不做。不挡卡片、不阻塞界面。
     */
    function scheduleRediscover(hostId) {
        discoverAddress(hostId, { allowSubnet: false })
            .then((address) => {
                if (!address) return;
                // 扫描要好几秒，这期间人可能已经切走了：后台里不建连接。
                if (isBackground()) return;
                const host = HD.state.getHost(hostId);
                if (!host || host.needsRepair) return;
                if (host.connectionState !== 'disconnected') return;
                // 补连期间占住恢复位：不然这时来一次前台事件，会拿旧 IP 再 force 一次把它顶掉。
                session(hostId).phase = 'dial';
                connect(host, {
                    address,
                    force: true,
                    timeout: LIVE_DIAL_TIMEOUT_MS,
                    recovering: true,
                    offline: true,
                    quiet: true,
                }).catch(() => {});
            })
            .catch(() => {});
    }

    /** 探活成功：这条连接一直是活的，只是把状态收回来，不做任何重连。 */
    function finishRecovery(host) {
        const state = session(host.id);
        clearRecoveryTimers(host.id);
        clearConnectTimer(host.id);
        touch(host.id);
        state.missCount = 0;
        HD.state.patchHost(host.id, {
            online: true,
            connectionState: 'ready',
            needsRepair: false,
            offlineAt: 0,
        });
        startHeartbeat(host.id);
        if (HD.ui && HD.ui.hosts) {
            HD.ui.hosts.syncHostStatus(host.id);
            HD.ui.hosts.syncHeader();
        }
        if (HD.ui && HD.ui.sliders) HD.ui.sliders.syncFromState();
        // 后台那段时间的值已经过期了，主动拉一次最新的。
        HD.protocol.sendTo(host, 'GET_HW_STATE', {}, { silent: true }).catch(() => {});
    }

    /** 把一条 socket 静默摘掉：先出池再关，它迟到的 close 会被当成旧连接丢掉。 */
    function detachSocketQuietly(hostId, ws) {
        if (!ws) return;
        if (sockets.get(hostId) === ws) sockets.delete(hostId);
        try {
            ws.close();
        } catch (err) {
            /* 已经废了的连接，关不上也无所谓 */
        }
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
        const state = session(host.id);
        const latest = HD.state.getHost(host.id);

        // 后台 / 恢复期的幂等快照没有意义：那些数字马上会被一次 GET_HW_STATE 覆盖，
        // 逐帧处理只会让回前台的那一刻白烧一次主线程。控制和回执帧照常放行。
        const silent =
            !!latest && (latest.connectionState === 'background' || latest.connectionState === 'recovering');
        if (
            silent &&
            (type === 'TELEMETRY_UPDATED' || type === 'MEDIA_UPDATED' || type === 'SERVER_PUSH')
        ) {
            return;
        }

        if (type === 'AUTH_CHALLENGE') {
            const payload = frame.payload || {};
            const challenge = payload.challenge;
            const serverId = String(payload.server_id || '');
            // 换地址的前提是「对面说得出的身份和记录一致」。它讲不出身份，
            // 就说明 mDNS 那条广告不足以信任，不能把凭据交给它。
            if (handshake.candidate && !serverId) {
                trace('WS_CANDIDATE_NO_ID', { host: host.name, address: handshake.candidate });
                dialFailed(host, ws, handshake, 0);
                return;
            }
            // 旧 IP 被另一台（新版）HanDeck 占用：别把 device_id 和 HMAC 交给它。
            // 这一步只挡住诚实的同网段机器，挡不住复制 server_id 的冒牌主机——
            // 真正的门槛是 AUTH_OK 里的 server_hmac。
            if (host.serverId && serverId && host.serverId !== serverId) {
                trace('WS_WRONG_HOST', { host: host.name, expected: host.serverId, got: serverId });
                dialFailed(host, ws, handshake, 0);
                return;
            }
            handshake.challenge = String(challenge || '');
            if (!handshake.quiet) HD.state.patchHost(host.id, { connectionState: 'auth_verifying' });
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
                dialFailed(host, ws, handshake, 0);
                return;
            }
            // 换地址必须验签：没有证明的 AUTH_OK 一律不认，哪怕它自称在线。
            if (handshake.candidate && !proof) {
                trace('WS_CANDIDATE_NO_PROOF', { host: host.name, address: handshake.candidate });
                dialFailed(host, ws, handshake, 0);
                return;
            }

            let verified = false;
            if (proof) {
                if (!handshake.challenge || !handshake.nonce) {
                    trace('WS_PROOF_WITHOUT_HANDSHAKE', { host: host.name });
                    dialFailed(host, ws, handshake, 0);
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
                    dialFailed(host, ws, handshake, 0);
                    return;
                }
            }

            // 记录里已经有身份，对面却报另一个：不是原来那台，断开去重发现。
            if (host.serverId && serverId && host.serverId !== serverId) {
                trace('WS_SERVER_ID_MISMATCH', { host: host.name, expected: host.serverId, got: serverId });
                dialFailed(host, ws, handshake, 0);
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
            // 这条连接从现在起是「建成过」的：后面它断掉要走 teardown，而不是恢复链。
            handshake.established = true;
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
            state.wasCandidate = false;
            state.manualAttempt = false;
            // 真的重新握手成功了，「电脑端要关了」这条旧事实才算翻篇。
            state.serverClosing = false;
            state.missCount = 0;
            clearConnectTimer(host.id);
            clearRecoveryTimers(host.id);
            touch(host.id);
            if (identity.nameChanged || identity.versionChanged || nextServerId || nextIp) {
                HD.store.saveHosts(HD.state.get().hosts).catch(() => {});
            }
            if (HD.ui && HD.ui.hosts) {
                HD.ui.hosts.render();
                HD.ui.hosts.syncHeader();
            }
            if (HD.ui && HD.ui.sliders) HD.ui.sliders.syncFromState();
            startHeartbeat(host.id);
            // 就绪后拉一次完整状态与指令列表
            HD.protocol
                .sendTo(host, 'GET_HW_STATE', {}, { expect: (f) => f.event === 'HW_STATE_SYNC', silent: true })
                .catch(() => {});
            HD.protocol
                .sendTo(host, 'GET_ORDERLIST', {}, { expect: (f) => f.event === 'ORDERLIST_PUSH', silent: true })
                .catch(() => {});
            return;
        }

        if (type === 'SERVER_INFO') {
            // 电脑上改了名：连接不动，顶栏当场跟着变，不用等重连。
            applyServerIdentity(host, serverIdentity(host, frame.payload || {}));
            return;
        }

        if (type === 'AUTH_FAIL') {
            const code = frame.code;
            clearRecoveryTimers(host.id);
            stopHeartbeat(host.id);
            state.recoveryEpoch += 1;
            const rejected =
                code === DEVICE_NOT_PAIRED || code === DEVICE_REVOKED || code === AUTH_HMAC_MISMATCH;
            if (rejected) {
                clearConnectTimer(host.id);
                state.manualAttempt = false;
                detachSocketQuietly(host.id, ws);
            }
            if (code === DEVICE_NOT_PAIRED || code === DEVICE_REVOKED) {
                HD.state.patchHost(host.id, {
                    online: false,
                    needsRepair: true,
                    connectionState: 'disconnected',
                });
                if (HD.ui && HD.ui.toast) {
                    HD.ui.toast.show(t('这台电脑已解除授权，请重新配对'), 'warn');
                }
                if (HD.ui && HD.ui.hosts) {
                    HD.ui.hosts.render();
                    HD.ui.hosts.syncHeader();
                }
                return;
            }
            if (code === AUTH_HMAC_MISMATCH) {
                HD.state.patchHost(host.id, {
                    online: false,
                    needsRepair: true,
                    connectionState: 'disconnected',
                });
                if (HD.ui && HD.ui.toast) {
                    HD.ui.toast.show(t('鉴权失败，会话密钥不一致，请重新配对'), 'warn');
                }
                if (HD.ui && HD.ui.hosts) {
                    HD.ui.hosts.render();
                    HD.ui.hosts.syncHeader();
                }
                return;
            }
            return;
        }

        if (type === 'SERVER_CLOSING') {
            // 电脑端托盘退出了：标离线，提示用户，等他手动再连。
            clearRecoveryTimers(host.id);
            stopHeartbeat(host.id);
            state.recoveryEpoch += 1;
            state.serverClosing = true;
            HD.state.patchHost(host.id, {
                online: false,
                connectionState: 'disconnected',
                offlineAt: state.lastSeenAt || Date.now(),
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
            state.missCount = 0;
        }

        HD.protocol.dispatch(host.id, frame);
    }

    // 换 IP 后找回同一台电脑：单次扫描、按稳定标识认人、验签通过才改地址。
    // 冷却 + single-flight，绝不变成定时轮询（见文件头注释）。
    const REDISCOVER_COOLDOWN_MS = 60_000;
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
    function matchAddress(hostId, found) {
        const host = HD.state.getHost(hostId);
        if (!host || !host.serverId) return null;
        return (
            found.find((item) => {
                if (!item || !item.ip || String(item.id || '') !== host.serverId) return false;
                const port = Number(item.port) || 0;
                return port > 0 && `${item.ip}:${port}` !== host.ip;
            }) || null
        );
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
     * 没必要把剩下两百多个空地址各等满超时。并行的主连接一旦连上，
     * 这里的 `!isReady` 也会让剩余 worker 立刻停手。
     */
    async function probeSubnet(hostId) {
        const host = HD.state.getHost(hostId);
        if (!host || !host.serverId || host.needsRepair) return null;
        if (host.connectionState === 'ready') return null;
        const parts = splitAddress(host.ip);
        if (!parts) return null;
        const expectedId = host.serverId;
        let found = null;
        let next = 1;
        const workers = [];
        for (let i = 0; i < PROBE_CONCURRENCY; i += 1) {
            workers.push(
                (async () => {
                    while (!found && next <= 254 && !isReady(hostId) && !isBackground()) {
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
        if (!latest || latest.connectionState === 'ready' || latest.needsRepair) return null;
        return found;
    }

    /** mDNS 优先、同网段兜底，返回这台电脑现在的新地址；冷却期内不再扫。 */
    async function discoverAddress(hostId, options) {
        const opts = options || {};
        const host = HD.state.getHost(hostId);
        if (!host || !host.serverId || host.needsRepair) return null;
        if (host.connectionState === 'ready') return null;
        // 浏览器预览没有扫描桥，别白白占掉冷却位。
        if (!nativeCore()) return null;
        const last = rediscoverAt.get(hostId) || 0;
        if (Date.now() - last < REDISCOVER_COOLDOWN_MS) return null;
        rediscoverAt.set(hostId, Date.now());
        // 先问 mDNS。
        const found = await scanLanOnce();
        // 自动链只信 mDNS：广播里一台都没有就不再扫网段，免得电脑关着时白握 254 次。
        // 用户手动点「立即连接」走 allowSubnet，即使 mDNS 一台都没扫到也继续兜底。
        const match = matchAddress(hostId, found);
        if (match) return `${match.ip}:${Number(match.port)}`;
        // 同网段逐个握手只留给「用户手动点了立即连接」：那是为 Windows 换 IP 后
        // zeroconf 重建失聪那条已知 bug 兜底的，自动链不承担这个成本。
        if (!opts.allowSubnet) return null;
        const hit = await probeSubnet(hostId);
        return hit ? `${hit.ip}:${hit.port}` : null;
    }

    /** 掉线后的顺手重发现：找到新地址就连一次，找不到就算了（等回前台再说）。 */
    function rediscover(hostId, options) {
        discoverAddress(hostId, options)
            .then((address) => {
                if (!address) return;
                // 扫描要好几秒，这期间人可能已经切走了：后台里不建连接。
                if (isBackground()) return;
                const host = HD.state.getHost(hostId);
                if (!host || host.connectionState === 'ready' || host.needsRepair) return;
                connect(host, { address, force: true, quiet: true }).catch(() => {});
            })
            .catch(() => {});
    }

    function startHeartbeat(hostId) {
        stopHeartbeat(hostId);
        // 后台里不跑心跳：定时器反正会被冻结，起一个攒着没意义，
        // 回前台 recoverHost 走到 finishRecovery 时会重新开始。
        if (isBackground()) return;
        const state = session(hostId);
        state.missCount = 0;
        state.pingTimer = setInterval(() => pingOnce(hostId), PING_INTERVAL_MS);
    }

    /**
     * 打一枪心跳。同一台电脑同时只允许一枪在飞：两条等待者会抢同一个 PONG，
     * 先到的那条结算，另一条必然超时——白白多算一次丢包。
     * 探活（回到前台那一枪）走 fastProbe，同样受这个互斥保护。
     */
    async function pingOnce(hostId) {
        const host = HD.state.getHost(hostId);
        if (!host) return;
        // 心跳只给「已就绪」的连接判生死。恢复链/握手期间那条新 socket 可能还是
        // CONNECTING，这时候一枪打空就 teardown，等于把正在建的新连接一脚踹掉。
        if (host.connectionState !== 'ready') return;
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
            await HD.protocol.sendTo(
                host,
                'PING',
                { client_ts: Date.now() },
                { silent: true, allowProbe: true }
            );
            await pong;
            state.missCount = 0;
        } catch (err) {
            state.missCount += 1;
            if (state.missCount >= MAX_PONG_MISS) {
                // 这一枪打空不等于电脑没了：只在「仍是同一条就绪连接」时才收尾。
                // 后台里、恢复链里、或者 socket 已经被换掉，都交给各自的路径处理。
                const latest = HD.state.getHost(hostId);
                if (!latest || latest.connectionState !== 'ready' || sockets.get(hostId) !== ws) return;
                console.warn('[pool] 收不到 PONG，判定掉线', hostId);
                teardown(host, ws);
            }
        } finally {
            state.pinging = false;
        }
    }

    /** 回到前台的那一枪：只问「这条连接还在不在」，判生死由恢复链决定。 */
    async function fastProbe(host) {
        const state = session(host.id);
        // 用独立标志，别和心跳的 pinging 混用：两者会并发，共用一把锁只会互相踩掉。
        if (state.probing) return false;
        state.probing = true;
        try {
            const pong = HD.protocol.waitFor(host.id, (f) => f.event === 'PONG', ALIVE_TIMEOUT_MS);
            pong.catch(() => {});
            await HD.protocol.sendTo(
                host,
                'PING',
                { client_ts: Date.now() },
                { silent: true, allowProbe: true }
            );
            await pong;
            return true;
        } catch (err) {
            return false;
        } finally {
            state.probing = false;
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
     * close 事件、心跳丢包、手动断三个来源都走这里，收尾只有一条路径。
     *
     * 这里**不排定时重连**：断了就是断了，不会每隔几秒自己爬起来。
     * 但「刚才还在线、人正看着屏幕」这一种要当场补一次恢复 —— 服务端多半只是
     * 抖了一下，让用户自己去点「立即连接」才是真的不舒服。
     *
     * 被服务端顶替的旧连接也会触发 close，若它也删 socket、清心跳，
     * 会把新连接一起带走（实测每 8~17 秒掉一次），所以必须认准「当前这条」。
     */
    function teardown(host, ws) {
        const current = sockets.get(host.id);
        if (ws && current !== ws) return;
        const state = session(host.id);
        const wasCandidate = state.wasCandidate;
        state.wasCandidate = false;
        const manual = state.manualAttempt;
        const before = HD.state.getHost(host.id) || {};
        // 只认「已经就绪」这一种。recovering 状态进了这件事没人能收尾：
        // recoverHost 开头就拒 recovering/connecting，放进去只会卡在中间态。
        const wasLive = before.connectionState === 'ready';
        clearConnectTimer(host.id);
        clearRecoveryTimers(host.id);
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
        // 用户自己点的连接没连上，要当场说一声；后台检测到的掉线只走提示卡片。
        if (manual) {
            state.manualAttempt = false;
            if (HD.ui && HD.ui.toast) {
                HD.ui.toast.show(t('连不上「{name}」，确认电脑端在运行', { name: host.name }), 'warn');
            }
        }
        // 前一秒还在线、人也在看着：先当它是抖了一下，就地补一次恢复。
        // 服务端真关了的话，这条链走完会自己落到离线，中间不闪「离线」。
        if (
            wasLive &&
            !manual &&
            !state.serverClosing &&
            !before.needsRepair &&
            !isBackground() &&
            (typeof navigator === 'undefined' || navigator.onLine !== false)
        ) {
            recoverHost(host).catch(() => {});
            return;
        }
        // 胶囊上的字只在真的换挡时才重画：重试早就停了，这里是每次掉线唯一的一次。
        const labelChanged = !!before.online || before.connectionState !== 'disconnected';
        // 掉线时刻按「最后一次收到帧」算：检测本身要花两三秒，拿发现时刻当起点会让提示晚一拍。
        // 本来就没连上的机器（例如用户点了「立即连接」又失败）沿用原来的时刻，
        // 否则每点一次就重新等一次，提示卡片会莫名其妙消失一阵。
        const offlineAt = before.online ? state.lastSeenAt || Date.now() : Number(before.offlineAt) || Date.now();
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
        // 旧地址失效（典型：笔记本换了 IP）：扫一次局域网，按 serverId 认回同一台。
        // 同网段逐个握手只在用户手动重连失败后做，自动掉线只问 mDNS。
        if (!state.serverClosing && !wasCandidate && !before.needsRepair) {
            rediscover(host.id, { allowSubnet: manual });
        }
    }

    function disconnect(hostId) {
        const state = session(hostId);
        state.manualAttempt = false;
        state.wasCandidate = false;
        state.recoveryEpoch += 1;
        clearConnectTimer(hostId);
        clearRecoveryTimers(hostId);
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
        state.fastFailRetried = false;
        state.serverClosing = false;
        state.recoveryEpoch += 1;
        clearRecoveryTimers(hostId);
        // 用户显式重试：清掉冷却，否则他刚点完就被 30 秒门槛挡在外面。
        rediscoverAt.delete(hostId);
        connect(host, { force: true });
    }

    /**
     * 进后台：心跳、看门狗、恢复链全部停下，连接本身不动。
     * 这里绝不能因为「没有 socket」就早退 —— 正在重试、正在扫网段的主机
     * 恰恰是最需要在后台停下来的那一类。
     */
    function enterBackground(host) {
        const state = session(host.id);
        const conn = host.connectionState;
        const phase = state.phase;
        stopHeartbeat(host.id);
        clearConnectTimer(host.id);
        clearRecoveryTimers(host.id);
        // 进后台那一瞬间在飞的探活直接作废，别让它回前台时把活连接判死。
        state.pinging = false;
        state.recoveryEpoch += 1;

        if (conn === 'ready' || conn === 'background' || (conn === 'recovering' && phase === 'probe')) {
            HD.state.patchHost(host.id, { connectionState: 'background' });
            if (HD.ui && HD.ui.hosts) HD.ui.hosts.syncHostStatus(host.id);
            return;
        }
        // 其余情况（正在建连 / 握手 / quiet 补连 / 恢复链已进入重建）一律把这条尝试作废：
        // 后台里没有「正在连」这回事，留一个没建完的 socket 只会在后台收帧、起心跳。
        const pending = getSocket(host.id);
        if (pending) detachSocketQuietly(host.id, pending);
        if (host.online) {
            // 原本是通的：回前台仍按「刚才活着」那一档处理，别降级成轻单播。
            HD.state.patchHost(host.id, { connectionState: 'background' });
        } else if (
            conn === 'connecting' ||
            conn === 'challenge_wait' ||
            conn === 'auth_verifying' ||
            conn === 'recovering'
        ) {
            HD.state.patchHost(host.id, { connectionState: 'disconnected' });
        }
        if (HD.ui && HD.ui.hosts) HD.ui.hosts.syncHostStatus(host.id);
    }

    /**
     * 回到前台：分两档走，两档都会自动发起连接，只是预算不同。
     *   档位 A（进后台前还活着）：先探活，能复用就零重连，不能就重建。
     *   档位 B（进后台前已经离线）：只发一次轻单播，不探活、不重试、不扫段。
     */
    async function recoverHost(host, options) {
        if (!host || !host.sessionKey || host.needsRepair) return;
        const quiet = !(options && options.manual);
        const state = session(host.id);
        if (state.phase) return;
        // 'ready' 也算「刚才活着」：有些 WebView 从后台回来只派发 visible、
        // 不派发 hidden，enterBackground 根本没跑过，状态还停在 ready。
        const wasLive = host.connectionState === 'background' || host.connectionState === 'ready';
        // 握手中间态也算「正在连」：这时候再起一条链，会把刚发的 AUTH_RESPONSE 顶掉。
        const busy =
            host.connectionState === 'recovering' ||
            host.connectionState === 'connecting' ||
            host.connectionState === 'challenge_wait' ||
            host.connectionState === 'auth_verifying';
        if (!wasLive && busy) return;

        const epoch = ++state.recoveryEpoch;
        state.fastFailRetried = false;

        // 档位 B：自动补连全程静默，只有手动触发才亮「连接中」。
        // 电脑其实是开着的，这一下 200~400ms 就能连回来。
        if (!wasLive) {
            state.phase = 'dial';
            connect(host, {
                force: true,
                timeout: OFFLINE_DIAL_TIMEOUT_MS,
                recovering: true,
                offline: true,
                quiet,
            }).catch(() => {});
            return;
        }

        state.phase = 'probe';
        // 自动恢复也先把状态从 ready/background 换成 recovering，保证握手窗口里
        // isReady() 不可能拿旧状态误判就绪；界面仍由 host.online 决定显示绿色还是连接中。
        HD.state.patchHost(host.id, { connectionState: 'recovering' });
        if (HD.ui && HD.ui.hosts) HD.ui.hosts.syncHostStatus(host.id);

        const ws = getSocket(host.id);
        // 三条零成本判据，任何一条成立都别浪费这一枪探活：
        // 对端已经把 socket 关了、发送缓冲有积压、或者久到服务端早把连接踢了。
        const worthProbing =
            !!ws &&
            ws.readyState === WebSocket.OPEN &&
            ws.bufferedAmount === 0 &&
            Date.now() - state.lastSeenAt < SERVER_KEEPALIVE_MS;
        if (worthProbing) {
            const alive = await fastProbe(host);
            if (state.recoveryEpoch !== epoch) return;
            if (alive) {
                finishRecovery(host);
                return;
            }
            detachSocketQuietly(host.id, ws);
        } else if (ws) {
            detachSocketQuietly(host.id, ws);
        }
        if (state.recoveryEpoch !== epoch) return;
        startDial(host, quiet);
    }

    function startDial(host, quiet) {
        const state = session(host.id);
        state.phase = 'dial';
        if (!quiet) {
            HD.state.patchHost(host.id, { connectionState: 'connecting' });
            if (HD.ui && HD.ui.hosts) HD.ui.hosts.syncHostStatus(host.id);
        }
        connect(host, {
            force: true,
            timeout: LIVE_DIAL_TIMEOUT_MS,
            recovering: true,
            quiet: !!quiet,
        }).catch(() => {});
    }

    let resumeTimer = null;

    /** 回到前台或网络恢复：三个事件合成一次，绝不重复起恢复链。 */
    function handleVisibility() {
        if (document.visibilityState === 'hidden') {
            // 只有从可见真正切到隐藏才算进后台；hidden 状态下由 focus 拉回前台时，
            // pageshow / online 可能还会带着 hidden 再来一次，不能把焦点兜底又踢回后台。
            if (lastVisible) focusActive = false;
            lastVisible = false;
            if (isBackground()) {
                // 进后台：先把还没到点的那次恢复掐掉，否则它会在后台把连接拉起来。
                if (resumeTimer) {
                    clearTimeout(resumeTimer);
                    resumeTimer = null;
                }
                for (const host of HD.state.orderedHosts()) enterBackground(host);
            }
            return;
        }
        if (document.visibilityState !== 'visible') return;
        focusActive = true;
        lastVisible = true;
        // 手机自己都没网（飞行模式 / 没连 Wi-Fi）：这一轮直接不试，联网时 online 事件会再叫一次。
        if (global.navigator && global.navigator.onLine === false) return;
        if (resumeTimer) return;
        resumeTimer = setTimeout(() => {
            resumeTimer = null;
            if (document.visibilityState === 'hidden') return;
            for (const host of HD.state.orderedHosts()) recoverHost(host).catch(() => {});
        }, RESUME_DEBOUNCE_MS);
    }

    /** 焦点回到页面：兼容只报 hidden、不报 visible 的 WebView。 */
    function handleFocus() {
        focusActive = true;
        if (document.visibilityState === 'visible') lastVisible = true;
        for (const host of HD.state.orderedHosts()) {
            if (host.connectionState === 'background') recoverHost(host).catch(() => {});
        }
    }

    function bootstrap() {
        for (const host of HD.state.orderedHosts()) {
            // 启动时的自动连接是静默的：壳体上该显示「离线」就显示离线，
            // 连上再直接亮绿，别让关机的电脑一打开就装成「连接中」。
            if (host.sessionKey) connect(host, { quiet: true });
        }
    }

    HD.pool = {
        getSocket,
        isReady,
        connect,
        disconnect,
        reconnectNow,
        recoverHost,
        handleVisibility,
        handleFocus,
        bootstrap,
    };
})(window);
