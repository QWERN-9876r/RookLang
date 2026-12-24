import { expect, it } from 'vitest'
import { compile } from '../src/index.ts'

async function inline<T>(source: string): Promise<T> {
  const { code, diagnostics } = compile(source, { runtime: 'inline' })

  expect(diagnostics).toEqual([])

  return (await import(`data:text/javascript,${encodeURIComponent(code)}`)) as T
}

it('keeps the order and number of JS property reads when decoding union variants', async () => {
  const { run } = await inline<{ run(this: void, value: unknown): [unknown, Error | null] }>(`
type Circle { label string; kind "circle"; radius number }
type Square { label string; kind "square"; side number }
type Shape Circle | Square
export func run(input any) (Shape, error) { return decode<Shape>(input) }
`)
  const reads: string[] = []
  const value = {
    get label() {
      reads.push('label')

      return 'valid'
    },
    get kind() {
      reads.push('kind')

      return 'square'
    },
    get side() {
      reads.push('side')

      return 4
    },
  }
  const [decoded, error] = run(value)

  expect(error).toBeNull()
  expect(decoded).toBe(value)
  expect(reads).toEqual(['kind', 'kind', 'label', 'side'])
})

it('evaluates a compiled select’s mixed operands once and in source order', async () => {
  const { run } = await inline<{ run(this: void, note: (n: number) => void): Promise<number> }>(`
export async func run(note func(number)) number {
    const sink = chan<number>(1)
    const source = chan<number>(1)
    func outbound() chan<- number { note(1); return sink }
    func data() number { note(2); return 42 }
    func inbound() <-chan number { note(3); return source }
    select {
    case outbound() <- data(): note(4)
    case _ = <-inbound(): note(5)
    default: note(6)
    }
    return <-sink
}
`)
  const notes: number[] = []

  await expect(run((n) => notes.push(n))).resolves.toBe(42)
  expect(notes).toEqual([1, 2, 3, 4])
})

const slots = `
export async func run(note func(number)) number {
    const a = chan<number>(1)
    const b = chan<number>(1)
    a <- 7
    note(<-a)
    b <- 0
    note(1)
    select {
    case x = <-a: note(x)
    case y, ok = <-b: if ok { note(y) }
    }
    select {
    case <-a: return 1
    case <-b: return 2
    default: return 3
    }
}
`

it('specializes private slots and yields once for a ready select', async () => {
  const { code } = compile(slots)

  expect(code).toContain('$$putSlot(')
  expect(code).toContain('$$takeSlot(')
  expect(code).toContain('$$pickSlot(')
  expect(compile(slots, { trace: true }).code).not.toContain('$$slotOf(')

  for (const source of [slots, slots.replaceAll('chan<number>(1)', 'chan<number>(2)')]) {
    const { run } = await inline<{ run(this: void, note: (n: number) => void): Promise<number> }>(
      source,
    )
    const order: number[] = []

    const result = await run((n) => {
      order.push(n)
      if (n === 1)
        queueMicrotask(() => {
          order.push(2)
          queueMicrotask(() => {
            order.push(3)
            queueMicrotask(() => order.push(4))
          })
        })
    })

    expect(result).toBe(3)
    expect(order).toEqual([7, 1, 2, 0, 3, 4])
  }
})

it('keeps the normal channel path for closure, aliases, captures and shadowing', () => {
  for (const body of [
    'close(a)\nreturn <-a',
    'const alias = a\nalias <- 4\nreturn <-a',
    'async func fill() { a <- 4 }\nawait fill()\nreturn <-a',
    'if true { const a = chan<number>(2)\na <- 4 }\na <- 3\nreturn <-a',
  ]) {
    const source = `export async func run() number {
      const a = chan<number>(1)
      ${body}
    }`
    const { code, diagnostics } = compile(source)

    expect(diagnostics).toEqual([])
    expect(code).not.toContain('$$slotOf(')
  }
})
