// 图片混淆工具 — DOM 操作辅助函数

/** @type {{ bind: Function, unbind: Function }|null} 移动端气泡关闭处理器 */
let mobileTooltipCloser = null;
/** @type {((e: TouchEvent) => void) | null} 缓存指示器 touch 滚动监听器引用（防泄漏） */
let cacheIndicatorTouchListeners = null;

/**
 * 关闭除当前元素外的所有气泡提示，防止多个气泡同时显示导致界面溢出
 * @param {HTMLElement} currentEl - 当前需要保留的气泡元素
 */
function dismissOtherTooltips(currentEl) {
    document.querySelectorAll('#cacheIndicator.tooltip-active, .text-tooltip.tooltip-active').forEach(el => {
        if (el !== currentEl) el.classList.remove('tooltip-active', 'edge-left', 'edge-right');
    });
    if (mobileTooltipCloser && currentEl?.id !== 'cacheIndicator') {
        mobileTooltipCloser.unbind();
        mobileTooltipCloser = null;
    }
}

/**
 * 更新缓存方案指示器显示
 * @param {string} cacheType - 缓存类型
 */
function updateCacheIndicator(cacheType) {
    const indicator = document.getElementById('cacheIndicator');
    if (indicator) {
        indicator.textContent = cacheType;
        indicator.style.display = 'block';
        // 设置气泡提示数据
        const tooltipText = cacheType === 'Native'
            ? t('storage.indicatorNative')
            : (cacheType === 'Cache API' ? t('storage.indicatorCacheApi') : t('storage.indicatorIndexedDb'));
        indicator.setAttribute('data-tooltip', tooltipText);
        indicator.removeAttribute('title');

        // 清理旧的监听器
        if (mobileTooltipCloser) {
            mobileTooltipCloser.unbind();
            mobileTooltipCloser = null;
        }
        // 清理旧的 onclick
        indicator.onclick = null;

        // 清理旧的 touch 滚动监听器（无论当前屏幕尺寸，防止旧监听器残留）
        if (cacheIndicatorTouchListeners) {
            document.removeEventListener('touchstart', cacheIndicatorTouchListeners);
            document.removeEventListener('touchmove', cacheIndicatorTouchListeners);
            cacheIndicatorTouchListeners = null;
            indicator._touchDismissListener = null;
        }

        // 移动端点击事件
        if (window.innerWidth <= 768) {
            const closer = createClickOutsideCloser(indicator, ['tooltip-active']);
            mobileTooltipCloser = closer;

            indicator.onclick = function(e) {
                e.stopPropagation();
                // 激活前先关闭其他已展开的气泡，防止双气泡溢屏
                if (!indicator.classList.contains('tooltip-active')) {
                    dismissOtherTooltips(indicator);
                }
                indicator.classList.toggle('tooltip-active');
                closer.bind();
            };

            // 移动端滑动页面时关闭气泡
            cacheIndicatorTouchListeners = addTouchScrollDismiss(indicator);
        }
    }
}

/**
 * 更新缓存方案下拉菜单选项的可用状态
 * - 当前环境不支持的方案显示为灰色且禁止选择
 * - 仅在 StorageAdapter 初始化完成后调用
 */
function updateCacheSelectOptions() {
    const select = /** @type {HTMLSelectElement | null} */ (document.getElementById('cache-backend-select'));
    if (!select) return;

    const avail = {
        cacheApi: BrowserSupport.canTry('cacheApi'),
        indexedDb: BrowserSupport.canTry('indexedDb')
    };

    // 更新 Cache API 选项
    const cacheApiOption = /** @type {HTMLOptionElement | null} */ (select.querySelector('option[value="cache-api"]'));
    if (cacheApiOption) {
        if (!avail.cacheApi) {
            cacheApiOption.disabled = true;
            cacheApiOption.style.color = 'gray';
        } else {
            cacheApiOption.disabled = false;
            cacheApiOption.style.color = '';
        }
    }

    // 更新 IndexedDB 选项
    const indexedDbOption = /** @type {HTMLOptionElement | null} */ (select.querySelector('option[value="indexeddb"]'));
    if (indexedDbOption) {
        if (!avail.indexedDb) {
            indexedDbOption.disabled = true;
            indexedDbOption.style.color = 'gray';
        } else {
            indexedDbOption.disabled = false;
            indexedDbOption.style.color = '';
        }
    }

    // 同步下拉菜单值为当前实际使用的后端
    if (storage && storage.activeBackend) {
        const currentValue = storage.preference;
        if (select.value !== currentValue) {
            select.value = currentValue;
        }
    }
}

/**
 * 检测屏幕边缘，防止气泡超出屏幕
 * @param {HTMLElement} el
 */
function checkTooltipEdge(el) {
    const rect = el.getBoundingClientRect();
    const tooltipWidth = 200; // 估算气泡宽度（px）
    const centerX = rect.left + rect.width / 2;
    el.classList.remove('edge-left', 'edge-right');
    if (centerX - tooltipWidth / 2 < 10) {
        el.classList.add('edge-left');
    } else if (centerX + tooltipWidth / 2 > window.innerWidth - 10) {
        el.classList.add('edge-right');
    }
}

/**
 * 为文字气泡元素绑定PC悬停+移动端点击，含屏幕边缘检测
 * @param {HTMLElement} el
 */
function initTextTooltip(el) {
    // PC端：鼠标进入时检测边缘
    el.addEventListener('mouseenter', () => checkTooltipEdge(el));
    el.addEventListener('mouseleave', () => el.classList.remove('edge-left', 'edge-right'));

    // 移动端点击行为
    if (window.innerWidth > 768) return;
    const closer = createClickOutsideCloser(el, ['tooltip-active', 'edge-left', 'edge-right']);

    el.addEventListener('click', function(e) {
        e.stopPropagation();
        // 激活前先关闭其他已展开的气泡，防止双气泡溢屏
        if (!el.classList.contains('tooltip-active')) {
            dismissOtherTooltips(el);
        }
        el.classList.toggle('tooltip-active');

        if (el.classList.contains('tooltip-active')) {
            checkTooltipEdge(el);
            if (mobileTooltipCloser && mobileTooltipCloser !== closer) mobileTooltipCloser.unbind();
            mobileTooltipCloser = closer;
            closer.bind();
        } else {
            el.classList.remove('edge-left', 'edge-right');
            closer.unbind();
            if (mobileTooltipCloser === closer) mobileTooltipCloser = null;
        }
    });

    addTouchScrollDismiss(el);
}

/**
 * 绑定自定义数字步进按钮（− / +），通过 input/change 事件与现有校验、
 * 持久化逻辑联动，并同步按钮的禁用状态。
 * @param {HTMLInputElement} input
 */
function initNumberStepper(input) {
    const stepper = input.closest('.num-stepper');
    if (!stepper) return;
    const decBtn = /** @type {HTMLButtonElement | null} */ (stepper.querySelector('[data-stepper-action="dec"]'));
    const incBtn = /** @type {HTMLButtonElement | null} */ (stepper.querySelector('[data-stepper-action="inc"]'));

    /** @param {'min'|'max'} attr */
    const readLimit = function(attr) {
        const raw = input.getAttribute(attr);
        if (raw === null || raw === '') return NaN;
        const value = Number(raw);
        return Number.isFinite(value) ? value : NaN;
    };

    const syncButtons = function() {
        const value = Number(input.value);
        const hasValue = input.value.trim() !== '' && Number.isFinite(value);
        const min = readLimit('min');
        const max = readLimit('max');
        if (decBtn) decBtn.disabled = hasValue && Number.isFinite(min) && value <= min;
        if (incBtn) incBtn.disabled = hasValue && Number.isFinite(max) && value >= max;
    };

    /** @param {number} direction */
    const changeBy = function(direction) {
        const step = Number(input.step) || 1;
        const min = readLimit('min');
        const max = readLimit('max');
        let value = Number(input.value);
        if (input.value.trim() === '' || !Number.isFinite(value)) {
            value = Number.isFinite(min) ? min : 0;
        } else {
            value += direction * step;
        }
        if (Number.isFinite(min)) value = Math.max(min, value);
        if (Number.isFinite(max)) value = Math.min(max, value);
        const nextValue = String(value);
        if (input.value !== nextValue) {
            input.value = nextValue;
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.dispatchEvent(new Event('change', { bubbles: true }));
        }
        syncButtons();
    };

    if (decBtn) decBtn.addEventListener('click', function() { changeBy(-1); });
    if (incBtn) incBtn.addEventListener('click', function() { changeBy(1); });
    input.addEventListener('keydown', function(e) {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            changeBy(e.key === 'ArrowUp' ? 1 : -1);
        }
    });
    input.addEventListener('input', syncButtons);
    input.addEventListener('change', syncButtons);
    // 滑块等外部逻辑可能直接修改 input.value，进入步进器时刷新禁用状态
    stepper.addEventListener('pointerenter', syncButtons);
    stepper.addEventListener('focusin', syncButtons);
    syncButtons();
}

/**
 * 生成图标标记。多文件构建沿用 CSS mask 图标；单文件构建使用内联 SVG，
 * 引用构建时注入的图标精灵，避免再向单文件写入图标 data URI。
 * @param {string} name - 图标名称（对应 img/icons/{name}.svg）
 * @returns {string}
 */
function getIconHtml(name) {
    const className = 'icon icon-' + name;
    if (!window.__SINGLE_FILE__) {
        return '<span class="' + className + '" aria-hidden="true"></span>';
    }
    if (name === 'theme') {
        return '<svg class="' + className + '" aria-hidden="true" focusable="false">'
            + '<use class="icon-theme-dark-use" href="#iot-icon-theme-dark"></use>'
            + '<use class="icon-theme-light-use" href="#iot-icon-theme-light"></use>'
            + '</svg>';
    }
    return '<svg class="' + className + '" aria-hidden="true" focusable="false">'
        + '<use href="#iot-icon-' + name + '"></use>'
        + '</svg>';
}

/**
 * 创建动态图标元素，供预览、设置等模块直接挂载到按钮中。
 * @param {string} name - 图标名称
 * @returns {Element}
 */
function createIconElement(name) {
    const template = document.createElement('template');
    template.innerHTML = getIconHtml(name);
    const icon = template.content.firstElementChild;
    if (!icon) throw new Error('无法创建图标：' + name);
    return icon;
}

/**
 * 根据图片 ID 获取对应的 DOM 元素（消除重复的 [data-id] 查询）
 * @param {string} id - 图片 ID
 * @returns {HTMLElement|null}
 */
function getImageItemEl(id) {
    return document.querySelector(`[data-id="${id}"]`);
}

/**
 * 创建点击外部关闭处理器，用于 tooltip 等浮层组件
 * @param {HTMLElement} el - 目标元素
 * @param {string[]} classList - 关闭时需移除的 CSS 类名
 * @returns {{ bind: () => void, unbind: () => void }}
 */
function createClickOutsideCloser(el, classList) {
    let controller = null;
    function remove() {
        if (controller) {
            controller.abort();
            controller = null;
        }
    }
    return {
        bind() {
            remove();
            controller = new AbortController();
            const signal = controller.signal;
            // 使用 passive 优化移动端滚动性能
            document.addEventListener('click', (ev) => {
                if (!el.contains(/** @type {Node} */ (ev.target))) {
                    el.classList.remove(...classList);
                    remove();
                }
            }, { signal, passive: true });
        },
        unbind: remove
    };
}

/**
 * 检查 localStorage 是否可用于非保护键
 * @param {string} key
 */
function isStorageEnabledForKey(key) {
    return key === 'localStorageEnabled' || localStorageEnabled;
}

/**
 * 显示一条 Toast（最多同时 1 条，3 秒后自动消失）
 * @param {string} message - 文案
 * @param {'info'|'success'|'error'} [type='info']
 * @param {number} [duration=3000]
 */
function showToast(message, type = 'info', duration = 3000) {
    const host = document.getElementById('toastHost');
    if (!host) return;
    host.innerHTML = '';
    const toast = document.createElement('div');
    toast.className = 'toast' + (type === 'error' ? ' is-error' : type === 'success' ? ' is-success' : '');
    toast.textContent = String(message).trim();
    host.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('is-visible'));
    setTimeout(() => {
        toast.classList.remove('is-visible');
        setTimeout(() => toast.remove(), 240);
    }, Math.max(800, duration));
}

/**
 * 释放单个 img 元素的 Blob URL，避免内存泄漏
 * @param {HTMLImageElement} img
 */
function releaseImgBlob(img) {
    if (img && img.dataset.blobUrl && img.dataset.blobUrl.startsWith('blob:')) {
        URL.revokeObjectURL(img.dataset.blobUrl);
        img.onerror = null;  // 避免清空 src 时触发虚假的"图片加载失败"日志
        img.src = '';
        delete img.dataset.blobUrl;
    }
}

/**
 * 释放容器中所有图片元素的 Blob URL（复用 releaseImgBlob 逻辑）
 * @param {Element} container
 */
function revokeBlobUrls(container) {
    if (!container) return;
    container.querySelectorAll('img').forEach(img => releaseImgBlob(img));
}

/**
 * 触发浏览器下载 Blob
 * @param {Blob | MediaSource} blob
 * @param {string} fileName
 * @returns {Promise<boolean>} 桌面端返回是否已保存；网页端始终返回 true
 */
function downloadBlob(blob, fileName) {
    if (window.AndroidBridge && window.AndroidBridge.isAndroid) {
        return window.AndroidBridge.saveBlob(/** @type {Blob} */ (blob), fileName);
    }
    if (window.DesktopBridge && window.DesktopBridge.isDesktop) {
        return window.DesktopBridge.saveBlob(/** @type {Blob} */ (blob), fileName);
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.download = fileName;
    a.href = url;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 100);
    return Promise.resolve(true);
}

/**
 * 高危操作确认：桌面端使用原生确认框，网页端沿用浏览器 confirm()。
 * 无法弹出确认框时按取消处理，避免清除配置等操作在用户未确认时执行。
 * @param {string} message
 * @returns {Promise<boolean>}
 */
async function confirmDangerousAction(message) {
    const androidBridge = window.AndroidBridge;
    if (androidBridge && androidBridge.isAndroid && typeof androidBridge.confirmAction === 'function') {
        try {
            return await androidBridge.confirmAction(message);
        } catch (error) {
            console.error('原生确认对话框不可用', error);
            return false;
        }
    }
    const bridge = window.DesktopBridge;
    if (bridge && bridge.isDesktop && typeof bridge.confirmAction === 'function') {
        try {
            return await bridge.confirmAction(message);
        } catch (error) {
            console.error('原生确认对话框不可用', error);
            return false;
        }
    }
    return confirm(message);
}

/**
 * 在图片项上显示处理中遮罩，返回遮罩元素
 * @param {HTMLElement} item
 */
function showProcessingOverlay(item) {
    const overlay = document.createElement('div');
    overlay.className = 'processing-overlay';
    overlay.innerHTML = '<div class="loading"></div>';
    item.querySelector('.thumbnail-container').appendChild(overlay);
    return overlay;
}

/**
 * 显示批量操作结果状态消息
 * @param {number} successCount
 * @param {number} failureCount
 * @param {string} actionVerbKey
 */
function showBatchStatus(successCount, failureCount, actionVerbKey) {
    let message;
    if (failureCount === 0) {
        message = t('toast.allSucceeded', { action: t(actionVerbKey), n: successCount });
    } else if (successCount === 0) {
        message = t('toast.allFailed', { action: t(actionVerbKey), n: failureCount });
    } else {
        message = t('toast.partial', { ok: successCount, fail: failureCount });
    }
    showTempStatus(message, 3000);
}

/**
 * 校验 RGB 输入值（过滤非数字字符 + 钳位到 0-255），返回数值
 * @param {HTMLInputElement} input
 */
function validateRgbInput(input) {
    // 过滤所有非数字字符，仅保留 0-9
    let raw = input.value.replace(/[^0-9]/g, '');
    // 限制最大 3 位数字（0-255）
    if (raw.length > 3) raw = raw.slice(0, 3);
    input.value = raw;
    // 解析并钳位
    let value = raw === '' ? 0 : parseInt(raw);
    if (value > 255) {
        value = 255;
        input.value = '255';
    }
    return value;
}

/**
 * 校验质量输入值（钳位到 1-100），返回数值
 * @param {HTMLInputElement} input
 */
function validateQualityInput(input) {
    let value = parseInt(input.value) || 1;
    if (value > 100) value = 100;
    if (value < 1) value = 1;
    input.value = String(value);
    return value;
}

/**
 * @param {string} key
 * @param {string | boolean} value
 */
function saveSetting(key, value) {
    if (!isStorageEnabledForKey(key)) return;
    try { localStorage.setItem(key, String(value)); } catch (e) {}
}
/**
 * @param {string} key
 */
function loadSetting(key) {
    if (!isStorageEnabledForKey(key)) return null;
    try { return localStorage.getItem(key); } catch (e) { return null; }
}

/**
 * @param {HTMLElement} element
 */
function addTouchScrollDismiss(element) {
    if (element._touchDismissListener) {
        document.removeEventListener('touchstart', element._touchDismissListener);
        document.removeEventListener('touchmove', element._touchDismissListener);
    }
    let startY = 0;
    const closeOnScroll = (/** @type {TouchEvent} */ e) => {
        if (!element.classList.contains('tooltip-active')) return;
        if (e.type === 'touchstart') { startY = e.touches[0].clientY; }
        else if (Math.abs(e.touches[0].clientY - startY) > 10) {
            element.classList.remove('tooltip-active', 'edge-left', 'edge-right');
        }
    };
    document.addEventListener('touchstart', closeOnScroll, { passive: true });
    document.addEventListener('touchmove', closeOnScroll, { passive: true });
    element._touchDismissListener = closeOnScroll;
    return closeOnScroll;
}

/**
 * @param {string} imageId
 * @param {boolean} [skipUI=false]
 */
function cleanupImageFromUi(imageId, skipUI = false) {
    const item = getImageItemEl(imageId);
    if (item) item.remove();
    if (imageLazyLoader) imageLazyLoader.unobserve(imageId);
    images = images.filter(item => item.id !== imageId);
    selectedImages.delete(imageId);
    if (typeof forgetThumbnailCacheState === 'function') forgetThumbnailCacheState(imageId);
    if (!skipUI) {
        updateSaveButtonText();
        updateImageCounter();
        if (images.length === 0) toggleEmptyState(true);
    }
}
