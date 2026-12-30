import { TYPED_ARRAYS, typedArrayName } from '../../analysis/typed-arrays.ts'
import { ERROR_CLASS } from './classes.ts'
import { nullable } from './constructors.ts'
import type { Type } from './model.ts'
import { isQueue, queueElement } from './queue.ts'
import { isTopic, topicElement } from './topic.ts'

// Types as text, for messages.

/** How deep object types without a name are printed with their members. */
const MAX_OBJECT_DEPTH = 3
/** How many members of an object type without a name are printed: `globalThis` has hundreds. */
const MAX_OBJECT_MEMBERS = 8
/** How long an object type inside another one may be before it is printed as `{ ... }`. */
const MAX_NESTED_LENGTH = 80
let objectDepth = 0

/** `byte[]`: a Uint8Array, of the lib files or the built-in one. */
export function isBytes(type: Type): boolean {
  return typedArrayOf(type) === 'Uint8Array'
}

/** The name of a typed array, `float64[]` or `Float64Array`, or null for other types. */
export function typedArrayOf(type: Type): string | null {
  const name = type.kind === 'object' ? (type.instanceOf?.template.name ?? type.name) : null

  return name !== null && TYPED_ARRAYS.has(name) ? name : null
}

export function typeToString(type: Type): string {
  switch (type.kind) {
    case 'number':
      return type.integer ?? type.kind

    case 'bigint':
    case 'string':
    case 'bool':
    case 'any':
    case 'void':
    case 'null':
    case 'never':
    case 'unknown':
      return type.kind

    case 'opaque':
      return 'unknown'

    case 'code':
      return `Code<${typeToString(type.type)}>`

    case 'array':
      return `${elementToString(type.element)}[]`

    case 'nullable':
      if (type.type === ERROR_CLASS.instance) return 'error'

      return `?${grouped(type.type)}`

    case 'union':
      return type.name ?? type.types.map(typeToString).join(' | ')

    case 'literal':
      return typeof type.value === 'string' ? JSON.stringify(type.value) : String(type.value)

    case 'function': {
      const params = type.params.map((param, i) =>
        typeToString(i < type.required ? param : nullable(param)),
      )

      if (type.rest) params.push(`...${typeToString(type.rest)}`)

      return `func(${type.iterator ? 'yield ' : ''}${params.join(', ')})${resultsToString(type.results)}`
    }

    // A property that may be left out is printed as nullable, as it is written in the type.
    case 'component': {
      const params = type.params.map(
        (param) =>
          `${param.name} ${typeToString(param.optional && param.name !== 'children' ? nullable(param.type) : param.type)}`,
      )

      return `comp(${params.join(', ')})${type.result ? ` ${typeToString(type.result)}` : ''}`
    }

    case 'object': {
      const typed = typedArrayOf(type)

      if (typed !== null) return typedArrayName(typed)

      // `chan T`, `chan<- T` and `<-chan T` are written with spaces, not as type arguments.
      if (
        type.instanceOf &&
        (type.name === 'chan' || type.name === 'chan<-' || type.name === '<-chan')
      ) {
        return `${type.name} ${typeToString(type.instanceOf.args[0]!)}`
      }

      // `queue (string | number)`: the parentheses that the type is written with.
      if (isQueue(type) || isTopic(type)) {
        const element = isQueue(type) ? queueElement(type) : topicElement(type)
        const text = typeToString(element)

        return `${type.name} ${element.kind === 'union' && !element.name ? `(${text})` : text}`
      }

      if (type.instanceOf && type.name !== null) {
        return `${type.name}<${type.instanceOf.args.map(typeToString).join(', ')}>`
      }

      if (type.name !== null) return type.name
      // Types from a `.d.ts` may contain themselves without a name.
      if (objectDepth >= MAX_OBJECT_DEPTH) return '{ ... }'
      objectDepth++
      try {
        const finiteKeys = new Set(type.finiteIndex?.keys ?? [])
        const visibleMembers = [...type.members].filter(([name]) => !finiteKeys.has(name))
        const members = visibleMembers
          .slice(0, MAX_OBJECT_MEMBERS)
          .map(([name, member]) => `${name} ${typeToString(member.type)}`)

        if (visibleMembers.length > MAX_OBJECT_MEMBERS) members.push('...')
        if (type.numberIndex) members.unshift(`[number]: ${typeToString(type.numberIndex)}`)
        if (type.index) members.unshift(`[string]: ${typeToString(type.index)}`)
        if (type.finiteIndex) {
          members.unshift(
            `[${typeToString(type.finiteIndex.key)}]: ${typeToString(type.finiteIndex.type)}`,
          )
        }

        if (members.length === 0 && type.call && !type.construct) return typeToString(type.call)

        const text = members.length === 0 ? '{}' : `{ ${members.join('; ')} }`

        // A long type inside another one, as the chains of Vitest, would fill the screen.
        return objectDepth > 1 && text.length > MAX_NESTED_LENGTH ? '{ ... }' : text
      } finally {
        objectDepth--
      }
    }

    case 'class':
      return type.args
        ? `${type.info.name}<${type.args.map(typeToString).join(', ')}>`
        : type.info.name

    case 'classValue':
      return `class ${type.info.name}`

    case 'tuple':
      return `(${type.types.map(typeToString).join(', ')})`

    case 'param':
      return type.name
  }
}

/**
 * The type of the elements before `[]`. A type written with a word or a sign before it needs
 * parentheses, since `[]` belongs to what follows the sign: `?string[]` is an array or null, and
 * `(?string)[]` an array of nullable strings.
 */
export function elementToString(type: Type): string {
  const text = typeToString(type)

  return /^(\?|func\(|comp\(|chan |chan<- |<-chan |queue |topic )/.test(text)
    ? `(${text})`
    : grouped(type)
}

/** A union without a name needs parentheses after `?` and before `[]`: `(string | number)[]`. */
function grouped(type: Type): string {
  const text = typeToString(type)

  return type.kind === 'union' && type.name === undefined ? `(${text})` : text
}

export function resultsToString(results: readonly Type[]): string {
  if (results.length === 0) return ''
  if (results.length === 1) return ` ${typeToString(results[0]!)}`

  return ` (${results.map(typeToString).join(', ')})`
}
