// 构建期内置语言选择、校验与快照生成
// 供 scripts/build.mjs、scripts/gen-builtin-langs.mjs 与 vite.config.js 共用
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TEMPLATE_FILE = 'template.json';

const PREFERRED_ORDER = ['zh-CN', 'en-US'];

function getPreferredRank(id) {
    const index = PREFERRED_ORDER.indexOf(id);
    return index === -1 ? PREFERRED_ORDER.length : index;
}

/** 枚举 i18n 目录下可构建的内置语言（不含 template.json） */
export function discoverBuiltinLanguages(root = ROOT) {
    const dir = path.join(root, 'i18n');
    const entries = fs.readdirSync(dir, { withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name.endsWith('.json') && entry.name !== TEMPLATE_FILE)
        .map(entry => ({ id: entry.name.slice(0, -5), file: entry.name }))
        .sort((a, b) => getPreferredRank(a.id) - getPreferredRank(b.id) || a.id.localeCompare(b.id, 'en'));
    if (entries.length === 0) throw new Error('i18n/ 目录中没有可用的内置语言文件');

    return entries.map(({ id, file }) => {
        const fullPath = path.join(dir, file);
        const text = String(fs.readFileSync(fullPath, 'utf8'));
        let data;
        try {
            data = JSON.parse(text);
        } catch (error) {
            throw new Error(`i18n/${file} 不是有效的 JSON：${error.message}`);
        }
        const meta = data && typeof data.meta === 'object' && !Array.isArray(data.meta) ? data.meta : {};
        const name = typeof meta.name === 'string' ? meta.name.trim() : '';
        const metaId = typeof meta.id === 'string' ? meta.id.trim() : '';
        if (!name) throw new Error(`i18n/${file} 缺少有效的 meta.name`);
        if (metaId && metaId !== id) {
            throw new Error(`i18n/${file} 的 meta.id 必须与文件名一致（当前为 ${metaId}）`);
        }
        return {
            id,
            file,
            name,
            lang: typeof meta.lang === 'string' ? meta.lang.trim() : id,
            author: typeof meta.author === 'string' ? meta.author : '',
            text,
        };
    });
}

/**
 * 解析构建语言参数
 * 支持 --langs zh-CN,en-US、--langs zh-CN en-US、--langs=zh-CN 以及 --lang 别名
 * 未提供参数时返回 null，由 resolveLanguageSelection 回退到全部语言
 */
export function parseLanguageArgs(argv) {
    let raw = null;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--') continue;
        if (arg === '--langs' || arg === '--lang') {
            const values = [];
            while (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
                values.push(argv[++i]);
            }
            if (values.length === 0) {
                throw new Error(`参数 ${arg} 缺少语言列表，例如 --langs zh-CN,en-US`);
            }
            raw = (raw === null ? '' : raw + ',') + values.join(',');
            continue;
        }
        if (arg.startsWith('--langs=') || arg.startsWith('--lang=')) {
            const value = arg.slice(arg.indexOf('=') + 1).trim();
            if (!value) throw new Error('参数 --langs 不能为空，例如 --langs zh-CN,en-US');
            raw = (raw === null ? '' : raw + ',') + value;
            continue;
        }
        throw new Error(`未知构建参数：${arg}。可用参数：--langs <语言列表>`);
    }
    return raw;
}

/** 将参数解析为实际内置语言 ID；空值、all 或 null 表示全部语言 */
export function resolveLanguageSelection(rawValue, root = ROOT) {
    const languages = discoverBuiltinLanguages(root);
    const allIds = languages.map(language => language.id);
    if (rawValue === null || rawValue === undefined) return allIds;

    const raw = String(rawValue).trim();
    if (!raw) return allIds;
    const tokens = raw.split(/[\s,，]+/).filter(Boolean);
    if (tokens.length === 1 && tokens[0].toLowerCase() === 'all') return allIds;

    const lookup = new Map(languages.map(language => [language.id.toLowerCase(), language.id]));
    const selected = [];
    for (const token of tokens) {
        const id = lookup.get(token.toLowerCase());
        if (!id) {
            throw new Error(`未找到内置语言 "${token}"。可选语言：${allIds.join('、') || '无'}`);
        }
        if (!selected.includes(id)) selected.push(id);
    }
    if (selected.length === 0) return allIds;
    return selected;
}

/** 生成 js/i18n/builtin-langs.js 的内容（raw string 快照，兼容 file:// 与单文件） */
export function buildBuiltinLangsSource(ids, { root = ROOT } = {}) {
    const languages = discoverBuiltinLanguages(root);
    const byId = new Map(languages.map(language => [language.id, language]));
    const out = [];

    out.push('// 图片混淆工具 — 内置语言 JSON 快照（自动生成，勿手改）');
    out.push('// ============================================================');
    out.push('// 由 i18n/*.json 中选定的内置语言生成，本次包含：' + ids.join(', '));
    out.push('// 仅用于 file:// 与单文件构建等无法 fetch 的场景兜底；');
    out.push('// 修改 i18n/*.json 后，请重新生成本文件（node scripts/gen-builtin-langs.mjs）。');
    out.push('// ============================================================');
    out.push('');
    out.push('const BUILTIN_LANGS_JSON = {');

    for (const id of ids) {
        const language = byId.get(id);
        if (!language) throw new Error(`无法生成内置语言快照：缺少 i18n/${id}.json`);
        const text = language.text;
        if (text.indexOf('`') !== -1 || text.indexOf('${') !== -1) {
            throw new Error(`${id}.json 包含反引号或 \${，无法嵌入模板字符串`);
        }
        out.push('    ' + JSON.stringify(id) + ': String.raw`' + text + '`,');
    }

    out.push('};');
    out.push('');
    out.push('// 供 js/i18n/i18n.js 使用（全局作用域）');
    return out.join('\n');
}
