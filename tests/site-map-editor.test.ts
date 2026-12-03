import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const run = promisify(execFile)
const loader = fileURLToPath(new URL('../src/loader.ts', import.meta.url))
const fixture = fileURLToPath(new URL('./fixtures/map-editor.js', import.meta.url))

it.each([
  [128, 256],
  [256, 1024],
])(
  'agrees across both languages and all three exchange modes on a %i-cell-wide island with %i inhabitants',
  async (size, population) => {
    const { stdout, stderr } = await run(
      process.execPath,
      ['--import', loader, fixture, String(size), String(population)],
      { timeout: 55_000 },
    )

    expect(stderr).toBe('')
    expect(stdout.trim()).toBe('same canonical state')
  },
  60_000,
)
