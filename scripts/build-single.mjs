// 基于 dist/static 生成完全自包含的单文件 HTML
// 用法：node scripts/build-single.mjs（由 pnpm build 自动调用）
//
// 内联内容：
//   - 全部 CSS 与经典脚本（保持原有加载顺序）
//   - Viewer.js / fflate / Pickr 的 UMD 版本（作为 CDN 失败后的内联降级）
//   - favicon（data URI）
// 移除内容：
//   - PWA manifest / apple-touch-icon / Service Worker 注册（单文件不适用）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { minify } from 'html-minifier-terser';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATIC_DIR = path.join(ROOT, 'dist/static');
const OUT_DIR = path.join(ROOT, 'dist/single');
const OUT_FILE = path.join(OUT_DIR, 'index.html');

/**
 * 读取 dist/static 下的文件（限制在 STATIC_DIR 内）
 * @param {string} rel - 相对 STATIC_DIR 的路径
 * @returns {string} UTF-8 文本
 */
function readStatic(rel) {
    const file = path.resolve(STATIC_DIR, rel);
    if (file !== STATIC_DIR && !file.startsWith(STATIC_DIR + path.sep)) {
        throw new Error(`非法的资源路径：${rel}`);
    }
    if (!fs.existsSync(file)) {
        throw new Error(`缺少构建资源：${rel}`);
    }
    return String(fs.readFileSync(file, 'utf8'));
}

/** 内联脚本内容中出现 </script> 会提前闭合标签 */
function assertNoScriptClose(code, label) {
    if (/<\/script/i.test(code)) {
        throw new Error(`${label} 包含 </script>，无法安全内联到单文件 HTML`);
    }
}

if (!fs.existsSync(path.join(STATIC_DIR, 'index.html'))) {
    console.error('[single] 未找到 dist/static/index.html，请先运行 vite build');
    process.exit(1);
}

// 使用源码 HTML 作为结构模板：dist/static/index.html 已被压缩并移除注释，
// 无法再作为“CDN 资源加载”等锚点；资源内容仍从 dist/static 读取（已压缩）
const SOURCE_HTML = path.join(ROOT, 'index.html');
if (!fs.existsSync(SOURCE_HTML)) {
    console.error('[single] 未找到源码 index.html');
    process.exit(1);
}
let html = fs.readFileSync(SOURCE_HTML, 'utf8');

// ---- 1. 内联第三方库（放在 cdn.js 之前，作为 CDN 与本地 assets 之后的最终降级） ----
const viewerCss = readStatic('assets/viewerjs/viewer.min.css');
const viewerJs = readStatic('assets/viewerjs/viewer.min.js');
const pickrJs = readStatic('assets/pickr/pickr.min.js');
const fflateJs = readStatic('assets/fflate/fflate.js');
for (const [code, label] of [[viewerJs, 'Viewer.js'], [pickrJs, 'Pickr'], [fflateJs, 'fflate.js']]) {
    assertNoScriptClose(code, label);
}

//noinspection JSUnresolvedReference
const inlineAssetsBlock = [
    '<style id="viewer-css-inline">',
    viewerCss,
    '</style>',
    '<script>window.__INLINE_ASSETS__ = { viewer: true, fflate: true, Pickr: true };</script>',
    '<script>',
    viewerJs,
    '</script>',
    '<script>',
    pickrJs,
    '</script>',
    '<script id="fflate-inline">',
    // fflate 的 UMD 文件本身不含版权注释，此处补充 license 声明
    '/*! fflate v0.8.4 | MIT License | https://github.com/101arrowz/fflate */',
    fflateJs,
    '</script>',
].join('\n');

// 以 cdn.js 的脚本标签为锚点，不依赖 HTML 注释（多文件构建会移除注释）
//noinspection HtmlUnknownTarget
const cdnScriptAnchor = '<script src="js/cdn.js"></script>';
if (!html.includes(cdnScriptAnchor)) {
    throw new Error('index.html 中未找到 js/cdn.js 脚本标签，无法确定第三方库内联位置');
}
// 必须使用函数替换：第三方库压缩代码包含 $& / $' 等序列，
// 字符串替换会被 String.replace 解释为特殊模式，破坏内联内容
html = html.replace(
    cdnScriptAnchor,
    () => '<!-- 单文件构建：内联的第三方降级资源（CDN 失败时使用） -->\n' +
        inlineAssetsBlock + '\n' +
        cdnScriptAnchor
);

// ---- 2. 设置单文件标志（早于所有脚本） ----
html = html.replace('<head>', '<head>\n    <script>window.__SINGLE_FILE__ = true;</script>');

/** 把 CSS 中指向 ../img/ 的 url() 内联为 data URI（URL 编码，体积小于 base64）
 *  图标使用 CSS mask 引用，单文件下必须零请求，否则 file:// 会全部失效。 */
function inlineCssAssets(css) {
    return css.replace(/url\((['"]?)\.\.\/img\/([^)'"?]+)\1\)/g, (match, quote, rel) => {
        const file = path.resolve(STATIC_DIR, 'img', rel);
        if (file !== STATIC_DIR && !file.startsWith(STATIC_DIR + path.sep)) {
            throw new Error(`非法的图标路径：${rel}`);
        }
        if (!fs.existsSync(file)) {
            throw new Error(`缺少图标资源：img/${rel}`);
        }
        const svg = String(fs.readFileSync(file, 'utf8')).replace(/\s+/g, ' ').trim();
        return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
    });
}

// ---- 3. 内联 CSS（图标引用一并转为 data URI） ----
html = html.replace(
    /<link\s+[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g,
    (match, href) => `<style>\n${inlineCssAssets(readStatic(href))}\n</style>`
);

// ---- 4. 内联经典脚本（保持原有顺序） ----
html = html.replace(
    /<script\s+[^>]*src="([^"]+)"[^>]*><\/script>/g,
    (match, src) => `<script>\n${readStatic(src)}\n</script>`
);

// ---- 5. 移除 PWA 相关内容 ----
html = html.replace(/\s*<link rel="manifest"[^>]*>/g, '');
html = html.replace(/\s*<link rel="apple-touch-icon"[^>]*>/g, '');
html = html.replace(/<script id="sw-register">[\s\S]*?<\/script>/g, '');

// ---- 6. favicon 内联为 data URI ----
// favicon.svg 采用 CC BY-NC-SA 4.0 协议：内联时完整保留其 <metadata>，
// 并在构建期校验，避免许可标注在资源处理过程中被丢失。
const FAVICON_LICENSE = 'CC BY-NC-SA 4.0';
const FAVICON_LICENSE_URL = 'https://creativecommons.org/licenses/by-nc-sa/4.0/';
const faviconSvg = String(fs.readFileSync(path.join(STATIC_DIR, 'favicon.svg'), 'utf8'));
if (!faviconSvg.includes(FAVICON_LICENSE) || !faviconSvg.includes(FAVICON_LICENSE_URL)) {
    console.error('[single] favicon.svg 缺少 CC BY-NC-SA 4.0 许可元数据');
    process.exit(1);
}
const faviconData = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(faviconSvg);
html = html.replace(
    /<link rel="icon"[^>]*>/,
    `<link rel="icon" href="${faviconData}" type="image/svg+xml">`
);

// 顶栏品牌徽标同样内联，单文件下不依赖外部 favicon.svg
html = html.replace(
    /(<img\b[^>]*?)\ssrc="(?:\.\/)?favicon\.svg"/g,
    (match, prefix) => `${prefix} src="${faviconData}"`
);

// 空状态插画内联，避免单文件下依赖 img/icons/placeholder.svg
const placeholderSvg = String(fs.readFileSync(path.join(STATIC_DIR, 'img/icons/placeholder.svg'), 'utf8'));
const placeholderData = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(placeholderSvg);
html = html.replace(
    /(<img\b[^>]*?)\ssrc="(?:\.\/)?img\/icons\/placeholder\.svg"/g,
    (match, prefix) => `${prefix} src="${placeholderData}"`
);

// 图片加载失败占位图标同样需要内联，供预览模块通过隐藏资源节点读取
const brokenImageSvg = readStatic('img/icons/image-broken.svg').replace(/\s+/g, ' ').trim();
const brokenImageData = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(brokenImageSvg);
html = html.replace(
    /(<img\b[^>]*?)\ssrc="(?:\.\/)?img\/icons\/image-broken\.svg"/g,
    (match, prefix) => `${prefix} src="${brokenImageData}"`
);

// ---- 7. 压缩 HTML：剔除 HTML 注释与多余空白 ----
// 关闭 minifyJS/minifyCSS，保留第三方库的 /*! ... */ 版权注释与已压缩的自有代码
html = await minify(html, {
    collapseWhitespace: 'conservative',
    removeComments: true,
    keepClosingSlash: true,
    caseSensitive: true,
    minifyCSS: false,
    minifyJS: false,
});

// ---- 8. 在单文件中保留可读的 favicon 许可标注 ----
// HTML 压缩会删除普通注释，因此在内联 favicon 的 <link> 前补回许可声明；
// 嵌入的 SVG 自身也带有同样的 CC BY-NC-SA 4.0 <metadata>。
const faviconNotice = '<!-- Favicon: CC BY-NC-SA 4.0 | https://creativecommons.org/licenses/by-nc-sa/4.0/ | Copyright © 2026-present cnpxs1 -->';
const faviconLinkAnchor = '<link rel="icon"';
if (!html.includes(faviconLinkAnchor)) {
    console.error('[single] 压缩后未找到 favicon 链接，无法写入许可标注');
    process.exit(1);
}
html = html.replace(faviconLinkAnchor, () => faviconNotice + faviconLinkAnchor);

// ---- 9. 残留检查 ----
const leftovers = [...html.matchAll(/(?:src|href)="((?:js|css|i18n|assets)\/[^"]+)"/g)]
    .map(m => m[1]);
if (leftovers.length > 0) {
    console.warn('[single] 仍存在未内联的本地资源引用：' + leftovers.join(', '));
}

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT_FILE, html, 'utf8');

const sizeKb = (fs.statSync(OUT_FILE).size / 1024).toFixed(1);
console.log(`[single] 单文件构建完成：${path.relative(ROOT, OUT_FILE)}（${sizeKb} KB）`);
