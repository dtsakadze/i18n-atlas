// Runs inside each preview. Reports scrolling and navigation; follows the other languages.
if (window.parent !== window) {
  const KEY = '__i18n-atlas-touched'
  const here = () => location.pathname + location.search + location.hash
  const send = (message) => parent.postMessage({ source: 'i18n-atlas', ...message }, '*')
  const limit = () => document.documentElement.scrollHeight - innerHeight

  // Only a person's own click or Back/Forward moves the other panes, so redirects can't start a loop.
  const touch = () => sessionStorage.setItem(KEY, String(Date.now()))
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, touch, true)
  let path = here()
  const moved = (travelled) => {
    if (here() === path) return
    path = here()
    if (travelled || Date.now() - Number(sessionStorage.getItem(KEY)) < 5000) send({ type: 'path', path })
  }
  for (const name of ['pushState', 'replaceState']) {
    const original = history[name]
    history[name] = function (...args) {
      const result = original.apply(this, args)
      moved()
      return result
    }
  }
  addEventListener('popstate', () => moved(true))
  addEventListener('hashchange', () => moved(false))
  const back = performance.getEntriesByType('navigation')[0]?.type === 'back_forward'
  // Pages kept in memory come back without loading again.
  addEventListener('pageshow', (e) => e.persisted && send({ type: 'path', path: here() }))
  if (back || Date.now() - Number(sessionStorage.getItem(KEY)) < 5000) send({ type: 'path', path })

  let following = null
  addEventListener(
    'scroll',
    () => {
      if (following !== null && Math.abs(scrollY - following) < 2) return void (following = null)
      following = null
      if (limit() > 0) send({ type: 'scroll', ratio: scrollY / limit() })
    },
    { passive: true },
  )

  addEventListener('message', (e) => {
    if (e.source !== parent || e.data?.source !== 'i18n-atlas') return
    if (e.data.type === 'scroll') {
      const top = Math.round(e.data.ratio * Math.max(0, limit()))
      if (Math.abs(top - scrollY) < 2) return
      following = top
      scrollTo({ top, behavior: 'instant' })
    } else if (e.data.type === 'go' && typeof e.data.path === 'string' && e.data.path.startsWith('/') && e.data.path !== here()) {
      sessionStorage.removeItem(KEY)
      // No history step of its own: one Back must undo one click, in every language.
      location.replace(location.origin + e.data.path)
    } else if (e.data.type === 'edit') setEditing(e.data.on)
    else if (e.data.type === 'mark') mark(e.data.ok)
  })

  /* Edit mode: a clear sheet over the page, so clicks pick texts instead of using the app. */

  let sheet = null
  let box = null
  let target = null

  const ATTRIBUTES = ['placeholder', 'alt', 'title', 'aria-label']
  const stringsOf = (el) => {
    const out = []
    for (const n of el.childNodes) if (n.nodeType === 3 && n.data.trim()) out.push({ text: n.data, slot: el.localName })
    if (el.localName === 'select') for (const o of el.options) out.push({ text: o.text, slot: 'option' })
    for (const a of ATTRIBUTES) if (el.getAttribute(a)?.trim()) out.push({ text: el.getAttribute(a), slot: a })
    return out
  }
  const pick = (e) => {
    for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
      if (el === sheet || el === box) continue
      const strings = stringsOf(el)
      if (strings.length) return { el, strings }
    }
    return null
  }
  const mark = (ok) => {
    if (!box) return
    const r = ok && target?.isConnected && target.getBoundingClientRect()
    box.style.display = r ? 'block' : 'none'
    sheet.style.cursor = r ? 'pointer' : 'default'
    if (r) Object.assign(box.style, { left: `${r.left - 3}px`, top: `${r.top - 3}px`, width: `${r.width + 6}px`, height: `${r.height + 6}px` })
  }
  const setEditing = (on) => {
    if (!!sheet === on) return
    if (!on) {
      sheet.remove()
      box.remove()
      sheet = box = target = null
      return
    }
    sheet = document.createElement('div')
    box = document.createElement('div')
    const fixed = 'position:fixed;z-index:2147483647;box-sizing:border-box;'
    sheet.style.cssText = `${fixed}inset:0`
    box.style.cssText = `${fixed}display:none;pointer-events:none;border:2px solid #0b7f92;border-radius:4px;background:#0b7f9222`
    sheet.addEventListener('pointermove', (e) => {
      const hit = pick(e)
      if (hit?.el === target) return
      target = hit?.el ?? null
      mark(false)
      if (hit) send({ type: 'hover', strings: hit.strings })
    })
    sheet.addEventListener('click', (e) => {
      const hit = pick(e)
      if (hit) send({ type: 'pick', strings: hit.strings })
    })
    addEventListener('scroll', () => ((target = null), mark(false)), { passive: true })
    document.documentElement.append(sheet, box)
  }
  send({ type: 'ready' })
}
