// 由 i18n/*.json 生成 js/i18n/builtin-langs.js（file:// 与单文件构建的内嵌快照）
// 用法：node scripts/gen-builtin-langs.mjs（pnpm build 前自动执行）
// 这里始终生成全部内置语言；具体构建产物中的语言筛选由 vite.config.js 按 BUILD_LANGS 处理
import fs from 'node:fs';
import path from 'node:path';
import {
    ROOT,
    buildBuiltinLangsSource,
    discoverBuiltinLanguages,
} from './i18n-build.mjs';

const languages = discoverBuiltinLanguages(ROOT);
const ids = languages.map(language => language.id);
const source = buildBuiltinLangsSource(ids, { root: ROOT });
const dest = path.join(ROOT, 'js', 'i18n', 'builtin-langs.js');

fs.writeFileSync(dest, source, 'utf8');
console.log(
    'builtin-langs.js written:',
    fs.statSync(dest).size,
    'bytes (' + ids.length + ' languages: ' + ids.join(', ') + ')'
);
