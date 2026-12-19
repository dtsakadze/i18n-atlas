import fs from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { localesOf } from './config.js';
const PANE_URL = '/__i18n-atlas/pane.js';
const PANE_FILE = fileURLToPath(new URL('../ui/pane.js', import.meta.url));
/** `pt_BR` -> `pt-br.localhost`. A host per language keeps their cookies and storage apart. */
export const previewHost = (locale) => `${locale.toLowerCase().replaceAll('_', '-')}.localhost`;
/**
 * Serves the running app once per language, at `en.localhost`, `ka.localhost`, ...
 * Each request is passed on with that language's cookie, so the app needs no changes.
 */
export class Preview {
    config;
    /** Cookies the browser holds for `localhost`, so previews share the app's sign-in. Memory only. */
    shared = '';
    constructor(config) {
        this.config = config;
    }
    remember(req) {
        this.shared = req.headers.cookie ?? '';
    }
    localeOf(host) {
        const name = host?.replace(/:\d+$/, '').toLowerCase();
        const config = this.config();
        return config?.preview && localesOf(config).find((l) => previewHost(l) === name);
    }
    target(req, locale) {
        const { url, cookie } = this.config().preview;
        const app = new URL(url);
        const self = `http://${req.headers.host}`;
        const headers = { ...req.headers, host: app.host, 'accept-language': locale };
        // Plain text, so the pane script can be added.
        headers['accept-encoding'] = 'identity';
        if (headers.origin === self)
            headers.origin = app.origin;
        if (headers.referer?.startsWith(self))
            headers.referer = app.origin + headers.referer.slice(self.length);
        const jar = new Map([...pairs(this.shared), ...pairs(req.headers.cookie)]);
        if (cookie)
            jar.set(cookie, locale);
        headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
        return { app, self, options: { hostname: app.hostname.replace(/^\[|\]$/g, ''), port: app.port || 80, method: req.method, path: req.url, headers } };
    }
    /** Other websites may not send data through the signed-in preview. */
    foreign(req, always = false) {
        const { origin, host } = req.headers;
        return (always || !['GET', 'HEAD'].includes(req.method ?? '')) && origin !== `http://${host}`;
    }
    handle(req, res, locale) {
        if (req.url === PANE_URL) {
            res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
            return void res.end(fs.readFileSync(PANE_FILE));
        }
        if (this.foreign(req))
            return void res.writeHead(403).end();
        const { app, self, options } = this.target(req, locale);
        const upstream = http.request(options, (from) => {
            const headers = { ...from.headers };
            // The app may forbid being framed; this is a local preview.
            delete headers['x-frame-options'];
            delete headers['content-security-policy'];
            if (headers.location?.startsWith(app.origin))
                headers.location = self + headers.location.slice(app.origin.length);
            const html = headers['content-type']?.includes('text/html') && !headers['content-encoding'] && req.method === 'GET';
            if (html)
                delete headers['content-length'];
            res.writeHead(from.statusCode ?? 502, headers);
            if (!html)
                return void from.pipe(res);
            addScript(from, res);
        });
        upstream.on('error', () => {
            if (res.headersSent)
                return void res.destroy();
            res.writeHead(502, { 'content-type': 'text/html; charset=utf-8' });
            res.end(`<body style="font:16px system-ui;padding:2rem"><p>No answer from the app at ${app.origin}.</p><p>Start it, then press Reload.</p>`);
        });
        res.on('close', () => upstream.destroy());
        req.pipe(upstream);
    }
    /** WebSockets, so the app's own hot reload works inside previews. */
    upgrade(req, socket, head, locale) {
        socket.on('error', () => socket.destroy());
        if (this.foreign(req, true))
            return void socket.destroy();
        const upstream = http.request(this.target(req, locale).options);
        upstream.on('upgrade', (res, remote, rest) => {
            const lines = [`HTTP/1.1 101 ${res.statusMessage}`];
            for (let i = 0; i < res.rawHeaders.length; i += 2)
                lines.push(`${res.rawHeaders[i]}: ${res.rawHeaders[i + 1]}`);
            socket.write(`${lines.join('\r\n')}\r\n\r\n`);
            if (rest.length)
                socket.write(rest);
            if (head.length)
                remote.write(head);
            remote.on('error', () => socket.destroy());
            remote.on('close', () => socket.destroy());
            socket.on('close', () => remote.destroy());
            remote.pipe(socket).pipe(remote);
        });
        upstream.on('response', () => socket.destroy());
        upstream.on('error', () => socket.destroy());
        upstream.end();
    }
}
function pairs(cookie = '') {
    return cookie
        .split(';')
        .map((c) => c.trim())
        .filter(Boolean)
        .map((c) => {
        const at = c.indexOf('=');
        return at < 0 ? [c, ''] : [c.slice(0, at), c.slice(at + 1)];
    });
}
/** Adds the pane script right after `<head>` and streams the rest untouched. */
function addScript(from, res) {
    let start = Buffer.alloc(0);
    const flush = () => {
        if (!start)
            return;
        // latin1 maps bytes one to one, so text in any language survives the round trip.
        const html = start.toString('latin1');
        const at = /<head[^>]*>/i.exec(html);
        const cut = at ? at.index + at[0].length : 0;
        res.write(Buffer.from(`${html.slice(0, cut)}<script async src="${PANE_URL}"></script>${html.slice(cut)}`, 'latin1'));
        start = undefined;
    };
    from.on('data', (chunk) => {
        if (!start)
            return void res.write(chunk);
        start = Buffer.concat([start, chunk]);
        if (/<head[^>]*>/i.test(start.toString('latin1')) || start.length > 65536)
            flush();
    });
    from.on('end', () => {
        flush();
        res.end();
    });
    from.on('error', () => res.destroy());
}
