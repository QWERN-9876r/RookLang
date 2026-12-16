import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type * as TS from 'typescript'
import type {
  Entry,
  LibraryGraph,
  PackedLibraryGraph,
  Value,
} from '../src/browser-library/graph.ts'
import {
  memberNames,
  OPAQUE,
  type FunctionType,
  type Member,
} from '../src/compiler/checker/types.ts'
import { TypeConverter } from '../src/project/typescript/convert.ts'
import { LibraryTypes } from '../src/project/typescript/library.ts'
import {
  preferInferredMap,
  projectMember,
  selectedMembers,
  WEB_TYPES,
  WEB_VALUES,
} from './browser-library-scope.ts'

const ts = createRequire(import.meta.url)('typescript') as typeof TS
const target = new URL('../src/browser-library/data.ts', import.meta.url)

class GraphWriter {
  readonly entries: Entry[] = []
  private readonly library: LibraryTypes

  constructor(library: LibraryTypes) {
    this.library = library
  }
  private readonly ids = new WeakMap<object, number>()
  private readonly identical = new Map<string, number>()
  private readonly aliases = new Map<number, number>()

  id(object: object, name = ''): number {
    const item = 'kind' in object && object.kind === 'any' ? OPAQUE : object
    const known = this.ids.get(item)

    if (known !== undefined) return known

    const id = this.entries.length

    this.ids.set(item, id)
    this.entries.push({ fields: [] })

    const entry = this.entry(item, name)

    this.entries[id] = entry
    // Type parameters and classes carry declaration identity. Equal structural members and
    // signature records can share a graph entry, including the many inherited DOM members.
    if ('ctorVisibility' in item || ('kind' in item && item.kind === 'param')) return id

    const key = JSON.stringify(entry)
    const existing = this.identical.get(key)

    if (existing === undefined) this.identical.set(key, id)
    else {
      this.aliases.set(id, existing)
      this.ids.set(item, existing)
    }

    return existing ?? id
  }

  private value(value: unknown, name = ''): Value {
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    )
      return value
    if (typeof value === 'object') return [this.id(value, name)]

    throw new TypeError(`cannot encode ${typeof value} at ${name}`)
  }

  private entry(item: object, hint: string): Entry {
    if (Array.isArray(item)) return { array: item.map((value: unknown) => this.value(value)) }
    if (item instanceof Map) {
      const map = item as Map<string, unknown>
      const keys = [...memberNames(map)]

      return {
        map: (hint === '#events' ? keys : selectedMembers(hint, keys)).flatMap((key) => {
          const original = map.get(key)
          const value =
            original && (hint === 'Document' || hint === 'PromiseConstructor')
              ? projectMember(this.library, hint, key, original as Member)
              : original

          return value === undefined ? [] : [[key, this.value(value, key)]]
        }),
      }
    }

    const generic = 'instanceOf' in item
    const name = 'name' in item && typeof item.name === 'string' ? item.name : hint
    const source = item as Record<string, unknown>
    const keys = generic ? ['kind', 'name', 'instanceOf', 'alias'] : Object.keys(item)
    const fields: [string, Value][] = []

    for (const key of keys) {
      const value =
        key === 'construct' && name === 'MapConstructor'
          ? preferInferredMap(source[key] as FunctionType)
          : source[key]

      if (value !== undefined)
        fields.push([
          key,
          this.value(
            value,
            key === 'eventTypes' ? '#events' : key === 'members' || key === 'statics' ? name : hint,
          ),
        ])
    }

    return generic ? { fields, generic: true } : { fields }
  }
  compact(roots: Omit<LibraryGraph, 'entries'>): LibraryGraph {
    const kept = this.entries.flatMap((entry, id) =>
      this.aliases.has(id) ? [] : [[id, entry] as const],
    )
    const indices = new Map(kept.map(([id], index) => [id, index]))
    const indexOf = (id: number) => indices.get(this.aliases.get(id) ?? id)!
    const update = (value: Value): Value => (Array.isArray(value) ? [indexOf(value[0])] : value)
    const pairs = (items: [string, Value][]): [string, Value][] =>
      items.map(([key, value]) => [key, update(value)])
    const entries = kept.map(([, entry]): Entry => {
      if ('array' in entry) return { array: entry.array.map(update) }
      if ('map' in entry) return { map: pairs(entry.map) }

      return { ...entry, fields: pairs(entry.fields) }
    })
    const names = (table: Record<string, number>) =>
      Object.fromEntries(Object.entries(table).map(([key, value]) => [key, indexOf(value)]))

    return {
      entries,
      values: names(roots.values),
      types: names(roots.types),
      tags: names(roots.tags),
      svg: names(roots.svg),
      events: names(roots.events),
      array: indexOf(roots.array),
    }
  }
}

function pack(graph: LibraryGraph): PackedLibraryGraph {
  const strings = new Map<string, number>()
  const named = (name: string): number => {
    const id = strings.get(name)

    if (id !== undefined) return id

    strings.set(name, strings.size)

    return strings.size - 1
  }
  const token = (value: Value): number | boolean | null | [number] => {
    if (Array.isArray(value)) return -1 - value[0]
    if (typeof value === 'number') return [value]
    if (typeof value === 'string') return named(value)

    return value
  }
  const pairs = (items: [string, Value][]) =>
    items.flatMap(([key, value]) => [named(key), token(value)])
  const entries = graph.entries.map((entry): PackedLibraryGraph['entries'][number] => {
    if ('array' in entry) return [0, ...entry.array.map(token)]
    if ('map' in entry) return [1, ...pairs(entry.map)]

    return [entry.generic ? 3 : 2, ...pairs(entry.fields)]
  })

  return { ...graph, entries, strings: [...strings.keys()] }
}

export function browserLibrarySource(): string {
  const options: TS.CompilerOptions = { target: ts.ScriptTarget.ES2025, types: [], strict: true }
  const program = ts.createProgram([ts.getDefaultLibFilePath(options)], options)
  const library = new LibraryTypes(ts, program, new TypeConverter(ts, program))
  const writer = new GraphWriter(library)
  const collect = (names: Iterable<string>, get: (name: string) => object | undefined) =>
    Object.fromEntries(
      [...new Set(names)].sort().flatMap((name) => {
        const type = get(name)

        return type ? [[name, writer.id(type, name)]] : []
      }),
    )
  const values = collect(WEB_VALUES, (name) => library.value(name))
  const types = collect(WEB_TYPES, (name) => library.type(name))
  const tags = collect(library.names('tag'), (tag) => library.element(tag))
  const svg = collect(library.entryNames('SVGElementTagNameMap'), (tag) =>
    library.element(tag, true),
  )
  const events = collect(library.entryNames('HTMLElementEventMap'), (name) => library.event(name))
  const array = library.arrayTemplate()

  if (!array) throw new Error('TypeScript did not provide Array<T>')

  const graph = writer.compact({ values, types, tags, svg, events, array: writer.id(array) })

  return `// Generated by scripts/browser-library.ts from TypeScript ${ts.version}.\n// prettier-ignore\nexport const DATA: string = ${JSON.stringify(JSON.stringify(pack(graph)))}\n`
}

if (import.meta.main) {
  const source = browserLibrarySource()

  if (process.argv.includes('--check')) {
    if (readFileSync(target, 'utf8') !== source)
      throw new Error('run npm run browser:types to update the generated library')
  } else {
    writeFileSync(target, source)
  }
}
