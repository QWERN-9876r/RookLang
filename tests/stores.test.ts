import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'vite'
import { beforeAll, describe, expect, it } from 'vitest'
import { compile } from '../src/index.ts'
import { rook } from '../src/vite.ts'
import { mountJsWithDom, mountWithDom } from './fake-dom.ts'
import { markupProject } from './project.ts'
import { loadGrammar, scopeOf } from './textmate.ts'

const cart = `store Cart() {
    state items string[] = []
    public derived count = items.length

    public func add(name string) {
        items.push(name)
    }
}
dec cartScope(public cart Cart) {}
`

const badge = `comp Badge() {
    return <span>{@cartScope.cart.count}</span>
}
`

describe('stores and browser context', () => {
  it('uses the nearest provider and updates two independent carts', () => {
    const source = `${cart}${badge}
@cartScope(cart)
comp Shop(cart Cart) {
    return <section><button onClick={cart.add("fruit")}>Add</button><Badge /></section>
}

const left = Cart()
const right = Cart()
document.body.append(<Shop cart={left} />, <Shop cart={right} />)
`
    const { body } = mountWithDom(source)
    const { code } = compile(source)

    expect(code).toContain('function Cart()')
    expect(code).toContain('new Set()')
    expect(code).toContain('document.createElement("span")')
    expect(code).not.toContain('new Proxy')
    body.find('button').click()
    body.find('button').click()
    expect(String(body.find('span'))).toBe('<span>2</span>')
    expect(String(body.find('span', 1))).toBe('<span>0</span>')
    body.find('button', 1).click()
    expect(String(body.find('span', 1))).toBe('<span>1</span>')
  })

  it('passes the nearest provider across component function calls', () => {
    const { code, diagnostics } = compile(
      `${cart}
export comp Badge() needs cartScope {
    return <span>{@cartScope.cart.count}</span>
}
export comp Bridge() needs cartScope {
    return <Badge />
}
@cartScope(cart)
comp Inner(cart Cart) {
    return <aside><Bridge /></aside>
}
@cartScope(outer)
comp Shop(outer Cart, inner Cart) {
    return <section><Badge /><Inner cart={inner} /></section>
}
const outer = Cart()
const inner = Cart()
outer.add("one")
inner.add("one")
inner.add("two")
document.body.append(<Shop outer={outer} inner={inner} />)
`,
      { runtime: 'inline' },
    )

    expect(diagnostics).toEqual([])

    const { body } = mountJsWithDom(code.replace(/^export /gm, ''))

    expect(String(body.find('section'))).toBe(
      '<section><span>1</span><aside><span>2</span></aside></section>',
    )
  })

  it('rebinds when a reactive provider changes the cart', () => {
    const { body, output } = mountWithDom(`${cart}
comp Badge() needs cartScope {
    effect {
        console.log("read", @cartScope.cart.count)
    }
    return <span>{@cartScope.cart.count}</span>
}
@cartScope(cart)
comp Shop(cart Cart) {
    return <Badge />
}
const left = Cart()
const right = Cart()
right.add("fruit")
comp App() {
    state swapped = false
    return <main>
        <button onClick={swapped = true}>Switch</button>
        <button onClick={left.add("old")}>Old</button>
        <button onClick={right.add("new")}>New</button>
        <Shop cart={swapped ? right : left} />
    </main>
}
document.body.append(<App />)
`)

    expect(output).toEqual(['read 0'])
    body.find('button').click()
    expect(output).toEqual(['read 0', 'read 1'])
    body.find('button', 1).click()
    expect(output).toEqual(['read 0', 'read 1'])
    body.find('button', 2).click()
    expect(output).toEqual(['read 0', 'read 1', 'read 2'])
    expect(String(body.find('span'))).toBe('<span>2</span>')
  })

  it('tracks separate instances at the same read site in a list', () => {
    const { body } = mountWithDom(`${cart}
const first = Cart()
const second = Cart()
comp App() {
    return <main>
        <button onClick={first.add("fruit")}>First</button>
        <button onClick={second.add("fruit")}>Second</button>
        {for cart in [first, second] { <span>{cart.count}</span> }}
    </main>
}
document.body.append(<App />)
`)

    body.find('button').click()
    expect(String(body.find('span'))).toBe('<span>1</span>')
    expect(String(body.find('span', 1))).toBe('<span>0</span>')
    body.find('button', 1).click()
    expect(String(body.find('span', 1))).toBe('<span>1</span>')
  })

  it('updates an ordinary reactive context value', () => {
    const { body } = mountWithDom(`dec theme(public label string) {}
comp Caption() needs theme {
    return <span>{@theme.label}</span>
}
@theme(label)
comp Themed(label string) {
    return <Caption />
}
comp App() {
    state label = "light"
    return <section><button onClick={label = "dark"}>Change</button><Themed label={label} /></section>
}
document.body.append(<App />)
`)

    body.find('button').click()
    expect(String(body.find('span'))).toBe('<span>dark</span>')
  })

  it('removes a subscription with its markup block', () => {
    const { body, output } = mountWithDom(`${cart}
const cart = Cart()
comp Badge() {
    effect {
        console.log(cart.count)
    }
    return <span>{cart.count}</span>
}
comp App() {
    state shown = true
    return <section>
        <button onClick={shown = false}>Hide</button>
        <button onClick={cart.add("fruit")}>Add</button>
        {if shown { <Badge /> }}
    </section>
}
document.body.append(<App />)
`)

    expect(output).toEqual(['0'])
    body.find('button').click()
    body.find('button', 1).click()
    expect(output).toEqual(['0'])
  })

  it('reports a missing provider in a static component tree', () => {
    const { diagnostics } = compile(`${cart}${badge}document.body.append(<Badge />)`)

    expect(diagnostics.map(({ message }) => message)).toContain(
      '<Badge /> needs @cartScope from a component above it; use it inside a component that applies @cartScope',
    )
  })
})

describe('public store APIs', () => {
  it('imports a typed factory and carries context across a bundled module call', async () => {
    const dir = markupProject('rook-store-')
    const files = {
      'index.html': '<script type="module" src="/main.rk"></script>',
      'cart.rk': `export ${cart.replace('dec cartScope', 'export dec cartScope')}`,
      'badge.rk': `import { cartScope } from "./cart.rk"
export ${badge}`,
      'bridge.rk': `import { Badge } from "./badge.rk"
export comp Bridge() {
    return <Badge />
}
`,
      'main.rk': `import { Cart, cartScope } from "./cart.rk"
import { Bridge } from "./bridge.rk"
@cartScope(cart)
comp Shop(cart Cart) {
    return <main><button onClick={cart.add("fruit")}>Add</button><Bridge /></main>
}
document.body.append(<Shop cart={Cart()} />)
`,
    }

    for (const [file, source] of Object.entries(files)) writeFileSync(join(dir, file), source)
    await build({
      configFile: false,
      root: dir,
      logLevel: 'silent',
      plugins: [rook()],
      build: { minify: false, modulePreload: { polyfill: false } },
    })

    const assets = join(dir, 'dist', 'assets')
    const bundle = readdirSync(assets).find((file) => file.endsWith('.js'))
    const { body } = mountJsWithDom(readFileSync(join(assets, bundle!), 'utf8'))

    body.find('button').click()
    expect(String(body.find('span'))).toBe('<span>1</span>')
  })

  it('initializes from a value computed in its module', () => {
    const { output } = mountWithDom(`func initial() number { return 4 }
const seed = initial()
store Counter() {
    public state count = seed
}
console.log(Counter().count)
`)

    expect(output).toEqual(['4'])
  })

  it('checks the factory type and protects public state', () => {
    const { diagnostics, declarations } = compile(
      `export store List(start string) {
    public state items string[] = [start]
}
export const list = List("a")
`,
      { declarations: true },
    )

    expect(diagnostics).toEqual([])
    expect(declarations).toContain('export declare function List(start: string): List;')
    expect(declarations).toContain('readonly items: string[];')

    const source = `store List() {
    public state items string[] = []
}
const list = List()
list.items[0] = "x"
list.items.push("y")
`

    expect(compile(source).diagnostics.map(({ message }) => message)).toEqual(
      Array(2).fill(
        'public state of List is read-only here; change it with a public method of the store',
      ),
    )
  })

  it('allows methods on objects in public store state', () => {
    const { diagnostics } = compile(`class Resources {
    gold = 0
    public income(amount number) {
        this.gold += amount
    }
}
store GameStore() {
    public state resources = new Resources()
}
const gameStore = GameStore()
gameStore.resources.income(10)
`)

    expect(diagnostics).toEqual([])
  })
})

describe('store highlighting', () => {
  beforeAll(loadGrammar)

  it('colours store only in declarations', () => {
    expect(scopeOf('store Cart() {', 'store')).toBe('storage.type.store')
    expect(scopeOf('const store = 1', 'store')).toBe('variable.other.readwrite')
  })
})
