import type * as ast from './ast.ts'
import { isMutexShape, type MutexShape } from './checker/mutex.ts'
import { goTarget, goroutines } from './goroutines.ts'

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

export const snapshotCalls = new WeakMap<ast.GoExpression, SnapshotCall>()
export const snapshotLoops = new WeakMap<ast.ForInStatement, SnapshotLoop>()

/** Restore functions are local bindings. They never go into the FlatBuffer. */
export function snapshotFields(fields: FlatFields, name: (factory: string) => string): string {
  const shape = (type: FlatShape): string => {
    if (typeof type === 'string') return JSON.stringify(type)
    if ('items' in type) return `{ items: ${shape(type.items)} }`
    if (!type.factory) return `{ fields: ${snapshotFields(type.fields, name)} }`

    return `{ fields: ${snapshotFields(type.fields, name)}, factory: ${name(type.factory)} }`
  }

  const slots: number[] = []
  let size = 4
  let alignment = 4
  const entries: string[] = []

  for (const [field, type] of fields) {
    const entry = `${JSON.stringify(field)}, ${shape(type)}`

    if (isMutexShape(type)) {
      entries.push(`[${entry}]`)
      continue
    }

    const width = type === 'double' || type === 'int' ? 8 : type === 'bool' ? 1 : 4

    size = Math.ceil(size / width) * width
    entries.push(`[${entry}, ${4 + 2 * slots.length}]`)
    slots.push(size)
    size += width
    alignment = Math.max(alignment, width)
  }

  return `$$flatLayout([${entries.join(', ')}], ${size}, ${alignment}, ${JSON.stringify(slots)})`
}

export function snapshotLayout(entry: StructSnapshot, name: (factory: string) => string): string {
  const fields = snapshotFields(entry.fields, name)

  return entry.channel ? `{ channel: [${fields}, ${name(entry.factory)}] }` : fields
}

export function snapshotTarget(
  target: string,
  plan: SnapshotCall,
  name: (factory: string) => string,
): string {
  const args = plan.arguments.map((entry) =>
    entry ? `[${snapshotLayout(entry, name)}, ${name(entry.factory)}]` : 'null',
  )
  const result = plan.result ? snapshotLayout(plan.result, name) : 'null'

  return `$$structTarget(${target}, [${args.join(', ')}], ${result})`
}

function snapshotFactories(type: FlatShape): string[] {
  if (typeof type === 'string') return []
  if ('items' in type) return snapshotFactories(type.items)

  return [
    ...(type.factory ? [type.factory] : []),
    ...type.fields.flatMap(([, field]) => snapshotFactories(field)),
  ]
}

export function snapshotGoroutines(program: ast.Program) {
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

  for (const node of goroutines(program)) {
    const target = goTarget(program, node)

    if (target === null) continue
    if (node.kind === 'ForInStatement') {
      const plan = snapshotLoops.get(node)

      if (plan) {
        loops.set(target, plan)
        for (const root of [plan.element, ...plan.captures]) {
          if (root) keep(root)
        }
      }

      continue
    }

    const plan = snapshotCalls.get(node)

    if (!plan) continue
    targets.set(target, plan)
    for (const entry of [...plan.arguments, plan.result]) {
      if (entry) keep(entry)
    }
  }

  return { targets, loops, factories, anonymous }
}
