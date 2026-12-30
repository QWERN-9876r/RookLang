import type * as ast from '../ast.ts'
import { holdsBigInts, TYPED_ELEMENTS } from '../analysis/typed-arrays.ts'
import { chanOf } from './channel.ts'
import type { AliasEntry } from './context.ts'
import { CONTENT } from './dom.ts'
import { contentOf, contentResult, HTML } from './server.ts'
import { StructChecker } from './structs.ts'
import {
  ANY,
  arrayOf,
  BIGINT,
  INT32,
  bindParams,
  builtInTypedArray,
  classInstance,
  func,
  instantiate,
  isAssignable,
  isNullable,
  literal,
  nullable,
  NUMBER,
  queueOf,
  topicOf,
  substitute,
  typeToString,
  union,
  UNKNOWN,
  type ComponentParam,
  type ObjectType,
  type Type,
} from './types.ts'

// Type annotations as types: names, aliases, generics with their arguments; and the type a variable gets from its value.

export abstract class TypeResolver extends StructChecker {
  protected override resolveType(node: ast.TypeNode): Type {
    switch (node.kind) {
      case 'TypeReference':
        if (node.name.name === 'Code' && !this.lookupType('Code')) {
          if (!this.compiling) {
            this.error('use Code only in comptime declarations and blocks', node)

            return UNKNOWN
          }

          if (node.typeArgs.length !== 1) {
            this.error('give Code one type argument, e.g. Code<number>', node)

            return UNKNOWN
          }

          return { kind: 'code', type: this.resolveType(node.typeArgs[0]!) }
        }

        // On the server the children are a function of what they give: `Content<User[]>`.
        if (
          this.options.server === true &&
          node.name.name === 'Content' &&
          this.lookupType('Content') === CONTENT &&
          node.typeArgs.length <= 1
        ) {
          const [arg] = node.typeArgs

          return contentOf(arg ? this.resolveType(arg) : HTML)
        }

        return this.resolveTypeName(node.name, node.typeArgs)

      case 'ArrayType': {
        const typed = this.typedArrayClass(node.element)

        return typed === null ? arrayOf(this.resolveType(node.element)) : this.typedArray(typed)
      }

      case 'ChanType':
        return chanOf(this.resolveType(node.element), node.direction)

      case 'QueueType':
        return queueOf(this.resolveType(node.element))

      case 'TopicType':
        return topicOf(this.resolveType(node.element))

      case 'NullableType':
        return nullable(this.resolveType(node.type))

      case 'FuncType': {
        // `func(string, ...any[])`: the rest is an array of what each argument is.
        const rest = node.rest ? this.resolveType(node.rest) : null

        return func(
          node.params.map((param) => this.resolveType(param)),
          this.resolveResults(node.results),
          {
            iterator: node.iterator === true,
            ...(rest ? { rest: rest.kind === 'array' ? rest.element : ANY } : {}),
          },
        )
      }

      case 'ComponentType':
        return this.resolveComponentType(node)

      case 'ObjectType': {
        const object: ObjectType = { kind: 'object', name: null, members: new Map(), call: null }

        this.fillMembers(object, node.members)

        return object
      }

      case 'UnionType':
        return union(node.types.map((type) => this.resolveType(type)))

      case 'LiteralType':
        return literal(node.value.value)
    }
  }

  /** `comp(title string, children Content)`: properties of type `?T` and `children` may be left out. */
  private resolveComponentType(node: ast.ComponentType): Type {
    const params: ComponentParam[] = []

    for (const param of node.params) {
      const name = param.name.name
      const type = param.type ? this.resolveType(param.type) : UNKNOWN

      if (name === 'children' && !isContent(type)) {
        this.error('the "children" property has the type Content', param.type ?? param)
      }

      if (params.some((other) => other.name === name)) {
        this.error(`duplicate property "${name}"`, param.name)
      }

      params.push({ name, type, optional: isNullable(type) || name === 'children' })
    }

    // On the server a component gives a value: Html, unless the type says what.
    if (this.options.server !== true) return { kind: 'component', params }

    return {
      kind: 'component',
      params,
      result: node.result ? this.resolveType(node.result) : HTML,
    }
  }

  /**
   * The typed array of `T[]` when `T` is `byte`, `float64` or another element of one, unless the
   * program declares a type of that name: `Float64Array`.
   */
  private typedArrayClass(node: ast.TypeNode): string | null {
    if (node.kind !== 'TypeReference' || node.typeArgs.length > 0) return null

    const typed = TYPED_ELEMENTS.get(node.name.name)

    if (typed === undefined) return null

    const element = typed === 'Int32Array' ? INT32 : holdsBigInts(typed) ? BIGINT : NUMBER

    return this.lookupType(node.name.name) === element ? typed : null
  }

  /** A typed array of the lib files, with its default type argument, or the built-in one. */
  protected typedArray(name: string): Type {
    const library = this.options.library?.type(name)

    if (library?.kind === 'object' && library.typeParams) {
      return instantiate(
        library,
        library.typeParams.map((param) => param.default ?? ANY),
      )
    }

    return library ?? builtInTypedArray(name)
  }

  /** `byte[]`, a Uint8Array. */
  protected bytes(): Type {
    return this.typedArray('Uint8Array')
  }

  /** The results of a function: `void` alone, as in `close() void`, is no result. */
  protected override resolveResults(results: readonly ast.TypeNode[]): Type[] {
    const types = results.map((result) => this.resolveType(result))

    return types.length === 1 && types[0]!.kind === 'void' ? [] : types
  }

  protected override resolveTypeName(
    name: ast.Identifier,
    typeArgs: readonly ast.TypeNode[] = [],
  ): Type {
    const entry = this.lookupType(name.name)

    if (entry === undefined) {
      this.error(
        this.lookupValue(name.name)
          ? `"${name.name}" is a value, not a type`
          : name.name === 'queue' || name.name === 'topic'
            ? `a ${name.name} type is written with the type of its values after it, e.g. "${name.name} number"`
            : `unknown type "${name.name}"`,
        name,
      )

      return UNKNOWN
    }

    const args = typeArgs.map((arg) => this.resolveType(arg))
    const type = entry.kind === 'alias' ? this.resolveAlias(entry) : entry
    const params =
      entry.kind === 'alias'
        ? entry.params
        : type.kind === 'object'
          ? (type.typeParams ?? [])
          : type.kind === 'class'
            ? // `type NumberBox Box<number>` of another module comes as Box with its arguments.
              type.args
              ? []
              : type.info.typeParams
            : []

    if (params.length === 0) {
      if (args.length > 0) this.error(`"${name.name}" is not generic`, typeArgs[0]!)

      return type
    }

    // Parameters with defaults (from a `.d.ts`) may be left out: `Buffer` is `Buffer<ArrayBufferLike>`.
    const required = params.filter((param) => !param.default).length

    if (args.length >= required && args.length < params.length) {
      args.push(...params.slice(args.length).map((param) => param.default!))
    }

    if (args.length !== params.length) {
      this.error(
        args.length === 0
          ? `"${name.name}" needs type arguments: ${name.name}<${params.map((param) => param.name).join(', ')}>`
          : `"${name.name}" takes ${params.length} type argument${params.length === 1 ? '' : 's'}, got ${args.length}`,
        name,
      )

      return UNKNOWN
    }

    params.forEach((param, i) => {
      if (param.constraint && !isAssignable(args[i]!, param.constraint)) {
        this.error(
          `${typeToString(args[i]!)} does not satisfy the constraint ${typeToString(param.constraint)} of ${param.name}`,
          typeArgs[i]!,
        )
      }
    })
    if (type.kind === 'class') return classInstance(type.info, args)
    if (type.kind === 'object' && type.typeParams) return instantiate(type, args)

    return substitute(type, bindParams(params, args))
  }

  protected override resolveAlias(entry: AliasEntry): Type {
    if (entry.resolved) return entry.resolved

    const { node } = entry

    if (entry.resolving) {
      this.error(`type "${node.name.name}" refers to itself`, node.name)

      return UNKNOWN
    }

    const saved = this.scope

    this.scope = entry.scope
    try {
      return this.withTypeParams(entry.params, node.typeParams, () => this.resolveAliasType(entry))
    } finally {
      entry.resolving = false
      this.scope = saved
    }
  }

  protected resolveAliasType(entry: AliasEntry): Type {
    const { node } = entry

    if (node.type.kind === 'ObjectType') {
      // Registered before its members, so that they can refer to the type itself.
      const object: ObjectType = {
        kind: 'object',
        name: node.name.name,
        members: new Map(),
        call: null,
      }

      if (entry.params.length > 0) object.typeParams = entry.params
      entry.resolved = object
      this.fillMembers(object, node.type.members)

      return object
    }

    entry.resolving = true

    const resolved = this.resolveType(node.type)

    const name = node.name.name

    // A union keeps the alias name for messages: `cannot use "activ" as Filter`; an instance of a
    // generic type, for a `.d.ts`.
    entry.resolved =
      resolved.kind === 'union'
        ? { ...resolved, name }
        : (resolved.kind === 'class' && resolved.args) ||
            (resolved.kind === 'object' && resolved.instanceOf)
          ? { ...resolved, alias: name }
          : resolved

    return entry.resolved
  }

  /** The type of a variable initialized with a value of type `type`. */
  protected override inferredType(type: Type, node: ast.Expression): Type {
    if (type.kind === 'null') {
      this.error('cannot infer a type from null: declare it, e.g. "let x ?User = null"', node)

      return UNKNOWN
    }

    if (type.kind === 'array' && type.element.kind === 'never') {
      this.error(
        'cannot infer the type of an empty array: declare it, e.g. "let xs number[]"',
        node,
      )

      return UNKNOWN
    }

    return type
  }
}

/** The type of `children`: Content, or Content<T> of the server. */
export function isContent(type: Type): boolean {
  return type === CONTENT || type.kind === 'unknown' || contentResult(type) !== null
}
