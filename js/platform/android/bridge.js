// 图片混淆工具 — Android 原生桥接
// =============================================
// Android 构建通过系统 Storage Access Framework 选择图片/ZIP 和保存文件，
// 文件内容走 Tauri fs 插件的 ContentResolver 文件描述符通道；网页端和 Windows
// 端不会进入这里的流程。

(function () {
    'use strict';

    const tauri = window.__TAURI__;
    const invoke = tauri && tauri.core && typeof tauri.core.invoke === 'function'
        ? tauri.core.invoke.bind(tauri.core)
        : null;
    const isAndroid = window.__APP_PLATFORM__ === 'android' && !!invoke;

    /** @param {unknown} error */
    function errorMessage(error) {
        const raw = error instanceof Error
            ? error.message
            : (error && /** @type {any} */ (error).message) || String(error || '');
        return raw
            .replace(/^ANDROID_(?:PICK|SAVE)_FAILED:/, '')
            .replace(/^[A-Z_]+:/, '')
            || t('error.unknown');
    }

    /** @param {string} fileName */
    function guessMimeType(fileName) {
        const extension = (fileName.split('.').pop() || '').toLowerCase();
        /** @type {Record<string, string>} */
        const types = {
            png: 'image/png',
            jpg: 'image/jpeg',
            jpeg: 'image/jpeg',
            webp: 'image/webp',
            gif: 'image/gif',
            bmp: 'image/bmp',
            zip: 'application/zip',
            json: 'application/json',
        };
        return types[extension] || 'application/octet-stream';
    }

    /**
     * 读取原生选择结果并交给现有前端导入流程。
     * 只把实际选的 content:// URI 通过 fs 插件转为字节，不依赖 WebView 下载。
     */
    async function pickAndImport() {
        if (!isAndroid || !invoke) return;
        const picked = await invoke('android_pick_documents');
        if (!Array.isArray(picked) || picked.length === 0) return;

        /** @type {File[]} */
        const files = [];
        /** @type {string[]} */
        const failures = [];
        /**
         * @param {string} name
         * @param {unknown} error
         */
        const recordFailure = (name, error) => {
            failures.push(name);
            logError(name, t('log.common.addFailed', { msg: errorMessage(error) }));
        };
        for (const entry of picked) {
            const sourceName = entry && typeof entry.name === 'string' && entry.name
                ? entry.name
                : 'document';
            try {
                const raw = await invoke('plugin:fs|read_file', {
                    path: entry.uri,
                    options: null,
                });
                /** @type {BlobPart | null} */
                let part = null;
                if (Array.isArray(raw)) {
                    part = new Uint8Array(raw);
                } else if (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) {
                    part = /** @type {BlobPart} */ (raw);
                }
                if (!part) {
                    recordFailure(sourceName, t('native.fileUnavailable', { name: sourceName }));
                    continue;
                }
                files.push(new File([part], sourceName, {
                    type: entry.mime || guessMimeType(sourceName),
                    lastModified: Date.now(),
                }));
            } catch (error) {
                recordFailure(sourceName, error);
            }
        }

        if (failures.length > 0) {
            showTempStatus(t('native.importFailed', { msg: failures.join(', ') }), 3000);
        }
        if (files.length > 0) {
            await handleFiles(files);
        }
    }

    /**
     * 用系统“创建文档”面板选择保存位置，再通过原生输出流写入 content:// URI。
     * 若系统未向应用登记写授权，则回退到 MediaStore 保存到系统“下载”目录。
     * @param {Blob} blob
     * @param {string} fileName
     * @returns {Promise<boolean>} false 表示用户取消
     */
    async function saveBlob(blob, fileName) {
        if (!isAndroid || !invoke) return false;
        const mimeType = blob.type || guessMimeType(fileName);
        const target = await invoke('android_save_document', {
            fileName: fileName,
            mimeType: mimeType,
        });
        if (!target || !target.uri) return false;

        try {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const saveToDownloads = async function () {
                await writeNativeBytes('android_write_download', bytes, {
                    'x-file-name': encodeURIComponent(fileName),
                    'x-mime-type': encodeURIComponent(mimeType),
                });
                logWarn(t('android.label'), t('android.savedToDownloads'));
                window.setTimeout(function () {
                    showTempStatus(t('android.savedToDownloads'), 3500);
                }, 80);
            };
            // 保存面板返回前已检查过 URI 写授权；无授权时直接走 MediaStore 回退。
            if (target.writable === false) {
                await saveToDownloads();
                return true;
            }
            try {
                await writeNativeBytes('android_write_document', bytes, {
                    'x-document-uri': encodeURIComponent(target.uri),
                });
            } catch (_) {
                await saveToDownloads();
            }
            return true;
        } catch (error) {
            throw new Error(t('native.saveFailed', { msg: errorMessage(error) }));
        }
    }

    /**
     * @param {string} command
     * @param {Uint8Array} bytes
     * @param {Record<string, string>} headers
     */
    async function writeNativeBytes(command, bytes, headers) {
        const written = await invoke(command, bytes, { headers: headers });
        if (typeof written === 'number' && written !== bytes.byteLength) {
            throw new Error(t('error.unknown'));
        }
    }

    /**
     * 使用 Android 原生 Material 对话框确认高危操作。
     * @param {string} message
     * @returns {Promise<boolean>}
     */
    async function confirmAction(message) {
        if (!isAndroid || !invoke) return window.confirm(message);
        const okLabel = t('native.confirmOk');
        const result = await invoke('plugin:dialog|message', {
            title: t('native.confirmTitle'),
            message: String(message),
            kind: 'warning',
            buttons: { OkCancelCustom: [okLabel, t('native.confirmCancel')] },
        });
        return result === okLabel;
    }

    /**
     * 用系统默认浏览器打开外部 http/https 链接。
     * @param {string} url
     */
    async function openExternal(url) {
        if (!isAndroid || !invoke) {
            // noopener 是 window.open 的标准特性名，不是拼写错误。
            window.open(url, '_blank', 'noopener');
            return;
        }
        await invoke('android_open_external', { url: String(url) });
    }

    /**
     * 捕获外部链接，交给系统浏览器而不是当前 WebView。
     * @param {MouseEvent} event
     */
    function handleExternalLink(event) {
        if (event.type === 'auxclick' && event.button !== 1) return;
        const target = event.target instanceof Element ? event.target : null;
        const anchor = target
            ? /** @type {HTMLAnchorElement | null} */ (target.closest('a[href]'))
            : null;
        if (!anchor) return;
        let url;
        try {
            url = new URL(anchor.href);
        } catch (_) {
            return;
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
        // 同源锚点（例如 href="#" 的内部动作）仍交给页面自身处理。
        if (url.origin === window.location.origin) return;
        event.preventDefault();
        event.stopPropagation();
        void openExternal(url.href).catch(function (/** @type {unknown} */ error) {
            const message = errorMessage(error);
            showTempStatus(t('native.errors.openExternalFailed', { msg: message }), 3000);
            logError(t('android.label'), message);
        });
    }

    /** 返回键优先关闭应用内最上层界面，根页面再退到后台。 */
    function handleBackButton() {
        if (window.CustomSelect && window.CustomSelect.close()) return;
        if (typeof activeBasicViewerClose === 'function') {
            activeBasicViewerClose();
            return;
        }
        if (typeof viewerInstance !== 'undefined' && viewerInstance) {
            try {
                const viewer = /** @type {any} */ (viewerInstance);
                if (typeof viewer.hide === 'function') viewer.hide();
            } catch (_) { /* 查看器可能已自行关闭 */ }
            return;
        }
        if (typeof logPanelVisible !== 'undefined' && logPanelVisible) {
            closeLogPanel();
            return;
        }
        const settings = document.getElementById('settings-container');
        if (settings && settings.classList.contains('is-open')) {
            window.UI?.closeSettings?.();
            return;
        }
        const appEl = document.getElementById('app');
        if (appEl && appEl.classList.contains('drawer-open')) {
            window.UI?.closeDrawer?.(true);
            return;
        }
        if (document.getElementById('licenseView') && typeof hideLicenseView === 'function') {
            hideLicenseView();
            return;
        }
        void invoke('android_move_to_background').catch(function (/** @type {unknown} */ error) {
            logWarn(t('android.label'), errorMessage(error));
        });
    }

    /** 拦截添加图片按钮和隐藏文件输入，改用 Android 系统文件选择器。 */
    function init() {
        if (!isAndroid) return;
        document.addEventListener('click', handleExternalLink, true);
        document.addEventListener('auxclick', handleExternalLink, true);

        document.addEventListener('click', function (event) {
            const target = event.target instanceof Element ? event.target : null;
            if (!target) return;
            const proxy = target.closest('[data-proxy="add-images"]');
            const isFileInput = target.id === 'add-images';
            if (!proxy && !isFileInput) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            void pickAndImport().catch(function (error) {
                const message = errorMessage(error);
                showTempStatus(t('native.importFailed', { msg: message }), 3000);
                logError(t('android.label'), message);
            });
        }, true);

        const appApi = tauri && tauri.app;
        if (appApi && typeof appApi.onBackButtonPress === 'function') {
            void appApi.onBackButtonPress(function () {
                handleBackButton();
            }).catch(function (error) {
                logWarn(t('android.label'), errorMessage(error));
            });
        }
    }

    if (!isAndroid) {
        window.AndroidBridge = {
            isAndroid: false,
            init: function () {},
            pickAndImport: async function () {},
            saveBlob: async function () { return false; },
            confirmAction: function (message) { return Promise.resolve(window.confirm(message)); },
            openExternal: async function (/** @type {string} */ url) {
                window.open(url, '_blank', 'noopener');
            },
        };
        return;
    }

    document.documentElement.dataset.nativeAndroid = 'true';
    window.AndroidBridge = {
        isAndroid: true,
        init: init,
        pickAndImport: pickAndImport,
        saveBlob: saveBlob,
        confirmAction: confirmAction,
        openExternal: openExternal,
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
