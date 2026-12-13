// 图片混淆工具 — 图片选择状态与交互
// =============================================
// 状态与基础操作 + Shift 连选 + 桌面左键框选
// 依赖：getImageItemEl、updateSaveButtonText（app.js，运行时可用）

    /** @type {Set<string>} 存储选中图片 ID 的集合 */
    let selectedImages = new Set();

    /** @type {string|null} Shift 连选锚点 */
    let selectionAnchorId = null;

    /**
     * 同步 selectedImages 到所有卡片的 class 与复选框
     * @param {Set<string>} next
     */
    function syncSelectionDom(next) {
        selectedImages.clear();
        next.forEach(id => selectedImages.add(id));

        document.querySelectorAll('.image-item').forEach(item => {
            const checked = !!item.dataset.id && next.has(item.dataset.id);
            item.classList.toggle('selected', checked);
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
            if (item) item.classList.add('selected');
        } else {
            selectedImages.delete(imageId);
            if (item) item.classList.remove('selected');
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
            hitIds: new Set(),
            box: null,
            suppressClick: false,
            autoScrollFrame: 0
        };

        function marqueeTargetAllowed(target) {
            return !target.closest('button, a, input, label, select, textarea, [contenteditable="true"]');
        }

        function marqueeBoxRect() {
            return {
                left: Math.min(marqueeState.startX, marqueeState.lastX),
                top: Math.min(marqueeState.startY, marqueeState.lastY),
                right: Math.max(marqueeState.startX, marqueeState.lastX),
                bottom: Math.max(marqueeState.startY, marqueeState.lastY)
            };
        }

        function applyMarqueeSelection() {
            const box = marqueeBoxRect();
            const next = new Set(marqueeState.baseSelection);
            const items = imageList.querySelectorAll('.image-item');

            for (const item of items) {
                if (item.hasAttribute('hidden')) continue;
                const r = item.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;
                if (r.right < box.left || r.left > box.right ||
                    r.bottom < box.top || r.top > box.bottom) continue;
                if (item.dataset.id) marqueeState.hitIds.add(item.dataset.id);
            }
            // 自动滚动时卡片会移出选择框，保留整个拖拽过程中命中过的项
            marqueeState.hitIds.forEach(id => next.add(id));
            syncSelectionDom(next);
        }

        function updateMarqueeBox() {
            if (!marqueeState.box) {
                const box = document.createElement('div');
                box.className = 'marquee-selection';
                box.setAttribute('aria-hidden', 'true');
                document.body.appendChild(box);
                marqueeState.box = box;
            }
            const rect = marqueeBoxRect();
            Object.assign(marqueeState.box.style, {
                left: rect.left + 'px',
                top: rect.top + 'px',
                width: (rect.right - rect.left) + 'px',
                height: (rect.bottom - rect.top) + 'px'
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
            let delta = 0;

            if (y > rect.bottom - edge) {
                const ratio = Math.min(1, (y - (rect.bottom - edge)) / edge);
                delta = Math.max(2, Math.round(ratio * 18));
            } else if (y < rect.top + edge) {
                const ratio = Math.min(1, ((rect.top + edge) - y) / edge);
                delta = -Math.max(2, Math.round(ratio * 18));
            }

            if (!delta) return;

            const maxScroll = Math.max(0, marqueeSurface.scrollHeight - marqueeSurface.clientHeight);
            const next = Math.max(0, Math.min(maxScroll, marqueeSurface.scrollTop + delta));
            if (next === marqueeSurface.scrollTop) return;

            marqueeSurface.scrollTop = next;
            applyMarqueeSelection();
            marqueeState.autoScrollFrame = requestAnimationFrame(marqueeAutoScrollStep);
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

        function stopMarquee() {
            stopMarqueeAutoScroll();
            document.removeEventListener('pointermove', onMarqueeMove);
            document.removeEventListener('pointerup', onMarqueeUp);
            document.removeEventListener('pointercancel', onMarqueeCancel);
            window.removeEventListener('blur', onMarqueeCancel);
            document.body.classList.remove('is-marquee-armed');
            document.body.classList.remove('is-marquee-selecting');
            if (marqueeState.box) {
                marqueeState.box.remove();
                marqueeState.box = null;
            }
            marqueeState.active = false;
            marqueeState.pointerId = null;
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
            marqueeState.hitIds = new Set();
            selectionAnchorId = null;
            // 从按下开始禁用文字选择；移动超过阈值后才切换为十字准星
            document.body.classList.add('is-marquee-armed');

            document.addEventListener('pointermove', onMarqueeMove, { passive: false });
            document.addEventListener('pointerup', onMarqueeUp);
            document.addEventListener('pointercancel', onMarqueeCancel);
            window.addEventListener('blur', onMarqueeCancel);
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
            }

            e.preventDefault();
            updateMarqueeBox();
            applyMarqueeSelection();
            updateMarqueeAutoScroll();
        }

        function onMarqueeUp(e) {
            if (!marqueeState.active || e.pointerId !== marqueeState.pointerId) return;
            const wasMoved = marqueeState.moved;
            stopMarquee();
            if (wasMoved) {
                marqueeState.suppressClick = true;
                setTimeout(() => { marqueeState.suppressClick = false; }, 100);
            }
        }

        function onMarqueeCancel() {
            if (!marqueeState.active) return;
            stopMarquee();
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
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initSelection);
    } else {
        initSelection();
    }
