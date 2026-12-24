import type * as ast from '../ast.ts'
import { arithmeticExpression, integerErrorLocals } from '../analysis/arithmetic.ts'
import { AssignmentChecker } from './assignments.ts'
import { ERROR } from './types.ts'

export abstract class IntegerAssignmentChecker extends AssignmentChecker {
  protected override checkAssignment(node: ast.AssignmentStatement): void {
    const [target, error] = node.targets
    const [value] = node.values

    if (
      !target ||
      !error ||
      node.targets.length !== 2 ||
      !value ||
      node.values.length !== 1 ||
      !arithmeticExpression(value)
    ) {
      return super.checkAssignment(node)
    }

    const type = this.checkValue(value)

    if (type.kind !== 'number' || !type.integer) {
      this.error(
        'assignment mismatch: use two targets only for checked int or int32 arithmetic',
        value,
      )

      return
    }

    this.expectAssignable(type, this.checkTarget(target), value)
    this.forget(target)

    if (
      error.kind === 'Identifier' &&
      error.name !== '_' &&
      !this.lookupValue(error.name) &&
      !this.implicitMember(error)
    ) {
      this.declareValue(error, 'let', ERROR)
      integerErrorLocals.add(error)
    } else {
      this.expectAssignable(ERROR, this.checkTarget(error), error)
      this.forget(error)
    }
  }
}
