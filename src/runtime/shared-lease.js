import { $$rookError } from './errors.js'
import { $$poolRelease } from './shared-pool.js'

const $$leaseHeader = 24
const $$leasesKey = Symbol.for('rook.struct.leaseFinalizer')

function $$refs(handle) {
  return new Int32Array(handle.buffer, 0, $$leaseHeader / 4)
}

function $$keep(handle) {
  if (handle.pool) Atomics.add($$refs(handle), 4, 1)
}

function $$release(handle) {
  if (!handle.pool) return

  const header = $$refs(handle)

  if (Atomics.sub(header, 4, 1) === 1) $$poolRelease(handle.pool, header[2], header[3])
}

export function $$keepStructStore(store, handle) {
  if (!handle.pool) return

  const finalizer = (globalThis[$$leasesKey] ??= new FinalizationRegistry($$release))

  $$keep(handle)
  finalizer.register(store, handle)
}

export function $$leaseStruct(handle) {
  if (!handle.pool) return handle

  const lease = new Int32Array(new SharedArrayBuffer(4))

  $$keep(handle)

  return { ...handle, lease }
}

export function $$cancelStructLease(handle) {
  if (handle?.lease && Atomics.compareExchange(handle.lease, 0, 0, 2) === 0) $$release(handle)
}

export function $$receiveStructLease(handle, attach) {
  if (!handle.lease) return attach(handle)
  if (Atomics.compareExchange(handle.lease, 0, 0, 1) !== 0)
    throw new $$rookError('shared structure transfer has already ended')

  const { lease, ...root } = handle

  try {
    return attach(root)
  } finally {
    Atomics.store(lease, 0, 2)
    $$release(root)
  }
}
