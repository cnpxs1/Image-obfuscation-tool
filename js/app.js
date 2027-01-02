// 图片混淆工具 — 全局状态与事件绑定入口
// =============================================
// 全局变量声明
// =============================================

/** @type {AppImageData[]} 存储所有图片数据的数组 */
let images = [];
/** @type {number[]} 按 (w,h) 升序的处理顺序索引，导入/删除时由 updateProcessOrder 更新 */
let processOrder = [];
/** 批量导入计数器，确保高并发场景下 ID 唯一性 */
let _batchIdCounter = 0;
let isProcessing = false, processingTimer = null, timerEnabled = false;
/** 操作显示名（翻译键），encrypt/decrypt/restore 对应 op 段下的键 */
const OP = { encrypt: 'op.encrypt', decrypt: 'op.decrypt', restore: 'op.restore' };

// ==================== 高频 DOM 元素缓存（减少重复查询） ====================
/** @type {HTMLElement|null} 批量操作状态栏，在 DOMContentLoaded 中初始化 */
let batchStatusEl = null;

/**
 * @param {number} n
 * @param {string} op
 */
function startProcessingTimer(n, op) { processingTimer = { s: performance.now(), n, op: OP[op] }; }

/**
 * 停止处理计时器，计算并输出耗时统计信息
 */
function stopProcessingTimer() {
    if (!timerEnabled) return;
    // 注意：局部变量不得命名为 t，否则会遮蔽全局翻译函数 t()
    const timer = processingTimer;
    if (!timer) return;
    const e = performance.now() - timer.s;
    const opLabel = timer.op ? '[' + t(timer.op) + '] ' : '';
    const timeText = e < 1e3 ? Math.round(e) + 'ms' : e < 6e4 ? (e / 1e3).toFixed(2) + 's' : Math.floor(e / 6e4) + 'min ' + ((e % 6e4) / 1e3).toFixed(1) + 's';
    logInfo(t('log.timer.label'), t('log.timer.summary', { op: opLabel, n: timer.n, time: timeText }));
    processingTimer = null;
}

/** @type {boolean} 首次导入文件标志 */
let hasImportedFiles = false;
/**
 * @typedef {Object} ViewerInstance
 * @property {function(): void} destroy - 销毁实例
 * @property {function(): void} show - 显示查看器
 * @property {function(number): void} view - 切换到指定索引的图片
 * @property {function(): void} [update] - 更新查看器状态
 * @property {function(number): void} [initList] - 重建指定索引附近的缩略图窗口
 * @property {function(): void} [renderList] - 居中当前缩略图窗口
 * @property {HTMLImageElement[]} [images] - 图片元素列表（运行时由 Viewer.js 提供）
 * @property {HTMLElement[]} [items] - 缩略图列表项（运行时由 Viewer.js 提供）
 * @property {HTMLElement} [list] - 缩略图列表容器（运行时由 Viewer.js 提供）
 * @property {HTMLElement} [navbar] - 缩略图可见容器（运行时由 Viewer.js 提供）
 * @property {{ navbar?: boolean | { show?: boolean, visibleItemCount?: number } }} [options] - 运行时配置
 * @property {number} [index] - 当前显示的图片索引
 * @property {number} [length] - 图片数量（运行时由 Viewer.js 提供）
 * @property {boolean} [viewed] - 当前图片是否已加载完成
 */

/** @type {ViewerInstance|null} Viewer.js 实例 */
let viewerInstance = null;
/** @type {string|null} 移动端内容区预览中的当前图片 ID */
let activePreviewImageId = null;
/** @type {number} 预览取消标志 */
let previewNonce = 0;
/**
 * 检查预览令牌是否已过期，防止竞态条件下旧预览覆盖新预览
 * @param {number} token - 预览令牌
 * @returns {boolean} 令牌是否已过期
 */
function isPreviewStale(token) { return token !== previewNonce; }
/** @type {boolean} 本地存储开关 */
let localStorageEnabled = true;
/** @type {boolean} 使用 Viewer.js 查看器 */
let useViewerJs = true;
/** @type {Function|null} 当前活跃基础查看器的关闭函数，用于新实例接管前彻底清理旧实例 */
let activeBasicViewerClose = null;
/** @type {boolean} 使用 Pickr 颜色选择器 */
let usePickr = true;

// ==================== 视图模式管理 ====================
// currentViewMode / isSwitchingViewMode / imageLazyLoader 在 view-mode.js 中声明（先于本文件加载）

// 全局存储实例（在 storage-adapter.js 加载后创建）
const storage = new StorageAdapter();

// =============================================
// 批量操作函数
// =============================================

/**
 * 按 (width, height) 升序生成处理顺序索引数组（纯函数，不修改 images）
 * 小图（max(w,h) ≤ threshold）使用双层计数排序 O(n)，大图使用快排 O(n log n)
 * @param {Array<{width: number, height: number}>} imageList
 * @param {number} [threshold=16384] - 计数排序的尺寸上限
 * @returns {number[]} 按 (w, h) 升序排列的 images 索引
 */
function buildDimensionProcessOrder(imageList, threshold = 16384) {
    const n = imageList.length;
    if (n === 0) return [];

    const smallIdx = [];
    const largeIdx = [];

    for (let i = 0; i < n; i++) {
        const { width: w, height: h } = imageList[i];
        if (Math.max(w, h) <= threshold) {
            smallIdx.push(i);
        } else {
            largeIdx.push(i);
        }
    }

    const countW = Array.from({ length: threshold + 1 }, () => []);
    for (const idx of smallIdx) {
        countW[imageList[idx].width].push(idx);
    }

    const smallOrder = [];
    for (let w = 0; w <= threshold; w++) {
        const group = countW[w];
        if (group.length === 0) continue;

        const countH = new Map();
        for (const idx of group) {
            const h = imageList[idx].height;
            if (!countH.has(h)) countH.set(h, []);
            countH.get(h).push(idx);
        }
        const sortedH = [...countH.keys()].sort((a, b) => a - b);
        for (const h of sortedH) {
            const indices = countH.get(h);
            for (let k = 0; k < indices.length; k++) {
                smallOrder.push(indices[k]);
            }
        }
    }

    largeIdx.sort((a, b) => {
        const diffW = imageList[a].width - imageList[b].width;
        if (diffW !== 0) return diffW;
        return imageList[a].height - imageList[b].height;
    });

    const result = new Array(n);
    let pos = 0;
    for (let i = 0; i < smallOrder.length; i++) result[pos++] = smallOrder[i];
    for (let i = 0; i < largeIdx.length; i++) result[pos++] = largeIdx[i];
    return result;
}

/** 更新全局 processOrder（导入/删除图片后调用） */
function updateProcessOrder() {
    processOrder = buildDimensionProcessOrder(images);
}

/** 空选择守卫，无选中图片时提示并返回 null */
function guardEmptySelection() {
    const targetIds = getTargetImageIds();
    if (targetIds.length === 0) {
        showTempStatus(t('toast.selectFirst'));
        return null;
    }
    return targetIds;
}

/**
 * 批量遍历目标图片的通用循环骨架，消除 processBatch / saveImages 中的重复代码
 * @param {string} actionVerbKey - 动作动词的翻译键（action.process / action.save ...）
 * @param {Function} processorFn - (imageData, imageId) => Promise<void|boolean>；返回 false 表示用户取消
 * @returns {Promise<{successCount: number, failureCount: number, cancelled?: boolean}|null>}
 */
async function forEachTargetImage(actionVerbKey, processorFn) {
    const targetIds = guardEmptySelection();
    if (!targetIds) return null;

    const progressKey = actionVerbKey === 'action.save' ? 'progress.saving' : 'progress.processing';
    batchStatusEl.innerHTML = '<div class="loading"></div> ' + t(progressKey, { n: targetIds.length });

    const imageMap = new Map(images.map(item => [item.id, item]));
    let successCount = 0, failureCount = 0;
    const progressThrottle = createProgressThrottleState();
    for (let i = 0; i < targetIds.length; i++) {
        const imageId = targetIds[i];
        const imageData = imageMap.get(imageId);
        if (!imageData) {
            failureCount++;
            continue;
        }

        try {
            const result = await processorFn(imageData, imageId, i);
            // 原生“另存为”被取消不算失败，也不再继续后续图片。
            if (result === false) return { successCount, failureCount, cancelled: true };
            successCount++;
        } catch (error) {
            failureCount++;
            const detailKey = actionVerbKey === 'action.save' ? 'log.common.saveFailed' : 'log.common.processFailed';
            logError(imageData.name, t(detailKey, { msg: error.message || t('error.unknown') }));
        }
        await updateProgressStatusThrottled(batchStatusEl, i + 1, targetIds.length, actionVerbKey, progressThrottle);
    }
    showBatchStatus(successCount, failureCount, actionVerbKey);
    return { successCount, failureCount };
}

/**
 * 批量处理图片（混淆/解混淆/还原）
 * @param {string} operation - 操作类型：'encrypt'|'decrypt'|'restore'
 */
async function processBatch(operation) {
    if (isProcessing) return;
    isProcessing = true;
    showActivePreviewLoading();
    const pauseNativePersistence = storage.native;
    try {
        if (pauseNativePersistence) {
            storage.beginNativeBatch();
            await storage.prepareNativeOriginalBatch(getTargetImageIds());
        }
        const timerStarted = await processBatchConcurrent(operation);
        if (timerStarted) stopProcessingTimer();
        await refreshActivePreviewAfterChange();
    } catch (error) {
        logError(t('log.batch'), t('log.common.failed', { msg: error.message || error }));
        showTempStatus(t('toast.processFailed'));
        stopProcessingTimer();
    } finally {
        hideActivePreviewLoading();
        isProcessing = false;
        if (pauseNativePersistence) {
            storage.endNativeOriginalBatch();
            storage.endNativeBatch();
        }
    }
}

/**
 * 保存图片（根据 ZIP 开关选择打包/逐个下载）
 * @param {string} format
 */
async function saveImages(format) {
    let nativeBatchStarted = false;
    let nativePersistencePaused = false;
    try {
        if (storage.native) {
            storage.beginNativeBatch();
            nativePersistencePaused = true;
        }
        const zipToggle = /** @type {HTMLInputElement | null} */ (document.getElementById('zip-download-toggle'));
        if (window.DesktopBridge && window.DesktopBridge.isDesktop && !zipToggle?.checked) {
            const ready = await window.DesktopBridge.beginImageSaveBatch(getTargetImageIds().length);
            if (!ready) return;
            nativeBatchStarted = true;
        }
        if (zipToggle?.checked) {
            if (window.DesktopBridge && window.DesktopBridge.isDesktop) {
                await window.DesktopBridge.saveImagesAsZip(format);
            } else {
                await saveImagesAsZip(format);
            }
        } else {
            const result = await forEachTargetImage('action.save', async (/** @type {any} */ imageData) => {
                return await saveImageInFormat(imageData, format);
            });
            if (result && result.cancelled && batchStatusEl) batchStatusEl.innerHTML = '';
        }
    } catch (error) {
        logError(t('log.batchSave'), t('log.common.failed', { msg: error.message || t('error.unknown') }));
        showTempStatus(t('toast.saveFailed'));
    } finally {
        if (nativeBatchStarted) {
            await window.DesktopBridge.endImageSaveBatch();
        }
        if (nativePersistencePaused) storage.endNativeBatch();
    }
}

/**
 * 保存图片到本地（公共函数）
 * @param {AppImageData} imageData
 * @param {string} format
 * @returns {Promise<boolean>} 用户取消原生保存对话框时返回 false
 */
async function saveImageInFormat(imageData, format) {
    const blob = await storage.getCurrent(imageData.id);
    if (!blob) throw new Error(t('error.dataMissing'));

    const targetFormat = format.toLowerCase();
    if (targetFormat === 'webp' && !(await isWebPSupported())) {
        throw new Error(t('error.webpUnsupported'));
    }
    const outputBlob = await convertImageBlob(blob, targetFormat);

    const ext = getOutputExtension(targetFormat);
    const statusSuffix = getStatusInfo(imageData.scrambleLevel).suffix;
    const fileName = `${imageData.name.replace(/\.[^/.]+$/, '').replace(/[\\/:*?"<>|]/g, '_')}_${statusSuffix}.${ext}`;
    const saved = await downloadBlob(outputBlob, fileName);
    return saved !== false;
}

// =============================================
// 选择功能函数
// =============================================

/**
 * 更新按钮文案节点；带图标按钮只改文字，避免清掉图标
 * @param {HTMLElement} btn
 * @param {string} key
 */
function setButtonI18nLabel(btn, key) {
    const label = btn.querySelector('[data-i18n]');
    if (label) {
        label.textContent = t(key);
        label.setAttribute('data-i18n', key);
    } else {
        btn.textContent = t(key);
    }
}

/**
 * 更新批量操作按钮文字：未选择时“所有”，有选择时“所选”
 */
function updateBatchActionLabels() {
    const hasSelection = selectedImages.size > 0;
    const actions = [
        ['encrypt-btn', hasSelection ? 'common.encryptSelected' : 'common.encryptAll'],
        ['decrypt-btn', hasSelection ? 'common.decryptSelected' : 'common.decryptAll'],
        ['restore-btn', hasSelection ? 'common.restoreSelected' : 'common.restoreAll']
    ];
    for (const [id, key] of actions) {
        const btn = document.getElementById(id);
        if (!btn) continue;
        setButtonI18nLabel(btn, key);
    }
}

/**
 * 更新保存按钮文字
 */
function updateSaveButtonText() {
    const key = selectedImages.size > 0 ? 'common.saveSelected' : 'common.saveAll';
    const saveButtons = [
        document.getElementById('save-format-btn'),
        document.getElementById('topbar-save-btn')
    ];

    const text = t(key);
    for (const saveBtn of saveButtons) {
        if (!saveBtn) continue;
        setButtonI18nLabel(saveBtn, key);
        saveBtn.setAttribute('data-i18n-aria', key);
        saveBtn.setAttribute('data-i18n-title', key);
        saveBtn.setAttribute('aria-label', text);
        saveBtn.setAttribute('title', text);
    }
    updateBatchActionLabels();
    updateMobileSelectionActions();
}

/**
 * 更新移动端内容头的全选 / 取消选择按钮文字
 */
function updateMobileSelectionActions() {
    const toggle = document.getElementById('mobile-select-toggle');
    if (!toggle) return;
    const key = selectedImages.size > 0 ? 'common.deselectAll' : 'common.selectAll';
    toggle.textContent = t(key);
    toggle.setAttribute('data-i18n', key);
}

/**
 * 内部函数：删除指定 ID 的图片（批量或单张）
 * @param {string[]} imageIds - 要删除的图片 ID 数组
 * @param {boolean} isBatch - 是否为批量操作
 */
async function _deleteImagesByIds(imageIds, isBatch) {
    for (const id of imageIds) {
        await storage.deleteImageData(id);
    }
    imageIds.forEach(id => cleanupImageFromUi(id, true));

    if (!isBatch) {
        updateSaveButtonText();
        updateImageCounter();
    }

    if (images.length === 0) {
        toggleEmptyState(true);
        try {
            await storage.clear();
        } finally {
            if (typeof clearAllCanvasPools === 'function') clearAllCanvasPools();
            if (typeof _workerPool !== 'undefined' && _workerPool) _workerPool.releaseSpareBuffer();
        }
    }

    updateProcessOrder();
}

/** 删除当前视图内选中的图片 */
async function deleteSelectedImages() {
    if (guardProcessing()) return;
    const idsToDelete = getSelectedVisibleImageIds();
    if (idsToDelete.length === 0) { showTempStatus(t('toast.selectToDelete')); return; }

    try {
        await _deleteImagesByIds(idsToDelete, true);
        clearSelection();
        updateImageCounter();
        logInfo(t('log.delete.label'), t('log.delete.deletedSelected', { n: idsToDelete.length }));
    } catch (error) {
        logError(t('log.delete.label'), t('log.delete.deleteError', { msg: error.message || t('error.unknown') }));
        alert(t('alert.deleteFailed', { msg: error.message || t('error.unknown') }));
    }
}

/**
 * 删除单张图片
 * @param {string} imageId
 */
async function deleteSingleImage(imageId) {
    if (guardProcessing()) return;
    const imageData = images.find(item => item.id === imageId);
    if (!imageData) { logWarn(t('log.delete.label'), t('log.common.imageNotFound', { id: imageId })); return; }

    try {
        await _deleteImagesByIds([imageId], false);
        logInfo(t('log.delete.label'), t('log.delete.deletedImage', { name: imageData.name }));
    } catch (error) {
        logError(t('log.delete.label'), t('log.delete.deleteError', { msg: error.message || t('error.unknown') }));
        alert(t('alert.deleteFailed', { msg: error.message || t('error.unknown') }));
    }
}

// =============================================
// 单张图片处理函数
// =============================================

/**
 * 处理单张图片（UI 入口，含保存）
 * @param {string} imageId
 * @param {string} operation
 */
async function processSingle(imageId, operation) {
    if (isProcessing) return;

    isProcessing = true;
    refreshWorkerPoolForThreadCount();
    if (operation !== 'save') startProcessingTimer(1, operation);

    const imageData = images.find(item => item.id === imageId);
    if (!imageData) {
        stopProcessingTimer();
        isProcessing = false;
        return;
    }

    let overlay = null;
    try {
        if (operation === 'save') {
            await saveSingleImage(imageId);
        } else {
            const item = getImageItemEl(imageId);
            if (item) overlay = showProcessingOverlay(item);

            await processSingleImage(imageData, operation);

            showTempStatus(t('toast.singleDone', { name: imageData.name }));
        }
    } catch (error) {
        logError(imageData.name, t('log.common.processFailed', { msg: error.message || t('error.unknown') }));
        showTempStatus(t('toast.singleFailed', { name: imageData.name }));
    } finally {
        overlay?.remove();
        stopProcessingTimer();
        isProcessing = false;
    }
}

/**
 * 保存单张图片到本地
 * @param {string} imageId
 */
async function saveSingleImage(imageId) {
    const imageData = images.find(item => item.id === imageId);
    if (!imageData) {
        logError(t('log.manage'), t('log.common.imageNotFound', { id: imageId }));
        return;
    }

    const formatSelect = /** @type {HTMLSelectElement} */ (document.getElementById('save-format-select'));
    const format = formatSelect.value;

    batchStatusEl.innerHTML = '<div class="loading"></div> ' + t('progress.savingSingle', { name: escapeHtml(imageData.name) });

    try {
        const saved = await saveImageInFormat(imageData, format);
        if (saved === false) {
            batchStatusEl.innerHTML = '';
        } else {
            showTempStatus(t('toast.singleSaved', { name: imageData.name }));
        }
    } catch (error) {
        logError(imageData.name, t('log.common.saveFailed', { msg: error.message || t('error.unknown') }));
        showTempStatus(t('toast.singleSaveFailed', { name: imageData.name }));
    }
}

// =============================================
// 辅助函数
// =============================================

/**
 * 格式化字节数为易读格式 (B/KB/MB/GB/TB)
 * @param {number} bytes
 */
function formatFileSize(bytes) {
    if (!bytes || bytes < 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

/**
 * 更新图片信息显示
 * @param {string} imageId - 图片 ID
 */
function updateImageInfo(imageId) {
    const imageData = images.find(item => item.id === imageId);
    if (!imageData) return;

    const cache = imageData.domCache;
    if (!cache) return;

    if (cache.sizeRow) {
        const hasSize = imageData.width > 0 && imageData.height > 0;
        const html = `<span>${hasSize ?
            `${imageData.width}×${imageData.height}` :
            '<span style="color: #999; font-style: italic;">' + t('status.unknownSize') + '</span>'}</span>`;
        // innerHTML 会重新解析节点，尺寸没变时不必重建
        if (cache.sizeRowHtml !== html) {
            cache.sizeRow.innerHTML = html;
            cache.sizeRowHtml = html;
        }
    }

    if (cache.fileSize) {
        const text = t('status.formatLine', { fmt: imageData.format || 'N/A', size: formatFileSize(imageData.size) });
        if (cache.fileSizeText !== text) {
            cache.fileSize.textContent = text;
            cache.fileSizeText = text;
        }
    }

    if (cache.statusBadge) {
        const statusInfo = getStatusInfo(imageData.scrambleLevel);
        cache.statusBadge.className = `status-badge ${statusInfo.className}`;
        cache.statusBadge.textContent = statusInfo.text;
    }

    // 操作按钮文字只在语言切换后刷新，避免每次更新都遍历按钮
    if (cache.actions && typeof I18n !== 'undefined' && cache.actionsLang !== I18n.langId) {
        const btnText = {
            encrypt: t('common.encrypt'),
            decrypt: t('common.decrypt'),
            restore: t('common.restore'),
            delete: t('common.delete'),
            save: t('common.save')
        };
        cache.actions.querySelectorAll('.action-btn').forEach(btn => {
            const op = btn.getAttribute('data-operation');
            if (btnText[op]) btn.textContent = btnText[op];
        });
        // 全部更新完成后再记账，避免中途异常留下「已刷新」的假状态
        cache.actionsLang = I18n.langId;
    }
}

/** 更新图片计数器显示 */
function updateImageCounter() {
    document.getElementById('imageCounter').textContent = t(images.length === 1 ? 'counter.totalOne' : 'counter.total', { n: images.length });
}

/**
 * 切换空状态提示的显示/隐藏
 * @param {boolean} visible
 */
function toggleEmptyState(visible) {
    const emptyState = document.getElementById('emptyState');
    if (emptyState) {
        // 必须保持 flex：用 block 会覆盖 .empty-state 的纵向居中布局，
        // 导致插图靠左、文字仍居中
        emptyState.style.display = visible ? 'flex' : 'none';
    }
}
