import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { ConfigError, localesOf } from './config.js'
import { type Span, spanOf } from './edit.js'
import type { Config, JsonMessages, TypeScriptMessages, Value } from './types.js'

export type Messages = {
  /** locale -> key -> value */
  byLocale: Map<string, Map<string, Value>>
  /** Dictionary syntax node -> key. How typed access is traced back to a text. */
  keyOfNode: Map<ts.Node, string>
  files: Set<string>
  /** locale -> key -> where each variant is written; undefined if it can't be written back */
  spans: Map<string, Map<string, (Span | undefined)[]>>
}

export const join = (a: string, b: string) => (a ? `${a}.${b}` : b)

export function unwrap(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  )
    node = node.expression
  return node
}

export function lineOf(node: ts.Node): number {
  const file = node.getSourceFile()
  return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
}

export function readMessages(root: string, config: Config, program: ts.Program): Messages {
  return config.messages.type === 'typescript'
    ? readTypeScript(root, config, config.messages, program)
    : readJson(root, config, config.messages)
}

function readTypeScript(root: string, config: Config, messages: TypeScriptMessages, program: ts.Program): Messages {
  const result: Messages = { byLocale: new Map(), keyOfNode: new Map(), files: new Set(), spans: new Map() }
  const checker = program.getTypeChecker()
  for (const locale of localesOf(config)) {
    const { file, export: name } = messages.locales[locale]!
    const source = program.getSourceFile(path.resolve(root, file))
    if (!source) throw new ConfigError(`Dictionary file not found: ${file}`)
    const module = checker.getSymbolAtLocation(source)
    const symbol = module && checker.getExportsOfModule(module).find((s) => s.name === name)
    const init = symbol && initializerOf(symbol, checker)
    if (!init) throw new ConfigError(`${file} has no exported object "${name}"`)
    const values = new Map<string, Value>()
    const spans = new Map()
    result.spans.set(locale, spans)
    new Reader(root, values, spans, result, checker).read(init, '')
    result.byLocale.set(locale, values)
  }
  return result
}

function readJson(root: string, config: Config, messages: JsonMessages): Messages {
  const result: Messages = { byLocale: new Map(), keyOfNode: new Map(), files: new Set(), spans: new Map() }
  for (const locale of localesOf(config)) {
    const values = new Map<string, Value>()
    const spans = new Map()
    result.spans.set(locale, spans)
    const pattern = messages.path.replaceAll('{locale}', locale)
    const files: { file: string; ns: string }[] = []
    if (pattern.includes('{ns}')) {
      const [before, after] = pattern.split('{ns}') as [string, string]
      const dir = path.resolve(root, path.dirname(`${before}x`))
      const prefix = path.basename(`${before}x`).slice(0, -1)
      for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [])
        if (f.startsWith(prefix) && f.endsWith(after))
          files.push({ file: path.join(dir, f), ns: f.slice(prefix.length, f.length - after.length) })
    } else files.push({ file: path.resolve(root, pattern), ns: '' })
    if (!files.length || !fs.existsSync(files[0]!.file))
      throw new ConfigError(`No dictionary for "${locale}" at ${pattern}`)
    for (const { file, ns } of files) {
      const source = ts.parseJsonText(file, fs.readFileSync(file, 'utf8'))
      const top = source.statements[0]?.expression
      if (top) new Reader(root, values, spans, result).read(top, ns, source)
    }
    result.byLocale.set(locale, values)
  }
  return result
}

function initializerOf(symbol: ts.Symbol, checker: ts.TypeChecker): ts.Expression | undefined {
  if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
  const d = symbol.valueDeclaration
  if (d && ts.isVariableDeclaration(d)) return d.initializer
  if (d && ts.isExportAssignment(d)) return d.expression
  return undefined
}

/** Walks one language's object literal. Reads syntax only, never runs app code. */
class Reader {
  constructor(
    private root: string,
    private values: Map<string, Value>,
    private spans: Map<string, (Span | undefined)[]>,
    private result: Messages,
    private checker?: ts.TypeChecker,
  ) {}

  private follow(id: ts.Identifier, shorthand?: ts.ShorthandPropertyAssignment): ts.Expression | undefined {
    const symbol = shorthand
      ? this.checker?.getShorthandAssignmentValueSymbol(shorthand)
      : this.checker?.getSymbolAtLocation(id)
    return symbol && initializerOf(symbol, this.checker!)
  }

  read(expr: ts.Expression, key: string, source = expr.getSourceFile()): void {
    const node = unwrap(expr)
    this.result.files.add(source.fileName)
    if (ts.isIdentifier(node)) {
      const target = this.follow(node)
      if (target) return this.read(target, key)
    }
    if (ts.isObjectLiteralExpression(node)) {
      this.result.keyOfNode.set(node, key)
      for (const p of node.properties) {
        if (ts.isSpreadAssignment(p)) {
          this.read(p.expression, key, source)
          // A spread reads as its own object; this literal still owns the key.
          continue
        }
        const name = p.name
        const text =
          ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name) ? name.text : undefined
        if (text === undefined) continue
        const child = join(key, text)
        this.result.keyOfNode.set(p, child)
        if (ts.isPropertyAssignment(p)) this.read(p.initializer, child, source)
        else if (ts.isShorthandPropertyAssignment(p)) {
          const target = this.follow(p.name, p)
          if (target) this.read(target, child)
        } else if (ts.isMethodDeclaration(p)) this.leaf(p, child, source)
      }
    } else if (ts.isArrayLiteralExpression(node)) {
      node.elements.forEach((e, i) => this.read(e, join(key, String(i)), source))
    } else this.leaf(node, key, source)
  }

  private leaf(node: ts.Expression | ts.MethodDeclaration, key: string, source: ts.SourceFile) {
    const fn = ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isMethodDeclaration(node) ? node : undefined
    const names = fn ? fn.parameters.map((p) => p.name.getText(source)) : []
    const body = fn ? returned(fn) : (node as ts.Expression)
    const rendered: Variant[] = body ? render(body, '', source) : [{ when: '', text: node.getText(source) }]
    const variants = rendered.map(({ when, text }) => ({ when, text }))
    const simple = fn ? fn.parameters.flatMap((p) => (ts.isIdentifier(p.name) ? [p.name.text] : [])) : []
    const spans = rendered.map(
      (v) => v.node && spanOf(v.node, source, v.text, [...new Set([...simple, ...expressions(v.node, source)])], !this.checker),
    )
    this.spans.set(key, spans)
    const params = new Set<string>()
    if (fn) {
      const visit = (n: ts.Node) => {
        if (ts.isIdentifier(n) && names.includes(n.text)) params.add(`#${names.indexOf(n.text) + 1}`)
        ts.forEachChild(n, visit)
      }
      if (fn.body) visit(fn.body)
    } else {
      for (const v of variants) for (const p of placeholders(v.text)) params.add(p)
    }
    this.values.set(key, {
      text: variants.map((v) => v.text).join(' / '),
      ...(variants.length > 1 && { variants }),
      params: [...params].sort(),
      editable: spans.every((s) => s !== undefined),
      file: path.relative(this.root, source.fileName),
      line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
    })
  }
}

/** `{name}`, `{{name}}` and the argument of ICU `{n, plural, ...}`. */
function placeholders(text: string): string[] {
  const found: string[] = []
  for (const m of text.matchAll(/\{\{\s*([\w.]+)[^}]*\}\}|\{\s*(\w+)\s*(?=\}|,\s*(?:plural|select|selectordinal|number|date|time)\b)/g))
    found.push((m[1] ?? m[2])!)
  return found
}

function returned(fn: ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration): ts.Expression | undefined {
  if (!fn.body) return undefined
  if (!ts.isBlock(fn.body)) return fn.body
  const only = fn.body.statements.length === 1 ? fn.body.statements[0]! : undefined
  return only && ts.isReturnStatement(only) ? only.expression : undefined
}

/** `node` is set when the text comes from that one literal, so it can be rewritten in place. */
type Variant = { when: string; text: string; node?: ts.Expression }

const expressions = (node: ts.Expression, source: ts.SourceFile) =>
  ts.isTemplateExpression(node) ? node.templateSpans.map((s) => s.expression.getText(source)) : []

/** Turns an expression into the text(s) it can produce. */
function render(expr: ts.Expression, when: string, source: ts.SourceFile): Variant[] {
  const node = unwrap(expr)
  if (ts.isStringLiteralLike(node)) return [{ when, text: node.text, node }]
  if (ts.isConditionalExpression(node)) {
    const test = node.condition.getText(source)
    const and = (s: string) => (when ? `${when}, ${s}` : s)
    return [...render(node.whenTrue, and(test), source), ...render(node.whenFalse, and('otherwise'), source)]
  }
  let parts: (string | ts.Expression)[] | undefined
  if (ts.isTemplateExpression(node))
    parts = [node.head.text, ...node.templateSpans.flatMap((s) => [s.expression, s.literal.text])]
  else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
    parts = [node.left, node.right]
  if (!parts) return [{ when, text: `{${node.getText(source)}}` }]
  let out: Variant[] = [{ when, text: '' }]
  for (const part of parts) {
    const options = typeof part === 'string' ? [{ when: '', text: part }] : render(part, '', source)
    out = out.flatMap((o) =>
      options.map((p) => ({ when: [o.when, p.when].filter(Boolean).join(', '), text: o.text + p.text })),
    )
  }
  if (out.length === 1 && ts.isTemplateExpression(node)) {
    const names = expressions(node, source)
    const fixed = [node.head.text, ...node.templateSpans.map((s) => s.literal.text)]
    const plain = fixed[0] + names.map((n, i) => `{${n}}${fixed[i + 1]}`).join('')
    // Skip the odd text where `{name}` could mean either the value or those literal characters.
    if (plain === out[0]!.text && !fixed.some((f) => names.some((n) => f.includes(`{${n}}`)))) out[0]!.node = node
  }
  return out
}
