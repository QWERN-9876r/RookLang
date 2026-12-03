// FlatBuffers tables with scalars, UTF-8 strings, and vectors. Write targets
// after their references so unsigned offsets can point forwards.
import { $$rookTypeError, $$rookRangeError } from './errors.js'
import { $$checkInteger } from './integers.js'
import { $$isMutexShape, $$mutexFromShape } from './mutex.js'

const $$flatSCALARS = {
  double: [8, 'Float64'],
  int: [8, 'BigInt64'],
  int32: [4, 'Int32'],
  bool: [1, 'Uint8'],
}

export function $$flatScalar(shape) {
  return typeof shape === 'string' && shape !== 'string' ? $$flatSCALARS[shape] : null
}

export function $$flatSizeOf(shape) {
  return $$flatScalar(shape)?.[0] ?? 4
}

function $$flatAlign(value, alignment) {
  return Math.ceil(value / alignment) * alignment
}

// Plain field lists are also accepted, including those emitted by older compilers.
function $$tableLayout(fields) {
  let size = 4
  let alignment = 4
  const slots = []

  for (const [, shape] of fields) {
    if ($$isMutexShape(shape)) continue

    const width = $$flatSizeOf(shape)

    size = $$flatAlign(size, width)
    slots.push(size)
    size += width
    alignment = Math.max(alignment, width)
  }

  return { size, alignment, slots }
}

const $$flatEncoder = new globalThis.TextEncoder()

function $$utf8Length(value) {
  let length = 0

  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i)

    if (unit < 0x80) length++
    else if (unit < 0x800) length += 2
    else if (unit >= 0xd800 && unit <= 0xdbff) {
      // The caller has already checked that every lead surrogate has a trail.
      length += 4
      i++
    } else length += 3
  }

  return length
}

class $$flatWriter {
  bytes = new Uint8Array(256)
  view = new DataView(this.bytes.buffer)
  end = 4

  reserve(size, alignment, prefix = 0) {
    const start = $$flatAlign(this.end + prefix, alignment) - prefix
    const end = start + size

    if (end >= 0x80000000) throw new $$rookRangeError('FlatBuffer exceeds the maximum size')
    if (end > this.bytes.length) {
      const bytes = new Uint8Array(Math.min(0x7fffffff, Math.max(end, this.bytes.length * 2)))

      bytes.set(this.bytes)
      this.bytes = bytes
      this.view = new DataView(bytes.buffer)
    }

    this.bytes.fill(0, this.end, end)
    this.end = end

    return start
  }

  write(at, shape, value) {
    const format = $$flatScalar(shape)

    if (format) {
      const data =
        shape === 'int'
          ? BigInt($$checkInteger(value, shape))
          : shape === 'int32'
            ? $$checkInteger(value, shape)
            : value

      this.view[`set${format[1]}`](at, data, true)

      return
    }

    const to =
      shape === 'string'
        ? this.string(value)
        : 'items' in shape
          ? this.vector(shape.items, value)
          : this.table(shape.fields, value)

    this.view.setUint32(at, to - at, true)
  }

  table(fields, value) {
    const { size, alignment, slots } = fields.table ?? $$tableLayout(fields)
    const header = 4 + 2 * slots.length

    if (header > 0xffff || size > 0xffff)
      throw new $$rookRangeError('FlatBuffer table exceeds the maximum size')

    const vtable = this.reserve(header, 2)
    const table = this.reserve(size, alignment)

    this.view.setInt32(table, table - vtable, true)
    this.view.setUint16(vtable, header, true)
    this.view.setUint16(vtable + 2, size, true)

    let slot = 0

    for (const [name, shape] of fields) {
      if ($$isMutexShape(shape)) continue

      const offset = slots[slot]

      this.view.setUint16(vtable + 4 + 2 * slot, offset, true)
      this.write(table + offset, shape, value[name])
      slot++
    }

    return table
  }

  string(value) {
    if (typeof value !== 'string' || !value.isWellFormed()) {
      throw new $$rookTypeError('FlatBuffer strings require well-formed Unicode')
    }

    const length = $$utf8Length(value)
    const at = this.reserve(5 + length, 4)

    this.view.setUint32(at, length, true)
    $$flatEncoder.encodeInto(value, this.bytes.subarray(at + 4, at + 4 + length))

    return at
  }

  vector(shape, values) {
    const width = $$flatSizeOf(shape)
    const at = this.reserve(4 + values.length * width, Math.max(4, width), 4)

    this.view.setUint32(at, values.length, true)
    // The element type is already known for a number[] vector.
    if (shape === 'double') {
      for (let i = 0; i < values.length; i++) this.view.setFloat64(at + 4 + i * 8, values[i], true)
    } else {
      for (let i = 0; i < values.length; i++) this.write(at + 4 + i * width, shape, values[i])
    }

    return at
  }
}

export class $$flatReader {
  constructor(bytes) {
    this.bytes = bytes
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }

  at(offset) {
    return offset + this.view.getUint32(offset, true)
  }

  read(at, shape) {
    const format = $$flatScalar(shape)

    if (format) {
      const value = this.view[`get${format[1]}`](at, true)

      return shape === 'bool'
        ? value !== 0
        : shape === 'int'
          ? $$checkInteger(Number(value), shape)
          : value
    }

    const to = this.at(at)

    if (shape === 'string') {
      const end = to + 4 + this.view.getUint32(to, true)

      if (end >= this.bytes.length || this.bytes[end] !== 0)
        throw new $$rookRangeError('invalid FlatBuffer string')

      const bytes = this.bytes.subarray(to + 4, end)
      // Some browser decoders reject shared input, even when it cannot grow.
      const shared =
        typeof SharedArrayBuffer === 'function' && bytes.buffer instanceof SharedArrayBuffer
      const input = shared ? bytes.slice() : bytes

      return new globalThis.TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input)
    }

    if ('items' in shape) {
      const length = this.view.getUint32(to, true)
      const width = $$flatSizeOf(shape.items)

      if (to + 4 + length * width > this.bytes.length)
        throw new $$rookRangeError('invalid FlatBuffer vector')
      if (shape.items === 'double') {
        const values = new Array(length)

        for (let i = 0; i < length; i++) values[i] = this.view.getFloat64(to + 4 + i * 8, true)

        return values
      }

      return Array.from({ length }, (_, i) => this.read(to + 4 + i * width, shape.items))
    }

    const data = this.table(to, shape.fields)

    return shape.factory ? $$flatRestore(data, shape.fields, shape.factory) : data
  }

  table(table, fields) {
    const vtable = table - this.view.getInt32(table, true)
    const size = this.view.getUint16(vtable, true)

    return Object.fromEntries(
      fields
        .filter(([, shape]) => !$$isMutexShape(shape))
        .flatMap(([name, shape], i) => {
          const slot = 4 + 2 * i
          const offset = slot < size ? this.view.getUint16(vtable + slot, true) : 0

          if (offset) return [[name, this.read(table + offset, shape)]]
          if ($$flatScalar(shape)) return [[name, shape === 'bool' ? false : 0]]

          return []
        }),
    )
  }
}

// Keep one scratch writer per thread. Reentrant packing gets its own writer.
let $$flatScratch = null
const $$flatScratchLimit = 1024 * 1024

export function $$withPackedStruct(value, fields, publish) {
  const writer = $$flatScratch ?? new $$flatWriter()

  $$flatScratch = null
  try {
    writer.end = 4

    const root = writer.table(fields, value)

    writer.view.setUint32(0, root, true)

    return publish(writer.bytes.subarray(0, writer.end))
  } finally {
    if (writer.bytes.length <= $$flatScratchLimit) $$flatScratch = writer
  }
}

export function $$flatRestore(data, fields, make) {
  const value = Object.create(make.prototype)

  for (const [name, shape] of fields) {
    Object.defineProperty(value, name, {
      value: $$isMutexShape(shape) ? $$mutexFromShape(shape) : data[name],
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }

  return value
}

export function $$flatReadRoot(bytes, fields) {
  const reader = new $$flatReader(bytes)

  return reader.table(reader.at(0), fields)
}
