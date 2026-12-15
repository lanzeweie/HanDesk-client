/* 发包 / 收包：统一加 nonce + ts + sig，收帧分发到订阅者与等待者。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});

    /** 取译文。i18n 缺失时退回原文。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    const DEFAULT_TIMEOUT_MS = 6000;
    const LOG_LIMIT = 35;
    // 高频帧按协议豁免签名（服务端也跳过校验），省掉手机端密集 HMAC。
    const SIGNATURE_EXEMPT = new Set(['HID_MOUSE_MOVE', 'HID_MOUSE_SCROLL']);

    const waiters = [];
    const subscribers = new Map();
    // 每个主机最后接受的硬件帧时间戳：滑动时会有多条 HW_SET 在途，
    // 迟到的旧回执不能把已经稳定下来的值再写回去（实测本地 88 / 实际 77）。
    const hardwareTs = new Map();

    function acceptHardwareFrame(hostId, frame) {
        const ts = typeof frame.ts === 'number' ? frame.ts : 0;
        if (!ts) return true;
        const last = hardwareTs.get(hostId) || 0;
        if (ts < last) return false;
        hardwareTs.set(hostId, ts);
        return true;
    }

    function logFrame(direction, data) {
        if (HD.ui && HD.ui.debug) HD.ui.debug.append(direction, data);
    }

    function redact(frame) {
        const copy = JSON.parse(JSON.stringify(frame));
        if (copy.sig) copy.sig = `${copy.sig.slice(0, 8)}…`;
        return copy;
    }

    function subscribe(event, handler) {
        if (!subscribers.has(event)) subscribers.set(event, new Set());
        subscribers.get(event).add(handler);
        return () => subscribers.get(event).delete(handler);
    }

    /** 等待一帧回执。必须带 hostId：全局等待者会让 A 机的 PONG 骗过 B 机的心跳，
        半死连接就永远检测不出来；两台电脑撞上同名 action_id 时也会互相抢先结算。 */
    function waitFor(hostId, predicate, timeout = DEFAULT_TIMEOUT_MS) {
        return new Promise((resolve, reject) => {
            const entry = { hostId, predicate, resolve, reject };
            entry.timer = setTimeout(() => {
                const index = waiters.indexOf(entry);
                if (index !== -1) waiters.splice(index, 1);
                reject(new Error(t('等待回执超时')));
            }, timeout);
            waiters.push(entry);
        });
    }

    function settle(hostId, frame) {
        const index = waiters.findIndex((w) => {
            if (w.hostId !== hostId) return false;
            try {
                return w.predicate(frame);
            } catch (err) {
                return false;
            }
        });
        if (index === -1) return false;
        const waiter = waiters.splice(index, 1)[0];
        clearTimeout(waiter.timer);
        waiter.resolve(frame);
        return true;
    }

    function dispatch(hostId, frame) {
        const event = frame.event;
        if (!event) return;

        logFrame('RX', redact(frame));

        if (event === 'SERVER_PUSH') {
            const inner = frame.payload || {};
            if (inner.type === 'HW_STATE_SYNC' && inner.data) {
                if (acceptHardwareFrame(hostId, frame)) {
                    HD.state.patchHostState(hostId, inner.data);
                    if (HD.ui && HD.ui.sliders) HD.ui.sliders.syncFromState();
                }
            }
            return;
        }

        if (event === 'HW_STATE_SYNC') {
            if (acceptHardwareFrame(hostId, frame)) {
                HD.state.patchHostState(hostId, frame.payload || {});
                if (HD.ui && HD.ui.sliders) HD.ui.sliders.syncFromState();
            }
        } else if (event === 'MEDIA_UPDATED') {
            const payload = frame.payload || {};
            HD.state.patchHostState(hostId, {
                playing: !!payload.playing,
                trackTitle: payload.track || t('未在播放'),
                trackArtist: payload.artist || '',
                trackApp: payload.app || '',
                trackArt: payload.thumbnail || '',
            });
            if (HD.ui && HD.ui.media) HD.ui.media.syncFromState();
        } else if (event === 'TELEMETRY_UPDATED') {
            // 遥测是只读状态，直接并进 host.state，渲染由 ui-telemetry 自己盯。
            HD.state.patchHostState(hostId, frame.payload || {});
        } else if (event === 'ORDERLIST_PUSH') {
            const items = (frame.payload || {}).items || [];
            // 按主机存：切设备后不能再显示上一台的卡片，否则点下去只会换来「没有配置该动作」。
            HD.state.setOrderList(hostId, items);
            if (HD.ui && HD.ui.bento) HD.ui.bento.render();
        } else if (event === 'ACTION_FAIL') {
            const payload = frame.payload || {};
            // 开了回执的指令失败时会「先回执、后 ACTION_FAIL」：错因已经进日志了，
            // 这里再弹一条就是同一件事说两遍。
            const suppressed =
                HD.ui && HD.ui.receipt && HD.ui.receipt.suppressFail(payload.action_id);
            if (HD.ui && HD.ui.toast && !suppressed) {
                const code = frame.code;
                const text =
                    code === 2001
                        ? t('拒绝执行：这台电脑没有配置该动作')
                        : code === 2002
                        ? t('该动作需要二次确认')
                        : t('执行失败：{reason}', {
                              reason: payload.message || payload.reason || t('未知原因'),
                          });
                HD.ui.toast.show(text, 'warn');
            }
        }

        // 等待者优先于订阅者：请求方拿到回执后不必再把同一条消息暴露给 UI
        settle(hostId, frame);
        const handlers = subscribers.get(event);
        if (handlers) {
            for (const handler of Array.from(handlers)) {
                try {
                    handler(frame, hostId);
                } catch (err) {
                    console.error('[protocol] 订阅者异常', event, err);
                }
            }
        }
    }

    /** 发送一帧；expect 传入 predicate 时返回等待回执的 Promise。 */
    async function sendTo(host, frameType, payload, options) {
        const opts = options || {};
        const ws = HD.pool.getSocket(host.id);
        if (!ws || ws.readyState !== WebSocket.OPEN) {
            throw new Error(t('设备未连接'));
        }
        // 握手还没走完时 ws 已经是 OPEN 了，这会儿把业务帧递过去，服务端会按未鉴权处理。
        // 探活那一枪（PING）是唯一允许在就绪之前发的帧，由 allowProbe 显式放行。
        if (!opts.allowProbe && !HD.pool.isReady(host.id)) {
            throw new Error(t('设备未连接'));
        }
        const sessionKey = host.sessionKey;
        if (!sessionKey) {
            throw new Error(t('缺少会话密钥，请重新配对'));
        }

        const frame = {
            type: frameType,
            payload: payload || {},
            nonce: HD.auth.randomNonce(8),
            ts: Date.now(),
        };
        if (!SIGNATURE_EXEMPT.has(frameType)) {
            frame.sig = await HD.auth.computeSignature(
                sessionKey,
                frameType,
                frame.payload,
                frame.ts,
                frame.nonce
            );
        }

        let pending = null;
        if (opts.expect) {
            pending = waitFor(host.id, opts.expect, opts.timeout || DEFAULT_TIMEOUT_MS);
        }
        ws.send(JSON.stringify(frame));
        if (!opts.silent) logFrame('TX', redact(frame));
        return pending;
    }

    async function sendActive(frameType, payload, options) {
        const host = HD.state.getActiveHost();
        if (!host) throw new Error(t('还没有选择设备'));
        return sendTo(host, frameType, payload, options);
    }

    /** 未鉴权阶段（AUTH_RESPONSE）用：不查 socket 池的 readyState 语义差异。 */
    function sendRaw(ws, frame) {
        if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(frame));
            logFrame('TX', redact(frame));
        }
    }

    HD.protocol = {
        LOG_LIMIT,
        SIGNATURE_EXEMPT,
        dispatch,
        subscribe,
        waitFor,
        sendTo,
        sendActive,
        sendRaw,
        logFrame,
        redact,
    };
})(window);
