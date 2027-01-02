// Windows 配置桥：把页面的 localStorage 访问重定向到 EXE 同级的 config.json。
// 由 Rust 在页面脚本执行前注入，初始值来自 window.__WINDOWS_INITIAL_CONFIG__。
(function () {
    'use strict';

    if (window.top !== window) return;
    const host = window.location && window.location.hostname;
    if (host !== 'iotweb.localhost' && host !== 'localhost') return;

    const RELOAD_CACHE_PREFIX = '__iot_config_reload__:';
    let initial = window.__WINDOWS_INITIAL_CONFIG__ || {};
    try {
        // 同一次浏览上下文刷新时 window.name 会保留最新值，避免继续使用启动时快照。
        if (window.name && window.name.indexOf(RELOAD_CACHE_PREFIX) === 0) {
            const cached = JSON.parse(window.name.slice(RELOAD_CACHE_PREFIX.length));
            if (cached && typeof cached === 'object' && !Array.isArray(cached)) initial = cached;
        }
    } catch (_) { /* 回退到启动时注入的 config.json 内容 */ }
    try {
        delete window.__WINDOWS_INITIAL_CONFIG__;
    } catch (_) {
        window.__WINDOWS_INITIAL_CONFIG__ = null;
    }

    let data = Object.create(null);
    Object.keys(initial).forEach(function (key) {
        data[String(key)] = String(initial[key]);
    });

    function sortedKeys() {
        return Object.keys(data).sort();
    }

    function snapshot() {
        const result = {};
        sortedKeys().forEach(function (key) {
            result[key] = data[key];
        });
        return result;
    }

    function invokeSave(config) {
        const tauri = window.__TAURI__;
        const invoke = tauri && tauri.core && tauri.core.invoke;
        if (typeof invoke !== 'function') return null;
        try {
            return Promise.resolve(invoke('windows_save_config', { config: config }));
        } catch (error) {
            return Promise.reject(error);
        }
    }

    let writing = false;
    let pending = false;
    let retryTimer = 0;
    const waiters = [];

    function settleWaiters(result) {
        const callbacks = waiters.splice(0);
        callbacks.forEach(function (resolve) { resolve(result); });
    }

    function scheduleRetry() {
        if (retryTimer) return;
        retryTimer = window.setTimeout(function () {
            retryTimer = 0;
            if (pending) {
                flush().catch(function () {});
            }
        }, 200);
    }

    function flush() {
        if (writing) {
            pending = true;
            return new Promise(function (resolve) { waiters.push(resolve); });
        }
        pending = true;
        const request = invokeSave(snapshot());
        if (!request) {
            scheduleRetry();
            return Promise.resolve(false);
        }
        writing = true;
        pending = false;
        return request.then(function () {
            return true;
        }, function (error) {
            pending = true;
            if (window.console && typeof console.error === 'function') {
                console.error('保存 config.json 失败', error);
            }
            return false;
        }).then(function (saved) {
            writing = false;
            if (saved && pending) {
                return flush().then(function (nextSaved) {
                    settleWaiters(nextSaved);
                    return nextSaved;
                });
            }
            if (!saved) scheduleRetry();
            settleWaiters(saved);
            return saved;
        });
    }

    function scheduleSave() {
        pending = true;
        try {
            window.name = RELOAD_CACHE_PREFIX + JSON.stringify(snapshot());
        } catch (_) { /* window.name 不可用时仍正常写入 config.json */ }
        flush().catch(function () {});
    }

    function sendFinal() {
        const request = invokeSave(snapshot());
        if (request) request.catch(function () {});
    }

    const shim = {
        getItem: function (key) {
            key = String(key);
            return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
        },
        setItem: function (key, value) {
            data[String(key)] = String(value);
            scheduleSave();
        },
        removeItem: function (key) {
            key = String(key);
            if (Object.prototype.hasOwnProperty.call(data, key)) {
                delete data[key];
                scheduleSave();
            }
        },
        clear: function () {
            data = Object.create(null);
            scheduleSave();
        },
        key: function (index) {
            const list = sortedKeys();
            const position = Number(index);
            if (!Number.isInteger(position) || position < 0 || position >= list.length) return null;
            return list[position];
        }
    };
    Object.defineProperty(shim, 'length', {
        enumerable: true,
        get: function () { return sortedKeys().length; }
    });

    let nativeStorage = null;
    try {
        nativeStorage = window.localStorage;
    } catch (_) { /* localStorage 不可用时仍安装内存配置 */ }

    let installed;
    try {
        Object.defineProperty(window, 'localStorage', {
            configurable: true,
            enumerable: true,
            get: function () { return shim; },
            set: function () { /* 忽略外部替换 */ }
        });
        installed = window.localStorage === shim;
    } catch (_) {
        installed = false;
    }

    // 极少数 WebView 版本不允许覆盖 window.localStorage 时，回退为拦截 Storage 原型方法。
    if (!installed && nativeStorage && window.Storage && window.Storage.prototype) {
        const proto = window.Storage.prototype;
        const nativeGet = proto.getItem;
        const nativeSet = proto.setItem;
        const nativeRemove = proto.removeItem;
        const nativeClear = proto.clear;
        const nativeKey = proto.key;
        const lengthDescriptor = Object.getOwnPropertyDescriptor(proto, 'length');
        proto.getItem = function (key) {
            return this === nativeStorage ? shim.getItem(key) : nativeGet.call(this, key);
        };
        proto.setItem = function (key, value) {
            if (this === nativeStorage) shim.setItem(key, value);
            else nativeSet.call(this, key, value);
        };
        proto.removeItem = function (key) {
            if (this === nativeStorage) shim.removeItem(key);
            else nativeRemove.call(this, key);
        };
        proto.clear = function () {
            if (this === nativeStorage) shim.clear();
            else nativeClear.call(this);
        };
        proto.key = function (index) {
            return this === nativeStorage ? shim.key(index) : nativeKey.call(this, index);
        };
        if (lengthDescriptor && lengthDescriptor.get) {
            Object.defineProperty(proto, 'length', {
                configurable: true,
                enumerable: lengthDescriptor.enumerable,
                get: function () {
                    return this === nativeStorage ? shim.length : lengthDescriptor.get.call(this);
                }
            });
        }
    }

    window.__windowsConfigStorage = {
        flush: flush
    };

    window.setTimeout(function () {
        if (pending) {
            flush().catch(function () {});
        }
    }, 200);
    window.addEventListener('load', function () {
        if (pending) {
            flush().catch(function () {});
        }
    });
    window.addEventListener('pagehide', sendFinal);
    window.addEventListener('beforeunload', sendFinal);
})();
