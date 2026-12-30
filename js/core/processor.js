// 图片混淆工具 — 图片处理核心（encrypt/decrypt/restore + Worker 池）
// =============================================
// Worker 池 + 图片处理核心
// =============================================

/**
 * 发送给像素 Worker 的任务对象
 * @typedef {{mode?: 'pixel', srcBuffer: ArrayBuffer, curve: CurveData, offset: number, key: string, encrypt: boolean, totalPixels: number}} PixelTask
 */

/**
 * 交给图像 Worker 一并生成缩略图的参数（尺寸为像素，含布局键）
 * @typedef {{ maxWidth: number, maxHeight: number, mime: string, quality: number, layoutKey: string }} ThumbTask
 */

/**
 * 发送给 Worker 的 OffscreenCanvas 完整图像处理任务
 * @typedef {{mode: 'image', blob: Blob, width: number, height: number, curve: CurveData, offset: number, key: string, encrypt: boolean, thumb?: ThumbTask | null}} ImageTask
 */

    // ---- Worker 池并发处理 ----

    // 每个 Worker 只常驻最近一条展开后的曲线；紧凑编码只在尺寸变化时传入并解码一次。
    // 复用缓冲的上限（只保留一块）：超过此值不再缓存，避免大图长期占住内存
    const MAX_SPARE_BYTES = 256 * 1024 * 1024;
    // 大图并发阈值（像素）：大图占 2 个槽位（一个完整 Worker 槽位），
    // 这样每个 Worker 只保留一张大图在途，不再额外预取第二张，避免内存与 GC 压力；
    // 小图仍占 1 个槽位，保持 2×Worker 的 I/O 预取并发。
    const LARGE_TASK_PIXELS = 10000000;

    /** 像素置换 / OffscreenCanvas 完整处理 Worker 内联代码（复用置换与两种曲线还原函数的同一份源码） */
    const PIXEL_WORKER_CODE = `
        const permutePixelsByCurve = ${permutePixelsByCurve.toString()};
        const unpackTemplateCurve = ${unpackTemplateCurve.toString()};
        const unpackCurve = ${unpackCurve.toString()};

        // 曲线按尺寸缓存，主线程只传紧凑编码，同一尺寸只在 Worker 内解包一次
        var curve = null;
        var offset = 0;
        var offscreenUnsupported = typeof OffscreenCanvas !== 'function' ||
            typeof createImageBitmap !== 'function' ||
            typeof ImageData !== 'function' ||
            typeof OffscreenCanvas.prototype.convertToBlob !== 'function';
        var imageCanvas = null;
        var imageCtx = null;
        var imageOutData = null;
        var imageDstU32 = null;
        var imageWidth = 0;
        var imageHeight = 0;

        function releaseImageResources() {
            imageCanvas = null;
            imageCtx = null;
            imageOutData = null;
            imageDstU32 = null;
            imageWidth = 0;
            imageHeight = 0;
        }

        function getImageResources(width, height) {
            if (imageCanvas && imageCtx && imageOutData && imageDstU32 &&
                imageWidth === width && imageHeight === height) {
                return { canvas: imageCanvas, ctx: imageCtx, outData: imageOutData, dstU32: imageDstU32 };
            }
            releaseImageResources();
            var canvas = new OffscreenCanvas(width, height);
            var ctx = canvas.getContext('2d', { willReadFrequently: true, premultipliedAlpha: false });
            if (!ctx) throw new Error('OffscreenCanvas 2d context unavailable');
            var outData = new ImageData(width, height);
            imageCanvas = canvas;
            imageCtx = ctx;
            imageOutData = outData;
            imageDstU32 = new Uint32Array(outData.data.buffer);
            imageWidth = width;
            imageHeight = height;
            return { canvas: canvas, ctx: ctx, outData: outData, dstU32: imageDstU32 };
        }

        async function processImageMessage(data, curveForTask, offsetForTask) {
            if (offscreenUnsupported) {
                self.postMessage({ error: 'OffscreenCanvas pipeline unavailable', code: 'OFFSCREEN_UNSUPPORTED' });
                return;
            }
            var bitmap = null;
            try {
                bitmap = await createImageBitmap(data.blob, { premultiplyAlpha: 'none' });
                if (bitmap.width !== data.width || bitmap.height !== data.height) {
                    var sizeError = new Error('image size mismatch');
                    sizeError.code = 'SIZE_MISMATCH';
                    throw sizeError;
                }
                var width = data.width;
                var height = data.height;
                var resources = getImageResources(width, height);
                var canvas = resources.canvas;
                var ctx = resources.ctx;
                ctx.clearRect(0, 0, width, height);
                ctx.drawImage(bitmap, 0, 0);
                bitmap.close();
                bitmap = null;

                var imgData = ctx.getImageData(0, 0, width, height);
                var srcU32 = new Uint32Array(imgData.data.buffer, imgData.data.byteOffset, width * height);
                var outImageData = resources.outData;
                var dstU32 = resources.dstU32;
                permutePixelsByCurve(srcU32, dstU32, curveForTask, offsetForTask, data.encrypt);
                ctx.putImageData(outImageData, 0, 0);
                var blob = await canvas.convertToBlob({ type: 'image/png' });
                // 缩略图直接从处理完成的画布生成，避免主线程把刚编码的整图 PNG 再解码一遍。
                // 任何失败都只返回 thumbBlob=null，由主线程回退到常规缩略图路径。
                var thumbBlob = null;
                if (data.thumb && data.thumb.maxWidth > 0 && data.thumb.maxHeight > 0) {
                    try {
                        var thumbScale = Math.min(data.thumb.maxWidth / width, data.thumb.maxHeight / height, 1);
                        var thumbWidth = Math.max(1, Math.round(width * thumbScale));
                        var thumbHeight = Math.max(1, Math.round(height * thumbScale));
                        var thumbCanvas = new OffscreenCanvas(thumbWidth, thumbHeight);
                        var thumbCtx = thumbCanvas.getContext('2d', { premultipliedAlpha: false });
                        if (thumbCtx) {
                            thumbCtx.drawImage(canvas, 0, 0, thumbWidth, thumbHeight);
                            thumbBlob = await thumbCanvas.convertToBlob({
                                type: data.thumb.mime || 'image/webp',
                                quality: data.thumb.quality
                            });
                        }
                    } catch (_) {
                        thumbBlob = null;
                    }
                }
                self.postMessage({ blob: blob, thumbBlob: thumbBlob });
            } catch (err) {
                releaseImageResources();
                self.postMessage({ error: String((err && err.message) || err), code: (err && err.code) || '' });
            } finally {
                if (bitmap) bitmap.close();
            }
        }

        self.onmessage = function(e) {
            var data = e.data;
            if (data.curve) {
                curve = unpackCurve(data.curve);
                offset = data.offset;
            }

            if (data.mode === 'releaseImageResources') {
                releaseImageResources();
                if (data.releaseCurve) {
                    curve = null;
                    offset = 0;
                }
                return;
            }

            if (data.mode === 'image') {
                processImageMessage(data, curve, offset);
                return;
            }

            var srcBuffer = data.srcBuffer;
            var totalPixels = data.totalPixels;
            var encrypt = data.encrypt;
            var needBytes = totalPixels * 4;

            // 复用主线程上一轮归还的输出缓冲：省掉每次 205 MB 的分配与缺页
            var recycle = data.recycleBuffer;
            var dstBuffer = (recycle && recycle.byteLength === needBytes) ? recycle : new ArrayBuffer(needBytes);

            var srcU32 = new Uint32Array(srcBuffer);
            var dstU32 = new Uint32Array(dstBuffer);

            permutePixelsByCurve(srcU32, dstU32, curve, offset, encrypt);

            // Transferable 回传 dstBuffer，零拷贝
            self.postMessage({ dstBuffer: dstBuffer }, [dstBuffer]);
        };
    `;

    /**
     * 信号量：控制并发数量
     * 用于 Worker 池 + I/O 预取的并发调度
     */
    class Semaphore {
        /**
         * @param {number} max
         */
        constructor(max) {
            this.max = max;
            this.count = 0;
            /** @type {Array<{weight: number, resolve: (value?: any) => void}>} */
            this.queue = [];
        }
        /**
         * @param {number} [weight=1]
         */
        acquire(weight = 1) {
            const w = Math.min(this.max, Math.max(1, Math.floor(weight) || 1));
            if (this.queue.length === 0 && this.count + w <= this.max) {
                this.count += w;
                return Promise.resolve();
            }
            const self = this;
            return new Promise(function(resolve) {
                self.queue.push({ weight: w, resolve: resolve });
                self._drain();
            });
        }
        /**
         * @param {number} [weight=1]
         */
        release(weight = 1) {
            const w = Math.min(this.max, Math.max(1, Math.floor(weight) || 1));
            this.count = Math.max(0, this.count - w);
            this._drain();
        }
        _drain() {
            while (this.queue.length > 0) {
                const next = this.queue[0];
                if (this.count + next.weight > this.max) break;
                this.queue.shift();
                this.count += next.weight;
                next.resolve();
            }
        }
    }

    /**
     * 计算批处理任务占用的并发槽位。
     * @param {{width: number, height: number}} imageData
     * @param {number} maxSlots
     * @returns {number}
     */
    function getBatchTaskWeight(imageData, maxSlots) {
        const pixels = imageData.width * imageData.height;
        return Math.min(maxSlots, pixels > LARGE_TASK_PIXELS ? 2 : 1);
    }

    // =============================================
    // 处理线程数设置（包含主线程）
    // =============================================

    /**
     * 默认处理线程数：按浏览器报告的 CPU 核心数，最小为 1。
     * @returns {number}
     */
    function getDefaultThreadCount() {
        return Math.max(1, navigator.hardwareConcurrency || 4);
    }

    // 当前处理线程数（主线程 + 图片处理 Worker），由设置界面更新
    let threadCount = getDefaultThreadCount();

    /**
     * 规范化处理线程数：范围 1..默认核心数，非法值回退到默认核心数。
     * @param {number | string | null | undefined} value
     * @returns {number}
     */
    function normalizeThreadCount(value) {
        const max = getDefaultThreadCount();
        const parsed = typeof value === 'number' ? value : parseInt(String(value == null ? '' : value), 10);
        if (!Number.isFinite(parsed)) return max;
        return Math.min(max, Math.max(1, Math.trunc(parsed)));
    }

    /**
     * 更新处理线程数并返回规范化后的值。
     * @param {number | string | null | undefined} value
     * @returns {number}
     */
    function setThreadCount(value) {
        threadCount = normalizeThreadCount(value);
        return threadCount;
    }

    /**
     * 当前图片处理 Worker 数量（主线程之外）；总线程数包含主线程。
     * @returns {number}
     */
    function getWorkerThreadCount() {
        return Math.max(0, normalizeThreadCount(threadCount) - 1);
    }

    // =============================================
    // Worker 池管理器
    // =============================================

    /**
     * Web Worker 池：管理像素映射 Worker 的创建、调度、销毁
     * 大小 = 处理线程数 - 1（包含主线程），全局单例；为 0 时标记 failed 走串行路径
     */
    class WorkerPool {
        /**
         * @param {number} size
         */
        constructor(size) {
            this.size = Math.max(0, size);
            this._blobUrl = null;  // 所有 Worker 共享的 Blob URL
            this.workers = [];     // { worker, busy, curveKey, imageCache }
            this.queue = [];       // { task, resolve, reject }
            this._spare = null;    // 上一轮归还的输出缓冲（{ bytes, buffer }），仅保留一块
            this._imageReleaseTimer = null;
            this._failed = false;
            if (this.size > 0) this._init();
            else this._failed = true;
        }

        /**
         * 取出可复用的输出缓冲（尺寸不符或无备用时返回 null）
         * @param {number} bytes
         */
        _takeSpare(bytes) {
            const spare = this._spare;
            if (spare && spare.bytes === bytes) {
                this._spare = null;
                return spare.buffer;
            }
            return null;
        }

        /**
         * 归还输出缓冲供下一轮复用（调用方必须保证不再读写该 buffer）。
         * 只保留一块且限制上限，避免大图占住过多内存。
         * @param {ArrayBuffer} buffer
         */
        recycle(buffer) {
            if (!buffer || buffer.byteLength > MAX_SPARE_BYTES) return;
            this._spare = { bytes: buffer.byteLength, buffer: buffer };
        }

        /** 释放主线程复用的输出像素缓冲。 */
        releaseSpareBuffer() {
            this._spare = null;
        }

        _init() {
            this._failed = false;
            if (!BrowserSupport.canTry('base')) {
                this._failed = true;
                return;
            }
            try {
                const blob = new Blob([PIXEL_WORKER_CODE], { type: 'application/javascript' });
                this._blobUrl = URL.createObjectURL(blob);
                for (let i = 0; i < this.size; i++) {
                    try {
                        const worker = new Worker(this._blobUrl);
                        this.workers.push({ worker: worker, busy: false, curveKey: null, imageCache: false });
                    } catch (e) {
                        // file:// 下 Chrome 拒绝 Worker，标记失败并清理
                        BrowserSupport.disable('base');
                        this._failed = true;
                        this.terminate();
                        return;
                    }
                }
                if (this.workers.length > 0) BrowserSupport.markAvailable('base');
            } catch (e) {
                BrowserSupport.disable('base');
                this._failed = true;
                this.terminate();
            }
        }

        /** Worker 池是否不可用（如 file:// 协议被浏览器拒绝） */
        get failed() { return this._failed; }

        /**
         * 选择空闲 Worker：优先复用已持有同尺寸曲线的 Worker，减少曲线发送与克隆。
         * @param {string} key
         * @returns {{ busy: boolean, worker: Worker, curveKey: string | null, imageCache: boolean } | null}
         */
        _findIdleWorker(key) {
            let fallback = null;
            for (let i = 0; i < this.workers.length; i++) {
                const entry = this.workers[i];
                if (entry.busy) continue;
                if (entry.curveKey === key) return entry;
                if (!fallback) fallback = entry;
            }
            return fallback;
        }

        /**
         * 提交像素映射任务到空闲 Worker，无空闲时排队
         * @param {PixelTask} task - 曲线、偏移与方向由主线程传入
         * @returns {Promise<ArrayBuffer>} dstBuffer
         */
        process(task) {
            const self = this;
            return new Promise(function(resolve, reject) {
                const idle = self._findIdleWorker(task.key);
                if (idle) {
                    self._dispatch(idle, task, resolve, reject);
                } else {
                    self.queue.push({ task: task, resolve: resolve, reject: reject });
                    self._processQueue();
                }
            });
        }

        /**
         * 提交 OffscreenCanvas 完整图像处理任务到空闲 Worker，无空闲时排队。
         * @param {{blob: Blob, width: number, height: number, curve: CurveData, offset: number, key: string, encrypt: boolean, thumb?: ThumbTask | null}} task
         * @returns {Promise<{blob: Blob, thumbBlob: Blob | null}>}
         */
        processImage(task) {
            const self = this;
            const imageTask = /** @type {ImageTask} */ (Object.assign({}, task, { mode: 'image' }));
            return new Promise(function(resolve, reject) {
                const idle = self._findIdleWorker(imageTask.key);
                if (idle) {
                    self._dispatch(idle, imageTask, resolve, reject);
                } else {
                    self.queue.push({ task: imageTask, resolve: resolve, reject: reject });
                    self._processQueue();
                }
            });
        }

        /**
         * @param {{ busy: boolean, worker: Worker, curveKey: string | null, imageCache: boolean }} entry
         * @param {PixelTask | ImageTask} task
         * @param {(value: any) => void} resolve
         * @param {(reason?: any) => void} reject
         */
        _dispatch(entry, task, resolve, reject) {
            const self = this;
            entry.busy = true;

            entry.worker.onmessage = function(/** @type {MessageEvent} */ e) {
                entry.busy = false;
                const message = /** @type {{ dstBuffer?: ArrayBuffer, blob?: Blob, thumbBlob?: Blob | null, error?: string, code?: string }} */ (e.data);
                if (message && message.error) {
                    const error = /** @type {Error & { code?: string }} */ (new Error(message.error));
                    error.code = message.code || '';
                    if (task.mode === 'image') entry.imageCache = false;
                    reject(error);
                } else if (task.mode === 'image') {
                    entry.imageCache = true;
                    resolve({ blob: message.blob, thumbBlob: message.thumbBlob || null });
                } else {
                    resolve(message.dstBuffer);
                }
                self._processQueue();
                if (!entry.busy) {
                    entry.worker.onmessage = null;
                    entry.worker.onerror = null;
                }
                if (self.queue.length === 0) self._scheduleImageResourceRelease();
            };

            entry.worker.onerror = function(err) {
                entry.worker.terminate();
                entry.busy = false;
                const idx = self.workers.indexOf(entry);
                if (idx !== -1) self.workers.splice(idx, 1);
                reject(err);
                // 尝试重建 Worker 替代崩溃的实例，避免池容量持续缩减
                self._tryRecreateWorker();
                if (self.workers.length === 0) self._failed = true;
                self._processQueue();
            };

            // 曲线仅在尺寸变化时发送紧凑编码；Worker 内保留最近一条展开后的曲线
            const needCurve = entry.curveKey !== task.key;
            const isImage = task.mode === 'image';
            /** @type {any} */
            const message = isImage
                ? {
                    mode: 'image',
                    blob: task.blob,
                    width: task.width,
                    height: task.height,
                    encrypt: task.encrypt,
                    key: task.key,
                    thumb: (/** @type {ImageTask} */ (task)).thumb || null
                }
                : {
                    srcBuffer: task.srcBuffer,
                    totalPixels: task.totalPixels,
                    encrypt: task.encrypt,
                    key: task.key
                };
            if (needCurve) {
                message.curve = task.curve;
                message.offset = task.offset;
            }

            // 像素任务用 Transferable 传入 srcBuffer 并复用输出缓冲；完整图像任务不占用主线程缓冲池
            /** @type {Transferable[]} */
            const transfer = isImage ? [] : [task.srcBuffer];
            if (!isImage) {
                const recycle = this._takeSpare(task.totalPixels * 4);
                if (recycle) {
                    message.recycleBuffer = recycle;
                    transfer.push(recycle);
                }
            }

            // 包裹 try/catch：若 Worker 在排队期间被意外终止，postMessage 可能同步抛异常
            try {
                entry.worker.postMessage(message, transfer);
                if (needCurve) entry.curveKey = task.key;
            } catch (e) {
                entry.worker.terminate();
                entry.busy = false;
                const idx = self.workers.indexOf(entry);
                if (idx !== -1) self.workers.splice(idx, 1);
                reject(e);
                // 尝试重建 Worker 替代崩溃的实例
                self._tryRecreateWorker();
                if (self.workers.length === 0) self._failed = true;
                self._processQueue();
            }
        }

        /**
         * 队列暂时空闲后延迟释放空闲 Worker 的 OffscreenCanvas / ImageData 复用缓存，
         * 同时清除展开后的曲线，避免批量结束后大曲线长期常驻。
         * 延迟窗口内到达的同尺寸任务仍可复用，批量结束后不会长期占住大缓冲。
         */
        _scheduleImageResourceRelease() {
            if (this._imageReleaseTimer) return;
            const self = this;
            this._imageReleaseTimer = setTimeout(function() {
                self._imageReleaseTimer = null;
                if (self.queue.length > 0) return;
                self._releaseIdleImageResources();
            }, 250);
        }

        _releaseIdleImageResources() {
            for (let i = 0; i < this.workers.length; i++) {
                const entry = this.workers[i];
                if (entry.busy || (!entry.imageCache && entry.curveKey === null)) continue;
                try {
                    entry.worker.postMessage({ mode: 'releaseImageResources', releaseCurve: true });
                    entry.imageCache = false;
                    entry.curveKey = null;
                } catch (_) {
                    // Worker 已不可用时忽略释放消息失败
                }
            }
        }

        _processQueue() {
            if (this.queue.length === 0) return;
            // 所有 Worker 均崩溃时，排空队列并 reject 全部等待任务，防止 Promise 永久 pending
            // 使用 while 循环 + try/catch 确保单个 reject 异常不影响后续任务处理
            if (this.workers.length === 0) {
                // 仍有可用重建机会时先补建一个 Worker；重建也失败则标记池不可用，
                // 后续批次直接走串行降级，避免每个任务都重复尝试创建 Worker。
                if (!this._failed) this._tryRecreateWorker();
                if (this.workers.length === 0) this._failed = true;
                while (this.queue.length > 0) {
                    const item = this.queue.shift();
                    try {
                        item.reject(new Error(t('log.worker.poolExhausted')));
                    } catch (_) {
                        // reject 不应抛异常，但防御性捕获确保后续任务仍被处理
                    }
                }
                return;
            }
            const next = this.queue[0];
            const idle = this._findIdleWorker(next.task.key);
            if (!idle) return;

            this.queue.shift();
            this._dispatch(idle, next.task, next.resolve, next.reject);
        }

        /**
         * 尝试重建一个 Worker 替代已崩溃的实例
         * - 仅当 Blob URL 仍有效且池未标记为失败时尝试
         * - 创建失败时静默放弃（不标记 _failed，避免影响现有健康 Worker）
         */
        _tryRecreateWorker() {
            if (this._failed || !this._blobUrl || !BrowserSupport.canTry('base')) return;
            try {
                const worker = new Worker(this._blobUrl);
                this.workers.push({ worker: worker, busy: false, curveKey: null, imageCache: false });
            } catch (_) {
                // 重建失败（如 file:// 限制），不改变池状态
            }
        }

        /** 终止所有 Worker 并释放 Blob URL */
        terminate() {
            if (this._imageReleaseTimer) {
                clearTimeout(this._imageReleaseTimer);
                this._imageReleaseTimer = null;
            }
            for (let i = 0; i < this.workers.length; i++) {
                this.workers[i].worker.terminate();
            }
            if (this._blobUrl) {
                URL.revokeObjectURL(this._blobUrl);
                this._blobUrl = null;
            }
            this.workers = [];
            this.queue = [];
            this._spare = null;
        }
    }

    /** Worker 池全局单例（懒初始化） */
    let _workerPool = null;
    /** Worker 池不可用并已降级为串行时，仅提示一次 */
    let workerFallbackWarned = false;

    /**
     * 获取 Worker 池单例
     * @returns {WorkerPool}
     */
    function getWorkerPool() {
        if (!_workerPool) {
            const count = getWorkerThreadCount();
            _workerPool = new WorkerPool(count);
        }
        return _workerPool;
    }

    /**
     * 处理线程数变化或运行期 Worker 池失效后：仅在池空闲且需要重建时销毁，
     * 下一次批处理/单张处理会按当前配置重建，避免临时故障后永久退回串行。
     */
    function refreshWorkerPoolForThreadCount() {
        if (!_workerPool) return;
        const wanted = getWorkerThreadCount();
        const sizeChanged = _workerPool.size !== wanted;
        const failedRecoverable = wanted > 0 && _workerPool.failed &&
            _workerPool.workers.length === 0 && BrowserSupport.canTry('base');
        if (!sizeChanged && !failedRecoverable) return;
        for (const entry of _workerPool.workers) {
            if (entry.busy) return;
        }
        if (_workerPool.queue.length > 0) return;
        _workerPool.terminate();
        _workerPool = null;
    }

    /**
     * 是否允许尝试 OffscreenCanvas 完整管线；统一由 BrowserSupport 记录预检/运行期失败。
     * @returns {boolean}
     */
    function canUseOffscreenPipeline() {
        return BrowserSupport.canTry('offscreen');
    }

    /**
     * 预检：用正式 Worker 源码处理一张 2×2 测试图，实际走一遍 convertToBlob 管线。
     * @returns {Promise<boolean>}
     */
    async function probeOffscreenPipeline() {
        if (!BrowserSupport.canTry('offscreen')) return false;
        try {
            const testCanvas = new OffscreenCanvas(2, 2);
            const testCtx = testCanvas.getContext('2d', { willReadFrequently: true, premultipliedAlpha: false });
            if (!testCtx) return false;
            testCtx.fillStyle = '#000';
            testCtx.fillRect(0, 0, 2, 2);
            const testBlob = await testCanvas.convertToBlob({ type: 'image/png' });
            const reply = await BrowserSupport.probeWorker(
                PIXEL_WORKER_CODE,
                {
                    mode: 'image',
                    blob: testBlob,
                    width: 2,
                    height: 2,
                    curve: hilbert2DPacked(2, 2),
                    offset: 0,
                    encrypt: false,
                    key: '2x2'
                }
            );
            return !!(reply && reply.blob instanceof Blob && reply.blob.size > 0);
        } catch (_) {
            return false;
        }
    }
    BrowserSupport.registerProbe('offscreen', probeOffscreenPipeline);

    // =============================================
    // 图片处理核心函数
    // =============================================

    /**
     * 共享还原逻辑：从 original 备份恢复，processSingleImage 和 processOneImageConcurrent 共用
     * @param {AppImageData} imageData
     */
    async function restoreImageData(imageData) {
        const originalBlob = await storage.get(`original_${imageData.id}`);
        if (!originalBlob) throw new Error(t('error.originalMissing'));
        // 懒写 current_：直接删除当前版本，读取时会回退 original_，省去一次整图写入
        await storage.delete(`current_${imageData.id}`);
        imageData.scrambleLevel = 0;
        imageData.format = (originalBlob.type || 'image/png').replace('image/', '').toUpperCase();
        imageData.size = originalBlob.size;
        await updateThumbnail(imageData.id, originalBlob);
        updateImageInfo(imageData.id);
    }

    /**
     * 处理完成后的统一收尾：写入当前 Blob → 更新元数据 → 刷新缩略图与信息展示
     * 串行降级路径与 Worker 并发路径共用，避免两处元数据记账逻辑漂移
     * @param {AppImageData} imageData - 图片数据对象
     * @param {HTMLCanvasElement|null} canvas - 已写入处理后像素的画布；OffscreenCanvas 路径为 null，
     *   未预生成缩略图时会从 Blob 重建
     * @param {Blob} newBlob - 已编码的 PNG
     * @param {string} operation - 'encrypt' | 'decrypt'
     * @param {{ blob: Blob, layoutKey: string, maxWidth: number, maxHeight: number } | null} [thumbInfo] - 图像 Worker 预生成的缩略图
     */
    async function commitProcessedResult(imageData, canvas, newBlob, operation, thumbInfo) {
        await storage.set(`current_${imageData.id}`, newBlob);

        // 仅在存储成功后更新元数据，避免写入失败时级别与实际 Blob 错位
        imageData.scrambleLevel = (imageData.scrambleLevel || 0) + (operation === 'encrypt' ? 1 : -1);
        imageData.format = 'PNG';
        imageData.size = newBlob.size;

        // Worker 已同时生成缩略图时直接写缓存并绘制小图，避免主线程再解码整张结果 PNG；
        // 布局在任务期间发生变化、或 Worker 未生成缩略图时，回退到常规路径。
        let thumbApplied = false;
        if (thumbInfo && thumbInfo.blob && typeof applyPrecomputedThumbnail === 'function') {
            try {
                thumbApplied = await applyPrecomputedThumbnail(imageData.id, thumbInfo.blob, thumbInfo);
            } catch (_) {
                thumbApplied = false;
            }
        }
        if (!thumbApplied) await updateThumbnail(imageData.id, newBlob, canvas);
        updateImageInfo(imageData.id);
    }

    /**
     * 尝试把完整图像处理管线（解码、置换、编码）交给 Worker 内的 OffscreenCanvas。
     * 成功后直接提交结果并返回 true；任何能力或 Worker 失败都返回 false，由调用方走原主线程路径。
     * @param {AppImageData} imageData
     * @param {string} operation
     * @param {WorkerPool} pool
     * @returns {Promise<boolean>}
     */
    async function tryProcessImageOffscreen(imageData, operation, pool) {
        if (operation === 'restore' || !pool || pool.failed || !canUseOffscreenPipeline()) return false;

        let sourceBlob;
        try {
            sourceBlob = await storage.getCurrent(imageData.id);
        } catch (_) {
            return false;
        }
        if (!sourceBlob) return false;

        const width = imageData.width, height = imageData.height;
        // 网格模式下把缩略图目标尺寸一并交给 Worker，省掉结果 PNG 的整图二次解码；列表模式无缩略图可生成。
        /** @type {ThumbTask | null} */
        let thumbTask = null;
        if (typeof currentViewMode !== 'undefined' && currentViewMode !== 'list' &&
            typeof getThumbnailTarget === 'function' && typeof getThumbnailEncodeParams === 'function') {
            try {
                const target = getThumbnailTarget(imageData.id);
                if (target && target.maxWidth > 0 && target.maxHeight > 0) {
                    const [mime, quality] = await getThumbnailEncodeParams();
                    thumbTask = {
                        maxWidth: target.maxWidth,
                        maxHeight: target.maxHeight,
                        mime: mime,
                        quality: quality,
                        layoutKey: target.metrics.key
                    };
                }
            } catch (_) {
                thumbTask = null;
            }
        }

        let result;
        try {
            const { curve, offset } = await getCachedCurveAsync(width, height);
            result = await pool.processImage({
                blob: sourceBlob,
                width: width,
                height: height,
                curve: curve,
                offset: offset,
                key: width + 'x' + height,
                encrypt: operation === 'encrypt',
                thumb: thumbTask
            });
        } catch (error) {
            // 尺寸不一致只影响当前图片；其他异常（能力不支持、Worker 崩溃等）后续直接回退
            if (!error || error.code !== 'SIZE_MISMATCH') BrowserSupport.disable('offscreen');
            return false;
        }
        const newBlob = result && result.blob;
        if (!(newBlob instanceof Blob)) {
            BrowserSupport.disable('offscreen');
            return false;
        }
        BrowserSupport.markAvailable('offscreen');

        const thumbInfo = thumbTask && result.thumbBlob instanceof Blob
            ? { blob: result.thumbBlob, layoutKey: thumbTask.layoutKey, maxWidth: thumbTask.maxWidth, maxHeight: thumbTask.maxHeight }
            : null;
        await commitProcessedResult(imageData, null, newBlob, operation, thumbInfo);
        return true;
    }

    /**
     * 解码当前图片并准备可复用的画布与像素数据，供串行路径和 Worker 路径共用。
     * 调用方负责在 finally 中关闭 bitmap 并归还 canvas。
     * @param {AppImageData} imageData - 图片数据对象
     * @returns {Promise<{bitmap: ImageBitmap, canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, imgData: ImageData}>}
     */
    async function prepareImageForPixelOperation(imageData) {
        const sourceBlob = await storage.getCurrent(imageData.id);
        if (!sourceBlob) throw new Error(t('error.dataMissing'));

        const bitmap = await createImageBitmap(sourceBlob, { premultiplyAlpha: 'none' });
        let canvas = null;
        let prepared = false;
        try {
            canvas = getCanvasFromPool(bitmap.width, bitmap.height);
            const ctx = drawBitmapToCanvas(canvas, bitmap, { willReadFrequently: true });
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            prepared = true;
            return { bitmap, canvas, ctx, imgData };
        } finally {
            if (!prepared) {
                if (canvas) releaseCanvasToPool(canvas);
                bitmap.close();
            }
        }
    }

    /**
     * 处理单张图片（串行版本，Worker 不可用时降级使用）
     * @param {AppImageData} imageData
     * @param {string} operation
     */
    async function processSingleImage(imageData, operation) {
        if (operation === 'restore') { await restoreImageData(imageData); return; }
        if (canUseOffscreenPipeline()) {
            const pool = getWorkerPool();
            if (!pool.failed && await tryProcessImageOffscreen(imageData, operation, pool)) return;
        }

        // 曲线生成与图片解码并行；尺寸异常时再用解码后的真实尺寸重新取曲线。
        const metaWidth = imageData.width, metaHeight = imageData.height;
        const curvePromise = getCachedCurveAsync(metaWidth, metaHeight);
        void curvePromise.catch(() => {});
        const { bitmap, canvas, ctx, imgData } = await prepareImageForPixelOperation(imageData);
        try {
            const totalPixels = canvas.width * canvas.height;
            const curveData = (canvas.width === metaWidth && canvas.height === metaHeight)
                ? await curvePromise
                : await getCachedCurveAsync(canvas.width, canvas.height);
            const curve = unpackCurve(curveData.curve);

            const srcU32 = new Uint32Array(imgData.data.buffer, imgData.data.byteOffset, totalPixels);
            const newImageData = new ImageData(canvas.width, canvas.height);
            const dstU32 = new Uint32Array(newImageData.data.buffer);

            // 按曲线序推进，与 Worker 内实现完全一致
            permutePixelsByCurve(srcU32, dstU32, curve, curveData.offset, operation === 'encrypt');

            ctx.putImageData(newImageData, 0, 0);

            // 生成新 Blob (PNG 格式存储)
            const newBlob = await canvasToBlobPromise(canvas, 'image/png');
            await commitProcessedResult(imageData, canvas, newBlob, operation);
        } finally {
            if (bitmap) bitmap.close();
            releaseCanvasToPool(canvas);
        }
    }

    /** Worker 池失效后的主线程回退队列，避免多个大图同时在主线程解码/编码。 */
    let serialFallbackTail = Promise.resolve();

    /**
     * @param {AppImageData} imageData
     * @param {string} operation
     * @returns {Promise<void>}
     */
    function processSingleImageSerialized(imageData, operation) {
        const run = serialFallbackTail.then(() => processSingleImage(imageData, operation));
        serialFallbackTail = run.catch(() => {});
        return run;
    }

    /**
     * 并发单张图片处理（Worker 池版本）
     * 优先使用 Worker 内 OffscreenCanvas 完成完整图像管线；不可用或失败时回退主线程路径。
     * 阶段 1（主线程）：storage.get → createImageBitmap → getImageData → 提取 srcBuffer
     * 阶段 2（Worker）：按曲线序置换 dst[curve[i]] = src[curve[i ± offset]]
     * 阶段 3（主线程）：new ImageData → putImageData → encode PNG → storage.set → updateThumbnail
     * @param {AppImageData} imageData - 图片数据对象
     * @param {string} operation - 操作类型：'encrypt'|'decrypt'|'restore'
     * @param {WorkerPool} pool - Worker 池实例
     */
    async function processOneImageConcurrent(imageData, operation, pool) {
        if (operation === 'restore') { await restoreImageData(imageData); return; }
        if (await tryProcessImageOffscreen(imageData, operation, pool)) return;
        // 批处理期间 Worker 池可能因崩溃且重建失败而失效，剩余任务改走串行路径。
        if (pool.failed) {
            await processSingleImageSerialized(imageData, operation);
            return;
        }

        // 曲线生成与图片解码并行；尺寸异常时再用解码后的真实尺寸重新取曲线。
        const metaWidth = imageData.width, metaHeight = imageData.height;
        const curvePromise = getCachedCurveAsync(metaWidth, metaHeight);
        void curvePromise.catch(() => {});
        // --- 阶段 1：I/O 读取 + 解码（主线程）---
        const { bitmap, canvas, ctx, imgData } = await prepareImageForPixelOperation(imageData);
        try {
            const totalPixels = canvas.width * canvas.height;
            // 直接把 ImageData 的 ArrayBuffer 交给 Worker（Transferable 零拷贝）。
            // getImageData 返回的 ImageData 独占其 buffer，画布不会共享同一块内存，
            // 且置换完成后不再使用 imgData（写回走的是 Worker 返回的 dstBuffer），
            // 因此无需复制；51 MP 图可省下一次 205 MB 拷贝（约 48 ms）。
            // 仅当 buffer 不是从偏移 0 开始时退回复制（规范未保证，实测 Chrome 恒为 0）。
            const buf = imgData.data.buffer;
            const srcBuffer = (imgData.data.byteOffset === 0 && imgData.data.byteLength === buf.byteLength)
                ? buf
                : buf.slice(imgData.data.byteOffset, imgData.data.byteOffset + imgData.data.byteLength);

            // --- 阶段 2：像素置换（Worker 池）---
            // 曲线按尺寸复用，偏移与方向随任务传入
            const { curve, offset } = (canvas.width === metaWidth && canvas.height === metaHeight)
                ? await curvePromise
                : await getCachedCurveAsync(canvas.width, canvas.height);
            const dstBuffer = await pool.process({
                srcBuffer: srcBuffer,
                curve: curve,
                offset: offset,
                key: canvas.width + 'x' + canvas.height,
                encrypt: operation === 'encrypt',
                totalPixels: totalPixels
            });

            // --- 阶段 3：写回 + 编码 + 存储（主线程）---
            const newImageData = new ImageData(
                new Uint8ClampedArray(dstBuffer),
                canvas.width,
                canvas.height
            );
            ctx.putImageData(newImageData, 0, 0);

            const newBlob = await canvasToBlobPromise(canvas, 'image/png');
            // 编码完成后画布内容已固化，dstBuffer 不再被读写，可归还给池复用到下一轮。
            // 必须放在 putImageData 之后且等编码完成：并发批量时若提前归还，
            // 下一任务可能在本任务画布完成快照前覆写该缓冲。
            pool.recycle(dstBuffer);
            await commitProcessedResult(imageData, canvas, newBlob, operation);
        } finally {
            if (bitmap) bitmap.close();
            releaseCanvasToPool(canvas);
        }
    }

    /**
     * 并发批量处理图片（Worker 池 + 并发 I/O）
     * 替代 forEachTargetImage 中串行 await，实现流水线重叠
     * 按 processOrder 顺序遍历，并发数 = Worker 数量 × 2
     * @param {string} operation - 操作类型：'encrypt'|'decrypt'|'restore'
     * @returns {Promise<boolean|null>} true=处理完成，null=无目标（计时器未启动）
     */
    async function processBatchConcurrent(operation) {
        const targetIds = guardEmptySelection();
        if (!targetIds) return null;


        const targetSet = new Set(targetIds);

        // 按 processOrder 顺序收集目标图片
        // 使用 Map 快照防御 images 数组在构建期间被外部修改（如并发删除导致索引失效）
        // 与 forEachTargetImage 的 Map 快照模式保持一致
        const imageMap = new Map(images.map(item => [item.id, item]));
        const tasks = [];
        const seen = new Set();
        for (let i = 0; i < processOrder.length; i++) {
            const idx = processOrder[i];
            // 防御性边界检查：processOrder 索引可能因 images 变更而越界
            if (idx < 0 || idx >= images.length) continue;
            const imgData = images[idx];
            if (!imgData || !targetSet.has(imgData.id) || seen.has(imgData.id)) continue;
            seen.add(imgData.id);
            tasks.push(imgData);
        }
        // 补充 processOrder 中可能遗漏的目标图片（防御 processOrder 未及时同步的场景）
        for (const id of targetIds) {
            if (seen.has(id)) continue;
            const imgData = imageMap.get(id);
            if (imgData) {
                tasks.push(imgData);
                seen.add(id);
            }
        }

        if (tasks.length === 0) {
            showTempStatus(t('toast.selectFirst'));
            return null;
        }

        batchStatusEl.innerHTML = '<div class="loading"></div> ' + t('progress.processing', { n: tasks.length });

        startProcessingTimer(tasks.length, operation);

        refreshWorkerPoolForThreadCount();
        const pool = getWorkerPool();

        // Worker 池不可用（如 file:// 协议下 Chrome 拒绝 Worker），降级到串行处理
        const useSerial = pool.failed;
        if (useSerial && getWorkerThreadCount() > 0 && !workerFallbackWarned) {
            workerFallbackWarned = true;
            logWarn(t('log.worker.label'), t('log.worker.unavailableSerial'));
        }

        // 并行批处理采用最长任务优先（LPT）：按像素面积降序启动，避免最大图片排在最后拖尾。
        // 大图占满一个 Worker 槽位但不再额外预取第二张，保持全部 Worker 参与且限制内存峰值。
        if (!useSerial) {
            tasks.sort((a, b) => (b.width * b.height) - (a.width * a.height));
        }

        // 并发限制：Worker 数量的 2 倍（Worker 跑像素时，主线程可预读/编码下一张）
        const maxSlots = Math.max(1, pool.size * 2);
        const semaphore = useSerial ? null : new Semaphore(maxSlots);
        let successCount = 0, failureCount = 0;
        let completed = 0;
        const progressThrottle = createProgressThrottleState();

        // 串行降级与 Worker 并发共用失败日志、卡片遮罩和进度记录
        const runTask = async function(/** @type {AppImageData} */ imageData) {
            const item = getImageItemEl(imageData.id);
            const overlay = item ? showProcessingOverlay(item) : null;
            let acquiredWeight = 0;
            try {
                if (semaphore) {
                    const weight = getBatchTaskWeight(imageData, maxSlots);
                    await semaphore.acquire(weight);
                    acquiredWeight = weight;
                }
                if (useSerial) await processSingleImage(imageData, operation);
                else await processOneImageConcurrent(imageData, operation, pool);
                successCount++;
            } catch (error) {
                failureCount++;
                logError(imageData.name, t('log.common.processFailed', { msg: error.message || t('error.unknown') }));
            } finally {
                if (overlay) overlay.remove();
                completed++;
                try {
                    await updateProgressStatusThrottled(batchStatusEl, completed, tasks.length, 'action.process', progressThrottle);
                } finally {
                    if (acquiredWeight > 0) semaphore.release(acquiredWeight);
                }
            }
        };

        if (useSerial) {
            for (const imageData of tasks) await runTask(imageData);
        } else {
            await Promise.allSettled(tasks.map(runTask));
        }

        showBatchStatus(successCount, failureCount, 'action.process');
        return true;
    }
