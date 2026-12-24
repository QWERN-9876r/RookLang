import type { Balance } from './balance.ts'
import type * as ast from '../ast.ts'
import { forEachChild } from '../ast/walk.ts'
import { freeNames } from './names.ts'
import { partOf } from './go-for.ts'
import { TYPED_ARRAYS, TYPED_ELEMENTS } from './typed-arrays.ts'
import { reach } from './goroutines.ts'

// A worker can always contact the main thread. A direct peer is needed only
// for a channel owned by another worker. A channel carrying more channels
// can introduce peers after dispatch, even while the main thread is blocked.
function links(program: ast.Program, target: string): string {
  const reachable = reach(program, [target])

  if (!reachable.statements.length || reachable.imports.size) return 'relay'

  let owners = false
  let relay = false
  const visit = (node: ast.Node): void => {
    if (node.kind === 'ChanType' || node.kind === 'ChanExpression') {
      owners = true
      if (
        node.element.kind !== 'TypeReference' ||
        !['number', 'string', 'bool', 'bigint'].includes(node.element.name.name)
      )
        relay = true
    }

    if (
      node.kind === 'SendStatement' ||
      node.kind === 'SelectStatement' ||
      (node.kind === 'UnaryExpression' && node.operator === '<-')
    )
      owners = true
    if (node.kind === 'TypeReference' && node.name.name === 'any') relay = true
    if (node.kind === 'CallExpression' && node.callee.kind !== 'Identifier') relay = true
    forEachChild(node, visit)
  }

  reachable.statements.forEach(visit)

  return relay ? 'relay' : owners ? 'owners' : 'none'
}

// Only straight-line arithmetic on primitive arguments can be batched. In
// particular, no loop, user call, property access, default or capture can
// block a sibling, access module state, or expose a different worker name.
function scalar(node: ast.Expression, params: Set<string>): boolean {
  switch (node.kind) {
    case 'Identifier':
      return params.has(node.name)

    case 'NumberLiteral':
    case 'BooleanLiteral':
    case 'StringLiteral':
      return true

    case 'BinaryExpression':
      return scalar(node.left, params) && scalar(node.right, params)

    default:
      return false
  }
}

function policy(fn: ast.FuncDeclaration): string | undefined {
  if (
    (fn.async && !(fn.body?.body[0]?.kind === 'ForInStatement' && partOf(fn.body.body[0]))) ||
    !fn.body ||
    fn.params.some((p) => p.defaultValue || p.rest) ||
    freeNames({ params: fn.params, body: fn.body }).size
  )
    return

  const [statement] = fn.body.body
  const params = new Set(fn.params.map((p) => p.name.name))

  if (
    fn.body.body.length === 1 &&
    statement?.kind === 'ReturnStatement' &&
    statement.values.length === 1 &&
    scalar(statement.values[0]!, params)
  )
    return 'batch'

  let safe = true
  const visit = (node: ast.Node): void => {
    switch (node.kind) {
      case 'MemberExpression': {
        // Only a known typed-array parameter has an intrinsic length.
        // An arbitrary receiver might invoke an accessor.
        const receiver = node.object
        const type =
          receiver.kind === 'Identifier'
            ? fn.params.find((p) => p.name.name === receiver.name)?.type
            : null

        if (
          node.property.name !== 'length' ||
          !(
            (type?.kind === 'TypeReference' && TYPED_ARRAYS.has(type.name.name)) ||
            (type?.kind === 'ArrayType' &&
              type.element.kind === 'TypeReference' &&
              TYPED_ELEMENTS.has(type.element.name.name))
          )
        )
          safe = false

        return
      }

      case 'BlockStatement':
      case 'ForInStatement':
      case 'RangeExpression':
      case 'VariableDeclaration':
      case 'AssignmentStatement':
      case 'ReturnStatement':
      case 'BinaryExpression':
      case 'IndexExpression':
      case 'Identifier':
      case 'NumberLiteral':
        forEachChild(node, visit)

        return

      default:
        safe = false
    }
  }

  visit(fn.body)

  return safe ? 'compute' : undefined
}

export interface ComputeEntry {
  slot: number
  arity: number
  kind: 'batch' | 'compute' | 'part'
}

export function workerPlan(
  program: ast.Program,
  targets: string[],
  kernels: Map<string, ComputeEntry>,
  specialize: (name: string) => boolean,
  balance?: Balance,
) {
  const entries = targets.map((name) => {
    const fn = program.body.find(
      (node) => node.kind === 'FuncDeclaration' && node.name.name === name,
    )
    const ports = links(program, name)
    const group = ports === 'none' && fn?.kind === 'FuncDeclaration' ? policy(fn) : undefined

    if (group && fn?.kind === 'FuncDeclaration' && specialize(name)) {
      const first = fn.body?.body[0]
      const kind =
        first?.kind === 'ForInStatement' && partOf(first)
          ? 'part'
          : group === 'batch'
            ? 'batch'
            : 'compute'

      kernels.set(name, { slot: kernels.size, arity: fn.params.length, kind })
    }

    return `[${JSON.stringify(name)}]:${JSON.stringify({ ports, group, segments: balance?.loads.get(name) })}`
  })

  return `$$startWorker.schedule = {${entries.join(',')}};`
}
