import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { build } from '../src/project/build.ts'
import { compile } from '../src/index.ts'
import { moduleProject } from './project.ts'

const PRODUCT = `export struct Product {
    title string
    mu rwMutex
    private count = 0

    add() number {
        count++
        return this.count
    }
}`

describe('structs', () => {
  it('creates fresh instances through imported literals and the exported factory', () => {
    const dir = moduleProject('rook-struct-')

    try {
      writeFileSync(join(dir, 'locks.rk'), 'export type Lock rwMutex')
      writeFileSync(
        join(dir, 'products.rk'),
        `import { Lock } from "./locks.rk"\n${PRODUCT.replace('mu rwMutex', 'mu Lock')}`,
      )
      writeFileSync(join(dir, 'index.rk'), 'export { Product as Item } from "./products.rk"')
      writeFileSync(
        join(dir, 'main.rk'),
        `import { Item } from "./index.rk"
export const item = Item{title: "Notebook"}`,
      )

      const { errors, outputs } = build([join(dir, 'main.rk')])

      expect(errors).toEqual([])
      for (const file of outputs) {
        expect(file.code).not.toMatch(/flatbuffers|SharedArrayBuffer/i)
        writeFileSync(file.output, file.code)
      }

      const products = outputs.find((file) => file.output.endsWith('/products.js'))

      expect(products?.declarations?.code).toContain('export declare function Product(')
      expect(products?.declarations?.code).toContain('mu?:')
      expect(products?.declarations?.code).not.toContain('toObject():')
      expect(products?.declarations?.code).not.toContain('toString(): string;')
      expect(products?.declarations?.code).not.toContain('count')

      const result = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
        import assert from 'node:assert/strict';
        import { Product } from './products.js';
        import { Item } from './index.js';
        import { item } from './main.js';

        assert.equal(Item, Product);
        assert.equal(item.add(), 1);
        const created = Product({ title: 'Book' });
        assert.equal(created.add(), 1);
        assert.equal(created.count, 1);
        assert.equal(item.add(), 2);
        item.mu.mute();
        created.mu.mute();
        created.mu.unmute();
        item.mu.unmute();
      `,
        ],
        { cwd: dir, encoding: 'utf8' },
      )

      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('checks initializer fields and prevents access to private fields', () => {
    expect(compile(`${PRODUCT}\nconst item = Product{}`).diagnostics[0]?.message).toContain(
      'missing "title"',
    )
    expect(
      compile(`${PRODUCT}\nconst item = Product{title: "Book", count: 2}`).diagnostics[0]?.message,
    ).toContain('has no field "count"')
    expect(
      compile(`${PRODUCT}\nconst item = Product{title: "Book"}\nconsole.log(item.count)`)
        .diagnostics[0]?.message,
    ).toContain('private')
  })

  it('rejects private fields in a spread initializer', () => {
    const source = `${PRODUCT}
const fields = {title: "Book", count: 5}
const item = Product{...fields}`

    expect(compile(source).diagnostics[0]?.message).toContain('cannot initialize private field')
  })

  it('provides object and string conversions with nested data and no lock fields', async () => {
    const result = compile(
      `${PRODUCT}
const item = Product{title: "Book"}
const cart = struct{
    items: [item, item]
    count: 2n
    mu rwMutex
}
export const plain = Struct.toObject(cart)
export const printed = Struct.toString(cart)
item.title = "Changed"
const graph = struct{
    children: make(any[])
}
graph.children.push(graph)
export const cycle = Struct.toString(graph)`,
      { runtime: 'inline' },
    )

    expect(result.diagnostics).toEqual([])

    const output = (await import(`data:text/javascript,${encodeURIComponent(result.code)}`)) as {
      plain: { items: { title: string; count: number }[]; count: bigint }
      printed: string
      cycle: string
    }

    const book = { title: 'Book', count: 0 }

    expect(output.plain).toEqual({ items: [book, book], count: 2n })
    expect(Object.getPrototypeOf(output.plain.items[0])).toBe(Object.prototype)
    expect(output.plain.items[0]).toBe(output.plain.items[1])
    expect(output.printed).toBe(JSON.stringify({ items: [book, book], count: '2n' }))
    expect(output.cycle).toBe('{"children":["[Circular]"]}')
  })

  it('creates field-only structs without classes and preserves receiver-dependent defaults', async () => {
    const { code, diagnostics } = compile(`
export struct Pair {
    first = 2
    second = this.first + 1
}
export const named = Pair{first: 7}
export const anonymous = struct{ first: 3; second: this.first + 1 }
export const copy = Struct.toObject(named)
`)

    expect(diagnostics).toEqual([])
    expect(code).not.toContain('class ')

    const url = new URL('../src/runtime/index.js', import.meta.url).href
    const source = code.replace('"rooklang/runtime"', JSON.stringify(url))
    const output = (await import(`data:text/javascript,${encodeURIComponent(source)}`)) as {
      Pair: new () => object
      named: object
      anonymous: object
      copy: object
    }

    expect(output.named).toBeInstanceOf(output.Pair)
    expect(output.copy).toEqual({ first: 7, second: 3 })
    expect(Object.getPrototypeOf(output.copy)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(output.anonymous)).toBe(Object.prototype)
    expect(output.anonymous).toEqual({ first: 3, second: 4 })
    expect('toObject' in output.named).toBe(false)
  })

  it('supports anonymous fields, lexical bindings and async methods', async () => {
    const result = compile(
      `${PRODUCT}
const cart = struct{
    count: 0
    entries: make(Product[], 25)

    async add(count Product) {
        entries[this.count++] = count
    }
}
export const initialLength = cart.entries.length
await cart.add(Product{title: "Book"})
export const value = cart.entries[0].title
export const observedCount = cart.count`,
      { runtime: 'inline' },
    )

    expect(result.diagnostics).toEqual([])

    const output = (await import(`data:text/javascript,${encodeURIComponent(result.code)}`)) as {
      initialLength: number
      value: string
      observedCount: number
    }

    expect(output.initialLength).toBe(0)
    expect(output.value).toBe('Book')
    expect(output.observedCount).toBe(1)
  })
})

it('queues async write and read acquisitions and unlocks on exceptions', async () => {
  const result = compile(
    `const cart = struct{
    count: 0
    private mu rwMutex

    async add(fail bool) {
        await mu.mute()
        defer mu.unmute()
        await Promise.resolve()
        if fail {
            throw new Error("failed")
        }
        count++
    }

    async size() number {
        await mu.readMute()
        defer mu.readUnmute()
        return count
    }
}

const first = cart.add(false)
const failed = cart.add(true)
const last = cart.add(false)
const size = cart.size()
await first
try {
    await failed
} catch err {}
await last
export const total = await size
`,
    { runtime: 'inline' },
  )

  expect(result.diagnostics).toEqual([])

  const output = (await import(`data:text/javascript,${encodeURIComponent(result.code)}`)) as {
    total: number
  }

  expect(output.total).toBe(2)
})
