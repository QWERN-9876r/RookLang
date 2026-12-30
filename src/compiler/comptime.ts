import type * as ast from './ast.ts'
import { forEachChild } from './ast/walk.ts'
import type { Type } from './checker/types.ts'
import type { SymbolReference } from './checker/navigation.ts'
import type { Diagnostic } from './diagnostics.ts'

import { callback } from './comptime-callback.ts'
import { statements } from './comptime-statements.ts'
import { quoteExpander, isCodeType, copyCode } from './comptime-quote.ts'
import {
  binary,
  compilerCall,
  fail,
  literal,
  isCode,
  isHandle,
  type Value,
} from './comptime-values.ts'

type Frame = Map<number, Value>
export function evaluateComptime(
  program: ast.Program,
  references: readonly SymbolReference[],
  helpers?: Set<ast.FuncDeclaration>,
): Diagnostic[] {
  return evaluator(program, references, helpers).run()
}

export function evaluator(
  program: ast.Program,
  references: readonly SymbolReference[],
  helpers?: Set<ast.FuncDeclaration>,
  types?: WeakMap<ast.Expression, Type>,
  foreign = false,
) {
  const bindings = new Map(references.map((ref) => [ref.name.start, ref.declaration.start]))
  const functions = new Map<number, ast.FuncDeclaration>()
  const constants = new Map<number, ast.Expression>()
  const diagnostics: Diagnostic[] = []
  const used = new Set(helpers)
  const retained = new Set<ast.FuncDeclaration>()
  const active = new Set<number>()
  const globals: Frame = new Map()
  const parents = new WeakMap<Frame, Frame>()
  const owners = new WeakMap<Value[], Frame>()
  const budget = { remaining: 100000 }
  const expandQuote = quoteExpander(bindings, budget)
  let steps = 0
  let depth = 0

  function validate(node: ast.Node): void {
    if (node.kind === 'FuncDeclaration' && node.comptime && !program.body.includes(node)) {
      diagnostics.push({ ...node.name, message: 'declare comptime functions at module scope' })
    }

    if (node.kind === 'ComptimeExpression') collectHelpers(node)
    forEachChild(node, validate)
  }

  for (const node of program.body) {
    if (node.kind === 'FuncDeclaration') {
      functions.set(node.name.start, node)
      if (node.comptime && node.exported)
        diagnostics.push({ ...node.name, message: 'keep comptime functions local to this module' })
    }

    if (
      node.kind === 'VariableDeclaration' &&
      node.keyword === 'const' &&
      node.names.length === 1 &&
      node.values[0]
    ) {
      constants.set(node.names[0]!.start, node.values[0])
    }
  }

  validate(program)

  function binding(id: ast.Identifier): number {
    return bindings.get(id.start) ?? id.start
  }

  function read(id: ast.Identifier, frame: Frame): Value {
    const key = binding(id)

    for (let scope: Frame | undefined = frame; scope; scope = parents.get(scope)) {
      if (scope.has(key)) return scope.get(key)!
    }

    if (globals.has(key)) return globals.get(key)!

    const init = constants.get(key)

    if (!init) return fail(id, 'use a compile-time constant instead of a runtime value')
    if (active.has(key)) return fail(id, 'remove the cycle in comptime constants')
    active.add(key)
    try {
      const result = expression(init, globals)

      globals.set(key, result)

      return result
    } finally {
      active.delete(key)
    }
  }

  const execute = statements(expression, binding, read, owners, (node) => {
    if (++steps > 100000) fail(node, 'reduce the number of comptime statements')
  })

  function expression(node: ast.Expression, frame: Frame): Value {
    if (++steps > 100000 || depth >= 128)
      fail(node, 'reduce comptime recursion or the number of evaluated expressions')
    depth++
    try {
      const value = compute(node, frame)

      if (typeof value === 'number' && !Number.isFinite(value))
        fail(node, 'produce a finite number in comptime')
      if (typeof value === 'string' && value.length > 1000000)
        fail(node, 'reduce the size of the comptime string')

      return value
    } finally {
      depth--
    }
  }

  function compute(node: ast.Expression, frame: Frame): Value {
    switch (node.kind) {
      case 'ArrowFunction':
        return callback(node, frame, parents, expression, execute)

      case 'QuoteExpression':
        return {
          code: expandQuote(node, (splice) => {
            const value = expression(splice.expression, frame)

            return isCode(value) ? value.code : literal(splice, value, budget)
          }),
        }

      case 'ComptimeExpression': {
        const local: Frame = new Map()

        parents.set(local, frame)

        const result = execute(node.body, local)

        if (result === undefined) return fail(node, 'return one value from the comptime block')

        return result
      }

      case 'ArrayLiteral': {
        const items = node.elements.map((item) =>
          item.kind === 'SpreadElement' ? fail(item) : expression(item, frame),
        )

        owners.set(items, frame)

        return items
      }

      case 'IndexExpression': {
        const items = expression(node.object, frame)
        const index = expression(node.index, frame)

        if (!Array.isArray(items) || typeof index !== 'number' || items[index] === undefined)
          return fail(node)

        return items[index]!
      }

      case 'MemberExpression': {
        const items = expression(node.object, frame)

        if (isHandle(items) && items.fields.has(node.property.name))
          return items.fields.get(node.property.name)!
        if (Array.isArray(items) && node.property.name === 'length') return items.length

        return fail(node)
      }

      case 'NumberLiteral':
      case 'StringLiteral':
      case 'BooleanLiteral':
        return node.value

      case 'NullLiteral':
        return null

      case 'Identifier': {
        const type = types?.get(node)

        if (type?.kind === 'classValue' || (type?.kind === 'object' && type.construct)) {
          return { fields: new Map(), constructorRef: { name: node.name, type, local: !foreign } }
        }

        return read(node, frame)
      }

      case 'UnaryExpression': {
        const value = expression(node.argument, frame)

        if (node.operator === '!') return !value
        if (node.operator === '-' && typeof value === 'number') return -value

        return fail(node)
      }

      case 'ConditionalExpression':
        return expression(expression(node.test, frame) ? node.consequent : node.alternate, frame)

      case 'BinaryExpression': {
        const left = expression(node.left, frame)

        if (node.operator === '&&') return left && expression(node.right, frame)
        if (node.operator === '||') return left || expression(node.right, frame)
        if (node.operator === '??') return left ?? expression(node.right, frame)

        return binary(node, node.operator, left, expression(node.right, frame))
      }

      case 'CallExpression': {
        if (node.callee.kind === 'MemberExpression')
          return compilerCall(node, (arg) => expression(arg, frame))

        const fn = node.callee.kind === 'Identifier' && functions.get(binding(node.callee))

        if (
          !fn ||
          fn.async ||
          fn.params.length !== node.arguments.length ||
          fn.params.some((p) => p.rest)
        )
          return fail(node)
        used.add(fn)

        const local: Frame = new Map()

        for (const [index, arg] of node.arguments.entries()) {
          if (arg.kind === 'SpreadElement') return fail(arg)

          const param = fn.params[index]!
          const value =
            isCodeType(param.type) && frame === globals
              ? { code: copyCode(arg, budget) }
              : expression(arg, frame)

          if (isCodeType(param.type) !== isCode(value))
            return fail(
              arg,
              'pass a code fragment to a Code parameter and a known value to other parameters',
            )
          local.set(param.name.start, value)
        }

        const result = execute(fn.body, local)

        if (result === undefined || Array.isArray(result))
          return fail(node, 'return one scalar value from the comptime call')

        if (isCodeType(fn.results[0]) !== isCode(result))
          return fail(node, 'return quoted code for a Code result')

        return result
      }

      default:
        return fail(node)
    }
  }

  function collectHelpers(node: ast.Node): void {
    if (node.kind === 'Identifier') {
      const fn = functions.get(binding(node))

      if (fn && !used.has(fn)) {
        used.add(fn)
        collectHelpers(fn)
      }
    }

    forEachChild(node, collectHelpers)
  }

  for (const fn of functions.values()) if (fn.comptime) collectHelpers(fn)

  function visit(node: ast.Node): void {
    if (node.kind === 'ExpressionStatement') {
      visit(node.expression)
      if ((node.expression as ast.Node).kind === 'BlockStatement') {
        const block = node.expression

        Reflect.deleteProperty(node, 'expression')
        Object.assign(node, block)
      }

      return
    }

    if (
      node.kind === 'ComptimeExpression' ||
      (node.kind === 'CallExpression' &&
        node.callee.kind === 'Identifier' &&
        functions.get(binding(node.callee))?.comptime)
    ) {
      try {
        const value = expression(node, globals)
        const result = isCode(value) ? copyCode(value.code, budget) : literal(node, value, budget)

        if (isCode(value)) visit(result)

        // Keep the checked node's identity for source maps and type information.
        const span = result.kind === 'Identifier' ? {} : { start: node.start, end: node.end }

        for (const key of Object.keys(node)) Reflect.deleteProperty(node, key)
        Object.assign(node, result, span)
      } catch (error) {
        if (!(error instanceof Error)) throw error

        const problem = error as Error & Diagnostic

        diagnostics.push({
          ...problem,
          message: problem.message,
          related: [
            {
              start: node.start,
              end: node.end,
              message:
                node.kind === 'ComptimeExpression' ? 'comptime block here' : 'comptime call here',
            },
          ],
        })
      }

      return
    }

    if (node.kind === 'Identifier') {
      const fn = functions.get(binding(node))

      if (fn && node !== fn.name) {
        if (fn.comptime)
          diagnostics.push({
            ...node,
            message: 'call a comptime function directly instead of taking its value',
          })
        else if (!retained.has(fn)) {
          retained.add(fn)
          visit(fn.body)
        }
      }
    }

    forEachChild(node, visit)
  }

  function apply(
    dec: ast.DecoratorDeclaration,
    target: Value,
    args: ast.Expression[],
    evaluate: (arg: ast.Expression) => Value,
  ) {
    const frame: Frame = new Map()

    frame.set(dec.params[0]!.name.start, target)
    for (const [i, arg] of args.entries()) frame.set(dec.params[i + 1]!.name.start, evaluate(arg))
    execute(dec.body, frame)
  }

  function run(): Diagnostic[] {
    for (const node of program.body) {
      if (node.kind !== 'FuncDeclaration' || node.exported) visit(node)
    }

    for (const node of program.body) {
      if (
        node.kind === 'FuncDeclaration' &&
        !node.comptime &&
        !used.has(node) &&
        !retained.has(node)
      )
        visit(node)
    }

    program.body = program.body.filter(
      (node) =>
        node.kind !== 'FuncDeclaration' ||
        (!node.comptime && (!used.has(node) || retained.has(node))),
    )

    return diagnostics
  }

  return { run, apply, helpers: used, evaluate: (arg: ast.Expression) => expression(arg, globals) }
}
