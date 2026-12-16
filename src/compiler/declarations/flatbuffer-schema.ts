import { isMutexShape, type MutexShape } from '../analysis/mutex-shape.ts'
import type {
  FlatFields,
  FlatShape,
  SnapshotCall,
  SnapshotLoop,
  StructSnapshot,
} from '../analysis/struct-snapshots.ts'

const SCALARS = {
  double: 'double',
  int: 'long',
  int32: 'int',
  bool: 'bool',
  string: 'string',
} as const

const RESERVED = new Set([
  'array',
  'bool',
  'byte',
  'double',
  'enum',
  'file_extension',
  'file_identifier',
  'float',
  'include',
  'int',
  'long',
  'namespace',
  'native_include',
  'root_type',
  'rpc_service',
  'short',
  'string',
  'struct',
  'table',
  'ubyte',
  'uint',
  'ulong',
  'union',
  'ushort',
])

function uniqueIdentifier(original: string, used: Set<string>): string {
  const cleaned = original.replace(/[^\da-zA-Z_]/gu, (character) => {
    return `_u${character.codePointAt(0)!.toString(16)}_`
  })
  const base = /^[a-zA-Z_]/.test(cleaned) && !RESERVED.has(cleaned) ? cleaned : `rook_${cleaned}`
  let name = base

  for (let suffix = 2; used.has(name); suffix++) name = `${base}_${suffix}`
  used.add(name)

  return name
}

/** The schema describes the payload only. The shared buffer header and mutex state belong to Rook. */
export function flatBufferSchema(root: StructSnapshot): string {
  const names = new Set<string>()
  const rootName = uniqueIdentifier(root.schemaName ?? root.factory, names)
  const tables: string[] = []

  const fieldType = (
    shape: Exclude<FlatShape, MutexShape>,
    parent: string,
    field: string,
  ): string => {
    if (typeof shape === 'string') return SCALARS[shape]
    if ('items' in shape) {
      if (isMutexShape(shape.items)) throw new Error('FlatBuffers cannot store mutex vectors')

      return `[${fieldType(shape.items, parent, field)}]`
    }

    const nested = uniqueIdentifier(`${parent}_${field}`, names)

    table(nested, shape.fields)

    return nested
  }

  function table(name: string, fields: FlatFields) {
    const fieldNames = new Set<string>()
    const lines: string[] = []

    for (const [original, shape] of fields) {
      if (isMutexShape(shape)) continue

      const field = uniqueIdentifier(original, fieldNames)
      const type = fieldType(shape, name, field)
      const comment = field === original ? '' : ` // Rook field: ${original}`

      lines.push(`  ${field}:${type} (id: ${lines.length});${comment}`)
    }

    tables.push([`table ${name} {`, ...lines, '}'].join('\n'))
  }

  table(rootName, root.fields)

  return [
    '// Generated from Rook shared structure fields.',
    ...tables,
    `root_type ${rootName};`,
    '',
  ].join('\n\n')
}

export interface FlatBufferSchema {
  name: string
  code: string
}

export function flatBufferSchemas(
  targets: ReadonlyMap<string, SnapshotCall>,
  loops: ReadonlyMap<string, SnapshotLoop>,
): FlatBufferSchema[] {
  const roots = new Map<string, StructSnapshot>()

  for (const { arguments: args, result } of targets.values()) {
    for (const root of [...args, result]) {
      if (root) roots.set(root.schemaName ?? root.factory, root)
    }
  }

  for (const { element, captures } of loops.values()) {
    for (const root of [element, ...captures]) {
      if (root) roots.set(root.schemaName ?? root.factory, root)
    }
  }

  // The files may be written on a case-insensitive filesystem.
  const paths = new Set<string>()

  return [...roots.values()].map((root) => ({
    name: uniqueIdentifier((root.schemaName ?? root.factory).toLowerCase(), paths),
    code: flatBufferSchema(root),
  }))
}
