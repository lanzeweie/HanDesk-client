/* 关于与外观：点标题进入底部抽屉。
   - 内容只读本地状态（当前设备、客户端/服务端版本、作者），不请求任何远程数据。
   - 外观三态写 localStorage，真正的应用在 js/ui-theme.js 里。
   - GitHub 徽章只负责用系统浏览器打开仓库。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    const GITHUB_URL = 'https://github.com/lanzeweie/HanDesk-client';
    const MAIL = 'lanzeweie@foxmail.com';
    const CLOSE_MS = 320; // 跟 #about-sheet 的 transform 过渡对齐
    const DRAG_CLOSE_PX = 90;
    const DEBUG_KEY = 'handeck_debug_btn';

    let closeTimer = null;
    let openFrame = 0;

    /** 取译文。i18n 缺失时退回原文。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    function el(id) {
        return document.getElementById(id);
    }

    /** 语言三态高亮。i18n 每次 apply 都会经过这里，界面和存储不会各说各话。 */
    function syncLang() {
        const seg = el('seg-lang');
        if (!seg || !HD.i18n) return;
        const current = HD.i18n.preference;
        seg.querySelectorAll('[data-lang]').forEach((btn) => {
            btn.classList.toggle('is-on', btn.dataset.lang === current);
        });
    }

    function isOpen() {
        const modal = el('about-modal');
        return !!(modal && modal.classList.contains('is-open'));
    }

    /** 报文日志默认关闭：它是给开发者排查连不上这类问题时临时开的，平时不该占顶栏，
       也不该在后台白攒 DOM。 */
    function debugVisible() {
        try {
            return global.localStorage.getItem(DEBUG_KEY) === '1';
        } catch (err) {
            return false;
        }
    }

    /** 顶栏按钮和抽屉里的开关是同一件事的两面，永远一起改。 */
    function applyDebugVisible(visible) {
        const button = el('btn-open-debug');
        if (button) button.classList.toggle('hidden', !visible);
        // 关着的时候连记录都要停：只藏入口、DOM 照写，那不叫关闭。
        if (HD.ui.debug && HD.ui.debug.setEnabled) HD.ui.debug.setEnabled(visible);
        const sw = el('btn-toggle-debug');
        if (!sw) return;
        sw.setAttribute('aria-checked', visible ? 'true' : 'false');
        sw.classList.toggle('bg-miBlue', visible);
        sw.classList.toggle('justify-end', visible);
        sw.classList.toggle('bg-miMute', !visible);
        sw.classList.toggle('justify-start', !visible);
    }

    function setDebugVisible(visible) {
        try {
            global.localStorage.setItem(DEBUG_KEY, visible ? '1' : '0');
        } catch (err) {
            /* 隐私模式下存不住：本次运行内照样生效 */
        }
        applyDebugVisible(visible);
        // 关掉就等于收起了入口：已经摊开的报文面板一起收掉，别留下一个没有入口的面板。
        if (!visible) {
            const drawer = el('debug-drawer');
            if (drawer && !drawer.classList.contains('hidden') && HD.ui.debug) HD.ui.debug.close();
        }
    }

    /** 三态高亮。ui-theme 每次 apply 都会叫一次，界面和存储不会各说各话。 */
    function syncTheme(preference) {
        const seg = el('seg-theme');
        if (!seg) return;
        const current = preference || (HD.theme ? HD.theme.preference : 'system');
        seg.querySelectorAll('[data-pref]').forEach((btn) => {
            btn.classList.toggle('is-on', btn.dataset.pref === current);
        });
    }

    /** 打开时对齐一次：设备名、在线状态、两端版本。 */
    function syncInfo() {
        const host = HD.state && HD.state.getActiveHost ? HD.state.getActiveHost() : null;

        if (el('about-app-name')) el('about-app-name').textContent = HD.APP_NAME || 'HanDeck';
        if (el('about-version')) el('about-version').textContent = `v${HD.VERSION}`;
        if (el('about-app-version')) el('about-app-version').textContent = `app v${HD.VERSION}`;
        if (el('about-host-version')) {
            el('about-host-version').textContent = host && host.version
                ? `host v${host.version}`
                : t('未连接');
        }

        if (el('about-device-name')) {
            el('about-device-name').textContent = host ? host.name : t('暂无设备');
        }

        const dot = el('about-device-dot');
        if (dot) dot.classList.toggle('hidden', !(host && host.online));

        const state = el('about-device-state');
        if (state) {
            state.classList.toggle('hidden', !host);
            state.textContent = host && host.online ? t('在线') : t('离线');
        }

        syncTheme();
        syncLang();
    }

    function open() {
        const modal = el('about-modal');
        const sheet = el('about-sheet');
        if (!modal) return;
        if (closeTimer) {
            clearTimeout(closeTimer);
            closeTimer = null;
        }
        syncInfo();
        modal.classList.remove('hidden');
        // 打开就压一条历史：系统返回先关抽屉，而不是直接退出 app。
        if (HD.ui.back) HD.ui.back.push('about', close);
        // 同一帧里改 display 和 transform 不会触发过渡，推到下一帧再加 is-open。
        openFrame = global.requestAnimationFrame(() => {
            openFrame = 0;
            modal.classList.add('is-open');
            if (sheet) sheet.style.transform = '';
        });
        if (global.lucide) global.lucide.createIcons();
    }

    function close() {
        const modal = el('about-modal');
        const sheet = el('about-sheet');
        if (HD.ui.back) HD.ui.back.release('about');
        if (!modal || modal.classList.contains('hidden')) return;
        // 刚点开就返回：is-open 还没加上，这一帧也得作废，不然抽屉会自己弹出来。
        if (openFrame) {
            global.cancelAnimationFrame(openFrame);
            openFrame = 0;
        }
        modal.classList.remove('is-open');
        if (sheet) {
            sheet.classList.remove('dragging');
            sheet.style.transform = '';
        }
        if (closeTimer) clearTimeout(closeTimer);
        closeTimer = global.setTimeout(() => {
            modal.classList.add('hidden');
            closeTimer = null;
        }, CLOSE_MS);
    }

    /** 下拉关闭：把手和品牌行都能拖；按在按钮上不启动，免得点关闭变成拖。 */
    function bindDrag(node) {
        if (!node) return;
        const sheet = el('about-sheet');
        let startY = 0;
        let dy = 0;
        let active = false;

        node.addEventListener('pointerdown', (event) => {
            if (event.target.closest('button')) return;
            active = true;
            startY = event.clientY;
            dy = 0;
            if (sheet) sheet.classList.add('dragging');
            try {
                node.setPointerCapture(event.pointerId);
            } catch (err) {
                /* 某些 WebView 不支持捕获，忽略 */
            }
        });

        node.addEventListener('pointermove', (event) => {
            if (!active || !sheet) return;
            dy = Math.max(0, event.clientY - startY);
            sheet.style.transform = `translateY(${dy}px)`;
        });

        const end = () => {
            if (!active) return;
            active = false;
            if (!sheet) return;
            sheet.classList.remove('dragging');
            if (dy > DRAG_CLOSE_PX) close();
            else sheet.style.transform = '';
            dy = 0;
        };

        node.addEventListener('pointerup', end);
        node.addEventListener('pointercancel', end);
    }

    async function copyMail() {
        try {
            await navigator.clipboard.writeText(MAIL);
            if (HD.ui.toast) HD.ui.toast.show(t('邮箱已复制'), 'success');
        } catch (err) {
            // 剪贴板被系统拒绝时至少把地址留在屏幕上。
            if (HD.ui.toast) HD.ui.toast.show(t('邮箱：{mail}', { mail: MAIL }), 'info');
        }
        if (HD.haptic) HD.haptic(10);
    }

    function openGithub() {
        if (HD.haptic) HD.haptic(10);
        const update = HD.ui.update;
        if (update && update.openExternal) update.openExternal(GITHUB_URL);
    }

    function init() {
        const entry = el('btn-about');
        if (entry) {
            entry.addEventListener('click', () => {
                if (HD.haptic) HD.haptic(8);
                open();
            });
        }

        const modal = el('about-modal');
        if (modal) {
            // 只认点在遮罩本身的那一下，点卡片内部不关。
            modal.addEventListener('click', (event) => {
                if (event.target === modal) close();
            });
        }

        const closeButton = el('btn-close-about');
        if (closeButton) closeButton.addEventListener('click', close);

        const seg = el('seg-theme');
        if (seg) {
            seg.addEventListener('click', (event) => {
                const button = event.target.closest('[data-pref]');
                if (!button || !HD.theme) return;
                if (HD.haptic) HD.haptic(10);
                HD.theme.set(button.dataset.pref);
            });
        }

        const segLang = el('seg-lang');
        if (segLang) {
            segLang.addEventListener('click', (event) => {
                const button = event.target.closest('[data-lang]');
                if (!button || !HD.i18n) return;
                if (HD.haptic) HD.haptic(10);
                HD.i18n.set(button.dataset.lang);
            });
        }
        // 语言一换，整个界面都要重画；这里只负责把三态高亮对上。
        if (HD.i18n) HD.i18n.onChange(syncLang);

        const debugSwitch = el('btn-toggle-debug');
        if (debugSwitch) {
            debugSwitch.addEventListener('click', () => {
                if (HD.haptic) HD.haptic(10);
                setDebugVisible(!debugVisible());
            });
        }
        // 上次关掉了就一进页面就收起来，不用等用户开抽屉。
        applyDebugVisible(debugVisible());

        const mailButton = el('btn-copy-mail');
        if (mailButton) mailButton.addEventListener('click', copyMail);

        const githubButton = el('btn-open-github');
        if (githubButton) githubButton.addEventListener('click', openGithub);

        bindDrag(el('about-grab'));
        bindDrag(el('about-head'));

        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && isOpen()) close();
        });
    }

    HD.ui.about = { init, open, close, syncTheme, syncLang };
})(window);
