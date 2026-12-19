import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Scanner } from '../dist/scan.js'
import { startServer } from '../dist/server.js'
import { match, pageFor } from '../ui/match.js'

function copy(t, name, files = {}) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'atlas-'))
  fs.cpSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), dir, { recursive: true })
  for (const [f, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), content)
  t.after(() => fs.rmSync(dir, { recursive: true }))
  return dir
}
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8')
const value = (s, key, locale) => s.entries.find((e) => e.key === key).values[locale]

test('typed: only the edited text changes, in its own quote style', (t) => {
  const dir = copy(t, 'typed')
  const before = read(dir, 'src/en.ts')
  const scanner = new Scanner(dir)
  scanner.scan()
  scanner.edit('home.title', [{ locale: 'en', variant: 0, text: "It's\nhome \\ `x` ${y}", was: 'Home' }])
  assert.equal(read(dir, 'src/en.ts'), before.replace("'Home'", "'It\\'s\\nhome \\\\ `x` ${y}'"))
  assert.equal(value(scanner.scan(), 'home.title', 'en').text, "It's\nhome \\ `x` ${y}")
})

test('typed: a byte order mark does not shift the edit', (t) => {
  const dir = copy(t, 'typed', { 'src/en-footer.ts': "\uFEFFexport const footer = { legal: 'Legal' }\n" })
  const scanner = new Scanner(dir)
  scanner.scan()
  scanner.edit('footer.legal', [{ locale: 'en', variant: 0, text: 'Terms', was: 'Legal' }])
  assert.equal(read(dir, 'src/en-footer.ts'), "\uFEFFexport const footer = { legal: 'Terms' }\n")
})

test('typed: variables stay variables; anything else in braces stays text', (t) => {
  const dir = copy(t, 'typed')
  const scanner = new Scanner(dir)
  scanner.scan()
  scanner.edit('home.hi', [{ locale: 'en', variant: 0, text: 'Yo {name} {process.exit()} ${name} `ok`', was: 'Hi {name}' }])
  assert.match(read(dir, 'src/en.ts'), /=> `Yo \$\{name\} \{process\.exit\(\)\} \$\$\{name\} \\`ok\\``/)
  assert.equal(value(scanner.scan(), 'home.hi', 'en').text, 'Yo {name} {process.exit()} ${name} `ok`')
})

test('typed: a plain text can gain a variable its function already receives', (t) => {
  const dir = copy(t, 'typed')
  const scanner = new Scanner(dir)
  scanner.scan()
  scanner.edit('home.hi', [{ locale: 'ka', variant: 0, text: 'გამარჯობა {_}', was: 'გამარჯობა' }])
  assert.match(read(dir, 'src/ka.ts'), /=> `გამარჯობა \$\{_\}`/)
  assert.deepEqual(value(scanner.scan(), 'home.hi', 'ka').params, ['#1'])
})

test('typed: one outcome of a condition, several languages at once, and split files', (t) => {
  const dir = copy(t, 'typed')
  const scanner = new Scanner(dir)
  scanner.scan()
  scanner.edit('count', [
    { locale: 'en', variant: 1, text: '{n} things', was: '{n} items' },
    { locale: 'ka', variant: 0, text: 'სულ {n}', was: '{n} ცალი' },
  ])
  scanner.edit('footer.legal', [{ locale: 'en', variant: 0, text: 'Terms', was: 'Legal' }])
  assert.match(read(dir, 'src/en.ts'), /n === 1 \? 'one' : `\$\{n\} things`/)
  assert.match(read(dir, 'src/ka.ts'), /`სულ \$\{n\}`/)
  assert.match(read(dir, 'src/en-footer.ts'), /legal: 'Terms'/)
})

test('typed: text assembled by code is marked as not editable and refused', (t) => {
  const dir = copy(t, 'typed', {
    'src/en-footer.ts': "const x = 'y'\nexport const footer = { legal: 'a' + x, mixed: (n: number) => `n ${n ? 'b' : 'c'}` }\n",
  })
  const scanner = new Scanner(dir)
  const s = scanner.scan()
  assert.equal(value(s, 'footer.legal', 'en').editable, false)
  assert.equal(value(s, 'footer.mixed', 'en').editable, false)
  assert.equal(value(s, 'home.title', 'en').editable, true)
  assert.throws(() => scanner.edit('footer.legal', [{ locale: 'en', variant: 0, text: 'x', was: 'a{x}' }]), /can't be edited/)
})

test('json: keeps the rest of the file byte for byte', (t) => {
  const source = '\uFEFF{\n\t"title": "Home",   "status": {"open":"Open", "closed" : "Closed"}\n}\n\n'
  const dir = copy(t, 'json', { 'locales/en/home.json': source })
  const scanner = new Scanner(dir)
  scanner.scan()
  scanner.edit('home.status.open', [{ locale: 'en', variant: 0, text: 'Say "hi" {{x}}', was: 'Open' }])
  assert.equal(read(dir, 'locales/en/home.json'), source.replace('"Open"', '"Say \\"hi\\" {{x}}"'))
})

test('a file changed since the scan is left alone, and so are the others', (t) => {
  const dir = copy(t, 'typed')
  const scanner = new Scanner(dir)
  scanner.scan()
  const ka = `// new line\n${read(dir, 'src/ka.ts')}`
  const en = read(dir, 'src/en.ts')
  fs.writeFileSync(path.join(dir, 'src/ka.ts'), ka)
  const edits = [
    { locale: 'en', variant: 0, text: 'A', was: 'Home' },
    { locale: 'ka', variant: 0, text: 'B', was: 'მთავარი' },
  ]
  assert.throws(() => scanner.edit('home.title', edits), /file changed/)
  assert.equal(read(dir, 'src/en.ts'), en)
  assert.equal(read(dir, 'src/ka.ts'), ka)
  assert.throws(() => scanner.edit('home.title', [{ locale: 'en', variant: 0, text: 'A', was: 'Old' }]), /text changed/)
})

test('server: only the dashboard itself may save; the result is there at once', async (t) => {
  const dir = copy(t, 'json')
  const config = JSON.parse(read(dir, 'i18n-atlas.config.json'))
  fs.writeFileSync(path.join(dir, 'i18n-atlas.config.json'), JSON.stringify({ ...config, preview: { url: 'http://localhost:1' } }))
  const app = startServer(dir, 0)
  t.after(() => app.close())
  await new Promise((r) => app.server.once('listening', r))
  const { port } = app.server.address()
  const save = (text, was, headers = {}) =>
    new Promise((resolve) => {
      const own = { host: `localhost:${port}`, origin: `http://localhost:${port}`, 'content-type': 'application/json' }
      http
        .request({ host: '127.0.0.1', port, path: '/api/edit', method: 'POST', headers: { ...own, ...headers } }, (res) => {
          let body = ''
          res.on('data', (c) => (body += c)).on('end', () => resolve({ status: res.statusCode, body }))
        })
        .end(JSON.stringify({ key: 'home.title', edits: [{ locale: 'en', variant: 0, text, was }] }))
    })
  const before = read(dir, 'locales/en/home.json')
  assert.equal((await save('X', 'Home', { origin: 'http://evil.example' })).status, 403)
  assert.equal((await save('X', 'Home', { origin: `http://en.localhost:${port}` })).status, 403)
  assert.equal((await save('X', 'Home', { 'content-type': 'text/plain' })).status, 403)
  assert.equal(read(dir, 'locales/en/home.json'), before)
  assert.equal((await save('New', 'Home')).status, 200)
  assert.equal(value(app.state.scan, 'home.title', 'en').text, 'New')
  assert.equal((await save('Newer', 'New')).status, 200)
  assert.equal((await save('X', 'Home')).status, 409)
  assert.equal(JSON.parse(read(dir, 'locales/en/home.json')).title, 'Newer')
})

const entries = Object.entries({
  'a.save': 'Save',
  'b.save': 'Save',
  'a.hi': 'Hi {name}!',
  'a.open': 'Open now',
  'a.closes': 'Closes {time}',
  'a.only': '{name}',
  'a.rich': 'Read our <link>terms</link>',
  'b.far': 'Far away',
}).map(([key, text]) => ({ key, values: { en: { text }, de: null } }))
const onPage = new Set(['a.save', 'a.hi', 'a.open', 'a.closes', 'a.only', 'a.rich'])
const find = (text, slots) => match([{ text, slot: 'button' }], entries, 'en', onPage, slots)

test('matching: this page first, variables filled in, combined and rich texts', () => {
  assert.deepEqual(find(' Save\n'), ['a.save'])
  assert.deepEqual(find('Hi Ana!'), ['a.hi'])
  assert.deepEqual(find('Open now · Closes 23:00'), ['a.closes', 'a.open'])
  assert.deepEqual(find('terms'), ['a.rich'])
  assert.deepEqual(find('Far away'), ['b.far'])
  assert.deepEqual(find('Khinkali Corner'), [])
})

test('matching: equal texts are all offered, the one in the same kind of element first', () => {
  const both = new Set(['a.save', 'b.save'])
  const slots = (key) => (key === 'b.save' ? ['button'] : ['h1'])
  assert.deepEqual(match([{ text: 'Save', slot: 'button' }], entries, 'en', both, slots), ['b.save', 'a.save'])
})

test('page addresses find their page', () => {
  const pages = ['/', '/r/$slug', '/r/new', '/orders/:id', '/docs/$'].map((path) => ({ path }))
  const at = (p) => pageFor(p, pages)?.path
  assert.equal(at('/?q=1'), '/')
  assert.equal(at('/r/khinkali'), '/r/$slug')
  assert.equal(at('/r/new/'), '/r/new')
  assert.equal(at('/orders/7#x'), '/orders/:id')
  assert.equal(at('/docs/a/b'), '/docs/$')
  assert.equal(at('/nope/x/y'), undefined)
})
