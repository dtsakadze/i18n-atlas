import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { ConfigError, localesOf } from './config.js';
export const join = (a, b) => (a ? `${a}.${b}` : b);
export function unwrap(node) {
    while (ts.isParenthesizedExpression(node) ||
        ts.isAsExpression(node) ||
        ts.isSatisfiesExpression(node) ||
        ts.isNonNullExpression(node))
        node = node.expression;
    return node;
}
export function lineOf(node) {
    const file = node.getSourceFile();
    return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
}
export function readMessages(root, config, program) {
    return config.messages.type === 'typescript'
        ? readTypeScript(root, config, config.messages, program)
        : readJson(root, config, config.messages);
}
function readTypeScript(root, config, messages, program) {
    const result = { byLocale: new Map(), keyOfNode: new Map(), files: new Set() };
    const checker = program.getTypeChecker();
    for (const locale of localesOf(config)) {
        const { file, export: name } = messages.locales[locale];
        const source = program.getSourceFile(path.resolve(root, file));
        if (!source)
            throw new ConfigError(`Dictionary file not found: ${file}`);
        const module = checker.getSymbolAtLocation(source);
        const symbol = module && checker.getExportsOfModule(module).find((s) => s.name === name);
        const init = symbol && initializerOf(symbol, checker);
        if (!init)
            throw new ConfigError(`${file} has no exported object "${name}"`);
        const values = new Map();
        new Reader(root, values, result, checker).read(init, '');
        result.byLocale.set(locale, values);
    }
    return result;
}
function readJson(root, config, messages) {
    const result = { byLocale: new Map(), keyOfNode: new Map(), files: new Set() };
    for (const locale of localesOf(config)) {
        const values = new Map();
        const pattern = messages.path.replaceAll('{locale}', locale);
        const files = [];
        if (pattern.includes('{ns}')) {
            const [before, after] = pattern.split('{ns}');
            const dir = path.resolve(root, path.dirname(`${before}x`));
            const prefix = path.basename(`${before}x`).slice(0, -1);
            for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])
                if (f.startsWith(prefix) && f.endsWith(after))
                    files.push({ file: path.join(dir, f), ns: f.slice(prefix.length, f.length - after.length) });
        }
        else
            files.push({ file: path.resolve(root, pattern), ns: '' });
        if (!files.length || !fs.existsSync(files[0].file))
            throw new ConfigError(`No dictionary for "${locale}" at ${pattern}`);
        for (const { file, ns } of files) {
            const source = ts.parseJsonText(file, fs.readFileSync(file, 'utf8'));
            const top = source.statements[0]?.expression;
            if (top)
                new Reader(root, values, result).read(top, ns, source);
        }
        result.byLocale.set(locale, values);
    }
    return result;
}
function initializerOf(symbol, checker) {
    if (symbol.flags & ts.SymbolFlags.Alias)
        symbol = checker.getAliasedSymbol(symbol);
    const d = symbol.valueDeclaration;
    if (d && ts.isVariableDeclaration(d))
        return d.initializer;
    if (d && ts.isExportAssignment(d))
        return d.expression;
    return undefined;
}
/** Walks one language's object literal. Reads syntax only, never runs app code. */
class Reader {
    root;
    values;
    result;
    checker;
    constructor(root, values, result, checker) {
        this.root = root;
        this.values = values;
        this.result = result;
        this.checker = checker;
    }
    follow(id, shorthand) {
        const symbol = shorthand
            ? this.checker?.getShorthandAssignmentValueSymbol(shorthand)
            : this.checker?.getSymbolAtLocation(id);
        return symbol && initializerOf(symbol, this.checker);
    }
    read(expr, key, source = expr.getSourceFile()) {
        const node = unwrap(expr);
        this.result.files.add(source.fileName);
        if (ts.isIdentifier(node)) {
            const target = this.follow(node);
            if (target)
                return this.read(target, key);
        }
        if (ts.isObjectLiteralExpression(node)) {
            this.result.keyOfNode.set(node, key);
            for (const p of node.properties) {
                if (ts.isSpreadAssignment(p)) {
                    this.read(p.expression, key, source);
                    // A spread reads as its own object; this literal still owns the key.
                    continue;
                }
                const name = p.name;
                const text = ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name) ? name.text : undefined;
                if (text === undefined)
                    continue;
                const child = join(key, text);
                this.result.keyOfNode.set(p, child);
                if (ts.isPropertyAssignment(p))
                    this.read(p.initializer, child, source);
                else if (ts.isShorthandPropertyAssignment(p)) {
                    const target = this.follow(p.name, p);
                    if (target)
                        this.read(target, child);
                }
                else if (ts.isMethodDeclaration(p))
                    this.leaf(p, child, source);
            }
        }
        else if (ts.isArrayLiteralExpression(node)) {
            node.elements.forEach((e, i) => this.read(e, join(key, String(i)), source));
        }
        else
            this.leaf(node, key, source);
    }
    leaf(node, key, source) {
        const fn = ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isMethodDeclaration(node) ? node : undefined;
        const names = fn ? fn.parameters.map((p) => p.name.getText(source)) : [];
        const body = fn ? returned(fn) : node;
        const variants = body
            ? render(body, '', source)
            : [{ when: '', text: node.getText(source) }];
        const params = new Set();
        if (fn) {
            const visit = (n) => {
                if (ts.isIdentifier(n) && names.includes(n.text))
                    params.add(`#${names.indexOf(n.text) + 1}`);
                ts.forEachChild(n, visit);
            };
            if (fn.body)
                visit(fn.body);
        }
        else {
            for (const v of variants)
                for (const p of placeholders(v.text))
                    params.add(p);
        }
        this.values.set(key, {
            text: variants.map((v) => v.text).join(' / '),
            ...(variants.length > 1 && { variants }),
            params: [...params].sort(),
            file: path.relative(this.root, source.fileName),
            line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        });
    }
}
/** `{name}`, `{{name}}` and the argument of ICU `{n, plural, ...}`. */
function placeholders(text) {
    const found = [];
    for (const m of text.matchAll(/\{\{\s*([\w.]+)[^}]*\}\}|\{\s*(\w+)\s*(?=\}|,\s*(?:plural|select|selectordinal|number|date|time)\b)/g))
        found.push((m[1] ?? m[2]));
    return found;
}
function returned(fn) {
    if (!fn.body)
        return undefined;
    if (!ts.isBlock(fn.body))
        return fn.body;
    const only = fn.body.statements.length === 1 ? fn.body.statements[0] : undefined;
    return only && ts.isReturnStatement(only) ? only.expression : undefined;
}
/** Turns an expression into the text(s) it can produce. */
function render(expr, when, source) {
    const node = unwrap(expr);
    if (ts.isStringLiteralLike(node))
        return [{ when, text: node.text }];
    if (ts.isConditionalExpression(node)) {
        const test = node.condition.getText(source);
        const and = (s) => (when ? `${when}, ${s}` : s);
        return [...render(node.whenTrue, and(test), source), ...render(node.whenFalse, and('otherwise'), source)];
    }
    let parts;
    if (ts.isTemplateExpression(node))
        parts = [node.head.text, ...node.templateSpans.flatMap((s) => [s.expression, s.literal.text])];
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
        parts = [node.left, node.right];
    if (!parts)
        return [{ when, text: `{${node.getText(source)}}` }];
    let out = [{ when, text: '' }];
    for (const part of parts) {
        const options = typeof part === 'string' ? [{ when: '', text: part }] : render(part, '', source);
        out = out.flatMap((o) => options.map((p) => ({ when: [o.when, p.when].filter(Boolean).join(', '), text: o.text + p.text })));
    }
    return out;
}
