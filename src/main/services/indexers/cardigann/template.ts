// The small slice of Go's text/template that Cardigann site definitions use (the definition
// format of Jackett/Prowlarr; this evaluator is written from that format, not copied):
// {{ .Var }}, {{ if }} / {{ else if }} / {{ else }} / {{ end }},
// {{ range .List }} … {{ . }} … {{ end }} (also `$i, $e :=`), parenthesised sub-expressions, string
// and number literals and the functions and, or, not, eq, ne, join, re_replace.
//
// Variables are flat: the key is the whole dotted name (".Config.apikey", ".Result.title").
// A missing or false value is null. A truthy value is any non-blank string or non-empty list.
import { toJsRegExp } from './regex'

export type TemplateValue = string | string[] | null
export type TemplateVars = Record<string, TemplateValue | undefined>

export interface RenderOptions {
  /** Applied to every substituted value (not to the literal text): path templates URL-encode. */
  escape?: (value: string) => string
}

type Operand =
  | { kind: 'var'; name: string }
  | { kind: 'local'; name: string }
  | { kind: 'dot' }
  | { kind: 'literal'; value: string }
  | { kind: 'call'; name: string; args: Operand[] }
  | { kind: 'pipe'; stages: Operand[] }

type Node =
  | { kind: 'text'; text: string }
  | { kind: 'out'; expr: Operand }
  | { kind: 'if'; branches: { cond: Operand | null; body: Node[] }[] }
  | { kind: 'range'; list: Operand; index: string | null; element: string | null; body: Node[] }

export class TemplateError extends Error {}

const FUNCTIONS: Record<string, true> = { and: true, or: true, not: true, eq: true, ne: true, join: true, re_replace: true }

// ── parsing ────────────────────────────────────────────────────────────────

interface Action {
  kind: 'text' | 'action'
  text: string
}

function split(template: string): Action[] {
  const out: Action[] = []
  let rest = template
  while (rest.length) {
    const open = rest.indexOf('{{')
    if (open < 0) {
      out.push({ kind: 'text', text: rest })
      break
    }
    let before = rest.slice(0, open)
    const close = rest.indexOf('}}', open + 2)
    if (close < 0) throw new TemplateError('Unclosed {{ in template')
    let inner = rest.slice(open + 2, close)
    if (inner.startsWith('-') && /\s/.test(inner[1] ?? '')) {
      before = before.trimEnd()
      inner = inner.slice(1)
    }
    let trimAfter = false
    if (inner.endsWith('-') && /\s/.test(inner[inner.length - 2] ?? '')) {
      trimAfter = true
      inner = inner.slice(0, -1)
    }
    if (before) out.push({ kind: 'text', text: before })
    out.push({ kind: 'action', text: inner.trim() })
    rest = rest.slice(close + 2)
    if (trimAfter) rest = rest.trimStart()
  }
  return out
}

/** Splits an expression into words, keeping quoted strings and parenthesised groups whole. */
function words(source: string): string[] {
  const out: string[] = []
  let i = 0
  while (i < source.length) {
    const c = source[i]!
    if (/\s/.test(c)) {
      i++
    } else if (c === '"' || c === '`') {
      let j = i + 1
      while (j < source.length && source[j] !== c) j += c === '"' && source[j] === '\\' ? 2 : 1
      if (j >= source.length) throw new TemplateError(`Unterminated string in {{ ${source} }}`)
      out.push(source.slice(i, j + 1))
      i = j + 1
    } else if (c === '(') {
      let depth = 0
      let j = i
      for (; j < source.length; j++) {
        const d = source[j]!
        if (d === '"' || d === '`') {
          j++
          while (j < source.length && source[j] !== d) j += d === '"' && source[j] === '\\' ? 2 : 1
        } else if (d === '(') depth++
        else if (d === ')' && --depth === 0) break
      }
      if (depth !== 0) throw new TemplateError(`Unbalanced parentheses in {{ ${source} }}`)
      out.push(source.slice(i, j + 1))
      i = j + 1
    } else if (c === '|') {
      out.push('|')
      i++
    } else {
      let j = i
      while (j < source.length && !/[\s"`()|]/.test(source[j]!)) j++
      out.push(source.slice(i, j))
      i = j
    }
  }
  return out
}

function unquote(word: string): string {
  if (word.startsWith('`')) return word.slice(1, -1)
  return word.slice(1, -1).replace(/\\(.)/g, (_, ch: string) => (ch === 'n' ? '\n' : ch === 't' ? '\t' : ch === 'r' ? '\r' : ch))
}

function operand(word: string): Operand {
  if (word === '.') return { kind: 'dot' }
  if (word.startsWith('"') || word.startsWith('`')) return { kind: 'literal', value: unquote(word) }
  if (word.startsWith('(')) return pipeline(word.slice(1, -1))
  if (word.startsWith('$')) return { kind: 'local', name: word }
  if (word.startsWith('.')) return { kind: 'var', name: word }
  if (/^-?\d+(\.\d+)?$/.test(word)) return { kind: 'literal', value: word }
  if (Object.hasOwn(FUNCTIONS, word)) return { kind: 'call', name: word, args: [] }
  throw new TemplateError(`Unsupported template word: ${word}`)
}

function command(ws: string[]): Operand {
  const [head, ...tail] = ws
  if (head === undefined) throw new TemplateError('Empty template expression')
  const first = operand(head)
  if (first.kind === 'call' && first.args.length === 0 && Object.hasOwn(FUNCTIONS, head)) return { kind: 'call', name: head, args: tail.map(operand) }
  if (tail.length) throw new TemplateError(`Unexpected arguments after ${head}`)
  return first
}

function pipeline(source: string): Operand {
  const stages: string[][] = [[]]
  for (const w of words(source)) {
    if (w === '|') stages.push([])
    else stages[stages.length - 1]!.push(w)
  }
  const cmds = stages.map(command)
  if (cmds.length === 1) return cmds[0]!
  return { kind: 'pipe', stages: cmds }
}

function parse(actions: Action[]): Node[] {
  let pos = 0

  function block(): { nodes: Node[]; stop: string | null } {
    const nodes: Node[] = []
    while (pos < actions.length) {
      const action = actions[pos++]!
      if (action.kind === 'text') {
        nodes.push({ kind: 'text', text: action.text })
        continue
      }
      const text = action.text
      if (/^end$/.test(text)) return { nodes, stop: 'end' }
      if (/^else$/.test(text)) return { nodes, stop: 'else' }
      if (/^else\s+if\s/.test(text)) return { nodes, stop: text }
      if (/^if\s/.test(text)) {
        const branches: { cond: Operand | null; body: Node[] }[] = []
        let cond: Operand | null = pipeline(text.slice(2))
        for (;;) {
          const inner = block()
          branches.push({ cond, body: inner.nodes })
          if (inner.stop === 'end') break
          if (inner.stop === 'else') cond = null
          else if (inner.stop?.startsWith('else')) cond = pipeline(inner.stop.replace(/^else\s+if/, ''))
          else throw new TemplateError('Missing {{ end }}')
        }
        nodes.push({ kind: 'if', branches })
      } else if (/^range\s/.test(text)) {
        const m = /^range\s+(?:(\$\w+)\s*,\s*)?(?:(\$\w+)\s*:=\s*)?(.+)$/.exec(text)
        if (!m) throw new TemplateError(`Unsupported range: ${text}`)
        const inner = block()
        if (inner.stop === 'else') block() // {{ range }}…{{ else }}…{{ end }}: the else part is ignored
        else if (inner.stop !== 'end') throw new TemplateError('Missing {{ end }}')
        // `$e := ` alone binds the element; `$i, $e :=` binds index and element.
        const [index, element] = m[1] && m[2] ? [m[1], m[2]] : [null, m[2] ?? null]
        nodes.push({ kind: 'range', list: pipeline(m[3]!), index, element, body: inner.nodes })
      } else {
        nodes.push({ kind: 'out', expr: pipeline(text) })
      }
    }
    return { nodes, stop: null }
  }

  const { nodes, stop } = block()
  if (stop) throw new TemplateError(`Unexpected {{ ${stop} }}`)
  return nodes
}

const cache = new Map<string, Node[]>()

function compile(template: string): Node[] {
  let nodes = cache.get(template)
  if (!nodes) {
    nodes = parse(split(template))
    if (cache.size > 2000) cache.clear()
    cache.set(template, nodes)
  }
  return nodes
}

// ── evaluation ─────────────────────────────────────────────────────────────

interface Scope {
  vars: TemplateVars
  dot: TemplateValue
  locals: Record<string, TemplateValue>
}

export function truthy(value: TemplateValue | undefined): boolean {
  if (value === null || value === undefined) return false
  if (Array.isArray(value)) return value.length > 0
  return value.trim() !== ''
}

const asText = (value: TemplateValue | undefined): string => (Array.isArray(value) ? value.join(' ') : (value ?? ''))
const equal = (a: TemplateValue | undefined, b: TemplateValue | undefined): boolean => (a ?? null) === (b ?? null) || (a == null && b === '') || (a === '' && b == null)

function call(name: string, args: TemplateValue[]): TemplateValue {
  switch (name) {
    case 'and': {
      let last: TemplateValue = null
      for (const arg of args) {
        last = arg
        if (!truthy(arg)) return arg
      }
      return last
    }
    case 'or': {
      let last: TemplateValue = null
      for (const arg of args) {
        last = arg
        if (truthy(arg)) return arg
      }
      return last
    }
    case 'not':
      return truthy(args[0] ?? null) ? null : 'True'
    case 'eq':
      return args.slice(1).some((other) => equal(args[0], other)) ? 'True' : null
    case 'ne':
      return equal(args[0], args[1]) ? null : 'True'
    case 'join':
      return Array.isArray(args[0]) ? args[0].join(asText(args[1])) : asText(args[0])
    case 're_replace':
      return asText(args[0]).replace(toJsRegExp(asText(args[1])), jsReplacement(asText(args[2])))
    default:
      throw new TemplateError(`Unknown function ${name}`)
  }
}

/** .NET replacement syntax → JS: ${name} becomes $<name>. */
export function jsReplacement(replacement: string): string {
  return replacement.replace(/\$\{(\w+)\}/g, '$<$1>')
}

function evaluate(expr: Operand, scope: Scope): TemplateValue {
  switch (expr.kind) {
    case 'literal':
      return expr.value
    case 'var':
      return scope.vars[expr.name] ?? null
    case 'local':
      return scope.locals[expr.name] ?? null
    case 'dot':
      return scope.dot
    case 'call':
      return call(
        expr.name,
        expr.args.map((a) => evaluate(a, scope))
      )
    case 'pipe': {
      let carried: TemplateValue = null
      expr.stages.forEach((stage, i) => {
        if (i === 0) carried = evaluate(stage, scope)
        else if (stage.kind === 'call') carried = call(stage.name, [...stage.args.map((a) => evaluate(a, scope)), carried])
        else throw new TemplateError('A pipe stage must be a function')
      })
      return carried
    }
  }
}

function run(nodes: Node[], scope: Scope, escape: (value: string) => string): string {
  let out = ''
  for (const node of nodes) {
    switch (node.kind) {
      case 'text':
        out += node.text
        break
      case 'out':
        out += escape(asText(evaluate(node.expr, scope)))
        break
      case 'if': {
        for (const branch of node.branches) {
          if (branch.cond === null || truthy(evaluate(branch.cond, scope))) {
            out += run(branch.body, scope, escape)
            break
          }
        }
        break
      }
      case 'range': {
        const list = evaluate(node.list, scope)
        const items = Array.isArray(list) ? list : []
        items.forEach((item, i) => {
          const locals = { ...scope.locals }
          if (node.index) locals[node.index] = String(i)
          if (node.element) locals[node.element] = item
          out += run(node.body, { ...scope, dot: item, locals }, escape)
        })
        break
      }
    }
  }
  return out
}

/** Renders `template` against `vars`. A template without "{{" is returned untouched. */
export function renderTemplate(template: string, vars: TemplateVars, options: RenderOptions = {}): string {
  if (!template.includes('{{')) return template
  return run(compile(template), { vars, dot: null, locals: {} }, options.escape ?? ((value) => value))
}
