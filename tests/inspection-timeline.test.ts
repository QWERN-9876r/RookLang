import { expect, it } from 'vitest'
import { rookModule } from './chrome-rook-module.ts'

it('separates memory steps that cluster at the end of elapsed time', async () => {
  const { timelineData, timelineCoordinates, nearestEvent } = await rookModule<{
    timelineData: (events: object[]) => object
    timelineCoordinates: (data: object, view: object) => number[]
    nearestEvent: (position: number, range: object, times: number[], cursor: number) => number
  }>('interaction')
  const events = [
    { time: 0, kind: 'snapshot' },
    { time: 100, kind: 'channel send' },
    { time: 1132, kind: 'block allocated' },
    { time: 1132, kind: 'structure allocated' },
    { time: 1133, kind: 'structure updated' },
  ].map((event, seq) => ({ ...event, seq, data: {}, ids: [] }))
  const data = timelineData(events)
  const steps = timelineCoordinates(data, { tab: 'memory' })
  const times = timelineCoordinates(data, { tab: 'memory', timelineMode: 'time' })
  const range = { first: 0, last: 4 }

  expect(steps).toEqual([0, 0.5, 1, 2, 3])
  expect(times).toEqual([0, 100, 1132, 1132, 1133])
  expect(nearestEvent(166667, range, steps, 0)).toBe(1)
  expect(nearestEvent(333333, range, steps, 0)).toBe(2)
  expect(nearestEvent(666667, range, steps, 0)).toBe(3)
  expect(nearestEvent(1000000, range, steps, 0)).toBe(4)
})

it('uses recorded timestamps for playback without adding holds between dense updates', async () => {
  const { lastDueMemoryFrame, playbackFraction } = await rookModule<{
    lastDueMemoryFrame: (frames: number[], times: number[], next: number, at: number) => number
    playbackFraction: (before: number, after: number, at: number) => number
  }>('interaction')
  const times = [0, 100, 1132, 1132, 1133, 1133, 1172]
  const frames = [2, 3, 4, 5, 6]

  expect(lastDueMemoryFrame(frames, times, 0, 1131)).toBe(-1)
  expect(lastDueMemoryFrame(frames, times, 0, 1132)).toBe(1)
  expect(lastDueMemoryFrame(frames, times, 2, 1133)).toBe(3)
  expect(lastDueMemoryFrame(frames, times, 4, 1172)).toBe(4)
  expect(playbackFraction(0, 1132, 566)).toBe(0.5)
  expect(playbackFraction(1132, 1132, 1132)).toBe(1)
})
