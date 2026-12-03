/* 多语言：中文原文就是 key。
   - 中文环境原样返回；英文查 i18n-en.js 的表，查不到就退回中文。
     漏翻只会看到中文，不会把 "pair.qr" 这种 key 泄到界面上。
   - 静态文案靠 data-i18n / data-i18n-placeholder / data-i18n-title / data-i18n-aria 标记，
     首次 apply 时把原文缓存到 data-i18n-key，之后反复切换都拿同一份原文去查表。
   - 动态文案在 JS 里写 t('原文', { 变量 })，英文表里用 {变量} 占位。
   - 语言偏好存 localStorage（handeck_lang）：system / zh / en，首帧由 theme-boot 之外的本文件决定，
     所以 theme-boot 里不做语言的事。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    const KEY = 'handeck_lang';
    const VALID = ['system', 'zh', 'en'];

    let preference = 'system';
    let lang = 'zh';
    const listeners = [];

    function normalize(value) {
        return VALID.indexOf(value) >= 0 ? value : 'system';
    }

    /** 只有中英两种：中文（含 zh-TW / zh-HK）走中文，其余语言一律英文。 */
    function systemLang() {
        const list =
            navigator.languages && navigator.languages.length
                ? navigator.languages
                : [navigator.language || ''];
        for (const tag of list) {
            const lower = String(tag || '').toLowerCase();
            if (!lower) continue;
            return lower.indexOf('zh') === 0 ? 'zh' : 'en';
        }
        return 'zh';
    }

    function resolve() {
        if (preference === 'zh' || preference === 'en') return preference;
        return systemLang();
    }

    function readStored() {
        try {
            return normalize(global.localStorage.getItem(KEY));
        } catch (err) {
            return 'system';
        }
    }

    /** 取一条译文。查不到就返回原文——缺翻译是可见的中文，不是坏掉的 key。 */
    function t(text, vars) {
        const table = HD.i18nEn || {};
        let out = lang === 'en' && table[text] ? table[text] : text;
        if (vars) {
            out = String(out).replace(/\{(\w+)\}/g, (whole, name) =>
                Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole
            );
        }
        return out;
    }

    function applyText(scope) {
        scope.querySelectorAll('[data-i18n]').forEach((node) => {
            if (node.dataset.i18nKey === undefined) {
                // 文案跨多行时 textContent 里带换行和缩进，查表对不上；
                // 这种元素直接写 data-i18n="单行原文" 把 key 定死。
                node.dataset.i18nKey = node.dataset.i18n || node.textContent.trim();
            }
            node.textContent = t(node.dataset.i18nKey);
        });
    }

    function applyAttr(scope, attr, datasetKey, setter) {
        scope.querySelectorAll(`[data-i18n-${attr}]`).forEach((node) => {
            if (node.dataset[datasetKey] === undefined) {
                node.dataset[datasetKey] = node.getAttribute(attr) || '';
            }
            setter(node, t(node.dataset[datasetKey]));
        });
    }

    /** 把 root（默认整个文档）里的静态文案重新上一次语言。可重复调用。 */
    function apply(root) {
        const scope = root || document;
        applyText(scope);
        applyAttr(scope, 'placeholder', 'i18nPhKey', (node, text) => node.setAttribute('placeholder', text));
        applyAttr(scope, 'title', 'i18nTitleKey', (node, text) => node.setAttribute('title', text));
        applyAttr(scope, 'aria', 'i18nAriaKey', (node, text) => node.setAttribute('aria-label', text));
        document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    }

    function notify() {
        for (const fn of listeners.slice()) {
            try {
                fn(lang);
            } catch (err) {
                /* 一个模块重绘失败不能连累其他模块跟着不刷新 */
            }
        }
    }

    function set(next) {
        preference = normalize(next);
        try {
            global.localStorage.setItem(KEY, preference);
        } catch (err) {
            /* 隐私模式存不进去：本次运行内照常生效 */
        }
        lang = resolve();
        apply();
        notify();
    }

    /** 订阅「语言真的变了」，用来重绘 JS 拼出来的那部分界面。 */
    function onChange(fn) {
        if (typeof fn === 'function') listeners.push(fn);
    }

    function init() {
        preference = readStored();
        lang = resolve();
        apply();
        // 浏览器能报系统语言变化时，跟随系统这一档要跟着变。
        if (typeof global.addEventListener === 'function') {
            global.addEventListener('languagechange', () => {
                if (preference === 'system') set('system');
            });
        }
    }

    HD.i18n = {
        init,
        apply,
        set,
        t,
        onChange,
        get preference() {
            return preference;
        },
        get lang() {
            return lang;
        },
    };
})(window);
