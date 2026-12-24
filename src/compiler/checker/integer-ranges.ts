import { loopProof, type LoopProof } from './integer-loops.ts'
import type * as ast from '../ast.ts'
import { forEachChild } from '../ast/walk.ts'
import { arithmeticExpression } from '../analysis/arithmetic.ts'
import { assignedNames } from '../analysis/names.ts'
import type { Binding } from './context.ts'
import type { Type } from './types.ts'
import { inIntegerRange } from './integers.ts'
import { bounds, calculate, fits, literal, type Range } from './integer-interval.ts'
import { IntegerBranches } from './integer-branches.ts'

// assignedNames covers ordinary assignments, increments and bind: targets.
// A postfix write inside an index or direct eval can also invalidate a proof.
function extraWrites(body: ast.Node): Set<string> {
  const writes = new Set<string>()
  const visit = (node: ast.Node): void => {
    if (node.kind === 'Identifier' && node.name === 'eval') writes.add('*')
    if (
      node.kind === 'UnaryExpression' &&
      (node.operator === '++' || node.operator === '--') &&
      node.argument.kind === 'Identifier'
    )
      writes.add(node.argument.name)
    forEachChild(node, visit)
  }

  visit(body)

  return writes
}

function changes(body: ast.BlockStatement, name: string): boolean {
  if (assignedNames(body).has(name)) return true

  const writes = extraWrites(body)

  return writes.has('*') || writes.has(name)
}

// Proofs belong to one check of one module. A parameter, import or field may
// come from untyped JS, so its annotation alone never establishes a range.
export class CheckedTypes extends WeakMap<ast.Expression, Type> {
  readonly versions = new WeakMap<ast.ForStatement | ast.ForInStatement, LoopProof>()
  readonly proven = new WeakSet<ast.Expression>()
  private readonly ranges = new WeakMap<ast.Expression, Range>()
  private additional?: Set<string>
  readonly branches = new IntegerBranches()
  private readonly trips = new WeakMap<ast.ForStatement | ast.ForInStatement, number>()

  private range(node: ast.Expression): Range | undefined {
    const n = literal(node)

    return n === undefined ? this.ranges.get(node) : [n, n]
  }

  stable(program: ast.Program, name: string): boolean {
    this.additional ??= extraWrites(program)

    return !this.additional.has('*') && !this.additional.has(name)
  }

  constant(binding: Binding, value: ast.Expression): void {
    const range = this.range(value)

    if (range) this.branches.bindings.set(binding, range)
  }

  read(node: ast.Identifier, binding: Binding): void {
    const range = this.branches.read(node, binding)

    if (range) this.ranges.set(node, range)
    else this.ranges.delete(node)
  }

  expression(node: ast.Expression, type: Type): void {
    this.set(node, type)
    if (type.kind !== 'number' || !type.integer) return
    if (node.kind === 'ConditionalExpression') {
      const yes = this.range(node.consequent)
      const no = this.range(node.alternate)

      if (yes && no) this.ranges.set(node, [Math.min(yes[0], no[0]), Math.max(yes[1], no[1])])
    }

    if (node.kind !== 'AsExpression' && !arithmeticExpression(node)) return

    const width = type.integer
    let result: Range | undefined
    let fallback = bounds[width]

    if (node.kind === 'AsExpression') result = this.range(node.expression)
    if (node.kind === 'UnaryExpression') {
      const arg = this.range(node.argument)

      if (arg) result = node.operator === '-' ? [-arg[1], -arg[0]] : arg
    }

    if (node.kind === 'BinaryExpression') {
      const left = this.range(node.left)
      const right = this.range(node.right)

      if (left && right) result = calculate(node.operator, left, right)
      // Even with an unknown dividend, the checked remainder bounds later operations.
      if (node.operator === '%' && right) fallback = calculate('%', fallback, right) ?? fallback
    }

    if (result && fits(result, width)) {
      this.proven.add(node)
      this.ranges.set(node, result)
    } else {
      this.proven.delete(node)
      this.ranges.set(node, fallback)
    }
  }

  loop(node: ast.ForStatement, lookup: (name: string) => Binding | undefined): void {
    const { init, condition, update } = node

    if (
      init?.kind !== 'VariableDeclaration' ||
      init.keyword !== 'let' ||
      init.names.length !== 1 ||
      !init.values[0] ||
      init.pattern ||
      condition?.kind !== 'BinaryExpression' ||
      condition.left.kind !== 'Identifier' ||
      !update
    )
      return

    const name = init.names[0]!.name
    const binding = lookup(name)
    const type = binding?.type

    if (!binding || type?.kind !== 'number' || !type.integer || condition.left.name !== name) return

    const initial = this.range(init.values[0])
    const limit = this.range(condition.right)

    if (!initial || !limit || !fits(initial, type.integer)) return
    if (init.values[0].kind !== 'Identifier' && literal(init.values[0]) === undefined) return
    if (condition.right.kind !== 'Identifier' && literal(condition.right) === undefined) return

    let step: number
    let target: ast.Expression

    if (update.kind === 'IncDecStatement') {
      target = update.target
      step = update.operator === '++' ? 1 : -1
    } else if (
      update.kind === 'AssignmentStatement' &&
      (update.operator === '+=' || update.operator === '-=')
    ) {
      target = update.targets[0]!

      const delta = literal(update.values[0]!)

      if (!delta) return
      step = update.operator === '+=' ? delta : -delta
    } else return

    if (target.kind !== 'Identifier' || target.name !== name) return

    const op = condition.operator

    if (step > 0 ? op !== '<' && op !== '<=' : op !== '>' && op !== '>=') return

    const start = step > 0 ? initial[0] : initial[1]
    const end = step > 0 ? limit[1] : limit[0]
    const last = end + (op === '<' ? -1 : op === '>' ? 1 : 0)
    const interval: Range = step > 0 ? [start, last] : [last, start]

    if (interval[0] > interval[1] || !fits(interval, type.integer) || changes(node.body, name))
      return
    this.branches.bindings.set(binding, interval)
    // The update runs even after the last successful body execution.
    if (inIntegerRange(last + step, type.integer)) this.proven.add(target)

    const span = interval[1] - interval[0]

    if (Number.isSafeInteger(span)) this.trips.set(node, Math.floor(span / Math.abs(step)) + 1)
  }

  numericRange(node: ast.ForInStatement, item: Binding): void {
    if (node.go || node.withKey || node.key || node.iterable.kind !== 'RangeExpression') return

    const start = this.range(node.iterable.from)?.[0]
    const end = this.range(node.iterable.to)?.[1]

    if (start === undefined || end === undefined || start >= end || changes(node.body, item.name))
      return

    this.branches.bindings.set(item, [start, end - 1])
    if (
      Number.isSafeInteger(end - start) &&
      (literal(node.iterable.from) !== undefined || node.iterable.from.kind === 'Identifier') &&
      (literal(node.iterable.to) !== undefined || node.iterable.to.kind === 'Identifier')
    )
      this.trips.set(node, end - start)
  }

  // Track only consecutive updates with constant operands. Stop at any other
  // statement, including calls or branches that could write through a closure.
  private updates(
    list: readonly ast.Statement[],
    index: number,
    name: string,
    start: number,
  ): void {
    let range: Range = [start, start]

    for (let i = index; i < list.length; i++) {
      const update = list[i]!
      let target: ast.Expression
      let op: string
      let operand: number | undefined

      if (update.kind === 'IncDecStatement') {
        target = update.target
        op = update.operator[0]!
        operand = 1
      } else if (update.kind === 'AssignmentStatement' && update.operator !== '=') {
        target = update.targets[0]!
        op = update.operator.slice(0, -1)
        operand = literal(update.values[0]!)
      } else return

      if (target.kind !== 'Identifier' || target.name !== name || operand === undefined) return

      const type = this.get(target)

      if (type?.kind !== 'number' || !type.integer) return

      const result = calculate(op, range, [operand, operand])

      if (!result || !fits(result, type.integer)) return

      this.proven.add(target)
      range = result
    }
  }

  // A fresh accumulator followed by a pure loop with one final additive update.
  // Bound every prefix, not just the final value. No calls, aliases or extra writes.
  statementList(statements: readonly ast.Statement[]): void {
    for (let i = 1; i < statements.length; i++) {
      const loop = statements[i]!
      const init = statements[i - 1]!

      if (
        init.kind !== 'VariableDeclaration' ||
        init.keyword !== 'let' ||
        init.pattern ||
        init.names.length !== 1 ||
        !init.values[0]
      )
        continue

      const start = literal(init.values[0])

      if (start === undefined) continue
      if (loop.kind !== 'ForStatement' && loop.kind !== 'ForInStatement') {
        this.updates(statements, i, init.names[0]!.name, start)
        continue
      }

      const proof = loopProof(loop, this, this.branches.locals, init.names[0]!.name, start)

      if (proof) {
        const limit = this.range(proof.limit)

        if (limit && limit[1] <= proof.max) {
          for (const check of proof.checks) this.proven.add(check)
        } else this.versions.set(loop, proof)
      }

      const count = this.trips.get(loop)

      if (!count) continue

      const body = loop.body.body
      const update = body.at(-1)

      if (
        update?.kind !== 'AssignmentStatement' ||
        (update.operator !== '+=' && update.operator !== '-=')
      )
        continue

      const target = update.targets[0]!
      const type = this.get(target)
      const name = init.names[0]!.name

      if (
        target.kind !== 'Identifier' ||
        target.name !== name ||
        type?.kind !== 'number' ||
        !type.integer ||
        (loop.kind === 'ForInStatement'
          ? loop.value.name === name
          : loop.init?.kind !== 'VariableDeclaration' || loop.init.names[0]!.name === name)
      )
        continue

      const value = update.values[0]!
      const delta = this.range(value)

      if (
        !delta ||
        !this.pure(value) ||
        !body
          .slice(0, -1)
          .every(
            (statement) =>
              statement.kind === 'VariableDeclaration' &&
              statement.keyword === 'const' &&
              !statement.pattern &&
              !statement.body &&
              statement.names.every((id) => id.name !== name) &&
              statement.values.every((expr) => this.pure(expr)),
          )
      )
        continue

      const lower = Math.min(0, delta[0]) * count
      const upper = Math.max(0, delta[1]) * count

      if (!Number.isSafeInteger(lower) || !Number.isSafeInteger(upper)) continue

      const range = calculate(update.operator[0]!, [start, start], [lower, upper])

      if (range && fits(range, type.integer)) this.proven.add(target)
    }
  }

  private pure(node: ast.Expression): boolean {
    if (literal(node) !== undefined) return true
    if (node.kind === 'Identifier') return this.ranges.has(node)
    if (node.kind === 'AsExpression') return this.pure(node.expression)
    if (!arithmeticExpression(node)) return false
    if (node.kind === 'UnaryExpression') return this.pure(node.argument)

    return node.kind === 'BinaryExpression' && this.pure(node.left) && this.pure(node.right)
  }
}

export function proven(
  types: WeakMap<ast.Expression, Type> | undefined,
  node: ast.Expression,
): boolean {
  return types instanceof CheckedTypes && types.proven.has(node)
}
