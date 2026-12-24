// 图片混淆工具 — 全局常量与配置
// =============================================
// 共享常量
// =============================================

/** 日志最大数量限制 */
const MAX_LOGS = 100;

const LEVEL_COLORS = { error: 'var(--danger)', warn: 'var(--warning)', info: 'var(--accent)', log: 'var(--text-muted)' };
const LEVEL_ORDER = ['error', 'warn', 'info', 'log']; // 严重程度降序

// ---- 日志级别层级 ----
const LOG_LEVEL_HIERARCHY = ['off', 'error', 'warn', 'info', 'log'];

/** 扩展名 → MIME 类型映射 */
const MIME_MAP = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
    gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
    svg: 'image/svg+xml'
};
/** 有效图片扩展名列表 */
const VALID_EXTENSIONS = Object.keys(MIME_MAP);
/** 有效 MIME 类型列表 */
const VALID_MIME_TYPES = [...new Set(Object.values(MIME_MAP))];
