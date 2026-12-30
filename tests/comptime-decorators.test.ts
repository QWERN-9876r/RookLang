import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, it } from 'vitest'
import { loadGrammar, scopeOf } from './textmate.ts'
import { compileModule } from '../src/compiler/compile.ts'
import { compile } from '../src/index.ts'
import { compile as browser } from '../src/browser.ts'
import { parse } from '../src/compiler/parser/parser.ts'
import { check } from '../src/compiler/checker/checker.ts'

const trace = `
import { Function } from "rooklang/compiler"
export comptime dec trace(target Function, label string) {
  target.before(quote { console.log($label, \${target.name}) })
}
`
const example = `
@trace("first")
@trace("second")
export func square(x number) number { return x * x }
`

it('parses comptime decorators and decorated functions without markup', () => {
  const result = parse(trace + example, { markup: false })

  expect(result.diagnostics).toEqual([])
  expect(result.program.body[1]).toMatchObject({
    kind: 'DecoratorDeclaration',
    comptime: true,
    exported: true,
  })
  expect(result.program.body[2]).toMatchObject({
    kind: 'FuncDeclaration',
    decorators: [{ name: { name: 'trace' } }, { name: { name: 'trace' } }],
  })
})

it('expands in order and erases compiler imports and decorators', () => {
  const result = compileModule(trace + example, { markup: false, declarations: true })

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain(
    'console.log("first", "square");\n  console.log("second", "square");',
  )
  expect(result.code).not.toMatch(/compiler|trace|\$\$dec/)
  expect(result.declarations).toContain('square')
  expect(result.declarations).not.toMatch(/compiler|trace/)
  expect(browser(trace + example).code).toBe(result.code)
})

it('inspects parameters and checks generated results', () => {
  const source = `
import { Function } from "rooklang/compiler"
comptime dec twice(target Function) {
  if target.params.length != 1 { target.diagnostics.error("expected one parameter") }
  target.replace(quote { \${target.params[0].value} * 2 })
}
@twice
func twiceValue(x number) number { return 0 }
`

  expect(compileModule(source).code).toContain('return x * 2;')
  expect(
    compileModule(
      source.replace('x number) number', 'x number) string').replace('return 0', 'return "ok"'),
    ).diagnostics[0]?.message,
  ).toContain('string')

  const conflict = compileModule(source.replace('@twice', '@twice\n@twice'))

  expect(conflict.diagnostics[0]?.message).toContain('only one')
  expect(conflict.diagnostics[0]?.related).toHaveLength(1)
})

it('reports diagnostics at the use even in check-only mode', () => {
  const source = `
import { Function } from "rooklang/compiler"
comptime dec checkName(target Function) {
  target.diagnostics.warning(target.name)
  target.diagnostics.error("choose another name")
}
@checkName
func run() {}
`
  const result = compileModule(source, { emit: false })

  expect(result.warnings[0]?.message).toBe('run')
  expect(result.diagnostics[0]).toMatchObject({
    start: source.indexOf('@checkName'),
    message: 'choose another name',
  })
})

it('keeps ordinary component decorators and exposes component metadata', () => {
  const result = compileModule(`
import { Component } from "rooklang/compiler"
comptime dec inspect(target Component) {
  for field in target.states {
    target.before(quote { console.log(\${target.props[0].name}, \${field.name}) })
  }
}
dec ordinary() { public const label = "Hello" }
@inspect
@ordinary
comp View(title string) {
  state count = 0
  return <p>{@ordinary.label}{title}{count}</p>
}
document.body.append(<View title="World"/>)
`)

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('console.log("title", "count")')
  expect(result.code).toContain('Hello')
})

it('rejects unsupported API calls, wrong targets, invalid arguments and effects', () => {
  for (const source of [
    trace + '@trace(1)\nfunc f() {}',
    trace + '@trace\nfunc f() {}',
    trace + '@trace("ok")\ncomp A() { return <p/> }',
    trace.replace('target.before', 'target.unknown') + example,
    trace.replace(
      'target.before(quote { console.log($label, ${target.name}) })',
      'console.log(label)',
    ) + example,
    trace.replace('target.before(quote { console.log($label, ${target.name}) })', 'for {}') +
      example,
    'import { Function } from "rooklang/compiler"\ncomptime dec bad(x number) {}',
  ])
    expect(compileModule(source).diagnostics.length, source).toBeGreaterThan(0)
})

it('uses exported source decorators without running JS from the package', () => {
  const root = mkdtempSync(join(tmpdir(), 'rook-dec-'))
  const pkg = join(root, 'node_modules', 'trace-kit')

  mkdirSync(pkg, { recursive: true })
  writeFileSync(join(root, 'package.json'), '{}')
  writeFileSync(
    join(pkg, 'package.json'),
    JSON.stringify({ name: 'trace-kit', exports: { './index.rk': './index.rk' } }),
  )

  const file = join(pkg, 'index.rk')
  const source = 'import { trace } from "trace-kit/index.rk"\n' + example
  const build = () => compile(source, { filename: join(root, 'main.rk') })

  writeFileSync(file, trace)

  const first = build()

  expect(first.diagnostics).toEqual([])
  expect(first.code).toContain('console.log("first", "square")')
  expect(first.code).not.toContain('trace-kit')
  writeFileSync(file, trace.replace('console.log', 'console.warn'))
  expect(build().code).toContain('console.warn("first", "square")')
})

it('exports decorator metadata separately from values', () => {
  const result = check(parse(trace).program)

  expect(result.exports.comptimeDecorators?.has('trace')).toBe(true)
  expect(result.exports.values.has('trace')).toBe(false)
})

it('keeps helper functions only when generated or runtime code needs them', () => {
  const source = `
import { Function } from "rooklang/compiler"
func label(name string) string { return "call " + name }
comptime dec trace(target Function) {
  target.before(quote { console.log(\${label(target.name)}) })
}
@trace
func f() {}
`
  const result = compileModule(source)

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('console.log("call f")')
  expect(result.code).not.toContain('function label')
  expect(compileModule(source + 'console.log(label("f"))').code).toContain('function label')
})

it('compiles named reexports and aliases without runtime imports', () => {
  const pkg = check(parse(trace).program)
  const barrel = check(parse('export { trace as log } from "./trace.rk"').program, {
    importModule: () => ({ exports: pkg.exports }),
  })
  const result = compileModule('import { log as trace } from "./barrel.rk"\n' + example, {
    importModule: () => ({ exports: barrel.exports }),
  })

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('console.log("first", "square")')
  expect(result.code).not.toContain('barrel')
  expect(result.dependencies).toContain('./barrel.rk')
})

beforeAll(loadGrammar)
it('highlights the declaration and use of a comptime decorator', () => {
  expect(scopeOf(trace, 'comptime')).toBe('storage.type.function')
  expect(scopeOf(trace, 'dec')).toBe('storage.type.decorator')
  expect(scopeOf(example, 'trace')).toBe('entity.name.function.decorator')
})
