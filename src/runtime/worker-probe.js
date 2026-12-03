import { $$tracer } from './trace.js'

// A runner can probe the event loops of the workers without keeping them alive.
export function $$probeWorker(thread, id) {
  if (!thread) return Promise.resolve(false)

  return new Promise((resolve) => {
    const receive = (data) => {
      if (data.rookProbe !== id) return
      clearTimeout(deadline)
      thread.off('message', receive)
      resolve(data.idle)
    }
    const deadline = setTimeout(() => {
      thread.off('message', receive)
      resolve(false)
    }, 100)

    deadline.unref?.()
    thread.on('message', receive)
    thread.postMessage({ rookProbe: id })
  })
}

const starters = new WeakMap()

/** Workers with different names have separate entries in the same module's pool. */
export function $$namedWorker(start, name) {
  const names = starters.get(start) ?? new Map()

  if (!starters.has(start)) starters.set(start, names)
  if (!names.has(name)) names.set(name, () => start(name))

  return names.get(name)
}

/** A call which failed or was cancelled without reaching the worker's return. */
export function $$endWorkerCall(call) {
  if (call.actor !== undefined) $$tracer()?.emit({ kind: 'end', actor: call.actor }, call.traceId)
}

// A worker whose calls have yielded may still own channels or wait on one of the queued calls.
export function $$canGrowNamedPool(workers) {
  return workers.every((worker) => worker.traced || (worker.key && !worker.busy))
}
