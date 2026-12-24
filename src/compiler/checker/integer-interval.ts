import type * as ast from '../ast.ts'
import type { SimpleType } from './types.ts'
import { inIntegerRange } from './integers.ts'

export type Width = NonNullable<SimpleType['integer']>
export type Range = readonly [number, number]

export const bounds: Record<Width, Range> = {
  int: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  int32: [-2147483648, 2147483647],
}

export function fits([lo, hi]: Range, width: Width): boolean {
  return inIntegerRange(lo, width) && inIntegerRange(hi, width)
}

export function literal(node: ast.Expression): number | undefined {
  if (node.kind === 'NumberLiteral' && Number.isSafeInteger(node.value)) return node.value
  if (node.kind !== 'UnaryExpression' || (node.operator !== '-' && node.operator !== '+')) return
  if (node.argument.kind !== 'NumberLiteral' || !Number.isSafeInteger(node.argument.value)) return

  return node.operator === '-' ? -node.argument.value : node.argument.value
}

// Arithmetic on integral endpoints is exact inside the safe range. Reject both
// endpoints if either leaves that range, including infinity and NaN.
export function calculate(op: string, [a, b]: Range, [c, d]: Range): Range | undefined {
  switch (op) {
    case '+':
      return [a + c, b + d]

    case '-':
      return [a - d, b - c]

    case '*': {
      const products = [a * c, a * d, b * c, b * d]

      return [Math.min(...products), Math.max(...products)]
    }

    case '/':
      if (c === d && c === 1) return [a, b]
      if (c === d && c === -1) return [-b, -a]
      if (a === b && c === d && c !== 0 && a % c === 0) return [a / c, a / c]
      break

    case '%': {
      if (c <= 0 && d >= 0) return

      const max = Math.max(Math.abs(c), Math.abs(d)) - 1

      return [Math.max(-max, Math.min(a, 0)), Math.min(max, Math.max(b, 0))]
    }

    case '**':
      if (c !== d) return
      if (c === 0) return [1, 1]
      if (c === 1) return [a, b]
      if (c === 2) return [0, Math.max(a * a, b * b)]
  }

  return
}
