import type * as ast from '../ast.ts'

export function arithmetic(operator: string): boolean {
  return ['+', '-', '*', '/', '%', '**'].includes(operator)
}

export function arithmeticExpression(node: ast.Expression): boolean {
  return (
    (node.kind === 'BinaryExpression' && arithmetic(node.operator)) ||
    (node.kind === 'UnaryExpression' && (node.operator === '+' || node.operator === '-'))
  )
}

/** Only the second target of a checked assignment can introduce a local. */
export const integerErrorLocals = new WeakSet<ast.Identifier>()

export function integerErrorLocal(node: ast.AssignmentStatement): string | undefined {
  const error = node.targets[1]

  return error?.kind === 'Identifier' && integerErrorLocals.has(error) ? error.name : undefined
}
