// Finds which translation a piece of on-screen text came from. Pure, so it is tested directly.

const squash = (s) => s.replace(/\s+/g, ' ').trim()
const VARIABLE = /\{\{[^{}]*\}\}|\{[^{}]*\}/g
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Pieces a text is drawn as: `Read <b>this</b>` becomes separate pieces on the page. */
const pieces = (text) => [...new Set([squash(text), ...text.split(/<[^<>]+>/).map(squash)])].filter(Boolean)

const cache = new Map()
function pattern(piece) {
  let hit = cache.get(piece)
  if (!hit) {
    const fixed = piece.split(VARIABLE)
    const letters = fixed.join('').match(/[\p{L}\p{N}]/gu)?.length ?? 0
    const body = fixed.map(escape).join('(?:.+?)')
    hit = {
      letters,
      variable: fixed.length > 1,
      whole: new RegExp(`^${body}$`, 'su'),
      inside: new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'su'),
    }
    cache.set(piece, hit)
  }
  return hit
}

/** 3: the same text. 2: the text with its variables filled in. 1: part of a longer text. 0: no match. */
function score(value, shown) {
  let best = 0
  for (const text of value.variants?.map((v) => v.text) ?? [value.text])
    for (const piece of pieces(text)) {
      const p = pattern(piece)
      if (piece === shown) best = 3
      else if (p.letters < 2) continue
      else if (p.variable && p.whole.test(shown)) best = Math.max(best, 2)
      else if (p.letters > 2 && p.inside.test(shown)) best = Math.max(best, 1)
    }
  return best
}

/**
 * @param strings what the clicked element shows: `[{ text, slot }]`
 * @param entries all texts
 * @param onPage keys this page can show; these win over the rest
 * @param slotsOf key -> places it is used, e.g. `h2` or `Input placeholder`
 * @returns keys, most likely first
 */
export function match(strings, entries, locale, onPage, slotsOf = () => []) {
  const found = new Map()
  for (const { text, slot } of strings) {
    const shown = squash(text)
    if (!shown) continue
    const hits = []
    for (const e of entries) {
      const value = e.values[locale]
      const s = value ? score(value, shown) : 0
      if (s) hits.push({ key: e.key, s, size: value.text.length, page: onPage.has(e.key), slot: slotsOf(e.key).some((x) => x === slot || x.endsWith(` ${slot}`)) })
    }
    // Best group only: on this page before elsewhere, and a full match before a partial one.
    const groups = [
      (h) => h.page && h.s > 1,
      (h) => h.s > 1,
      (h) => h.page,
    ].map((test) => hits.filter(test))
    const group = groups.find((g) => g.length) ?? []
    const top = Math.max(0, ...group.map((h) => h.s))
    for (const h of group) if (top < 2 || h.s === top) if (!found.has(h.key)) found.set(h.key, h)
  }
  return [...found.values()].sort((a, b) => b.s - a.s || Number(b.slot) - Number(a.slot) || (a.s === 1 ? b.size - a.size : 0)).map((h) => h.key)
}

/** The page whose address fits, so `/r/khinkali` counts as `/r/$slug`. */
export function pageFor(path, pages) {
  const clean = path.split(/[?#]/)[0].replace(/(.)\/$/, '$1')
  const exact = pages.find((p) => p.path === clean)
  if (exact) return exact
  const fits = pages.filter((p) => {
    const body = p.path
      .split('/')
      .map((s) => (/^(\$|\*|\[\.\.\.).*/.test(s) && /^(\$|\*|\[\.\.\..*\])$/.test(s) ? '.*' : /^[$:[]/.test(s) ? '[^/]+' : escape(s)))
      .join('/')
    return new RegExp(`^${body}$`).test(clean)
  })
  return fits.sort((a, b) => b.path.split('/').filter((s) => !/^[$:[*]/.test(s)).length - a.path.split('/').filter((s) => !/^[$:[*]/.test(s)).length)[0]
}
