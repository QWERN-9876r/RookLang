import { styleText } from 'node:util'
import type * as ast from '../compiler/ast.ts'
import { formatDiagnostic, type Diagnostic } from '../compiler/diagnostics.ts'
import { isKeyword, type TokenKind } from '../compiler/lexer/token.ts'
import { parse } from '../compiler/parser/parser.ts'
import type { SourceFile } from '../compiler/source.ts'
import { forEachChild } from '../compiler/ast/walk.ts'

const PALETTE = {
  tag: [71, 'green'],
  attribute: [74, 'blue'],
  string: [110, 'cyan'],
  literal: [143, 'yellow'],
  keyword: [139, 'magenta'],
  declaration: [167, 'red'],
  call: [140, 'magenta'],
  type: [73, 'cyan'],
  brace: [133, 'magenta'],
  bracket: [67, 'blue'],
} as const

type Color = keyof typeof PALETTE | 'dim'
type Highlight = { start: number; end: number; color: Color }

const COLORS: Partial<Record<TokenKind, Color>> = {
  String: 'string',
  Template: 'string',
  TemplateHead: 'string',
  TemplateMiddle: 'string',
  TemplateTail: 'string',
  JsxString: 'string',
  RegExp: 'string',
  Number: 'literal',
  BigInt: 'literal',
  true: 'literal',
  false: 'literal',
  null: 'literal',
  const: 'declaration',
  let: 'declaration',
  func: 'declaration',
  comp: 'declaration',
  class: 'declaration',
  interface: 'declaration',
  new: 'bracket',
  '=>': 'declaration',
  '{': 'brace',
  '}': 'brace',
  '[': 'bracket',
  ']': 'bracket',
  '(': 'bracket',
  ')': 'bracket',
  JsxTagOpen: 'dim',
  JsxCloseTagOpen: 'dim',
  JsxTagEnd: 'dim',
  JsxSelfClose: 'dim',
}

// Color only the source lines that get printed, using the lexer state of the whole file.
const highlights = new WeakMap<SourceFile, Highlight[]>()

function typeNames(program: ast.Program): Set<number> {
  const offsets = new Set<number>()
  const visit = (node: ast.Node): void => {
    if (
      node.kind === 'TypeReference' ||
      node.kind === 'TypeParameter' ||
      node.kind === 'ClassDeclaration' ||
      node.kind === 'InterfaceDeclaration' ||
      node.kind === 'TypeAliasDeclaration'
    )
      offsets.add(node.name.start)

    if ('typeParams' in node) node.typeParams?.forEach(visit)
    if (node.kind === 'FuncType' && node.rest) visit(node.rest)
    forEachChild(node, visit)
  }

  visit(program)

  return offsets
}

function highlightsOf(file: SourceFile): Highlight[] {
  const cached = highlights.get(file)

  if (cached) return cached

  const { tokens, comments, program } = parse(file.text)
  const types = typeNames(program)
  const ranges = comments.map(({ start, end }): Highlight => ({ start, end, color: 'dim' }))

  for (const [index, { kind, start, end }] of tokens.entries()) {
    const prev = tokens[index - 1]?.kind
    let color = COLORS[kind]

    if (kind === 'JsxName')
      color = prev === 'JsxTagOpen' || prev === 'JsxCloseTagOpen' ? 'tag' : 'attribute'
    else if (kind === 'Identifier' && types.has(start)) color = 'type'
    else if (kind === 'Identifier' && tokens[index + 1]?.kind === '(') color = 'call'
    else if (color === undefined && isKeyword(kind)) color = 'keyword'

    if (color) ranges.push({ start, end, color })
  }

  ranges.sort((a, b) => a.start - b.start)
  highlights.set(file, ranges)

  return ranges
}

const style = (format: Parameters<typeof styleText>[0], text: string): string =>
  styleText(format, text, { validateStream: false })

function highlightLine(
  text: string,
  start: number,
  ranges: readonly Highlight[],
  paint: (color: Color, text: string) => string,
): string {
  const end = start + text.length
  let low = 0
  let high = ranges.length

  while (low < high) {
    const mid = (low + high) >> 1

    if (ranges[mid]!.end <= start) low = mid + 1
    else high = mid
  }

  let output = ''
  let cursor = 0

  for (let i = low; i < ranges.length && ranges[i]!.start < end; i++) {
    const range = ranges[i]!
    const from = Math.max(0, range.start - start)
    const to = Math.min(text.length, range.end - start)

    output += text.slice(cursor, from) + paint(range.color, text.slice(from, to))
    cursor = to
  }

  return output + text.slice(cursor)
}

export function formatTerminalDiagnostic(
  file: SourceFile,
  diagnostic: Diagnostic,
  severity: 'error' | 'warning' = 'error',
): string {
  if (styleText('bold', 'x', { stream: process.stderr }) === 'x')
    return formatDiagnostic(file, diagnostic, severity)

  const extended =
    (process.stderr.getColorDepth?.() ?? 0) >= 8 || Number(process.env['FORCE_COLOR']) >= 2
  const paint = (color: Color, text: string): string => {
    if (color === 'dim') return style('dim', text)

    const [index, fallback] = PALETTE[color]

    return extended ? `\x1b[38;5;${index}m${text}\x1b[39m` : style(fallback, text)
  }

  return formatDiagnostic(
    file,
    diagnostic,
    severity,
    (format, text) => style(format === 'path' ? 'cyan' : format, text),
    (text, start) => highlightLine(text, start, highlightsOf(file), paint),
  )
}
