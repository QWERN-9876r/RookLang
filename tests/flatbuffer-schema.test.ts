import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { flatBufferSchema } from '../src/compiler/declarations/flatbuffer-schema.ts'

describe('FlatBuffers schema emission', () => {
  it('preserves the payload field order and widths, excluding mutexes at every level', () => {
    const schema = flatBufferSchema({
      factory: 'Cart',
      fields: [
        ['mu', 'mutex'],
        ['count', 'int'],
        ['total', 'double'],
        ['active', 'bool'],
        [
          'items',
          {
            items: {
              factory: 'Product',
              fields: [
                ['name', 'string'],
                ['mu', 'mutex'],
                ['price', 'int32'],
              ],
            },
          },
        ],
      ],
    })

    expect(schema).toContain('name:string (id: 0);\n  price:int (id: 1);')
    expect(schema).toContain(
      'count:long (id: 0);\n  total:double (id: 1);\n  active:bool (id: 2);\n  items:[Cart_items] (id: 3);',
    )
    expect(schema).toContain('root_type Cart;')
    expect(schema).not.toContain('mu:')
  })

  it('spells nonportable identifiers safely and resolves escaped name collisions', () => {
    const schema = flatBufferSchema({
      factory: 'table',
      fields: [
        ['имя', 'string'],
        ['bool', 'bool'],
        ['rook_bool', 'bool'],
      ],
    })

    expect(schema).toContain('table rook_table {')
    expect(schema).toContain('_u438__u43c__u44f_:string')
    expect(schema).toContain('rook_bool:bool (id: 1);')
    expect(schema).toContain('rook_bool_2:bool (id: 2);')
  })
})

it('writes schemas for shared roots through the build CLI', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rook-fbs-'))

  try {
    writeFileSync(
      join(dir, 'cart.rk'),
      `struct Product {
    id int
    title string
}
struct Cart {
    items Product[]
    mu rwMutex
}
struct Local {
    count int
}
func count(cart Cart) number {
    cart.mu.readMute()
    defer cart.mu.readUnmute()
    return cart.items.length
}
const cart = Cart{items: [Product{id: 1, title: "Pear"}]}
const local = Local{count: 1}
console.log(await go count(cart), await go count(cart), local.count)
`,
    )

    const run = spawnSync(
      process.execPath,
      [new URL('../src/cli.ts', import.meta.url).pathname, 'build', 'cart.rk'],
      {
        cwd: dir,
        encoding: 'utf8',
      },
    )

    expect(run.stderr).toBe('')
    expect(run.status).toBe(0)
    expect(readdirSync(dir).filter((file) => file.endsWith('.fbs'))).toEqual(['cart.cart.fbs'])

    const schema = readFileSync(join(dir, 'cart.cart.fbs'), 'utf8')

    expect(schema).toContain('id:long (id: 0);')
    expect(schema).toContain('items:[Cart_items] (id: 0);')
    expect(schema).toContain('root_type Cart;')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
