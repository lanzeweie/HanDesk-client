/* 触摸板鼠标：原生 Pointer Events + 手势状态机，不依赖任何手势库。
   参数按 ARCHITECTURE.md §6.4：加速度 1.15 + min(d×0.075, 1.75)、
   移动节流 24ms、双指滚动系数 1.5 / 节流 32ms、轻点 240ms·12px、
   长按 420ms·10px、双击锁定拖拽 320ms。

   一次「第一根手指按下 → 全部抬起」称为一个手势（gesture）。所有位移先进
   缓冲区，再按节流整批发出——逐帧丢弃会让快甩时的位移凭空消失。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    /** 取译文。i18n 缺失时退回原文。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    const MOVE_THROTTLE_MS = 24;
    const SCROLL_THROTTLE_MS = 32;
    const SCROLL_FACTOR = 1.5;
    const TAP_MAX_MS = 240;
    const TAP_MAX_DIST = 12;
    const LONG_PRESS_MS = 420;
    const LONG_PRESS_MAX_DIST = 10;
    const DOUBLE_TAP_MS = 320;

    const DEFAULT_HINT = '单指移动 · 轻点左键 · 双指滚动 · 双指轻点右键';
    const DEFAULT_SUB_HINT = '长按拖拽框选 · 双击后滑动锁定拖拽';
    const PRESS_HINT = '拖拽中 · 移动手指框选';
    const LOCK_HINT = '拖拽锁定 · 再轻点一次放下';
    const DISABLED_HINT = '触摸板已禁用';
    const DISABLED_SUB_HINT = '手势已停用，页面恢复原生滚动';

    const DISABLED_KEY = 'handeck_pad_disabled';

    let refs = null;
    const pointers = new Map();
    let gesture = null;
    let lockSource = null;
    let longPressTimer = null;
    let lastTapAt = 0;
    // 禁用要跨启动保留：关掉通常是一段时间都不需要它，而不是「这一会儿不想动」。
    // 只存内存的话，重开 App 又自己活了，等于每次都得重新关一遍。
    let disabled = loadDisabled();

    const moveBuffer = { x: 0, y: 0 };
    let moveTimer = null;
    let moveSentAt = 0;
    let scrollBuffer = 0;
    let scrollTimer = null;
    let scrollSentAt = 0;

    function send(type, payload, silent) {
        // 触控板是 24ms 一帧的高频路径：连接没就绪就当场收手，
        // 别让每帧都走一趟「抛出 → catch 吞掉」。
        const host = HD.state.getActiveHost();
        if (!host || !HD.pool.isReady(host.id)) return;
        HD.protocol
            .sendActive(type, payload, { silent: !!silent })
            .catch(() => {});
    }

    function isPadMode() {
        return !HD.state.get().isDpadMode;
    }

    // ------------------------------------------------------------------ #
    // 位移缓冲与节流
    // ------------------------------------------------------------------ #

    function flushMove() {
        if (!moveBuffer.x && !moveBuffer.y) return;
        const dx = moveBuffer.x;
        const dy = moveBuffer.y;
        moveBuffer.x = 0;
        moveBuffer.y = 0;
        moveSentAt = Date.now();
        send('HID_MOUSE_MOVE', { dx, dy }, true);
    }

    function scheduleMove() {
        if (moveTimer) return;
        const wait = Math.max(0, MOVE_THROTTLE_MS - (Date.now() - moveSentAt));
        moveTimer = setTimeout(() => {
            moveTimer = null;
            flushMove();
        }, wait);
    }

    function flushScroll() {
        if (!scrollBuffer) return;
        const dy = Math.round(scrollBuffer);
        scrollBuffer -= dy;
        scrollSentAt = Date.now();
        if (dy) send('HID_MOUSE_SCROLL', { dy }, true);
    }

    function scheduleScroll() {
        if (scrollTimer) return;
        const wait = Math.max(0, SCROLL_THROTTLE_MS - (Date.now() - scrollSentAt));
        scrollTimer = setTimeout(() => {
            scrollTimer = null;
            flushScroll();
        }, wait);
    }

    // ------------------------------------------------------------------ #
    // 视觉反馈
    // ------------------------------------------------------------------ #

    // 全屏后可以横握手机：整张卡片顺时针转 90°，内容的上方仍朝向眼睛。
    // 转过去以后屏幕坐标和板面坐标差了 90°，所有触点都要先换算再用。
    let landscape = false;

    /** 屏幕坐标 → 板面坐标（板面左上角为原点；横屏时按旋转后的板面算）。 */
    function localPoint(clientX, clientY) {
        const rect = refs
            ? refs.pad.getBoundingClientRect()
            : { left: 0, top: 0, width: 0, height: 0 };
        if (!landscape) {
            return { x: clientX - rect.left, y: clientY - rect.top, w: rect.width, h: rect.height };
        }
        // 顺时针 90°：屏幕包围盒的宽是板面的高，高是板面的宽。
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        return {
            x: clientY - cy + rect.height / 2,
            y: -(clientX - cx) + rect.width / 2,
            w: rect.height,
            h: rect.width,
        };
    }

    function moveGlow(el, clientX, clientY) {
        if (!el) return;
        const point = localPoint(clientX, clientY);
        el.style.left = `${point.x}px`;
        el.style.top = `${point.y}px`;
        el.classList.add('active');
    }

    function positionCursor(clientX, clientY) {
        if (!refs || !refs.cursor) return;
        const point = localPoint(clientX, clientY);
        refs.cursor.style.left = `${Math.min(point.w - 70, Math.max(8, point.x + 14))}px`;
        refs.cursor.style.top = `${Math.min(point.h - 40, Math.max(36, point.y - 26))}px`;
        refs.cursor.style.opacity = '1';
    }

    function spawnRipple(clientX, clientY, isRight) {
        if (!refs) return;
        const point = localPoint(clientX, clientY);
        const ripple = document.createElement('div');
        ripple.className = 'soft-ripple' + (isRight ? ' right-tap' : '');
        ripple.style.left = `${point.x}px`;
        ripple.style.top = `${point.y}px`;
        refs.pad.appendChild(ripple);
        setTimeout(() => ripple.remove(), 480);
    }

    function setHint(text) {
        if (refs && refs.hint) refs.hint.textContent = text;
    }

    function setBadge(text) {
        if (refs && refs.badge) refs.badge.textContent = text;
    }

    // ------------------------------------------------------------------ #
    // 左键按住 / 释放（长按拖拽、双击锁定拖拽共用一套状态）
    // ------------------------------------------------------------------ #

    function clearLongPress() {
        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }
    }

    function pressLeft(source) {
        if (lockSource) return;
        // 没连上就别进「拖拽中」：按住的其实是空气，松手还会补发一个孤立的左键松开。
        const host = HD.state.getActiveHost();
        if (!host || !HD.pool.isReady(host.id)) return;
        lockSource = source;
        setHint(t(source === 'double' ? LOCK_HINT : PRESS_HINT));
        setBadge(t('拖拽中'));
        send('HID_MOUSE_CLICK', { button: 'left_down' }, true);
    }

    function releaseLeft() {
        if (!lockSource) return;
        lockSource = null;
        lastTapAt = 0;
        setBadge(t('就绪'));
        setHint(t(DEFAULT_HINT));
        send('HID_MOUSE_CLICK', { button: 'left_up' }, true);
    }

    // ------------------------------------------------------------------ #
    // 手势
    // ------------------------------------------------------------------ #

    function newGesture(clientX, clientY) {
        gesture = {
            startTs: Date.now(),
            maxPointers: 1,
            totalMove: 0,
            lastMidY: null,
            latched: false,
            lockInitiator: false,
            lastX: clientX,
            lastY: clientY,
        };
        return gesture;
    }

    function midYOf(pointersMap) {
        let sum = 0;
        let count = 0;
        for (const point of pointersMap.values()) {
            // 横屏后「上下」在屏幕上变成水平方向，滚动要跟着转过来。
            sum += landscape ? -point.x : point.y;
            count += 1;
        }
        return count ? sum / count : null;
    }

    function handleSingleMove(screenDx, screenDy) {
        const current = gesture;
        if (!current) return;
        // 横屏时板面相对屏幕转了 90°，位移也要跟着转，光标才跟手。
        const dx = landscape ? screenDy : screenDx;
        const dy = landscape ? -screenDx : screenDy;
        const dist = Math.hypot(dx, dy);
        current.totalMove += dist;
        if (current.totalMove > LONG_PRESS_MAX_DIST) clearLongPress();

        const accel = 1.15 + Math.min(dist * 0.075, 1.75);
        const outX = Math.round(dx * accel);
        const outY = Math.round(dy * accel);
        if (!outX && !outY) return;

        moveBuffer.x += outX;
        moveBuffer.y += outY;
        scheduleMove();
        setBadge(`${outX > 0 ? '+' : ''}${outX}, ${outY > 0 ? '+' : ''}${outY}`);
    }

    function handleMultiMove() {
        const current = gesture;
        if (!current) return;
        const midY = midYOf(pointers);
        if (midY === null) return;
        if (current.lastMidY === null) {
            current.lastMidY = midY;
            return;
        }
        const delta = midY - current.lastMidY;
        current.lastMidY = midY;
        current.totalMove += Math.abs(delta);
        const step = delta * SCROLL_FACTOR;
        if (!step) return;
        scrollBuffer += step;
        scheduleScroll();
        setBadge(t('滚动 {delta}', { delta: Math.round(step) }));
    }

    function endGesture(cancelled) {
        const current = gesture;
        flushMove();
        flushScroll();
        if (!current) {
            resetGesture();
            return;
        }

        const elapsed = Date.now() - current.startTs;
        // 双指轻点也是「先后两根手指各响一次 pointerup」，所以不能用 latched
        // 否掉轻点判定，否则右键永远打不出来；只看时长和累计位移。
        const isTap = !cancelled && elapsed < TAP_MAX_MS && current.totalMove < TAP_MAX_DIST;

        if (lockSource === 'press') {
            releaseLeft();
        } else if (lockSource === 'double') {
            // 锁定拖拽：只有「后面新起的手势」是一次轻点，才代表放下。
            if (isTap && !current.lockInitiator) releaseLeft();
        } else if (isTap) {
            if (current.maxPointers === 1) {
                if (HD.haptic) HD.haptic(12);
                spawnRipple(current.lastX, current.lastY, false);
                send('HID_MOUSE_CLICK', { button: 'left' }, true);
                lastTapAt = Date.now();
            } else if (current.maxPointers === 2) {
                if (HD.haptic) HD.haptic(16);
                spawnRipple(current.lastX, current.lastY, true);
                send('HID_MOUSE_CLICK', { button: 'right' }, true);
                lastTapAt = 0;
            }
        }
        resetGesture();
    }

    function resetGesture() {
        clearLongPress();
        gesture = null;
        pointers.clear();
        if (refs) {
            if (refs.glow1) refs.glow1.classList.remove('active');
            if (refs.glow2) refs.glow2.classList.remove('active');
            if (refs.cursor) refs.cursor.style.opacity = '0';
            if (disabled) {
                setHint(t(DISABLED_HINT));
                setBadge(t('已禁用'));
            } else if (lockSource) {
                setHint(t(lockSource === 'double' ? LOCK_HINT : PRESS_HINT));
            } else {
                setHint(t(DEFAULT_HINT));
                setBadge(t('就绪'));
            }
        }
    }

    /** 断开、切后台、切模式、放大卡片时调用：宁可多按一次，也不能让左键卡住。 */
    function releaseAll() {
        flushMove();
        flushScroll();
        releaseLeft();
        resetGesture();
    }

    /** 全屏后横握手机：整张卡片转 90°，触摸板跟着换坐标系。 */
    function setLandscape(next) {
        const flag = !!next;
        if (landscape === flag) return;
        // 坐标系换了，旧手势的位移已经没有意义。
        releaseAll();
        landscape = flag;
        const card = document.getElementById('pad-card');
        if (card) card.classList.toggle('is-landscape', flag);
        const button = document.getElementById('btn-rotate-pad');
        if (button) {
            button.title = t(flag ? '恢复竖屏' : '横屏使用');
            button.setAttribute('aria-pressed', flag ? 'true' : 'false');
            // 图标画的是「点完会变成的样子」：竖屏时是横躺的手机，横屏时是竖着的手机。
            button.innerHTML = `<i data-lucide="${flag ? 'smartphone' : 'phone-landscape'}" class="w-3.5 h-3.5"></i>`;
            if (global.lucide) global.lucide.createIcons();
        }
        if (HD.haptic) HD.haptic(10);
    }

    // ------------------------------------------------------------------ #
    // 禁用 / 启用（跨启动保留）
    // ------------------------------------------------------------------ #

    function loadDisabled() {
        try {
            return global.localStorage.getItem(DISABLED_KEY) === '1';
        } catch (err) {
            return false;
        }
    }

    function saveDisabled(flag) {
        try {
            global.localStorage.setItem(DISABLED_KEY, flag ? '1' : '0');
        } catch (err) {
            /* 隐私模式下存不住：本次运行内照样生效 */
        }
    }

    function applyDisabled() {
        if (!refs) return;
        if (refs.pad) refs.pad.classList.toggle('pad-disabled', disabled);
        if (refs.hintSub) refs.hintSub.textContent = t(disabled ? DISABLED_SUB_HINT : DEFAULT_SUB_HINT);
        // i18n.apply() 会把主提示刷回静态原文；禁用态下必须再写回「已临时禁用」。
        if (disabled) setHint(t(DISABLED_HINT));
        if (refs.powerText) refs.powerText.textContent = t(disabled ? '启用' : '禁用');
        if (refs.powerButton) {
            refs.powerButton.classList.toggle('is-pad-off', disabled);
            refs.powerButton.title = t(disabled ? '启用触摸板手势' : '禁用触摸板手势');
        }
    }

    function setDisabled(flag) {
        const next = !!flag;
        if (disabled === next) return;
        disabled = next;
        saveDisabled(next);
        // 先收掉可能按住的手势，再切提示，免得左键停在按下状态。
        releaseAll();
        applyDisabled();
        if (HD.haptic) HD.haptic(10);
    }

    function toggleDisabled() {
        setDisabled(!disabled);
        if (HD.ui.toast) {
            HD.ui.toast.show(t(disabled ? '触摸板已禁用' : '触摸板已恢复'), 'info');
        }
    }

    // ------------------------------------------------------------------ #
    // 事件绑定
    // ------------------------------------------------------------------ #

    let inited = false;

    function init() {
        if (inited) return;
        const pad = document.getElementById('trackpad-surface');
        if (!pad) return;
        inited = true;

        refs = {
            pad,
            glow1: document.getElementById('finger-glow-1'),
            glow2: document.getElementById('finger-glow-2'),
            cursor: document.getElementById('virtual-cursor-follower'),
            badge: document.getElementById('cursor-delta-badge'),
            hint: document.getElementById('trackpad-hint-text'),
            hintSub: document.getElementById('trackpad-hint-sub'),
            powerButton: document.getElementById('btn-toggle-pad'),
            powerText: document.getElementById('text-pad-power'),
        };

        if (refs.powerButton) refs.powerButton.addEventListener('click', toggleDisabled);
        // 上次关掉的状态要落到界面上：按钮文字、提示、卡面底色一起对齐。
        applyDisabled();
        // 换语言时 i18n.apply() 会按静态原文把「禁用/启用」和副提示刷回去；刷完按真实
        // 状态再写一遍，否则按钮写着「禁用」、内部却是没反应的禁用态。
        if (HD.i18n) HD.i18n.onChange(() => applyDisabled());

        pad.addEventListener(
            'pointerdown',
            (event) => {
                if (disabled || !isPadMode()) return;
                // 头部按钮、气泡键、方向盘都长在面板里，别被当成手势起点。
                if (event.target.closest('button')) return;
                if (event.pointerType === 'mouse' && event.button !== 0) return;
                // 主指针按下 = 这一刻屏幕上没有别的真手指，触点表里还有东西就是丢过
                // pointerup 的幽灵触点。不清掉它，本次单指会被当成「第二根手指」，
                // 抬手后 latched 一置，光标从此不再移动（只能靠 releaseAll 救）。
                if (event.isPrimary && event.pointerType !== 'mouse' && pointers.size) {
                    resetGesture();
                }
                event.preventDefault();

                try {
                    pad.setPointerCapture(event.pointerId);
                } catch (err) {
                    /* 个别 WebView 不支持捕获：拖出边界会丢事件，但不影响基本使用 */
                }
                pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

                if (pointers.size === 1) {
                    const current = newGesture(event.clientX, event.clientY);
                    if (lockSource === 'double') {
                        // 已在锁定拖拽中：这一下只可能是「放下」的轻点，交给抬手判定。
                    } else if (!lockSource && Date.now() - lastTapAt <= DOUBLE_TAP_MS) {
                        current.lockInitiator = true;
                        if (HD.haptic) HD.haptic(20);
                        pressLeft('double');
                    }
                    moveGlow(refs.glow1, event.clientX, event.clientY);
                    if (refs.glow2) refs.glow2.classList.remove('active');
                    positionCursor(event.clientX, event.clientY);
                    setBadge(t('就绪'));
                    clearLongPress();
                    if (!lockSource) {
                        longPressTimer = setTimeout(() => {
                            longPressTimer = null;
                            if (!gesture || pointers.size !== 1 || lockSource) return;
                            if (gesture.totalMove >= LONG_PRESS_MAX_DIST) return;
                            if (HD.haptic) HD.haptic(22);
                            pressLeft('press');
                        }, LONG_PRESS_MS);
                    }
                    return;
                }

                // 第二根手指加入：立刻切断单指位移，不产生跳变。
                clearLongPress();
                if (gesture) {
                    gesture.maxPointers = Math.min(3, Math.max(gesture.maxPointers, pointers.size));
                    gesture.lastMidY = midYOf(pointers);
                }
                let index = 0;
                for (const point of pointers.values()) {
                    if (index === 0) moveGlow(refs.glow1, point.x, point.y);
                    if (index === 1) moveGlow(refs.glow2, point.x, point.y);
                    index += 1;
                }
                if (refs.cursor) refs.cursor.style.opacity = '0';
                setBadge(t('滚动'));
            },
            { passive: false }
        );

        pad.addEventListener(
            'pointermove',
            (event) => {
                const previous = pointers.get(event.pointerId);
                if (!previous || disabled || !isPadMode()) return;
                event.preventDefault();

                const screenDx = event.clientX - previous.x;
                const screenDy = event.clientY - previous.y;
                previous.x = event.clientX;
                previous.y = event.clientY;

                if (!gesture) return;
                gesture.lastX = event.clientX;
                gesture.lastY = event.clientY;

                let index = 0;
                for (const point of pointers.values()) {
                    if (index === 0) moveGlow(refs.glow1, point.x, point.y);
                    if (index === 1) moveGlow(refs.glow2, point.x, point.y);
                    index += 1;
                }

                // 双指 → 单指的过渡段：剩下的手指不再驱动光标，避免光标猛地一跳。
                if (gesture.latched) return;

                if (pointers.size >= 2) {
                    handleMultiMove();
                    return;
                }

                gesture.lastMidY = null;
                positionCursor(event.clientX, event.clientY);
                handleSingleMove(screenDx, screenDy);
            },
            { passive: false }
        );

        function endPointer(event, cancelled) {
            if (!pointers.has(event.pointerId)) {
                // 对不上号的取消事件：触点表已经被上一次丢帧搞歪了，整表重来最省事。
                // pointerup 对不上号是常态（releaseAll 已经清过表），不能跟着重来。
                if (cancelled) releaseAll();
                return;
            }
            pointers.delete(event.pointerId);

            if (pointers.size > 0) {
                const current = gesture;
                if (current) {
                    // 还有手指在板上：不结束手势，但锁住单指位移。
                    current.latched = true;
                    current.lastMidY = null;
                }
                if (refs.glow2 && pointers.size < 2) refs.glow2.classList.remove('active');
                setBadge(t('多指'));
                return;
            }
            endGesture(cancelled);
        }

        pad.addEventListener('pointerup', (event) => endPointer(event, false));
        pad.addEventListener('pointercancel', (event) => endPointer(event, true));
        pad.addEventListener('contextmenu', (event) => event.preventDefault());

        // 兜底：切后台 / 失焦 / 目标电脑掉线，左键都不能一直按着。
        global.addEventListener('blur', releaseAll);
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) releaseAll();
        });
        // 只在「在线 → 掉线」那一下收尾；离线期间每次重连都会刷 host 状态，
        // 每次都放一遍会让拖拽根本按不住。
        let wasOnline = null;
        HD.state.on((reason) => {
            if (reason !== 'host') return;
            const host = HD.state.getActiveHost();
            const online = !!(host && host.online);
            if (wasOnline === true && !online) releaseAll();
            wasOnline = online;
        });
    }

    HD.ui.trackpad = {
        init,
        releaseAll,
        setDisabled,
        setLandscape,
        isLandscape: () => landscape,
        isDisabled: () => disabled,
        DEFAULT_HINT,
    };
})(window);
