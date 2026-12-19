import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { ConfigError, loadConfig, localesOf } from './config.js';
import { applyEdits, EditError } from './edit.js';
import { readMessages } from './messages.js';
import { findRoutes, Graph } from './pages.js';
import { findUsages, KeyIndex, topLevel } from './usages.js';
/** Keeps the parsed program between scans, so a re-scan only re-reads changed files. */
export class Scanner {
    root;
    program;
    messages;
    cache = new Map();
    constructor(root) {
        this.root = root;
    }
    scan() {
        const config = loadConfig(this.root);
        const program = this.load(config);
        const checker = program.getTypeChecker();
        const messages = readMessages(this.root, config, program);
        this.messages = messages;
        const include = includeDirs(this.root, config);
        const files = program
            .getSourceFiles()
            .filter((f) => !f.isDeclarationFile &&
            !f.fileName.includes('/node_modules/') &&
            !messages.files.has(f.fileName) &&
            include.some((d) => f.fileName.startsWith(d + path.sep)))
            .sort((a, b) => (a.fileName < b.fileName ? -1 : 1));
        const index = new KeyIndex(messages);
        const { usages, unresolved } = findUsages(this.root, config, files, checker, messages, index);
        const pages = this.pages(config, files, checker, messages, usages);
        return {
            name: config.name ?? path.basename(this.root),
            sourceLocale: config.sourceLocale,
            locales: localesOf(config),
            entries: entries(config, messages, usages, pages),
            usages: usages.map(({ node: _, ...u }) => u),
            pages,
            unresolved,
        };
    }
    /** Writes new texts into the translation files. Returns the files it changed. */
    edit(key, edits) {
        if (!this.messages)
            throw new EditError('No scan yet.');
        return applyEdits(this.messages.spans, key, edits);
    }
    load(config) {
        const file = path.resolve(this.root, config.tsconfig ?? 'tsconfig.json');
        if (!fs.existsSync(file))
            throw new ConfigError(`tsconfig not found: ${file}`);
        const parsed = ts.getParsedCommandLineOfConfigFile(file, { noEmit: true }, {
            ...ts.sys,
            onUnRecoverableConfigFileDiagnostic: (d) => {
                throw new ConfigError(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
            },
        });
        const host = ts.createCompilerHost(parsed.options, true);
        const read = host.getSourceFile.bind(host);
        host.getSourceFile = (name, options, onError) => {
            const stat = fs.statSync(name, { throwIfNoEntry: false });
            if (!stat)
                return undefined;
            const stamp = `${stat.mtimeMs}:${stat.size}`;
            const hit = this.cache.get(name);
            if (hit?.stamp === stamp)
                return hit.file;
            const source = read(name, options, onError);
            if (source)
                this.cache.set(name, { stamp, file: source });
            return source;
        };
        this.program = ts.createProgram(parsed.fileNames, parsed.options, host, this.program);
        return this.program;
    }
    pages(config, files, checker, messages, usages) {
        const byStatement = new Map();
        for (const u of usages) {
            const top = topLevel(u.node);
            byStatement.set(top, [...(byStatement.get(top) ?? []), u]);
        }
        const graph = new Graph(checker, new Set(files), messages.files);
        return findRoutes(this.root, config, files).map((route) => {
            const blocks = [];
            for (const { statement, chain, line } of graph.walk(route.files)) {
                const found = byStatement.get(statement);
                if (!found)
                    continue;
                blocks.push({
                    component: found[0].component,
                    file: found[0].file,
                    line,
                    chain,
                    usages: found.map((u) => u.id),
                });
            }
            const keys = [...new Set(blocks.flatMap((b) => b.usages.flatMap((id) => usages[id].keys)))];
            return {
                id: route.id,
                path: route.path,
                kind: route.kind,
                file: path.relative(this.root, route.files[0].fileName),
                layouts: route.layouts,
                blocks,
                keys,
            };
        });
    }
}
export function includeDirs(root, config) {
    return (config.include ?? ['src']).map((d) => path.resolve(root, d));
}
function entries(config, messages, usages, pages) {
    const locales = localesOf(config);
    const defined = new Set(locales.flatMap((l) => [...messages.byLocale.get(l).keys()]));
    const usedBy = new Map();
    for (const u of usages)
        for (const k of u.keys)
            usedBy.set(k, [...(usedBy.get(k) ?? []), u.id]);
    const on = (kind) => {
        const map = new Map();
        for (const p of pages)
            if (p.kind === kind)
                for (const k of p.keys)
                    map.set(k, [...(map.get(k) ?? []), p.id]);
        return map;
    };
    const [onPage, onLayout] = [on('page'), on('layout')];
    return [...new Set([...defined, ...usedBy.keys()])].map((key) => {
        const values = Object.fromEntries(locales.map((l) => [l, messages.byLocale.get(l).get(key) ?? null]));
        return {
            key,
            values,
            issues: issues(key, values, config.sourceLocale, defined, usedBy.has(key)),
            pages: onPage.get(key) ?? [],
            layouts: onLayout.get(key) ?? [],
            usages: usedBy.get(key) ?? [],
        };
    });
}
const PLURAL = /_(zero|one|two|few|many|other)$/;
function issues(key, values, source, defined, used) {
    const out = [];
    const all = Object.values(values);
    const present = all.filter((v) => v !== null);
    if (!present.length)
        return ['undefined'];
    // Languages have different plural forms, so one missing form is not a missing text.
    const isPlural = PLURAL.test(key) && defined.has(key.replace(PLURAL, '_other'));
    if (present.length < all.length && !isPlural)
        out.push('missing');
    if (present.some((v) => !v.text.trim()))
        out.push('empty');
    const base = values[source];
    const others = Object.entries(values).flatMap(([l, v]) => (l !== source && v ? [v] : []));
    if (base && others.some((v) => v.params.join() !== base.params.join()))
        out.push('params');
    if (base && others.some((v) => v.text === base.text) && /\p{L}/u.test(base.text.replace(/\{[^}]*\}/g, '')))
        out.push('same');
    if (!used)
        out.push('unused');
    return out;
}
