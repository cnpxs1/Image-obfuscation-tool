// 使用本机 7-Zip 将多文件静态站点（dist/static）压缩为 zip 与 7z（-mx=9）
// 压缩包根目录包含站点文件和本地预览服务器 server.py；server.py 不会复制到 dist/static
// 用法：node scripts/zip-static.mjs（由 pnpm build 自动调用）
// 可通过环境变量 SEVEN_ZIP 指定 7z.exe 路径
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATIC_DIR = path.join(ROOT, 'dist/static');
const OUT_DIR = path.join(ROOT, 'dist');
const SERVER_FILE = path.join(ROOT, 'server.py');
// 相对 STATIC_DIR 传入 7-Zip：7-Zip 会去掉上级目录前缀，把 server.py 放在压缩包根目录
const SERVER_ENTRY = path.relative(STATIC_DIR, SERVER_FILE);

// zip 兼容性最好，7z 体积更小，两份都产出供分发时选择；
// 文件名带项目名，避免下载后一堆 index.zip 分不清
const PKG_NAME = JSON.parse(String(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))).name;
const ARCHIVE_BASE = `${PKG_NAME}-static`;
const ARCHIVES = [
    { format: 'zip', file: `${ARCHIVE_BASE}.zip` },
    { format: '7z', file: `${ARCHIVE_BASE}.7z` },
];

const CANDIDATES = [
    process.env.SEVEN_ZIP,
    'D:\\Software\\7-Zip\\7z.exe',
    'C:\\Program Files\\7-Zip\\7z.exe',
    'C:\\Program Files (x86)\\7-Zip\\7z.exe',
    '7z',
    '7za',
].filter(Boolean);

function findSevenZip() {
    for (const candidate of CANDIDATES) {
        if (candidate === '7z' || candidate === '7za') {
            try {
                execFileSync(candidate, ['--help'], { stdio: 'ignore' });
                return candidate;
            } catch (e) { /* 继续尝试下一个 */ }
        } else if (fs.existsSync(candidate)) {
            return candidate;
        }
    }
    throw new Error('未找到 7-Zip，请安装 7-Zip 或设置环境变量 SEVEN_ZIP 指向 7z.exe');
}

if (!fs.existsSync(path.join(STATIC_DIR, 'index.html'))) {
    console.error('[zip] 未找到 dist/static/index.html，请先运行 pnpm build:static');
    process.exit(1);
}
if (!fs.existsSync(SERVER_FILE)) {
    console.error('[zip] 未找到 server.py，无法生成压缩包');
    process.exit(1);
}

const sevenZip = findSevenZip();
fs.mkdirSync(OUT_DIR, { recursive: true });

for (const { format, file } of ARCHIVES) {
    const target = path.join(OUT_DIR, file);
    fs.rmSync(target, { force: true });
    // -mx=9 为最高压缩等级；zip 用 deflate，7z 用 LZMA2。
    // 在 dist/static 内打包 "."，并把根目录的 server.py 一并放到包根目录，解压后可直接本地预览
    execFileSync(sevenZip, ['a', `-t${format}`, '-mx=9', path.join('..', file), '.', SERVER_ENTRY], {
        cwd: STATIC_DIR,
        stdio: 'inherit',
    });
    const sizeKb = (fs.statSync(target).size / 1024).toFixed(1);
    console.log(`[zip] 已生成 ${path.relative(ROOT, target)}（${sizeKb} KB，-mx=9）`);
}
