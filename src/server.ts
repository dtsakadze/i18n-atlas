import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONFIG_FILE, loadConfig, localesOf } from './config.js'
import { Preview, previewHost } from './preview.js'
import { includeDirs, Scanner } from './scan.js'
import type { Config, Scan } from './types.js'

const UI = fileURLToPath(new URL('../ui/', import.meta.url))
const FILES: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
}

export type State = { version: number; ms: number; error: string | null; scan: Scan | null; preview: PreviewInfo | null }
/** Language -> host name, plus how page addresses name the language. */
type PreviewInfo = { hosts: Record<string, string>; path: string }

export function startServer(root: string, port: number, log: (line: string) => void = () => {}) {
  const scanner = new Scanner(root)
  const state: State = { version: 0, ms: 0, error: null, scan: null, preview: null }
  let config: Config | undefined
  const preview = new Preview(() => config)
  const clients = new Set<http.ServerResponse>()

  const rescan = () => {
    const start = performance.now()
    try {
      state.scan = scanner.scan()
      config = loadConfig(root)
      state.preview = config.preview
        ? {
            hosts: Object.fromEntries(localesOf(config).map((l) => [l, previewHost(l)])),
            path: config.preview.path ?? '{path}',
          }
        : null
      state.error = null
    } catch (e) {
      // Keep the last good scan on screen while a file is half-edited.
      state.error = (e as Error).message
    }
    state.ms = Math.round(performance.now() - start)
    state.version++
    log(state.error ? `Scan failed: ${state.error}` : `Scanned ${state.scan!.entries.length} texts on ${state.scan!.pages.length} routes in ${state.ms} ms`)
    for (const c of clients) c.write(`data: ${state.version}\n\n`)
  }
  rescan()
  const stopWatching = watch(root, rescan)

  const server = http.createServer((req, res) => {
    const locale = preview.localeOf(req.headers.host)
    if (locale) return preview.handle(req, res, locale)
    // Only answer local names, so no website can read the app's source through DNS tricks.
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')) return void res.writeHead(403).end()
    preview.remember(req)
    const url = new URL(req.url ?? '/', 'http://localhost').pathname
    if (url === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      return void res.end(JSON.stringify(state))
    }
    if (url === '/api/hello') return void res.writeHead(204).end()
    if (url === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
      res.write(`data: ${state.version}\n\n`)
      clients.add(res)
      return void req.on('close', () => clients.delete(res))
    }
    const file = FILES[url]
    if (!file) return void res.writeHead(404).end()
    res.writeHead(200, { 'content-type': `${file[1]}; charset=utf-8`, 'cache-control': 'no-store' })
    res.end(fs.readFileSync(path.join(UI, file[0])))
  })
  server.on('upgrade', (req, socket, head) => {
    const locale = preview.localeOf(req.headers.host)
    if (locale) preview.upgrade(req, socket, head, locale)
    else socket.destroy()
  })
  server.listen(port, '127.0.0.1')
  return {
    server,
    state,
    close() {
      stopWatching()
      for (const c of clients) c.end()
      server.close()
      server.closeAllConnections()
    },
  }
}

function watch(root: string, onChange: () => void): () => void {
  let timer: NodeJS.Timeout | undefined
  const changed = () => {
    clearTimeout(timer)
    timer = setTimeout(onChange, 80)
  }
  const targets = new Set<string>()
  try {
    const config = loadConfig(root)
    for (const d of includeDirs(root, config)) targets.add(d)
    if (config.messages.type === 'json')
      targets.add(path.resolve(root, config.messages.path.split('{')[0]!.replace(/[^/]*$/, '') || '.'))
  } catch {
    // A broken config is reported by the scan; fixing it triggers the root watcher below.
  }
  const watchers = [...targets]
    .filter((d) => d !== root && fs.existsSync(d))
    .map((d) => fs.watch(d, { recursive: true }, (_, f) => /\.(tsx?|jsx?|json)$/.test(f ?? '') && changed()))
  watchers.push(fs.watch(root, (_, f) => (f === CONFIG_FILE || /^tsconfig.*\.json$/.test(f ?? '')) && changed()))
  return () => {
    clearTimeout(timer)
    for (const w of watchers) w.close()
  }
}
