import type * as ast from './ast.ts'
import { binary, fail, isHandle, type Value } from './comptime-values.ts'

type Frame = Map<number, Value>

export function statements(
  expression: (node: ast.Expression, frame: Frame) => Value,
  binding: (node: ast.Identifier) => number,
  read: (node: ast.Identifier, frame: Frame) => Value,
  owners: WeakMap<Value[], Frame>,
  tick: (node: ast.Node) => void,
) {
  function execute(node: ast.Statement, frame: Frame): Value | undefined {
    tick(node)
    switch (node.kind) {
      case 'BlockStatement':
        for (const statement of node.body) {
          const value = execute(statement, frame)

          if (value !== undefined) return value
        }

        return undefined

      case 'IfStatement': {
        if (node.init) return fail(node)

        const branch = expression(node.condition, frame) ? node.consequent : node.alternate

        return branch ? execute(branch, frame) : undefined
      }

      case 'ForInStatement': {
        const items = expression(node.iterable, frame)

        if (!Array.isArray(items) || node.go) return fail(node)
        for (const [index, item] of items.entries()) {
          if (node.key) frame.set(node.key.start, index)
          frame.set(node.value.start, item)

          const result = execute(node.body, frame)

          if (result !== undefined) return result
        }

        return undefined
      }

      case 'ForStatement':
        if (node.init) execute(node.init, frame)
        while (!node.condition || expression(node.condition, frame)) {
          const result = execute(node.body, frame)

          if (result !== undefined) return result
          if (node.update) execute(node.update, frame)
        }

        return undefined

      case 'IncDecStatement': {
        if (node.target.kind !== 'Identifier' || !frame.has(binding(node.target))) return fail(node)

        const value = read(node.target, frame)

        if (typeof value !== 'number') return fail(node)
        frame.set(binding(node.target), value + (node.operator === '++' ? 1 : -1))

        return undefined
      }

      case 'AssignmentStatement': {
        const target = node.targets[0]

        if (
          target?.kind !== 'Identifier' ||
          !frame.has(binding(target)) ||
          node.targets.length !== 1 ||
          !node.values[0]
        )
          return fail(node)

        const value = expression(node.values[0], frame)

        frame.set(
          binding(target),
          node.operator === '='
            ? value
            : binary(node, node.operator.slice(0, -1), read(target, frame), value),
        )

        return undefined
      }

      case 'ExpressionStatement': {
        const call = node.expression

        if (call.kind === 'CallExpression' && call.callee.kind === 'MemberExpression') {
          const receiver = expression(call.callee.object, frame)

          if (isHandle(receiver) && receiver.invoke) {
            const args = call.arguments.map((arg) =>
              arg.kind === 'SpreadElement' ? fail(arg) : expression(arg, frame),
            )

            receiver.invoke(call.callee.property.name, args, call)

            return undefined
          }
        }

        if (
          call.kind !== 'CallExpression' ||
          call.callee.kind !== 'MemberExpression' ||
          call.callee.property.name !== 'push' ||
          call.callee.object.kind !== 'Identifier' ||
          !frame.has(binding(call.callee.object))
        )
          return fail(node)

        const items = read(call.callee.object, frame)

        if (!Array.isArray(items) || owners.get(items) !== frame)
          return fail(node, 'only mutate arrays created in this comptime scope')
        for (const arg of call.arguments) {
          if (arg.kind === 'SpreadElement') return fail(arg)
          items.push(expression(arg, frame))
        }

        return undefined
      }

      case 'VariableDeclaration':
        if (
          (node.keyword !== 'const' && node.keyword !== 'let') ||
          node.names.length !== 1 ||
          !node.values[0]
        )
          return fail(node)
        frame.set(node.names[0]!.start, expression(node.values[0], frame))

        return undefined

      case 'ReturnStatement':
        if (node.values.length !== 1) return fail(node)

        return expression(node.values[0]!, frame)

      default:
        return fail(node)
    }
  }

  return execute
}
