import path from 'node:path';
import ts from 'typescript';
import { join, lineOf, unwrap } from './messages.js';
/** `a.*.b` matches one segment per star; a branch also covers everything below it. */
export class KeyIndex {
    keys;
    known;
    cache = new Map();
    constructor(messages) {
        this.known = new Set([...messages.byLocale.values()].flatMap((m) => [...m.keys()]));
        this.keys = [...this.known];
    }
    has = (key) => this.known.has(key);
    match(pattern) {
        if (this.known.has(pattern))
            return [pattern];
        let hit = this.cache.get(pattern);
        if (!hit) {
            const body = pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^.]+');
            const re = new RegExp(`^${body}(\\..+)?$`);
            hit = pattern ? this.keys.filter((k) => re.test(k)) : this.keys;
            this.cache.set(pattern, hit);
        }
        return hit;
    }
}
export function findUsages(root, config, files, checker, messages, index) {
    const usages = [];
    const unresolved = [];
    const rel = (n) => path.relative(root, n.getSourceFile().fileName);
    const add = (node, patterns) => {
        const keys = [...new Set(patterns.flatMap((p) => (index.match(p).length ? index.match(p) : p.includes('*') ? [] : [p])))];
        const exact = patterns.length === 1 && keys.length === 1 && keys[0] === patterns[0];
        usages.push({
            id: usages.length,
            file: rel(node),
            line: lineOf(node),
            component: componentOf(node),
            slot: slotOf(node),
            ...(!exact && { pattern: patterns.join(' | ') }),
            keys,
            node,
        });
    };
    const miss = (node) => unresolved.push({ file: rel(node), line: lineOf(node), code: node.getText().replace(/\s+/g, ' ').slice(0, 120) });
    const visitor = config.messages.type === 'typescript'
        ? typedAccess(checker, messages, index, add)
        : functionCalls(config.messages, checker, index, add, miss);
    for (const file of files)
        ts.forEachChild(file, visitor);
    return { usages, unresolved };
}
/* ---------- typed objects: t.home.title ---------- */
function typedAccess(checker, messages, index, add) {
    const keyOfSymbol = (s) => {
        for (const d of s?.declarations ?? []) {
            const key = messages.keyOfNode.get(d);
            if (key !== undefined)
                return key;
        }
        return undefined;
    };
    const keyOfType = (type) => {
        for (const t of type.isUnion() ? type.types : [type]) {
            const key = keyOfSymbol(t.symbol);
            if (key !== undefined)
                return key;
        }
        return undefined;
    };
    const exists = (patterns) => {
        const real = patterns.filter((p) => index.match(p).length);
        return real.length ? real : undefined;
    };
    const resolveName = (name) => {
        const d = checker.getSymbolAtLocation(name)?.valueDeclaration;
        if (d && ts.isVariableDeclaration(d) && d.initializer && d.parent.flags & ts.NodeFlags.Const)
            return resolve(d.initializer);
        if (d && ts.isBindingElement(d))
            return resolveBinding(d);
        return undefined;
    };
    const resolveBinding = (b) => {
        const name = b.propertyName ?? b.name;
        if (!ts.isObjectBindingPattern(b.parent) || b.dotDotDotToken || !ts.isIdentifier(name))
            return undefined;
        const owner = b.parent.parent;
        const base = ts.isBindingElement(owner)
            ? resolveBinding(owner)
            : ts.isVariableDeclaration(owner) && owner.initializer
                ? resolve(owner.initializer)
                : undefined;
        if (base)
            return exists(base.map((k) => join(k, name.text)));
        const key = keyOfSymbol(checker.getTypeAtLocation(b.parent).getProperty(name.text));
        return key === undefined ? undefined : [key];
    };
    /** Which dictionary node(s) an expression stands for, as key patterns. */
    const resolve = (expr) => {
        const e = unwrap(expr);
        if (ts.isPropertyAccessExpression(e)) {
            const key = keyOfSymbol(checker.getSymbolAtLocation(e.name));
            const base = resolve(e.expression);
            // A base with `*` or several keys knows more than the property's declaration.
            const viaBase = base && exists(base.map((k) => join(k, e.name.text)));
            if (viaBase)
                return viaBase;
            if (key !== undefined)
                return [key];
        }
        else if (ts.isElementAccessExpression(e)) {
            const base = resolve(e.expression);
            if (base) {
                const names = literals(checker.getTypeAtLocation(e.argumentExpression));
                return exists(base.flatMap((k) => (names ?? ['*']).map((n) => join(k, n))));
            }
        }
        else if (ts.isIdentifier(e)) {
            const key = resolveName(e);
            if (key)
                return key;
        }
        const key = keyOfType(checker.getNonNullableType(checker.getTypeAtLocation(e)));
        return key === undefined ? undefined : [key];
    };
    /** A whole group is "used" only where code consumes it, not where it is renamed or handed on. */
    const consumed = (node) => {
        let n = node;
        while (ts.isParenthesizedExpression(n.parent) || ts.isAsExpression(n.parent) || ts.isNonNullExpression(n.parent))
            n = n.parent;
        const p = n.parent;
        if (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p))
            return p.expression === n;
        if (ts.isSpreadElement(p) || ts.isSpreadAssignment(p))
            return true;
        if (ts.isForOfStatement(p) || ts.isForInStatement(p))
            return p.expression === n;
        if ((ts.isCallExpression(p) && p.expression !== n) || ts.isJsxExpression(p)) {
            const expected = checker.getContextualType(n);
            return !expected || keyOfType(checker.getNonNullableType(expected)) === undefined;
        }
        return false;
    };
    const visit = (node) => {
        if (ts.isTypeNode(node) || ts.isImportDeclaration(node))
            return;
        if (ts.isBindingElement(node)) {
            const keys = resolveBinding(node);
            if (keys?.every(index.has))
                add(node, keys);
        }
        else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || isRead(node)) {
            const patterns = resolve(node);
            if (patterns) {
                const leaf = patterns.every((p) => p.includes('*') || index.has(p));
                // A name bound to a text was already counted where it was bound.
                const counted = leaf && ts.isIdentifier(node);
                if (!counted && (leaf || (patterns[0] !== '' && consumed(node))))
                    add(node, patterns);
                for (let n = node;;) {
                    if (ts.isElementAccessExpression(n))
                        visit(n.argumentExpression);
                    if (ts.isElementAccessExpression(n) || ts.isPropertyAccessExpression(n))
                        n = unwrap(n.expression);
                    else {
                        if (!ts.isIdentifier(n))
                            ts.forEachChild(n, visit);
                        break;
                    }
                }
                return;
            }
        }
        ts.forEachChild(node, visit);
    };
    return visit;
}
function isRead(node) {
    if (!ts.isIdentifier(node))
        return false;
    const p = node.parent;
    if (ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p))
        return p.expression === node;
    return ts.isSpreadElement(p) || ts.isSpreadAssignment(p) || ts.isForOfStatement(p) || ts.isForInStatement(p) ||
        ts.isCallExpression(p) || ts.isJsxExpression(p);
}
/** The exact values of a type like `'pdf' | 'link'`, or undefined if open-ended. */
function literals(type) {
    const parts = (type.isUnion() ? type.types : [type]).filter((t) => !(t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
    const names = parts.map((t) => (t.isStringLiteral() || t.isNumberLiteral() ? String(t.value) : undefined));
    return names.length && names.every((n) => n !== undefined) ? names : undefined;
}
/* ---------- function calls: t('home.title') ---------- */
const VARIANTS = new Set(['rich', 'raw', 'markup', 'has', 'exists']);
function functionCalls(config, checker, index, add, miss) {
    const functions = new Set(config.functions ?? ['t']);
    const hooks = new Set(config.hooks ?? ['useTranslations', 'useTranslation', 'getTranslations', 'getTranslation']);
    const filePerNamespace = config.path.includes('{ns}');
    /** Finds the translate function in `t(..)`, `t.rich(..)` or `i18n.t(..)`. */
    const translator = (callee) => {
        if (ts.isIdentifier(callee))
            return functions.has(callee.text) ? callee : undefined;
        if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.name))
            return undefined;
        if (functions.has(callee.name.text))
            return callee.name;
        const owner = callee.expression;
        return VARIANTS.has(callee.name.text) && ts.isIdentifier(owner) && functions.has(owner.text) ? owner : undefined;
    };
    /** Namespace from `const t = useTranslations('home')` or `const { t } = useTranslation('home')`. */
    const namespace = (id) => {
        let d = checker.getSymbolAtLocation(id)?.valueDeclaration;
        while (d && (ts.isBindingElement(d) || ts.isObjectBindingPattern(d) || ts.isArrayBindingPattern(d)))
            d = d.parent;
        if (!d || !ts.isVariableDeclaration(d) || !d.initializer)
            return undefined;
        let init = unwrap(d.initializer);
        if (ts.isAwaitExpression(init))
            init = unwrap(init.expression);
        if (!ts.isCallExpression(init))
            return undefined;
        const callee = ts.isPropertyAccessExpression(init.expression) ? init.expression.name : init.expression;
        if (!ts.isIdentifier(callee) || !hooks.has(callee.text))
            return undefined;
        let arg = init.arguments[0];
        if (arg && ts.isArrayLiteralExpression(arg))
            arg = arg.elements[0];
        const ns = arg && ts.isStringLiteralLike(arg) ? arg.text : undefined;
        const options = init.arguments[1] ?? init.arguments[0];
        const prefix = options && ts.isObjectLiteralExpression(options)
            ? options.properties.find((p) => ts.isPropertyAssignment(p) && ['keyPrefix', 'namespace'].includes(p.name.getText()))?.initializer
            : undefined;
        const tail = prefix && ts.isStringLiteralLike(prefix) ? prefix.text : '';
        const base = ns ?? (filePerNamespace ? config.defaultNamespace : undefined) ?? '';
        return tail ? join(base, tail) : base || undefined;
    };
    const patternsOf = (arg) => {
        const e = unwrap(arg);
        if (ts.isStringLiteralLike(e))
            return [e.text];
        if (ts.isConditionalExpression(e)) {
            const [a, b] = [patternsOf(e.whenTrue), patternsOf(e.whenFalse)];
            return a && b && [...a, ...b];
        }
        const exact = literals(checker.getTypeAtLocation(e));
        if (exact)
            return exact;
        if (ts.isTemplateExpression(e)) {
            let out = [e.head.text];
            for (const s of e.templateSpans) {
                const names = literals(checker.getTypeAtLocation(s.expression)) ?? ['*'];
                out = out.flatMap((o) => names.map((n) => o + n + s.literal.text));
            }
            // `t(`${x}`)` says nothing about which key is meant.
            return out.every((p) => /[^*.]/.test(p)) ? out : undefined;
        }
        return undefined;
    };
    const qualify = (key, ns) => {
        if (filePerNamespace && key.includes(':'))
            return key.replace(':', '.');
        return join(ns ?? (filePerNamespace ? config.defaultNamespace : undefined) ?? '', key);
    };
    /** i18next plurals: `items` is stored as `items_one`, `items_other`. */
    const plural = (key) => {
        if (key.includes('*') || index.match(key).length)
            return [key];
        const forms = ['zero', 'one', 'two', 'few', 'many', 'other'].map((f) => `${key}_${f}`).filter(index.has);
        return forms.length ? forms : [key];
    };
    const visit = (node) => {
        if (ts.isCallExpression(node)) {
            const fn = translator(node.expression);
            const arg = node.arguments[0];
            if (fn && arg) {
                const patterns = patternsOf(arg);
                if (patterns)
                    add(node, patterns.flatMap((p) => plural(qualify(p, namespace(fn)))));
                else
                    miss(node);
            }
        }
        else if (ts.isJsxAttribute(node) && node.name.getText() === 'i18nKey' && node.initializer) {
            const value = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
            const patterns = value && patternsOf(value);
            if (patterns)
                add(node, patterns.flatMap((p) => plural(qualify(p, undefined))));
            else
                miss(node);
        }
        ts.forEachChild(node, visit);
    };
    return visit;
}
/* ---------- where a text lands ---------- */
export function topLevel(node) {
    while (node.parent && !ts.isSourceFile(node.parent))
        node = node.parent;
    return node;
}
export function nameOf(statement) {
    if (ts.isVariableStatement(statement))
        return statement.declarationList.declarations[0]?.name.getText() ?? 'module';
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name)
        return statement.name.text;
    return ts.isFunctionDeclaration(statement) || ts.isExportAssignment(statement) ? 'default' : 'module';
}
const componentOf = (node) => nameOf(topLevel(node));
function slotOf(node) {
    for (let n = node.parent; n && !ts.isSourceFile(n); n = n.parent) {
        if (ts.isJsxAttribute(n))
            return `${n.parent.parent.tagName.getText()} ${n.name.getText()}`;
        if (ts.isJsxElement(n))
            return n.openingElement.tagName.getText();
        if (ts.isPropertyAssignment(n))
            return n.name.getText();
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name))
            return n.name.text;
        if (ts.isCallExpression(n) && n !== node && n.expression !== node)
            return `${n.expression.getText().slice(0, 40)}()`;
        if (ts.isFunctionLike(n))
            return n.name ? `${n.name.getText()}()` : 'code';
    }
    return 'code';
}
