import { expect, it } from 'vitest'
import type { FlatFields } from '../src/compiler/analysis/struct-snapshots.ts'
import { snapshotFields } from '../src/compiler/codegen/struct-snapshots.ts'

const source = '../src/runtime/flatbuffers.js'
const { $$packStruct, $$unpackStruct } = (await import(source)) as {
  $$packStruct(this: void, data: unknown, fields: FlatFields): Uint8Array
  $$unpackStruct<T>(this: void, bytes: Uint8Array, fields: FlatFields, make: () => void): T
}
const access = '../src/runtime/flatbuffer-access.js'
const { $$flatReadPath } = (await import(access)) as {
  $$flatReadPath(this: void, bytes: Uint8Array, fields: FlatFields, path: unknown[]): unknown
}

it('emits byte-identical layouts for aligned tables nested in vectors and skips mutex fields', async () => {
  const fields: FlatFields = [
    ['active', 'bool'],
    [
      'units',
      {
        items: {
          fields: [
            ['id', 'int32'],
            ['mu', 'mutex'],
            ['pos', 'double'],
          ],
        },
      },
    ],
    ['label', 'string'],
  ]
  const value = {
    active: true,
    units: [
      { id: -10, pos: 1.25 },
      { id: 8, pos: -0 },
    ],
    label: 'Ж',
  }
  const runtime = new URL(source, import.meta.url).href
  const module = `import { $$flatLayout } from ${JSON.stringify(runtime)};
export default ${snapshotFields(fields, String)};`
  const { default: emitted } = (await import(
    `data:text/javascript,${encodeURIComponent(module)}`
  )) as { default: FlatFields }
  const layout = structuredClone(emitted)

  expect(layout).toHaveProperty('table', { size: 16, alignment: 4, slots: [4, 8, 12] })
  expect(layout[1]![1]).toHaveProperty('items.fields.table', {
    size: 16,
    alignment: 8,
    slots: [4, 8],
  })
  expect(layout[1]![1]).toHaveProperty('items.fields.2.2', 6)

  const bytes = $$packStruct(value, layout)

  expect(bytes).toEqual($$packStruct(value, fields))
  expect(
    $$flatReadPath(bytes, layout, [
      { name: 'units', index: 1, slot: 6 },
      '0',
      { name: 'pos', index: 2, slot: 6 },
    ]),
  ).toBe(1.25)
  // The actual shared layout may have come from an older compiler.
  expect($$flatReadPath(bytes, fields, [{ name: 'label', index: 2, slot: 8 }])).toBe('Ж')
})

it('reuses encoding scratch without changing earlier buffers or leaking bytes into shorter strings', () => {
  const fields: FlatFields = [['text', 'string']]
  const make = function Text() {}
  const old = 'abcЖ漢😀'.repeat(100)
  const first = $$packStruct({ text: old }, fields)
  const shorter = $$packStruct({ text: 'a' }, fields)
  const reentrant = $$packStruct(
    {
      get text() {
        $$packStruct({ text: 'other' }, fields)

        return 'nested'
      },
    },
    fields,
  )

  expect($$unpackStruct<{ text: string }>(first, fields, make).text).toBe(old)
  expect($$unpackStruct<{ text: string }>(shorter, fields, make).text).toBe('a')
  expect($$unpackStruct<{ text: string }>(reentrant, fields, make).text).toBe('nested')
})

it('preserves little-endian number vectors and reads them from unaligned buffers', () => {
  const fields: FlatFields = [['values', { items: 'double' }]]
  const make = function Values() {}
  const special = [-0, 0, 1.25, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER]
  const bytes = $$packStruct({ values: special }, fields)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const table = view.getUint32(0, true)
  const vtable = table - view.getInt32(table, true)
  const slot = table + view.getUint16(vtable + 4, true)
  const vector = slot + view.getUint32(slot, true)

  expect(view.getUint32(vector, true)).toBe(special.length)
  expect(special.map((_, i) => view.getFloat64(vector + 4 + i * 8, true))).toEqual(special)

  const unaligned = new Uint8Array(bytes.length + 1)

  unaligned.set(bytes, 1)
  expect($$unpackStruct<{ values: number[] }>(unaligned.subarray(1), fields, make).values).toEqual(
    special,
  )
  expect(() => $$unpackStruct(bytes.subarray(0, -1), fields, make)).toThrow(
    'invalid FlatBuffer vector',
  )
})
