import type * as ast from '../ast.ts'
import type { Type } from './types.ts'
import { arithmeticExpression } from '../analysis/arithmetic.ts'
import { bounds, calculate, fits, literal, type Range, type Width } from './integer-interval.ts'

type Loop = ast.ForStatement | ast.ForInStatement
type Types = WeakMap<ast.Expression, Type>

export interface LoopProof {
  limit: ast.Identifier
  max: number
  checks: Set<ast.Expression>
}

function width(types: Types, node: ast.Expression): Width | undefined {
  const type = types.get(node)

  return type?.kind === 'number' ? type.integer : undefined
}

// Match 0..n, i = 0; i < n; i++ and i = n; i > 0; i--. Only a local
// identifier can be inspected before entry without repeating a getter or call.
function header(loop: Loop, types: Types) {
  if (loop.kind === 'ForInStatement') {
    const range = loop.iterable

    if (
      loop.go ||
      loop.key ||
      loop.withKey ||
      range.kind !== 'RangeExpression' ||
      literal(range.from) !== 0 ||
      range.to.kind !== 'Identifier'
    )
      return

    return {
      index: loop.value.name,
      limit: range.to,
      first: 0,
      extra: 0,
      max: Number.MAX_SAFE_INTEGER,
    }
  }

  const { init, condition, update } = loop

  if (
    init?.kind !== 'VariableDeclaration' ||
    init.keyword !== 'let' ||
    init.pattern ||
    init.names.length !== 1 ||
    !init.values[0] ||
    condition?.kind !== 'BinaryExpression' ||
    condition.left.kind !== 'Identifier' ||
    !update
  )
    return

  const index = init.names[0]!.name
  const counter =
    update.kind === 'IncDecStatement'
      ? update.target
      : update.kind === 'AssignmentStatement' &&
          (update.operator === '+=' || update.operator === '-=') &&
          literal(update.values[0]!) === 1
        ? update.targets[0]
        : undefined

  if (counter?.kind !== 'Identifier') return

  const size = width(types, counter)
  const down =
    (update.kind === 'IncDecStatement' && update.operator === '--') ||
    (update.kind === 'AssignmentStatement' && update.operator === '-=')
  const limit = down ? init.values[0] : condition.right

  const fixed = literal(down ? condition.right : init.values[0])
  const inclusive = condition.operator === (down ? '>=' : '<=')

  if (
    !size ||
    counter.name !== index ||
    condition.left.name !== index ||
    (!inclusive && condition.operator !== (down ? '>' : '<')) ||
    limit.kind !== 'Identifier' ||
    (fixed !== 0 && !(inclusive && fixed === 1))
  )
    return

  // The update after an inclusive ascending loop must still fit the counter.
  const max = bounds[size][1] - Number(inclusive && !down)
  const first = down && !inclusive ? 1 : fixed
  const extra = Number(inclusive && fixed === 0)

  return { index, limit, first, extra, max, counter }
}

// Evaluate only local numeric expressions. All intermediate results have to fit
// too, even if the final sum would cancel an earlier overflow.
function evaluate(
  node: ast.Expression,
  env: Map<string, Range>,
  types: Types,
  checks: Set<ast.Expression>,
): Range | undefined {
  const n = literal(node)

  if (n !== undefined) return [n, n]
  if (node.kind === 'Identifier') return env.get(node.name)

  const size = width(types, node)
  let range: Range | undefined

  if (node.kind === 'AsExpression' && size) range = evaluate(node.expression, env, types, checks)
  else if (arithmeticExpression(node)) {
    if (node.kind === 'BinaryExpression') {
      const a = evaluate(node.left, env, types, checks)
      const b = evaluate(node.right, env, types, checks)

      if (a && b) range = calculate(node.operator, a, b)
    } else if (node.kind === 'UnaryExpression') {
      const arg = evaluate(node.argument, env, types, checks)

      if (arg) range = node.operator === '-' ? [-arg[1], -arg[0]] : arg
    }
  }

  if (!range || !fits(range, size ?? 'int')) return
  if (size) checks.add(node)

  return range
}

export function loopProof(
  loop: Loop,
  types: Types,
  locals: WeakSet<ast.Identifier>,
  sum: string,
  start: number,
): LoopProof | undefined {
  const plan = header(loop, types)

  if (
    !plan ||
    !locals.has(plan.limit) ||
    plan.index === sum ||
    plan.limit.name === sum ||
    plan.index === plan.limit.name ||
    loop.body.body.length > 8
  )
    return

  const { index, first, extra, limit } = plan
  const body = loop.body.body
  const tail = body.at(-1)

  if (!tail) return

  const prefix = body.slice(0, -1)
  const safe = (n: number, checks: Set<ast.Expression>): boolean => {
    const count = n + extra

    if (!Number.isSafeInteger(count)) return false

    const env = new Map<string, Range>([[index, [first, first + (count - 1)]]])

    for (const decl of prefix) {
      if (
        decl.kind !== 'VariableDeclaration' ||
        decl.keyword !== 'const' ||
        decl.pattern ||
        decl.names.length !== 1 ||
        !decl.values[0]
      )
        return false

      const name = decl.names[0]!.name
      const range = evaluate(decl.values[0], env, types, checks)

      if (!range || name === sum || env.has(name)) return false
      env.set(name, range)
    }

    // Each path must update the same accumulator at most once. The bound
    // includes zero, so it also covers skipped iterations and every prefix.
    const update = (statement: ast.Statement): boolean => {
      if (statement.kind === 'BlockStatement')
        return statement.body.length === 1 && update(statement.body[0]!)
      if (statement.kind === 'IfStatement') {
        const test = statement.condition

        if (
          statement.init ||
          test.kind !== 'BinaryExpression' ||
          !['<', '<=', '>', '>=', '==', '!='].includes(test.operator) ||
          !evaluate(test.left, env, types, checks) ||
          !evaluate(test.right, env, types, checks)
        )
          return false

        return update(statement.consequent) && (!statement.alternate || update(statement.alternate))
      }

      if (
        statement.kind !== 'AssignmentStatement' ||
        (statement.operator !== '+=' && statement.operator !== '-=')
      )
        return false

      const target = statement.targets[0]!
      const size = width(types, target)
      const value = statement.values[0]!
      const delta = evaluate(value, env, types, checks)

      if (target.kind !== 'Identifier' || target.name !== sum || !size || !delta) return false

      const low = Math.min(0, delta[0]) * count
      // Use a triangular sum only for an unconditional index update.
      // Different branches can contribute to the same prefix.
      const high =
        tail === statement && value.kind === 'Identifier' && value.name === index
          ? (count * (count + (first === 1 ? 1 : -1))) / 2
          : Math.max(0, delta[1]) * count

      if (!Number.isSafeInteger(low) || !Number.isSafeInteger(high)) return false

      const result = calculate(statement.operator[0]!, [start, start], [low, high])!

      if (!fits(result, size)) return false

      checks.add(target)

      return true
    }

    return update(tail)
  }

  let max = 0
  let hi = plan.max
  const checks = new Set<ast.Expression>()

  if (!safe(1, checks)) return
  while (max < hi) {
    const mid = max + Math.ceil((hi - max) / 2)

    if (safe(mid, checks)) max = mid
    else hi = mid - 1
  }

  if (!max) return
  if (plan.counter) checks.add(plan.counter)

  return { limit, max, checks }
}
