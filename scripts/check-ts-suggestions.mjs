// 检查 TypeScript Language Service 的 suggestion diagnostics（如 TS7044）
// `tsc --noEmit` 不会输出这类提示，但 WebStorm 的问题面板会把它们显示为弱警告。
// 用法：node scripts/check-ts-suggestions.mjs（由 pnpm typecheck 在 tsc 之后调用）
import ts from 'typescript';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = path.join(ROOT, 'tsconfig.json');

const config = ts.readConfigFile(CONFIG_PATH, ts.sys.readFile);
if (config.error) {
    throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
}
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, ROOT, undefined, CONFIG_PATH);
if (parsed.errors.length > 0) {
    throw new Error(parsed.errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n'));
}

const host = {
    getScriptFileNames: () => parsed.fileNames,
    getScriptVersion: () => '0',
    getScriptSnapshot: file => {
        const text = ts.sys.readFile(file);
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
    getCurrentDirectory: () => ROOT,
    getCompilationSettings: () => parsed.options,
    getDefaultLibFileName: options => ts.getDefaultLibFilePath(options),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
};
const service = ts.createLanguageService(host, ts.createDocumentRegistry());

const problems = [];
for (const file of parsed.fileNames) {
    if (!file.endsWith('.js') && !file.endsWith('.mjs')) continue;
    for (const diagnostic of service.getSuggestionDiagnostics(file)) {
        const position = diagnostic.file && diagnostic.start !== undefined
            ? diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start)
            : null;
        problems.push({
            file: path.relative(ROOT, file).replace(/\\/g, '/'),
            line: position ? position.line + 1 : 0,
            column: position ? position.character + 1 : 0,
            code: diagnostic.code,
            message: ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '),
        });
    }
}

if (problems.length > 0) {
    for (const problem of problems) {
        console.error(`${problem.file}:${problem.line}:${problem.column} TS${problem.code} ${problem.message}`);
    }
    console.error(`\nTypeScript suggestion diagnostics: ${problems.length} 个（请补全对应的 JSDoc 类型）`);
    process.exit(1);
}
console.log('TypeScript suggestion diagnostics: 0');
