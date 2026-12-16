import { isMutexShape } from '../analysis/mutex-shape.ts'
import type {
  FlatFields,
  FlatShape,
  SnapshotCall,
  StructSnapshot,
} from '../analysis/struct-snapshots.ts'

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
