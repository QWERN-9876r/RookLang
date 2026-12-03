import { afterEach, expect, it, vi } from 'vitest'
import { createWorld } from '../site/examples/js/map-editor/world.js'
import { compare, TICKS, TRIALS } from '../site/src/map-editor/measure.js'

function setup(mismatch = false) {
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('scheduler', { yield: async () => {} })

  const start = createWorld(128, 0)
  const closed = vi.fn()
  const status = vi.fn()
  const factory = (language) => async () => {
    let world = start

    return {
      getWorld: () => world,
      reset: async () => {
        world = start
      },
      step: async () => {
        const tick = world.tick + 1
        const sequence = Number(mismatch && language === 'javascript' && tick === TICKS)

        world = { ...world, tick, sequence }

        return {
          world,
          patch: { reason: '' },
          elapsed: 1,
          simulation: 0.5,
          exchange: 0.5,
          bytes: 8,
        }
      },
      close: closed,
    }
  }
  const engines = { rook: factory('rook'), javascript: factory('javascript') }
  const callbacks = { status, initial: vi.fn(), publish: vi.fn(), result: vi.fn() }
  const abort = new globalThis.AbortController()

  return { engines, callbacks, abort, closed }
}

afterEach(() => vi.unstubAllGlobals())

it.each([true, false])(
  'pairs every available mode across languages (shared = %s)',
  async (parallel) => {
    const { engines, callbacks, abort, closed } = setup()
    const result = await compare(
      engines,
      { size: 128, population: 0, parallel, quality: 0 },
      callbacks,
      abort.signal,
    )
    const counts = [TRIALS, TRIALS, parallel ? TRIALS : 0]
    const total = counts.reduce((sum, runs) => sum + runs, 0) * 2

    expect(result.runs.rook.map((runs) => runs.length)).toEqual(counts)
    expect(result.runs.javascript.map((runs) => runs.length)).toEqual(counts)
    expect(closed).toHaveBeenCalledTimes(total)
    expect(result.digest).toMatch(/^[a-f0-9]{8}$/)
    expect(result.runs.javascript[0][0].times).toHaveLength(TICKS)
    expect(callbacks.status.mock.calls.slice(0, 4)).toEqual([
      [0, 0, 'rook'],
      [0, 0, 'javascript'],
      [1, 0, 'rook'],
      [1, 0, 'javascript'],
    ])
    expect(callbacks.status.mock.calls[(parallel ? 3 : 2) * 2]).toEqual([1, 1, 'javascript'])
  },
)

it('rejects differing canonical states between the implementations', async () => {
  const { engines, callbacks, abort, closed } = setup(true)

  await expect(
    compare(
      engines,
      { size: 128, population: 0, parallel: true, quality: 0 },
      callbacks,
      abort.signal,
    ),
  ).rejects.toThrow('canonicalMismatch')
  expect(closed).toHaveBeenCalledTimes(2)
  expect(callbacks.result).toHaveBeenCalledTimes(1)
})
