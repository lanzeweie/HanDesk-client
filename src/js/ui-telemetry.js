/* 硬件状态条：CPU / 内存 / GPU 的实时占用与温度。
   CPU 与内存一定有，GPU 不一定有——缺的那栏整块连分隔线一起收起来。
   温度读不到就藏那一格，不写「不支持」占位。 */
(function (global) {
    'use strict';

    const HD = (global.HanDeck = global.HanDeck || {});
    HD.ui = HD.ui || {};

    function el(id) {
        return document.getElementById(id);
    }

    function isNum(value) {
        return typeof value === 'number' && isFinite(value);
    }

    function setText(node, text) {
        if (node) node.textContent = text;
    }

    function show(node, visible) {
        if (node) node.classList.toggle('hidden', !visible);
    }

    /** 占用：整数百分比。读不到就留占位符，不整块藏掉——
        刚连上还没收到第一帧时，整条空着比 "--%" 更让人以为坏了。 */
    function renderUsage(node, value) {
        if (!node) return;
        node.textContent = isNum(value) ? `${Math.round(value)}%` : '--%';
    }

    /** 温度：整数摄氏度。读不到就藏起来——温度格是可有可无的，
        留着空位只会让本来就窄的条更挤。 */
    function renderTemp(node, value) {
        if (!node) return;
        if (!isNum(value)) {
            show(node, false);
            return;
        }
        show(node, true);
        setText(node, `${Math.round(value)}°`);
    }

    function syncFromState() {
        const host = HD.state.getActiveHost();
        const state = (host && host.state) || {};

        renderUsage(el('telemetry-cpu-usage'), state.cpu);
        renderTemp(el('telemetry-cpu-temp'), state.cpu_temp);

        renderUsage(el('telemetry-mem-usage'), state.mem);

        const hasGpu = isNum(state.gpu);
        const gpuBlock = el('telemetry-gpu-block');
        const gpuSep = el('telemetry-gpu-sep');
        // 分隔线跟着 GPU 块一起走：没有 GPU 时留一根孤零零的竖线很奇怪。
        show(gpuBlock, hasGpu);
        show(gpuSep, hasGpu);

        renderUsage(el('telemetry-gpu-usage'), state.gpu);
        renderTemp(el('telemetry-gpu-temp'), state.gpu_temp);
    }

    function init() {
        syncFromState();
        HD.state.on((reason) => {
            if (reason === 'hostState' || reason === 'hosts' || reason === 'activeHost') {
                syncFromState();
            }
        });
    }

    HD.ui.telemetry = { init, syncFromState };
})(window);
