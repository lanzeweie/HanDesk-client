/* 纯 JS PBKDF2 的干活线程：10 万轮在主线程会冻几十秒，挪到这里界面照常响应。
   必须是同源真实文件（CSP 的 worker-src 'self' 不放行 blob:），
   所以 hash-core.js 用 importScripts 拉进来，而不是拼字符串造 worker。 */
importScripts('hash-core.js');

self.onmessage = function (event) {
    const data = event.data || {};
    const id = data.id;
    try {
        // Uint8Array 走结构化克隆原样过来，不用再编码一次。
        const bytes = self.HanDeckHash.pbkdf2Sha256Bytes(
            data.password,
            data.salt,
            data.iterations,
            data.keyLength
        );
        let hex = '';
        for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
        self.postMessage({ id, hex });
    } catch (err) {
        self.postMessage({ id, error: String((err && err.message) || err) });
    }
};
