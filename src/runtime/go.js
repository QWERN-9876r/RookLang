// `go`: the pool of workers of the program, and the side of the worker. They work
// with Web Workers and with the worker threads of Node, whose API differs: `on("message")` instead
// of `onmessage`, and `unref()`, so that idle workers do not keep the program running.

import { $$namedWorker } from './worker-probe.js'
import { $$goHere } from './go-local.js'
import { $$plainArgs, $$bufferArgs } from './worker-call.js'
import { $$scheduler } from './scheduler.js'
import { $$primitive } from './threads.js'
import { $$tracer } from './trace.js'

// `go` in a module: a call in a worker of the pool. `start` starts a worker of the module, with its
// worker module: it is $$startWorker of the module, whose URL a bundler needs to see there.
// With a listener of tracing that keeps the goroutines in this thread, the call runs here
// (trace.js); `line` is the line of the `go`, from code compiled with the option `trace`.
export function $$goWorker(start, name, args, line, _profile, wait) {
  const trace = $$tracer()
  const actor = trace?.go(name, line, args)

  if (trace?.inline) return track(trace, $$goHere(trace.inline, name, args, line, actor), actor)

  const task = (globalThis[Symbol.for('rook.goroutines')] ??= $$pool()).call(
    start,
    name,
    args,
    actor,
    trace?.id,
    undefined,
    line,
    wait && !trace,
  )

  return track(trace, task, actor)
}

function track(trace, task, actor) {
  if (actor !== undefined) trace?.track?.(task, actor)

  return task
}

export function $$pool() {
  return $$scheduler()
}

// Bound once per generated target. Keep the general path for tracing,
// spreads with a different arity, and values needing snapshot/transfer.
export function $$computeWorker(start, slot, arity, kind) {
  const run = (name, args, wait = false) => {
    if (!$$tracer() && args.length === arity) {
      const plain = $$plainArgs(args)

      if (!plain && !$$bufferArgs(args))
        return $$goWorker(start, name, args, undefined, undefined, wait)

      const pool = (globalThis[Symbol.for('rook.goroutines')] ??= $$pool())

      if (pool.compute) return pool.compute(start, slot, name, args, kind, plain, wait)
    }

    return $$goWorker(start, name, args, undefined, undefined, wait)
  }

  run.wait = (name, args) => run(name, args, true)
  run.pair = (name, a, b) => {
    if (arity === 2 && $$primitive(a) && $$primitive(b) && !$$tracer()) {
      const task = globalThis[Symbol.for('rook.goroutines')]?.pair?.(start, slot, a, b)

      if (task) return task
    }

    return run(name, [a, b], true)
  }

  if (kind === 'part')
    run.parts = (name, arityOfPart, shared) => {
      if (arityOfPart !== arity || $$tracer()) return

      const pool = (globalThis[Symbol.for('rook.goroutines')] ??= $$pool())

      if (pool.compute) {
        const submit = (args, join) =>
          pool.compute(start, slot, name, args, kind, shared, true, join)

        if (shared && pool.batch)
          submit.all = (parts, join) => pool.batch(start, [{ slot, name }], parts, null, join)

        return submit
      }
    }

  return run
}

// Offsets and dispatchers belong to the module. Arguments and result
// handles belong to one invocation, including recursive invocations.
export function $$batchWorker(start, go, entries) {
  let offset = 0
  const plan = entries.map(([name, slot, arity, kind, keep]) => {
    const run = go['c' + slot]
    const entry = { name, slot, arity, kind, keep, offset, run }

    offset += arity

    return entry
  })

  if (plan.every((entry) => !entry.keep && entry.kind === 'batch'))
    plan.steps = plan.map(({ slot, arity }) => [slot, arity])

  const batch = (args) => {
    if (!$$tracer()) {
      const pool = (globalThis[Symbol.for('rook.goroutines')] ??= $$pool())

      if (pool.batch) return pool.batch(start, plan, args)
    }

    return plan.map(({ name, run, offset, arity }) => run(name, args.slice(offset, offset + arity)))
  }

  batch.range = (from, to) => {
    const { run, name } = plan[0]

    if (Number.isSafeInteger(from) && Number.isSafeInteger(to) && !$$tracer()) {
      if (from >= to) return

      const pool = (globalThis[Symbol.for('rook.goroutines')] ??= $$pool())

      if (pool.batch) {
        // Bound temporary memory even when the range is supplied by JS.
        for (let i = from; i < to; i += 65536) {
          pool.batch(start, plan, null, [i, Math.min(65536, to - i)])
        }

        return
      }
    }

    for (let i = from; i < to; i++) run(name, [i])
  }

  return batch
}

// Bind the targets once but start them only when their original statement
// executes. A throwing initializer must not launch any later worker.
export function $$stageWorkers(start, go, entries) {
  return entries.map(([name, slot, owner]) => {
    if (slot !== null) {
      const run = go['c' + slot]

      return (args) => run(name, args)
    }

    const plan = start.schedule[name]
    const stage = { start: plan.group ? start : $$namedWorker(start, name), plan, owner }

    return (args) => {
      if ($$tracer()) return go(name, args)

      const pool = (globalThis[Symbol.for('rook.goroutines')] ??= $$pool())

      return pool.call(start, name, args, undefined, undefined, undefined, undefined, false, stage)
    }
  })
}
