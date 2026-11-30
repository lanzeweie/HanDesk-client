/* 配对与加密：帧签名（HMAC-SHA256）+ 扫码配对 / 6 位口令配对。
   优先用 Web Crypto；在 http://192.168.x.x 这类非安全上下文里 `crypto.subtle`
   会被浏览器禁用，此时退回纯 JS 实现（SHA-256 / HMAC / PBKDF2），保证手机
   浏览器也能完成配对。两条路径输出必须逐字节一致。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});

    const PAIR_SCHEME = 'handeckd://pair';
    const PAIR_TIMEOUT_MS = 15000;
    const PBKDF2_ITERATIONS = 100000;

    function subtleAvailable() {
        return !!(global.crypto && global.crypto.subtle);
    }

    // ---------------------------------------------------------------- //
    // 纯 JS SHA-256 / HMAC / PBKDF2（非安全上下文兜底）
    // ---------------------------------------------------------------- //

    const SHA256_K = new Uint32Array([
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ]);

    function rotr32(value, bits) {
        return ((value >>> bits) | (value << (32 - bits))) >>> 0;
    }

    function sha256Bytes(input) {
        const length = input.length;
        const paddedLength = (((length + 9) + 63) >> 6) << 6;
        const buffer = new Uint8Array(paddedLength);
        buffer.set(input);
        buffer[length] = 0x80;

        const view = new DataView(buffer.buffer);
        const bitLength = length * 8;
        view.setUint32(paddedLength - 8, Math.floor(bitLength / 4294967296));
        view.setUint32(paddedLength - 4, bitLength >>> 0);

        const h = new Uint32Array([
            0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
        ]);
        const w = new Uint32Array(64);

        for (let offset = 0; offset < paddedLength; offset += 64) {
            for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
            for (let i = 16; i < 64; i += 1) {
                const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
                const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
                w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
            }

            let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
            for (let i = 0; i < 64; i += 1) {
                const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
                const ch = (e & f) ^ (~e & g);
                const t1 = (hh + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
                const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
                const maj = (a & b) ^ (a & c) ^ (b & c);
                const t2 = (s0 + maj) >>> 0;
                hh = g; g = f; f = e; e = (d + t1) >>> 0;
                d = c; c = b; b = a; a = (t1 + t2) >>> 0;
            }
            h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
            h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
            h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
            h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
        }

        const digest = new Uint8Array(32);
        const digestView = new DataView(digest.buffer);
        for (let i = 0; i < 8; i += 1) digestView.setUint32(i * 4, h[i]);
        return digest;
    }

    const HMAC_BLOCK = 64;

    function hmacSha256Bytes(key, message) {
        const normalizedKey = key.length > HMAC_BLOCK ? sha256Bytes(key) : key;
        const inner = new Uint8Array(HMAC_BLOCK + message.length);
        const outer = new Uint8Array(HMAC_BLOCK + 32);
        for (let i = 0; i < HMAC_BLOCK; i += 1) {
            const byte = i < normalizedKey.length ? normalizedKey[i] : 0;
            inner[i] = byte ^ 0x36;
            outer[i] = byte ^ 0x5c;
        }
        inner.set(message, HMAC_BLOCK);
        outer.set(sha256Bytes(inner), HMAC_BLOCK);
        return sha256Bytes(outer);
    }

    function pbkdf2Sha256Bytes(password, salt, iterations, keyLength) {
        const normalizedKey = password.length > HMAC_BLOCK ? sha256Bytes(password) : password;
        // U1 的输入长度随 salt 变化，用通用实现；后续每轮输入固定 32 字节，
        // 复用两块缓冲，避免 10 万次迭代里疯狂分配内存。
        const firstBlock = new Uint8Array(salt.length + 4);
        firstBlock.set(salt);
        firstBlock[salt.length + 3] = 1;

        const innerPad = new Uint8Array(HMAC_BLOCK + 32);
        const outerPad = new Uint8Array(HMAC_BLOCK + 32);
        for (let i = 0; i < HMAC_BLOCK; i += 1) {
            const byte = i < normalizedKey.length ? normalizedKey[i] : 0;
            innerPad[i] = byte ^ 0x36;
            outerPad[i] = byte ^ 0x5c;
        }

        let u = hmacSha256Bytes(normalizedKey, firstBlock);
        const result = Uint8Array.from(u);
        for (let round = 1; round < iterations; round += 1) {
            innerPad.set(u, HMAC_BLOCK);
            outerPad.set(sha256Bytes(innerPad), HMAC_BLOCK);
            u = sha256Bytes(outerPad);
            for (let i = 0; i < result.length; i += 1) result[i] ^= u[i];
        }
        return result.subarray(0, keyLength);
    }

    // ---------------------------------------------------------------- //

    function hexToBytes(hex) {
        const clean = String(hex || '').trim();
        if (clean.length % 2 !== 0) throw new Error('十六进制字符串长度为奇数');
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
        return bytesToHex(hmacSha256Bytes(keyBytes, messageBytes));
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

    /** 口令派生会话密钥：PBKDF2-SHA256(pin, mac, 100000) → 64 hex */
    async function deriveSessionKey(pin, mac) {
        const passwordBytes = new TextEncoder().encode(String(pin));
        const saltBytes = new TextEncoder().encode(String(mac));
        if (!subtleAvailable()) {
            return bytesToHex(pbkdf2Sha256Bytes(passwordBytes, saltBytes, PBKDF2_ITERATIONS, 32));
        }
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
            throw new Error('这段内容不是配对信息');
        }
        const query = text.split('?')[1] || '';
        const params = {};
        for (const chunk of query.split('&')) {
            if (!chunk) continue;
            const idx = chunk.indexOf('=');
            if (idx === -1) continue;
            params[decodeURIComponent(chunk.slice(0, idx))] = decodeURIComponent(chunk.slice(idx + 1));
        }
        if (!params.ip || !params.key) throw new Error('配对信息不完整，重新扫一次');
        return {
            ip: params.ip,
            port: Number(params.port || 5202),
            key: params.key,
            name: params.name || 'HanDeck 电脑',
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
                    reject(new Error('电脑没有回应，稍后重试'));
                }, timeout);
                waiters.push({ match, resolve, timer });
            });
        }

        const opened = new Promise((resolve, reject) => {
            ws.addEventListener('open', () => resolve());
            ws.addEventListener('error', () => reject(new Error('连不上这台电脑，确认它开着、和手机连着同一个 Wi-Fi')));
            setTimeout(() => reject(new Error('连接超时，稍后重试')), PAIR_TIMEOUT_MS);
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
            if (!serverMac) throw new Error('这台电脑的版本不支持口令配对，请改用扫码');

            // 10 万次 PBKDF2：手机上约 1–3 秒，纯 JS 兜底时更久，所以状态提示先刷出来。
            const sessionKey = await deriveSessionKey(pin, serverMac);
            const deviceId = generateDeviceId();
            const deviceName = name || '我的手机';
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
                throw new Error(reason === 'hmac_fail' ? '口令不对，或者已经过期' : reasonText(reason));
            }
            return {
                id: deviceId,
                name: deviceName,
                ip: address,
                sessionKey,
                version: (reply.payload || {}).server_version || null,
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
            const name = parsed.name;
            const payload = {
                device_id: deviceId,
                device_name: name,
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
            return {
                id: deviceId,
                name: name || parsed.name,
                ip: address,
                sessionKey: parsed.key,
                version: (reply.payload || {}).server_version || null,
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
        return map[reason] || '配对失败，请在电脑上重新点「配对新设备」';
    }

    HD.auth = {
        computeHmacSha256,
        computeSignature,
        deriveSessionKey,
        generateDeviceId,
        randomNonce,
        parsePairUrl,
        buildAuthResponse,
        pairWithLink,
        pairWithPin,
    };
})(window);
