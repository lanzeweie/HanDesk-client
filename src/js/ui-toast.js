/* 顶部柔和白底胶囊提示气泡。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    const HOLD_MS = 2300;
    const FADE_MS = 200;
    const DOT_CLASS = {
        success: 'bg-miGreen',
        warn: 'bg-miOrange',
        info: 'bg-miBlue',
    };

    function show(message, level) {
        const container = document.getElementById('toast-container');
        if (!container) return;
        const toast = document.createElement('div');
        toast.className =
            'toast-pop px-4 py-2 rounded-full bg-white/95 border border-miBorder shadow-mi-float backdrop-blur-md flex items-center gap-2 text-xs font-medium text-miTextMain';
        const dot = DOT_CLASS[level] || DOT_CLASS.info;
        toast.innerHTML = `
            <span class="w-2 h-2 rounded-full shrink-0 ${dot}"></span>
            <span class="truncate max-w-[290px]"></span>
        `;
        toast.querySelector('span:last-child').textContent = String(message);
        container.appendChild(toast);
        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateY(-8px)';
            toast.style.transition = 'all 0.2s ease';
            setTimeout(() => toast.remove(), FADE_MS);
        }, HOLD_MS);
    }

    HD.ui.toast = { show };
})(window);
