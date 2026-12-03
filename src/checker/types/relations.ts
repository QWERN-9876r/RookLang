import { inIntegerRange } from '../integers.ts'
import { mutexShape } from '../mutex.ts'
import { instanceMembers, isSubclass, publicMembers } from './classes.ts'
import { isNullable, literalBase, nonNull, union } from './constructors.ts'
import {
  UNKNOWN,
  VOID,
  type ComponentType,
  type FunctionType,
  type Member,
  type Type,
} from './model.ts'
import { indexAssignable, iterableAssignable, numberIndexAssignable } from './iterables.ts'
import { typedArrayOf, typeToString } from './printing.ts'
import { isQueue, queueElement } from './queue.ts'
import { isTopic, topicElement } from './topic.ts'

// Relations between types: assignability, comparison, equality, common types.

/** Whether a value of type `source` can be used where `target` is expected. */
export function isAssignable(source: Type, target: Type): boolean {
  return assignable(source, target, [])
}

export function assignable(source: Type, target: Type, assuming: [Type, Type][]): boolean {
  if (source === target) return true
  if (source.kind === 'any' || source.kind === 'unknown' || source.kind === 'never') return true
  if (target.kind === 'any' || target.kind === 'unknown' || target.kind === 'opaque') return true

  if (target.kind === 'nullable') {
    if (source.kind === 'null') return true

    return assignable(nonNull(source), target.type, assuming)
  }

  if (source.kind === 'nullable' || source.kind === 'null') return false

  // A union can be used where each of its members can; a union accepts what one member accepts.
  if (source.kind === 'union')
    return source.types.every((type) => assignable(type, target, assuming))
  if (target.kind === 'union')
    return target.types.some((type) => assignable(source, type, assuming))
  if (target.kind === 'literal') return source.kind === 'literal' && source.value === target.value
  if (source.kind === 'literal') {
    return target.kind === 'number' && target.integer
      ? inIntegerRange(source.value, target.integer)
      : assignable(literalBase(source), target, assuming)
  }

  // Recursive types (e.g. `next ?Node`): assume the pair matches while checking it.
  if (assuming.some(([s, t]) => s === source && t === target)) return true

  const nested: [Type, Type][] = [...assuming, [source, target]]

  // Inside a generic function, `T Shape` can be used as a `Shape`.
  if (source.kind === 'param' && source !== target) {
    return source.constraint ? assignable(source.constraint, target, nested) : false
  }

  switch (target.kind) {
    case 'number':
      return (
        source.kind === 'number' &&
        (!target.integer || (!!source.integer && target.integer === 'int'))
      )

    case 'bigint':
    case 'string':
    case 'bool':
    case 'void':
      return source.kind === target.kind

    case 'null':
    case 'never':
    case 'param':
      return false

    case 'array':
      return source.kind === 'array' && assignable(source.element, target.element, nested)

    case 'tuple':
      return (
        source.kind === 'tuple' &&
        source.types.length === target.types.length &&
        source.types.every((type, i) => assignable(type, target.types[i]!, nested))
      )

    case 'function':
      return source.kind === 'function' && functionAssignable(source, target, nested)

    case 'component':
      return source.kind === 'component' && componentAssignable(source, target, nested)

    case 'classValue':
      return source.kind === 'classValue' && isSubclass(source.info, target.info)

    case 'class': {
      if (source.kind === 'class' && source.info === target.info && target.args) {
        return (source.args ?? []).every((arg, i) => assignable(arg, target.args![i]!, nested))
      }

      if (source.kind === 'class' && isSubclass(source.info, target.info)) return true

      // Private and protected members make a class nominal, as in TypeScript.
      const members = instanceMembers(target.info)

      if ([...members.values()].some((member) => member.visibility !== 'public')) return false

      return missingMember(source, members, nested) === null
    }

    case 'object': {
      if (mutexShape(target)) return false
      if (target.store && (source.kind !== 'object' || source.store !== target.store)) return false

      // Only a queue is a queue, as only an array is an array, and its values are checked as theirs.
      if (isQueue(target)) {
        return isQueue(source) && assignable(queueElement(source), queueElement(target), nested)
      }

      // A topic both sends and receives, so its values are the same both ways, as a channel's;
      // `topic any` is any topic, for `close(t)`.
      if (isTopic(target)) {
        const element = topicElement(target)

        return (
          isTopic(source) &&
          (element.kind === 'any' ||
            (assignable(topicElement(source), element, nested) &&
              assignable(element, topicElement(source), nested)))
        )
      }

      // A channel both takes and gives values, so `chan number` is not a `chan ?number`, as in Go;
      // `chan any` is any channel, for `close(ch)`. A `chan T` is also a channel of one
      // direction, `chan<- T` or `<-chan T`, but not the other way round.
      const direction = target.instanceOf
        ? CHAN_NAMES.get(target.instanceOf.template.name ?? '')
        : undefined

      if (target.instanceOf && direction !== undefined) {
        const element = target.instanceOf.args[0]!
        const from =
          source.kind === 'object' && source.instanceOf
            ? CHAN_NAMES.get(source.instanceOf.template.name ?? '')
            : undefined

        return (
          source.kind === 'object' &&
          from !== undefined &&
          (from === direction || from === 'both' || element.kind === 'any') &&
          (element.kind === 'any' ||
            (assignable(source.instanceOf!.args[0]!, element, nested) &&
              assignable(element, source.instanceOf!.args[0]!, nested)))
        )
      }

      // A callable interface from a `.d.ts`: `interface Listener { (event: Event): void }`.
      if (target.call) {
        const call =
          source.kind === 'function' ? source : source.kind === 'object' ? source.call : null

        if (!call || !functionAssignable(call, target.call, nested)) return false
        if (source.kind === 'function') return target.members.size === 0
      }

      // `Iterable<T>`: what `for` gives of the value fits.
      const iterable = target.iterates && iterableAssignable(source, target, nested)

      if (iterable !== undefined && iterable !== null) return iterable
      if (target.index && !indexAssignable(source, target.index, nested)) return false
      if (target.numberIndex && !numberIndexAssignable(source, target.numberIndex, nested)) {
        return false
      }

      return missingMember(source, target.members, nested) === null
    }
  }
}

/** The templates of channel types by name (channel.ts): no other type can have these names. */
const CHAN_NAMES: ReadonlyMap<string, string> = new Map([
  ['chan', 'both'],
  ['chan<-', 'send'],
  ['<-chan', 'receive'],
])

function functionAssignable(source: FunctionType, target: FunctionType, assuming: [Type, Type][]) {
  // An iterator is a JS generator: it does not take the callback that a function of its shape does.
  if (Boolean(source.iterator) !== Boolean(target.iterator)) return false
  if (source.typeParams.length > 0 || target.typeParams.length > 0) return true
  // A function may ignore parameters it is given, but not require more than it gets.
  if (source.required > target.params.length && target.rest === null) return false

  const shared = Math.min(source.params.length, target.params.length)

  for (let i = 0; i < shared; i++) {
    if (!assignable(target.params[i]!, source.params[i]!, assuming)) return false
  }

  // A callback that returns something can be used where nothing is expected.
  if (target.results.length === 0) return true
  // And one that returns nothing where `void` may be returned, as `TResult | PromiseLike<TResult>`
  // of `then` once TResult is void.
  if (source.results.length === 0 && target.results.length === 1) {
    return assignable(VOID, target.results[0]!, assuming)
  }

  return (
    source.results.length === target.results.length &&
    source.results.every((type, i) => assignable(type, target.results[i]!, assuming))
  )
}

/**
 * A tag passes the properties of `target` by position, so `source` must have the same names in
 * the same order, and may have more only if they can be left out, or fewer at the end, which it
 * does not take: `comp()` fits `comp(id string)`. A property with a default value takes a
 * nullable one: null gives it the default value.
 */
function componentAssignable(
  source: ComponentType,
  target: ComponentType,
  assuming: [Type, Type][],
): boolean {
  // On the server a component gives a value, which must be what the type says.
  if (target.result && source.result && !assignable(source.result, target.result, assuming)) {
    return false
  }

  return (
    source.params.every((param, i) => i < target.params.length || param.optional) &&
    target.params.every((expected, i) => {
      const param = source.params[i]

      if (!param) return true
      if (param.name !== expected.name || (expected.optional && !param.optional)) {
        return false
      }

      return (
        assignable(expected.type, param.type, assuming) ||
        (param.optional && assignable(nonNull(expected.type), param.type, assuming))
      )
    })
  )
}

/**
 * The first member of `members` that `source` lacks or has with an incompatible type, or `null`
 * if there is none. Properties with a nullable type may be missing.
 */
function missingMember(
  source: Type,
  members: Map<string, Member>,
  assuming: [Type, Type][],
): { name: string; found: Type | null; expected: Type } | null {
  const own = publicMembers(source)

  if (own === null) return { name: '', found: null, expected: UNKNOWN }
  for (const [name, member] of members) {
    const found = own.get(name)

    if (!found) {
      // `unix?: never` of a `.d.ts` is a field that must be left out, as in the options of Bun.serve.
      if (!member.method && (isNullable(member.type) || member.type.kind === 'void')) continue

      return { name, found: null, expected: member.type }
    }

    if (!assignable(found.type, member.type, assuming)) {
      return { name, found: found.type, expected: member.type }
    }
  }

  return null
}

/** Why `source` is not assignable to an object or class `target`, e.g. `missing field "y"`. */
export function explainMismatch(source: Type, target: Type): string | null {
  // `Stack<number>` and `Stack<string>`: the type arguments already say what differs; only a queue
  // is a queue.
  if (source.kind === 'class' && target.kind === 'class' && source.info === target.info) {
    return null
  }

  if (isQueue(target) || isTopic(target)) return null

  const members =
    target.kind === 'object'
      ? target.members
      : target.kind === 'class'
        ? instanceMembers(target.info)
        : null

  if (members === null || publicMembers(source) === null) return null

  const missing = missingMember(source, members, [])

  if (missing === null) return null
  if (missing.found === null) return `missing "${missing.name}"`

  return `"${missing.name}" is ${typeToString(missing.found)}, not ${typeToString(missing.expected)}`
}

/**
 * Can values of these types be compared with `==`? Literals must be able to be equal:
 * `filter == "activ"` is an error when `filter` is `"all" | "active"`.
 */
export function isComparable(a: Type, b: Type): boolean {
  if (a.kind === 'null' || b.kind === 'null') return true

  const x = nonNull(a)
  const y = nonNull(b)

  if (x.kind === 'union') return x.types.some((type) => isComparable(type, y))
  if (y.kind === 'union') return y.types.some((type) => isComparable(x, type))

  return isAssignable(x, y) || isAssignable(y, x)
}

/** A type that both can be used as, e.g. for array elements: one of them, or their union. */
export function commonType(a: Type, b: Type): Type {
  if (isAssignable(b, a)) return a.kind === 'never' ? b : a
  if (isAssignable(a, b)) return b

  return union([a, b])
}

export function typesEqual(a: Type, b: Type): boolean {
  if (a === b) return true
  if (a.kind === 'array' && b.kind === 'array') return typesEqual(a.element, b.element)
  if (a.kind === 'nullable' && b.kind === 'nullable') return typesEqual(a.type, b.type)
  if (a.kind === 'literal' && b.kind === 'literal') return a.value === b.value
  if (a.kind === 'class' && b.kind === 'class') {
    return (
      a.info === b.info && (a.args ?? []).every((arg, i) => typesEqual(arg, b.args?.[i] ?? arg))
    )
  }

  if (a.kind === 'object' && b.kind === 'object' && a.instanceOf && b.instanceOf) {
    return (
      a.instanceOf.template === b.instanceOf.template &&
      a.instanceOf.args.every((arg, i) => typesEqual(arg, b.instanceOf!.args[i]!))
    )
  }

  if (a.kind === 'component' && b.kind === 'component') {
    return (
      a.params.length === b.params.length &&
      a.params.every((param, i) => {
        const other = b.params[i]!

        return (
          param.name === other.name &&
          param.optional === other.optional &&
          typesEqual(param.type, other.type)
        )
      })
    )
  }

  if (a.kind === 'union' && b.kind === 'union') {
    return (
      a.types.length === b.types.length &&
      a.types.every((type) => b.types.some((other) => typesEqual(type, other)))
    )
  }

  return false
}

/** Types that a variable can have without an initial value: `0`, `""`, `false`, `[]`, `null`. */
export function hasZeroValue(type: Type): boolean {
  if (mutexShape(type) || typedArrayOf(type) !== null) return true

  switch (type.kind) {
    case 'number':
    case 'bigint':
    case 'string':
    case 'bool':
    case 'array':
    case 'nullable':
    case 'null':
    case 'any':
    case 'unknown':
    case 'opaque':
      return true

    // An empty queue, as `[]` is the zero value of an array; Channel.EMPTY and Topic.EMPTY, which
    // are closed.
    case 'object':
      return isQueue(type) || isTopic(type) || CHAN_NAMES.has(type.instanceOf?.template.name ?? '')

    default:
      return false
  }
}
