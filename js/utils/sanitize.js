// 图片混淆工具 — 安全函数
// =============================================
// 安全函数
// =============================================

/**
 * HTML 转义函数，防止 XSS 攻击
 * @param {string} str - 需要转义的字符串
 * @returns {string} 转义后的安全字符串
 */
function escapeHtml(str) {
    if (typeof str !== 'string') return String(str);
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#x27;');
}

/**
 * 检测浏览器是否支持 WebP 编码；实现与缓存统一由 BrowserSupport 管理。
 * @returns {Promise<boolean>} 是否支持WebP
 */
function isWebPSupported() {
    return BrowserSupport.checkWebP();
}

/**
 * 全局遮罩层清理函数
 * 清理页面上所有残留的处理中遮罩层
 * 作为异常情况下的最终保障措施
 */
function clearOverlays() {
    try {
        const allOverlays = document.querySelectorAll('.processing-overlay');
        let cleanedCount = 0;

        allOverlays.forEach(overlay => {
            if (overlay && overlay.parentNode) {
                overlay.remove();
                cleanedCount++;
            }
        });

        if (cleanedCount > 0) {
            logDebug(t('log.overlay.label'), t('log.overlay.cleaned', { n: cleanedCount }));
        }

        return cleanedCount;
    } catch (error) {
        logError(t('log.overlay.label'), t('log.overlay.cleanFailed', { msg: error.message || error }));
        return 0;
    }
}
