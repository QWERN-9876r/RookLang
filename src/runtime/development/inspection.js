import { $$retainInspectionMemory } from './inspection-retention.js'
import { $$inspectionSnapshot } from './inspection-snapshot.js'
import { $$inspectionOrder } from './inspection-order.js'
import {
  $$inspectionStrings,
  $$valueForPanel,
  $$withoutInspectionValue,
} from './inspection-strings.js'

const key = Symbol.for('rook.inspector.v1')
const startup = Symbol.for('rook.inspector.start.v1')
const maxEvents = 4000
const maxBytes = 4 * 1024 * 1024
const maxEntities = 4000
const lease = 10000
const page = globalThis.document && globalThis.self === globalThis.top
let endpoint
let workerOptions
const previews = new Map()

if (page) {
  const bridge = (globalThis[key] ??= createBridge())
  const pending = globalThis[startup]

  delete globalThis[startup]
  if (pending?.id) bridge.start(pending.id, pending.options, true)
}

function now() {
  return performance.timeOrigin + performance.now()
}

function createBridge() {
  const entities = new Map()
  const workers = new Set()
  const blocks = new Map()
  let blockSerial = 0
  let priorOmissions = 0
  let session

  const active = () => session && Date.now() <= session.until
  const options = () => (active() && !session.stopped ? session.options : null)
  const tell = (worker) => {
    try {
      const current = options()

      worker.postMessage({
        rookInspectionSession: current ? { ...current, until: session.until } : null,
        rookInspectionClock: order.view,
      })
    } catch {
      // The worker can retire between polls.
    }
  }
  const enqueue = (event) => {
    session.events.push({ ...event, seq: session.next++ })
    session.bytes += JSON.stringify(event).length * 2
  }
  const checkpoint = (omitted) => {
    const captured = $$inspectionSnapshot(
      entities,
      session.strings,
      maxBytes - session.bytes - 512,
      session.options.long,
      priorOmissions > 0,
    )

    session.stopped ||= captured.stopped

    enqueue({
      kind: 'snapshot',
      time: now(),
      thread: 'main',
      ids: [],
      data: { ...captured.data, omitted },
    })

    return !captured.data.incomplete && !session.stopped
  }
  const read = (id) => {
    if (!active() || session.id !== id) return null
    order.flush()
    session.until = Date.now() + lease
    if (Date.now() > session.refreshAt) {
      session.refreshAt = Date.now() + lease / 3
      for (const worker of workers) tell(worker)
    }

    const batch = {
      version: 1,
      origin: session.origin,
      events: session.events,
      stopped: session.stopped,
    }

    session.events = []
    session.bytes = 0

    return batch
  }

  const order = $$inspectionOrder(accept, (missing) => {
    priorOmissions += missing
    if (!options()) return
    if (session.options.long) session.next += missing
    else session.stopped = 'Transport gap. Exact capture ended at the last complete event.'
  })

  return {
    options,
    clock: order.view,
    mark(name) {
      if (typeof name !== 'string' || !options()) return
      $$inspectionEvent('application event', 'mark:' + session.next, {
        name: name.slice(0, 256),
        category: 'application',
        finished: true,
      })
    },
    push: (event) => order.push(event),
    start(id, settings = {}, reload = false) {
      // Old value previews belong to the previous capture and never cross session boundaries.
      for (const [id, entity] of entities)
        if ('value' in entity) entities.set(id, { ...entity, value: undefined })

      session = {
        id,
        options: {
          id,
          values: settings.values === true,
          long: settings.long === true,
          compact: settings.compact === true && !settings.long,
        },
        until: Date.now() + lease,
        refreshAt: Date.now() + lease / 3,
        origin: now(),
        events: [],
        bytes: 0,
        next: 0,
        stopped: '',
        strings:
          settings.values && settings.compact && !settings.long ? $$inspectionStrings() : null,
      }
      if (settings.values) {
        for (const [id, entity] of entities) {
          const preview = previews.get(id)
          const target = preview?.ref.deref()

          if (target) {
            try {
              const captured = preview.read(target)

              if (captured.limit) session.stopped = 'Exact snapshot value limit reached'
              else entities.set(id, { ...entity, ...captured })
            } catch {
              entities.set(id, { ...entity, valueUnavailable: true })
            }
          } else if (['array', 'structure', 'channel'].includes(entity.category)) {
            entities.set(id, { ...entity, valueUnavailable: true })
          }
        }
      }

      const snapshot = checkpoint(0)

      for (const worker of workers) tell(worker)

      return { snapshot, reload }
    },
    read,
    stop(id) {
      const batch = read(id)

      if (batch) {
        session = undefined
        for (const worker of workers) tell(worker)
      }

      return batch
    },
    add(worker) {
      workers.add(worker)
      tell(worker)
    },
    remove(worker) {
      workers.delete(worker)
    },
  }

  function accept(event) {
    const { ids, kind, thread, time, data, capture } = event
    const slot = ids[0]
    let id = slot
    const recording = options()
    const patch =
      capture === recording?.id && recording?.values ? data : $$withoutInspectionValue(data)

    if (patch.category === 'block') {
      if (patch.released) {
        id = blocks.get(slot) ?? slot
        blocks.delete(slot)
      } else {
        id = slot + ':' + blockSerial++
        blocks.set(slot, id)
      }
    }

    const current = entities.get(id)
    const next = {
      ...current,
      ...(patch.valuePath ? $$withoutInspectionValue(patch) : patch),
      id,
      created: current?.created ?? time,
      changed: time,
      threads: [...new Set([...(current?.threads ?? []), thread])],
    }

    if (current?.state !== next.state) next.since = time
    if (Object.hasOwn(patch, 'value')) next.valueUnavailable = false
    if (patch.delta) {
      next.value = current?.value ?? []
      next.value[patch.index] = patch.value
    }

    if (patch.request) {
      const request = { ...patch.request, thread }
      const other = (entry) => entry.key !== request.key

      next.holders = (current?.holders ?? []).filter(other)
      next.waiters = (current?.waiters ?? []).filter(other)
      if (patch.phase === 'acquire') next.holders.push(request)
      if (patch.phase === 'wait') next.waiters.push(request)
    }

    if (patch.category === 'block' && patch.released) {
      for (const [id, entity] of entities)
        if (
          entity.category === 'structure' &&
          entity.pool === patch.pool &&
          entity.offset === patch.offset
        )
          entities.delete(id)
    }

    if (next.released || next.finished) {
      entities.delete(id)
      previews.delete(id)
    } else if (current || entities.size < maxEntities) entities.set(id, next)
    else priorOmissions++

    if (!recording) return

    const row = {
      ids: [id, ...ids.slice(1)],
      kind,
      thread,
      time,
      data: $$valueForPanel(patch, session.strings),
    }
    const size = JSON.stringify(row).length * 2

    const unreadable = patch.valuePath && !Object.hasOwn(patch, 'value')

    const limit = patch.limit
      ? 'Exact value exceeds the capture limit'
      : unreadable
        ? 'Exact value could not be read'
        : ''
    const full = session.events.length >= maxEvents || session.bytes + size > maxBytes

    if (limit || full) {
      if (!recording.long) {
        session.stopped = limit || 'Exact capture buffer limit reached'
        for (const worker of workers) tell(worker)

        return
      }

      checkpoint($$retainInspectionMemory(session, row))

      return
    }

    enqueue(row)
  }
}

export function $$inspectionOptions() {
  if (globalThis[key]) return globalThis[key].options()

  return workerOptions?.until > Date.now() ? workerOptions : null
}

export function $$inspectionEvent(kind, id, data, related = []) {
  const bridge = globalThis[key]
  const capture = $$inspectionOptions()?.id
  const clock = bridge?.clock ?? endpoint?.clock
  const event = {
    kind,
    ids: [id, ...related],
    time: now(),
    order: clock ? Atomics.add(clock, 0, 1) >>> 0 : undefined,
    thread: endpoint?.thread ?? 'main',
    data,
    capture,
  }

  if (bridge) bridge.push(event)
  else endpoint?.port.postMessage({ rookInspection: event })
}

export function $$inspection() {
  if (!globalThis[key] && !endpoint) return

  return (kind, details) => {
    const { id = kind, ...data } = details

    $$inspectionEvent(kind, String(id), data)
  }
}

export function $$inspectionWorker(worker, add) {
  if (add) globalThis[key]?.add(worker)
  else globalThis[key]?.remove(worker)
}

export function $$inspectionReceive(data) {
  if (data.rookInspection) globalThis[key]?.push(data.rookInspection)
}

export function $$inspectionConfigure(session, port, thread, clock) {
  endpoint ??= { port, thread }
  if (clock) endpoint.clock = clock
  workerOptions = session
}

// Browsers lack async task-local storage. Only the synchronous part of each observed entry
// has a certain actor. Continuations report unknown identities instead of guessing.
let actor

export function $$inspectActor() {
  return actor
}

export function $$withInspectActor(id, run) {
  const previous = actor

  actor = id
  try {
    return run()
  } finally {
    actor = previous
  }
}

export function $$inspectAwait(value, state, related) {
  const id = actor

  if (!id) return value
  $$inspectionEvent(
    'goroutine waits',
    id,
    { category: 'goroutine', state },
    related ? [related] : [],
  )

  return Promise.resolve(value).finally(() =>
    $$inspectionEvent('goroutine resumes', id, { category: 'goroutine', state: 'running' }),
  )
}

const collected = new FinalizationRegistry(({ id, shared }) =>
  $$inspectionEvent('collection observed', id, { released: !shared, uncertain: true }),
)

export function $$inspectCollect(object, id, shared = false) {
  collected.register(object, { id, shared })
}

export function $$inspectPreview(id, object, read) {
  if (previews.size < maxEntities || previews.has(id)) {
    previews.set(id, { ref: new WeakRef(object), read })
  }
}
