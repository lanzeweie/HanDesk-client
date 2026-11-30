/* 顶部多主机胶囊栏：渲染、切换、在线状态与延迟展示。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    function render() {
        const container = document.getElementById('host-switcher-bar');
        if (!container) return;
        container.innerHTML = '';

        const state = HD.state.get();
        for (const host of state.hosts) {
            const isActive = host.id === state.activeHostId;
            const button = document.createElement('button');
            button.type = 'button';
            button.className = `px-3.5 py-1.5 rounded-full text-xs flex items-center gap-2 shrink-0 transition active:scale-95 ${
                isActive
                    ? 'bg-miTextMain text-white shadow-sm font-semibold'
                    : 'bg-white text-miTextMain border border-miBorder hover:bg-slate-50 font-medium'
            }`;

            const dot = host.online
                ? '<span class="w-2 h-2 rounded-full bg-miGreen mi-dot-pulse shrink-0"></span>'
                : '<span class="w-2 h-2 rounded-full bg-slate-300 shrink-0"></span>';

            const latency = host.online
                ? `<span class="text-[11px] tabular-nums ${isActive ? 'text-emerald-300' : 'text-miGreen'}">${
                      host.latency == null ? '--' : host.latency
                  }ms</span>`
                : `<span class="text-[11px] ${isActive ? 'text-slate-400' : 'text-miTextSub'}">${
                      host.needsRepair ? '待重配' : '离线'
                  }</span>`;

            button.innerHTML = `
                ${dot}
                <span class="truncate max-w-[120px]"></span>
                ${latency}
            `;
            button.querySelector('span.truncate').textContent = host.name;
            button.addEventListener('click', () => selectHost(host.id));
            container.appendChild(button);
        }

        const addButton = document.createElement('button');
        addButton.type = 'button';
        addButton.className =
            'px-3.5 py-1.5 rounded-full bg-white hover:bg-blue-50/60 border border-dashed border-slate-300 text-xs font-medium text-miBlue flex items-center gap-1 shrink-0 active:scale-95 transition';
        addButton.innerHTML = '<i data-lucide="plus" class="w-3.5 h-3.5"></i><span>添加设备</span>';
        addButton.addEventListener('click', () => {
            if (HD.haptic) HD.haptic(10);
            HD.ui.pairing.open();
        });
        container.appendChild(addButton);

        if (global.lucide) global.lucide.createIcons();
    }

    function selectHost(hostId) {
        const state = HD.state.get();
        if (state.activeHostId === hostId) return;
        if (HD.haptic) HD.haptic(10);
        HD.state.setActiveHost(hostId);
        render();
        syncAll();
        const host = HD.state.getActiveHost();
        HD.ui.toast.show(
            `已切换至「${host.name}」`,
            host.online ? 'success' : 'warn'
        );
    }

    function syncAll() {
        if (HD.ui.sliders) HD.ui.sliders.syncFromState();
        if (HD.ui.media) HD.ui.media.syncFromState();
        if (HD.ui.bento) HD.ui.bento.render();
        syncHeader();
    }

    function syncHeader() {
        const host = HD.state.getActiveHost();
        const title = document.getElementById('header-title');
        const subtitle = document.getElementById('header-subtitle');
        const offlineBanner = document.getElementById('offline-banner');
        if (title) title.textContent = host ? `HanDeck · ${host.name}` : 'HanDeck';
        if (subtitle) subtitle.textContent = host && host.version ? `v${host.version}` : 'v—';
        if (!host) {
            if (offlineBanner) offlineBanner.classList.add('hidden');
            return;
        }
        if (offlineBanner) {
            if (host.online) {
                offlineBanner.classList.add('hidden');
            } else {
                offlineBanner.classList.remove('hidden');
                const label = document.getElementById('offline-host-ip');
                if (label) label.textContent = '点右侧重新连接';
            }
        }
    }

    HD.ui.hosts = { render, selectHost, syncAll, syncHeader };
})(window);
