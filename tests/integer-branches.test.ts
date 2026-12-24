import { expect, it } from 'vitest'
import { compile } from '../src/index.ts'

async function build(source: string) {
  const result = compile(source, { runtime: 'inline' })

  expect(result.diagnostics).toEqual([])

  const { run } = (await import(`data:text/javascript,${encodeURIComponent(result.code)}`)) as {
    run: (arg: unknown) => unknown
  }
  const code = run.toString()
  const checks = code.match(/\$\$checkInteger\(/g)?.length ?? 0

  return { run, code, checks }
}

it('narrows conjunctions, reversed comparisons and nested alternatives', async () => {
  const { checks, run } = await build(`export func run(input number) int32 {
    const x = input as int32
    if -100 <= x && x < 100 {
      return x * x
    } else if x > 0 {
      return x - 1
    } else {
      return x + 1
    }
  }`)

  expect(checks).toBe(1)
  expect(run(-100)).toBe(10000)
  expect(run(100)).toBe(99)
  expect(run(-2147483648)).toBe(-2147483647)
  expect(() => run(0.5)).toThrow(RangeError)
})

it('keeps facts after an early return without leaking them outside the block', async () => {
  const { run, checks } = await build(`export func run(input number) int32 {
    const n = input as int32
    if n < 0 || n > 65536 { return 0 }
    let total int32 = 0
    for let i int32 = 0; i < n; i++ { total += i }
    return total
  }`)

  expect(checks).toBe(1)
  expect(run(65536)).toBe(2147450880)
  expect(run(65537)).toBe(0)

  const other = await build(`export func run(input number) int32 {
    const n = input as int32
    if n < 20 { if n < 0 { return 0 } }
    return n + 1
  }`)

  expect(() => other.run(2147483647)).toThrow(RangeError)
})

it('narrows the evaluated side of short circuits and conditional expressions', async () => {
  const { checks, run } = await build(`export func run(input number) int32 {
    const n = input as int32
    if n < 2147483647 && n + 1 == 0 { return 42 }
    return n < 0 ? n + 1 : n - 1
  }`)

  expect(checks).toBe(1)
  expect(run(-1)).toBe(42)
  expect(run(2147483647)).toBe(2147483646)
})

it('does not infer integrality from comparisons of untrusted inputs', async () => {
  const { run } = await build(`export func run(n int32) int32 {
    if n >= 0 && n < 100 { return n + 1 }
    return 0
  }`)

  expect(() => run(1.5)).toThrow(RangeError)
})

it.each(['i++', 'i += 1'])('guards the triangular sum once for %s', async (update) => {
  const { code, run } = await build(`export func run(n int32) int32 {
    let total int32 = 0
    for let i int32 = 0; i < n; ${update} { total += i }
    return total
  }`)

  expect(code).toContain('n <= 65536')
  expect(code.split('else')[0]).not.toContain('$$checkInteger')
  expect(run(65536)).toBe(2147450880)
  expect(() => run(65537)).toThrow(RangeError)
  expect(run(2.5)).toBe(3)
  expect(run(-4)).toBe(0)

  let calls = 0

  expect(
    run({
      valueOf: () => {
        calls++

        return 3
      },
    }),
  ).toBe(3)
  expect(calls).toBe(4)
})

it('keeps intermediate overflow and partial results in the checked loop', async () => {
  const { run, code } = await build(`export func run(n int) int {
    let sum int = 9007199254740988
    for let i int = n; i > 0; i-- { sum += i }
    return sum
  }`)

  expect(code).toContain('n <= 2')
  expect(run(2)).toBe(Number.MAX_SAFE_INTEGER)
  expect(() => run(3)).toThrow(RangeError)
  expect(() => run(1.5)).toThrow(RangeError)
})

it('bounds both branches and keeps checks on intermediate products', async () => {
  const { run, code } = await build(`export func run(n int32) int32 {
    let total int32 = 0
    for let i int32 = 0; i < n; i++ {
      if i < 3 { total += 2 } else { total -= i }
    }
    return total
  }`)

  expect(code).toContain('typeof n')
  expect(run(5)).toBe(-1)
  expect(() => run(65538)).toThrow(RangeError)

  const product = await build(`export func run(n number) int32 {
    let sum int32 = 0
    for i in 0..n {
      const x = i as int32
      sum += (x * x) % 2
    }
    return sum
  }`)

  expect(product.code).toContain('n <= 46341')
  expect(product.run(46341)).toBe(23170)
  expect(() => product.run(46342)).toThrow(RangeError)
})

it('does not hoist effectful bounds, mutation or calls out of the loop', async () => {
  const { run, code } = await build(`export func run(limit func() int32) int32 {
    let total int32 = 0
    for let i int32 = 0; i < limit(); i++ { total += i }
    return total
  }`)

  let calls = 0

  expect(
    run(() => {
      calls++

      return 3
    }),
  ).toBe(3)
  expect(calls).toBe(4)
  expect(code).not.toContain('typeof limit')

  const writes = await build(`export func run(n int32) int32 {
    let total int32 = 0
    for let i int32 = 0; i < n; i++ { n--; total += i }
    return total
  }`)

  expect(writes.run(10)).toBe(10)
  expect(writes.code).not.toContain('typeof n')
})

it.each(['0; i <= n; i++', '1; i <= n; i++', 'n; i >= 1; i--', 'n; i >= 0; i -= 1'])(
  'counts inclusive endpoints for %s',
  async (header) => {
    const { code, run } = await build(`export func run(n int32) int32 {
    let sum int32 = 0
    for let i int32 = ${header} { sum += i }
    return sum
  }`)

    expect(code).toContain('n <= 65535')
    expect(run(65535)).toBe(2147450880)
    expect(() => run(65536)).toThrow(RangeError)
    expect(run(0)).toBe(0)
  },
)

it('uses both checked endpoints in a stepped loop', async () => {
  const { run, checks } = await build(`export func run(input number) int32 {
    const x = input as int32
    if x < 0 || x > 100 { return 0 }
    const end = x + 10
    let total int32 = 0
    for let i int32 = x; i < end; i += 2 { total += i }
    return total
  }`)

  expect(checks).toBe(1)
  expect(run(99)).toBe(515)
})

it('preserves the failing iteration and the surrounding catch', async () => {
  const { run } = await build(`export func run(n int32) int32 {
    try {
      let sum int32 = 2147483644
      for let i int32 = 0; i < n; i++ { sum += i }
      return sum
    } catch err {
      return -1
    }
  }`)

  expect(run(3)).toBe(2147483647)
  expect(run(4)).toBe(-1)

  let comparisons = 0

  expect(
    run({
      valueOf() {
        comparisons++

        return 8
      },
    }),
  ).toBe(-1)
  expect(comparisons).toBe(4)
})
