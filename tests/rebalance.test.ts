import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { it, expect, vi, afterEach } from 'vitest'
import { compileModule } from '../src/compiler/compile.ts'
import { moduleProject } from './project.ts'

const reduction = `
func work(n number) number {
  let total = 0
  for i in 0..n { total += i % 17 }
  return total
}
`
const caller = `
async func parent(n number) number {
  const tasks Promise<number>[] = []
  for i in 0..8 { tasks.push(go work(n+i)) }
  let total=0
  for task in tasks { total += await task }
  return total
}
export async func run(n number) number {return await(go parent(n))}
`
const gate = `
struct Box { gate rwMutex }
async func blocked(box Box, n number) number {
  await box.gate.mute()
  box.gate.unmute()
  return work(n)
}
export async func release(n number) number {
  const box=Box{}
  const _ = await(go blocked(box,0))
  box.gate.mute()
  const tasks Promise<number>[]=[]
  for i in 0..8 { tasks.push(go blocked(box,n+i)) }
  box.gate.unmute()
  let total=0
  for task in tasks {total += await task}
  return total
}
`

function build(source: string, runtime: 'inline' | 'import' = 'import') {
  const result = compileModule(source, { runtime, workerUrl: './main.worker.js' })

  expect(result.diagnostics).toEqual([])

  return result
}

it('plans lock admission before a portable tail, retains the real acquire and release', () => {
  const { code, worker } = build(reduction + gate)

  expect(code).toContain('"waits":["mutex"]')
  expect(code).toContain('[0,"gate",false]')
  expect(worker).toContain('await box.gate.muteAsync();')
  expect(worker).toContain('box.gate.unmute();')
  expect(worker).toContain('$$resumeWork($$goroutines, "work", [n])')
  expect(worker).toContain('return work(n);')
})
it('does not split deferred releases, captures, effectful bodies or debug builds', () => {
  const deferred = build(reduction + gate.replace('box.gate.unmute()', 'defer box.gate.unmute()'))

  expect(deferred.worker).not.toContain('$$resumeWork')
  for (const body of ['total += i % 17; console.log(i)', 'total += n; total++']) {
    const result = build(reduction.replace('total += i % 17', body) + caller)

    expect(result.worker).not.toContain('$$from')
  }

  for (const options of [{ trace: true }, { profileFile: 'file.rk' }]) {
    const result = compileModule(reduction + caller + gate, { runtime: 'import', ...options })

    expect(result.diagnostics).toEqual([])
    expect(result.worker).not.toContain('$$resumeWork')
    expect(result.code).not.toContain('"segments"')
  }
})

it.each([1, 4])(
  'executes checked numeric work, including suspended parents, at capacity %i',
  (cap) => {
    const dir = moduleProject('rook-rebalance-')
    const inline = `
async func late(n number) number {
  <-after(1)
  let total=0
  for i in 0..n { total += i % 17 }
  return total
}
export async func resume(n number) number {
  const tasks Promise<number>[]=[]
  for i in 0..8 { tasks.push(go late(n+i)) }
  let total=0
  for task in tasks {total += await task}
  return total
}
`
    const { code, worker } = build(
      reduction + caller + gate + inline,
      cap === 1 ? 'inline' : 'import',
    )

    expect(worker).toContain('$$tail')
    writeFileSync(join(dir, 'main.js'), code)
    writeFileSync(join(dir, 'main.worker.js'), worker!)
    writeFileSync(
      join(dir, 'test.js'),
      `
    import {Worker} from 'node:worker_threads'
    import assert from 'node:assert/strict'
    Object.defineProperty(globalThis,'navigator',{value:{hardwareConcurrency:${cap}}})
    const peers=new Set()
    let assisted=0
    globalThis.Worker=class extends Worker{
      postMessage(data,...rest){
        if(data.assist){peers.add(this); assisted++}
        super.postMessage(data,...rest)
      }
    }
    const app=await import('./main.js')
    await app.run(2000000)
    await new Promise(resolve=>setTimeout(resolve,80))
    peers.clear()
    await app.run(2000000)
    assert(peers.size<=${cap})
    if(${cap}>1)assert(peers.size>1)
    for (const n of [3,65536,300001,2000000]){
      let expected=0
      for(let k=0;k<8;k++)for(let i=0;i<n+k;i++)expected+=i%17
      peers.clear()
      assert.equal(await app.run(n),expected)
      assert.equal(await app.resume(n),expected)
      assert.equal(await app.release(n),expected)
    }
    assert(assisted>0)
    console.log('ok')
  `,
    )

    const child = spawnSync(process.execPath, ['test.js'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 12000,
    })

    expect(child.stderr).toBe('')
    expect(child.stdout.trim()).toBe('ok')
    expect(child.status).toBe(0)
  },
  15000,
)

afterEach(() => vi.unstubAllGlobals())
it('reserves unfinished work and holds one queued job per loading peer', async () => {
  const specifier = 'rooklang/runtime'
  const { $$pool } = (await import(specifier)) as {
    $$pool: () => { call: (start: unknown, name: string, args: number[]) => Promise<number> }
  }

  vi.stubGlobal('navigator', { hardwareConcurrency: 3 })
  vi.stubGlobal(Symbol.for('rook.threads'), undefined)

  const threads = Array.from({ length: 3 }, () => ({
    onmessage: vi.fn<(event: { data: unknown }) => void>(),
    jobs: [] as number[],
    postMessage(data: { call?: number }) {
      if (data.call !== undefined) this.jobs.push(data.call)
    },
  }))
  let next = 0
  const start = Object.assign(() => Promise.resolve(threads[next++]), {
    schedule: { f: { ports: 'none', segments: { argument: 0 } } },
  })
  const pool = $$pool()
  const tasks = [1e7, 1, 1].map((n) => pool.call(start, 'f', [n]))

  await Promise.resolve()
  for (const [i, thread] of threads.entries()) {
    thread.onmessage({ data: { hello: 'test' + i } })
    thread.onmessage({ data: { free: i } })
    expect(thread.jobs).toEqual([i])
  }

  tasks.push(pool.call(start, 'f', [1]))
  expect(threads[0]!.jobs).toEqual([0])
  for (const thread of threads)
    for (const id of thread.jobs) thread.onmessage({ data: { returned: id, value: id } })
  expect(await Promise.all(tasks)).toEqual([0, 1, 2, 3])
})

it('returns a failed assist once and leaves other modules alone', async () => {
  const specifier = 'rooklang/runtime'
  const { $$stealing } = (await import(specifier)) as {
    $$stealing: (
      workers: unknown[],
      size: number,
      add: () => void,
      unref: () => void,
    ) => {
      receive(worker: unknown, data: unknown): void
      pump(): void
      remove(worker: unknown, error: string): void
      queues: Map<unknown, unknown>
    }
  }
  const start = () => {}
  const peer = (moduleStart = start) => ({
    thread: { postMessage: vi.fn() },
    start: { moduleStart },
    key: 'ready',
    loans: 0,
    busy: false,
  })
  const owner = peer()
  const other = peer(() => {})
  const helper = peer()
  const workers = [owner, other, helper]
  const broker = $$stealing(workers, 3, vi.fn(), vi.fn())

  owner.busy = true
  broker.receive(owner, { offer: [{ id: 1 }, { id: 2 }] })
  broker.pump()
  expect(other.thread.postMessage).not.toHaveBeenCalled()
  expect(helper.thread.postMessage).toHaveBeenCalledWith({ assist: { id: 2 } })
  workers.pop()
  broker.remove(helper, 'stopped')
  expect(owner.thread.postMessage).toHaveBeenCalledWith({ resumed: { id: 2, error: 'stopped' } })
  owner.busy = false
  broker.pump()
  expect(owner.thread.postMessage).toHaveBeenCalledWith({ assist: { id: 1 } })
  broker.receive(owner, { assisted: { id: 1, value: 42 } })
  broker.receive(owner, { assisted: { id: 1, value: 42 } })
  expect(owner.thread.postMessage).toHaveBeenCalledTimes(3)
  expect(owner.loans).toBe(0)
  expect(broker.queues.size).toBe(0)
})

const layered = `
async func width(n number) number { return n + 1 }

async func tiles(n number, size number) number {
  const next = await width(n)
  const count = next - 1
  <-after(1)
  const cells number[] = [1, 2, 3, 4]
  let total = 0
  for i in 0..count {
    for j in 0..size {
      cells[j % 4] += (i + j) % 17
      total += cells[j % 4]
    }
  }
  return total * 2 + cells[1] + next
}
export async func batch(n number, size number) number {
  return await(go tiles(n,size))
}
`

it('keeps dense buffers private across nested checkpoints and resumes scalar await results', () => {
  const { worker } = build(layered)

  expect(worker).toContain('$$buffers')
  expect(worker).toContain('$$resumeWork($$goroutines')
  for (const unsafe of ['j', 'j % 5', 'size']) {
    const other = build(layered.replaceAll('j % 4', unsafe))

    expect(other.worker).not.toContain('$$resumeWork')
  }
})

it('matches serial arithmetic across chunks, fallback bounds and independent invocations', () => {
  const dir = moduleProject('rook-loop-')
  const { code, worker } = build(layered)

  writeFileSync(join(dir, 'main.js'), code)
  writeFileSync(join(dir, 'main.worker.js'), worker!)
  writeFileSync(
    join(dir, 'test.js'),
    `
    import assert from 'node:assert/strict'
    import {batch} from './main.js'
    for(const [n,size] of [[90001,9],[120000,5],[3,2],[4,0],[1,65537],[40000,8]]){
      const cells=[1,2,3,4]
      let total=0
      for(let i=0;i<n;i++)for(let j=0;j<size;j++){
        cells[j%4]+=(i+j)%17
        total+=cells[j%4]
      }
      const expected=total*2+cells[1]+n+1
      assert.deepEqual(await Promise.all([batch(n,size),batch(n,size)]),[expected,expected])
    }
  `,
  )

  const child = spawnSync(process.execPath, ['test.js'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 10000,
  })

  expect(child.stderr).toBe('')
  expect(child.status).toBe(0)
}, 12000)

it.each([false, true])(
  'overlaps the fourth startup without depending on its success (fails=%s)',
  async (fails) => {
    const specifier = 'rooklang/runtime'
    const { $$pool } = (await import(specifier)) as {
      $$pool: () => { call: (start: unknown, name: string, args: number[]) => Promise<number> }
    }

    vi.stubGlobal('navigator', { hardwareConcurrency: 4 })
    vi.stubGlobal(Symbol.for('rook.threads'), undefined)

    const pool = $$pool()
    const threads = Array.from({ length: 4 }, () => ({
      onmessage: vi.fn<(event: { data: unknown }) => void>(),
      jobs: [] as number[],
      postMessage(data: { call?: number }) {
        if (data.call !== undefined) this.jobs.push(data.call)
      },
    }))
    let starts = 0
    const start = Object.assign(
      () => {
        const index = starts++

        if (index === 3 && fails) return Promise.reject(Error('spare unavailable'))

        return Promise.resolve(threads[index])
      },
      { schedule: { job: { ports: 'none' } } },
    )
    const tasks = []

    for (let i = 0; i < 3; i++) {
      tasks.push(pool.call(start, 'job', [i]))
      await Promise.resolve()
      expect(starts).toBe(i === 2 ? 4 : i + 1)

      const thread = threads[i]!

      thread.onmessage({ data: { hello: 'warm' + i } })
      expect(thread.jobs).toEqual([i])
      thread.onmessage({ data: { free: i } })
    }

    if (!fails) {
      threads[3]!.onmessage({ data: { hello: 'warm3' } })
      tasks.push(pool.call(start, 'job', [3]))
      expect(threads[3]!.jobs).toEqual([3])
      expect(starts).toBe(4)
    }

    for (const thread of threads)
      for (const id of thread.jobs) thread.onmessage({ data: { returned: id, value: id } })
    expect(await Promise.all(tasks)).toEqual(fails ? [0, 1, 2] : [0, 1, 2, 3])
  },
)
