import { CONTENT } from '../checker/dom.ts'
import { guardedByError } from '../checker/error-results.ts'
import { mutexShape } from '../checker/mutex.ts'
import {
  ERROR_CLASS,
  isQueue,
  isTopic,
  memberNames,
  nullable,
  queueElement,
  type FunctionType,
  type Member,
  type ObjectType,
  type Type,
} from '../checker/types.ts'

// Types of the checker in TypeScript syntax, for declaration files (declarations.ts).

/** A nullable property may be left out of an object: `name?: string | null`. */
export function property(name: string, type: Type): string {
  const optional = type.kind === 'nullable' || type.kind === 'null' ? '?' : ''

  return `${name}${optional}: ${tsType(type)};`
}

/**
 * `(User, error)` → `[User, null] | [null, Error]`: the value is null only together with an error
 * (error-results.ts), and TypeScript narrows such a tuple when it is unpacked into constants.
 */
export function resultType(results: readonly Type[]): string {
  if (results.length === 0) return 'void'
  if (results.length === 1) return tsType(results[0]!)

  const guarded = guardedByError(results)
  const tuple = (types: readonly string[]): string => `[${types.join(', ')}]`
  const types = results.map((result) => tsType(result))

  if (guarded.length === 0) return tuple(types)

  const last = results.length - 1
  const ok = types.map((type, i) => (i === last ? 'null' : type))
  const failed = types.map((type, i) =>
    i === last ? 'Error' : guarded.includes(i) ? 'null' : type,
  )

  return `${tuple(ok)} | ${tuple(failed)}`
}

/**
 * A type in TypeScript syntax. A union keeps the name of its alias, except in the alias itself
 * (`expand`).
 */
export function tsType(type: Type, expand = false): string {
  switch (type.kind) {
    case 'code':
      return tsType(type.type)

    case 'number':
    case 'bigint':
    case 'string':
    case 'any':
    case 'void':
    case 'null':
    case 'never':
    case 'unknown':
      return type.kind

    case 'opaque':
      return 'unknown'

    case 'bool':
      return 'boolean'

    case 'literal':
      return typeof type.value === 'string' ? JSON.stringify(type.value) : String(type.value)

    case 'nullable':
      return `${grouped(type.type)} | null`

    case 'union':
      if (type.name !== undefined && !expand) return type.name

      return type.types.map(grouped).join(' | ')

    case 'array':
      return `${element(type.element)}[]`

    // The results of an async function, in its Promise.
    case 'tuple':
      return resultType(type.types)

    case 'function':
      return functionType(type)

    // The function of the component: it returns the node and a function that sets the properties.
    case 'component': {
      const params = type.params.map(
        (param) => `${param.name}${param.optional ? '?' : ''}: ${tsType(param.type)}`,
      )

      return `(${params.join(', ')}) => [Node, ...unknown[]]`
    }

    case 'object':
      return type.alias !== undefined && !expand ? type.alias : objectType(type)

    case 'class': {
      if (type.info === ERROR_CLASS) return 'Error'
      if (type.alias !== undefined && !expand) return type.alias
      if (type.info.anonymousStruct) {
        const members = new Map(
          [...type.info.members].filter(([, member]) => member.visibility === 'public'),
        )

        return objectType({ kind: 'object', name: null, call: null, members })
      }

      const args = type.args ? `<${type.args.map((arg) => tsType(arg)).join(', ')}>` : ''

      return `${type.info.name}${args}`
    }

    case 'classValue':
      return `typeof ${type.info.name}`

    case 'param':
      return type.name
  }
}

function functionType(type: FunctionType): string {
  if (type.iterator) return `() => ${generatorType(type)}`

  return `(${anonymousParameters(type)}) => ${resultType(type.results)}`
}

/** What calling an iterator gives: a generator of what its `yield` takes, a value or a pair. */
export function generatorType(iterator: FunctionType): string {
  const yieldType = iterator.params[0]
  const taken = yieldType?.kind === 'function' ? yieldType.params : []
  const yielded =
    taken.length === 1 ? tsType(taken[0]!) : `[${taken.map((each) => tsType(each)).join(', ')}]`

  return `Generator<${yielded}, void, unknown>`
}

/** A method of an object type: `name(arg1: number): string`. */
function methodType(name: string, type: FunctionType): string {
  return `${name}(${anonymousParameters(type)}): ${resultType(type.results)};`
}

/** Parameters of a function type, which has no names for them. */
function anonymousParameters(type: FunctionType): string {
  const params = type.params.map(
    (param, i) => `arg${i + 1}${i < type.required ? '' : '?'}: ${tsType(param)}`,
  )

  if (type.rest) params.push(`...rest: ${element(type.rest)}[]`)

  return params.join(', ')
}

function objectType(type: ObjectType): string {
  if (type.name && mutexShape(type)) return objectType({ ...type, name: null })

  // The children of a component are a fragment at runtime.
  if (type === CONTENT) return 'Node'
  // A channel is an object with its id; TypeScript code only passes it on.
  if (type.name === 'chan' || type.name === 'chan<-' || type.name === '<-chan') {
    return `{ readonly $$chan: string }`
  }

  // A topic is an object with its name, and so is it for TypeScript code.
  if (isTopic(type)) return `{ readonly $$topic: string }`

  // A queue is an instance of $$deque of the runtime (src/runtime/queue.js): TypeScript code uses its
  // members.
  if (isQueue(type)) {
    const value = queueElement(type)
    const items = `...items: ${element(value)}[]`
    const end = value.kind === 'nullable' ? tsType(value) : `${grouped(value)} | null`

    return `{ readonly length: number; push(${items}): number; unshift(${items}): number; shift(): ${end}; pop(): ${end}; at(index: number): ${end}; clear(): void; [Symbol.iterator](): Iterator<${tsType(value)}> }`
  }

  if (type.name !== null) {
    const args = type.instanceOf?.args ?? type.typeParams

    return args ? `${type.name}<${args.map((arg) => tsType(arg)).join(', ')}>` : type.name
  }

  const finiteKeys = new Set(type.finiteIndex?.keys ?? [])
  const members = [...memberNames(type.members)]
    .filter((name) => !finiteKeys.has(name))
    .map((name) => {
      const member: Member | undefined = type.members.get(name)

      if (!member) return ''
      if (member.method && member.type.kind === 'function') return methodType(name, member.type)

      return property(name, member.type)
    })

  if (type.call) members.push(methodType('', type.call))
  if (type.index) members.unshift(`[key: string]: ${tsType(type.index)};`)
  if (type.finiteIndex) members.unshift(typeIndexSignature(type.finiteIndex))

  return members.length === 0 ? '{}' : `{ ${members.filter(Boolean).join(' ')} }`
}

/** The TypeScript form of a finite, optional key map. */
export function typeIndexSignature(finiteIndex: NonNullable<ObjectType['finiteIndex']>): string {
  return `[K in ${tsType(finiteIndex.key)}]?: ${tsType(nullable(finiteIndex.type))};`
}

/** Parentheses around unions and functions inside `| null`: `(string | number) | null`. */
function grouped(type: Type): string {
  const text = tsType(type)

  return type.kind === 'function' ||
    type.kind === 'component' ||
    (type.kind === 'union' && type.name === undefined)
    ? `(${text})`
    : text
}

/** An element type before `[]`: `(string | null)[]`. */
function element(type: Type): string {
  const text = tsType(type)

  return type.kind === 'function' ||
    type.kind === 'component' ||
    type.kind === 'nullable' ||
    (type.kind === 'union' && type.name === undefined)
    ? `(${text})`
    : text
}
