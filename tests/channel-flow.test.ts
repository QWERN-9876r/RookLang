import { expect, it } from 'vitest'
import { compile } from '../src/index.ts'

const program = `
export async func run(n number) number {
    const a = chan<number>(1)
    const b = chan<number>(1)
    let sum = 0
    for i in 0..n {
        a <- i
        const first, ok = <-a
        if ok { sum += first }
        if i % 2 == 0 { a <- i } else { b <- i }
        select {
        case x, open = <-b: if open { sum += x * 10 }
        case y = <-a: sum += y
        default: return -1
        }
    }
    close(a)
    close(b)
    return sum
}`

function generated(source: string) {
  const { code, diagnostics } = compile(source, { runtime: 'inline' })

  expect(diagnostics).toEqual([])

  return code
}

async function load(source: string) {
  const code =
    generated(source) +
    '\nexport const created = () => globalThis[Symbol.for("rook.threads")].channels'

  return (await import(`data:text/javascript,${encodeURIComponent(code)}`)) as {
    created(): number
    run(this: void, n: number): Promise<number>
  }
}

it('forwards one live message across branches and balanced loop iterations', async () => {
  const code = compile(program).code

  expect(code).toContain('let $$payload, $$route;')
  expect(code).not.toContain('$$pickSlot')
  expect(compile(program, { trace: true }).code).not.toContain('$$payload')

  const fast = await load(program)
  const general = await load(program.replaceAll('chan<number>(1)', 'chan<number>(2)'))

  for (const n of [0, 1, 2, 9]) {
    expect(await fast.run(n)).toBe(await general.run(n))
  }
})

it('preserves the send, receive and select turns without allocating channels', async () => {
  const fast = await load(program)
  const general = await load(program.replaceAll('chan<number>(1)', 'chan<number>(2)'))
  const turns = async (run: typeof fast.run) => {
    let count = 0
    const result = run(1).then(() => count)

    for (; count < 10; count++) await Promise.resolve()

    return result
  }

  expect(await turns(fast.run)).toBe(await turns(general.run))

  const before = fast.created()

  expect(await fast.run(2)).toBe(11)
  expect(fast.created()).toBe(before)
  await general.run(2)
  expect(general.created()).toBe(before + 2)
})

it('retains the runtime when the buffer state is uncertain or the handle escapes', () => {
  for (const body of [
    'if n > 0 { a <- 1 }\nreturn <-a',
    'for i in 0..n { a <- i }\nreturn <-a',
    'a <- 1\na <- 2\nreturn <-a',
    'a <- 1\nb <- 2\nselect { case <-a: return 1\ncase <-b: return 2 }',
    'a <- 1\nselect { case <-a: return 1\ncase <-a: return 2 }',
    'a <- 1\nclose(a)\nreturn <-a',
    'a <- 1\nconst x = <-a\nconsole.log(a)\nreturn x',
    'for i in 0..n { if n > 0 { const i = n\na <- i } else { a <- i }\nreturn <-a }\nreturn 0',
  ]) {
    const source = `export async func run(n number) number {
      const a = chan<number>(1)
      const b = chan<number>(1)
      ${body}
    }`

    expect(generated(source), body).not.toContain('$$payload')
  }
})

it('resumes a scalar select after one send and one select turn, just like a buffered pair', async () => {
  const source = `
export async func pick(note func(number)) {
    const a = chan<number>(1)
    const b = chan<number>(1)
    note(0)
    b <- 7
    select {
    case x = <-a: note(x)
    case y = <-b: note(y)
    }
}`

  expect(compile(source).code).toContain('$$route')
  for (const capacity of [1, 2]) {
    const code = generated(source.replaceAll('chan<number>(1)', `chan<number>(${capacity})`))
    const { pick } = (await import(`data:text/javascript,${encodeURIComponent(code)}`)) as {
      pick(this: void, note: (value: number) => void): Promise<void>
    }
    const order: number[] = []
    const compete = (turn: number) => {
      order.push(turn)
      if (turn < 3) queueMicrotask(() => compete(turn + 1))
    }

    await pick((value) => {
      if (value === 0) queueMicrotask(() => compete(1))
      else order.push(value)
    })

    // One send and one select turn put the case between tasks 2 and 3.
    expect(order).toEqual([1, 2, 7, 3])
  }
})

it('shares matching consumers and evaluates the sending condition exactly once', async () => {
  const source = `
export async func run(n number) number {
    const a = chan<number>(1)
    const b = chan<number>(1)
    let sum = 0
    let calls = 0
    func choose() bool {
        calls++
        return n > 0
    }
    if choose() { a <- 3 } else { b <- 8 }
    select {
    case x = <-a: sum += x
    case x = <-b: sum += x
    }
    return calls * 100 + sum
}`
  const code = compile(source).code

  expect(code).toContain('const $$side = choose();')
  expect(code).not.toContain('$$route')
  expect(code).not.toContain('switch (')

  const fast = await load(source)

  expect(await fast.run(1)).toBe(103)
  expect(await fast.run(0)).toBe(108)

  const different = source.replace('<-b: sum += x', '<-b: sum -= x')

  expect(compile(different).code).toContain('switch ($$case)')
  expect(await (await load(different)).run(0)).toBe(92)
})
