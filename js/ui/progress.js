// 图片混淆工具 — 进度条与状态显示

    /** 获取当前过滤视图内可见的图片 ID；许可证视图下视为空 */
    function getVisibleImageIds() {
        if (document.querySelector('#mainScroll .content.license-mode')) return [];
        return Array.from(/** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#imageList .image-item:not([hidden])')))
            .map(item => item.dataset.id)
            .filter(Boolean);
    }

    /** 获取当前视图内被选中的图片 ID */
    function getSelectedVisibleImageIds() {
        if (document.querySelector('#mainScroll .content.license-mode')) return [];
        return Array.from(selectedImages);
    }

    /** 获取当前操作的目标图片 ID 列表（优先当前视图内选中，否则当前视图全部） */
    function getTargetImageIds() {
        // 移动端预览只覆盖内容区时，底栏操作仅作用于当前预览图片
        if (isMobileViewerLayout() && activePreviewImageId &&
            images.some(item => item.id === activePreviewImageId)) {
            return [activePreviewImageId];
        }
        const visibleIds = getVisibleImageIds();
        return selectedImages.size > 0 ? getSelectedVisibleImageIds() : visibleIds;
    }

    /** 处理中守卫：阻止并发操作，提示用户等待 */
    function guardProcessing() {
        if (isProcessing) {
            alert(t('alert.processingBusy'));
            return true;
        }
        return false;
    }

    /**
     * 在顶部显示临时 Toast（最多 1 条），并清空主区进度文本
     * 使用 textContent 而非 innerHTML，避免文件名/错误消息中的 HTML 被解析执行
     * @param {string} message
     * @param {number} [duration=2000]
     */
    function showTempStatus(message, duration = 2000) {
        if (batchStatusEl) batchStatusEl.textContent = '';
        const isError = /失败|错误|failed|error/i.test(message);
        const isSuccess = /成功|完成|succeeded|success|saved|processed|done/i.test(message);
        showToast(message, isError ? 'error' : isSuccess ? 'success' : 'info', Math.max(duration, 1800));
    }

    let progressDockFrame = 0;

    /** 进度条滚出主滚动区后显示在 content-head 下边框，回滚后隐藏 */
    function syncProgressDock() {
        const dock = document.getElementById('contentHeadProgress');
        if (!dock) return;
        const cached = batchStatusEl && batchStatusEl._progressEls;
        const bar = cached && cached.fill.parentElement;
        const scroll = document.getElementById('mainScroll');
        if (!bar || !bar.isConnected || !scroll) {
            dock.hidden = true;
            return;
        }
        const outOfView = bar.getBoundingClientRect().bottom <= scroll.getBoundingClientRect().top;
        dock.hidden = !outOfView;
        if (outOfView) {
            const dockFill = document.getElementById('contentHeadProgressFill');
            if (dockFill) dockFill.style.width = cached.fill.style.width;
        }
    }

    function scheduleProgressDockSync() {
        if (progressDockFrame) return;
        const dock = document.getElementById('contentHeadProgress');
        const cached = batchStatusEl && batchStatusEl._progressEls;
        if (dock && dock.hidden && !(cached && cached.fill.isConnected)) return;
        progressDockFrame = requestAnimationFrame(function () {
            progressDockFrame = 0;
            syncProgressDock();
        });
    }

    /** 初始化进度条停靠检测 */
    function initProgressDock() {
        const mainScroll = document.getElementById('mainScroll');
        if (!mainScroll) return;
        mainScroll.addEventListener('scroll', scheduleProgressDockSync, { passive: true });
        window.addEventListener('resize', scheduleProgressDockSync);
        if (batchStatusEl) {
            new MutationObserver(scheduleProgressDockSync).observe(batchStatusEl, { childList: true });
        }
    }

    /**
     * 首次创建进度 DOM 或复用已创建的节点，仅更新文本和宽度
     * @param {HTMLElement} statusEl
     * @param {number} current
     * @param {number} total
     * @param {string} actionKey
     */
    function updateProgressStatus(statusEl, current, total, actionKey) {
        const pct = Math.round(current / total * 100);
        const barText = t('progress.barText', { action: t(actionKey), cur: current, total: total, pct: pct });
        const cached = statusEl._progressEls;
        if (cached && cached.fill.isConnected) {
            cached.text.nodeValue = barText;
            cached.fill.style.width = `${pct}%`;
        } else {
            const text = document.createTextNode('');
            const bar = document.createElement('div');
            bar.className = 'progress-bar';
            const fill = document.createElement('div');
            fill.className = 'progress-fill';
            bar.appendChild(fill);
            text.nodeValue = barText;
            fill.style.width = `${pct}%`;
            statusEl.textContent = '';
            statusEl.appendChild(text);
            statusEl.appendChild(bar);
            statusEl._progressEls = { text, fill };
        }
        scheduleProgressDockSync();
    }

    /** 进度条最短刷新间隔：进度只是反馈，不需要逐张重绘。 */
    const PROGRESS_REFRESH_INTERVAL_MS = 50;

    /**
     * 一次批量任务的进度刷新节流状态。
     * @typedef {{ lastUpdate: number }} ProgressThrottleState
     */

    /** @returns {ProgressThrottleState} */
    function createProgressThrottleState() {
        return { lastUpdate: -Infinity };
    }

    /**
     * 按时间节流更新进度：默认每 50ms 最多刷新一次，最后一个进度强制刷新。
     * 只有真正重绘且页面可见时才让出一个任务给浏览器绘制，不再让每张图片都固定等待。
     * @param {HTMLElement} statusEl
     * @param {number} current
     * @param {number} total
     * @param {string} actionKey
     * @param {ProgressThrottleState} state
     * @param {number} [interval=PROGRESS_REFRESH_INTERVAL_MS]
     * @returns {Promise<void>}
     */
    async function updateProgressStatusThrottled(statusEl, current, total, actionKey, state, interval = PROGRESS_REFRESH_INTERVAL_MS) {
        const now = performance.now();
        if (current < total && now - state.lastUpdate < interval) return;

        state.lastUpdate = now;
        updateProgressStatus(statusEl, current, total, actionKey);
        // 隐藏标签页无需绘制进度；同时避免 setTimeout 在后台被节流到秒级而拖慢批处理。
        if (document.visibilityState !== 'hidden') {
            await new Promise(resolve => setTimeout(resolve, 0));
        }
    }
