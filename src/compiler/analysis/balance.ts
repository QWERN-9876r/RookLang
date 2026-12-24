import { local, reduction, type Reduction } from './portable-loop.ts'
import type * as ast from '../ast.ts'
import { forEachChild } from '../ast/walk.ts'
import { mutexAcquisition, mutexShape } from '../checker/mutex.ts'
import type { Type } from '../checker/types.ts'
import type { Goroutine } from './goroutines.ts'
import { freeNames } from './names.ts'

export interface Load {
  waits: string[]
  argument?: number
  iterations?: number
}
export interface Balance {
  loads: Map<string, Load>
  gates: Map<string, [number, string, boolean]>
  kernels: Map<string, Reduction>
  tails: WeakMap<ast.Statement, { name: string; args: string[] }>
}

function numberParam(p: ast.Parameter) {
  return (
    !p.rest && !p.defaultValue && p.type?.kind === 'TypeReference' && p.type.name.name === 'number'
  )
}

function firstLock(fn: ast.FuncDeclaration, types: WeakMap<ast.Expression, Type>) {
  const first = fn.body.body[0]

  if (
    first?.kind !== 'ExpressionStatement' ||
    first.expression.kind !== 'UnaryExpression' ||
    first.expression.operator !== 'await'
  )
    return

  const lock = mutexAcquisition(first.expression.argument, types)

  if (!lock || lock.object.kind !== 'MemberExpression') return

  const path = lock.object
  const root = path.object

  if (root.kind !== 'Identifier') return

  const index = fn.params.findIndex((p) => p.name.name === root.name)

  if (
    index < 0 ||
    fn.params.some((p, i) => p.rest || p.defaultValue || (i !== index && !numberParam(p)))
  )
    return

  return [
    index,
    path.property.name,
    lock.property.name === 'readMute' || mutexShape(types.get(path)) === 'readMutex',
  ] as [number, string, boolean]
}

// Scheduling hints may overestimate a loop. The independent proof above
// is mandatory for moving code and excludes effects, captures and calls.
export function balancePlan(
  program: ast.Program,
  targets: string[],
  sites: Map<Goroutine, string>,
  types: WeakMap<ast.Expression, Type>,
): Balance {
  const plan: Balance = {
    loads: new Map(),
    gates: new Map(),
    kernels: new Map(),
    tails: new WeakMap(),
  }
  const funcs = program.body.filter((n) => n.kind === 'FuncDeclaration')
  const pure = new Map<string, Reduction>()
  const nested = new Set<string>()
  const scan = (n: ast.Node) => {
    if (n.kind === 'GoExpression' && n.call.callee.kind === 'Identifier')
      nested.add(sites.get(n) ?? '')
    forEachChild(n, scan)
  }

  for (const fn of funcs) {
    scan(fn.body)
    if (fn.async || fn.typeParams.length || !fn.params.every(numberParam) || freeNames(fn).size)
      continue

    const spec = reduction(
      fn.body.body,
      fn.params.map((p) => p.name.name),
      types,
    )

    if (spec) pure.set(fn.name.name, spec)
  }

  for (const name of nested) {
    const spec = pure.get(name)

    if (spec) plan.kernels.set(name, spec)
  }

  for (const fn of funcs) {
    const name = fn.name.name

    if (!fn.async || !targets.includes(name)) continue

    const waits: string[] = []
    const load: Load = { waits }
    const args = fn.params.map((p) => p.name.name)
    let heavy = false

    function visit(n: ast.Node) {
      if (n.kind === 'FuncExpression' || n.kind === 'FuncDeclaration') return
      if (n.kind === 'UnaryExpression' && n.operator === 'await')
        waits.push(mutexAcquisition(n.argument, types) ? 'mutex' : 'await')
      if (
        (n.kind === 'UnaryExpression' && n.operator === '<-') ||
        n.kind === 'SendStatement' ||
        n.kind === 'SelectStatement'
      )
        waits.push('channel')
      if (waits.length && n.kind === 'ForInStatement' && n.iterable.kind === 'RangeExpression') {
        const to = n.iterable.to

        if (to.kind === 'NumberLiteral') load.iterations = to.value
        if (to.kind === 'Identifier' && args.includes(to.name))
          load.argument = args.indexOf(to.name)
        heavy = true
      }

      if (
        waits.length &&
        n.kind === 'CallExpression' &&
        n.callee.kind === 'Identifier' &&
        pure.has(n.callee.name)
      ) {
        const spec = pure.get(n.callee.name)!
        const bound = n.arguments[spec.bound]

        if (spec.bound < 0) load.iterations = spec.fixed
        else if (bound?.kind === 'NumberLiteral') load.iterations = bound.value
        else if (bound?.kind === 'Identifier' && args.includes(bound.name))
          load.argument = args.indexOf(bound.name)
        heavy = true
      }

      forEachChild(n, visit)
    }

    visit(fn.body)
    if (!heavy) continue
    plan.loads.set(name, load)

    const gate = firstLock(fn, types)

    if (gate) plan.gates.set(name, gate)

    const body = fn.body.body
    const last = body.at(-1)

    if (last?.kind !== 'ReturnStatement' || fn.typeParams.length) continue

    // Keep all waits and scalar setup on the original worker. Only the
    // final independent numeric region can be offered to another worker.
    const inputs = fn.params.filter(numberParam).map((p) => p.name.name)
    let split = body.length - 1

    if (body.at(-2)?.kind === 'ForInStatement') {
      split--
      while (split > 0) {
        const init = local(body[split - 1]!)

        if (
          !init ||
          (init.value.kind !== 'ArrayLiteral' &&
            init.value.kind !== 'MakeExpression' &&
            !(init.keyword === 'let' && init.value.kind === 'NumberLiteral'))
        )
          break
        split--
      }
    }

    const prefix = body.slice(0, split)

    if (!prefix.length) continue
    if (gate) {
      const second = prefix[1]
      const release = second?.kind === 'ExpressionStatement' ? second.expression : undefined

      if (
        prefix.length !== 2 ||
        release?.kind !== 'CallExpression' ||
        release.arguments.length ||
        release.callee.kind !== 'MemberExpression' ||
        release.callee.object.kind !== 'MemberExpression' ||
        release.callee.object.object.kind !== 'Identifier' ||
        release.callee.object.object.name !== args[gate[0]] ||
        release.callee.object.property.name !== gate[1] ||
        release.callee.property.name !==
          (gate[2] && mutexShape(types.get(release.callee.object)) === 'mutex'
            ? 'readUnmute'
            : 'unmute')
      )
        continue
    } else {
      let waited = false
      const safe = prefix.every((s) => {
        const init = local(s)
        const value = s.kind === 'ExpressionStatement' ? s.expression : init?.value

        if (!value) return false
        if (
          value.kind === 'UnaryExpression' &&
          (value.operator === '<-' ||
            (value.operator === 'await' && !mutexAcquisition(value.argument, types)))
        )
          waited = true
        else if (!init || !scalar(value, inputs)) return false
        if (init) {
          if (args.includes(init.name)) return false
          inputs.push(init.name)
        }

        return true
      })

      if (!safe || !waited) continue
    }

    const suffix = body.slice(split)
    const inline = reduction(suffix, inputs, types)

    if (inline) {
      const id = `$$tail${plan.kernels.size}`

      plan.kernels.set(id, inline)
      plan.tails.set(suffix[0]!, { name: id, args: inline.args })
      continue
    }

    const call = last.values[0]

    if (
      suffix.length !== 1 ||
      last.values.length !== 1 ||
      call?.kind !== 'CallExpression' ||
      call.callee.kind !== 'Identifier' ||
      args.includes(call.callee.name) ||
      inputs.includes(call.callee.name)
    )
      continue

    const spec = pure.get(call.callee.name)

    if (!spec || call.arguments.length !== spec.args.length) continue

    const values = call.arguments.flatMap((a) =>
      a.kind === 'Identifier' && inputs.includes(a.name) ? [a.name] : [],
    )

    if (values.length !== spec.args.length) continue
    plan.kernels.set(call.callee.name, spec)
    plan.tails.set(last, { name: call.callee.name, args: values })
  }

  return plan
}

function scalar(node: ast.Expression, inputs: string[]): boolean {
  if (node.kind === 'NumberLiteral') return true
  if (node.kind === 'Identifier') return inputs.includes(node.name)

  return (
    node.kind === 'BinaryExpression' &&
    ['+', '-', '*', '/', '%'].includes(node.operator) &&
    scalar(node.left, inputs) &&
    scalar(node.right, inputs)
  )
}
