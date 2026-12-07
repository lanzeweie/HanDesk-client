/* 首次启动教程：三个气泡标注「关于与外观 / 添加设备 / 自定指令」。
   - 只在本地没有标记的第一次启动出现一次，点「我已经了解啦」写下标记，之后不再打扰。
   - 遮罩、高亮框、箭头全用 CSS 画，不放图片，不给包体加体积。
   - 气泡位置按锚点实时算：右侧塞不下就翻到下面，下面塞不下就翻到上面，箭头始终对准锚点。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    const SEEN_KEY = 'handeck_tutorial_done_v1';
    const EDGE = 16; // 气泡与屏幕边缘的最小距离
    const GAP = 12; // 气泡与锚点之间的空隙
    const MIN_BUBBLE_W = 180; // 比这更窄就不放在侧面了

    // 三个锚点：`anchor` 是真实被点的元素，`bubble` / `spot` 与 HTML 里的 data 属性对应。
    // version 的 `clearOf`：它右侧那一行往下就是「添加设备」，气泡得从那个按钮外面起步。
    const TARGETS = [
        { key: 'version', anchor: 'subtitle-app', side: 'right', maxWidth: 236, clearOf: 'btn-add-host' },
        { key: 'add', anchor: 'btn-add-host', side: 'bottom', maxWidth: 300 },
        { key: 'matrix', anchor: 'tab-btn-matrix', side: 'top', maxWidth: 348 },
    ];
    let visible = false;
    let frame = 0;

    function el(id) {
        return document.getElementById(id);
    }

    function clamp(value, min, max) {
        return Math.min(Math.max(value, min), max);
    }

    function hasSeen() {
        try {
            return global.localStorage.getItem(SEEN_KEY) === '1';
        } catch (err) {
            return false;
        }
    }

    function markSeen() {
        try {
            global.localStorage.setItem(SEEN_KEY, '1');
        } catch (err) {
            /* 隐私模式存不进去：这次照常关掉，下次再讲一遍而已 */
        }
    }

    function viewport() {
        return {
            w: document.documentElement.clientWidth || global.innerWidth || 390,
            h: document.documentElement.clientHeight || global.innerHeight || 844,
        };
    }

    /** 箭头沿着气泡边缘滑动到锚点中心的正对面；超出内边距就贴边。 */
    function alignArrow(bubble, rect, side, box) {
        const arrow = bubble.querySelector('.tutorial-arrow');
        if (!arrow) return;
        if (side === 'right') {
            const center = rect.top + rect.height / 2 - box.top;
            arrow.style.top = clamp(center - 5, 10, box.h - 20) + 'px';
            arrow.style.left = '';
        } else {
            const center = rect.left + rect.width / 2 - box.left;
            arrow.style.left = clamp(center - 5, 12, box.w - 22) + 'px';
            arrow.style.top = '';
        }
    }

    /** 摆一个气泡 + 它的高亮框，返回气泡在视口里的矩形（给按钮避让用）。 */
    /** 气泡的可用范围：桌面预览是居中的手机壳，手机上就是整块屏幕。 */
    function bounds() {
        const view = viewport();
        const shell = el('app-shell');
        const rect = shell ? shell.getBoundingClientRect() : null;
        if (!rect || !rect.width) return { left: 0, right: view.w, top: 0, view };
        return { left: rect.left, right: rect.right, top: rect.top, view };
    }

    /** 摆一个气泡 + 它的高亮框，返回气泡在视口里的矩形（给按钮避让用）。
        `avoid` 是已经摆好的气泡：撞上就整体往下让，别互相盖住正文。 */
    function place(bubble, spot, rect, target, box, avoid) {
        const view = box.view;
        const maxWidth = Math.max(
            MIN_BUBBLE_W,
            Math.min(target.maxWidth, box.right - box.left - EDGE * 2)
        );
        let side = target.side;
        let width = maxWidth;

        if (side === 'right') {
            const room = box.right - EDGE - (rect.right + GAP);
            if (room < MIN_BUBBLE_W) side = 'bottom';
        }

        let x = 0;
        let y = 0;

        if (side === 'right') {
            x = rect.right + GAP;
            // 首启时「添加设备」就贴在版本号下面：从它右边缘外面起步，别把按钮压住。
            // 只有它确实挨着锚点那条竖线时才让位——设备多了它会滑到右边，跟气泡不冲突。
            const add = target.clearOf ? el(target.clearOf) : null;
            const addRect = add ? add.getBoundingClientRect() : null;
            if (addRect && addRect.left < rect.right + 40) {
                x = Math.max(x, addRect.right + 10);
            }
            // 右上角还有调试按钮：宽度收到它左边，别盖住那颗图标。
            // 按钮在「关于」里被关掉时不占位——display:none 的 rect 全是 0，
            // 拿它减宽度会把气泡压成最小宽度。
            const debug = el('btn-open-debug');
            const debugRect = debug ? debug.getBoundingClientRect() : null;
            if (debugRect && debugRect.width > 0) width = Math.min(width, debugRect.left - 8 - x);
            width = Math.max(MIN_BUBBLE_W, Math.min(width, box.right - EDGE - x));
        }

        bubble.classList.remove('is-hidden');
        bubble.style.width = width + 'px';
        const w = bubble.offsetWidth;
        const h = bubble.offsetHeight;

        if (side === 'right') {
            y = rect.top + rect.height / 2 - h / 2;
        } else if (side === 'bottom') {
            x = rect.left + rect.width / 2 - w / 2;
            y = rect.bottom + GAP;
            // 下面放不下（比如底部导航在屏幕最底）：翻到锚点上面。
            if (y + h > view.h - EDGE) {
                side = 'top';
                y = rect.top - GAP - h;
            }
        } else {
            x = rect.left + rect.width / 2 - w / 2;
            y = rect.top - GAP - h;
            if (y < EDGE) {
                side = 'bottom';
                y = rect.bottom + GAP;
            }
        }

        x = clamp(x, box.left + EDGE, Math.max(box.left + EDGE, box.right - EDGE - w));
        const topLimit = Math.max(EDGE, box.top + 8);
        y = clamp(y, topLimit, Math.max(topLimit, view.h - EDGE - h));

        // 与已摆好的气泡重叠就往下让；同屏最多三个气泡，挪几次就够。
        const list = avoid || [];
        for (let guard = 0; guard < 4; guard += 1) {
            const hit = list.find(
                (other) => x < other.right && x + w > other.left && y < other.bottom && y + h > other.top
            );
            if (!hit) break;
            y = clamp(hit.bottom + GAP, topLimit, Math.max(topLimit, view.h - EDGE - h));
        }

        bubble.style.left = x + 'px';
        bubble.style.top = y + 'px';
        bubble.dataset.side = side;
        alignArrow(bubble, rect, side, { left: x, top: y, w: w, h: h });

        spot.style.left = rect.left - 4 + 'px';
        spot.style.top = rect.top - 4 + 'px';
        spot.style.width = rect.width + 8 + 'px';
        spot.style.height = rect.height + 8 + 'px';
        spot.classList.remove('is-hidden');

        return { left: x, top: y, right: x + w, bottom: y + h };
    }

    /** 「我已经了解啦」固定在屏幕中间；真和气泡撞上了就挪到它上方。 */
    function placeDoneButton(view, bubbles) {
        const button = el('btn-tutorial-done');
        if (!button) return;

        const w = button.offsetWidth;
        const h = button.offsetHeight;
        const left = (view.w - w) / 2;
        let top = view.h / 2 - h / 2;

        for (const box of bubbles) {
            const hitsX = left < box.right && left + w > box.left;
            const hitsY = top < box.bottom + 10 && top + h > box.top - 10;
            if (hitsX && hitsY) top = box.top - 14 - h;
        }

        button.style.top = clamp(top, EDGE, Math.max(EDGE, view.h - EDGE - h)) + 'px';
    }

    function layout() {
        const overlay = el('tutorial-overlay');
        if (!overlay || !visible) return;

        const view = viewport();
        const box = bounds();
        const placed = [];

        for (const target of TARGETS) {
            const anchor = el(target.anchor);
            const bubble = overlay.querySelector(`[data-bubble="${target.key}"]`);
            const spot = overlay.querySelector(`[data-spot="${target.key}"]`);
            if (!bubble || !spot) continue;

            const rect = anchor ? anchor.getBoundingClientRect() : null;
            // 锚点这一帧不在（还没画出来 / 被隐藏）：这个气泡先不出现，别指向空气。
            if (!rect || !rect.width || !rect.height) {
                bubble.classList.add('is-hidden');
                spot.classList.add('is-hidden');
                continue;
            }

            placed.push(place(bubble, spot, rect, target, box, placed));
        }

        placeDoneButton(view, placed);
    }

    function schedule() {
        if (!visible || frame) return;
        frame = global.requestAnimationFrame(() => {
            frame = 0;
            layout();
        });
    }

    function show() {
        const overlay = el('tutorial-overlay');
        if (!overlay || visible) return;
        visible = true;
        overlay.classList.add('is-open');
        overlay.removeAttribute('aria-hidden');
        if (HD.ui.back) HD.ui.back.push('tutorial', close);
        try {
            layout();
        } finally {
            // 先摆好位置再淡入，避免气泡从左上角飞过来；排版出错也不能让遮罩黑着看不见。
            global.requestAnimationFrame(() => overlay.classList.add('is-ready'));
        }
        if (global.lucide) global.lucide.createIcons();
    }

    function close() {
        const overlay = el('tutorial-overlay');
        visible = false;
        markSeen();
        if (HD.ui.back) HD.ui.back.release('tutorial');
        if (overlay) {
            overlay.classList.remove('is-ready');
            overlay.classList.remove('is-open');
            overlay.setAttribute('aria-hidden', 'true');
        }
        if (HD.haptic) HD.haptic(10);
    }

    function bind() {
        const done = el('btn-tutorial-done');
        if (done) done.addEventListener('click', close);

        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && visible) close();
        });

        global.addEventListener('resize', schedule);
        global.addEventListener('orientationchange', schedule);

        // 设备栏重绘会换掉「添加设备」这个节点，位置要跟着重算。
        if (HD.state) {
            HD.state.on((reason) => {
                if (!visible) return;
                if (reason === 'hosts' || reason === 'activeHost') schedule();
            });
        }

        // 字体晚到会改变文案换行，进而改变气泡高度：落定后再排一次。
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(schedule);
    }

    function init() {
        bind();
        if (hasSeen()) return;
        // 这套教程只对第一次启动成立（那时必然还没配电脑）。老用户升级上来别被打断，
        // 直接把标记补上，省得下次冷启动再弹。
        const state = HD.state ? HD.state.get() : null;
        if (state && state.hosts.length) {
            markSeen();
            return;
        }
        // 等一帧：设备栏和底部导航的排版落定后再量位置。
        global.requestAnimationFrame(show);
    }

    HD.ui.onboarding = { init, show, close, relayout: schedule };
})(window);
