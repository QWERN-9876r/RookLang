import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { build } from '../src/project/build.ts'
import { moduleProject } from './project.ts'

const allocator = '../src/runtime/shared-pool.js'
const { $$poolAllocate, $$poolRelease } = (await import(allocator)) as {
  $$poolAllocate(this: void, pool: SharedArrayBuffer, size: number): number
  $$poolRelease(this: void, pool: SharedArrayBuffer, offset: number, size: number): void
}
const transfer = '../src/runtime/shared-lease.js'
const { $$leaseStruct, $$cancelStructLease, $$receiveStructLease } = (await import(transfer)) as {
  $$leaseStruct(this: void, handle: Handle): Handle
  $$cancelStructLease(this: void, handle: Handle): void
  $$receiveStructLease(this: void, handle: Handle, attach: (handle: Handle) => void): void
}

interface Handle {
  buffer: SharedArrayBuffer
  pool: SharedArrayBuffer
}

function pool() {
  const buffer = new SharedArrayBuffer(64, { maxByteLength: 1024 })

  new Int32Array(buffer)[1] = 16

  return buffer
}

describe('shared payload offsets', () => {
  it('grows through existing views, coalesces released blocks and preserves live data', () => {
    const buffer = pool()
    const bytes = new Uint8Array(buffer)
    const first = $$poolAllocate(buffer, 15)
    const second = $$poolAllocate(buffer, 2)
    const live = $$poolAllocate(buffer, 256)

    bytes[live] = 143
    $$poolRelease(buffer, second, 2)
    $$poolRelease(buffer, first, 15)
    expect($$poolAllocate(buffer, 24)).toBe(first)
    expect(bytes[live]).toBe(143)
    expect(buffer.byteLength).toBeGreaterThan(64)
  })

  it('keeps a block reserved while a receiver has claimed the lease', () => {
    const backing = pool()
    const control = new SharedArrayBuffer(24)
    const header = new Int32Array(control)
    const first = $$poolAllocate(backing, 8)

    header[2] = first
    header[3] = 8

    const leased = $$leaseStruct({ pool: backing, buffer: control })

    $$receiveStructLease(leased, () => {
      $$cancelStructLease(leased)
      expect($$poolAllocate(backing, 8)).not.toBe(first)
    })

    expect($$poolAllocate(backing, 8)).toBe(first)
  })

  it('rejects a late receiver after a transfer was cancelled and its block reused', () => {
    const backing = pool()
    const control = new SharedArrayBuffer(24)
    const header = new Int32Array(control)
    const first = $$poolAllocate(backing, 8)

    header[2] = first
    header[3] = 8

    const leased = $$leaseStruct({ pool: backing, buffer: control })

    $$cancelStructLease(leased)
    expect($$poolAllocate(backing, 8)).toBe(first)
    expect(() => $$receiveStructLease(leased, () => {})).toThrow('transfer has already ended')
  })
})

it('uses the same growing pool for a root grown by a worker and a root created in that worker', () => {
  const dir = moduleProject('rook-shared-grow-')

  try {
    const source = join(dir, 'main.rk')

    writeFileSync(
      source,
      `struct Payload {
    text string
}
func fill(payload Payload) {
    payload.text = "Ж".repeat(90000)
}
func create() Payload {
    return Payload{text: "😀".repeat(70000)}
}
const first = Payload{text: "a"}
await go fill(first)
const second = await go create()
console.log(first.text.length, second.text.length, first.text[0], second.text.endsWith("😀"))
`,
    )

    const result = build([source])

    expect(result.errors).toEqual([])
    for (const output of result.outputs) {
      writeFileSync(output.output, output.code)

      if (output.worker) writeFileSync(output.worker.output, output.worker.code)
    }

    const run = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `await import('./main.js');
       console.log(globalThis[Symbol.for('rook.struct.pool')].byteLength);`,
      ],
      { cwd: dir, encoding: 'utf8', timeout: 10_000 },
    )

    expect(run.stderr).toBe('')
    expect(run.status).toBe(0)

    const [data, capacity] = run.stdout.trim().split('\n')

    expect(data).toBe('90000 140000 Ж true')
    expect(Number(capacity)).toBeGreaterThan(280_000)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
