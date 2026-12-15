/* Bento 指令矩阵：由服务端下发的纯净元数据渲染，点击只发 action_id。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    /** 取译文。i18n 缺失时退回原文。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    // accent 可以是四个预设名，也可以是 #rrggbb（编辑器里就能挑任意色）。
    // 统一折算成 --tone-rgb，配色交给 styles.css 的 .mi-tone-* 处理。
    const ACCENT_HEX = {
        blue: '#0d84ff',
        orange: '#ff6900',
        green: '#00b578',
        red: '#ff3b30',
    };
    const HEX_ACCENT_RE = /^#[0-9a-f]{6}$/;

    function accentHex(item) {
        const value = String(item.accent || '').toLowerCase();
        if (HEX_ACCENT_RE.test(value)) return value;
        return ACCENT_HEX[value] || ACCENT_HEX.blue;
    }

    function accentRgb(item) {
        const hex = accentHex(item).slice(1);
        return [
            parseInt(hex.slice(0, 2), 16),
            parseInt(hex.slice(2, 4), 16),
            parseInt(hex.slice(4, 6), 16),
        ].join(' ');
    }

    /** 卡片根上挂 --tone-rgb，卡内元素用 .mi-tone-* 取色。
        只能走 CSSOM：Tauri 打包时会给 CSP 注入内联样式指纹，同一策略里出现 hash 后
        'unsafe-inline' 就作废，用 setAttribute('style') 写的自定义属性会被整条丢弃，
        卡片在本体里全退回主题蓝。element.style 不受这条策略约束。 */
    const ICON_NAME_RE = /^[a-z0-9-]{1,32}$/;

    function isCustomIcon(item) {
        return !!(HD.iconCache && HD.iconCache.isUrl(item && item.icon));
    }

    function safeBuiltinIcon(item) {
        const name = String((item && item.icon) || '').trim();
        return ICON_NAME_RE.test(name) ? name : 'circle';
    }

    function mountCardIcon(card, item) {
        if (!isCustomIcon(item)) return;
        const slot = card.querySelector('[data-role="icon-slot"]');
        if (slot && HD.iconCache) {
            HD.iconCache.mount(slot, item.icon, '<i data-lucide="circle" class="w-5 h-5 text-miTextSub"></i>');
        }
    }

    function applyTone(card, item) {
        card.style.setProperty('--tone-rgb', accentRgb(item));
    }

    let pendingConfirm = null;

    function runningPillHtml() {
        return `<span class="inline-flex items-center gap-1.5 text-[10px] font-medium px-2 py-0.5 rounded-full bg-miBlueSoft text-miBlue"><span class="w-1.5 h-1.5 rounded-full bg-miBlue mi-dot-pulse"></span>${t(
            '运行中'
        )}</span>`;
    }

    /** 「等待完成」跑着的时候这张卡不接受新指令：点它只是把这一次的输出调出来。 */
    function blockedByRunning(item, reopen) {
        if (!HD.ui.receipt || !HD.ui.receipt.isRunning(item.action_id)) return false;
        if (reopen) HD.ui.receipt.openOutput(item.action_id);
        else HD.ui.toast.show(t('上一次还在跑，等它结束再调'), 'warn');
        return true;
    }

    function render() {
        const container = document.getElementById('bento-grid-container');
        const empty = document.getElementById('bento-empty');
        const badge = document.getElementById('matrix-count-badge');
        if (!container) return;

        // 列表按主机取：切了设备就只画这台电脑配的卡片。
        const activeHost = HD.state.getActiveHost();
        const items = HD.state.getOrderList(activeHost ? activeHost.id : null);
        container.innerHTML = '';
        if (badge) badge.textContent = items.length;
        if (empty) empty.classList.toggle('hidden', items.length > 0);

        for (const item of items) {
            const card = document.createElement('div');
            const span = item.span === 2 ? 'col-span-2' : 'col-span-1';

            if (item.type === 'button') {
                const isRunning = !!(HD.ui.receipt && HD.ui.receipt.isRunning(item.action_id));
                const customIcon = isCustomIcon(item);
                // 按压反馈只能用 active，不能用 hover：触屏上 :hover 会粘在这张卡上，
                // 点完颜色一直不褪，直到去点别的地方（这就是「点一下就走」的卡变灰不恢复）。
                card.className = `${span} h-[124px] bg-miCard rounded-[22px] border border-miBorder/80 shadow-mi-card px-3.5 py-3 flex flex-col justify-between cursor-pointer active:scale-[0.97] active:bg-miMute transition select-none`;
                applyTone(card, item);
                // 底栏只在真有事要说时出现：没有状态、也没有下一层可点，就是一张干净的卡。
                // 「等待完成」的卡有回执能翻，给它一个 `>`；启动即走点完就散，不给。
                const status = isRunning
                    ? runningPillHtml()
                    : item.require_confirm
                    ? `<span class="text-[10px] font-medium px-2 py-0.5 rounded-full bg-miRedSoft text-miRed">${t(
                          '需确认'
                      )}</span>`
                    : '';
                const chevron = item._wait
                    ? '<i data-lucide="chevron-right" class="w-3.5 h-3.5 text-miTextFaint shrink-0"></i>'
                    : '';
                const hasFoot = !!(status || chevron);
                // 没有底栏的卡把下半张让给说明：两行变三行，34 个字才站得住。
                card.innerHTML = `
                    <div class="flex flex-col gap-1 min-w-0">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <div data-role="icon-slot" class="w-9 h-9 rounded-[14px] flex items-center justify-center shrink-0 ${
                                customIcon ? 'overflow-hidden' : 'mi-tone-soft'
                            }">
                                ${customIcon ? '' : `<i data-lucide="${safeBuiltinIcon(item)}" class="w-5 h-5"></i>`}
                            </div>
                            <div class="flex-1 min-w-0 text-[13px] font-semibold leading-[1.25] text-miTextMain line-clamp-2" data-role="title"></div>
                        </div>
                        <div class="text-[11px] text-miTextSub leading-[1.4] ${
                            hasFoot ? 'line-clamp-2' : 'line-clamp-3'
                        }" data-role="subtitle"></div>
                    </div>
                    ${
                        hasFoot
                            ? `<div class="flex items-center justify-between gap-2 min-w-0"><div class="flex items-center gap-1.5 min-w-0">${status}</div>${chevron}</div>`
                            : ''
                    }
                `;
                mountCardIcon(card, item);
                card.querySelector('[data-role="title"]').textContent = item.title;
                card.querySelector('[data-role="subtitle"]').textContent = item.subtitle || '';
                card.addEventListener('click', () => triggerButton(item));
            } else if (item.type === 'toggle') {
                const isOn = !!item.value;
                const customIcon = isCustomIcon(item);
                // 底色即状态：开 = 主题色浅铺底 + 实心图标块，关 = 白底 + 灰图标块。
                // 卡内不放拨动开关，状态交给底栏那一行（规范 §3）。
                card.className = `${span} h-[124px] rounded-[22px] px-3.5 py-3 border transition cursor-pointer active:scale-[0.97] flex flex-col justify-between select-none shadow-mi-card ${
                    isOn
                        ? 'mi-tone-wash mi-tone-line'
                        : 'bg-miCard border-miBorder/80'
                }`;
                applyTone(card, item);
                card.innerHTML = `
                    <div class="flex flex-col gap-1 min-w-0">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <div data-role="icon-slot" class="w-9 h-9 rounded-[14px] flex items-center justify-center shrink-0 transition ${
                                customIcon
                                    ? 'overflow-hidden'
                                    : isOn
                                    ? 'mi-tone-solid shadow-sm'
                                    : 'bg-miFill text-miTextSub'
                            }">
                                ${customIcon ? '' : `<i data-lucide="${safeBuiltinIcon(item)}" class="w-5 h-5"></i>`}
                            </div>
                            <div class="flex-1 min-w-0 text-[13px] font-semibold leading-[1.25] text-miTextMain line-clamp-2" data-role="title"></div>
                        </div>
                        <div class="text-[11px] leading-[1.4] line-clamp-2 ${
                            isOn ? 'mi-tone-fg' : 'text-miTextSub'
                        }" data-role="subtitle"></div>
                    </div>
                    <div class="flex items-center justify-end min-w-0">
                        <span class="inline-flex items-center gap-1.5 text-[10px] ${
                            isOn ? 'font-semibold mi-tone-fg' : 'font-medium text-miTextSub'
                        }">
                            <span class="w-1.5 h-1.5 rounded-full ${
                                isOn ? 'mi-tone-solid' : 'bg-miTextFaint'
                            }"></span>
                            ${t(isOn ? '已开启' : '已关闭')}
                        </span>
                    </div>
                `;
                mountCardIcon(card, item);
                card.querySelector('[data-role="title"]').textContent = item.title;
                card.querySelector('[data-role="subtitle"]').textContent = item.subtitle || '';
                card.addEventListener('click', () => triggerToggle(item));
            } else if (item.type === 'slider') {
                const customIcon = isCustomIcon(item);
                // 数值胶囊留在顶行右侧，底栏整条宽度都让给滑轨，半宽卡也有足够行程。
                card.className = `${span} h-[124px] bg-miCard rounded-[22px] border border-miBorder/80 shadow-mi-card px-3.5 py-3 flex flex-col justify-between select-none`;
                applyTone(card, item);
                card.innerHTML = `
                    <div class="flex flex-col gap-1 min-w-0">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <div data-role="icon-slot" class="w-9 h-9 rounded-[14px] flex items-center justify-center shrink-0 ${
                                customIcon ? 'overflow-hidden' : 'mi-tone-soft'
                            }">
                                ${customIcon ? '' : `<i data-lucide="${safeBuiltinIcon(item)}" class="w-5 h-5"></i>`}
                            </div>
                            <div class="flex-1 min-w-0 text-[13px] font-semibold leading-[1.25] text-miTextMain line-clamp-2" data-role="title"></div>
                            <span class="text-[12px] font-bold px-2 py-0.5 rounded-full mi-tone-soft tabular-nums shrink-0" data-role="value"></span>
                        </div>
                        <div class="text-[11px] text-miTextSub leading-[1.4] line-clamp-2" data-role="subtitle"></div>
                    </div>
                    <input type="range" class="mi-range w-full" data-role="range">
                `;
                mountCardIcon(card, item);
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

    /** 每张卡都会先收到一帧「受理」（ACTION_START），用它解掉等待态：
        跑 20 秒的脚本不该被 6 秒的等待回执判成超时（docs/receipt-protocol.md §5）。
        结论不在这一帧上，交给 ACTION_DONE / ACTION_FAIL 的订阅（见 drainResult）。 */
    function expectAck(actionId) {
        return (frame) => {
            const payload = frame.payload || {};
            if (payload.action_id !== actionId) return false;
            return (
                frame.event === 'ACTION_START' ||
                frame.event === 'ACTION_DONE' ||
                frame.event === 'ACTION_FAIL'
            );
        };
    }

    // action_id → 本次执行的收尾回调。服务端对每张卡都先回一帧 ACTION_START（受理），
    // 真正的成败在后面的 ACTION_DONE / ACTION_FAIL，所以结论走订阅而不是等待回执：
    // 等回执那一条已经用来确认「电脑收到了」，拿它当结论会漏掉迟到的失败。
    const pendingResults = new Map();

    function drainResult(hostId, frame) {
        const payload = frame.payload || {};
        const entry = pendingResults.get(payload.action_id);
        if (!entry || entry.hostId !== hostId) return;
        pendingResults.delete(payload.action_id);
        if (frame.event === 'ACTION_FAIL') {
            if (entry.onFail) entry.onFail(frame);
            return;
        }
        if (entry.onDone) entry.onDone(frame);
    }

    /** 发一条指令。onFail 只在失败/受理超时时叫：失败提示由 protocol.js 统一弹，
        调用方只负责把自己预热的界面改回去（开关、滑块别停在没生效的状态上）。 */
    function runAction(item, payload, onDone, onFail) {
        const receipt = !!item._receipt;
        const activeHost = HD.state.getActiveHost();
        pendingResults.set(item.action_id, {
            hostId: activeHost ? activeHost.id : null,
            onDone,
            onFail,
        });
        HD.protocol
            .sendActive('ACTION_EXEC', payload, {
                expect: expectAck(item.action_id),
                timeout: receipt ? 8000 : 6000,
            })
            .catch(() => {
                // 连「已受理」都没回来：电脑没醒，或者这条连接已经半死。
                pendingResults.delete(item.action_id);
                HD.ui.toast.show(
                    receipt ? t('没有收到这台电脑的回应，检查连接') : t('执行超时，请检查连接'),
                    'warn'
                );
                if (onFail) onFail(null);
            });
    }

    function triggerButton(item) {
        if (blockedByRunning(item, true)) return;
        if (HD.haptic) HD.haptic(12);
        if (item.require_confirm) {
            openConfirmSheet(item);
            return;
        }
        runAction(item, { action_id: item.action_id }, (frame) => {
            if (!item._receipt && frame.event === 'ACTION_DONE') {
                HD.ui.toast.show(t('已执行：{name}', { name: item.title }), 'success');
            }
        });
    }

    function triggerToggle(item) {
        if (blockedByRunning(item, true)) return;
        if (HD.haptic) HD.haptic(12);
        const next = !item.value;
        const previous = item.value;
        if (item._receipt) {
            // 开了回执：先给手感（卡片立刻切到目标态），但命令失败时得翻回来，
            // 否则卡片永远停在「已开启」，而电脑那边其实什么都没变。
            item.value = next;
            render();
        }
        runAction(
            item,
            { action_id: item.action_id, value: next },
            (frame) => {
                if (item._receipt || frame.event !== 'ACTION_DONE') return;
                item.value = next;
                render();
                HD.ui.toast.show(
                    next
                        ? t('{name} 已开启', { name: item.title })
                        : t('{name} 已关闭', { name: item.title }),
                    'info'
                );
            },
            () => {
                if (!item._receipt) return;
                item.value = previous;
                render();
            }
        );
    }

    function triggerSlider(actionId, value) {
        const activeHost = HD.state.getActiveHost();
        const item = HD.state
            .getOrderList(activeHost ? activeHost.id : null)
            .find((o) => o.action_id === actionId);
        if (!item) return;
        if (blockedByRunning(item, false)) return;
        if (HD.haptic) HD.haptic(10);
        const previous = typeof item.value === 'number' ? item.value : null;
        runAction(
            item,
            { action_id: actionId, value },
            (frame) => {
                if (frame.event !== 'ACTION_DONE') return;
                item.value = value;
                HD.ui.toast.show(
                    t('{name} 已设为 {value}', { name: item.title, value: `${value}${item.unit || ''}` }),
                    'success'
                );
            },
            () => {
                // 没写成功就把值改回去：滑块不能停在电脑从来没生效过的位置。
                if (previous === null) return;
                item.value = previous;
                render();
            }
        );
    }

    /** 打开这一页就顺手对齐一次，不打扰用户；ORDERLIST_PUSH 回来会自动重渲染。 */
    function syncOrderList() {
        const host = HD.state.getActiveHost();
        if (!host || !HD.pool.isReady(host.id)) return;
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

        if (title) title.textContent = t('确认执行「{name}」？', { name: item.title });
        if (desc) desc.textContent = item.confirm_msg || t('此操作将直接影响远程电脑状态。');
        execButton.textContent = t('确认执行');

        pendingConfirm = item;
        execButton.onclick = () => {
            closeConfirmSheet();
            if (HD.haptic) HD.haptic(20);
            runAction(item, { action_id: item.action_id, confirmed: true }, (frame) => {
                if (!item._receipt && frame.event === 'ACTION_DONE') {
                    HD.ui.toast.show(t('已发送指令：{name}', { name: item.title }), 'warn');
                }
            });
        };
        backdrop.classList.remove('hidden');
        if (HD.ui.back) HD.ui.back.push('confirm', closeConfirmSheet);
    }

    function closeConfirmSheet() {
        const backdrop = document.getElementById('confirm-sheet-backdrop');
        if (backdrop) backdrop.classList.add('hidden');
        pendingConfirm = null;
        if (HD.ui.back) HD.ui.back.release('confirm');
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

        HD.protocol.subscribe('ACTION_DONE', (frame, hostId) => drainResult(hostId, frame));
        HD.protocol.subscribe('ACTION_FAIL', (frame, hostId) => drainResult(hostId, frame));

        // 换电脑了：上一台没等到的结论不会再来了，别留着它去改这一台的卡片。
        HD.state.on((reason) => {
            if (reason === 'activeHost') pendingResults.clear();
        });
    }

    HD.ui.bento = { init, render, syncOrderList, openConfirmSheet, closeConfirmSheet };
})(window);
