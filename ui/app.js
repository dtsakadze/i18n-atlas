import { componentId, componentsOf, pagesShowing, sections } from '/components.js'
import { match, pageFor } from '/match.js'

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
let components = new Map()
/** What the sidebar lists: 'pages' or 'components'. */
let browse = localStorage.getItem('browse') === 'components' ? 'components' : 'pages'
let changed = new Set()
let filter = null
let query = ''
const open = new Set()
let preview = null
/** Key -> language -> review; null until reviewing is started. */
let reviews = null
let reviewError = null
let hidden = new Set(JSON.parse(localStorage.getItem('hidden-languages') ?? '[]'))

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else el.setAttribute(k, v === true ? '' : v)
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== ''))
  return el
}

const viewId = () => decodeURIComponent(location.hash.slice(1).split('?')[0]) || 'all'
const previewing = () => location.hash.includes('?preview')
/** Key of the text to point out in the preview, from `?preview&text=home.title`. */
const textId = () => decodeURIComponent(location.hash.split('?preview&text=')[1] ?? '') || null
const linkTo = (id, withPreview = false) => `#${encodeURIComponent(id)}${withPreview ? '?preview' : ''}`
const linkToText = (page, key) => `${linkTo(page, true)}&text=${encodeURIComponent(key)}`
const shownLocales = () => {
  const shown = scan.locales.filter((l) => !hidden.has(l))
  return shown.length ? shown : scan.locales
}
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

const reviewOf = (e, locale) => reviews?.[e.key]?.[locale]
const needsReview = (e) => shownLocales().some((l) => (reviewOf(e, l)?.status ?? 'reviewed') !== 'reviewed')

const FILTERS = { review: needsReview, shared: (e) => e.pages.length > 1 }
const fits = (e, f) => (FILTERS[f] ? FILTERS[f](e) : e.issues.includes(f))

function passes(e) {
  if (filter && !fits(e, filter)) return false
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

const check = () => svg('<path d="m6 12.5 4 4 8-9"/>')

/** Approves one text in one language, or takes that back. */
function reviewMark(e, locale) {
  const review = reviewOf(e, locale)
  if (!review) return null
  const done = review.status === 'reviewed'
  const name = `${e.key} in ${languageName(locale)}`
  return h(
    'button',
    {
      class: `review${done ? '' : ' todo'}`,
      title: done ? 'Reviewed. Click to mark as not reviewed' : 'Approve',
      'aria-label': done ? `Mark ${name} as not reviewed` : `Approve ${name}`,
      'data-key': e.key,
      'data-locale': locale,
      onclick: (ev) => {
        ev.stopPropagation()
        sendReview({ approved: !done, items: [{ key: e.key, locale }] })
      },
    },
    check(),
  )
}

/** What changed since the text was approved. */
function reviewNote(e, locale) {
  const review = reviewOf(e, locale)
  if (!review || review.status === 'reviewed' || review.status === 'new') return null
  return h(
    'div',
    { class: 'was', lang: 'en' },
    review.was !== undefined && h('div', {}, 'Was: ', h('del', { lang: locale }, review.was || '(empty)')),
    review.sourceWas !== undefined &&
      h('div', {}, `${languageName(scan.sourceLocale)} was: `, h('del', { lang: scan.sourceLocale }, review.sourceWas || '(missing)')),
  )
}

const textToReview = (value) => (value.variants ? value.variants.map((v) => `[${v.when}] ${v.text}`).join('\n') : value.text)

async function sendReview({ undo, approved, items = [] }) {
  const body = undo ? { undo } : { approved, items: items.map((i) => ({ ...i, text: textToReview(entries.get(i.key).values[i.locale]) })) }
  let result
  try {
    const res = await fetch('/api/review', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    result = await res.json()
    if (!result.error) await load()
  } catch {
    result = { error: 'No answer from i18n-atlas. Is it still running?' }
  }
  if (result.error) return toast(result.error)
  if (undo) return toast('Undone')
  const n = result.count
  const skipped = items.length - n
  if (items.length)
    toast(`${n} ${n === 1 ? 'text' : 'texts'} ${approved ? 'approved' : 'marked as not reviewed'}${skipped ? `, ${skipped} skipped because they just changed` : ''}`, n > 0)
}

let toastTimer
function toast(text, canUndo = false) {
  clearTimeout(toastTimer)
  $('toast').hidden = false
  $('toast').replaceChildren(text, canUndo ? h('button', { onclick: () => sendReview({ undo: true }) }, 'Undo') : '')
  toastTimer = setTimeout(() => ($('toast').hidden = true), 8000)
}

/** Approves what is on screen: not what a filter, a hidden language or a closed layout leaves out. */
function approveShown() {
  const items = new Map()
  for (const b of $('content').querySelectorAll('.review.todo'))
    if (b.checkVisibility()) items.set(JSON.stringify([b.dataset.key, b.dataset.locale]), { key: b.dataset.key, locale: b.dataset.locale })
  if (items.size) sendReview({ approved: true, items: [...items.values()] })
}

/** Shown until the first choice, which creates the file reviews are kept in. */
function renderStart() {
  $('start').hidden = !!reviews || !!reviewError
  const everything = () => scan.entries.flatMap((e) => scan.locales.filter((l) => e.values[l]).map((locale) => ({ key: e.key, locale })))
  $('start').replaceChildren(
    h('span', {}, 'Keep track of which texts you have reviewed?'),
    h('button', { onclick: () => sendReview({ approved: true, items: [] }) }, 'Review them all'),
    h('button', { onclick: () => sendReview({ approved: true, items: everything() }) }, 'Only new and changed ones'),
  )
}

function textCell(value, locale, onedit) {
  const onclick = () => {
    // Selecting text to copy it is not a click.
    if (getSelection().isCollapsed) onedit()
  }
  const cell = h('div', { class: 'text', lang: locale, 'data-lang': languageName(locale), onclick })
  if (!value) cell.append(h('span', { class: 'none', lang: 'en' }, 'Missing'))
  else if (!value.text.trim()) cell.append(h('span', { class: 'none', lang: 'en' }, 'Empty'))
  else if (value.variants)
    for (const v of value.variants)
      cell.append(h('div', {}, h('span', { class: 'when', lang: 'en' }, v.when === 'otherwise' ? 'otherwise' : `if ${v.when}`), withVariables(v.text)))
  else cell.append(...withVariables(value.text))
  cell.title = value ? `Click to edit. ${value.file}:${value.line}` : 'Click to edit'
  return cell
}

function svg(shapes) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.setAttribute('aria-hidden', 'true')
  icon.innerHTML = shapes
  return icon
}
const eye = () => svg('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>')

function row(e, usages, member, scope) {
  const id = `${scope}|${e.key}`
  const where = [...new Set(usages.map((u) => `${u.slot}, line ${u.line}`))]
  const places = [...e.layouts, ...e.pages]
  const tags = e.issues.filter((i) => i !== 'missing' && i !== 'empty')
  const editingThis = inline?.id === id
  const showing = pageOfText(e)
  const el = h(
    'div',
    { class: `row${member ? ' member' : ''}${changed.has(e.key) ? ' changed' : ''}` },
    h(
      'div',
      {},
      h('code', {}, highlight(e.key)),
      !editingThis && h('button', { class: 'edit', 'aria-label': `Edit ${e.key}`, onclick: () => openInline(id, e.key) }, 'Edit'),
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
    editingThis
      ? inline.host
      : shownLocales().map((l) => {
          const cell = textCell(e.values[l], l, () => openInline(id, e.key, l))
          return h('div', { class: 'cell' }, cell, reviewMark(e, l), reviewNote(e, l))
        }),
    showing &&
      h(
        'button',
        {
          class: 'show',
          title: 'Show on page',
          'aria-label': `Show ${e.key} on page`,
          onclick: () => {
            origins = { hash: location.hash, top: document.querySelector('main').scrollTop }
            location.hash = linkToText(showing.id, e.key)
          },
        },
        eye(),
      ),
  )
  if (open.has(id) && places.length > 1)
    el.append(h('div', { class: 'usedon' }, places.map((p) => h('a', { href: linkTo(p) }, label(pages.get(p))))))
  return el
}

const componentName = (c) => (c.component === 'Route' ? (pages.get([...c.pages, ...c.layouts][0])?.path ?? c.file) : c.component)

const label = (p) => (p.kind === 'layout' ? `${p.path} (layout)` : p.path)

const head = () =>
  h('div', { class: 'row head' }, h('div', {}, 'Key and place'), shownLocales().map((l) => h('div', {}, languageName(l))))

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
  for (const [key, usages] of byKey) if (passes(entries.get(key))) body.push(row(entries.get(key), usages, false, `${scope}|${componentId(b)}`))
  for (const [pattern, usages] of groups) {
    const rows = usages[0].keys.filter((k) => passes(entries.get(k)))
    if (!rows.length) continue
    const where = [...new Set(usages.map((u) => `${u.slot}, line ${u.line}`))].join('; ')
    body.push(
      h('div', { class: 'group' }, `Shows one of ${usages[0].keys.length}, picked at runtime: `, h('code', {}, pattern), ` (${where})`),
      ...rows.map((k) => row(entries.get(k), [], true, `${scope}|${componentId(b)}|${pattern}`)),
    )
  }
  if (!body.length) return null
  const name = b.component === 'Route' ? 'Page title' : b.component
  const id = componentId(b)
  return h(
    'section',
    {},
    viewId() !== id && h('h2', {}, h('a', { href: linkTo(id) }, name)),
    viewId() !== id && h('p', { class: 'path' }, [b.chain.length > 1 && `${b.chain.join(' → ')} · `, `${b.file}:${b.line}`]),
    head(),
    body,
  )
}

/* ---------- views ---------- */

function currentKeys(view) {
  if (view === 'all') return scan.entries
  if (components.has(view)) return components.get(view).keys.map((k) => entries.get(k))
  const p = pages.get(view)
  const keys = new Set([p, ...p.layouts.map((l) => pages.get(l)).filter(Boolean)].flatMap((x) => x.keys))
  return [...keys].map((k) => entries.get(k))
}

function renderNav(view) {
  const link = (id, text, count) => {
    const keys = id === 'all' ? scan.entries : (pages.get(id) ?? components.get(id)).keys.map((k) => entries.get(k))
    const todo = reviews ? keys.filter(needsReview).length : 0
    return h('a', { href: linkTo(id, previewing() && !!placeOf(id)), 'aria-current': view === id && 'page' }, h('span', {}, text), h('span', { class: 'counts' }, todo > 0 && h('span', { class: 'todo', title: `${todo} to review` }, String(todo)), h('span', { class: 'count' }, String(count))))
  }
  const of = (kind) => scan.pages.filter((p) => p.kind === kind)
  const all = link('all', 'All texts', scan.entries.length)
  const choose = (what) => () => {
    browse = what
    localStorage.setItem('browse', what)
    renderNav(view)
  }
  $('browse').replaceChildren(
    toggle('Pages', browse === 'pages', choose('pages')),
    toggle('Components', browse === 'components', choose('components')),
  )
  if (browse === 'components')
    return $('nav').replaceChildren(
      all,
      ...sections([...components.values()]).flatMap(([title, list]) => [
        h('h2', {}, title),
        ...list.map((c) => link(c.id, componentName(c), c.keys.length)),
      ]),
    )
  $('nav').replaceChildren(
    all,
    h('h2', {}, 'Pages'),
    ...of('page').map((p) => link(p.id, p.path, p.keys.length)),
    ...(of('layout').length ? [h('h2', {}, 'Layouts'), ...of('layout').map((p) => link(p.id, p.path, p.keys.length))] : []),
  )
}

function renderFilters(list) {
  const count = (f) => list.filter((e) => fits(e, f)).length
  const names = { review: 'To review', ...ISSUES, shared: 'On several pages' }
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
    count('review') > 0 ? h('button', { class: 'approve', onclick: approveShown }, 'Approve all shown') : '',
  )
}

function render() {
  if (!scan) return
  // Building the new rows moves the open editor, which drops the cursor; it is put back at the end.
  const typing = inline?.host.contains(document.activeElement) ? document.activeElement : null
  const mark = document.activeElement?.closest?.('.review')?.dataset
  let view = viewId()
  if (view !== 'all' && !pages.has(view) && !components.has(view)) view = 'all'
  document.documentElement.style.setProperty('--langs', shownLocales().length)
  const list = currentKeys(view)
  renderNav(view)
  renderFilters(list)
  const place = placeOf(view)
  const inPreview = previewing() && !!place
  renderChoices(view, inPreview)
  renderStart()
  for (const id of ['search', 'filters', 'content']) $(id).hidden = inPreview
  $('preview').hidden = !inPreview
  document.querySelector('main').classList.toggle('previewing', inPreview)
  renderPreview(inPreview ? place : null, entries.has(textId()) ? `text:${textId()}` : components.has(view) ? view : null)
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
  } else if (components.has(view)) {
    const c = components.get(view)
    const places = [...c.layouts, ...c.pages].map((id) => pages.get(id))
    $('title').textContent = c.component === 'Route' ? `Title of ${componentName(c)}` : c.component
    $('subtitle').textContent = `${c.file}:${c.line}`
    content.push(
      places.length
        ? h('div', { class: 'usedon places' }, h('span', { class: 'where' }, 'Used on'), places.map((p) => h('a', { href: linkTo(p.id) }, label(p))))
        : h('p', { class: 'where places' }, 'No page reaches this code.'),
    )
    const body = block(c, c.id)
    if (body) content.push(body)
    else content.push(h('p', { class: 'empty' }, 'No texts match. Clear the search or filter to see all.'))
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
  if (typing?.isConnected) typing.focus({ preventScroll: true })
  if (mark) [...$('content').querySelectorAll('.review')].find((b) => b.dataset.key === mark.key && b.dataset.locale === mark.locale)?.focus({ preventScroll: true })
}

/* ---------- preview ---------- */

const canPreview = (p) => !!preview && p?.kind === 'page'
/** Component -> the page picked to show it on. */
const chosen = new Map()

/** The page to open for a sidebar item. For a component: the picked one, else one that needs no address typed in. */
function placeOf(view) {
  if (pages.has(view)) return canPreview(pages.get(view)) ? pages.get(view) : null
  const c = components.get(view)
  // A page title is in the browser tab, not on the page.
  if (!c || !preview || c.component === 'Route') return null
  const options = pagesShowing(c, scan.pages)
  return options.find((p) => p.id === chosen.get(view)) ?? options.find((p) => !hasBlanks(remembered(p))) ?? options[0] ?? null
}

/** Pages a text can be seen on. One used only as a page title is in the browser tab, not on the page. */
const pagesOfText = (e) => (preview && e.usages.some((id) => scan.usages[id].component !== 'Route') ? pagesShowing(e, scan.pages) : [])

/** The page to show a text on: the one being looked at, else one that needs no address typed in. */
function pageOfText(e) {
  const options = pagesOfText(e)
  return options.find((p) => p.id === viewId()) ?? options.find((p) => !hasBlanks(remembered(p))) ?? options[0] ?? null
}

/** What the preview points out: a text, a component, or nothing. */
function targetOf(id) {
  const key = id?.startsWith('text:') ? id.slice(5) : null
  if (key !== null) {
    const e = entries.get(key)
    return e && { name: id, label: `"${key}"`, text: true, keys: [key], owners: [...new Set(e.usages.map((u) => scan.usages[u].component))] }
  }
  const c = components.get(id)
  return c && { name: c.component, label: c.component, text: false, keys: c.keys, owners: [] }
}

/** Where "Show on page" was clicked, so the list can be returned to at the same spot. */
let origins = null

const WIDTHS = { Phone: 390, Tablet: 820, Desktop: 1280 }
let width = localStorage.getItem('preview-width') ?? 'Phone'
if (!WIDTHS[width]) width = 'Phone'
/** What is on screen now. Frames are rebuilt only when this changes, never by a re-scan. */
let current = null
let editing = false

const toggle = (text, pressed, onclick) => h('button', { type: 'button', 'aria-pressed': String(pressed), onclick }, text)

function renderChoices(view, inPreview) {
  const place = placeOf(view)
  const c = components.get(view)
  const text = inPreview ? entries.get(textId()) : null
  $('views').hidden = !place
  $('views').replaceChildren(
    toggle('Texts', !inPreview, () => (location.hash = text && origins ? origins.hash : linkTo(view))),
    toggle(c ? 'Show on page' : 'Preview', inPreview, () => (location.hash = linkTo(view, true))),
  )
  const options = text ? pagesOfText(text) : c && inPreview ? pagesShowing(c, scan.pages) : []
  $('place').hidden = !options.length
  if (options.length) {
    const select = h(
      'select',
      {
        onchange: (e) => {
          if (text) return void (location.hash = linkToText(e.target.value, text.key))
          chosen.set(view, e.target.value)
          render()
        },
      },
      options.map((p) => h('option', { value: p.id }, p.path)),
    )
    select.value = place.id
    $('place').replaceChildren('On', select)
  }
  $('languages').replaceChildren(
    ...scan.locales.map((l) =>
      toggle(languageName(l), shownLocales().includes(l), () => {
        const shown = shownLocales()
        if (shown.includes(l) && shown.length === 1) return
        hidden = new Set(scan.locales.filter((x) => (x === l ? shown.includes(x) : !shown.includes(x))))
        localStorage.setItem('hidden-languages', JSON.stringify([...hidden]))
        if (inline && !isDirty(inline)) inline = null
        render()
      }),
    ),
  )
}

/** `/r/$slug` needs a real value before it can be opened. */
const hasBlanks = (path) => /\$|\[|\/:/.test(path)
const remembered = (p) => localStorage.getItem(`preview-path:${scan.name}:${p.id}`) ?? p.path

const toAppPath = (locale, path) => {
  const [, base, query = '', hash = ''] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/.exec(path)
  const full = preview.path.replaceAll('{locale}', locale).replace('{path}', base)
  return full + (query ? (full.includes('?') ? '&' : '?') + query : '') + hash
}
const fromAppPath = (locale, path) => {
  const [before, after] = preview.path.replaceAll('{locale}', locale).split('{path}')
  let out = path.startsWith(before) ? path.slice(before.length) : path
  if (after) out = out.replace(after, '')
  return out.startsWith('/') ? out : `/${out}`
}
const origin = (locale) => `http://${preview.hosts[locale]}:${location.port || 80}`

/** Asks every language to outline the target, or to stop. */
function showTarget() {
  current.shown = new Map()
  current.note.textContent = ''
  for (const x of current.panes) askToShow(x)
}

function askToShow(pane) {
  const t = targetOf(current.target)
  post(pane, { type: 'show', name: t?.name ?? null, text: t?.text, owners: t?.owners })
}

function noteShown() {
  const all = [...current.shown.values()]
  const name = targetOf(current.target)?.label
  current.note.textContent = !all.some((s) => s.count)
    ? `${name} is not on screen here. It may need a sign-in, other data, or an action such as opening a dialog.`
    : all.some((s) => s.approximate)
      ? `${name} was found by what it says, so an identical text elsewhere may be outlined too.`
      : ''
}

async function renderPreview(p, target) {
  if (!p) {
    current = editor = null
    $('preview').replaceChildren()
    return
  }
  const locales = shownLocales()
  const id = JSON.stringify([p.id, locales, width, preview])
  // Clicking around may have left the page that the next target is on.
  const strayed =
    !!current && current.target !== target && pageFor(current.path, scan.pages.filter((x) => x.kind === 'page'))?.id !== p.id
  if (current?.id === id && !strayed) {
    if (current.target !== target) {
      current.target = target
      showTarget()
    }
    return
  }
  const path = current?.page === p.id && !strayed ? current.path : remembered(p)
  const kept = editor && current?.page === p.id ? current.editor : null
  const me = (current = { id, page: p.id, target, path, panes: [], shown: new Map(), note: h('p', { class: 'hint', role: 'status' }) })

  const input = h('input', { 'aria-label': 'Page address', value: path, spellcheck: 'false' })
  const hint = h('p', { class: 'hint', hidden: !hasBlanks(path) }, `Replace the variable part of ${p.path} with a real value, then press Open.`)
  const panes = h('div', { class: 'panes' })
  // Changing size or languages must not drop what is being typed.
  me.editor = kept ?? h('div', { class: 'editor', hidden: true })
  if (!kept) editor = null
  me.input = input
  const go = () => {
    const next = input.value.trim().replace(/^(?!\/)/, '/')
    input.value = me.path = next
    hint.hidden = !hasBlanks(next)
    if (hasBlanks(next)) return
    localStorage.setItem(`preview-path:${scan.name}:${p.id}`, next)
    for (const pane of me.panes) {
      // A new frame starts without history; changing `src` would add a Back step per language.
      const frame = pane.frame.cloneNode()
      frame.src = origin(pane.locale) + toAppPath(pane.locale, next)
      pane.frame.replaceWith(frame)
      pane.frame = frame
    }
  }
  for (const locale of locales) {
    const frame = h('iframe', { title: `${p.path} in ${languageName(locale)}` })
    const box = h('div', { class: 'frame' }, frame)
    me.panes.push({ locale, frame, box })
    panes.append(h('div', { class: 'pane' }, h('h2', {}, languageName(locale)), box))
  }
  $('preview').replaceChildren(
    h(
      'form',
      {
        onsubmit: (e) => {
          e.preventDefault()
          go()
        },
      },
      input,
      h('button', {}, 'Open'),
      h('button', { type: 'button', onclick: go }, 'Reload'),
      (me.toggle = toggle('Edit texts', editing, () => {
        if (editing && isDirty(editor) && !confirm('Discard your unsaved text?')) return
        editing = !editing
        me.toggle.setAttribute('aria-pressed', String(editing))
        for (const x of me.panes) post(x, { type: 'edit', on: editing })
        editing ? showTip() : closeEditor()
      })),
      h(
        'div',
        { class: 'choice', role: 'group', 'aria-label': 'Screen size' },
        Object.keys(WIDTHS).map((name) =>
          toggle(name, width === name, () => {
            width = name
            localStorage.setItem('preview-width', name)
            render()
          }),
        ),
      ),
    ),
    hint,
    me.note,
    panes,
    me.editor,
  )
  if (editing && !kept) showTip()
  resized.disconnect()
  resized.observe(panes)
  fit()
  // Any dashboard request hands over the current sign-in cookies; do it before opening the app.
  await fetch('/api/hello').catch(() => {})
  if (current === me) go()
}

/** Frames keep their real width, so the app picks the right layout, and shrink to fit. */
function fit() {
  for (const { frame, box } of current?.panes ?? []) {
    const scale = Math.min(1, box.clientWidth / WIDTHS[width])
    frame.style.width = `${WIDTHS[width]}px`
    frame.style.height = `${box.clientHeight / scale}px`
    frame.style.transform = `scale(${scale})`
    frame.style.marginLeft = `${Math.max(0, (box.clientWidth - WIDTHS[width] * scale) / 2)}px`
  }
}
const resized = new ResizeObserver(fit)

const post = (pane, message) =>
  pane.frame.contentWindow.postMessage({ source: 'i18n-atlas', ...message }, origin(pane.locale))

addEventListener('message', (e) => {
  const from = current?.panes.find((x) => x.frame.contentWindow === e.source)
  if (!from || e.data?.source !== 'i18n-atlas') return
  const others = current.panes.filter((x) => x !== from)
  if (e.data.type === 'scroll') for (const x of others) post(x, { type: 'scroll', ratio: e.data.ratio })
  if (e.data.type === 'path') {
    const path = fromAppPath(from.locale, String(e.data.path))
    current.path = current.input.value = path
    for (const x of others) post(x, { type: 'go', path: toAppPath(x.locale, path) })
  }
  const target = targetOf(current.target)
  if (e.data.type === 'ready') {
    post(from, { type: 'edit', on: editing })
    askToShow(from)
  }
  if (e.data.type === 'shown' && e.data.name === target?.name) {
    current.shown.set(from.locale, { count: e.data.count, approximate: e.data.approximate })
    noteShown()
  }
  if (e.data.type === 'texts' && e.data.name === target?.name) {
    const own = target.keys.map((k) => entries.get(k)).filter(Boolean)
    const all = new Set(target.keys)
    const page = keysHere()
    const says = (strings) =>
      match(strings, own, from.locale, all).length > 0 &&
      // "Open" must not point at "Open now" when that is a text of its own.
      (!target.text || match(strings, scan.entries, from.locale, page).includes(target.keys[0]))
    const indexes = e.data.texts.flatMap((strings, i) => (says(strings) ? [i] : []))
    post(from, { type: 'matched', round: e.data.round, indexes })
  }
  if (e.data.type === 'hover') post(from, { type: 'mark', ok: find(e.data.strings, from.locale).length > 0 })
  if (e.data.type === 'pick') {
    if (isDirty(editor)) return setNote(editor, 'Save or close this text first.', true)
    const keys = find(e.data.strings, from.locale)
    keys.length ? openEditor(keys, keys[0]) : showTip('That text does not come from the translations.')
  }
})

/* ---------- editing ---------- */

/** The editor under the preview, and the one open in a row of the Texts tab. */
let editor = null
let inline = null

/** Texts the previewed page can show. */
function keysHere() {
  const page = pageFor(current.path, scan.pages.filter((p) => p.kind === 'page')) ?? pages.get(current.page)
  return new Set([page, ...page.layouts.map((l) => pages.get(l)).filter(Boolean)].flatMap((p) => p.keys))
}

function find(strings, locale) {
  return match(strings, scan.entries, locale, keysHere(), (key) => entries.get(key).usages.map((id) => scan.usages[id].slot)).slice(0, 12)
}

const isDirty = (me) => !!me?.fields.some((f) => f.input.value !== f.was)
const mayDiscard = (me) => !isDirty(me) || confirm('Discard your unsaved text?')

function showTip(text = 'Click a text in any preview to edit it.') {
  editor = null
  current.editor.hidden = false
  current.editor.replaceChildren(h('p', { class: 'note' }, text))
}

function closeEditor() {
  editor = null
  if (current) current.editor.hidden = true
}

function setNote(me, text, bad = false) {
  me.note.textContent = text
  me.note.classList.toggle('bad', bad)
}

/** Opens a row of the Texts tab for editing, in place of its texts. */
function openInline(id, key, locale) {
  if (inline?.saving) return
  if (isDirty(inline) && inline.host.isConnected) {
    inline.host.scrollIntoView({ block: 'nearest' })
    return setNote(inline, 'Save or close this text first.', true)
  }
  if (!mayDiscard(inline)) return
  const me = { id, key, keys: [key], fields: [], note: h('span', { class: 'note', role: 'status' }), host: h('div', { class: 'editor inline' }) }
  me.close = () => {
    if (inline !== me || me.saving || !mayDiscard(me)) return
    inline = null
    render()
    $('content').querySelector(`[aria-label="Edit ${CSS.escape(key)}"]`)?.focus({ preventScroll: true })
  }
  inline = me
  fillEditor(me)
  render()
  ;(me.fields.find((f) => f.locale === locale) ?? me.fields[0])?.input.focus()
}

function openEditor(keys, key, note = '') {
  if (!entries.has(key)) return showTip('That text is no longer in the translations.')
  const me = (editor = { keys, key, fields: [], note: h('span', { class: 'note', role: 'status' }, note), host: current.editor })
  me.close = () => !me.saving && mayDiscard(me) && showTip()
  me.host.hidden = false
  fillEditor(me)
  if (!note) me.fields[0]?.input.focus()
}

function fillEditor(me) {
  const { keys, key } = me
  const e = entries.get(key)
  const places = [...e.layouts, ...e.pages]
  const slots = [...new Set(e.usages.map((id) => scan.usages[id]).map((u) => `${u.component}, ${u.slot}`))]
  const language = (locale) => {
    const value = e.values[locale]
    const where = value ? `${value.file}:${value.line}` : ''
    const body = !value
      ? h('p', { class: 'note' }, 'Missing. Add this key to the file first.')
      : !value.editable
        ? [h('p', {}, withVariables(value.text)), h('p', { class: 'note' }, 'Built by code, so it can only be changed in the file.')]
        : (value.variants ?? [{ when: '', text: value.text }]).map((v, variant) => {
            const input = h('textarea', { rows: Math.min(5, Math.ceil(v.text.length / 60) + (v.text.split('\n').length - 1)) || 1, lang: locale, 'aria-label': `${languageName(locale)}${v.when ? `, ${v.when}` : ''}` })
            input.value = v.text
            input.addEventListener('input', () => {
              save.disabled = !isDirty(me)
              setNote(me, '')
            })
            me.fields.push({ locale, variant, input, was: v.text })
            return [v.when && h('span', { class: 'when' }, v.when === 'otherwise' ? 'otherwise' : `if ${v.when}`), input]
          })
    return h('div', { class: 'field' }, h('h3', {}, languageName(locale), h('span', { class: 'where' }, ` ${where}`)), body)
  }
  const save = h('button', { type: 'submit', class: 'primary', disabled: true }, 'Save')
  const uses = Object.values(e.values).some((v) => v?.params.length)
  const locales = shownLocales()
  me.host.style.setProperty('--langs', locales.length)
  me.host.replaceChildren(
    h(
      'form',
      {
        onsubmit: (ev) => {
          ev.preventDefault()
          saveEditor(me, save)
        },
        onkeydown: (ev) => {
          if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) saveEditor(me, save)
          if (ev.key === 'Escape') me.close()
        },
      },
      keys.length > 1 &&
        h(
          'div',
          { class: 'keys' },
          h('span', { class: 'note' }, `${keys.length} texts match:`),
          keys.map((k) =>
            toggle(k, k === key, () => {
              if (isDirty(me)) return setNote(me, 'Save or close this text first.', true)
              openEditor(keys, k)
            }),
          ),
        ),
      h(
        'p',
        { class: 'about' },
        me !== inline && h('code', {}, key),
        me !== inline && slots.length > 0 && h('span', { class: 'where' }, ` ${slots.slice(0, 3).join('; ')}${slots.length > 3 ? ` and ${slots.length - 3} more` : ''}`),
        places.length > 1 && h('span', { class: 'where warn' }, ` Changes ${places.length} places: ${places.slice(0, 4).map((p) => label(pages.get(p))).join(', ')}${places.length > 4 ? ', ...' : ''}`),
      ),
      h('div', { class: 'fields' }, locales.map(language)),
      h(
        'div',
        { class: 'actions' },
        save,
        h('button', { type: 'button', onclick: me.close }, 'Close'),
        me.note,
        uses && h('span', { class: 'note' }, 'Parts in {braces} are filled in by the app.'),
      ),
    ),
  )
}

async function saveEditor(me, button) {
  const isOpen = () => editor === me || inline === me
  if (!isOpen() || !isDirty(me) || me.saving) return
  me.saving = true
  button.disabled = true
  setNote(me, 'Saving')
  // Its Undo would now take back this save's approval instead.
  $('toast').hidden = true
  const edits = me.fields
    .filter((f) => f.input.value !== f.was)
    .map((f) => ({ locale: f.locale, variant: f.variant, text: f.input.value, was: f.was }))
  let error
  try {
    const res = await fetch('/api/edit', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: me.key, edits }),
    })
    error = (await res.json()).error
    if (!error) await load()
  } catch {
    error = 'No answer from i18n-atlas. Is it still running?'
  }
  me.saving = false
  if (!isOpen()) return
  if (error) {
    button.disabled = !isDirty(me)
    return setNote(me, error, true)
  }
  if (inline === me) {
    // The row itself, flashing with the new text, says it was saved.
    const hadFocus = me.host.contains(document.activeElement) || document.activeElement === document.body
    inline = null
    changed = new Set([me.key])
    render()
    changed = new Set()
    if (hadFocus) $('content').querySelector(`[aria-label="Edit ${CSS.escape(me.key)}"]`)?.focus({ preventScroll: true })
    return
  }
  openEditor(me.keys, me.key, 'Saved')
}

/* ---------- live updates ---------- */

let last = ''

async function load() {
  const raw = await (await fetch('/api/state')).text()
  const state = JSON.parse(raw)
  // A save asks for the new state itself, and then hears about it again.
  if (raw === last) {
    if (state.scan) $('status').textContent = `Live, scanned in ${state.ms} ms`
    return
  }
  last = raw
  const problems = [state.error && `Scan failed, showing the last good one. ${state.error}`, state.reviewError].filter(Boolean)
  $('error').hidden = !problems.length
  $('error').textContent = problems.join('\n')
  if (!state.scan) return
  const before = entries
  scan = state.scan
  preview = state.preview
  reviews = state.reviews
  reviewError = state.reviewError
  if (!reviews && filter === 'review') filter = null
  entries = new Map(scan.entries.map((e) => [e.key, e]))
  pages = new Map(scan.pages.map((p) => [p.id, p]))
  components = new Map(componentsOf(scan).map((c) => [c.id, c]))
  const texts = (e) => JSON.stringify(scan.locales.map((l) => e?.values[l]?.text))
  changed = before.size ? new Set(scan.entries.filter((e) => texts(e) !== texts(before.get(e.key))).map((e) => e.key)) : new Set()
  // An open row with nothing typed yet follows the file.
  if (inline && !entries.has(inline.key)) inline = null
  else if (inline && !inline.saving && !isDirty(inline) && changed.has(inline.key)) {
    inline.fields = []
    fillEditor(inline)
  }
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
addEventListener('beforeunload', (e) => {
  if (isDirty(inline) || isDirty(editor)) e.preventDefault()
})
addEventListener('hashchange', () => {
  // Following a link shows its place in the matching list.
  const view = viewId()
  if (view !== 'all') browse = view.startsWith('component:') ? 'components' : 'pages'
  render()
  const back = origins && !previewing() && location.hash === origins.hash
  document.querySelector('main').scrollTop = back ? origins.top : 0
  if (!previewing()) origins = null
})
$('search').addEventListener('input', (e) => {
  query = e.target.value.trim()
  render()
})
