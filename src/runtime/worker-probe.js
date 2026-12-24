import { $$rookError } from './errors.js'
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
  if (!names.has(name))
    names.set(
      name,
      Object.assign(() => start(name), { moduleStart: start }),
    )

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

export function $$launchWorker(worker, name, receive, fail, opening) {
  const start = worker.start

  start(name).then(
    (thread) => {
      worker.thread = thread
      if (thread.on) {
        thread.on('message', (data) => receive(worker, data))
        thread.on('error', (error) => fail(worker, error))
      } else {
        thread.onmessage = (event) => receive(worker, event.data)
        thread.onerror = (event) =>
          fail(
            worker,
            event.error ??
              (event.message ? new Error(event.message) : new $$rookError('a worker failed')),
          )
        opening?.(worker)
      }
    },
    (error) => fail(worker, error),
  )
}

export async function $$probePool(workers, queues, id) {
  const results = await Promise.all(workers.map(({ thread }) => $$probeWorker(thread, id)))

  return queues.size === 0 && results.every(Boolean)
}

export function $$newWorker(start, traced) {
  return {
    peers: new Set(),
    single: null,
    packet: null,
    cost: 0,
    reserved: 0,
    loans: 0,
    start,
    traced,
    key: null,
    thread: null,
    busy: true,
    calls: 0,
    owns: false,
  }
}

export function $$retireWorker(workers, start, traced, remove) {
  const idle = workers.find(
    (worker) =>
      worker.key &&
      worker.traced === traced &&
      worker.start !== start &&
      !worker.busy &&
      worker.calls === 0 &&
      !worker.loans &&
      !worker.owns,
  )

  if (!idle) return false
  idle.thread.terminate()
  remove(idle, null)

  return true
}

// Browser workers queue messages during module loading. Only a solitary
// awaited scalar call can bypass hello without changing burst placement.
export function $$opening(workers, queues, send) {
  return (worker) => {
    const queue = queues.get(worker.start)

    if (workers.length !== 1 || workers[0] !== worker || queue?.length !== 1) return

    const first = queue.at(0)

    if (!first.early || !first.args.every((x) => typeof x === 'number')) return
    send(worker, first, queue, true)
    queues.delete(worker.start)
  }
}
