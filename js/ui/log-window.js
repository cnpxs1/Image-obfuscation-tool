// 图片混淆工具 — 日志窗口行为（拖动 / 缩放 / 停靠 / 移动端抽屉）
//
// 桌面：右下角悬浮窗，可拖动、可调大小，可停靠到主区底部
// 移动：底部抽屉，拖动把手调整高度，下滑关闭
// 状态持久化：ui-log-mode / ui-log-window / ui-log-docked-height / ui-log-minimized

(function () {
    'use strict';

    var MODE_KEY = 'ui-log-mode';
    var RECT_KEY = 'ui-log-window';
    var DOCK_H_KEY = 'ui-log-docked-height';
    var MIN_KEY = 'ui-log-minimized';

    var MIN_W = 360;
    var MIN_H = 240;
    var DOCK_MIN_H = 160;

    var mobileMedia = window.matchMedia('(max-width: 767px)');

    var panel = null;
    var header = null;
    var mainArea = null;
    var dockPreview = null;
    var dockBtn = null;
    var minimizeBtn = null;

    var mode = 'float';
    var rect = null;
    var dockHeight = 240;
    var minimized = false;
    var mobileHeight = 0;

    var dragState = null;
    var resizeState = null;

    function isMobile() {
        return mobileMedia.matches;
    }

    function readJson(key, fallback) {
        try {
            var raw = localStorage.getItem(key);
            if (!raw) return fallback;
            var parsed = JSON.parse(raw);
            return parsed || fallback;
        } catch (e) {
            return fallback;
        }
    }

    function readNumber(key, fallback) {
        try {
            var value = parseFloat(localStorage.getItem(key));
            return isFinite(value) ? value : fallback;
        } catch (e) {
            return fallback;
        }
    }

    function saveState() {
        try {
            localStorage.setItem(MODE_KEY, mode);
            localStorage.setItem(DOCK_H_KEY, String(Math.round(dockHeight)));
            localStorage.setItem(MIN_KEY, minimized ? '1' : '0');
            if (rect) localStorage.setItem(RECT_KEY, JSON.stringify(rect));
        } catch (e) { /* 忽略 */ }
    }

    function clamp(value, min, max) {
        return Math.max(min, Math.min(max, value));
    }

    function viewport() {
        return {
            w: document.documentElement.clientWidth,
            h: document.documentElement.clientHeight
        };
    }

    /** 把保存的矩形限制在可视范围内 */
    function clampRect(input) {
        var vp = viewport();
        var width = clamp(input.width || 560, MIN_W, Math.round(vp.w * 0.9));
        var height = clamp(input.height || 360, MIN_H, Math.round(vp.h * 0.8));
        var left = clamp(input.left, 8, Math.max(8, vp.w - width - 8));
        var top = clamp(input.top, 8, Math.max(8, vp.h - height - 8));
        return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) };
    }

    function defaultRect() {
        var vp = viewport();
        var width = Math.min(560, Math.round(vp.w * 0.9));
        var height = Math.min(360, Math.round(vp.h * 0.8));
        return {
            left: Math.round(vp.w - width - 24),
            top: Math.round(vp.h - height - 24),
            width: Math.round(width),
            height: Math.round(height)
        };
    }

    // ==================== 形态应用 ====================

    function resizeHandles() {
        return panel ? panel.querySelectorAll('.log-resize') : [];
    }

    function showResizeHandles(direction) {
        var handles = resizeHandles();
        for (var i = 0; i < handles.length; i++) {
            var handle = handles[i];
            var dir = handle.getAttribute('data-resize');
            var visible = false;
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
            var vp = viewport();
            if (!mobileHeight) mobileHeight = Math.round(vp.h * 0.5);
            panel.style.setProperty('--log-mobile-h', mobileHeight + 'px');
            showResizeHandles('none');
            return;
        }

        panel.style.removeProperty('--log-mobile-h');

        if (mode === 'dock') {
            panel.classList.add('docked');
            clearInlineRect();
            dockHeight = clamp(dockHeight, DOCK_MIN_H, Math.round(window.innerHeight * 0.6));
            panel.style.setProperty('--log-dock-h', Math.round(dockHeight) + 'px');
            showResizeHandles('dock');
        } else {
            panel.classList.remove('docked');
            var target = clampRect(rect || defaultRect());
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
        var docked = mode === 'dock' && !isMobile();
        dockBtn.setAttribute('aria-pressed', docked ? 'true' : 'false');
        var key = docked ? 'log.undock' : 'log.dock';
        dockBtn.setAttribute('data-i18n-title', key);
        dockBtn.setAttribute('data-i18n-aria', key);
        dockBtn.setAttribute('title', typeof t === 'function' ? t(key) : (docked ? '取消停靠' : '停靠到底部'));
        dockBtn.setAttribute('aria-label', dockBtn.getAttribute('title'));
    }

    function syncMinimizeVisual() {
        if (!panel || !minimizeBtn) return;
        // 移动端没有最小化按钮，忽略桌面遗留的最小化状态，避免抽屉只剩标题栏
        var effectiveMinimized = minimized && !isMobile();
        panel.classList.toggle('is-minimized', effectiveMinimized);
        minimizeBtn.setAttribute('aria-pressed', minimized ? 'true' : 'false');
        var key = minimized ? 'log.restoreWindow' : 'log.minimize';
        minimizeBtn.setAttribute('data-i18n-title', key);
        minimizeBtn.setAttribute('data-i18n-aria', key);
        var label = typeof t === 'function' ? t(key) : (minimized ? '展开' : '最小化');
        minimizeBtn.setAttribute('title', label);
        minimizeBtn.setAttribute('aria-label', label);
    }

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

    function showDockPreview(show) {
        if (!dockPreview) return;
        if (show) dockPreview.removeAttribute('hidden');
        else dockPreview.setAttribute('hidden', '');
    }

    function pointerInDockZone(x, y) {
        if (!mainArea) return false;
        var r = mainArea.getBoundingClientRect();
        var zoneTop = r.bottom - r.height * 0.25;
        return x >= r.left && x <= r.right && y >= zoneTop && y <= r.bottom;
    }

    // ==================== 拖动 ====================

    function startDrag(e) {
        if (!panel || e.button !== 0) return;
        if (e.target.closest('button')) return;
        if (minimized) return;

        if (isMobile()) {
            startMobileDrag(e);
            return;
        }
        if (mode !== 'float') return;

        e.preventDefault();
        var r = panel.getBoundingClientRect();
        dragState = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
            moved: false,
            dockCandidate: false
        };
        showDockPreview(false);
        document.addEventListener('pointermove', onDragMove);
        document.addEventListener('pointerup', onDragEnd);
        document.addEventListener('pointercancel', onDragCancel);
        document.addEventListener('keydown', onDragKeydown, true);
        panel.classList.add('is-dragging');
    }

    function onDragMove(e) {
        if (!dragState) return;
        var dx = e.clientX - dragState.startX;
        var dy = e.clientY - dragState.startY;
        if (Math.abs(dx) + Math.abs(dy) > 3) dragState.moved = true;

        var vp = viewport();
        var left = clamp(dragState.left + dx, 0, Math.max(0, vp.w - dragState.width));
        var top = clamp(dragState.top + dy, 0, Math.max(0, vp.h - dragState.height));
        panel.style.left = left + 'px';
        panel.style.top = top + 'px';
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';

        dragState.dockCandidate = pointerInDockZone(e.clientX, e.clientY);
        showDockPreview(dragState.dockCandidate);
    }

    function onDragEnd(e) {
        if (!dragState) return;
        var state = dragState;
        stopDragListeners();
        dragState = null;
        panel.classList.remove('is-dragging');
        showDockPreview(false);

        if (state.dockCandidate) {
            setMode('dock');
            return;
        }
        var r = panel.getBoundingClientRect();
        rect = clampRect({ left: r.left, top: r.top, width: r.width, height: r.height });
        applyMode();
        saveState();
    }

    function onDragCancel() {
        if (!dragState) return;
        stopDragListeners();
        dragState = null;
        panel.classList.remove('is-dragging');
        showDockPreview(false);
        applyMode();
    }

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

    function startMobileDrag(e) {
        e.preventDefault();
        var startHeight = panel.getBoundingClientRect().height;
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
        panel.classList.add('is-dragging');
    }

    function onMobileDragMove(e) {
        if (!dragState || !dragState.mobile) return;
        var dy = e.clientY - dragState.startY;
        if (Math.abs(dy) > 3) dragState.moved = true;
        var vp = viewport();
        var height = clamp(dragState.startHeight - dy, Math.round(vp.h * 0.3), Math.round(vp.h * 0.9));
        dragState.lastHeight = height;
        panel.style.setProperty('--log-mobile-h', height + 'px');
    }

    function onMobileDragEnd() {
        if (!dragState || !dragState.mobile) return;
        var state = dragState;
        stopDragListeners();
        document.removeEventListener('pointermove', onMobileDragMove);
        document.removeEventListener('pointerup', onMobileDragEnd);
        document.removeEventListener('pointercancel', onMobileDragCancel);
        dragState = null;
        panel.classList.remove('is-dragging');

        var vp = viewport();
        if ((state.startHeight - state.lastHeight) > 100 || state.lastHeight < vp.h * 0.36) {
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
        panel.classList.remove('is-dragging');
    }

    // ==================== 缩放 ====================

    function startResize(e) {
        if (!panel || e.button !== 0 || isMobile() || minimized) return;
        var handle = e.target.closest('[data-resize]');
        if (!handle) return;
        e.preventDefault();
        e.stopPropagation();

        var dir = handle.getAttribute('data-resize');
        var r = panel.getBoundingClientRect();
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
        document.addEventListener('pointermove', onResizeMove);
        document.addEventListener('pointerup', onResizeEnd);
        document.addEventListener('pointercancel', onResizeEnd);
    }

    function onResizeMove(e) {
        if (!resizeState) return;
        var dx = e.clientX - resizeState.startX;
        var dy = e.clientY - resizeState.startY;
        var vp = viewport();

        if (resizeState.docked) {
            var nextH = clamp(resizeState.height - dy, DOCK_MIN_H, Math.round(vp.h * 0.6));
            dockHeight = nextH;
            panel.style.setProperty('--log-dock-h', Math.round(nextH) + 'px');
            return;
        }

        var width = resizeState.width;
        var height = resizeState.height;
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
        } else {
            var r = panel.getBoundingClientRect();
            rect = clampRect({ left: r.left, top: r.top, width: r.width, height: r.height });
            applyMode();
            saveState();
        }
        resizeState = null;
    }

    // ==================== 生命周期 ====================

    function onOpen() {
        if (!panel) return;
        if (!rect) {
            var saved = readJson(RECT_KEY, null);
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
        panel.classList.remove('is-dragging');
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
    }

    function init() {
        panel = document.getElementById('logPanel');
        header = document.getElementById('logDragHandle');
        mainArea = document.getElementById('mainArea');
        dockPreview = document.getElementById('logDockPreview');
        dockBtn = document.getElementById('logDockBtn');
        minimizeBtn = document.getElementById('logMinimizeBtn');
        if (!panel || !header) return;

        try { mode = localStorage.getItem(MODE_KEY) === 'dock' ? 'dock' : 'float'; } catch (e) { mode = 'float'; }
        dockHeight = readNumber(DOCK_H_KEY, 240);
        minimized = readNumber(MIN_KEY, 0) === 1;
        var savedRect = readJson(RECT_KEY, null);
        rect = savedRect ? clampRect(savedRect) : defaultRect();

        header.addEventListener('pointerdown', startDrag);
        panel.addEventListener('pointerdown', startResize);
        if (dockBtn) dockBtn.addEventListener('click', toggleDock);
        if (minimizeBtn) minimizeBtn.addEventListener('click', toggleMinimize);

        if (typeof mobileMedia.addEventListener === 'function') {
            mobileMedia.addEventListener('change', onBreakpointChange);
        } else if (typeof mobileMedia.addListener === 'function') {
            mobileMedia.addListener(onBreakpointChange);
        }

        var resizeTimer = null;
        window.addEventListener('resize', function () {
            if (!logPanelVisible) return;
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(function () {
                if (isMobile()) {
                    mobileHeight = 0;
                } else if (mode === 'float') {
                    var r = panel.getBoundingClientRect();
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
        onClose: onClose,
        isMobile: isMobile
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
