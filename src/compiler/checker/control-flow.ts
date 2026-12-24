import type * as ast from '../ast.ts'
import { assignedNames, assignedPaths, pathOf } from '../analysis/names.ts'
import { type Binding, type Narrowing, NARROWABLE, placeOf } from './context.ts'
import {
  arrayGuardArgument,
  narrowByArray,
  narrowByTypeof,
  literalValue,
  withoutLiteral,
  withNarrowing,
  mergeFlows,
  leaves,
  forgetWritten,
  withoutAssigned,
} from './flow.ts'
import { instanceTypeOf } from './helpers.ts'
import { StatementChecker } from './statements.ts'
import {
  ANY,
  BOOL,
  isAssignable,
  isComparable,
  isNullable,
  isSubclass,
  literal,
  nonNull,
  NULL,
  typeToString,
  union,
  unionMembers,
  widenLiterals,
} from './types.ts'

// if, for, switch and try, and how conditions narrow the types of variables and paths in the
// branches.

export abstract class ControlFlowChecker extends StatementChecker {
  protected override checkIf(node: ast.IfStatement): void {
    if (this.checkWithInit(node.init, () => this.checkIf({ ...node, init: null }))) return
    this.checkCondition(node.condition)

    const before = this.flow
    // Both are found from the flow before the `if`, not from the end of a branch.
    const whenTrue = this.narrow(node.condition, true)
    const whenFalse = this.narrow(node.condition, false)

    this.flow = withNarrowing(before, whenTrue)

    const branches = this.checkedTypes.branches

    branches.within(node.condition, true, () => this.checkBlock(node.consequent.body))

    const afterThen = this.flow

    this.flow = withNarrowing(before, whenFalse)

    const { alternate } = node

    branches.within(node.condition, false, () => {
      if (alternate?.kind === 'IfStatement') this.checkIf(alternate)
      else if (alternate) this.checkBlock(alternate.body)
    })

    const afterElse = this.flow

    // A branch that always leaves cannot reach the following statement.
    const thenLeaves = leaves(node.consequent)
    const elseLeaves = alternate !== null && leaves(alternate)

    if (thenLeaves && !elseLeaves) this.flow = afterElse
    else if (elseLeaves && !thenLeaves) this.flow = afterThen
    else this.flow = mergeFlows(afterThen, afterElse)
  }

  protected override checkFor(node: ast.ForStatement): void {
    this.withScope(() => {
      if (node.init) this.checkSimpleStatement(node.init)
      // Variables and paths assigned in the loop may change between iterations.
      this.dropNarrowing(node)

      const entry = this.flow

      if (node.condition) this.checkCondition(node.condition)
      this.checkedTypes.loop(node, (name) => this.lookupValue(name))
      this.flow = withNarrowing(entry, node.condition ? this.narrow(node.condition, true) : [])
      this.checkBlock(node.body.body)
      if (node.update) this.checkSimpleStatement(node.update)
      this.flow = entry
    })
  }

  protected checkSimpleStatement(node: ast.SimpleStatement): void {
    this.checkStatement(node)
  }

  /**
   * `if const v = f(); v > 0 { }`: the variables of the initializer are in a scope of their own,
   * around every branch. Returns whether `check` checked the statement inside it.
   */
  private checkWithInit(init: ast.VariableDeclaration | null, check: () => void): boolean {
    if (init === null) return false
    this.withScope(() => {
      this.checkStatement(init)
      check()
    })

    return true
  }

  protected override checkSwitch(node: ast.SwitchStatement): void {
    if (this.checkWithInit(node.init, () => this.checkSwitch({ ...node, init: null }))) return

    const discriminant = node.discriminant ? this.checkValue(node.discriminant) : null

    this.dropNarrowing(node)

    const entry = this.flow

    for (const switchCase of node.cases) {
      this.flow = entry
      for (const test of switchCase.tests) {
        if (discriminant === null) {
          this.checkCondition(test)
          continue
        }

        const type = this.checkValue(test, discriminant)

        if (!isComparable(type, discriminant)) {
          this.error(
            `cannot compare ${typeToString(discriminant)} with ${typeToString(type)}`,
            test,
          )
        }
      }

      const narrowing =
        discriminant === null
          ? switchCase.tests.length === 1
            ? this.narrow(switchCase.tests[0]!, true)
            : []
          : this.narrowCase(node, switchCase)

      this.flow = withNarrowing(entry, narrowing)
      this.checkBlock(switchCase.body)
    }

    this.flow = entry
  }

  /**
   * `switch filter { case "all": ... default: ... }`: in a case the discriminant has the literals
   * of its tests, in `default` the literals of no case.
   */
  protected narrowCase(node: ast.SwitchStatement, switchCase: ast.SwitchCase): Narrowing {
    const target = node.discriminant ? this.narrowable(node.discriminant) : undefined

    if (!target) return []

    const { place, type: current } = target

    if (!unionMembers(nonNull(current)).some((member) => member.kind === 'literal')) return []
    if (switchCase.tests.length > 0) {
      const values = switchCase.tests.map(literalValue)

      if (values.some((value) => value === undefined)) return []

      return [[place, union(values.map((value) => literal(value!)))]]
    }

    let rest = current

    for (const other of node.cases) {
      for (const test of other.tests) {
        const value = literalValue(test)

        if (value !== undefined) rest = withoutLiteral(rest, value)
      }
    }

    return [[place, rest]]
  }

  protected override checkTry(node: ast.TryStatement): void {
    this.dropNarrowing(node)

    const entry = this.flow

    this.flow = new Map(entry)
    this.checkBlock(node.block.body)

    const { handler, finalizer } = node

    if (handler) {
      this.flow = new Map(entry)
      this.withScope(() => {
        if (handler.param) this.declareValue(handler.param, 'catch', ANY)
        this.checkStatementList(handler.body.body, false)
      })
    }

    if (finalizer) {
      this.flow = new Map(entry)
      this.checkBlock(finalizer.body)
    }

    this.flow = entry
  }

  protected checkCondition(node: ast.Expression): void {
    const type = widenLiterals(this.checkValue(node, BOOL))

    if (type.kind === 'bool' || type.kind === 'any' || type.kind === 'unknown') return

    const hint = isNullable(type)
      ? ': compare it with null, e.g. "x != null"'
      : type.kind === 'number'
        ? ': compare it, e.g. "n != 0"'
        : type.kind === 'bigint'
          ? ': compare it, e.g. "n != 0n"'
          : type.kind === 'string'
            ? ': compare it, e.g. s != ""'
            : ''

    this.error(`condition must be bool, not ${typeToString(type)}${hint}`, node)
  }

  /** Variables and paths whose type is narrowed when `node` evaluates to `assumeTrue`. */
  protected narrow(node: ast.Expression, assumeTrue: boolean): Narrowing {
    if (node.kind === 'UnaryExpression' && node.operator === '!') {
      return this.narrow(node.argument, !assumeTrue)
    }

    const argument = arrayGuardArgument(node)

    if (argument && this.lookupValue('Array')?.kind === 'builtin') {
      const found = this.narrowable(argument)
      const type = found && narrowByArray(found.type, assumeTrue)

      return found && type ? [[found.place, type]] : []
    }

    if (node.kind !== 'BinaryExpression') return []

    const { operator, left, right } = node

    // `a && b` is true, or `a || b` is false: both sides hold, and the right one is narrowed in
    // the flow that the left one gives.
    if ((operator === '&&' && assumeTrue) || (operator === '||' && !assumeTrue)) {
      const first = this.narrow(left, assumeTrue)
      const saved = this.flow

      this.flow = withNarrowing(saved, first)
      try {
        return [...first, ...this.narrow(right, assumeTrue)]
      } finally {
        this.flow = saved
      }
    }

    if (operator === '&&' || operator === '||') return []
    // `x != null` when true, `x == null` when false: `x` is not null.
    if ((operator === '!=' && assumeTrue) || (operator === '==' && !assumeTrue)) {
      const target =
        right.kind === 'NullLiteral' ? left : left.kind === 'NullLiteral' ? right : null
      const found = target ? this.narrowable(target) : undefined

      if (found) return [[found.place, nonNull(found.type)]]
    }

    // `err == null` when true, `err != null` when false: the values returned with `err` are not
    // null (error-results.ts).
    if ((operator === '==' && assumeTrue) || (operator === '!=' && !assumeTrue)) {
      const target =
        right.kind === 'NullLiteral' ? left : left.kind === 'NullLiteral' ? right : null
      const guards = target ? this.narrowableBinding(target)?.guards : undefined

      if (guards) {
        return guards.map((value) => {
          const place = placeOf(value)

          return [place, nonNull(this.flow.get(place) ?? value.type!)]
        })
      }
    }

    if (operator === 'instanceof') return this.narrowInstanceof(left, right, assumeTrue)
    if (operator !== '==' && operator !== '!=') return []

    // Whether the comparison is found to give "equal".
    const equal = (operator === '==') === assumeTrue

    // `typeof x == "string"`
    const [check, tag] =
      left.kind === 'UnaryExpression' && left.operator === 'typeof'
        ? [left, right]
        : right.kind === 'UnaryExpression' && right.operator === 'typeof'
          ? [right, left]
          : [null, null]

    if (check && tag?.kind === 'StringLiteral') {
      const found = this.narrowable(check.argument)

      if (!found) return []

      const type = narrowByTypeof(found.type, tag.value, equal)

      return type ? [[found.place, type]] : []
    }

    // `filter == "all"`: narrows a type with literals in it.
    const value = literalValue(right) ?? literalValue(left)
    const target = literalValue(right) !== undefined ? left : right
    const found = value === undefined ? undefined : this.narrowable(target)

    if (value === undefined || !found) return []

    const { place, type: current } = found

    if (!unionMembers(nonNull(current)).some((member) => member.kind === 'literal')) return []

    return [[place, equal ? literal(value) : withoutLiteral(current, value)]]
  }

  /** `x instanceof Date`: an instance of the class when true, the rest of a union when false. */
  protected narrowInstanceof(
    left: ast.Expression,
    right: ast.Expression,
    assumeTrue: boolean,
  ): Narrowing {
    const found = this.narrowable(left)
    const classType = this.typeOfChecked(right)
    const instance = instanceTypeOf(classType)

    if (!found || !instance) return []

    const { place, type: current } = found
    const members = unionMembers(nonNull(current))

    if (assumeTrue) {
      const kept = members.filter((member) => isAssignable(member, instance))

      return [[place, kept.length > 0 ? union(kept) : instance]]
    }

    // A class keeps what is not its subclass; a DOM interface what is not assignable to it.
    const kept = members.filter((member) =>
      classType.kind === 'classValue'
        ? !(member.kind === 'class' && isSubclass(member.info, classType.info))
        : !isAssignable(member, instance),
    )

    return [[place, union(isNullable(current) ? [...kept, NULL] : kept)]]
  }

  protected override nullError(node: ast.Expression): void {
    const name = node.kind === 'Identifier' ? node.name : null
    const error = name !== null ? this.lookupValue(name)?.guardedBy?.name : undefined

    this.error(
      error !== undefined
        ? `"${name}" may be null until "${error}" is checked: e.g. if ${error} != null { return }`
        : name !== null
          ? `"${name}" may be null: check it with "if ${name} != null" or use "?."`
          : 'this value may be null: check it for null or use "?."',
      node,
    )
  }

  protected override narrowableBinding(node: ast.Expression): Binding | undefined {
    if (node.kind !== 'Identifier') return undefined

    const binding = this.lookupValue(node.name)

    return binding && NARROWABLE.has(binding.kind) ? binding : undefined
  }

  /** An assignment to a variable ends its narrowing; one to a path, that of the paths it changes. */
  protected override forget(target: ast.Expression): void {
    const path = pathOf(target)
    const binding = path ? this.lookupValue(path[0]!) : undefined

    if (path && binding && NARROWABLE.has(binding.kind)) {
      forgetWritten(this.flow, binding, path.slice(1).join('.'), (place, field) =>
        this.isTagOf(place, field),
      )
    }
  }

  /** Ends the narrowing of what `node` assigns: before a loop, or a statement with several ways. */
  protected dropNarrowing(node: ast.Node): void {
    this.flow = withoutAssigned(
      this.flow,
      assignedNames(node),
      assignedPaths(node),
      (place, field) => this.isTagOf(place, field),
    )
  }
}
