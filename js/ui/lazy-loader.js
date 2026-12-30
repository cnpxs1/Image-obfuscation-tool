// 图片混淆工具 — 缩略图懒加载（IntersectionObserver）
// =============================================
// 图片懒加载管理器（IntersectionObserver）
// =============================================

/**
 * 基于 IntersectionObserver 的图片缩略图懒加载器
 * 仅当图片项进入视口时才加载缩略图，减少初始渲染开销
 */
class ImageLazyLoader {
    /** @param {{ root?: Element|null, rootMargin?: string, threshold?: number }} [options] */
    constructor(options = {}) {
        this.loaded = new Set();
        this.loading = new Set();
        this.queued = new Map();
        this.pendingIds = [];
        this.pendingSet = new Set();
        this.visibleIds = new Set();
        this.loadTokens = new Map();
        this.draining = false;
        this.root = options.root || null;
        this.rootMargin = options.rootMargin || '200px';
        this.threshold = options.threshold || 0.01;

        this.observer = new IntersectionObserver((entries) => {
            for (const entry of entries) {
                const item = /** @type {HTMLElement} */ (entry.target);
                const imageId = item.dataset.id;
                if (!imageId) continue;
                if (entry.isIntersecting) {
                    this.visibleIds.add(imageId);
                    this._enqueue(imageId);
                } else {
                    // 快速滑动时，已离开视口且还没开始的缩略图直接取消排队
                    this.visibleIds.delete(imageId);
                    this.pendingSet.delete(imageId);
                }
            }
        }, {
            // 独立滚动后必须以主区为 root，否则 observer 参照的是视口而不是滚动容器
            root: this.root,
            rootMargin: this.rootMargin,
            threshold: this.threshold
        });
    }

    /**
     * 注册图片项到观察列表
     * @param {HTMLElement} item - .image-item 元素
     * @param {AppImageData} imageData - 图片数据对象
     */
    observe(item, imageData) {
        const id = imageData.id;
        if (this.loaded.has(id) || this.loading.has(id)) return;
        this.queued.set(id, { item, imageData });
        this.observer.observe(item);
    }

    /**
     * 取消观察指定图片项
     * @param {string} imageId - 图片 ID
     */
    unobserve(imageId) {
        this.loaded.delete(imageId);
        this.loading.delete(imageId);
        this.visibleIds.delete(imageId);
        this.pendingSet.delete(imageId);
        this.loadTokens.delete(imageId);
        const entry = this.queued.get(imageId);
        if (entry) {
            this.observer.unobserve(entry.item);
            this.queued.delete(imageId);
        }
    }

    /**
     * 断开观察器并清空所有状态
     */
    disconnect() {
        this.observer.disconnect();
        this.loaded.clear();
        this.loading.clear();
        this.queued.clear();
        this.pendingIds.length = 0;
        this.pendingSet.clear();
        this.visibleIds.clear();
        this.loadTokens.clear();
    }

    /**
     * 只把当前可见的图片加入加载队列，避免快速滑动时积压大量解码任务
     * @param {string} imageId
     */
    _enqueue(imageId) {
        if (this.loaded.has(imageId) || this.loading.has(imageId) || this.pendingSet.has(imageId)) return;
        if (!this.queued.has(imageId)) return;
        this.pendingSet.add(imageId);
        this.pendingIds.push(imageId);
        void this._drain();
    }

    /** 等浏览器真正有空闲时间再开始解码，避免连续抢占滚动帧 */
    _waitForIdle() {
        return new Promise((resolve) => {
            if (typeof requestIdleCallback !== 'function') {
                setTimeout(resolve, 0);
                return;
            }
            const wait = (/** @type {IdleDeadline} */ deadline) => {
                // 最多等待约 24ms；即使没有空闲时间也继续加载，保留 400px 视口外提前加载
                if (deadline.didTimeout || deadline.timeRemaining() > 8) {
                    resolve();
                    return;
                }
                // 当前空闲预算不足：先让出本轮 idle 回调，下一轮再试，避免在同一 deadline 内忙循环
                setTimeout(() => requestIdleCallback(wait, { timeout: 24 }), 16);
            };
            requestIdleCallback(wait, { timeout: 24 });
        });
    }

    /** 逐个加载缩略图，空闲不足时等待下一轮，不在滚动中堆积解码任务 */
    async _drain() {
        if (this.draining) return;
        this.draining = true;
        try {
            while (this.pendingIds.length > 0) {
                const imageId = this.pendingIds.shift();
                if (!this.pendingSet.has(imageId)) continue;
                if (!this.visibleIds.has(imageId)) {
                    this.pendingSet.delete(imageId);
                    continue;
                }
                await this._waitForIdle();
                if (!this.pendingSet.has(imageId)) continue;
                if (!this.visibleIds.has(imageId)) {
                    this.pendingSet.delete(imageId);
                    continue;
                }
                this.pendingSet.delete(imageId);
                const entry = this.queued.get(imageId);
                if (!entry) continue;
                await this._loadItem(entry.item);
            }
        } finally {
            this.draining = false;
        }
    }

    /**
     * @param {HTMLElement} item
     */
    async _loadItem(item) {
        const imageId = item.dataset.id;
        if (!imageId || this.loaded.has(imageId) || this.loading.has(imageId)) return;
        this.visibleIds.delete(imageId);

        const entry = this.queued.get(imageId);
        if (!entry) return;

        const { imageData } = entry;
        const thumbnailContainer = /** @type {HTMLElement | null} */ (item.querySelector('.thumbnail-container'));
        if (!thumbnailContainer) {
            this.observer.unobserve(item);
            this.queued.delete(imageId);
            return;
        }

        // 列表模式下跳过，不标记 loaded（等切回网格时重新 observe）
        if (currentViewMode === 'list') {
            this.observer.unobserve(item);
            this.queued.delete(imageId);
            return;
        }

        // 检查是否已有缩略图 canvas
        if (thumbnailContainer.querySelector('.thumbnail-canvas')) {
            this.observer.unobserve(item);
            this.queued.delete(imageId);
            return;
        }

        // 标记加载中，取消观察
        this.observer.unobserve(item);
        this.queued.delete(imageId);
        this.loading.add(imageId);
        const loadToken = {};
        this.loadTokens.set(imageId, loadToken);

        try {
            const canvas = await createAndDrawThumbnail(thumbnailContainer, imageData);
            if (this.loadTokens.get(imageId) !== loadToken) return;
            // 加载成功：替换占位符为缩略图
            const placeholder = thumbnailContainer.querySelector('.thumbnail-placeholder');
            if (placeholder) placeholder.remove();
            thumbnailContainer.appendChild(canvas);
            item.dataset.lazyLoaded = 'true';
            this.loaded.add(imageId);
        } catch (e) {
            if (this.loadTokens.get(imageId) === loadToken) {
                // 保留占位图并允许后续重试，逐张失败细节仅在排障级别记录
                logDebug(t('log.thumbnail.label'), t('log.thumbnail.loadFailed', { name: imageData.name, msg: e.message }));
            }
            // 保留 placeholder，允许视图切换后重新加载
        } finally {
            if (this.loadTokens.get(imageId) === loadToken) {
                this.loadTokens.delete(imageId);
                this.loading.delete(imageId);
            }
        }
    }
}
