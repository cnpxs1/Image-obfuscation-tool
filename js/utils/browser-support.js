// 图片混淆工具 — 浏览器能力预检与统一状态
// =============================================
// 集中记录浏览器功能可用性：
//   Worker：基础 Worker、曲线生成、OffscreenCanvas 完整管线、ZIP 解压
//   格式：WebP 编码
//   存储：Cache API、IndexedDB 基础 API
// 状态分为：
//   unknown     尚未验证，允许懒检测/尝试
//   ok          已通过预检或实际任务成功
//   unavailable 已确认不可用，后续直接回退
// 预检只负责尽早发现兼容性问题，业务路径仍保留运行期回退。
// =============================================

(function(global) {
    'use strict';

    /** @type {Record<BrowserCapabilityName, BrowserCapabilityState>} */
    const states = {
        base: 'unknown',
        curve: 'unknown',
        offscreen: 'unknown',
        zip: 'unknown',
        webp: 'unknown',
        cacheApi: 'unknown',
        indexedDb: 'unknown'
    };
    /** @type {Partial<Record<BrowserCapabilityName, () => Promise<boolean>>>} */
    const probes = {};
    let preflightPromise = null;
    let preflightScheduled = false;
    let webpPromise = null;

    function hasBaseWorkerApis() {
        return typeof Worker === 'function' &&
            typeof Blob === 'function' &&
            typeof URL !== 'undefined' &&
            typeof URL.createObjectURL === 'function' &&
            typeof URL.revokeObjectURL === 'function';
    }

    function hasOffscreenApis() {
        return typeof OffscreenCanvas === 'function' &&
            typeof ImageData === 'function' &&
            typeof createImageBitmap === 'function' &&
            typeof OffscreenCanvas.prototype.convertToBlob === 'function';
    }

    /**
     * 是否允许尝试某项能力。unknown 状态允许懒检测；已确认不可用则跳过。
     * @param {BrowserCapabilityName} name
     * @returns {boolean}
     */
    function canTry(name) {
        if (!states[name]) return false;
        if (name === 'base') {
            return hasBaseWorkerApis() && states.base !== 'unavailable';
        }
        if (name === 'curve' || name === 'offscreen' || name === 'zip') {
            if (!hasBaseWorkerApis() || states.base === 'unavailable') return false;
            if (name === 'offscreen' && !hasOffscreenApis()) return false;
        }
        return states[name] !== 'unavailable';
    }

    /**
     * 是否已确认可用（unknown 返回 false）。
     * @param {BrowserCapabilityName} name
     * @returns {boolean}
     */
    function isAvailable(name) {
        return states[name] === 'ok';
    }

    /**
     * 标记能力已通过预检或实际任务；不覆盖已确认不可用的状态。
     * @param {BrowserCapabilityName} name
     */
    function markAvailable(name) {
        if (states[name] === 'unknown') states[name] = 'ok';
    }

    /**
     * 直接设置能力状态；用于存储 API 这类需要显式重新探测的能力。
     * @param {BrowserCapabilityName} name
     * @param {boolean} available
     */
    function setAvailability(name, available) {
        if (!states[name]) return;
        states[name] = available ? 'ok' : 'unavailable';
    }

    /**
     * 标记能力不可用；基础 Worker 不可用时其余 Worker 能力一并禁用。
     * @param {BrowserCapabilityName} name
     */
    function disable(name) {
        if (!states[name]) return;
        states[name] = 'unavailable';
        if (name === 'base') {
            states.curve = 'unavailable';
            states.offscreen = 'unavailable';
            states.zip = 'unavailable';
        }
    }

    /**
     * @param {BrowserCapabilityName} name
     * @param {() => Promise<boolean>} probe
     */
    function registerProbe(name, probe) {
        if (states[name]) probes[name] = probe;
    }

    /**
     * 创建临时 Blob Worker，发送消息并等待第一次回复；成功、失败或超时都会立即销毁。
     * @param {string} source
     * @param {unknown} message
     * @param {number} [timeoutMs]
     * @returns {Promise<any>}
     */
    function probeWorker(source, message, timeoutMs) {
        return new Promise(function(resolve) {
            let url = '';
            let worker = null;
            let timer = 0;
            let settled = false;
            const finish = function(/** @type {any} */ result) {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                if (worker) {
                    try { worker.terminate(); } catch (_) { /* 忽略清理失败 */ }
                }
                if (url) URL.revokeObjectURL(url);
                resolve(result);
            };
            try {
                url = URL.createObjectURL(new Blob([source], { type: 'application/javascript' }));
                worker = new Worker(url);
            } catch (_) {
                if (url) URL.revokeObjectURL(url);
                resolve(null);
                return;
            }
            timer = setTimeout(function() { finish(null); }, timeoutMs || 5000);
            worker.onmessage = function(e) { finish(e.data || null); };
            worker.onerror = function() { finish(null); };
            worker.onmessageerror = function() { finish(null); };
            try {
                worker.postMessage(message);
            } catch (_) {
                finish(null);
            }
        });
    }

    /**
     * @param {BrowserCapabilityName} name
     */
    async function runProbe(name) {
        if (states[name] !== 'unknown') return;
        const probe = probes[name];
        if (!probe) return;
        let ok;
        try {
            ok = !!(await probe());
        } catch (_) {
            ok = false;
        }
        if (states[name] === 'unknown') states[name] = ok ? 'ok' : 'unavailable';
    }

    /**
     * 基础检测 Cache API / IndexedDB 是否存在；真正的可用性由 StorageAdapter 打开后确认。
     * @returns {{cacheApi: boolean, indexedDb: boolean}}
     */
    function detectStorageApis() {
        const cacheApi = typeof global.caches !== 'undefined' && global.location.protocol !== 'file:';
        const indexedDb = typeof global.indexedDB !== 'undefined';
        setAvailability('cacheApi', cacheApi);
        setAvailability('indexedDb', indexedDb);
        return { cacheApi: cacheApi, indexedDb: indexedDb };
    }

    /**
     * 检测浏览器是否支持 WebP 编码（带缓存）。
     * 不能只判断 blob 非空：toBlob 对不支持的类型可能回退为 PNG。
     * @returns {Promise<boolean>}
     */
    function checkWebP() {
        if (webpPromise) return webpPromise;
        webpPromise = new Promise(function(resolve) {
            try {
                const canvas = document.createElement('canvas');
                canvas.width = 1;
                canvas.height = 1;
                canvas.toBlob(function(blob) {
                    const supported = !!blob && blob.type === 'image/webp' && blob.size > 0;
                    setAvailability('webp', supported);
                    logDebug(t('log.webp.label'), t('log.webp.result', { result: supported ? t('log.webp.yes') : t('log.webp.no') }));
                    resolve(supported);
                }, 'image/webp');
            } catch (e) {
                setAvailability('webp', false);
                logWarn(t('log.webp.label'), t('log.common.failed', { msg: e.message || e }));
                resolve(false);
            }
        });
        return webpPromise;
    }

    /**
     * 运行一次完整预检。基础 Worker 探测失败时直接禁用其他 Worker 能力；
     * WebP 和存储检测不依赖 Worker，仍会继续。
     * @returns {Promise<void>}
     */
    function startPreflight() {
        if (preflightPromise) return preflightPromise;
        preflightPromise = (async function() {
            if (states.cacheApi === 'unknown' || states.indexedDb === 'unknown') {
                detectStorageApis();
            }
            const webpTask = runProbe('webp');
            if (!hasBaseWorkerApis()) {
                disable('base');
                await webpTask;
                return;
            }
            await Promise.all([runProbe('base'), webpTask]);
            if (states.base !== 'ok') {
                disable('base');
                return;
            }
            await Promise.all(['curve', 'offscreen', 'zip'].map(function(name) {
                return runProbe(/** @type {BrowserCapabilityName} */ (name));
            }));
        })();
        return preflightPromise;
    }

    /** 页面加载后在空闲时间启动预检，避免阻塞首屏。 */
    function schedulePreflight() {
        if (preflightScheduled || preflightPromise) return;
        preflightScheduled = true;
        const run = function() { void startPreflight(); };
        if (typeof global.requestIdleCallback === 'function') {
            global.requestIdleCallback(run, { timeout: 2000 });
        } else {
            global.setTimeout(run, 0);
        }
    }

    registerProbe('base', async function() {
        const reply = await probeWorker(
            'self.onmessage = function(e) { self.postMessage({ ok: e.data && e.data.probe }); };',
            { probe: 'browser-support' }
        );
        return !!(reply && reply.ok === 'browser-support');
    });
    registerProbe('webp', checkWebP);

    global.BrowserSupport = {
        canTry: canTry,
        isAvailable: isAvailable,
        markAvailable: markAvailable,
        setAvailability: setAvailability,
        disable: disable,
        registerProbe: registerProbe,
        startPreflight: startPreflight,
        getState: function(/** @type {BrowserCapabilityName} */ name) { return states[name] || 'unknown'; },
        detectStorageApis: detectStorageApis,
        checkWebP: checkWebP,
        probeWorker: probeWorker
    };

    if (document.readyState === 'complete') {
        schedulePreflight();
    } else {
        global.addEventListener('load', schedulePreflight, { once: true });
    }
})(window);
