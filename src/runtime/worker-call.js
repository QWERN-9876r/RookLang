import { $$reserve } from './worker-load.js'
import { $$adopt, $$reclassed, $$copy, $$primitive, $$post } from './threads.js'

// Fixed shared views cannot detach or resize while queued. postMessage still
// creates fresh wrappers in the worker and preserves aliasing between views.
export function $$plainArgs(args) {
  return args.every(
    (x) =>
      $$primitive(x) ||
      (typeof SharedArrayBuffer === 'function' &&
        ArrayBuffer.isView(x) &&
        x.buffer instanceof SharedArrayBuffer &&
        !x.buffer.growable),
  )
}

export function $$workerArgs(args, dev) {
  if (args.every($$primitive)) return { args: args.slice(), plain: true, primitive: true }
  if (!dev && $$plainArgs(args)) return { args: args.slice(), plain: true, primitive: false }

  // An immediate post snapshots ordinary typed arrays. A queued call
  // must still take its own snapshot before go returns.
  const direct = !dev && $$bufferArgs(args)

  return { args: direct ? args : $$copy(args, true), direct, primitive: false, plain: false }
}

export function $$bufferArgs(args) {
  return args.every(
    (x) =>
      $$primitive(x) ||
      (ArrayBuffer.isView(x) && !x.buffer.detached && !x.buffer.resizable && !x.buffer.growable),
  )
}

export function $$computeCall(id, start, slot, name, args, kind, plain, layout) {
  return {
    start,
    key: start,
    name,
    slot,
    args,
    batch: kind === 'batch' && (layout !== undefined || args.every($$primitive)),
    layout,
    part: kind === 'part',
    id,
    traced: false,
    compute: true,
    plain,
    ports: 'none',
    worker: null,
  }
}

// Direct await has no external handle. Use the resolver record itself as
// the outstanding call, retaining its id for errors and stale replies.
export function $$waitCompute(worker, id, slot, a, b, pair) {
  const pending = Promise.withResolvers()

  pending.id = id
  worker.single = pending
  worker.active = id
  worker.busy = true
  worker.calls = 1
  worker.thread.ref?.()
  worker.since = globalThis.performance.now()
  if (pair) worker.thread.postMessage({ call: id, slot, a, b })
  else worker.thread.postMessage({ call: id, slot, a })

  return pending.promise
}

export function $$available(workers, queues, start) {
  if (workers.length !== 1 || queues.size) return

  const worker = workers[0]

  if (worker.start === start && worker.key && !worker.busy && !worker.calls && !worker.traced)
    return worker
}

export function $$waitPair(workers, queues, next) {
  if (!Promise.withResolvers) return

  return (start, slot, a, b) => {
    const only = $$available(workers, queues, start)

    if (only) return $$waitCompute(only, next(), slot, a, b, true)
  }
}

export function $$workerSender(calls, size, registry, dev, workers) {
  // A full pool can contain workers pinned to other modules or channel
  // owners. Split a blocked compute backlog among compatible peers only.
  const destinations = (start) => {
    let count = 0

    for (const worker of workers) if (worker.start === start && !worker.traced) count++

    return Math.max(1, count)
  }

  return (worker, first, queue, opening = false) => {
    // Limit transport batches to roughly one millisecond of observed work.
    const limit =
      queue && first.batch && !worker.calls
        ? Math.min(
            first.slot === undefined ? 64 : 256,
            Math.ceil(
              queue.length /
                (queue.blocked && first.slot !== undefined ? destinations(first.start) : size),
            ),
            Math.max(1, Math.floor(1 / (worker.cost || 0.01))),
          )
        : 1

    const batch = limit > 1 ? [] : null

    worker.busy = true
    worker.thread.ref?.()
    worker.since = globalThis.performance.now()

    // A non-suspending computation owns the worker until its reply.
    // Its promise lives on the worker, without a second lookup by id.
    if (!batch && first.slot !== undefined && !worker.calls) {
      queue?.shift()
      worker.calls = 1
      worker.active = first.id
      worker.single = first
      first.worker = worker

      const message = { call: first.id, slot: first.slot, args: first.args }

      if (first.span) message.span = first.span
      if (first.layout) {
        const { offset, arity } = first.layout

        message.args = first.args.slice(offset, offset + arity)
      }

      if (first.steps) {
        message.steps = first.steps

        const width = first.steps.length
        const max = Math.min(
          256,
          Math.ceil((queue.length + 1) / size) * width,
          Math.floor(1 / (worker.cost || 0.01)),
        )

        first.span = width
        while (first.span + width <= max && queue.at(0)?.steps === first.steps) {
          const next = queue.shift()

          for (const arg of next.args) message.args.push(arg)
          first.span += width
        }

        message.span = first.span
        first.reject = (error) => {
          for (let i = 0; i < first.span; i++) void Promise.reject(error)
        }
      }

      // Share a view descriptor only across adjacent parts of one join.
      // Keep at least one packet per processor in the tail of the queue.
      if (first.join && queue?.length >= size) {
        const limit = Math.min(4, Math.ceil((queue.length + 1) / size))
        const cuts = [first.args[1] + first.args[0].length]

        while (cuts.length < limit && queue.at(0)?.join === first.join) {
          const next = queue.shift()

          cuts.push(next.args[1] + next.args[0].length)
        }

        if (cuts.length > 1) {
          first.packed = cuts.length
          message.cuts = cuts
          message.args[0] = first.join.items
        }
      }

      if (opening) message.main = registry.key
      if (first.plain) worker.thread.postMessage(message)
      else $$post(worker.key, message)
      first.args = null

      return
    }

    // Keep the jobs on their worker. Only primitive, non-suspending calls can
    // share a packet, and the worker returns values in the same order.
    if (batch && first.slot !== undefined) {
      const packet = []
      let slots = first.layout ? [] : null
      const widths = first.layout ? [] : null
      const unary = first.args.length === 1

      while (packet.length < limit) {
        const job = queue.at(0)

        if (!job?.batch || job.slot === undefined) break
        if (widths ? !job.layout : job.layout || (job.args.length === 1) !== unary) break
        queue.shift()
        packet.push(job)
        if (!slots && job.slot !== first.slot) slots = Array(packet.length - 1).fill(first.slot)
        if (slots) slots.push(job.slot)
        if (widths) {
          const { offset, arity } = job.layout

          widths.push(arity)
          for (let i = 0; i < arity; i++) batch.push(job.args[offset + i])
        } else batch.push(unary ? job.args[0] : job.args)
        job.args = null
        job.worker = worker
        job.batched = true
      }

      worker.packet = packet
      worker.calls = packet.length
      worker.active = packet[packet.length - 1].id

      const message = { batch, slots: slots ?? first.slot, unary }

      if (widths) message.widths = widths
      if (opening) message.main = registry.key
      worker.thread.postMessage(message)

      return
    }

    let call = first

    while (call) {
      queue?.shift()
      worker.calls++
      if (call.segments) $$reserve(worker, call)
      call.worker = worker
      call.batched = limit > 1
      worker.active = call.id
      calls.set(call.id, call)
      dev?.inspectTask(call, registry.key, 'dispatched')
      if (call.queuedAt !== undefined) {
        call.dispatchedAt = dev?.profileNow(call.profile)
        dev?.profileQueue(call, registry.key, 'Dispatched')
      }

      if (!call.ports || call.ports === 'relay') worker.mayRelay = true

      const message = { call: call.id, name: call.name, args: call.args }

      if (batch && call.slot !== undefined) message.slot = call.slot
      if (!batch && call.compute) message.compute = true
      if (call.actor !== undefined) message.actor = call.actor
      if (call.traceId !== undefined) message.traceId = call.traceId
      if (call.profile !== undefined) message.profile = call.profile
      call.args = null
      if (!batch) {
        if (call.plain) worker.thread.postMessage(message)
        else $$post(worker.key, message, true, call.localOwner && !worker.mayRelay)

        return
      }

      batch.push(message)
      if (batch.length >= limit) break
      call = queue.at(0)
      if (!call?.batch || call.layout) break
    }

    worker.thread.postMessage({ batch })
  }
}

export function $$finishCompute(worker, single, data) {
  worker.single = null
  worker.busy = false
  worker.calls = 0
  worker.owns = data.owns

  const elapsed = (globalThis.performance.now() - worker.since) / (single.span ?? 1)

  worker.cost = worker.cost ? worker.cost * 0.75 + elapsed * 0.25 : elapsed
  if (single.span && data.errors) {
    for (const error of data.errors) void Promise.reject(error)
  }

  if ('error' in data || !$$primitive(data.value)) {
    $$adopt(data)
    $$reclassed(data)
  }

  if ('error' in data) single.reject(data.error)
  else single.resolve(data.value, single.packed)
}

// A part of a shared loop reports directly to its join. No user code
// can see the individual promises of parts, or a directly awaited task.
export function $$workerPromise(call, tasks, wait, join) {
  if (join) {
    if (join.items) {
      call.join = join
      call.resolve = join.resolve
    } else {
      const from = call.args[1]

      call.resolve = (written) => join.write(written, from)
    }

    call.reject = join.reject

    return
  }

  let task

  if (Promise.withResolvers) {
    const pending = Promise.withResolvers()

    call.resolve = pending.resolve
    call.reject = pending.reject
    task = pending.promise
  } else {
    task = new Promise((resolve, reject) => {
      call.resolve = resolve
      call.reject = reject
    })
  }

  if (!wait && !call.part) tasks.set(task, call)

  return task
}

// Cancelled members leave holes. Neither the next value nor the next
// error can shift, and normal replies need no per-call map lookups.
export function $$finishBatch(worker, data) {
  const packet = worker.packet

  worker.packet = null
  worker.busy = false
  worker.calls = 0
  worker.owns = data.owns

  const elapsed = (globalThis.performance.now() - worker.since) / packet.length

  worker.cost = worker.cost ? worker.cost * 0.75 + elapsed * 0.25 : elapsed
  for (let i = 0; i < packet.length; i++) {
    const call = packet[i]

    if (!call) continue
    if (data.errors && Object.hasOwn(data.errors, i)) call.reject(data.errors[i])
    else call.resolve(data.results[i])
  }
}
