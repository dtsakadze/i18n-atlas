import fs from 'node:fs';
export class EditError extends Error {
}
export function applyEdits(spans, key, edits) {
    const byFile = new Map();
    for (const { locale, variant, text, was } of edits) {
        const span = spans.get(locale)?.get(key)?.[variant];
        if (!span)
            throw new EditError(`"${key}" can't be edited here for "${locale}". Change it in the file.`);
        if (span.text !== was)
            throw new EditError('This text changed in the meantime. Open it again to see the new one.');
        if (text !== was)
            byFile.set(span.file, [...(byFile.get(span.file) ?? []), { span, text }]);
    }
    // Check and build every file first, so a refused edit leaves nothing half-written.
    const outputs = [...byFile].map(([file, list]) => {
        let content = fs.readFileSync(file, 'utf8');
        // TypeScript drops a byte order mark before counting positions; our JSON reading keeps it.
        const bom = content.startsWith('\uFEFF') && !list[0].span.json ? 1 : 0;
        for (const { span, text } of list.sort((a, b) => b.span.start - a.span.start)) {
            const [start, end] = [span.start + bom, span.end + bom];
            if (content.slice(start, end) !== span.source)
                throw new EditError('The file changed in the meantime. Try again in a moment.');
            content = content.slice(0, start) + literal(text, span) + content.slice(end);
        }
        return [file, content];
    });
    for (const [file, content] of outputs)
        fs.writeFileSync(file, content);
    return outputs.map(([file]) => file);
}
/** The text as source code, in the quote style it had. Only known runtime values become code. */
function literal(text, span) {
    if (span.json)
        return JSON.stringify(text);
    const parts = [];
    const names = [...span.names].sort((a, b) => b.length - a.length);
    let plain = '';
    for (let i = 0; i < text.length;) {
        const name = names.find((n) => text.startsWith(`{${n}}`, i));
        if (name === undefined)
            plain += text[i++];
        else {
            parts.push({ code: false, text: plain }, { code: true, text: name });
            plain = '';
            i += name.length + 2;
        }
    }
    parts.push({ code: false, text: plain });
    const quote = parts.length > 1 ? '`' : span.source[0];
    const escape = (s) => {
        const out = s
            .replaceAll('\\', '\\\\')
            .replaceAll(quote, `\\${quote}`)
            .replaceAll('\r', '\\r')
            .replaceAll('\n', '\\n')
            .replaceAll('\u2028', '\\u2028')
            .replaceAll('\u2029', '\\u2029');
        return quote === '`' ? out.replaceAll('${', '\\${') : out;
    };
    return quote + parts.map((p) => (p.code ? `\${${p.text}}` : escape(p.text))).join('') + quote;
}
export function spanOf(node, source, text, names, json) {
    const start = node.getStart(source);
    return { file: source.fileName, start, end: node.end, source: source.text.slice(start, node.end), text, json, names };
}
