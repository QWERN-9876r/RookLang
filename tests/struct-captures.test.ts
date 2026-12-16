import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { build } from '../src/project/build.ts'
import { moduleProject } from './project.ts'

describe('structures in goroutine literals', () => {
  it.each(['shared', 'fallback'])(
    'preserves local captures and literal arguments in %s mode',
    (mode) => {
      const dir = moduleProject('rook-struct-capture-')

      try {
        const file = join(dir, 'main.rk')

        writeFileSync(
          file,
          `struct Counter {
    n number
    mu rwMutex

    async add(amount number) {
        await mu.mute()
        defer mu.unmute()
        n += amount
    }
}
func twice(number number) number {
    return number * 2
}
async func run() {
    const counter = Counter{n: 1}
    const step = 2
    const returned = await go async func(extra number) Counter {
        await counter.add(step + extra)
        return counter
    }(3)
    await go async func(value Counter) {
        await value.add(4)
    }(counter)
    go for amount in [1, 2, 3] {
        await counter.add(amount)
    }
    const parts = [Counter{n: 2}, Counter{n: 4}]
    go for part in parts {
        await counter.add(part.n)
    }
    const reading = struct{value: 1}
    await go func() {
        reading.value += 3
    }()
    let eval = 2
    const config = { amount: 1, hits: 0 }
    const meter = struct{
        total: 0

        add() {
            total += twice(eval) + config.amount
            config.hits++
        }
    }
    eval = 3
    await go func() { meter.add() }()
    eval = 4
    config.amount = 2
    await go func() { meter.add() }()
    go for _ in [0] { meter.add() }
    const ordinary = { value: 1 }
    await go func() { ordinary.value++ }()
    console.log(counter.n, returned == counter, Struct.toString(reading), meter.total, config.hits, ordinary.value)
}
await run()`,
        )

        const result = build([file])

        expect(result.errors).toEqual([])
        expect(result.outputs[0]?.schemas).toHaveLength(3)
        for (const output of result.outputs) {
          writeFileSync(output.output, output.code)
          if (output.worker) writeFileSync(output.worker.output, output.worker.code)
        }

        const args =
          mode === 'shared'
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
          mode === 'shared'
            ? ''
            : 'WARNING: SharedArrayBuffer is unavailable; shared structure calls run in their owning thread\n',
        )
        expect(run.status).toBe(0)
        expect(run.stdout).toBe(`22 true {"value":4} 27 ${mode === 'shared' ? 0 : 3} 1\n`)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})
