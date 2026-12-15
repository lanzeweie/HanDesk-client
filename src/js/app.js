/* 应用入口：装配各模块、绑定静态控件、恢复已配对主机并拉起连接。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    /** 取译文。i18n 模块缺失时退回原文，绝不因为一个文案拿不到就抛异常。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    // ------------------------------------------------------------------ #
    // 启动开屏
    // ------------------------------------------------------------------ #

    const splash = (function () {
        const node = document.getElementById('boot-splash');
        const startedAt = Date.now();
        let hidden = false;

        function hide(force) {
            if (hidden || !node) return;
            hidden = true;
            // 装配得再快也留半秒：开屏一闪而过反而像闪屏。
            const wait = force ? 0 : Math.max(0, 480 - (Date.now() - startedAt));
            setTimeout(() => {
                node.classList.add('is-hidden');
                setTimeout(() => node.remove(), 260);
            }, wait);
        }

        // boot 抛异常时不能一直停在开屏上。
        setTimeout(() => hide(true), 8000);
        return { hide };
    })();

    // ------------------------------------------------------------------ #
    // 应用名与原生窗口标题
    // ------------------------------------------------------------------ #

    function applyBranding() {
        const name = HD.APP_NAME || 'HanDeck';
        document.title = t('{name} · 桌面智能遥控器', { name });
        const meta = document.querySelector('meta[name="apple-mobile-web-app-title"]');
        if (meta) meta.setAttribute('content', name);

        // 桌面外壳的原生标题也跟着语言走；移动端没有窗口标题，命令是空实现。
        const core = global.__TAURI__ && global.__TAURI__.core;
        if (core && typeof core.invoke === 'function') {
            try {
                const result = core.invoke('set_window_title', { title: name });
                if (result && typeof result.catch === 'function') result.catch(() => {});
            } catch (err) {
                /* 老外壳没这条命令：沿用配置里的 HanDeck */
            }
        }
    }

    const TAB_ACTIVE =
        'h-10 rounded-full bg-miBlue text-white font-semibold text-xs flex items-center justify-center gap-1.5 transition shadow-sm shadow-blue-500/20';
    const TAB_IDLE =
        'h-10 rounded-full text-miTextSub hover:text-miTextMain font-medium text-xs flex items-center justify-center gap-1.5 transition';

    // ------------------------------------------------------------------ #
    // 触觉反馈
    // ------------------------------------------------------------------ #

    function haptic(durationMs) {
        const ms = durationMs || 12;
        const tauri = global.__TAURI__;
        if (tauri && tauri.haptics && typeof tauri.haptics.vibrate === 'function') {
            try {
                const result = tauri.haptics.vibrate(ms);
                if (result && typeof result.catch === 'function') result.catch(() => {});
            } catch (err) {
                /* 无马达设备：静默 */
            }
            return;
        }
        if (navigator.vibrate) {
            try {
                navigator.vibrate(ms);
            } catch (err) {
                /* 忽略 */
            }
        }
    }

    HD.haptic = haptic;

    // ------------------------------------------------------------------ #
    // 屏幕常亮（Tauri 原生命令）
    // ------------------------------------------------------------------ #

    /** 手机架在床头当遥控器时不能锁屏：App 进后台必须关掉，否则整晚亮着费电。 */
    function keepAwake(enable) {
        const core = global.__TAURI__ && global.__TAURI__.core;
        // 浏览器预览里没有这个桥，静默跳过。
        if (!core || typeof core.invoke !== 'function') return;
        try {
            const result = core.invoke('keep_awake', { enable: !!enable });
            if (result && typeof result.catch === 'function') result.catch(() => {});
        } catch (err) {
            /* 老版本外壳没实现这条命令：不影响前面的功能 */
        }
    }

    HD.keepAwake = keepAwake;

    // ------------------------------------------------------------------ #
    // 调试抽屉
    // ------------------------------------------------------------------ #

    const debug = (function () {
        // 默认关：日志面板是给开发者排查连接问题时临时开的，关着时连 DOM 都不该往里写。
        let enabled = false;

        function setEnabled(flag) {
            enabled = !!flag;
        }

        function append(direction, payload) {
            if (!enabled) return;
            const list = document.getElementById('ws-log-list');
            if (!list) return;
            const isTx = direction === 'TX';
            const row = document.createElement('div');
            row.className = 'p-3 rounded-2xl border bg-miCard border-miBorder';
            const time = new Date().toTimeString().split(' ')[0];
            row.innerHTML = `
                <div class="flex items-center justify-between mb-1">
                    <span class="font-semibold ${isTx ? 'text-miBlue' : 'text-miGreen'}">${
                        isTx ? t('发送指令 (TX)') : t('收到回执 (RX)')
                    }</span>
                    <span class="text-miTextSub">${time}</span>
                </div>
                <pre class="text-miTextMain whitespace-pre-wrap break-all leading-relaxed font-mono text-[10px]"></pre>
            `;
            row.querySelector('pre').textContent = JSON.stringify(payload, null, 2);
            list.prepend(row);
            while (list.children.length > HD.protocol.LOG_LIMIT) {
                list.removeChild(list.lastChild);
            }
            const badge = document.getElementById('ws-packet-badge');
            if (badge) {
                badge.classList.add('scale-150');
                setTimeout(() => badge.classList.remove('scale-150'), 150);
            }
        }

        function open() {
            const drawer = document.getElementById('debug-drawer');
            if (!drawer) return;
            drawer.classList.remove('hidden');
            if (HD.ui.back) HD.ui.back.push('debug', close);
        }

        function close() {
            const drawer = document.getElementById('debug-drawer');
            if (!drawer) return;
            drawer.classList.add('hidden');
            if (HD.ui.back) HD.ui.back.release('debug');
        }

        function toggle() {
            const drawer = document.getElementById('debug-drawer');
            if (!drawer) return;
            haptic(10);
            if (drawer.classList.contains('hidden')) open();
            else close();
        }

        function clear() {
            const list = document.getElementById('ws-log-list');
            if (list) list.innerHTML = '';
        }

        return { append, open, close, toggle, clear, setEnabled };
    })();

    HD.ui.debug = debug;

    // ------------------------------------------------------------------ #
    // 添加电脑：扫码 → 粘贴 → 连接
    // ------------------------------------------------------------------ #

    const pairing = (function () {
        const DEFAULT_PORT = 5202;
        // 每次开/关配对弹窗都加一：扫描要跑 5 秒，回来时靠它确认结果还属于当前这一次。
        let pairSession = 0;
        // 只允许最后一次点击的扫描收尾：旧扫描回来时别把新一轮的按钮状态踩掉。
        let scanTicket = 0;

        function setStatus(text, tone) {
            const el = document.getElementById('pair-status');
            if (!el) return;
            el.textContent = text || '';
            el.className = `text-[11px] leading-relaxed min-h-[16px] ${
                tone === 'error' ? 'text-miRed' : tone === 'ok' ? 'text-miGreen' : 'text-miTextSub'
            }`;
        }

        function togglePinForm() {
            const form = document.getElementById('pin-form');
            if (!form) return;
            haptic(10);
            form.classList.toggle('hidden');
            form.classList.toggle('flex', !form.classList.contains('hidden'));
        }

        function open() {
            const modal = document.getElementById('pairing-modal');
            if (!modal) return;
            pairSession += 1;
            haptic(10);
            setStatus('');
            const input = document.getElementById('pair-link-input');
            if (input) input.value = '';
            const form = document.getElementById('pin-form');
            if (form) {
                form.classList.add('hidden');
                form.classList.remove('flex');
            }
            const ipInput = document.getElementById('pair-host-ip');
            if (ipInput) ipInput.value = '';
            const pinInput = document.getElementById('pair-pin-input');
            if (pinInput) pinInput.value = '';
            renderScannedHosts([]);
            modal.classList.remove('hidden');
            if (HD.ui.back) HD.ui.back.push('pairing', close);
        }

        function close() {
            pairSession += 1;
            const modal = document.getElementById('pairing-modal');
            if (modal) modal.classList.add('hidden');
            if (HD.ui.back) HD.ui.back.release('pairing');
        }

        async function persistHost(host) {
            // 同一台电脑换 IP 后重新配对会拿到新的手机 device_id：
            // 旧胶囊和旧密钥一起清掉，否则顶栏会留一条永远连不上的同名设备。
            if (host.serverId) {
                const stale = HD.state
                    .get()
                    .hosts.filter((h) => h.id !== host.id && h.serverId === host.serverId);
                for (const old of stale) {
                    HD.pool.disconnect(old.id);
                    // 先摘状态再等落盘：删除密钥是异步的，期间在途的扫描不该还能把它重新连起来。
                    HD.state.removeHost(old.id);
                    HD.state.forgetOrderList(old.id);
                    await HD.store.deleteSessionKey(old.id);
                }
            }
            host.online = false;
            host.needsRepair = false;
            host.state = host.state || {};
            host.useCount = 1;
            host.lastUsedAt = Date.now();
            await HD.store.saveSessionKey(host.id, host.sessionKey);
            HD.state.addHost(host);
            await HD.store.saveHosts(HD.state.get().hosts);

            // 渲染失败绝不能阻断连接：先把 WebSocket 拉起来，UI 慢一点无所谓。
            try {
                HD.ui.hosts.render({ revealActive: true });
                HD.ui.hosts.syncAll();
            } catch (err) {
                console.error('[pairing] 渲染失败', err);
                debug.append('RX', { event: 'RENDER_FAILED', message: String((err && err.message) || err) });
            }

            try {
                await HD.pool.connect(host, { force: true });
            } catch (err) {
                console.error('[pairing] 连接失败', err);
                debug.append('RX', { event: 'CONNECT_FAILED', message: String((err && err.message) || err) });
                HD.ui.toast.show(
                    t('已保存「{name}」，但连接失败，点顶栏「立即连接」重试', { name: host.name }),
                    'warn'
                );
            }
        }

        function parseInput() {
            const input = document.getElementById('pair-link-input');
            return input ? input.value : '';
        }

        async function connectFromText(raw) {
            const text = String(raw || '').trim();
            if (!text) {
                setStatus(t('先把扫码结果粘贴进来'), 'error');
                return;
            }
            if (!text.startsWith('handeckd://pair')) {
                setStatus(t('这看起来不是 HanDeck 的配对内容'), 'error');
                return;
            }

            const button = document.getElementById('btn-parse-pair-link');
            if (button) {
                button.disabled = true;
                button.classList.add('opacity-60');
            }
            haptic(12);
            setStatus(t('正在连接…'));
            try {
                const host = await HD.auth.pairWithLink(text);
                setStatus(t('已添加「{name}」', { name: host.name }), 'ok');
                await persistHost(host);
                close();
                haptic(22);
                HD.ui.toast.show(t('已添加「{name}」', { name: host.name }), 'success');
            } catch (err) {
                setStatus((err && err.message) || t('连接失败，请重试'), 'error');
                haptic(20);
            } finally {
                if (button) {
                    button.disabled = false;
                    button.classList.remove('opacity-60');
                }
            }
        }

        /** 读剪贴板只是便利入口；非安全上下文下浏览器不给，长按输入框手动粘贴即可。 */
        async function readClipboard() {
            try {
                const text = await navigator.clipboard.readText();
                const input = document.getElementById('pair-link-input');
                if (input) input.value = String(text || '').trim();
                if (!text) {
                    setStatus(t('剪贴板是空的'), 'error');
                    return;
                }
                await connectFromText(text);
            } catch (err) {
                setStatus(t('浏览器不让读剪贴板，长按输入框手动粘贴'), 'error');
            }
        }

        /** 扫码失败时把原生错误码翻成人话；认不出的走兜底。 */
        const SCAN_ERRORS = {
            camera_permission_denied: '没拿到相机权限，去系统设置里给这个应用打开相机',
            camera_unavailable: '相机没启动起来，退出重进再试',
        };

        /** 真机扫码：调起后置摄像头，扫到就直接连，不用再点「连接」。 */
        async function scanQr() {
            const core = nativeCore();
            const button = document.getElementById('btn-scan-qr');
            if (!core || !button) return;

            haptic(10);
            button.disabled = true;
            button.classList.add('opacity-60');
            setStatus(t('把电脑上的二维码放进取景框'));
            try {
                const outcome = await core.invoke('plugin:handeck-scanner|scan_qr');
                if (!outcome) {
                    setStatus(t('已取消扫码'));
                    return;
                }
                if (outcome.error) {
                    setStatus(t(SCAN_ERRORS[outcome.error] || '扫码没打开，再试一次'), 'error');
                    haptic(20);
                    return;
                }
                const text = String(outcome.text || '').trim();
                if (!text) {
                    setStatus(t('没扫到内容，再扫一次'), 'error');
                    haptic(20);
                    return;
                }
                const input = document.getElementById('pair-link-input');
                if (input) input.value = text;
                await connectFromText(text);
            } catch (err) {
                setStatus(t('扫码没打开，再试一次'), 'error');
                debug.append('RX', {
                    event: 'SCAN_FAILED',
                    message: String((err && err.message) || err),
                });
                haptic(20);
            } finally {
                button.disabled = false;
                button.classList.remove('opacity-60');
            }
        }

        /** 口令配对：只要 IP + 6 位数字，口令在手机上算成密钥，明文不过网。 */
        async function startPinPairing() {
            const ip = ((document.getElementById('pair-host-ip') || {}).value || '').trim();
            const pin = ((document.getElementById('pair-pin-input') || {}).value || '').trim();

            if (!ip) {
                setStatus(t('先填电脑的 IP 地址'), 'error');
                return;
            }
            if (!/^\d{6}$/.test(pin)) {
                setStatus(t('口令是 6 位数字'), 'error');
                haptic(20);
                return;
            }

            const button = document.getElementById('btn-start-pair');
            if (button) {
                button.disabled = true;
                button.classList.add('opacity-60');
            }
            haptic(12);
            setStatus(t('正在核对口令…'));
            try {
                const host = await HD.auth.pairWithPin({
                    ip,
                    port: DEFAULT_PORT,
                    name: await HD.deviceName(),
                    pin,
                });
                setStatus(t('已添加「{name}」', { name: host.name }), 'ok');
                await persistHost(host);
                close();
                haptic(22);
                HD.ui.toast.show(t('已添加「{name}」', { name: host.name }), 'success');
            } catch (err) {
                setStatus((err && err.message) || t('连接失败，请重试'), 'error');
                haptic(20);
            } finally {
                if (button) {
                    button.disabled = false;
                    button.classList.remove('opacity-60');
                }
            }
        }

        /** Tauri 外壳的原生桥；浏览器预览里是 null。 */
        function nativeCore() {
            const core = global.__TAURI__ && global.__TAURI__.core;
            return core && typeof core.invoke === 'function' ? core : null;
        }

        /** 渲染扫描到的局域网主机下拉框，并把选中项 IP 同步到输入框。 */
        function renderScannedHosts(hosts) {
            const select = document.getElementById('pair-host-select');
            const ipInput = document.getElementById('pair-host-ip');
            if (!select) return;
            select.textContent = '';
            if (!hosts || !hosts.length) {
                select.classList.add('hidden');
                select.onchange = null;
                return;
            }
            for (const host of hosts) {
                const ip = String(host.ip).trim();
                const name = String(host.name || host.hostname || '').trim();
                const option = document.createElement('option');
                option.value = ip;
                // 设备名是电脑自己报的，只走 textContent，不拼 HTML。
                option.textContent = name && name !== ip ? `${name} · ${ip}` : ip;
                select.appendChild(option);
            }
            select.selectedIndex = 0;
            select.classList.remove('hidden');
            if (ipInput) ipInput.value = select.value;
            select.onchange = () => {
                if (ipInput) ipInput.value = select.value;
            };
        }

        /** 局域网扫描：列出同一网段里的电脑供选择，默认把第一台 IP 填进输入框。 */
        async function scanLan() {
            const core = nativeCore();
            const button = document.getElementById('btn-scan-lan');
            if (!core || !button) return;
            const session = pairSession;
            const ticket = ++scanTicket;
            const label = button.querySelector('.js-scan-label');
            haptic(10);
            button.disabled = true;
            button.classList.add('opacity-60');
            if (label) label.textContent = t('扫描中…');
            setStatus(t('正在扫描同一局域网的电脑…'));
            try {
                const found = await core.invoke('scan_mdns');
                if (session !== pairSession) return;
                const hosts = (Array.isArray(found) ? found : []).filter((h) => h && h.ip);
                if (!hosts.length) {
                    renderScannedHosts([]);
                    setStatus(t('没扫到，手动填 IP'), 'error');
                    return;
                }
                renderScannedHosts(hosts);
                setStatus(t('找到 {count} 台，选一台再填口令', { count: hosts.length }), 'ok');
                if (hosts.length > 1) haptic(12);
            } catch (err) {
                if (session !== pairSession) return;
                renderScannedHosts([]);
                setStatus(t('扫描失败，手动填 IP'), 'error');
            } finally {
                // 只有最后一次点击的那轮扫描负责收尾，避免旧扫描把新一轮的「扫描中…」抹掉。
                if (ticket === scanTicket) {
                    button.disabled = false;
                    button.classList.remove('opacity-60');
                    if (label) label.textContent = t('扫描局域网');
                }
            }
        }

        function init() {
            const closeButton = document.getElementById('btn-close-pairing');
            if (closeButton) closeButton.addEventListener('click', close);

            const pasteButton = document.getElementById('btn-paste-pair-link');
            if (pasteButton) pasteButton.addEventListener('click', readClipboard);

            const parseButton = document.getElementById('btn-parse-pair-link');
            if (parseButton) parseButton.addEventListener('click', () => connectFromText(parseInput()));

            const linkInput = document.getElementById('pair-link-input');
            if (linkInput) {
                linkInput.addEventListener('keydown', (event) => {
                    if (event.key === 'Enter') {
                        event.preventDefault();
                        connectFromText(linkInput.value);
                    }
                });
            }

            const pinToggle = document.getElementById('btn-toggle-pin');
            if (pinToggle) pinToggle.addEventListener('click', togglePinForm);

            const scanQrButton = document.getElementById('btn-scan-qr');
            if (scanQrButton) {
                // 浏览器里没有相机桥，按钮留着只会让人白点。
                if (nativeCore()) {
                    scanQrButton.classList.remove('hidden');
                    scanQrButton.classList.add('flex');
                    scanQrButton.addEventListener('click', scanQr);
                    const hint = document.getElementById('pair-hint');
                    if (hint) {
                        hint.textContent = t(
                            '电脑右下角托盘点「配对新手机」，点下面的「扫码配对」扫弹出的二维码。'
                        );
                    }
                } else {
                    scanQrButton.remove();
                }
            }

            const scanButton = document.getElementById('btn-scan-lan');
            if (scanButton) {
                // 浏览器里没有 mDNS 桥，按钮留着只会让人白点。
                if (nativeCore()) {
                    scanButton.classList.remove('hidden');
                    scanButton.classList.add('flex');
                    scanButton.addEventListener('click', scanLan);
                } else {
                    scanButton.remove();
                }
            }

            const startButton = document.getElementById('btn-start-pair');
            if (startButton) startButton.addEventListener('click', startPinPairing);

            const pinInput = document.getElementById('pair-pin-input');
            if (pinInput) {
                pinInput.addEventListener('input', () => {
                    pinInput.value = pinInput.value.replace(/[^0-9]/g, '');
                });
                pinInput.addEventListener('keydown', (event) => {
                    if (event.key === 'Enter') {
                        event.preventDefault();
                        startPinPairing();
                    }
                });
            }
        }

        return { open, close, init };
    })();

    HD.ui.pairing = pairing;

    // ------------------------------------------------------------------ #
    // 主 Tab 切换
    // ------------------------------------------------------------------ #

    function switchTab(tab) {
        const state = HD.state.get();
        if (state.currentTab === tab) return;
        haptic(10);
        // 离开内置命令页时把可能按住的左键放掉，免得回来还按着。
        if (HD.ui.trackpad) HD.ui.trackpad.releaseAll();
        HD.state.setTab(tab);

        const trackpad = document.getElementById('view-trackpad');
        const matrix = document.getElementById('view-matrix');
        const trackpadButton = document.getElementById('tab-btn-trackpad');
        const matrixButton = document.getElementById('tab-btn-matrix');

        if (tab === 'trackpad') {
            trackpad.classList.remove('hidden');
            trackpad.classList.add('flex');
            matrix.classList.add('hidden');
            matrix.classList.remove('flex');
            trackpadButton.className = TAB_ACTIVE;
            matrixButton.className = TAB_IDLE;
        } else {
            trackpad.classList.add('hidden');
            trackpad.classList.remove('flex');
            matrix.classList.remove('hidden');
            matrix.classList.add('flex');
            matrixButton.className = TAB_ACTIVE;
            trackpadButton.className = TAB_IDLE;
            HD.ui.bento.render();
            HD.ui.bento.syncOrderList();
        }
        if (global.lucide) global.lucide.createIcons();
    }

    HD.ui.shell = { switchTab };

    // ------------------------------------------------------------------ #
    // 启动
    // ------------------------------------------------------------------ #

    function bindStaticControls() {
        const trackpadTab = document.getElementById('tab-btn-trackpad');
        if (trackpadTab) trackpadTab.addEventListener('click', () => switchTab('trackpad'));
        const matrixTab = document.getElementById('tab-btn-matrix');
        if (matrixTab) matrixTab.addEventListener('click', () => switchTab('matrix'));

        const openDebug = document.getElementById('btn-open-debug');
        if (openDebug) openDebug.addEventListener('click', debug.toggle);
        const closeDebug = document.getElementById('btn-close-debug');
        if (closeDebug) closeDebug.addEventListener('click', debug.toggle);
        const clearLogs = document.getElementById('btn-clear-logs');
        if (clearLogs) clearLogs.addEventListener('click', debug.clear);

        const reconnect = document.getElementById('btn-reconnect');
        if (reconnect) {
            reconnect.addEventListener('click', () => {
                const host = HD.state.getActiveHost();
                if (!host) {
                    pairing.open();
                    return;
                }
                haptic(14);
                if (host.needsRepair) {
                    pairing.open();
                    HD.ui.toast.show(t('这台电脑需要重新配对'), 'warn');
                    return;
                }
                HD.pool.reconnectNow(host.id);
            });
        }
    }

    async function loadPersistedHosts() {
        const hosts = await HD.store.loadHosts();
        const lastActiveId = await HD.store.loadActiveHostId();
        for (const host of hosts) {
            host.online = false;
            host.needsRepair = false;
            host.serverId = host.serverId || null;
            host.version = host.version || null;
            host.state = host.state || {};
            host.useCount = Number(host.useCount) || 0;
            host.lastUsedAt = Number(host.lastUsedAt) || 0;
            host.sessionKey = await HD.store.loadSessionKey(host.id);
        }
        HD.state.setHosts(hosts);
        // 启动先认关闭前选中的那台；它要是已经从列表里消失，才按原有排序兜底。
        if (lastActiveId && hosts.some((h) => h.id === lastActiveId)) {
            HD.state.setActiveHost(lastActiveId);
        }
        return hosts;
    }

    async function boot() {
        bindStaticControls();
        // 语言先定，下面每一处渲染都要用它；static 文案也在这一步刷掉中文。
        if (HD.i18n) HD.i18n.init();
        applyBranding();
        // 主题：首帧由 theme-boot.js 定过了，这里接管系统主题变化与手动切换。
        if (HD.theme) HD.theme.init();
        // 先把标题栏填上，别让副标题空着闪一下再被 await 后的渲染盖掉。
        HD.ui.hosts.syncHeader();

        HD.ui.sliders.init();
        HD.ui.telemetry.init();
        HD.ui.trackpad.init();
        HD.ui.dpad.init();
        HD.ui.media.init();
        HD.ui.receipt.init();
        HD.ui.bento.init();
        HD.ui.update.init();
        HD.ui.about.init();
        pairing.init();

        // 换语言：静态文案由 i18n.apply 刷完，这里把 JS 拼出来的那几块重画一遍。
        if (HD.i18n) {
            HD.i18n.onChange(() => {
                if (HD.ui.hosts) {
                    HD.ui.hosts.render();
                    HD.ui.hosts.syncHeader();
                }
                if (HD.ui.bento) HD.ui.bento.render();
                if (HD.ui.sliders) HD.ui.sliders.syncFromState();
                if (HD.ui.media) HD.ui.media.syncFromState();
                if (HD.ui.telemetry) HD.ui.telemetry.syncFromState();
                if (HD.ui.dpad) HD.ui.dpad.renderShortcuts();
                // 气泡高度由文字长度决定，换语言后要重新量一次位置。
                if (HD.ui.onboarding) HD.ui.onboarding.relayout();
                applyBranding();
                if (global.lucide) global.lucide.createIcons();
            });
        }

        HD.state.on((reason) => {
            if (reason === 'hosts' || reason === 'activeHost') {
                HD.ui.hosts.render();
                HD.ui.hosts.syncAll();
            }
        });

        await loadPersistedHosts();
        HD.ui.hosts.render({ revealActive: true });
        HD.ui.hosts.syncAll();
        HD.ui.bento.render();

        // 第一次打开：三个气泡把「关于与外观 / 添加设备 / 自定指令」讲一遍，关掉后不再出现。
        HD.ui.onboarding.init();

        debug.append('RX', {
            event: 'APP_READY',
            hosts: HD.state.get().hosts.length,
            crypto:
                global.crypto && global.crypto.subtle
                    ? 'Web Crypto'
                    : t('纯 JS 兜底（非安全上下文）'),
        });

        HD.pool.bootstrap();
        // 当遥控器用的整段时间屏幕不该灭。
        keepAwake(true);

        document.addEventListener('visibilitychange', () => {
            // 进后台就别再常亮了（费电），回来再续上。
            keepAwake(document.visibilityState === 'visible');
            HD.pool.handleVisibility();
        });
        // 有些 WebView 从后台回来只派发 pageshow、不派发 visibilitychange；
        // 网络恢复也走同一入口：在线的验活，离线的顺手试连一次。
        window.addEventListener('pageshow', () => HD.pool.handleVisibility());
        window.addEventListener('online', () => HD.pool.handleVisibility());
        // 兜底：有些 Android WebView 只派发 hidden、不派发 visible，页面会一直以为自己在后台。
        // 焦点回来时只处理「自己以为在后台」的主机，已就绪的一概不打扰、也不多发 ping。
        window.addEventListener('focus', () => {
            keepAwake(true);
            HD.pool.handleFocus();
        });
        if (global.lucide) global.lucide.createIcons();

        // 主界面已经装配好，收掉开屏。
        splash.hide();

        // 版本检查放最后且不 await：最多 3 秒，连不上就当没更新，绝不影响启动。
        HD.ui.update.autoCheck();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})(window);
