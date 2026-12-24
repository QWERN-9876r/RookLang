import { expect, it } from 'vitest'
import { compile } from '../src/index.ts'

async function build(source: string) {
  const result = compile(source, { runtime: 'inline' })

  expect(result.diagnostics).toEqual([])

  const module = (await import(`data:text/javascript,${encodeURIComponent(result.code)}`)) as {
    run: (...args: number[]) => unknown
  }
  const checks = module.run.toString().match(/\$\$checkInteger\(/g)?.length ?? 0

  return { run: module.run, checks }
}

it('propagates through constants, exact division, casts and signed powers', async () => {
  const { run, checks } = await build(`export func run() int32 {
    const a int32 = -24
    const b = a / 3
    return -b * 2 + (-2 as int32) ** 2
  }`)

  expect(checks).toBe(0)
  expect(run()).toBe(20)
  expect((await build('export func run() string { return (12 as int32).toString() }')).run()).toBe(
    '12',
  )
})

it('proves consecutive local updates and stops before an overflowing update', async () => {
  const { run, checks } = await build(`export func run() int32 {
    let n int32 = 10
    n += 1
    n *= 2
    n--
    n /= 3
    n++
    n **= 2
    n += 2147483647
    return n
  }`)

  expect(checks).toBe(1)
  expect(run).toThrow(RangeError)
})

it('bounds stepped counters in both directions and the whole reduction', async () => {
  for (const header of ['-5; i <= 5; i += 2', '5; i >= -5; i -= 2']) {
    const { run, checks } = await build(`export func run() int32 {
      let sum int32 = 0
      for let i int32 = ${header} { sum += i ** 2 }
      return sum
    }`)

    expect(checks).toBe(0)
    expect(run()).toBe(70)
  }
})

it('bounds a cast from a numeric range, including negative remainders', async () => {
  const { run, checks } = await build(`export func run() int32 {
    let total int32 = 10
    for i in -5..4 {
      const n = i as int32
      total -= n % 3
    }
    return total
  }`)

  expect(checks).toBe(0)
  expect(run()).toBe(13)
})

it('keeps the last counter update and unsafe intermediate sums checked', async () => {
  for (const body of [
    'for let i int32 = 2147483647; i <= 2147483647; i++ {}',
    'for let i int = -9007199254740991; i >= -9007199254740991; i-- {}',
    'let n int32 = -2147483648; for let i int32 = -1; i < 2; i++ { n += i }',
    'let n int = 9007199254740990; for i in 0..2 { n += 1 }',
  ]) {
    const { run, checks } = await build(`export func run() { ${body} }`)

    expect(checks).toBeGreaterThan(0)
    expect(run).toThrow(RangeError)
  }
})

it('keeps checks for writes to loop counters, even in an index', async () => {
  for (const change of ['i = 2147483647', 'const values = [0]; const v = values[i++]']) {
    const { run } = await build(`export func run() int32 {
      for let i int32 = 0; i < 1; i++ {
        ${change}
        return i + 2147483647
      }
      return 0
    }`)

    expect(run).toThrow(RangeError)
  }
})

it('retains checks on JS inputs while using the range after a successful check', async () => {
  const { run, checks } = await build(`export func run(n int32) int32 {
    const small = n % 101
    return small * small - 1
  }`)

  expect(checks).toBe(1)
  expect(run(-99)).toBe(9800)
  expect(() => run(0.5)).toThrow(RangeError)
  expect(() => run(Infinity)).toThrow(RangeError)
})

it('does not carry facts between shadowed bindings or across calls', async () => {
  const { run } = await build(`export func run(input int32) int32 {
    const a int32 = 1
    if input > 0 {
      const a = input
      return a + 1
    }
    return a + 1
  }`)

  expect(run(0)).toBe(2)
  expect(() => run(2147483647)).toThrow(RangeError)
})

it('preserves checked error capture and the old destination on intermediate overflow', async () => {
  const { run } = await build(`export func run() (int32, error) {
    const max int32 = 2147483647
    let dest int32 = 42
    dest, err = (max + 1) - 1
    return dest, err
  }`)

  expect(run()).toEqual([42, expect.any(RangeError)])
})

it('keeps checks for zero divisors, non-integral results and narrowing', async () => {
  for (const expr of ['n / 2', 'n % 0', 'n ** -1', 'n * n', 'n as int32']) {
    const { run } = await build(`export func run() number {
      const n int = 2147483649
      return ${expr}
    }`)

    expect(run).toThrow(RangeError)
  }
})

it('uses immutable loop bounds and unmodified locals, not captured writes', async () => {
  const safe = await build(`export func run() int32 {
    const limit int32 = 4
    let offset int32 = 1
    let total int32 = 0
    for let i int32 = 0; i < limit; i++ { total += i + offset }
    return total
  }`)

  expect(safe.checks).toBe(0)
  expect(safe.run()).toBe(10)

  const unsafe = await build(`export func run() int32 {
    let value int32 = 1
    const change = func() { value = 2147483647 }
    change()
    return value + 1
  }`)

  expect(unsafe.run).toThrow(RangeError)
})
