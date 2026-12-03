import type * as ast from '../ast.ts'
import { literal } from './types/constructors.ts'
import type { SimpleType, Type } from './types/model.ts'

/** Keep a numeric constant precise where its range is part of the expected type. */
export function integerLiteral(node: ast.Expression, expected: Type | null): Type | null {
  if (!expected || !expectsInteger(expected)) return null
  if (node.kind === 'NumberLiteral') return literal(node.value)
  if (
    node.kind === 'UnaryExpression' &&
    (node.operator === '+' || node.operator === '-') &&
    node.argument.kind === 'NumberLiteral'
  ) {
    return literal(node.operator === '-' ? -node.argument.value : node.argument.value)
  }

  return null
}

function expectsInteger(type: Type): boolean {
  switch (type.kind) {
    case 'number':
      return type.integer !== undefined

    case 'nullable':
      return expectsInteger(type.type)

    case 'union':
      return type.types.some(expectsInteger)

    default:
      return false
  }
}

export function inIntegerRange(value: unknown, type: NonNullable<SimpleType['integer']>): boolean {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    (type === 'int' || (value >= -2147483648 && value <= 2147483647))
  )
}
