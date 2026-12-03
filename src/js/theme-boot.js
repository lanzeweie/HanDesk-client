/* 主题引导：必须同步、必须在 <head> 里、必须早于 body 解析。
   只做一件事——把 data-theme 定下来，避免深色用户开机先看到一帧白底。

   CSP 是 script-src 'self'，不能写内联脚本，所以单独一个文件。
   真正的切换逻辑在 ui-theme.js，这里只负责首帧。 */
(function (global) {
    'use strict';

    var KEY = 'handeck_theme';
    var pref = 'system';
    try {
        pref = global.localStorage.getItem(KEY) || 'system';
    } catch (err) {
        /* 隐私模式读不到：按系统走 */
    }

    var dark =
        pref === 'dark' ||
        (pref === 'system' &&
            !!(global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches));

    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
})(window);
