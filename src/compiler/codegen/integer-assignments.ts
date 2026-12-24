import { CheckedTypes } from '../checker/integer-ranges.ts'
import type * as ast from '../ast.ts'
import { arithmeticExpression, integerErrorLocals } from '../analysis/arithmetic.ts'
import { assignmentTarget } from './development.ts'
import { TryEmitter } from './try.ts'
import { ARROW, arrayPattern, POSTFIX } from './syntax.ts'

export abstract class AssignmentEmitter extends TryEmitter {
  // The guard only selects a version. It never throws on behalf of a later
  // iteration, and it never coerces a JS object before the original comparison.
  protected integerLoop(node: ast.ForStatement | ast.ForInStatement, emit: () => void): void {
    const { types, trace, profileFile } = this.options
    const proof = types instanceof CheckedTypes && types.versions.get(node)

    if (!proof || trace || profileFile) return emit()

    const limit = this.expression(proof.limit, POSTFIX)
    const guard = `typeof ${limit} === "number" && ${limit} >= 0 && ${limit} <= ${proof.max} && ${limit} % 1 === 0`
    const saved = this.loopChecks
    const fast = this.block(() => {
      this.loopChecks = proof.checks
      try {
        emit()
      } finally {
        this.loopChecks = saved
      }
    })

    this.line(`if (${guard}) ${fast} else ${this.block(emit)}`)
  }

  // Catch only the RHS. A failed update must never invoke the destination setter.
  protected integerAssignment(node: ast.AssignmentStatement): boolean {
    const [target, error] = node.targets
    const [value] = node.values

    if (!target || !error || node.values.length !== 1 || !value || !arithmeticExpression(value))
      return false

    const blank = (expr: ast.Expression) => expr.kind === 'Identifier' && expr.name === '_'
    const result = this.temp()
    const failure = this.temp()
    const rhs = this.withHoisting(false, () => this.expression(value, ARROW))

    if (error.kind === 'Identifier' && integerErrorLocals.has(error))
      this.line(`let ${this.name(error.name)};`)
    this.line(`let ${result}, ${failure} = null;`)
    this.line(`try { ${result} = ${rhs}; } catch ($$caught) {`)
    this.line('  if (!($$caught instanceof $$rookRangeError)) throw $$caught;')
    this.line(`  ${failure} = $$caught;`)
    this.line('}')
    if (!blank(target))
      this.line(`if (${failure} === null) ${this.expression(target, POSTFIX)} = ${result};`)
    if (!blank(error)) this.line(`${this.expression(error, POSTFIX)} = ${failure};`)

    return true
  }

  /** `a = b`, `a, b = b, a` → `[a, b] = [b, a]`, `q, err = f()` → `[q, err] = f()`. */
  protected assignment(node: ast.AssignmentStatement): string {
    const isBlank = (target: ast.Expression) => target.kind === 'Identifier' && target.name === '_'

    if (node.targets.every(isBlank)) {
      // `_ = f()` only evaluates the values.
      if (node.values.length === 1) return this.expressionStatement(node.values[0]!)

      return `[${node.values.map((value) => this.expression(value, ARROW)).join(', ')}]`
    }

    this.markCommaOk(node.targets.length, node.values)

    const values = node.values.map((value) => this.expression(value, ARROW))

    if (node.targets.length === 1) {
      if (node.operator !== '=') return this.update(node.targets[0]!, node.operator, values[0])

      return `${assignmentTarget(node.targets[0]!, this.options.profileFile, (value, prec) => this.expression(value, prec))} ${node.operator} ${values[0]}`
    }

    const pattern = node.targets.map((target) =>
      isBlank(target) ? '' : this.expression(target, POSTFIX),
    )
    const value = values.length === 1 ? values[0]! : `[${values.join(', ')}]`

    return `${arrayPattern(pattern)} = ${value}`
  }
}
