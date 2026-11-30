/* Bento 指令矩阵：由服务端下发的纯净元数据渲染，点击只发 action_id。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    const ACCENT_CLASS = {
        blue: 'bg-blue-50 text-miBlue',
        orange: 'bg-orange-50 text-miOrange',
        green: 'bg-emerald-50 text-miGreen',
        red: 'bg-red-50 text-red-500',
    };

    let pendingConfirm = null;

    function render() {
        const container = document.getElementById('bento-grid-container');
        const empty = document.getElementById('bento-empty');
        const badge = document.getElementById('matrix-count-badge');
        if (!container) return;

        const items = HD.state.get().orderList || [];
        container.innerHTML = '';
        if (badge) badge.textContent = items.length;
        if (empty) empty.classList.toggle('hidden', items.length > 0);

        for (const item of items) {
            const card = document.createElement('div');
            const span = item.span === 2 ? 'col-span-2' : 'col-span-1';

            if (item.type === 'button') {
                card.className = `${span} bg-white hover:bg-slate-50/70 rounded-[22px] border border-miBorder/80 shadow-mi-card p-4 flex flex-col justify-between gap-3.5 cursor-pointer active:scale-[0.97] transition select-none`;
                card.innerHTML = `
                    <div class="flex items-start justify-between">
                        <div class="w-10 h-10 rounded-2xl flex items-center justify-center ${
                            ACCENT_CLASS[item.accent] || ACCENT_CLASS.blue
                        }">
                            <i data-lucide="${item.icon || 'circle'}" class="w-5 h-5"></i>
                        </div>
                        ${
                            item.require_confirm
                                ? '<span class="text-[10px] font-medium px-2 py-0.5 rounded-full bg-red-50 text-red-500">需确认</span>'
                                : '<i data-lucide="chevron-right" class="w-4 h-4 text-slate-300"></i>'
                        }
                    </div>
                    <div>
                        <div class="text-[13px] font-semibold text-miTextMain" data-role="title"></div>
                        <div class="text-[11px] text-miTextSub mt-0.5 truncate" data-role="subtitle"></div>
                    </div>
                `;
                card.querySelector('[data-role="title"]').textContent = item.title;
                card.querySelector('[data-role="subtitle"]').textContent = item.subtitle || '';
                card.addEventListener('click', () => triggerButton(item));
            } else if (item.type === 'toggle') {
                const isOn = !!item.value;
                card.className = `${span} rounded-[22px] p-4 border transition cursor-pointer active:scale-[0.97] flex flex-col justify-between gap-3.5 select-none shadow-mi-card ${
                    isOn
                        ? 'bg-gradient-to-br from-blue-50/85 via-white to-white border-blue-200/90'
                        : 'bg-white border-miBorder/80'
                }`;
                card.innerHTML = `
                    <div class="flex items-center justify-between">
                        <div class="w-10 h-10 rounded-2xl flex items-center justify-center transition ${
                            isOn ? 'bg-miBlue text-white shadow-sm shadow-blue-500/25' : 'bg-[#F5F6F8] text-miTextSub'
                        }">
                            <i data-lucide="${item.icon || 'circle'}" class="w-5 h-5"></i>
                        </div>
                        <div class="w-11 h-6 rounded-full p-0.5 transition-colors flex items-center ${
                            isOn ? 'bg-miBlue justify-end' : 'bg-slate-200 justify-start'
                        }">
                            <div class="w-5 h-5 rounded-full bg-white shadow-sm"></div>
                        </div>
                    </div>
                    <div>
                        <div class="text-[13px] font-semibold text-miTextMain" data-role="title"></div>
                        <div class="text-[11px] mt-0.5 truncate ${
                            isOn ? 'text-miBlue font-medium' : 'text-miTextSub'
                        }" data-role="subtitle"></div>
                    </div>
                `;
                card.querySelector('[data-role="title"]').textContent = item.title;
                card.querySelector('[data-role="subtitle"]').textContent =
                    `${isOn ? '已开启' : '已关闭'} · ${item.subtitle || ''}`;
                card.addEventListener('click', () => triggerToggle(item));
            } else if (item.type === 'slider') {
                card.className = `${span} bg-white rounded-[22px] border border-miBorder/80 shadow-mi-card p-4 flex flex-col gap-3 select-none`;
                card.innerHTML = `
                    <div class="flex items-center justify-between">
                        <div class="flex items-center gap-3 min-w-0">
                            <div class="w-10 h-10 rounded-2xl bg-blue-50 text-miBlue flex items-center justify-center shrink-0">
                                <i data-lucide="${item.icon || 'circle'}" class="w-5 h-5"></i>
                            </div>
                            <div class="min-w-0">
                                <div class="text-[13px] font-semibold text-miTextMain truncate" data-role="title"></div>
                                <div class="text-[11px] text-miTextSub mt-0.5 truncate" data-role="subtitle"></div>
                            </div>
                        </div>
                        <span class="text-xs font-bold px-2.5 py-1 rounded-full bg-blue-50 text-miBlue tabular-nums" data-role="value"></span>
                    </div>
                    <input type="range" class="mi-range" data-role="range">
                `;
                card.querySelector('[data-role="title"]').textContent = item.title;
                card.querySelector('[data-role="subtitle"]').textContent = item.subtitle || '';
                const valueEl = card.querySelector('[data-role="value"]');
                const range = card.querySelector('[data-role="range"]');
                const unit = item.unit || '';
                const min = typeof item.min === 'number' ? item.min : 0;
                const max = typeof item.max === 'number' ? item.max : 100;
                const current = typeof item.value === 'number' ? item.value : min;
                valueEl.textContent = `${current}${unit}`;
                range.min = min;
                range.max = max;
                range.step = typeof item.step === 'number' && item.step > 0 ? item.step : 1;
                range.value = current;
                range.addEventListener('input', () => {
                    valueEl.textContent = `${range.value}${unit}`;
                });
                range.addEventListener('change', () => {
                    triggerSlider(item.action_id, Number(range.value));
                });
            } else {
                continue;
            }

            container.appendChild(card);
        }

        if (global.lucide) global.lucide.createIcons();
    }

    function expectAck(actionId) {
        return (frame) =>
            (frame.event === 'ACTION_DONE' || frame.event === 'ACTION_FAIL') &&
            (frame.payload || {}).action_id === actionId;
    }

    function triggerButton(item) {
        if (HD.haptic) HD.haptic(12);
        if (item.require_confirm) {
            openConfirmSheet(item);
            return;
        }
        HD.protocol
            .sendActive('ACTION_EXEC', { action_id: item.action_id }, { expect: expectAck(item.action_id) })
            .then((frame) => {
                if (frame.event === 'ACTION_DONE') HD.ui.toast.show(`已执行：${item.title}`, 'success');
            })
            .catch(() => HD.ui.toast.show('执行超时，请检查连接', 'warn'));
    }

    function triggerToggle(item) {
        if (HD.haptic) HD.haptic(12);
        const next = !item.value;
        HD.protocol
            .sendActive('ACTION_EXEC', { action_id: item.action_id, value: next }, {
                expect: expectAck(item.action_id),
            })
            .then((frame) => {
                if (frame.event !== 'ACTION_DONE') return;
                item.value = next;
                render();
                HD.ui.toast.show(`${item.title} 已${next ? '开启' : '关闭'}`, 'info');
            })
            .catch(() => HD.ui.toast.show('执行超时，请检查连接', 'warn'));
    }

    function triggerSlider(actionId, value) {
        if (HD.haptic) HD.haptic(10);
        const item = (HD.state.get().orderList || []).find((o) => o.action_id === actionId);
        HD.protocol
            .sendActive('ACTION_EXEC', { action_id: actionId, value }, {
                expect: expectAck(actionId),
            })
            .then((frame) => {
                if (frame.event !== 'ACTION_DONE') return;
                if (item) {
                    item.value = value;
                    HD.ui.toast.show(`${item.title} 已设为 ${value}${item.unit || ''}`, 'success');
                }
            })
            .catch(() => HD.ui.toast.show('执行超时，请检查连接', 'warn'));
    }

    /** 打开这一页就顺手对齐一次，不打扰用户；ORDERLIST_PUSH 回来会自动重渲染。 */
    function syncOrderList() {
        const host = HD.state.getActiveHost();
        if (!host || !host.online) return;
        HD.protocol.sendTo(host, 'GET_ORDERLIST', {}, { silent: true }).catch(() => {});
    }

    // ------------------------------------------------------------------ #
    // 二次确认抽屉
    // ------------------------------------------------------------------ #

    function openConfirmSheet(item) {
        const backdrop = document.getElementById('confirm-sheet-backdrop');
        const title = document.getElementById('confirm-sheet-title');
        const desc = document.getElementById('confirm-sheet-desc');
        const execButton = document.getElementById('confirm-sheet-exec-btn');
        if (!backdrop || !execButton) return;

        if (title) title.textContent = `确认执行「${item.title}」？`;
        if (desc) desc.textContent = item.confirm_msg || '此操作将直接影响远程电脑状态。';

        pendingConfirm = item;
        execButton.onclick = () => {
            closeConfirmSheet();
            if (HD.haptic) HD.haptic(20);
            HD.protocol
                .sendActive('ACTION_EXEC', { action_id: item.action_id, confirmed: true }, {
                    expect: expectAck(item.action_id),
                })
                .then((frame) => {
                    if (frame.event === 'ACTION_DONE') {
                        HD.ui.toast.show(`已发送指令：${item.title}`, 'warn');
                    }
                })
                .catch(() => HD.ui.toast.show('执行超时，请检查连接', 'warn'));
        };
        backdrop.classList.remove('hidden');
    }

    function closeConfirmSheet() {
        const backdrop = document.getElementById('confirm-sheet-backdrop');
        if (backdrop) backdrop.classList.add('hidden');
        pendingConfirm = null;
    }

    function init() {
        const cancel = document.getElementById('btn-confirm-cancel');
        if (cancel) cancel.addEventListener('click', closeConfirmSheet);
        const backdrop = document.getElementById('confirm-sheet-backdrop');
        if (backdrop) {
            backdrop.addEventListener('click', (event) => {
                if (event.target === backdrop) closeConfirmSheet();
            });
        }
    }

    HD.ui.bento = { init, render, syncOrderList, openConfirmSheet, closeConfirmSheet };
})(window);
