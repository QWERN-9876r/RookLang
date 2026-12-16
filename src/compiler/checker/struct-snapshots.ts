import type {
  AnonymousWorkerStruct,
  FlatFields,
  FlatShape,
  StructSnapshot,
} from '../analysis/struct-snapshots.ts'
import { elementOf, isChan } from './channel.ts'
import { mutexShape } from './mutex.ts'
import type { Binding } from './context.ts'
import type { ClassInfo, Member, Type } from './types/model.ts'

export const anonymousWorkerStructs = new WeakMap<
  ClassInfo,
  { bindings: Iterable<[string, Binding]>; definition: AnonymousWorkerStruct }
>()

// Field-only literals use the plain object prototype in the receiving thread.
export const fieldOnlyStructs = new WeakMap<ClassInfo, string>()

export function structSnapshot(
  type: Type,
  bindings: Iterable<[string, Binding]>,
): StructSnapshot | null {
  if (!isChan(type)) return namedSnapshot(type, bindings, new Set())

  const element = namedSnapshot(elementOf(type), bindings, new Set())

  return element && { ...element, channel: true }
}

function namedSnapshot(
  type: Type,
  bindings: Iterable<[string, Binding]>,
  path: ReadonlySet<Type | ClassInfo>,
): StructSnapshot | null {
  if (type.kind !== 'class' || !type.info.struct) return null
  if (path.has(type.info)) return null
  if (type.info.anonymousStruct) {
    const worker = anonymousWorkerStructs.get(type.info)
    const anonymous =
      path.size === 0 && worker?.bindings === bindings ? worker.definition : undefined
    const schemaName =
      fieldOnlyStructs.get(type.info) ?? (anonymous && `Anonymous${anonymous.node.start}`)

    if (!schemaName) return null

    const fields = fieldsOf(type.info.members, bindings, new Set([...path, type.info]))

    return fields
      ? {
          factory: anonymous?.name ?? '$$plainStruct',
          schemaName,
          fields,
          ...(anonymous && { anonymous }),
        }
      : null
  }

  for (const [factory, binding] of bindings) {
    if (binding.type?.kind !== 'classValue' || binding.type.info !== type.info) continue

    const fields = fieldsOf(type.info.members, bindings, new Set([...path, type.info]))

    return fields ? { factory, fields } : null
  }

  return null
}

function fieldsOf(
  members: ReadonlyMap<string, Member>,
  bindings: Iterable<[string, Binding]>,
  path: ReadonlySet<Type | ClassInfo>,
): FlatFields | null {
  const fields: FlatFields = []

  for (const [name, member] of members) {
    if (member.method) continue

    const shape = mutexShape(member.type) ?? shapeOf(member.type, bindings, path)

    if (!shape) return null
    fields.push([name, shape])
  }

  return fields
}

function shapeOf(
  type: Type,
  bindings: Iterable<[string, Binding]>,
  path: ReadonlySet<Type | ClassInfo>,
): FlatShape | null {
  if (path.has(type)) return null

  switch (type.kind) {
    case 'number':
      return type.integer ?? 'double'

    case 'bool':
    case 'string':
      return type.kind

    case 'literal':
      return typeof type.value === 'string' ? 'string' : null

    case 'union':
      return type.types.every(
        (member) => member.kind === 'literal' && typeof member.value === 'string',
      )
        ? 'string'
        : null

    case 'array': {
      const items = shapeOf(type.element, bindings, new Set([...path, type]))

      return items && (typeof items === 'string' || !('items' in items)) ? { items } : null
    }

    case 'class':
      return namedSnapshot(type, bindings, path)

    case 'object': {
      if (
        type.call ||
        type.construct ||
        type.index ||
        type.numberIndex ||
        [...type.members.values()].some((member) => member.method || mutexShape(member.type))
      )
        return null

      const fields = fieldsOf(type.members, bindings, new Set([...path, type]))

      return fields && { fields }
    }

    default:
      return null
  }
}
