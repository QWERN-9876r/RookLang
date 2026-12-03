import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { compile } from '../src/index.ts'
import { moduleProject } from './project.ts'

it('gives mutex views distinct types and lowers their awaited acquisitions', () => {
  const { code, diagnostics } = compile(`
const a = make(rMutex)
const b = make(wMutex)
const shared = make(rwMutex)
const reader rMutex = shared.read
const writer wMutex = shared.write
await a.mute()
await b.mute()
await reader.mute()
await writer.mute()
`)

  expect(diagnostics).toEqual([])
  expect(code).toContain('const a = new $$rwMutex().read;')
  expect(code).toContain('const b = new $$rwMutex().write;')
  expect(code).toContain('await reader.muteAsync();')
  expect(code).toContain('await writer.muteAsync();')
  for (const source of [
    'const lock wMutex = make(rMutex)',
    'const lock rMutex = make(wMutex)',
    'const lock = make(rwMutex)\nlock.read = make(rMutex)',
  ]) {
    expect(compile(source).diagnostics).not.toEqual([])
  }
})

it('works with independent locks and with two views of one local lock', async () => {
  const { code, diagnostics } = compile(
    `const reads = make(rMutex)
const writes = make(wMutex)
reads.mute()
reads.mute()
writes.mute()
export let exclusive = false
try { writes.mute() } catch e { exclusive = true }
reads.unmute()
reads.unmute()
writes.unmute()

const lock = make(rwMutex)
const r = lock.read
const w = lock.write
r.mute()
r.mute()
let acquired = false
const enter = async () => {
    await w.mute()
    acquired = true
    w.unmute()
}
const task = enter()
r.unmute()
await Promise.resolve()
export const waited = !acquired
r.unmute()
await task
export const resumed = acquired
export const stable = r == lock.read && w == lock.write
`,
    { runtime: 'inline' },
  )

  expect(diagnostics).toEqual([])

  const result: unknown = await import(`data:text/javascript,${encodeURIComponent(code)}`)

  expect(result).toMatchObject({ exclusive: true, waited: true, resumed: true, stable: true })
})

it('preserves both mutex modes in shared structures and snapshots across workers', () => {
  const dir = moduleProject('rook-mutex-modes-')

  try {
    const main = join(dir, 'main.rk')

    writeFileSync(
      main,
      `struct Box {
    value = 0
    readers rMutex
    writer wMutex
    gate rwMutex
}

async func hold(box Box, held chan<- bool, release <-chan bool) {
    await box.gate.read.mute()
    defer box.gate.read.unmute()
    await box.readers.mute()
    defer box.readers.unmute()
    await box.writer.mute()
    defer box.writer.unmute()
    held <- true
    const _ = <-release
    box.value++
}

const box = Box{}
const held = chan<bool>()
const release = chan<bool>()
const task = go hold(box, held, release)
const _ = <-held
box.readers.mute()
box.readers.unmute()
let blocked = 0
try { box.gate.write.mute() } catch e { blocked++ }
try { box.writer.mute() } catch e { blocked++ }
release <- true
await task
close(held)
close(release)
box.gate.write.mute()
box.gate.write.unmute()
box.writer.mute()
box.writer.unmute()
console.log(blocked, Struct.toString(box))
`,
    )

    const cli = new URL('../src/cli.ts', import.meta.url).pathname
    const result = spawnSync(process.execPath, [cli, 'run', main], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 15_000,
    })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout.trim()).toBe('2 {"value":1}')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
