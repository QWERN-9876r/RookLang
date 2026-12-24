import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { compileModule } from '../src/compiler/compile.ts'
import { moduleProject } from './project.ts'

const specifier = 'rooklang/runtime'
const { $$ringChannel, $$ringClose, $$ringRange, $$ringSend } = (await import(specifier)) as {
  $$ringChannel(this: void, size: number, zero: number | boolean): object
  $$ringClose(this: void, channel: object): void
  $$ringRange(this: void, channel: object): AsyncGenerator<number | boolean, void>
  $$ringSend(this: void, channel: object, value: number | boolean): Promise<void>
}

const source = `
async func write(pipe chan number, n number) {
  for i in 0..n { pipe <-i }
  close(pipe)
}
async func read(pipe chan number) number {
  let total = 0
  for value in pipe { total += value }
  return total
}
export async func exchange(n number) number {
  const pipe = chan<number>(3)
  const a = go write(pipe, n)
  const b = go read(pipe)
  await a
  return await b
}
`

it.each(['inline', 'import'] as const)(
  'runs real workers and falls back without waitAsync (%s)',
  (runtime) => {
    const dir = moduleProject('rook-ring-')
    const one = source
      .slice(source.indexOf('export async'))
      .replace('exchange', 'one')
      .replace('(3)', '(1)')
    const { code, worker, diagnostics } = compileModule(source + one, {
      runtime,
      workerUrl: './main.worker.js',
    })

    expect(diagnostics).toEqual([])
    expect(code).toContain('$$ringChannel(3, 0)')
    expect(worker).toContain('$$ringSend(pipe, i)')
    expect(worker).toContain('$$ringRange(pipe)')
    expect(worker).toContain('$$ringClose(pipe)')
    expect(worker).toContain('if (pipe.$$ring)')
    expect(worker).toContain('$$singlePut($$state, $$buffer, i)')
    expect(worker).toContain('$$singleTake($$state, $$buffer)')
    expect(worker).toContain('if ($$waitSlot) await $$waitSlot;')
    writeFileSync(join(dir, 'main.js'), code)
    writeFileSync(join(dir, 'main.worker.js'), worker!)
    writeFileSync(
      join(dir, 'driver.js'),
      `
    Object.defineProperty(globalThis,'navigator',{value:{hardwareConcurrency:1}})
    const {exchange, one}=await import('./main.js')
    console.log(await exchange(0), await exchange(1001))
    console.log(await one(0), await one(1), await one(4097))
    Atomics.waitAsync=undefined
    console.log(await exchange(9), await one(11))
  `,
    )

    const child = spawnSync(process.execPath, ['driver.js'], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 8000,
    })

    expect(child.stderr).toBe('')
    expect(child.status).toBe(0)
    expect(child.stdout.trim()).toBe('0 500500\n0 0 8390656\n36 55')
  },
  10000,
)

it('keeps the ordinary transport when lifetime, payload or exclusive ownership is uncertain', () => {
  for (const program of [
    source.replace('(3)', '(0)'),
    source.replace('(3)', '(65537)'),
    source.replace('(3)', '(n)'),
    source.replace('pipe <-i', 'pipe <-n'),
    source.replace('await a', 'cancel(a)\n  await a'),
    source.replace('await a', 'go write(pipe, n)\n  await a'),
    source.replace('total += value', 'return value'),
    source
      .replace('const a =', 'const alias = pipe\n  const a =')
      .replace('go write(pipe', 'go write(alias'),
  ]) {
    const result = compileModule(program, { runtime: 'import' })

    expect(result.diagnostics).toEqual([])
    expect(result.code).not.toContain('$$ringChannel')
  }

  for (const options of [{ trace: true }, { profileFile: 'exchange.rk' }]) {
    expect(compileModule(source, { runtime: 'import', ...options }).code).not.toContain(
      '$$ringChannel',
    )
  }
})

it('blocks a full writer, preserves doubles and drains after close', async () => {
  const writer = $$ringChannel(1, 0)

  expect(writer).toHaveProperty('$$ring')

  const reader = $$ringRange(structuredClone(writer))

  await $$ringSend(writer, -0)

  let sent = false
  const pending = $$ringSend(writer, NaN).then(() => {
    sent = true
  })

  await Promise.resolve()
  expect(sent).toBe(false)
  expect((await reader.next()).value).toBe(-0)
  await pending
  $$ringClose(writer)
  expect((await reader.next()).value).toBeNaN()
  expect((await reader.next()).done).toBe(true)
})

it('wakes an empty reader on close and returns real booleans', async () => {
  const writer = $$ringChannel(2, false)
  const reader = $$ringRange(structuredClone(writer))

  for (const value of [true, false, true]) {
    const pending = reader.next()

    await $$ringSend(writer, value)
    expect((await pending).value).toBe(value)
  }

  const pending = reader.next()

  $$ringClose(writer)
  expect((await pending).done).toBe(true)
})

it('handles alternating full and empty waits without losing FIFO order on one thread', async () => {
  const writer = $$ringChannel(1, false)
  const reader = $$ringRange(structuredClone(writer))

  for (let i = 0; i < 100; i++) {
    const first = reader.next()

    await $$ringSend(writer, false)
    expect(await first).toEqual({ value: false, done: false })
    await $$ringSend(writer, true)

    const pending = $$ringSend(writer, false)

    expect(await reader.next()).toEqual({ value: true, done: false })
    await pending
    expect(await reader.next()).toEqual({ value: false, done: false })
  }

  const end = reader.next()

  $$ringClose(writer)
  expect((await end).done).toBe(true)
})

it('specializes a multi-slot loop even when no single-slot channel exists', () => {
  const { worker } = compileModule(source, { runtime: 'import' })

  expect(worker).toContain('$$ringRange(pipe)')
  expect(worker).toContain('$$ringWait(pipe, 3)')
  expect(worker).toContain('$$ringWait(pipe, 0)')
  expect(worker).toContain('$$ready = $$ringRelease($$state, 3)')
  expect(worker).toContain('$$ready = $$ringPublish($$state, 3)')
  expect(worker).toContain('if (++$$cursor === 3) $$cursor = 0;')
  expect(worker).not.toContain('$$singlePut')
  expect(worker).toContain('if (!$$ready)')
})

it.each([1, 2, 7, 64])(
  'preserves capacity and FIFO across wraps and delayed notifications (%i)',
  async (size) => {
    const writer = $$ringChannel(size, 0)
    const reader = $$ringRange(structuredClone(writer))
    const { $$ring: state } = writer as { $$ring: Int32Array }

    for (let i = 0; i < size; i++) await $$ringSend(writer, i)

    let sent = false
    const blocked = $$ringSend(writer, size).then(() => {
      sent = true
    })

    expect(Atomics.notify(state, 0)).toBe(1)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(sent).toBe(false)
    expect(Atomics.load(state, 0)).toBe(size === 1 ? 3 : size)
    expect((await reader.next()).value).toBe(0)
    await blocked
    for (let i = 1; i <= size * 3; i++) {
      expect((await reader.next()).value).toBe(i)
      await $$ringSend(writer, i + size)
    }

    $$ringClose(writer)
    for (let i = 1; i <= size; i++) expect((await reader.next()).value).toBe(3 * size + i)
    expect((await reader.next()).done).toBe(true)
  },
)

it('backs off independently when the peer cannot run during polling', async () => {
  const writer = $$ringChannel(3, 0) as { spins: number }
  const other = structuredClone(writer)
  const reader = $$ringRange(other)

  for (let i = 0; i < 6; i++) {
    const pending = reader.next()

    await $$ringSend(writer, i)
    expect((await pending).value).toBe(i)
  }

  expect(other.spins).toBeLessThan(writer.spins)
  $$ringClose(writer)
  expect((await reader.next()).done).toBe(true)
})

it.each([1, 7])('waits through a stale notification on an empty buffer (%i)', async (size) => {
  const writer = $$ringChannel(size, 0) as { $$ring: Int32Array }
  const reader = $$ringRange(structuredClone(writer))
  const pending = reader.next()

  expect(Atomics.notify(writer.$$ring, 0)).toBe(1)
  await new Promise<void>((resolve) => setImmediate(resolve))
  await $$ringSend(writer, -0)
  expect((await pending).value).toBe(-0)
  $$ringClose(writer)
  expect((await reader.next()).done).toBe(true)
})

it('preserves FIFO between loops and individual sends across shared worker sizes', () => {
  const dir = moduleProject('rook-ring-cache-')
  const sizeCases = [1, 3, 8]
  const program =
    source
      .slice(0, source.indexOf('export async'))
      .replace(
        'close(pipe)',
        `pipe <-9
    for i in 0..n { pipe <- (i + 1) }
    pipe <-7
    close(pipe)`,
      )
      .replace('total += value', 'total = total * 10 + value') +
    sizeCases
      .map((size) =>
        source
          .slice(source.indexOf('export async'))
          .replace('exchange', 'run' + size)
          .replace('(3)', '(' + size + ')'),
      )
      .join('\n')
  const { code, worker, diagnostics } = compileModule(program, {
    runtime: 'import',
    workerUrl: './main.worker.js',
  })

  expect(diagnostics).toEqual([])
  expect(worker).toContain('$$cursor = ($$cursor + 1) & 7;')
  expect(worker).toContain('pipe.cursor = $$cursor;')
  expect(worker).toContain('if (++$$cursor === 3)')
  writeFileSync(join(dir, 'main.js'), code)
  writeFileSync(join(dir, 'main.worker.js'), worker!)
  writeFileSync(
    join(dir, 'driver.js'),
    `
    const app = await import('./main.js')
    for (const run of [app.run1, app.run3, app.run8]) {
      console.log(await run(0), await run(5))
    }
  `,
  )

  const child = spawnSync(process.execPath, ['driver.js'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 8000,
  })

  expect(child.stderr).toBe('')
  expect(child.status).toBe(0)
  expect(child.stdout.trim().split('\n')).toEqual(sizeCases.map(() => '97 12349123457'))
}, 10000)

it('bounds loop duplication for many capacities', () => {
  const more = [4, 8, 16]
    .map((size) =>
      source
        .slice(source.indexOf('export async'))
        .replace('exchange', 'run' + size)
        .replace('(3)', '(' + size + ')'),
    )
    .join('\n')
  const { worker, diagnostics } = compileModule(source + more, { runtime: 'import' })

  expect(diagnostics).toEqual([])
  expect(worker?.match(/\$\$ringPublish\(/g)).toHaveLength(1)
  expect(worker).toContain('const $$size = $$buffer.length;')
  expect(worker).toContain('$$ringPublish($$state, $$size)')
})
