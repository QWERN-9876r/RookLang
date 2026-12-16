import { isQueue, memberNames, queueElement, typeToString, type Type } from './types.ts'

// What can go to a worker and back: a worker gets a copy of each value (the structured clone of
// postMessage), and a copy has the data of a value but not its methods. What goes to another tab
// through a topic is a copy as well, and it cannot hold a channel.

/** Buffers and their views: copied whole, or moved by `transfer(x)` (channels.ts). */
export const BUFFERS: readonly string[] = [
  'ArrayBuffer',
  'DataView',
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
]

/** Built-in types whose copies are whole: their type arguments are checked, not their members. */
const COPIED = new Set([
  // A channel is copied as its id: what goes through it is copied too.
  'chan',
  'chan<-',
  '<-chan',
  // A topic is copied as its name, and the other thread listens to it on its own.
  'topic',
  'Map',
  'Set',
  'Date',
  'RegExp',
  // Its copy shares the memory: typed arrays from the lib files may have one.
  'SharedArrayBuffer',
  'Blob',
  'File',
  'ImageData',
  ...BUFFERS,
])

/** Why a value of the type cannot be copied to a worker, or null if it can. */
export function notCopied(type: Type, seen = new Set<Type>(), tab = false): string | null {
  if (seen.has(type)) return null
  seen.add(type)

  const inner = (types: readonly Type[]) => {
    for (const each of types) {
      const reason = notCopied(each, seen, tab)

      if (reason !== null) return reason
    }

    return null
  }

  switch (type.kind) {
    case 'nullable':
      return inner([type.type])

    case 'array':
      return inner([type.element])

    case 'tuple':
    case 'union':
      return inner(type.types)

    case 'function':
      return 'a function cannot be copied'

    case 'component':
      return 'a component cannot be copied'

    case 'classValue':
      return `the class ${type.info.name} cannot be copied`

    // A data class goes with its class (runtime/classes.js), but not to another tab, which may not
    // have it.
    case 'class':
      if (type.info.name === 'Error') return null
      if (type.info.struct)
        return `cross-thread transfer of struct ${type.info.name} requires a codec`
      if (type.info.data === true) {
        return tab
          ? `${typeToString(type)} cannot go to another tab, which may not have its class: send an object of an interface`
          : inner(type.args ?? [])
      }

      return type.info.data === false && !tab
        ? `a copy of ${typeToString(type)} would lose its class and methods: mark it to keep them, e.g. data class ${type.info.name}`
        : `a copy of ${typeToString(type)} would lose its class and methods`

    case 'object': {
      // A queue goes as its values, and the other thread makes a queue of them (src/runtime/threads.js).
      if (isQueue(type)) return inner([queueElement(type)])

      const name = type.instanceOf?.template.name ?? type.name

      // The id of a channel means something only to the workers of the tab that made it.
      if (tab && (name === 'chan' || name === 'chan<-' || name === '<-chan')) {
        return `${typeToString(type)} cannot go to another tab: a channel works only within one`
      }

      if (name !== null && COPIED.has(name)) return inner(type.instanceOf?.args ?? [])
      if (type.call || type.construct)
        return `${typeToString(type)} is a function and cannot be copied`

      const members = [...memberNames(type.members)].flatMap((name) => type.members.get(name) ?? [])

      if (members.some((member) => member.method)) {
        return `a copy of ${typeToString(type)} would lose its methods`
      }

      return inner(members.map((member) => member.type))
    }

    default:
      return null
  }
}

/** Why a value of the type cannot go to another tab through a topic, or null if it can. */
export function notBroadcast(type: Type): string | null {
  return notCopied(type, new Set(), true)
}
