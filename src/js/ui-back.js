/* 系统返回键：只关最上面那层浮层。
   Android 的返回键落到 WebView 上就是 history.back()（WryActivity 只做 canGoBack → goBack，
   没有历史就 finish 回桌面）。所以浮层开着时压一条历史帧，popstate 关掉栈顶那层：
   有浮层 → 返回只关浮层；全关了 → 历史干净，返回键才真的退出 app。
   浮层自己点按钮关掉时走 release()，只有全关光才把那条帧退掉，不留空放的返回。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    const FRAME = { handeckBack: 1 };
    const stack = []; // [{ key, close }]，后进先出，栈顶就是最上面那层
    let armed = false; // 历史里是否压着我们的那条帧

    function pushFrame() {
        if (armed) return;
        armed = true;
        try {
            global.history.pushState(FRAME, '');
        } catch (err) {
            // 个别 WebView 的 scheme 不允许改历史：退回「返回键直接退出」的老行为。
            armed = false;
        }
    }

    function dropFrame() {
        if (!armed) return;
        armed = false;
        try {
            global.history.back();
        } catch (err) {
            /* 退不回去也不该挡住关层 */
        }
    }

    /** 浮层打开时登记。同一个 key 只占一条，重复 open 不重复压帧。 */
    function push(key, close) {
        const at = stack.findIndex((item) => item.key === key);
        if (at !== -1) stack.splice(at, 1);
        stack.push({ key, close });
        pushFrame();
    }

    /** 用户自己关掉时销账：下面还压着层就留着那条历史，全关光才退帧。 */
    function release(key) {
        const at = stack.findIndex((item) => item.key === key);
        if (at === -1) return;
        stack.splice(at, 1);
        if (!stack.length) dropFrame();
    }

    global.addEventListener('popstate', () => {
        // 不是我们压的帧（页面自己 back、或者刚退完自己的帧）：不认。
        if (!armed) return;
        armed = false;
        const entry = stack.pop();
        if (!entry) return;
        // 下面还有层：立刻补一条帧，下一次返回才有得退。
        if (stack.length) pushFrame();
        try {
            entry.close();
        } catch (err) {
            /* 关层本身出错也不能把返回键卡死 */
        }
    });

    /** 刷新后可能停在旧帧上：先退掉，免得第一次返回白按一下。 */
    (function sweepStaleFrame() {
        try {
            if (global.history.state && global.history.state.handeckBack) {
                armed = true;
                dropFrame();
            }
        } catch (err) {
            /* 读不到 history.state 就什么都不做 */
        }
    })();

    HD.ui.back = { push, release };
})(window);
