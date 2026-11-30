/* 音量 / 亮度粗壮胶囊滑块：拖动只改显示，松手才发 HW_SET；
   回执与物理按键变化都回写 UI。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    function activeHost() {
        return HD.state.getActiveHost();
    }

    // 拖动中、以及松手后的短窗口内，拒绝服务端状态覆盖正在被手指控制的滑块。
    // 否则每个在途 HW_SET 的回执都会把滑块拽回发送时刻的旧值，视觉上就是「回弹」。
    const DRAG_GUARD_MS = 400;
    let draggingType = null;
    const guardUntil = { volume: 0, brightness: 0 };
    let volumeIconKey = '';

    function guarded(type) {
        if (draggingType === type) return true;
        return Date.now() < guardUntil[type];
    }

    function renderVolume(state) {
        const volumeValue = document.getElementById('val-volume');
        const volumeFill = document.getElementById('fill-volume');
        const volumeIcon = document.getElementById('icon-volume');
        const rawVolume = typeof state.volume === 'number' ? state.volume : 0;
        const muted = !!state.muted;

        if (volumeValue) volumeValue.textContent = muted ? '已静音' : `${rawVolume}%`;
        if (volumeFill) volumeFill.style.width = `${muted ? 0 : rawVolume}%`;
        if (volumeIcon) {
            const iconName = muted || rawVolume === 0 ? 'volume-x' : 'volume-2';
            const colorClass = muted ? 'text-red-500' : 'text-miBlue';
            const key = `${iconName}|${colorClass}`;
            // 图标没变就不重建：createIcons 会全页扫描，拖动时每帧调一次会明显卡。
            if (key !== volumeIconKey) {
                volumeIconKey = key;
                // lucide 已把 <i> 换成 <svg>，SVG 的 className 只读，只能走 attribute。
                volumeIcon.setAttribute('data-lucide', iconName);
                volumeIcon.setAttribute('class', `w-4 h-4 ${colorClass}`);
                if (global.lucide) global.lucide.createIcons();
            }
        }
    }

    function renderBrightness(state) {
        const brightnessValue = document.getElementById('val-brightness');
        const brightnessFill = document.getElementById('fill-brightness');
        const sunIcon = document.getElementById('icon-brightness');
        const brightnessCard = document.getElementById('card-brightness');
        const brightnessSlider = document.getElementById('slider-brightness');
        const hasBrightness = typeof state.brightness === 'number';

        if (brightnessCard) {
            brightnessCard.classList.toggle('opacity-45', !hasBrightness);
        }
        if (brightnessSlider) {
            brightnessSlider.classList.toggle('pointer-events-none', !hasBrightness);
        }
        if (brightnessValue) {
            brightnessValue.textContent = hasBrightness ? `${state.brightness}%` : '不支持';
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
            const volumeValue = document.getElementById('val-volume');
            const brightnessValue = document.getElementById('val-brightness');
            const volumeFill = document.getElementById('fill-volume');
            const brightnessFill = document.getElementById('fill-brightness');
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
        if (!host || !host.online) return;
        HD.protocol
            .sendTo(host, 'HW_SET', patch, { silent, timeout: 4000 })
            .catch(() => {});
    }

    function init() {
        document.querySelectorAll('.pill-slider-track').forEach((track) => {
            const type = track.dataset.type;
            let isDragging = false;
            let lastX = null;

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

                // pointercancel 可能把坐标清零，退回最后一次有效位置。
                const x = event && event.clientX ? event.clientX : lastX;
                if (x !== null) preview(x);

                const host = activeHost();
                if (!host) return;
                const value = type === 'volume' ? host.state.volume : host.state.brightness;
                if (typeof value !== 'number') return;

                // 松手后仍有一小段「回执在路上」，继续忽略它们，等真实值稳定再接管。
                guardUntil[type] = Date.now() + DRAG_GUARD_MS;
                sendHardwareSet({ [type]: value }, false);
            };

            track.addEventListener('pointerup', endDrag);
            track.addEventListener('pointercancel', endDrag);
        });

        const muteButton = document.getElementById('btn-toggle-mute');
        if (muteButton) {
            muteButton.addEventListener('click', toggleMute);
        }
    }

    function toggleMute() {
        const host = activeHost();
        if (!host) return;
        if (HD.haptic) HD.haptic(12);
        const nextMuted = !host.state.muted;
        const patched = HD.state.patchHostState(host.id, { muted: nextMuted });
        if (patched) renderVolume(patched.state);
        sendHardwareSet({ muted: nextMuted }, false);
        HD.ui.toast.show(
            nextMuted ? '已开启静音' : `音量已恢复至 ${host.state.volume}%`,
            'info'
        );
    }

    HD.ui.sliders = { init, syncFromState, toggleMute };
})(window);
