import { $$inspectTask } from './inspection-task.js'
import { $$goHere } from './go-local.js'
export { $$goHere } from './go-local.js'
// `go`: the pool of workers of the program, and the side of the worker. They work
// with Web Workers and with the worker threads of Node, whose API differs: `on("message")` instead
// of `onmessage`, and `unref()`, so that idle workers do not keep the program running.

import { $$rookError } from './errors.js'
import { $$inspectActor, $$inspectionReceive, $$inspectionWorker } from './inspection.js'
import { $$profileNow, $$profileQueue, $$profileInterrupted } from './performance.js'
import {
  $$adopt,
  $$connect,
  $$copy,
  $$gone,
  $$incoming,
  $$post,
  $$reclassed,
  $$registry,
} from './threads.js'
import { $$tracer } from './trace.js'
import {
  $$canGrowNamedPool,
  $$endWorkerCall,
  $$namedWorker,
  $$probeWorker,
} from './worker-probe.js'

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
    $$namedWorker(start, name),
    name,
    $$copy(args, true),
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

// The workers of the program, shared by its modules: up to one per processor. Each runs the worker
// module of one module, `start`. Calls wait in one queue and go to a worker of their module that is
// free: one whose thread is not running code, though its earlier calls may wait in `await`. A
// worker that is still busy keeps its calls for later; an idle worker of another module makes room
// for a new one, unless it keeps channels.
export function $$pool() {
  const size = globalThis.navigator?.hardwareConcurrency ?? 4
  const registry = $$registry()
  const workers = []
  const queue = []
  const calls = new Map()
  let ids = 0
  // A worker without calls lets the program end, unless something here waits for it.
  const unref = (worker) => {
    if (worker.calls === 0 && !(registry.pins.get(worker.key) > 0)) worker.thread.unref?.()
  }

  registry.idle = (key) => {
    const worker = workers.find((each) => each.key === key)

    if (worker) unref(worker)
  }

  const send = (worker, call) => {
    worker.busy = true
    worker.calls++
    worker.thread.ref?.()
    call.worker = worker
    calls.set(call.id, call)
    $$inspectTask(call, registry.key, 'dispatched')
    if (call.queuedAt !== undefined) {
      call.dispatchedAt = $$profileNow(call.profile)
      $$profileQueue(call, registry.key, 'Dispatched')
    }

    $$post(worker.key, {
      call: call.id,
      name: call.name,
      args: call.args,
      ...(call.actor === undefined ? {} : { actor: call.actor }),
      ...(call.traceId === undefined ? {} : { traceId: call.traceId }),
      ...(call.profile === undefined ? {} : { profile: call.profile }),
    })
    call.args = null
  }
  const dispatch = () => {
    const starting = new Map()

    for (const worker of workers) {
      if (!worker.key) {
        const modes = starting.get(worker.start) ?? new Map()

        modes.set(worker.traced, (modes.get(worker.traced) ?? 0) + 1)
        starting.set(worker.start, modes)
      }
    }

    for (let i = 0; i < queue.length; i++) {
      const call = queue[i]
      const diagnostic = typeof call.traceId === 'string' && call.traceId.startsWith('cli:')
      const traced = call.actor !== undefined && !diagnostic
      let free = null

      for (const worker of workers) {
        if (
          worker.start !== call.start ||
          worker.traced !== traced ||
          !worker.key ||
          worker.busy ||
          (traced && worker.calls > 0)
        )
          continue
        if (!free || worker.calls < free.calls) free = worker
      }

      // A free worker without calls; else a new worker; else one whose calls wait in await.
      if (
        free?.calls === 0 ||
        (free && !traced && workers.filter((each) => !each.traced).length >= size)
      ) {
        queue.splice(i--, 1)
        send(free, call)
      } else if (starting.get(call.start)?.get(traced) > 0) {
        starting.get(call.start).set(traced, starting.get(call.start).get(traced) - 1)
      } else if (
        traced ||
        workers.filter((each) => !each.traced).length < size ||
        retire(call.start, traced) ||
        $$canGrowNamedPool(workers)
      ) {
        add(call.start, traced)
      } else {
        // It waits for a busy worker of its module, which may have let go of the program when
        // its last call returned: the program runs on until that worker is free and takes it.
        for (const worker of workers)
          if (worker.start === call.start && worker.key) worker.thread.ref?.()
      }
    }
  }
  const retire = (start, traced) => {
    const idle = workers.find(
      (worker) =>
        worker.key &&
        worker.traced === traced &&
        worker.start !== start &&
        !worker.busy &&
        worker.calls === 0 &&
        !worker.owns,
    )

    if (!idle) return false
    idle.thread.terminate()
    remove(idle, null)

    return true
  }
  // A worker that stopped: its calls fail, and the threads that talked to it forget it.
  const remove = (worker, error) => {
    workers.splice(workers.indexOf(worker), 1)
    $$inspectionWorker(worker.thread, false)
    for (const [id, call] of calls) {
      if (call.worker !== worker) continue
      calls.delete(id)
      $$inspectTask(call, registry.key, 'worker stopped')
      $$profileInterrupted(call, registry.key, 'Worker stopped')
      call.reject(error)
      $$endWorkerCall(call)
    }

    if (worker.key) {
      $$gone(worker.key)
      for (const other of workers) {
        if (other.key) other.thread.postMessage({ gone: worker.key })
      }
    }
  }
  // A worker that failed before it started, as when its module does not load, would fail again:
  // the calls of its module that wait fail with it, instead of starting worker after worker.
  const fail = (worker, error) => {
    remove(worker, error)
    if (!worker.key) failQueued(worker.start, error)
    dispatch()
  }
  const failQueued = (start, error) => {
    for (const call of queue.filter((each) => each.start === start)) {
      queue.splice(queue.indexOf(call), 1)
      $$inspectTask(call, registry.key, 'worker failed to start')
      $$profileQueue(call, registry.key, 'Worker failed to start')
      call.reject(error)
      $$endWorkerCall(call)
    }
  }
  const receive = (worker, data) => {
    if ('rookInspection' in data) return $$inspectionReceive(data)
    if ('trace' in data) return $$tracer()?.emit(data.trace, data.traceId)
    if ('route' in data || 'op' in data || 'answer' in data) return $$incoming(worker.key, data)
    if ('hello' in data) {
      worker.key = data.hello
      $$connect(worker.key, worker.thread, false)
      worker.thread.postMessage({ init: registry.key })
      $$inspectionWorker(worker.thread, true)
      // Workers talk to each other through ports of their own, also while this thread is busy.
      for (const other of workers) {
        if (other === worker || !other.key) continue

        const { port1, port2 } = new MessageChannel()

        worker.thread.postMessage({ port: other.key, through: port1 }, [port1])
        other.thread.postMessage({ port: worker.key, through: port2 }, [port2])
      }

      worker.busy = false
      unref(worker)
    } else if ('free' in data) {
      worker.busy = false
      worker.owns = data.owns
    } else if ('returned' in data) {
      $$adopt(data)
      $$reclassed(data)

      const call = calls.get(data.returned)

      calls.delete(data.returned)
      if (call) $$inspectTask(call, registry.key, 'error' in data ? 'failed' : 'returned')
      worker.owns = data.owns
      worker.calls--
      unref(worker)
      if ('error' in data) call?.reject(data.error)
      else call?.resolve(data.value)
    }

    dispatch()
    // A worker that a waiting call held on to, now free and without a call, lets go again.
    if ('free' in data) unref(worker)
  }
  const add = (start, traced) => {
    const worker = { start, traced, key: null, thread: null, busy: true, calls: 0, owns: false }

    workers.push(worker)
    start().then(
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
        }
      },
      (error) => {
        remove(worker, error)
        failQueued(start, error)
      },
    )
  }
  const tasks = new WeakMap()

  return {
    async probe(id) {
      const results = await Promise.all(workers.map(({ thread }) => $$probeWorker(thread, id)))

      return queue.length === 0 && results.every(Boolean)
    },
    call: (start, name, args, actor, traceId, profile, line) => {
      const call = {
        id: ids++,
        start,
        name,
        args,
        actor,
        traceId,
        profile,
        line,
        parent: $$inspectActor(),
        queuedAt: $$profileNow(profile),
        resolve: null,
        reject: null,
        worker: null,
      }
      const task = new Promise((resolve, reject) => Object.assign(call, { resolve, reject }))

      tasks.set(task, call)
      queue.push(call)
      $$inspectTask(call, registry.key, 'queued')
      dispatch()

      return task
    },
    // A call that waits leaves the queue; a worker cannot stop a call, so the worker stops, and
    // the other calls in it fail too.
    cancel: (task) => {
      const call = tasks.get(task)

      tasks.delete(task)
      if (!call || (!queue.includes(call) && !calls.has(call.id))) return
      task.catch(() => {})
      $$inspectTask(call, registry.key, 'cancelled')
      if (queue.includes(call)) {
        queue.splice(queue.indexOf(call), 1)
        $$profileQueue(call, registry.key, 'Cancelled')

        $$endWorkerCall(call)

        return call.reject(new $$rookError('goroutine cancelled'))
      }

      calls.delete(call.id)
      $$profileInterrupted(call, registry.key, 'Cancelled')
      $$endWorkerCall(call)
      call.reject(new $$rookError('goroutine cancelled'))
      call.worker.thread.terminate()
      remove(
        call.worker,
        new $$rookError(
          'the worker of the goroutine stopped: another goroutine in it was cancelled',
        ),
      )
      dispatch()
    },
  }
}

export function $$cancel(task, line) {
  $$tracer()?.cancel?.(task, line)
  globalThis[Symbol.for('rook.goroutines')]?.cancel(task)
  $$registry().cancels.get(task)?.()
}
