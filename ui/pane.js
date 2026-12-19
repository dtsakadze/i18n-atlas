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
    else if (e.data.type === 'show') show(e.data.name, e.data.text, e.data.owners)
    else if (e.data.type === 'matched') matched(e.data.round, e.data.indexes)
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
  /* Show a component: outline where it is on the page, and keep up as the page changes. */

  let wanted = null
  let round = 0
  let candidates = []
  let outlined = []
  let boxes = []

  const nameOf = (fiber) => {
    const t = fiber?.type
    if (typeof t === 'string') return undefined
    const f = t?.render ?? t?.type?.render ?? t?.type ?? t
    return f?.displayName || f?.name || (typeof fiber?.name === 'string' ? fiber.name : undefined)
  }
  let fiberKey
  const fiberOf = (el) => {
    if (!fiberKey || !(fiberKey in el)) fiberKey = Object.keys(el).find((k) => k.startsWith('__reactFiber$')) ?? fiberKey
    return fiberKey && el[fiberKey]
  }
  const seen = (el) => {
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
  }
  const outermost = (list) => {
    const all = new Set(list)
    return list.filter((el) => {
      for (let p = el.parentElement; p; p = p.parentElement) if (all.has(p)) return false
      return true
    })
  }
  /** React development builds record which component wrote each element. */
  const byReact = (name) => {
    const own = []
    const inside = []
    let react = false
    for (const el of document.body.querySelectorAll('*')) {
      const fiber = fiberOf(el)
      if (!fiber) continue
      react = true
      if (nameOf(fiber._debugOwner) === name) own.push(el)
      // For a component that only wraps others: the first elements drawn below it.
      for (let f = fiber.return; f && typeof f.type !== 'string'; f = f.return)
        if (nameOf(f) === name) {
          inside.push(el)
          break
        }
    }
    return { react, found: outermost((own.some(seen) ? own : inside).filter(seen)) }
  }

  const draw = () => {
    boxes.forEach((b, i) => {
      const r = outlined[i].getBoundingClientRect()
      Object.assign(b.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` })
    })
  }
  const clear = () => {
    for (const b of boxes) b.remove()
    boxes = []
    outlined = []
  }
  const outline = (list, approximate) => {
    if (list.length !== outlined.length || list.some((el, i) => el !== outlined[i])) {
      clear()
      outlined = list
      boxes = list.map(() => {
        const b = document.createElement('div')
        b.style.cssText = 'position:fixed;z-index:2147483646;box-sizing:border-box;pointer-events:none;border:3px solid #d9480f;border-radius:6px'
        document.documentElement.append(b)
        return b
      })
    }
    draw()
    if (list.length && !wanted.reached) {
      wanted.reached = true
      const r = list[0].getBoundingClientRect()
      const top = Math.round(Math.min(Math.max(0, scrollY + r.top - Math.max(80, (innerHeight - r.height) / 2)), Math.max(0, limit())))
      if (Math.abs(top - scrollY) >= 2) {
        // Each language scrolls to its own copy, so this is not passed on.
        following = top
        scrollTo({ top, behavior: 'instant' })
      }
    }
    if (list.length || Date.now() - wanted.since > 3000) send({ type: 'shown', name: wanted.name, count: list.length, approximate })
  }
  const look = () => {
    if (!wanted) return
    const { react, found } = byReact(wanted.name)
    if (!wanted.text && found.length) return outline(found, false)
    const helper = !/^\p{Lu}/u.test(wanted.name)
    // In a React page a missing component is simply not shown; text could only find look-alikes.
    if (!wanted.text && react && !helper && !window.__next_f) return outline([], false)
    // The page may still be starting up.
    if (!react && Date.now() - wanted.since < 3000) return
    candidates = [...document.body.querySelectorAll('*')].map((el) => ({ el, strings: stringsOf(el) })).filter((c) => c.strings.length && seen(c.el))
    send({ type: 'texts', round: ++round, name: wanted.name, texts: candidates.map((c) => c.strings) })
  }
  const matched = (n, indexes) => {
    if (!wanted || n !== round) return
    const all = indexes.map((i) => candidates[i]?.el).filter((el) => el?.isConnected)
    // Several elements may say the same; the ones written by the right component win.
    const own = all.filter((el) => {
      for (let f = fiberOf(el)?._debugOwner; f; f = f._debugOwner ?? f.owner) if (wanted.owners.includes(nameOf(f))) return true
      return false
    })
    outline(outermost(own.length ? own : all), !own.length && (!wanted.text || all.length > 1))
  }
  let soon
  const later = () => {
    if (!wanted) return
    clearTimeout(soon)
    soon = setTimeout(look, 150)
  }
  const show = (name, text = false, owners = []) => {
    if ((wanted?.name ?? null) === name) return
    clear()
    round++
    wanted = name ? { name, text, owners, since: Date.now(), reached: false } : null
    look()
    // React takes over the page without changing it, so also check a few times at the start.
    if (wanted) for (const ms of [300, 800, 1600, 3200, 6000]) setTimeout(later, ms)
  }
  new MutationObserver(later).observe(document.body ?? document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'open'],
  })
  addEventListener('scroll', draw, { passive: true, capture: true })
  addEventListener('resize', later)
  // A page in a background tab has no layout, so nothing could be found yet.
  document.addEventListener('visibilitychange', later)

  send({ type: 'ready' })
}
