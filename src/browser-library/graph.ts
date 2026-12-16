import {
  bindParams,
  LazyMap,
  memberNames,
  substitute,
  type FunctionType,
  type ObjectType,
} from '../compiler/checker/types.ts'

/** References are single-element arrays. Plain arrays and maps have their own graph entries. */
export type Value = string | number | boolean | null | [number]
export type Entry =
  { array: Value[] } | { map: [string, Value][] } | { fields: [string, Value][]; generic?: true }

export interface LibraryGraph {
  entries: Entry[]
  values: Record<string, number>
  types: Record<string, number>
  tags: Record<string, number>
  svg: Record<string, number>
  events: Record<string, number>
  array: number
}

// Field names and string values share a table. A negative integer points to a graph
// entry, a non-negative integer points to a string, and [number] is a literal number.
type Token = number | boolean | null | [number]
type PackedEntry = [kind: 0 | 1 | 2 | 3, ...Token[]]

export interface PackedLibraryGraph extends Omit<LibraryGraph, 'entries'> {
  entries: PackedEntry[]
  strings: string[]
}

/** Restore identity and cycles. Generic members are substituted on demand, as in the Node library. */
export function readGraph({ entries, strings }: PackedLibraryGraph): (id: number) => unknown {
  const restored = new Map<number, unknown>()
  const read = (value: Token): unknown => {
    if (Array.isArray(value)) return value[0]
    if (typeof value !== 'number') return value

    return value < 0 ? at(-1 - value) : strings[value]
  }
  const at = (id: number): unknown => {
    if (restored.has(id)) return restored.get(id)

    const entry = entries[id]!
    const kind = entry[0]

    if (kind === 0) {
      const items: unknown[] = []

      restored.set(id, items)
      for (let i = 1; i < entry.length; i++) items.push(read(entry[i]!))

      return items
    }

    if (kind === 1) {
      const keys = new Map<string, Token>()

      for (let i = 1; i < entry.length; i += 2)
        keys.set(strings[entry[i] as number]!, entry[i + 1]!)

      const map = new LazyMap<unknown>(
        () => keys.keys(),
        (name) => read(keys.get(name)!),
      )

      restored.set(id, map)

      return map
    }

    const object: Record<string, unknown> = {}

    restored.set(id, object)
    for (let i = 1; i < entry.length; i += 2) {
      const name = strings[entry[i] as number]!
      const value = entry[i + 1]!

      Object.defineProperty(object, name, {
        enumerable: true,
        configurable: true,
        get() {
          const resolved = read(value)

          Object.defineProperty(object, name, { value: resolved, writable: true })

          return resolved
        },
      })
    }

    if (kind === 3) restoreGeneric(object as unknown as ObjectType)

    return object
  }

  return at
}

function restoreGeneric(object: ObjectType): void {
  const { template, args } = object.instanceOf!
  const params = bindParams(template.typeParams ?? [], args)

  object.members = new LazyMap(
    () => memberNames(template.members),
    (name) => {
      const member = template.members.get(name)

      return member && { ...member, type: substitute(member.type, params) }
    },
  )
  Object.defineProperty(object, 'call', {
    enumerable: true,
    get: () => template.call && (substitute(template.call, params) as FunctionType),
  })
  for (const key of ['construct', 'index', 'numberIndex', 'iterates', 'asyncIterates'] as const) {
    Object.defineProperty(object, key, {
      enumerable: true,
      get: () => template[key] && substitute(template[key], params),
    })
  }
}
