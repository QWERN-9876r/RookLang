import type * as ast from '../ast.ts'
import type { MutexShape } from './mutex-shape.ts'
import type { Goroutine, GoroutineFacts } from './goroutines.ts'

export type FlatShape =
  | 'double'
  | 'int'
  | 'int32'
  | 'bool'
  | 'string'
  | MutexShape
  | { fields: FlatFields; factory?: string }
  | { items: FlatShape }

export type FlatFields = [name: string, shape: FlatShape][]

export interface AnonymousWorkerStruct {
  node: ast.StructExpression
  name: string
  captures: string[]
  dependencies: string[]
}

export interface StructSnapshot {
  factory: string
  schemaName?: string
  channel?: true
  anonymous?: AnonymousWorkerStruct
  fields: FlatFields
}

export interface SnapshotCall {
  arguments: (StructSnapshot | null)[]
  result: StructSnapshot | null
}

export interface SnapshotLoop {
  element: StructSnapshot | null
  captures: (StructSnapshot | null)[]
}

function snapshotFactories(type: FlatShape): string[] {
  if (typeof type === 'string') return []
  if ('items' in type) return snapshotFactories(type.items)

  return [
    ...(type.factory ? [type.factory] : []),
    ...type.fields.flatMap(([, field]) => snapshotFactories(field)),
  ]
}

export function snapshotGoroutines(
  targetsByNode: ReadonlyMap<Goroutine, string>,
  facts: GoroutineFacts | undefined,
) {
  const targets = new Map<string, SnapshotCall>()
  const loops = new Map<string, SnapshotLoop>()
  const factories = new Set<string>()
  const anonymous = new Map<ast.StructExpression, AnonymousWorkerStruct>()
  const keep = (entry: StructSnapshot) => {
    factories.add(entry.factory)
    if (entry.anonymous) {
      anonymous.set(entry.anonymous.node, entry.anonymous)
      for (const dependency of entry.anonymous.dependencies) factories.add(dependency)
    }

    for (const [, field] of entry.fields) {
      for (const factory of snapshotFactories(field)) factories.add(factory)
    }
  }

  for (const [node, target] of targetsByNode) {
    if (node.kind === 'ForInStatement') {
      const plan = facts?.snapshotLoops.get(node)

      if (plan) {
        loops.set(target, plan)
        for (const root of [plan.element, ...plan.captures]) {
          if (root) keep(root)
        }
      }

      continue
    }

    const plan = facts?.snapshotCalls.get(node)

    if (!plan) continue
    targets.set(target, plan)
    for (const entry of [...plan.arguments, plan.result]) {
      if (entry) keep(entry)
    }
  }

  return { targets, loops, factories, anonymous }
}
