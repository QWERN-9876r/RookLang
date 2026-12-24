import type * as ast from '../ast.ts'
import { arithmeticExpression } from '../analysis/arithmetic.ts'
import { mutexAcquisition } from '../checker/mutex.ts'
import { assignmentTarget } from './development.ts'
import { ExpressionEmitter } from './expressions.ts'
import { ARROW, BINARY, binaryOperator, POSTFIX, UNARY } from './syntax.ts'

export abstract class OperatorEmitter extends ExpressionEmitter {
  protected override operator(node: ast.BinaryExpression | ast.UnaryExpression): [string, number] {
    if (node.kind === 'UnaryExpression' && (node.operator === '++' || node.operator === '--')) {
      return [this.update(node.argument, node.operator, undefined, true), POSTFIX]
    }

    const type = this.options.types?.get(node)
    const text = node.kind === 'UnaryExpression' ? this.unary(node) : this.binary(node)

    if (
      type?.kind === 'number' &&
      type.integer &&
      arithmeticExpression(node) &&
      !this.safeInteger(node)
    )
      return [`$$checkInteger(${text}, "${type.integer}")`, POSTFIX]

    return [text, node.kind === 'UnaryExpression' ? UNARY : BINARY[node.operator]]
  }

  protected update(
    target: ast.Expression,
    operator: string,
    rhs?: string,
    postfix = false,
  ): string {
    const type = this.options.types?.get(target)
    const suffix = rhs === undefined ? operator : ` ${operator} ${rhs}`

    if (type?.kind !== 'number' || !type.integer || this.safeInteger(target)) {
      const text =
        rhs === undefined
          ? this.expression(target, POSTFIX)
          : assignmentTarget(target, this.options.profileFile, (value, prec) =>
              this.expression(value, prec),
            )

      return text + suffix
    }

    if (target.kind === 'MemberExpression' || target.kind === 'IndexExpression') {
      const object = this.expression(target.object, ARROW)
      const key =
        target.kind === 'MemberExpression'
          ? JSON.stringify(target.property.name)
          : this.expression(target.index, ARROW)

      return `$$integerTarget(${object}, ${key}, "${type.integer}").value${suffix}`
    }

    const name = this.expression(target, POSTFIX)
    const op = rhs === undefined ? operator[0] : operator.slice(0, -1)
    const value = rhs === undefined ? '1' : `(${rhs})`
    const old = postfix ? '$$old' : name
    const store = `${name} = $$checkInteger(${old} ${op} ${value}, "${type.integer}")`

    return postfix ? `(($$old) => (${store}, $$old))(${name})` : store
  }

  private unary(node: ast.UnaryExpression): string {
    if (node.operator === '<-')
      return `await ${this.receive(node.argument, this.commaOk.has(node))}`

    const lock = node.operator === 'await' && mutexAcquisition(node.argument, this.options.types)
    const argument = lock
      ? `${this.memberObject(lock.object, (node) => this.expression(node, POSTFIX))}.${lock.property.name}Async()`
      : this.expression(node.argument, UNARY)

    if (node.operator === 'await') {
      if (this.options.trace) return `await $$traceAwait(${argument}${this.traced(node)})`
      if (this.options.profileFile)
        return `await $$inspectAwait(${argument}, '${lock ? 'mutex' : 'unknown await'}')`
    }

    if (node.operator === 'typeof' || node.operator === 'await') {
      return `${node.operator} ${argument}`
    }

    // `- -x` must not turn into `--x`.
    const space =
      (node.operator === '-' || node.operator === '+') && argument.startsWith(node.operator)

    return `${node.operator}${space ? ' ' : ''}${argument}`
  }

  private binary(node: ast.BinaryExpression): string {
    const { operator } = node
    const precedence = BINARY[operator]
    const rightAssociative = operator === '**'
    const nullishMix = (operand: ast.Expression) =>
      operand.kind === 'BinaryExpression' &&
      (operator === '??'
        ? operand.operator === '||' || operand.operator === '&&'
        : (operator === '||' || operator === '&&') && operand.operator === '??')

    const left = this.expression(
      node.left,
      rightAssociative ? precedence + 1 : precedence,
      (operator === '**' &&
        (node.left.kind === 'UnaryExpression' || node.left.kind === 'AsExpression')) ||
        nullishMix(node.left),
    )
    const shortCircuits = operator === '&&' || operator === '||' || operator === '??'
    const right = this.withHoisting(this.hoist && !shortCircuits, () =>
      this.expression(
        node.right,
        rightAssociative ? precedence : precedence + 1,
        nullishMix(node.right),
      ),
    )

    return `${left} ${binaryOperator(node)} ${right}`
  }
}
