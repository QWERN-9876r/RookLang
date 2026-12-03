import { describe, expect, it } from 'vitest'
import { compile } from '../src/index.ts'

describe('removed 0.x syntax', () => {
  it.each([
    'let xs []string = []',
    'const data = []byte("rook")',
    'const xs = make([]float64, 2)',
    'comp A() { mount() { console.log("mounted") }; return <p /> }',
    `dec d() { public const value = "ok" }
@d
comp A() { return <p>{get(@d.value)}</p> }`,
  ])('rejects %s', (source) => {
    const result = compile(source, { markup: true })

    expect(result.diagnostics.length).toBeGreaterThan(0)
    expect(result.code).toBe('')
    expect(result.warnings).toEqual([])
  })
})
