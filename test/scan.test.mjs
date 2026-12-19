import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Scanner } from '../dist/scan.js'
import { startServer } from '../dist/server.js'

const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))
const scan = (name) => new Scanner(fixture(name)).scan()
const entry = (s, key) => s.entries.find((e) => e.key === key)
const page = (s, id) => s.pages.find((p) => p.id === id)
const copy = (t, name) => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'atlas-'))
  fs.cpSync(fixture(name), dir, { recursive: true })
  t.after(() => fs.rmSync(dir, { recursive: true }))
  return dir
}

test('typed: each page lists exactly the texts it can show', () => {
  const s = scan('typed')
  assert.deepEqual(page(s, '/').keys.toSorted(), [
    'alias.one', 'alias.two', 'card.used', 'errors.x', 'errors.y', 'home.hi', 'home.title', 'kinds.a', 'kinds.b',
  ])
  assert.deepEqual(page(s, '/shop/').keys.toSorted(), ['brand', 'count', 'days.0', 'days.1'])
  assert.deepEqual(page(s, '__root__').keys, ['footer.legal'])
})

test('typed: routes, layouts and API routes', () => {
  const s = scan('typed')
  assert.deepEqual(s.pages.map((p) => [p.id, p.path, p.kind]), [
    ['__root__', 'All pages', 'layout'],
    ['/', '/', 'page'],
    ['/shop', '/shop', 'layout'],
    ['/shop/', '/shop', 'page'],
  ])
  assert.deepEqual(page(s, '/shop/').layouts, ['__root__', '/shop'])
})

test('typed: placement and component chain', () => {
  const s = scan('typed')
  const card = page(s, '/').blocks.find((b) => b.component === 'Card')
  assert.deepEqual(card.chain, ['Home', 'Card'])
  assert.equal(s.usages[card.usages[0]].slot, 'h2 title')
  assert.equal(s.usages.find((u) => u.keys[0] === 'errors.x').pattern, 'errors.*')
})

test('typed: functions read as templates and variants', () => {
  const s = scan('typed')
  assert.equal(entry(s, 'home.hi').values.en.text, 'Hi {name}')
  assert.deepEqual(entry(s, 'count').values.en.variants, [
    { when: 'n === 1', text: 'one' },
    { when: 'otherwise', text: '{n} items' },
  ])
})

test('typed: issues', () => {
  const s = scan('typed')
  const issues = (k) => entry(s, k).issues
  assert.deepEqual(issues('home.title'), [])
  assert.deepEqual(issues('home.hi'), ['params'])
  assert.deepEqual(issues('count'), [])
  assert.deepEqual(issues('errors.y'), ['missing'])
  assert.deepEqual(issues('brand'), ['same'])
  assert.deepEqual(issues('unused'), ['empty', 'unused'])
  assert.deepEqual(issues('kinds.c'), ['unused'])
  assert.deepEqual(issues('alias.three'), ['unused'])
})

test('json: namespaces, templates, plurals, Trans and lazy imports', () => {
  const s = scan('json')
  assert.deepEqual(s.locales, ['en', 'de'])
  assert.deepEqual(page(s, '/').keys.toSorted(), [
    'common.bye', 'common.items_one', 'common.items_other', 'common.ok', 'home.nope', 'home.status.closed', 'home.status.open', 'home.title',
  ])
  assert.deepEqual(entry(s, 'home.nope').issues, ['undefined'])
  assert.deepEqual(entry(s, 'home.status.closed').issues, ['missing'])
  assert.deepEqual(entry(s, 'common.items_one').issues, [])
  assert.deepEqual(entry(s, 'common.bye').issues, ['params'])
  assert.deepEqual(s.unresolved.map((u) => u.code), ['t(key)'])
})

test('same code gives byte-identical output', () => {
  for (const f of ['typed', 'json']) assert.equal(JSON.stringify(scan(f)), JSON.stringify(scan(f)))
})

test('a re-scan picks up edits and matches a fresh scan', (t) => {
  const dir = copy(t, 'typed')
  const scanner = new Scanner(dir)
  scanner.scan()
  const file = path.join(dir, 'src/routes/shop/index.tsx')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('t.brand', 't.unused'))
  const again = scanner.scan()
  assert.deepEqual(entry(again, 'brand').pages, [])
  assert.deepEqual(entry(again, 'unused').pages, ['/shop/'])
  assert.equal(JSON.stringify(again), JSON.stringify(new Scanner(dir).scan()))
})

test('config mistakes give a clear error', (t) => {
  const dir = copy(t, 'typed')
  const file = path.join(dir, 'i18n-atlas.config.json')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"export": "ka"', '"export": "nope"'))
  assert.throws(() => new Scanner(dir).scan(), /no exported object "nope"/)
  fs.rmSync(file)
  assert.throws(() => new Scanner(dir).scan(), /No i18n-atlas.config.json/)
})

test('server: live re-scan on save, keeps last good scan, local hosts only', async (t) => {
  const dir = copy(t, 'json')
  const app = startServer(dir, 0)
  t.after(() => app.close())
  await new Promise((r) => app.server.once('listening', r))
  const { port } = app.server.address()
  const state = async () => (await fetch(`http://localhost:${port}/api/state`)).json()
  const until = async (ok) => {
    for (let i = 0; i < 100; i++) {
      const s = await state()
      if (ok(s)) return s
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.fail('no update within 5 s')
  }
  assert.equal((await state()).version, 1)
  await new Promise((r) => setTimeout(r, 200))

  const dict = path.join(dir, 'locales/de/home.json')
  fs.writeFileSync(dict, '{ "title": "Neu", "status": { "open": "Offen" } }')
  await until((s) => entry(s.scan, 'home.title').values.de.text === 'Neu')

  fs.writeFileSync(path.join(dir, 'i18n-atlas.config.json'), '{')
  const broken = await until((s) => s.error)
  assert.equal(entry(broken.scan, 'home.title').values.de.text, 'Neu')

  const status = await new Promise((r) =>
    http.get({ port, host: '127.0.0.1', path: '/api/state', headers: { host: 'evil.example' } }, (res) => r(res.resume().statusCode)),
  )
  assert.equal(status, 403)
})

test('the example in the README shows what it says', () => {
  const s = new Scanner(fileURLToPath(new URL('../examples/shop', import.meta.url))).scan()
  assert.deepEqual(Object.fromEntries(s.entries.filter((e) => e.issues.length).map((e) => [e.key, e.issues])), {
    'cart.coupon': ['unused'],
    'order.status.delivered': ['missing'],
    'order.title': ['params'],
  })
  assert.deepEqual(entry(s, 'product.add').pages, ['/', '/cart'])
})
