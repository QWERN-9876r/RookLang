import { expect, it } from 'vitest'
import { compileModule } from '../src/compiler/compile.ts'

const source = `
func square(x number) number { return x * x }
comptime func area(n number) number { return square(n) }
const size = area(12)
`

it('evaluates ordinary helpers and keeps only runtime uses', () => {
  expect(compileModule(source).code).toBe('const size = 144;\n')

  const result = compileModule(source + 'console.log(square(size))')

  expect(result.code).toContain('function square')
  expect(result.code).not.toContain('function area')
})

it('evaluates recursion and local constants', () => {
  const result = compileModule(`
comptime func factorial(n number) number {
  if n <= 1 { return 1 }
  const next = n - 1
  return n * factorial(next)
}
const result = factorial(5)
`)

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('120')
})

it('reports unavailable values even in check-only mode', () => {
  const result = compileModule(source + 'let n = 2\nconst bad = area(n)', { emit: false })

  expect(result.diagnostics[0]?.message).toContain('runtime value')
  expect(result.diagnostics[0]?.related).toHaveLength(1)
})

it('rejects indirect calls and effects', () => {
  expect(compileModule(source + 'const f = area').diagnostics[0]?.message).toContain('directly')
  expect(
    compileModule('comptime func log() number { console.log(1); return 1 }\nconst x = log()')
      .diagnostics.length,
  ).toBeGreaterThan(0)
})

it('bounds recursion', () => {
  const result = compileModule(
    'comptime func loop(n number) number { if n == 0 { return 0 }; return loop(n + 1) }\nconst x = loop(1)',
  )

  expect(result.diagnostics[0]?.message).toContain('recursion')
})

it('materializes a table with matching browser output', async () => {
  const { compile } = await import('../src/browser.ts')
  const program = `
func twice(n number) number { return n * 2 }
const limit = 4
const table = comptime {
  let values number[] = []
  for let i = 0; i < limit; i++ {
    values.push(twice(i))
  }
  return values
}
const last = comptime { return table[table.length - 1] }
`
  const result = compileModule(program)

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('const table = [0, 2, 4, 6];')
  expect(result.code).toContain('const last = 6;')
  expect(result.code).not.toContain('function twice')
  expect(compile(program).code).toBe(result.code)
})

it('isolates local names and evaluates nested blocks', () => {
  const result = compileModule(`
const n = 5
const value = comptime {
  let n = 2
  n += comptime { return n * 3 }
  return n
}
const other = comptime { return n }
`)

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('const value = 8;')
  expect(result.code).toContain('const other = 5;')
})

it('rejects external mutations, unknown inputs and missing results', () => {
  for (const program of [
    'const xs = [1]\nconst bad = comptime { const alias = xs; alias.push(2); return alias }',
    'const bad = comptime { let n = 1; return comptime { n++; return n } }',
    'let n = 1\nconst bad = comptime { return n }',
    'const bad = comptime { const n = 1 }',
    'const bad number = comptime { return "text" }',
    'const bad = comptime { return { name: "test" } }',
    'const bad = comptime { for {} }',
  ]) {
    expect(compileModule(program).diagnostics.length, program).toBeGreaterThan(0)
  }
})
