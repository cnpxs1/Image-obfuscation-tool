// 图片混淆工具 — 界面外壳控制（主题 / 抽屉 / 代理按钮 / 导航过滤 / 存储占用）
//
// 只负责展示层状态，不修改图片处理、存储与选择逻辑。
// 依赖：app.js 的全局状态（images / currentViewMode）、logger.js 的面板函数。

(function () {
    'use strict';

    let appEl = document.getElementById('app');
    let sidebarEl = document.getElementById('sidebar');
    let menuBtn = document.getElementById('menu-btn');
    let scrimEl = document.getElementById('drawerScrim');
    let settingsEl = document.getElementById('settings-container');
    let themeToggleBtn = document.getElementById('theme-toggle');
    let themeColorMeta = document.getElementById('theme-color-meta');

    let narrowMedia = window.matchMedia('(max-width: 1023px)');
    let darkMedia = window.matchMedia('(prefers-color-scheme: dark)');

    let THEME_KEY = 'ui-theme';
    let imageFilter = 'all';
    let filterObserver = null;
    let imageListObserverOptions = {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class']
    };
    let imageListObserverPaused = false;
    let storageTimer = null;
    let lastFocusedBeforeDrawer = null;

    // ==================== 主题 ====================

    function readStoredTheme() {
        try {
            let saved = localStorage.getItem(THEME_KEY);
            return (saved === 'light' || saved === 'dark') ? saved : '';
        } catch (e) {
            return '';
        }
    }

    /** 当前实际生效的主题（显式 data-theme 优先，否则读系统） */
    function effectiveTheme() {
        let explicit = document.documentElement.getAttribute('data-theme');
        if (explicit === 'light' || explicit === 'dark') return explicit;
        return darkMedia.matches ? 'dark' : 'light';
    }

    function syncThemeColorMeta() {
        if (!themeColorMeta) return;
        themeColorMeta.setAttribute('content', effectiveTheme() === 'dark' ? '#0E1116' : '#F6F8FB');
    }

    function syncNativeTitleBarTheme() {
        const bridge = window.DesktopBridge;
        if (!bridge || !bridge.isDesktop || typeof bridge.setWindowTheme !== 'function') return;
        /** @type {'light'|'dark'} */
        const theme = effectiveTheme() === 'dark' ? 'dark' : 'light';
        // 只有用户显式固定亮暗时才覆盖窗口主题；未保存主题时交还系统决定，
        // 避免切换过主题后 WebView 的 prefers-color-scheme 被固定住。
        /** @type {'light'|'dark'|'system'} */
        const windowTheme = readStoredTheme() || 'system';
        const dark = theme === 'dark';
        const styles = getComputedStyle(document.documentElement);
        const fallback = dark
            ? { background: '#151a21', foreground: '#e8edf5', border: '#262e3a' }
            : { background: '#ffffff', foreground: '#141821', border: '#e2e7ef' };
        const readColor = function (/** @type {string} */ name, /** @type {string} */ fallbackColor) {
            const value = styles.getPropertyValue(name).trim();
            return /^#[0-9a-f]{6}$/i.test(value) ? value : fallbackColor;
        };
        void bridge.setWindowTheme(
            windowTheme,
            readColor('--surface', fallback.background),
            readColor('--text', fallback.foreground),
            readColor('--border', fallback.border)
        ).catch(function (error) {
            if (window.console && typeof console.warn === 'function') {
                console.warn('无法同步窗口标题栏主题', error);
            }
        });
    }

    /**
     * @param {string} theme
     * @param {boolean} persist
     */
    function applyTheme(theme, persist) {
        if (theme === 'light' || theme === 'dark') {
            document.documentElement.setAttribute('data-theme', theme);
            if (persist) {
                try { localStorage.setItem(THEME_KEY, theme); } catch (e) { /* 忽略 */ }
            }
        } else {
            document.documentElement.removeAttribute('data-theme');
            if (persist) {
                try { localStorage.removeItem(THEME_KEY); } catch (e) { /* 忽略 */ }
            }
        }
        syncThemeColorMeta();
        syncNativeTitleBarTheme();
    }

    function toggleTheme() {
        applyTheme(effectiveTheme() === 'dark' ? 'light' : 'dark', true);
    }

    // 首屏内联脚本已写入 data-theme；这里只同步 theme-color
    syncThemeColorMeta();
    syncNativeTitleBarTheme();
    if (themeToggleBtn) themeToggleBtn.addEventListener('click', toggleTheme);

    // 未显式选择主题时跟随系统
    let onSystemThemeChange = function () {
        if (!readStoredTheme()) {
            applyTheme(darkMedia.matches ? 'dark' : 'light', false);
        }
    };
    darkMedia.addEventListener('change', onSystemThemeChange);

    // ==================== 抽屉 ====================

    function isNarrow() {
        return narrowMedia.matches;
    }

    function syncSidebarA11y() {
        if (!sidebarEl) return;
        let hidden = isNarrow() && !appEl.classList.contains('drawer-open');
        if (isNarrow()) {
            sidebarEl.setAttribute('aria-hidden', hidden ? 'true' : 'false');
        } else {
            sidebarEl.removeAttribute('aria-hidden');
        }
        if ('inert' in sidebarEl) sidebarEl.inert = hidden;
    }

    function openDrawer() {
        if (!appEl || !isNarrow()) return;
        lastFocusedBeforeDrawer = document.activeElement;
        appEl.classList.add('drawer-open');
        if (menuBtn) menuBtn.setAttribute('aria-expanded', 'true');
        syncSidebarA11y();
        let first = /** @type {HTMLElement | null} */ (sidebarEl && sidebarEl.querySelector('button, a, select, input'));
        if (first) {
            // 等 transform 开始后再移动焦点，避免移动端键盘弹出
            setTimeout(function () { try { first.focus({ preventScroll: true }); } catch (e) { first.focus(); } }, 0);
        }
    }

    /**
     * @param {boolean} restoreFocus
     */
    function closeDrawer(restoreFocus) {
        if (!appEl) return;
        let dest = null;
        if (restoreFocus) {
            dest = lastFocusedBeforeDrawer;
            if (!dest || dest === document.body) dest = menuBtn;
            if (dest && sidebarEl && sidebarEl.contains(dest)) dest = menuBtn;
            if (dest && typeof dest.focus === 'function') {
                // 先把焦点移出即将 aria-hidden 的侧栏
                try { dest.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
            }
        }
        if (isNarrow() && sidebarEl && sidebarEl.contains(document.activeElement)) {
            // 侧栏内的操作（如打开日志）不恢复原焦点，避免隐藏区域保留焦点
            (/** @type {HTMLElement} */ (document.activeElement)).blur();
        }
        appEl.classList.remove('drawer-open');
        if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
        syncSidebarA11y();
        lastFocusedBeforeDrawer = null;
    }

    function toggleDrawer() {
        if (!appEl) return;
        if (appEl.classList.contains('drawer-open')) closeDrawer(true);
        else openDrawer();
    }

    if (menuBtn) menuBtn.addEventListener('click', toggleDrawer);
    if (scrimEl) scrimEl.addEventListener('click', function () { closeDrawer(true); });
    if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
    syncSidebarA11y();

    // 抽屉左滑关闭（移动端）
    if (sidebarEl) {
        let drawerTouchX = 0;
        sidebarEl.addEventListener('touchstart', function (e) {
            if (e.touches && e.touches.length === 1) drawerTouchX = e.touches[0].clientX;
        }, { passive: true });
        sidebarEl.addEventListener('touchend', function (e) {
            if (!isNarrow() || !e.changedTouches || !e.changedTouches.length) return;
            let dx = e.changedTouches[0].clientX - drawerTouchX;
            if (dx < -60) closeDrawer(true);
        }, { passive: true });

        // 日志入口和许可证链接会切换到主区，点击后收起抽屉；批量操作保留抽屉以便连续操作
        sidebarEl.addEventListener('click', function (e) {
            let target = /** @type {Element} */ (e.target);
            if (!target.closest) return;
            if (target.closest('#log-open-btn, .sidebar-footer a')) {
                closeDrawer(false);
            }
        });
    }

    let onBreakpointChange = function () {
        closeDrawer(false);
        syncSidebarA11y();
    };
    narrowMedia.addEventListener('change', onBreakpointChange);

    // ==================== 设置面板 ====================

    function settingsIsOpen() {
        return !!settingsEl && settingsEl.classList.contains('is-open');
    }

    /** 设置打开时压缩主内容区；左栏/顶栏两种入口分别从左右让位 */
    function syncSettingsLayout() {
        if (!appEl || !settingsEl) return;
        let open = settingsIsOpen();
        let fromSidebar = settingsEl.classList.contains('from-sidebar');
        appEl.classList.toggle('settings-open', open);
        appEl.classList.toggle('settings-open-sidebar', open && fromSidebar);
        appEl.classList.toggle('settings-open-drawer', open && !fromSidebar);
    }

    /**
     * 关闭设置后把焦点还给触发按钮；触发按钮在已收起的抽屉里时改还菜单按钮
     * @param {any} target
     */
    function restoreSettingsFocus(target) {
        let dest = target;
        if (!dest || dest === document.body) dest = menuBtn;
        if (dest && sidebarEl && sidebarEl.contains(dest) && sidebarEl.getAttribute('aria-hidden') === 'true') {
            dest = menuBtn;
        }
        if (dest && document.contains(dest) && typeof dest.focus === 'function') {
            setTimeout(function () {
                try { dest.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
            }, 0);
        }
    }

    /**
     * @param {string} [focusSelector]
     */
    function openSettings(focusSelector) {
        let settingsBtn = document.getElementById('settings-btn');
        if (!settingsIsOpen() && settingsBtn) settingsBtn.click();
        if (focusSelector) {
            setTimeout(function () {
                let target = /** @type {HTMLElement | null} */ (document.querySelector(focusSelector));
                if (target) {
                    try { target.scrollIntoView({ block: 'center' }); } catch (e) { /* 忽略 */ }
                    try { target.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
                }
            }, 60);
        }
    }

    function closeSettings() {
        let closeBtn = document.getElementById('close-settings-btn');
        if (settingsIsOpen() && closeBtn) closeBtn.click();
    }

    if (settingsEl) {
        if (typeof MutationObserver !== 'undefined') {
            new MutationObserver(syncSettingsLayout).observe(settingsEl, {
                attributes: true,
                attributeFilter: ['style', 'class']
            });
        }
    }

    syncSettingsLayout();

    let settingsBtnEl = document.getElementById('settings-btn');
    let lastSettingsTrigger = null;
    if (settingsBtnEl) {
        settingsBtnEl.addEventListener('click', function () {
            if (!settingsIsOpen()) {
                // 顶栏入口始终使用原来的右侧抽屉位置
                settingsEl.classList.remove('from-sidebar');
                lastSettingsTrigger = document.activeElement;
                setTimeout(function () {
                    let closeBtn = document.getElementById('close-settings-btn');
                    if (closeBtn && settingsIsOpen()) {
                        try { closeBtn.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
                    }
                }, 0);
            } else {
                // 已从左栏打开时，顶栏按钮只切换位置，不关闭面板
                if (settingsEl.classList.contains('from-sidebar')) return;
                let target = lastSettingsTrigger;
                lastSettingsTrigger = null;
                restoreSettingsFocus(target);
            }
        });
    }

    let closeSettingsBtn = document.getElementById('close-settings-btn');
    if (closeSettingsBtn) {
        closeSettingsBtn.addEventListener('click', function () {
            let target = lastSettingsTrigger;
            lastSettingsTrigger = null;
            restoreSettingsFocus(target);
        });
    }

    let settingsSideBtn = document.getElementById('settings-side-btn');
    if (settingsSideBtn) {
        settingsSideBtn.addEventListener('click', function () {
            closeDrawer(false);
            // 已在左栏位置打开时，再点同一按钮关闭
            if (settingsIsOpen() && settingsEl.classList.contains('from-sidebar')) {
                closeSettings();
                // 保留左栏定位直到淡出结束，否则关闭瞬间会闪到右侧面板位置
                setTimeout(function () {
                    if (!settingsIsOpen()) settingsEl.classList.remove('from-sidebar');
                }, 220);
                return;
            }
            openSettings();
            // 从左栏打开：设置面板直接贴到左栏右侧；顶栏入口仍走旧位置
            if (settingsEl) settingsEl.classList.add('from-sidebar');
        });
    }

    let logOpenBtn = document.getElementById('log-open-btn');
    if (logOpenBtn) {
        logOpenBtn.addEventListener('click', function () {
            if (typeof toggleLogPanel === 'function') toggleLogPanel();
        });
    }

    let langMenuWrap = document.querySelector('.lang-menu-wrap');
    let langMenuBtn = document.getElementById('lang-menu-btn');
    let langDropdown = document.getElementById('langDropdown');
    let langDropdownList = document.getElementById('langDropdownList');

    function renderLangDropdown() {
        if (!langDropdownList || typeof I18n === 'undefined' || !Array.isArray(I18n.languages)) return;
        langDropdownList.innerHTML = '';
        I18n.languages.forEach(function (lang) {
            let item = document.createElement('button');
            item.type = 'button';
            item.className = 'lang-dropdown-item';
            item.setAttribute('role', 'menuitemradio');
            item.setAttribute('aria-checked', lang.id === I18n.langId ? 'true' : 'false');
            item.setAttribute('data-lang-id', lang.id);

            let name = document.createElement('span');
            name.className = 'lang-dropdown-name';
            name.textContent = lang.name + (lang.author ? '（' + lang.author + '）' : '');
            item.appendChild(name);

            let code = document.createElement('span');
            code.className = 'lang-dropdown-code';
            code.textContent = lang.lang || lang.id;
            item.appendChild(code);

            item.addEventListener('click', function (e) {
                e.stopPropagation();
                let id = lang.id;
                closeLangDropdown();
                if (typeof I18n === 'undefined' || typeof I18n.setLanguage !== 'function') return;
                I18n.setLanguage(id, true).catch(function (err) {
                    alert(t('i18n.invalidFile', { msg: err && err.message ? err.message : err }));
                });
            });
            langDropdownList.appendChild(item);
        });
    }

    function ensureCurrentLangVisible() {
        if (!langDropdownList) return;
        let current = langDropdownList.querySelector('[aria-checked="true"]');
        if (!current) return;
        let listRect = langDropdownList.getBoundingClientRect();
        let itemRect = current.getBoundingClientRect();
        let buffer = 2;
        if (itemRect.top < listRect.top + buffer) {
            langDropdownList.scrollTop -= (listRect.top + buffer - itemRect.top);
        } else if (itemRect.bottom > listRect.bottom - buffer) {
            langDropdownList.scrollTop += (itemRect.bottom - listRect.bottom + buffer);
        }
    }

    function openLangDropdown() {
        if (!langDropdown) return;
        renderLangDropdown();
        langDropdown.hidden = false;
        if (langMenuBtn) langMenuBtn.setAttribute('aria-expanded', 'true');
        ensureCurrentLangVisible();
    }

    function closeLangDropdown() {
        if (!langDropdown || langDropdown.hidden) return false;
        langDropdown.hidden = true;
        if (langMenuBtn) langMenuBtn.setAttribute('aria-expanded', 'false');
        return true;
    }

    if (langMenuBtn && langDropdown) {
        langMenuBtn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            if (langDropdown.hidden) openLangDropdown();
            else closeLangDropdown();
        });
    }

    document.addEventListener('click', function (e) {
        if (!langMenuWrap || langMenuWrap.contains(/** @type {Node} */ (e.target))) return;
        closeLangDropdown();
    });

    let langImportBtn = document.getElementById('langImportBtn');
    if (langImportBtn) {
        langImportBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            closeLangDropdown();
            let input = document.getElementById('lang-import-input');
            if (input) input.click();
        });
    }

    function downloadReferenceLanguage() {
        if (typeof I18n === 'undefined' || typeof I18n.getReferenceJson !== 'function') return;
        I18n.getReferenceJson().then(function (text) {
            let blob = new Blob([text], { type: 'application/json;charset=utf-8' });
            if (typeof downloadBlob === 'function') {
                void downloadBlob(blob, 'i18n-template.json').catch(function (error) {
                    alert(t('i18n.invalidFile', { msg: error && error.message ? error.message : error }));
                });
            }
        }).catch(function (err) {
            alert(t('i18n.invalidFile', { msg: err && err.message ? err.message : err }));
        });
    }

    /**
     * @param {HTMLElement} btn
     * @param {boolean} closeDropdown
     */
    function bindReferenceButton(btn, closeDropdown) {
        if (!btn) return;
        btn.addEventListener('click', function (e) {
            e.stopPropagation();
            if (closeDropdown) closeLangDropdown();
            downloadReferenceLanguage();
        });
    }

    bindReferenceButton(document.getElementById('langReferenceBtn'), true);
    bindReferenceButton(document.getElementById('settingsReferenceBtn'), false);

    window.addEventListener('i18n:changed', function () {
        if (langDropdown && !langDropdown.hidden) {
            renderLangDropdown();
            ensureCurrentLangVisible();
        }
    });

    window.addEventListener('resize', function () {
        if (window.innerWidth < 1024) closeLangDropdown();
    });

    document.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape') return;
        if (closeLangDropdown()) {
            e.preventDefault();
            return;
        }
        if (appEl && appEl.classList.contains('drawer-open')) {
            closeDrawer(true);
        } else if (settingsIsOpen()) {
            closeSettings();
        }
    });

    // ==================== 代理按钮 ====================
    // 主操作只保留一套 id（位于侧栏），顶栏 / 底栏 / 空状态通过 data-proxy 触发，
    // 避免复制 DOM 导致 events.js 绑定到隐藏节点。

    /**
     * @param {string} id
     */
    function proxyTarget(id) {
        return document.getElementById(id);
    }

    document.addEventListener('click', function (e) {
        let clickTarget = /** @type {Element} */ (e.target);
        let proxy = clickTarget.closest ? clickTarget.closest('[data-proxy]') : null;
        if (!proxy) return;
        e.preventDefault();
        let target = proxyTarget(proxy.getAttribute('data-proxy'));
        if (!target) return;
        target.click();
    });

    // ==================== 视图模式状态 ====================

    function syncViewDataset() {
        if (appEl && typeof currentViewMode === 'string') {
            appEl.dataset.view = currentViewMode;
        }
    }

    syncViewDataset();
    let viewToggleBtn = document.getElementById('view-toggle-btn');
    if (viewToggleBtn) {
        viewToggleBtn.addEventListener('click', function () {
            // switchViewMode 会同步更新 currentViewMode，下一帧再同步外壳状态
            requestAnimationFrame(syncViewDataset);
        });
    }
    window.addEventListener('i18n:changed', syncViewDataset);

    // ==================== 导航过滤 + 计数 ====================

    /**
     * @param {Element} item
     */
    function itemStatus(item) {
        let badge = item.querySelector('.status-badge');
        if (badge && badge.classList.contains('status-encrypted')) return 'encrypted';
        if (badge && badge.classList.contains('status-decrypted')) return 'decrypted';
        return 'original';
    }

    function applyImageFilter() {
        if (!appEl) return;
        let items = document.querySelectorAll('#imageList .image-item');
        for (let i = 0; i < items.length; i++) {
            let item = items[i];
            let visible = imageFilter === 'all' || imageFilter === itemStatus(item);
            if (visible) item.removeAttribute('hidden');
            else item.setAttribute('hidden', '');
        }
        // 选中集合跟随当前视图，避免隐藏项被侧栏批量操作
        if (typeof pruneSelectionToVisible === 'function') pruneSelectionToVisible();
        if (typeof window.invalidateCardGridCache === 'function') window.invalidateCardGridCache();
    }

    function updateNavCounts() {
        let items = document.querySelectorAll('#imageList .image-item');
        let total = items.length;
        let counts = { original: 0, encrypted: 0, decrypted: 0 };
        for (let i = 0; i < total; i++) {
            counts[itemStatus(items[i])]++;
        }
        let allEl = document.getElementById('nav-count-all');
        let originalEl = document.getElementById('nav-count-original');
        let encEl = document.getElementById('nav-count-encrypted');
        let decEl = document.getElementById('nav-count-decrypted');
        if (allEl) allEl.textContent = String(total);
        if (originalEl) originalEl.textContent = String(counts.original);
        if (encEl) encEl.textContent = String(counts.encrypted);
        if (decEl) decEl.textContent = String(counts.decrypted);

        if (appEl) {
            if (total > 0) appEl.dataset.hasImages = 'true';
            else delete appEl.dataset.hasImages;
        }

        if (total === 0 && imageFilter !== 'all') {
            setImageFilter('all');
        }
    }

    /**
     * @param {string} name
     */
    function setImageFilter(name) {
        let changed = imageFilter !== name;
        imageFilter = name;
        let buttons = document.querySelectorAll('[data-image-filter]');
        for (let i = 0; i < buttons.length; i++) {
            let btn = buttons[i];
            let active = btn.getAttribute('data-image-filter') === name;
            btn.classList.toggle('is-active', active);
            if (active) btn.setAttribute('aria-current', 'true');
            else btn.removeAttribute('aria-current');
        }
        applyImageFilter();
        // 切换视图时清空选择，避免跨视图残留选中项
        if (changed && typeof clearSelection === 'function') clearSelection();
    }

    let filterButtons = document.querySelectorAll('[data-image-filter]');
    for (let fb = 0; fb < filterButtons.length; fb++) {
        (function (btn) {
            btn.addEventListener('click', function () {
                if (typeof hideLicenseView === 'function') hideLicenseView();
                setImageFilter(btn.getAttribute('data-image-filter') || 'all');
                closeDrawer(true);
            });
        })(filterButtons[fb]);
    }

    let imageListEl = document.getElementById('imageList');

    // 操作区展开会把卡片撑高；用 ResizeObserver 量出实际增量并写入 --actions-h，
    // 负 margin 抵消后下一行位置不变，但边框/阴影仍由整张卡片绘制。
    let actionResizeObserver = (typeof ResizeObserver !== 'undefined')
        ? new ResizeObserver(function (entries) {
            for (let i = 0; i < entries.length; i++) {
                let menu = entries[i].target;
                let card = /** @type {HTMLElement | null} */ (menu.closest('.image-item'));
                if (!card || !card.matches(':hover, :focus-within')) continue;
                let gap = parseFloat(getComputedStyle(card).rowGap) || 0;
                let h = menu.getBoundingClientRect().height;
                if (h > 0) {
                    let need = Math.round(h + gap);
                    card.style.setProperty('--actions-h', need + 'px');
                    // 预留的底部空白取所有卡片展开高度的最大值，最后一行展开不再改变滚动高度
                    if (imageListEl) {
                        let current = parseFloat(getComputedStyle(imageListEl).getPropertyValue('--actions-space')) || 0;
                        if (need > current) imageListEl.style.setProperty('--actions-space', need + 'px');
                    }
                }
            }
        })
        : null;
    let observedActions = new WeakSet();

    function syncActionObservers() {
        if (!actionResizeObserver) return;
        let menus = document.querySelectorAll('#imageList .image-actions');
        for (let i = 0; i < menus.length; i++) {
            if (!observedActions.has(menus[i])) {
                observedActions.add(menus[i]);
                actionResizeObserver.observe(menus[i]);
            }
        }
    }

    if (imageListEl) {
        let imageListRefreshFrame = 0;
        let flushImageListRefresh = function () {
            imageListRefreshFrame = 0;
            if (imageListObserverPaused) return;
            updateNavCounts();
            applyImageFilter();
            syncActionObservers();
            scheduleStorageUsage();
        };
        filterObserver = new MutationObserver(function (mutations) {
            // 缩略图占位符/canvas 的替换不影响卡片数量、筛选状态或操作区
            let relevant = false;
            for (let i = 0; i < mutations.length; i++) {
                const target = mutations[i].target;
                const targetEl = /** @type {Element} */ (target);
                if (target && target.nodeType === 1 && targetEl.closest('.thumbnail-container')) continue;
                relevant = true;
                break;
            }
            if (!relevant) return;
            // 同一帧内多次卡片变化合并为一次全量刷新
            if (!imageListRefreshFrame) {
                imageListRefreshFrame = requestAnimationFrame(flushImageListRefresh);
            }
        });
        filterObserver.observe(imageListEl, imageListObserverOptions);

        // 框选期间暂停观察器，避免每帧选择 class 变化触发全量计数/过滤
        window.pauseImageListObserver = function () {
            if (imageListObserverPaused) return;
            filterObserver.disconnect();
            if (imageListRefreshFrame) {
                cancelAnimationFrame(imageListRefreshFrame);
                imageListRefreshFrame = 0;
            }
            imageListObserverPaused = true;
        };
        window.resumeImageListObserver = function (/** @type {any} */ shouldSync) {
            if (imageListObserverPaused) {
                filterObserver.observe(imageListEl, imageListObserverOptions);
                imageListObserverPaused = false;
            }
            if (imageListRefreshFrame) {
                cancelAnimationFrame(imageListRefreshFrame);
                imageListRefreshFrame = 0;
            }
            if (shouldSync) {
                updateNavCounts();
                applyImageFilter();
                syncActionObservers();
                scheduleStorageUsage();
            }
        };
    }

    syncActionObservers();

    // ==================== 存储占用 ====================

    function scheduleStorageUsage() {
        if (storageTimer) clearTimeout(storageTimer);
        storageTimer = setTimeout(updateStorageUsage, 250);
    }

    function updateStorageUsage() {
        let textEl = document.getElementById('storageUsage');
        let barEl = document.getElementById('storage-bar');
        if (!textEl) return;
        if (window.DesktopBridge && window.DesktopBridge.isDesktop) {
            // 桌面端不使用浏览器缓存：只展示本次会话临时文件的实际占用。
            if (barEl) barEl.style.width = '0%';
            window.DesktopBridge.getSessionUsage().then(function (usage) {
                textEl.textContent = t('shell.desktopStorageUsed', {
                    size: formatFileSize(usage && usage.bytes ? usage.bytes : 0)
                });
                if (barEl) barEl.style.width = '0%';
            }).catch(function () {
                textEl.textContent = t('shell.storageUnavailable');
            });
            return;
        }
        if (!navigator.storage || typeof navigator.storage.estimate !== 'function') {
            textEl.textContent = t('shell.storageUnavailable');
            return;
        }
        navigator.storage.estimate().then(function (estimate) {
            let used = estimate.usage || 0;
            let quota = estimate.quota || 0;
            if (!quota) {
                textEl.textContent = formatFileSize(used);
                return;
            }
            let pct = Math.max(0, Math.min(100, used / quota * 100));
            if (barEl) barEl.style.width = pct.toFixed(1) + '%';
            textEl.textContent = t('shell.storageUsed', {
                used: formatFileSize(used),
                quota: formatFileSize(quota)
            });
        }).catch(function () {
            textEl.textContent = t('shell.storageUnavailable');
        });
    }

    scheduleStorageUsage();

    // ==================== 语言名称 ====================

    function syncLangName() {
        let nameEl = document.getElementById('lang-current-name');
        if (!nameEl || typeof I18n === 'undefined') return;
        try {
            nameEl.textContent = I18n.getCurrentName();
        } catch (e) { /* 忽略 */ }
    }

    syncLangName();
    window.addEventListener('i18n:changed', function () {
        syncLangName();
        scheduleStorageUsage();
        // 语言切换会重建动态卡片文案，重新应用过滤与计数
        updateNavCounts();
        applyImageFilter();
    });

    // ==================== 软键盘：暂时收起底部条 ====================

    if (window.visualViewport && appEl) {
        let onViewportResize = function () {
            let keyboard = (window.innerHeight - window.visualViewport.height) > 150;
            if (keyboard) appEl.dataset.keyboard = 'true';
            else delete appEl.dataset.keyboard;
        };
        window.visualViewport.addEventListener('resize', onViewportResize);
    }

    // ==================== 初始化 ====================

    updateNavCounts();
    setImageFilter('all');

    window.addEventListener('load', function () {
        syncViewDataset();
        scheduleStorageUsage();
        updateNavCounts();
    });

    // 暴露少量函数，供日志窗口 / 其他 UI 模块复用
    window.UI = window.UI || {};
    window.UI.openSettings = openSettings;
    window.UI.closeSettings = closeSettings;
    window.UI.closeDrawer = closeDrawer;
    window.UI.refreshStorageUsage = scheduleStorageUsage;
})();
