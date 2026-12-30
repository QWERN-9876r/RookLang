import type * as ast from '../compiler/ast.ts'
import {
  check,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '../compiler/checker/checker.ts'
import type { CoreCompileOptions } from '../compiler/compile.ts'
import { prepareCheck } from '../compiler/prepare-check.ts'
import { tokenize } from '../compiler/lexer/lexer.ts'
import { KEYWORDS, type Token } from '../compiler/lexer/token.ts'
import { parse } from '../compiler/parser/parser.ts'
import { forEachChild } from '../compiler/ast/walk.ts'

// Completion for editors: what can be written at a position of a module. The name being typed
// is replaced with CURSOR, a name that programs cannot use, and the module is checked: the checker
// lists what fits where it meets that name (src/compiler/checker/completion.ts). Syntax errors elsewhere do
// not matter, the parser skips the broken statements. If the statement at the cursor is broken
// itself, as code being typed usually is, the rest of its line is cut off and its brackets are
// closed: those of the line, then all those still open, as in a component whose `}` is not written
// yet, then also with an empty body after them, as in `func f(a str|`.

export type { Completion, CompletionContext, TextEdit } from '../compiler/checker/checker.ts'

const CURSOR = '$$cursor'

export interface CompletionList {
  /** Offsets of what the chosen item replaces: the part of the name before the cursor. */
  start: number
  end: number
  /** End of the whole name, if the cursor is in the middle of it. */
  replaceEnd?: number
  /** What the cursor is in; none where nothing is suggested or the check did not reach it. */
  context?: CompletionContext
  items: Completion[]
}

const STRINGS = new Set<Token['kind']>([
  'String',
  'Template',
  'TemplateHead',
  'TemplateMiddle',
  'TemplateTail',
  'JsxText',
  'JsxString',
  'CssText',
  'RegExp',
])

// `type` is a keyword only at the start of a statement, where it is offered too.
const VALUE_KEYWORDS = [...KEYWORDS, 'type']
// `queue` is a type of its own only in a type: elsewhere it is a name.
const TYPE_KEYWORDS = ['func', 'comp', 'chan', 'queue', 'topic']
/** Keywords only at the start of a statement at the top level of a component or a decorator. */
const COMPONENT_KEYWORDS = ['state', 'derived', 'ref', 'style', 'effect', 'mount']

export function completeModule(
  source: string,
  offset: number,
  options: CoreCompileOptions = {},
): CompletionList {
  const { tokens, comments, diagnostics } = tokenize(source)
  const empty = { start: offset, end: offset, items: [] }
  const token = tokens.find((each) => each.start < offset && offset <= each.end)

  if (token?.kind === 'String') {
    const closed = !diagnostics.some(
      (diagnostic) =>
        diagnostic.start === token.start && diagnostic.message === 'unterminated string literal',
    )

    if (!closed || offset < token.end)
      return options.library ? completeString(source, offset, token, closed, options) : empty
  }

  if (token && STRINGS.has(token.kind) && offset < token.end) return empty
  if (
    token?.kind === 'Number' ||
    token?.kind === 'BigInt' ||
    comments.some(
      ({ start, end }) =>
        start < offset &&
        (offset < end ||
          (offset === end &&
            !(source.startsWith('/*', start) && source.startsWith('*/', end - 2)))),
    )
  )
    return empty

  // The name being typed, `ti|tle`, is replaced as a whole.
  const word = token && /^[\p{ID_Start}$_]/u.test(token.text) ? token : null
  const start = word?.start ?? offset
  const end = word?.end ?? offset
  const range = { start, end: offset, ...(end > offset && { replaceEnd: end }) }
  const before = source.slice(0, start) + CURSOR
  const after = source.slice(end)
  const nextLines = after.replace(/^.*/, '')
  const line = source.slice(source.lastIndexOf('\n', start - 1) + 1, start)
  const open = unclosed(source.slice(0, start))
  const attempts = [
    ...new Set([
      before + after,
      before + unclosed(line) + nextLines,
      before + open + nextLines,
      `${before + open} {}${nextLines}`,
    ]),
  ]

  // `<Ca|` without the rest of the element yet.
  if (
    word?.kind === 'JsxName' ||
    tokens.some((each) => each.kind === 'JsxTagOpen' && each.end === start)
  ) {
    if (word?.kind === 'JsxName' && source.slice(start - 1, start) === '<') {
      // Keep the closing name in sync when replacing the opening name with the cursor.
      const closing = '</' + word.text + '>'

      attempts.splice(1, 0, before + after.replace(closing, () => '</' + CURSOR + '>'))
    }

    attempts.splice(1, 0, `${before} />${after}`)
  }

  if (
    options.markup !== false &&
    tokens.some((token) => token.kind === '@' && token.end === start)
  ) {
    attempts.push(`${before} comp RookCompletion() { return <div /> }${nextLines}`)
  }

  for (const text of attempts) {
    const { program } = parse(text, { markup: options.markup ?? true })
    const result = completeIn(program, options)

    if (result) {
      return {
        ...range,
        context: result.context,
        items: withKeywords(result, statementKeywords(program)),
      }
    }

    // The cursor is where a name is declared, `let ti|`: nothing to suggest.
    if (pathTo(program, CURSOR).length > 0) return empty
  }

  return { ...range, items: VALUE_KEYWORDS.map(keyword) }
}

/** Keeps the quotes and replaces just a literal's content, including an unfinished literal. */
function completeString(
  source: string,
  offset: number,
  token: Token,
  closed: boolean,
  options: CoreCompileOptions,
): CompletionList {
  const quote = token.text[0]!
  const prefix = source.slice(0, token.start)
  const before = prefix + quote + CURSOR + quote
  const suffix = /^[\w-]*/.exec(source.slice(offset, token.end))![0]
  const end = closed ? token.end - 1 : offset + suffix.length
  const after = source.slice(end + (closed ? 1 : 0))
  const withClosers = before + unclosed(prefix) + after.replace(/^.*/, '')

  for (const text of [before + after, withClosers]) {
    const { program } = parse(text, { markup: options.markup ?? true })
    const result = completeIn(program, options)

    if (result?.context !== 'literal') continue

    return {
      start: token.start + 1,
      end: offset,
      replaceEnd: end,
      context: result.context,
      items: closed
        ? result.items
        : result.items.map((item) => ({ ...item, insertText: item.name + quote })),
    }
  }

  return { start: offset, end: offset, items: [] }
}

function completeIn(program: ast.Program, options: CoreCompileOptions): CompletionResult | null {
  const { checkOptions } = prepareCheck(program, options)

  try {
    return check(program, { ...checkOptions, completion: CURSOR }).completion ?? null
  } catch {
    // The tree that the parser recovered from errors may surprise the checker.
    return null
  }
}

function withKeywords({ context, items }: CompletionResult, statement: string[]): Completion[] {
  if (context === 'value') return [...items, ...[...statement, ...VALUE_KEYWORDS].map(keyword)]
  if (context === 'type') return [...items, ...TYPE_KEYWORDS.map(keyword)]

  return items
}

function keyword(name: string): Completion {
  return { name, kind: 'keyword' }
}

/**
 * Words that are keywords only at the start of a statement (see src/compiler/parser/statements.ts), when the
 * cursor starts one: `select` anywhere, `dec` at the top level of the module and `state` and the
 * like at the top level of a component or a decorator.
 */
function statementKeywords(program: ast.Program): string[] {
  const path = pathTo(program, CURSOR)
  const [statement, block, owner] = [path.at(-2), path.at(-3), path.at(-4)]

  if (statement?.kind !== 'ExpressionStatement') return []
  if (block?.kind === 'Program') return ['select', 'dec']

  const component = owner?.kind === 'ComponentDeclaration' || owner?.kind === 'DecoratorDeclaration'

  return component && block?.kind === 'BlockStatement'
    ? ['select', ...COMPONENT_KEYWORDS]
    : ['select']
}

/** The nodes from `node` down to the identifier `name`, both included; empty if it is not there. */
function pathTo(node: ast.Node, name: string): ast.Node[] {
  if (node.kind === 'Identifier' && node.name === name) return [node]

  let path: ast.Node[] = []

  forEachChild(node, (child) => {
    if (path.length === 0) {
      const below = pathTo(child, name)

      if (below.length > 0) path = [node, ...below]
    }
  })

  return path
}

/** The brackets that `text` opens and does not close, closed. */
function unclosed(text: string): string {
  const open: string[] = []
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' }

  for (const { kind } of tokenize(text).tokens) {
    if (kind in pairs) open.push(pairs[kind]!)
    else if (kind === ')' || kind === ']' || kind === '}') open.pop()
  }

  return open.reverse().join('')
}
