import { expect, it, vi } from 'vitest'
import type { FlatFields } from '../src/compiler/analysis/struct-snapshots.ts'

type Pack = (
  this: void,
  value: unknown,
  fields: FlatFields,
  publish: (bytes: Uint8Array) => unknown,
) => unknown
type Read = (this: void, bytes: Uint8Array, fields: FlatFields) => unknown

const shared = '../src/runtime/shared-struct.js'
const codecPath = '../src/runtime/flatbuffer-codec.js'
const { $$shareStruct } = (await import(shared)) as {
  $$shareStruct(
    this: void,
    value: unknown,
    fields: FlatFields,
    codec: { pack: Pack; read: Read },
  ): { buffer: SharedArrayBuffer }
}
const { $$withPackedStruct, $$flatReadRoot } = (await import(codecPath)) as {
  $$withPackedStruct: Pack
  $$flatReadRoot: Read
}

it('reads scalar slots and vector lengths without decoding unrelated UTF-8 data', () => {
  const fields: FlatFields = [
    ['n', 'double'],
    ['text', 'string'],
    ['values', { items: 'double' }],
  ]
  const value = { n: 1, text: 'metadata'.repeat(10000), values: [1, 2, 3] }
  const pack = vi.fn($$withPackedStruct)
  const handle = $$shareStruct(value, fields, { pack, read: $$flatReadRoot })
  const length = new Int32Array(handle.buffer)[1]
  const decode = vi.spyOn(globalThis.TextDecoder.prototype, 'decode')

  try {
    expect(value.values.length).toBe(3)
    expect(value.n).toBe(1)
    value.n = 4
    value.values[1] = 9
    expect(value.values[1]).toBe(9)
    expect(value.n).toBe(4)
    expect(decode).not.toHaveBeenCalled()
    expect(pack).toHaveBeenCalledTimes(1)
    expect(new Int32Array(handle.buffer)[1]).toBe(length)
  } finally {
    decode.mockRestore()
  }
})

it('preserves saved views through subtree replacement, compaction and relocation', () => {
  const fields: FlatFields = [
    ['n', 'int32'],
    ['text', 'string'],
    ['values', { items: { fields: [['x', 'double']] } }],
  ]
  const value = { n: 1, text: 'a', values: [{ x: 2 }] }

  $$shareStruct(value, fields, { pack: $$withPackedStruct, read: $$flatReadRoot })

  const array = value.values
  const nested = array[0]!

  for (let i = 0; i < 80; i++) {
    value.text = '漢😀'.repeat(1000 + i)
    value.values = [{ x: i }, { x: i + 1 }]
    expect(nested.x).toBe(i)
    expect(array.length).toBe(2)
    array.push({ x: i + 2 })
    expect(array[2]!.x).toBe(i + 2)
    array.length = 1
    expect(array.length).toBe(1)
    expect(value.text).toBe('漢😀'.repeat(1000 + i))
    expect(value.n).toBe(1)
  }

  expect(() => {
    value.n = 2147483648
  }).toThrow(RangeError)
  expect(value.n).toBe(1)
  expect(() => {
    value.text = '\ud800'
  }).toThrow(TypeError)
  expect(value.text).toBe('漢😀'.repeat(1079))
})
