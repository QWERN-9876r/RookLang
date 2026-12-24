import type * as ast from '../ast.ts'
import { forEachChild } from '../ast/walk.ts'
import type { Goroutine } from './goroutines.ts'
import { declarationsOf } from '../codegen/analysis.ts'

function named(node: ast.Node | undefined, name: string) {
  return node?.kind === 'Identifier' && node.name === name
}

function binding(node: ast.Statement | undefined) {
  if (
    node?.kind === 'VariableDeclaration' &&
    node.keyword === 'const' &&
    !node.pattern &&
    node.names.length === 1 &&
    node.values.length === 1
  )
    return { name: node.names[0]!.name, value: node.values[0]! }

  return undefined
}

function joined(node: ast.Expression | undefined, name: string) {
  return node?.kind === 'UnaryExpression' && node.operator === 'await' && named(node.argument, name)
}

// A JS caller can pass arbitrary values even to a typed exported function.
// Only accept payloads constructed from literals and a numeric loop counter.
function numeric(node: ast.Expression, index?: string): boolean {
  if (node.kind === 'NumberLiteral' || (index && named(node, index))) return true
  if (node.kind === 'UnaryExpression' && node.operator === '-') return numeric(node.argument, index)

  return (
    node.kind === 'BinaryExpression' &&
    ['+', '-', '*', '/', '%'].includes(node.operator) &&
    numeric(node.left, index) &&
    numeric(node.right, index)
  )
}

function producer(fn: ast.FuncDeclaration, pipe: string, type: string) {
  const body = fn.body.body
  const last = body.at(-1)
  const close = last?.kind === 'ExpressionStatement' && last.expression

  if (
    !close ||
    close.kind !== 'CallExpression' ||
    !named(close.callee, 'close') ||
    close.arguments.length !== 1 ||
    !named(close.arguments[0], pipe) ||
    fn.params.some((p) => p.name.name === 'close')
  )
    return

  const nodes: ast.Node[] = [close]

  function send(s: ast.Statement, index?: string) {
    if (s.kind !== 'SendStatement' || !named(s.channel, pipe)) return false

    const v = s.value

    nodes.push(s)

    return type === 'number'
      ? numeric(v, index)
      : v.kind === 'BooleanLiteral' ||
          (v.kind === 'BinaryExpression' &&
            ['<', '>', '<=', '>=', '==', '!='].includes(v.operator) &&
            numeric(v.left, index) &&
            numeric(v.right, index))
  }

  for (const s of body.slice(0, -1)) {
    if (s.kind !== 'ForInStatement') {
      if (!send(s)) return
      continue
    }

    const range = s.iterable

    if (
      s.go ||
      s.key ||
      s.withKey ||
      s.value.name === pipe ||
      s.value.name === '_' ||
      range.kind !== 'RangeExpression' ||
      range.from.kind !== 'NumberLiteral' ||
      !(
        range.to.kind === 'NumberLiteral' ||
        fn.params.slice(1).some((p) => named(range.to, p.name.name))
      ) ||
      !s.body.body.every((item) => send(item, s.value.name))
    )
      return
  }

  if (nodes.length > 1) return nodes

  return undefined
}

// The only use of the parameter must be a draining range. Restrict its
// surrounding code to local reductions without calls or suspension points.
function consumer(fn: ast.FuncDeclaration, pipe: string) {
  const loops = fn.body.body.filter((s) => s.kind === 'ForInStatement')
  const loop = loops[0]

  if (
    loops.length !== 1 ||
    !loop ||
    loop.go ||
    loop.key ||
    loop.withKey ||
    !named(loop.iterable, pipe)
  )
    return

  const iterable = loop.iterable
  const locals = new Set([loop.value.name])

  for (const s of fn.body.body) {
    if (
      s.kind === 'VariableDeclaration' &&
      !s.pattern &&
      s.keyword === 'let' &&
      s.names.length === 1 &&
      s.values.length === 1 &&
      s.values[0]?.kind === 'NumberLiteral'
    )
      locals.add(s.names[0]!.name)
    else if (s !== loop && s.kind !== 'ReturnStatement') return
  }

  const allowed = new Set([
    'BlockStatement',
    'VariableDeclaration',
    'AssignmentStatement',
    'BinaryExpression',
    'NumberLiteral',
    'BooleanLiteral',
    'IfStatement',
    'IncDecStatement',
    'ReturnStatement',
    'Identifier',
  ])
  let safe = true

  function visit(node: ast.Node) {
    if (node === iterable) return
    if (node !== loop && !allowed.has(node.kind)) safe = false
    if (
      node.kind === 'Identifier' &&
      (node.name === pipe || node.name === 'arguments' || !locals.has(node.name))
    )
      safe = false
    if (node.kind === 'ReturnStatement' && node !== fn.body.body.at(-1)) safe = false
    forEachChild(node, visit)
  }

  visit(fn.body)
  if (safe) return [loop]

  return undefined
}

export interface RingPlan {
  boolean: boolean
  sizes: Set<number>
}

// Match a closed lifetime: fresh buffer, two distinct direct launches,
// then both joins. No other statement can alias the channel or cancel a job.
export function channelRings(program: ast.Program, targets: ReadonlyMap<Goroutine, string>) {
  const rings = new WeakMap<ast.Node, RingPlan>()

  if (declarationsOf(program.body).some(([name]) => name === 'close')) return rings

  const funcs = new Map(
    program.body.filter((s) => s.kind === 'FuncDeclaration').map((f) => [f.name.name, f]),
  )

  for (const parent of funcs.values()) {
    if (!parent.async || parent.body.body.length !== 5) continue

    const [init, a, b, wait, result] = parent.body.body
    const ch = binding(init),
      first = binding(a),
      second = binding(b)

    if (
      !ch ||
      !first ||
      !second ||
      ch.name === '_' ||
      first.name === '_' ||
      second.name === '_' ||
      wait?.kind !== 'ExpressionStatement' ||
      result?.kind !== 'ReturnStatement' ||
      result.values.length !== 1 ||
      !(
        (joined(wait.expression, first.name) && joined(result.values[0], second.name)) ||
        (joined(wait.expression, second.name) && joined(result.values[0], first.name))
      )
    )
      continue

    const make = ch.value

    if (
      make.kind !== 'ChanExpression' ||
      make.size?.kind !== 'NumberLiteral' ||
      !Number.isInteger(make.size.value) ||
      make.size.value < 1 ||
      make.size.value > 65536 ||
      make.element.kind !== 'TypeReference'
    )
      continue

    const type = make.element.name.name

    if (type !== 'number' && type !== 'bool') continue

    const endpoints = []

    for (const { value } of [first, second]) {
      if (value.kind !== 'GoExpression') break

      const name = targets.get(value)
      const fn = name && funcs.get(name)
      const args = value.call.arguments

      if (
        !fn ||
        !fn.async ||
        !named(value.call.callee, fn.name.name) ||
        fn.typeParams.length ||
        fn.params.length !== args.length ||
        fn.params
          .slice(1)
          .some((p) => p.type?.kind !== 'TypeReference' || p.type.name.name !== 'number') ||
        !named(args[0], ch.name) ||
        !args
          .slice(1)
          .every(
            (arg) =>
              arg.kind === 'NumberLiteral' || parent.params.some((p) => named(arg, p.name.name)),
          )
      )
        break

      const param = fn.params[0]!

      if (
        param.type?.kind !== 'ChanType' ||
        param.type.element.kind !== 'TypeReference' ||
        param.type.element.name.name !== type ||
        param.name.name === '_' ||
        fn.params.some((p) => p.rest || p.defaultValue)
      )
        break
      endpoints.push({ fn, pipe: param.name.name })
    }

    if (endpoints.length !== 2) continue
    for (const [i, sender] of endpoints.entries()) {
      const reader = endpoints[1 - i]!
      const writes = producer(sender.fn, sender.pipe, type)
      const reads = consumer(reader.fn, reader.pipe)

      if (!writes || !reads) continue
      for (const node of [make, ...writes, ...reads]) {
        const plan = rings.get(node) ?? { boolean: type === 'bool', sizes: new Set<number>() }

        plan.sizes.add(make.size.value)
        rings.set(node, plan)
      }
    }
  }

  return rings
}
