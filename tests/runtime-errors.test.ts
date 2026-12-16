import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { compile } from '../src/index.ts'
import type { FlatFields } from '../src/compiler/analysis/struct-snapshots.ts'
import { moduleProject } from './project.ts'

const runtime = 'rooklang/runtime'
const { RookError } = (await import(runtime)) as { RookError: typeof Error }
const codec = 'rooklang/runtime/flatbuffers'
const { $$packStruct } = (await import(codec)) as {
  $$packStruct(this: void, value: unknown, fields: FlatFields): Uint8Array
}

it('labels runtime failures and keeps their native error types', () => {
  const sizeLimit = () =>
    $$packStruct({ values: { length: 0x40000000 } }, [['values', { items: 'double' }]])
  const invalidString = () => $$packStruct({ text: '\ud800' }, [['text', 'string']])

  expect(sizeLimit).toThrow(RookError)
  expect(sizeLimit).toThrow(RangeError)
  expect(sizeLimit).toThrow(expect.objectContaining({ name: 'RookRangeError' }))
  expect(invalidString).toThrow(RookError)
  expect(invalidString).toThrow(TypeError)
  expect(invalidString).toThrow(expect.objectContaining({ name: 'RookTypeError' }))
})

it('recognizes runtime errors from an inlined module alongside the imported runtime', async () => {
  const { code, diagnostics } = compile(
    `export func narrow(n number) int32 { return n as int32 }
export func user() { throw error("from the user") }`,
    { runtime: 'inline' },
  )

  expect(diagnostics).toEqual([])

  const { narrow, user } = (await import(`data:text/javascript,${encodeURIComponent(code)}`)) as {
    narrow: (n: number) => number
    user: () => void
  }

  expect(() => narrow(1.5)).toThrow(RookError)
  expect(() => narrow(1.5)).toThrow(RangeError)
  expect(user).toThrow(Error)
  expect(user).not.toThrow(RookError)
})

it('restores runtime errors and their native categories across workers and channels', () => {
  const dir = moduleProject('rook-runtime-errors-')
  const cli = new URL('../src/cli.ts', import.meta.url).pathname
  const options = { cwd: dir, encoding: 'utf8' as const, timeout: 15_000 }

  try {
    writeFileSync(
      join(dir, 'main.rk'),
      `func narrow(n number) int32 { return n as int32 }
func user() { throw error("from the user") }
func nativeError() { new Array(-1) }
func wrapped(n number) {
    try {
        narrow(n)
    } catch e {
        throw error("wrapper", e)
    }
}
async func send(ch chan<- number) { ch <- 1 }
export async func runtimeFailure() { await go narrow(1.5) }
export async func userFailure() { await go user() }
export async func nativeFailure() { await go nativeError() }
export async func wrappedFailure() { await go wrapped(1.5) }
export async func channelFailure() {
    const ch = chan<number>()
    close(ch)
    await go send(ch)
}
`,
    )

    const built = spawnSync(process.execPath, [cli, 'build', 'main.rk'], options)

    expect(built.stderr).toBe('')
    expect(built.status).toBe(0)

    const checked = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import assert from 'node:assert/strict';
import { RookError } from 'rooklang/runtime';
import * as program from './main.js';

await assert.rejects(program.runtimeFailure, (error) =>
  error instanceof RookError && error instanceof RangeError && error.name === 'RookRangeError' &&
  error.stack.includes('RookRangeError:') && error.stack.includes('narrow'));
await assert.rejects(program.channelFailure, (error) =>
  error instanceof RookError && error.name === 'RookError' && error.message === 'send on a closed channel');
await assert.rejects(program.userFailure, (error) =>
  error instanceof Error && !(error instanceof RookError) && error.message === 'from the user');
await assert.rejects(program.nativeFailure, (error) =>
  error instanceof RangeError && !(error instanceof RookError));
await assert.rejects(program.wrappedFailure, (error) =>
  !(error instanceof RookError) && error.cause instanceof RookError && error.cause instanceof RangeError);
`,
      ],
      options,
    )

    expect(checked.stderr).toBe('')
    expect(checked.status).toBe(0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
