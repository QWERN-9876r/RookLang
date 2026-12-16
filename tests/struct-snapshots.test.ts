import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compile as compileInBrowser } from '../src/browser.ts'
import { build } from '../src/project/build.ts'
import { compile } from '../src/index.ts'
import { moduleProject } from './project.ts'

const TYPES = `type Kind "red" | "blue"

export struct Vec3 {
    x, y, z int

    total() number {
        return x + y + z
    }
}

export struct Product {
    id number
    price int32
    title string
    tags {
        name string
        kind Kind
    }[]
    mu rwMutex

    label() string {
        mu.readMute()
        defer mu.readUnmute()
        return title + tags[0].name
    }
}
`

const CART = `struct Cart {
    items Product[]
    count number
    mu rwMutex

    add(item Product) {
        items[count++] = item
    }
}

func processProducts(cart Cart) Cart {
    cart.mu.mute()
    defer cart.mu.unmute()
    console.log(cart.items[0].label())
    cart.add(cart.items[0])
    return cart
}
`

describe('FlatBuffers goroutine snapshots', () => {
  it.each(['plain', 'traced', 'fallback'])('shares structs and keeps methods, mode=%s', (mode) => {
    const dir = moduleProject('rook-snapshot-')

    try {
      writeFileSync(join(dir, 'types.rk'), TYPES)
      writeFileSync(
        join(dir, 'main.rk'),
        `import { Vec3 as Position, Product } from "./types.rk"

func total(point Position) number {
    return point.total()
}

func update(item Product) Product {
    console.log(item.label())
    item.title = "Воркер "
    return item
}

const point = Position{x: 1, y: 2, z: 3}
const item = Product{id: 1.5, price: -2147483648, title: "Книга ", tags: [{name: "📖", kind: "blue"}]}
console.log(await go total(point))
const updated = await go update(item)
console.log(updated.label(), updated.price, updated.id)
console.log(item.title)
console.log(updated == item)

const points = [point, Position{x: 4, y: 5, z: 6}]
go for i, p in points {
    points[i] = Position{x: p.total() as int, y: 0, z: 0}
}
console.log(points[0].total(), points[1].total(), point.total())

${CART}
const cart = Cart{items: [item], count: 1}
const changed = await go processProducts(cart)
console.log(changed.items[1].label(), changed.count, cart.count, changed == cart)

const carts = [changed]
go for i, c in carts {
    c.add(c.items[0])
    carts[i] = c
}
console.log(carts[0].items[2].label(), carts[0].count, changed.count)

async func increment(owned Cart) {
    await owned.mu.mute()
    defer owned.mu.unmute()
    const old = owned.count
    await Promise.resolve()
    owned.count = old + 1
}

func rename(product Product) {
    product.title = "Общий "
}

const first = go increment(cart)
const second = go increment(cart)
await first
await second
const nested = cart.items[0]
await go rename(nested)
console.log(cart.count, changed.count, nested.title, cart.items[0].title)
`,
      )

      const { errors, outputs } = build([join(dir, 'main.rk')])

      expect(
        errors.flatMap((file) => file.diagnostics.map((diagnostic) => diagnostic.message)),
      ).toEqual([])
      for (const file of outputs) {
        writeFileSync(file.output, file.code)
        if (file.worker) writeFileSync(file.worker.output, file.worker.code)
      }

      expect(outputs.find((file) => file.source.endsWith('/types.rk'))?.code).not.toContain(
        '$$packStruct',
      )

      const args =
        mode !== 'plain'
          ? [
              '--input-type=module',
              '-e',
              `${mode === 'fallback' ? 'globalThis.SharedArrayBuffer = undefined;' : ''}
            let actor = 0;
            globalThis[Symbol.for('rook.trace')] = {
              id: 1,
              go: () => String(++actor),
              emit() {},
            };
            await import('./main.js');`,
            ]
          : ['main.js']
      const run = spawnSync(process.execPath, args, {
        cwd: dir,
        encoding: 'utf8',
        timeout: 10_000,
      })

      expect(run.stderr).toBe(
        mode === 'fallback'
          ? 'WARNING: SharedArrayBuffer is unavailable; shared structure calls run in their owning thread\n'
          : '',
      )
      expect(run.status).toBe(0)
      expect(run.stdout).toBe(
        '6\nКнига 📖\nВоркер 📖 -2147483648 1.5\nВоркер \ntrue\n6 15 6\nВоркер 📖\nВоркер 📖 2 2 true\nВоркер 📖 3 3\n5 5 Общий  Общий \n',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('compiles Cart with Product[] in the browser compiler', () => {
    const result = compileInBrowser(
      `${TYPES}
${CART}
const cart = Cart{items: make(Product[]), count: 0}
go processProducts(cart)`,
      null,
      { runtime: 'inline' },
    )

    expect(result.diagnostics).toEqual([])
    expect(result.worker).toContain('factory: Product')
  })

  it('does not include FlatBuffers code for local structs and unrelated goroutines', () => {
    const result = compile(
      `struct Point {
    x int
}
func work() number {
    return 3
}
const p = Point{x: 0}
console.log(p.x, await go work())`,
      { runtime: 'inline' },
    )

    expect(result.diagnostics).toEqual([])
    expect(result.code).not.toContain('$$packStruct')
    expect(result.worker).not.toContain('$$packStruct')
  })
})
