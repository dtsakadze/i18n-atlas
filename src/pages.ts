import path from 'node:path'
import ts from 'typescript'
import { ConfigError } from './config.js'
import { lineOf, unwrap } from './messages.js'
import type { Config } from './types.js'
import { nameOf, topLevel } from './usages.js'

export type RouteEntry = { id: string; path: string; kind: 'page' | 'layout'; files: ts.SourceFile[]; layouts: string[] }

export function findRoutes(root: string, config: Config, files: ts.SourceFile[]): RouteEntry[] {
  if (config.routes.type === 'manual')
    return Object.entries(config.routes.pages).map(([url, file]) => {
      const source = files.find((f) => f.fileName === path.resolve(root, file))
      if (!source) throw new ConfigError(`Page file not found: ${file}`)
      return { id: url, path: url, kind: 'page', files: [source], layouts: [] }
    })
  const dir = path.resolve(root, config.routes.dir ?? 'src/routes') + path.sep
  return tanstack(files.filter((f) => f.fileName.startsWith(dir)))
}

/** Reads route ids from `createFileRoute('/x')` itself, so file naming rules don't matter. */
function tanstack(files: ts.SourceFile[]): RouteEntry[] {
  const found = new Map<string, { files: ts.SourceFile[]; renders: boolean }>()
  for (const file of files) {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const name = node.expression.text
        const arg = node.arguments[0]
        const isRoot = name === 'createRootRoute' || name === 'createRootRouteWithContext'
        const isFile = name === 'createFileRoute' || name === 'createLazyFileRoute'
        if (isRoot || (isFile && arg && ts.isStringLiteralLike(arg))) {
          const id = isRoot ? '__root__' : (arg as ts.StringLiteralLike).text
          const entry = found.get(id) ?? { files: [], renders: false }
          entry.files.push(file)
          entry.renders ||= isRoot || hasComponent(node)
          found.set(id, entry)
        }
      }
      ts.forEachChild(node, visit)
    }
    ts.forEachChild(file, visit)
  }
  const ids = [...found.keys()]
  const under = (id: string) => ids.filter((o) => o !== id && o.startsWith(id.endsWith('/') ? id : `${id}/`))
  const isLayout = (id: string) => id === '__root__' || (!id.endsWith('/') && under(id).length > 0)

  const routes: RouteEntry[] = []
  for (const [id, { files, renders }] of found) {
    const layouts = ids
      .filter((o) => o !== id && isLayout(o) && (o === '__root__' || id.startsWith(`${o}/`)))
      .sort((a, b) => (a === '__root__' ? -1 : b === '__root__' ? 1 : a.length - b.length))
    const kind = isLayout(id) ? 'layout' : 'page'
    if (renders) routes.push({ id, path: id === '__root__' ? 'All pages' : urlOf(id), kind, files, layouts: id === '__root__' ? [] : layouts })
  }
  return routes.sort((a, b) => (a.id === '__root__' ? -1 : b.id === '__root__' ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : a.id < b.id ? -1 : 1))
}

function hasComponent(create: ts.CallExpression): boolean {
  const options = ts.isCallExpression(create.parent) ? create.parent.arguments[0] : undefined
  const o = options && unwrap(options)
  return !!o && ts.isObjectLiteralExpression(o) && o.properties.some((p) => p.name?.getText() === 'component')
}

function urlOf(id: string): string {
  const parts = id.split('/').filter((s) => s && !s.startsWith('_') && !/^\(.*\)$/.test(s))
  return `/${parts.map((s) => s.replace(/_$/, '')).join('/')}`
}

export type Reached = { statement: ts.Node; chain: string[]; line: number }

/**
 * Everything a page can render, followed declaration by declaration. Importing one component
 * from a file does not pull in that file's other components.
 */
export class Graph {
  private edges = new Map<ts.Node, ts.Node[]>()
  constructor(
    private checker: ts.TypeChecker,
    private files: Set<ts.SourceFile>,
    private skip: Set<string>,
  ) {}

  walk(entries: ts.SourceFile[]): Reached[] {
    const seen = new Set<ts.Node>()
    const out: Reached[] = []
    const go = (statement: ts.Node, chain: string[]) => {
      if (seen.has(statement)) return
      seen.add(statement)
      const name = nameOf(statement)
      const here = name === 'Route' ? chain : [...chain, name]
      out.push({ statement, chain: here, line: lineOf(statement) })
      for (const next of this.next(statement)) go(next, here)
    }
    for (const file of entries) for (const s of file.statements) if (!ts.isImportDeclaration(s)) go(s, [])
    return out
  }

  private next(statement: ts.Node): ts.Node[] {
    const known = this.edges.get(statement)
    if (known) return known
    const targets = new Set<ts.Node>()
    const addSymbol = (symbol: ts.Symbol | undefined) => {
      if (!symbol) return
      if (symbol.flags & ts.SymbolFlags.Alias) symbol = this.checker.getAliasedSymbol(symbol)
      // Reading `context.locale` must not lead to whichever route happens to declare `locale`.
      if (symbol.flags & (ts.SymbolFlags.Property | ts.SymbolFlags.Method | ts.SymbolFlags.Accessor)) return
      for (const d of symbol.declarations ?? []) {
        if (ts.isSourceFile(d)) continue
        const file = d.getSourceFile()
        if (!this.files.has(file) || this.skip.has(file.fileName)) continue
        const top = topLevel(d)
        if (top === statement || ts.isInterfaceDeclaration(top) || ts.isTypeAliasDeclaration(top) || ts.isModuleDeclaration(top)) continue
        targets.add(top)
      }
    }
    const visit = (node: ts.Node): void => {
      if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return
      if (ts.isIdentifier(node)) {
        addSymbol(
          ts.isShorthandPropertyAssignment(node.parent)
            ? this.checker.getShorthandAssignmentValueSymbol(node.parent)
            : this.checker.getSymbolAtLocation(node),
        )
      } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0]) {
        const module = this.checker.getSymbolAtLocation(node.arguments[0])
        if (module) for (const s of this.checker.getExportsOfModule(module)) addSymbol(s)
      }
      ts.forEachChild(node, visit)
    }
    visit(statement)
    const list = [...targets]
    this.edges.set(statement, list)
    return list
  }
}
