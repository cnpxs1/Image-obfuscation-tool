// 完整构建入口：解析 --langs 参数，并让所有子阶段使用同一份语言选择
// 用法：pnpm build（默认全部内置语言）
//       pnpm build --langs zh-CN,en-US
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import {
    ROOT,
    parseLanguageArgs,
    resolveLanguageSelection,
} from './i18n-build.mjs';

let languageIds;
try {
    const cliSelection = parseLanguageArgs(process.argv.slice(2));
    const rawSelection = cliSelection !== null ? cliSelection : process.env.BUILD_LANGS;
    languageIds = resolveLanguageSelection(rawSelection, ROOT);
} catch (error) {
    console.error('[build] ' + error.message);
    process.exit(1);
}
const childEnv = { ...process.env, BUILD_LANGS: languageIds.join(',') };

function runNode(label, scriptPath, args = []) {
    const result = spawnSync(process.execPath, [scriptPath, ...args], {
        cwd: ROOT,
        env: childEnv,
        stdio: 'inherit',
    });
    if (result.error) {
        console.error(`[build] 启动 ${label} 失败：${result.error.message}`);
        process.exit(1);
    }
    if (result.status !== 0) process.exit(result.status ?? 1);
}

console.log('[build] 内置语言：' + languageIds.join(', '));
runNode('Vite 静态构建', path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), ['build']);
runNode('单文件构建', path.join(ROOT, 'scripts', 'build-single.mjs'));
runNode('静态站点压缩', path.join(ROOT, 'scripts', 'zip-static.mjs'));
