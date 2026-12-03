import { afterEach, expect, it, vi } from 'vitest'
import { retryLoad } from '../site/src/map-editor/retry.js'

afterEach(() => vi.useRealTimers())

it('retries two transient loading failures before resolving', async () => {
  vi.useFakeTimers()

  const load = vi.fn().mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error())

  load.mockResolvedValue('editor')

  const ready = retryLoad(load, new globalThis.AbortController().signal)

  await vi.runAllTimersAsync()
  await expect(ready).resolves.toBe('editor')
  expect(load).toHaveBeenCalledTimes(3)
})

it('stops after the final failure', async () => {
  vi.useFakeTimers()

  const error = new Error('module unavailable')
  const load = vi.fn().mockRejectedValue(error)
  const failed = expect(retryLoad(load, new globalThis.AbortController().signal)).rejects.toBe(
    error,
  )

  await vi.runAllTimersAsync()
  await failed
  expect(load).toHaveBeenCalledTimes(3)
})

it('drops scheduled retries after leaving the example', async () => {
  vi.useFakeTimers()

  const life = new globalThis.AbortController()
  const load = vi.fn().mockRejectedValue(new Error('module unavailable'))
  const cancelled = expect(retryLoad(load, life.signal)).rejects.toHaveProperty(
    'name',
    'AbortError',
  )

  await vi.advanceTimersByTimeAsync(0)
  life.abort()
  await vi.runAllTimersAsync()
  await cancelled
  expect(load).toHaveBeenCalledTimes(1)
})
