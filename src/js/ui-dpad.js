/* 方向盘快捷键：方向盘（上下左右 = 方向键，OK = 回车）固定不动，
   下面是一块独立滚动的气泡快捷键区；整张卡片还能放大到接近全屏。
   快捷按键走 HID_KEY_PRESS，按键白名单在服务端 control/hid.py。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    /** 取译文。i18n 缺失时退回原文。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    // 分组只影响排列，不影响发什么键。顺序按「躺床上真实频率」排：
    // 看片、网页两组落在首屏，不用下滑。
    const SHORTCUT_GROUPS = [
        {
            title: '看片与全屏',
            items: [
                { key: 'SPACE', label: '播放暂停', hint: 'Space' },
                { key: 'F', label: '网页全屏', hint: 'F' },
                { key: 'ESC', label: '退出', hint: 'Esc' },
                { key: 'M', label: '静音', hint: 'M' },
                { key: 'ALT_ENTER', label: '窗口全屏', hint: 'Alt Enter' },
                { key: 'F11', label: '浏览器全屏', hint: 'F11' },
            ],
        },
        {
            title: '网页与翻页',
            items: [
                { key: 'PAGE_UP', label: '上一页', hint: 'PgUp' },
                { key: 'PAGE_DOWN', label: '下一页', hint: 'PgDn' },
                { key: 'F5', label: '刷新', hint: 'F5' },
                { key: 'CTRL_SHIFT_TAB', label: '上一标签', hint: 'Ctrl ⇧ Tab' },
                { key: 'CTRL_TAB', label: '下一标签', hint: 'Ctrl Tab' },
                { key: 'ALT_LEFT', label: '后退', hint: 'Alt ←' },
            ],
        },
        {
            title: '窗口',
            items: [
                { key: 'ALT_TAB', label: '切回上窗', hint: 'Alt Tab' },
                { key: 'WIN_TAB', label: '所有窗口', hint: 'Win Tab' },
                { key: 'WIN_UP', label: '最大化', hint: 'Win ↑' },
                { key: 'WIN_D', label: '显示桌面', hint: 'Win D' },
                { key: 'CTRL_W', label: '关标签', hint: 'Ctrl W' },
                { key: 'ALT_F4', label: '关程序', hint: 'Alt F4' },
            ],
        },
        {
            title: '救场与微调',
            items: [
                { key: 'CTRL_SHIFT_T', label: '恢复标签', hint: 'Ctrl ⇧ T' },
                { key: 'CTRL_PLUS', label: '放大', hint: 'Ctrl +' },
                { key: 'CTRL_MINUS', label: '缩小', hint: 'Ctrl −' },
                { key: 'TAB', label: '切焦点', hint: 'Tab' },
                { key: 'CTRL_Z', label: '撤销', hint: 'Ctrl Z' },
                { key: 'CTRL_S', label: '保存', hint: 'Ctrl S' },
            ],
        },
    ];

    let inited = false;

    function init() {
        if (inited) return;
        inited = true;
        const switchButton = document.getElementById('btn-switch-dpad');
        if (switchButton) switchButton.addEventListener('click', toggleMode);

        const expandButton = document.getElementById('btn-expand-pad');
        if (expandButton) expandButton.addEventListener('click', toggleExpand);

        // 横屏按钮：只负责翻状态，卡片旋转和坐标换算都归 ui-trackpad。
        const rotateButton = document.getElementById('btn-rotate-pad');
        if (rotateButton) {
            rotateButton.addEventListener('click', () => {
                const trackpad = HD.ui.trackpad;
                if (!trackpad) return;
                trackpad.setLandscape(!trackpad.isLandscape());
            });
        }

        const scrim = document.getElementById('pad-expand-scrim');
        if (scrim) scrim.addEventListener('click', () => setExpanded(false));

        // 换语言时 i18n.apply() 会把这两处状态文案刷回静态原文；按当前模式再写一遍，
        // 否则标签写着「触摸板」、实际还在快捷键模式，点板子当然没反应。
        if (HD.i18n) {
            HD.i18n.onChange(() => {
                const on = !!HD.state.get().isDpadMode;
                const modeLabel = document.getElementById('pad-mode-label');
                const btnText = document.getElementById('text-pad-mode');
                if (modeLabel) modeLabel.textContent = t(on ? '快捷键' : '触摸板');
                if (btnText) btnText.textContent = t(on ? '触摸板' : '快捷键');
            });
        }

        renderShortcuts();

        const view = document.getElementById('dpad-controller-view');
        if (view) {
            // 方向盘和气泡都带 data-dpad-key：一个委托监听器管到底。
            view.addEventListener('pointerdown', (event) => {
                const target = event.target.closest('[data-dpad-key]');
                if (!target) return;
                event.preventDefault();
                sendKey(target.dataset.dpadKey);
            });
        }

        // 卡片被折叠/切走时，别让方向盘的按压态留在屏幕上。
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) setExpanded(false);
        });
    }

    function renderShortcuts() {
        const host = document.getElementById('dpad-shortcuts');
        if (!host) return;
        host.innerHTML = SHORTCUT_GROUPS.map(
            (group) => `
            <div class="mb-1.5 last:mb-0">
                <div class="px-1 pb-1 text-[10px] font-semibold text-miTextSub">${t(group.title)}</div>
                <div class="grid grid-cols-3 gap-1.5">
                    ${group.items
                        .map(
                            (item) => `
                        <button data-dpad-key="${item.key}" class="h-10 rounded-2xl bg-miCard border border-miBorder shadow-sm flex flex-col items-center justify-center active:scale-95 active:border-miBlue/60 active:bg-miBlueSoft transition">
                            <span class="text-[11px] font-semibold text-miTextMain leading-none">${t(item.label)}</span>
                            <span class="text-[9px] text-miTextSub leading-none mt-1">${item.hint}</span>
                        </button>`
                        )
                        .join('')}
                </div>
            </div>`
        ).join('');
    }

    function toggleMode() {
        if (HD.haptic) HD.haptic(12);
        // 切模式前先把可能按住的左键放掉，通道不会留着按键。
        if (HD.ui.trackpad) HD.ui.trackpad.releaseAll();

        const next = !HD.state.get().isDpadMode;
        HD.state.setDpadMode(next);

        const card = document.getElementById('pad-card');
        const guide = document.getElementById('trackpad-center-guide');
        const dpad = document.getElementById('dpad-controller-view');
        const pad = document.getElementById('trackpad-surface');
        const modeLabel = document.getElementById('pad-mode-label');
        const statusDot = document.getElementById('pad-status-dot');
        const btnIcon = document.getElementById('icon-pad-mode');
        const btnText = document.getElementById('text-pad-mode');

        if (next) {
            guide.classList.add('hidden');
            dpad.classList.remove('hidden');
            dpad.classList.add('flex');
            // 方向盘模式下这块面板要让气泡区原生滚动，触控板手势已经关掉了。
            if (pad) pad.classList.add('pad-scrolling');

            modeLabel.textContent = t('快捷键');
            statusDot.className = 'w-1.5 h-1.5 rounded-full bg-miOrange shrink-0';
            btnIcon.setAttribute('data-lucide', 'mouse-pointer-2');
            btnText.textContent = t('触摸板');
        } else {
            dpad.classList.add('hidden');
            dpad.classList.remove('flex');
            guide.classList.remove('hidden');
            if (pad) pad.classList.remove('pad-scrolling');

            modeLabel.textContent = t('触摸板');
            statusDot.className = 'w-1.5 h-1.5 rounded-full bg-miBlue shrink-0';
            btnIcon.setAttribute('data-lucide', 'gamepad');
            btnText.textContent = t('快捷键');
        }
        // 卡片带着模式类，横屏按钮的显隐条件（全屏 + 触摸板）直接就成立。
        if (card) card.classList.toggle('is-dpad', next);
        syncRotateButton(card ? card.classList.contains('is-expanded') : false);
        if (global.lucide) global.lucide.createIcons();
    }

    function setExpanded(next) {
        const card = document.getElementById('pad-card');
        const scrim = document.getElementById('pad-expand-scrim');
        const button = document.getElementById('btn-expand-pad');
        if (!card) return;
        if (card.classList.contains('is-expanded') === !!next) return;

        // 尺寸突变时旧手势的坐标系已经没意义，先收尾再换布局。
        if (HD.ui.trackpad) HD.ui.trackpad.releaseAll();
        // 收起时先转回竖屏：否则会先在竖屏尺寸里摆一次，再转回去。
        if (!next && HD.ui.trackpad) HD.ui.trackpad.setLandscape(false);
        card.classList.toggle('is-expanded', next);
        if (scrim) scrim.classList.toggle('hidden', !next);
        if (button) {
            button.title = t(next ? '收起操作区' : '放大操作区');
            button.innerHTML = `<i data-lucide="${next ? 'minimize-2' : 'maximize'}" class="w-3.5 h-3.5"></i>`;
        }
        syncRotateButton(next);
        if (global.lucide) global.lucide.createIcons();
        if (HD.haptic) HD.haptic(10);
    }

    /** 按钮显不显示由 CSS 的 `.is-expanded:not(.is-dpad)` 决定；
        这里只做一件 CSS 做不到的事：看不见的时候必须回竖屏。 */
    function syncRotateButton(expanded) {
        const visible = !!expanded && !HD.state.get().isDpadMode;
        if (!visible && HD.ui.trackpad) HD.ui.trackpad.setLandscape(false);
    }

    function toggleExpand() {
        const card = document.getElementById('pad-card');
        if (!card) return;
        setExpanded(!card.classList.contains('is-expanded'));
    }

    function sendKey(key) {
        if (HD.haptic) HD.haptic(14);
        HD.protocol
            .sendActive('HID_KEY_PRESS', { key }, { silent: false })
            .catch(() => HD.ui.toast.show(t('设备未连接'), 'warn'));
    }

    HD.ui.dpad = {
        init,
        toggleMode,
        toggleExpand,
        setExpanded,
        sendKey,
        renderShortcuts,
        SHORTCUT_GROUPS,
    };
})(window);
