// 将 Tauri 构建出的 Windows 可执行文件与可编辑的 web/ 目录组装为便携式 ZIP 包与同名解压目录
// 用法：node scripts/package-windows.mjs（由 pnpm windows:build 在 Tauri 构建后调用）
// 包根目录包含重命名后的 EXE、7z.dll、web/、原样包含的 README.md 与许可证；无需安装即可运行。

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
    throw new Error(`未找到 Windows 可执行文件：${sourceExe}，请先运行 pnpm windows:build`);
}
const sevenZipDll = path.join(ROOT, 'src-tauri', 'resources', '7zip', '7z.dll');
const sevenZipLicense = path.join(ROOT, 'src-tauri', 'resources', '7zip', 'License.txt');
for (const required of [sevenZipDll, sevenZipLicense]) {
    if (!fs.existsSync(required) || fs.statSync(required).size === 0) {
        throw new Error(`7-Zip 运行资源缺失：${path.relative(ROOT, required)}`);
    }
}
const sourceWeb = path.join(ROOT, 'dist', 'static');
const requiredWebFiles = ['index.html', 'js/app.js', 'js/platform/windows/bridge.js'];
for (const required of requiredWebFiles) {
    const file = path.join(sourceWeb, required);
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
        throw new Error(`外置 Web 缺少必要文件：${path.relative(ROOT, file)}，请先运行 pnpm build:static`);
    }
}

const archiveName = `${packageJson.name}_${version}_x64-portable.zip`;
const extractName = archiveName.replace(/\.zip$/, '');
const outputDirectory = path.join(ROOT, 'dist', 'windows');
const outputPath = path.join(outputDirectory, archiveName);
const temporaryPath = outputPath + '.tmp';
const extractDirectory = path.join(outputDirectory, extractName);
const temporaryExtractDirectory = extractDirectory + '.tmp';

const sourceReadme = path.join(ROOT, 'README.md');
if (!fs.existsSync(sourceReadme) || fs.statSync(sourceReadme).size === 0) {
    throw new Error('项目 README.md 缺失或为空');
}

/** @type {Record<string, [Uint8Array, { level: 9 }]>} */
const entries = {};
entries[`${productName}.exe`] = [new Uint8Array(fs.readFileSync(sourceExe)), { level: 9 }];
entries['7z.dll'] = [new Uint8Array(fs.readFileSync(sevenZipDll)), { level: 9 }];
entries['7-Zip-LICENSE.txt'] = [new Uint8Array(fs.readFileSync(sevenZipLicense)), { level: 9 }];
entries['README.md'] = [new Uint8Array(fs.readFileSync(sourceReadme)), { level: 9 }];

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

    // 先在临时目录准备完整解压副本，再整体替换旧目录，避免上次构建的旧文件残留。
    fs.rmSync(temporaryExtractDirectory, { recursive: true, force: true });
    fs.mkdirSync(temporaryExtractDirectory, { recursive: true });
    for (const [relativePath, [data]] of Object.entries(entries)) {
        const segments = relativePath.split('/');
        if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
            throw new Error(`无效的包内路径：${relativePath}`);
        }
        const destination = path.join(temporaryExtractDirectory, ...segments);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.writeFileSync(destination, data);
    }
    try {
        fs.rmSync(extractDirectory, { recursive: true, force: true });
        fs.renameSync(temporaryExtractDirectory, extractDirectory);
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`无法更新解压目录 ${path.relative(ROOT, extractDirectory)}（请先关闭正在运行的便携版程序）：${reason}`);
    }

    fs.rmSync(outputPath, { force: true });
    fs.renameSync(temporaryPath, outputPath);

    const sha256 = createHash('sha256').update(archive).digest('hex');
    console.log(`[windows-package] 已生成 ${path.relative(ROOT, outputPath)}（${(archive.byteLength / 1024 / 1024).toFixed(2)} MiB）`);
    console.log(`[windows-package] 已生成解压目录 ${path.relative(ROOT, extractDirectory)}（${Object.keys(entries).length} 个文件）`);
    console.log(`[windows-package] 包内条目：${Object.keys(entries).length} 个（含 ${webFiles.length} 个 web/ 文件）`);
    console.log(`[windows-package] SHA-256：${sha256}`);
} finally {
    fs.rmSync(temporaryPath, { force: true });
    fs.rmSync(temporaryExtractDirectory, { recursive: true, force: true });
}
