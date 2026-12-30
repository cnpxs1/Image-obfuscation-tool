// 基于 dist/static 生成完全自包含的单文件 HTML
// 用法：node scripts/build-single.mjs（由 pnpm build 自动调用）
//
// 内联内容：
//   - 全部 CSS 与经典脚本（保持原有加载顺序）
//   - Viewer.js / fflate / Pickr 的 UMD 版本（作为 CDN 失败后的内联降级）
//   - favicon（data URI）与顶栏品牌图标（内联 SVG）
//   - 项目自身的图标、空状态插画与失败占位图（内联 SVG）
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

// ---- 0. 内联项目自身 SVG 资源：图标精灵、空状态插画、失败占位 ----
// 项目图标在单文件中改为真正的 <svg>，不再把图标写成 CSS mask 的 data URI。
// 第三方 Pickr/Viewer 样式自带的图标不属于项目图标，保持原样。
const ICON_DIR = path.join(STATIC_DIR, 'img/icons');
const iconNames = fs.readdirSync(ICON_DIR)
    .filter(name => name.endsWith('.svg') && name !== 'placeholder.svg' && name !== 'image-broken.svg')
    .map(name => name.slice(0, -4))
    .sort();
const iconNameSet = new Set(iconNames);

/**
 * 原先图标通过 CSS mask 以 currentColor 着色，改为内联 SVG 后需保持同样效果。
 * @param {string} value
 * @returns {string}
 */
function normalizeSvgPaint(value) {
    const trimmed = value.trim();
    if (trimmed === 'none' || trimmed === 'currentColor' || trimmed.startsWith('url(')) return trimmed;
    return 'currentColor';
}

/**
 * 读取图标 SVG 并转为 <symbol>，供单文件中的 <svg><use> 引用。
 * @param {string} name
 * @returns {string}
 */
function buildIconSymbol(name) {
    const svg = readStatic(`img/icons/${name}.svg`).trim();
    const rootMatch = svg.match(/^<svg\b([^>]*)>([\s\S]*)<\/svg>$/);
    if (!rootMatch) throw new Error(`图标 ${name}.svg 根节点格式异常`);
    const rootAttrs = rootMatch[1];
    const viewBox = rootAttrs.match(/\bviewBox="([^"]+)"/);
    if (!viewBox) throw new Error(`图标 ${name}.svg 缺少 viewBox`);
    const skipAttrs = new Set(['xmlns', 'viewBox', 'width', 'height', 'id', 'class', 'version']);
    const presentation = [...rootAttrs.matchAll(/([\w:.-]+)="([^"]*)"/g)]
        .filter(match => !skipAttrs.has(match[1]))
        .map(match => {
            const attr = match[1];
            const value = match[2];
            const normalized = (attr === 'fill' || attr === 'stroke') ? normalizeSvgPaint(value) : value;
            return `${attr}="${normalized}"`;
        })
        .join(' ');
    const inner = rootMatch[2].replace(/\b(fill|stroke)="([^"]*)"/g, (match, attr, value) =>
        `${attr}="${normalizeSvgPaint(value)}"`);
    return `<symbol id="iot-icon-${name}" viewBox="${viewBox[1]}"${presentation ? ' ' + presentation : ''}>${inner}</symbol>`;
}

const iconSprite = '<svg id="inline-icon-sprite" xmlns="http://www.w3.org/2000/svg" width="0" height="0" '
    + 'aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden">'
    + iconNames.map(buildIconSymbol).join('')
    + '</svg>';

/**
 * 从空 span 的属性中解析图标名。
 * @param {string} attrs
 * @returns {string|null}
 */
function getIconNameFromAttrs(attrs) {
    const classMatch = attrs.match(/\bclass="([^"]*)"/);
    if (!classMatch) return null;
    const classes = classMatch[1].split(/\s+/).filter(Boolean);
    if (!classes.includes('icon')) return null;
    const iconClass = classes.find(cls => cls.startsWith('icon-'));
    return iconClass ? iconClass.slice(5) : null;
}

let staticIconCount = 0;
html = html.replace(/<span\b([^>]*)>\s*<\/span>/g, (match, attrs) => {
    const name = getIconNameFromAttrs(attrs);
    if (!name) return match;
    // icon-theme 由 theme-dark.svg / theme-light.svg 两个文件按主题切换
    if (name !== 'theme' && !iconNameSet.has(name)) throw new Error(`未找到内联图标：${name}.svg`);
    const inner = name === 'theme'
        ? '<use class="icon-theme-dark-use" href="#iot-icon-theme-dark"></use>'
            + '<use class="icon-theme-light-use" href="#iot-icon-theme-light"></use>'
        : `<use href="#iot-icon-${name}"></use>`;
    const focusable = /\bfocusable\s*=/.test(attrs) ? '' : ' focusable="false"';
    staticIconCount += 1;
    return `<svg${attrs}${focusable}>${inner}</svg>`;
});
if (staticIconCount === 0) throw new Error('未找到可内联的静态图标');
if (/<span\b[^>]*\bclass="[^"]*\bicon\b[^"]*"[^>]*>\s*<\/span>/.test(html)) {
    throw new Error('仍有未转换为内联 SVG 的静态图标');
}

const bodyAnchor = '<body>';
if (!html.includes(bodyAnchor)) throw new Error('index.html 中未找到 <body> 锚点');
html = html.replace(bodyAnchor, () => `${bodyAnchor}\n${iconSprite}`);

/**
 * 给 SVG 根节点补充属性；调用方需确保不与原属性冲突。
 * @param {string} svg
 * @param {string} attributes
 * @returns {string}
 */
function addSvgRootAttributes(svg, attributes) {
    if (!/^<svg\b/.test(svg)) throw new Error('SVG 根节点格式异常');
    return svg.replace(/^<svg\b/, `<svg ${attributes}`);
}

const emptyArtSvg = addSvgRootAttributes(
    readStatic('img/icons/placeholder.svg').trim(),
    'class="empty-art" aria-hidden="true" focusable="false"'
);
const emptyArtPattern = /<img\b[^>]*\bclass="[^"]*\bempty-art\b[^"]*"[^>]*>/;
if (!emptyArtPattern.test(html)) throw new Error('未找到空状态插画，无法内联 SVG');
html = html.replace(emptyArtPattern, () => emptyArtSvg);

const brokenAssetSvg = addSvgRootAttributes(
    readStatic('img/icons/image-broken.svg').trim(),
    'id="image-broken-asset" aria-hidden="true" focusable="false" hidden'
);
const brokenAssetPattern = /<img\b[^>]*\bid="image-broken-asset"[^>]*>/;
if (!brokenAssetPattern.test(html)) throw new Error('未找到图片加载失败占位资源，无法内联 SVG');
html = html.replace(brokenAssetPattern, () => brokenAssetSvg);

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

/** 把 CSS 中指向 ../img/ 的 url() 内联为 data URI（URL 编码，体积小于 base64）。
 *  项目图标已改为内联 SVG，先移除 CSS mask 的图标 URL，避免再生成图标 data URI；
 *  其他图片引用保留零请求能力，保证 file:// 可用。 */
function inlineCssAssets(css) {
    const withoutIconUrls = css.replace(
        /--icon:\s*url\((['"]?)\.\.\/img\/icons\/[^)'"]+\.svg\1\)/g,
        '--icon:none'
    );
    return withoutIconUrls.replace(/url\((['"]?)\.\.\/img\/([^)'"?]+)\1\)/g, (match, quote, rel) => {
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

// ---- 3. 内联 CSS（项目图标已移除，其余图片引用转为 data URI） ----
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

// 顶栏品牌徽标改为内联 SVG：单文件下不依赖外部 favicon.svg，
// 也不必再复制一份体积更大的 URL 编码 favicon data URI。
const brandViewBoxMatch = faviconSvg.match(/\bviewBox="([^"]+)"/);
const brandViewBox = brandViewBoxMatch ? brandViewBoxMatch[1] : '0 0 1024 1024';
const brandSvg = faviconSvg.replace(
    /^<svg\b[^>]*>/,
    `<svg class="brand-logo" xmlns="http://www.w3.org/2000/svg" width="30" height="30" `
        + `viewBox="${brandViewBox}" aria-hidden="true" focusable="false">`
);
if (!brandSvg.startsWith('<svg class="brand-logo"')) {
    console.error('[single] favicon.svg 根节点格式异常，无法生成内联品牌图标');
    process.exit(1);
}
const brandImgPattern = /<img\b[^>]*\bclass="[^"]*\bbrand-logo\b[^"]*"[^>]*>/;
if (!brandImgPattern.test(html)) {
    console.error('[single] 未找到顶栏品牌图标，无法替换为内联 SVG');
    process.exit(1);
}
html = html.replace(brandImgPattern, () => brandSvg);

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

// ---- 8. 内联图标的样式适配 ----
// 静态图标已替换为 <svg><use>，动态图标由 getIconHtml() 生成同样的结构。
// 该样式放在所有内联 CSS 之后，覆盖原有的 CSS mask 图标规则。
const inlineIconCss = [
    '<style id="single-icon-style">',
    '.icon{background-color:transparent;-webkit-mask-image:none;mask-image:none}',
    '.icon-theme .icon-theme-light-use{display:none}',
    ':root[data-theme="dark"] .icon-theme .icon-theme-dark-use{display:none}',
    ':root[data-theme="dark"] .icon-theme .icon-theme-light-use{display:inline}',
    '@media (prefers-color-scheme:dark){',
    ':root:not([data-theme="light"]) .icon-theme .icon-theme-dark-use{display:none}',
    ':root:not([data-theme="light"]) .icon-theme .icon-theme-light-use{display:inline}',
    '}',
    '</style>'
].join('');
if (!html.includes('</head>')) throw new Error('单文件 HTML 缺少 </head>');
html = html.replace('</head>', () => inlineIconCss + '</head>');

// ---- 9. 在单文件中保留可读的 favicon 许可标注 ----
// HTML 压缩会删除普通注释，因此在内联 favicon 的 <link> 前补回许可声明；
// 嵌入的 SVG 自身也带有同样的 CC BY-NC-SA 4.0 <metadata>。
const faviconNotice = '<!-- Favicon: CC BY-NC-SA 4.0 | https://creativecommons.org/licenses/by-nc-sa/4.0/ | Copyright © 2026-present cnpxs1 -->';
const faviconLinkAnchor = '<link rel="icon"';
if (!html.includes(faviconLinkAnchor)) {
    console.error('[single] 压缩后未找到 favicon 链接，无法写入许可标注');
    process.exit(1);
}
html = html.replace(faviconLinkAnchor, () => faviconNotice + faviconLinkAnchor);

// ---- 10. 残留检查 ----
const leftovers = [...html.matchAll(/(?:src|href)="((?:js|css|i18n|assets)\/[^"]+)"/g)]
    .map(m => m[1]);
if (leftovers.length > 0) {
    console.warn('[single] 仍存在未内联的本地资源引用：' + leftovers.join(', '));
}

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT_FILE, html, 'utf8');

const sizeKb = (fs.statSync(OUT_FILE).size / 1024).toFixed(1);
console.log(`[single] 单文件构建完成：${path.relative(ROOT, OUT_FILE)}（${sizeKb} KB）`);
