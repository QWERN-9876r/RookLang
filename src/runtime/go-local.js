// Nested calls never start a pool. Keep the scheduler out of inline worker modules.
import { $$resumeWork } from './worker-balance.js'
import { $$rookError } from './errors.js'
import { $$copy, $$registry, $$primitive } from './threads.js'
import { $$tracer } from './trace.js'

// A settled trigger is safe to share. Each .then still queues a fresh job
// with the context of the current caller.
let $$nextTurn

// Snapshot the argument before yielding. Keep both promise reactions so
// sibling jobs and the caller resume in their original order.
function waitOne(run, value) {
  return ($$nextTurn ??= Promise.resolve()).then(() => run(value)).then()
}

// `go` inside a goroutine: the function runs in the same worker, with copies of the arguments. A
// name is one of the `functions` of the worker module, a function literal is itself.
export function $$goHere(functions, fn, args, line, actor, _profile, wait) {
  if (
    wait &&
    typeof fn === 'string' &&
    args.length === 1 &&
    $$primitive(args[0]) &&
    !$$tracer() &&
    !functions[Symbol.for('rook.portable')]?.kernels[fn]
  )
    return waitOne(functions[fn], args[0])

  const copies = $$copy(args)
  const run = typeof fn === 'function' ? fn : functions[fn]
  const trace = $$tracer()
  const goroutine =
    actor ?? trace?.go(typeof fn === 'function' ? fn.name || 'func' : fn, line, args)
  const start = () => {
    const work = typeof fn === 'string' && $$resumeWork(functions, fn, copies, true)

    if (work) return work

    const result =
      goroutine !== undefined && trace?.run
        ? trace.run(goroutine, () => run(...copies))
        : run(...copies)

    if (goroutine === undefined) return result

    return Promise.resolve(result)
      .then((value) => {
        if (!trace?.diagnostic) trace?.emit({ kind: 'return', actor: goroutine, value })

        return value
      })
      .finally(() => {
        trace?.emit({ kind: 'end', actor: goroutine })
      })
  }

  // Promise.race used to forward the outcome in a second reaction. Keep
  // that turn even though an immediately awaited task has no cancellation.
  if (wait && !trace) return ($$nextTurn ??= Promise.resolve()).then(start).then()

  let cancel
  const cancelled = new Promise((_, reject) => (cancel = reject))
  const task = Promise.race([cancelled, Promise.resolve().then(() => cancel && start())])

  $$registry().cancels.set(task, () => {
    task.catch(() => {})
    cancel(new $$rookError('goroutine cancelled'))
    cancel = null
  })

  if (goroutine !== undefined) trace?.track?.(task, goroutine)

  return task
}

// `cancel(task)`: stops a goroutine of `go`, whose Promise fails with "goroutine cancelled". A call
// in a worker stops with its worker; inside a goroutine, `go` runs in the same worker, so its
// Promise fails but code that has started goes on.
export function $$cancel(task, line) {
  $$tracer()?.cancel?.(task, line)
  globalThis[Symbol.for('rook.goroutines')]?.cancel(task)
  $$registry().cancels.get(task)?.()
}
