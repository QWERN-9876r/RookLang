import { expect, it } from 'vitest'
import { compile } from '../src/index.ts'

function generated(source: string) {
  const { code, diagnostics } = compile(source)

  expect(diagnostics).toEqual([])

  return code
}

it('emits scalar bindings in loops and evaluates each initializer in its original order', async () => {
  const code = generated(`
export func run(next func(number) number) number {
    let total = 0
    for i in 0..2 {
        const pair = { left: next(1), unused: next(2), right: next(3) }
        const row = [pair["right"], pair.left, next(4)]
        total += row[0] + row[1] + row.length
    }
    return total
}
`)

  expect(code).not.toContain('const pair =')
  expect(code).not.toContain('const row =')
  expect(code).toContain('const $$0 = next(1), $$1 = next(2), $$2 = next(3);')

  const { run } = (await import(`data:text/javascript,${encodeURIComponent(code)}`)) as {
    run: (next: (n: number) => number) => number
  }
  const calls: number[] = []

  expect(run((n) => (calls.push(n), n))).toBe(14)
  expect(calls).toEqual([1, 2, 3, 4, 1, 2, 3, 4])
  calls.length = 0
  expect(() =>
    run((n) => {
      calls.push(n)
      if (n === 2) throw new RangeError('initializer')

      return n
    }),
  ).toThrow('initializer')
  expect(calls).toEqual([1, 2])
})

it.each([
  ['alias', 'const alias = value\n    return alias.x'],
  ['identity', 'return value == value ? 1 : 0'],
  ['write', 'value.x = 2\n    return value.x'],
  ['capture', 'const read = () => value.x\n    return read()'],
  ['unknown call', 'consume(value)\n    return value.x'],
  ['dynamic index', 'return (value as any)[key]'],
  [
    'Map key',
    'const entries Map<any, number> = new Map()\n    entries.set(value, 1)\n    return value.x',
  ],
])('keeps object identity for %s', (_kind, body) => {
  const code = generated(`
export func run(consume func(any), key string) number {
    const value = { x: 1 }
    ${body}
}
`)

  expect(code).toContain('const value = { x: 1 };')
})

it('keeps values sent through channels', () => {
  const code = generated(`
export async func run(out chan<- { x number }) number {
    const value = { x: 1 }
    out <- value
    return value.x
}
`)

  expect(code).toContain('const value = { x: 1 };')
})

it('keeps method receivers, inferred function names, and typed arrays', () => {
  const code = generated(`
export func run(get func() number) number {
    const receiver = { call: get }
    const callback = { call: () => 1 }
    const bytes byte[] = [1, 2]
    return receiver.call() + (callback.call as any).name.length + bytes[0]
}
`)

  expect(code).toContain('const receiver = { call: get };')
  expect(code).toContain('const callback = { call: () => 1 };')
  expect(code).toContain('const bytes = new Uint8Array([1, 2]);')
})
