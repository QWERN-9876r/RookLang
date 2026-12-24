import { compile as browserCompile } from '../src/browser.ts'
import { describe, expect, it } from 'vitest'
import { compile } from '../src/index.ts'

async function run(source: string) {
  const result = compile(source, { runtime: 'inline' })

  expect(result.diagnostics).toEqual([])

  return import(`data:text/javascript,${encodeURIComponent(result.code)}`) as Promise<{
    run: (...args: unknown[]) => unknown
  }>
}

describe.each(['int', 'int32'])('checked %s arithmetic', (type) => {
  const max = type === 'int' ? Number.MAX_SAFE_INTEGER : 2147483647
  const min = type === 'int' ? -max : -2147483648

  it.each([
    ['+', 8, 2, 10, max, 1],
    ['-', 8, 2, 6, min, 1],
    ['*', 8, 2, 16, max, 2],
    ['/', 8, 2, 4, 7, 2],
    ['%', 8, 3, 2, 8, 0],
    ['**', 8, 2, 64, 2, 54],
  ] as const)('checks %s and compound updates', async (op, x, y, expected, a, b) => {
    for (const body of [`return x ${op} y`, `x ${op}= y; return x`]) {
      const module = await run(`export func run(x ${type}, y ${type}) ${type} { ${body} }`)

      expect(module.run(x, y)).toBe(expected)
      expect(() => module.run(a, b)).toThrow(RangeError)
    }
  })

  it('checks signs, literal operands on either side and updates in loops', async () => {
    const module = await run(`export func run(x ${type}) ${type} {
      let result ${type} = 10 - -x
      for let i ${type} = 0; i < 2; i++ { result += -1 }
      result *= 2
      result /= 2
      result -= 1
      return +result
    }`)

    expect(module.run(3)).toBe(10)
    expect(() => module.run(max)).toThrow(RangeError)
    if (type === 'int32') expect(() => module.run(min)).toThrow(RangeError)
  })

  it('checks both postfix directions and returns the old index', async () => {
    const module = await run(`export func run(x ${type}) number {
      const items = [10, 20]
      const old = items[x++]
      x--
      return old + x
    }`)

    expect(module.run(1)).toBe(21)
    expect(() => module.run(max)).toThrow(RangeError)

    const decrement = await run(`export func run(x ${type}) { x-- }`)

    expect(() => decrement.run(min)).toThrow(RangeError)
  })

  it('returns the error without overwriting the destination and clears it on success', async () => {
    const module = await run(`export func run(x ${type}, y ${type}) (${type}, error) {
      let result ${type} = 42
      result, err = x / 0
      if err == null { throw error("expected division by zero") }
      result, err = x / y
      return result, err
    }`)

    expect(module.run(8, 2)).toEqual([4, null])
    expect(module.run(8, 0)).toEqual([42, expect.any(RangeError)])
    expect(module.run(7, 2)).toEqual([42, expect.any(RangeError)])
  })
})

it('captures checked field arithmetic in a method', async () => {
  const module = await run(`struct Reading {
    sensor string
    raw int32
    calibrated int32 = 0
    calibrate(offset int32) error {
      calibrated, err = raw + offset
      return err
    }
  }
  export func run(raw int32, offset int32) (int32, error) {
    const reading = Reading{sensor: 'north', raw: raw}
    const err = reading.calibrate(offset)
    return reading.calibrated, err
  }`)

  expect(module.run(21, 2)).toEqual([23, null])
  expect(module.run(2147483647, 1)).toEqual([0, expect.any(RangeError)])
})

it('reads a receiver once and validates before invoking a setter', async () => {
  const module = await run(`struct Box { value int32 }
    export func run(get func() Box) { get().value += 2 }`)
  const events: string[] = []
  const get = () => {
    events.push('get')

    return {
      get value() {
        events.push('read')

        return 2147483646
      },
      set value(_value: number) {
        events.push('write')
      },
    }
  }

  expect(() => module.run(get)).toThrow(RangeError)
  expect(events).toEqual(['get', 'read'])
})

it('leaves unrelated exceptions uncaught', async () => {
  const module = await run(`export func run(f func() int32) error {
    let x int32 = 0
    x, err = f() + 1
    return err
  }`)

  expect(() =>
    module.run(() => {
      throw new Error('unrelated')
    }),
  ).toThrow('unrelated')
})

it('widens mixed integer widths but never silently narrows number or fractional operands', async () => {
  const module = await run('export func run(x int32, y int) int { return x + y }')

  expect(module.run(2147483647, 1)).toBe(2147483648)
  for (const body of [
    'x += y',
    'x *= 1.5',
    'x = 0.5 + x',
    'x = x + 2147483648',
    'x, err = y + 1',
  ]) {
    expect(compile(`func test(x int32, y number) { ${body} }`).diagnostics.length).toBeGreaterThan(
      0,
    )
  }
})

it('evaluates indexed destinations once and skips writes on overflow', async () => {
  const module = await run(`export func run(m { [string]: int32 }, key func() string) {
    m[key()] += 1
  }`)
  const map = { count: 2147483646 }
  let calls = 0
  const key = () => {
    calls++

    return 'count'
  }

  module.run(map, key)
  expect(map.count).toBe(2147483647)
  expect(() => module.run(map, key)).toThrow(RangeError)
  expect(map.count).toBe(2147483647)
  expect(calls).toBe(2)
})

it('exposes RangeError in the playground and scopes the implicit error to its block', () => {
  const source = 'func test(x int32) bool { x, err = x + 1; return err instanceof RangeError }'

  expect(browserCompile(source).diagnostics).toEqual([])
  expect(compile(source).diagnostics).toEqual([])
  expect(
    compile('func f(x int) error { if true { x, err = x + 1 }; return err }').diagnostics[0]
      ?.message,
  ).toContain('"err" is not defined')
})

it('keeps one range check for an explicit cast of an already checked result', () => {
  const result = compile('func add(x int) int { return (x + 10) as int }')

  expect(result.diagnostics).toEqual([])
  expect(result.code.match(/\$\$checkInteger\(/g)).toHaveLength(1)
})
