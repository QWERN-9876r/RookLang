import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { build } from '../src/project/build.ts'
import { compile } from '../src/index.ts'
import { moduleProject } from './project.ts'

const CELL = `struct Cell {
    value = 0
    private mu rwMutex

    async add(delta number) {
        await mu.mute()
        defer mu.unmute()
        value += delta
    }
}
`

describe('shared structures in channels', () => {
  it('leaves a local struct channel free of the FlatBuffers runtime', () => {
    const result = compile(`${CELL}
const ch = chan<Cell>(1)
ch <- Cell{}
console.log((<-ch)?.value)
`)

    expect(result.diagnostics).toEqual([])
    expect(result.code).not.toContain('rooklang/runtime/flatbuffers')
  })

  it.each(['worker', 'owner'])('preserves ownership through send and select in %s mode', (mode) => {
    const dir = moduleProject('rook-struct-channel-')

    try {
      const file = join(dir, 'main.rk')

      writeFileSync(
        file,
        `${CELL}
async func process(inbox <-chan Cell, outbox chan<- Cell, discarded chan<- Cell) {
    const item = <-inbox
    if item == null { return }
    await item.add(2)
    select {
    case discarded <- Cell{value: 99}:
        console.log("unexpected")
    default:
    }
    select {
    case outbox <- item:
    }
}

async func fromWorker() chan Cell {
    const ch = chan<Cell>(2)
    ch <- Cell{value: 21}
    ch <- Cell{value: 22}
    return ch
}

async func run() {
    const cell = Cell{value: 1}
    const inbox = chan<Cell>(1)
    const outbox = chan<Cell>()
    const discarded = chan<Cell>()
    inbox <- cell
    const task = go process(inbox, outbox, discarded)
    select {
    case value = <-outbox:
        if value != null {
            await value.add(4)
            console.log(value == cell, value.value)
        }
    }
    await task
    close(outbox)
    const empty, ok = <-outbox
    console.log(empty, ok)
    const workerQueue = await go fromWorker()
    const workerCell = <-workerQueue
    console.log(workerCell?.value)
    const never = chan<Cell>()
    select {
    case value = <-workerQueue:
        console.log(value?.value)
    case <-never:
        console.log("unexpected")
    }
    close(never)
    close(workerQueue)
}
await run()
`,
      )

      const result = build([file])

      expect(result.errors).toEqual([])
      expect(result.outputs[0]?.schemas).toHaveLength(1)
      for (const output of result.outputs) {
        writeFileSync(output.output, output.code)
        if (output.worker) writeFileSync(output.worker.output, output.worker.code)
      }

      const args =
        mode === 'worker'
          ? ['main.js']
          : [
              '--input-type=module',
              '-e',
              "globalThis.SharedArrayBuffer = undefined; await import('./main.js')",
            ]
      const run = spawnSync(process.execPath, args, {
        cwd: dir,
        encoding: 'utf8',
        timeout: 10_000,
      })

      expect(run.stderr).toBe(
        mode === 'worker'
          ? ''
          : 'WARNING: SharedArrayBuffer is unavailable; shared structure calls run in their owning thread\n',
      )
      expect(run.status).toBe(0)
      expect(run.stdout).toBe('true 7\nnull false\n21\n22\n')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
