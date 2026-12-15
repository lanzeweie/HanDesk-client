/* 音量 / 亮度一体卡：整张卡片就是滑动面，填充层从左侧长出来。
   拖动只改显示，松手才发 HW_SET；回执与物理按键变化都回写 UI。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    /** 取译文。i18n 缺失时退回原文。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    function activeHost() {
        return HD.state.getActiveHost();
    }

    function card(type) {
        return document.querySelector(`[data-slider="${type}"]`);
    }

    function part(type, selector) {
        const el = card(type);
        return el ? el.querySelector(selector) : null;
    }

    // 拖动中、以及松手后的短窗口内，拒绝服务端状态覆盖正在被手指控制的滑块。
    // 否则每个在途 HW_SET 的回执都会把滑块拽回发送时刻的旧值，视觉上就是「回弹」。
    const DRAG_GUARD_MS = 400;
    let draggingType = null;
    const guardUntil = { volume: 0, brightness: 0 };
    let volumeIconKey = '';

    // 图标手写在本地，避免拖动时反复全页跑 lucide.createIcons 造成掉帧。
    const ICON_BODY = {
        'volume-2':
            '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.364 18.364a9 9 0 0 0 0-12.728"/>',
        'volume-x':
            '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>',
    };

    function iconSvg(name) {
        return (
            '<svg xmlns="http://www.w3.org/2000/svg" class="w-[18px] h-[18px]" viewBox="0 0 24 24" fill="none" ' +
            `stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON_BODY[name]}</svg>`
        );
    }

    function guarded(type) {
        if (draggingType === type) return true;
        return Date.now() < guardUntil[type];
    }

    /** 拖动开始前的真实值：未就绪松手时用它把卡片弹回去（preview 会就地改写 host.state）。 */
    function snapshotState(host, type) {
        const state = (host && host.state) || {};
        if (type === 'volume') {
            return { volume: typeof state.volume === 'number' ? state.volume : 0, muted: !!state.muted };
        }
        return typeof state.brightness === 'number' ? { brightness: state.brightness } : null;
    }

    function renderVolume(state) {
        const volumeValue = part('volume', '.js-val');
        const volumeFill = part('volume', '.js-fill');
        const volumeIcon = part('volume', '.js-vol-icon');
        const rawVolume = typeof state.volume === 'number' ? state.volume : 0;
        const muted = !!state.muted;

        if (volumeValue) volumeValue.textContent = muted ? t('已静音') : `${rawVolume}%`;
        if (volumeFill) volumeFill.style.width = `${muted ? 0 : rawVolume}%`;
        if (volumeIcon) {
            const iconName = muted || rawVolume === 0 ? 'volume-x' : 'volume-2';
            const colorClass = muted ? 'text-miRed' : 'text-miBlue';
            const key = `${iconName}|${colorClass}`;
            // 图标没变就不重建，拖动时每帧重建 SVG 是白费力气。
            if (key !== volumeIconKey) {
                volumeIconKey = key;
                volumeIcon.className = `js-vol-icon inline-flex ${colorClass}`;
                volumeIcon.innerHTML = iconSvg(iconName);
            }
        }
    }

    function renderBrightness(state) {
        const brightnessCard = card('brightness');
        const brightnessValue = part('brightness', '.js-val');
        const brightnessFill = part('brightness', '.js-fill');
        const sunIcon = part('brightness', '.js-sun-icon');
        const hasBrightness = typeof state.brightness === 'number';

        if (brightnessCard) {
            brightnessCard.classList.toggle('opacity-45', !hasBrightness);
            brightnessCard.classList.toggle('pointer-events-none', !hasBrightness);
        }
        if (brightnessValue) {
            brightnessValue.textContent = hasBrightness ? `${state.brightness}%` : t('不支持');
        }
        if (brightnessFill) {
            brightnessFill.style.width = `${hasBrightness ? state.brightness : 0}%`;
        }
        if (sunIcon && hasBrightness) {
            sunIcon.style.transform = `rotate(${state.brightness * 1.8}deg)`;
        }
    }

    function syncFromState() {
        const host = activeHost();
        if (!host) {
            const volumeValue = part('volume', '.js-val');
            const brightnessValue = part('brightness', '.js-val');
            const volumeFill = part('volume', '.js-fill');
            const brightnessFill = part('brightness', '.js-fill');
            if (volumeValue) volumeValue.textContent = '--%';
            if (brightnessValue) brightnessValue.textContent = '--%';
            if (volumeFill) volumeFill.style.width = '0%';
            if (brightnessFill) brightnessFill.style.width = '0%';
            return;
        }

        const state = host.state || {};
        if (!guarded('volume')) renderVolume(state);
        if (!guarded('brightness')) renderBrightness(state);
    }

    function sendHardwareSet(patch, silent) {
        const host = activeHost();
        // 判「连接真的可用」而不是 online：后台/恢复期 online 还保持着 true，
        // 那会儿发出去的帧只会掉进一条已经不通的连接里。
        if (!host || !HD.pool.isReady(host.id)) return;
        HD.protocol
            .sendTo(host, 'HW_SET', patch, { silent, timeout: 4000 })
            .catch(() => {});
    }

    function init() {
        document.querySelectorAll('[data-slider]').forEach((track) => {
            const type = track.dataset.slider;
            let isDragging = false;
            let lastX = null;
            let dragOrigin = null;

            // 拖动过程只改手机上的显示，一个帧都不发；松手才把最终值发出去。
            // 亮度走 DDC/CI 一次约 130ms，逐帧发只会让系统追着几秒前的中间值跑。
            const preview = (clientX) => {
                const host = activeHost();
                if (!host) return;
                const rect = track.getBoundingClientRect();
                const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
                const value = Math.round(ratio * 100);

                if (type === 'volume') {
                    const patched = HD.state.patchHostState(host.id, {
                        volume: value,
                        muted: value > 0 ? false : host.state.muted,
                    });
                    if (patched) renderVolume(patched.state);
                } else {
                    if (typeof host.state.brightness !== 'number') return;
                    const patched = HD.state.patchHostState(host.id, { brightness: value });
                    if (patched) renderBrightness(patched.state);
                }
                lastX = clientX;
            };

            track.addEventListener('pointerdown', (event) => {
                // 卡内的静音按钮自己处理点击，别顺手把音量跳到按钮所在的位置。
                if (event.target.closest('[data-action="mute"]')) return;
                dragOrigin = snapshotState(activeHost(), type);
                isDragging = true;
                draggingType = type;
                track.classList.add('dragging');
                try {
                    track.setPointerCapture(event.pointerId);
                } catch (err) {
                    /* 某些 WebView 不支持捕获，忽略 */
                }
                if (HD.haptic) HD.haptic(8);
                preview(event.clientX);
            });

            track.addEventListener('pointermove', (event) => {
                if (!isDragging) return;
                preview(event.clientX);
            });

            const endDrag = (event) => {
                if (!isDragging) return;
                isDragging = false;
                draggingType = null;
                track.classList.remove('dragging');

                const host = activeHost();
                if (!host) return;

                // 松手时这条连接还没就绪：这次拖动不生效，把卡片弹回真实值。
                // 千万不能设 guardUntil —— 没发帧就没有在途回执，设了守卫会把随后
                // 到达的真实值一起吞掉（服务端只在值变化时才推），滑块会永久停在旧位置。
                if (!HD.pool.isReady(host.id)) {
                    const origin = dragOrigin;
                    dragOrigin = null;
                    if (origin) {
                        HD.state.patchHostState(host.id, origin);
                        const latest = HD.state.getHost(host.id);
                        if (latest) {
                            if (type === 'volume') renderVolume(latest.state);
                            else renderBrightness(latest.state);
                        }
                    }
                    return;
                }

                // pointercancel 可能把坐标清零，退回最后一次有效位置。
                const x = event && event.clientX ? event.clientX : lastX;
                if (x !== null) preview(x);
                dragOrigin = null;

                const value = type === 'volume' ? host.state.volume : host.state.brightness;
                if (typeof value !== 'number') return;

                // 松手后仍有一小段「回执在路上」，继续忽略它们，等真实值稳定再接管。
                guardUntil[type] = Date.now() + DRAG_GUARD_MS;
                sendHardwareSet({ [type]: value }, false);
            };

            track.addEventListener('pointerup', endDrag);
            track.addEventListener('pointercancel', endDrag);
        });

        const muteButton = document.querySelector('.js-mute-btn');
        if (muteButton) {
            muteButton.addEventListener('click', toggleMute);
        }
    }

    function toggleMute() {
        const host = activeHost();
        if (!host) return;
        // 没连上就什么都别改：卡片先切成「已静音」再弹成功提示，纯属骗人。
        if (!HD.pool.isReady(host.id)) return;
        if (HD.haptic) HD.haptic(12);
        const nextMuted = !host.state.muted;
        const patched = HD.state.patchHostState(host.id, { muted: nextMuted });
        if (patched) renderVolume(patched.state);
        sendHardwareSet({ muted: nextMuted }, false);
        HD.ui.toast.show(
            nextMuted
                ? t('已开启静音')
                : t('音量已恢复至 {value}%', { value: host.state.volume }),
            'info'
        );
    }

    HD.ui.sliders = { init, syncFromState, toggleMute };
})(window);
