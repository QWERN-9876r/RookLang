import { beforeAll, expect, it } from 'vitest'
import { loadGrammar, scopeOf, scopesOf } from './textmate.ts'
import { compileModule } from '../src/compiler/compile.ts'
import { compile } from '../src/browser.ts'
import { parse } from '../src/compiler/parser/parser.ts'

const move = `
func offset(i number) number { return i * 8 }
comptime func move(x Code<number>, i number) Code<number> {
  return quote { $x + \${offset(i)} }
}
`

it('parses both splice forms inside a quote and keeps ordinary dollar names', () => {
  const { program, diagnostics } = parse(
    'const $x = 2\nconst y = comptime { return quote { $x + ${1 + 2} } }',
  )

  expect(diagnostics).toEqual([])
  expect(program.body[0]).toMatchObject({ names: [{ name: '$x' }] })
  expect(program.body[1]).toMatchObject({
    values: [
      {
        body: {
          body: [
            {
              values: [
                {
                  kind: 'QuoteExpression',
                  expression: {
                    left: { kind: 'SpliceExpression', expression: { name: 'x' } },
                    right: { kind: 'SpliceExpression', expression: { kind: 'BinaryExpression' } },
                  },
                },
              ],
            },
          ],
        },
      },
    ],
  })
})

it('captures a runtime expression and evaluates a scalar splice in both compilers', () => {
  const source = move + 'let x = 2\nconst position = move(x, 3)'
  const result = compileModule(source)

  expect(result.diagnostics).toEqual([])
  expect(result.code).toBe('let x = 2;\nconst position = x + 24;\n')
  expect(compile(source).code).toBe(result.code)
})

it('preserves precedence, repeated evaluation and nested code', () => {
  const result = compileModule(`
func next() number { return 2 }
comptime func twice(x Code<number>) Code<number> { return quote { $x + $x } }
const x = twice(next())
const y = comptime { return quote { \${twice(quote { 1 })} * 3 } }
`)

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('next() + next()')
  expect(result.code).toContain('(1 + 1) * 3')
})

it('freshens template locals and inserts statement blocks', () => {
  const result = compileModule(`
comptime func store(xs Code<number[]>, value Code<number>) Code<void> {
  return quote {
    const x = $value
    $xs[0] = x + x
  }
}
const data = [0]
let x = 3
store(data, x)
store(data, x + 1)
`)

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('const $$quote1 = x;')
  expect(result.code).toContain('const $$quote2 = x + 1;')
  expect(result.code).toContain('data[0] = $$quote1 + $$quote1;')
})

it('inserts strings as literals and keeps runtime imports', () => {
  const result = compileModule(`
import { show } from "ui"
comptime func message(text string) Code<void> { return quote { show($text) } }
message("a\\"b")
`)

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('import { show } from "ui"')
  expect(result.code).toContain('show("a\\"b")')
})

it('rejects mismatched types, missing inputs and escaping code', () => {
  for (const source of [
    move + 'const x = move("bad", 1)',
    move + 'let n = 1\nconst x = move(1, n)',
    'comptime func bad() Code<number> { return quote { "text" } }',
    'const x = quote { 1 }',
    'comptime func log() Code<void> { return quote { console.log(1) } }\nconst x = log()',
    'comptime func f(x Code<number>) Code<number> { return quote { $missing } }',
    'comptime func bad() Code<number> { return quote { 1 } }\nconst f = bad',
  ]) {
    expect(compileModule(source).diagnostics.length, source).toBeGreaterThan(0)
  }
})

beforeAll(loadGrammar)
it('highlights splices only in quote', () => {
  const source = 'quote { $value + ${offset(2)} }'

  expect(scopeOf(source, 'quote')).toBe('keyword.control')
  expect(scopesOf(source, '$')).toEqual([
    'punctuation.definition.splice',
    'punctuation.definition.splice',
  ])
  expect(scopeOf('const $value = 1', '$value')).not.toBe('punctuation.definition.splice')
})

it('composes statement fragments and supports generic code parameters', () => {
  const result = compileModule(`
comptime func id<T any>(x Code<T>) Code<T> { return quote { $x } }
comptime func write(xs Code<number[]>) Code<void> {
  const first = quote { $xs[0] = 1 }
  return quote {
    $first
    $xs[1] = 2
  }
}
const xs = [0, 0]
write(xs)
const label = id("ok")
`)

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('xs[0] = 1;')
  expect(result.code).toContain('xs[1] = 2;')
  expect(result.code).toContain('const label = "ok";')
})

it('keeps identity splices and detects shadowing of free names', () => {
  const result = compileModule(`
comptime func id(x Code<number>) Code<number> { return quote { $x } }
let x = 1
const y = id(x)
`)

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('const y = x;')

  const shadow = compileModule(`
const n = 1
comptime func value() Code<number> { return quote { n + 1 } }
func test(n number) number { return value() }
`)

  expect(shadow.diagnostics[0]?.message).toContain('shadowing')
  expect(
    compileModule('func bad(x Code<number>) number { return 1 }').diagnostics.length,
  ).toBeGreaterThan(0)
})
