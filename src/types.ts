/** A dictionary written as TypeScript objects: `t.home.title`. */
export type TypeScriptMessages = {
  type: 'typescript'
  locales: Record<string, { file: string; export: string }>
}

/** JSON files read through a function: `t('home.title')`. */
export type JsonMessages = {
  type: 'json'
  /** e.g. `locales/{locale}.json` or `locales/{locale}/{ns}.json` */
  path: string
  locales: string[]
  functions?: string[]
  hooks?: string[]
  /** i18next: namespace used when a key names none. */
  defaultNamespace?: string
}

export type Routes =
  | { type: 'tanstack'; dir?: string }
  /** Works with any router: page path -> entry file. */
  | { type: 'manual'; pages: Record<string, string> }

export type Config = {
  name?: string
  tsconfig?: string
  /** Folders whose code counts as app code (tests left out on purpose). */
  include?: string[]
  sourceLocale: string
  messages: TypeScriptMessages | JsonMessages
  routes: Routes
  port?: number
  /** Shows the running app in several languages at once. */
  preview?: {
    /** The app's local dev server, e.g. `http://localhost:3000`. */
    url: string
    /** Name of the cookie holding the language, if the app uses one. */
    cookie?: string
    /** How page addresses name the language, if they do: `/{locale}{path}` or `{path}?lang={locale}`. */
    path?: string
  }
}

export type Value = {
  /** Display text; runtime values appear as `{name}`. */
  text: string
  /** Set when the text depends on a condition. */
  variants?: { when: string; text: string }[]
  /** Runtime values the text uses, by parameter position or placeholder name. */
  params: string[]
  /** False when the code building it is too complex to write back. */
  editable: boolean
  file: string
  line: number
}

export type Issue = 'missing' | 'undefined' | 'empty' | 'params' | 'same' | 'unused'

export type Entry = {
  key: string
  values: Record<string, Value | null>
  issues: Issue[]
  /** Pages showing this text themselves, not through a layout. */
  pages: string[]
  layouts: string[]
  usages: number[]
}

/** `changed`: differs from the approved text. `source`: the source language changed after approval. */
export type Review = {
  status: 'new' | 'changed' | 'source' | 'reviewed'
  was?: string
  sourceWas?: string
}

export type Usage = {
  id: number
  file: string
  line: number
  component: string
  /** Where it lands: `h1`, `Field label`, ... */
  slot: string
  /** Set when the exact key is only known at runtime, e.g. `hours.days.*`. */
  pattern?: string
  keys: string[]
}

export type Block = {
  component: string
  file: string
  line: number
  /** How the page gets here: page component first. */
  chain: string[]
  usages: number[]
}

export type Page = {
  id: string
  path: string
  kind: 'page' | 'layout'
  file: string
  layouts: string[]
  blocks: Block[]
  keys: string[]
}

export type Unresolved = { file: string; line: number; code: string }

export type Scan = {
  name: string
  sourceLocale: string
  locales: string[]
  entries: Entry[]
  usages: Usage[]
  pages: Page[]
  unresolved: Unresolved[]
}
