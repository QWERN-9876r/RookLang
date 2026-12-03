// Resolve paths against the current root offset on every operation. Saved JS views survive
// vector replacement and pool relocation without retaining addresses into retired blocks.
import { $$rookTypeError } from './errors.js'
import { $$flatReader, $$flatScalar, $$flatSizeOf, $$withPackedStruct } from './flatbuffer-codec.js'
import { $$checkInteger } from './integers.js'
import { $$isMutexShape } from './mutex.js'

// Replacement subtrees are reached through a table containing just their forward offset.
const $$replacementTable = { size: 8, alignment: 4, slots: [4] }

function $$namedSlot(fields, name) {
  let slot = 4

  for (const field of fields) {
    if ($$isMutexShape(field[1])) continue
    if (field[0] === name) return [field[1], slot]
    slot += 2
  }

  return [undefined, 0]
}

export function $$flatLocation(bytes, fields, path) {
  const reader = new $$flatReader(bytes)
  let at = 0
  let shape = { fields }

  for (const key of path) {
    if (at === undefined) return { reader, at, shape }
    if (typeof shape === 'string') return { reader, at: undefined, shape }

    const to = reader.at(at)

    if ('items' in shape) {
      const length = reader.view.getUint32(to, true)

      if (key === 'length') return { reader, at: to, shape: 'length' }
      if (!/^(0|[1-9]\d*)$/.test(String(key)) || Number(key) >= length)
        return { reader, at: undefined, shape: shape.items }
      at = to + 4 + Number(key) * $$flatSizeOf(shape.items)
      shape = shape.items
    } else {
      const fields = shape.fields
      const named = typeof key === 'string'
      let slot

      const field = named ? undefined : fields[key.index]

      if (!field || field[0] !== key.name || field[2] !== key.slot) {
        ;[shape, slot] = $$namedSlot(fields, named ? key : key.name)
      } else {
        shape = field[1]
        slot = key.slot
      }

      if (!slot) return { reader, at: undefined, shape: undefined }

      const vtable = to - reader.view.getInt32(to, true)
      const size = reader.view.getUint16(vtable, true)
      const offset = slot < size ? reader.view.getUint16(vtable + slot, true) : 0

      at = offset ? to + offset : undefined
    }
  }

  return { reader, at, shape }
}

export function $$flatReadPath(bytes, fields, path) {
  const { reader, at, shape } = $$flatLocation(bytes, fields, path)

  if (at === undefined) return undefined
  if (shape === 'length') return reader.view.getUint32(at, true)

  return reader.read(at, shape)
}

export function $$flatWritePath(bytes, fields, path, value, append) {
  const location = $$flatLocation(bytes, fields, path)
  const { reader, at, shape } = location
  const format = $$flatScalar(shape)

  if (at !== undefined && format) {
    const checked = shape === 'int' || shape === 'int32' ? $$checkInteger(value, shape) : value

    reader.view[`set${format[1]}`](at, shape === 'int' ? BigInt(checked) : checked, true)

    return
  }

  if (at !== undefined && shape === 'string') {
    if (typeof value !== 'string' || !value.isWellFormed())
      throw new $$rookTypeError('FlatBuffer strings require well-formed Unicode')

    const encoded = new globalThis.TextEncoder().encode(value)
    const to = reader.at(at)
    const length = reader.view.getUint32(to, true)

    if (encoded.length <= length) {
      bytes.set(encoded, to + 4)
      bytes[to + 4 + encoded.length] = 0
      reader.view.setUint32(to, encoded.length, true)

      return
    }
  }

  // Changing a vector's length or adding an element rebuilds only that vector.
  if (at === undefined || shape === 'length') {
    const parent = path.slice(0, -1)
    const target = $$flatLocation(bytes, fields, parent)

    if (target.at === undefined || !target.shape?.items)
      throw new $$rookTypeError('shared structure view no longer has a value')

    const values = target.reader.read(target.at, target.shape)
    const key = path.at(-1)

    Object.defineProperty(values, key, {
      value,
      writable: true,
      enumerable: key !== 'length',
      configurable: key !== 'length',
    })
    $$flatWritePath(bytes, fields, parent, values, append)

    return
  }

  // A fresh subtree uses forward relative offsets. Existing fields and UTF-8 bytes stay put.
  const replacementFields = [['value', shape]]

  replacementFields.table = $$replacementTable
  $$withPackedStruct({ value }, replacementFields, (fragment) => {
    const replacement = $$flatLocation(fragment, replacementFields, ['value'])
    const target = replacement.reader.at(replacement.at)

    append(fragment, at, target)
  })
}
