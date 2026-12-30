import type * as ast from './ast.ts'
import { fail, type Callback, type Value } from './comptime-values.ts'

type Frame = Map<number, Value>
export function callback(
  node: ast.ArrowFunction,
  frame: Frame,
  parents: WeakMap<Frame, Frame>,
  expression: (node: ast.Expression, frame: Frame) => Value,
  execute: (node: ast.Statement, frame: Frame) => Value | undefined,
): Callback {
  if (node.async || node.params.length === 0)
    return fail(node, 'use a synchronous callback with code parameters')

  return {
    expand(...values) {
      if (node.params.length !== values.length)
        return fail(node, 'use ' + values.length + ' callback parameters')

      const local: Frame = new Map()

      parents.set(local, frame)
      for (const [index, param] of node.params.entries()) {
        const value = values[index]

        if (!value) fail(param, 'use the required number of callback parameters')
        local.set(param.name.start, value)
      }

      const result =
        node.body.kind === 'BlockStatement'
          ? execute(node.body, local)
          : expression(node.body, local)

      if (result === undefined) return fail(node, 'return quoted code from the callback')

      return result
    },
  }
}
