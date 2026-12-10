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
    // 掉线满 5 秒才弹卡片：Wi-Fi 抖一下不该闪一张「当前设备未连接」出来。
    // 卡片出来后一直留着，连不连由用户点「立即连接」，客户端不做定时重试。
    const OFFLINE_PROMPT_MS = 5000;

    let offlinePromptTimer = null;

    function render() {
        const container = document.getElementById('host-switcher-bar');
        if (!container) return;
        container.innerHTML = '';

        const state = HD.state.get();
        let activeButton = null;
        for (const host of HD.state.orderedHosts()) {
            const isActive = host.id === state.activeHostId;
            const button = document.createElement('button');
            button.type = 'button';
            button.className = `px-3.5 py-1.5 rounded-full text-xs flex items-center gap-2 shrink-0 select-none transition active:scale-95 ${
                isActive
                    ? 'bg-miSolid text-miSolidText shadow-sm font-semibold'
                    : 'bg-miCard text-miTextMain border border-miBorder hover:bg-miHover font-medium'
            }`;

            const dot = host.online
                ? '<span class="w-2 h-2 rounded-full bg-miGreen mi-dot-pulse shrink-0"></span>'
                : '<span class="w-2 h-2 rounded-full bg-miMute shrink-0"></span>';

            // 延迟数字对操作没有任何指导意义（局域网里都是个位数毫秒），在线就不显示多余信息。
            // 只有掉线时才需要一个词，说明这台为什么点不动。
            const status = host.online
                ? ''
                : `<span class="text-[11px] text-miTextSub">${
                      host.needsRepair ? t('待重配') : t('离线')
                  }</span>`;

            button.innerHTML = `
                ${dot}
                <span class="truncate max-w-[120px]"></span>
                ${status}
            `;
            button.querySelector('span.truncate').textContent = host.name;
            bindHostButton(button, host);
            if (isActive) activeButton = button;
            container.appendChild(button);
        }

        const addButton = document.createElement('button');
        addButton.type = 'button';
        // 首次启动教程要拿它当锚点：重绘时节点会换，id 得跟着重建。
        addButton.id = 'btn-add-host';
        addButton.className =
            'px-3.5 py-1.5 rounded-full bg-miCard hover:bg-miBlueSoft border border-dashed border-miBorder text-xs font-medium text-miBlue flex items-center gap-1 shrink-0 active:scale-95 transition';
        addButton.innerHTML = `<i data-lucide="plus" class="w-3.5 h-3.5"></i><span>${t('添加设备')}</span>`;
        addButton.addEventListener('click', () => {
            if (HD.haptic) HD.haptic(10);
            HD.ui.pairing.open();
        });
        container.appendChild(addButton);

        if (global.lucide) global.lucide.createIcons();
        // 排序变化后当前设备的胶囊可能被挤出横向视口，无动画带回可见区。
        if (activeButton && activeButton.scrollIntoView) {
            activeButton.scrollIntoView({ block: 'nearest', inline: 'nearest' });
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
        HD.ui.toast.show(
            t('已切换至「{name}」', { name: host.name }),
            host.online ? 'success' : 'warn'
        );
    }

    /** 点一下切过去，按住不放弹「移除这台电脑」。 */
    function bindHostButton(button, host) {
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
            selectHost(host.id);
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

    /** 掉线满 5 秒才弹；没满就排一次到点重画，不靠心跳/定时轮询。 */
    function scheduleOfflinePrompt(host) {
        if (offlinePromptTimer) {
            clearTimeout(offlinePromptTimer);
            offlinePromptTimer = null;
        }
        if (!host || host.online || host.needsRepair) return;
        const since = Number(host.offlineAt) || 0;
        if (!since) return;
        const left = OFFLINE_PROMPT_MS - (Date.now() - since);
        if (left <= 0) return;
        offlinePromptTimer = setTimeout(() => {
            offlinePromptTimer = null;
            syncHeader();
        }, left);
    }

    function syncHeader() {
        const host = HD.state.getActiveHost();
        const title = document.getElementById('header-title');
        const offlineBanner = document.getElementById('offline-banner');
        if (title) title.textContent = host ? `HanDeck · ${host.name}` : 'HanDeck';
        syncVersions(host);
        if (!host) {
            scheduleOfflinePrompt(null);
            if (offlineBanner) offlineBanner.classList.add('hidden');
            return;
        }
        if (!offlineBanner) return;

        // 待重配不是「掉线」：它要用户去电脑上重新配对，不该等 5 秒才提示。
        const needsRepair = !host.online && !!host.needsRepair;
        const since = Number(host.offlineAt) || 0;
        const stale =
            !host.online && !needsRepair && since > 0 && Date.now() - since >= OFFLINE_PROMPT_MS;

        if (host.online || (!needsRepair && !stale)) {
            offlineBanner.classList.add('hidden');
        } else {
            offlineBanner.classList.remove('hidden');
            const label = document.getElementById('offline-host-ip');
            if (label) label.textContent = t('点右侧重新连接');
        }
        scheduleOfflinePrompt(host);
    }

    HD.ui.hosts = { render, selectHost, syncAll, syncHeader };
})(window);
