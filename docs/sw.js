// 各分支独立连续；main 使用 v3，dev 使用 V3-dev1
const CACHE_VERSION = 'V3-dev1';
const PRECACHE_NAME = `image-tool-precache-${CACHE_VERSION}`;
const RUNTIME_NAME = `image-tool-runtime-${CACHE_VERSION}`;

const PRECACHE_URLS = [
    './index.html',
    './manifest.json',
    './favicon.svg',
    './img/icons/placeholder.svg',
    './css/reset.css',
    './css/tokens.css',
    './css/layout.css',
    './css/components.css',
    './css/responsive.css',
    './assets/viewerjs/viewer.min.css',
    './assets/viewerjs/viewer.min.js',
    './assets/pickr/pickr.min.js',
    './assets/pickr/pickr.classic.min.css',
    './assets/fflate/fflate.js',
    './img/icons/import.svg',
    './img/icons/save.svg',
    './img/icons/back.svg',
    './img/icons/lock.svg',
    './img/icons/unlock.svg',
    './img/icons/restore.svg',
    './img/icons/log.svg',
    './img/icons/menu.svg',
    './img/icons/settings.svg',
    './img/icons/grid.svg',
    './img/icons/image.svg',
    './img/icons/list.svg',
    './img/icons/refresh.svg',
    './img/icons/search.svg',
    './img/icons/copy.svg',
    './img/icons/minimize.svg',
    './img/icons/dock.svg',
    './img/icons/trash.svg',
    './img/icons/language.svg',
    './img/icons/more.svg',
    './img/icons/theme-light.svg',
    './img/icons/theme-dark.svg',
    './img/icons/image-broken.svg',
    './img/icons/close.svg',
    './img/icons/error.svg',
    './img/icons/warn.svg',
    './img/icons/info.svg',
    './img/icons/favicon/PWA/pwa-192.png',
    './img/icons/favicon/PWA/pwa-512.png',
    /* __I18N_PRECACHE_START__ */
    "./i18n/zh-CN.json",
    "./i18n/en-US.json",
    /* __I18N_PRECACHE_END__ */
    './i18n/template.json',
    './js/i18n/builtin-langs.js',
    './js/i18n/i18n.js'
];

// ---- Install: 预缓存所有静态资源 ----
self.addEventListener('install', event => {
    const installEvent = /** @type {ExtendableEvent} */ (event);
    installEvent.waitUntil(
        caches.open(PRECACHE_NAME)
            .then(cache => cache.addAll(PRECACHE_URLS))
            .then(() => self.skipWaiting())
    );
});

// ---- Activate: 清理旧版本缓存 ----
self.addEventListener('activate', event => {
    const activateEvent = /** @type {ExtendableEvent} */ (event);
    activateEvent.waitUntil(
        caches.keys().then(names => Promise.all(
            names.filter(n =>
                n.startsWith('image-tool-') &&
                n !== PRECACHE_NAME &&
                n !== RUNTIME_NAME
            ).map(n => caches.delete(n))
        )).then(() => self.clients.claim())
    );
});

// ---- Fetch: 按资源类型路由到不同缓存策略 ----
self.addEventListener('fetch', event => {
    const fetchEvent = /** @type {FetchEvent} */ (event);
    const { request } = fetchEvent;
    const url = new URL(request.url);

    // 仅拦截 GET 请求
    if (request.method !== 'GET') return;

    // 仅处理同源请求，跨域资源由页面自行处理（CDN 降级等）
    if (url.origin !== self.location.origin) return;

    // 同源导航请求 → Network-first（3 秒超时回退缓存）
    if (request.mode === 'navigate') {
        fetchEvent.respondWith(networkFirstWithTimeout(request, 3000));
        return;
    }

    // 脚本/样式/语言文件 → Network-first（修改后刷新即可生效，离线回退缓存）
    // 注意：这些资源若使用 Cache-first，开发时修改 JS/CSS 后会被 runtime 缓存挡住
    if (url.pathname.indexOf('/js/') !== -1 ||
        url.pathname.indexOf('/css/') !== -1 ||
        url.pathname.indexOf('/i18n/') !== -1) {
        fetchEvent.respondWith(networkFirstForAsset(request, 3000));
        return;
    }

    // 同源静态资源 → Cache-first
    fetchEvent.respondWith(cacheFirst(request));
});

// ---- 缓存策略实现 ----

// Network-first + 超时回退缓存；网络失败时优先返回请求自身的缓存
/**
 * @param {Request} request
 * @param {number} timeoutMs
 * @param {() => Response | Promise<Response>} fallback
 */
async function networkFirst(request, timeoutMs, fallback) {
    try {
        const networkResponse = await timeoutFetch(request, timeoutMs);
        if (networkResponse.ok) {
            const cache = await caches.open(RUNTIME_NAME);
            await cache.put(request, networkResponse.clone());
        }
        return networkResponse;
    } catch (e) {
        const cached = await caches.match(request);
        if (cached) return cached;
        return fallback();
    }
}

// 语言文件等资源不做 index.html 兜底，避免把 HTML 当作 JSON 返回
/**
 * @param {Request} request
 * @param {number} timeoutMs
 */
function networkFirstForAsset(request, timeoutMs) {
    return networkFirst(request, timeoutMs, function () {
        return new Response('', { status: 503, headers: { 'Content-Type': 'application/json' } });
    });
}

// Network-first + 超时回退缓存（用于 index.html）
/**
 * @param {Request} request
 * @param {number} timeoutMs
 */
function networkFirstWithTimeout(request, timeoutMs) {
    return networkFirst(request, timeoutMs, async function () {
        // 回退到预缓存的 index.html（App Shell 模式）
        const fallback = await caches.match('./index.html');
        if (fallback) return fallback;
        // 最终回退：返回简单的离线提示页，避免 Promise 被拒绝导致浏览器报错
        return new Response(
            '<html lang="zh-CN"><body><h1>离线</h1><p>请连接网络后重试。</p></body></html>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
    });
}

/**
 * @param {Request} request
 * @param {number} ms
 */
function timeoutFetch(request, ms) {
    return new Promise((resolve, reject) => {
        const controller = new AbortController();
        const timer = setTimeout(() => {
            controller.abort();  // 超时时取消正在进行的 fetch，避免资源泄漏
            reject(new Error('timeout'));
        }, ms);
        fetch(request, { signal: controller.signal }).then(response => {
            clearTimeout(timer);
            resolve(response);
        }).catch(err => {
            clearTimeout(timer);
            // AbortError 是超时导致的，统一转为 timeout 错误
            reject(err.name === 'AbortError' ? new Error('timeout') : err);
        });
    });
}

// Cache-first（用于同源静态资源）
/**
 * @param {Request} request
 */
async function cacheFirst(request) {
    const cached = await caches.match(request);
    if (cached) return cached;

    try {
        const response = await fetch(request);
        if (response.ok) {
            const cache = await caches.open(RUNTIME_NAME);
            await cache.put(request, response.clone());
        }
        return response;
    } catch (e) {
        // 网络失败且无缓存时，返回占位响应，避免 Promise 被拒绝
        // 对于图片/字体等资源返回透明占位，对于脚本/样式返回空内容
        const contentType = request.destination === 'image'
            ? 'image/gif'
            : 'text/plain';
        const body = request.destination === 'image'
            ? ''  // 浏览器会将空 body 的 image/gif 显示为透明
            : '';
        return new Response(body, {
            status: 503,
            headers: { 'Content-Type': contentType }
        });
    }
}
