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
     * @param {number} [delay=0]
     */
    function updateProgressStatus(statusEl, current, total, actionKey, delay = 0) {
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
        if (delay > 0) {
            return new Promise(resolve => setTimeout(resolve, delay));
        }
        return Promise.resolve();
    }
