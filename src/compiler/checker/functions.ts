import type * as ast from '../ast.ts'
import { type BindingKind, Scope, type Flow, type Place } from './context.ts'
import { isTerminating } from './flow.ts'
import { isUntyped, contextSignature } from './helpers.ts'
import { awaitedResults, isPromise } from './promise.ts'
import { TaggedUnionChecker } from './tagged-unions.ts'
import {
  ANY,
  arrayOf,
  commonType,
  containsTypeParam,
  func,
  isNullable,
  nonNull,
  UNKNOWN,
  VOID,
  type FunctionType,
  type Type,
} from './types.ts'

// Bodies of functions, arrow functions and func literals, and the results they return.

export abstract class FunctionChecker extends TaggedUnionChecker {
  /**
   * Checks a function body and returns its result types: the declared ones, or those inferred from
   * the `return` statements when `results` is `null`.
   */
  protected override checkFunction(
    params: readonly ast.Parameter[],
    type: FunctionType,
    results: Type[] | null,
    body: ast.BlockStatement | ast.Expression,
    options: {
      isConstructor?: boolean
      isComponent?: boolean
      closure?: boolean
      paramKind?: BindingKind
      async?: boolean
      /** A callback whose result in a `.d.ts` is `void | T`: it may end without a value. */
      mayEnd?: boolean
      inspect?: (scope: Scope) => void
    } = {},
  ): Type[] {
    const saved = { scope: this.scope, flow: this.flow, fn: this.fn, compiling: this.compiling }

    this.compiling = type.comptime === true

    const { async = false } = options
    // An async function returns a Promise: its body returns what the Promise gives.
    const declared = async && results ? awaitedResults(results) : results
    const wrap = (types: Type[]) => (async && !results ? [this.promiseOf(types)] : types)

    this.scope = new Scope(this.scope)
    // A closure keeps the narrowing of variables that cannot change before it runs.
    this.flow = options.closure ? this.stableFlow() : new Map<Place, Type>()
    this.fn = {
      results: declared,
      returns: [],
      isConstructor: options.isConstructor ?? false,
      isComponent: options.isComponent ?? false,
      isAsync: async,
      mayEnd: options.mayEnd === true || (declared?.length === 1 && declared[0]!.kind === 'any'),
    }
    try {
      // A generic function: its type parameters are types in its body.
      for (const typeParam of type.typeParams) this.scope.types.set(typeParam.name, typeParam)
      params.forEach((param, i) => {
        // `...parts any[]` is the array of the arguments; `times = 1` sees the parameters before it.
        const paramType = param.rest && type.rest ? arrayOf(type.rest) : (type.params[i] ?? UNKNOWN)

        if (param.defaultValue && !options.isComponent) {
          this.expectAssignable(
            this.checkValue(param.defaultValue, paramType),
            paramType,
            param.defaultValue,
          )
        }

        // A bound property of a component, `bind active string`, changes as its state does.
        this.declareValue(
          param.name,
          param.bind ? 'state' : (options.paramKind ?? 'param'),
          paramType,
        )
      })
      if (body.kind === 'BlockStatement') {
        this.checkStatementList(body.body, false)
        options.inspect?.(this.scope)
        if (declared?.length === 1 && declared[0]!.kind === 'never' && !isTerminating(body)) {
          this.error(
            'a function whose result is never must not reach its end: throw, or call one that never returns, e.g. process.exit(1)',
            { start: body.end - 1, end: body.end },
          )
        } else if (declared && declared.length > 0 && !this.fn.mayEnd && !isTerminating(body)) {
          this.error('missing return at the end of the function', {
            start: body.end - 1,
            end: body.end,
          })
        }

        return results ?? wrap(this.inferResults(this.fn.returns, body))
      }

      const types = this.checkExpressionBody(body, declared)

      return results ?? wrap(types)
    } finally {
      this.scope = saved.scope
      this.flow = saved.flow
      this.fn = saved.fn
      this.compiling = saved.compiling
    }
  }

  /** The body of `x => x * 2`. */
  protected checkExpressionBody(body: ast.Expression, results: Type[] | null): Type[] {
    if (results === null || results.length === 0) {
      const type = this.checkExpression(body, null)

      if (results !== null) return []

      return type.kind === 'tuple' ? type.types : type.kind === 'void' ? [] : [type]
    }

    if (results.length === 1) {
      const type = this.checkValue(body, results[0] ?? null)

      this.expectAssignable(type, results[0]!, body, ' in return')

      return results
    }

    const types = this.unpack(body, results.length, null, 'return')

    types.forEach((type, i) => this.expectAssignable(type, results[i]!, body, ' in return'))

    return results
  }

  protected inferResults(returns: Type[][], body: ast.BlockStatement): Type[] {
    const first = returns[0]

    if (first === undefined) return []

    const results = [...first]

    for (const types of returns.slice(1)) {
      if (types.length !== results.length) {
        this.error('return statements return different numbers of values', body)

        return results
      }

      types.forEach((type, i) => {
        // Different types of returns make a union, as in TypeScript.
        results[i] = commonType(results[i]!, type)
      })
    }

    return results
  }

  protected stableFlow(): Flow {
    const flow: Flow = new Map()

    // A path keeps its narrowing when its variable does, like `user.boss` of a constant `user`.
    for (const [place, type] of this.flow) {
      const { binding } = place

      if (binding.kind === 'const' || !this.assigned.has(binding.name)) flow.set(place, type)
    }

    return flow
  }

  protected checkStage(
    node: ast.ComptimeExpression | ast.QuoteExpression | ast.SpliceExpression,
    expected: Type | null,
  ): Type {
    if (node.kind !== 'ComptimeExpression') return this.checkQuote(node, expected)

    const results = this.checkFunction(
      [],
      { ...func([], []), comptime: true },
      expected && this.compiling ? [expected] : null,
      node.body,
      {
        closure: true,
      },
    )

    if (results.length !== 1 || results[0]?.kind === 'void') {
      this.error('return one value from the comptime block', node)

      return UNKNOWN
    }

    const result = results[0]!

    return result.kind === 'code' && !this.compiling ? result.type : result
  }

  protected checkQuote(
    node: ast.QuoteExpression | ast.SpliceExpression,
    expected: Type | null,
  ): Type {
    if (node.kind === 'SpliceExpression') {
      const value = this.checkValue(node.expression)

      return value.kind === 'code' ? value.type : value
    }

    if (!this.compiling) this.error('use quote inside comptime or a comptime func', node)
    if (node.expression.kind === 'BlockStatement') {
      this.checkFunction([], func([], []), [], node.expression, { closure: true })

      return { kind: 'code', type: VOID }
    }

    const value = this.checkExpression(
      node.expression,
      expected?.kind === 'code' ? expected.type : null,
    )

    if (value.kind === 'code')
      this.error('insert a code value with a splice inside quote', node.expression)

    return { kind: 'code', type: value }
  }

  protected checkArrowFunction(node: ast.ArrowFunction, expected: Type | null): Type {
    const context = expected ? contextSignature(nonNull(expected)) : null
    // Callbacks passed to untyped JS functions get untyped parameters.
    const untypedContext = expected !== null && isUntyped(nonNull(expected))
    const last = node.params.at(-1)
    const plain = last?.rest ? node.params.slice(0, -1) : node.params
    const params = plain.map((param, i) => {
      if (param.type) return this.resolveType(param.type)

      const fromContext = context ? (context.params[i] ?? context.rest) : null

      if (fromContext && !containsTypeParam(fromContext, this.inferring)) return fromContext
      if (untypedContext) return nonNull(expected)
      if (param.defaultValue)
        return this.inferredType(this.checkValue(param.defaultValue), param.defaultValue)
      this.error(`cannot infer the type of parameter "${param.name.name}": add a type`, param)

      return UNKNOWN
    })
    // `(...parts) => ...` takes the rest of the context, or anything.
    const restType = last?.rest
      ? last.type
        ? this.resolveType(last.type)
        : arrayOf(context?.rest ?? ANY)
      : null
    const rest = restType?.kind === 'array' ? restType.element : restType ? ANY : null
    const firstDefault = plain.findIndex((param) => param.defaultValue !== null)
    // Known result types from the context are checked; otherwise they are inferred. Those of an
    // async function must be a Promise.
    const contextResults =
      context &&
      context.results.length > 0 &&
      !context.results.some((type) => containsTypeParam(type, this.inferring)) &&
      (!node.async || (context.results.length === 1 && isPromise(context.results[0]!)))
        ? context.results
        : null
    const type = func(params, [], {
      required: firstDefault === -1 ? params.length : firstDefault,
      ...(rest ? { rest } : {}),
    })

    if (this.compiling) type.comptime = true

    const checkBody = () => {
      const inferring = this.inferring

      this.inferring = new Set()
      try {
        return this.checkFunction(node.params, type, contextResults, node.body, {
          closure: true,
          async: node.async,
          // A contextual JS `unknown` result can also be the implicit undefined of a callback.
          mayEnd:
            contextResults?.length === 1 &&
            (contextResults[0]!.kind === 'opaque' || isNullable(contextResults[0]!)),
        })
      } finally {
        this.inferring = inferring
      }
    }
    // In the initializer of a variable that the body uses, the body can wait for the variable's
    // type if the function's type is known without it: from the context, or a callback whose
    // result is not used.
    const knownResults =
      contextResults ?? (untypedContext || context?.results.length === 0 ? [] : null)

    if (knownResults && !params.includes(UNKNOWN) && this.deferBody(node.body, checkBody)) {
      type.results = node.async && !contextResults ? [this.promiseOf([])] : knownResults

      return type
    }

    type.results = checkBody()

    return type
  }

  protected checkFuncExpression(node: ast.FuncExpression): Type {
    const type = this.signature(node.params, node.results, node.async)
    const checkBody = () =>
      this.checkFunction(node.params, type, type.results, node.body, {
        closure: true,
        async: node.async,
      })

    if (!this.deferBody(node.body, checkBody)) checkBody()

    return type
  }
}
