import type * as ast from './ast.ts'
import type { Constructor } from './markup/schema.ts'

export type Value = number | string | boolean | null | Value[] | Code | Handle | Callback
export interface Callback {
  expand: (...values: Code[]) => Value
}
export function isCallback(value: Value): value is Callback {
  return value !== null && typeof value === 'object' && 'expand' in value
}

export interface Handle {
  fields: ReadonlyMap<string, Value>
  constructorRef?: Constructor
  invoke?: (method: string, args: Value[], at: ast.Node) => Value | void
}

export function isHandle(value: Value): value is Handle {
  return value !== null && typeof value === 'object' && 'fields' in value
}

export interface Code {
  code: ast.Expression | ast.BlockStatement
}
export function isCode(value: Value): value is Code {
  return value !== null && typeof value === 'object' && 'code' in value
}

export function fail(
  node: ast.Node,
  message = 'use a known scalar value or a supported local function in comptime',
): never {
  throw Object.assign(new Error(message), { start: node.start, end: node.end })
}

export function binary(node: ast.Node, op: string, a: Value, b: Value): Value {
  if (op === '==') return a === b
  if (op === '!=') return a !== b
  if (op === '+' && typeof a === 'string' && typeof b === 'string') return a + b
  if (typeof a !== 'number' || typeof b !== 'number') return fail(node)
  switch (op) {
    case '+':
      return a + b

    case '-':
      return a - b

    case '*':
      return a * b

    case '/':
      return a / b

    case '%':
      return a % b

    case '**':
      return a ** b

    case '<':
      return a < b

    case '>':
      return a > b

    case '<=':
      return a <= b

    case '>=':
      return a >= b

    default:
      return fail(node)
  }
}

export function literal(
  node: ast.Node,
  value: Value,
  budget: { remaining: number },
  depth = 0,
): ast.Expression {
  if (--budget.remaining < 0) fail(node, 'reduce the size of the comptime result')
  if (depth > 128) fail(node, 'reduce the nesting of comptime arrays')
  if (isCallback(value)) return fail(node, 'use a compiler callback only during compilation')
  if (isHandle(value)) return fail(node, 'compiler objects can only be used during compilation')
  if (isCode(value)) {
    if (value.code.kind === 'BlockStatement')
      return fail(node, 'insert a statement quote as a standalone statement')

    return value.code
  }

  if (Array.isArray(value))
    return {
      start: node.start,
      end: node.end,
      kind: 'ArrayLiteral',
      elements: value.map((item) => literal(node, item, budget, depth + 1)),
    }

  const span = { start: node.start, end: node.end }

  if (value === null) return { ...span, kind: 'NullLiteral' }
  if (typeof value === 'boolean') return { ...span, kind: 'BooleanLiteral', value }
  if (typeof value === 'string')
    return { ...span, kind: 'StringLiteral', value, raw: JSON.stringify(value) }
  if (value < 0 || Object.is(value, -0)) {
    return {
      ...span,
      kind: 'UnaryExpression',
      operator: '-',
      argument: { ...span, kind: 'NumberLiteral', value: -value, raw: String(-value) },
    }
  }

  return { ...span, kind: 'NumberLiteral', value, raw: String(value) }
}

export function compilerCall(
  node: ast.CallExpression,
  evaluate: (node: ast.Expression) => Value,
): Value {
  if (node.callee.kind !== 'MemberExpression') return fail(node)

  const receiver = evaluate(node.callee.object)

  if (!isHandle(receiver) || !receiver.invoke) return fail(node)

  const args = node.arguments.map((arg) =>
    arg.kind === 'SpreadElement' ? fail(arg) : evaluate(arg),
  )
  const result = receiver.invoke(node.callee.property.name, args, node)

  if (result === undefined) return fail(node, 'use this compiler operation as a statement')

  return result
}
