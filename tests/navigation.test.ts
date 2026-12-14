import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { navigate, type NavigationResult } from '../src/index.ts'

function at(source: string, options?: Parameters<typeof navigate>[2]): NavigationResult | null {
  return navigate(source.replace('‸', ''), source.indexOf('‸'), options)
}

describe('editor navigation', () => {
  it('follows the scoped binding and shows the narrowed type', () => {
    const source = `const value = 100
func display(value ?string) {
    if value != null { console.log(va‸lue) }
}`

    expect(at(source)).toMatchObject({
      detail: 'value string',
      definition: { start: { line: 2, column: 14 }, end: { line: 2, column: 19 } },
    })
    expect(at('const va‸lue = 100')?.detail).toBe('value number')
    expect(at('let value = 100\nval‸ue = 101')?.definition?.start).toEqual({ line: 1, column: 5 })
  })

  it('finds types, generic parameters and inherited members', () => {
    expect(at('interface Account { id number }\nlet customer ?Acc‸ount')).toMatchObject({
      detail: 'interface Account',
      definition: { start: { line: 1, column: 11 } },
    })
    expect(at('func keep<T>(input T) T‸ { return input }')).toMatchObject({
      detail: 'T',
      definition: { start: { line: 1, column: 11 } },
    })
    expect(
      at(`class Base { id number }
class Child extends Base {}
func read(value Child) { console.log(value.i‸d) }`),
    ).toMatchObject({
      detail: 'id number',
      definition: { start: { line: 1, column: 14 } },
    })
    expect(
      at(`interface Account { id number }
func read(value Account) { console.log(value.i‸d) }`)?.definition?.start,
    ).toEqual({
      line: 1,
      column: 21,
    })
  })

  it('shows the declared kind for interfaces and aliases at their definition and use', () => {
    expect(at('interface Acc‸ount { id number }')?.detail).toBe('interface Account')
    expect(at('type Acc‸ountID number')?.detail).toBe('type AccountID')
    expect(at('type AccountID number\nlet id AccountI‸D = 123')?.detail).toBe('type AccountID')
    expect(
      at('interface Account { id number }\ntype Alias Account\nlet customer ?Ali‸as')?.detail,
    ).toBe('type Alias')
    expect(at('let count num‸ber = 1')?.detail).toBe('number')
  })

  it('formats functions as declarations and keeps callable variables in name–type order', () => {
    const source = 'func double(value number) number { return value * 2 }'
    const signature = 'func double(value number) number'

    expect(at(source.replace('double', 'dou‸ble'))?.detail).toBe(signature)
    expect(at(source + '\nconsole.log(dou‸ble(2))')?.detail).toBe(signature)
    expect(at(source + '\nconst ca‸ll = double')?.detail).toBe('call func(number) number')
    expect(
      at('async func fi‸nd<T>(first T, ...others T[]) (T, bool) { return first, true }')?.detail,
    ).toBe('async func find<T>(first T, ...others T[]) (T, bool)')
  })

  it('shows the keyword for classes, state, derived values and refs', () => {
    expect(at('abstract class Sha‸pe {}')?.detail).toBe('abstract class Shape')
    expect(at('data class Point {}\nlet point ?Poi‸nt')?.detail).toBe('data class Point')

    const source = `comp Counter() {
    state count = 0
    derived total = count * 2
    ref input
    return <label>{count} {total}<input ref={input} /></label>
}`

    for (const [word, cursor, prefix] of [
      ['{count}', '{co‸unt}', 'state count number'],
      ['{total}', '{to‸tal}', 'derived total number'],
      ['{input}', '{in‸put}', 'ref input HTMLInputElement'],
    ] as const) {
      expect(at(source.replace(word, cursor), { markup: true })?.detail).toBe(prefix)
    }
  })

  it('shows struct at its declaration, in a type annotation and in a literal', () => {
    const source = `struct SharedEntities { value number }
const entities SharedEntities = SharedEntities{value: 1}`

    for (const match of source.matchAll(/SharedEntities/g)) {
      expect(navigate(source, match.index + 1)?.detail).toBe('struct SharedEntities')
    }
  })

  it('finds component props and decorators in markup', () => {
    const source = `dec tracked() {
    public const count = 1
}
@tracked
comp Card(title string) { return <p>{title}: {@tracked.count}</p> }
const card = <Card title="test" />`
    const nav = (withCursor: string) => at(withCursor, { markup: true })

    expect(nav(source.replace('@tracked\n', '@tra‸cked\n'))).toMatchObject({
      detail: 'dec tracked()',
      definition: { start: { line: 1, column: 5 } },
    })
    expect(nav(source.replace('.count', '.co‸unt'))).toMatchObject({
      detail: 'count number',
      definition: { start: { line: 2, column: 18 } },
    })
    expect(nav(source.replace('<Card', '<Ca‸rd'))).toMatchObject({
      detail: 'comp Card(title string)',
      definition: { start: { line: 5, column: 6 } },
    })
    expect(nav(source.replace('title="test"', 'ti‸tle="test"'))).toMatchObject({
      detail: 'title string',
      definition: { start: { line: 5, column: 11 } },
    })
  })

  it('formats component declarations and references as comp Name(parameters)', () => {
    const source = `interface NavGroup { title string }
comp NavList(groups NavGroup[], active string, label string, onNavigate ?func(), hrefOf ?func(string) string) { return <nav /> }`
    const signature =
      'comp NavList(groups NavGroup[], active string, label string, onNavigate ?func(), hrefOf ?func(string) string)'

    expect(at(source.replace('NavList', 'Nav‸List'), { markup: true })?.detail).toBe(signature)
    expect(at(source + '\nconst page = Nav‸List', { markup: true })?.detail).toBe(signature)
    expect(at(source + '\nconst pa‸ge = NavList', { markup: true })?.detail).toBe(
      signature.replace('comp NavList', 'page comp'),
    )
  })

  it('uses the recovered tree when other statements are unfinished', () => {
    expect(at('let value = 1\nconsole.log(va‸lue)\nconst broken =')?.detail).toBe('value number')
    expect(at('const value = 1\n// va‸lue')).toBeNull()
    expect(at('const value = "va‸lue"')).toBeNull()
  })

  it('shows the resolved DOM listener signature for an event name', () => {
    expect(at('window.addEventList‸ener("keydown", e => console.log(e.key))')?.detail).toBe(
      'addEventListener func("keydown", func(KeyboardEvent), ?(AddEventListenerOptions | bool))',
    )
    expect(at('window.removeEventList‸ener("click", e => console.log(e.clientX))')?.detail).toBe(
      'removeEventListener func("click", func(PointerEvent), ?(EventListenerOptions | bool))',
    )
  })

  it('shows callable signatures for a bare listener method and other DOM members', () => {
    expect(at('const listen = window.addEventList‸ener')?.detail).toBe(
      'addEventListener func(string, EventListener | EventListenerObject, ?(AddEventListenerOptions | bool))',
    )
    expect(at('const request = window.fet‸ch')?.detail).toBe(
      'fetch func(string | Request | URL, ?RequestInit) Promise<Response>',
    )
  })

  it('shows the general listener overload for listener objects and custom events', () => {
    const fallback =
      'addEventListener func(string, EventListener | EventListenerObject, ?(AddEventListenerOptions | bool))'

    expect(
      at('window.addEventList‸ener("keydown", { handleEvent: (e Event) => console.log(e.type) })')
        ?.detail,
    ).toBe(fallback)
    expect(at('window.addEventList‸ener("custom-event", e => console.log(e.type))')?.detail).toBe(
      fallback,
    )
  })
})

describe('navigation between Rook modules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rook-navigation-'))
  const filename = join(dir, 'app.rk')
  const leaf = join(dir, 'lib.rk')
  const barrel = join(dir, 'exports.rk')

  writeFileSync(join(dir, 'package.json'), '{"imports":{"#models.rk":"./exports.rk"}}')
  writeFileSync(
    leaf,
    'export const source = 42\nexport interface Row { key string }\nexport type RowKey string\n',
  )
  writeFileSync(barrel, 'export { source as value, Row, RowKey as Key } from "./lib.rk"\n')

  it('follows relative and aliased imports, including renamed exports', () => {
    const source = 'import { value as local, Row } from "#models.rk"\nconsole.log(lo‸cal)'

    expect(at(source, { filename })).toMatchObject({
      detail: 'local number',
      definition: { filename: leaf, start: { line: 1, column: 14 } },
    })
    expect(
      at('import { value as lo‸cal } from "#models.rk"', { filename })?.definition?.filename,
    ).toBe(leaf)
    expect(
      at('import { Row } from "./exports.rk"\nlet row ?Ro‸w', { filename })?.definition,
    ).toMatchObject({
      filename: leaf,
      start: { line: 2, column: 18 },
    })
    expect(at('import { Row } from "#mo‸dels.rk"', { filename })?.definition).toMatchObject({
      filename: barrel,
      start: { line: 1, column: 1 },
    })
  })

  it('keeps the type kind through imports, aliases and re-exports', () => {
    expect(at('import { Ro‸w } from "./lib.rk"', { filename })?.detail).toBe('interface Row')
    expect(
      at('import { Row as Item } from "./exports.rk"\nlet row ?It‸em', { filename })?.detail,
    ).toBe('interface Item')
    expect(
      at('import { Key } from "#models.rk"\nlet key Ke‸y = "test"', { filename })?.detail,
    ).toBe('type Key')
  })

  it('shows the declaration format for an imported component', () => {
    writeFileSync(join(dir, 'card.rk'), 'export comp Card(title string) { return <p>{title}</p> }')

    const source = 'import { Card } from "./card.rk"\nconst view = <Ca‸rd title="test" />'

    expect(at(source, { filename, markup: true })?.detail).toBe('comp Card(title string)')
  })

  it('keeps the named function signature through a renamed re-export', () => {
    writeFileSync(join(dir, 'utils.rk'), 'export func twice(n number) number { return n * 2 }')
    writeFileSync(join(dir, 'api.rk'), 'export { twice as double } from "./utils.rk"')

    const source = 'import { double as scale } from "./api.rk"\nconsole.log(sca‸le(2))'

    expect(at(source, { filename })?.detail).toBe('func scale(n number) number')
  })

  it('handles cyclic re-exports and missing files', () => {
    writeFileSync(join(dir, 'cycle.rk'), 'export * from "./cycle.rk"\n')

    expect(at('import { ab‸sent } from "./cycle.rk"', { filename })?.definition).toBeUndefined()
    expect(at('import "./miss‸ing.rk"', { filename })?.definition).toBeUndefined()
  })
})
