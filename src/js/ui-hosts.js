/* 顶部多主机胶囊栏：渲染、切换与在线状态。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    /** 取译文。i18n 缺失时退回原文。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    // 长按多久算「要管理这台设备」而不是「切过去」。
    const LONG_PRESS_MS = 550;
    const MOVE_TOLERANCE_PX = 10;

    // 胶囊只有四种长相：在线 / 连接中 / 离线 / 待重配。
    // 圆点和状态词就是全部表达，不另立一套样式。
    const DOT_CLASS = {
        online: 'w-2 h-2 rounded-full bg-miGreen mi-dot-pulse shrink-0',
        connecting: 'w-2 h-2 rounded-full bg-miBlue mi-dot-pulse shrink-0',
        offline: 'w-2 h-2 rounded-full bg-miMute shrink-0',
        repair: 'w-2 h-2 rounded-full bg-miMute shrink-0',
    };
    const STATUS_TEXT = { online: '', connecting: '连接中', offline: '离线', repair: '待重配' };
    const HOST_BUTTON_BASE_CLASS =
        'px-3.5 py-1.5 rounded-full text-xs flex items-center gap-2 shrink-0 select-none transition active:scale-95';
    const HOST_BUTTON_ACTIVE_CLASS = 'bg-miSolid text-miSolidText shadow-sm font-semibold';
    const HOST_BUTTON_INACTIVE_CLASS =
        'bg-miCard text-miTextMain border border-miBorder hover:bg-miHover font-medium';

    /** 一台电脑在胶囊上该长什么样。握手中间态也算「连接中」，不许闪成离线。 */
    function visualOf(host) {
        if (!host) return 'offline';
        if (host.needsRepair) return 'repair';
        const state = host.connectionState;
        if (state === 'ready' || state === 'background') return 'online';
        if (state === 'recovering') return host.online ? 'online' : 'connecting';
        if (state === 'connecting' || state === 'challenge_wait' || state === 'auth_verifying') {
            return 'connecting';
        }
        return 'offline';
    }

    function createHostButton(hostId) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.hostId = hostId;
        // 圆点和状态词常驻：换状态时只改 class 和文本，不重建节点、不重跑图标扫描。
        button.innerHTML = `
            <span class="js-host-dot"></span>
            <span class="truncate max-w-[120px]"></span>
            <span class="js-host-status text-[11px] text-miTextSub"></span>
        `;
        bindHostButton(button, hostId);
        return button;
    }

    function applyHostVisual(button, visual) {
        if (button.dataset.visual !== visual) {
            button.dataset.visual = visual;
            const dot = button.querySelector('.js-host-dot');
            if (dot) dot.className = `js-host-dot ${DOT_CLASS[visual]}`;
        }
        const status = button.querySelector('.js-host-status');
        if (!status) return;
        const label = STATUS_TEXT[visual] ? t(STATUS_TEXT[visual]) : '';
        if (status.textContent !== label) status.textContent = label;
        status.classList.toggle('hidden', !label);
    }

    function render(options) {
        const revealActive = !!(options && options.revealActive);
        const container = document.getElementById('host-switcher-bar');
        if (!container) return;
        const previousScrollLeft = container.scrollLeft;

        const state = HD.state.get();
        const hosts = HD.state.orderedHosts();
        const desiredIds = new Set(hosts.map((host) => host.id));
        const existingButtons = new Map();
        for (const child of Array.from(container.children)) {
            const hostId = child.dataset && child.dataset.hostId;
            if (!hostId) continue;
            if (existingButtons.has(hostId) || !desiredIds.has(hostId)) {
                child.remove();
                continue;
            }
            existingButtons.set(hostId, child);
        }

        let addButton = container.querySelector('#btn-add-host');
        if (!addButton) {
            addButton = document.createElement('button');
            addButton.type = 'button';
            // 首次启动教程要拿它当锚点：节点只建一次，后续重排不再换掉锚点。
            addButton.id = 'btn-add-host';
            addButton.className =
                'px-3.5 py-1.5 rounded-full bg-miCard hover:bg-miBlueSoft border border-dashed border-miBorder text-xs font-medium text-miBlue flex items-center gap-1 shrink-0 active:scale-95 transition';
            addButton.innerHTML = `<i data-lucide="plus" class="w-3.5 h-3.5"></i><span>${t('添加设备')}</span>`;
            addButton.addEventListener('click', () => {
                if (HD.haptic) HD.haptic(10);
                HD.ui.pairing.open();
            });
            container.appendChild(addButton);
        } else {
            const label = addButton.querySelector('span');
            const nextLabel = t('添加设备');
            if (label && label.textContent !== nextLabel) label.textContent = nextLabel;
            if (addButton.parentNode !== container || container.lastElementChild !== addButton) {
                container.appendChild(addButton);
            }
        }

        let activeButton = null;
        const orderedButtons = [];
        for (const host of hosts) {
            const isActive = host.id === state.activeHostId;
            const button = existingButtons.get(host.id) || createHostButton(host.id);
            const nextClass = `${HOST_BUTTON_BASE_CLASS} ${
                isActive ? HOST_BUTTON_ACTIVE_CLASS : HOST_BUTTON_INACTIVE_CLASS
            }`;
            if (button.className !== nextClass) button.className = nextClass;
            const name = button.querySelector('span.truncate');
            const nextName = host.name == null ? '' : String(host.name);
            if (name && name.textContent !== nextName) name.textContent = nextName;
            applyHostVisual(button, visualOf(host));
            if (isActive) activeButton = button;
            orderedButtons.push(button);
        }

        // 从后往前对齐目标顺序；顺序没变时零 DOM 移动。
        let nextSibling = addButton;
        for (let i = orderedButtons.length - 1; i >= 0; i--) {
            const button = orderedButtons[i];
            if (button.nextElementSibling !== nextSibling) {
                container.insertBefore(button, nextSibling);
            }
            nextSibling = button;
        }

        // 仅在「添加设备」按钮刚出现时补一次图标扫描；稳态重绘不再全页扫描。
        if (global.lucide && addButton.querySelector('[data-lucide]')) global.lucide.createIcons();
        // 状态变化只刷新内容并保留用户滑到的位置；仅启动定位和新增设备显式收回当前设备。
        if (revealActive && activeButton && activeButton.scrollIntoView) {
            activeButton.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        } else {
            container.scrollLeft = previousScrollLeft;
        }
    }

    function selectHost(hostId) {
        const state = HD.state.get();
        if (state.activeHostId === hostId) return;
        const target = HD.state.getHost(hostId);
        if (!target) return;
        if (HD.haptic) HD.haptic(10);
        HD.state.patchHost(hostId, {
            useCount: (Number(target.useCount) || 0) + 1,
            lastUsedAt: Date.now(),
        });
        HD.store.saveHosts(HD.state.get().hosts).catch(() => {});
        HD.state.setActiveHost(hostId);
        // 新主机的指令列表要马上拉一次：内存里留的是它自己那份，可能是空的或过期的。
        // 只在切换时发，不放进渲染路径，免得每帧一条 GET_ORDERLIST。
        if (HD.ui.bento) HD.ui.bento.syncOrderList();
        const host = HD.state.getActiveHost();
        // 离线设备只切换为当前设备，不自动重连；连接只由「立即连接」显式触发。
        HD.ui.toast.show(
            t('已切换至「{name}」', { name: host.name }),
            host.online ? 'success' : 'warn'
        );
    }

    /** 点一下切过去，按住不放弹「移除这台电脑」。 */
    function bindHostButton(button, hostId) {
        let timer = null;
        let longPressed = false;
        let startX = 0;
        let startY = 0;

        function stopTimer() {
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
        }

        button.addEventListener('pointerdown', (event) => {
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            longPressed = false;
            startX = event.clientX;
            startY = event.clientY;
            stopTimer();
            timer = setTimeout(() => {
                timer = null;
                const host = HD.state.getHost(hostId);
                if (!host) return;
                longPressed = true;
                if (HD.haptic) HD.haptic(18);
                askRemove(host);
            }, LONG_PRESS_MS);
        });

        button.addEventListener('pointermove', (event) => {
            if (!timer) return;
            if (
                Math.abs(event.clientX - startX) > MOVE_TOLERANCE_PX ||
                Math.abs(event.clientY - startY) > MOVE_TOLERANCE_PX
            ) {
                stopTimer();
            }
        });

        ['pointerup', 'pointercancel', 'pointerleave'].forEach((name) => {
            button.addEventListener(name, stopTimer);
        });

        button.addEventListener('click', (event) => {
            if (longPressed) {
                // 长按松手也会来一次 click，别让它顺手把设备切过去。
                longPressed = false;
                event.preventDefault();
                return;
            }
            selectHost(hostId);
        });

        // 手机上长按按钮会弹系统的复制菜单，挡住它。
        button.addEventListener('contextmenu', (event) => event.preventDefault());
    }

    function askRemove(host) {
        const backdrop = document.getElementById('confirm-sheet-backdrop');
        const title = document.getElementById('confirm-sheet-title');
        const desc = document.getElementById('confirm-sheet-desc');
        const execButton = document.getElementById('confirm-sheet-exec-btn');
        if (!backdrop || !execButton) return;

        if (title) title.textContent = t('移除「{name}」？', { name: host.name });
        if (desc) desc.textContent = t('这台手机会删掉它的配对密钥并断开连接，下次要用得重新扫码。');
        execButton.textContent = t('移除');
        execButton.onclick = () => {
            HD.ui.bento.closeConfirmSheet();
            if (HD.haptic) HD.haptic(20);
            forgetHost(host);
        };
        backdrop.classList.remove('hidden');
    }

    /** 只管这台手机自己：断开连接、删密钥、从列表划掉。电脑那边的白名单在编辑器里清。 */
    async function forgetHost(host) {
        HD.pool.disconnect(host.id);
        await HD.store.deleteSessionKey(host.id);
        HD.state.removeHost(host.id);
        await HD.store.saveHosts(HD.state.get().hosts);
        // 那套自定指令属于被删掉的电脑，连它那份列表一起删。
        HD.state.forgetOrderList(host.id);
        HD.ui.bento.render();
        // 删掉的可能是当前这台：新的当前主机要重新拉一次自己的列表。
        HD.ui.bento.syncOrderList();
        HD.ui.toast.show(t('已移除「{name}」', { name: host.name }), 'success');
    }

    function syncAll() {
        if (HD.ui.sliders) HD.ui.sliders.syncFromState();
        if (HD.ui.media) HD.ui.media.syncFromState();
        // 状态条跟着切主机一起重画：上一台电脑的 CPU/GPU 数字不能留在屏幕上。
        if (HD.ui.telemetry) HD.ui.telemetry.syncFromState();
        if (HD.ui.bento) HD.ui.bento.render();
        syncHeader();
    }

    /**
     * 版本号分两段：`app` 恒显示且是主段，`host` 只有连上才出现、配色更淡。
     * 不用「·」这类字符拼接，靠间距 + 一根竖线分区，等宽字体保证数字不抖。
     */
    function syncVersions(host) {
        const appEl = document.getElementById('subtitle-app');
        const hostEl = document.getElementById('subtitle-host');
        const sepEl = document.getElementById('subtitle-sep');
        if (appEl) appEl.textContent = `app v${HD.VERSION}`;

        const showHost = !!(host && host.online && host.version);
        if (sepEl) sepEl.classList.toggle('hidden', !showHost);
        if (hostEl) {
            hostEl.classList.toggle('hidden', !showHost);
            hostEl.textContent = showHost ? `host v${host.version}` : '';
        }
    }

    /**
     * 只重画这一台的状态点和状态词。
     * 一条连接的状态每秒可能变好几次，整条胶囊栏重建一次要重跑全页图标扫描，
     * 那条路只留给「增删设备 / 切设备 / 改名 / 换语言 / 排序真的变了」。
     */
    function syncHostStatus(hostId) {
        const host = HD.state.getHost(hostId);
        if (!host) return;
        const button = document.querySelector(`#host-switcher-bar [data-host-id="${hostId}"]`);
        if (!button) return;
        const next = visualOf(host);
        if (button.dataset.visual === next) return;
        applyHostVisual(button, next);
    }

    function syncHeader() {
        const host = HD.state.getActiveHost();
        const title = document.getElementById('header-title');
        const offlineBanner = document.getElementById('offline-banner');
        if (title) title.textContent = host ? `HanDeck · ${host.name}` : 'HanDeck';
        syncVersions(host);
        if (!host || !offlineBanner) {
            if (offlineBanner) offlineBanner.classList.add('hidden');
            return;
        }

        // 只有真的落定离线（或需要重配）才出卡片。恢复中、连接中都不打扰：
        // 那两段胶囊上已经写着「连接中」，再弹一张卡只会让人以为又断了一次。
        const show = host.needsRepair || host.connectionState === 'disconnected';
        if (!show) {
            offlineBanner.classList.add('hidden');
            return;
        }
        offlineBanner.classList.remove('hidden');
        const label = document.getElementById('offline-host-ip');
        if (label) label.textContent = t(host.needsRepair ? '需要重新配对' : '点右侧重新连接');
    }

    HD.ui.hosts = { render, selectHost, syncAll, syncHeader, syncHostStatus };
})(window);
