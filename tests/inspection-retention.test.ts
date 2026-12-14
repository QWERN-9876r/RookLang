import { expect, it, vi } from 'vitest'
import { rookModule } from './chrome-rook-module.ts'

type Row = { seq: number; kind: string; time: number; thread: string; ids: string[]; data: object }

const row = (seq: number, kind: string, id: string, data = {}): Row => ({
  seq,
  kind,
  ids: id ? [id] : [],
  data,
  thread: 'main',
  time: 100 + seq,
})

it('preserves allocation steps when the runtime transport is full', async () => {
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

    bridge.start('long', { long: true })
    $$inspectionEvent('pool allocated', 'p', { category: 'pool', capacity: 8192 })
    $$inspectionEvent('block allocated', 'p:0', { category: 'block', pool: 'p', allocated: 3072 })
    $$inspectionEvent('structure allocated', 's', { category: 'structure', type: 'SharedRecord' })
    for (let i = 0; i < 3996; i++) $$inspectionEvent('channel send', 'jobs', {})

    // This row is itself the one that fills the buffer.
    $$inspectionEvent('array allocated', 'array:a', { category: 'array', allocated: 2048 })

    const batch = bridge.stop('long')

    expect(batch.stopped).toBe('')
    expect(batch.events.map((event) => [event.seq, event.kind])).toEqual([
      [0, 'snapshot'],
      [1, 'pool allocated'],
      [2, 'block allocated'],
      [3, 'structure allocated'],
      [4000, 'array allocated'],
      [4001, 'snapshot'],
    ])
    expect(batch.events.at(-1)?.data).toMatchObject({ omitted: 0 })
  } finally {
    Reflect.deleteProperty(globalThis, descriptor)
    vi.unstubAllGlobals()
  }
})

it('retains the initial memory steps and the transition at a panel checkpoint', async () => {
  const { empty, append, replay, exportRecording } = await rookModule<{
    empty: () => { events: Row[]; omissions: number }
    append: (recording: object, batch: object, long: boolean) => void
    replay: (
      events: Row[],
      cursor: number,
    ) => { entities: Map<string, object>; incomplete: boolean }
    exportRecording: (recording: object, include: boolean) => string
  }>('recording')
  const recording = empty()
  const traffic = Array.from({ length: 15996 }, (_, index) =>
    row(index + 3, 'channel send', 'jobs'),
  )
  const events = [
    row(0, 'snapshot', '', { entities: [] }),
    row(1, 'block allocated', 'p:0', { category: 'block', pool: 'p', allocated: 3072 }),
    row(2, 'structure allocated', 's', { category: 'structure', pool: 'p', type: 'SharedRecord' }),
    ...traffic,
    row(15999, 'structure allocated', 't', { category: 'structure', value: { text: 'private' } }),
    row(16000, 'channel receive', 'jobs'),
  ]

  append(recording, { version: 1, events }, true)

  expect(recording.events.map((event) => event.seq)).toEqual([0, 1, 2, 15999, 16000])
  expect(recording.omissions).toBe(15996)
  expect(replay(recording.events, 1).entities.has('s')).toBe(false)
  expect(replay(recording.events, 2).entities.get('s')).toMatchObject({ type: 'SharedRecord' })
  expect(recording.events[3]?.data).toMatchObject({ memoryChange: { kind: 'structure allocated' } })
  expect(replay(recording.events, 3).entities.has('t')).toBe(true)
  expect(exportRecording(recording, false)).not.toContain('private')
})
