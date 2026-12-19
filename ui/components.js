// Turns a scan into a list of components, each once, however many pages show it. Pure, tested directly.

export const componentId = (b) => `component:${b.file}:${b.component}`

export function componentsOf(scan) {
  const found = new Map()
  for (const u of scan.usages) {
    const id = componentId(u)
    const c = found.get(id) ?? { id, component: u.component, file: u.file, line: u.line, chain: [], usages: [], keys: [], pages: [], layouts: [] }
    c.usages.push(u.id)
    found.set(id, c)
  }
  for (const p of scan.pages)
    for (const b of p.blocks) {
      const c = found.get(componentId(b))
      c.line = b.line
      const list = p.kind === 'layout' ? c.layouts : c.pages
      if (!list.includes(p.id)) list.push(p.id)
    }
  for (const c of found.values()) c.keys = [...new Set(c.usages.flatMap((id) => scan.usages[id].keys))]
  return [...found.values()].sort((a, b) => (a.component < b.component ? -1 : a.component > b.component ? 1 : a.file < b.file ? -1 : 1))
}

/** Pages where a component can be seen, counting those that get it from a layout. */
export const pagesShowing = (c, pages) =>
  pages.filter((p) => p.kind === 'page' && (c.pages.includes(p.id) || p.layouts.some((l) => c.layouts.includes(l))))

/** Sidebar sections. A layout's component counts as shared: it is on every page below the layout. */
export function sections(components) {
  const of = (test) => components.filter(test)
  const isRoute = (c) => c.component === 'Route'
  const shared = (c) => c.layouts.length > 0 || c.pages.length > 1
  return [
    ['On several pages', of((c) => !isRoute(c) && shared(c))],
    ['On one page', of((c) => !isRoute(c) && !shared(c) && c.pages.length === 1)],
    ['Page titles', of(isRoute)],
    ['Not on any page', of((c) => !isRoute(c) && !shared(c) && !c.pages.length)],
  ].filter(([, list]) => list.length)
}
