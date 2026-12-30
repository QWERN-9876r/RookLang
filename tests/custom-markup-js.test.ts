import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { compileModule } from '../src/compiler/compile.ts'
import { compile as browser } from '../src/browser.ts'

const { $$owned } = (await import(new URL('../src/runtime/markup.js', import.meta.url).href)) as {
  $$owned: (create: () => Group) => [Group, () => void]
}

const scene = `
import { Component } from "rooklang/compiler"
class Node2D { x number = 0 }
class Group extends Node2D { children Node2D[] = [] }
class Label extends Node2D {
  text string = ""
  tap func(Tap) = (event) => {}
  on(name string, handler func(Tap)) { this.tap = handler }
}
class Tap { x number = 0 }
comptime dec scene(target Component) {
  const markup = target.markup
  markup.element("group", Group)
  const text = markup.element("text", Label)
  text.event("onTap", Tap)
  text.property("left", "x")
  markup.result(Node2D)
}
@scene
comp View() {
  state count = 1
  return <group><text left={count} onTap={count += event.x}>Count {count}</text></group>
}
const view = <View/>
`

interface Label {
  text: string
  x: number
  onTap: (event: { x: number }) => void
  tap: (event: { x: number }) => void
}
interface Group {
  children: Label[]
}

function build(source: string) {
  const result = compileModule(source, { runtime: 'inline' })

  expect(result.diagnostics).toEqual([])

  return result.code
}

it('emits direct construction and updates only the affected fields', () => {
  const code = build(scene)

  expect(code).not.toMatch(/document|rooklang|compiler|markup|\$\$owned/)
  expect(code).toContain('new Label()')
  expect(code).toContain('.children.push(')
  expect(browser(scene, null, { markup: true, runtime: 'inline' }).code).toBe(code)

  const view = runInNewContext(code + ';view') as Group
  const label = view.children[0]!

  expect(label.text).toBe('Count 1')
  label.onTap({ x: 3 })
  expect(label.text).toBe('Count 4')
  expect(label.x).toBe(4)
  expect(view.children[0]).toBe(label)
})

const operations = `
  markup.append((parent, child) => quote { $parent.children.push($child) })
  markup.remove((parent, child) => quote { $parent.children.splice($parent.children.indexOf($child), 1) })
  markup.event((node, name, handler) => quote { $node.on($name, $handler) })
  markup.destroy((node) => quote { console.log($node.x) })
  text.content((node, value) => quote { $node.text = String($value) })
`

it('expands operations, replaces a live list in order and cleans up each removed node once', () => {
  const source = scene
    .replace('markup.result(Node2D)', 'markup.result(Node2D)' + operations)
    .replace('state count = 1', 'state items = [1, 2]')
    .replace(
      '<text left={count} onTap={count += event.x}>Count {count}</text>',
      '<text onTap={items = [2, 1]}>swap</text>{for item in items { <text left={item}>{item}</text> }}',
    )
  const code = build(source)
  const removed: number[] = []
  const [view, dispose] = $$owned(
    () =>
      runInNewContext(code + ';view', {
        globalThis,
        console: { log: (x: number) => removed.push(x) },
      }) as Group,
  )

  expect(view.children.map((child) => child.text)).toEqual(['swap', '1', '2'])

  const button = view.children[0]!

  button.tap({ x: 0 })
  expect(view.children.map((child) => child.text)).toEqual(['swap', '2', '1'])
  expect(removed.sort()).toEqual([1, 2])
  expect(view.children[0]).toBe(button)
  dispose()
  dispose()
  expect(removed.sort()).toEqual([0, 0, 1, 1, 2, 2])
})

it('passes an array of scene nodes across a component boundary', () => {
  const source =
    scene +
    `
comptime dec bridge(target Component) { target.markup.children(Node2D) }
@bridge
comp Canvas(children Content) {
  console.log(children)
  return <canvas/>
}
const canvas = <Canvas><View/></Canvas>
`
  const code = build(source)
  const nodes: Group[][] = []
  const canvas: unknown = runInNewContext(code + ';canvas', {
    document: { createElement: (name: string) => name },
    console: { log: (items: Group[]) => nodes.push(items) },
  })

  expect(canvas).toBe('canvas')
  expect(nodes[0]![0]!.children[0]!.text).toBe('Count 1')
  expect(code).not.toContain('createDocumentFragment')
})

it('rejects duplicate operations and invalid callback arities', () => {
  for (const operation of [
    'markup.destroy((node) => quote { console.log($node) })\n'.repeat(2),
    'markup.append((node) => quote { console.log($node) })',
    'markup.create((tag) => quote { console.log($tag); console.log($tag) })',
  ]) {
    expect(
      compileModule(scene.replace('markup.result(Node2D)', operation)).diagnostics.length,
    ).toBeGreaterThan(0)
  }
})

it('checks expanded operations against concrete node types and supports a factory', () => {
  const source = scene
    .replace('markup.result(Node2D)', 'markup.create((tag) => quote { new Label() })')
    .replace(
      '<group><text left={count} onTap={count += event.x}>Count {count}</text></group>',
      '<text left={count} onTap={count += event.x}>Count {count}</text>',
    )

  expect(build(source)).toContain('new Label()')
  expect(
    compileModule(source.replace('new Label()', 'new Group()')).diagnostics.length,
  ).toBeGreaterThan(0)

  const invalid = scene.replace(
    'markup.result(Node2D)',
    'text.content((node, value) => quote { $node.missing = $value })',
  )

  expect(compileModule(invalid).diagnostics[0]?.message).toContain('missing')
})
