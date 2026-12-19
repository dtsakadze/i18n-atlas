const ISSUES = {
  missing: 'Missing translation',
  undefined: 'Not in dictionary',
  empty: 'Empty',
  params: 'Different variables',
  same: 'Same in both languages',
  unused: 'Unused',
}
const $ = (id) => document.getElementById(id)

let scan = null
let entries = new Map()
let pages = new Map()
let changed = new Set()
let filter = null
let query = ''
const open = new Set()

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else el.setAttribute(k, v === true ? '' : v)
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false))
  return el
}

const viewId = () => decodeURIComponent(location.hash.slice(1)) || 'all'
const linkTo = (id) => `#${encodeURIComponent(id)}`
const languageName = (code) => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code)
  } catch {
    return code
  }
}

/* ---------- filtering ---------- */

const searchable = (e) =>
  [e.key, ...Object.values(e.values).map((v) => v?.text ?? '')].join('\n').toLowerCase()

function passes(e) {
  if (filter === 'shared' ? e.pages.length < 2 : filter && !e.issues.includes(filter)) return false
  return !query || searchable(e).includes(query.toLowerCase())
}

/* ---------- pieces ---------- */

function highlight(text) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1
  if (at < 0) return [text]
  return [text.slice(0, at), h('mark', {}, text.slice(at, at + query.length)), text.slice(at + query.length)]
}

const withVariables = (text) =>
  text
    .split(/(\{\{?[^{}]+\}?\})/)
    .filter(Boolean)
    .flatMap((part) => (/^\{.*\}$/.test(part) ? h('span', { class: 'var' }, part) : highlight(part)))

function textCell(value, locale) {
  const cell = h('div', { class: 'text', lang: locale, 'data-lang': languageName(locale) })
  if (!value) cell.append(h('span', { class: 'none', lang: 'en' }, 'Missing'))
  else if (!value.text.trim()) cell.append(h('span', { class: 'none', lang: 'en' }, 'Empty'))
  else if (value.variants)
    for (const v of value.variants)
      cell.append(h('div', {}, h('span', { class: 'when', lang: 'en' }, v.when === 'otherwise' ? 'otherwise' : `if ${v.when}`), withVariables(v.text)))
  else cell.append(...withVariables(value.text))
  if (value) cell.title = `${value.file}:${value.line}`
  return cell
}

function row(e, usages, member, scope) {
  const id = `${scope}|${e.key}`
  const where = [...new Set(usages.map((u) => `${u.slot}, line ${u.line}`))]
  const places = [...e.layouts, ...e.pages]
  const tags = e.issues.filter((i) => i !== 'missing' && i !== 'empty')
  const el = h(
    'div',
    { class: `row${member ? ' member' : ''}${changed.has(e.key) ? ' changed' : ''}` },
    h(
      'div',
      {},
      h('code', {}, highlight(e.key)),
      where.map((w) => h('div', { class: 'where' }, w)),
      tags.length > 0 && h('div', {}, tags.map((i) => h('span', { class: 'tag' }, i === 'same' && scan.locales.length > 2 ? 'Same as source' : ISSUES[i]))),
      places.length > 1 &&
        h(
          'button',
          {
            class: 'pages',
            'aria-expanded': String(open.has(id)),
            onclick: () => {
              open.has(id) ? open.delete(id) : open.add(id)
              render()
            },
          },
          `Used in ${places.length} places`,
        ),
      places.length === 0 && e.usages.length > 0 && h('div', { class: 'where' }, 'Used in code no page reaches'),
    ),
    scan.locales.map((l) => textCell(e.values[l], l)),
  )
  if (open.has(id) && places.length > 1)
    el.append(h('div', { class: 'usedon' }, places.map((p) => h('a', { href: linkTo(p) }, label(pages.get(p))))))
  return el
}

const label = (p) => (p.kind === 'layout' ? `${p.path} (layout)` : p.path)

const head = () =>
  h('div', { class: 'row head' }, h('div', {}, 'Key and place'), scan.locales.map((l) => h('div', {}, languageName(l))))

/** One component: exact texts in code order; runtime-picked ones under their pattern. */
function block(b, scope) {
  const byKey = new Map()
  const groups = new Map()
  for (const id of b.usages) {
    const u = scan.usages[id]
    if (!u.pattern) {
      const key = u.keys[0]
      byKey.has(key) ? byKey.get(key).push(u) : byKey.set(key, [u])
    } else groups.has(u.pattern) ? groups.get(u.pattern).push(u) : groups.set(u.pattern, [u])
  }
  const body = []
  for (const [key, usages] of byKey) if (passes(entries.get(key))) body.push(row(entries.get(key), usages, false, `${scope}|${b.component}`))
  for (const [pattern, usages] of groups) {
    const rows = usages[0].keys.filter((k) => passes(entries.get(k)))
    if (!rows.length) continue
    const where = [...new Set(usages.map((u) => `${u.slot}, line ${u.line}`))].join('; ')
    body.push(
      h('div', { class: 'group' }, `Shows one of ${usages[0].keys.length}, picked at runtime: `, h('code', {}, pattern), ` (${where})`),
      ...rows.map((k) => row(entries.get(k), [], true, `${scope}|${b.component}|${pattern}`)),
    )
  }
  if (!body.length) return null
  const name = b.component === 'Route' ? 'Route options' : b.component
  return h(
    'section',
    {},
    h('h2', {}, name),
    h('p', { class: 'path' }, [b.chain.length > 1 && `${b.chain.join(' → ')} · `, `${b.file}:${b.line}`]),
    head(),
    body,
  )
}

/* ---------- views ---------- */

function currentKeys(view) {
  if (view === 'all') return scan.entries
  const p = pages.get(view)
  const keys = new Set([p, ...p.layouts.map((l) => pages.get(l)).filter(Boolean)].flatMap((x) => x.keys))
  return [...keys].map((k) => entries.get(k))
}

function renderNav(view) {
  const link = (id, text, count) =>
    h('a', { href: linkTo(id), 'aria-current': view === id && 'page' }, h('span', {}, text), h('span', { class: 'count' }, String(count)))
  const of = (kind) => scan.pages.filter((p) => p.kind === kind)
  $('nav').replaceChildren(
    link('all', 'All texts', scan.entries.length),
    h('h2', {}, 'Pages'),
    ...of('page').map((p) => link(p.id, p.path, p.keys.length)),
    ...(of('layout').length ? [h('h2', {}, 'Layouts'), ...of('layout').map((p) => link(p.id, p.path, p.keys.length))] : []),
  )
}

function renderFilters(list) {
  const count = (f) => list.filter((e) => (f === 'shared' ? e.pages.length > 1 : e.issues.includes(f))).length
  const names = { ...ISSUES, shared: 'On several pages' }
  if (scan.locales.length > 2) names.same = 'Same as source'
  $('filters').replaceChildren(
    ...Object.entries(names)
      .filter(([f]) => count(f) > 0 || filter === f)
      .map(([f, name]) =>
        h(
          'button',
          {
            'aria-pressed': String(filter === f),
            onclick: () => {
              filter = filter === f ? null : f
              render()
            },
          },
          `${name} ${count(f)}`,
        ),
      ),
  )
}

function render() {
  if (!scan) return
  let view = viewId()
  if (view !== 'all' && !pages.has(view)) view = 'all'
  document.documentElement.style.setProperty('--langs', scan.locales.length)
  const list = currentKeys(view)
  renderNav(view)
  renderFilters(list)
  const content = []

  if (view === 'all') {
    $('title').textContent = 'All texts'
    $('subtitle').textContent = `${scan.entries.length} texts in ${scan.locales.map(languageName).join(', ')}`
    const rows = scan.entries.filter(passes)
    if (rows.length) content.push(h('section', {}, head(), rows.map((e) => row(e, [], false, 'all'))))
    if (scan.unresolved.length && !filter && !query)
      content.push(
        h(
          'section',
          {},
          h('h2', {}, 'Keys that could not be read'),
          h('p', { class: 'path' }, 'The key is built entirely at runtime, so these may make a text look unused.'),
          scan.unresolved.map((u) => h('div', { class: 'group' }, h('code', {}, u.code), ` ${u.file}:${u.line}`)),
        ),
      )
  } else {
    const p = pages.get(view)
    const layouts = p.layouts.map((l) => pages.get(l)).filter(Boolean)
    $('title').textContent = p.path
    $('subtitle').textContent = p.file
    content.push(...p.blocks.map((b) => block(b, p.id)).filter(Boolean))
    if (!p.keys.length) content.push(h('p', { class: 'empty' }, 'This page uses no translated texts of its own.'))
    for (const l of layouts) {
      const blocks = l.blocks.map((b) => block(b, l.id)).filter(Boolean)
      if (!blocks.length) continue
      const id = `layout|${l.id}`
      content.push(
        h(
          'details',
          {
            class: 'layout',
            open: open.has(id) || !!filter || !!query,
            ontoggle: (ev) => (ev.target.open ? open.add(id) : open.delete(id)),
          },
          h('summary', {}, `From the layout: ${l.path} (${l.keys.length})`),
          blocks,
        ),
      )
    }
  }
  if (!content.length) content.push(h('p', { class: 'empty' }, 'No texts match. Clear the search or filter to see all.'))
  $('content').replaceChildren(...content)
}

/* ---------- live updates ---------- */

async function load() {
  const state = await (await fetch('/api/state')).json()
  $('error').hidden = !state.error
  $('error').textContent = state.error ? `Scan failed, showing the last good one. ${state.error}` : ''
  if (!state.scan) return
  const before = entries
  scan = state.scan
  entries = new Map(scan.entries.map((e) => [e.key, e]))
  pages = new Map(scan.pages.map((p) => [p.id, p]))
  const texts = (e) => JSON.stringify(scan.locales.map((l) => e?.values[l]?.text))
  changed = before.size ? new Set(scan.entries.filter((e) => texts(e) !== texts(before.get(e.key))).map((e) => e.key)) : new Set()
  $('name').textContent = scan.name
  document.title = `${scan.name} texts`
  render()
  changed = new Set()
  $('status').textContent = `Live, scanned in ${state.ms} ms`
}

let shown = -1
const events = new EventSource('/api/events')
events.onmessage = (e) => {
  if (Number(e.data) === shown) return void ($('status').textContent = 'Live')
  shown = Number(e.data)
  load()
}
events.onerror = () => ($('status').textContent = 'Disconnected, retrying')
addEventListener('hashchange', () => {
  render()
  document.querySelector('main').scrollTop = 0
})
$('search').addEventListener('input', (e) => {
  query = e.target.value.trim()
  render()
})
