import type * as ast from '../ast.ts'

// A block of additive updates repeats when the outer counter occurs only
// modulo constants. A linear index inside a fixed inner range repeats with
// the same period. Reject reads of the sums, calls and floating-point math.
// This proof runs after the portable loop checker has validated all targets.
export function integerPeriod(
  body: ast.Statement[],
  index: string,
  initial: string[],
  arrays: number,
): number {
  if (arrays || initial.some((raw) => !small(Number(raw)))) return 0

  let period = 1
  let budget = 0

  function small(n: number) {
    return Number.isSafeInteger(n) && n >= 0 && n <= 1048576
  }

  // Non-negative affine expressions stay exact even before taking the
  // remainder: the runtime caps the outer range at 2^31.
  function affine(e: ast.Expression, inner?: string): boolean {
    if (e.kind === 'Identifier') return e.name === index
    if (e.kind !== 'BinaryExpression') return false
    if (e.operator === '*')
      return (
        e.left.kind === 'Identifier' &&
        e.left.name === index &&
        e.right.kind === 'NumberLiteral' &&
        small(e.right.value)
      )

    return (
      e.operator === '+' &&
      e.right.kind === 'Identifier' &&
      e.right.name === inner &&
      affine(e.left, inner)
    )
  }

  function magnitude(e: ast.Expression, inner?: string): number {
    if (e.kind === 'NumberLiteral' && small(e.value)) return e.value
    if (e.kind !== 'BinaryExpression') return Infinity
    if (e.operator === '%' && e.right.kind === 'NumberLiteral' && affine(e.left, inner)) {
      const n = e.right.value

      if (!small(n) || n < 1) return Infinity
      if (period % n) period *= n

      return n - 1
    }

    if (!['+', '-', '*'].includes(e.operator)) return Infinity

    const a = magnitude(e.left, inner),
      b = magnitude(e.right, inner)

    if (!small(a) || !small(b)) return Infinity

    return e.operator === '*' ? a * b : a + b
  }

  function test(e: ast.Expression, inner?: string): boolean {
    if (e.kind !== 'BinaryExpression') return false
    if (e.operator === '&&' || e.operator === '||')
      return test(e.left, inner) && test(e.right, inner)

    return small(magnitude(e.left, inner)) && small(magnitude(e.right, inner))
  }

  function check(nodes: ast.Statement[], width: number, inner?: string): boolean {
    for (const node of nodes) {
      if (node.kind === 'IfStatement') {
        const alt = node.alternate

        if (
          !test(node.condition, inner) ||
          !check(node.consequent.body, width, inner) ||
          (alt && !check(alt.kind === 'IfStatement' ? [alt] : alt.body, width, inner))
        )
          return false
      } else if (node.kind === 'ForInStatement') {
        if (
          inner ||
          node.iterable.kind !== 'RangeExpression' ||
          node.iterable.to.kind !== 'NumberLiteral' ||
          !check(node.body.body, node.iterable.to.value, node.value.name)
        )
          return false
      } else if (
        node.kind === 'AssignmentStatement' &&
        (node.operator === '+=' || node.operator === '-=')
      ) {
        budget += width * magnitude(node.values[0]!, inner)
        if (!small(budget)) return false
      } else return false
    }

    return true
  }

  // |initial| + 2^31 * budget is below 2^52, including intermediate
  // updates of opposite signs. Block differences and products are exact.
  return check(body, 1) && period <= 4096 ? period : 0
}
