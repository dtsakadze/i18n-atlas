import fs from 'node:fs';
import path from 'node:path';
export const REVIEW_FILE = 'i18n-atlas.reviewed.json';
export class ReviewError extends Error {
}
/**
 * Remembers the exact text that was approved, so any later change shows up by itself.
 * A translation is stored as a plain string while it belongs to the approved source text,
 * and as `{ text, source }` when the source has moved on or was never approved.
 */
export class Reviews {
    file;
    /** File content before and after the last change made here. */
    last;
    constructor(root) {
        this.file = path.join(root, REVIEW_FILE);
    }
    /** Null when reviews are not in use: there is no file yet. */
    status(scan) {
        const content = this.read();
        if (content === null)
            return null;
        const approvals = parse(content, scan.sourceLocale);
        return Object.fromEntries(scan.entries.map((e) => {
            const source = textOf(e.values[scan.sourceLocale]);
            const reviews = {};
            for (const locale of scan.locales) {
                const value = e.values[locale];
                if (!value)
                    continue;
                const approval = approvals.get(e.key)?.get(locale);
                const text = textOf(value);
                if (!approval)
                    reviews[locale] = { status: 'new' };
                else {
                    const moved = locale !== scan.sourceLocale && approval.source !== source ? { sourceWas: approval.source } : {};
                    if (approval.text !== text)
                        reviews[locale] = { status: 'changed', was: approval.text, ...moved };
                    else
                        reviews[locale] = { status: 'sourceWas' in moved ? 'source' : 'reviewed', ...moved };
                }
            }
            return [e.key, reviews];
        }));
    }
    /** Approves texts, or takes approval back. A text that changed since it was seen is skipped. Returns how many were set. */
    set(scan, items, approved) {
        const before = this.read();
        const approvals = before === null ? new Map() : parse(before, scan.sourceLocale);
        const entries = new Map(scan.entries.map((e) => [e.key, e]));
        let count = 0;
        for (const { key, locale, text } of items) {
            const values = entries.get(key)?.values;
            const value = values?.[locale];
            if (!values || !value || textOf(value) !== text)
                continue;
            const of = approvals.get(key) ?? new Map();
            if (approved)
                of.set(locale, { text, source: textOf(values[scan.sourceLocale]) });
            else
                of.delete(locale);
            approvals.set(key, of);
            count++;
        }
        for (const key of approvals.keys())
            if (!entries.has(key))
                approvals.delete(key);
        const after = print(approvals, scan);
        fs.writeFileSync(this.file, after);
        this.last = { before, after };
        return count;
    }
    /** Puts the file back as it was before the last change, unless something else changed it since. */
    undo() {
        if (!this.last || this.read() !== this.last.after)
            throw new ReviewError('This can no longer be undone.');
        if (this.last.before === null)
            fs.rmSync(this.file);
        else
            fs.writeFileSync(this.file, this.last.before);
        this.last = undefined;
    }
    read() {
        return fs.existsSync(this.file) ? fs.readFileSync(this.file, 'utf8') : null;
    }
}
/** What is compared: every outcome of a text that depends on a condition counts. */
export const textOf = (value) => !value ? '' : value.variants ? value.variants.map((v) => `[${v.when}] ${v.text}`).join('\n') : value.text;
function parse(content, sourceLocale) {
    const bad = () => new ReviewError(`${REVIEW_FILE} can't be read. Fix it (a merge conflict, perhaps?) to see and change reviews.`);
    let data;
    try {
        data = JSON.parse(content);
    }
    catch {
        throw bad();
    }
    const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
    if (!isObject(data))
        throw bad();
    const approvals = new Map();
    for (const [key, of] of Object.entries(data)) {
        if (!isObject(of))
            throw bad();
        const source = typeof of[sourceLocale] === 'string' ? of[sourceLocale] : '';
        const locales = new Map();
        for (const [locale, a] of Object.entries(of)) {
            if (typeof a === 'string')
                locales.set(locale, { text: a, source });
            else if (isObject(a) && typeof a.text === 'string' && typeof a.source === 'string')
                locales.set(locale, { text: a.text, source: a.source });
            else
                throw bad();
        }
        approvals.set(key, locales);
    }
    return approvals;
}
/** One text per line, sorted, so changes are easy to read and merge. */
function print(approvals, scan) {
    const lines = [...approvals]
        .filter(([, of]) => of.size)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, of]) => {
        const source = of.get(scan.sourceLocale)?.text;
        const parts = scan.locales.flatMap((l) => {
            const a = of.get(l);
            if (!a)
                return [];
            const plain = l === scan.sourceLocale || a.source === source;
            return [`${JSON.stringify(l)}: ${plain ? JSON.stringify(a.text) : `{ "text": ${JSON.stringify(a.text)}, "source": ${JSON.stringify(a.source)} }`}`];
        });
        return `  ${JSON.stringify(key)}: { ${parts.join(', ')} }`;
    });
    return lines.length ? `{\n${lines.join(',\n')}\n}\n` : '{}\n';
}
