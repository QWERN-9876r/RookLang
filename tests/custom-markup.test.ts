import { expect, it } from 'vitest'
import { compileModule } from '../src/compiler/compile.ts'
import { complete, compile as browser } from '../src/browser.ts'
import { check } from '../src/compiler/checker/checker.ts'
import { parse } from '../src/compiler/parser/parser.ts'
import { typeToString } from '../src/compiler/checker/types.ts'

const scene = `
import { Component } from "rooklang/compiler"
class Node2D { x number = 0 }
class Group extends Node2D { children Node2D[] = [] }
class Style2D { fontSize number = 12 }
class Text2D extends Node2D { text string = ""; style Style2D = new Style2D() }
class Tap { x number = 0 }
comptime dec scene(target Component) {
  let markup = target.markup
  markup.element("container", Group)
  let text = markup.element("text", Text2D)
  text.property("fontSize", "style.fontSize")
  text.event("onTap",Tap)
  markup.result(Node2D)
}
@scene
comp View() {
  state count = 0
  return <container><text fontSize={14} onTap={count += event.x}>{count}</text></container>
}
`

function errors(source: string) {
  return compileModule(source, { emit: false }).diagnostics.map((d) => d.message)
}

it('registers classes, inherited properties, aliases and event payloads before markup checking', () => {
  const source = scene.replace('fontSize={14}', 'fontSize={14} x={5}')

  expect(errors(source)).toEqual([])
  expect(browser(source, null, { markup: true, emit: false }).diagnostics).toEqual([])
  expect(errors(source.replace('fontSize={14}', 'fontSize="bad"'))).toContain(
    'cannot use string as number for attribute "fontSize" of <text>',
  )
  expect(errors(source.replace('event.x', 'event.missing'))).toContain(
    'Tap has no member "missing"',
  )
  expect(errors(source.replace('x={5}', 'y={5}'))).toContain('<text> has no attribute "y"')
  expect(errors(source.replace('onTap={count += event.x}', 'onClick={count++}'))).toContain(
    '<text> has no attribute "onClick"',
  )
})

it('keeps tag names local and does not interpret scene text as SVG', () => {
  const source = scene + 'comp Svg() { return <svg><text>OK</text></svg> }'

  expect(errors(source)).toEqual([])
  expect(
    errors(source.replace('<container>', '<div>').replace('</container>', '</div>'))[0],
  ).toContain('unknown custom element <div>')
  expect(errors(source.replace('fontSize={14}', 'fontSize={true}'))[0]).toContain('number')
  expect(compileModule(source + 'const view = <View/>').code).toContain('new Text2D()')
})

it('checks child types separately from component result types', () => {
  const bridge = `
comptime dec canvas(target Component) { target.markup.children(Node2D) }
@canvas
comp Canvas(children Content) { return <canvas/> }
comp Board() { return <div><Canvas><View/></Canvas></div> }
`
  const source = scene + bridge

  expect(errors(source)).toEqual([])
  expect(errors(source.replace('<Canvas><View/></Canvas>', '<View/>'))[0]).toContain('DOM content')
  expect(errors(source.replace('<View/>', '<div/>'))[0]).toContain('expected child Node2D')
  expect(errors(source.replace('<View/>', '{if true { <div/> }}'))[0]).toContain(
    'expected child Node2D',
  )
  expect(errors(source.replace('markup.result(Node2D)', 'markup.result(Text2D)'))[0]).toContain(
    'expected component result Text2D',
  )

  const program = parse(
    source.replace('comp View', 'export comp View').replace('comp Canvas', 'export comp Canvas'),
  ).program
  const result = check(program)

  expect(typeToString(result.exports.components!.get('View')!.result!)).toBe('Node2D')
  expect(typeToString(result.exports.components!.get('Canvas')!.props.get('children')!.type)).toBe(
    'Node2D[]',
  )
})

it('checks nested children and rejects unknown or conflicting registrations', () => {
  expect(errors(scene.replace('{count}', '<container/>'))[0]).toContain('only text')
  expect(
    errors(
      scene
        .replace(
          'markup.element("container", Group)',
          'markup.element("container", Group).children(Text2D)',
        )
        .replace('<text fontSize={14} onTap={count += event.x}>{count}</text>', '<container/>'),
    )[0],
  ).toContain('expected child Text2D')
  expect(errors(scene.replace('style.fontSize', 'style.missing'))[0]).toContain('writable property')
  expect(
    errors(scene.replace('markup.result(Node2D)', 'markup.element("text", Group)'))[0],
  ).toContain('only once')
  expect(errors(scene.replace('markup.result(Node2D)', 'markup.result(42)'))[0]).toContain(
    'typed class constructor',
  )
})

it('completes local tags, typed attributes and events without DOM suggestions', () => {
  const at = (value: string) => {
    const text = scene.replace('<text fontSize={14} onTap={count += event.x}>{count}</text>', value)

    return complete(text.replace('‸', ''), text.indexOf('‸'), { markup: true }).items
  }
  const tags = at('<te‸/>').map((item) => item.name)

  expect(tags).toContain('text')
  expect(tags).not.toContain('div')

  const attributes = at('<text x={1} ‸/>')

  expect(attributes).toContainEqual({ name: 'fontSize', kind: 'attribute', detail: 'number' })
  expect(attributes).toContainEqual({ name: 'onTap', kind: 'attribute', detail: 'Tap' })
  expect(attributes.map((item) => item.name)).not.toContain('x')
  expect(attributes.map((item) => item.name)).not.toContain('onClick')
})

it('uses a schema from an imported decorator and preserves its class types', () => {
  const module = check(
    parse(scene.split('@scene')[0]!.replace('comptime dec scene', 'export comptime dec scene'))
      .program,
  )

  expect(module.diagnostics).toEqual([])

  const source =
    'import { scene } from "./scene.rk"\n@scene\ncomp Label() { return <text fontSize={1}>hello</text> }'
  const options = { emit: false as const, importModule: () => ({ exports: module.exports }) }

  expect(compileModule(source, options).diagnostics).toEqual([])

  const generated = compileModule(source + '\nconst label = <Label/>', { ...options, emit: true })

  expect(generated.code).toContain('import { $$scene$Text2D } from "./scene.js"')
  expect(generated.code).not.toContain('$$scene$Group')
  expect(
    compileModule(
      scene.split('@scene')[0]!.replace('comptime dec scene', 'export comptime dec scene'),
    ).code,
  ).toContain('Text2D as $$scene$Text2D')
  expect(
    compileModule(source.replace('fontSize={1}', 'fontSize="large"'), options).diagnostics[0]
      ?.message,
  ).toContain('number')
})

it('preserves the custom result across imports and calls the exported component', () => {
  const module = check(parse(scene.replace('comp View', 'export comp View')).program)
  const options = { importModule: () => ({ exports: module.exports }) }
  const source = 'import { View } from "./scene.rk"\nconst node = <View/>'

  expect(compileModule(source, { ...options, emit: false }).diagnostics).toEqual([])
  expect(compileModule(source, options).code).toContain('$$View()')
  expect(compileModule(source, options).code).not.toContain('document')
  expect(
    compileModule(source.replace('<View/>', '<div><View/></div>'), { ...options, emit: false })
      .diagnostics[0]?.message,
  ).toContain('DOM content')
})
