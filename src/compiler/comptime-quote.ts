import type * as ast from './ast.ts'
import { forEachChild } from './ast/walk.ts'
import { fail } from './comptime-values.ts'

export function isCodeType(type: ast.TypeNode | null | undefined): boolean {
  return type?.kind === 'TypeReference' && type.name.name === 'Code'
}

type Budget = { remaining: number }
type Splice = (node: ast.SpliceExpression) => ast.Expression | ast.BlockStatement

// A template's own locals are fresh for every expansion. Spliced nodes retain the caller's names.
export function quoteExpander(bindings: Map<number, number>, budget: Budget) {
  let next = 0

  return (node: ast.QuoteExpression, splice: Splice): ast.Expression | ast.BlockStatement => {
    const locals = new Map<number, string>()

    function collect(child: ast.Node): void {
      if (child.kind === 'SpliceExpression') return
      if (child.kind === 'Parameter') locals.set(child.name.start, '$$quote' + ++next)
      if (child.kind === 'VariableDeclaration') {
        for (const name of child.names) locals.set(name.start, '$$quote' + ++next)
      }

      forEachChild(child, collect)
    }

    collect(node.expression)

    const rename = (id: ast.Identifier) => locals.get(bindings.get(id.start) ?? id.start)

    return copy(node.expression, budget, splice, 0, rename) as ast.Expression | ast.BlockStatement
  }
}

// Copy each occurrence independently. The checker and emitter attach facts to node identity.
function copy(
  value: unknown,
  budget: Budget,
  splice?: Splice,
  depth = 0,
  rename?: (id: ast.Identifier) => string | undefined,
): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value))
    return value.map((item) => copy(item, budget, splice, depth + 1, rename))

  const node = value as ast.Node

  if (--budget.remaining < 0 || depth > 128) fail(node, 'reduce the size or nesting of quoted code')
  if (
    splice &&
    node.kind === 'ExpressionStatement' &&
    node.expression.kind === 'SpliceExpression'
  ) {
    const inserted = splice(node.expression)

    return copy(
      inserted.kind === 'BlockStatement' ? inserted : { ...node, expression: inserted },
      budget,
      undefined,
      depth + 1,
    )
  }

  if (splice && node.kind === 'SpliceExpression') {
    const inserted = splice(node)

    if (inserted.kind === 'BlockStatement')
      fail(node, 'insert a statement quote as a standalone statement')

    return copy(inserted, budget, undefined, depth + 1)
  }

  if (node.kind === 'Identifier' && rename) {
    const name = rename(node)

    if (name) return { ...node, name }
  }

  if (splice && node.kind === 'QuoteExpression')
    return fail(node, 'use a splice to insert another quote')

  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      copy(child, budget, splice, depth + 1, rename),
    ]),
  )
}

export function copyCode<T extends ast.Expression | ast.BlockStatement>(
  node: T,
  budget: Budget,
): T {
  return copy(node, budget) as T
}
