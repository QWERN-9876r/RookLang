import { $$flatReadRoot, $$flatRestore, $$withPackedStruct } from './flatbuffer-codec.js'
import { $$anonymousCapture, $$originalAnonymous, $$saveAnonymous } from './anonymous-struct.js'
import { $$bindChannelValues } from './channel-values.js'
import { $$profileNow, $$profileTask } from './performance.js'
import { $$inspection } from './inspection.js'
import { $$attachStruct, $$shareStruct } from './shared-struct.js'
import { $$cancelStructLease, $$leaseStruct, $$receiveStructLease } from './shared-lease.js'
import { $$structPool } from './shared-pool.js'

export function $$flatLayout(fields, size, alignment, slots) {
  fields.table = { size, alignment, slots }

  return fields
}

export function $$packStruct(value, fields) {
  return $$withPackedStruct(value, fields, (bytes) => bytes.slice())
}

export function $$unpackStruct(bytes, fields, make) {
  const data = $$flatReadRoot(bytes, fields)

  return $$flatRestore(data, fields, make)
}

const $$structCodec = { pack: $$withPackedStruct, read: $$flatReadRoot }
const $$structFallback = Symbol.for('rook.struct.fallback')

function $$hasSharedStructs() {
  if (typeof SharedArrayBuffer === 'function' && globalThis.crossOriginIsolated !== false)
    return true
  if (!globalThis[$$structFallback]) {
    globalThis[$$structFallback] = true
    globalThis.console.warn(
      'WARNING: SharedArrayBuffer is unavailable; shared structure calls run in their owning thread',
    )
  }

  return false
}

export function $$rememberAnonymousStruct(value, capture) {
  $$saveAnonymous(value, capture, true)

  return value
}

function $$leaseValue(value, fields) {
  if (fields.channel) return bindStructChannel(value, fields.channel)

  const environment = $$anonymousCapture(value)?.()
  const handle = $$leaseStruct($$shareStruct(value, fields, $$structCodec))

  return environment ? { ...handle, environment } : handle
}

function $$attachValue(handle, fields, make) {
  if (fields.channel) return bindStructChannel(handle, fields.channel)

  return $$receiveStructLease(handle, (root) => {
    if (!root.environment) return $$attachStruct(root, fields, make)

    const definition = make(...root.environment)
    const value = $$attachStruct(root, fields, definition, $$originalAnonymous)

    if (!$$anonymousCapture(value)) $$saveAnonymous(value, definition.capture)

    return value
  })
}

function bindStructChannel(channel, [fields, make]) {
  return $$bindChannelValues(
    channel,
    (value) => $$leaseValue(value, fields),
    (handle) => $$attachValue(handle, fields, make),
  )
}

function runInOwner(fn, args, profile, name) {
  const started = $$profileNow(profile)
  const task = Promise.resolve().then(() => fn(...args))

  $$inspection()?.('owner fallback', {
    name,
    source: profile,
    reason: 'SharedArrayBuffer unavailable',
  })

  return $$profileTask(
    profile,
    name,
    'Owner thread',
    started,
    task,
    started === undefined ? undefined : [['Reason', 'SharedArrayBuffer unavailable']],
  )
}

export async function $$callStruct(fn, args, dispatch, parameters, result, profile) {
  if (!$$hasSharedStructs()) return runInOwner(fn, args, profile, fn.name || 'func')

  const pool = $$structPool()
  const leases = []

  try {
    const shared = args.map((value, i) => {
      if (!parameters[i]) return value

      const handle = $$leaseValue(value, parameters[i])

      leases.push(handle)

      return handle
    })
    const value = await dispatch([...shared, pool])

    return result ? $$attachValue(value, ...result) : value
  } finally {
    for (const handle of leases) $$cancelStructLease(handle)
  }
}

export function $$structTarget(fn, parameters, result) {
  return async (...args) => {
    $$structPool(args.pop())

    const values = args.map((arg, i) =>
      parameters[i] ? $$attachValue(arg, ...parameters[i]) : arg,
    )
    const value = await fn(...values)

    return result ? $$leaseValue(value, result) : value
  }
}

export function $$sharedParts(go, fields, make, local, captures = [], profile) {
  return async (name, [items, from, ...rest]) => {
    if (!$$hasSharedStructs()) return runInOwner(local, [items, from, ...rest], profile, name)

    const leases = []
    const pool = $$structPool()
    const lease = (value, layout) => {
      const handle = $$leaseValue(value, layout)

      leases.push(handle)

      return handle
    }

    try {
      const part = fields ? items.map((item) => lease(item, fields)) : items
      const captured = rest.map((value, i) => (captures[i] ? lease(value, captures[i]) : value))
      const written = await go(name, [part, from, ...captured, pool])

      return fields ? written?.map((handle) => $$attachValue(handle, fields, make)) : written
    } finally {
      for (const handle of leases) $$cancelStructLease(handle)
    }
  }
}

export function $$structLoop(loop, fields, make, captures = []) {
  return async (part, from, ...rest) => {
    $$structPool(rest.pop())

    const items = fields ? part.map((handle) => $$attachValue(handle, fields, make)) : part
    const captured = rest.map((value, i) =>
      captures[i] ? $$attachValue(value, ...captures[i]) : value,
    )
    const written = await loop(items, from, ...captured)

    return fields ? written?.map((item) => $$leaseValue(item, fields)) : written
  }
}
