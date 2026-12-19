// Runs inside each preview. Reports scrolling and navigation; follows the other languages.
if (window.parent !== window) {
  const KEY = '__i18n-atlas-touched'
  const here = () => location.pathname + location.search + location.hash
  const send = (message) => parent.postMessage({ source: 'i18n-atlas', ...message }, '*')
  const limit = () => document.documentElement.scrollHeight - innerHeight

  // Only a person's own click moves the other panes, so redirects can't start a loop.
  const touch = () => sessionStorage.setItem(KEY, String(Date.now()))
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, touch, true)
  let path = here()
  const moved = () => {
    if (here() === path) return
    path = here()
    if (Date.now() - Number(sessionStorage.getItem(KEY)) < 5000) send({ type: 'path', path })
  }
  for (const name of ['pushState', 'replaceState']) {
    const original = history[name]
    history[name] = function (...args) {
      const result = original.apply(this, args)
      moved()
      return result
    }
  }
  addEventListener('popstate', moved)
  addEventListener('hashchange', moved)
  if (Date.now() - Number(sessionStorage.getItem(KEY)) < 5000) send({ type: 'path', path })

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
      location.assign(location.origin + e.data.path)
    }
  })
}
