import { $$rookError, $$rookRangeError } from './errors.js'

// Payload blocks use eight-byte alignment. Free blocks carry their size and next offset.
const $$poolKey = Symbol.for('rook.struct.pool')
const $$poolHeader = 16
const $$poolInitial = 64 * 1024
const $$poolMax = 512 * 1024 * 1024

export function $$structPool(inherited) {
  if (inherited !== undefined) {
    globalThis[$$poolKey] = inherited

    return inherited
  }

  if ($$poolKey in globalThis) return globalThis[$$poolKey]

  const buffer = new SharedArrayBuffer($$poolInitial, { maxByteLength: $$poolMax })

  if (buffer.growable) new Int32Array(buffer, 0, 4)[1] = $$poolHeader

  return (globalThis[$$poolKey] = buffer.growable ? buffer : null)
}

function $$poolGuard(pool, visit, wait = true) {
  const state = new Int32Array(pool, 0, 4)
  const deadline = Date.now() + 1000

  // Allocation is infrequent, and the browser's main thread cannot use Atomics.wait.
  while (Atomics.compareExchange(state, 0, 0, 1) !== 0) {
    if (!wait) return false
    if (Date.now() >= deadline) throw new $$rookError('shared structure pool is busy')
  }

  try {
    return visit(state, new Int32Array(pool))
  } finally {
    Atomics.store(state, 0, 0)
  }
}

export function $$poolAllocate(pool, length) {
  const size = Math.ceil(length / 8) * 8

  return $$poolGuard(pool, (state, words) => {
    let previous = 2

    for (let offset = state[2]; offset !== 0; offset = words[previous]) {
      const index = offset / 4
      const available = words[index + 1]

      if (available < size) {
        previous = index
        continue
      }

      const next = words[index]

      if (available === size) words[previous] = next
      else {
        const split = offset + size
        const splitAt = split / 4

        words[splitAt] = next
        words[splitAt + 1] = available - size
        words[previous] = split
      }

      return offset
    }

    const offset = state[1]
    const end = offset + size

    if (end > pool.maxByteLength) throw new $$rookRangeError('shared structure pool is full')
    if (end > pool.byteLength) {
      pool.grow(Math.min(pool.maxByteLength, Math.max(end, pool.byteLength * 2)))
    }

    state[1] = end

    return offset
  })
}

export function $$poolRelease(pool, offset, length) {
  if (offset === 0) return

  const released = $$poolGuard(
    pool,
    (state, words) => {
      let previous = 2
      let next = state[2]

      while (next !== 0 && next < offset) {
        previous = next / 4
        next = words[previous]
      }

      let size = Math.ceil(length / 8) * 8

      if (next !== 0 && offset + size === next) {
        size += words[next / 4 + 1]
        next = words[next / 4]
      }

      if (previous !== 2 && previous * 4 + words[previous + 1] === offset) {
        words[previous] = next
        words[previous + 1] += size
      } else {
        const index = offset / 4

        words[index] = next
        words[index + 1] = size
        words[previous] = offset
      }

      return true
    },
    false,
  )

  // Collection and retirement do not have to block the receiving thread.
  if (!released) setTimeout(() => $$poolRelease(pool, offset, length), 1).unref?.()
}
