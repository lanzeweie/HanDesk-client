/* 执行回执：卡片跑起来时的实时输出，点空白关掉、再点卡片还能回到这一次的输出。
   帧约定见 docs/receipt-protocol.md：
   - ACTION_START    所有卡片都会先收到这一帧，它是「服务端已受理」的回执而不是结果；
                     live=true 才有过程输出，receipt_pending=true 才需要在这里说一声「已启动」
   - ACTION_OUTPUT   增量片段，按块拼，不按行切
   - ACTION_RECEIPT  最终回执（stdout/stderr 已是全文，这里只用状态与退出码）

   同一张卡「等待完成」跑着的时候不许再发：一次一个，跑完才放开。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    /** 取译文。i18n 缺失时退回原文。 */
    function t(text, vars) {
        return HD.i18n ? HD.i18n.t(text, vars) : text;
    }

    // 日志留在内存里的上限：超出就丢最老的片段，别让 DOM 无限长。
    const LIVE_CHAR_CAP = 40000;
    // 服务端开了回执的指令失败时会「先回执、后 ACTION_FAIL」，这之间的提示去重窗口。
    const FAIL_SUPPRESS_MS = 5000;

    const STATUS_PILL = {
        running: 'bg-miBlueSoft text-miBlue',
        ok: 'bg-miGreenSoft text-miGreen',
        failed: 'bg-miRedSoft text-miRed',
        timeout: 'bg-miOrangeSoft text-miOrange',
        cancelled: 'bg-miMute text-miTextSub',
    };
    const STATUS_TEXT = {
        running: '运行中',
        ok: '成功',
        failed: '失败',
        timeout: '超时',
        cancelled: '已结束',
    };

    // 「强制结束」并进标题行的小胶囊，三种样子：待命 / 二次确认 / 已发出等回执
    const KILL_BASE =
        'h-5 px-2 rounded-full text-[10px] font-semibold inline-flex items-center gap-1 shrink-0 border transition active:scale-95';
    const KILL_IDLE = `${KILL_BASE} bg-miRedSoft hover:bg-miRed/15 text-miRed border-miRed/30`;
    const KILL_CONFIRM = `${KILL_BASE} bg-miRedSolid hover:brightness-95 text-white border-miRedSolid`;
    const KILL_PENDING = `${KILL_BASE} bg-miRedSoft text-miRed/50 border-miRed/30`;
    const KILL_ARM_MS = 3000;
    // 发出去之后多久没等到回执就认为电脑没响应，把按钮放开，别卡在「正在结束」。
    const KILL_ACK_TIMEOUT_MS = 8000;

    // action_id → 这次运行的完整现场（关掉抽屉也留着，重新点卡片能原样恢复）
    const sessions = new Map();
    // run_id → session，ACTION_OUTPUT / ACTION_RECEIPT 只带 run_id
    const byRun = new Map();
    // action_id → 最近一次收到回执的时刻，用来吞掉紧随其后的 ACTION_FAIL
    const lastReceiptAt = new Map();

    // 抽屉当前显示的是哪一次；null = 关着
    let openRunId = null;
    let liveChars = 0;

    function el(id) {
        return document.getElementById(id);
    }

    function activeHostId() {
        const host = HD.state.getActiveHost();
        return host ? host.id : null;
    }

    function pad(n) {
        return String(n).padStart(2, '0');
    }

    function fmtClock(ms) {
        if (typeof ms !== 'number') return '';
        const d = new Date(ms);
        return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    }

    function fmtDuration(ms) {
        if (typeof ms !== 'number' || ms < 0) return '';
        if (ms < 1000) return `${ms}ms`;
        if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
        return `${Math.floor(ms / 60000)}min${Math.round((ms % 60000) / 1000)}s`;
    }

    function setStatus(status) {
        const pill = el('receipt-status');
        if (!pill) return;
        if (!status) {
            pill.classList.add('hidden');
            return;
        }
        pill.className = `text-[10px] font-medium px-2 py-0.5 rounded-full shrink-0 ${
            STATUS_PILL[status] || STATUS_PILL.running
        }`;
        pill.textContent = t(STATUS_TEXT[status] || status);
    }

    function setHeader(title, subtitle) {
        const titleEl = el('receipt-title');
        const subEl = el('receipt-subtitle');
        if (titleEl) titleEl.textContent = title || t('执行输出');
        if (subEl) subEl.textContent = subtitle || '';
    }

    function setFoot(text) {
        const foot = el('receipt-foot');
        if (!foot) return;
        if (!text) {
            foot.classList.add('hidden');
            foot.textContent = '';
            return;
        }
        foot.textContent = text;
        foot.classList.remove('hidden');
    }

    function closeSheet() {
        const backdrop = el('receipt-sheet-backdrop');
        if (backdrop) backdrop.classList.add('hidden');
        openRunId = null;
        setKill('hidden');
        if (HD.ui.back) HD.ui.back.release('receipt');
    }

    // ------------------------------------------------------------------ #
    // 强制结束
    // ------------------------------------------------------------------ #

    let killTimer = null;
    let killArmedUntil = 0;

    function setKill(state) {
        const btn = el('btn-kill-run');
        if (!btn) return;
        const text = btn.querySelector('.js-kill-text');
        if (killTimer) {
            clearTimeout(killTimer);
            killTimer = null;
        }
        if (state === 'hidden') {
            btn.classList.add('hidden');
            btn.disabled = false;
            return;
        }
        btn.classList.remove('hidden');
        btn.disabled = false;
        if (state === 'confirm') {
            if (text) text.textContent = t('确认结束');
            btn.className = KILL_CONFIRM;
            return;
        }
        if (state === 'pending') {
            if (text) text.textContent = t('正在结束…');
            btn.disabled = true;
            btn.className = KILL_PENDING;
            killTimer = setTimeout(() => {
                killTimer = null;
                setKill('idle');
                if (HD.ui.toast) HD.ui.toast.show(t('电脑没有回应，确认它还在线'), 'warn');
            }, KILL_ACK_TIMEOUT_MS);
            return;
        }
        if (text) text.textContent = t('强制结束');
        btn.className = KILL_IDLE;
    }

    function onKillClick() {
        const session = openRunId ? byRun.get(openRunId) : null;
        if (!session || session.finished) return;

        if (Date.now() < killArmedUntil) {
            killArmedUntil = 0;
            if (HD.haptic) HD.haptic(20);
            setKill('pending');
            HD.protocol
                .sendActive('CANCEL_RUN', { run_id: session.runId }, { silent: true })
                // 发出去就收起画面：进程由服务端收尾，卡片解锁等回执，结果用一条提示交代。
                .then(() => closeSheet())
                .catch(() => {
                    setKill('idle');
                    HD.ui.toast.show(t('没发出去，检查连接'), 'warn');
                });
            return;
        }

        // 结束进程是不可逆的，点一下先变成实心红的「确认结束」，3 秒不点自己退回去。
        killArmedUntil = Date.now() + KILL_ARM_MS;
        if (HD.haptic) HD.haptic(12);
        setKill('confirm');
        killTimer = setTimeout(() => {
            killTimer = null;
            killArmedUntil = 0;
            setKill('idle');
        }, KILL_ARM_MS);
    }

    function nearBottom() {
        const body = el('receipt-body');
        if (!body) return true;
        return body.scrollHeight - body.scrollTop - body.clientHeight < 48;
    }

    function scrollToBottom() {
        const body = el('receipt-body');
        if (body) body.scrollTop = body.scrollHeight;
    }

    function appendChunk(stream, text) {
        const log = el('receipt-live-log');
        if (!log || !text) return;
        const pinned = nearBottom();
        const node = document.createElement('span');
        if (stream === 'stderr') node.className = 'err';
        node.textContent = text;
        log.appendChild(node);
        liveChars += text.length;
        // 超上限就从头削：用户关心的是最后几行，掐头不掐尾。
        while (liveChars > LIVE_CHAR_CAP && log.firstChild) {
            liveChars -= log.firstChild.textContent.length;
            log.removeChild(log.firstChild);
        }
        if (pinned) scrollToBottom();
    }

    // ------------------------------------------------------------------ #
    // 一次运行的现场
    // ------------------------------------------------------------------ #

    function beginSession(payload) {
        const previous = sessions.get(payload.action_id);
        if (previous) byRun.delete(previous.runId);
        const session = {
            runId: payload.run_id,
            actionId: payload.action_id,
            title: payload.title || '',
            startedAt: payload.started_at,
            finished: false,
            status: null,
            summary: '',
            chunks: [],
            chars: 0,
        };
        sessions.set(payload.action_id, session);
        byRun.set(session.runId, session);
        return session;
    }

    function pushChunk(session, stream, text) {
        if (!text) return;
        session.chunks.push({ stream, text });
        session.chars += text.length;
        while (session.chars > LIVE_CHAR_CAP && session.chunks.length > 1) {
            session.chars -= session.chunks.shift().text.length;
        }
    }

    /** 把某次运行重新画到抽屉里：关掉再点卡片，看到的就是同一个现场。 */
    function openOutput(actionId) {
        const session = sessions.get(actionId);
        const log = el('receipt-live-log');
        const backdrop = el('receipt-sheet-backdrop');
        if (!session || !log || !backdrop) return false;

        openRunId = session.runId;
        liveChars = 0;
        log.textContent = '';
        setHeader(session.title || t('执行输出'), t('开始于 {time}', { time: fmtClock(session.startedAt) }));
        setStatus(session.finished ? session.status : 'running');
        setFoot(session.summary);
        for (const chunk of session.chunks) appendChunk(chunk.stream, chunk.text);
        scrollToBottom();
        setKill(session.finished ? 'hidden' : 'idle');
        backdrop.classList.remove('hidden');
        if (HD.ui.back) HD.ui.back.push('receipt', closeSheet);
        return true;
    }

    // ------------------------------------------------------------------ #
    // 帧处理
    // ------------------------------------------------------------------ #

    function handleStart(hostId, payload) {
        if (hostId !== activeHostId()) return;

        if (payload.live) {
            beginSession(payload);
            if (HD.ui.bento) HD.ui.bento.render();
            openOutput(payload.action_id);
            return;
        }
        // 服务端拿这一帧当「受理回执」，不是结果：普通卡片的成败由 ACTION_DONE 交代，
        // 这里再弹一条就成了同一次执行说两遍。只有明确要等电脑确认的动作才给一声。
        if (payload.receipt_pending && HD.ui.toast) {
            HD.ui.toast.show(t('已启动「{name}」', { name: payload.title || t('指令') }), 'success');
        }
    }

    function handleOutput(hostId, payload) {
        if (hostId !== activeHostId()) return;
        const session = byRun.get(payload.run_id);
        if (!session) return;
        pushChunk(session, payload.stream, payload.text);
        if (openRunId === session.runId) appendChunk(payload.stream, payload.text);
    }

    /** 超时有两种：久无输出（多半卡在等输入）与跑满总时长（它真的慢）。
        说清楚是哪一种，用户才知道该改命令还是该再等一会儿。 */
    function stoppedText(payload) {
        return payload.stopped === 'idle' ? t('长时间没有输出，已停掉') : t('跑满时长上限，已停掉');
    }

    function handleReceipt(hostId, payload) {
        const actionId = payload.action_id;
        lastReceiptAt.set(actionId, Date.now());

        const session = byRun.get(payload.run_id) || sessions.get(actionId);
        const status =
            payload.status === 'ok'
                ? 'ok'
                : payload.status === 'timeout'
                ? 'timeout'
                : payload.status === 'cancelled'
                ? 'cancelled'
                : 'failed';
        let summary = '';
        if (session) {
            session.finished = true;
            session.status = status;
            const bits = [];
            if (payload.exit_code != null) bits.push(t('退出码 {code}', { code: payload.exit_code }));
            bits.push(t('用时 {time}', { time: fmtDuration(payload.duration_ms) }));
            bits.push(t('结束于 {time}', { time: fmtClock(payload.ended_at) }));
            summary = bits.join(' · ');
            session.summary = summary;
        }

        if (hostId !== activeHostId()) return;
        if (HD.ui.bento) HD.ui.bento.render();

        const showingThisRun = session && openRunId === session.runId;
        if (showingThisRun) {
            setStatus(status);
            setHeader(
                payload.title || t('执行回执'),
                status === 'ok'
                    ? t('已完成')
                    : status === 'timeout'
                    ? stoppedText(payload)
                    : status === 'cancelled'
                    ? t('已强制结束')
                    : t('执行失败')
            );
            setFoot(summary);
            setKill('hidden');
            // 输出页不自动关：用户等的就是最后几行。
        }

        if (HD.haptic) HD.haptic(status === 'ok' ? 22 : 20);
        if (HD.ui.toast && !showingThisRun) {
            const title = payload.title || t('指令');
            if (status === 'ok') HD.ui.toast.show(t('「{name}」执行完成', { name: title }), 'success');
            else if (status === 'timeout')
                HD.ui.toast.show(t('「{name}」{reason}', { name: title, reason: stoppedText(payload) }), 'warn');
            else if (status === 'cancelled')
                HD.ui.toast.show(t('「{name}」已强制结束', { name: title }), 'info');
            else HD.ui.toast.show(t('「{name}」执行失败', { name: title }), 'warn');
        }
    }

    function init() {
        const backdrop = el('receipt-sheet-backdrop');
        if (backdrop) {
            backdrop.addEventListener('click', (event) => {
                if (event.target === backdrop) closeSheet();
            });
        }
        const close = el('btn-close-receipt');
        if (close) close.addEventListener('click', closeSheet);
        const kill = el('btn-kill-run');
        if (kill) kill.addEventListener('click', onKillClick);

        HD.protocol.subscribe('ACTION_START', (frame, hostId) =>
            handleStart(hostId, frame.payload || {})
        );
        HD.protocol.subscribe('ACTION_OUTPUT', (frame, hostId) =>
            handleOutput(hostId, frame.payload || {})
        );
        HD.protocol.subscribe('ACTION_RECEIPT', (frame, hostId) =>
            handleReceipt(hostId, frame.payload || {})
        );

        // 换电脑了：旧电脑的运行现场和抽屉一起丢掉。
        HD.state.on((reason) => {
            if (reason !== 'activeHost') return;
            closeSheet();
            sessions.clear();
            byRun.clear();
        });
    }

    HD.ui.receipt = {
        init,
        openOutput,
        close: closeSheet,
        isRunning: (actionId) => {
            const session = sessions.get(actionId);
            return !!session && !session.finished;
        },
        // 服务端的「先回执、后 ACTION_FAIL」：错因已经进输出里了，别再弹第二条。
        suppressFail: (actionId) => Date.now() - (lastReceiptAt.get(actionId) || 0) < FAIL_SUPPRESS_MS,
    };
})(window);
