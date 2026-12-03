import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { compile } from '../src/index.ts'

function worker(body: string, strictSharedAccess = false) {
  return compile(
    `struct Cart {
    count number
    mu rwMutex
}
async func work(cart Cart) number {
${body}
}
const cart = Cart{count: 0}
console.log(await go work(cart), await go work(cart))
`,
    { strictSharedAccess },
  )
}

describe('shared field diagnostics', () => {
  it('warns about unlocked access in a worker even when several calls share the same body', () => {
    const result = worker(`    cart.count++
    return cart.count`)

    expect(result.diagnostics).toEqual([])
    expect(result.warnings.map(({ message }) => message)).toEqual([
      'shared field "cart.count" has no visible write lock; acquire "cart.mu.mute()" before access',
      'shared field "cart.count" has no visible read lock; acquire "cart.mu.readMute()" before access',
    ])
  })

  it('accepts a deferred write release and distinguishes a read lock from a write lock', () => {
    const locked = worker(`    await cart.mu.mute()
    defer cart.mu.unmute()
    cart.count += 1
    return cart.count`)
    const readOnly = worker(`    await cart.mu.readMute()
    cart.count += 1
    cart.mu.readUnmute()
    return cart.count`)

    expect(locked.diagnostics).toEqual([])
    expect(locked.warnings).toEqual([])
    expect(readOnly.diagnostics).toEqual([])
    expect(readOnly.warnings.map(({ message }) => message)).toEqual([
      expect.stringContaining('write lock'),
      expect.stringContaining('read lock'),
    ])
  })

  it('distinguishes read and write views and rejects writes under a standalone reader lock', () => {
    const write = worker('    await cart.mu.write.mute()\n    cart.count++\n    return cart.count')
    const read = worker('    await cart.mu.read.mute()\n    return cart.count')
    const standalone = worker('    await cart.mu.mute()\n    cart.count++\n    return cart.count')
    const source = `struct Record {
    mu rMutex
    count number
}
func update(record Record) {
    record.mu.mute()
    record.count++
    record.mu.unmute()
}
await go update(Record{count: 0})`

    for (const result of [write, read, standalone]) {
      expect(result.diagnostics).toEqual([])
      expect(result.warnings).toEqual([])
    }

    expect(compile(source, { strictSharedAccess: true }).diagnostics[0]?.message).toContain(
      'use a wMutex or rwMutex to protect writes',
    )
  })
})

it('rejects the same findings in strict mode', () => {
  const result = worker('    return cart.count', true)

  expect(result.code).toBe('')
  expect(result.warnings).toEqual([])
  expect(result.diagnostics[0]?.message).toContain('has no visible read lock')
})

it('takes strict shared access from the nearest package configuration', () => {
  const parent = mkdtempSync(join(tmpdir(), 'rook-strict-config-'))
  const child = join(parent, 'nested')
  const source = `struct Cart {
    count number
    mu rwMutex
}
func count(cart Cart) number {
    return cart.count
}
const cart = Cart{count: 0}
await go count(cart)`

  try {
    mkdirSync(child)
    writeFileSync(join(parent, 'package.json'), '{"rook":{"strictSharedAccess":true}}')
    writeFileSync(join(child, 'package.json'), '{}')

    const filename = join(parent, 'cart.rk')

    writeFileSync(filename, source)
    expect(compile(source, { filename }).diagnostics[0]?.message).toContain('no visible read lock')
    expect(compile(source, { filename: join(child, 'cart.rk') }).warnings[0]?.message).toContain(
      'no visible read lock',
    )
    expect(compile(source, { filename, strictSharedAccess: false }).diagnostics).toEqual([])

    const checked = spawnSync(
      process.execPath,
      [new URL('../src/cli.ts', import.meta.url).pathname, 'check', filename],
      { encoding: 'utf8' },
    )

    expect(checked.status).toBe(1)
    expect(checked.stderr).toContain('no visible read lock')
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})
