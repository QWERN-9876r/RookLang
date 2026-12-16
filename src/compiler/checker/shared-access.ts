import type * as ast from '../ast.ts'
import type { SnapshotCall } from '../analysis/struct-snapshots.ts'
import { forEachChild } from '../ast/walk.ts'
import { isMutexShape, type MutexShape } from '../analysis/mutex-shape.ts'

interface SharedParameter {
  fields: Set<string>
  mutex: string
  mode: MutexShape
  held: 'read' | 'write' | null
}

type Warn = (message: string, node: ast.NodeBase) => void

/** Recognizes direct field access in the straight-line prefix of a worker function. */
export function warnSharedAccess(declaration: ast.FuncDeclaration, plan: SnapshotCall, warn: Warn) {
  const parameters = new Map<string, SharedParameter>()

  declaration.params.forEach(({ name }, i) => {
    const shape = plan.arguments[i]
    const mutexes = shape?.fields.filter(([, field]) => isMutexShape(field))

    if (!shape || shape.channel || mutexes?.length !== 1) return

    const [mutex, mode] = mutexes[0]!

    if (!isMutexShape(mode)) return
    parameters.set(name.name, {
      fields: new Set(
        shape.fields.filter(([, field]) => !isMutexShape(field)).map(([field]) => field),
      ),
      mutex,
      mode,
      held: null,
    })
  })
  if (parameters.size === 0) return

  const access = (node: ast.Node, write: boolean): boolean => {
    if (node.kind !== 'MemberExpression' || node.object.kind !== 'Identifier') return false

    const name = node.object.name
    const parameter = parameters.get(name)

    if (!parameter?.fields.has(node.property.name)) return false
    if (parameter.held !== 'write' && (write || parameter.held !== 'read')) {
      const operation = write ? 'write' : 'read'
      const method = !write && parameter.mode === 'mutex' ? 'readMute' : 'mute'
      const fix =
        write && parameter.mode === 'readMutex'
          ? 'use a wMutex or rwMutex to protect writes'
          : `acquire "${name}.${parameter.mutex}.${method}()" before access`

      warn(
        `shared field "${name}.${node.property.name}" has no visible ${operation} lock; ${fix}`,
        node,
      )
    }

    return true
  }

  const reads = (node: ast.Node) => {
    // Moving into another function would require separate bindings and lock flow.
    if (node.kind === 'FuncExpression' || node.kind === 'ArrowFunction') return
    if (!access(node, false)) forEachChild(node, reads)
  }
  const writes = (target: ast.Expression) => {
    let receiver = target

    while (receiver.kind === 'MemberExpression' || receiver.kind === 'IndexExpression') {
      if (access(receiver, true)) return
      if (receiver.kind === 'IndexExpression') reads(receiver.index)
      receiver = receiver.object
    }
  }

  for (const statement of declaration.body.body) {
    switch (statement.kind) {
      case 'DeferStatement':
        break

      case 'AssignmentStatement':
        statement.targets.forEach(writes)
        statement.values.forEach(reads)
        // Reassigning an argument would invalidate the relationship with its original lock.
        for (const target of statement.targets) {
          if (target.kind === 'Identifier') parameters.delete(target.name)
        }

        break

      case 'IncDecStatement':
      case 'DeleteStatement':
        writes(statement.target)
        break

      case 'ExpressionStatement':
        if (!updateLock(statement.expression, parameters)) reads(statement.expression)
        break

      case 'VariableDeclaration':
        forEachChild(statement, reads)
        break

      case 'ReturnStatement':
      case 'ThrowStatement':
        forEachChild(statement, reads)

        return

      default:
        // Do not guess merge states or shadowed bindings at control-flow boundaries.
        return
    }
  }
}

function updateLock(expression: ast.Expression, parameters: Map<string, SharedParameter>): boolean {
  const call =
    expression.kind === 'UnaryExpression' && expression.operator === 'await'
      ? expression.argument
      : expression

  if (call.kind !== 'CallExpression' || call.optional || call.callee.kind !== 'MemberExpression')
    return false

  const { object, property } = call.callee

  if (call.callee.optional || object.kind !== 'MemberExpression' || object.optional) return false

  const facet = object.object.kind === 'MemberExpression' ? object.property.name : null
  const field = object.object.kind === 'MemberExpression' ? object.object : object

  if (
    field.optional ||
    field.object.kind !== 'Identifier' ||
    (facet !== null && facet !== 'read' && facet !== 'write')
  )
    return false

  const parameter = parameters.get(field.object.name)

  if (
    !parameter ||
    field.property.name !== parameter.mutex ||
    (facet && parameter.mode !== 'mutex')
  )
    return false

  switch (property.name) {
    case 'mute':
      parameter.held = facet === 'read' || parameter.mode === 'readMutex' ? 'read' : 'write'

      return true

    case 'readMute':
      parameter.held = 'read'

      return true

    case 'unmute':
    case 'readUnmute':
      parameter.held = null

      return true

    default:
      return false
  }
}
