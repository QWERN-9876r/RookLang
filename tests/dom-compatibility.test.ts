import { readFileSync } from 'node:fs'
import { DOM_SOURCE } from '../src/compiler/markup/dom-source.ts'
import { defaultDom } from '../src/compiler/markup/default-dom.ts'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { compareDom } from '../scripts/dom-compatibility.ts'
import { compile } from '../src/index.ts'
import { mountJsWithDom } from './fake-dom.ts'

const options = { filename: resolve('examples/hello.rk'), markup: true, runtime: 'inline' as const }
const dom = 'import { dom } from "rook-dom"\n@dom\n'

function build(source: string): string {
  const result = compile(source, options)

  expect(result.diagnostics).toEqual([])

  return result.code
}

it('uses the published DOM decorator as the compiler default', () => {
  expect(DOM_SOURCE).toBe(readFileSync('packages/rook-dom/index.rk', 'utf8'))
  expect(defaultDom().create?.kind).toBe('CallExpression')
  expect(defaultDom().updateText).toBeDefined()

  const source = 'comp Label() { return <span>Hi</span> }\nconst label = <Label />'
  const result = compile(source, { markup: true })

  expect(result.diagnostics).toEqual([])
  expect(result.code).not.toMatch(/import |rook-dom|comptime|\$\$operand/)
  expect(result.code).toContain('document.createElement("span")')
})

it('generates the same JavaScript for the DOM component examples', () => {
  const result = compareDom()

  expect(result.examples).toBeGreaterThan(0)
  expect(result.differences).toEqual([])
}, 30000)

const app = `comp Board() {
  state count = 0
  state items = [1, 2]
  ref input
  return <main>
    <input ref={input} type="number" bind:value={count} />
    <button onClick={count++; items = [2, 1]}>Move {count}</button>
    <svg><text>{count}</text></svg>
    <ul>{for item in items with key item { <li>{item}</li> }}</ul>
    {if count > 0 { <p>{count}</p> }}
  </main>
}
document.body.append(<Board />)`

it('preserves bindings, keyed node identity, SVG and branch updates in the fake DOM', () => {
  const code = build(dom + app)

  expect(code).toBe(build(app))

  const { body } = mountJsWithDom(code)
  const first = body.find('li')
  const input = body.find('input')
  const svg = body.find('svg')

  expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg')
  body.find('button').click()
  expect(body.find('li', 1)).toBe(first)
  expect(body.find('p').firstChild?.data).toBe(1)
  expect(body.find('text').firstChild?.data).toBe(1)
  input.valueAsNumber = 0
  input.dispatch('input')
  expect(body.findAll('p')).toEqual([])
  expect(body.find('text').firstChild?.data).toBe(0)
})

it('uses the supplied operations and keeps other components on the regular DOM path', () => {
  const source = `import { Component } from 'rooklang/compiler'
comptime dec traced(target Component) {
  const markup = target.markup
  markup.create((tag) => quote { document.createElement("section") })
  markup.text((value) => quote { document.createTextNode("initial") })
  markup.updateText((node, value) => quote { $node.data = "updated" })
  markup.append((parent, child) => quote { console.log("append"); $parent.append($child) })
  markup.event((node, name, handler) => quote { $node.addEventListener("dblclick", $handler) })
  markup.remove((parent, child) => quote { console.log("remove"); $child.remove() })
}
@traced
comp Counter() {
  state count = 0
  return <button onClick={count++}>{count}{if count == 0 { <span /> }}</button>
}
comp Page() { return <main><Counter /><button>native</button></main> }
document.body.append(<Page />)`
  const { body, output } = mountJsWithDom(build(source))
  const section = body.find('section')

  expect(section.firstChild?.data).toBe('initial')
  expect(body.find('button').firstChild?.data).toBe('native')
  expect(output).toContain('append')
  section.click()
  expect(section.firstChild?.data).toBe('initial')
  section.dispatch('dblclick')
  expect(section.firstChild?.data).toBe('updated')
  expect(output).toContain('remove')
  expect(body.findAll('span')).toEqual([])
})

it('checks DOM operation signatures and generated node types', () => {
  const source = `import { Component } from "rooklang/compiler"
comptime dec bad(target Component) {
  target.markup.create((tag) => quote { document.createTextNode($tag) })
}
@bad
comp App() { return <p /> }`

  expect(
    compile(source, options)
      .diagnostics.map((d) => d.message)
      .join(' '),
  ).toContain('HTMLElement')
  expect(compile(source.replace('createTextNode', 'createElement'), options).diagnostics).toEqual(
    [],
  )
})
