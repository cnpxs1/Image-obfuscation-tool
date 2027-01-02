// 图片混淆工具 — Android 自绘下拉菜单
// =============================================
// Android WebView 110 不支持 appearance: base-select，原生 select 会弹出
// 系统列表。这里统一拦截 select，改用页面内锚定菜单，保留原有 select 元素
// 和 change 事件，网页端与 Windows 桌面端完全不受影响。

(function () {
    'use strict';

    /**
     * @typedef {Object} AndroidSelectState
     * @property {HTMLSelectElement} select
     * @property {HTMLElement} menu
     * @property {HTMLButtonElement[]} buttons
     * @property {number} activeIndex
     */

    /** @type {AndroidSelectState | null} */
    let state = null;

    const isAndroid = !!(window.AndroidBridge && window.AndroidBridge.isAndroid);
    if (!isAndroid) {
        window.AndroidSelect = {
            isOpen: function () { return false; },
            close: function () { return false; },
        };
        return;
    }

    /**
     * @param {EventTarget | null} target
     * @returns {HTMLSelectElement | null}
     */
    function getSelect(target) {
        const element = target instanceof Element ? target : null;
        if (!element) return null;
        const select = element.closest('select');
        if (!(select instanceof HTMLSelectElement)) return null;
        if (select.disabled || select.multiple) return null;
        return select;
    }

    /** @returns {boolean} */
    function closeMenu() {
        if (!state) return false;
        const current = state;
        state = null;
        current.select.setAttribute('aria-expanded', 'false');
        current.menu.remove();
        return true;
    }

    /** @param {number} delta */
    function moveActive(delta) {
        if (!state || state.buttons.length === 0) return;
        let index = state.activeIndex;
        for (let tried = 0; tried < state.buttons.length; tried += 1) {
            index = (index + delta + state.buttons.length) % state.buttons.length;
            if (!state.select.options[index]?.disabled) {
                setActive(index);
                return;
            }
        }
    }

    /** @param {number} index */
    function setActive(index) {
        if (!state) return;
        state.activeIndex = index;
        state.buttons.forEach(function (button, buttonIndex) {
            button.classList.toggle('is-active', buttonIndex === index);
        });
        const active = state.buttons[index];
        if (active) active.scrollIntoView({ block: 'nearest' });
    }

    /** @param {number} index */
    function commitOption(index) {
        if (!state) return;
        const current = state;
        const option = current.select.options[index];
        if (!option || option.disabled) return;
        closeMenu();
        if (current.select.value !== option.value) {
            current.select.value = option.value;
            current.select.dispatchEvent(new Event('input', { bubbles: true }));
            current.select.dispatchEvent(new Event('change', { bubbles: true }));
        }
    }

    /** @param {HTMLSelectElement} select */
    function openMenu(select) {
        closeMenu();

        const menu = document.createElement('div');
        menu.className = 'android-select-menu';
        menu.setAttribute('role', 'listbox');
        menu.setAttribute('aria-label', select.getAttribute('aria-label') || select.title || '');

        /** @type {HTMLButtonElement[]} */
        const buttons = [];
        Array.from(select.options).forEach(function (option, index) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'android-select-option';
            button.setAttribute('role', 'option');
            button.setAttribute('aria-selected', option.selected ? 'true' : 'false');
            button.disabled = option.disabled;
            button.textContent = (option.textContent || option.value || '').trim();
            button.addEventListener('click', function (event) {
                event.preventDefault();
                event.stopPropagation();
                commitOption(index);
            });
            buttons.push(button);
            menu.appendChild(button);
        });

        const rect = select.getBoundingClientRect();
        const margin = 8;
        const gap = 4;
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;
        const belowSpace = viewportHeight - rect.bottom - margin - gap;
        const aboveSpace = rect.top - margin - gap;
        const placeBelow = belowSpace >= 160 || belowSpace >= aboveSpace;
        const width = Math.min(Math.max(rect.width, 160), 280, viewportWidth - margin * 2);
        const availableHeight = Math.max(96, placeBelow ? belowSpace : aboveSpace);

        menu.style.width = `${Math.round(width)}px`;
        menu.style.maxHeight = `${Math.round(Math.min(320, availableHeight))}px`;
        menu.style.visibility = 'hidden';
        document.body.appendChild(menu);

        const menuHeight = menu.getBoundingClientRect().height;
        let top = placeBelow ? rect.bottom + gap : rect.top - gap - menuHeight;
        top = Math.min(Math.max(margin, top), Math.max(margin, viewportHeight - margin - menuHeight));
        const left = Math.min(
            Math.max(margin, rect.left),
            Math.max(margin, viewportWidth - margin - width)
        );
        menu.style.left = `${Math.round(left)}px`;
        menu.style.top = `${Math.round(top)}px`;
        menu.style.visibility = '';

        let selectedIndex = select.selectedIndex;
        if (selectedIndex < 0 || select.options[selectedIndex]?.disabled) {
            selectedIndex = buttons.findIndex(function (button) { return !button.disabled; });
        }
        state = { select: select, menu: menu, buttons: buttons, activeIndex: selectedIndex };
        select.setAttribute('aria-expanded', 'true');
        if (selectedIndex >= 0) setActive(selectedIndex);
    }

    /** @param {PointerEvent} event */
    function handlePress(event) {
        const select = getSelect(event.target);
        if (select) {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (!state || state.select !== select) openMenu(select);
            return;
        }
        if (state && !(event.target instanceof Node && state.menu.contains(event.target))) {
            closeMenu();
        }
    }

    document.addEventListener('pointerdown', handlePress, true);
    // 某些 WebView 会在 mousedown 阶段触发原生 select 弹层，再保险阻止一次。
    document.addEventListener('mousedown', function (event) {
        if (!getSelect(event.target)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);

    document.addEventListener('click', function (event) {
        const select = getSelect(event.target);
        if (!select) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!state || state.select !== select) openMenu(select);
    }, true);

    document.addEventListener('keydown', function (event) {
        if (state) {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeMenu();
                return;
            }
            if (event.key === 'Tab') {
                closeMenu();
                return;
            }
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                event.stopPropagation();
                moveActive(1);
                return;
            }
            if (event.key === 'ArrowUp') {
                event.preventDefault();
                event.stopPropagation();
                moveActive(-1);
                return;
            }
            if (event.key === 'Home') {
                event.preventDefault();
                event.stopPropagation();
                const first = state.buttons.findIndex(function (button) { return !button.disabled; });
                if (first >= 0) setActive(first);
                return;
            }
            if (event.key === 'End') {
                event.preventDefault();
                event.stopPropagation();
                let last = state.buttons.length - 1;
                while (last >= 0 && state.buttons[last].disabled) last -= 1;
                if (last >= 0) setActive(last);
                return;
            }
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                commitOption(state.activeIndex);
                return;
            }
            return;
        }

        const select = getSelect(document.activeElement);
        if (!select) return;
        if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            openMenu(select);
            if (event.key === 'ArrowUp') moveActive(-1);
        }
    }, true);

    document.addEventListener('scroll', function (event) {
        if (!state) return;
        if (event.target instanceof Node && state.menu.contains(event.target)) return;
        closeMenu();
    }, true);
    window.addEventListener('resize', function () { closeMenu(); });

    window.AndroidSelect = {
        isOpen: function () { return !!state; },
        close: closeMenu,
    };
})();
