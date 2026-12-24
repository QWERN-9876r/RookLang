import type * as ast from '../ast.ts'
import type { Binding } from './context.ts'
import { leaves } from './flow.ts'
import { literal, type Range } from './integer-interval.ts'

// Only bindings already known to hold integers are eligible. Comparisons alone
// cannot establish integrality for a parameter supplied by JavaScript.
export class IntegerBranches {
  readonly bindings = new WeakMap<Binding, Range>()
  readonly locals = new WeakSet<ast.Identifier>()
  private readonly reads = new WeakMap<ast.Identifier, Binding>()
  private readonly undo: (() => void)[] = []

  read(node: ast.Identifier, binding: Binding): Range | undefined {
    const range = this.bindings.get(binding)

    if (range) this.reads.set(node, binding)
    if (binding.kind === 'param' || binding.kind === 'const' || binding.kind === 'let')
      this.locals.add(node)

    return range
  }

  private restore(mark: number): void {
    while (this.undo.length > mark) this.undo.pop()!()
  }

  within<T>(test: ast.Expression, yes: boolean, check: () => T): T {
    const mark = this.undo.length

    try {
      this.assume(test, yes)

      return check()
    } finally {
      this.restore(mark)
    }
  }

  block(list: readonly ast.Statement[], check: (statement: ast.Statement) => void): void {
    const mark = this.undo.length

    try {
      for (const statement of list) {
        check(statement)
        if (statement.kind !== 'IfStatement') continue

        const thenLeaves = leaves(statement.consequent)
        const elseLeaves = !!statement.alternate && leaves(statement.alternate)

        if (thenLeaves !== elseLeaves) this.assume(statement.condition, elseLeaves)
      }
    } finally {
      this.restore(mark)
    }
  }

  private assume(test: ast.Expression, yes: boolean): void {
    if (test.kind === 'UnaryExpression' && test.operator === '!') {
      this.assume(test.argument, !yes)

      return
    }

    if (test.kind !== 'BinaryExpression') return
    if (test.operator === (yes ? '&&' : '||')) {
      this.assume(test.left, yes)
      this.assume(test.right, yes)

      return
    }

    const reversed = test.right.kind === 'Identifier'
    const id = reversed ? test.right : test.left
    const n = literal(reversed ? test.left : test.right)

    if (id.kind !== 'Identifier' || n === undefined) return

    const binding = this.reads.get(id)

    if (!binding) return

    const previous = this.bindings.get(binding)!
    let [lo, hi] = previous
    const op = test.operator

    if (op === '==' || op === '!=') {
      if (yes === (op === '==')) {
        lo = Math.max(lo, n)
        hi = Math.min(hi, n)
      } else if (lo === n) lo++
      else if (hi === n) hi--
    } else if (op === '<' || op === '<=' || op === '>' || op === '>=') {
      const upper = (op.startsWith('<') !== reversed) === yes
      const strict = yes !== op.endsWith('=')

      if (upper) hi = Math.min(hi, n - Number(strict))
      else lo = Math.max(lo, n + Number(strict))
    } else return

    if (lo > hi || (previous[0] === lo && previous[1] === hi)) return

    this.bindings.set(binding, [lo, hi])
    this.undo.push(() => this.bindings.set(binding, previous))
  }
}
