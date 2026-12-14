import type { Expression } from '../ast.ts'
import { ARROW, POSTFIX } from './syntax.ts'

export function assignmentTarget(
  target: Expression,
  profileFile: string | undefined,
  expression: (node: Expression, precedence: number) => string,
): string {
  if (profileFile && target.kind === 'IndexExpression' && !target.optional) {
    return `$$inspectArrayTarget(${expression(target.object, ARROW)}, ${expression(target.index, ARROW)}).value`
  }

  return expression(target, POSTFIX)
}
