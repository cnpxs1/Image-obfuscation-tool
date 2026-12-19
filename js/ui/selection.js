// 图片混淆工具 — 图片选择状态与交互
// =============================================
// 状态与基础操作 + Shift 连选 + 桌面左键框选
// 依赖：getImageItemEl、updateSaveButtonText（app.js，运行时可用）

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

        document.querySelectorAll('.image-item').forEach(item => {
            const checked = !!item.dataset.id && next.has(item.dataset.id);
            setCardSelectedState(item, checked);
            const checkbox = item.querySelector('.select-checkbox');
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

        const checked = event ? event.target.checked : !selectedImages.has(imageId);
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
            document.querySelectorAll('#imageList .image-item:not([hidden])').forEach(item => {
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
            Array.from(document.querySelectorAll('#imageList .image-item:not([hidden])'))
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
            const checkbox = event.target.closest('.select-checkbox');
            if (!checkbox) return;
            const item = checkbox.closest('.image-item');
            if (item && item.dataset.id) toggleSelect(item.dataset.id, event);
        });

        // ---- Shift 单击连续选择 ----
        function applyRangeSelection(targetId, additive) {
            const items = Array.from(imageList.querySelectorAll('.image-item:not([hidden])'));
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
            const imageItem = event.target.closest('.image-item');
            if (!imageItem || event.target.closest('.action-btn')) return;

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
            return Array.from(imageList.querySelectorAll('.image-item:not([hidden])'));
        }

        function invalidateCardGridCache() {
            cachedGridColumns = 0;
        }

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
            const item = event.target.closest('.image-item');
            if (!item) return;
            if (keyboardShiftFocus || !lastInputWasKeyboard) return;
            if (item.dataset.id) selectionAnchorId = item.dataset.id;
        });

        imageList.addEventListener('keydown', function (event) {
            const item = event.target.closest('.image-item');
            if (!item) return;
            const targetIsCard = event.target === item;
            const isCheckbox = event.target.classList &&
                event.target.classList.contains('select-checkbox');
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
                    const checkbox = item.querySelector('.select-checkbox');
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

        function shortcutTargetElement(target) {
            if (!target) return null;
            return target.nodeType === 1 ? target : target.parentElement;
        }

        function isTextEditingTarget(el) {
            if (!el || !el.closest) return false;
            if (el.closest('textarea, select, [contenteditable="true"]')) return true;
            const input = el.closest('input');
            if (!input) return false;
            return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color']
                .includes((input.type || 'text').toLowerCase());
        }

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

        function marqueeTargetAllowed(target) {
            return !target.closest('button, a, input, label, select, textarea, [contenteditable="true"]');
        }

        /** 指针位置换算为 mainScroll 内容坐标，滚动时也保持一致 */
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
            const items = imageList.querySelectorAll('.image-item');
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

        /** 只切换选择状态发生变化的卡片 */
        function applyMarqueeSelectionDiff(next) {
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
                const item = marqueeState.itemById instanceof Map
                    ? marqueeState.itemById.get(id)
                    : getImageItemEl(id);
                if (!item) continue;
                const selected = next.has(id);
                setCardSelectedState(item, selected);
                const checkbox = item.querySelector('.select-checkbox');
                if (checkbox) checkbox.checked = selected;
            }
            if ((selectedImages.size > 0) !== hadSelection) updateSaveButtonText();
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
            applyMarqueeSelectionDiff(next);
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

        function stopMarqueeAutoScroll() {
            if (marqueeState.autoScrollFrame) {
                cancelAnimationFrame(marqueeState.autoScrollFrame);
                marqueeState.autoScrollFrame = 0;
            }
        }

        function marqueeAutoScrollStep() {
            marqueeState.autoScrollFrame = 0;
            if (!marqueeState.active || !marqueeState.moved || !marqueeSurface) return;

            const rect = marqueeSurface.getBoundingClientRect();
            const edge = 52;
            const y = marqueeState.lastY;
            let delta;

            if (y > rect.bottom - edge) {
                const ratio = Math.min(1, (y - (rect.bottom - edge)) / edge);
                delta = Math.max(2, Math.round(ratio * 18));
            } else if (y < rect.top + edge) {
                const ratio = Math.min(1, ((rect.top + edge) - y) / edge);
                delta = -Math.max(2, Math.round(ratio * 18));
            } else {
                return;
            }

            if (!delta) return;

            const maxScroll = Math.max(0, marqueeSurface.scrollHeight - marqueeSurface.clientHeight);
            const next = Math.max(0, Math.min(maxScroll, marqueeSurface.scrollTop + delta));
            if (next === marqueeSurface.scrollTop) return;

            marqueeSurface.scrollTop = next;
            updateMarqueeBox();
            applyMarqueeSelection();
            marqueeState.autoScrollFrame = requestAnimationFrame(marqueeAutoScrollStep);
        }

        /** 鼠标滚轮或程序滚动时，内容坐标变化也要立即重算选择 */
        function onMarqueeScroll() {
            if (!marqueeState.active || !marqueeState.moved) return;
            // 自动滚动由 RAF 自己更新，避免同一帧重复全量计算
            if (marqueeState.autoScrollFrame) return;
            scheduleMarqueeRender();
        }

        function updateMarqueeAutoScroll() {
            if (!marqueeState.active || !marqueeState.moved || !marqueeSurface) {
                stopMarqueeAutoScroll();
                return;
            }
            const rect = marqueeSurface.getBoundingClientRect();
            const y = marqueeState.lastY;
            const edge = 52;
            const atEdge = y > rect.bottom - edge || y < rect.top + edge;
            const maxScroll = Math.max(0, marqueeSurface.scrollHeight - marqueeSurface.clientHeight);
            const canScroll = (y > rect.bottom - edge && marqueeSurface.scrollTop < maxScroll) ||
                (y < rect.top + edge && marqueeSurface.scrollTop > 0);

            if (atEdge && canScroll) {
                if (!marqueeState.autoScrollFrame) {
                    marqueeState.autoScrollFrame = requestAnimationFrame(marqueeAutoScrollStep);
                }
            } else {
                stopMarqueeAutoScroll();
            }
        }

        function flushMarqueeRender() {
            if (!marqueeState.active || !marqueeState.moved) return;
            updateMarqueeBox();
            applyMarqueeSelection();
            updateMarqueeAutoScroll();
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

        function cancelMarquee(untilPointerUp) {
            if (!marqueeState.active) return;
            stopMarquee();
            restorePreDragSelection();
            if (untilPointerUp) armEscapeClickSuppression();
            else armClickSuppression(100);
        }

        function onMarqueeKeyDown(event) {
            if (event.key !== 'Escape' || !marqueeState.active) return;
            event.preventDefault();
            event.stopPropagation();
            cancelMarquee(true);
        }

        function stopMarquee() {
            stopMarqueeAutoScroll();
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

        function onMarqueeDown(e) {
            if (!marqueeMedia.matches || e.button !== 0 || e.pointerType === 'touch') return;
            // 许可证视图替换内容区后，文字拖拽应保持原生选择，不启动框选
            if (e.target.closest('.license-view') ||
                document.querySelector('#mainScroll .content.license-mode')) return;
            if (!marqueeTargetAllowed(e.target)) return;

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
                if (event.target.closest('img, .image-item')) event.preventDefault();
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
