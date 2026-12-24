import { $$inspectTask } from './inspection-task.js'
import { $$goHere } from './go-local.js'
export { $$goHere } from './go-local.js'
// `go`: the pool of workers of the program, and the side of the worker. They work
// with Web Workers and with the worker threads of Node, whose API differs: `on("message")` instead
// of `onmessage`, and `unref()`, so that idle workers do not keep the program running.

import { $$inspectActor, $$inspectionReceive, $$inspectionWorker } from './inspection.js'
import { $$profileNow, $$profileQueue, $$profileInterrupted } from './performance.js'
import { $$scheduler } from './scheduler.js'
import { $$registry } from './threads.js'
import { $$tracer } from './trace.js'

// `go` in a module: a call in a worker of the pool. `start` starts a worker of the module, with its
// worker module: it is $$startWorker of the module, whose URL a bundler needs to see there.
// With a listener of tracing that keeps the goroutines in this thread, the call runs here
// (trace.js); `line` is the line of the `go`, from code compiled with the option `trace`.
export function $$goWorker(start, name, args, line, profile) {
  const trace = $$tracer()
  const actor = trace?.go(name, line, args)

  if (trace?.inline)
    return track(trace, $$goHere(trace.inline, name, args, line, actor, profile), actor)

  const task = (globalThis[Symbol.for('rook.goroutines')] ??= $$pool()).call(
    start,
    name,
    args,
    actor,
    trace?.id,
    profile,
    line,
  )

  return track(trace, task, actor)
}

function track(trace, task, actor) {
  if (actor !== undefined) trace?.track?.(task, actor)

  return task
}

export function $$pool() {
  return $$scheduler({
    inspectTask: $$inspectTask,
    inspectActor: $$inspectActor,
    inspectionReceive: $$inspectionReceive,
    inspectionWorker: $$inspectionWorker,
    profileNow: $$profileNow,
    profileQueue: $$profileQueue,
    profileInterrupted: $$profileInterrupted,
  })
}

export function $$cancel(task, line) {
  $$tracer()?.cancel?.(task, line)
  globalThis[Symbol.for('rook.goroutines')]?.cancel(task)
  $$registry().cancels.get(task)?.()
}

// Inspection needs the usual task events and argument metadata.
export function $$computeWorker(start) {
  const run = (name, args) => $$goWorker(start, name, args)

  run.wait = run

  return run
}
