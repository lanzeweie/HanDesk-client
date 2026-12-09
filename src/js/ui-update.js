/* 版本检查与更新提示。
   - 启动后静默查一次 GitHub 最新 release，最多等 3 秒；连不上就当没更新，界面完全不受影响。
   - 有新版本才弹窗，弹窗随时能关（右上角 x 或点空白处）；关掉不记任何状态，下次启动照常检查。
   - 只有点「跳过本次版本」才记下这个版本号，往后只有更高的版本才会再弹。
   - 手动入口是「关于与外观」抽屉里的「检查更新」：不管有没有更新都给结果。
   - 下载交给系统浏览器，应用内不碰安装包。给两个直链：直连 GitHub，和套了国内
     加速镜像的那一份，网络不通时用户自己换另一个。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    /** 取译文。i18n 缺失时退回原文。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    const REPO = 'lanzeweie/HanDesk-client';
    const RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;
    // 安装包直链：latest 恒链永远指向最新 release，发新版不用改这里；代价是资产名必须固定，
    // 所以指向构建产物一直沿用的 app-arm64-v8a-release.apk。
    const APK_URL = `https://github.com/${REPO}/releases/latest/download/app-arm64-v8a-release.apk`;
    const APK_URL_CN = `https://gh-proxy.org/${APK_URL}`;
    const TIMEOUT_MS = 3000;
    const SKIP_KEY = 'handeck_skipped_version';
    const VERSION_RE = /\d+(?:\.\d+)*/;

    let latestRelease = null; // 本次运行查到的结果，跳过按钮要拿它的版本号
    let dismissAction = 'close'; // 单按钮当前表示「关闭」还是「重试」
    // 每关一次窗口加一：手动检查途中用户把窗口关了，回来的结果就不能再弹一次。
    let modalToken = 0;

    function el(id) {
        return document.getElementById(id);
    }

    // ------------------------------------------------------------------ #
    // 版本比较
    // ------------------------------------------------------------------ #

    function parseVersion(text) {
        const match = VERSION_RE.exec(String(text || ''));
        if (!match) return [];
        const parts = match[0].split('.').map((piece) => parseInt(piece, 10));
        // 末尾的 0 不影响大小关系：3.7 与 3.7.0 必须算同一版。
        while (parts.length > 1 && parts[parts.length - 1] === 0) parts.pop();
        return parts;
    }

    function isNewer(latest, current) {
        const newer = parseVersion(latest);
        const mine = parseVersion(current);
        if (!newer.length || !mine.length) return false;
        const length = Math.max(newer.length, mine.length);
        for (let i = 0; i < length; i += 1) {
            const a = newer[i] || 0;
            const b = mine[i] || 0;
            if (a !== b) return a > b;
        }
        return false;
    }

    // ------------------------------------------------------------------ #
    // 跳过记录
    // ------------------------------------------------------------------ #

    function readSkipped() {
        try {
            return localStorage.getItem(SKIP_KEY) || '';
        } catch (err) {
            return '';
        }
    }

    function writeSkipped(version) {
        try {
            localStorage.setItem(SKIP_KEY, version);
        } catch (err) {
            /* 隐私模式存不进去：这一版照样跳过，只是下次还会问 */
        }
    }

    // ------------------------------------------------------------------ #
    // 查 GitHub 最新 release
    // ------------------------------------------------------------------ #

    async function fetchLatest() {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        // 3 秒硬上限：GitHub 在国内经常连不上，宁可放弃检查也不让用户等。
        const timer = controller ? setTimeout(() => controller.abort(), TIMEOUT_MS) : null;
        try {
            const response = await fetch(RELEASE_API, {
                cache: 'no-store',
                headers: { Accept: 'application/vnd.github+json' },
                signal: controller ? controller.signal : undefined,
            });
            if (!response.ok) return null;
            const payload = await response.json();
            const tag = String((payload && payload.tag_name) || '').trim();
            const version = tag.replace(/^[vV]/, '');
            if (!parseVersion(version).length) return null;
            return {
                version,
                notes: String((payload && payload.body) || '').trim(),
            };
        } catch (err) {
            // 超时 / 断网 / CORS 被拦 / 返回不是 JSON：一律当作没查到。
            return null;
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    /**
     * 打开外部链接。Tauri 外壳里走 opener 插件（移动端只有这样才会用系统浏览器），
     * 浏览器预览退回 window.open，再不行就在当前页跳转。
     */
    async function openExternal(url) {
        const core = global.__TAURI__ && global.__TAURI__.core;
        if (core && typeof core.invoke === 'function') {
            try {
                await core.invoke('plugin:opener|open_url', { url });
                return;
            } catch (err) {
                /* 旧外壳没装 opener：继续走下面的浏览器兜底 */
            }
        }
        try {
            if (global.open(url, '_blank', 'noopener')) return;
        } catch (err) {
            /* 被拦了就用 location 兜底 */
        }
        try {
            global.location.href = url;
        } catch (err) {
            /* 什么都不行了：至少不抛异常 */
        }
    }

    // ------------------------------------------------------------------ #
    // 弹窗
    // ------------------------------------------------------------------ #

    function setText(id, text) {
        const node = el(id);
        if (node) node.textContent = text;
    }

    /** update = 两个按钮；single = 关闭；retry = 重试；waiting = 检查中不给按钮。 */
    function setActionMode(mode) {
        const actions = el('update-actions');
        const dismiss = el('btn-update-dismiss');
        if (actions) actions.style.display = mode === 'update' ? '' : 'none';
        if (!dismiss) return;
        dismiss.style.display = mode === 'single' || mode === 'retry' ? '' : 'none';
        dismiss.textContent = mode === 'retry' ? t('重试') : t('关闭');
        dismissAction = mode === 'retry' ? 'retry' : 'close';
    }

    function openModal() {
        const modal = el('update-modal');
        if (modal) modal.classList.remove('hidden');
        if (HD.ui.back) HD.ui.back.push('update', closeModal);
    }

    function closeModal() {
        modalToken += 1;
        const modal = el('update-modal');
        if (modal) modal.classList.add('hidden');
        if (HD.ui.back) HD.ui.back.release('update');
    }

    function showUpdate(info) {
        latestRelease = info;
        setText('update-title', t('发现新版本'));
        setText('update-version', `v${HD.VERSION} → v${info.version}`);
        setText('update-notes', info.notes || t('这个版本没有写更新说明。'));
        setActionMode('update');
        openModal();
    }

    function showMessage(title, message, mode) {
        setText('update-title', title);
        setText('update-version', t('当前 {version}', { version: `v${HD.VERSION}` }));
        setText('update-notes', message);
        setActionMode(mode);
        openModal();
    }

    // ------------------------------------------------------------------ #
    // 检查入口
    // ------------------------------------------------------------------ #

    /** 启动时检查：只有「真比本地新，且不是用户跳过的那个版本」才打扰用户。 */
    async function autoCheck() {
        const info = await fetchLatest();
        if (!info) return;
        if (!isNewer(info.version, HD.VERSION)) return;
        const skipped = readSkipped();
        if (skipped && !isNewer(info.version, skipped)) return;
        const modal = el('update-modal');
        if (modal && !modal.classList.contains('hidden')) return; // 用户已经手动打开了检查窗口
        showUpdate(info);
    }

    /** 手动入口（关于抽屉里的「检查更新」）：查完必须给个结果，失败也要说清楚。 */
    async function checkNow() {
        latestRelease = null;
        const token = ++modalToken;
        setText('update-title', t('检查更新'));
        setText('update-version', t('当前 {version}', { version: `v${HD.VERSION}` }));
        setText('update-notes', t('正在检查…'));
        setActionMode('waiting');
        openModal();

        const info = await fetchLatest();
        if (token !== modalToken) return; // 用户等的时候已经把窗口关了
        if (!info) {
            showMessage(t('检查更新失败'), t('连不上 GitHub，稍后再试。'), 'retry');
            return;
        }
        if (isNewer(info.version, HD.VERSION)) {
            showUpdate(info);
            return;
        }
        latestRelease = info;
        showMessage(
            t('已是最新版本'),
            t('{version} 就是当前最新版本。', { version: `v${HD.VERSION}` }),
            'single'
        );
    }

    // ------------------------------------------------------------------ #
    // 初始化
    // ------------------------------------------------------------------ #

    function init() {
        const modal = el('update-modal');
        if (modal) {
            // 点卡片外的空白关闭：只认直接点在遮罩上的那一下。
            modal.addEventListener('click', (event) => {
                if (event.target === modal) closeModal();
            });
        }

        const closeButton = el('btn-close-update');
        if (closeButton) closeButton.addEventListener('click', closeModal);

        // 两个按钮都开系统浏览器下载同一个安装包，只是地址不同。
        const downloadButton = el('btn-update-download');
        if (downloadButton) {
            downloadButton.addEventListener('click', () => {
                if (HD.haptic) HD.haptic(10);
                openExternal(APK_URL_CN);
            });
        }

        const directButton = el('btn-update-direct');
        if (directButton) {
            directButton.addEventListener('click', () => {
                if (HD.haptic) HD.haptic(10);
                openExternal(APK_URL);
            });
        }

        const skipButton = el('btn-update-skip');
        if (skipButton) {
            skipButton.addEventListener('click', () => {
                const version = latestRelease ? latestRelease.version : '';
                if (version) writeSkipped(version);
                if (HD.haptic) HD.haptic(12);
                closeModal();
                if (version && HD.ui.toast) {
                    HD.ui.toast.show(t('已跳过 {version}，下一版再提醒', { version: `v${version}` }), 'info');
                }
            });
        }

        const dismissButton = el('btn-update-dismiss');
        if (dismissButton) {
            dismissButton.addEventListener('click', () => {
                if (dismissAction === 'retry') {
                    checkNow();
                    return;
                }
                closeModal();
            });
        }

        const checkButton = el('btn-check-update');
        if (checkButton) {
            checkButton.addEventListener('click', () => {
                if (HD.haptic) HD.haptic(10);
                checkNow();
            });
        }
    }

    HD.ui.update = { init, autoCheck, checkNow, openExternal };
})(window);
