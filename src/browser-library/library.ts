import type { Library } from '../compiler/checker/context.ts'
import { instantiate, type ObjectType, type Type } from '../compiler/checker/types.ts'
import { DATA } from './data.ts'
import { readGraph, type PackedLibraryGraph } from './graph.ts'

const primitives = { string: 'String', number: 'Number', bigint: 'BigInt', bool: 'Boolean' }
let library: Library | undefined

/** The browser uses a generated declaration graph. It never loads the TypeScript compiler. */
export function browserLibrary(): Library {
  if (library) return library

  const graph = JSON.parse(DATA) as PackedLibraryGraph
  const at = readGraph(graph)
  const find = (table: Record<string, number>, name: string): Type | undefined =>
    Object.hasOwn(table, name) ? (at(table[name]!) as Type) : undefined
  const type = (name: string) => find(graph.types, name)

  library = {
    value: (name) => find(graph.values, name),
    type,
    primitive: (kind) => type(primitives[kind]),
    array: (element) => instantiate(at(graph.array) as ObjectType, [element]),
    element: (tag, svg) =>
      svg
        ? (find(graph.svg, tag) ?? type('SVGElement'))
        : (find(graph.tags, tag) ?? (tag.includes('-') ? type('HTMLElement') : undefined)),
    event: (name) => find(graph.events, name),
    names: (of) =>
      Object.keys(of === 'type' ? graph.types : of === 'value' ? graph.values : graph.tags),
  }

  return library
}
