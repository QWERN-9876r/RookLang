import { $$captureData } from './inspection-values.js'
import { $$flatReadRoot } from './flatbuffer-codec.js'
import { $$rookTypeError } from './errors.js'
import { $$isMutexShape, $$mutexFromShape, $$mutexOwner } from './mutex.js'
import { $$inspectPoolId, $$poolAllocate, $$structPool } from './shared-pool.js'
import { $$inspectCollect, $$inspectionEvent } from './inspection.js'
import { $$structStore, $$sharedHeader, $$rootHeader, $$maxStructBytes } from './shared-store.js'

// A descriptor keeps the root header and its stable locks, and names the pool holding its data.
const $$sharedData = Symbol.for('rook.struct.sharedData')
const $$sharedRegistry = Symbol.for('rook.struct.registry')

function $$structRegistry() {
  if (globalThis[$$sharedRegistry]) return globalThis[$$sharedRegistry]

  const ids = new Map()
  const cleanup = new FinalizationRegistry(({ id, ref }) => {
    if (ids.get(id) === ref) ids.delete(id)
  })

  return (globalThis[$$sharedRegistry] = { values: new WeakMap(), ids, cleanup })
}

function $$rememberStruct(value, handle) {
  const { values, ids, cleanup } = $$structRegistry()
  const ref = new globalThis.WeakRef(value)

  values.set(value, handle)
  ids.set(handle.id, ref)
  cleanup.register(value, { id: handle.id, ref })
}

function $$sharedLayout(fields) {
  const data = (shape) => {
    if (typeof shape === 'string') return shape

    return 'items' in shape
      ? { items: data(shape.items) }
      : { fields: $$sharedLayout(shape.fields) }
  }

  const layout = fields.map(([name, shape, slot]) => [name, data(shape), slot])

  if (fields.table) layout.table = fields.table

  return layout
}

// Named paths are the stable identity of views and locks, including handles from older code.
function $$pathName(path) {
  return JSON.stringify(path.map((step) => (typeof step === 'object' ? step.name : step)))
}

function $$structView(value, handle, fields) {
  const store = $$structStore(handle, handle.layout)
  const views = new Map()
  const locks = new Map()

  const readAt = (path) => store.read(path)
  const copy = (assigned, shape) => {
    if (assigned === undefined || assigned === null || typeof shape === 'string') return assigned
    if ('items' in shape) return Array.from(assigned, (item) => copy(item, shape.items))

    return Object.fromEntries(
      shape.fields
        .filter(([, field]) => !$$isMutexShape(field))
        .map(([name, field]) => [name, copy(assigned[name], field)]),
    )
  }

  const changeAt = (path, assigned, shape) => {
    const clean = copy(assigned, shape)

    store.update(path, clean)
  }

  const fieldAt = (path, shape) => {
    const mutexField = $$isMutexShape(shape)

    if (typeof shape === 'string' && !mutexField) return readAt(path)

    const key = $$pathName(path)

    if (mutexField) {
      if (!locks.has(key)) {
        const mutex = $$mutexFromShape(shape)

        $$mutexOwner(mutex).$$attach(store.lock(key), handle.id + ':' + key)
        locks.set(key, mutex)
      }

      return locks.get(key)
    }

    if (!store.exists(path)) return undefined

    if (!views.has(key)) {
      views.set(key, 'items' in shape ? viewArray(path, shape.items) : viewObject(path, shape))
    }

    return views.get(key)
  }

  const viewArray = (path, shape) => {
    const isIndex = (key) =>
      typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key) && Number(key) < 0xffffffff

    return new Proxy([], {
      get(target, key, receiver) {
        if (key === 'length') return readAt([...path, 'length'])
        if (isIndex(key)) return fieldAt([...path, key], shape)

        return Reflect.get(target, key, receiver)
      },
      set(target, key, assigned) {
        if (key === 'length' || isIndex(key)) {
          changeAt([...path, key], assigned, key === 'length' ? 'double' : shape)

          return true
        }

        return Reflect.set(target, key, assigned)
      },
      has(target, key) {
        return isIndex(key) ? Number(key) < readAt([...path, 'length']) : Reflect.has(target, key)
      },
      ownKeys(target) {
        return [
          ...Array.from({ length: readAt([...path, 'length']) }, (_, i) => String(i)),
          ...Reflect.ownKeys(target).filter((key) => !isIndex(key)),
        ]
      },
      getOwnPropertyDescriptor(target, key) {
        if (isIndex(key) && Number(key) < readAt([...path, 'length'])) {
          return {
            value: fieldAt([...path, key], shape),
            writable: true,
            enumerable: true,
            configurable: true,
          }
        }

        return Reflect.getOwnPropertyDescriptor(target, key)
      },
    })
  }

  const bind = (target, path, layout) => {
    Object.defineProperty(target, $$sharedData, { value: () => readAt(path) })
    for (const [index, [name, shape, slot]] of layout.entries()) {
      const next = [...path, slot === undefined ? name : { name, index, slot }]
      const previous = Object.getOwnPropertyDescriptor(target, name)

      const owner = $$isMutexShape(shape) && $$mutexOwner(previous?.value)

      if (owner) {
        const key = $$pathName(next)

        owner.$$attach(store.lock(key), handle.id + ':' + key)
        locks.set(key, previous.value)
      }

      Object.defineProperty(target, name, {
        enumerable: true,
        get: () => fieldAt(next, shape),
        set: (assigned) => {
          if ($$isMutexShape(shape))
            throw new $$rookTypeError('cannot replace a mutex of a shared structure')
          changeAt(next, assigned, shape)
        },
      })
    }

    return target
  }

  const viewObject = (path, shape) => {
    if (!shape.factory) return bind({}, path, shape.fields)

    const root = handle.root ?? handle.id
    const id = `${root}:${$$pathName(path)}`
    const existing = $$structRegistry().ids.get(id)?.deref()

    if (existing) return existing

    const nested = bind(Object.create(shape.factory.prototype), path, shape.fields)

    $$rememberStruct(nested, { ...handle, root, id, path })

    return nested
  }

  return bind(value, handle.path ?? [], fields)
}

export function $$shareStruct(value, fields, codec) {
  const { values } = $$structRegistry()
  const existing = values.get(value)

  if (existing) return existing
  if (!Object.isExtensible(value)) throw new $$rookTypeError('cannot share a fixed structure')

  const mutexes = new Set()

  for (const [name, shape] of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(value, name)

    if (descriptor && !descriptor.configurable)
      throw new $$rookTypeError('cannot share a fixed structure field')

    const owner = $$isMutexShape(shape) && $$mutexOwner(descriptor?.value)

    if (!owner) continue
    if (mutexes.has(owner))
      throw new $$rookTypeError('shared structure fields need separate mutexes')
    owner.$$checkShareable()
    mutexes.add(owner)
  }

  const handle = codec.pack(value, fields, (packed) => {
    const size = Math.max(1024, packed.length)
    const pool = $$structPool()
    const buffer = pool
      ? new SharedArrayBuffer($$sharedHeader)
      : new SharedArrayBuffer($$sharedHeader + size, {
          maxByteLength: $$sharedHeader + Math.max(size, $$maxStructBytes),
        })
    const header = new Int32Array(buffer, 0, $$rootHeader / 4)

    header[1] = packed.length
    if (pool) {
      const offset = $$poolAllocate(pool, size)

      header[2] = offset
      header[3] = size
      new Uint8Array(pool).set(packed, offset)
    } else new Uint8Array(buffer, $$sharedHeader).set(packed)

    const id = globalThis.crypto.randomUUID()

    const poolId = pool ? $$inspectPoolId(pool) : undefined
    const layout = $$sharedLayout(fields)

    if (!pool) $$inspectCollect(buffer, 'struct:' + id, true)
    $$inspectionEvent('structure allocated', 'struct:' + id, {
      category: 'structure',
      type: Object.getOwnPropertyDescriptor(Object.getPrototypeOf(value) ?? {}, 'constructor')
        ?.value?.name,
      fields: layout,
      bytes: packed.length,
      allocated: size,
      capacity: pool ? undefined : buffer.byteLength,
      bookkeeping: $$sharedHeader,
      pool: poolId,
      offset: pool ? header[2] : $$sharedHeader,
      uncertain: !pool,
      ...$$captureData(() => $$flatReadRoot(packed, layout)),
    })

    return { id, buffer, pool, layout }
  })

  $$structView(value, handle, fields)
  $$rememberStruct(value, handle)

  return handle
}

export function $$attachStruct(handle, fields, make, reuse) {
  const { ids } = $$structRegistry()
  const existing = ids.get(handle.id)?.deref()

  if (existing && (!reuse || reuse(existing))) return existing

  const value = $$structView(Object.create(make.prototype), handle, fields)

  $$rememberStruct(value, handle)

  return value
}
