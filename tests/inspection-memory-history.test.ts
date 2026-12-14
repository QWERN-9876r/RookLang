import { expect, test } from 'vitest'
import { rookModule } from './chrome-rook-module.ts'

type Entity = {
  id: string
  category: string
  pool?: string
  offset?: number
  allocated?: number
  capacity?: number
  bookkeeping?: number
  released?: boolean
}

type Point = { used: number; capacity: number; known: boolean; connected: boolean }

const { memoryHistory, compareMemory } = await rookModule<{
  memoryHistory: (events: unknown[]) => {
    points: Point[]
    peak: number
    jumps: { index: number; delta: number }[]
  }
  compareMemory: (
    before: Map<string, Entity>,
    after: Map<string, Entity>,
  ) => { used: number; capacity: number; added: Entity[]; released: Entity[]; resized: Entity[] }
}>('memory-history')

const pool = { id: 'pool:p', category: 'pool', capacity: 1024, bookkeeping: 16 }
const block = { id: 'pool:p:16', category: 'block', pool: pool.id, offset: 16, allocated: 256 }
const structure = {
  id: 'struct:s',
  category: 'structure',
  pool: pool.id,
  offset: 16,
  allocated: 256,
  bookkeeping: 32,
}

function event(seq: number, kind: string, entity: Entity) {
  return { seq, kind, ids: [entity.id], data: entity }
}

function snapshot(seq: number, entities: Entity[]) {
  return { seq, kind: 'snapshot', ids: [], data: { entities } }
}

function state(...entities: Entity[]) {
  return new Map(entities.map((entity) => [entity.id, entity]))
}

test('charts occupied bytes and capacity through allocation, release and a recording gap', () => {
  const history = memoryHistory([
    snapshot(0, [pool]),
    event(1, 'block allocated', block),
    event(2, 'structure allocated', structure),
    event(3, 'block released', { ...block, released: true }),
    event(9, 'block allocated', { ...block, released: false }),
    snapshot(10, [block, structure, pool]),
  ])

  expect(history.points).toEqual([
    { used: 16, capacity: 1024, known: true, connected: false },
    { used: 272, capacity: 1024, known: true, connected: true },
    { used: 304, capacity: 1056, known: true, connected: true },
    { used: 16, capacity: 1024, known: true, connected: true },
    { used: 272, capacity: 1024, known: false, connected: false },
    { used: 304, capacity: 1056, known: true, connected: false },
  ])
  expect(history.peak).toBe(2)
  expect(history.jumps).toEqual([
    { index: 1, delta: 256 },
    { index: 2, delta: 32 },
    { index: 3, delta: -288 },
  ])
})

test('compares physical blocks and distinguishes reuse from getting a more descriptive label', () => {
  const before = state(pool, block, structure)
  const renamed = compareMemory(state(pool, block), before)
  const reused = compareMemory(
    before,
    state(pool, block, { ...structure, id: 'struct:replacement' }),
  )
  const released = compareMemory(before, state(pool))

  expect(renamed).toMatchObject({ added: [], released: [], resized: [], used: 32 })
  expect(reused).toMatchObject({
    added: [{ id: 'struct:replacement' }],
    released: [{ id: 'struct:s' }],
    resized: [],
    used: 0,
    capacity: 0,
  })
  expect(released).toMatchObject({
    added: [],
    released: [{ id: 'struct:s' }],
    used: -288,
    capacity: -32,
  })
})
