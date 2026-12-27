// 图片混淆工具 — 希尔伯特空间填充曲线算法
// =============================================
// 希尔伯特曲线算法
// =============================================

    /**
     * 生成二维希尔伯特曲线坐标序列
     * @param {number} width - 图片宽度
     * @param {number} height - 图片高度
     * @returns {Array} 坐标数组，每个元素为[x, y]
     *
     * 希尔伯特曲线是一种空间填充曲线，能够保持像素的空间相关性
     * 通过黄金分割比例计算偏移量实现混淆效果
     */
    // 希尔伯特曲线缓存 — LFU-Aging 策略（新条目以平均频率起步 + 周期性老化）
    const curveCache = new Map();
    const MAX_CACHE_SIZE = 20;
    // 曲线按像素数占用内存（每条 = 4 字节/像素）。单条 51 MP 曲线就有 205 MB，
    // 只按条数限制会让缓存无上限增长（20 条大图可达 4 GB），因此再加一道字节预算。
    const MAX_CACHE_BYTES = 256 * 1024 * 1024;
    let curveCacheBytes = 0;
    let accessCounter = 0, cacheHits = 0, cacheMisses = 0, cacheEvictions = 0;
    let curveWorker = null;
    let curveWorkerUrl = null;
    let curveWorkerNextId = 0;
    /** @type {Map<number, { resolve: (curve: Uint32Array) => void, reject: (reason?: any) => void }>} */
    const curveWorkerPending = new Map();
    /** @type {Map<string, Promise<{curve: Uint32Array, offset: number}>>} */
    const curveAsyncPending = new Map();

    function logCacheStats() {
        const q = cacheHits + cacheMisses, s = curveCache.size;
        if (!q) return;
        const f = [...curveCache.values()].map(e => e.frequency);
        logLog(t('log.msg.curveCacheStats', { hitRate: (cacheHits/q*100).toFixed(1), hits: cacheHits, q: q, size: s, max: MAX_CACHE_SIZE + '条/' + (MAX_CACHE_BYTES / 1048576) + 'MB', minF: s?Math.min(...f):0, maxF: s?Math.max(...f):0, evictions: cacheEvictions, access: accessCounter }));
    }

    /**
     * 把已生成的曲线按 LFU-Aging 规则写入缓存；若同尺寸已存在则直接复用现有条目。
     * @param {string} key
     * @param {Uint32Array} curve
     * @returns {{curve: Uint32Array, offset: number}}
     */
    function storeCurveInCache(key, curve) {
        const existing = curveCache.get(key);
        if (existing) return existing.data;

        const offset = Math.round((Math.sqrt(5) - 1) / 2 * curve.length);
        // 淘汰：同时受条数与字节预算约束，但至少保留一条
        // （否则超预算的巨图会每次都被淘汰、每次重新生成）
        const newBytes = curve.byteLength;
        while (curveCache.size > 0 &&
               (curveCache.size >= MAX_CACHE_SIZE || curveCacheBytes + newBytes > MAX_CACHE_BYTES)) {
            let m = Infinity, o = Infinity, v = null;
            for (const [k, e] of curveCache) {
                e.frequency >>= 1;  // 老化
                if (e.frequency < m || (e.frequency === m && e.lastAccess < o))
                    { m = e.frequency; o = e.lastAccess; v = k; }
            }
            if (v === null) break;
            curveCacheBytes -= curveCache.get(v).data.curve.byteLength;
            curveCache.delete(v);
            cacheEvictions++;
        }
        let s = 0;
        for (const e of curveCache.values()) s += e.frequency;
        const n = curveCache.size;
        const data = { curve, offset };
        curveCache.set(key, { data, frequency: n ? Math.max(1, Math.ceil(s / n)) : 1, lastAccess: accessCounter });
        curveCacheBytes += newBytes;
        return data;
    }

    /**
     * 获取指定尺寸的曲线与偏移（带 LFU-Aging 缓存）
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
        const curve = hilbert2D(width, height);
        const data = storeCurveInCache(key, curve);
        if (shouldLog) logCacheStats();
        return data;
    }

    /**
     * 曲线 Worker 的源码；主线程预检与实际任务共用。
     * @returns {string}
     */
    function buildCurveWorkerSource() {
        return [
            'const hilbert2D = ' + hilbert2D.toString() + ';',
            'self.onmessage = function(e) {',
            '    const d = e.data;',
            '    try {',
            '        const curve = hilbert2D(d.width, d.height);',
            '        self.postMessage({ id: d.id, curve: curve }, [curve.buffer]);',
            '    } catch (err) {',
            "        self.postMessage({ id: d.id, error: String((err && err.message) || err) });",
            '    }',
            '};'
        ].join('\n');
    }

    /**
     * 创建并复用曲线生成 Worker；不可用或创建失败时返回 null，由调用方回退主线程。
     * Worker 内使用 hilbert2D.toString()，与主线程共用同一份算法源码。
     * @returns {Worker|null}
     */
    function ensureCurveWorker() {
        if (curveWorker) return curveWorker;
        if (!BrowserSupport.canTry('curve')) return null;

        let url = '';
        let worker;
        try {
            const source = buildCurveWorkerSource();
            url = URL.createObjectURL(new Blob([source], { type: 'application/javascript' }));
            worker = new Worker(url);
        } catch (e) {
            if (url) URL.revokeObjectURL(url);
            BrowserSupport.disable('curve');
            return null;
        }

        curveWorkerUrl = url;
        curveWorker = worker;
        worker.onmessage = function(e) {
            const data = e.data;
            if (!data) return;
            const pending = curveWorkerPending.get(data.id);
            if (!pending) return;
            curveWorkerPending.delete(data.id);
            if (data.error) pending.reject(new Error(data.error));
            else {
                pending.resolve(data.curve);
                BrowserSupport.markAvailable('curve');
            }
        };
        worker.onerror = function(err) { failCurveWorker(err); };
        worker.onmessageerror = function() { failCurveWorker(new Error('curve worker message error')); };
        return worker;
    }

    /**
     * 标记曲线 Worker 不可用：清理资源并拒绝所有等待中的生成请求，调用方会回退主线程。
     * @param {any} reason
     */
    function failCurveWorker(reason) {
        BrowserSupport.disable('curve');
        const worker = curveWorker;
        curveWorker = null;
        if (curveWorkerUrl) {
            URL.revokeObjectURL(curveWorkerUrl);
            curveWorkerUrl = null;
        }
        if (worker) {
            try { worker.terminate(); } catch (_) { /* 忽略清理失败 */ }
        }
        const pending = [...curveWorkerPending.values()];
        curveWorkerPending.clear();
        const message = (reason && reason.message) || String(reason || 'curve worker failed');
        const error = new Error(message);
        for (const item of pending) item.reject(error);
    }

    /**
     * @param {number} width
     * @param {number} height
     * @returns {Promise<Uint32Array>}
     */
    function requestCurveFromWorker(width, height) {
        const worker = ensureCurveWorker();
        if (!worker) return Promise.reject(new Error('curve worker unavailable'));
        return new Promise(function(resolve, reject) {
            const id = ++curveWorkerNextId;
            curveWorkerPending.set(id, { resolve: resolve, reject: reject });
            try {
                worker.postMessage({ id: id, width: width, height: height });
            } catch (e) {
                curveWorkerPending.delete(id);
                failCurveWorker(e);
                reject(e);
            }
        });
    }

    /**
     * 异步获取曲线：缓存命中直接返回；miss 时由曲线 Worker 生成，同尺寸并发请求共享一次生成。
     * Worker 不可用、创建失败或执行失败时回退主线程同步生成，功能保持不变。
     * @param {number} width
     * @param {number} height
     * @returns {Promise<{curve: Uint32Array, offset: number}>}
     */
    function getCachedCurveAsync(width, height) {
        const key = `${width}x${height}`;
        if (curveCache.has(key)) return Promise.resolve(getCachedCurve(width, height));
        const pending = curveAsyncPending.get(key);
        if (pending) return pending;

        accessCounter++;
        const shouldLog = logLevel === 'log' && accessCounter % (MAX_CACHE_SIZE * 2) === 0;
        cacheMisses++;
        const request = requestCurveFromWorker(width, height)
            .then(curve => {
                const data = storeCurveInCache(key, curve);
                if (shouldLog) logCacheStats();
                return data;
            })
            .catch(() => {
                // Worker 不可用或失败：回退主线程同步生成，并沿用本次 miss 记账。
                const cached = curveCache.get(key);
                if (cached) return cached.data;
                const curve = hilbert2D(width, height);
                const data = storeCurveInCache(key, curve);
                if (shouldLog) logCacheStats();
                return data;
            })
            .finally(() => {
                curveAsyncPending.delete(key);
            });
        curveAsyncPending.set(key, request);
        return request;
    }

    /** 页面卸载时终止曲线 Worker 并释放 Blob URL。 */
    function terminateCurveWorker() {
        if (curveWorker) {
            curveWorker.terminate();
            curveWorker = null;
        }
        if (curveWorkerUrl) {
            URL.revokeObjectURL(curveWorkerUrl);
            curveWorkerUrl = null;
        }
        curveWorkerPending.clear();
        curveAsyncPending.clear();
    }

    /**
     * 预检：用正式曲线 Worker 源码生成一条 2×2 曲线并校验结果。
     * @returns {Promise<boolean>}
     */
    async function probeCurveWorker() {
        if (!BrowserSupport.canTry('curve')) return false;
        const reply = await BrowserSupport.probeWorker(
            buildCurveWorkerSource(),
            { id: -1, width: 2, height: 2 }
        );
        if (!reply || !reply.curve) return false;
        const expected = hilbert2D(2, 2);
        if (reply.curve.length !== expected.length) return false;
        for (let i = 0; i < expected.length; i++) {
            if (reply.curve[i] !== expected[i]) return false;
        }
        return true;
    }
    BrowserSupport.registerProbe('curve', probeCurveWorker);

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

    /**
     * 生成二维希尔伯特曲线遍历顺序的像素索引数组
     * @param {number} width  - 图像宽度
     * @param {number} height - 图像高度
     * @returns {Uint32Array} 按曲线顺序排列的像素线性索引
     */
    function hilbert2D(width, height) {
        const w = width;
        const total = width * height;
        const order = new Uint32Array(total);
        let idx = 0;

        // 预分配 Array 栈：初始容量用 +8 安全系数，配合动态扩容消除溢出风险
        // 使用普 Array 替代 Int32Array，保留索引赋值性能，同时支持 stack.length 动态扩容
        const initialDepth = Math.ceil(Math.log2(Math.max(width, height))) * 2 + 8;
        const stack = new Array(initialDepth * 6);
        let sp;

        // 初始方向向量：dx1/dy1 和 dx2/dy2 各有一维为零
        if (width >= height) {
            stack[0] = 0; stack[1] = 0;
            stack[2] = width; stack[3] = 0;
            stack[4] = 0; stack[5] = height;
        } else {
            stack[0] = 0; stack[1] = 0;
            stack[2] = 0; stack[3] = height;
            stack[4] = width; stack[5] = 0;
        }
        sp = 6;

        while (sp > 0) {
            sp -= 6;
            const x0  = stack[sp];
            const y0  = stack[sp + 1];
            const dx1 = stack[sp + 2];
            const dy1 = stack[sp + 3];
            const dx2 = stack[sp + 4];
            const dy2 = stack[sp + 5];

            // 方向向量各有一维为零，求和取绝对值即得单元尺寸（无分支）
            const cellW = Math.abs(dx1 + dy1);
            const cellH = Math.abs(dx2 + dy2);
            // (v>0)-(v<0) 等价于 Math.sign 但无函数调用开销
            // JS 会将比较结果的布尔值隐式转成 0/1；tsc 不接受布尔算术，
            // 这里只做纯类型断言，运行时保留原表达式不变，避免影响热循环速度
            const sX1 = /** @type {any} */ (dx1 > 0) - /** @type {any} */ (dx1 < 0);
            const sY1 = /** @type {any} */ (dy1 > 0) - /** @type {any} */ (dy1 < 0);
            const sX2 = /** @type {any} */ (dx2 > 0) - /** @type {any} */ (dx2 < 0);
            const sY2 = /** @type {any} */ (dy2 > 0) - /** @type {any} */ (dy2 < 0);

            if (cellH === 1) {
                const step = sX1 + sY1 * w;
                let ptr = y0 * w + x0;
                const end = idx + cellW;
                while (idx < end) {
                    order[idx++] = ptr;
                    ptr += step;
                }
                continue;
            }

            if (cellW === 1) {
                const step = sX2 + sY2 * w;
                let ptr = y0 * w + x0;
                const end = idx + cellH;
                while (idx < end) {
                    order[idx++] = ptr;
                    ptr += step;
                }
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
                stack[sp]     = x0 + hX1;
                stack[sp + 1] = y0 + hY1;
                stack[sp + 2] = dx1 - hX1;
                stack[sp + 3] = dy1 - hY1;
                stack[sp + 4] = dx2;
                stack[sp + 5] = dy2;
                sp += 6;

                stack[sp]     = x0;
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
                stack[sp]     = x0 + (dx1 - sX1) + (hX2 - sX2);
                stack[sp + 1] = y0 + (dy1 - sY1) + (hY2 - sY2);
                stack[sp + 2] = -hX2;
                stack[sp + 3] = -hY2;
                stack[sp + 4] = -(dx1 - hX1);
                stack[sp + 5] = -(dy1 - hY1);
                sp += 6;

                stack[sp]     = x0 + hX2;
                stack[sp + 1] = y0 + hY2;
                stack[sp + 2] = dx1;
                stack[sp + 3] = dy1;
                stack[sp + 4] = dx2 - hX2;
                stack[sp + 5] = dy2 - hY2;
                sp += 6;

                stack[sp]     = x0;
                stack[sp + 1] = y0;
                stack[sp + 2] = hX2;
                stack[sp + 3] = hY2;
                stack[sp + 4] = hX1;
                stack[sp + 5] = hY1;
                sp += 6;
            }
        }

        return order;
    }
