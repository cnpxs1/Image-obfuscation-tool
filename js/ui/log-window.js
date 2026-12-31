// 图片混淆工具 — 日志窗口行为（拖动 / 缩放 / 停靠 / 移动端抽屉）
//
// 桌面：右下角悬浮窗，可拖动、可调大小，可停靠到主区底部
// 移动：底部抽屉，拖动把手调整高度，下滑关闭
// 状态持久化：ui-log-mode / ui-log-window / ui-log-docked-height / ui-log-minimized

(function () {
    'use strict';

    let MODE_KEY = 'ui-log-mode';
    let RECT_KEY = 'ui-log-window';
    let DOCK_H_KEY = 'ui-log-docked-height';
    let MIN_KEY = 'ui-log-minimized';

    let MIN_W = 360;
    let MIN_H = 240;
    let DOCK_MIN_H = 160;
    let DRAG_MARGIN = 8;
    // 允许面板溢出视口，但始终保留一块可抓取区域，避免拖出页面后找不回来
    let EDGE_KEEP = 160;
    let TITLE_KEEP = 40;

    let mobileMedia = window.matchMedia('(max-width: 767px)');

    let panel = null;
    let bottombar = null;
    let header = null;
    let mainArea = null;
    let dockPreview = null;
    let dockBtn = null;
    let minimizeBtn = null;

    let mode = 'float';
    let rect = null;
    let dockHeight = 240;
    let minimized = false;
    let mobileHeight = 0;

    let dragState = null;
    let resizeState = null;

    function isMobile() {
        return mobileMedia.matches;
    }

    /**
     * 平板日志停靠时，用面板实际高度抬高悬浮操作岛
     * @param {number} [height] 拖动停靠高度时已知的目标高度，避免强制读取布局
     */
    function syncDockClearance(height) {
        let offset = 0;
        if (panel && !isMobile() && panel.matches('.is-open.docked')) {
            offset = typeof height === 'number' ? height : panel.offsetHeight;
        }
        if (bottombar) bottombar.style.setProperty('--bottombar-dock-offset', offset + 'px');
    }

    /**
     * @param {string} key
     * @param {null} fallback
     */
    function readJson(key, fallback) {
        try {
            let raw = localStorage.getItem(key);
            if (!raw) return fallback;
            let parsed = JSON.parse(raw);
            return parsed || fallback;
        } catch (e) {
            return fallback;
        }
    }

    /**
     * @param {string} key
     * @param {number} fallback
     */
    function readNumber(key, fallback) {
        try {
            let value = parseFloat(localStorage.getItem(key));
            return isFinite(value) ? value : fallback;
        } catch (e) {
            return fallback;
        }
    }

    function saveState() {
        try {
            localStorage.setItem(MODE_KEY, mode);
            localStorage.setItem(DOCK_H_KEY, String(Math.round(+dockHeight)));
            localStorage.setItem(MIN_KEY, minimized ? '1' : '0');
            if (rect) localStorage.setItem(RECT_KEY, JSON.stringify(rect));
        } catch (e) { /* 忽略 */ }
    }

    /**
     * @param {number} value
     * @param {number} min
     * @param {number} max
     */
    function clamp(value, min, max) {
        return Math.max(min, Math.min(max, value));
    }

    function viewport() {
        return {
            w: document.documentElement.clientWidth,
            h: document.documentElement.clientHeight
        };
    }

    /** 移动端托盘可用的高度范围，确保托盘不盖住上下栏 */
    function mobilePanelMetrics() {
        let vp = viewport();
        let topbar = document.getElementById('topbar');
        let bottombar = document.querySelector('.bottombar');
        let topHeight = topbar ? topbar.getBoundingClientRect().height : 0;
        let bottomHeight = bottombar ? bottombar.getBoundingClientRect().height : 0;
        let maxHeight = Math.max(1, Math.floor(vp.h - topHeight - bottomHeight));
        return {
            maxHeight: maxHeight,
            // 允许拖到关闭阈值（25% 视口高度）以下，松手后才会关闭
            minHeight: Math.min(Math.round(vp.h * 0.2), maxHeight)
        };
    }

    /**
     * 把保存的矩形限制为“可溢出但可抓回”的范围
     * @param {{ left: number, top: number, width: number, height: number }} input
     */
    function clampRect(input) {
        let vp = viewport();
        let width = clamp(input.width || 560, MIN_W, Math.round(vp.w * 0.9));
        let height = clamp(input.height || 360, MIN_H, Math.round(vp.h * 0.8));
        // 左右可超出视口，但至少保留 EDGE_KEEP 宽；垂直方向至少保留标题栏
        let minLeft = EDGE_KEEP - width;
        let maxLeft = Math.max(minLeft, vp.w - EDGE_KEEP);
        let left = clamp(input.left, minLeft, maxLeft);
        let top = clamp(input.top, 0, Math.max(0, vp.h - TITLE_KEEP));
        return { left: Math.round(+left), top: Math.round(+top), width: Math.round(+width), height: Math.round(+height) };
    }

    function defaultRect() {
        let vp = viewport();
        let width = Math.min(560, Math.round(vp.w * 0.9));
        let height = Math.min(360, Math.round(vp.h * 0.8));
        return {
            left: Math.round(vp.w - width - 24),
            top: Math.round(vp.h - height - 24),
            width: Math.round(width),
            height: Math.round(+height)
        };
    }

    // ==================== 形态应用 ====================

    function resizeHandles() {
        return panel ? panel.querySelectorAll('.log-resize') : [];
    }

    /**
     * @param {string} direction
     */
    function showResizeHandles(direction) {
        let handles = resizeHandles();
        for (let i = 0; i < handles.length; i++) {
            let handle = handles[i];
            let dir = handle.getAttribute('data-resize');
            let visible = false;
            if (!isMobile() && !minimized) {
                if (direction === 'float') visible = (dir === 'e' || dir === 's' || dir === 'se');
                else if (direction === 'dock') visible = (dir === 'n');
            }
            if (visible) handle.removeAttribute('hidden');
            else handle.setAttribute('hidden', '');
        }
    }

    function applyMode() {
        if (!panel) return;

        if (isMobile()) {
            panel.classList.remove('docked');
            panel.classList.remove('is-minimized');
            clearInlineRect();
            let vp = viewport();
            let metrics = mobilePanelMetrics();
            if (!mobileHeight) mobileHeight = Math.round(vp.h * 0.5);
            mobileHeight = clamp(mobileHeight, metrics.minHeight, metrics.maxHeight);
            panel.style.setProperty('--log-mobile-h', mobileHeight + 'px');
            panel.style.setProperty('--log-mobile-max-h', metrics.maxHeight + 'px');
            showResizeHandles('none');
            syncDockClearance();
            return;
        }

        panel.style.removeProperty('--log-mobile-h');
        panel.style.removeProperty('--log-mobile-max-h');

        if (mode === 'dock') {
            panel.classList.add('docked');
            clearInlineRect();
            dockHeight = clamp(dockHeight, DOCK_MIN_H, Math.round(window.innerHeight * 0.6));
            panel.style.setProperty('--log-dock-h', Math.round(+dockHeight) + 'px');
            showResizeHandles('dock');
        } else {
            panel.classList.remove('docked');
            let target = clampRect(rect || defaultRect());
            rect = target;
            panel.style.left = target.left + 'px';
            panel.style.top = target.top + 'px';
            panel.style.width = target.width + 'px';
            panel.style.height = target.height + 'px';
            panel.style.right = 'auto';
            panel.style.bottom = 'auto';
            showResizeHandles('float');
        }
        syncMinimizeVisual();
    }

    function clearInlineRect() {
        if (!panel) return;
        panel.style.left = '';
        panel.style.top = '';
        panel.style.width = '';
        panel.style.height = '';
        panel.style.right = '';
        panel.style.bottom = '';
    }

    function syncDockButton() {
        if (!dockBtn) return;
        let docked = mode === 'dock' && !isMobile();
        dockBtn.setAttribute('aria-pressed', docked ? 'true' : 'false');
        let key = docked ? 'log.undock' : 'log.dock';
        dockBtn.setAttribute('data-i18n-title', key);
        dockBtn.setAttribute('data-i18n-aria', key);
        dockBtn.setAttribute('title', typeof t === 'function' ? t(key) : (docked ? '取消停靠' : '停靠到底部'));
        dockBtn.setAttribute('aria-label', dockBtn.getAttribute('title'));
    }

    function syncMinimizeVisual() {
        if (!panel || !minimizeBtn) return;
        // 移动端没有最小化按钮，忽略桌面遗留的最小化状态，避免抽屉只剩标题栏
        let effectiveMinimized = minimized && !isMobile();
        panel.classList.toggle('is-minimized', effectiveMinimized);
        syncLogControlsPlacement(effectiveMinimized);
        minimizeBtn.setAttribute('aria-pressed', minimized ? 'true' : 'false');
        let key = minimized ? 'log.restoreWindow' : 'log.minimize';
        minimizeBtn.setAttribute('data-i18n-title', key);
        minimizeBtn.setAttribute('data-i18n-aria', key);
        let label = typeof t === 'function' ? t(key) : (minimized ? '展开' : '最小化');
        minimizeBtn.setAttribute('title', label);
        minimizeBtn.setAttribute('aria-label', label);
        syncDockClearance();
    }

    /**
     * 管理级别筛选的位置：桌面最小化时移入标题栏，移动端移到底部工具行。
     * 搜索框始终保留在顶部工具栏。
     * @param {boolean} placeInHeader
     */
    function syncLogControlsPlacement(placeInHeader) {
        let stats = document.getElementById('logStats');
        let header = document.getElementById('logDragHandle');
        let toolbar = panel && panel.querySelector('.log-toolbar');
        let mobileTools = document.getElementById('logMobileTools');
        if (!stats || !header || !toolbar) return;

        if (placeInHeader) {
            if (stats.parentElement !== header) {
                let actions = header.querySelector('.log-window-actions');
                header.insertBefore(stats, actions || null);
            }
            stats.setAttribute('inert', '');
            stats.setAttribute('aria-hidden', 'true');
            return;
        }

        stats.removeAttribute('inert');
        stats.removeAttribute('aria-hidden');
        if (isMobile() && mobileTools) {
            if (stats.parentElement !== mobileTools) mobileTools.appendChild(stats);
            return;
        }
        if (stats.parentElement !== toolbar) toolbar.insertBefore(stats, toolbar.firstChild);
    }

    /**
     * @param {string} next
     */
    function setMode(next) {
        mode = next;
        if (mode === 'float' && !rect) rect = defaultRect();
        applyMode();
        syncDockButton();
        saveState();
    }

    function toggleDock() {
        setMode(mode === 'dock' ? 'float' : 'dock');
    }

    /**
     * @param {MouseEvent} e
     */
    function onHeaderDoubleClick(e) {
        if (isMobile() || minimized) return;
        const target = /** @type {Element} */ (e.target);
        if (target.closest('button, [data-resize]')) return;
        e.preventDefault();
        toggleDock();
    }

    function toggleMinimize() {
        minimized = !minimized;
        syncMinimizeVisual();
        if (minimized) {
            showResizeHandles('none');
        } else {
            applyMode();
        }
        saveState();
    }

    // ==================== 停靠预览 ====================

    /**
     * @param {boolean} show
     */
    function showDockPreview(show) {
        if (!dockPreview) return;
        if (show) dockPreview.removeAttribute('hidden');
        else dockPreview.setAttribute('hidden', '');
    }

    /**
     * @param {number} x
     * @param {number} y
     */
    function pointerInDockZone(x, y) {
        if (!mainArea) return false;
        let r = mainArea.getBoundingClientRect();
        let zoneTop = r.bottom - r.height * 0.25;
        return x >= r.left && x <= r.right && y >= zoneTop && y <= r.bottom;
    }

    // ==================== 拖动 ====================

    /**
     * @param {PointerEvent} e
     */
    function startDrag(e) {
        if (!panel || e.button !== 0) return;
        const target = /** @type {Element} */ (e.target);
        if (target.closest('button, [data-resize]')) return;

        if (isMobile()) {
            startMobileDrag(e);
            return;
        }

        e.preventDefault();
        let vp = viewport();
        let r = panel.getBoundingClientRect();

        // 停靠态也接受标题栏拖动：先只在超过阈值后转为悬浮，避免单击误取消停靠
        if (mode === 'dock') {
            dragState = {
                pointerId: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                left: r.left,
                top: r.top,
                width: r.width,
                height: r.height,
                moved: false,
                fromDock: true,
                canDock: false,
                dockCandidate: false
            };
        } else {
            // 最小化时面板只有标题栏高，拖动位置应沿用最小化前的完整尺寸
            let baseWidth = minimized && rect ? rect.width : r.width;
            let baseHeight = minimized && rect ? rect.height : r.height;
            // 先按视口限制尺寸；位置允许溢出，但不允许面板尺寸无限大
            let width = Math.min(baseWidth, Math.max(MIN_W, vp.w - DRAG_MARGIN * 2));
            let height = Math.min(baseHeight, Math.max(MIN_H, vp.h - DRAG_MARGIN * 2));
            if (!minimized && width !== r.width) panel.style.width = width + 'px';
            if (!minimized && height !== r.height) panel.style.height = height + 'px';
            dragState = {
                pointerId: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                left: r.left,
                top: r.top,
                width: width,
                height: height,
                moved: false,
                fromDock: false,
                canDock: true,
                dockCandidate: false
            };
        }

        showDockPreview(false);
        document.addEventListener('pointermove', onDragMove);
        document.addEventListener('pointerup', onDragEnd);
        document.addEventListener('pointercancel', onDragCancel);
        document.addEventListener('keydown', onDragKeydown, true);
        panel.classList.add('is-dragging');
    }

    /**
     * @param {PointerEvent} e
     */
    function onDragMove(e) {
        if (!dragState) return;
        let dx = e.clientX - dragState.startX;
        let dy = e.clientY - dragState.startY;
        if (Math.abs(dx) + Math.abs(dy) > 3) dragState.moved = true;

        // 从停靠态拖出：超过阈值后先切换为悬浮，并让标题栏跟随指针
        if (dragState.fromDock) {
            if (!dragState.moved) return;
            let vpDetach = viewport();
            let base = rect || defaultRect();
            let width = clamp(base.width, MIN_W, Math.max(MIN_W, vpDetach.w - DRAG_MARGIN * 2));
            let height = clamp(base.height, MIN_H, Math.max(MIN_H, vpDetach.h - DRAG_MARGIN * 2));
            let leftDetach = clamp(e.clientX - width / 2,
                EDGE_KEEP - width,
                Math.max(EDGE_KEEP - width, vpDetach.w - EDGE_KEEP));
            let topDetach = clamp(e.clientY - 20, 0,
                Math.max(0, vpDetach.h - TITLE_KEEP));

            rect = {
                left: Math.round(leftDetach),
                top: Math.round(+topDetach),
                width: Math.round(width),
                height: Math.round(+height)
            };
            mode = 'float';
            applyMode();
            syncDockButton();
            saveState();

            let detached = panel.getBoundingClientRect();
            dragState.left = detached.left;
            dragState.top = detached.top;
            dragState.width = detached.width;
            dragState.height = detached.height;
            dragState.startX = e.clientX;
            dragState.startY = e.clientY;
            dragState.fromDock = false;
            dragState.canDock = false;
            dragState.moved = true;
            dx = 0;
            dy = 0;
        }

        let vp = viewport();
        let minLeft = EDGE_KEEP - dragState.width;
        let maxLeft = Math.max(minLeft, vp.w - EDGE_KEEP);
        let left = clamp(dragState.left + dx, minLeft, maxLeft);
        // 垂直方向允许向下溢出，但标题栏始终留在视口内
        let top = clamp(dragState.top + dy, 0, Math.max(0, vp.h - TITLE_KEEP));
        panel.style.left = left + 'px';
        panel.style.top = top + 'px';
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';

        let inDockZone = pointerInDockZone(e.clientX, e.clientY);
        // 从停靠态刚拖出时，指针可能仍在停靠区；先离开一次才允许再次停靠
        if (!inDockZone) dragState.canDock = true;
        dragState.dockCandidate = dragState.canDock && inDockZone;
        showDockPreview(dragState.dockCandidate);
    }

    function onDragEnd() {
        if (!dragState) return;
        let state = dragState;
        stopDragListeners();
        dragState = null;
        panel.classList.remove('is-dragging');
        showDockPreview(false);

        // 只是点击了停靠态标题栏，没有拖动：保持停靠
        if (state.fromDock) return;

        if (state.dockCandidate) {
            setMode('dock');
            return;
        }
        let r = panel.getBoundingClientRect();
        let width = minimized && rect ? rect.width : r.width;
        let height = minimized && rect ? rect.height : r.height;
        rect = clampRect({ left: r.left, top: r.top, width: width, height: height });
        applyMode();
        saveState();
    }

    function onDragCancel() {
        if (!dragState) return;
        let wasFromDock = dragState.fromDock;
        stopDragListeners();
        dragState = null;
        panel.classList.remove('is-dragging');
        showDockPreview(false);
        if (!wasFromDock) applyMode();
    }

    /**
     * @param {KeyboardEvent} e
     */
    function onDragKeydown(e) {
        if (e.key !== 'Escape' || !dragState) return;
        e.preventDefault();
        e.stopPropagation();
        if (dragState.mobile) onMobileDragCancel();
        else onDragCancel();
    }

    function stopDragListeners() {
        document.removeEventListener('pointermove', onDragMove);
        document.removeEventListener('pointerup', onDragEnd);
        document.removeEventListener('pointercancel', onDragCancel);
        document.removeEventListener('keydown', onDragKeydown, true);
    }

    // ==================== 移动端高度拖动 ====================

    /**
     * @param {number} height
     */
    function isMobileCloseArmed(height) {
        return height < viewport().h * 0.25;
    }

    /**
     * @param {PointerEvent} e
     */
    function startMobileDrag(e) {
        e.preventDefault();
        let startHeight = panel.getBoundingClientRect().height;
        dragState = {
            mobile: true,
            startY: e.clientY,
            startHeight: startHeight,
            lastHeight: startHeight,
            moved: false
        };
        document.addEventListener('pointermove', onMobileDragMove);
        document.addEventListener('pointerup', onMobileDragEnd);
        document.addEventListener('pointercancel', onMobileDragCancel);
        document.addEventListener('keydown', onDragKeydown, true);
        panel.classList.remove('is-close-armed');
        panel.classList.add('is-dragging');
    }

    /**
     * @param {PointerEvent} e
     */
    function onMobileDragMove(e) {
        if (!dragState || !dragState.mobile) return;
        let dy = e.clientY - dragState.startY;
        if (Math.abs(dy) > 3) dragState.moved = true;
        let metrics = mobilePanelMetrics();
        let mainScroll = document.getElementById('mainScroll');
        let wasAtBottom = mainScroll &&
            mainScroll.scrollHeight - mainScroll.clientHeight - mainScroll.scrollTop <= 2;
        let height = clamp(dragState.startHeight - dy, metrics.minHeight, metrics.maxHeight);
        dragState.lastHeight = height;
        panel.style.setProperty('--log-mobile-h', height + 'px');
        if (wasAtBottom) mainScroll.scrollTop = mainScroll.scrollHeight;
        panel.classList.toggle('is-close-armed', isMobileCloseArmed(height));
    }

    function onMobileDragEnd() {
        if (!dragState || !dragState.mobile) return;
        let state = dragState;
        stopDragListeners();
        document.removeEventListener('pointermove', onMobileDragMove);
        document.removeEventListener('pointerup', onMobileDragEnd);
        document.removeEventListener('pointercancel', onMobileDragCancel);
        dragState = null;
        panel.classList.remove('is-dragging', 'is-close-armed');

        if (isMobileCloseArmed(state.lastHeight)) {
            if (typeof closeLogPanel === 'function') closeLogPanel();
            mobileHeight = 0;
            return;
        }
        mobileHeight = state.lastHeight;
    }

    function onMobileDragCancel() {
        if (!dragState || !dragState.mobile) return;
        stopDragListeners();
        document.removeEventListener('pointermove', onMobileDragMove);
        document.removeEventListener('pointerup', onMobileDragEnd);
        document.removeEventListener('pointercancel', onMobileDragCancel);
        panel.style.setProperty('--log-mobile-h', dragState.startHeight + 'px');
        dragState = null;
        panel.classList.remove('is-dragging', 'is-close-armed');
    }

    // ==================== 缩放 ====================

    /**
     * @param {PointerEvent} e
     */
    function startResize(e) {
        if (!panel || e.button !== 0 || isMobile()) return;
        const target = /** @type {Element} */ (e.target);
        let handle = target.closest('[data-resize]');
        if (!handle) return;
        e.preventDefault();
        e.stopPropagation();

        // 最小化时顶部边框区先恢复窗口，再继续缩放
        if (minimized) {
            if (!handle.classList.contains('log-header-resize')) return;
            minimized = false;
            syncMinimizeVisual();
            applyMode();
        }

        let dir = handle.getAttribute('data-resize');
        let r = panel.getBoundingClientRect();
        resizeState = {
            dir: dir,
            startX: e.clientX,
            startY: e.clientY,
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
            docked: mode === 'dock'
        };
        if (resizeState.docked) document.body.classList.add('is-log-resizing');
        document.addEventListener('pointermove', onResizeMove);
        document.addEventListener('pointerup', onResizeEnd);
        document.addEventListener('pointercancel', onResizeEnd);
    }

    /**
     * @param {PointerEvent} e
     */
    function onResizeMove(e) {
        if (!resizeState) return;
        let dx = e.clientX - resizeState.startX;
        let dy = e.clientY - resizeState.startY;
        let vp = viewport();

        if (resizeState.docked) {
            let nextH = clamp(resizeState.height - dy, DOCK_MIN_H, Math.round(vp.h * 0.6));
            let nextHeight = Math.round(nextH);
            dockHeight = nextH;
            panel.style.setProperty('--log-dock-h', nextHeight + 'px');
            syncDockClearance(nextHeight);
            return;
        }

        let width = resizeState.width;
        let height = resizeState.height;
        if (resizeState.dir === 'n') {
            let maxTop = resizeState.top + resizeState.height - MIN_H;
            let nextTop = clamp(resizeState.top + dy, 0, maxTop);
            let nextHeight = resizeState.height + (resizeState.top - nextTop);
            panel.style.top = nextTop + 'px';
            panel.style.height = nextHeight + 'px';
            return;
        }
        if (resizeState.dir === 'e' || resizeState.dir === 'se') {
            width = clamp(resizeState.width + dx, MIN_W, Math.round(vp.w * 0.9));
            width = Math.min(width, vp.w - resizeState.left - 8);
        }
        if (resizeState.dir === 's' || resizeState.dir === 'se') {
            height = clamp(resizeState.height + dy, MIN_H, Math.round(vp.h * 0.8));
            height = Math.min(height, vp.h - resizeState.top - 8);
        }
        panel.style.width = width + 'px';
        panel.style.height = height + 'px';
    }

    function onResizeEnd() {
        if (!resizeState) return;
        document.removeEventListener('pointermove', onResizeMove);
        document.removeEventListener('pointerup', onResizeEnd);
        document.removeEventListener('pointercancel', onResizeEnd);
        if (resizeState.docked) {
            saveState();
            syncDockClearance();
        } else {
            let r = panel.getBoundingClientRect();
            rect = clampRect({ left: r.left, top: r.top, width: r.width, height: r.height });
            applyMode();
            saveState();
        }
        resizeState = null;
        document.body.classList.remove('is-log-resizing');
    }

    // ==================== 生命周期 ====================

    function onOpen() {
        if (!panel) return;
        if (!rect) {
            let saved = readJson(RECT_KEY, null);
            rect = saved ? clampRect(saved) : defaultRect();
        }
        syncMinimizeVisual();
        applyMode();
        syncDockButton();
    }

    function onClose() {
        showDockPreview(false);
        if (dragState) {
            if (dragState.mobile) {
                document.removeEventListener('pointermove', onMobileDragMove);
                document.removeEventListener('pointerup', onMobileDragEnd);
                document.removeEventListener('pointercancel', onMobileDragCancel);
            }
            stopDragListeners();
            dragState = null;
        }
        if (resizeState) {
            document.removeEventListener('pointermove', onResizeMove);
            document.removeEventListener('pointerup', onResizeEnd);
            document.removeEventListener('pointercancel', onResizeEnd);
            resizeState = null;
        }
        document.body.classList.remove('is-log-resizing');
        panel.classList.remove('is-dragging');
        panel.classList.remove('is-close-armed');
        syncDockClearance();
    }

    function onBreakpointChange() {
        if (!panel) return;
        if (isMobile()) {
            mobileHeight = 0;
        }
        if (typeof logPanelVisible !== 'undefined' && logPanelVisible) {
            applyMode();
            syncDockButton();
        }
        // applyMode 的移动端分支会提前返回，这里补一次位置同步，保证跨断点后控件仍在正确区域
        syncMinimizeVisual();
    }

    function init() {
        panel = document.getElementById('logPanel');
        bottombar = document.querySelector('.bottombar');
        header = document.getElementById('logDragHandle');
        mainArea = document.getElementById('mainArea');
        dockPreview = document.getElementById('logDockPreview');
        dockBtn = document.getElementById('logDockBtn');
        minimizeBtn = document.getElementById('logMinimizeBtn');
        if (!panel || !header) return;

        try { mode = localStorage.getItem(MODE_KEY) === 'dock' ? 'dock' : 'float'; } catch (e) { mode = 'float'; }
        dockHeight = readNumber(DOCK_H_KEY, 240);
        minimized = readNumber(MIN_KEY, 0) === 1;
        let savedRect = readJson(RECT_KEY, null);
        rect = savedRect ? clampRect(savedRect) : defaultRect();

        header.addEventListener('pointerdown', startDrag);
        header.addEventListener('dblclick', onHeaderDoubleClick);
        panel.addEventListener('pointerdown', startResize);
        if (dockBtn) dockBtn.addEventListener('click', toggleDock);
        if (minimizeBtn) minimizeBtn.addEventListener('click', toggleMinimize);
        if (typeof ResizeObserver === 'function') {
            new ResizeObserver(function () {
                if (!resizeState || !resizeState.docked) syncDockClearance();
            }).observe(panel);
        }

        mobileMedia.addEventListener('change', onBreakpointChange);

        let resizeTimer = null;
        window.addEventListener('resize', function () {
            if (!logPanelVisible) return;
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(function () {
                if (isMobile()) {
                    mobileHeight = 0;
                } else if (mode === 'float') {
                    let r = panel.getBoundingClientRect();
                    rect = clampRect({ left: r.left, top: r.top, width: r.width, height: r.height });
                }
                applyMode();
            }, 150);
        });

        window.addEventListener('i18n:changed', function () {
            syncDockButton();
            syncMinimizeVisual();
        });

        syncMinimizeVisual();
        syncDockButton();
    }

    window.LogWindow = {
        onOpen: onOpen,
        onClose: onClose
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
