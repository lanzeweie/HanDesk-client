/* 关于窗口：点顶栏标题进入，显示应用名、版本、作者、邮箱和 GitHub 仓库。
   不读任何远程数据；GitHub 徽章只负责用系统浏览器打开仓库。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    const GITHUB_URL = 'https://github.com/lanzeweie/HanDesk-client';
    const MAIL = 'lanzeweie@foxmail.com';

    function el(id) {
        return document.getElementById(id);
    }

    function open() {
        const modal = el('about-modal');
        if (!modal) return;
        const name = el('about-app-name');
        const version = el('about-version');
        if (name) name.textContent = HD.APP_NAME;
        if (version) version.textContent = `v${HD.VERSION}`;
        modal.classList.remove('hidden');
        if (global.lucide) global.lucide.createIcons();
    }

    function close() {
        const modal = el('about-modal');
        if (modal) modal.classList.add('hidden');
    }

    async function copyMail() {
        try {
            await navigator.clipboard.writeText(MAIL);
            if (HD.ui.toast) HD.ui.toast.show('邮箱已复制', 'success');
        } catch (err) {
            // 剪贴板被系统拒绝时至少把地址留在屏幕上。
            if (HD.ui.toast) HD.ui.toast.show(`邮箱：${MAIL}`, 'info');
        }
        if (HD.haptic) HD.haptic(10);
    }

    function openGithub() {
        if (HD.haptic) HD.haptic(10);
        const update = HD.ui.update;
        if (update && update.openExternal) update.openExternal(GITHUB_URL);
    }

    function init() {
        const title = el('header-title');
        if (title) {
            title.addEventListener('click', () => {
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

        const mailButton = el('btn-copy-mail');
        if (mailButton) mailButton.addEventListener('click', copyMail);

        const githubButton = el('btn-open-github');
        if (githubButton) githubButton.addEventListener('click', openGithub);

        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape') return;
            const node = el('about-modal');
            if (node && !node.classList.contains('hidden')) close();
        });
    }

    HD.ui.about = { init, open, close };
})(window);
