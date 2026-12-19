import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../dist/config.js'
import { startServer } from '../dist/server.js'

const listen = (server) =>
  new Promise((r) => (server.listening ? r(server.address().port) : server.once('listening', () => r(server.address().port))))

function setup(t, preview) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'atlas-'))
  fs.cpSync(fileURLToPath(new URL('./fixtures/json', import.meta.url)), dir, { recursive: true })
  const file = path.join(dir, 'i18n-atlas.config.json')
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), preview }))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  return dir
}

async function start(t) {
  const seen = []
  const app = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, ...req.headers })
    if (req.url === '/old') return void res.writeHead(302, { location: `http://${req.headers.host}/new` }).end()
    if (req.url === '/data') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"a":"<head>"}')
    res.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'none'" })
    res.write('<html><he')
    res.end('ad><title>მთავარი</title></head></html>')
  })
  app.on('upgrade', (req, socket) => {
    seen.push({ url: req.url, ...req.headers })
    socket.write('HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n')
    socket.pipe(socket)
  })
  app.listen(0, 'localhost')
  t.after(() => (app.close(), app.closeAllConnections()))
  const appPort = await listen(app)
  const atlas = startServer(setup(t, { url: `http://localhost:${appPort}`, cookie: 'lang' }), 0)
  t.after(() => atlas.close())
  const port = await listen(atlas.server)
  const request = (host, url, { method = 'GET', headers = {} } = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: url, method, headers: { host: `${host}:${port}`, ...headers } }, (res) => {
        let body = ''
        res.setEncoding('utf8').on('data', (c) => (body += c)).on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
      })
      req.on('upgrade', (res, socket) => resolve({ status: 101, socket })).on('error', reject).end()
    })
  return { seen, appPort, port, request, app }
}

test('each language host gets its own language cookie, over any other value', async (t) => {
  const { seen, request, appPort } = await start(t)
  await request('de.localhost', '/x?y=1', { headers: { cookie: 'lang=en; theme=dark' } })
  await request('en.localhost', '/x')
  assert.equal(seen[0].cookie, 'lang=de; theme=dark')
  assert.equal(seen[0]['accept-language'], 'de')
  assert.equal(seen[0].host, `localhost:${appPort}`)
  assert.equal(seen[0].url, '/x?y=1')
  assert.equal(seen[1].cookie, 'lang=en')
})

test('previews share the sign-in the browser has for localhost', async (t) => {
  const { seen, request } = await start(t)
  await request('localhost', '/api/hello', { headers: { cookie: 'session=abc; lang=en' } })
  await request('de.localhost', '/')
  assert.equal(seen[0].cookie, 'session=abc; lang=de')
  await request('localhost', '/api/hello')
  await request('de.localhost', '/')
  assert.equal(seen[1].cookie, 'lang=de')
})

test('pages can be framed, carry the pane script, and keep their text intact', async (t) => {
  const { request } = await start(t)
  const page = await request('de.localhost', '/')
  assert.equal(page.body, '<html><head><script async src="/__i18n-atlas/pane.js"></script><title>მთავარი</title></head></html>')
  assert.equal(page.headers['x-frame-options'], undefined)
  assert.equal(page.headers['content-security-policy'], undefined)
  assert.equal((await request('de.localhost', '/data')).body, '{"a":"<head>"}')
  assert.equal((await request('de.localhost', '/__i18n-atlas/pane.js')).status, 200)
})

test('redirects stay inside the preview', async (t) => {
  const { request, port } = await start(t)
  assert.equal((await request('de.localhost', '/old')).headers.location, `http://de.localhost:${port}/new`)
})

test('other sites cannot post or open sockets through the preview', async (t) => {
  const { seen, request, port, appPort } = await start(t)
  for (const headers of [{}, { origin: 'http://evil.example' }])
    assert.equal((await request('de.localhost', '/x', { method: 'POST', headers })).status, 403)
  await assert.rejects(request('de.localhost', '/ws', { headers: { origin: 'http://evil.example', connection: 'Upgrade', upgrade: 'websocket' } }))
  assert.equal(seen.length, 0)
  const own = { origin: `http://de.localhost:${port}` }
  assert.equal((await request('de.localhost', '/x', { method: 'POST', headers: own })).status, 200)
  assert.equal(seen[0].origin, `http://localhost:${appPort}`)
})

test('websockets pass through, for hot reload', async (t) => {
  const { request, port } = await start(t)
  const { socket } = await request('de.localhost', '/ws', {
    headers: { origin: `http://de.localhost:${port}`, connection: 'Upgrade', upgrade: 'websocket' },
  })
  socket.write('ping')
  assert.equal(await new Promise((r) => socket.once('data', (d) => r(String(d)))), 'ping')
  socket.destroy()
})

test('an app that is not running gives a readable page; unknown languages are refused', async (t) => {
  const { request, app } = await start(t)
  assert.equal((await request('fr.localhost', '/')).status, 403)
  app.close()
  app.closeAllConnections()
  const res = await request('de.localhost', '/')
  assert.equal(res.status, 502)
  assert.match(res.body, /No answer from the app/)
})

test('preview.url must be local', (t) => {
  for (const url of ['https://example.com', 'http://localhost.evil.example:3000', 'nope'])
    assert.throws(() => loadConfig(setup(t, { url })), /must be a local address/)
  assert.ok(loadConfig(setup(t, { url: 'http://localhost:3000' })))
})
