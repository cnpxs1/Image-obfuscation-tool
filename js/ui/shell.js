// 图片混淆工具 — 界面外壳控制（主题 / 抽屉 / 代理按钮 / 导航过滤 / 存储占用）
//
// 只负责展示层状态，不修改图片处理、存储与选择逻辑。
// 依赖：app.js 的全局状态（images / currentViewMode）、logger.js 的面板函数。

(function () {
    'use strict';

    var appEl = document.getElementById('app');
    var sidebarEl = document.getElementById('sidebar');
    var menuBtn = document.getElementById('menu-btn');
    var scrimEl = document.getElementById('drawerScrim');
    var settingsEl = document.getElementById('settings-container');
    var themeToggleBtn = document.getElementById('theme-toggle');
    var themeColorMeta = document.getElementById('theme-color-meta');

    var narrowMedia = window.matchMedia('(max-width: 1023px)');
    var darkMedia = window.matchMedia('(prefers-color-scheme: dark)');

    var THEME_KEY = 'ui-theme';
    var imageFilter = 'all';
    var filterObserver = null;
    var imageListObserverOptions = {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class']
    };
    var imageListObserverPaused = false;
    var storageTimer = null;
    var lastFocusedBeforeDrawer = null;

    // ==================== 主题 ====================

    function readStoredTheme() {
        try {
            var saved = localStorage.getItem(THEME_KEY);
            return (saved === 'light' || saved === 'dark') ? saved : '';
        } catch (e) {
            return '';
        }
    }

    /** 当前实际生效的主题（显式 data-theme 优先，否则读系统） */
    function effectiveTheme() {
        var explicit = document.documentElement.getAttribute('data-theme');
        if (explicit === 'light' || explicit === 'dark') return explicit;
        return darkMedia.matches ? 'dark' : 'light';
    }

    function syncThemeColorMeta() {
        if (!themeColorMeta) return;
        themeColorMeta.setAttribute('content', effectiveTheme() === 'dark' ? '#0E1116' : '#F6F8FB');
    }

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
    }

    function toggleTheme() {
        applyTheme(effectiveTheme() === 'dark' ? 'light' : 'dark', true);
    }

    // 首屏内联脚本已写入 data-theme；这里只同步 theme-color
    syncThemeColorMeta();
    if (themeToggleBtn) themeToggleBtn.addEventListener('click', toggleTheme);

    // 未显式选择主题时跟随系统
    var onSystemThemeChange = function () {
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
        var hidden = isNarrow() && !appEl.classList.contains('drawer-open');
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
        var first = sidebarEl && sidebarEl.querySelector('button, a, select, input');
        if (first) {
            // 等 transform 开始后再移动焦点，避免移动端键盘弹出
            setTimeout(function () { try { first.focus({ preventScroll: true }); } catch (e) { first.focus(); } }, 0);
        }
    }

    function closeDrawer(restoreFocus) {
        if (!appEl) return;
        var dest = null;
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
            document.activeElement.blur();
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
        var drawerTouchX = 0;
        sidebarEl.addEventListener('touchstart', function (e) {
            if (e.touches && e.touches.length === 1) drawerTouchX = e.touches[0].clientX;
        }, { passive: true });
        sidebarEl.addEventListener('touchend', function (e) {
            if (!isNarrow() || !e.changedTouches || !e.changedTouches.length) return;
            var dx = e.changedTouches[0].clientX - drawerTouchX;
            if (dx < -60) closeDrawer(true);
        }, { passive: true });

        // 抽屉里的操作触发后收起抽屉，避免遮挡处理进度
        sidebarEl.addEventListener('click', function (e) {
            if (!e.target.closest) return;
            if (e.target.closest('#encrypt-btn, #decrypt-btn, #restore-btn, #save-format-btn, #select-all, #clear-selection, #clear-all, #log-open-btn, .sidebar-footer a')) {
                closeDrawer(false);
            }
        });
    }

    var onBreakpointChange = function () {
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
        var open = settingsIsOpen();
        var fromSidebar = settingsEl.classList.contains('from-sidebar');
        appEl.classList.toggle('settings-open', open);
        appEl.classList.toggle('settings-open-sidebar', open && fromSidebar);
        appEl.classList.toggle('settings-open-drawer', open && !fromSidebar);
    }

    /** 关闭设置后把焦点还给触发按钮；触发按钮在已收起的抽屉里时改还菜单按钮 */
    function restoreSettingsFocus(target) {
        var dest = target;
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

    function openSettings(focusSelector) {
        var settingsBtn = document.getElementById('settings-btn');
        if (!settingsIsOpen() && settingsBtn) settingsBtn.click();
        if (focusSelector) {
            setTimeout(function () {
                var target = document.querySelector(focusSelector);
                if (target) {
                    try { target.scrollIntoView({ block: 'center' }); } catch (e) { /* 忽略 */ }
                    try { target.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
                }
            }, 60);
        }
    }

    function closeSettings() {
        var closeBtn = document.getElementById('close-settings-btn');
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

    var settingsBtnEl = document.getElementById('settings-btn');
    var lastSettingsTrigger = null;
    if (settingsBtnEl) {
        settingsBtnEl.addEventListener('click', function () {
            if (!settingsIsOpen()) {
                // 顶栏入口始终使用原来的右侧抽屉位置
                settingsEl.classList.remove('from-sidebar');
                lastSettingsTrigger = document.activeElement;
                setTimeout(function () {
                    var closeBtn = document.getElementById('close-settings-btn');
                    if (closeBtn && settingsIsOpen()) {
                        try { closeBtn.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
                    }
                }, 0);
            } else {
                // 已从左栏打开时，顶栏按钮只切换位置，不关闭面板
                if (settingsEl.classList.contains('from-sidebar')) return;
                var target = lastSettingsTrigger;
                lastSettingsTrigger = null;
                restoreSettingsFocus(target);
            }
        });
    }

    var closeSettingsBtn = document.getElementById('close-settings-btn');
    if (closeSettingsBtn) {
        closeSettingsBtn.addEventListener('click', function () {
            var target = lastSettingsTrigger;
            lastSettingsTrigger = null;
            restoreSettingsFocus(target);
        });
    }

    var settingsSideBtn = document.getElementById('settings-side-btn');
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

    var logOpenBtn = document.getElementById('log-open-btn');
    if (logOpenBtn) {
        logOpenBtn.addEventListener('click', function () {
            if (typeof toggleLogPanel === 'function') toggleLogPanel();
        });
    }

    var langMenuWrap = document.querySelector('.lang-menu-wrap');
    var langMenuBtn = document.getElementById('lang-menu-btn');
    var langDropdown = document.getElementById('langDropdown');
    var langDropdownList = document.getElementById('langDropdownList');

    function renderLangDropdown() {
        if (!langDropdownList || typeof I18n === 'undefined' || !Array.isArray(I18n.languages)) return;
        langDropdownList.innerHTML = '';
        I18n.languages.forEach(function (lang) {
            var item = document.createElement('button');
            item.type = 'button';
            item.className = 'lang-dropdown-item';
            item.setAttribute('role', 'menuitemradio');
            item.setAttribute('aria-checked', lang.id === I18n.langId ? 'true' : 'false');
            item.setAttribute('data-lang-id', lang.id);

            var name = document.createElement('span');
            name.className = 'lang-dropdown-name';
            name.textContent = lang.name + (lang.author ? '（' + lang.author + '）' : '');
            item.appendChild(name);

            var code = document.createElement('span');
            code.className = 'lang-dropdown-code';
            code.textContent = lang.lang || lang.id;
            item.appendChild(code);

            item.addEventListener('click', function (e) {
                e.stopPropagation();
                var id = lang.id;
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
        var current = langDropdownList.querySelector('[aria-checked="true"]');
        if (!current) return;
        var listRect = langDropdownList.getBoundingClientRect();
        var itemRect = current.getBoundingClientRect();
        var buffer = 2;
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
        if (!langMenuWrap || langMenuWrap.contains(e.target)) return;
        closeLangDropdown();
    });

    var langImportBtn = document.getElementById('langImportBtn');
    if (langImportBtn) {
        langImportBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            closeLangDropdown();
            var input = document.getElementById('lang-import-input');
            if (input) input.click();
        });
    }

    function downloadReferenceLanguage() {
        if (typeof I18n === 'undefined' || typeof I18n.getReferenceJson !== 'function') return;
        I18n.getReferenceJson().then(function (text) {
            var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
            if (typeof downloadBlob === 'function') {
                downloadBlob(blob, 'i18n-template.json');
            }
        }).catch(function (err) {
            alert(t('i18n.invalidFile', { msg: err && err.message ? err.message : err }));
        });
    }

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

    function proxyTarget(id) {
        return document.getElementById(id);
    }

    document.addEventListener('click', function (e) {
        var proxy = e.target.closest ? e.target.closest('[data-proxy]') : null;
        if (!proxy) return;
        e.preventDefault();
        var target = proxyTarget(proxy.getAttribute('data-proxy'));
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
    var viewToggleBtn = document.getElementById('view-toggle-btn');
    if (viewToggleBtn) {
        viewToggleBtn.addEventListener('click', function () {
            // switchViewMode 会同步更新 currentViewMode，下一帧再同步外壳状态
            requestAnimationFrame(syncViewDataset);
        });
    }
    window.addEventListener('i18n:changed', syncViewDataset);

    // ==================== 导航过滤 + 计数 ====================

    function itemStatus(item) {
        var badge = item.querySelector('.status-badge');
        if (badge && badge.classList.contains('status-encrypted')) return 'encrypted';
        if (badge && badge.classList.contains('status-decrypted')) return 'decrypted';
        return 'original';
    }

    function applyImageFilter() {
        if (!appEl) return;
        var items = document.querySelectorAll('#imageList .image-item');
        for (var i = 0; i < items.length; i++) {
            var item = items[i];
            var visible = imageFilter === 'all' || imageFilter === itemStatus(item);
            if (visible) item.removeAttribute('hidden');
            else item.setAttribute('hidden', '');
        }
        // 选中集合跟随当前视图，避免隐藏项被侧栏批量操作
        if (typeof pruneSelectionToVisible === 'function') pruneSelectionToVisible();
        if (typeof window.invalidateCardGridCache === 'function') window.invalidateCardGridCache();
    }

    function updateNavCounts() {
        var items = document.querySelectorAll('#imageList .image-item');
        var total = items.length;
        var counts = { original: 0, encrypted: 0, decrypted: 0 };
        for (var i = 0; i < total; i++) {
            counts[itemStatus(items[i])]++;
        }
        var allEl = document.getElementById('nav-count-all');
        var originalEl = document.getElementById('nav-count-original');
        var encEl = document.getElementById('nav-count-encrypted');
        var decEl = document.getElementById('nav-count-decrypted');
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

    function setImageFilter(name) {
        var changed = imageFilter !== name;
        imageFilter = name;
        var buttons = document.querySelectorAll('[data-image-filter]');
        for (var i = 0; i < buttons.length; i++) {
            var btn = buttons[i];
            var active = btn.getAttribute('data-image-filter') === name;
            btn.classList.toggle('is-active', active);
            if (active) btn.setAttribute('aria-current', 'true');
            else btn.removeAttribute('aria-current');
        }
        applyImageFilter();
        // 切换视图时清空选择，避免跨视图残留选中项
        if (changed && typeof clearSelection === 'function') clearSelection();
    }

    var filterButtons = document.querySelectorAll('[data-image-filter]');
    for (var fb = 0; fb < filterButtons.length; fb++) {
        (function (btn) {
            btn.addEventListener('click', function () {
                if (typeof hideLicenseView === 'function') hideLicenseView();
                setImageFilter(btn.getAttribute('data-image-filter') || 'all');
                closeDrawer(true);
            });
        })(filterButtons[fb]);
    }

    var imageListEl = document.getElementById('imageList');

    // 操作区展开会把卡片撑高；用 ResizeObserver 量出实际增量并写入 --actions-h，
    // 负 margin 抵消后下一行位置不变，但边框/阴影仍由整张卡片绘制。
    var actionResizeObserver = (typeof ResizeObserver !== 'undefined')
        ? new ResizeObserver(function (entries) {
            for (var i = 0; i < entries.length; i++) {
                var menu = entries[i].target;
                var card = menu.closest('.image-item');
                if (!card || !card.matches(':hover, :focus-within')) continue;
                var gap = parseFloat(getComputedStyle(card).rowGap) || 0;
                var h = menu.getBoundingClientRect().height;
                if (h > 0) {
                    var need = Math.round(h + gap);
                    card.style.setProperty('--actions-h', need + 'px');
                    // 预留的底部空白取所有卡片展开高度的最大值，最后一行展开不再改变滚动高度
                    if (imageListEl) {
                        var current = parseFloat(getComputedStyle(imageListEl).getPropertyValue('--actions-space')) || 0;
                        if (need > current) imageListEl.style.setProperty('--actions-space', need + 'px');
                    }
                }
            }
        })
        : null;
    var observedActions = new WeakSet();

    function syncActionObservers() {
        if (!actionResizeObserver) return;
        var menus = document.querySelectorAll('#imageList .image-actions');
        for (var i = 0; i < menus.length; i++) {
            if (!observedActions.has(menus[i])) {
                observedActions.add(menus[i]);
                actionResizeObserver.observe(menus[i]);
            }
        }
    }

    if (imageListEl) {
        var imageListRefreshFrame = 0;
        var flushImageListRefresh = function () {
            imageListRefreshFrame = 0;
            if (imageListObserverPaused) return;
            updateNavCounts();
            applyImageFilter();
            syncActionObservers();
            scheduleStorageUsage();
        };
        filterObserver = new MutationObserver(function (mutations) {
            // 缩略图占位符/canvas 的替换不影响卡片数量、筛选状态或操作区
            var relevant = false;
            for (var i = 0; i < mutations.length; i++) {
                var target = mutations[i].target;
                if (target && target.nodeType === 1 && target.closest('.thumbnail-container')) continue;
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
        window.resumeImageListObserver = function (shouldSync) {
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
        var textEl = document.getElementById('storageUsage');
        var barEl = document.getElementById('storage-bar');
        if (!textEl) return;
        if (!navigator.storage || typeof navigator.storage.estimate !== 'function') {
            textEl.textContent = t('shell.storageUnavailable');
            return;
        }
        navigator.storage.estimate().then(function (estimate) {
            var used = estimate.usage || 0;
            var quota = estimate.quota || 0;
            if (!quota) {
                textEl.textContent = formatFileSize(used);
                return;
            }
            var pct = Math.max(0, Math.min(100, used / quota * 100));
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
        var nameEl = document.getElementById('lang-current-name');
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
        var onViewportResize = function () {
            var keyboard = (window.innerHeight - window.visualViewport.height) > 150;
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
