// 图片混淆工具 — DOM 事件绑定（DOMContentLoaded 统一入口）
// =============================================
// 事件监听器设置
// =============================================

// ---- 打包/逐个下载开关文字（文件作用域：尽早生效，避免语言初始化时序竞态） ----
function refreshZipToggleText() {
    const textEl = document.querySelector('.zip-download-text');
    if (!textEl) return;
    const zipToggle = /** @type {HTMLInputElement | null} */ (document.getElementById('zip-download-toggle'));
    const checked = zipToggle?.checked;
    textEl.textContent = checked ? t('common.zipDownloadOn') : t('common.zipDownloadOff');
}
// 脚本加载即刷新一次；语言切换时刷新；初始化完成后兜底刷新（防止首个 i18n:changed 在监听器注册前发出）
refreshZipToggleText();
window.addEventListener('i18n:changed', refreshZipToggleText);
if (typeof I18n !== 'undefined' && I18n._ready) {
    I18n._ready.then(function() { refreshZipToggleText(); }).catch(function() { /* 初始化失败时保持默认文字 */ });
}

// 页面加载完成后绑定事件（统一入口）
document.addEventListener('DOMContentLoaded', function() {
    // 初始化高频 DOM 元素缓存（避免后续重复查询）
    batchStatusEl = document.getElementById('batchStatus');
    initProgressDock();

    // content-head 已位于滚动区外，按主滚动区的实际滚动条宽度保持宽度与右侧对齐
    let mainAreaForHead = document.getElementById('mainArea');
    let mainScrollForHead = document.getElementById('mainScroll');
    if (mainAreaForHead && mainScrollForHead) {
        let syncMainScrollbarWidth = function() {
            mainAreaForHead.style.setProperty('--main-scrollbar-w',
                Math.max(0, mainScrollForHead.offsetWidth - mainScrollForHead.clientWidth) + 'px');
        };
        syncMainScrollbarWidth();
        if (typeof ResizeObserver !== 'undefined') {
            new ResizeObserver(syncMainScrollbarWidth).observe(mainScrollForHead);
        } else {
            window.addEventListener('resize', syncMainScrollbarWidth);
        }
    }

    // 日志面板：过滤 / 搜索 / 时间戳 / 自动滚动 / 复制
    initLogUI();

    // ---- 日志面板事件 ----
    const fab = document.getElementById('logFab');

    fab.addEventListener('click', toggleLogPanel);
    fab.addEventListener('keydown', function(e) {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggleLogPanel();
        }
    });
    document.getElementById('logPanelClose').addEventListener('click', closeLogPanel);

    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape' && logPanelVisible) closeLogPanel();
    });

    document.getElementById('logStats').addEventListener('click', function(e) {
        // 最小化时统计项只展示，不响应点击
        if (document.getElementById('logPanel').classList.contains('is-minimized')) return;
        const target = /** @type {Element} */ (e.target);
        const btn = /** @type {HTMLElement | null} */ (target.closest('.log-stat-btn'));
        if (!btn) return;
        const lv = btn.dataset.level;
        const newFilter = new Set(currentFilter);
        if (newFilter.has(lv)) {
            newFilter.delete(lv);
        } else {
            newFilter.add(lv);
        }
        renderLogPanel(newFilter);
    });

    // 日志窗口的拖动 / 缩放 / 停靠 / 移动抽屉手势由 js/ui/log-window.js 统一处理

    // ---- 全局 resize 监听 ----
    window.addEventListener('resize', handleWindowResize);

    // ---- 文件选择事件 ----
    document.getElementById('add-images').addEventListener('change', (e) => {
        const input = /** @type {HTMLInputElement} */ (e.target);
        const files = Array.from(input.files);
        if (files.length > 0) {
            void handleFiles(files);
            input.value = ''; // 清除选择，以便可以再次选择相同文件
        }
    });

    // ---- 按钮事件绑定 ----
    document.getElementById('clear-all').addEventListener('click', deleteSelectedImages);

    document.getElementById('encrypt-btn').addEventListener('click', () => processBatch('encrypt'));
    document.getElementById('decrypt-btn').addEventListener('click', () => processBatch('decrypt'));
    document.getElementById('restore-btn').addEventListener('click', () => processBatch('restore'));

    document.getElementById('save-format-btn').addEventListener('click', () => {
        const formatSelect = /** @type {HTMLSelectElement} */ (document.getElementById('save-format-select'));
        void saveImages(formatSelect.value);
    });

    // ---- 本地存储开关初始化 ----
    try {
        localStorageEnabled = localStorage.getItem('localStorageEnabled') !== 'false';
    } catch (e) {
        localStorageEnabled = true;
    }

    // 加载视图模式偏好
    loadViewModePreference();

    // ---- 处理线程数设置（包含主线程，最小为 1） ----
    const threadCountInput = /** @type {HTMLInputElement | null} */ (document.getElementById('thread-count-input'));
    (function initThreadCount() {
        const maxThreads = getDefaultThreadCount();
        const savedThreads = loadSetting('threadCount');
        const currentThreads = setThreadCount(savedThreads === null ? maxThreads : savedThreads);
        if (!threadCountInput) return;
        threadCountInput.max = String(maxThreads);
        threadCountInput.value = String(currentThreads);
        const applyThreadCount = function() {
            const normalized = setThreadCount(threadCountInput.value);
            threadCountInput.value = String(normalized);
            if (localStorageEnabled) saveSetting('threadCount', String(normalized));
            if (!isProcessing) refreshWorkerPoolForThreadCount();
        };
        threadCountInput.addEventListener('change', applyThreadCount);
        threadCountInput.addEventListener('blur', applyThreadCount);
        initNumberStepper(threadCountInput);
    })();

    // 初始化保存按钮文字与图片计数器
    updateSaveButtonText();
    updateImageCounter();

    // ---- 视图切换按钮事件 ----
    const viewToggleBtn = document.getElementById('view-toggle-btn');
    if (viewToggleBtn) {
        viewToggleBtn.addEventListener('click', (e) => {
            e.preventDefault();
            void switchViewMode();
        });
    }

    // ---- 事件委托：在 imageList 容器上统一处理图片项按钮点击 ----
    const imageList = document.getElementById('imageList');
    if (imageList) {
        imageList.addEventListener('click', function(event) {
            const target = /** @type {Element} */ (event.target);
            const actionButton = target.closest('.action-btn');
            if (actionButton) {
                event.stopPropagation();
                const operation = actionButton.getAttribute('data-operation');
                const imageItem = /** @type {HTMLElement | null} */ (actionButton.closest('.image-item'));

                if (imageItem && operation) {
                    const imageId = imageItem.dataset.id;

                    if (operation === 'delete') {
                        void deleteSingleImage(imageId);
                    } else {
                        void processSingle(imageId, operation);
                    }
                }
                return;
            }

            // 点击 image-item 空白区域时切换勾选状态
            const imageItem = /** @type {HTMLElement | null} */ (target.closest('.image-item'));
            if (imageItem &&
                !target.closest('.select-checkbox') &&
                !target.closest('.thumbnail-container')) {
                const checkbox = /** @type {HTMLElement | null} */ (imageItem.querySelector('.select-checkbox'));
                if (checkbox) {
                    checkbox.click();
                }
            }
        });
    }

    // ---- 刷新缩略图按钮事件 ----
    const refreshBtn = document.getElementById('refresh-list-btn');
    if (refreshBtn) {
        refreshBtn.addEventListener('click', (e) => {
            e.preventDefault();
            void refreshAllThumbnails();
        });
    }

    // ---- 设置按钮事件 ----
    const settingsBtn = document.getElementById('settings-btn');
    const settingsContainer = document.getElementById('settings-container');
    const closeSettingsBtn = document.getElementById('close-settings-btn');

    if (settingsBtn && settingsContainer) {
        const closeSettingsPanel = () => {
            // 先移走面板内焦点，避免 aria-hidden 作用于仍聚焦的关闭按钮
            if (settingsContainer.contains(document.activeElement)) {
                (/** @type {HTMLElement} */ (document.activeElement)).blur();
            }
            settingsContainer.classList.remove('is-open');
            settingsContainer.setAttribute('aria-hidden', 'true');
            disconnectColorPicker();
        };

        settingsBtn.addEventListener('click', (e) => {
            e.preventDefault();
            const isOpen = settingsContainer.classList.contains('is-open');
            if (!isOpen) {
                settingsContainer.classList.add('is-open');
                settingsContainer.setAttribute('aria-hidden', 'false');
                if (!colorPickerInstance) {
                    updateColorInputs(null);
                    setTimeout(() => initColorPicker(), 100);
                }
                return;
            }

            // 已从左栏打开：切到顶栏位置，不关闭
            if (settingsContainer.classList.contains('from-sidebar')) {
                settingsContainer.classList.remove('from-sidebar');
                return;
            }

            closeSettingsPanel();
        });

        if (closeSettingsBtn) {
            closeSettingsBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                closeSettingsPanel();
            });
        }
    }

    // ---- 颜色输入框事件绑定 ----
    const hexInput = /** @type {HTMLInputElement | null} */ (document.getElementById('hex-input'));
    const rgbRInput = /** @type {HTMLInputElement | null} */ (document.getElementById('rgb-r-input'));
    const rgbGInput = /** @type {HTMLInputElement | null} */ (document.getElementById('rgb-g-input'));
    const rgbBInput = /** @type {HTMLInputElement | null} */ (document.getElementById('rgb-b-input'));

    /**
     * 从粘贴事件读取颜色，并兼容旧版 window.clipboardData
     * @param {ClipboardEvent} e
     * @returns {{r: number, g: number, b: number}|null}
     */
    function getPastedColor(e) {
        const clipboardData = e.clipboardData || window.clipboardData;
        if (!clipboardData) return null;
        return parseColor(clipboardData.getData('text'));
    }

    if (hexInput) {
        let isHexInputBusy = false;
        let lastValidValue = '#FFFFFF';

        hexInput.addEventListener('input', (e) => {
            if (isHexInputBusy) return;
            isHexInputBusy = true;

            const target = /** @type {HTMLInputElement} */ (e.target);
            const rawValue = target.value.trim();
            let value = '#' + rawValue.replace(/#/g, '').replace(/[^0-9A-Fa-f]/g, '').substring(0, 6);

            const hexPart = value.substring(1).toUpperCase();
            if (hexPart.length === 3 || hexPart.length === 6) {
                lastValidValue = value;
            }

            requestAnimationFrame(() => {
                target.value = value;
                updateColorFromHex(value);
                isHexInputBusy = false;
            });
        });

        hexInput.addEventListener('keydown', (e) => {
            if (e.key === 'Backspace' || e.key === 'Delete') {
                const cursorPos = hexInput.selectionStart;
                if (cursorPos <= 1) {
                    e.preventDefault();
                }
            }
        });

        hexInput.addEventListener('focus', () => {
            let value = hexInput.value.trim();
            value = value.replace(/#/g, '');
            value = '#' + value.replace(/[^0-9A-Fa-f]/g, '');
            if (value.length > 7) {
                value = value.substring(0, 7);
            }
            lastValidValue = value;
        });

        hexInput.addEventListener('paste', (e) => {
            const rgb = getPastedColor(e);
            if (rgb) {
                e.preventDefault();
                const hex = '#' + [rgb.r, rgb.g, rgb.b]
                    .map(c => c.toString(16).padStart(2, '0').toUpperCase())
                    .join('');
                hexInput.value = hex;
                lastValidValue = hex;
                updateColorFromHex(hex);
            }
        });

        hexInput.addEventListener('blur', () => {
            const hexPart = hexInput.value.substring(1);
            if (hexPart.length === 3 || hexPart.length === 6) {
                updateColorInputs(null);
            } else {
                hexInput.value = lastValidValue;
                updateColorFromHex(lastValidValue);
            }
        });
    }

    // 为所有RGB输入框添加粘贴事件监听
    [rgbRInput, rgbGInput, rgbBInput].forEach(input => {
        if (input) {
            input.addEventListener('paste', (e) => {
                const rgb = getPastedColor(e);

                if (rgb && rgbRInput && rgbGInput && rgbBInput) {
                    e.preventDefault();
                    rgbRInput.value = String(rgb.r);
                    rgbGInput.value = String(rgb.g);
                    rgbBInput.value = String(rgb.b);
                    updateColorFromRgb();
                }
            });
        }
    });

    for (const input of [rgbRInput, rgbGInput, rgbBInput]) {
        if (!input) continue;
        input.addEventListener('input', () => {
            validateRgbInput(input);
            updateColorFromRgb();
        });
        input.addEventListener('blur', () => {
            if (input.value === '') {
                input.value = '0';
            }
            updateColorInputs(null);
        });
    }

    // ---- 页面卸载清理 ----
    window.addEventListener('beforeunload', () => {
        if (resizeDebounceTimer) {
            clearTimeout(resizeDebounceTimer);
            resizeDebounceTimer = null;
        }

        if (imageLazyLoader) {
            imageLazyLoader.disconnect();
        }

        if (_workerPool) {
            _workerPool.terminate();
            _workerPool = null;
        }
        if (typeof terminateCurveWorker === 'function') terminateCurveWorker();

        clearAllCanvasPools();

        window.viewerLoadPromise = null;

        clearOverlays();

        if (cacheIndicatorTouchListeners) {
            document.removeEventListener('touchstart', cacheIndicatorTouchListeners);
            document.removeEventListener('touchmove', cacheIndicatorTouchListeners);
            cacheIndicatorTouchListeners = null;
            const indicator = document.getElementById('cacheIndicator');
            if (indicator) indicator._touchDismissListener = null;
        }
        if (mobileTooltipCloser) {
            mobileTooltipCloser.unbind();
            mobileTooltipCloser = null;
        }

        cleanupExistingViewer();

        const basicViewer = document.querySelector('[data-basic-viewer]');
        if (basicViewer) {
            const img = basicViewer.querySelector('img');
            if (img && img.src && img.src.startsWith('blob:')) {
                URL.revokeObjectURL(img.src);
            }
            basicViewer.remove();
        }

        try {
            if (storage.db) storage.db.close();
            indexedDB.deleteDatabase('ImageObfuscationDB');
        } catch (e) { /* 忽略异常 */ }
        try {
            if (typeof caches !== 'undefined') {
                caches.delete('image-obfuscation-cache-v1').catch(() => {});
            }
        } catch (e) { /* 忽略异常 */ }
    });

    // ---- 页面可见性变化处理 ----
    window.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            smartClearCanvasPools();
            clearOverlays();
        } else {
            preCreateCommonCanvases();
        }
    });

    // ---- 双向绑定辅助函数 ----
    /**
     * 双向绑定开关控件与 localStorage
     * @param {string} id
     * @param {string} key
     * @param {(checked: boolean) => void} [onChange]
     */
    function bindToggle(id, key, onChange) {
        const el = /** @type {HTMLInputElement | null} */ (document.getElementById(id));
        if (!el) return;
        el.addEventListener('change', () => {
            if (!localStorageEnabled) return;
            saveSetting(key, el.checked);
            if (onChange) onChange(el.checked);
        });
        const saved = loadSetting(key);
        if (saved !== null) el.checked = saved === 'true';
        if (onChange) onChange(el.checked);
    }
    /**
     * 双向绑定下拉框与 localStorage
     * @param {string} id
     * @param {string} key
     * @param {(value: string) => void} [callback]
     */
    function bindSelect(id, key, callback) {
        const el = /** @type {HTMLSelectElement | null} */ (document.getElementById(id));
        if (!el) return;
        el.addEventListener('change', () => {
            if (!localStorageEnabled) return;
            saveSetting(key, el.value);
            if (callback) callback(el.value);
        });
        const saved = loadSetting(key);
        if (saved) {
            el.value = saved;
            if (callback) callback(saved);
        }
    }

    // ---- 图片质量 slider 与 number input 双向同步 ----
    const qualitySlider = /** @type {HTMLInputElement | null} */ (document.getElementById('quality-slider'));
    const qualityInput = /** @type {HTMLInputElement | null} */ (document.getElementById('quality-input'));

    /**
     * @param {string} source
     * @param {string} value
     */
    function syncQuality(source, value) {
        const percent = Math.max(1, Math.min(100, parseInt(value) || 1));
        imageQuality = percent / 100;
        if (source !== 'slider' && qualitySlider) qualitySlider.value = String(percent);
        if (source !== 'input' && qualityInput) {
            qualityInput.value = String(percent);
            // 同步自定义步进器按钮的禁用状态（change 不触发 input 的重复校验）
            qualityInput.dispatchEvent(new Event('change', { bubbles: true }));
        }
        if (localStorageEnabled) saveSetting('imageQuality', String(percent));
    }

    if (qualitySlider) {
        qualitySlider.addEventListener('input', () => syncQuality('slider', qualitySlider.value));
    }
    if (qualityInput) {
        qualityInput.addEventListener('input', () => {
            if (qualityInput.value === '') return;
            validateQualityInput(qualityInput);
            syncQuality('input', qualityInput.value);
        });
        qualityInput.addEventListener('blur', () => {
            validateQualityInput(qualityInput);
            syncQuality('input', qualityInput.value);
        });
    }

    // 初始化文字气泡（可能同时存在多个，如 WebP 无损提示与处理线程数提示）
    document.querySelectorAll('.text-tooltip').forEach(function(node) {
        initTextTooltip(/** @type {HTMLElement} */ (node));
    });

    // ---- 本地存储开关 UI 绑定 ----
    const lsToggle = /** @type {HTMLInputElement | null} */ (document.getElementById('localstorage-toggle'));
    if (lsToggle) {
        lsToggle.checked = localStorageEnabled;
        lsToggle.addEventListener('change', function() {
            try {
                localStorageEnabled = this.checked;
                saveSetting('localStorageEnabled', this.checked);
                if (!this.checked) {
                    for (let i = localStorage.length - 1; i >= 0; i--) {
                        const key = localStorage.key(i);
                        if (key !== 'localStorageEnabled') localStorage.removeItem(key);
                    }
                }
            } catch (e2) {
                localStorageEnabled = true;
            }
        });
    }

    bindToggle('webp-lossless-toggle', 'webpLossless');
    bindToggle('zip-download-toggle', 'zipDownload');
    // bindToggle 恢复 checked 时不会触发 change，需显式同步一次开关文字
    refreshZipToggleText();
    bindSelect('save-format-select', 'saveFormat');
    bindSelect('log-level-select', 'logLevel', (v) => {
        if (LOG_LEVEL_HIERARCHY.includes(v)) {
            logLevel = /** @type {'off'|'error'|'warn'|'info'|'log'} */ (v);
        }
    });
    bindToggle('viewerjs-toggle', 'viewerJs', (v) => { useViewerJs = v; });
    bindToggle('pickr-toggle', 'pickrJs', (v) => {
        usePickr = v;
        if (!v) {
            disposeColorPicker();
        } else if (colorPickerInstance === null && settingsContainer && settingsContainer.classList.contains('is-open')) {
            initColorPicker();
        }
    });

    // 开关状态变化时同步更新打包/逐个下载文字（函数定义在文件作用域）
    document.getElementById('zip-download-toggle')?.addEventListener('change', refreshZipToggleText);

    // 缓存方案下拉菜单
    bindSelect('cache-backend-select', 'cacheBackend', async (v) => {
        // 桌面端由原生会话文件层接管，不执行浏览器缓存方案迁移。
        if (storage.native) return;
        if (images.length > 0) {
            const effective = v === 'auto'
                ? (BrowserSupport.isAvailable('cacheApi') ? 'cache-api' : (BrowserSupport.isAvailable('indexedDb') ? 'indexeddb' : ''))
                : v;
            const label = v === 'auto'
                ? t('storage.auto') + '（' + (effective === 'cache-api' ? t('storage.cacheApi') : effective === 'indexeddb' ? t('storage.indexeddb') : t('storage.unavailable')) + '）'
                : (v === 'cache-api' ? t('storage.cacheApi') : t('storage.indexeddb'));
            if (!(await confirmDangerousAction(t('confirm.migrateCache', { n: images.length, label: label })))) {
                const el = /** @type {HTMLSelectElement | null} */ (document.getElementById('cache-backend-select'));
                if (el) el.value = storage.preference;
                saveSetting('cacheBackend', storage.preference);
                return;
            }
        }
        try {
            await storage.reinit(/** @type {'auto'|'cache-api'|'indexeddb'} */ (v));
            const effectiveLabel = v === 'auto'
                ? t('storage.auto') + ' (' + t('log.storage.actualBackend', { backend: storage.activeBackend === 'cache-api' ? t('storage.cacheApi') : t('storage.indexeddb') }) + ')'
                : (v === 'cache-api' ? t('storage.cacheApi') : t('storage.indexeddb'));
            logInfo(t('log.storage.label'), t('log.storage.cacheBackendSwitched', { label: effectiveLabel }));
        } catch (e) {
            logWarn(t('log.storage.label'), t('log.storage.switchFailed', { msg: e.message || e }));
        }
    });
    bindToggle('timer-toggle', 'processingTimer', (v) => { timerEnabled = v; });

    // 清除 localStorage 按钮
    document.getElementById('clear-localstorage-btn')?.addEventListener('click', async () => {
        if (!(await confirmDangerousAction(t('confirm.clearLocalStorage')))) return;
        try {
            localStorage.clear();
            saveSetting('localStorageEnabled', 'true');
        } catch (e) { /* localStorage 不可用，跳过 */ }
        localStorageEnabled = true;
        const lsToggleEl = /** @type {HTMLInputElement | null} */ (document.getElementById('localstorage-toggle'));
        if (lsToggleEl) lsToggleEl.checked = true;
        logInfo(t('log.localStorage.label'), t('log.localStorage.cleared'));
        const configStorage = /** @type {any} */ (window).__desktopConfigStorage;
        if (configStorage && typeof configStorage.flush === 'function') {
            // 桌面端配置写入 config.json，刷新前等待写入完成，避免清除结果丢失。
            await configStorage.flush();
        }
        location.reload();
    });

    // 从 localStorage 恢复图片质量
    (function loadQuality() {
        const savedQuality = loadSetting('imageQuality');
        if (savedQuality !== null) {
            const percent = Math.max(1, Math.min(100, parseInt(savedQuality) || 100));
            imageQuality = percent / 100;
            if (qualitySlider) qualitySlider.value = String(percent);
            if (qualityInput) qualityInput.value = String(percent);
        }
    })();
    // 质量值恢复完成后再初始化步进器，确保初始按钮禁用状态正确
    if (qualityInput) initNumberStepper(qualityInput);

    // 初始化图片懒加载器（IntersectionObserver）
    // 主区是独立滚动容器，必须把 root 指向它，否则滚动到底不会触发加载
    imageLazyLoader = new ImageLazyLoader({
        root: document.getElementById('mainScroll'),
        rootMargin: '0px 0px 400px 0px',
        threshold: 0.01
    });

    // ---- 语言切换后刷新所有动态文案（打包下载文字由文件作用域监听刷新） ----
    window.addEventListener('i18n:changed', () => {
        updateSaveButtonText();
        updateImageCounter();
        for (const img of images) updateImageInfo(img.id);
        if (storage && storage.activeBackend) {
            updateCacheIndicator(storage.activeBackend === 'native'
                ? 'Native'
                : (storage.activeBackend === 'cache-api' ? 'Cache API' : 'IndexedDB'));
        }
        if (logPanelVisible) renderLogPanel(currentFilter);
    });
});
