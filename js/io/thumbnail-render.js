// 图片混淆工具 — 图片加载与缩略图生成
// =============================================
// 图片加载与缩略图
// =============================================

    /**
     * 创建 ImageBitmap 并自动管理生命周期（消除重复的 createImageBitmap + finally close 模式）
     * @param {Blob} blob - 图片 Blob
     * @param {(bitmap: ImageBitmap) => Promise<any>} callback
     * @returns {Promise<any>} callback 的返回值
     */
    async function withImageBitmap(blob, callback) {
        const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none' });
        try {
            return await callback(bitmap);
        } finally {
            bitmap.close();
        }
    }

    /**
     * 从 Blob 绘制缩略图到画布，封装 withImageBitmap + getThumbnailSize + drawThumbnail 标准流程
     * @param {HTMLCanvasElement} canvas
     * @param {Blob} blob
     * @param {HTMLElement} container
     */
    async function drawThumbnailFromBlob(canvas, blob, container) {
        await withImageBitmap(blob, async (bitmap) => {
            const { width, height } = getThumbnailSize(container, bitmap.width, bitmap.height);
            drawThumbnail(canvas, bitmap, width, height);
        });
    }

    // 缩略图绘制：智能缓存 + WebP 0.8 优先 + JPEG 0.9 兼容
    /**
     * @param {HTMLElement} thumbnailContainer
     * @param {AppImageData} imageData
     */
    async function createAndDrawThumbnail(thumbnailContainer, imageData) {
        const canvas = document.createElement('canvas');
        canvas.className = 'thumbnail-canvas';
        canvas.style.cssText = 'display:block;max-width:100%;max-height:100%';

        try {
            const metrics = getThumbnailMetrics(thumbnailContainer);

            // 1. 优先使用已缓存的缩略图
            let thumbBlob = await storage.get(`thumb_${imageData.id}`);

            if (!thumbBlob) {
                // 2. 缓存未命中：从原图生成缩略图
                const fullBlob = await storage.getCurrent(imageData.id);
                if (!fullBlob) return canvas;

                thumbBlob = await withImageBitmap(fullBlob, async (bitmap) => {
                    // 缓存统一按 CSS×DPR 生成，与 updateThumbnail / prefetchThumbnailCache 保持一致
                    const blob = await generateThumbnailBlob(
                        bitmap, metrics.width * metrics.dpr, metrics.height * metrics.dpr
                    );
                    // 首屏直接用原图绘制显示画布，不经过有损压缩的缓存
                    const size = getThumbnailSize(thumbnailContainer, bitmap.width, bitmap.height);
                    drawThumbnail(canvas, bitmap, size.width, size.height);
                    return blob;
                });

                // 3. 写入缓存并记录布局键
                await saveThumbCache(imageData.id, thumbBlob, metrics.key);
            } else {
                // 4. 缓存命中：用压缩缩略图绘制（跳过原图解码）
                await drawThumbnailFromBlob(canvas, thumbBlob, thumbnailContainer);
            }
        } catch (e) {
            // 单张缩略图失败只影响当前占位图，避免批量渲染时刷屏
            logDebug(t('log.thumbnail.label'), t('log.thumbnail.drawFailed', { msg: e.message }));
            // 即使失败，若 Canvas 已有内容也会返回
        }

        return canvas;
    }

    /** 可见缩略图正在加载时，先暂停后台预取，避免同时解码抢占主线程 */
    function isLazyLoaderBusy() {
        return typeof imageLazyLoader !== 'undefined' && !!imageLazyLoader &&
            (imageLazyLoader.loading.size > 0 || imageLazyLoader.draining ||
                imageLazyLoader.pendingSet.size > 0);
    }

    /**
     * 空闲时间不足时不做重解码，留到下一次空闲再继续
     * @param {IdleDeadline} [deadline]
     * @param {number} [minMs]
     */
    function hasPrefetchBudget(deadline, minMs) {
        if (!deadline) return true;
        if (deadline.didTimeout) return false;
        return deadline.timeRemaining() > (minMs || 4);
    }

    /**
     * 后台预生成缩略图缓存（不创建 DOM Canvas，仅写缓存）
     * 上传时调用，确保滚动展示时直接命中缓存，避免解码原图造成卡顿
     * @param {AppImageData} imageData - 图片数据对象
     * @param {IdleDeadline} [deadline] 当前空闲回调的预算
     * @returns {Promise<boolean>} false 表示已让位或空闲不足，需要稍后重试
     */
    async function prefetchThumbnailCache(imageData, deadline) {
        // 列表模式只显示占位符，无需预生成；且此时量到的 60×60 会在切回网格时被丢弃。
        // 跳过也避免了「删除旧缓存 → 重建」之间插入一次列表尺寸写入的竞态
        if (typeof currentViewMode === 'string' && currentViewMode === 'list') return true;
        // 批处理进行中不做后台缩略图预取，避免整图解码与图片 Worker 争用 CPU/内存
        if (typeof isProcessing !== 'undefined' && isProcessing) return false;
        if (isLazyLoaderBusy()) return false;
        if (!hasPrefetchBudget(deadline)) return false;

        const existing = await storage.get(`thumb_${imageData.id}`);
        if (existing) return true;
        if (isLazyLoaderBusy()) return false;
        if (!hasPrefetchBudget(deadline)) return false;

        try {
            const fullBlob = await storage.getCurrent(imageData.id);
            if (!fullBlob) return true;
            if (currentViewMode === 'list') return true;
            if (isLazyLoaderBusy()) return false;
            if (!hasPrefetchBudget(deadline)) return false;

            // 自适应：测量实际缩略图容器尺寸，而非硬编码固定值
            const { metrics, maxWidth, maxHeight } = getThumbnailTarget(imageData.id);

            const thumbBlob = await withImageBitmap(fullBlob, bitmap =>
                generateThumbnailBlob(bitmap, maxWidth, maxHeight)
            );
            await saveThumbCache(imageData.id, thumbBlob, metrics.key);
            return true;
        } catch (e) {
            // 预缓存失败不阻塞主流程，滚动时会走正常的缓存未命中路径
            return true;
        }
    }

    /** 后台预缓存队列：同一时刻只做一张，可见缩略图忙碌时让位 */
    let prefetchQueue = [];
    let prefetchQueuedIds = new Set();
    let prefetchRunning = false;
    let prefetchIdlePending = false;

    /**
     * @param {number} [delay]
     */
    function schedulePrefetchIdle(delay) {
        if (prefetchIdlePending) return;
        prefetchIdlePending = true;
        const run = (/** @type {any} */ deadline) => {
            prefetchIdlePending = false;
            void runNextPrefetch(deadline);
        };
        if (typeof requestIdleCallback !== 'function') {
            setTimeout(run, delay || 100);
            return;
        }
        const request = () => requestIdleCallback(run, { timeout: 1000 });
        // 预算不足或忙时先让出一轮，避免在同一个 idle deadline 内递归重排
        if (delay) setTimeout(request, delay);
        else request();
    }

    /**
     * @param {IdleDeadline} deadline
     */
    async function runNextPrefetch(deadline) {
        if (prefetchRunning || prefetchQueue.length === 0) return;
        // 批处理进行中暂停后台缩略图预取，让 CPU/内存让给真正的图片处理；结束后再继续
        if (isLazyLoaderBusy() ||
            (typeof isProcessing !== 'undefined' && isProcessing) ||
            !hasPrefetchBudget(deadline)) {
            schedulePrefetchIdle(16);
            return;
        }
        const imageData = prefetchQueue.shift();
        prefetchQueuedIds.delete(imageData.id);
        prefetchRunning = true;
        let finished = true;
        try {
            finished = await prefetchThumbnailCache(imageData, deadline) !== false;
        } catch (e) {
            finished = true;
        } finally {
            prefetchRunning = false;
        }
        if (!finished) {
            prefetchQueue.unshift(imageData);
            prefetchQueuedIds.add(imageData.id);
        }
        if (prefetchQueue.length > 0) schedulePrefetchIdle(16);
    }

    /**
     * 调度后台缩略图预缓存（使用 requestIdleCallback 避免阻塞主线程）
     * @param {AppImageData} imageData - 图片数据对象
     */
    function schedulePrefetch(imageData) {
        if (!imageData || !imageData.id || currentViewMode === 'list' || prefetchQueuedIds.has(imageData.id)) return;
        prefetchQueuedIds.add(imageData.id);
        prefetchQueue.push(imageData);
        schedulePrefetchIdle();
    }

    // 缩略图容器尺寸缓存
    // 批量处理时每张图都量一次 getBoundingClientRect 会强制回流；同一布局下网格/列表
    // 的单元格尺寸一致，量一次即可。缓存键 = 视图模式 + devicePixelRatio，
    // 因此切换视图、浏览器缩放、跨屏拖动都会自动失效，不依赖调用方记得手动清理。
    let thumbnailMetrics = null;

    /**
     * 布局键：视图模式（以图片项自身的 class 为准）+ 当前 DPR
     * @param {HTMLElement} container
     */
    function thumbnailLayoutKey(container) {
        const item = container && typeof container.closest === 'function' ? container.closest('.image-item') : null;
        const mode = item
            ? (item.classList.contains('list-view') ? 'list' : 'grid')
            : (typeof currentViewMode === 'string' ? currentViewMode : 'grid');
        return mode + '@' + (window.devicePixelRatio || 1);
    }

    function invalidateThumbnailMetrics() {
        thumbnailMetrics = null;
    }

    /**
     * 取得缩略图容器尺寸（必要时测量）。元素不可测量（未渲染/隐藏）时只返回兜底值，不写缓存。
     * @param {HTMLElement} [container] - 缩略图容器
     * @returns {{key: string, width: number, height: number, dpr: number}}
     */
    function getThumbnailMetrics(container) {
        const key = thumbnailLayoutKey(container);
        if (thumbnailMetrics && thumbnailMetrics.key === key) return thumbnailMetrics;

        const rect = container && typeof container.getBoundingClientRect === 'function'
            ? container.getBoundingClientRect()
            : null;
        const metrics = {
            key: key,
            width: (rect && rect.width) || 250,
            height: (rect && rect.height) || 150,
            dpr: window.devicePixelRatio || 1,
        };
        // 元素尚未渲染时量不到真实尺寸，只当次兜底，不做缓存
        if (rect && rect.width > 0 && rect.height > 0) thumbnailMetrics = metrics;
        return metrics;
    }

    window.addEventListener('resize', invalidateThumbnailMetrics);

    /**
     * 取得缩略图容器及目标缓存尺寸（CSS 尺寸 × DPR）
     * @param {string} imageId
     * @returns {{ container: HTMLElement | null, metrics: { key: string, width: number, height: number, dpr: number }, maxWidth: number, maxHeight: number }}
     */
    function getThumbnailTarget(imageId) {
        const item = getImageItemEl(imageId);
        const container = /** @type {HTMLElement | null} */ (item?.querySelector('.thumbnail-container'));
        const metrics = getThumbnailMetrics(container);
        return {
            container: container,
            metrics: metrics,
            maxWidth: metrics.width * metrics.dpr,
            maxHeight: metrics.height * metrics.dpr
        };
    }

    /** 缩略图缓存对应的布局键（imageId → key），用于切换视图时判断是否需要重建 */
    const thumbLayoutKeys = new Map();

    /**
     * 写入缩略图缓存并记录其布局键
     * @param {string} imageId
     * @param {Blob} blob
     * @param {string} layoutKey
     */
    async function saveThumbCache(imageId, blob, layoutKey) {
        const imageExists = function() {
            return typeof images !== 'undefined' && images.some(function(item) { return item.id === imageId; });
        };
        if (!imageExists()) return false;
        await storage.set(`thumb_${imageId}`, blob);
        // 生成缩略图期间图片可能已被删除；此时补删刚写入的缓存，避免残留 thumb_ 键。
        if (!imageExists()) {
            thumbLayoutKeys.delete(imageId);
            try {
                await storage.delete(`thumb_${imageId}`);
            } catch (_) { /* 图片已删除，忽略清理失败 */ }
            return false;
        }
        thumbLayoutKeys.set(imageId, layoutKey);
        return true;
    }

    /**
     * 删除图片时清理缩略图相关的内存状态，并补删可能仍在途写入的缓存。
     * @param {string} imageId
     */
    function forgetThumbnailCacheState(imageId) {
        thumbLayoutKeys.delete(imageId);
        prefetchQueuedIds.delete(imageId);
        if (prefetchQueue.length > 0) {
            prefetchQueue = prefetchQueue.filter(function(item) { return !item || item.id !== imageId; });
        }
        // 与 saveThumbCache 的写后校验配合，避免在途写入在删除完成后留下 thumb_ 键。
        void storage.delete(`thumb_${imageId}`).catch(function() {});
    }

    /**
     * 标记指定图片的缩略图缓存失效；实际删除推迟到切回网格时统一处理，
     * 避免列表模式下逐张等待存储删除。切回网格后会按当前网格尺寸重建。
     * @param {string} imageId
     */
    function invalidateThumbCache(imageId) {
        thumbLayoutKeys.set(imageId, 'stale');
    }

    /**
     * 删除与网格布局不匹配的缩略图缓存
     * 例如 DPR 变化产生的旧缓存，或列表模式内容更新后留下的失效标记；
     * 这里直接删掉，交给懒加载按网格尺寸重建。
     * @param {AppImageData[]} imageList - 图片数据数组
     * @returns {Promise<number>} 实际删除的数量
     */
    async function dropMismatchedThumbCaches(imageList) {
        if (!Array.isArray(imageList) || imageList.length === 0) return 0;
        const targetKey = 'grid@' + (window.devicePixelRatio || 1);
        const jobs = [];
        for (const imageData of imageList) {
            if (!imageData || !imageData.id) continue;
            // 本次会话没有写入过缓存：本来就无需删除，懒加载会直接重建
            if (!thumbLayoutKeys.has(imageData.id)) continue;
            if (thumbLayoutKeys.get(imageData.id) === targetKey) continue;
            // 先记账，避免重建前反复进入时重复删除
            thumbLayoutKeys.set(imageData.id, targetKey);
            jobs.push(storage.delete(`thumb_${imageData.id}`).catch(() => { }));
        }
        if (jobs.length === 0) return 0;
        await Promise.all(jobs);
        return jobs.length;
    }

    /**
     * 计算缩略图在容器内的缩放尺寸
     * @param {HTMLElement} container - 缩略图容器元素
     * @param {number} imgWidth - 原始图片宽度
     * @param {number} imgHeight - 原始图片高度
     * @returns {{width: number, height: number}}
     */
    function getThumbnailSize(container, imgWidth, imgHeight) {
        // 尺寸统一由 getThumbnailMetrics 测量并缓存，这里直接复用，避免每张图再强制回流一次
        const metrics = getThumbnailMetrics(container);
        const scale = Math.min(metrics.width / imgWidth, metrics.height / imgHeight, 1);
        return {
            width: Math.round(imgWidth * scale),
            height: Math.round(imgHeight * scale)
        };
    }

    /**
     * 将已解码源按目标尺寸绘制到缩略图 canvas
     * @param {HTMLCanvasElement} canvas
     * @param {ImageBitmap|HTMLCanvasElement} bitmap - 已解码源
     * @param {number} drawWidth
     * @param {number} drawHeight
     */
    function drawThumbnail(canvas, bitmap, drawWidth, drawHeight) {
        canvas.width = drawWidth;
        canvas.height = drawHeight;
        const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { premultipliedAlpha: false }));
        ctx.clearRect(0, 0, drawWidth, drawHeight);
        ctx.drawImage(bitmap, 0, 0, drawWidth, drawHeight);
    }

    /**
     * 将已解码源缩放后编码为缩略图 Blob
     * @param {ImageBitmap|HTMLCanvasElement} bitmap - 已解码源
     * @param {number} maxWidth
     * @param {number} maxHeight
     * @returns {Promise<Blob>}
     */
    async function generateThumbnailBlob(bitmap, maxWidth, maxHeight) {
        // 极值防护：不可见容器可能返回 0 尺寸，降级使用默认值
        if (maxWidth < 1 || maxHeight < 1) {
            maxWidth = Math.max(maxWidth, 250);
            maxHeight = Math.max(maxHeight, 150);
        }
        const scale = Math.min(maxWidth / bitmap.width, maxHeight / bitmap.height, 1);
        const width = Math.round(bitmap.width * scale);
        const height = Math.round(bitmap.height * scale);
        const canvas = getCanvasFromPool(width, height);
        try {
            drawThumbnail(canvas, bitmap, width, height);
            const [mime, quality] = await getThumbnailEncodeParams();
            return await canvasToBlobPromise(canvas, mime, quality);
        } finally {
            releaseCanvasToPool(canvas);
        }
    }

    /**
     * 获取缩略图编码参数（WebP 0.8 优先，否则 JPEG 0.9 兼容）
     * @returns {Promise<[string, number]>} [mime, quality]
     */
    async function getThumbnailEncodeParams() {
        return (await isWebPSupported())
            ? ['image/webp', 0.8]
            : ['image/jpeg', 0.9];
    }

    /**
     * 使用图像 Worker 预生成的缩略图 Blob 写缓存并刷新显示，跳过整张结果 PNG 的二次解码。
     * 布局（视图模式、DPR、容器尺寸）在任务执行期间发生变化时返回 false，由调用方回退常规路径。
     * @param {string} imageId
     * @param {Blob} thumbBlob - Worker 内按同一目标尺寸生成的缩略图
     * @param {{ layoutKey: string, maxWidth: number, maxHeight: number }} expected - 提交任务时记录的布局与目标尺寸
     * @returns {Promise<boolean>}
     */
    async function applyPrecomputedThumbnail(imageId, thumbBlob, expected) {
        if (currentViewMode === 'list') {
            invalidateThumbCache(imageId);
            return true;
        }
        const { container, metrics, maxWidth, maxHeight } = getThumbnailTarget(imageId);
        if (!expected || metrics.key !== expected.layoutKey ||
            Math.abs(maxWidth - expected.maxWidth) > 0.5 ||
            Math.abs(maxHeight - expected.maxHeight) > 0.5) {
            return false;
        }
        await saveThumbCache(imageId, thumbBlob, metrics.key);
        if (currentViewMode !== 'list' && container) {
            const canvas = /** @type {HTMLCanvasElement | null} */ (container.querySelector('.thumbnail-canvas'));
            if (canvas) {
                // 只解码小尺寸缩略图，不再创建整图 ImageBitmap
                await drawThumbnailFromBlob(canvas, thumbBlob, container);
                updateImageInfo(imageId);
            }
        }
        return true;
    }

    /**
     * 更新缩略图显示。列表模式不显示缩略图，只作废旧缓存并跳过生成；
     * 切回网格后由懒加载器按当前网格尺寸重建。
     * @param {string} imageId - 图片 ID
     * @param {Blob} blob - 未提供 source 时用于解码
     * @param {ImageBitmap|HTMLCanvasElement|null} [source] - 可复用的已解码源
     */
    async function updateThumbnail(imageId, blob, source) {
        let bitmap = source || null;
        const ownsBitmap = !source;
        try {
            if (currentViewMode === 'list') {
                invalidateThumbCache(imageId);
                return;
            }

            if (!bitmap) bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none' });
            if (currentViewMode === 'list') {
                invalidateThumbCache(imageId);
                return;
            }

            // 1. 获取实际容器尺寸（响应式网格下宽度可变，高度固定 150px）
            const { container, metrics, maxWidth, maxHeight } = getThumbnailTarget(imageId);

            // 2. 基于实际容器尺寸生成缩略图缓存
            const thumbBlob = await generateThumbnailBlob(bitmap, maxWidth, maxHeight);
            await saveThumbCache(imageId, thumbBlob, metrics.key);

            // 3. 非列表模式下，同步更新 DOM 中的 canvas 显示
            if (currentViewMode !== 'list' && container) {
                const canvas = /** @type {HTMLCanvasElement | null} */ (container.querySelector('.thumbnail-canvas'));
                if (canvas) {
                    const size = getThumbnailSize(container, bitmap.width, bitmap.height);
                    drawThumbnail(canvas, bitmap, size.width, size.height);
                    updateImageInfo(imageId);
                }
            }
        } catch (e) {
            // 缩略图按需重建且可重试，细节归入排障日志
            logDebug(t('log.thumbnail.label'), t('log.thumbnail.updateFailed', { msg: e.message || e }));
        } finally {
            // 只关闭自己创建的 ImageBitmap
            if (ownsBitmap) (/** @type {ImageBitmap} */ (bitmap))?.close();
        }
    }
