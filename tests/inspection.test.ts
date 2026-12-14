import { describe, expect, it, vi } from 'vitest'
import { compile } from '../src/index.ts'
import { rookModule } from './chrome-rook-module.ts'

type Row = { seq: number; kind: string; time: number; thread: string; ids: string[]; data: object }
type Replayed = { entities: Map<string, Record<string, unknown>>; incomplete: boolean }

function row(seq: number, kind: string, id: string, data: object): Row {
  return { seq, kind, ids: [id], data, thread: seq % 2 ? 'worker' : 'main', time: 100 + seq }
}

const snapshot = (seq = 0) => row(seq, 'snapshot', '', { entities: [] })

const load = () =>
  rookModule<{
    replay: (events: Row[], cursor: number) => Replayed
    empty: () => { events: Row[]; stopped: string; omissions: number }
    append: (recording: object, batch: object, long: boolean) => void
    exportRecording: (recording: object, includeValues: boolean) => string
  }>('recording')

describe('profiler replay', () => {
  it('reconstructs the memory acceptance example and its release in either seek direction', async () => {
    const { replay } = await load()

    type MemoryModel = {
      capacity: number
      totals: Record<string, number>
      buffers: { blocks: { group: string }[] }[]
    }

    const { memory, occupiedMemory, formatBytes } = await rookModule<{
      memory: (entities: Replayed['entities']) => MemoryModel
      occupiedMemory: (model: MemoryModel) => MemoryModel
      formatBytes: (bytes: number) => string
    }>('memory')
    const events = [
      snapshot(),
      row(1, 'pool allocated', 'pool:p', { category: 'pool', capacity: 8192 }),
      row(2, 'block allocated', 'pool:p:0', {
        category: 'block',
        pool: 'pool:p',
        offset: 0,
        allocated: 3072,
      }),
      row(3, 'block allocated', 'pool:p:3072', {
        category: 'block',
        pool: 'pool:p',
        offset: 3072,
        allocated: 1024,
      }),
      row(4, 'array allocated', 'array:a', {
        category: 'array',
        capacity: 2048,
        allocated: 2048,
      }),
      row(5, 'array seen on thread', 'array:a', { category: 'array' }),
      row(6, 'block released', 'pool:p:3072', { category: 'block', released: true }),
    ]
    const original = memory(replay(events, 5).entities)

    expect(original).toMatchObject({
      capacity: 10240,
      totals: { structure: 4096, array: 2048, bookkeeping: 0, free: 4096 },
    })
    expect(memory(replay(events, 6).entities)).toMatchObject({
      capacity: 10240,
      totals: { structure: 3072, array: 2048, bookkeeping: 0, free: 5120 },
    })

    const occupied = occupiedMemory(original)

    expect(occupied).toMatchObject({
      capacity: 6144,
      totals: { structure: 4096, array: 2048, bookkeeping: 0, free: 0 },
    })
    expect(
      occupied.buffers.flatMap((buffer) => buffer.blocks.map((block) => block.group)),
    ).not.toContain('free')
    expect(formatBytes(35)).toBe('35 B')
    expect(formatBytes(201232)).toBe('196.5 KiB')
    expect(formatBytes(134333536)).toBe('128.1 MiB')
    expect(memory(replay(events, 5).entities)).toEqual(original)
  })

  it('scales both dimensions by the square root of the share of total capacity', async () => {
    type Block = { id: string; bytes: number; group: string }
    type Tile = { item: Block; x: number; y: number; width: number; height: number }

    const { layoutMemory } = await rookModule<{
      layoutMemory: (model: object) => Tile[]
    }>('treemap')
    const kib = 1024
    const blocks: Block[] = [
      ...Array.from({ length: 4 }, (_, i) => ({
        id: 'structure:' + i,
        bytes: 2048 * kib,
        group: 'structure',
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: 'bookkeeping:' + i,
        bytes: 17 * kib,
        group: 'bookkeeping',
      })),
    ]
    const occupied = blocks.reduce((sum, block) => sum + block.bytes, 0)
    const capacity = 16 * 1024 * kib
    const model = {
      capacity,
      buffers: [{ blocks: [...blocks, { id: 'free', bytes: capacity - occupied, group: 'free' }] }],
    }
    const tiles = layoutMemory(model)

    expect(tiles).toHaveLength(blocks.length)
    expect(tiles[0]).toMatchObject({ x: 0, y: 0 })
    expect(tiles.some((tile) => tile.x > 0)).toBe(true)
    expect(tiles.some((tile) => tile.y > 0)).toBe(true)
    expect(tiles.reduce((sum, tile) => sum + tile.width * tile.height, 0)).toBeCloseTo(
      occupied / capacity,
    )
    for (const [index, tile] of tiles.entries()) {
      const expected = Math.sqrt(tile.item.bytes / capacity)

      expect(tile.width).toBeCloseTo(expected, 12)
      expect(tile.height).toBeCloseTo(expected, 12)
      expect(tile.x + tile.width).toBeLessThanOrEqual(1 + 1e-10)
      for (const other of tiles.slice(index + 1)) {
        const overlapX =
          Math.min(tile.x + tile.width, other.x + other.width) - Math.max(tile.x, other.x)
        const overlapY =
          Math.min(tile.y + tile.height, other.y + other.height) - Math.max(tile.y, other.y)

        expect(Math.min(overlapX, overlapY)).toBeLessThanOrEqual(1e-10)
      }
    }

    for (const tile of tiles.filter((entry) => entry.x > 0)) {
      expect(
        tiles.some(
          (other) =>
            Math.abs(other.x + other.width - tile.x) < 1e-10 &&
            Math.min(other.y + other.height, tile.y + tile.height) - Math.max(other.y, tile.y) >
              1e-10,
        ),
      ).toBe(true)
    }

    expect(layoutMemory(model)).toEqual(tiles)

    const packed = layoutMemory({ capacity: occupied, buffers: [{ blocks }] })

    expect(packed.some((tile) => tile.y + tile.height > 1)).toBe(true)
    expect(packed[4]?.height).toBeCloseTo(Math.sqrt((17 * kib) / occupied), 12)
  })

  it('compares only the comparable part of a truncated value', async () => {
    const { recordedChange } = await rookModule<{
      recordedChange: (before: unknown, after: unknown, partial: boolean) => boolean
    }>('interaction')

    expect(recordedChange([1, 2], [1], true)).toBe(false)
    expect(recordedChange([1, 2], [1], false)).toBe(true)
    expect(recordedChange([1, 2, 3], [1, 4], true)).toBe(true)
    expect(recordedChange({ known: 0 }, { known: 0, unretained: 1 }, true)).toBe(false)
    expect(recordedChange('prefix', 'prefix suffix', true)).toBe(false)
    expect(recordedChange('first prefix', 'second prefix', true)).toBe(true)
    expect(recordedChange({ unavailable: true }, null, false)).toBe(false)
  })

  it('plays memory transitions and the final event in sequence order', async () => {
    const { memoryFrames } = await rookModule<{
      memoryFrames: (events: Row[], cursor: number) => number[]
    }>('interaction')
    const events = [
      snapshot(),
      row(1, 'channel send', 'jobs', {}),
      row(2, 'block allocated', 'p', {}),
      row(3, 'structure updated', 'rec', {}),
      row(4, 'block released', 'p', {}),
      row(5, 'goroutine returns', 'task', {}),
    ]

    expect(memoryFrames(events, 0)).toEqual([2, 3, 4, 5])
    expect(memoryFrames(events, 3)).toEqual([4, 5])
  })

  it('locates known timeline gaps and preserves sequence ties when seeking', async () => {
    const { timelineData, nearestEvent } = await rookModule<{
      timelineData: (events: Row[]) => { times: number[]; gaps: object[]; unlocated: boolean }
      nearestEvent: (position: number, range: object, times: number[], cursor: number) => number
    }>('interaction')
    const events = [
      snapshot(),
      row(1, 'structure updated', 'rec', {}),
      { ...row(2, 'structure updated', 'rec', {}), time: 101 },
      row(7, 'structure updated', 'rec', {}),
      row(8, 'snapshot', '', { entities: [], incomplete: true }),
      snapshot(10),
      row(11, 'snapshot', '', { entities: [], omitted: 1 }),
    ]
    const axis = timelineData(events)
    const range = { first: 0, last: 6 }

    expect(axis).toEqual({
      times: [100, 101, 101, 107, 108, 110, 111],
      steps: [0, 1, 2, 3, 4, 5, 6],
      gaps: [{ from: 2, to: 5 }],
      milestones: [],
      unlocated: true,
    })
    expect(nearestEvent(100000, range, axis.times, 2)).toBe(2)
    expect(nearestEvent(630000, range, axis.times, 2)).toBe(3)
    expect(nearestEvent(1000000, range, axis.times, 0)).toBe(6)
    expect(nearestEvent(500000, { first: 1, last: 2 }, axis.times, 1)).toBe(2)
  })

  it('keeps object navigation and A/B comparisons attached to recorded events', async () => {
    const { differs, fieldEvent, markerIndexes, timelineRange } = await rookModule<{
      differs: (before: unknown, after: unknown) => boolean
      fieldEvent: (events: Row[], entity: string, field: string, a: number, b: number) => number
      markerIndexes: (events: Row[], selected: string) => number[]
      timelineRange: (count: number, cursor: number, scale: number) => object
    }>('interaction')
    const events = [
      snapshot(),
      row(1, 'structure updated', 'rec', { path: [{ name: 'revision' }] }),
      row(2, 'structure updated', 'other', { path: ['revision'] }),
      row(3, 'structure updated', 'rec', { path: ['items', 1] }),
      row(4, 'structure updated', 'rec', { path: ['revision'] }),
    ]

    expect(markerIndexes(events, 'rec')).toEqual([1, 3, 4])
    expect(fieldEvent(events, 'rec', 'revision', 0, 4)).toBe(4)
    expect(fieldEvent(events, 'rec', 'revision', 4, 0)).toBe(1)
    expect(fieldEvent(events, 'rec', 'revision', 4, 4)).toBe(-1)
    expect(fieldEvent(events, 'rec', 'revision', 1, 3)).toBe(-1)
    expect(timelineRange(101, 100, 4)).toEqual({ first: 75, last: 100 })
    expect(differs([0, null], [0, null])).toBe(false)
    expect(differs([0, null], [0, 1])).toBe(true)
  })

  it('replays independent mutex requests with a writer waiting for two readers', async () => {
    const { replay } = await load()
    const id = 'mutex:record'
    const readers = [
      { key: 'r1', mode: 'read' },
      { key: 'r2', mode: 'read' },
    ]
    const writer = { key: 'w', mode: 'write' }
    const transition = (seq: number, phase: string, request: object) =>
      row(seq, `mutex ${phase}`, id, { phase, category: 'mutex', request })
    const events = [
      snapshot(),
      transition(1, 'acquire', readers[0]!),
      transition(2, 'acquire', readers[1]!),
      transition(3, 'wait', writer),
      transition(4, 'release', readers[0]!),
      transition(5, 'release', readers[1]!),
      transition(6, 'acquire', writer),
    ]

    expect(replay(events, 3).entities.get(id)).toMatchObject({
      holders: readers,
      waiters: [writer],
    })
    expect(replay(events, 6).entities.get(id)).toMatchObject({
      holders: [writer],
      waiters: [],
    })
  })

  it('retains historical values and strips snapshot and event values from default export', async () => {
    const { replay, exportRecording, empty, append } = await load()
    const first = row(0, 'snapshot', '', { entities: [{ id: 'a', value: [1, 2] }] })
    const events = [first, row(1, 'array updated', 'a', { index: 0, delta: true, value: 7 })]
    const recording = empty()

    append(recording, { version: 1, events }, false)
    expect(replay(events, 0).entities.get('a')?.value).toEqual([1, 2])
    expect(replay(events, 1).entities.get('a')?.value).toEqual([7, 2])
    expect(exportRecording(recording, false)).not.toContain('"value"')
    expect(exportRecording(recording, true)).toContain('"value"')
  })

  it('replays exact shared-field writes with full deduplicated strings', async () => {
    const { replay, exportRecording, empty, append } = await load()
    const description = 'Catalog metadata'.repeat(65536)
    const reference = { $$rookString: 0 }
    const events = [
      row(0, 'snapshot', '', {
        strings: [[0, description]],
        entities: [{ id: 'a', value: { description: reference, values: [1, 2], revision: 0 } }],
      }),
      row(1, 'structure allocated', 'b', { value: { description: reference } }),
      row(2, 'structure updated', 'a', { valuePath: [{ name: 'values' }, '1'], value: 7 }),
      row(3, 'structure updated', 'a', { valuePath: [{ name: 'values' }], value: [7] }),
      row(4, 'structure updated', 'a', { valuePath: [{ name: 'revision' }], value: 1 }),
    ]
    const recording = empty()

    append(recording, { version: 1, events }, false)

    expect(replay(events, 0).entities.get('a')?.value).toEqual({
      description,
      values: [1, 2],
      revision: 0,
    })
    expect(replay(events, 2).entities.get('a')?.value).toEqual({
      description,
      values: [1, 7],
      revision: 0,
    })
    expect(replay(events, 4).entities.get('a')?.value).toEqual({
      description,
      values: [7],
      revision: 1,
    })
    expect(replay(events, 4).entities.get('b')?.value).toEqual({ description })
    expect(exportRecording(recording, false)).not.toMatch(/Catalog metadata|valuePath|rookString/)
  })

  it('ends an exact recording at a gap and restores replay after a long-mode checkpoint', async () => {
    const { replay, append, empty } = await load()
    const events = [snapshot(), row(2, 'channel closed', 'c', { state: 'closed' }), snapshot(3)]
    const exact = empty()
    const long = empty()

    append(exact, { version: 1, events }, false)
    append(long, { version: 1, events }, true)
    expect(exact.events).toHaveLength(1)
    expect(exact.stopped).toContain('gap')
    expect(long.omissions).toBe(1)
    expect(replay(long.events, 1).incomplete).toBe(true)
    expect(replay(long.events, 2).incomplete).toBe(false)
  })
})

it('emits no bridge or profiler code through the standard inline runtime', () => {
  const result = compile('const b = make(byte[], 12, shared)\nconsole.log(b.length)', {
    runtime: 'inline',
  })

  expect(result.diagnostics).toEqual([])
  expect(result.code).not.toMatch(/rook\.inspector|rookInspection|inspectArray/)
})

it('stops exact capture at the runtime limit and checkpoints a long capture', async () => {
  const descriptor = Symbol.for('rook.inspector.v1')
  const runtime = new URL('../src/runtime/development/inspection.js', import.meta.url)
  const page = {}

  vi.stubGlobal('document', {})
  vi.stubGlobal('self', page)
  vi.stubGlobal('top', page)
  try {
    const { $$inspectionEvent } = (await import(/* @vite-ignore */ runtime.href)) as {
      $$inspectionEvent: (kind: string, id: string, data: object) => void
    }
    const bridge = Reflect.get(globalThis, descriptor) as {
      start(id: string, options: object): void
      stop(id: string): { events: Row[]; stopped: string }
    }

    bridge.start('exact', {})
    for (let i = 0; i < 5000; i++) $$inspectionEvent('array updated', 'a', { index: i })

    const exact = bridge.stop('exact')

    expect(exact.events).toHaveLength(4000)
    expect(exact.stopped).toContain('limit')

    bridge.start('long', { long: true })
    for (let i = 0; i < 5000; i++) $$inspectionEvent('array updated', 'a', { index: i })

    const long = bridge.stop('long')

    expect(long.stopped).toBe('')
    expect(long.events[0]).toMatchObject({ kind: 'snapshot', data: { omitted: 4001 } })
    expect(long.events.at(-1)).toMatchObject({ data: { index: 4999 } })
  } finally {
    Reflect.deleteProperty(globalThis, descriptor)
    vi.unstubAllGlobals()
  }
})
