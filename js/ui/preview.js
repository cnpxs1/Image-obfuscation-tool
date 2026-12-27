// 图片混淆工具 — 图片预览（Viewer.js 集成 + 基础查看器降级）
/* global activeBasicViewerClose:writable -- 跨文件共享，声明在 app.js */

/**
 * Viewer.js view 事件中本模块用到的 detail 字段
 * @typedef {{ index: number, originalImage?: HTMLImageElement }} ViewerEventDetail
 */

/**
 * 基础查看器接收的最小图片信息
 * @typedef {{ id: string, blobUrl?: string, originalName: string, url?: string }} BasicViewerImage
 */

/**
 * 获取图片加载失败时的占位图资源。
 * 单文件构建会把隐藏资源节点改为内联 SVG，这里按需生成 img 可用的 data URI。
 */
function getImageBrokenSrc() {
    const asset = document.getElementById('image-broken-asset');
    if (asset instanceof HTMLImageElement) {
        return asset.src || 'img/icons/image-broken.svg';
    }
    if (asset instanceof SVGSVGElement) {
        const clone = /** @type {SVGSVGElement} */ (asset.cloneNode(true));
        clone.removeAttribute('hidden');
        clone.removeAttribute('aria-hidden');
        clone.removeAttribute('focusable');
        clone.removeAttribute('id');
        return 'data:image/svg+xml;charset=utf-8,'
            + encodeURIComponent(new XMLSerializer().serializeToString(clone));
    }
    return 'img/icons/image-broken.svg';
}

/** 是否为移动端内容区预览布局（与底栏显示条件一致） */
function isMobileViewerLayout() {
    return window.matchMedia('(max-width: 767px), (max-width: 1023px) and (max-height: 500px) and (orientation: landscape) and (pointer: coarse)').matches;
}

/** 移动端预览挂到主内容区，桌面仍挂到 body */
function getPreviewHost() {
    return isMobileViewerLayout() ? (document.getElementById('mainArea') || document.body) : document.body;
}

/**
 * 替换预览图 Blob URL，并返回旧 URL 供释放
 * @param {HTMLImageElement} img
 * @param {Blob} blob
 */
function replacePreviewImageSource(img, blob) {
    const oldUrl = img.dataset.blobUrl || (img.src.startsWith('blob:') ? img.src : '');
    const newUrl = URL.createObjectURL(blob);
    img.dataset.blobUrl = newUrl;
    img.src = newUrl;
    delete img.dataset.loadFailed;
    return oldUrl;
}

/** 移动端预览中处理完当前图片后，只刷新当前图片 */
async function refreshActivePreviewAfterChange() {
    const previewId = activePreviewImageId;
    if (!previewId || !isMobileViewerLayout() ||
        (!viewerInstance && !document.querySelector('.main-area > .basic-viewer'))) return;

    let blob;
    try {
        blob = await storage.getCurrent(previewId);
    } catch (error) {
        logWarn(t('log.category.viewer'), (error && error.message) || String(error));
        return;
    }
    if (!blob || !activePreviewImageId || !isMobileViewerLayout()) return;

    if (viewerInstance) {
        const viewer = viewerInstance;
        const index = viewer.images?.findIndex(img => img.dataset?.imageId === previewId) ?? -1;
        if (index < 0) return;
        const sourceImage = viewer.images[index];
        const oldUrl = replacePreviewImageSource(sourceImage, blob);
        const needsView = viewer.index === index && !viewer.viewed;
        // 官方 update(): 检测到原图 src 变化后只刷新对应索引
        try {
            viewer.update();
            if (needsView) viewer.view(index);
        } catch (error) {
            URL.revokeObjectURL(sourceImage.dataset.blobUrl);
            sourceImage.dataset.blobUrl = oldUrl;
            sourceImage.src = oldUrl;
            logWarn(t('log.category.viewer'), (error && error.message) || String(error));
            return;
        }
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        return;
    }

    if (activePreviewImageId !== previewId) return;
    const basicImage = /** @type {HTMLImageElement | null} */ (document.querySelector('.main-area > .basic-viewer img'));
    if (!basicImage) return;
    const oldUrl = replacePreviewImageSource(basicImage, blob);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
}

/** 在移动端查看器上显示操作加载圈 */
function showActivePreviewLoading() {
    if (!activePreviewImageId || !isMobileViewerLayout()) return;
    const root = document.querySelector('.main-area > .viewer-container.viewer-content-area, .main-area > .basic-viewer');
    if (!root) return;
    hideActivePreviewLoading();
    syncViewerLoadingCenter();
    const overlay = document.createElement('div');
    overlay.className = 'preview-loading-overlay';
    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-label', t('view.loading'));
    overlay.innerHTML = '<div class="loading" aria-hidden="true"></div>';
    root.appendChild(overlay);
}

/** 隐藏当前查看器上的操作加载圈 */
function hideActivePreviewLoading() {
    document.querySelectorAll('.preview-loading-overlay').forEach(el => el.remove());
}

/** 同步 ViewerJS 加载环中心与工具栏图标缩放 */
function syncViewerLoadingCenter() {
    const root = /** @type {HTMLElement | null} */ (document.querySelector('.main-area > .viewer-container.viewer-content-area'));
    const toolbar = root?.querySelector('.viewer-toolbar');
    if (!toolbar) return;
    const bottomInset = Math.max(0, root.getBoundingClientRect().bottom - toolbar.getBoundingClientRect().top);
    root.style.setProperty('--viewer-loading-bottom', `${bottomInset}px`);
    root.style.setProperty('--viewer-loading-shift', `${bottomInset / 2}px`);
    const action = toolbar.querySelector('ul > li:not(.viewer-large)');
    if (action) root.style.setProperty('--viewer-action-scale', String(action.getBoundingClientRect().width / 24));
}

    // getViewerLoadPromise 已在 js/lib/cdn.js 中定义，此处直接使用
    // 基础图片查看器 - 当所有Viewer.js 资源都失效时的兜底方案
    /**
     * @param {BasicViewerImage} imageData
     */
    function showBasicViewer(imageData) {
        logLog(t('log.msg.basicViewerStarted'));

        // 彻底清理可能存在的旧实例（释放事件监听器 + Blob URL + overflow 状态）
        if (activeBasicViewerClose) {
            activeBasicViewerClose();
            activeBasicViewerClose = null;
        }

        // ========== 创建 DOM 元素 ==========

        const contentLayout = isMobileViewerLayout();
        const previewId = imageData.id || activePreviewImageId;
        if (contentLayout && previewId) activePreviewImageId = previewId;

        const viewerContainer = document.createElement('div');
        viewerContainer.className = 'basic-viewer';
        viewerContainer.setAttribute('data-basic-viewer', 'true');
        viewerContainer.style.cssText = contentLayout ? `
            position: absolute; inset: 0; width: 100%; height: 100%;
            background: var(--overlay); display: flex; align-items: center;
            justify-content: center; z-index: 60; cursor: zoom-out; overflow: hidden;
            -webkit-backdrop-filter: blur(16px) saturate(1.1);
            backdrop-filter: blur(16px) saturate(1.1);
            opacity: 0; transition: opacity 0.2s ease;
        ` : `
            position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
            background: rgba(0, 0, 0, 0.9); display: flex; align-items: center;
            justify-content: center; z-index: 10000; cursor: zoom-out;
            opacity: 0; transition: opacity 0.2s ease;
        `;

        const img = document.createElement('img');
        img.draggable = false;
        img.src = imageData.blobUrl || imageData.url;
        img.alt = escapeHtml(imageData.originalName);
        img.style.cssText = `
            display: block; max-width: calc(${contentLayout ? '100%' : '100vw'} - 50px);
            max-height: calc(${contentLayout ? '100%' : '100vh'} - 50px);
            object-fit: contain; opacity: 0; transition: opacity 0.2s ease;
            -webkit-user-drag: none; user-select: none;
        `;
        img.addEventListener('dragstart', (e) => e.preventDefault());

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'basic-viewer-close';
        const closeIcon = createIconElement('close');
        closeBtn.appendChild(closeIcon);
        closeBtn.tabIndex = 0;
        closeBtn.setAttribute('aria-label', t('common.close'));
        closeBtn.style.cssText = `
            position: absolute; right: 20px; top: 20px; width: 40px; height: 40px;
            border: none; border-radius: 50%;
            cursor: pointer; transition: background-color 0.15s, opacity 0.2s ease;
            display: flex; align-items: center; justify-content: center; z-index: 10001;
            opacity: 0;
        `;

        // 组装 DOM
        viewerContainer.appendChild(img);
        viewerContainer.appendChild(closeBtn);

        // ========== 关闭逻辑（统一定义在前） ==========

        const handleCloseClick = (/** @type {MouseEvent} */ e) => {
            e.stopPropagation();
            e.preventDefault();
            closeBasicViewer();
        };

        const handleCloseKey = (/** @type {KeyboardEvent} */ e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                closeBasicViewer();
            }
        };

        const handleEscapeKey = (/** @type {KeyboardEvent} */ e) => {
            if (e.key === 'Escape') {
                closeBasicViewer();
            }
        };

        const handleImageStopPropagation = (/** @type {Event} */ e) => e.stopPropagation();

        function closeBasicViewer() {
            // 防止重复关闭
            if (/** @type {any} */ (closeBasicViewer)._called) return;
            /** @type {any} */ (closeBasicViewer)._called = true;
            if (previewId && activePreviewImageId === previewId) activePreviewImageId = null;

            // 移除按钮事件
            closeBtn.removeEventListener('click', handleCloseClick);
            closeBtn.removeEventListener('keydown', handleCloseKey);

            // 移除全局键盘事件
            document.removeEventListener('keydown', handleEscapeKey);

            // 淡出动画，完成后移除 DOM 并释放资源
            viewerContainer.style.opacity = '0';

            let cleaned = false;
            const finalize = () => {
                if (cleaned) return;
                cleaned = true;
                viewerContainer.removeEventListener('transitionend', finalize);
                if (viewerContainer.parentNode) {
                    viewerContainer.parentNode.removeChild(viewerContainer);
                }
                img.onload = null;
                img.onerror = null;
                img.onclick = null;
                if (img.src && img.src.startsWith('blob:')) {
                    try {
                        URL.revokeObjectURL(img.src);
                        logLog(t('log.msg.releasedBlobUrl'));
                    } catch (error) {
                        logWarn(t('log.category.basicViewer'), t('log.msg.releaseBlobUrlFailed', { msg: error.message || error }));
                    }
                }
                document.body.style.overflow = '';
                if (activeBasicViewerClose === closeBasicViewer) {
                    activeBasicViewerClose = null;
                }
                logLog(t('log.msg.basicViewerClosed'));
            };

            viewerContainer.addEventListener('transitionend', finalize);

            // fallback: 若 transitionend 未触发，400ms 后强制清理
            setTimeout(finalize, 400);
        }

        // 注册当前实例的关闭函数，供后续新实例接管时彻底清理
        activeBasicViewerClose = closeBasicViewer;

        // ========== 绑定事件 ==========

        closeBtn.addEventListener('click', handleCloseClick);
        closeBtn.addEventListener('keydown', handleCloseKey);
        document.addEventListener('keydown', handleEscapeKey);

        viewerContainer.onclick = closeBasicViewer;
        img.onclick = handleImageStopPropagation;

        // ========== 图片加载回调 ==========

        img.onload = () => {
            if (img.dataset.loadFailed === 'true') return;
            logLog(t('log.msg.basicViewerImageLoaded'));
        };

        img.onerror = () => {
            logError(t('log.category.basicViewer'), t('log.msg.basicViewerImageFailed'));
            img.onerror = null;
            img.dataset.loadFailed = 'true';
            if (img.src && img.src.startsWith('blob:')) {
                try { URL.revokeObjectURL(img.src); } catch (e) { /* 忽略 */ }
            }
            img.src = getImageBrokenSrc();
        };

        // ========== 展示 ==========

        document.body.style.overflow = 'hidden';
        getPreviewHost().appendChild(viewerContainer);

        // 背景蒙版先淡入，图片内容和关闭按钮延迟 250ms 后淡入
        requestAnimationFrame(() => {
            viewerContainer.style.opacity = '1';
            setTimeout(() => {
                img.style.opacity = '1';
                closeBtn.style.opacity = '1';
            }, 250);
        });

        logLog(t('log.msg.basicViewerReady'));
    }

    // ==================== Viewer.js 集成 ====================

    /**
     * 为单张图片打开基础查看器（无需构建全部图片元素）
     * @param {AppImageData} imageData
     * @param {number} token
     */
    async function openBasicViewer(imageData, token) {
        if (isPreviewStale(token)) return;
        logLog(t('log.msg.enableBasicViewer'));
        try {
            const blob = await storage.getCurrent(imageData.id);
            if (blob && !isPreviewStale(token)) {
                const url = URL.createObjectURL(blob);
                showBasicViewer({ id: imageData.id, blobUrl: url, originalName: imageData.name });
            } else if (!blob) {
                logError(t('log.category.viewer'), t('log.msg.getImageDataFailed', { id: imageData.id }));
            }
        } catch (error) {
            if (!isPreviewStale(token)) {
                logError(t('log.category.viewer'), t('log.msg.getBlobFailed', { msg: error.message || error }));
            }
        }
    }

    /**
     * @param {string} imageId
     */
    async function showPreview(imageId) {
        const imageData = images.find(item => item.id === imageId);
        if (!imageData) {
            logWarn(t('log.category.viewer'), t('log.msg.viewerNotFound', { id: imageId }));
            return;
        }

        // 1. 彻底清理所有残留预览容器和实例（含 Blob URL）
        const existingContainers = document.querySelectorAll('.image-gallery-container');
        existingContainers.forEach(container => {
            revokeBlobUrls(container);
            if (container.parentNode) container.parentNode.removeChild(container);
        });
        cleanupExistingViewer();
        if (activeBasicViewerClose) {
            activeBasicViewerClose();
            activeBasicViewerClose = null;
        }

        // 2. 递增令牌，使旧未完成的调用失效
        const token = ++previewNonce;
        activePreviewImageId = isMobileViewerLayout() ? imageId : null;

        // 3. 若关闭 Viewer.js 开关，跳过创建全部图片元素，直接用基础查看器
        if (!useViewerJs) {
            await openBasicViewer(imageData, token);
            return;
        }

        // 4. 等待 Viewer 资源加载（失败时降级到基础查看器）
        try {
            await getViewerLoadPromise();
        } catch (err) {
            logError(t('log.category.viewer'), t('log.msg.viewerResourceLoadFailed', { msg: err.message || err }));
        }

        if (isPreviewStale(token)) return;

        // 5. Viewer.js 不可用，降级到基础查看器（跳过创建全部图片元素）
        if (!window.Viewer) {
            logError(t('log.category.viewer'), t('log.msg.viewerUnavailable'));
            await openBasicViewer(imageData, token);
            return;
        }

        // 6. Viewer.js 可用，创建画廊容器（含全部图片元素）并初始化
        let galleryContainer;
        try {
            galleryContainer = await buildGallery();
        } catch (createError) {
            if (isPreviewStale(token)) return;
            logError(t('log.category.viewer'), t('log.msg.galleryCreateFailed', { msg: createError.message || createError }));
            await openBasicViewer(imageData, token);
            return;
        }

        try {
            if (isPreviewStale(token)) {
                destroyViewer(galleryContainer);
                return;
            }
            await initViewer(imageData, galleryContainer, imageId, token);
        } catch (error) {
            if (isPreviewStale(token)) {
                destroyViewer(galleryContainer);
                return;
            }
            logError(t('log.category.viewer'), t('log.msg.viewerInitFailed', { msg: error.message || error }));
            await fallbackViewer(galleryContainer, imageData, token);
        }
    }

    /**
     * 取消之前的预览操作
     * 防止多个预览实例同时存在造成内存泄漏
     */
    /**
     * 清理已存在的 viewer 实例
     */
    function cleanupExistingViewer() {
        // 统一销毁 viewer 实例
        if (viewerInstance) {
            try {
                viewerInstance.destroy();
                logLog(t('log.msg.destroyedOldViewer'));
            } catch (error) {
                logWarn(t('log.category.viewer'), t('log.msg.destroyViewerFailed', { msg: error.message || error }));
            }
            viewerInstance = null;
        }
        // 复用 destroyViewer 清理所有残留容器
        document.querySelectorAll('.image-gallery-container').forEach(container => {
            destroyViewer(/** @type {GalleryContainer} */ (container), true);
        });
    }

    /**
     * @typedef {HTMLElement & {_loadPromises?: Promise<any>, _cleanedUp?: boolean, _timeoutIds?: Array<number>}} GalleryContainer
     */

    /**
     * 创建图片画廊容器
     * @returns {Promise<GalleryContainer>} 容器元素
     */
    async function buildGallery() {
        const container = /** @type {GalleryContainer} */ (document.createElement('div'));
        container.className = 'image-gallery-container';
        container.style.cssText = `
            display: none;
            position: fixed;
            top: 0;
            left: 0;
            width: 0;
            height: 0;
            overflow: hidden;
        `;

        // 存储所有超时 ID，以便取消预览时统一清除
        const timeoutIds = [];
        container._timeoutIds = timeoutIds;

        const PLACEHOLDER_SRC = getImageBrokenSrc();

        /**
         * 图片超时或加载失败时的统一收尾：释放 Blob URL 并切换占位图
         * @param {HTMLImageElement} img
         */
        function markImageLoadFailed(img) {
            releaseImgBlob(img);
            img.onerror = null;
            img.dataset.loadFailed = 'true';
            img.src = PLACEHOLDER_SRC;
        }

        // 预先创建所有图片元素，按顺序同步添加到 DOM，然后等待它们加载完成
        const imgElements = new Array(images.length); // 预分配数组
        logLog(t('log.msg.creatingImageElements', { n: images.length }));

        const loadPromises = images.map((imageData, index) => {
            return new Promise((resolve) => {
                // 对 storage.get 添加超时，防止存储层永久 pending
                const storagePromise = storage.getCurrent(imageData.id);
                let storageTimerId;
                const timeoutPromise = new Promise((_, reject) => {
                    storageTimerId = setTimeout(() => reject(new Error(t('log.msg.storageReadTimeout'))), 8000);
                });
                timeoutIds.push(storageTimerId);
                Promise.race([storagePromise, timeoutPromise]).then(blob => {
                    clearTimeout(storageTimerId);
                    if (!blob) throw new Error(t('log.msg.imageDataMissing', { name: imageData.name }));

                    const blobUrl = URL.createObjectURL(blob);
                    const img = document.createElement('img');
                    img.src = blobUrl;
                    img.alt = escapeHtml(imageData.name) || t('log.msg.imageAlt', { n: index + 1 });
                    img.dataset.imageId = imageData.id;
                    img.dataset.index = index.toString();
                    img.dataset.blobUrl = blobUrl;
                    img.loading = 'eager';
                    img.decoding = 'async';

                    // 保存引用到数组（保持顺序）- 在创建 img 后立即同步赋值
                    imgElements[index] = img;
                    logLog(t('log.msg.imageElementCreated', { idx: index, name: imageData.name }));

                    // 动态超时：按 blob 大小估算，每 MB 给 3 秒，最少 8 秒，最多 60 秒
                    const blobSizeMB = (blob?.size || 0) / (1024 * 1024);
                    const dynTimeout = Math.max(8000, Math.min(60000, blobSizeMB * 3000));
                    const timeoutId = setTimeout(() => {
                        logError(imageData.name, t('log.msg.imageLoadTimeout', { n: (dynTimeout / 1000).toFixed(0) }));
                        markImageLoadFailed(img);
                        resolve(img);
                    }, dynTimeout);
                    timeoutIds.push(timeoutId);

                    img.onload = () => {
                        clearTimeout(timeoutId);
                        logLog(t('log.msg.imageLoaded', { name: img.alt, w: img.naturalWidth, h: img.naturalHeight }));
                        resolve(img);
                    };

                    img.onerror = () => {
                        clearTimeout(timeoutId);
                        logError(imageData.name, t('log.msg.imageLoadFailed'));
                        markImageLoadFailed(img);
                        resolve(img);
                    };
                }).catch((err) => {
                    clearTimeout(storageTimerId);
                    // 捕获 storage.get 失败或 then 中抛出的异常，防止 Promise 永久 pending
                    logError(imageData.name, t('log.msg.imageGetException', { msg: err?.message || err }));
                    const img = document.createElement('img');
                    img.src = PLACEHOLDER_SRC;
                    img.dataset.loadFailed = 'true';
                    img.alt = escapeHtml(imageData.name) || t('log.msg.imageAlt', { n: index + 1 });
                    img.dataset.imageId = imageData.id;
                    img.dataset.index = index.toString();
                    imgElements[index] = img;
                    resolve(img);
                });
            });
        });

        // 等待所有图片元素创建完成后再添加到 DOM
        await Promise.allSettled(loadPromises);

        logLog(t('log.msg.imageElementsReady', { total: imgElements.length, assigned: imgElements.filter(x => x).length }));

        // 按顺序将所有图片添加到容器（保证 DOM 顺序与 images 数组一致）
        imgElements.forEach((img, index) => {
            if (img) {
                container.appendChild(img);
            } else {
                logWarn(t('log.category.viewer'), t('log.msg.imageElementMissing', { idx: index }));
            }
        });

        logLog(t('log.msg.imageElementsAppended', { total: imgElements.length, added: container.children.length }));

        // 存储加载 Promise 到容器
        container._loadPromises = Promise.allSettled(loadPromises);

        getPreviewHost().appendChild(container);
        return container;
    }

    /**
     * 按照最佳实践初始化 Viewer.js
     * @param {AppImageData} imageData - 图片数据
     * @param {HTMLElement & {_loadPromises?: Promise<any>}} container - 容器元素
     * @param {string} targetImageId - 目标图片 ID
     * @param {number} token - 并发控制令牌
     */
    async function initViewer(imageData, container, targetImageId, token) {
        // 最终检查是否被新调用取代
        if (isPreviewStale(token)) {
            logLog(t('log.msg.previewSuperseded'));
            destroyViewer(container);
            return;
        }

        try {
            // 等待所有图片至少尝试加载完成
            if (container._loadPromises) {
                logLog(t('log.msg.waitingImages'));
                await container._loadPromises;
                logLog(t('log.msg.allImagesLoaded'));
            }

            // 额外等待一小段时间，确保 DOM 渲染完成
            await new Promise(resolve => setTimeout(resolve, 100));

            // @ts-ignore - Viewer.js 是动态加载的，忽略类型检查
            const ViewerConstructor = window.Viewer;
            const contentLayout = isMobileViewerLayout();
            const syncActivePreviewImage = (/** @type {ViewerEventDetail} */ detail) => {
                if (!contentLayout) return;
                const viewerImages = viewerInstance && viewerInstance.images;
                const viewedImage = viewerImages && viewerImages[detail.index];
                const currentId = detail.originalImage?.dataset?.imageId ||
                    viewedImage?.dataset?.imageId;
                if (currentId) activePreviewImageId = currentId;
                syncViewerLoadingCenter();
            };

            viewerInstance = new ViewerConstructor(container, {
                // 基础配置
                inline: false,
                className: contentLayout ? 'viewer-content-area' : '',
                container: getPreviewHost(),
                zIndex: contentLayout ? 60 : 2015,
                backdrop: true,
                loading: true,

                // 导航和交互
                keyboard: true,
                focus: true,
                loop: true,

                // UI组件
                button: true,
                navbar: true,
                toolbar: TOOLBAR_CONFIG,
                title: false,

                // 行为配置
                movable: true,
                zoomable: true,
                rotatable: true,
                scalable: true,
                transition: false,   // 关闭动画
                fullscreen: true,
                preload: true,       // 预加载相邻图片，提升批量预览切换速度

                // 生命周期事件
                ready() {
                    logLog(t('log.msg.viewerReady'));
                },

                shown() {
                    // 统计加载成功和失败的图片
                    const viewerImages = container.querySelectorAll('img');
                    let loadedCount = 0;
                    let failedImages = [];

                    viewerImages.forEach((img, idx) => {
                        if (!img.dataset.loadFailed && img.complete && img.naturalWidth > 0) {
                            loadedCount++;
                        } else {
                            failedImages.push(idx + 1);
                        }
                    });

                    if (failedImages.length === 0) {
                        logLog(t('log.msg.loadedImages', { n: loadedCount }));
                    } else {
                        logLog(t('log.msg.loadedImagesPartial', { n: loadedCount, ids: failedImages.join('、') }));
                    }
                },

                /**
                 * @param {CustomEvent<ViewerEventDetail>} event
                 */
                view(event) {
                    // view 在切图开始时同步触发；detail.image 是克隆节点，原始图从 originalImage 取
                    syncActivePreviewImage(event.detail);
                },

                /**
                 * @param {CustomEvent} event
                 */
                viewed(event) {
                    const { detail } = event;
                    const currentImage = detail.image;
                    const currentIndex = detail.index;
                    logLog(t('log.msg.viewingImage', { alt: currentImage.alt || t('log.msg.unknown'), idx: currentIndex }));

                    // 每次切换图片时检查加载状态
                    if (!currentImage.complete || currentImage.naturalWidth === 0) {
                        logWarn(t('log.category.viewer'), t('log.msg.currentImageNotLoaded'));
                    }
                },

                hide() {
                    logLog(t('log.msg.viewerHide'));
                },

                hidden() {
                    logLog(t('log.msg.viewerHidden'));
                    destroyViewer(container);
                },

                play() {
                    logLog(t('log.msg.fullscreen'));
                }
            });

            // 显示查看器
            viewerInstance.show();

            // 延迟一小段时间确保 DOM 完全渲染
            await new Promise(resolve => setTimeout(resolve, 50));

            // 定位到目标图片 - 通过 data-imageId 属性查找 DOM 中的实际位置
            // 检查 Viewer 实例是否仍然有效（用户可能在延时期间快速关闭了查看器）
            if (!viewerInstance) {
                logLog(t('log.msg.viewerDestroyedSkipLocate'));
                return;
            }

            const targetImg = container.querySelector(`img[data-image-id="${targetImageId}"]`);
            if (targetImg) {
                const domIndex = Array.from(container.children).indexOf(targetImg);
                logLog(t('log.msg.containerImageCount', { n: container.children.length }));
                logLog(t('log.msg.targetImageFound', { idx: domIndex }));
                viewerInstance.view(domIndex);
            } else {
                // 详细调试信息
                logError(t('log.category.viewer'), t('log.msg.targetImageNotFound', { id: targetImageId }));
                logLog(t('log.msg.containerImagesHeader'));
                Array.from(container.children).forEach((child, idx) => {
                    const img = /** @type {HTMLImageElement} */ (child);
                    const imageId = img.dataset?.imageId || t('log.msg.noId');
                    logLog(`[${idx}] ID: ${imageId}, Alt: ${img.alt}`);
                });

                // 尝试使用 Viewer.js 的 images 数组访问（Viewer.js 1.x 使用 images 而非 list）
                if (viewerInstance && viewerInstance.images) {
                    logLog(t('log.msg.viewerImagesCount', { n: viewerInstance.images.length }));
                    viewerInstance.images.forEach((img, idx) => {
                        const imageId = img.dataset?.imageId || t('log.msg.noId');
                        logLog(`[${idx}] ID: ${imageId}, Alt: ${img.alt}`);
                    });

                    // 尝试在 Viewer.js 的 images 中查找
                    const foundIndex = viewerInstance.images.findIndex(img => img.dataset?.imageId === targetImageId);
                    if (foundIndex >= 0) {
                        logLog(t('log.msg.targetImageFoundViewer', { idx: foundIndex }));
                        viewerInstance.view(foundIndex);
                    }
                }
            }

        } catch (error) {
            logError(t('log.category.viewer'), t('log.msg.viewerInitError', { msg: error.message || error }));
            await fallbackViewer(container, imageData, token);
        }
    }

    /** Viewer.js 工具栏配置 */
    const TOOLBAR_CONFIG = {
        zoomIn: 1, zoomOut: 1, oneToOne: 1, reset: 1, prev: 1,
        play: { show: 1, size: 'large' }, next: 1,
        rotateLeft: 1, rotateRight: 1, flipHorizontal: 1, flipVertical: 1
    };

    /**
     * 处理 Viewer.js 初始化失败的情况
     * @param {HTMLElement} container - 容器元素
     * @param {AppImageData} imageData - 图片数据
     * @param {number} token - 并发控制令牌
     */
    async function fallbackViewer(container, imageData, token) {
        destroyViewer(container);
        if (!isPreviewStale(token)) {
            logLog(t('log.msg.fallbackBasicViewer'));
            await openBasicViewer(imageData, token);
        }
    }

    /**
     * 清理 Viewer.js 相关资源
     * @param {GalleryContainer} container - 容器元素
     * @param {boolean} [skipViewerDestroy=false] - 跳过 Viewer 实例销毁（批量清理时由调用方统一销毁）
     */
    function destroyViewer(container, skipViewerDestroy = false) {
        // 重入防护：destroy() 可能触发 hidden 回调导致递归调用
        if (container && container._cleanedUp) return;
        if (container) container._cleanedUp = true;

        if (!skipViewerDestroy && viewerInstance) {
            try {
                viewerInstance.destroy();
            } catch (e) {
                logWarn(t('log.category.viewer'), t('log.msg.viewerDestroyError', { msg: e.message || e }));
            }
            viewerInstance = null;
        }
        if (container && container.parentNode) {
            // 清除所有图片加载超时定时器
            if (container._timeoutIds) {
                container._timeoutIds.forEach(id => clearTimeout(id));
                container._timeoutIds = null;
            }
            // 释放所有临时 blob URL
            revokeBlobUrls(container);
            container.parentNode.removeChild(container);
        }
        activePreviewImageId = null;
        logLog(t('log.msg.viewerResourcesCleaned'));
    }

    /**
     * 窗口大小改变时的防抖处理
     * 避免频繁调用 update 导致性能问题
     */
    let resizeDebounceTimer = null;
    /**
     * 响应窗口大小变化，更新 UI 元素状态
     */
    function handleWindowResize() {
        // 清除之前的定时器
        if (resizeDebounceTimer) {
            clearTimeout(resizeDebounceTimer);
        }

        // 防抖延迟 150ms
        resizeDebounceTimer = setTimeout(() => {
            if (viewerInstance && viewerInstance.update) {
                try {
                    viewerInstance.update();
                    syncViewerLoadingCenter();
                    logLog(t('log.msg.windowResized'));
                } catch (_) { /* viewer 可能在定时器触发前已销毁 */ }
            }
        }, 150);
    }
