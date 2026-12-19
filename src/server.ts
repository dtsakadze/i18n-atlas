import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CONFIG_FILE, loadConfig, localesOf } from './config.js'
import { type Edit, EditError } from './edit.js'
import { Preview, previewHost } from './preview.js'
import { REVIEW_FILE, ReviewError, type ReviewItem, Reviews, textOf } from './review.js'
import { includeDirs, Scanner } from './scan.js'
import type { Config, Review, Scan } from './types.js'

const UI = fileURLToPath(new URL('../ui/', import.meta.url))
const FILES: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/components.js': ['components.js', 'text/javascript'],
  '/match.js': ['match.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
}

export type State = {
  version: number
  ms: number
  error: string | null
  scan: Scan | null
  preview: PreviewInfo | null
  /** Text key -> language -> review. Null until reviewing is started. */
  reviews: Record<string, Record<string, Review>> | null
  reviewError: string | null
}
/** Language -> host name, plus how page addresses name the language. */
type PreviewInfo = { hosts: Record<string, string>; path: string }

export function startServer(root: string, port: number, log: (line: string) => void = () => {}) {
  const scanner = new Scanner(root)
  const state: State = { version: 0, ms: 0, error: null, scan: null, preview: null, reviews: null, reviewError: null }
  const reviews = new Reviews(root)
  let config: Config | undefined
  const preview = new Preview(() => config)
  const clients = new Set<http.ServerResponse>()

  const publish = () => {
    state.reviewError = null
    try {
      state.reviews = state.scan && reviews.status(state.scan)
    } catch (e) {
      state.reviews = null
      state.reviewError = (e as Error).message
    }
    state.version++
    for (const c of clients) c.write(`data: ${state.version}\n\n`)
  }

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
    log(state.error ? `Scan failed: ${state.error}` : `Scanned ${state.scan!.entries.length} texts on ${state.scan!.pages.length} routes in ${state.ms} ms`)
    publish()
  }
  rescan()
  /** Files this server just wrote and already re-scanned. */
  const own = new Map<string, number>()
  const stopWatching = watch(root, rescan, (file) => own.get(file) === (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0))

  const write = async (req: http.IncomingMessage, res: http.ServerResponse, action: (body: string) => object) => {
    const reply = (status: number, error: string | null, result = {}) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error, ...result }))
    }
    // Only the dashboard may write: not other sites, and not the app inside a preview.
    if (req.headers.origin !== `http://${req.headers.host}` || req.headers['content-type'] !== 'application/json')
      return reply(403, 'Not allowed')
    let body = ''
    for await (const chunk of req.setEncoding('utf8')) if ((body += chunk).length > 5_000_000) return reply(413, 'Too long')
    try {
      reply(200, null, action(body))
    } catch (e) {
      reply(e instanceof EditError || e instanceof ReviewError ? 409 : 500, (e as Error).message)
    }
  }
  const mine = (file: string) => own.set(file, fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0)

  const edit = (body: string) => {
    const { key, edits } = parseEdit(body)
    for (const file of scanner.edit(key, edits)) mine(file)
    rescan()
    // Whoever wrote a text has reviewed it.
    const values = state.scan?.entries.find((e) => e.key === key)?.values
    if (!state.error && state.reviews && values) {
      const locales = [...new Set(edits.map((e) => e.locale))]
      reviews.set(state.scan!, locales.map((locale) => ({ key, locale, text: textOf(values[locale]) })), true)
      mine(reviews.file)
      publish()
    }
    return {}
  }

  const review = (body: string) => {
    const { undo, items, approved } = parseReview(body)
    if (!state.scan || state.error) throw new ReviewError('The last scan failed. Fix that first.')
    const count = undo ? 0 : reviews.set(state.scan, items, approved)
    if (undo) reviews.undo()
    mine(reviews.file)
    publish()
    return { count }
  }

  const server = http.createServer((req, res) => {
    const locale = preview.localeOf(req.headers.host)
    if (locale) return preview.handle(req, res, locale)
    // Only answer local names, so no website can read the app's source through DNS tricks.
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')) return void res.writeHead(403).end()
    preview.remember(req)
    const url = new URL(req.url ?? '/', 'http://localhost').pathname
    if (url === '/api/edit' && req.method === 'POST') return void write(req, res, edit).catch(() => res.destroy())
    if (url === '/api/review' && req.method === 'POST') return void write(req, res, review).catch(() => res.destroy())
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

function parseEdit(body: string): { key: string; edits: Edit[] } {
  let data: { key?: unknown; edits?: Partial<Edit>[] }
  try {
    data = JSON.parse(body)
  } catch {
    throw new EditError('Not a valid edit')
  }
  const ok =
    typeof data?.key === 'string' &&
    Array.isArray(data.edits) &&
    data.edits.every(
      (e) => typeof e?.locale === 'string' && Number.isInteger(e.variant) && typeof e.text === 'string' && typeof e.was === 'string',
    )
  if (!ok) throw new EditError('Not a valid edit')
  return data as { key: string; edits: Edit[] }
}

function parseReview(body: string): { undo: boolean; approved: boolean; items: ReviewItem[] } {
  let data: { undo?: unknown; approved?: unknown; items?: Partial<ReviewItem>[] }
  try {
    data = JSON.parse(body)
  } catch {
    throw new ReviewError('Not a valid review')
  }
  if (data?.undo === true) return { undo: true, approved: false, items: [] }
  const ok =
    typeof data?.approved === 'boolean' &&
    Array.isArray(data.items) &&
    data.items.every((i) => typeof i?.key === 'string' && typeof i.locale === 'string' && typeof i.text === 'string')
  if (!ok) throw new ReviewError('Not a valid review')
  return { undo: false, approved: data.approved as boolean, items: data.items as ReviewItem[] }
}

function watch(root: string, onChange: () => void, ignore: (file: string) => boolean): () => void {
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
    .map((d) => fs.watch(d, { recursive: true }, (_, f) => f && /\.(tsx?|jsx?|json)$/.test(f) && !ignore(path.join(d, f)) && changed()))
  watchers.push(fs.watch(root, (_, f) => (f === CONFIG_FILE || f === REVIEW_FILE || /^tsconfig.*\.json$/.test(f ?? '')) && !ignore(path.join(root, f!)) && changed()))
  return () => {
    clearTimeout(timer)
    for (const w of watchers) w.close()
  }
}
