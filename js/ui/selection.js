// 图片混淆工具 — 图片选择状态与交互
// =============================================
// 状态与基础操作 + Shift 连选 + 桌面左键框选
// 依赖：getImageItemEl、updateSaveButtonText（app.js，运行时可用）

    /**
     * 拖选/框选共用的边缘自动滚动状态字段
     * @typedef {{ active: boolean, moved: boolean, lastY: number, autoScrollFrame: number }} AutoScrollState
     */

    /** @type {Set<string>} 存储选中图片 ID 的集合 */
    let selectedImages = new Set();

    /** @type {string|null} Shift 连选锚点 */
    let selectionAnchorId = null;

    /**
     * 选中标记使用 data-selected，避免触发只监听 class 的图片列表观察器
     * @param {HTMLElement} item
     * @param {boolean} selected
     */
    function setCardSelectedState(item, selected) {
        if (!item) return;
        item.dataset.selected = selected ? 'true' : 'false';
        item.setAttribute('aria-selected', selected ? 'true' : 'false');
    }

    /**
     * 同步 selectedImages 到所有卡片的 data-selected 与复选框
     * @param {Set<string>} next
     */
    function syncSelectionDom(next) {
        selectedImages.clear();
        next.forEach(id => selectedImages.add(id));

        const items = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.image-item'));
        items.forEach(item => {
            const checked = !!item.dataset.id && next.has(item.dataset.id);
            setCardSelectedState(item, checked);
            const checkbox = /** @type {HTMLInputElement | null} */ (item.querySelector('.select-checkbox'));
            if (checkbox) checkbox.checked = checked;
        });
        updateSaveButtonText();
    }

    /**
     * 切换图片选择状态
     * @param {string} imageId
     * @param {Event} event
     */
    function toggleSelect(imageId, event) {
        if (event) event.stopPropagation();

        const checkbox = event ? /** @type {HTMLInputElement} */ (event.target) : null;
        const checked = checkbox ? checkbox.checked : !selectedImages.has(imageId);
        const item = getImageItemEl(imageId);

        if (checked) {
            selectedImages.add(imageId);
            setCardSelectedState(item, true);
        } else {
            selectedImages.delete(imageId);
            setCardSelectedState(item, false);
        }

        selectionAnchorId = imageId;
        updateSaveButtonText();
    }

    /** 全选当前视图内的图片 */
    function selectAll() {
        const next = new Set();
        if (!document.querySelector('#mainScroll .content.license-mode')) {
            /** @type {NodeListOf<HTMLElement>} */
            const items = document.querySelectorAll('#imageList .image-item:not([hidden])');
            items.forEach(item => {
                if (item.dataset.id) next.add(item.dataset.id);
            });
        }
        selectionAnchorId = null;
        syncSelectionDom(next);
    }

    /** 过滤条件或图片状态变化后，移除已不在当前视图内的选中项 */
    function pruneSelectionToVisible() {
        if (selectedImages.size === 0) return;
        const visible = new Set(
            Array.from(/** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#imageList .image-item:not([hidden])')))
                .map(item => item.dataset.id)
                .filter(Boolean)
        );
        if (selectionAnchorId && !visible.has(selectionAnchorId)) selectionAnchorId = null;

        const next = new Set();
        selectedImages.forEach(id => {
            if (visible.has(id)) next.add(id);
        });
        if (next.size !== selectedImages.size) syncSelectionDom(next);
    }

    /** 清空所有图片选择 */
    function clearSelection() {
        selectionAnchorId = null;
        syncSelectionDom(new Set());
    }

    function initSelection() {
        const imageList = document.getElementById('imageList');
        const marqueeSurface = document.getElementById('mainScroll');
        if (!imageList) return;

        document.getElementById('select-all')?.addEventListener('click', selectAll);
        document.getElementById('clear-selection')?.addEventListener('click', clearSelection);
        document.getElementById('mobile-select-toggle')?.addEventListener('click', function () {
            if (selectedImages.size > 0) clearSelection();
            else selectAll();
        });

        // 复选框变化统一由选择模块处理
        imageList.addEventListener('change', function(event) {
            const target = /** @type {Element} */ (event.target);
            const checkbox = target.closest('.select-checkbox');
            if (!checkbox) return;
            const item = /** @type {HTMLElement | null} */ (checkbox.closest('.image-item'));
            if (item && item.dataset.id) toggleSelect(item.dataset.id, event);
        });

        // ---- 移动端：按住复选框拖动多选（独立于桌面端矩形框选） ----
        const checkboxDragState = {
            active: false,
            pointerId: null,
            startX: 0,
            startY: 0,
            lastX: 0,
            lastY: 0,
            moved: false,
            autoScrollFrame: 0,
            anchorId: null,
            lastTargetId: null,
            rangeApplied: false,
            preDragSelection: new Set(),
            preDragAnchor: null,
            checkbox: null
        };
        let suppressCheckboxClick = false;
        let suppressCheckboxClickTimer = 0;

        function armCheckboxClickSuppression() {
            suppressCheckboxClick = true;
            clearTimeout(suppressCheckboxClickTimer);
            suppressCheckboxClickTimer = setTimeout(function () {
                suppressCheckboxClick = false;
            }, 80);
        }

        /**
         * 只更新单张卡片的选择状态，避免拖动时反复全量同步
         * @param {HTMLElement} item
         * @param {boolean} selected
         */
        function applyCheckboxDragSelection(item, selected) {
            if (!item) return;
            const id = item.dataset.id;
            if (!id || selectedImages.has(id) === selected) return;
            const hadSelection = selectedImages.size > 0;
            if (selected) selectedImages.add(id);
            else selectedImages.delete(id);
            setCardSelectedState(item, selected);
            const checkbox = /** @type {HTMLInputElement | null} */ (item.querySelector('.select-checkbox'));
            if (checkbox) checkbox.checked = selected;
            if ((selectedImages.size > 0) !== hadSelection) updateSaveButtonText();
        }

        /**
         * 只切换与 next 不同的卡片；lookup 省略时按图片 ID 查询 DOM
         * @param {Set<string>} next
         * @param {(id: string) => HTMLElement | null | undefined} [lookup]
         */
        function applySelectionDiff(next, lookup) {
            const changed = [];
            selectedImages.forEach(id => {
                if (!next.has(id)) changed.push(id);
            });
            next.forEach(id => {
                if (!selectedImages.has(id)) changed.push(id);
            });
            if (changed.length === 0) return;

            const hadSelection = selectedImages.size > 0;
            for (const id of changed) {
                if (next.has(id)) selectedImages.add(id);
                else selectedImages.delete(id);
                const item = lookup ? lookup(id) : getImageItemEl(id);
                if (!item) continue;
                const selected = next.has(id);
                setCardSelectedState(item, selected);
                const checkbox = /** @type {HTMLInputElement | null} */ (item.querySelector('.select-checkbox'));
                if (checkbox) checkbox.checked = selected;
            }
            if ((selectedImages.size > 0) !== hadSelection) updateSaveButtonText();
        }

        /**
         * 以按下复选框为锚点，对锚点到当前目标之间的选择状态逐项取反
         * @param {string} targetId
         */
        function applyCheckboxDragRange(targetId) {
            const items = Array.from(/** @type {NodeListOf<HTMLElement>} */ (imageList.querySelectorAll('.image-item:not([hidden])')));
            const anchorIndex = items.findIndex(item => item.dataset.id === checkboxDragState.anchorId);
            const targetIndex = items.findIndex(item => item.dataset.id === targetId);
            if (anchorIndex < 0 || targetIndex < 0) return;

            const next = new Set(checkboxDragState.preDragSelection);
            const start = Math.min(anchorIndex, targetIndex);
            const end = Math.max(anchorIndex, targetIndex);
            for (let i = start; i <= end; i++) {
                const id = items[i].dataset.id;
                if (!id) continue;
                if (next.has(id)) next.delete(id);
                else next.add(id);
            }
            applySelectionDiff(next);
        }

        /**
         * 拖动阶段命中整张卡片即可，不再要求精确拖过复选框
         * @returns {HTMLElement | null}
         * @param {number} x
         * @param {number} y
         */
        function imageItemAtPoint(x, y) {
            const hit = document.elementFromPoint(x, y);
            const item = hit && hit.closest ? hit.closest('.image-item') : null;
            return item && imageList.contains(item) ? /** @type {HTMLElement} */ (item) : null;
        }

        /**
         * @param {number} x
         * @param {number} y
         */
        function updateCheckboxDragTargetAtPoint(x, y) {
            const item = imageItemAtPoint(x, y);
            const id = item && item.dataset.id;
            if (!id) return false;
            if (!checkboxDragState.rangeApplied || id !== checkboxDragState.lastTargetId) {
                checkboxDragState.rangeApplied = true;
                checkboxDragState.lastTargetId = id;
                applyCheckboxDragRange(id);
            }
            return true;
        }

        const EDGE_SCROLL_MAX_STEP = 18;

        /**
         * @param {number} y
         * @param {DOMRect} rect
         * @param {number} edge
         */
        function getEdgeScrollDelta(y, rect, edge) {
            if (y > rect.bottom - edge) {
                const ratio = Math.min(1, (y - (rect.bottom - edge)) / edge);
                return Math.max(2, Math.round(ratio * EDGE_SCROLL_MAX_STEP));
            }
            if (y < rect.top + edge) {
                const ratio = Math.min(1, ((rect.top + edge) - y) / edge);
                return -Math.max(2, Math.round(ratio * EDGE_SCROLL_MAX_STEP));
            }
            return 0;
        }

        /**
         * @param {AutoScrollState} state
         */
        function stopEdgeAutoScroll(state) {
            if (!state.autoScrollFrame) return;
            cancelAnimationFrame(state.autoScrollFrame);
            state.autoScrollFrame = 0;
        }

        /**
         * 拖动端点靠近主滚动区边缘时自动滚动，并执行对应选择刷新
         * @param {AutoScrollState} state
         * @param {number} edge
         * @param {() => void} onScroll
         */
        function edgeAutoScrollStep(state, edge, onScroll) {
            state.autoScrollFrame = 0;
            if (!state.active || !state.moved) return;

            const rect = marqueeSurface.getBoundingClientRect();
            const delta = getEdgeScrollDelta(state.lastY, rect, edge);
            if (!delta) return;

            const maxScroll = Math.max(0, marqueeSurface.scrollHeight - marqueeSurface.clientHeight);
            const next = Math.max(0, Math.min(maxScroll, marqueeSurface.scrollTop + delta));
            if (next === marqueeSurface.scrollTop) return;

            marqueeSurface.scrollTop = next;
            onScroll();
            state.autoScrollFrame = requestAnimationFrame(() => edgeAutoScrollStep(state, edge, onScroll));
        }

        /**
         * @param {AutoScrollState} state
         * @param {number} edge
         * @param {() => void} onScroll
         */
        function updateEdgeAutoScroll(state, edge, onScroll) {
            if (!state.active || !state.moved) {
                stopEdgeAutoScroll(state);
                return;
            }
            const rect = marqueeSurface.getBoundingClientRect();
            const y = state.lastY;
            const maxScroll = Math.max(0, marqueeSurface.scrollHeight - marqueeSurface.clientHeight);
            const atEdge = y > rect.bottom - edge || y < rect.top + edge;
            const canScroll = (y > rect.bottom - edge && marqueeSurface.scrollTop < maxScroll) ||
                (y < rect.top + edge && marqueeSurface.scrollTop > 0);
            if (atEdge && canScroll) {
                if (!state.autoScrollFrame) {
                    state.autoScrollFrame = requestAnimationFrame(() => edgeAutoScrollStep(state, edge, onScroll));
                }
            } else {
                stopEdgeAutoScroll(state);
            }
        }

        /**
         * @param {boolean} restore
         */
        function stopCheckboxDrag(restore) {
            if (!checkboxDragState.active) return;
            stopEdgeAutoScroll(checkboxDragState);
            document.removeEventListener('pointermove', onCheckboxDragMove);
            document.removeEventListener('pointerup', onCheckboxDragEnd);
            document.removeEventListener('pointercancel', onCheckboxDragCancel);
            document.removeEventListener('keydown', onCheckboxDragKeyDown, true);
            window.removeEventListener('blur', onCheckboxDragBlur);
            if (checkboxDragState.checkbox) {
                try {
                    if (checkboxDragState.checkbox.hasPointerCapture(checkboxDragState.pointerId)) {
                        checkboxDragState.checkbox.releasePointerCapture(checkboxDragState.pointerId);
                    }
                } catch (e) { /* 忽略指针捕获释放失败 */ }
            }
            document.body.classList.remove('is-checkbox-dragging');
            if (restore) {
                syncSelectionDom(new Set(checkboxDragState.preDragSelection));
                selectionAnchorId = checkboxDragState.preDragAnchor;
            }
            checkboxDragState.active = false;
            checkboxDragState.pointerId = null;
            checkboxDragState.moved = false;
            checkboxDragState.anchorId = null;
            checkboxDragState.lastTargetId = null;
            checkboxDragState.rangeApplied = false;
            checkboxDragState.checkbox = null;
            armCheckboxClickSuppression();
        }

        /**
         * @param {PointerEvent} event
         */
        function onCheckboxDragStart(event) {
            if (event.pointerType !== 'touch' || !event.isPrimary || checkboxDragState.active) return;
            const target = /** @type {Element} */ (event.target);
            const checkbox = target.closest ? /** @type {HTMLElement | null} */ (target.closest('.select-checkbox')) : null;
            const item = checkbox ? /** @type {HTMLElement | null} */ (checkbox.closest('.image-item')) : null;
            if (!item || !item.dataset.id) return;
            if (document.body.classList.contains('viewer-open') ||
                document.querySelector('[data-basic-viewer]') ||
                document.querySelector('#mainScroll .content.license-mode')) return;

            event.preventDefault();
            checkboxDragState.active = true;
            checkboxDragState.pointerId = event.pointerId;
            checkboxDragState.startX = event.clientX;
            checkboxDragState.startY = event.clientY;
            checkboxDragState.lastX = event.clientX;
            checkboxDragState.lastY = event.clientY;
            checkboxDragState.moved = false;
            checkboxDragState.anchorId = item.dataset.id;
            checkboxDragState.lastTargetId = item.dataset.id;
            checkboxDragState.rangeApplied = false;
            checkboxDragState.preDragSelection = new Set(selectedImages);
            checkboxDragState.preDragAnchor = selectionAnchorId;
            checkboxDragState.checkbox = checkbox;
            selectionAnchorId = item.dataset.id;

            document.body.classList.add('is-checkbox-dragging');
            try {
                checkbox.setPointerCapture(event.pointerId);
            } catch (e) { /* 部分浏览器不支持捕获，仍用 document 监听 */ }

            document.addEventListener('pointermove', onCheckboxDragMove, { passive: false });
            document.addEventListener('pointerup', onCheckboxDragEnd);
            document.addEventListener('pointercancel', onCheckboxDragCancel);
            document.addEventListener('keydown', onCheckboxDragKeyDown, true);
            window.addEventListener('blur', onCheckboxDragBlur);
        }

        /**
         * @param {PointerEvent} event
         */
        function onCheckboxDragMove(event) {
            if (!checkboxDragState.active || event.pointerId !== checkboxDragState.pointerId) return;
            event.preventDefault();
            checkboxDragState.lastX = event.clientX;
            checkboxDragState.lastY = event.clientY;

            if (!checkboxDragState.moved) {
                if (Math.abs(event.clientX - checkboxDragState.startX) < 6 &&
                    Math.abs(event.clientY - checkboxDragState.startY) < 6) return;
                checkboxDragState.moved = true;
            }

            const coalesced = typeof event.getCoalescedEvents === 'function'
                ? event.getCoalescedEvents()
                : null;
            if (coalesced && coalesced.length) {
                for (let i = 0; i < coalesced.length; i++) {
                    updateCheckboxDragTargetAtPoint(coalesced[i].clientX, coalesced[i].clientY);
                }
            } else {
                updateCheckboxDragTargetAtPoint(event.clientX, event.clientY);
            }
            if (!checkboxDragState.rangeApplied) {
                // 已超过拖动阈值但还没进入下一张卡片，至少处理起始项
                checkboxDragState.rangeApplied = true;
                applyCheckboxDragRange(checkboxDragState.anchorId);
            }
            updateEdgeAutoScroll(checkboxDragState, 64, function () {
                updateCheckboxDragTargetAtPoint(checkboxDragState.lastX, checkboxDragState.lastY);
            });
        }

        /**
         * @param {PointerEvent} event
         */
        function onCheckboxDragEnd(event) {
            if (!checkboxDragState.active || event.pointerId !== checkboxDragState.pointerId) return;
            if (checkboxDragState.moved) {
                checkboxDragState.lastX = event.clientX;
                checkboxDragState.lastY = event.clientY;
                updateCheckboxDragTargetAtPoint(event.clientX, event.clientY);
            } else {
                // 未拖动按普通点按处理：只切换当前复选框，不影响已有选择
                const id = checkboxDragState.anchorId;
                const item = getImageItemEl(id);
                applyCheckboxDragSelection(item, !checkboxDragState.preDragSelection.has(id));
                selectionAnchorId = id;
            }
            event.preventDefault();
            stopCheckboxDrag(false);
        }

        /**
         * @param {PointerEvent} event
         */
        function onCheckboxDragCancel(event) {
            if (!checkboxDragState.active || event.pointerId !== checkboxDragState.pointerId) return;
            stopCheckboxDrag(true);
        }

        function onCheckboxDragBlur() {
            if (checkboxDragState.active) stopCheckboxDrag(true);
        }

        /**
         * @param {KeyboardEvent} event
         */
        function onCheckboxDragKeyDown(event) {
            if (event.key !== 'Escape' || !checkboxDragState.active) return;
            event.preventDefault();
            event.stopPropagation();
            stopCheckboxDrag(true);
        }

        imageList.addEventListener('pointerdown', onCheckboxDragStart, { passive: false });
        document.addEventListener('click', function (event) {
            if (!suppressCheckboxClick) return;
            event.preventDefault();
            event.stopPropagation();
            suppressCheckboxClick = false;
            clearTimeout(suppressCheckboxClickTimer);
        }, true);

        // ---- Shift 单击连续选择 ----
        /**
         * @param {string} targetId
         * @param {boolean} additive
         */
        function applyRangeSelection(targetId, additive) {
            const items = Array.from(/** @type {NodeListOf<HTMLElement>} */ (imageList.querySelectorAll('.image-item:not([hidden])')));
            const targetIndex = items.findIndex(item => item.dataset.id === targetId);
            if (targetIndex < 0) return;

            let anchorIndex = items.findIndex(item => item.dataset.id === selectionAnchorId);
            if (anchorIndex < 0) {
                anchorIndex = targetIndex;
                selectionAnchorId = targetId;
            }

            const start = Math.min(anchorIndex, targetIndex);
            const end = Math.max(anchorIndex, targetIndex);
            const next = additive ? new Set(selectedImages) : new Set();
            for (let i = start; i <= end; i++) {
                const id = items[i].dataset.id;
                if (id) next.add(id);
            }
            syncSelectionDom(next);
        }

        imageList.addEventListener('click', function(event) {
            const eventTarget = /** @type {Element} */ (event.target);
            const imageItem = /** @type {HTMLElement | null} */ (eventTarget.closest('.image-item'));
            if (!imageItem || eventTarget.closest('.action-btn')) return;

            if (event.shiftKey) {
                event.preventDefault();
                event.stopPropagation();
                applyRangeSelection(imageItem.dataset.id, event.ctrlKey || event.metaKey);
                return;
            }

            // 普通单击更新下一次 Shift 连选的锚点
            if (imageItem.dataset.id) selectionAnchorId = imageItem.dataset.id;
        }, true);

        // ---- 桌面端左键框选多选 ----
        const marqueeMedia = window.matchMedia('(min-width: 1024px)');
        const marqueeState = {
            active: false,
            moved: false,
            pointerId: null,
            startX: 0,
            startY: 0,
            lastX: 0,
            lastY: 0,
            additive: false,
            baseSelection: new Set(),
            startContentX: 0,
            startContentY: 0,
            preDragSelection: new Set(),
            preDragAnchor: null,
            box: null,
            suppressClick: false,
            suppressTimer: 0,
            autoScrollFrame: 0,
            renderFrame: 0,
            geometry: null,
            itemById: new Map()
        };

        // ---- 键盘选择与导航 ----
        let lastInputWasKeyboard = false;
        let keyboardShiftFocus = false;
        let cachedGridColumns = 0;

        document.addEventListener('keydown', function () {
            lastInputWasKeyboard = true;
        }, true);
        document.addEventListener('pointerdown', function () {
            lastInputWasKeyboard = false;
        }, true);

        function getKeyboardVisibleItems() {
            return Array.from(/** @type {NodeListOf<HTMLElement>} */ (imageList.querySelectorAll('.image-item:not([hidden])')));
        }

        function invalidateCardGridCache() {
            cachedGridColumns = 0;
        }

        /**
         * @param {HTMLElement} currentItem
         * @param {string} key
         */
        function focusCardByArrow(currentItem, key) {
            const items = getKeyboardVisibleItems();
            const index = items.indexOf(currentItem);
            if (index < 0) return null;

            let delta;
            if (key === 'ArrowLeft') {
                delta = -1;
            } else if (key === 'ArrowRight') {
                delta = 1;
            } else {
                let columns = 1;
                if (!currentItem.classList.contains('list-view')) {
                    if (!cachedGridColumns) {
                        const tracks = getComputedStyle(imageList).gridTemplateColumns;
                        cachedGridColumns = tracks && tracks !== 'none'
                            ? Math.max(1, tracks.trim().split(/\s+/).length)
                            : 1;
                    }
                    columns = cachedGridColumns;
                }
                delta = key === 'ArrowDown' ? columns : -columns;
            }

            const targetIndex = index + delta;
            if (targetIndex < 0 || targetIndex >= items.length) return null;
            return items[targetIndex];
        }

        imageList.addEventListener('focusin', function (event) {
            const eventTarget = /** @type {Element} */ (event.target);
            const item = /** @type {HTMLElement | null} */ (eventTarget.closest('.image-item'));
            if (!item) return;
            if (keyboardShiftFocus || !lastInputWasKeyboard) return;
            if (item.dataset.id) selectionAnchorId = item.dataset.id;
        });

        imageList.addEventListener('keydown', function (event) {
            const eventTarget = /** @type {Element} */ (event.target);
            const item = /** @type {HTMLElement | null} */ (eventTarget.closest('.image-item'));
            if (!item) return;
            const targetIsCard = eventTarget === item;
            const isCheckbox = eventTarget.classList &&
                eventTarget.classList.contains('select-checkbox');
            const key = event.key;

            if (isCheckbox && event.shiftKey && (key === ' ' || key === 'Spacebar')) {
                event.preventDefault();
                applyRangeSelection(item.dataset.id, event.ctrlKey || event.metaKey);
                return;
            }
            if (!targetIsCard) return;

            if (key === ' ' || key === 'Spacebar') {
                event.preventDefault();
                if (event.shiftKey) {
                    if (!selectionAnchorId) selectionAnchorId = item.dataset.id;
                    applyRangeSelection(item.dataset.id, event.ctrlKey || event.metaKey);
                } else {
                    const checkbox = /** @type {HTMLElement | null} */ (item.querySelector('.select-checkbox'));
                    if (checkbox) checkbox.click();
                }
                return;
            }

            if (key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
                event.preventDefault();
                if (typeof showPreview === 'function') void showPreview(item.dataset.id);
                return;
            }

            if ((key === 'ArrowLeft' || key === 'ArrowRight' ||
                 key === 'ArrowUp' || key === 'ArrowDown') &&
                !event.altKey && !event.metaKey) {
                event.preventDefault();
                if (event.shiftKey && !selectionAnchorId) selectionAnchorId = item.dataset.id;
                const target = focusCardByArrow(item, key);
                if (!target) return;
                keyboardShiftFocus = event.shiftKey;
                try {
                    target.focus();
                } finally {
                    keyboardShiftFocus = false;
                }
                if (event.shiftKey) {
                    applyRangeSelection(target.dataset.id, event.ctrlKey || event.metaKey);
                }
            }
        });

        /**
         * @param {EventTarget} target
         */
        function shortcutTargetElement(target) {
            if (!target) return null;
            const node = /** @type {Node} */ (target);
            return node.nodeType === 1 ? /** @type {Element} */ (node) : node.parentElement;
        }

        /**
         * @param {Element | null} el
         */
        function isTextEditingTarget(el) {
            if (!el || !el.closest) return false;
            if (el.closest('textarea, select, [contenteditable="true"]')) return true;
            const input = /** @type {HTMLInputElement | null} */ (el.closest('input'));
            if (!input) return false;
            return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color']
                .includes((input.type || 'text').toLowerCase());
        }

        /**
         * @param {Element | null} el
         */
        function isSelectionShortcutBlocked(el) {
            if (el && el.closest && el.closest('.license-view, .log-panel, #settings-container')) {
                return true;
            }
            if (document.body.classList.contains('viewer-open') ||
                document.querySelector('[data-basic-viewer]')) return true;
            if (document.querySelector('#mainScroll .content.license-mode')) return true;
            const settings = document.getElementById('settings-container');
            return !!(settings && settings.classList.contains('is-open'));
        }

        document.addEventListener('keydown', function (event) {
            if (marqueeState.active || event.defaultPrevented) return;
            const el = shortcutTargetElement(event.target);
            if (!el || isSelectionShortcutBlocked(el) || isTextEditingTarget(el)) return;

            if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
                (event.key === 'a' || event.key === 'A')) {
                event.preventDefault();
                selectAll();
                return;
            }

            if (event.key === 'Delete' && !event.ctrlKey && !event.metaKey && !event.altKey) {
                if (event.repeat) return;
                if (selectedImages.size === 0) return;
                event.preventDefault();
                void deleteSelectedImages();
            }
        });

        /**
         * @param {Element} target
         */
        function marqueeTargetAllowed(target) {
            return !target.closest('button, a, input, label, select, textarea, [contenteditable="true"]');
        }

        /**
         * 指针位置换算为 mainScroll 内容坐标，滚动时也保持一致
         * @param {number} clientX
         * @param {number} clientY
         */
        function marqueeContentPoint(clientX, clientY) {
            const rect = marqueeSurface.getBoundingClientRect();
            return {
                x: clientX - rect.left + marqueeSurface.scrollLeft,
                y: clientY - rect.top + marqueeSurface.scrollTop
            };
        }

        /** 当前选择框在滚动内容坐标系中的范围 */
        function marqueeContentRect() {
            const current = marqueeContentPoint(marqueeState.lastX, marqueeState.lastY);
            return {
                left: Math.min(marqueeState.startContentX, current.x),
                top: Math.min(marqueeState.startContentY, current.y),
                right: Math.max(marqueeState.startContentX, current.x),
                bottom: Math.max(marqueeState.startContentY, current.y)
            };
        }

        /** 把内容坐标选择框换算回视口坐标，用于绘制覆盖层 */
        function marqueeClientRect() {
            const box = marqueeContentRect();
            const rect = marqueeSurface.getBoundingClientRect();
            return {
                left: rect.left + box.left - marqueeSurface.scrollLeft,
                top: rect.top + box.top - marqueeSurface.scrollTop,
                right: rect.left + box.right - marqueeSurface.scrollLeft,
                bottom: rect.top + box.bottom - marqueeSurface.scrollTop
            };
        }

        /** 缓存卡片的滚动内容坐标，避免每帧读取布局 */
        function buildMarqueeGeometry() {
            const items = /** @type {NodeListOf<HTMLElement>} */ (imageList.querySelectorAll('.image-item'));
            const itemById = new Map();
            const geometry = [];
            const surfaceRect = marqueeSurface.getBoundingClientRect();
            const originX = surfaceRect.left - marqueeSurface.scrollLeft;
            const originY = surfaceRect.top - marqueeSurface.scrollTop;

            for (const item of items) {
                const id = item.dataset.id;
                if (id) itemById.set(id, item);
                if (!id || item.hasAttribute('hidden')) continue;
                const r = item.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;
                geometry.push({
                    id,
                    left: r.left - originX,
                    top: r.top - originY,
                    right: r.right - originX,
                    bottom: r.bottom - originY
                });
            }
            marqueeState.itemById = itemById;
            marqueeState.geometry = geometry;
        }

        function invalidateMarqueeGeometry() {
            marqueeState.geometry = null;
        }

        function applyMarqueeSelection() {
            if (!marqueeState.geometry) buildMarqueeGeometry();
            const box = marqueeContentRect();
            const next = new Set(marqueeState.baseSelection);
            for (const card of marqueeState.geometry) {
                if (card.right < box.left || card.left > box.right ||
                    card.bottom < box.top || card.top > box.bottom) continue;
                next.add(card.id);
            }
            applySelectionDiff(next, function (/** @type {string} */ id) {
                return marqueeState.itemById instanceof Map
                    ? marqueeState.itemById.get(id)
                    : getImageItemEl(id);
            });
        }

        function updateMarqueeBox() {
            if (!marqueeState.box) {
                const box = document.createElement('div');
                box.className = 'marquee-selection';
                box.setAttribute('aria-hidden', 'true');
                document.body.appendChild(box);
                marqueeState.box = box;
            }
            const rect = marqueeClientRect();
            const surfaceRect = marqueeSurface.getBoundingClientRect();
            const clipTop = Math.max(0, surfaceRect.top - rect.top);
            const clipRight = Math.max(0, rect.right - surfaceRect.right);
            const clipBottom = Math.max(0, rect.bottom - surfaceRect.bottom);
            const clipLeft = Math.max(0, surfaceRect.left - rect.left);
            Object.assign(marqueeState.box.style, {
                left: rect.left + 'px',
                top: rect.top + 'px',
                width: (rect.right - rect.left) + 'px',
                height: (rect.bottom - rect.top) + 'px',
                clipPath: `inset(${clipTop}px ${clipRight}px ${clipBottom}px ${clipLeft}px)`
            });
        }

        /** 鼠标滚轮或程序滚动时，内容坐标变化也要立即重算选择 */
        function onMarqueeScroll() {
            if (!marqueeState.active || !marqueeState.moved) return;
            // 自动滚动由 RAF 自己更新，避免同一帧重复全量计算
            if (marqueeState.autoScrollFrame) return;
            scheduleMarqueeRender();
        }

        function flushMarqueeRender() {
            if (!marqueeState.active || !marqueeState.moved) return;
            updateMarqueeBox();
            applyMarqueeSelection();
            updateEdgeAutoScroll(marqueeState, 52, function () {
                updateMarqueeBox();
                applyMarqueeSelection();
            });
        }

        function scheduleMarqueeRender() {
            if (marqueeState.renderFrame) return;
            marqueeState.renderFrame = requestAnimationFrame(() => {
                marqueeState.renderFrame = 0;
                flushMarqueeRender();
            });
        }

        function onMarqueeResize() {
            invalidateMarqueeGeometry();
            scheduleMarqueeRender();
        }

        /**
         * @param {number} duration
         */
        function armClickSuppression(duration) {
            clearTimeout(marqueeState.suppressTimer);
            marqueeState.suppressClick = true;
            marqueeState.suppressTimer = setTimeout(() => {
                marqueeState.suppressClick = false;
            }, duration);
        }

        function armEscapeClickSuppression() {
            marqueeState.suppressClick = true;
            let fallbackTimer;
            const release = () => {
                document.removeEventListener('pointerup', release, true);
                if (fallbackTimer) clearTimeout(fallbackTimer);
                setTimeout(() => { marqueeState.suppressClick = false; }, 100);
            };
            document.addEventListener('pointerup', release, true);
            fallbackTimer = setTimeout(release, 5000);
        }

        function restorePreDragSelection() {
            syncSelectionDom(new Set(marqueeState.preDragSelection));
            selectionAnchorId = marqueeState.preDragAnchor;
        }

        /**
         * @param {boolean} untilPointerUp
         */
        function cancelMarquee(untilPointerUp) {
            if (!marqueeState.active) return;
            stopMarquee();
            restorePreDragSelection();
            if (untilPointerUp) armEscapeClickSuppression();
            else armClickSuppression(100);
        }

        /**
         * @param {KeyboardEvent} event
         */
        function onMarqueeKeyDown(event) {
            if (event.key !== 'Escape' || !marqueeState.active) return;
            event.preventDefault();
            event.stopPropagation();
            cancelMarquee(true);
        }

        function stopMarquee() {
            stopEdgeAutoScroll(marqueeState);
            if (marqueeState.renderFrame) {
                cancelAnimationFrame(marqueeState.renderFrame);
                marqueeState.renderFrame = 0;
            }
            document.removeEventListener('pointermove', onMarqueeMove);
            document.removeEventListener('pointerup', onMarqueeUp);
            document.removeEventListener('pointercancel', onMarqueeCancel);
            document.removeEventListener('keydown', onMarqueeKeyDown, true);
            window.removeEventListener('blur', onMarqueeCancel);
            window.removeEventListener('resize', onMarqueeResize);
            marqueeSurface.removeEventListener('scroll', onMarqueeScroll);
            if (marqueeSurface && marqueeState.pointerId !== null) {
                try {
                    if (marqueeSurface.hasPointerCapture(marqueeState.pointerId)) {
                        marqueeSurface.releasePointerCapture(marqueeState.pointerId);
                    }
                } catch (e) { /* 忽略指针捕获释放失败 */ }
            }
            document.body.classList.remove('is-marquee-armed');
            document.body.classList.remove('is-marquee-selecting');
            if (marqueeState.box) {
                marqueeState.box.remove();
                marqueeState.box = null;
            }
            marqueeState.active = false;
            marqueeState.pointerId = null;
            if (typeof window.resumeImageListObserver === 'function') {
                window.resumeImageListObserver(marqueeState.moved);
            }
        }

        /**
         * @param {PointerEvent} e
         */
        function onMarqueeDown(e) {
            if (!marqueeMedia.matches || e.button !== 0 || e.pointerType === 'touch') return;
            // 许可证视图替换内容区后，文字拖拽应保持原生选择，不启动框选
            const target = /** @type {Element} */ (e.target);
            if (target.closest('.license-view') ||
                document.querySelector('#mainScroll .content.license-mode')) return;
            if (!marqueeTargetAllowed(target)) return;

            marqueeState.active = true;
            marqueeState.moved = false;
            marqueeState.pointerId = e.pointerId;
            marqueeState.startX = e.clientX;
            marqueeState.startY = e.clientY;
            marqueeState.lastX = e.clientX;
            marqueeState.lastY = e.clientY;
            marqueeState.additive = e.ctrlKey || e.metaKey;
            marqueeState.baseSelection = marqueeState.additive ? new Set(selectedImages) : new Set();
            const startContent = marqueeContentPoint(e.clientX, e.clientY);
            marqueeState.startContentX = startContent.x;
            marqueeState.startContentY = startContent.y;
            marqueeState.preDragSelection = new Set(selectedImages);
            marqueeState.preDragAnchor = selectionAnchorId;
            selectionAnchorId = null;
            marqueeState.geometry = null;
            marqueeState.itemById = new Map();
            if (typeof window.pauseImageListObserver === 'function') {
                window.pauseImageListObserver();
            }
            // 从按下开始禁用文字选择；移动超过阈值后才切换为十字准星
            document.body.classList.add('is-marquee-armed');

            document.addEventListener('pointermove', onMarqueeMove, { passive: false });
            document.addEventListener('pointerup', onMarqueeUp);
            document.addEventListener('pointercancel', onMarqueeCancel);
            document.addEventListener('keydown', onMarqueeKeyDown, true);
            window.addEventListener('blur', onMarqueeCancel);
            window.addEventListener('resize', onMarqueeResize);
            marqueeSurface.addEventListener('scroll', onMarqueeScroll, { passive: true });
        }

        /**
         * @param {PointerEvent} e
         */
        function onMarqueeMove(e) {
            if (!marqueeState.active || e.pointerId !== marqueeState.pointerId) return;
            marqueeState.lastX = e.clientX;
            marqueeState.lastY = e.clientY;

            if (!marqueeState.moved) {
                if (Math.abs(e.clientX - marqueeState.startX) < 4 &&
                    Math.abs(e.clientY - marqueeState.startY) < 4) return;
                marqueeState.moved = true;
                document.body.classList.remove('is-marquee-armed');
                document.body.classList.add('is-marquee-selecting');
                try {
                    if (marqueeSurface && marqueeSurface.setPointerCapture) {
                        marqueeSurface.setPointerCapture(e.pointerId);
                    }
                } catch (err) { /* 忽略指针捕获失败 */ }
            }

            e.preventDefault();
            scheduleMarqueeRender();
        }

        /**
         * @param {PointerEvent} e
         */
        function onMarqueeUp(e) {
            if (!marqueeState.active || e.pointerId !== marqueeState.pointerId) return;
            const wasMoved = marqueeState.moved;
            if (wasMoved) {
                marqueeState.lastX = e.clientX;
                marqueeState.lastY = e.clientY;
                flushMarqueeRender();
            }
            stopMarquee();
            if (wasMoved) {
                armClickSuppression(100);
            }
        }

        function onMarqueeCancel() {
            cancelMarquee(false);
        }

        if (marqueeSurface) {
            marqueeSurface.addEventListener('pointerdown', onMarqueeDown);
            // 内容区图片不参与浏览器原生拖拽，避免与框选冲突
            marqueeSurface.addEventListener('dragstart', function(event) {
                const target = /** @type {Element} */ (event.target);
                if (target.closest('img, .image-item')) event.preventDefault();
            });
        }
        document.addEventListener('click', function(e) {
            if (!marqueeState.suppressClick) return;
            e.preventDefault();
            e.stopPropagation();
            marqueeState.suppressClick = false;
        }, true);

        window.invalidateCardGridCache = invalidateCardGridCache;
        window.addEventListener('resize', invalidateCardGridCache);
        if (window.ResizeObserver) {
            const cardGridObserver = new ResizeObserver(invalidateCardGridCache);
            cardGridObserver.observe(imageList);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initSelection);
    } else {
        initSelection();
    }
