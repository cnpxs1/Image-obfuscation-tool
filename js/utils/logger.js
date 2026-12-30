// 图片混淆工具 — 日志系统（数据 + DevTools 风格面板）
//
// 数据层：LogManager（最多 100 条，error / warn / info / log 四级）
// 级别约定：
//   error — 当前操作失败，或核心能力不可用
//   warn  — 可恢复降级、部分失败或非关键资源异常
//   info  — 用户可感知的关键状态、批量操作汇总（含处理计时）
//   log   — 仅排障使用的步骤与诊断明细
// 展示层：级别过滤、文本搜索、时间戳开关、自动滚动、复制、清空
// 窗口行为（拖动 / 缩放 / 停靠 / 移动端抽屉）在 js/ui/log-window.js

// ==================== 日志数据层 ====================

/**
 * 当前日志输出阈值。由高级设置中的 logLevel 绑定更新。
 * 日志级别必须早于日志 API 初始化，避免其它脚本的异步回调访问未声明变量。
 * @type {'off'|'error'|'warn'|'info'|'log'}
 */
let logLevel = 'warn';
try {
    // 存储适配器在 DOMContentLoaded 之前就开始初始化，需提前恢复已保存的日志级别
    if (localStorage.getItem('localStorageEnabled') !== 'false') {
        const savedLogLevel = localStorage.getItem('logLevel');
        if (LOG_LEVEL_HIERARCHY.includes(savedLogLevel)) {
            logLevel = /** @type {'off'|'error'|'warn'|'info'|'log'} */ (savedLogLevel);
        }
    }
} catch (e) {
    // localStorage 不可用时保持默认 warn
}

// 固定原生控制台方法，避免被后续代码替换后产生递归或丢失输出
const _origConsoleLog = console.log.bind(console);
const _origConsoleWarn = console.warn.bind(console);
const _origConsoleError = console.error.bind(console);

/** @type {Array<Object>} 日志数据存储 */
let logs = [];

/**
 * 按当前界面语言格式化日志时间（HH:mm:ss.SSS）；自定义语言 locale 非法时回退 zh-CN
 * @param {Date} timestamp
 */
function formatLogTimestamp(timestamp) {
    /** @type {(n: number, len?: number) => string} */
    const pad = (n, len) => String(n).padStart(len || 2, '0');
    try {
        return pad(timestamp.getHours()) + ':' + pad(timestamp.getMinutes()) + ':' + pad(timestamp.getSeconds()) + '.' + pad(timestamp.getMilliseconds(), 3);
    } catch (e) {
        return '00:00:00.000';
    }
}

/**
 * 日志管理器
 * 统一管理四级日志的添加、查询和清理
 */
const LogManager = {
    _counts: { error: 0, warn: 0, info: 0, log: 0 },

    /**
     * @param {unknown} fileName
     * @param {unknown} reason
     * @param {string} level
     * @param {Record<string, any>} [metadata]
     */
    add(fileName, reason, level, metadata = {}) {
        const timestamp = new Date();
        const logEntry = {
            id: Date.now().toString(36) + Math.random().toString(36).substring(2),
            fileName,
            reason,
            level,
            timestamp,
            formattedTime: formatLogTimestamp(timestamp),
            metadata: metadata,
        };
        logs.push(logEntry);
        if (level in this._counts) this._counts[level]++;
        if (logs.length > MAX_LOGS) {
            const removedLogs = logs.splice(0, logs.length - MAX_LOGS);
            for (const rl of removedLogs) {
                if (rl.level in this._counts) this._counts[rl.level]--;
            }
            this.cleanupLogs(removedLogs);
        }
        return logEntry;
    },

    cleanupLogs(targetLogs = logs) {
        targetLogs.forEach(log => {
            if (log.metadata) {
                Object.keys(log.metadata).forEach(key => {
                    const value = log.metadata[key];
                    if (typeof value === 'string' && value.startsWith('blob:')) {
                        try { URL.revokeObjectURL(value); } catch (e) { /* ignore */ }
                        delete log.metadata[key];
                    }
                });
            }
        });
    },

    /**
     * @param {any} logId
     */
    remove(logId) {
        const index = logs.findIndex(log => log.id === logId);
        if (index !== -1) {
            const removedLog = logs.splice(index, 1)[0];
            if (removedLog.level in this._counts) this._counts[removedLog.level]--;
            this.cleanupLogs([removedLog]);
            return true;
        }
        return false;
    },

    clear() {
        this._counts = { error: 0, warn: 0, info: 0, log: 0 };
        this.cleanupLogs();
        logs = [];
    },

    /**
     * @param {Set<string>} levels
     */
    getByLevels(levels) {
        if (!levels || levels.size === 0) return logs;
        return logs.filter(l => levels.has(l.level));
    },

    getCounts() {
        return { ...this._counts };
    },

    /** 返回最高严重级别，无日志时返回 null */
    getHighestLevel() {
        for (const lv of LEVEL_ORDER) {
            if (logs.some(l => l.level === lv)) return lv;
        }
        return null;
    }
};

/**
 * 检查给定级别是否满足当前日志输出阈值
 * @param {string} level
 */
function shouldOutputLog(level) {
    if (logLevel === 'off') return false;
    return LOG_LEVEL_HIERARCHY.indexOf(level) <= LOG_LEVEL_HIERARCHY.indexOf(logLevel);
}

// ---- 日志 API（内存记录 + 控制台；面板按帧合并刷新） ----

// 主日志函数（赋值覆盖早期存根，接管日志系统）
logError = function(fileName, reason, metadata = {}) {
    if (!shouldOutputLog('error')) return;
    LogManager.add(fileName, reason, 'error', metadata);
    _origConsoleError(`[ERROR] ${fileName} - ${reason}`, metadata);
    scheduleLogUiRefresh();
};

logWarn = function(fileName, reason, metadata = {}) {
    if (!shouldOutputLog('warn')) return;
    LogManager.add(fileName, reason, 'warn', metadata);
    _origConsoleWarn(`[WARN] ${fileName} - ${reason}`, metadata);
    scheduleLogUiRefresh();
};

logInfo = function(fileName, reason, metadata = {}) {
    if (!shouldOutputLog('info')) return;
    LogManager.add(fileName, reason, 'info', metadata);
    _origConsoleLog(`[INFO] ${fileName} - ${reason}`, metadata);
    scheduleLogUiRefresh();
};

logLog = function(...args) {
    if (!shouldOutputLog('log')) return;
    const reason = args.map(arg => typeof arg === 'string' ? arg : String(arg)).join(' ');
    LogManager.add(t('log.console'), reason, 'log');
    _origConsoleLog(...args);
    scheduleLogUiRefresh();
};

/**
 * 带上下文的排障明细（与 logLog 同属 log 级别）
 * 分类由 fileName 承载，消息只描述具体结果，避免在每条文案中重复场景词。
 */
logDebug = function(fileName, reason, metadata = {}) {
    if (!shouldOutputLog('log')) return;
    LogManager.add(fileName, reason, 'log', metadata);
    _origConsoleLog(`[LOG] ${fileName} - ${reason}`, metadata);
    scheduleLogUiRefresh();
};

/**
 * 提取运行时异常的可读信息，避免错误对象本身成为日志系统的二次异常源
 * @param {unknown} value
 */
function formatRuntimeLogError(value) {
    if (value && typeof value === 'object' && 'message' in value) {
        const message = /** @type {{ message?: unknown }} */ (value).message;
        if (typeof message === 'string' && message) return message;
    }
    if (typeof value === 'string' && value) return value;
    try {
        return String(value);
    } catch (e) {
        return t('error.unknown');
    }
}

/**
 * 记录未捕获异常。资源加载失败由各业务入口按上下文记录，这里只处理运行时异常。
 */
function installGlobalLogHandlers() {
    window.addEventListener('error', function(event) {
        if (!event.error) return;
        logError(
            t('log.runtime.label'),
            t('log.runtime.uncaught', { msg: formatRuntimeLogError(event.error) }),
            { source: event.filename || '', line: event.lineno || 0, column: event.colno || 0 }
        );
    });
    window.addEventListener('unhandledrejection', function(event) {
        logError(
            t('log.runtime.label'),
            t('log.runtime.unhandledRejection', { msg: formatRuntimeLogError(event.reason) })
        );
    });
}

installGlobalLogHandlers();

// ==================== 面板状态 ====================

let logPanelVisible = false;
/** @type {Set<string>} 空集 = 全部；可多选 error / warn / info / log */
let currentFilter = new Set();
let logSearchText = '';
let logShowTimestamp = true;
let logAutoscroll = true;
let lastLogTrigger = null;

/**
 * @param {string} id
 */
function logEl(id) {
    return document.getElementById(id);
}

function logPanelEl() {
    return logEl('logPanel');
}

function logListEl() {
    return logEl('logPanelList');
}

/**
 * 读取布尔偏好；缺省使用 defaultValue
 * @param {string} key
 * @param {boolean} defaultValue
 */
function readLogPref(key, defaultValue) {
    try {
        const saved = localStorage.getItem(key);
        if (saved === '0') return false;
        if (saved === '1') return true;
    } catch (e) { /* 忽略 */ }
    return defaultValue;
}

/**
 * @param {string} key
 * @param {boolean} value
 */
function writeLogPref(key, value) {
    try { localStorage.setItem(key, value ? '1' : '0'); } catch (e) { /* 忽略 */ }
}

function initLogPreferences() {
    logShowTimestamp = readLogPref('ui-log-timestamps', true);
    logAutoscroll = readLogPref('ui-log-autoscroll', true);
    const panel = logPanelEl();
    if (panel) panel.classList.toggle('hide-timestamps', !logShowTimestamp);
    const tsBtn = logEl('logTimestampBtn');
    if (tsBtn) tsBtn.setAttribute('aria-pressed', logShowTimestamp ? 'true' : 'false');
    const autoBtn = logEl('logAutoscrollBtn');
    if (autoBtn) autoBtn.setAttribute('aria-pressed', logAutoscroll ? 'true' : 'false');
}

// ==================== 渲染 ====================

/** 当前过滤条件（级别 + 搜索）下的日志 */
function getFilteredLogs() {
    let list = LogManager.getByLevels(currentFilter);
    const keyword = logSearchText.trim().toLowerCase();
    if (keyword) {
        list = list.filter(l => {
            const haystack = (l.fileName + ' ' + l.reason).toLowerCase();
            return haystack.indexOf(keyword) !== -1;
        });
    }
    return list;
}

/**
 * 创建单个日志条目 DOM 元素
 * @param {{ level: any; id: string; formattedTime: string; fileName: string; reason: string; }} l
 */
function createLogItem(l) {
    const item = document.createElement('div');
    item.className = `log-panel-item level-${l.level}`;
    item.dataset.logId = l.id;

    const ts = document.createElement('span');
    ts.className = 'log-timestamp';
    ts.textContent = l.formattedTime;

    const file = document.createElement('span');
    file.className = 'log-file';
    file.textContent = l.fileName;
    file.title = l.fileName;

    const reason = document.createElement('span');
    reason.className = 'log-reason';
    reason.textContent = l.reason;

    item.append(ts, file, reason);
    return item;
}

/**
 * 列表是否贴近底部（自动滚动的跟随条件）
 * @param {HTMLElement} list
 */
function isLogListNearBottom(list) {
    if (!list) return true;
    return list.scrollHeight - list.scrollTop - list.clientHeight < 40;
}

/**
 * @param {number} shown
 */
function updateLogStatusText(shown) {
    const statusEl = logEl('logStatusText');
    if (!statusEl) return;
    const footer = statusEl.parentElement;
    if (footer) footer.hidden = false;
    statusEl.hidden = false;

    const isFiltered = currentFilter.size > 0 || logSearchText.trim() !== '';
    if (!isFiltered) {
        statusEl.textContent = t('log.statusTotal', { total: logs.length });
        return;
    }
    statusEl.textContent = t('log.status', { total: logs.length, shown: shown });
}

/**
 * 渲染底部统计筛选按钮
 * @param {HTMLElement} statsEl
 * @param {Set<string>} levels
 */
function renderStats(statsEl, levels) {
    const counts = LogManager.getCounts();
    statsEl.innerHTML = LEVEL_ORDER.map(lv => {
        const active = levels.has(lv) ? ' active' : '';
        return `<button type="button" class="log-stat-btn${active}" data-level="${lv}" aria-pressed="${levels.has(lv) ? 'true' : 'false'}">
            ${getIconHtml(lv)} <span>${counts[lv]}</span>
        </button>`;
    }).join('');
}

/**
 * 渲染日志面板
 * @param {Set<string>} [levels] - 级别过滤；省略时沿用 currentFilter
 */
function renderLogPanel(levels) {
    const list = logListEl();
    if (!list) return;
    if (levels) currentFilter = levels;

    const filtered = getFilteredLogs();
    const wasNearBottom = isLogListNearBottom(list);
    const previousScrollTop = list.scrollTop;
    const statsEl = logEl('logStats');

    if (statsEl) renderStats(statsEl, currentFilter);

    if (filtered.length === 0) {
        const emptyText = logs.length === 0 ? t('log.empty') : t('log.searchEmpty');
        list.innerHTML = '<div class="log-panel-empty">' + escapeHtml(emptyText) + '</div>';
    } else {
        const frag = document.createDocumentFragment();
        for (let i = 0; i < filtered.length; i++) {
            frag.appendChild(createLogItem(filtered[i]));
        }
        list.innerHTML = '';
        list.appendChild(frag);
    }

    updateLogStatusText(filtered.length);

    if (logAutoscroll && (wasNearBottom || !logPanelVisible)) {
        list.scrollTop = list.scrollHeight;
    } else {
        list.scrollTop = previousScrollTop;
    }
    updateJumpLatestVisibility();
}

function updateJumpLatestVisibility() {
    const list = logListEl();
    const btn = logEl('logJumpLatest');
    if (!list || !btn) return;
    const show = list.scrollHeight - list.scrollTop - list.clientHeight > 60;
    if (show) btn.removeAttribute('hidden');
    else btn.setAttribute('hidden', '');
}

function scrollLogToLatest() {
    const list = logListEl();
    if (!list) return;
    list.scrollTop = list.scrollHeight;
    updateJumpLatestVisibility();
}

// ==================== 悬浮按钮 / 侧栏计数 ====================

function updateLogFab() {
    const fab = logEl('logFab');
    const counts = LogManager.getCounts();
    const total = counts.error + counts.warn + counts.info + counts.log;

    const sideCount = logEl('log-side-count');
    if (sideCount) sideCount.textContent = total > 99 ? '99+' : String(total);

    if (!fab) return;
    // 仅有 log 级别时为诊断明细，不主动弹出悬浮按钮；仍可从侧栏计数进入日志面板
    const alertCount = counts.error + counts.warn + counts.info;
    if (alertCount === 0 || logPanelVisible) {
        fab.style.display = 'none';
        return;
    }

    fab.style.display = 'flex';
    fab.innerHTML = LEVEL_ORDER.map(lv => {
        const count = counts[lv];
        if (count === 0) return '';
        return `<div class="log-fab-level" data-level="${lv}">
            ${getIconHtml(lv)}
            <span class="log-fab-count">${count > 99 ? '99+' : count}</span>
        </div>`;
    }).join('');
}

/** 新日志到达时的增量刷新：计数 + 面板 */
function refreshLogUi() {
    updateLogFab();
    if (logPanelVisible) renderLogPanel(currentFilter);
}

let logUiRefreshPending = false;

/**
 * 将同一帧内的多次日志合并为一次界面刷新，避免批量处理时重复重建列表。
 * 刷新失败只提示到原生控制台，不能反过来影响业务日志调用。
 */
function scheduleLogUiRefresh() {
    if (logUiRefreshPending) return;
    logUiRefreshPending = true;
    const flush = function() {
        logUiRefreshPending = false;
        try {
            refreshLogUi();
        } catch (error) {
            _origConsoleWarn('[WARN] 日志面板刷新失败:', error);
        }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flush);
    else setTimeout(flush, 0);
}

// ==================== 打开 / 关闭 ====================

function openLogPanel() {
    const panel = logPanelEl();
    if (!panel) return;
    const mainScroll = document.getElementById('mainScroll');
    const keepListBottom = mainScroll &&
        mainScroll.scrollHeight - mainScroll.clientHeight - mainScroll.scrollTop <= 2;
    if (!logPanelVisible) lastLogTrigger = document.activeElement;
    logPanelVisible = true;
    panel.classList.add('is-open');
    panel.setAttribute('aria-hidden', 'false');
    updateLogFab();
    renderLogPanel(currentFilter);
    if (window.LogWindow && typeof window.LogWindow.onOpen === 'function') {
        window.LogWindow.onOpen();
    }
    if (keepListBottom && mainScroll) mainScroll.scrollTop = mainScroll.scrollHeight;
    let mobile = window.matchMedia && window.matchMedia('(max-width: 767px)').matches;
    // 移动端不把焦点放到搜索框，避免抽屉一打开就弹出软键盘；最小化时搜索框不可见
    let focusTarget = (mobile || panel.classList.contains('is-minimized'))
        ? logEl('logPanelClose')
        : (logEl('logSearch') || panel);
    let trigger = lastLogTrigger;
    let sidebar = document.getElementById('sidebar');
    let applyFocus = function () {
        if (!panel || !panel.classList.contains('is-open')) return;
        let active = document.activeElement;
        if (active && active !== document.body && panel.contains(active)) return;
        // 用户若在动画期间点了别的控件，不要抢焦点
        if (active && active !== document.body && active !== trigger &&
            !(sidebar && sidebar.contains(active))) return;
        try { (focusTarget || panel).focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
    };
    // 抽屉的 visibility 过渡结束前焦点会失败，补一次延迟聚焦
    setTimeout(applyFocus, 0);
    setTimeout(applyFocus, 220);
}

function closeLogPanel() {
    const panel = logPanelEl();
    if (!panel) return;
    logPanelVisible = false;
    panel.classList.remove('is-open');
    // 先恢复悬浮按钮显示，关闭后焦点才能回到日志按钮
    updateLogFab();
    let restore = (lastLogTrigger && document.contains(lastLogTrigger)) ? lastLogTrigger : logEl('logFab');
    let sidebar = document.getElementById('sidebar');
    if (restore && sidebar && sidebar.contains(restore) && sidebar.getAttribute('aria-hidden') === 'true') {
        restore = document.getElementById('menu-btn') || logEl('logFab');
    }
    if (restore && typeof restore.focus === 'function') {
        // 先把焦点移出即将 aria-hidden 的日志面板
        try { restore.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
    }
    if (panel.contains(document.activeElement)) {
        (/** @type {HTMLElement} */ (document.activeElement)).blur();
    }
    panel.setAttribute('aria-hidden', 'true');
    if (window.LogWindow && typeof window.LogWindow.onClose === 'function') {
        window.LogWindow.onClose();
    }
    lastLogTrigger = null;
}

function toggleLogPanel() {
    if (logPanelVisible) closeLogPanel();
    else openLogPanel();
}

/** 清空所有日志记录（面板保持打开状态） */
function clearAllLogs() {
    LogManager.clear();
    logSearchText = '';
    const search = /** @type {HTMLInputElement | null} */ (logEl('logSearch'));
    if (search) search.value = '';
    updateLogFab();
    if (logPanelVisible) renderLogPanel(currentFilter);
}

// ==================== 搜索 / 开关 / 复制 ====================

/**
 * @param {string} text
 */
function setLogSearch(text) {
    logSearchText = String(text || '');
    if (logPanelVisible) renderLogPanel(currentFilter);
}

function toggleLogTimestamp() {
    logShowTimestamp = !logShowTimestamp;
    writeLogPref('ui-log-timestamps', logShowTimestamp);
    const panel = logPanelEl();
    if (panel) panel.classList.toggle('hide-timestamps', !logShowTimestamp);
    const btn = logEl('logTimestampBtn');
    if (btn) btn.setAttribute('aria-pressed', logShowTimestamp ? 'true' : 'false');
}

function toggleLogAutoscroll() {
    logAutoscroll = !logAutoscroll;
    writeLogPref('ui-log-autoscroll', logAutoscroll);
    const btn = logEl('logAutoscrollBtn');
    if (btn) btn.setAttribute('aria-pressed', logAutoscroll ? 'true' : 'false');
    if (logAutoscroll) scrollLogToLatest();
}

/** 复制当前过滤后的纯文本日志 */
function copyFilteredLogs() {
    const filtered = getFilteredLogs();
    if (filtered.length === 0) {
        showToast(logSearchText.trim() ? t('log.searchEmpty') : t('log.empty'), 'info');
        return;
    }
    const text = filtered.map(l => `[${l.formattedTime}] ${l.level.toUpperCase()} ${l.fileName} - ${l.reason}`).join('\n');
    const done = () => showToast(t('log.copied'), 'success');
    const fail = () => showToast(t('log.copyFailed'), 'error');

    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        fail();
        return;
    }
    void navigator.clipboard.writeText(text).then(done, fail);
}

/**
 * 手动复制完整日志条目时，将 flex 子项重新拼成一行一条的纯文本。
 * 只处理完全覆盖所选日志条目的选区，局部复制仍使用浏览器默认行为。
 * @param {ClipboardEvent} event
 */
function handleLogManualCopy(event) {
    const list = logListEl();
    const selection = window.getSelection();
    if (!list || !selection || selection.rangeCount === 0 || selection.isCollapsed) return;

    const range = selection.getRangeAt(0);
    if (!list.contains(range.startContainer) || !list.contains(range.endContainer)) return;

    const selectedItems = [];
    for (const item of list.querySelectorAll('.log-panel-item')) {
        if (!range.intersectsNode(item)) continue;
        const textWalker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
        let firstText = null;
        let lastText = null;
        while (textWalker.nextNode()) {
            const textNode = textWalker.currentNode;
            if (!textNode.nodeValue || textNode.parentElement && window.getComputedStyle(textNode.parentElement).display === 'none') continue;
            if (!firstText) firstText = textNode;
            lastText = textNode;
        }
        if (!firstText || !lastText) continue;

        const firstRange = document.createRange();
        firstRange.selectNodeContents(firstText);
        const lastRange = document.createRange();
        lastRange.selectNodeContents(lastText);
        const coversItem = range.compareBoundaryPoints(Range.START_TO_START, firstRange) <= 0 &&
            range.compareBoundaryPoints(Range.END_TO_END, lastRange) >= 0;
        if (!coversItem) return;
        selectedItems.push(item);
    }
    if (selectedItems.length === 0 || !event.clipboardData) return;

    const text = selectedItems.map(item => Array.from(item.children)
        .filter(child => window.getComputedStyle(child).display !== 'none')
        .map(child => child.textContent || '')
        .filter(Boolean)
        .join(' ')).join('\n');
    if (!text) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
}

// ==================== 事件绑定 ====================

/** 在 DOMContentLoaded 后由 events.js 调用 */
function initLogUI() {
    initLogPreferences();

    const search = /** @type {HTMLInputElement | null} */ (logEl('logSearch'));
    if (search) {
        search.addEventListener('input', function () { setLogSearch(search.value); });
    }
    const tsBtn = logEl('logTimestampBtn');
    if (tsBtn) tsBtn.addEventListener('click', toggleLogTimestamp);
    const autoBtn = logEl('logAutoscrollBtn');
    if (autoBtn) autoBtn.addEventListener('click', toggleLogAutoscroll);
    const copyBtn = logEl('logCopyBtn');
    if (copyBtn) copyBtn.addEventListener('click', copyFilteredLogs);
    const clearBtn = logEl('logClearBtn');
    if (clearBtn) clearBtn.addEventListener('click', clearAllLogs);
    const jumpBtn = logEl('logJumpLatest');
    if (jumpBtn) jumpBtn.addEventListener('click', scrollLogToLatest);

    const list = logListEl();
    if (list) {
        list.addEventListener('scroll', function () {
            updateJumpLatestVisibility();
        }, { passive: true });
    }
    document.addEventListener('copy', handleLogManualCopy);

    // 日志面板的关闭 / 悬浮按钮在 events.js 中绑定，避免重复监听
    updateLogFab();
    renderLogPanel(new Set());
}
