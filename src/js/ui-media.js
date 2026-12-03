/* 媒体控制条与剪贴板快传。 */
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

    function init() {
        const prev = document.getElementById('btn-media-prev');
        const play = document.getElementById('btn-media-play');
        const next = document.getElementById('btn-media-next');
        if (prev) prev.addEventListener('click', () => sendMedia('prev'));
        if (play) play.addEventListener('click', () => sendMedia('play_pause'));
        if (next) next.addEventListener('click', () => sendMedia('next'));

        const sendButton = document.getElementById('btn-send-clipboard');
        const input = document.getElementById('clipboard-input');
        if (sendButton) sendButton.addEventListener('click', sendClipboard);
        if (input) {
            input.addEventListener('keydown', (event) => {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    sendClipboard();
                }
            });
        }

        const pasteButton = document.getElementById('btn-paste-phone');
        if (pasteButton) pasteButton.addEventListener('click', pasteFromPhone);
    }

    function sendMedia(cmd) {
        if (HD.haptic) HD.haptic(12);
        HD.protocol
            .sendActive('MEDIA_CTRL', { cmd }, { silent: false })
            .catch(() => HD.ui.toast.show(t('设备未连接'), 'warn'));
    }

    function sendClipboard() {
        const input = document.getElementById('clipboard-input');
        if (!input) return;
        const text = input.value.trim();
        if (!text) {
            HD.ui.toast.show(t('请输入要发送的文字或链接'), 'warn');
            return;
        }
        if (HD.haptic) HD.haptic(12);
        HD.protocol
            .sendActive('CLIPBOARD_PUSH', { text }, {
                silent: false,
                expect: (frame) => frame.event === 'CLIPBOARD_OK',
            })
            .then((frame) => {
                const length = (frame.payload || {}).length;
                if (frame.status === 'ERROR') {
                    HD.ui.toast.show(t('写入剪贴板失败'), 'warn');
                    return;
                }
                HD.ui.toast.show(
                    t('已发送 {count} 个字符到电脑剪贴板', {
                        count: length != null ? length : text.length,
                    }),
                    'success'
                );
                input.value = '';
            })
            .catch(() => HD.ui.toast.show(t('发送超时，请检查连接'), 'warn'));
    }

    async function pasteFromPhone() {
        const input = document.getElementById('clipboard-input');
        if (!input) return;
        try {
            const text = await navigator.clipboard.readText();
            if (text) {
                input.value = text;
                HD.ui.toast.show(t('已填入手机剪贴板内容'), 'info');
                return;
            }
            HD.ui.toast.show(t('手机剪贴板为空'), 'info');
        } catch (err) {
            HD.ui.toast.show(t('无法读取手机剪贴板，请手动粘贴'), 'warn');
        }
    }

    function syncFromState() {
        const host = activeHost();
        const title = document.getElementById('media-title');
        const status = document.getElementById('media-status');
        const icon = document.getElementById('icon-play-pause');
        const art = document.getElementById('media-art');
        const disc = document.getElementById('media-disc-icon');
        if (!title || !status) return;

        if (!host) {
            title.textContent = t('等待媒体会话');
            status.textContent = t('未检测到正在播放的内容');
            if (art && disc) {
                art.classList.add('hidden');
                art.removeAttribute('src');
                disc.classList.remove('hidden');
            }
            return;
        }
        const state = host.state || {};
        const track = state.trackTitle || '';
        const artist = state.trackArtist || '';
        const app = state.trackApp ? String(state.trackApp).split('!').pop() : '';
        title.textContent = track || t('未在播放');
        status.textContent = [t(state.playing ? '正在播放' : '已暂停'), artist, app]
            .filter(Boolean)
            .join(' · ');
        if (art && disc) {
            const cover = state.trackArt || '';
            if (cover) art.src = cover;
            else art.removeAttribute('src');
            art.classList.toggle('hidden', !cover);
            disc.classList.toggle('hidden', !!cover);
        }
        if (icon) {
            icon.setAttribute('data-lucide', state.playing ? 'pause' : 'play');
            if (global.lucide) global.lucide.createIcons();
        }
    }

    HD.ui.media = { init, sendMedia, sendClipboard, pasteFromPhone, syncFromState };
})(window);
