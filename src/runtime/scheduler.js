import { $$stealing } from './worker-steal.js'
import { $$placement, $$lookAhead } from './worker-load.js'
import {
  $$workerPromise,
  $$waitPair,
  $$waitCompute,
  $$available,
  $$computeCall,
  $$finishCompute,
  $$finishBatch,
  $$workerSender,
  $$workerArgs,
} from './worker-call.js'
import { $$workerLinks } from './worker-links.js'
import { $$batchScheduler } from './worker-batch.js'
import { $$deque } from './queue.js'
import { $$rookError } from './errors.js'
import {
  $$adopt,
  $$connect,
  $$copy,
  $$gone,
  $$incoming,
  $$reclassed,
  $$registry,
} from './threads.js'
import { $$tracer } from './trace.js'
import {
  $$canGrowNamedPool,
  $$launchWorker,
  $$opening,
  $$newWorker,
  $$retireWorker,
  $$endWorkerCall,
  $$namedWorker,
  $$probePool,
} from './worker-probe.js'

// Keep module-specific queues. A yielded worker may still have pending calls.
export function $$scheduler(dev) {
  const size = globalThis.navigator?.hardwareConcurrency ?? 4
  const registry = $$registry()
  const workers = []
  const queues = new Map()
  const calls = new Map()
  let ids = 0
  // A worker without calls lets the program end, unless something here waits for it.
  const unref = (worker) => {
    if (worker.calls || worker.loans || worker.assist || registry.pins.get(worker.key) > 0) return
    worker.thread.unref?.()
  }

  registry.idle = (key) => {
    const worker = workers.find((each) => each.key === key)

    if (worker) unref(worker)
  }

  const stealing = $$stealing(workers, size, (...args) => add(...args), unref)
  const send = $$workerSender(calls, size, registry, dev, workers)

  $$workerLinks(registry, workers)

  const dispatch = () => {
    for (const [key, queue] of queues) {
      queue.blocked = false
      while (queue.length) {
        const { start, traced, name } = queue.at(0)
        const { free, starting, count } = $$placement(workers, start, traced)

        if (free && (!free.calls || (!traced && count >= size && queue.length > starting)))
          send(free, queue.at(0), queue)
        else if (starting >= queue.length) break
        else if (traced || count < size || retire(start, traced) || $$canGrowNamedPool(workers)) {
          add(start, traced, name)
          if (!dev && !traced && $$lookAhead(workers, start, size, queue))
            add(start, false, name, true)
        } else {
          queue.blocked = true
          break
        }
      }

      if (!queue.length) queues.delete(key)
    }

    if (stealing.queues.size) stealing.pump()
  }
  const retire = (start, traced) => $$retireWorker(workers, start, traced, remove)
  // A worker that stopped: its calls fail, and the threads that talked to it forget it.
  const remove = (worker, error) => {
    if (!workers.includes(worker)) return
    workers.splice(workers.indexOf(worker), 1)
    stealing.remove(worker, error)
    worker.single?.reject(error)
    worker.single = null
    if (worker.packet) for (const call of worker.packet) call?.reject(error)
    worker.packet = null
    for (const peer of worker.peers) peer.peers.delete(worker)
    worker.peers.clear()
    dev?.inspectionWorker(worker.thread, false)
    for (const [id, call] of calls) {
      if (call.worker !== worker) continue
      calls.delete(id)
      dev?.inspectTask(call, registry.key, 'worker stopped')
      dev?.profileInterrupted(call, registry.key, 'Worker stopped')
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

  const fail = (worker, error) => {
    remove(worker, error)
    if (!worker.key && !worker.spare) failQueued(worker.start, error)
    dispatch()
  }
  const failQueued = (start, error) => {
    for (const [key, queue] of queues) {
      if (queue.at(0).start !== start) continue
      queues.delete(key)
      for (const call of queue) {
        call.done = true
        dev?.inspectTask(call, registry.key, 'worker failed to start')
        dev?.profileQueue(call, registry.key, 'Worker failed to start')
        call.reject(error)
        $$endWorkerCall(call)
      }
    }
  }
  const receive = (worker, data) => {
    const single = worker.single

    if (single?.packed && data.failedPart === single.id) {
      $$adopt(data)
      $$reclassed(data)
      single.reject(data.error)

      return
    }

    if (typeof data === 'number') {
      if (!single?.promise) return
      worker.single = null
      worker.busy = worker.owns = false
      worker.calls = 0
      single.resolve(data)
      unref(worker)
      if (queues.size || stealing.queues.size) dispatch()

      return
    }

    if ((single && data.returned === single.id) || (worker.packet && data.results)) {
      if (single) $$finishCompute(worker, single, data)
      else $$finishBatch(worker, data)

      // If the only queue exhausted its destinations, only this reply
      // made a slot available. Keep the queue blocked for new submissions.
      const queue = queues.size === 1 && queues.get(worker.start)

      if (queue?.blocked && queue.at(0).slot !== undefined) {
        send(worker, queue.at(0), queue)
        if (!queue.length) queues.delete(worker.start)

        return
      }

      unref(worker)
      if (queues.size || stealing.queues.size) dispatch()

      return
    }

    if (!workers.includes(worker)) return
    if (data.offer || data.assisted) {
      stealing.receive(worker, data)

      return dispatch()
    }

    if ('rookInspection' in data) return dev?.inspectionReceive(data)
    if ('trace' in data) return $$tracer()?.emit(data.trace, data.traceId)
    if ('route' in data || 'op' in data || 'answer' in data) return $$incoming(worker.key, data)
    if ('hello' in data) {
      worker.key = data.hello
      $$connect(worker.key, worker.thread, false)

      if (worker.single) return

      const queue = !dev && !worker.traced && queues.get(worker.start)

      if (queue && queue.at(0).slot !== undefined) {
        send(worker, queue.at(0), queue, true)
        if (!queue.length) queues.delete(worker.start)
        if (queues.size || stealing.queues.size) dispatch()

        return
      }

      worker.thread.postMessage({ init: registry.key })
      dev?.inspectionWorker(worker.thread, true)

      worker.busy = false
      unref(worker)
    } else if ('free' in data) {
      if (worker.active !== data.free || worker.assist || !worker.busy) return
      worker.busy = false
      worker.owns = data.owns
    } else if ('returned' in data || 'results' in data) {
      if (!data.results && ('error' in data || typeof data.value === 'object')) {
        $$adopt(data)
        $$reclassed(data)
      }

      worker.owns = data.owns

      const results = data.results ?? [data]

      for (const result of results) {
        const call = calls.get(result.returned)

        calls.delete(result.returned)
        worker.calls--
        if (call?.weight) worker.reserved -= call.weight
        if (worker.active === result.returned && !worker.assist) {
          if (worker.busy) {
            const elapsed = (globalThis.performance.now() - worker.since) / results.length

            worker.cost = worker.cost ? worker.cost * 0.75 + elapsed * 0.25 : elapsed
          }

          worker.busy = false
        }

        if (!call) continue
        dev?.inspectTask(call, registry.key, 'error' in result ? 'failed' : 'returned')
        if ('error' in result) call.reject(result.error)
        else call.resolve(result.value)
      }

      unref(worker)
    }

    if (queues.size || stealing.queues.size) dispatch()
  }
  const opening = dev ? undefined : $$opening(workers, queues, send)
  const add = (start, traced, name, spare = false) => {
    const worker = $$newWorker(start, traced)

    worker.spare = spare
    workers.push(worker)
    $$launchWorker(worker, name, receive, fail, opening)
  }
  const tasks = new WeakMap()

  const enqueue = (call, direct = false, wait = false, join) => {
    const args = call.args

    if (wait && !join && call.slot !== undefined && !workers.length) call.early = true

    const task = $$workerPromise(call, tasks, wait, join)

    const only = !dev && call.actor === undefined && $$available(workers, queues, call.start)

    if (only) {
      send(only, call)

      return task
    }

    const key = call.key
    const queue = queues.get(key) ?? new $$deque()

    queues.set(key, queue)
    queue.push(call)
    dev?.inspectTask(call, registry.key, 'queued')

    if (!queue.blocked || call.slot === undefined) dispatch()
    if (direct && !call.worker) {
      try {
        call.args = $$copy(args, true)
      } catch (error) {
        queue.$$delete(call)
        if (!queue.length) queues.delete(key)
        throw error
      }
    }

    return task
  }
  const compute = (start, slot, name, args, kind, plain = true, wait = false, join) => {
    if (wait && !join && plain && args.length === 1 && Promise.withResolvers) {
      const only = $$available(workers, queues, start)

      if (only) return $$waitCompute(only, ids++, slot, args[0])
    }

    return enqueue($$computeCall(ids++, start, slot, name, args, kind, plain), !plain, wait, join)
  }

  return {
    compute: dev ? undefined : compute,
    pair: dev ? undefined : $$waitPair(workers, queues, () => ids++),
    batch: dev
      ? undefined
      : $$batchScheduler(queues, workers, size, tasks, () => ids++, send, add, dispatch),
    probe: (id) => $$probePool(workers, queues, id),
    call: (start, name, args, actor, traceId, profile, line, wait, stage) => {
      const plan = stage?.plan ?? start.schedule?.[name]
      const prepared = $$workerArgs(args, dev)
      const traced =
        actor !== undefined && !(typeof traceId === 'string' && traceId.startsWith('cli:'))

      if (stage && !dev) start = stage.start
      else if (!plan?.group || actor !== undefined || dev) start = $$namedWorker(start, name)

      const key = traced ? $$namedWorker(start, name) : start
      const call = {
        key,
        plain: prepared.plain,
        compute: !!plan?.group && prepared.plain && actor === undefined && !dev,
        traced,
        ports: plan?.ports,
        segments: plan?.segments,
        localOwner: stage?.owner && plan?.ports === 'owners',
        batch: plan?.group === 'batch' && prepared.primitive && actor === undefined && !dev,
        id: ids++,
        start,
        name,
        args: prepared.args,
        actor,
        traceId,
        profile,
        line,
        parent: dev?.inspectActor(),
        queuedAt: dev?.profileNow(profile),
        resolve: null,
        reject: null,
        worker: null,
      }

      return enqueue(call, prepared.direct, wait && !dev)
    },
    // A call that waits leaves the queue; a worker cannot stop a call, so the worker stops, and
    // the other calls in it fail too.
    cancel: (task) => {
      const call = tasks.get(task)

      tasks.delete(task)
      if (!call) return

      const queue = queues.get(call.key)
      const packet = call.worker?.packet

      if (packet) {
        const index = packet.indexOf(call)

        if (index < 0) return
        packet[index] = null
      } else if (call.done || (call.worker && call.worker.single !== call && !calls.has(call.id)))
        return
      task.catch(() => {})
      dev?.inspectTask(call, registry.key, 'cancelled')
      if (!call.worker) {
        queue.$$delete(call)
        if (!queue.length) queues.delete(call.key)
        dev?.profileQueue(call, registry.key, 'Cancelled')

        $$endWorkerCall(call)

        return call.reject(new $$rookError('goroutine cancelled'))
      }

      if (call.worker.single === call) call.worker.single = null
      calls.delete(call.id)
      dev?.profileInterrupted(call, registry.key, 'Cancelled')
      $$endWorkerCall(call)
      call.reject(new $$rookError('goroutine cancelled'))
      // A pure sibling in the same message must still receive its result.
      if (call.batched) return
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
