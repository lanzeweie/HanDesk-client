/* 配对与加密：帧签名（HMAC-SHA256）+ 扫码配对 / 6 位口令配对。
   优先用 Web Crypto；在 http://192.168.x.x 这类非安全上下文里 `crypto.subtle`
   会被浏览器禁用，此时退回纯 JS 实现（SHA-256 / HMAC / PBKDF2，见 js/hash-core.js），
   保证手机浏览器也能完成配对。两条路径输出必须逐字节一致。
   PBKDF2 那 10 万轮挪进 js/pbkdf2-worker.js：主线程冻几十秒等于配对时整个界面假死。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});

    /** 取译文。i18n 缺失时退回原文。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    const PAIR_SCHEME = 'handeckd://pair';
    const PAIR_TIMEOUT_MS = 15000;
    const PBKDF2_ITERATIONS = 100000;
    // worker 算 10 万轮顶多几秒；给到 60 秒是为了慢设备，超了就当线程没起来。
    const WORKER_TIMEOUT_MS = 60000;

    function subtleAvailable() {
        return !!(global.crypto && global.crypto.subtle);
    }

    // ---------------------------------------------------------------- //
    // 纯 JS SHA-256 / HMAC / PBKDF2（非安全上下文兜底）
    // 实现在 js/hash-core.js（普通脚本，worker 也要 importScripts 它）。
    // 这里只留一层取值：模块没加载就明确报错，别在 10 万轮里跑到第 9 万轮才炸。
    // ---------------------------------------------------------------- //

    function pureHash() {
        const core = global.HanDeckHash;
        if (!core) throw new Error(t('哈希模块没加载，配对的前端文件不完整'));
        return core;
    }

    // ---------------------------------------------------------------- //

    function hexToBytes(hex) {
        const clean = String(hex || '').trim();
        if (clean.length % 2 !== 0) throw new Error(t('十六进制字符串长度为奇数'));
        const out = new Uint8Array(clean.length / 2);
        for (let i = 0; i < out.length; i += 1) {
            out[i] = parseInt(clean.substr(i * 2, 2), 16);
        }
        return out;
    }

    function bytesToHex(bytes) {
        return Array.from(bytes)
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('');
    }

    async function hmacHex(hexKey, message) {
        const keyBytes = hexToBytes(hexKey);
        const messageBytes = new TextEncoder().encode(message);
        if (subtleAvailable()) {
            const cryptoKey = await crypto.subtle.importKey(
                'raw',
                keyBytes,
                { name: 'HMAC', hash: 'SHA-256' },
                false,
                ['sign']
            );
            const signature = await crypto.subtle.sign('HMAC', cryptoKey, messageBytes);
            return bytesToHex(new Uint8Array(signature));
        }
        return bytesToHex(pureHash().hmacSha256Bytes(keyBytes, messageBytes));
    }

    /** 完整 64 位 hex 的 HMAC-SHA256 */
    async function computeHmacSha256(hexKey, message) {
        return hmacHex(hexKey, message);
    }

    /** 帧签名：与服务端 hmac_guard.compute_signature 完全一致，取前 32 位 */
    async function computeSignature(sessionKey, frameType, payload, ts, nonce) {
        const message = JSON.stringify({ type: frameType, payload, ts, nonce });
        const full = await hmacHex(sessionKey, message);
        return full.slice(0, 32);
    }

    /** 口令派生会话密钥：PBKDF2-SHA256(pin, mac, 100000) → 64 hex
        三级路径：Web Crypto（最快）→ Worker 里的纯 JS（不冻主线程）→ 同步兜底（会冻，但配对不能因此失败）。 */
    async function deriveSessionKey(pin, mac) {
        const passwordBytes = new TextEncoder().encode(String(pin));
        const saltBytes = new TextEncoder().encode(String(mac));
        if (subtleAvailable()) {
            return deriveWithSubtle(passwordBytes, saltBytes);
        }
        if (typeof global.Worker === 'function') {
            try {
                return await deriveInWorker(passwordBytes, saltBytes);
            } catch (err) {
                // worker 起不来（旧 WebView / 文件被 CSP 拦）或超时：退回同步算，
                // 卡几十秒总好过配对直接失败。
                console.warn('[auth] PBKDF2 worker 不可用，退回同步计算', err);
            }
        }
        return bytesToHex(
            pureHash().pbkdf2Sha256Bytes(passwordBytes, saltBytes, PBKDF2_ITERATIONS, 32)
        );
    }

    async function deriveWithSubtle(passwordBytes, saltBytes) {
        const keyMaterial = await crypto.subtle.importKey('raw', passwordBytes, 'PBKDF2', false, [
            'deriveBits',
        ]);
        const bits = await crypto.subtle.deriveBits(
            {
                name: 'PBKDF2',
                hash: 'SHA-256',
                salt: saltBytes,
                iterations: PBKDF2_ITERATIONS,
            },
            keyMaterial,
            256
        );
        return bytesToHex(new Uint8Array(bits));
    }

    let workerSeq = 0;

    /** 起一个一次性 worker 算完就扔：PBKDF2 只在配对时算一次，留着线程没意义。 */
    function deriveInWorker(passwordBytes, saltBytes) {
        return new Promise((resolve, reject) => {
            let worker;
            try {
                // 同源真实文件（CSP worker-src 'self' 不放行 blob:）
                worker = new Worker('js/pbkdf2-worker.js');
            } catch (err) {
                reject(err);
                return;
            }
            workerSeq += 1;
            const id = workerSeq;
            let settled = false;
            let timer = null;

            function finish(fn, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try {
                    worker.terminate();
                } catch (err) {
                    /* 忽略 */
                }
                fn(value);
            }

            timer = setTimeout(() => {
                finish(reject, new Error(t('PBKDF2 计算超时')));
            }, WORKER_TIMEOUT_MS);

            worker.onmessage = (event) => {
                const data = event.data || {};
                if (data.id !== id) return;
                if (data.error) finish(reject, new Error(data.error));
                else finish(resolve, data.hex);
            };
            worker.onerror = () => finish(reject, new Error(t('PBKDF2 线程异常')));

            worker.postMessage({
                id,
                password: passwordBytes,
                salt: saltBytes,
                iterations: PBKDF2_ITERATIONS,
                keyLength: 32,
            });
        });
    }

    function generateDeviceId() {
        if (global.crypto && typeof global.crypto.randomUUID === 'function') {
            return global.crypto.randomUUID();
        }
        const bytes = new Uint8Array(16);
        global.crypto.getRandomValues(bytes);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = bytesToHex(bytes);
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }

    function randomNonce(len = 8) {
        const bytes = new Uint8Array(Math.ceil(len / 2));
        global.crypto.getRandomValues(bytes);
        return bytesToHex(bytes).slice(0, len);
    }

    function parsePairUrl(url) {
        const text = String(url || '').trim();
        if (!text.startsWith(PAIR_SCHEME)) {
            throw new Error(t('这段内容不是配对信息'));
        }
        const query = text.split('?')[1] || '';
        const params = {};
        for (const chunk of query.split('&')) {
            if (!chunk) continue;
            const idx = chunk.indexOf('=');
            if (idx === -1) continue;
            params[decodeURIComponent(chunk.slice(0, idx))] = decodeURIComponent(chunk.slice(idx + 1));
        }
        if (!params.ip || !params.key) throw new Error(t('配对信息不完整，重新扫一次'));
        return {
            ip: params.ip,
            port: Number(params.port || 5202),
            key: params.key,
            name: params.name || t('HanDeck 电脑'),
        };
    }

    function buildAuthResponse(sessionKey, challenge) {
        return computeHmacSha256(sessionKey, challenge);
    }

    /** 建立临时连接走完配对握手，成功后返回可直接入库的 host 配置。 */
    async function openPairingSocket(ipWithPort) {
        const url = `ws://${ipWithPort}/ws`;
        const ws = new WebSocket(url);
        const queue = [];
        const waiters = [];

        ws.addEventListener('message', (event) => {
            let frame;
            try {
                frame = JSON.parse(event.data);
            } catch (err) {
                return;
            }
            const waiterIndex = waiters.findIndex((w) => w.match(frame));
            if (waiterIndex !== -1) {
                const waiter = waiters.splice(waiterIndex, 1)[0];
                clearTimeout(waiter.timer);
                waiter.resolve(frame);
            } else {
                queue.push(frame);
            }
        });

        function waitFrame(match, timeout = PAIR_TIMEOUT_MS) {
            const existingIndex = queue.findIndex(match);
            if (existingIndex !== -1) {
                return Promise.resolve(queue.splice(existingIndex, 1)[0]);
            }
            return new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    const index = waiters.findIndex((w) => w.timer === timer);
                    if (index !== -1) waiters.splice(index, 1);
                    reject(new Error(t('电脑没有回应，稍后重试')));
                }, timeout);
                waiters.push({ match, resolve, timer });
            });
        }

        const opened = new Promise((resolve, reject) => {
            ws.addEventListener('open', () => resolve());
            ws.addEventListener('error', () =>
                reject(new Error(t('连不上这台电脑，确认它开着、和手机连着同一个 Wi-Fi')))
            );
            setTimeout(() => reject(new Error(t('连接超时，稍后重试'))), PAIR_TIMEOUT_MS);
        });

        await opened;
        return { ws, waitFrame };
    }

    /** 口令配对：本地用 PBKDF2(pin, mac) 派生密钥，再走同一条 PAIR_HELLO。 */
    async function pairWithPin({ ip, port, name, pin }) {
        const address = `${ip}:${port}`;
        const { ws, waitFrame } = await openPairingSocket(address);
        try {
            const challengeFrame = await waitFrame((f) => f.event === 'AUTH_CHALLENGE');
            const serverMac = (challengeFrame.payload || {}).device_mac;
            if (!serverMac) throw new Error(t('这台电脑的版本不支持口令配对，请改用扫码'));

            // 10 万次 PBKDF2：手机上约 1–3 秒，纯 JS 兜底时更久，所以状态提示先刷出来。
            const sessionKey = await deriveSessionKey(pin, serverMac);
            const deviceId = generateDeviceId();
            const deviceName = name || HD.deviceNameSync();
            const payload = { device_id: deviceId, device_name: deviceName };
            const ts = Date.now();
            const frameNonce = randomNonce(8);
            ws.send(
                JSON.stringify({
                    type: 'PAIR_HELLO',
                    payload,
                    nonce: frameNonce,
                    ts,
                    sig: await computeSignature(sessionKey, 'PAIR_HELLO', payload, ts, frameNonce),
                })
            );

            const reply = await waitFrame((f) => f.event === 'PAIR_OK' || f.event === 'PAIR_FAIL');
            if (reply.event === 'PAIR_FAIL') {
                const reason = (reply.payload || {}).reason || 'unknown';
                throw new Error(reason === 'hmac_fail' ? t('口令不对，或者已经过期') : reasonText(reason));
            }
            const replyPayload = reply.payload || {};
            return {
                id: deviceId,
                // 标题栏要的是这台电脑的名字，PAIR_OK 带回来的 device_name 才是它；
                // deviceName 是手机自报的名字，只用于电脑端弹窗。
                name: replyPayload.device_name || t('HanDeck 电脑'),
                ip: address,
                sessionKey,
                serverId: replyPayload.server_id || null,
                version: replyPayload.server_version || null,
            };
        } finally {
            try {
                ws.close();
            } catch (err) {
                /* 忽略 */
            }
        }
    }

    /** 二维码配对：链接里已经带好会话密钥，直连目标电脑走 PAIR_HELLO。 */
    async function pairWithLink(link) {
        const parsed = parsePairUrl(link);
        const address = `${parsed.ip}:${parsed.port}`;
        const { ws, waitFrame } = await openPairingSocket(address);
        try {
            await waitFrame((f) => f.event === 'AUTH_CHALLENGE');
            const deviceId = generateDeviceId();
            // 上报的是手机自己的名字；parsed.name 是二维码里带的那台电脑的名字。
            const ownName = HD.deviceNameSync();
            const payload = {
                device_id: deviceId,
                device_name: ownName,
            };
            const ts = Date.now();
            const frameNonce = randomNonce(8);
            const frame = {
                type: 'PAIR_HELLO',
                payload,
                nonce: frameNonce,
                ts,
                sig: await computeSignature(parsed.key, 'PAIR_HELLO', payload, ts, frameNonce),
            };
            ws.send(JSON.stringify(frame));

            const reply = await waitFrame((f) => f.event === 'PAIR_OK' || f.event === 'PAIR_FAIL');
            if (reply.event === 'PAIR_FAIL') {
                throw new Error(reasonText((reply.payload || {}).reason || 'unknown'));
            }
            const replyPayload = reply.payload || {};
            return {
                id: deviceId,
                // 二维码里的 name 只是兜底，以电脑现场回报的名字为准（改名后仍是最新的）。
                name: replyPayload.device_name || parsed.name,
                ip: address,
                sessionKey: parsed.key,
                serverId: replyPayload.server_id || null,
                version: replyPayload.server_version || null,
            };
        } finally {
            try {
                ws.close();
            } catch (err) {
                /* 忽略 */
            }
        }
    }

    function reasonText(reason) {
        const map = {
            pair_expired: '配对已失效，请在电脑上重新点「配对新手机」',
            already_paired: '这台电脑已经添加过了',
            hmac_fail: '配对信息对不上，重新扫一次码',
        };
        return t(map[reason] || '配对失败，请在电脑上重新点「配对新设备」');
    }

    /**
     * 校验 AUTH_OK 带回来的服务端证明。
     * 换 IP 后要自动改写地址，必须先过这一关：明文 mDNS 谁都能伪造，
     * 没有它，同网段的人广播一个假身份就能把手机骗过去。
     */
    async function verifyServerAuth(sessionKey, message, expectedHex) {
        const expected = String(expectedHex || '').trim().toLowerCase();
        if (!expected) return false;
        const actual = await computeHmacSha256(sessionKey, message);
        if (actual.length !== expected.length) return false;
        let diff = 0;
        for (let i = 0; i < actual.length; i += 1) {
            diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
        }
        return diff === 0;
    }

    HD.auth = {
        computeHmacSha256,
        computeSignature,
        deriveSessionKey,
        generateDeviceId,
        randomNonce,
        parsePairUrl,
        buildAuthResponse,
        verifyServerAuth,
        pairWithLink,
        pairWithPin,
    };
})(window);
