// 图片混淆工具 — CDN 资源加载中心
// =============================================
// 统管：早期日志存根、通用资源回退加载、Viewer.js 状态管理、
//       Pickr / fflate CDN 加载、getViewerLoadPromise
// 加载时机：<head> 中第一个脚本，早于所有 CDN 资源加载
// =============================================

// ---- 早期日志存根 ----
// 使用隐式全局赋值（无 var/let/const），避免跨文件重复声明 SyntaxError
logLog = function(...args) { console.log(...args); };
logDebug = function(fileName, reason, metadata) { console.log('[LOG] ' + fileName + ' - ' + reason, metadata || {}); };
logInfo = function(fileName, reason, metadata) { console.info('[INFO] ' + fileName + ' - ' + reason, metadata || {}); };
logWarn = function(fileName, reason, metadata) { console.warn('[WARN] ' + fileName + ' - ' + reason, metadata || {}); };
logError = function(fileName, reason, metadata) { console.error('[ERROR] ' + fileName + ' - ' + reason, metadata || {}); };

// ---- 第三方资源加载环境 ----
// 单文件 HTML 会把第三方库内联并设置 window.__INLINE_ASSETS__，资源已就绪时直接使用。
let INLINE_ASSETS = window.__INLINE_ASSETS__ || {};
/** 单个外部资源源最长等待时间，超时后继续尝试下一个备选源 */
const RESOURCE_FALLBACK_TIMEOUT_MS = 5000;
/** Tauri 桌面端（Windows）与 Android 均随包提供本地 assets */
const isTauriRuntime = !!(window.__TAURI__ && window.__TAURI__.core);

/**
 * Tauri 下把随包 assets 提到首位；Web 保持原 CDN 优先顺序。
 * @param {string[]} urls
 * @returns {string[]}
 */
function preferLocalAssetsInTauri(urls) {
    if (!isTauriRuntime) return urls;
    const localIndex = urls.findIndex(function(url) { return url.indexOf('./assets/') === 0; });
    if (localIndex <= 0) return urls;
    const ordered = urls.slice();
    ordered.unshift(ordered.splice(localIndex, 1)[0]);
    return ordered;
}

// ---- 通用资源回退加载器 ----
/**
 * 加载脚本或样式表：按顺序尝试各资源源，单源超时或失败后继续下一源。
 * @param {Object} options
 * @param {'script'|'link'} options.tag - 创建的资源元素类型
 * @param {string[]} options.urls - 按优先级排列的资源地址
 * @param {() => boolean} [options.inlineReady] - 内联资源已就绪时返回 true
 * @param {() => boolean} [options.isReady] - 脚本加载后检查全局对象是否就绪
 * @param {() => void} [options.onStart] - 每次开始尝试一个资源源时触发
 * @param {(url: string) => void} options.onSuccess - 某一源加载成功
 * @param {() => void} options.onFailure - 全部资源源加载失败
 */
function loadResourceWithFallback(options) {
    if (options.inlineReady && options.inlineReady()) {
        options.onSuccess('inline');
        return;
    }

    const urls = preferLocalAssetsInTauri(options.urls);
    let index = 0;

    function loadNext() {
        if (index >= urls.length) {
            options.onFailure();
            return;
        }

        const url = urls[index];
        index += 1;
        if (options.onStart) options.onStart();

        /** @type {HTMLLinkElement | HTMLScriptElement} */
        let el;
        if (options.tag === 'link') {
            el = document.createElement('link');
            el.rel = 'stylesheet';
            el.href = url;
        } else {
            el = document.createElement('script');
            el.src = url;
            el.defer = true;
        }
        let timerId = 0;
        let finished = false;

        /**
         * @param {boolean} success
         */
        function finish(success) {
            if (finished) return;
            finished = true;
            clearTimeout(timerId);
            el.onload = null;
            el.onerror = null;
            if (success) {
                options.onSuccess(url);
            } else {
                el.remove();
                loadNext();
            }
        }

        el.onload = function() {
            finish(options.isReady ? options.isReady() : true);
        };
        el.onerror = function() { finish(false); };
        timerId = setTimeout(function() { finish(false); }, RESOURCE_FALLBACK_TIMEOUT_MS);
        document.head.appendChild(el);
    }

    loadNext();
}

/**
 * 加载带全局变量的第三方脚本，并把状态同步到 stateObj。
 * @param {string} globalName - 全局变量名，用于检测加载成功
 * @param {Object} stateObj - 状态对象 { loaded, loading, failed, _resolve, _reject }
 * @param {string} primaryUrl - 主 CDN 地址
 * @param {string[]} fallbackUrls - 备选 URL 列表
 * @param {Function} [onAllFailed] - 全部失败回调
 */
function loadGlobalScript(globalName, stateObj, primaryUrl, fallbackUrls, onAllFailed) {
    loadResourceWithFallback({
        tag: 'script',
        urls: [primaryUrl].concat(fallbackUrls),
        inlineReady: function() { return !!(INLINE_ASSETS[globalName] && window[globalName] !== undefined); },
        isReady: function() { return window[globalName] !== undefined; },
        onStart: function() { stateObj.loading = true; },
        onSuccess: function(url) {
            stateObj.loaded = true;
            stateObj.loading = false;
            stateObj.loadedUrl = url;
            if (typeof stateObj._resolve === 'function') { stateObj._resolve(); }
        },
        onFailure: function() {
            stateObj.loading = false;
            stateObj.failed = true;
            if (typeof stateObj._reject === 'function') { stateObj._reject(new Error(globalName + ' 所有源均加载失败')); }
            if (onAllFailed) {
                onAllFailed();
            } else if (typeof t === 'function') {
                logError(globalName, t('log.common.sourcesFailed'));
            } else {
                console.error('[ERROR] ' + globalName + ' - 所有源均加载失败');
            }
        }
    });
}

// ---- Viewer.js 资源管理 ----
/** Viewer.js 全局资源状态对象（在 CSS/JS 加载前定义） */
window.viewerResources = { cssLoaded: false, jsLoaded: false, localFallback: false, promptShown: false, currentCDN: null };

(function() {
    let viewerRes = window.viewerResources;
    viewerRes._resolve = null; viewerRes._reject = null; viewerRes._timeout = null;

    viewerRes._notifyReady = function() {
        if (viewerRes.jsLoaded && viewerRes.cssLoaded && window.Viewer && viewerRes._resolve) {
            clearTimeout(viewerRes._timeout);
            viewerRes._resolve(); viewerRes._resolve = viewerRes._reject = null;
        }
    };
    viewerRes._notifyFailed = function(/** @type {string} */ reason) {
        if (viewerRes._reject) {
            clearTimeout(viewerRes._timeout);
            viewerRes._reject(new Error(reason)); viewerRes._resolve = viewerRes._reject = null;
        }
    };

    /** @type {{css: string[], js: string[]}} */
    const viewerSources = {
        css: [
            'https://cdn.bootcdn.net/ajax/libs/viewerjs/1.15.2/viewer.min.css',
            'https://cdnjs.cloudflare.com/ajax/libs/viewerjs/1.15.2/viewer.min.css',
            './assets/viewerjs/viewer.min.css'
        ],
        js: [
            'https://cdn.bootcdn.net/ajax/libs/viewerjs/1.15.2/viewer.min.js',
            'https://cdnjs.cloudflare.com/ajax/libs/viewerjs/1.15.2/viewer.min.js',
            './assets/viewerjs/viewer.min.js'
        ]
    };

    /**
     * @param {string} url
     * @returns {string}
     */
    function viewerSourceName(url) {
        if (url.indexOf('./assets/') === 0) return 'local';
        if (url.indexOf('bootcdn') !== -1) return 'bootcdn';
        if (url.indexOf('cdnjs') !== -1) return 'cdnjs';
        return url;
    }

    /**
     * @param {'css'|'js'} type
     */
    function loadViewerResource(type) {
        const isCss = type === 'css';
        loadResourceWithFallback({
            tag: isCss ? 'link' : 'script',
            urls: viewerSources[type],
            inlineReady: function() { return !!(INLINE_ASSETS.viewer && window.Viewer); },
            isReady: isCss ? undefined : function() { return window.Viewer !== undefined; },
            onSuccess: function(url) {
                if (isCss) viewerRes.cssLoaded = true; else viewerRes.jsLoaded = true;
                viewerRes.currentCDN = viewerSourceName(url);
                viewerRes._notifyReady();
            },
            onFailure: function() {
                viewerRes.localFallback = true;
                viewerRes._notifyFailed((typeof t === 'function') ? t('log.viewer.loadFailedDetail') : 'Viewer.js 资源加载失败');
                if (!viewerRes.promptShown) {
                    viewerRes.promptShown = true;
                    setTimeout(function() {
                        alert((typeof t === 'function') ? t('alert.viewerLoadFailed') : 'Viewer.js 资源加载失败\n\n系统将使用基础图片查看器为您展示图片。\n如需完整功能，请检查网络连接或本地资源后刷新页面。');
                    }, 100);
                }
            }
        });
    }

    loadViewerResource('css');
    loadViewerResource('js');
})();

// ---- Pickr 颜色选择器 CDN 加载 | 许可证：MIT License ----
window.pickrResources = { loaded: false, loading: false, failed: false, _resolve: null, _reject: null };
window.pickrResources.promise = new Promise(function(resolve, reject) {
    window.pickrResources._resolve = resolve;
    window.pickrResources._reject = reject;
});
// 调用方可能稍后才等待该 Promise；先标记失败已处理，避免被全局 unhandledrejection 重复记录
window.pickrResources.promise.catch(function() {});
try {
    if (localStorage.getItem('pickrJs') !== 'false') {
        loadGlobalScript(
            'Pickr', window.pickrResources,
            'https://fastly.jsdelivr.net/npm/@simonwep/pickr@1.10.3/dist/pickr.min.js',
            [
                'https://unpkg.com/@simonwep/pickr@1.10.3/dist/pickr.min.js',
                './assets/pickr/pickr.min.js'
            ],
            function() { logError('Pickr', (typeof t === 'function') ? t('log.common.sourcesFailed') : '所有源均加载失败，相关功能不可用'); }
        );
    } else {
        window.pickrResources._reject(new Error('Pickr 已被用户禁用'));
    }
} catch (e) {
    if (typeof window.pickrResources._reject === 'function') {
        window.pickrResources._reject(new Error('localStorage 不可用，Pickr 跳过加载'));
    }
}

// ---- fflate ZIP 库加载 | 许可证：MIT License ----
window.fflateResources = { loaded: false, loading: false, failed: false, _resolve: null, _reject: null };
window.fflateResources.promise = new Promise(function(resolve, reject) {
    window.fflateResources._resolve = resolve;
    window.fflateResources._reject = reject;
});
window.fflateResources.promise.catch(function() {});

function disableZipToggle() {
    let zipToggle = /** @type {HTMLInputElement | null} */ (document.getElementById('zip-download-toggle'));
    if (zipToggle) {
        zipToggle.disabled = true;
        zipToggle.title = (typeof t === 'function') ? t('zip.packUnavailable') : 'ZIP 打包功能不可用（fflate 库未加载）';
    }
}

const fflateCdnPrimary = 'https://fastly.jsdelivr.net/npm/fflate@0.8.4/umd/index.min.js';
const fflateCdnFallback = 'https://unpkg.com/fflate@0.8.4/umd/index.js';
const fflateLocalAsset = './assets/fflate/fflate.js';

loadGlobalScript(
    'fflate', window.fflateResources,
    fflateCdnPrimary,
    [fflateCdnFallback, fflateLocalAsset],
    function() {
        logError('fflate', (typeof t === 'function') ? t('log.common.sourcesFailed') : '所有源均加载失败，相关功能不可用');
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', disableZipToggle);
        } else {
            disableZipToggle();
        }
    }
);

// ---- Viewer.js 加载 Promise ----
window.viewerLoadPromise = null;

function getViewerLoadPromise() {
    let viewerRes = window.viewerResources;
    if (window.Viewer && viewerRes.jsLoaded && viewerRes.cssLoaded) {
        return Promise.resolve();
    }
    if (window.viewerLoadPromise) return window.viewerLoadPromise;

    window.viewerLoadPromise = new Promise(function(resolve, reject) {
        if (viewerRes.jsLoaded && viewerRes.cssLoaded && window.Viewer) { resolve(); return; }
        if (viewerRes.localFallback) { reject(new Error((typeof t === 'function') ? t('log.viewer.loadFailedDetail') : 'Viewer.js 资源加载失败')); return; }

        viewerRes._resolve = resolve;
        viewerRes._reject = reject;

        viewerRes._timeout = setTimeout(function() {
            reject(new Error((typeof t === 'function') ? t('log.viewer.loadTimeout', { sec: 5 }) : 'Viewer.js 加载超时'));
            viewerRes._resolve = viewerRes._reject = null;
        }, 5000);
    }).catch(function(err) {
        clearTimeout(viewerRes._timeout);
        window.viewerLoadPromise = null; throw err;
    });

    return window.viewerLoadPromise;
}
