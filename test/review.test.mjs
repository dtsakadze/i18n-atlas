import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { REVIEW_FILE, Reviews } from '../dist/review.js'
import { Scanner } from '../dist/scan.js'
import { startServer } from '../dist/server.js'

function setup(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'atlas-'))
  fs.cpSync(fileURLToPath(new URL('../examples/shop', import.meta.url)), dir, { recursive: true })
  t.after(() => fs.rmSync(dir, { recursive: true }))
  const change = (locale, from, to) => {
    const file = path.join(dir, `locales/${locale}.json`)
    const content = fs.readFileSync(file, 'utf8')
    assert.ok(content.includes(from))
    fs.writeFileSync(file, content.replace(from, to))
  }
  const file = path.join(dir, REVIEW_FILE)
  return { dir, change, file, read: () => fs.readFileSync(file, 'utf8') }
}
const EN = { key: 'cart.title', locale: 'en', text: 'Your cart' }
const DE = { key: 'cart.title', locale: 'de', text: 'Dein Warenkorb' }

test('reviews: off without a file, then new until approved', (t) => {
  const { dir, read } = setup(t)
  const reviews = new Reviews(dir)
  const scan = new Scanner(dir).scan()
  assert.equal(reviews.status(scan), null)
  assert.equal(reviews.set(scan, [], true), 0)
  assert.equal(read(), '{}\n')
  assert.deepEqual(reviews.status(scan)['cart.title'], { en: { status: 'new' }, de: { status: 'new' } })
  assert.equal(reviews.set(scan, [EN, DE, { key: 'nope', locale: 'en', text: '' }, { ...EN, text: 'Old text on screen' }], true), 2)
  assert.equal(read(), '{\n  "cart.title": { "en": "Your cart", "de": "Dein Warenkorb" }\n}\n')
  assert.deepEqual(reviews.status(scan)['cart.title'], { en: { status: 'reviewed' }, de: { status: 'reviewed' } })
})

test('reviews: a missing translation has nothing to approve', (t) => {
  const { dir } = setup(t)
  const reviews = new Reviews(dir)
  const scan = new Scanner(dir).scan()
  const missing = scan.entries.find((e) => !e.values.de)
  reviews.set(scan, [{ key: missing.key, locale: 'de', text: '' }], true)
  assert.deepEqual(reviews.status(scan)[missing.key], { en: { status: 'new' } })
})

test('reviews: a changed text, and translations of a changed source, come back', (t) => {
  const { dir, change, read } = setup(t)
  const reviews = new Reviews(dir)
  const scanner = new Scanner(dir)
  reviews.set(scanner.scan(), [EN, DE], true)
  change('en', 'Your cart"', 'Your basket"')
  const scan = scanner.scan()
  const stale = { status: 'source', sourceWas: 'Your cart' }
  assert.deepEqual(reviews.status(scan)['cart.title'], { en: { status: 'changed', was: 'Your cart' }, de: stale })
  // Approving the new source does not approve its old translation.
  reviews.set(scan, [{ ...EN, text: 'Your basket' }], true)
  assert.deepEqual(reviews.status(scan)['cart.title'], { en: { status: 'reviewed' }, de: stale })
  assert.match(read(), /"de": \{ "text": "Dein Warenkorb", "source": "Your cart" \}/)
  reviews.set(scan, [DE], true)
  assert.match(read(), /"en": "Your basket", "de": "Dein Warenkorb" /)
})

test('reviews: a translation can be approved before its source', (t) => {
  const { dir } = setup(t)
  const reviews = new Reviews(dir)
  const scan = new Scanner(dir).scan()
  reviews.set(scan, [DE], true)
  assert.deepEqual(reviews.status(scan)['cart.title'], { en: { status: 'new' }, de: { status: 'reviewed' } })
  reviews.set(scan, [EN], true)
  reviews.set(scan, [EN], false)
  assert.deepEqual(reviews.status(scan)['cart.title'], { en: { status: 'new' }, de: { status: 'reviewed' } })
})

test('reviews: undo, but not over a change made elsewhere', (t) => {
  const { dir, file, read } = setup(t)
  const reviews = new Reviews(dir)
  const scan = new Scanner(dir).scan()
  reviews.set(scan, [EN], true)
  const before = read()
  reviews.set(scan, [DE], true)
  reviews.undo()
  assert.equal(read(), before)
  assert.throws(() => reviews.undo(), /no longer/)
  reviews.set(scan, [DE], true)
  fs.writeFileSync(file, '{}')
  assert.throws(() => reviews.undo(), /no longer/)
  assert.equal(read(), '{}')
})

test('reviews: texts that are gone are dropped; a broken file is never overwritten', (t) => {
  const { dir, file, read } = setup(t)
  const reviews = new Reviews(dir)
  const scan = new Scanner(dir).scan()
  fs.writeFileSync(file, '{ "gone": { "en": "x" } }')
  reviews.set(scan, [EN], true)
  assert.doesNotMatch(read(), /gone/)
  for (const broken of ['<<<<<<< HEAD\n{}', '[]', '{ "cart.title": { "en": 1 } }']) {
    fs.writeFileSync(file, broken)
    assert.throws(() => reviews.status(scan), /can't be read/)
    assert.throws(() => reviews.set(scan, [EN], true), /can't be read/)
    assert.equal(read(), broken)
  }
})

test('server: reviews through the dashboard, and saving a text approves it', async (t) => {
  const { dir, read } = setup(t)
  const { server, state, close } = startServer(dir, 0)
  t.after(close)
  await new Promise((r) => server.on('listening', r))
  const base = `http://localhost:${server.address().port}`
  const post = async (url, body, origin = base) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: origin === base ? `http://127.0.0.1:${server.address().port}` : origin },
      body: JSON.stringify(body),
    })
    return { status: res.status, ...(await res.json()) }
  }
  assert.equal(state.reviews, null)
  // Saving a text does not start reviews by itself.
  await post('/api/edit', { key: 'cart.empty', edits: [{ locale: 'en', variant: 0, text: 'Nothing here.', was: 'Your cart is empty.' }] })
  assert.equal(state.reviews, null)
  assert.equal((await post('/api/review', { approved: true, items: [EN] }, 'http://evil.test')).status, 403)
  assert.equal((await post('/api/review', { approved: 'yes', items: [] })).status, 409)
  assert.deepEqual(await post('/api/review', { approved: true, items: [EN, DE] }), { status: 200, error: null, count: 2 })
  assert.equal(state.reviews['cart.title'].de.status, 'reviewed')
  await post('/api/edit', { key: 'cart.title', edits: [{ locale: 'en', variant: 0, text: 'Basket', was: 'Your cart' }] })
  assert.equal(state.reviews['cart.title'].en.status, 'reviewed')
  assert.equal(state.reviews['cart.title'].de.status, 'source')
  assert.match(read(), /"en": "Basket"/)
  await post('/api/review', { approved: false, items: [{ ...EN, text: 'Basket' }] })
  assert.equal(state.reviews['cart.title'].en.status, 'new')
  await post('/api/review', { undo: true })
  assert.equal(state.reviews['cart.title'].en.status, 'reviewed')
})
