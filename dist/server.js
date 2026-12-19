import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIG_FILE, loadConfig, localesOf } from './config.js';
import { EditError } from './edit.js';
import { Preview, previewHost } from './preview.js';
import { includeDirs, Scanner } from './scan.js';
const UI = fileURLToPath(new URL('../ui/', import.meta.url));
const FILES = {
    '/': ['index.html', 'text/html'],
    '/app.js': ['app.js', 'text/javascript'],
    '/components.js': ['components.js', 'text/javascript'],
    '/match.js': ['match.js', 'text/javascript'],
    '/style.css': ['style.css', 'text/css'],
};
export function startServer(root, port, log = () => { }) {
    const scanner = new Scanner(root);
    const state = { version: 0, ms: 0, error: null, scan: null, preview: null };
    let config;
    const preview = new Preview(() => config);
    const clients = new Set();
    const rescan = () => {
        const start = performance.now();
        try {
            state.scan = scanner.scan();
            config = loadConfig(root);
            state.preview = config.preview
                ? {
                    hosts: Object.fromEntries(localesOf(config).map((l) => [l, previewHost(l)])),
                    path: config.preview.path ?? '{path}',
                }
                : null;
            state.error = null;
        }
        catch (e) {
            // Keep the last good scan on screen while a file is half-edited.
            state.error = e.message;
        }
        state.ms = Math.round(performance.now() - start);
        state.version++;
        log(state.error ? `Scan failed: ${state.error}` : `Scanned ${state.scan.entries.length} texts on ${state.scan.pages.length} routes in ${state.ms} ms`);
        for (const c of clients)
            c.write(`data: ${state.version}\n\n`);
    };
    rescan();
    /** Files this server just wrote and already re-scanned. */
    const own = new Map();
    const stopWatching = watch(root, rescan, (file) => own.get(file) === fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs);
    const edit = async (req, res) => {
        const reply = (status, error) => {
            res.writeHead(status, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: error ?? null }));
        };
        // Only the dashboard may write: not other sites, and not the app inside a preview.
        if (req.headers.origin !== `http://${req.headers.host}` || req.headers['content-type'] !== 'application/json')
            return reply(403, 'Not allowed');
        let body = '';
        for await (const chunk of req.setEncoding('utf8'))
            if ((body += chunk).length > 200_000)
                return reply(413, 'Too long');
        try {
            const { key, edits } = parseEdit(body);
            for (const file of scanner.edit(key, edits))
                own.set(file, fs.statSync(file).mtimeMs);
        }
        catch (e) {
            return reply(e instanceof EditError ? 409 : 500, e.message);
        }
        rescan();
        reply(200);
    };
    const server = http.createServer((req, res) => {
        const locale = preview.localeOf(req.headers.host);
        if (locale)
            return preview.handle(req, res, locale);
        // Only answer local names, so no website can read the app's source through DNS tricks.
        if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? ''))
            return void res.writeHead(403).end();
        preview.remember(req);
        const url = new URL(req.url ?? '/', 'http://localhost').pathname;
        if (url === '/api/edit' && req.method === 'POST')
            return void edit(req, res).catch(() => res.destroy());
        if (url === '/api/state') {
            res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            return void res.end(JSON.stringify(state));
        }
        if (url === '/api/hello')
            return void res.writeHead(204).end();
        if (url === '/api/events') {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
            res.write(`data: ${state.version}\n\n`);
            clients.add(res);
            return void req.on('close', () => clients.delete(res));
        }
        const file = FILES[url];
        if (!file)
            return void res.writeHead(404).end();
        res.writeHead(200, { 'content-type': `${file[1]}; charset=utf-8`, 'cache-control': 'no-store' });
        res.end(fs.readFileSync(path.join(UI, file[0])));
    });
    server.on('upgrade', (req, socket, head) => {
        const locale = preview.localeOf(req.headers.host);
        if (locale)
            preview.upgrade(req, socket, head, locale);
        else
            socket.destroy();
    });
    server.listen(port, '127.0.0.1');
    return {
        server,
        state,
        close() {
            stopWatching();
            for (const c of clients)
                c.end();
            server.close();
            server.closeAllConnections();
        },
    };
}
function parseEdit(body) {
    let data;
    try {
        data = JSON.parse(body);
    }
    catch {
        throw new EditError('Not a valid edit');
    }
    const ok = typeof data?.key === 'string' &&
        Array.isArray(data.edits) &&
        data.edits.every((e) => typeof e?.locale === 'string' && Number.isInteger(e.variant) && typeof e.text === 'string' && typeof e.was === 'string');
    if (!ok)
        throw new EditError('Not a valid edit');
    return data;
}
function watch(root, onChange, ignore) {
    let timer;
    const changed = () => {
        clearTimeout(timer);
        timer = setTimeout(onChange, 80);
    };
    const targets = new Set();
    try {
        const config = loadConfig(root);
        for (const d of includeDirs(root, config))
            targets.add(d);
        if (config.messages.type === 'json')
            targets.add(path.resolve(root, config.messages.path.split('{')[0].replace(/[^/]*$/, '') || '.'));
    }
    catch {
        // A broken config is reported by the scan; fixing it triggers the root watcher below.
    }
    const watchers = [...targets]
        .filter((d) => d !== root && fs.existsSync(d))
        .map((d) => fs.watch(d, { recursive: true }, (_, f) => f && /\.(tsx?|jsx?|json)$/.test(f) && !ignore(path.join(d, f)) && changed()));
    watchers.push(fs.watch(root, (_, f) => (f === CONFIG_FILE || /^tsconfig.*\.json$/.test(f ?? '')) && changed()));
    return () => {
        clearTimeout(timer);
        for (const w of watchers)
            w.close();
    };
}
