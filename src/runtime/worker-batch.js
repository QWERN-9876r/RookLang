import { $$deque } from './queue.js'
import { $$computeCall, $$workerPromise } from './worker-call.js'

// A discarded task has no cancellation handle. Recreate its rejected promise
// on failure so unhandled rejections stay individually observable.
function discard() {}

function failed(error) {
  void Promise.reject(error)
}

function forget(call, span = 1) {
  call.resolve = discard
  call.reject =
    span === 1
      ? failed
      : (error) => {
          for (let i = 0; i < span; i++) failed(error)
        }
}

// Enqueue a complete plan before walking the pool. Existing work keeps its
// place. Only an isolated compute queue may bypass general scheduling.
export function $$batchScheduler(queues, workers, size, tasks, next, send, add, dispatch) {
  return (start, plan, args, range, join) => {
    const existing = queues.get(start)
    const queue = existing ?? new $$deque()
    let results

    if (range) {
      // Only straight-line unary scalar kernels can share a range packet.
      // Two waves still allow faster workers to help. For short ranges
      // keep finer granularity so one slow worker cannot hold the tail.
      const [from, count] = range
      const { slot, name } = plan[0]
      const waves = count >= 128 * size ? 2 : 4
      const width = plan[0].kind === 'batch' ? Math.min(512, Math.ceil(count / (waves * size))) : 1

      for (let i = 0; i < count; i += width) {
        const job = $$computeCall(next(), start, slot, name, [i ? from + i : from], 'compute', true)

        if (plan[0].kind === 'batch') job.span = Math.min(count - i, width)
        forget(job, job.span)
        queue.push(job)
      }
    } else if (plan.steps && existing?.blocked) {
      // No idle destination: keep one queue entry for all discarded
      // scalar calls. A worker can consume consecutive copies of the plan.
      const { slot, name } = plan[0]
      const job = $$computeCall(next(), start, slot, name, args, 'compute', true)

      job.steps = plan.steps
      forget(job, plan.length)
      queue.push(job)
    } else if (join) {
      const { slot, name } = plan[0]

      for (const part of args) {
        const job = $$computeCall(next(), start, slot, name, part, 'part', true)

        $$workerPromise(job, tasks, true, join)
        queue.push(job)
      }
    } else {
      for (let i = 0; i < plan.length; i++) {
        const { slot, name, kind, keep } = plan[i]
        const job = $$computeCall(next(), start, slot, name, args, kind, true, plan[i])

        if (keep) {
          results ??= []
          results[i] = $$workerPromise(job, tasks, false)
        } else forget(job)
        queue.push(job)
      }
    }

    if (!existing) queues.set(start, queue)
    if (queue.blocked) return results
    if (
      existing ||
      queues.size !== 1 ||
      workers.some((w) => w.start !== start || w.traced || (!w.busy && w.calls))
    ) {
      dispatch()

      return results
    }

    let starting = 0

    for (const worker of workers) {
      if (!worker.key) starting++
      else if (!worker.busy) {
        send(worker, queue.at(0), queue)
        if (!queue.length) {
          queues.delete(start)

          return results
        }
      }
    }

    const grow = Math.min(size - workers.length, queue.length - starting)

    for (let i = 0; i < grow; i++) add(start, false, queue.at(starting + i).name)
    queue.blocked = workers.length >= size && queue.length > starting + grow

    return results
  }
}
