import fs from 'node:fs'
import path from 'node:path'
import type { Review, Scan, Value } from './types.js'

export const REVIEW_FILE = 'i18n-atlas.reviewed.json'

export type ReviewItem = { key: string; locale: string; text: string }

/** `source` is what the source language said when a translation was approved. */
type Approval = { text: string; source: string }
type Approvals = Map<string, Map<string, Approval>>

export class ReviewError extends Error {}

/**
 * Remembers the exact text that was approved, so any later change shows up by itself.
 * A translation is stored as a plain string while it belongs to the approved source text,
 * and as `{ text, source }` when the source has moved on or was never approved.
 */
export class Reviews {
  readonly file: string
  constructor(root: string) {
    this.file = path.join(root, REVIEW_FILE)
  }

  status(scan: Scan): Record<string, Record<string, Review>> {
    const approvals = this.read(scan.sourceLocale)
    return Object.fromEntries(
      scan.entries.map((e) => {
        const source = textOf(e.values[scan.sourceLocale])
        const reviews: Record<string, Review> = {}
        for (const locale of scan.locales) {
          const value = e.values[locale]
          if (!value) continue
          const approval = approvals.get(e.key)?.get(locale)
          const text = textOf(value)
          if (!approval) reviews[locale] = { status: 'new' }
          else {
            const moved = locale !== scan.sourceLocale && approval.source !== source ? { sourceWas: approval.source } : {}
            if (approval.text !== text) reviews[locale] = { status: 'changed', was: approval.text, ...moved }
            else reviews[locale] = { status: 'sourceWas' in moved ? 'source' : 'reviewed', ...moved }
          }
        }
        return [e.key, reviews]
      }),
    )
  }

  /** Approves texts, or takes approval back. A text that changed since it was seen is skipped. */
  set(scan: Scan, items: ReviewItem[], approved: boolean) {
    const approvals = this.read(scan.sourceLocale)
    const entries = new Map(scan.entries.map((e) => [e.key, e]))
    for (const { key, locale, text } of items) {
      const values = entries.get(key)?.values
      const value = values?.[locale]
      if (!values || !value || textOf(value) !== text) continue
      const of: Map<string, Approval> = approvals.get(key) ?? new Map()
      if (approved) of.set(locale, { text, source: textOf(values[scan.sourceLocale]) })
      else of.delete(locale)
      approvals.set(key, of)
    }
    for (const key of approvals.keys()) if (!entries.has(key)) approvals.delete(key)
    fs.writeFileSync(this.file, print(approvals, scan))
  }

  private read(sourceLocale: string): Approvals {
    return fs.existsSync(this.file) ? parse(fs.readFileSync(this.file, 'utf8'), sourceLocale) : new Map()
  }
}

/** What is compared: every outcome of a text that depends on a condition counts. */
export const textOf = (value: Value | null | undefined): string =>
  !value ? '' : value.variants ? value.variants.map((v) => `[${v.when}] ${v.text}`).join('\n') : value.text

function parse(content: string, sourceLocale: string): Approvals {
  const bad = () => new ReviewError(`${REVIEW_FILE} can't be read. Fix it (a merge conflict, perhaps?) to see and change reviews.`)
  let data: unknown
  try {
    data = JSON.parse(content)
  } catch {
    throw bad()
  }
  const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
  if (!isObject(data)) throw bad()
  const approvals: Approvals = new Map()
  for (const [key, of] of Object.entries(data)) {
    if (!isObject(of)) throw bad()
    const source = typeof of[sourceLocale] === 'string' ? of[sourceLocale] : ''
    const locales = new Map<string, Approval>()
    for (const [locale, a] of Object.entries(of)) {
      if (typeof a === 'string') locales.set(locale, { text: a, source })
      else if (isObject(a) && typeof a.text === 'string' && typeof a.source === 'string') locales.set(locale, { text: a.text, source: a.source })
      else throw bad()
    }
    approvals.set(key, locales)
  }
  return approvals
}

/** One text per line, sorted, so changes are easy to read and merge. */
function print(approvals: Approvals, scan: Scan): string {
  const lines = [...approvals]
    .filter(([, of]) => of.size)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, of]) => {
      const source = of.get(scan.sourceLocale)?.text
      const parts = scan.locales.flatMap((l) => {
        const a = of.get(l)
        if (!a) return []
        const plain = l === scan.sourceLocale || a.source === source
        return [`${JSON.stringify(l)}: ${plain ? JSON.stringify(a.text) : `{ "text": ${JSON.stringify(a.text)}, "source": ${JSON.stringify(a.source)} }`}`]
      })
      return `  ${JSON.stringify(key)}: { ${parts.join(', ')} }`
    })
  return lines.length ? `{\n${lines.join(',\n')}\n}\n` : '{}\n'
}
