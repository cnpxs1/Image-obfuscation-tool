// 图片混淆工具 — 希尔伯特空间填充曲线算法
// =============================================
//
// 逻辑分为三部分：
// 1. 曲线缓存与曲线 Worker 池：按尺寸缓存紧凑曲线，并异步预生成；
// 2. 紧凑曲线展开：像素置换前还原为完整 Uint32Array；
// 3. 曲线构造：矩形细分 → 模板/线段 → 2bit 方向码与稀疏异常表。
//
// 曲线缓存有两种格式：
// 1. 小图（≤128×128）沿用 PackedCurve：每字节从低位起保存 4 个 2bit 方向码
//    （0:+1，1:-1，2:+width，3:-width）；first 为首像素线性索引，
//    exceptions 为升序的 [步位置, 实际 delta] 列表。
// 2. 大图为 TemplateCurve：只保存模板字典与少量模板/线段命令，字节数更少；
//    Worker 消费前仍先还原成完整 Uint32Array，之后复用同一条置换热路径。
//
// 遍历、模板、紧凑写出与展开函数会被序列化并注入 Worker；
// 注入时必须把它们依赖的函数一并放入源码，不能引用未注入的函数或外层常量。
//
// unpackCurve() 的按字节四步展开及各异常分支是性能特化，
// 重复代码用于保持 V8 直线循环的优化效果，不应合并成通用 helper。

    // 希尔伯特曲线缓存 — LFU-Aging 策略（新条目以平均频率起步 + 周期性老化）
    // 小图缓存 2bit/步紧凑曲线，大图缓存模板命令计划，不再保存完整 Uint32Array：
    // 5143 万像素（9207×5586）的模板缓存约 291KB，可同时保留更多不同尺寸。
    const curveCache = new Map();
    const MAX_CACHE_SIZE = 128;
    // 小图 2bit 曲线约占 0.25 字节/像素，大图模板计划更小（另加极少量异常表）。
    // 仍保留字节预算，避免大量超大图曲线占满内存。
    const MAX_CACHE_BYTES = 256 * 1024 * 1024;
    let curveCacheBytes = 0;
    let accessCounter = 0, cacheHits = 0, cacheMisses = 0, cacheEvictions = 0;
    /** @type {Array<{worker: Worker, busy: boolean}>} */
    let curveWorkerEntries = [];
    let curveWorkerUrl = null;
    let curveWorkerNextId = 0;
    /** @type {Map<number, { resolve: (curve: CurveData) => void, reject: (reason?: any) => void }>} */
    const curveWorkerPending = new Map();
    /** @type {Array<{id: number, width: number, height: number}>} */
    const curveWorkerQueue = [];
    /** @type {Map<string, Promise<{curve: CurveData, offset: number}>>} */
    const curveAsyncPending = new Map();

    /**
     * 曲线遍历写出器：遍历器只负责细分并回调模板/线段，具体写出方式由 sink 决定。
     * @typedef {{
     *   template: (base: number, cellW: number, cellH: number, sX1: number, sY1: number, sX2: number, sY2: number) => void,
     *   line: (start: number, step: number, count: number) => void
     * }} CurveSink
     */
    /**
     * 紧凑曲线模式下的模板：内部方向码与起止偏移。
     * @typedef {{ firstOffset: number, lastOffset: number, codes: Uint8Array, localExceptions: number[] }} PackedCurveTemplate
     */

    function logCacheStats() {
        const q = cacheHits + cacheMisses;
        if (!q) return;
        const size = curveCache.size;
        const frequencies = [...curveCache.values()].map(e => e.frequency);
        const stats = {
            hitRate: (cacheHits / q * 100).toFixed(1),
            hits: cacheHits,
            q: q,
            size: size,
            max: MAX_CACHE_SIZE + '条/' + (MAX_CACHE_BYTES / 1048576) + 'MB',
            minF: size ? Math.min(...frequencies) : 0,
            maxF: size ? Math.max(...frequencies) : 0,
            evictions: cacheEvictions,
            access: accessCounter
        };
        logDebug(t('log.curveCache.label'), t('log.curveCache.stats', stats));
    }

    // ── 紧凑曲线展开 ──
    /**
     * 把模板命令格式的紧凑缓存还原成完整索引。
     * 该函数会被注入到像素 Worker，必须保持自包含。
     * @param {TemplateCurve} enc
     * @returns {Uint32Array}
     */
    function unpackTemplateCurve(enc) {
        const n = enc.totalPixels;
        const out = new Uint32Array(n);
        if (n === 0) return out;
        const width = enc.width;
        const deltas = [1, -1, width, -width];
        const templateCount = enc.templateFirst.length;
        /** @type {Int32Array[]} */
        const templateOffsets = new Array(templateCount);

        // 先还原每种模板的相对偏移；模板像素通常远少于整图，可一次解码后复用。
        for (let t = 0; t < templateCount; t++) {
            const len = enc.templateLengths[t];
            const offsets = new Int32Array(len);
            if (len > 0) {
                let pixel = enc.templateFirst[t];
                offsets[0] = pixel;
                const codeBase = enc.templateCodeOffsets[t];
                const exceptionStart = enc.templateExceptionOffsets[t];
                const exceptionEnd = enc.templateExceptionOffsets[t + 1];
                let exceptionPos = exceptionStart;
                let outPos = 1;
                for (let k = 0; k < len - 1; k++) {
                    if (exceptionPos < exceptionEnd && enc.templateExceptions[exceptionPos] === k) {
                        pixel += enc.templateExceptions[exceptionPos + 1];
                        exceptionPos += 2;
                    } else {
                        const byte = enc.templateCodes[codeBase + (k >> 2)];
                        pixel += deltas[(byte >> ((k & 3) << 1)) & 3];
                    }
                    offsets[outPos++] = pixel;
                }
            }
            templateOffsets[t] = offsets;
        }

        // 按命令顺序写回完整索引：模板命令整段复制相对偏移，线段命令逐点步进。
        let outPos = 0;
        const commandCount = enc.commandLengths.length;
        for (let c = 0; c < commandCount; c++) {
            const len = enc.commandLengths[c];
            const templateId = enc.templateIds[c];
            if (templateId >= 0) {
                const offsets = templateOffsets[templateId];
                const base = enc.origins[c];
                for (let j = 0; j < len; j++) out[outPos++] = base + offsets[j];
            } else {
                let pixel = enc.origins[c];
                const step = deltas[enc.stepCodes[c]];
                for (let j = 0; j < len; j++) {
                    out[outPos++] = pixel;
                    pixel += step;
                }
            }
        }
        return out;
    }

    /**
     * 把紧凑曲线还原成可供置换使用的 Uint32Array。
     * 该函数会被注入到像素 Worker，必须保持自包含。
     * @param {CurveData} enc
     * @returns {Uint32Array}
     */
    function unpackCurve(enc) {
        if (enc.format === 'template') {
            return unpackTemplateCurve(/** @type {TemplateCurve} */ (enc));
        }
        const n = enc.totalPixels;
        const out = new Uint32Array(n);
        if (n === 0) return out;
        const packed = enc.packed;
        const exceptions = enc.exceptions;
        const width = enc.width;
        let ptr = enc.first;
        out[0] = ptr;
        // 三条分支按异常步数量拆分，展开结果完全一致：
        // 0 个异常走连续字节展开，1 个走直线快速路径，更多走通用分段。
        if (exceptions.length === 0) {
            // 一个 packed 字节正好包含 4 步；预计算 4 个步长后按字节展开，
            // 避免每一步重复做位偏移和四分支判断。只用于无异常步长的曲线。
            const deltas = [1, -1, width, -width];
            const steps = n - 1;
            let s = 0, i = 1;
            for (; s + 3 < steps; s += 4) {
                const b = packed[s >> 2];
                ptr += deltas[b & 3];
                out[i++] = ptr;
                ptr += deltas[(b >> 2) & 3];
                out[i++] = ptr;
                ptr += deltas[(b >> 4) & 3];
                out[i++] = ptr;
                ptr += deltas[(b >> 6) & 3];
                out[i++] = ptr;
            }
            for (; s < steps; s++) {
                const code = (packed[s >> 2] >> ((s & 3) << 1)) & 3;
                ptr += deltas[code];
                out[i++] = ptr;
            }
            return out;
        }
        if (exceptions.length === 2) {
            // 单异常步直线展开：V8 对无外层分段的直线循环优化更好，实测比通用分段快约 1.3×。
            const deltas = [1, -1, width, -width];
            const steps = n - 1;
            const exStep = exceptions[0];
            const exDelta = exceptions[1];
            let s = 0, i = 1;
            for (; s + 3 < exStep; s += 4) {
                const b = packed[s >> 2];
                ptr += deltas[b & 3];
                out[i++] = ptr;
                ptr += deltas[(b >> 2) & 3];
                out[i++] = ptr;
                ptr += deltas[(b >> 4) & 3];
                out[i++] = ptr;
                ptr += deltas[(b >> 6) & 3];
                out[i++] = ptr;
            }
            for (; s < exStep; s++) {
                const code = (packed[s >> 2] >> ((s & 3) << 1)) & 3;
                ptr += deltas[code];
                out[i++] = ptr;
            }
            ptr += exDelta;
            out[exStep + 1] = ptr;
            s = exStep + 1;
            i = exStep + 2;
            while (s < steps && (s & 3) !== 0) {
                const code = (packed[s >> 2] >> ((s & 3) << 1)) & 3;
                ptr += deltas[code];
                out[i++] = ptr;
                s++;
            }
            for (; s + 3 < steps; s += 4) {
                const b = packed[s >> 2];
                ptr += deltas[b & 3];
                out[i++] = ptr;
                ptr += deltas[(b >> 2) & 3];
                out[i++] = ptr;
                ptr += deltas[(b >> 4) & 3];
                out[i++] = ptr;
                ptr += deltas[(b >> 6) & 3];
                out[i++] = ptr;
            }
            for (; s < steps; s++) {
                const code = (packed[s >> 2] >> ((s & 3) << 1)) & 3;
                ptr += deltas[code];
                out[i++] = ptr;
            }
            return out;
        }
        // 通用异常步处理：按异常步把曲线切成若干普通步区间，每段内部按字节展开
        // 4 步（对齐前先跑少量标量步），异常处只应用一次 delta。
        const deltas = [1, -1, width, -width];
        const steps = n - 1;
        let s = 0, i = 1, ei = 0;
        while (true) {
            const exStep = ei < exceptions.length ? exceptions[ei] : steps;
            while (s < exStep && (s & 3) !== 0) {
                const code = (packed[s >> 2] >> ((s & 3) << 1)) & 3;
                ptr += deltas[code];
                out[i++] = ptr;
                s++;
            }
            for (; s + 3 < exStep; s += 4) {
                const b = packed[s >> 2];
                ptr += deltas[b & 3];
                out[i++] = ptr;
                ptr += deltas[(b >> 2) & 3];
                out[i++] = ptr;
                ptr += deltas[(b >> 4) & 3];
                out[i++] = ptr;
                ptr += deltas[(b >> 6) & 3];
                out[i++] = ptr;
            }
            for (; s < exStep; s++) {
                const code = (packed[s >> 2] >> ((s & 3) << 1)) & 3;
                ptr += deltas[code];
                out[i++] = ptr;
            }
            if (ei >= exceptions.length) break;
            ptr += exceptions[ei + 1];
            out[exStep + 1] = ptr;
            s = exStep + 1;
            i = exStep + 2;
            ei += 2;
        }
        return out;
    }

    // ── 紧凑曲线缓存（LFU-Aging） ──
    /**
     * @param {PackedCurve} enc
     * @returns {number}
     */
    function packedCurveByteSize(enc) {
        return enc.packed.byteLength + enc.exceptions.length * 4;
    }

    /**
     * 模板曲线各缓冲区占用的总字节数。
     * @param {TemplateCurve} enc
     * @returns {number}
     */
    function templateCurveByteSize(enc) {
        return enc.origins.byteLength + enc.commandLengths.byteLength +
            enc.templateIds.byteLength + enc.stepCodes.byteLength +
            enc.templateFirst.byteLength + enc.templateLengths.byteLength +
            enc.templateCodeOffsets.byteLength + enc.templateCodes.byteLength +
            enc.templateExceptionOffsets.byteLength + enc.templateExceptions.byteLength;
    }

    /**
     * 两种曲线缓存格式统一按缓冲区字节数计入 LFU 缓存预算。
     * @param {CurveData} enc
     * @returns {number}
     */
    function curveByteSize(enc) {
        return enc.format === 'template'
            ? templateCurveByteSize(/** @type {TemplateCurve} */ (enc))
            : packedCurveByteSize(/** @type {PackedCurve} */ (enc));
    }

    /**
     * 把已生成的紧凑曲线按 LFU-Aging 规则写入缓存；若同尺寸已存在则直接复用现有条目。
     * @param {string} key
     * @param {CurveData} curve
     * @returns {{curve: CurveData, offset: number}}
     */
    function storeCurveInCache(key, curve) {
        const existing = curveCache.get(key);
        if (existing) return existing.data;

        const offset = Math.round((Math.sqrt(5) - 1) / 2 * curve.totalPixels);
        // 淘汰：同时受条数与字节预算约束，但至少保留一条
        // （否则超预算的巨图会每次都被淘汰、每次重新生成）
        const newBytes = curveByteSize(curve);
        while (curveCache.size > 0 &&
               (curveCache.size >= MAX_CACHE_SIZE || curveCacheBytes + newBytes > MAX_CACHE_BYTES)) {
            let m = Infinity, o = Infinity, v = null;
            for (const [k, e] of curveCache) {
                e.frequency >>= 1;  // 老化
                if (e.frequency < m || (e.frequency === m && e.lastAccess < o))
                    { m = e.frequency; o = e.lastAccess; v = k; }
            }
            if (v === null) break;
            curveCacheBytes -= curveByteSize(curveCache.get(v).data.curve);
            curveCache.delete(v);
            cacheEvictions++;
        }
        let s = 0;
        for (const e of curveCache.values()) s += e.frequency;
        const n = curveCache.size;
        const data = { curve: curve, offset };
        curveCache.set(key, { data, frequency: n ? Math.max(1, Math.ceil(s / n)) : 1, lastAccess: accessCounter });
        curveCacheBytes += newBytes;
        return data;
    }

    /**
     * 获取指定尺寸的紧凑曲线与偏移（带 LFU-Aging 缓存）。
     * @param {number} width
     * @param {number} height
     * @returns {{curve: CurveData, offset: number}}
     */
    function getCachedCurveEntry(width, height) {
        const key = `${width}x${height}`;
        accessCounter++;
        const isLog = logLevel === 'log',
            shouldLog = isLog && accessCounter % (MAX_CACHE_SIZE * 2) === 0;
        if (curveCache.has(key)) {
            cacheHits++;
            const entry = curveCache.get(key);
            entry.frequency++;
            entry.lastAccess = accessCounter;
            if (shouldLog) logCacheStats();
            return entry.data;
        }
        cacheMisses++;
        const curve = buildCompactCurve(width, height);
        const data = storeCurveInCache(key, curve);
        if (shouldLog) logCacheStats();
        return data;
    }

    /**
     * 同步获取完整曲线（主线程串行路径与兼容调用使用）。
     *
     * 混淆/还原按曲线序推进：dst[curve[i]] = src[curve[(i ± offset + total) % total]]。
     * 相比 gather 表，读、写沿同一条空间连续路径，缓存行可复用，4K 置换约快 2 倍，
     * 且缓存只需保留一张表。
     *
     * @param {number} width
     * @param {number} height
     * @returns {{curve: Uint32Array, offset: number}}
     */
    function getCachedCurve(width, height) {
        const data = getCachedCurveEntry(width, height);
        return { curve: unpackCurve(data.curve), offset: data.offset };
    }

    // ── 曲线 Worker：源码注入、池与并发请求 ──
    /**
     * 曲线 Worker 的源码；主线程预检与实际任务共用。
     * 注入顺序：遍历/模板辅助 → 两种曲线写出器 → 格式选择与转移缓冲区收集。
     * @returns {string}
     */
    function buildCurveWorkerSource() {
        return [
            'const traverseCurveRect = ' + traverseCurveRect.toString() + ';',
            'const createOrderSink = ' + createOrderSink.toString() + ';',
            'const buildTemplateOffsets = ' + buildTemplateOffsets.toString() + ';',
            'const directionCodeOf = ' + directionCodeOf.toString() + ';',
            'const traverseCurveForSize = ' + traverseCurveForSize.toString() + ';',
            'const createPackedSink = ' + createPackedSink.toString() + ';',
            'const hilbert2DPacked = ' + hilbert2DPacked.toString() + ';',
            'const createTemplateCurveSink = ' + createTemplateCurveSink.toString() + ';',
            'const hilbert2DTemplate = ' + hilbert2DTemplate.toString() + ';',
            'const templateCurveByteSize = ' + templateCurveByteSize.toString() + ';',
            'const collectCurveTransferables = ' + collectCurveTransferables.toString() + ';',
            'const buildCompactCurve = ' + buildCompactCurve.toString() + ';',
            'self.onmessage = function(e) {',
            '    const d = e.data;',
            '    try {',
            '        const curve = buildCompactCurve(d.width, d.height);',
            '        self.postMessage({ id: d.id, curve: curve }, collectCurveTransferables(curve));',
            '    } catch (err) {',
            "        self.postMessage({ id: d.id, error: String((err && err.message) || err) });",
            '    }',
            '};'
        ].join('\n');
    }

    /**
     * 曲线 Worker 数量：保留足够主线程/像素 Worker 的余量，最多 4 个并行生成。
     * @returns {number}
     */
    function getCurveWorkerCount() {
        const hc = navigator.hardwareConcurrency || 2;
        return Math.min(4, Math.max(1, Math.floor(hc / 2) - 1));
    }

    /**
     * 终止一组曲线 Worker 并释放对应的 Blob URL。
     * 这里只释放底层资源；池引用、待处理请求和队列由调用方处理。
     * @param {Array<{worker: Worker, busy: boolean}>} entries
     * @param {string} url
     */
    function releaseCurveWorkerResources(entries, url) {
        for (const entry of entries) {
            try { entry.worker.terminate(); } catch (_) { /* 忽略清理失败 */ }
        }
        if (url) URL.revokeObjectURL(url);
    }

    /**
     * 创建并复用曲线生成 Worker 池；不可用或创建失败时返回空数组，由调用方回退主线程。
     * Worker 内注入模板辅助函数与 hilbert2DPacked，与主线程共用同一份源码。
     * @returns {Array<{worker: Worker, busy: boolean}>}
     */
    function ensureCurveWorkers() {
        if (curveWorkerEntries.length > 0) return curveWorkerEntries;
        if (!BrowserSupport.canTry('curve')) return [];

        let url = '';
        /** @type {Array<{worker: Worker, busy: boolean}>} */
        const entries = [];
        try {
            const source = buildCurveWorkerSource();
            url = URL.createObjectURL(new Blob([source], { type: 'application/javascript' }));
            const count = getCurveWorkerCount();
            for (let i = 0; i < count; i++) {
                entries.push({ worker: new Worker(url), busy: false });
            }
        } catch (e) {
            releaseCurveWorkerResources(entries, url);
            BrowserSupport.disable('curve');
            return [];
        }

        curveWorkerUrl = url;
        curveWorkerEntries = entries;
        for (const entry of entries) {
            entry.worker.onmessage = function(/** @type {MessageEvent} */ e) {
                handleCurveWorkerMessage(entry, e);
            };
            entry.worker.onerror = function(err) { failCurveWorkers(err); };
            entry.worker.onmessageerror = function() { failCurveWorkers(new Error('curve worker message error')); };
        }
        return entries;
    }

    /**
     * @param {{worker: Worker, busy: boolean}} entry
     * @param {MessageEvent} e
     */
    function handleCurveWorkerMessage(entry, e) {
        entry.busy = false;
        const data = e.data;
        if (data) {
            const pending = curveWorkerPending.get(data.id);
            if (pending) {
                curveWorkerPending.delete(data.id);
                if (data.error) pending.reject(new Error(data.error));
                else {
                    pending.resolve(data.curve);
                    BrowserSupport.markAvailable('curve');
                }
            }
        }
        dispatchCurveQueue();
    }

    /** 把队列中的曲线请求派发给空闲 Worker。 */
    function dispatchCurveQueue() {
        while (curveWorkerQueue.length > 0) {
            let idle = null;
            for (let i = 0; i < curveWorkerEntries.length; i++) {
                if (!curveWorkerEntries[i].busy) {
                    idle = curveWorkerEntries[i];
                    break;
                }
            }
            if (!idle) return;
            const task = curveWorkerQueue.shift();
            if (!task) return;
            idle.busy = true;
            try {
                idle.worker.postMessage(task);
            } catch (e) {
                failCurveWorkers(e);
                return;
            }
        }
    }

    /**
     * 拒绝并清空曲线 Worker 的全部在途请求。
     * @param {Error} error
     */
    function rejectCurveWorkerPending(error) {
        const pending = [...curveWorkerPending.values()];
        curveWorkerPending.clear();
        curveWorkerQueue.length = 0;
        for (const item of pending) item.reject(error);
    }

    /**
     * 标记曲线 Worker 池不可用：清理资源并拒绝所有等待中的生成请求，调用方会回退主线程。
     * @param {any} reason
     */
    function failCurveWorkers(reason) {
        BrowserSupport.disable('curve');
        const entries = curveWorkerEntries;
        const url = curveWorkerUrl;
        curveWorkerEntries = [];
        curveWorkerUrl = null;
        releaseCurveWorkerResources(entries, url);
        const message = (reason && reason.message) || String(reason || 'curve worker failed');
        const error = new Error(message);
        rejectCurveWorkerPending(error);
    }

    /**
     * @param {number} width
     * @param {number} height
     * @returns {Promise<CurveData>}
     */
    function requestCurveFromWorker(width, height) {
        if (ensureCurveWorkers().length === 0) {
            return Promise.reject(new Error('curve worker unavailable'));
        }
        return new Promise(function(resolve, reject) {
            const id = ++curveWorkerNextId;
            curveWorkerPending.set(id, { resolve: resolve, reject: reject });
            curveWorkerQueue.push({ id: id, width: width, height: height });
            dispatchCurveQueue();
        });
    }

    /**
     * 异步获取曲线：缓存命中直接返回；miss 时由曲线 Worker 池生成并打包，同尺寸并发请求共享一次生成。
     * Worker 不可用、创建失败或执行失败时回退主线程同步生成，功能保持不变。
     * @param {number} width
     * @param {number} height
     * @returns {Promise<{curve: CurveData, offset: number}>}
     */
    function getCachedCurveAsync(width, height) {
        const key = `${width}x${height}`;
        if (curveCache.has(key)) return Promise.resolve(getCachedCurveEntry(width, height));
        const pending = curveAsyncPending.get(key);
        if (pending) return pending;

        accessCounter++;
        const shouldLog = logLevel === 'log' && accessCounter % (MAX_CACHE_SIZE * 2) === 0;
        cacheMisses++;
        const request = requestCurveFromWorker(width, height)
            .then(packedCurve => {
                const data = storeCurveInCache(key, packedCurve);
                if (shouldLog) logCacheStats();
                return data;
            })
            .catch((error) => {
                // 主动终止 Worker 池属于取消请求，不再回退主线程重复生成。
                if (error && error.code === 'CURVE_WORKER_TERMINATED') throw error;
                // Worker 不可用或失败：回退主线程同步生成紧凑曲线，并沿用本次 miss 记账。
                const cached = curveCache.get(key);
                if (cached) return cached.data;
                const curve = buildCompactCurve(width, height);
                const data = storeCurveInCache(key, curve);
                if (shouldLog) logCacheStats();
                return data;
            })
            .finally(() => {
                // 终止 Worker 池会提前清空映射并允许同尺寸重新发起请求，
                // 仅当当前映射仍指向本请求时再删除，避免误删新请求。
                if (curveAsyncPending.get(key) === request) curveAsyncPending.delete(key);
            });
        curveAsyncPending.set(key, request);
        return request;
    }

    /**
     * 导入完成后立即预生成所有缺失尺寸的曲线，并在每个唯一尺寸完成后回调进度。
     * 调用方负责等待返回的 Promise；完成后后续请求会直接命中紧凑曲线缓存，
     * 同尺寸的并发请求仍由 getCachedCurveAsync() 的 pending Promise 去重。
     * @param {Array<{width: number, height: number}>} imageList
     * @param {(completed: number, total: number) => void} [onProgress]
     * @returns {Promise<{total: number, completed: number, failed: number}>}
     */
    async function prewarmCurvesForImages(imageList, onProgress) {
        const empty = { total: 0, completed: 0, failed: 0 };
        if (!Array.isArray(imageList) || imageList.length === 0) return empty;
        const seen = new Set();
        const jobs = [];
        for (const image of imageList) {
            if (!image || !image.width || !image.height) continue;
            const key = image.width + 'x' + image.height;
            if (seen.has(key) || curveCache.has(key) || curveAsyncPending.has(key)) continue;
            seen.add(key);
            jobs.push({ width: image.width, height: image.height, pixels: image.width * image.height });
        }
        const total = jobs.length;
        if (total === 0) return empty;
        jobs.sort((a, b) => a.pixels - b.pixels);
        if (typeof onProgress === 'function') onProgress(0, total);

        if (!BrowserSupport.isAvailable('curve')) {
            // 能力状态可能仍是 unknown：等待预检完成再决定是否生成。
            if (typeof BrowserSupport.startPreflight === 'function') {
                try { await BrowserSupport.startPreflight(); } catch (_) { /* 预检失败按不可用处理 */ }
            }
            // 曲线 Worker 不可用时不做后台主线程生成，后续处理仍会走既有回退路径。
            if (!BrowserSupport.isAvailable('curve')) return { total: total, completed: 0, failed: 0 };
        }

        return new Promise(function(resolve) {
            // 只保留与曲线 Worker 数相同的在途请求，避免排满队列。
            const workerCount = Math.max(1, Math.min(getCurveWorkerCount(), total));
            let next = 0;
            let active = 0;
            let completed = 0;
            let failed = 0;
            const report = function() {
                if (typeof onProgress === 'function') onProgress(completed, total);
            };
            const pump = function() {
                while (active < workerCount && next < jobs.length) {
                    const job = jobs[next++];
                    const key = job.width + 'x' + job.height;
                    if (curveCache.has(key)) {
                        completed++;
                        report();
                        continue;
                    }
                    active++;
                    getCachedCurveAsync(job.width, job.height)
                        .then(function() {}, function() { failed++; })
                        .finally(function() {
                            active--;
                            completed++;
                            report();
                            pump();
                        });
                }
                if (next >= jobs.length && active === 0) {
                    resolve({ total: total, completed: completed, failed: failed });
                }
            };
            pump();
        });
    }

    /** 页面卸载时终止曲线 Worker 池、拒绝在途请求并释放 Blob URL。 */
    function terminateCurveWorker() {
        const entries = curveWorkerEntries;
        const url = curveWorkerUrl;
        curveWorkerEntries = [];
        curveWorkerUrl = null;
        releaseCurveWorkerResources(entries, url);
        const error = /** @type {Error & { code?: string }} */ (new Error('curve worker pool terminated'));
        error.code = 'CURVE_WORKER_TERMINATED';
        rejectCurveWorkerPending(error);
        curveAsyncPending.clear();
    }

    /**
     * 预检：用正式曲线 Worker 源码生成一条 2×2 紧凑曲线，再与主线程结果逐项比对。
     * @returns {Promise<boolean>}
     */
    async function probeCurveWorker() {
        if (!BrowserSupport.canTry('curve')) return false;
        const reply = await BrowserSupport.probeWorker(
            buildCurveWorkerSource(),
            { id: -1, width: 2, height: 2 }
        );
        if (!reply || !reply.curve || !reply.curve.packed) return false;
        const actual = /** @type {PackedCurve} */ (reply.curve);
        const expected = hilbert2DPacked(2, 2);
        if (actual.width !== expected.width || actual.height !== expected.height ||
            actual.totalPixels !== expected.totalPixels || actual.first !== expected.first ||
            actual.packed.length !== expected.packed.length ||
            actual.exceptions.length !== expected.exceptions.length) return false;
        for (let i = 0; i < expected.packed.length; i++) {
            if (actual.packed[i] !== expected.packed[i]) return false;
        }
        for (let i = 0; i < expected.exceptions.length; i++) {
            if (actual.exceptions[i] !== expected.exceptions[i]) return false;
        }
        return true;
    }
    BrowserSupport.registerProbe('curve', probeCurveWorker);

    // ── 主线程像素置换（与像素 Worker 内联实现等价） ──
    /**
     * 按曲线序置换像素（串行路径使用，Worker 内有等价内联实现）
     * @param {Uint32Array} srcU32 - 源像素
     * @param {Uint32Array} dstU32 - 目标像素
     * @param {Uint32Array} curve  - 曲线索引
     * @param {number} offset      - 黄金比例偏移
     * @param {boolean} encrypt    - true 混淆，false 还原
     */
    function permutePixelsByCurve(srcU32, dstU32, curve, offset, encrypt) {
        const total = curve.length;
        let i = 0, j;
        if (encrypt) {
            // 两个下标同步递增，避免每轮重复计算 i±offset
            j = total - offset;
            for (; i < offset; i++, j++) dstU32[curve[i]] = srcU32[curve[j]];
            j = 0;
            for (; i < total; i++, j++) dstU32[curve[i]] = srcU32[curve[j]];
        } else {
            const tail = total - offset;
            j = offset;
            for (; i < tail; i++, j++) dstU32[curve[i]] = srcU32[curve[j]];
            j = 0;
            for (; i < total; i++, j++) dstU32[curve[i]] = srcU32[curve[j]];
        }
    }

    // ── 曲线构造：矩形细分 → 模板/线段 → 紧凑方向码 ──
    /**
     * 按矩形细分遍历曲线（内部通用实现）。遍历器不关心输出是完整索引还是紧凑方向码，
     * 只在遇到模板或线段时回调 sink；模板生成与两种输出模式因此共享同一套细分规则。
     *
     * @param {number} w - 计算线性索引使用的图像宽度
     * @param {number} originX
     * @param {number} originY
     * @param {number} rootDx1
     * @param {number} rootDy1
     * @param {number} rootDx2
     * @param {number} rootDy2
     * @param {number} templateLimit
     * @param {CurveSink} sink
     */
    function traverseCurveRect(w, originX, originY, rootDx1, rootDy1, rootDx2, rootDy2, templateLimit, sink) {
        const initialDepth = Math.ceil(Math.log2(Math.max(
            Math.abs(rootDx1 + rootDy1),
            Math.abs(rootDx2 + rootDy2)
        ))) * 2 + 8;
        const stack = new Array(initialDepth * 6);
        stack[0] = originX; stack[1] = originY;
        stack[2] = rootDx1; stack[3] = rootDy1;
        stack[4] = rootDx2; stack[5] = rootDy2;
        let sp = 6;

        while (sp > 0) {
            sp -= 6;
            const x0 = stack[sp];
            const y0 = stack[sp + 1];
            const dx1 = stack[sp + 2];
            const dy1 = stack[sp + 3];
            const dx2 = stack[sp + 4];
            const dy2 = stack[sp + 5];

            const cellW = Math.abs(dx1 + dy1);
            const cellH = Math.abs(dx2 + dy2);
            const sX1 = /** @type {any} */ (dx1 > 0) - /** @type {any} */ (dx1 < 0);
            const sY1 = /** @type {any} */ (dy1 > 0) - /** @type {any} */ (dy1 < 0);
            const sX2 = /** @type {any} */ (dx2 > 0) - /** @type {any} */ (dx2 < 0);
            const sY2 = /** @type {any} */ (dy2 > 0) - /** @type {any} */ (dy2 < 0);

            // 面积足够小：整体交给模板写出，避免继续细分数十次重复的小子矩形。
            if (cellW * cellH <= templateLimit) {
                sink.template(y0 * w + x0, cellW, cellH, sX1, sY1, sX2, sY2);
                continue;
            }

            if (cellH === 1) {
                sink.line(y0 * w + x0, sX1 + sY1 * w, cellW);
                continue;
            }

            if (cellW === 1) {
                sink.line(y0 * w + x0, sX2 + sY2 * w, cellH);
                continue;
            }

            let hX1 = dx1 >> 1;
            let hY1 = dy1 >> 1;
            let hX2 = dx2 >> 1;
            let hY2 = dy2 >> 1;
            const halfW = Math.abs(hX1 + hY1);
            const halfH = Math.abs(hX2 + hY2);

            if (2 * cellW > 3 * cellH) {
                if ((halfW & 1) && cellW > 2) {
                    hX1 += sX1;
                    hY1 += sY1;
                }

                if (sp + 12 > stack.length) stack.length += 64;
                stack[sp] = x0 + hX1;
                stack[sp + 1] = y0 + hY1;
                stack[sp + 2] = dx1 - hX1;
                stack[sp + 3] = dy1 - hY1;
                stack[sp + 4] = dx2;
                stack[sp + 5] = dy2;
                sp += 6;

                stack[sp] = x0;
                stack[sp + 1] = y0;
                stack[sp + 2] = hX1;
                stack[sp + 3] = hY1;
                stack[sp + 4] = dx2;
                stack[sp + 5] = dy2;
                sp += 6;
            } else {
                if ((halfH & 1) && cellH > 2) {
                    hX2 += sX2;
                    hY2 += sY2;
                }

                if (sp + 18 > stack.length) stack.length += 64;
                stack[sp] = x0 + (dx1 - sX1) + (hX2 - sX2);
                stack[sp + 1] = y0 + (dy1 - sY1) + (hY2 - sY2);
                stack[sp + 2] = -hX2;
                stack[sp + 3] = -hY2;
                stack[sp + 4] = -(dx1 - hX1);
                stack[sp + 5] = -(dy1 - hY1);
                sp += 6;

                stack[sp] = x0 + hX2;
                stack[sp + 1] = y0 + hY2;
                stack[sp + 2] = dx1;
                stack[sp + 3] = dy1;
                stack[sp + 4] = dx2 - hX2;
                stack[sp + 5] = dy2 - hY2;
                sp += 6;

                stack[sp] = x0;
                stack[sp + 1] = y0;
                stack[sp + 2] = hX2;
                stack[sp + 3] = hY2;
                stack[sp + 4] = hX1;
                stack[sp + 5] = hY1;
                sp += 6;
            }
        }
    }

    /**
     * 创建完整顺序写出器：把遍历结果写入 order 数组。
     * @param {Uint32Array | Int32Array} order
     * @param {number} w
     * @param {Map<string, Int32Array>} templates
     * @returns {CurveSink}
     */
    function createOrderSink(order, w, templates) {
        let idx = 0;
        return {
            template: function(base, cellW, cellH, sX1, sY1, sX2, sY2) {
                const key = cellW + 'x' + cellH + ':' + sX1 + ',' + sY1 + ',' + sX2 + ',' + sY2;
                let offsets = templates.get(key);
                if (!offsets) {
                    offsets = buildTemplateOffsets(cellW, cellH, sX1, sY1, sX2, sY2, w);
                    templates.set(key, offsets);
                }
                for (let i = 0; i < offsets.length; i++) order[idx++] = base + offsets[i];
            },
            line: function(start, step, count) {
                for (let i = 0; i < count; i++) order[idx++] = start + i * step;
            }
        };
    }

    /**
     * 用一个小子矩形的状态生成相对偏移模板。
     * 模板偏移已按当前图像宽度 w 计算，完整顺序模式可直接用 order[base + offset] 写出。
     *
     * @param {number} cellW
     * @param {number} cellH
     * @param {number} sX1
     * @param {number} sY1
     * @param {number} sX2
     * @param {number} sY2
     * @param {number} w
     * @returns {Int32Array}
     */
    function buildTemplateOffsets(cellW, cellH, sX1, sY1, sX2, sY2, w) {
        const offsets = new Int32Array(cellW * cellH);
        /** @type {Map<string, Int32Array>} */
        const templates = new Map();
        const sink = createOrderSink(offsets, w, templates);
        traverseCurveRect(
            w, 0, 0,
            sX1 * cellW, sY1 * cellW,
            sX2 * cellH, sY2 * cellH,
            0, sink
        );
        return offsets;
    }

    /**
     * 将相邻像素的线性索引差值映射为 2bit 方向码。
     * 该函数会被注入曲线 Worker，必须保持自包含。
     * @param {number} delta
     * @param {number} width
     * @returns {number} 2bit 方向码；不是相邻步长时返回 -1
     */
    function directionCodeOf(delta, width) {
        if (delta === 1) return 0;
        if (delta === -1) return 1;
        if (delta === width) return 2;
        if (delta === -width) return 3;
        return -1;
    }

    /**
     * 创建紧凑曲线写出器：直接拼装 2bit 方向码与稀疏异常表，不产生完整索引数组。
     * 输出为统一的 PackedCurve 结构，与旧版打包结果逐字节一致。
     * @param {number} width
     * @param {number} height
     * @param {Map<string, PackedCurveTemplate>} templates
     * @returns {CurveSink & { finish: () => PackedCurve }}
     */
    function createPackedSink(width, height, templates) {
        const total = width * height;
        const steps = total > 1 ? total - 1 : 0;
        const packed = new Uint8Array((steps + 3) >> 2);
        /** @type {number[]} */
        const exceptions = [];
        let step = 0, prevPixel = 0, first = 0, started = false;

        /**
         * 写出一段像素的第一个索引：整条曲线的第一个点只记录 first，
         * 之后每个点都编码为相对前一个点的方向码（必要时进入异常表）。
         * @param {number} pixel
         */
        const emitBoundary = function(pixel) {
            if (!started) {
                first = pixel;
                prevPixel = pixel;
                started = true;
                return;
            }
            let code = directionCodeOf(pixel - prevPixel, width);
            if (code < 0) {
                exceptions.push(step, pixel - prevPixel);
                code = 0;
            }
            packed[step >> 2] |= code << ((step & 3) << 1);
            step++;
            prevPixel = pixel;
        };

        /**
         * @param {number} cellW
         * @param {number} cellH
         * @param {number} sX1
         * @param {number} sY1
         * @param {number} sX2
         * @param {number} sY2
         * @returns {PackedCurveTemplate}
         */
        const getTemplate = function(cellW, cellH, sX1, sY1, sX2, sY2) {
            const key = cellW + 'x' + cellH + ':' + sX1 + ',' + sY1 + ',' + sX2 + ',' + sY2;
            let tpl = templates.get(key);
            if (tpl) return tpl;
            const offsets = buildTemplateOffsets(cellW, cellH, sX1, sY1, sX2, sY2, width);
            const len = offsets.length;
            const codes = new Uint8Array(len > 1 ? len - 1 : 0);
            /** @type {number[]} */
            const localExceptions = [];
            for (let k = 0; k < len - 1; k++) {
                const delta = offsets[k + 1] - offsets[k];
                let code = directionCodeOf(delta, width);
                if (code < 0) {
                    localExceptions.push(k, delta);
                    code = 0;
                }
                codes[k] = code;
            }
            tpl = {
                firstOffset: offsets[0],
                lastOffset: offsets[len - 1],
                codes: codes,
                localExceptions: localExceptions
            };
            templates.set(key, tpl);
            return tpl;
        };

        return {
            template: function(base, cellW, cellH, sX1, sY1, sX2, sY2) {
                const tpl = getTemplate(cellW, cellH, sX1, sY1, sX2, sY2);
                emitBoundary(base + tpl.firstOffset);
                const startStep = step;
                const codes = tpl.codes;
                for (let k = 0; k < codes.length; k++) {
                    const s = startStep + k;
                    packed[s >> 2] |= codes[k] << ((s & 3) << 1);
                }
                for (let k = 0; k < tpl.localExceptions.length; k += 2) {
                    exceptions.push(startStep + tpl.localExceptions[k], tpl.localExceptions[k + 1]);
                }
                step = startStep + codes.length;
                prevPixel = base + tpl.lastOffset;
            },
            line: function(start, lineStep, count) {
                if (count <= 0) return;
                emitBoundary(start);
                if (count <= 1) return;
                const code = directionCodeOf(lineStep, width);
                if (code >= 0) {
                    const startStep = step;
                    const stepsToWrite = count - 1;
                    for (let k = 0; k < stepsToWrite; k++) {
                        const s = startStep + k;
                        packed[s >> 2] |= code << ((s & 3) << 1);
                    }
                    step = startStep + stepsToWrite;
                    prevPixel = start + stepsToWrite * lineStep;
                } else {
                    for (let i = 1; i < count; i++) emitBoundary(start + i * lineStep);
                }
            },
            finish: function() {
                return {
                    packed: packed,
                    exceptions: exceptions,
                    first: first,
                    width: width,
                    height: height,
                    totalPixels: total
                };
            }
        };
    }

    /**
     * 按图像宽高选择遍历起点方向，统一横向与纵向矩形的调用。
     * 该函数会被注入曲线 Worker，依赖 traverseCurveRect。
     * @param {number} width
     * @param {number} height
     * @param {number} templateLimit
     * @param {CurveSink} sink
     */
    function traverseCurveForSize(width, height, templateLimit, sink) {
        if (width >= height) {
            traverseCurveRect(width, 0, 0, width, 0, 0, height, templateLimit, sink);
        } else {
            traverseCurveRect(width, 0, 0, 0, height, width, 0, templateLimit, sink);
        }
    }

    /**
     * 直接生成紧凑曲线（2bit 方向码 + 稀疏异常表），不分配完整 order 数组。
     * 输出与改造前的完整顺序生成再打包的结果逐项一致（已通过等价性回归验证）。
     * @param {number} width
     * @param {number} height
     * @returns {PackedCurve}
     */
    function hilbert2DPacked(width, height) {
        const total = width * height;
        const templateLimit = total > 4096 ? 4096 : 0;
        /** @type {Map<string, PackedCurveTemplate>} */
        const templates = new Map();
        const sink = createPackedSink(width, height, templates);
        traverseCurveForSize(width, height, templateLimit, sink);
        return sink.finish();
    }

    /**
     * 面向缓存写出的紧凑模板命令计划：唯一模板用 2bit 局部方向码保存，
     * 每条命令只记录起点、长度、模板编号或线段步进方向。
     * 该函数会被注入曲线 Worker，只能依赖同样被注入的遍历/模板辅助函数。
     * @param {number} width
     * @param {number} height
     * @returns {CurveSink & { finish: () => TemplateCurve }}
     */
    function createTemplateCurveSink(width, height) {
        /** @type {Map<string, number>} */
        const templateIdsByKey = new Map();
        const origins = [];
        const commandLengths = [];
        const templateIds = [];
        const stepCodes = [];
        const templateFirst = [];
        const templateLengths = [];
        const templateCodeOffsets = [0];
        /** @type {Uint8Array[]} */
        const templateCodeChunks = [];
        const templateExceptionOffsets = [0];
        const templateExceptions = [];
        let totalCodeBytes = 0;

        /**
         * @param {number} cellW
         * @param {number} cellH
         * @param {number} sX1
         * @param {number} sY1
         * @param {number} sX2
         * @param {number} sY2
         * @returns {number}
         */
        const getTemplate = function(cellW, cellH, sX1, sY1, sX2, sY2) {
            const key = cellW + 'x' + cellH + ':' + sX1 + ',' + sY1 + ',' + sX2 + ',' + sY2;
            const existing = templateIdsByKey.get(key);
            if (existing !== undefined) return existing;
            if (templateFirst.length >= 32767) {
                const error = /** @type {Error & { code?: string }} */ (new Error('too many curve templates'));
                error.code = 'CURVE_TEMPLATE_FALLBACK';
                throw error;
            }
            const offsets = buildTemplateOffsets(cellW, cellH, sX1, sY1, sX2, sY2, width);
            const len = offsets.length;
            const id = templateFirst.length;
            templateIdsByKey.set(key, id);
            templateFirst.push(offsets[0]);
            templateLengths.push(len);
            const codes = new Uint8Array(Math.ceil((len > 1 ? len - 1 : 0) / 4));
            for (let k = 0; k < len - 1; k++) {
                const delta = offsets[k + 1] - offsets[k];
                let code = directionCodeOf(delta, width);
                if (code < 0) {
                    templateExceptions.push(k, delta);
                    code = 0;
                }
                codes[k >> 2] |= code << ((k & 3) << 1);
            }
            totalCodeBytes += codes.length;
            templateCodeChunks.push(codes);
            templateCodeOffsets.push(totalCodeBytes);
            templateExceptionOffsets.push(templateExceptions.length);
            return id;
        };

        return {
            template: function(base, cellW, cellH, sX1, sY1, sX2, sY2) {
                const id = getTemplate(cellW, cellH, sX1, sY1, sX2, sY2);
                origins.push(base);
                commandLengths.push(templateLengths[id]);
                templateIds.push(id);
                stepCodes.push(0);
            },
            line: function(start, step, count) {
                const code = directionCodeOf(step, width);
                if (code < 0) {
                    const error = /** @type {Error & { code?: string }} */ (new Error('curve template line step is not adjacent'));
                    error.code = 'CURVE_TEMPLATE_FALLBACK';
                    throw error;
                }
                origins.push(start);
                commandLengths.push(count);
                templateIds.push(-1);
                stepCodes.push(code);
            },
            finish: function() {
                const templateCodes = new Uint8Array(totalCodeBytes);
                let offset = 0;
                for (let i = 0; i < templateCodeChunks.length; i++) {
                    templateCodes.set(templateCodeChunks[i], offset);
                    offset += templateCodeChunks[i].length;
                }
                return {
                    format: 'template',
                    width: width,
                    height: height,
                    totalPixels: width * height,
                    origins: Int32Array.from(origins),
                    commandLengths: Uint32Array.from(commandLengths),
                    templateIds: Int16Array.from(templateIds),
                    stepCodes: Uint8Array.from(stepCodes),
                    templateFirst: Int32Array.from(templateFirst),
                    templateLengths: Uint32Array.from(templateLengths),
                    templateCodeOffsets: Uint32Array.from(templateCodeOffsets),
                    templateCodes: templateCodes,
                    templateExceptionOffsets: Uint32Array.from(templateExceptionOffsets),
                    templateExceptions: Int32Array.from(templateExceptions)
                };
            }
        };
    }

    /**
     * 生成模板命令格式的曲线缓存。消费端会先把它还原成完整 Uint32Array，
     * 再走现有置换热路径，因此这里只优化缓存体积与首次还原速度。
     * @param {number} width
     * @param {number} height
     * @param {number} templateLimit
     * @returns {TemplateCurve}
     */
    function hilbert2DTemplate(width, height, templateLimit) {
        const sink = createTemplateCurveSink(width, height);
        traverseCurveForSize(width, height, templateLimit, sink);
        return sink.finish();
    }

    /**
     * 收集曲线缓存中可转移的缓冲区，供曲线 Worker 零拷贝回传。
     * @param {CurveData} curve
     * @returns {ArrayBufferLike[]}
     */
    function collectCurveTransferables(curve) {
        if (curve.format !== 'template') return [curve.packed.buffer];
        const templateCurve = /** @type {TemplateCurve} */ (curve);
        return [
            templateCurve.origins.buffer,
            templateCurve.commandLengths.buffer,
            templateCurve.templateIds.buffer,
            templateCurve.stepCodes.buffer,
            templateCurve.templateFirst.buffer,
            templateCurve.templateLengths.buffer,
            templateCurve.templateCodeOffsets.buffer,
            templateCurve.templateCodes.buffer,
            templateCurve.templateExceptionOffsets.buffer,
            templateCurve.templateExceptions.buffer
        ];
    }

    /**
     * 选择曲线缓存格式：≤128×128 保持 2bit 路径；更大尺寸生成紧凑模板计划，
     * 只有模板计划的字节数确实小于 2bit packed 时才采用，否则回退 2bit。
     * 该函数会被注入曲线 Worker，只能依赖同样被注入的函数；阈值使用字面量。
     * @param {number} width
     * @param {number} height
     * @returns {CurveData}
     */
    function buildCompactCurve(width, height) {
        const total = width * height;
        const templateMinPixels = 128 * 128;
        if (total <= templateMinPixels) return hilbert2DPacked(width, height);
        // 实测中等尺寸用 1024 可减少模板重复覆盖；大图用 4096 控制命令数量。
        const templateLimit = total >= 300000 ? 4096 : 1024;
        try {
            const templateCurve = hilbert2DTemplate(width, height, templateLimit);
            const steps = total > 1 ? total - 1 : 0;
            const packedBufferBytes = (steps + 3) >> 2;
            if (templateCurveByteSize(templateCurve) < packedBufferBytes) {
                return templateCurve;
            }
        } catch (_) {
            // 模板只是缓存优化，生成异常时回退已验证的 2bit 路径。
        }
        return hilbert2DPacked(width, height);
    }
