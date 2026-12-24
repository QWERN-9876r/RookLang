import { afterEach, expect, it, vi } from 'vitest'
import { compileModule } from '../src/compiler/compile.ts'

const runtime = '../src/runtime/index.js'
const {
  $$computeWorker,
  $$goFor,
  $$registry,
  $$transfer,
  $$pool,
  $$workerLinks,
  $$post,
  $$transferPart,
  $$workerArgs,
} = (await import(runtime)) as {
  $$computeWorker(this: void, start: unknown, slot: number, arity: number, kind: string): unknown
  $$goFor(this: void, go: unknown, name: string, items: Uint8Array): Promise<void>
  $$transfer(this: void, part: Uint8Array): Uint8Array
  $$transferPart(this: void, part: Uint8Array): Uint8Array | undefined
  $$workerArgs(
    this: void,
    args: unknown[],
    dev?: boolean,
  ): { args: unknown[]; plain: boolean; primitive: boolean }
  $$registry(this: void): { key: string; ports: Map<string, unknown> }
  $$pool(this: void): {
    compute(
      start: unknown,
      slot: number,
      name: string,
      args: unknown[],
      kind: string,
      plain?: boolean,
    ): Promise<unknown>
    call(start: unknown, name: string, args: unknown[]): Promise<unknown>
    cancel(task: Promise<unknown> | undefined): void
  }
  $$workerLinks(this: void, registry: unknown, workers: unknown[]): void
  $$post(this: void, key: string, data: unknown): void
}

afterEach(() => vi.unstubAllGlobals())

it('plans direct owners, possible relays and safe arithmetic separately', () => {
  const { code, diagnostics } = compileModule(`
func inc(n number) number { return n+1 }
async func read(c chan number) { <-c }
async func forward(c chan chan number) { <-c }
async func later(n number) number { return n }
go inc(0)
go read(chan<number>())
go forward(chan<chan number>())
go later(1)
`)

  expect(diagnostics).toEqual([])
  expect(code).toContain('["inc"]:{"ports":"none","group":"batch"}')
  expect(code).toContain('["read"]:{"ports":"owners"}')
  expect(code).toContain('["forward"]:{"ports":"relay"}')
  expect(code).toContain('["later"]:{"ports":"none"}')
})

type Job = { call: number; args: unknown[] }
type Message = Partial<Job> & { batch?: Job[]; port?: string }
function fixture(group?: string) {
  vi.stubGlobal('navigator', { hardwareConcurrency: 1 })
  vi.stubGlobal(Symbol.for('rook.threads'), undefined)

  const messages: Message[] = []
  const thread = {
    onmessage: vi.fn<(event: { data: unknown }) => void>(),
    postMessage(data: Message) {
      if ('call' in data || data.batch || data.port) messages.push(structuredClone(data))
    },
    terminate: vi.fn(),
  }
  const receive = (data: unknown) => thread.onmessage({ data })
  const plan = { ports: 'none', group }
  const start = Object.assign(
    vi.fn(() => Promise.resolve(thread)),
    { schedule: { a: plan, b: plan } },
  )
  const pool = $$pool()
  const call = (value: unknown, name = 'a'): Promise<unknown> => pool.call(start, name, [value])

  return { pool, call, receive, messages, thread, start }
}

it('shares a worker across scalar targets, with independent cancellation and errors', async () => {
  const { call, pool, receive, messages, start, thread } = fixture('batch')
  const tasks = [call(0), call(1, 'b'), call(2), call(3)]
  const outcomes = Promise.allSettled(tasks)

  pool.cancel(tasks[3])
  await Promise.resolve()
  receive({ hello: 'one' })
  expect(messages[0]?.batch?.map((job) => job.call)).toEqual([0, 1, 2])
  pool.cancel(tasks[1])
  receive({
    results: [
      { returned: 0, value: 0 },
      { returned: 1, value: 1 },
      { returned: 2, error: 'bad' },
    ],
  })
  expect(await outcomes).toMatchObject([
    { status: 'fulfilled', value: 0 },
    { status: 'rejected', reason: { message: 'goroutine cancelled' } },
    { status: 'rejected', reason: 'bad' },
    { status: 'rejected', reason: { message: 'goroutine cancelled' } },
  ])
  expect(start).toHaveBeenCalledTimes(1)
  expect(thread.terminate).not.toHaveBeenCalled()
})

it('snapshots queued typed arrays and ignores the completion of a previous suspended call', async () => {
  const { call, receive, messages } = fixture()
  const data = new Uint8Array([5])
  const tasks = [call(0), call(data), call(2)]

  data[0] = 42
  await Promise.resolve()
  receive({ hello: 'one' })
  receive({ free: 0 })
  expect(messages[1]?.args?.[0]).toEqual(new Uint8Array([5]))
  receive({ returned: 0, value: 0 })
  expect(messages).toHaveLength(2)
  receive({ returned: 1, value: 1 })
  expect(messages).toHaveLength(3)
  receive({ returned: 2, value: 2 })
  expect(await Promise.all(tasks)).toEqual([0, 1, 2])
})

it('opens one port pair for a channel delivered later and none for unrelated workers', () => {
  vi.stubGlobal(Symbol.for('rook.threads'), undefined)

  const registry = $$registry()
  const workers = ['producer', 'consumer', 'cpu', 'relay'].map((key) => {
    const thread = {
      postMessage: vi.fn((data: { through?: { close(): void } }) => data.through?.close()),
    }

    registry.ports.set(key, thread)

    return { key, thread, peers: new Set(), mayRelay: key !== 'producer' }
  })

  $$workerLinks(registry, workers)

  const value = { $$chan: 'producer:1' }

  $$post('consumer', { value })
  $$post('consumer', { value })
  expect(workers.map((worker) => worker.peers.size)).toEqual([1, 1, 0, 0])
  $$post('relay', { value })
  expect(workers.map((worker) => worker.peers.size)).toEqual([2, 2, 0, 2])
})

it('keeps fixed shared views while queued and sends back only private parts', () => {
  vi.stubGlobal(Symbol.for('rook.threads'), undefined)

  const shared = new Uint8Array(new SharedArrayBuffer(8), 2, 3)
  const local = new Uint8Array([7])
  const args: unknown[] = [shared, 2]
  const prepared = $$workerArgs(args)

  args[0] = local
  expect(prepared.args[0]).toBe(shared)
  expect(prepared.plain).toBe(true)
  expect(prepared.primitive).toBe(false)
  expect($$transferPart(shared)).toBeUndefined()
  expect($$transferPart(local)).toBe(local)
  expect($$workerArgs([shared, local]).plain).toBe(false)
  expect($$workerArgs([shared, { value: 1 }]).plain).toBe(false)
  expect($$workerArgs([shared], true).plain).toBe(false)
})

it('preserves cancellation on immediate dispatch to a warm worker', async () => {
  const { call, receive, pool, messages, thread } = fixture('compute')
  const warm = call(1)

  await Promise.resolve()
  receive({ hello: 'one' })
  receive({ returned: 0, value: -0 })
  expect(await warm).toBe(-0)

  const next = call(2)

  expect(messages[1]).toMatchObject({ call: 1, args: [2], compute: true })
  pool.cancel(next)
  await expect(next).rejects.toThrow('goroutine cancelled')
  expect(thread.terminate).toHaveBeenCalledTimes(1)
})

it('binds arithmetic and loop targets to fixed worker calls and excludes tracing', () => {
  const source = `
func square(n number) number {return n*n}
const a=make(byte[],32,shared)
go for i,_ in a {a[i]=i%16}
console.log(await go square(3))
`
  const result = compileModule(source)

  expect(result.diagnostics).toEqual([])
  expect(result.code).toContain('$$goFor($$go.c0, "$$goroutine0", a)')
  expect(result.code).toContain('$$go.c1.wait("square", [3])')
  expect(result.worker).toContain('$$serve($$goroutines, [$$goroutine0, square]);')
  expect(compileModule(source, { trace: true }).code).not.toContain('$$computeWorker')
})

it('rejects cancelled and failed computations without losing the next result', async () => {
  const { pool, receive, start, thread, messages } = fixture('compute')
  const submit = () => pool.compute(start, 0, 'a', [2], 'compute')
  const first = submit()
  const second = submit()

  await Promise.resolve()
  receive({ hello: 'one' })
  expect(messages[0]).toMatchObject({ call: 0, slot: 0, args: [2] })
  receive({ returned: 0, error: new Error('failed') })
  await expect(first).rejects.toThrow('failed')
  receive({ returned: 1, value: 4 })
  expect(await second).toBe(4)
  pool.cancel(second)
  expect(thread.terminate).not.toHaveBeenCalled()

  const last = submit()

  pool.cancel(last)
  await expect(last).rejects.toThrow('goroutine cancelled')
  expect(thread.terminate).toHaveBeenCalledOnce()
})

it('snapshots private views and detaches transferred buffers before a worker starts', async () => {
  const { pool, receive, start, messages } = fixture('compute')
  const input = new Uint8Array([5])
  const moved = new Uint8Array([8])
  const first = pool.compute(start, 0, 'a', [input], 'compute', false)
  const next = pool.compute(start, 0, 'a', [$$transfer(moved)], 'compute', false)

  input[0] = 42
  expect(moved.byteLength).toBe(0)
  await Promise.resolve()
  receive({ hello: 'one' })
  expect(messages[0]?.args?.[0]).toEqual(new Uint8Array([5]))
  receive({ returned: 0, value: 5 })
  expect(messages[1]?.args?.[0]).toEqual(new Uint8Array([8]))
  receive({ returned: 1, value: 8 })
  expect(await Promise.all([first, next])).toEqual([5, 8])
})

it('specializes typed array length access but leaves arbitrary properties alone', () => {
  const source = `
func last(a float64[]) number {return a[a.length-1]}
func dynamic(a any) any {return a.length}
const data=make(float64[],3)
go last(data)
go dynamic(data)`
  const { code, diagnostics } = compileModule(source)

  expect(diagnostics).toEqual([])
  expect(code).toContain('$$go.c0("last", [data])')
  expect(code).toContain('$$go("dynamic", [data])')
})

it('keeps handles for saved tasks but skips them for direct awaits', () => {
  const { code, worker, diagnostics } = compileModule(`
func id(x number) number {return x}
async func nested(x number) number {return await go id(x)}
const task=go id(1)
console.log(await task,await(go id(2)),await go nested(3))
`)

  expect(diagnostics).toEqual([])
  expect(code).toContain('const task = $$go.c0("id", [1]);')
  expect(code).toContain('await $$go.c0.wait("id", [2])')
  expect(code).toContain('await $$go.wait("nested", [3])')
  expect(worker).toContain('await $$go.wait("id", [x])')
})

it('matches compact batch positions after cancellation and a per-call failure', async () => {
  const { pool, start, messages, receive, thread } = fixture('batch')
  const tasks = [0, 1, 2, 3].map((i) => pool.compute(start, i % 2, i % 2 ? 'b' : 'a', [i], 'batch'))
  const outcomes = Promise.allSettled(tasks)

  await Promise.resolve()
  receive({ hello: 'one' })
  expect(messages[0]).toMatchObject({ batch: [0, 1, 2, 3], slots: [0, 1, 0, 1], unary: true })
  pool.cancel(tasks[1])
  receive({ results: [0, 2, undefined, 4], errors: { 2: new Error('bad') } })
  expect(await outcomes).toMatchObject([
    { status: 'fulfilled', value: 0 },
    { status: 'rejected', reason: { message: 'goroutine cancelled' } },
    { status: 'rejected', reason: { message: 'bad' } },
    { status: 'fulfilled', value: 4 },
  ])
  expect(thread.terminate).not.toHaveBeenCalled()
})

it('forwards errors from a packed loop without releasing its worker early', async () => {
  const { pool, start, messages, receive } = fixture('compute')

  vi.stubGlobal(Symbol.for('rook.goroutines'), pool)

  const go = $$computeWorker(start, 0, 2, 'part')
  const view = new Uint8Array(new SharedArrayBuffer(18), 3, 11)
  const loop = $$goFor(go, 'a', view)
  const other = pool.compute(start, 1, 'b', [7], 'compute')

  await Promise.resolve()
  receive({ hello: 'one' })
  expect(messages[0]).toMatchObject({ call: 0, cuts: [2, 5, 8, 11] })
  receive({ failedPart: 0, error: new Error('part') })
  await expect(loop).rejects.toThrow('part')
  expect(messages).toHaveLength(1)
  receive({ returned: 0 })
  expect(messages[1]).toMatchObject({ call: 4 })
  receive({ returned: 4, value: 7 })
  expect(await other).toBe(7)
})

it('writes private parts back on the same reaction turn as Promise.all', async () => {
  const { pool, start, messages, receive } = fixture('compute')

  vi.stubGlobal(Symbol.for('rook.goroutines'), pool)

  const go = $$computeWorker(start, 0, 2, 'part')
  const view = new Uint8Array(4)
  const loop = $$goFor(go, 'a', view)

  await Promise.resolve()
  receive({ hello: 'one' })
  for (let i = 0; i < 4; i++) {
    expect(messages[i]?.args?.[1]).toBe(i)
    receive({ returned: i, value: new Uint8Array([i + 1]) })
  }

  expect([...view]).toEqual([0, 0, 0, 0])
  await Promise.resolve()
  expect([...view]).toEqual([1, 2, 3, 4])
  await loop
})

it('feeds ready workers while peers start and gives late arrivals the next queued job', async () => {
  vi.stubGlobal('navigator', { hardwareConcurrency: 3 })
  vi.stubGlobal(Symbol.for('rook.threads'), undefined)

  const threads = Array.from({ length: 3 }, () => ({
    onmessage: vi.fn<(event: { data: unknown }) => void>(),
    postMessage: vi.fn<(message: Message) => void>(),
  }))
  const pool = $$pool()
  let started = 0
  const start = () => Promise.resolve(threads[started++])
  const tasks = Array.from({ length: 7 }, (_, i) => pool.compute(start, 0, 'work', [i], 'compute'))
  const receive = (i: number, data: unknown) => threads[i]!.onmessage({ data })

  await Promise.resolve()
  expect(started).toBe(3)
  receive(1, { hello: 'second' })
  expect(threads[1]!.postMessage).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ main: $$registry().key, call: 0 }),
  )
  receive(1, { returned: 0, value: 0 })
  expect(threads[1]!.postMessage).toHaveBeenLastCalledWith({ call: 1, slot: 0, args: [1] })
  receive(2, { hello: 'third' })
  receive(0, { hello: 'first' })
  for (const [i, id] of [
    [2, 2],
    [0, 3],
    [1, 1],
    [2, 4],
    [0, 5],
    [1, 6],
  ] as const) {
    expect(threads[i]!.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ call: id }))
    receive(i, { returned: id, value: id })
  }

  expect(await Promise.all(tasks)).toEqual([0, 1, 2, 3, 4, 5, 6])
})
