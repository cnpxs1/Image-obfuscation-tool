// 将 Tauri 构建出的 Windows 可执行文件与可编辑的 web/ 目录组装为便携式 ZIP 包
// 用法：node scripts/package-desktop.mjs（由 pnpm desktop:build 在 Tauri 构建后调用）
// 包根目录包含重命名后的 EXE、7z.dll、web/、README.txt 与许可证；无需安装即可运行。

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const tauriConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const cargoToml = fs.readFileSync(path.join(ROOT, 'src-tauri', 'Cargo.toml'), 'utf8');
const cargoName = cargoToml.match(/^name\s*=\s*"([^"]+)"/m)?.[1];
const version = packageJson.version;
const productName = tauriConfig.productName;

if (!cargoName) throw new Error('无法从 src-tauri/Cargo.toml 读取包名');
if (!productName) throw new Error('无法从 src-tauri/tauri.conf.json 读取 productName');
if (tauriConfig.version !== version) {
    throw new Error(`版本不一致：tauri.conf.json=${tauriConfig.version}，package.json=${version}`);
}

const sourceExe = path.join(ROOT, 'src-tauri', 'target', 'release', `${cargoName}.exe`);
if (!fs.existsSync(sourceExe)) {
    throw new Error(`未找到桌面可执行文件：${sourceExe}，请先运行 pnpm tauri build --no-bundle`);
}
const sevenZipDll = path.join(ROOT, 'src-tauri', 'resources', '7zip', '7z.dll');
const sevenZipLicense = path.join(ROOT, 'src-tauri', 'resources', '7zip', 'License.txt');
for (const required of [sevenZipDll, sevenZipLicense]) {
    if (!fs.existsSync(required) || fs.statSync(required).size === 0) {
        throw new Error(`7-Zip 运行资源缺失：${path.relative(ROOT, required)}`);
    }
}
const sourceWeb = path.join(ROOT, 'dist', 'static');
const requiredWebFiles = ['index.html', 'js/app.js', 'js/desktop/bridge.js'];
for (const required of requiredWebFiles) {
    const file = path.join(sourceWeb, required);
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
        throw new Error(`外置 Web 缺少必要文件：${path.relative(ROOT, file)}，请先运行 pnpm build:static`);
    }
}

const archiveName = `${packageJson.name}_${version}_x64-portable.zip`;
const outputDirectory = path.join(ROOT, 'dist', 'desktop');
const outputPath = path.join(outputDirectory, archiveName);
const temporaryPath = outputPath + '.tmp';

const readme = [
    '图片混淆工具 — Windows x64 便携版',
    `版本：${version}`,
    '',
    '运行方式',
    '1. 将整个压缩包解压到任意可写目录，不要直接在压缩包预览窗口中运行。',
    `2. 双击根目录的“${productName}.exe”启动。`,
    '3. 需要 Microsoft Edge WebView2 Runtime；Windows 10/11 通常已预装，缺失时请安装 Microsoft 官方 WebView2 Runtime。',
    '',
    '文件说明',
    `- ${productName}.exe：Windows x64 桌面程序，无需安装。`,
    '- 7z.dll：完整的 7-Zip 归档引擎（x64），用于流式解压压缩包和写出导出 ZIP，不能删除或移动到其他目录。',
    '- 7-Zip-LICENSE.txt：7-Zip 的许可证与归属说明。',
    '- web/：完整的外置网页资源。启动时动态读取同目录 web/，可替换为兼容的新版静态站点。',
    '- README.txt：本说明。',
    '- LICENSE：项目代码的 MIT 许可证。',
    '- FAVICON-LICENSE.md、CC-BY-NC-SA-4.0-LICENSE：项目图标素材的许可证与协议全文。',
    '',
    '桌面端行为',
    '- EXE 不内嵌网页；必须与 web 文件夹和 7z.dll 放在同一目录。web 文件夹缺失或缺少必要入口文件时会直接报错退出，不使用内嵌回退。',
    '- 更新 Web 时请替换整个 web 文件夹（内容来自 pnpm build:static 的 dist/static），然后重启程序。',
    '- web 中的文件可被直接查看和修改。请只使用可信网页资源：替换网页后，其中的脚本拥有与桌面程序相同的本机文件访问能力。',
    '- 普通图片只引用原文件路径，不把原图写入浏览器缓存或临时目录。导入后会把原图字节预取到上限 192 MB 的内存并校验文件大小与修改时间；原文件被修改、移动或删除时会丢弃快照并重新读取或提示不可用。',
    '- 压缩包由 7z.dll 解压到 EXE 同级的 .cache 文件夹；删除图片时清理对应解压文件。',
    '- 支持 7-Zip 能直接读取的常见归档（如 ZIP、7Z、RAR、TAR、CAB、ISO），提取其中直接包含的 PNG、JPEG、GIF、BMP、WebP 图片；不递归解压归档内再次打包的归档，暂不支持带密码的归档。',
    '- 桌面端“打包下载”会先把转码后的图片写入 EXE 同级的 .cache 会话目录，再由 7z.dll 写出 ZIP；网页端仍使用 fflate。',
    '- 会话图片记录、原图引用、处理结果、缩略图、导出暂存和删除清理由 Rust 后端统一管理；处理结果和缩略图先进入上限 256 MB 的内存 LRU，批处理和导出结束后按最新版本合并写回 EXE 同级的 .cache\\session-* 目录，超过上限时后台写回并淘汰已落盘条目，未写回的结果不会被淘汰。',
    '- 桌面端启动仅监听 127.0.0.1 的只读本机媒体服务，使用每次启动随机生成的令牌，仅按会话图片 ID 提供原图或派生缓存，不接受文件路径或写操作，也不监听局域网或公网。',
    '- 正常关闭应用会清空本次会话的 .cache 目录；导出完成或取消也会清理本次导出暂存。',
    '- 异常退出遗留的会话缓存会在后续启动时清理超过 24 小时的部分。请确保程序所在目录可写；首次运行会在该目录创建 .cache、.webview2 与 config.json。',
    '- 原文件被移动或删除后会提示不可用，应用不会写回原文件。',
    '- 图片和压缩包的导入、拖放以及图片导出使用 Windows 原生对话框。',
    '- 清除配置、删除或替换自定义语言等确认操作使用 Windows 原生警告确认框，确认后才会执行。',
    '- 桌面端隐藏网页顶栏的品牌区域并屏蔽右键菜单；许可证等外部 http/https 链接使用系统默认浏览器打开。主题切换会同步原生标题栏颜色，桌面主界面使用 Windows UI 字体；日志保持网页端的 12px 等宽字体，并显式配置中文字体回退，避免中文落到 NSimSun。',
    '- 界面设置与自定义语言以 JSON 保存到 EXE 同级的 config.json，设置变更会立即写入；清除配置会等待写入完成后再刷新。WebView2 运行数据目录为 EXE 同级的 .webview2。应用不再把会话缓存或设置写到 %LOCALAPPDATA%。',
    '',
    '许可证说明',
    '- 项目代码采用 MIT 许可证，详见 LICENSE。',
    '- 根目录 favicon.svg 与 img/icons/favicon/ 下的图标及 PWA 素材采用 CC BY-NC-SA 4.0，详见 FAVICON-LICENSE.md 与 CC-BY-NC-SA-4.0-LICENSE。',
    '- 7z.dll 由 Igor Pavlov 开发，采用 GNU LGPL（部分代码含 unRAR 限制或 BSD 许可证），详见 7-Zip-LICENSE.txt 与 https://www.7-zip.org/。',
    '- 第三方库的许可证随 web/ 一并分发，见 web/assets/viewerjs/LICENSE、web/assets/fflate/LICENSE、web/assets/pickr/LICENSE。',
    '',
    '项目地址：https://github.com/cnpxs1/Image-obfuscation-tool',
    '',
].join('\r\n');

/** @type {Record<string, [Uint8Array, { level: 9 }]>} */
const entries = {};
entries[`${productName}.exe`] = [new Uint8Array(fs.readFileSync(sourceExe)), { level: 9 }];
entries['7z.dll'] = [new Uint8Array(fs.readFileSync(sevenZipDll)), { level: 9 }];
entries['7-Zip-LICENSE.txt'] = [new Uint8Array(fs.readFileSync(sevenZipLicense)), { level: 9 }];
entries['README.txt'] = [new TextEncoder().encode(readme), { level: 9 }];

/**
 * @param {string} directory
 * @returns {string[]}
 */
function collectWebFiles(directory) {
    const files = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            files.push(...collectWebFiles(fullPath));
        } else if (entry.isFile()) {
            files.push(fullPath);
        } else {
            throw new Error(`web 目录包含不支持的文件类型：${fullPath}`);
        }
    }
    return files;
}

const webFiles = collectWebFiles(sourceWeb);
for (const file of webFiles) {
    const relative = path.relative(sourceWeb, file).split(path.sep).join('/');
    entries[`web/${relative}`] = [new Uint8Array(fs.readFileSync(file)), { level: 9 }];
}

const licenseFiles = [
    ['LICENSE', 'LICENSE'],
    ['FAVICON-LICENSE.md', 'FAVICON-LICENSE.md'],
    ['CC-BY-NC-SA-4.0-LICENSE', 'CC-BY-NC-SA-4.0-LICENSE'],
];
for (const [sourceRelative, archiveRelative] of licenseFiles) {
    const source = path.join(ROOT, sourceRelative);
    if (!fs.existsSync(source)) {
        throw new Error(`项目许可证文件缺失：${sourceRelative}`);
    }
    entries[archiveRelative] = [new Uint8Array(fs.readFileSync(source)), { level: 9 }];
}

fs.mkdirSync(outputDirectory, { recursive: true });
try {
    const archive = zipSync(entries, { level: 9 });
    fs.writeFileSync(temporaryPath, archive);
    fs.rmSync(outputPath, { force: true });
    fs.renameSync(temporaryPath, outputPath);

    const sha256 = createHash('sha256').update(archive).digest('hex');
    console.log(`[desktop-package] 已生成 ${path.relative(ROOT, outputPath)}（${(archive.byteLength / 1024 / 1024).toFixed(2)} MiB）`);
    console.log(`[desktop-package] 包内条目：${Object.keys(entries).length} 个（含 ${webFiles.length} 个 web/ 文件）`);
    console.log(`[desktop-package] SHA-256：${sha256}`);
} finally {
    fs.rmSync(temporaryPath, { force: true });
}
