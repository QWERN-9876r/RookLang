import { expect, it, vi } from 'vitest'

it('holds one queued job for each peer that is still starting', async () => {
  const specifier = 'rooklang/runtime'
  const { $$stealing } = (await import(specifier)) as {
    $$stealing: (
      workers: unknown[],
      size: number,
      add: () => void,
      unref: () => void,
    ) => {
      receive(worker: unknown, data: unknown): void
      pump(): void
    }
  }
  const start = () => {}
  const peer = (key: string | null = 'ready') => ({
    thread: { postMessage: vi.fn() },
    start: { moduleStart: start },
    key,
    loans: 0,
    busy: false,
  })
  const owner = peer()
  const ready = peer()
  const loading = peer(null)
  const broker = $$stealing([owner, loading, ready], 3, vi.fn(), vi.fn())

  owner.busy = true
  broker.receive(owner, { offer: [{ id: 1 }, { id: 2 }] })
  broker.pump()
  broker.receive(ready, { assisted: { id: 2, value: 2 } })
  broker.pump()

  expect(ready.thread.postMessage).toHaveBeenCalledTimes(1)

  loading.key = 'ready'
  broker.pump()

  expect(loading.thread.postMessage).toHaveBeenCalledWith({ assist: { id: 1 } })
})
