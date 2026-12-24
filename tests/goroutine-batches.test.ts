import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { compileModule } from '../src/compiler/compile.ts'
import { moduleProject } from './project.ts'

const functions = `
func add(x, y number) number { return x + y }
func inc(x number) number { return x + 1 }
func id(x number) number { return x }
`

function build(source: string, runtime: 'inline' | 'import' = 'import') {
  const result = compileModule(functions + source, { runtime, workerUrl: './main.worker.js' })

  expect(result.diagnostics).toEqual([])

  return result
}

// Run the generated module in a fresh process. One worker forces queued
// groups to share a packet even on a large development machine.
function run(source: string, driver: string, runtime: 'inline' | 'import' = 'import') {
  const dir = moduleProject('rook-batches-')
  const { code, worker } = build(source, runtime)

  writeFileSync(join(dir, 'main.js'), code)
  writeFileSync(join(dir, 'main.worker.js'), worker!)
  writeFileSync(
    join(dir, 'driver.js'),
    `
    Object.defineProperty(globalThis,'navigator',{value:{hardwareConcurrency:1}})
    const app = await import('./main.js')
    ${driver}
  `,
  )

  const child = spawnSync(process.execPath, ['driver.js'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 10000,
  })

  expect(child.stderr).toBe('')
  expect(child.status).toBe(0)

  return child.stdout.trim()
}

const bridge = `
export func launch(x,y,z,b,c number) number {
  go add(x,y)
  go add(y,z)
  const a = b * c
  go id(a)
  go inc(a)
  return a
}
`

it('builds one flat launch plan across numeric arithmetic with a JS guard', () => {
  const { code } = build(bridge)

  expect(code).toContain('$$go.b0([x, y, y, z, a, a])')
  expect(code).toContain('typeof b === "number"')
  expect(code.match(/= \$\$batchWorker\(/g)).toHaveLength(1)
  expect(compileModule(functions + bridge, { trace: true }).code).not.toContain('$$batchWorker')
  expect(compileModule(functions + bridge, { profileFile: 'file.rk' }).code).not.toContain(
    '$$batchWorker',
  )
})

it('launches the prefix before a throwing JS coercion and never starts the suffix', () => {
  expect(
    run(
      bridge,
      `
    const events = []
    globalThis[Symbol.for('rook.goroutines')] = {
      compute(start, slot, name, args) { events.push([name,...args]) },
      batch(start, plan, args) { events.push(['batch', ...args]) }
    }
    app.launch(1,2,3,4,5)
    try { app.launch(1,2,3,{valueOf(){ throw Error('stop') }},5) }
    catch (e) { events.push(e.message) }
    console.log(JSON.stringify(events))
  `,
    ),
  ).toBe('[["batch",1,2,2,3,20,20],["add",1,2],["add",2,3],"stop"]')
})

it('keeps launches on opposite sides of a call in separate stages', () => {
  const { code } = build(`
func value(n number) number { return n }
export func run(n number) {
  go id(n)
  const a = value(n)
  go inc(a)
}`)

  expect(code).toContain('$$go.s0[0]([n]);')
  expect(code).toContain('$$go.s0[1]([a]);')
  expect(code).not.toContain('$$batchWorker')
})

it.each(['inline', 'import'] as const)(
  'keeps results and cancellation independent with %s runtime',
  (runtime) => {
    const source = `
func three(a,b,c number) number { return a+b+c }
func zero() number { return 7 }
export func jobs(x number) Promise<number>[] {
  const a = go id(9)
  const b = go inc(x)
  const c = go add(5,6)
  const d = go three(1,2,3)
  const e = go zero()
  cancel(c)
  return [a,b,c,d,e]
}`

    expect(
      run(
        source,
        `
    const result = await Promise.allSettled(app.jobs(1n))
    console.log(JSON.stringify(result.map(r => r.value ?? r.reason.name)))
  `,
        runtime,
      ),
    ).toMatch(/^\[9,"TypeError","[^"]+",6,7\]$/)
  },
)

it('reports one rejection per discarded failure, including repeated packets', () => {
  expect(
    run(
      `
export func fire(x number) {
  for i in 0..100 {
    go inc(x)
    go add(i,1)
  }
}`,
      `
    let errors=0
    process.on('unhandledRejection', error => { if (error instanceof TypeError) errors++ })
    process.on('exit', () => console.log(errors))
    app.fire(1n)
  `,
    ),
  ).toBe('100')
})

it('preserves empty, nonzero and fractional ranges, with a fallback for nonintegers', () => {
  const source = `export func ranged(a,b number) { for i in a..b { go id(i) } }`

  expect(build(source).code).toContain('$$go.b0.range(a, b)')
  expect(
    run(
      source,
      `
    const calls = []
    globalThis[Symbol.for('rook.goroutines')] = {
      batch(start, plan, args, range) { calls.push(range) },
      compute(start, slot, name, args) { calls.push(args[0]) }
    }
    app.ranged(2,2)
    app.ranged(4,2)
    app.ranged(-2,8)
    app.ranged(1.5,3)
    console.log(JSON.stringify(calls))
  `,
    ),
  ).toBe('[[-2,10],1.5,2.5]')
})

it('prebinds local channel owners without dropping delivery or closing the channel', () => {
  const source = `
async func send(c chan number, n number) { c <-n }
export async func pair() number {
  const ch = chan<number>(2)
  go send(ch,2)
  go send(ch,3)
  const a = <-ch
  const b = <-ch
  close(ch)
  return (a ?? 0) + (b ?? 0)
}`

  expect(build(source).code).toContain('["send",null,true]')
  expect(run(source, 'console.log(await app.pair())')).toBe('5')
})

it('partitions a range exactly once and keeps the pool lazy for empty ranges', () => {
  const source = `export func ranged(a,b number) { for i in a..b { go id(i) } }`

  expect(
    run(
      source,
      `
    const spans = []
    let starts = 0
    globalThis.Worker = class {
      constructor() {
        starts++
        setImmediate(() => this.onmessage({data:{hello:'one'}}))
      }
      postMessage({call, args, span}) {
        if (call === undefined) return
        spans.push([args[0], span])
        setImmediate(() => this.onmessage({data:{returned: call,span}}))
      }
    }
    app.ranged(2, 1)
    if (starts !== 0) throw Error('empty range started a worker')
    app.ranged(-3, 10)
    app.ranged(0, 800)
    app.ranged(0, 1100)
    process.on('exit', () => console.log(JSON.stringify([starts, spans])))
  `,
    ),
  ).toBe('[1,[[-3,4],[1,4],[5,4],[9,1],[0,400],[400,400],[0,512],[512,512],[1024,76]]]')
})

it('rejects all handles when startup fails and permits a fresh launch', () => {
  const source = `
export func jobs() Promise<number>[] {
  const a = go id(1)
  const b = go id(2)
  return [a,b]
}`

  expect(
    run(
      source,
      `
    let starts = 0
    globalThis.Worker = class {
      constructor() {
        starts++
        setImmediate(() => this.onerror({message:'load failed'}))
      }
    }
    for (let i=0;i<2;i++) {
      const tasks = await Promise.allSettled(app.jobs())
      console.log(tasks.map(task => task.reason.message).join(','))
    }
    console.log(starts)
  `,
    ),
  ).toBe('load failed,load failed\nload failed,load failed\n2')
})

it('rejects remaining packet members if a worker fails after cancellation', () => {
  const source = `
export func jobs() Promise<number>[] {
  const a = go id(1)
  const b = go id(2)
  const c = go inc(3)
  return [a,b,c]
}
export func stop(task Promise<number>) { cancel(task) }
`

  expect(
    run(
      source,
      `
    let tasks
    globalThis.Worker = class {
      constructor() {
        setImmediate(() => this.onmessage({data:{hello:'one'}}))
      }
      postMessage(data) {
        if (!data.batch) return
        setImmediate(() => {
          app.stop(tasks[1])
          this.onerror({message:'lost worker'})
        })
      }
    }
    tasks = app.jobs()
    console.log((await Promise.allSettled(tasks)).map(r => r.reason.message).join(','))
  `,
    ),
  ).toBe('lost worker,goroutine cancelled,lost worker')
})

it.each(['inline', 'import'] as const)(
  'isolates compact await replies and queued tasks with %s runtime',
  (runtime) => {
    const source = `
export async func pair(a,b number) number { return await(go add(a,b)) }
export async func single(a number) number { return await(go id(a)) }
`

    expect(build(source).code).toContain('$$go.c0.pair("add", a, b)')
    expect(
      run(
        source,
        `
    console.log(await app.pair(1,2), await app.pair(-2,2))
    console.log(Object.is(await app.single(-0),-0), Number.isNaN(await app.single(NaN)))
    try { await app.pair(1n,2) } catch(e) { console.log(e.name) }
    console.log((await Promise.all([app.pair(3,4),app.single(8)])).join(','))
    console.log(await app.pair(1n,2n))
  `,
        runtime,
      ),
    ).toBe('3 0\ntrue true\nTypeError\n7,8\n3n')
  },
)

it('keeps the ordinary path for non-scalar and traced channel loops', () => {
  const source = `
async func consume(ch chan number) {
  for value in ch { console.log(value) }
}
async func other(ch chan number[]) {
  for value in ch { console.log(value) }
}
go consume(chan<number>())
go other(chan<number[]>())
`

  expect(build(source).worker).toContain('$$scalarRange(ch)')
  expect(build(source).worker).toContain('$$channels.range(ch)')
  expect(compileModule(source, { trace: true }).worker).not.toContain('$$scalarRange')
})

it.each(['inline', 'import'] as const)(
  'leaves buffered items for the next receiver after a break with %s runtime',
  (runtime) => {
    const source = `
async func first(ch chan number) number {
  for value in ch { return value }
  return -1
}
export async func read() number[] {
  const pipe = chan<number>(2)
  pipe <-0
  pipe <-42
  close(pipe)
  const a = await(go first(pipe))
  const b = await(go first(pipe))
  const c = await(go first(pipe))
  return [a,b,c]
}`

    expect(run(source, 'console.log((await app.read()).join(","))', runtime)).toBe('0,42,-1')
  },
)

it('wakes a blocked scalar sender and propagates a remote send on a closed channel', () => {
  const source = `
async func write(ch chan number, n number) { ch <-n }
export async func check() {
  const pipe = chan<number>(1)
  pipe <-1
  const job = go write(pipe, 2)
  console.log(<-pipe)
  await job
  console.log(<-pipe)
  close(pipe)
  await(go write(pipe, 3))
}`

  expect(run(source, 'try { await app.check() } catch(e) { console.log(e.message) }')).toBe(
    '1\n2\nsend on a closed channel',
  )
})
