import { describe, expect, it } from 'vitest'
import { compile } from '../src/index.ts'

const TYPES = `struct Vec3 {
    x, y, z int
}
export struct Product {
    price int32
}`

describe('scalar integer types', () => {
  it('checks signed literal bounds in structure fields', () => {
    const diagnostics = (source: string) =>
      compile(`${TYPES}\n${source}`).diagnostics.map((diagnostic) => diagnostic.message)

    expect(
      diagnostics(`const point = Vec3{x: -9007199254740991, y: 0, z: 9007199254740991}
const product = Product{price: -2147483648}`),
    ).toEqual([])
    expect(diagnostics('const p = Vec3{x: 9007199254740992, y: 0, z: 0}')[0]).toContain('int')
    expect(diagnostics('const p = Product{price: 2147483648}')[0]).toContain('int32')
    expect(diagnostics('const p = Product{price: 1.5}')[0]).toContain('int32')
  })

  it('checks dynamic narrowing and keeps int32 arrays typed', async () => {
    const compiled = compile(
      `export func narrow(value number) int32 {
    return value as int32
}
export const numbers = make(int32[], 4)
export func parse(text string) int32 {
    const value, err = decode<int32>(text)
    if err != null {
        throw err
    }
    return value
}`,
      { runtime: 'inline' },
    )

    expect(compiled.diagnostics).toEqual([])

    const output = (await import(`data:text/javascript,${encodeURIComponent(compiled.code)}`)) as {
      narrow: (value: number) => number
      numbers: Int32Array
      parse: (source: string) => number
    }

    expect(output.narrow(-2147483648)).toBe(-2147483648)
    expect(() => output.narrow(2147483648)).toThrow(RangeError)
    expect(() => output.narrow(1.5)).toThrow(RangeError)
    expect(output.numbers).toBeInstanceOf(Int32Array)
    expect(output.numbers.length).toBe(4)
    expect(output.parse('10')).toBe(10)
    expect(() => output.parse('2147483648')).toThrow('expected int32')
  })
})
