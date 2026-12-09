// 图片混淆工具 — 设置面板（背景色/质量/颜色选择器/许可证）
// =============================================
// 设置面板逻辑
// =============================================

    // =============================================
    // 透明检测
    // =============================================

    /**
     * 根据 Blob MIME 类型判断图片是否可能包含透明通道
     * JPEG/BMP 格式不支持 alpha 通道
     */
    function blobMayHaveTransparency(type) {
        return type === 'image/png' || type === 'image/webp' || type === 'image/gif';
    }

    // =============================================
    // 背景颜色管理
    // =============================================

    /**
     * 不透明格式的背景颜色（默认白色）
     * @type {string} 十六进制颜色值
     */
    let opaqueBackgroundColor = '#ffffff';

    /**
     * 图片输出质量 (0.0–1.0)，影响 JPG/WebP 有损压缩
     * @type {number}
     */
    let imageQuality = 1.0;

    /**
     * Pickr 颜色选择器实例
     * @type {Object|null}
     */
    let colorPickerInstance = null;

    /**
     * 防止输入框与 Pickr 的 change 事件互相触发
     * @type {boolean}
     */
    let colorPickerSyncing = false;

    /**
     * 等待 Pickr CDN 加载完成的状态
     * @type {boolean}
     */
    let colorPickerWaiting = false;

    /**
     * 将 Pickr 颜色对象转换为输入框使用的格式
     * @param {Object} color - Pickr HSVa 颜色对象
     * @returns {{hexString: string, rgb: {r: number, g: number, b: number}}}
     */
    function getColorInfo(color) {
        const rgba = color.toRGBA();
        return {
            hexString: '#' + color.toHEXA().toString().slice(1, 7).toUpperCase(),
            rgb: {
                r: Math.round(rgba.r !== undefined ? rgba.r : rgba[0]),
                g: Math.round(rgba.g !== undefined ? rgba.g : rgba[1]),
                b: Math.round(rgba.b !== undefined ? rgba.b : rgba[2])
            }
        };
    }

    /**
     * 获取当前颜色；选择器不可用时从背景色解析
     * @returns {{hexString: string, rgb: {r: number, g: number, b: number}}}
     */
    function getCurrentColorInfo() {
        if (colorPickerInstance) {
            return getColorInfo(colorPickerInstance.getColor());
        }

        let hex = opaqueBackgroundColor || '#FFFFFF';
        const shortMatch = /^#?([a-f\d])([a-f\d])([a-f\d])$/i.exec(hex);
        if (shortMatch) {
            hex = '#' + shortMatch[1] + shortMatch[1] + shortMatch[2] + shortMatch[2] + shortMatch[3] + shortMatch[3];
        }
        const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
        if (result) {
            return {
                hexString: '#' + result.slice(1, 4).join('').toUpperCase(),
                rgb: {
                    r: parseInt(result[1], 16),
                    g: parseInt(result[2], 16),
                    b: parseInt(result[3], 16)
                }
            };
        }
        return { hexString: '#FFFFFF', rgb: { r: 255, g: 255, b: 255 } };
    }

    /**
     * 颜色变更处理器（具名函数，便于重建时移除旧监听器）
     */
    function handleColorChange(color) {
        if (colorPickerSyncing) return;
        const info = getColorInfo(color);
        updateColorInputs(info, true);
        updateColorPreview(info.hexString);
        opaqueBackgroundColor = info.hexString;
    }

    /**
     * 创建 Pickr 实例并绑定事件
     * @param {Object} options - Pickr 配置
     * @returns {Object} Pickr 实例
     */
    function createColorPicker(options) {
        const instance = Pickr.create(options);
        instance.on('change', handleColorChange);
        instance.on('init', function () {
            if (colorPickerSyncing) return;
            // 确保初始颜色与设置面板当前背景色一致（Pickr 的 default 在部分版本会延迟应用）
            colorPickerSyncing = true;
            try {
                instance.setColor(opaqueBackgroundColor, true);
            } finally {
                colorPickerSyncing = false;
            }
            const info = getColorInfo(instance.getColor());
            updateColorInputs(info, true);
            updateColorPreview(info.hexString);
            opaqueBackgroundColor = info.hexString;
        });
        colorPickerInstance = instance;
        return instance;
    }

    /**
     * 销毁当前颜色选择器实例，并恢复 Pickr 挂载点
     */
    function disposeColorPicker() {
        if (colorPickerInstance) {
            colorPickerInstance.off('change', handleColorChange);
            try {
                colorPickerInstance.destroyAndRemove();
            } catch (error) {
                // 实例可能尚未完成初始化，忽略销毁异常
            }
            colorPickerInstance = null;
        }

        const mount = document.getElementById('color-picker-mount');
        if (mount) {
            mount.innerHTML = '<div id="color-picker-box"></div>';
        }
    }

    /**
     * 断开颜色选择器相关观察器（Pickr 自适应宽度，无需处理）
     */
    function disconnectColorPicker() {
        // Pickr 的色板宽度由 CSS 自适应，不再需要 ResizeObserver
    }

    /**
     * 初始化 Pickr 颜色选择器
     */
    function initColorPicker() {
        if (!usePickr) return;

        if (typeof window.Pickr === 'undefined') {
            // CDN 尚在加载时等待其 promise，避免设置面板打开过快导致选择器缺失
            if (!colorPickerWaiting && window.pickrResources && window.pickrResources.promise) {
                colorPickerWaiting = true;
                window.pickrResources.promise.then(function () {
                    colorPickerWaiting = false;
                    initColorPicker();
                }, function () {
                    colorPickerWaiting = false;
                    logWarn(t('log.category.color'), t('log.msg.pickrNotLoaded'));
                });
            } else {
                logWarn(t('log.category.color'), t('log.msg.pickrNotLoaded'));
            }
            return;
        }
        if (typeof Pickr.create !== 'function') {
            logWarn(t('log.category.color'), t('log.msg.pickrNotLoaded'));
            return;
        }
        if (colorPickerInstance) return;

        try {
            const mount = document.getElementById('color-picker-mount');
            if (!document.getElementById('color-picker-box') && mount) {
                mount.innerHTML = '<div id="color-picker-box"></div>';
            }

            createColorPicker({
                el: '#color-picker-box',
                theme: 'classic',
                inline: true,
                showAlways: true,
                comparison: false,
                lockOpacity: true,
                defaultRepresentation: 'HEX',
                default: opaqueBackgroundColor,
                components: {
                    preview: false,
                    opacity: false,
                    hue: true,
                    interaction: {
                        hex: false,
                        rgba: false,
                        hsla: false,
                        input: false,
                        save: false
                    }
                }
            });
            logLog(t('log.msg.colorPickerInitSuccess'));
        } catch (error) {
            logError(t('log.category.color'), t('log.msg.colorPickerInitFailed', { msg: error.message || error }));
        }
    }

    /**
     * 更新颜色输入框的值
     * @param {Object} [color] - 可选的 { hexString, rgb } 颜色信息
     * @param {boolean} [force] - 是否强制覆盖当前焦点输入框
     */
    function updateColorInputs(color, force) {
        const hexInput = document.getElementById('hex-input');
        const rgbRInput = document.getElementById('rgb-r-input');
        const rgbGInput = document.getElementById('rgb-g-input');
        const rgbBInput = document.getElementById('rgb-b-input');
        const activeElement = document.activeElement;

        const info = color || getCurrentColorInfo();
        const { hexString: hex, rgb } = info;
        const { r, g, b } = rgb;

        if (hex !== undefined && hexInput && (force || activeElement !== hexInput)) {
            hexInput.value = hex;
        }
        if (r !== undefined && rgbRInput && (force || activeElement !== rgbRInput)) {
            rgbRInput.value = r;
        }
        if (g !== undefined && rgbGInput && (force || activeElement !== rgbGInput)) {
            rgbGInput.value = g;
        }
        if (b !== undefined && rgbBInput && (force || activeElement !== rgbBInput)) {
            rgbBInput.value = b;
        }
    }

    /**
     * 更新颜色预览框
     * @param {string} hexColor - 十六进制颜色值
     */
    function updateColorPreview(hexColor) {
        const preview = document.getElementById('color-preview');
        if (preview) {
            preview.style.backgroundColor = hexColor;
        }
    }

    /**
     * 从十六进制输入框更新颜色
     * @param {string} hexValue - 十六进制颜色值
     */
    function updateColorFromHex(hexValue) {
        // 验证十六进制格式
        const hexRegex = /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/;
        if (hexRegex.test(hexValue)) {
            if (colorPickerInstance) {
                colorPickerSyncing = true;
                try {
                    colorPickerInstance.setColor(hexValue, true);
                } finally {
                    colorPickerSyncing = false;
                }
                // 输入框是活动元素，change 事件被同步锁跳过，这里补齐其它输入框
                updateColorInputs(null);
            }
            opaqueBackgroundColor = hexValue;
            updateColorPreview(hexValue);
        }
    }

    /**
     * 从 RGB 输入框更新颜色
     */
    function updateColorFromRgb() {
        const rgbRInput = document.getElementById('rgb-r-input');
        const rgbGInput = document.getElementById('rgb-g-input');
        const rgbBInput = document.getElementById('rgb-b-input');

        if (!rgbRInput || !rgbGInput || !rgbBInput) return;

        const r = parseInt(rgbRInput.value) || 0;
        const g = parseInt(rgbGInput.value) || 0;
        const b = parseInt(rgbBInput.value) || 0;

        // 验证范围
        if (r >= 0 && r <= 255 && g >= 0 && g <= 255 && b >= 0 && b <= 255) {
            const hex = '#' + [r, g, b].map(c => c.toString(16).padStart(2, '0')).join('');
            if (colorPickerInstance) {
                colorPickerSyncing = true;
                try {
                    colorPickerInstance.setColor(hex, true);
                } finally {
                    colorPickerSyncing = false;
                }
                // RGB 输入框是活动元素，change 事件被同步锁跳过，这里补齐 HEX 与其它通道
                updateColorInputs(null);
            }
            opaqueBackgroundColor = hex;
            updateColorPreview(hex);
        }
    }

    // =============================================
    // 开源许可证
    // =============================================

    // 在内容区显示开源许可证（不打开新标签页）
    function showLicenseInfo() {
        const content = document.querySelector('#mainScroll .content');
        if (!content) return;

        const existing = document.getElementById('licenseView');
        if (existing) {
            hideLicenseView();
            return;
        }

        content.classList.add('license-mode');

        const view = document.createElement('section');
        view.id = 'licenseView';
        view.className = 'license-view';

        const head = document.createElement('div');
        head.className = 'license-view-head';
        const backBtn = document.createElement('button');
        backBtn.type = 'button';
        backBtn.className = 'btn btn-secondary btn-sm license-back-btn';
        backBtn.setAttribute('aria-label', t('license.backToGallery'));
        backBtn.setAttribute('title', t('license.backToGallery'));
        backBtn.setAttribute('data-i18n-aria', 'license.backToGallery');
        backBtn.setAttribute('data-i18n-title', 'license.backToGallery');
        const backIcon = document.createElement('span');
        backIcon.className = 'icon icon-back';
        backIcon.setAttribute('aria-hidden', 'true');
        backBtn.appendChild(backIcon);
        backBtn.addEventListener('click', hideLicenseView);
        head.appendChild(backBtn);
        view.appendChild(head);

        const body = document.createElement('div');
        body.className = 'license-view-body';
        view.appendChild(body);
        content.appendChild(view);

        const scroller = document.getElementById('mainScroll');
        if (scroller) scroller.scrollTop = 0;
        backBtn.focus({ preventScroll: true });

        const doc = document;

        /* 创建副标题 */
        function createTitle(title, link) {
            const h2 = doc.createElement('h2');
            h2.className = 'section-title';
            const a = doc.createElement('a');
            a.href = link;
            a.target = '_blank';
            a.textContent = title;
            h2.appendChild(a);
            return h2;
        }

        /* 创建描述文本 */
        function createDesc(text) {
            const p = doc.createElement('p');
            p.className = 'description';
            p.textContent = text;
            return p;
        }

        /* 创建许可证内容 */
        function createLicense(text) {
            const div = doc.createElement('div');
            div.className = 'license-content';
            div.textContent = text;
            return div;
        }

        /* 创建完整许可证链接 */
        function createLicenseLink(url, text) {
            const p = doc.createElement('p');
            p.className = 'license-link';
            const a = doc.createElement('a');
            a.href = url;
            a.target = '_blank';
            a.textContent = text || t('license.viewFull');
            p.appendChild(a);
            return p;
        }

        /* 创建可展开/收起的许可证内容 */
        function createExpandableLicense(summaryText, licenseFetchUrl) {
            const licenseContainer = doc.createElement('div');
            licenseContainer.id = 'long-license';
            licenseContainer.className = 'license-content';

            const summaryDiv = doc.createElement('div');
            summaryDiv.id = 'long-license-summary';
            summaryDiv.textContent = summaryText;
            licenseContainer.appendChild(summaryDiv);

            const fullDiv = doc.createElement('div');
            fullDiv.id = 'long-license-full';
            licenseContainer.appendChild(fullDiv);

            const toggleBtn = doc.createElement('button');
            toggleBtn.id = 'toggle-long-license';
            toggleBtn.className = 'license-toggle-btn';
            toggleBtn.textContent = t('common.expand');
            licenseContainer.appendChild(toggleBtn);

            let isExpanded = false;
            toggleBtn.addEventListener('click', async function() {
                if (!isExpanded) {
                    if (!fullDiv.textContent.trim()) {
                        try {
                            const response = await fetch(licenseFetchUrl);
                            if (response.ok) {
                                const licenseText = await response.text();
                                const pre = doc.createElement('pre');
                                pre.className = 'license-full-text';
                                pre.textContent = licenseText;
                                fullDiv.appendChild(pre);
                            } else {
                                logError(t('log.category.license'), t('log.msg.licenseLoadFailedHttp', { status: response.status }));
                                fullDiv.textContent = t('license.loadFailed');
                                fullDiv.style.color = 'red';
                            }
                        } catch (error) {
                            logError(t('log.category.license'), t('log.msg.licenseLoadFailed', { msg: error.message || error }));
                            fullDiv.textContent = t('license.loadFailed');
                            fullDiv.style.color = 'red';
                        }
                    }
                    summaryDiv.style.display = 'none';
                    fullDiv.style.display = 'block';
                    toggleBtn.textContent = t('common.collapse');
                    isExpanded = true;
                } else {
                    summaryDiv.style.display = 'block';
                    fullDiv.style.display = 'none';
                    toggleBtn.textContent = t('common.expand');
                    isExpanded = false;
                }
            });

            return licenseContainer;
        }

        const container = doc.createElement('div');
        container.className = 'container';

        const h1 = doc.createElement('h1');
        h1.className = 'main-title';
        h1.textContent = t('license.title');
        container.appendChild(h1);

        /* Image-Obfuscation-Tool */
        const section1 = doc.createElement('div');
        section1.appendChild(createTitle('Image-Obfuscation-Tool', 'https://github.com/cnpxs1/Image-obfuscation-tool'));
        section1.appendChild(createDesc(t('license.toolDesc')));
        section1.appendChild(createLicense(`MIT License\n\nCopyright © 2026-present cnpxs1\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.`));
        container.appendChild(section1);

        /* Viewer.js */
        const section2 = doc.createElement('div');
        section2.appendChild(createTitle('Viewer.js', 'https://github.com/fengyuanchen/viewerjs'));
        section2.appendChild(createDesc(t('license.viewerDesc')));
        section2.appendChild(createLicense(`The MIT License (MIT)\n\nCopyright 2015-present Chen Fengyuan\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in\nall copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN\nTHE SOFTWARE.`));
        container.appendChild(section2);

        /* fflate */
        const section3 = doc.createElement('div');
        section3.appendChild(createTitle('fflate', 'https://github.com/101arrowz/fflate'));
        section3.appendChild(createDesc(t('license.fflateDesc')));
        section3.appendChild(createLicense(`MIT License\n\nCopyright (c) 2023 Arjun Barrett\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.`));
        container.appendChild(section3);

        // Pickr（MIT，完整文本可直接内联，离线单文件也可查看）
        const pickrSection = doc.createElement('div');
        pickrSection.appendChild(createTitle('Pickr', 'https://github.com/Simonwep/pickr'));
        pickrSection.appendChild(createDesc(t('license.pickrDesc')));
        pickrSection.appendChild(createLicense(`MIT License

Copyright (c) 2018 - present Simon Reinisch

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`));
        container.appendChild(pickrSection);
        body.appendChild(container);
    }

    /** 关闭内容区许可证视图，恢复图片库 */
    function hideLicenseView() {
        const view = document.getElementById('licenseView');
        if (view) view.remove();
        const content = document.querySelector('#mainScroll .content');
        if (content) content.classList.remove('license-mode');
        const scroller = document.getElementById('mainScroll');
        if (scroller) scroller.scrollTop = 0;
    }

    window.hideLicenseView = hideLicenseView;

    /**
     * 解析 RGB 颜色字符串，支持多种格式：
     *   - rgb(128, 200, 100) 传统逗号分隔
     *   - rgb(128 200 100)   现代空格分隔
     *   - 128, 200, 100      纯数字逗号
     *   - 128 200 100        纯数字空格
     *   - #80C864 / 80C864   HEX 格式
     * 返回 {r,g,b} 或 null（无法解析时）
     */
    function parseColor(input) {
        if (!input || typeof input !== 'string') return null;
        const s = input.trim();
        if (!s) return null;

        const clamp = (v) => Math.max(0, Math.min(255, v));
        const toInteger = (value) => {
            if (value.endsWith('%')) return Math.round(parseFloat(value) * 2.55);
            return parseInt(value, 10);
        };

        let r, g, b;

        // 1) HEX 格式：#80C864、80C864、#80c、80c
        const hexMatch = s.match(/^#?([0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/);
        if (hexMatch) {
            let h = hexMatch[1];
            if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
            r = parseInt(h.substring(0, 2), 16);
            g = parseInt(h.substring(2, 4), 16);
            b = parseInt(h.substring(4, 6), 16);
        } else {
            // 2) 通用数值格式：按优先级依次尝试匹配，统一提取 r/g/b
            const patterns = [
                /^rgba?\(\s*(\d+%?)\s*[, ]\s*(\d+%?)\s*[, ]\s*(\d+%?)\s*(?:[, ]\s*[\d.]+%?\s*)?\)$/i,
                /^(\d+%?)\s*,\s*(\d+%?)\s*,\s*(\d+%?)$/,
                /^(\d+%?)\s+(\d+%?)\s+(\d+%?)$/
            ];
            let m = null;
            for (const p of patterns) { m = s.match(p); if (m) break; }
            if (m) { r = toInteger(m[1]); g = toInteger(m[2]); b = toInteger(m[3]); }
        }

        return r !== undefined ? { r: clamp(r), g: clamp(g), b: clamp(b) } : null;
    }
