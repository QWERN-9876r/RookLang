import type { Markup } from '../compiler/compile.ts'
import type { Diagnostic } from '../compiler/diagnostics.ts'
import { tokenize } from '../compiler/lexer/lexer.ts'
import type { Token } from '../compiler/lexer/token.ts'
import { parse } from '../compiler/parser/parser.ts'
import { cleanJsxText } from '../compiler/parser/syntax.ts'
import { forEachChild } from '../compiler/ast/walk.ts'
import type * as ast from '../compiler/ast.ts'

interface FormatResult {
  code: string
  diagnostics: Diagnostic[]
}

type Part = Pick<Token, 'start' | 'end' | 'text'> & { kind: Token['kind'] | 'comment' }

const opens = new Set(['{', '[', '('])
const closes = new Set(['}', ']', ')'])
const literal = /^(JsxText|CssText|Template(?:Head|Middle|Tail)?)$/
const assignments = /^(?:=|[+*/%&|^-]=|\*\*=|&&=|\|\|=|\?\?=|<<=|>>=|>>>=)$/
const expressionKeywords = new Set(['if', 'for', 'switch', 'return', 'throw'])

export function format(
  source: string,
  {
    markup = false,
    tabWidth = 4,
    useTabs = false,
  }: { markup?: Markup; tabWidth?: number; useTabs?: boolean } = {},
): FormatResult {
  const syntax = parse(source, { markup, preserveHooks: true })

  if (syntax.diagnostics.length > 0) return { code: source, diagnostics: syntax.diagnostics }

  const { tokens, comments } = tokenize(source)
  const written = tokens.filter((token) => token.text !== '')
  const parts: Part[] = [
    ...written,
    ...comments.map(({ start, end }) => ({
      kind: 'comment' as const,
      start,
      end,
      text: source.slice(start, end),
    })),
  ].sort((a, b) => a.start - b.start)
  const infix = infixTokens(syntax.program, written)
  const braces = expressionBraces(syntax.program, written)
  const first = parts[0]

  if (!first) return { code: '', diagnostics: [] }

  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  const indentUnit = useTabs ? '\t' : ' '.repeat(Math.max(0, tabWidth))
  const bom = source.startsWith('\uFEFF') ? '\uFEFF' : ''
  let text = bom
  let depth = 0
  let elements = 0
  const tags: { open: boolean; depth: number }[] = []
  const jsxBoundaries = jsxContentBoundaries(syntax.program, written)
  let previous: Part | undefined

  for (const [index, part] of parts.entries()) {
    const gap = previous ? source.slice(previous.end, part.start) : ''
    const lines = gap.match(/\n/g)?.length ?? 0

    if (closes.has(part.kind)) depth = Math.max(0, depth - 1)
    if (part.kind === 'JsxCloseTagOpen') elements--

    const inTag = tags.at(-1)?.depth === depth
    const indent = depth + elements
    const attribute =
      inTag &&
      (part.kind === 'JsxName' || part.kind === '{') &&
      previous?.kind !== 'JsxTagOpen' &&
      previous?.kind !== 'JsxCloseTagOpen'

    if (previous) {
      if (literal.test(previous.kind) || literal.test(part.kind) || jsxBoundaries.has(part.start)) {
        // These tokens contain user text and their boundaries can be significant.
        text += gap
      } else if (lines > 0) {
        const offset = part.kind === 'case' || part.kind === 'default' ? 1 : 0

        text +=
          eol.repeat(Math.min(lines, 2)) +
          indentation(indent + Number(attribute) - offset, indentUnit)
      } else {
        text += separator(previous, part, gap, infix, inTag, braces)
      }
    }

    if (part.kind === 'JsxText') {
      const next = parts[index + 1]
      const finalIndent = indent - Number(next?.kind === 'JsxCloseTagOpen')

      text += alignJsxText(part.text, eol, indent, finalIndent, indentUnit)
    } else {
      text += part.text
    }

    if (opens.has(part.kind)) depth++
    if (part.kind === 'JsxTagOpen' || part.kind === 'JsxCloseTagOpen') {
      tags.push({ open: part.kind === 'JsxTagOpen', depth })
    }

    if (part.kind === 'JsxTagEnd' || part.kind === 'JsxSelfClose') {
      const tag = tags.pop()

      if (part.kind === 'JsxTagEnd' && tag?.open) elements++
    }

    previous = part
  }

  text += eol

  // Newlines and ambiguous tokens are part of Rook syntax. Leave the source intact if a
  // rewrite would change tokenization or the parsed program.
  const formatted = tokenize(text).tokens
  const sameTokens =
    formatted.length === tokens.length &&
    formatted.every((token, index) => {
      const original = tokens[index]!

      return (
        token.kind === original.kind &&
        (token.kind === 'JsxText'
          ? cleanJsxText(token.text) === cleanJsxText(original.text)
          : token.text === original.text) &&
        (token.kind === 'EOF' || Boolean(token.newlineBefore) === Boolean(original.newlineBefore))
      )
    })

  if (!sameTokens || parse(text, { markup, preserveHooks: true }).diagnostics.length)
    return { code: source, diagnostics: [] }

  return { code: text, diagnostics: [] }
}

function indentation(level: number, unit: string): string {
  return unit.repeat(Math.max(0, level))
}

function alignJsxText(
  text: string,
  eol: string,
  indent: number,
  finalIndent: number,
  indentUnit: string,
): string {
  const lines = text.split(/\r?\n/)

  return lines
    .map((line, index) => {
      if (index === 0) return line
      if (index === lines.length - 1) return indentation(finalIndent, indentUnit) + line.trimStart()

      return line.trim() ? indentation(indent, indentUnit) + line.trim() : ''
    })
    .join(eol)
}

function separator(
  left: Part,
  right: Part,
  gap: string,
  infix: Set<number>,
  tag: boolean,
  braces: Set<number>,
): string {
  const a = left.kind
  const b = right.kind

  if (a === 'comment' || b === 'comment') return ' '
  if (tag && (a === '=' || b === '=')) return ''
  if (left.text === '$' && b === '{' && braces.has(right.start)) return ''
  if ((a === '{' && braces.has(left.start)) || (b === '}' && braces.has(right.start))) return ''
  if (b === 'JsxTagEnd' || a === 'JsxTagOpen' || a === 'JsxCloseTagOpen') return ''
  if (b === 'JsxSelfClose') return ' '
  if (infix.has(left.start) || infix.has(right.start) || assignments.test(a) || assignments.test(b))
    return ' '
  if (b === ',' || b === ';' || b === ':' || b === ')' || b === ']' || a === '(' || a === '[')
    return ''
  if (a === '.' || b === '.' || a === '?.' || b === '?.' || a === '..' || b === '..') return ''
  if (expressionKeywords.has(a)) return ' '
  if (a === '!' || b === '!' || a === '~' || a === '@' || a === '...' || b === '++' || b === '--')
    return ''
  if (b === '(') return ''
  if (a === '<' || b === '>' || b === '<' || b === '[' || a === '?' || a === '<-') return ''
  if (a === '{' && b === '}') return ''
  if (
    a === ',' ||
    a === ';' ||
    a === ':' ||
    a === '{' ||
    b === '}' ||
    b === '{' ||
    a === '=>' ||
    b === '=>'
  )
    return ' '

  if (/[\p{L}\p{N}_$]/u.test(left.text.at(-1) ?? '') && /^[\p{L}\p{N}_$]/u.test(right.text))
    return ' '

  return gap.length > 0 ? ' ' : ''
}

function infixTokens(program: ast.Program, tokens: Token[]): Set<number> {
  const offsets = new Set<number>()
  const visit = (node: ast.Node): void => {
    if (node.kind === 'BinaryExpression') {
      addOperator(node.left.end, node.right.start, node.operator)
    } else if (node.kind === 'ConditionalExpression') {
      addOperator(node.test.end, node.consequent.start, '?')
      addOperator(node.consequent.end, node.alternate.start, ':')
    }

    forEachChild(node, visit)
  }

  function addOperator(start: number, end: number, operator: string): void {
    const index = lowerBound(tokens, start)

    for (let i = index; i < tokens.length && tokens[i]!.start < end; i++) {
      const token = tokens[i]!

      if (token.kind === operator) {
        offsets.add(token.start)
        break
      }
    }
  }

  visit(program)

  return offsets
}

function expressionBraces(program: ast.Program, tokens: Token[]): Set<number> {
  const offsets = new Set<number>()
  const visit = (node: ast.Node): void => {
    if (node.kind === 'SpliceExpression') {
      const opening = tokens[lowerBound(tokens, node.start) + 1]

      if (opening?.kind === '{') addPair(opening.start, node.end)
    } else if (
      node.kind === 'JsxExpressionContainer' ||
      node.kind === 'JsxStatementContainer' ||
      node.kind === 'JsxSpreadAttribute'
    ) {
      addPair(node.start, node.end)
    } else if (node.kind === 'JsxAttribute' && node.value && node.value.kind !== 'StringLiteral') {
      const index = lowerBound(tokens, node.value.start)
      const opening = tokens[index - 1]

      if (opening?.kind === '{') {
        let depth = 0

        for (let i = index - 1; i < tokens.length; i++) {
          const token = tokens[i]!

          if (token.kind === '{') depth++
          if (token.kind === '}' && --depth === 0) {
            offsets.add(opening.start)
            offsets.add(token.start)
            break
          }
        }
      }
    }

    forEachChild(node, visit)
  }

  function addPair(start: number, end: number): void {
    const opening = tokens[lowerBound(tokens, start)]
    const closing = tokens[lowerBound(tokens, end) - 1]

    if (opening?.kind === '{' && closing?.kind === '}') {
      offsets.add(opening.start)
      offsets.add(closing.start)
    }
  }

  visit(program)

  return offsets
}

function lowerBound(tokens: Token[], offset: number): number {
  let start = 0
  let end = tokens.length

  while (start < end) {
    const middle = (start + end) >>> 1

    if (tokens[middle]!.start < offset) start = middle + 1
    else end = middle
  }

  return start
}

function jsxContentBoundaries(program: ast.Program, tokens: Token[]): Set<number> {
  const offsets = new Set<number>()
  const visit = (node: ast.Node): void => {
    if (node.kind === 'ElementExpression') {
      const closing = tokens[lowerBound(tokens, node.end) - 3]

      if (closing?.kind === 'JsxCloseTagOpen') offsets.add(closing.start)
      if (closing?.kind === 'JsxTagEnd' && node.tag === null) {
        const fragmentClose = tokens[lowerBound(tokens, node.end) - 2]

        if (fragmentClose?.kind === 'JsxCloseTagOpen') offsets.add(fragmentClose.start)
      }

      for (const child of node.children) offsets.add(child.start)
    }

    forEachChild(node, visit)
  }

  visit(program)

  return offsets
}
