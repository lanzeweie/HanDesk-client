/* 外观：跟随系统 / 浅色 / 深色 三态。
   - 存 localStorage（handeck_theme）：纯显示偏好，丢了最多重新选一次，不值得进 Tauri Store。
   - 切换时同步 <meta theme-color>、iOS 状态栏样式和 color-scheme，别让系统那一圈跟界面打架。
   - 首帧由 theme-boot.js 负责，这里接管之后的切换与系统主题变化。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    const KEY = 'handeck_theme';
    const VALID = ['system', 'light', 'dark'];
    const DEFAULT_META = { light: '#F5F6F8', dark: '#0E1013' };

    let preference = 'system';
    let media = null;

    function normalize(value) {
        return VALID.indexOf(value) >= 0 ? value : 'system';
    }

    function readStored() {
        try {
            return normalize(global.localStorage.getItem(KEY));
        } catch (err) {
            return 'system';
        }
    }

    function resolve(pref) {
        if (pref === 'dark' || pref === 'light') return pref;
        return media && media.matches ? 'dark' : 'light';
    }

    function paint(theme) {
        document.documentElement.setAttribute('data-theme', theme);

        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute('content', DEFAULT_META[theme]);

        const statusBar = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
        if (statusBar) statusBar.setAttribute('content', theme === 'dark' ? 'black' : 'default');

        document.documentElement.style.colorScheme = theme;
    }

    function apply() {
        paint(resolve(preference));
        if (HD.ui && HD.ui.about && HD.ui.about.syncTheme) HD.ui.about.syncTheme(preference);
    }

    function set(next) {
        preference = normalize(next);
        try {
            global.localStorage.setItem(KEY, preference);
        } catch (err) {
            /* 存不进去也照常生效，本次运行内有效 */
        }
        apply();
    }

    function init() {
        preference = readStored();
        media = global.matchMedia ? global.matchMedia('(prefers-color-scheme: dark)') : null;
        if (media && typeof media.addEventListener === 'function') {
            media.addEventListener('change', () => {
                if (preference === 'system') apply();
            });
        }
        apply();
    }

    HD.theme = {
        init,
        apply,
        set,
        get preference() {
            return preference;
        },
    };
})(window);
