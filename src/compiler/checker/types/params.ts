import { instanceMembers, sameClass } from './classes.ts'
import { arrayOf, func, nonNull, nullable, union } from './constructors.ts'
import { instantiate } from './generics.ts'
import { iteratedBy } from './iterables.ts'
import { LazyMap, memberNames } from './lazy.ts'
import { VOID, type FunctionType, type ObjectType, type Type, type TypeParam } from './model.ts'
import { typesEqual } from './relations.ts'

// Type parameters: substituting type arguments and inferring them from the arguments of a call.

/** Whether a type mentions type parameters: any of them, or only those in `only`. */
export function containsTypeParam(
  type: Type,
  only: ReadonlySet<TypeParam> | null = null,
  seen = new Set<Type>(),
): boolean {
  if (seen.has(type)) return false
  seen.add(type)

  const contains = (each: Type) => containsTypeParam(each, only, seen)

  switch (type.kind) {
    case 'param':
      return only === null || only.has(type)

    case 'object':
      if (type.typeParams?.some((param) => only === null || only.has(param))) return true
      if (type.instanceOf) return type.instanceOf.args.some(contains)
      // A named interface without parameters cannot use them; an object type literal might.
      if (type.name !== null) return false

      return [...type.members.values()].some((member) => contains(member.type))

    case 'class':
      return (type.args ?? []).some(contains)

    case 'array':
      return contains(type.element)

    case 'code':
    case 'nullable':
      return contains(type.type)

    case 'union':
      return type.types.some(contains)

    case 'function':
      return [...type.params, ...type.results].some(contains)

    case 'component':
      return type.params.some((param) => contains(param.type))

    default:
      return false
  }
}

/** Replaces inferred type parameters; with `fallback`, also those that were not inferred. */
export function substitute(type: Type, bindings: Map<TypeParam, Type>, fallback?: Type): Type {
  switch (type.kind) {
    case 'param':
      return bindings.get(type) ?? fallback ?? type

    case 'array':
      return arrayOf(
        substitute(type.element, bindings, fallback),
        type.positions?.map((each) => substitute(each, bindings, fallback)),
      )

    case 'code':
      return { kind: 'code', type: substitute(type.type, bindings, fallback) }

    case 'nullable':
      return nullable(substitute(type.type, bindings, fallback))

    case 'union':
      return union(type.types.map((member) => substitute(member, bindings, fallback)))

    case 'class':
      return type.args
        ? { ...type, args: type.args.map((arg) => substitute(arg, bindings, fallback)) }
        : type

    case 'object':
      return substituteObject(type, bindings, fallback)

    case 'function': {
      // A generic method of a generic interface keeps its own parameters: `map<U>` of `Box<T>`.
      // A default that uses the interface's parameters needs a parameter of its own:
      // `then<TResult1 = T>` of `Promise<Response>` has the default Response.
      // The same bindings, when no parameter needs a copy, so that substituteObject knows a cycle.
      let own = bindings
      const typeParams = type.typeParams
        .filter((param) => !bindings.has(param))
        .map((param) => {
          if (!param.default || !containsTypeParam(param.default, new Set(bindings.keys()))) {
            return param
          }

          const fresh = freshParam(param, substitute(param.default, bindings))

          if (own === bindings) own = new Map(bindings)
          own.set(param, fresh)

          return fresh
        })
      const sub = (each: Type) => substitute(each, own, fallback)
      const result = func(type.params.map(sub), type.results.map(sub), {
        required: type.required,
        ...(type.rest ? { rest: sub(type.rest) } : {}),
        typeParams,
        ...(type.iterator ? { iterator: true } : {}),
      })

      if (type.overloads) {
        result.overloads = type.overloads.map((overload) => sub(overload) as FunctionType)
      }

      if (type.eventTypes) result.eventTypes = type.eventTypes
      if (type.awaitedParams) result.awaitedParams = type.awaitedParams

      return result
    }

    case 'component':
      return {
        kind: 'component',
        params: type.params.map((param) => ({
          ...param,
          type: substitute(param.type, bindings, fallback),
        })),
        ...(type.result ? { result: substitute(type.result, bindings, fallback) } : {}),
      }

    default:
      return type
  }
}

const freshParams = new WeakMap<TypeParam, TypeParam[]>()

/** A copy of a type parameter with another default; the same copy for the same default. */
function freshParam(param: TypeParam, fallback: Type): TypeParam {
  let copies = freshParams.get(param)

  if (!copies) {
    copies = []
    freshParams.set(param, copies)
  }

  let copy = copies.find((each) => each.default && typesEqual(each.default, fallback))

  if (!copy) {
    copy = { ...param, default: fallback }
    copies.push(copy)
  }

  return copy
}

function substituteObject(
  type: ObjectType,
  bindings: Map<TypeParam, Type>,
  fallback?: Type,
): ObjectType {
  const sub = (each: Type) => substitute(each, bindings, fallback)

  if (type.typeParams && type.typeParams.length > 0) {
    return instantiate(type, type.typeParams.map(sub))
  }

  if (type.instanceOf) {
    return instantiate(type.instanceOf.template, type.instanceOf.args.map(sub))
  }

  // A named interface without parameters cannot use them; an object type literal might.
  if (type.name !== null || !containsTypeParam(type)) return type

  // Type literals of .d.ts files may refer to themselves, as the chains of Vitest do
  // (`describe.concurrent.skip`): members are substituted when they are used, as in instantiate,
  // and the same bindings give the same copy, so a member that comes back gets it.
  let copies = fallback === undefined ? substituted.get(bindings) : undefined

  if (fallback === undefined && !copies) {
    copies = new Map()
    substituted.set(bindings, copies)
  }

  const copy = copies?.get(type)

  if (copy) return copy

  let call: FunctionType | null | undefined
  const result: ObjectType = {
    ...type,
    members: new LazyMap(
      () => memberNames(type.members),
      (name) => {
        const member = type.members.get(name)

        return member && { ...member, type: sub(member.type) }
      },
    ),
    ...(type.finiteIndex
      ? {
          finiteIndex: {
            ...type.finiteIndex,
            key: sub(type.finiteIndex.key),
            type: sub(type.finiteIndex.type),
          },
        }
      : {}),
  }

  Object.defineProperty(result, 'call', {
    enumerable: true,
    get: () => (call === undefined ? (call = type.call && (sub(type.call) as FunctionType)) : call),
  })
  copies?.set(type, result)

  return result
}

/** The copies of object type literals, by the bindings they were made with. */
const substituted = new WeakMap<Map<TypeParam, Type>, Map<ObjectType, ObjectType>>()

const MAX_STRUCTURAL_DEPTH = 3

/** The names of the templates of channel types (checker/channel.ts). */
const CHANNELS: ReadonlySet<string> = new Set(['chan', 'chan<-', '<-chan'])

/** Infers type parameters in `param` from the argument type `arg`. */
export function inferTypeParams(
  param: Type,
  arg: Type,
  bindings: Map<TypeParam, Type>,
  depth = 0,
): void {
  if (!containsTypeParam(param)) return

  const infer = (p: Type, a: Type) => inferTypeParams(p, a, bindings, depth)

  switch (param.kind) {
    case 'param':
      if (!bindings.has(param) && arg.kind !== 'unknown' && arg.kind !== 'never') {
        bindings.set(param, arg)
      }

      break

    case 'code':
      if (arg.kind === 'code') infer(param.type, arg.type)
      break

    case 'array':
      // `[K, V]` from `["a", 1]`: each by its position; else the union of K and V would take all.
      if (
        arg.kind === 'array' &&
        param.positions?.length === arg.positions?.length &&
        arg.positions
      ) {
        param.positions!.forEach((each, i) => infer(each, arg.positions![i]!))
      } else if (arg.kind === 'array') {
        infer(param.element, arg.element)
      }

      break

    case 'nullable':
      infer(param.type, nonNull(arg))
      break

    case 'union': {
      // `T | PromiseLike<T>` from `Promise<string>`: a member with structure first, so that T is
      // string, not the whole promise; then a bare parameter.
      const members = param.types.filter((member) => containsTypeParam(member))

      for (const member of members) {
        if (member.kind === 'param') continue

        const trial = new Map(bindings)

        inferTypeParams(member, arg, trial, depth)
        if (trial.size > bindings.size) {
          for (const [key, value] of trial) bindings.set(key, value)

          return
        }
      }

      const bare = members.find((member) => member.kind === 'param')

      if (bare) infer(bare, arg)
      break
    }

    case 'class':
      if (arg.kind === 'class' && sameClass(arg.info, param.info) && param.args && arg.args) {
        param.args.forEach((each, i) => infer(each, arg.args![i]!))
      }

      break

    case 'object': {
      // A channel of one direction from any channel: `chan<- T` from a `chan number`.
      if (
        param.instanceOf &&
        arg.kind === 'object' &&
        (arg.instanceOf?.template === param.instanceOf.template ||
          (CHANNELS.has(param.instanceOf.template.name ?? '') &&
            CHANNELS.has(arg.instanceOf?.template.name ?? '')))
      ) {
        param.instanceOf.args.forEach((each, i) => infer(each, arg.instanceOf!.args[i]!))
        break
      }

      // `Iterable<T>` from `number[]` or a `Set<number>`: T is what `for` gives of it.
      const values = param.iterates && iteratedBy(arg)

      if (values) {
        infer(param.iterates!, values)
        break
      }

      // Structurally: `{ value T }` from `{ value number }`. Types refer to themselves, and the
      // methods of generic interfaces give ever new instances (`then` of a promise gives a
      // promise), so only a few levels deep, as in TypeScript.
      if (depth >= MAX_STRUCTURAL_DEPTH) break

      const members =
        arg.kind === 'object'
          ? arg.members
          : arg.kind === 'class'
            ? instanceMembers(arg.info)
            : null

      if (!members) break
      for (const name of memberNames(param.members)) {
        const found = members.get(name)
        const member = found && param.members.get(name)

        if (member) inferTypeParams(member.type, found.type, bindings, depth + 1)
      }

      break
    }

    case 'function':
      if (arg.kind === 'function') {
        param.params.forEach((p, i) => {
          const a = arg.params[i]

          if (a) infer(p, a)
        })
        // A callback without a result gives void: `then(text => { ... })`.
        if (arg.results.length === 0 && param.results.length === 1) infer(param.results[0]!, VOID)
        param.results.forEach((r, i) => {
          const a = arg.results[i]

          if (a) infer(r, a)
        })
      }

      break

    default:
      break
  }
}
