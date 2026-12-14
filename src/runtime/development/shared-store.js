import { $$captureData } from './inspection-values.js'
import { $$rookError, $$rookRangeError } from './errors.js'
import { $$flatReadRoot, $$withPackedStruct } from './flatbuffer-codec.js'
import { $$flatLocation, $$flatReadPath, $$flatWritePath } from './flatbuffer-access.js'
import { $$poolAllocate, $$poolRelease } from './shared-pool.js'
import { $$keepStructStore } from './shared-lease.js'
import { $$inspectionEvent, $$inspectionOptions, $$inspectPreview } from './inspection.js'

const $$lockSize = 136
const $$lockSlots = 128

export const $$rootHeader = 24
export const $$sharedHeader = $$rootHeader + $$lockSize * $$lockSlots
export const $$maxStructBytes = 16 * 1024 * 1024
function $$underGuard(header, operation) {
  while (Atomics.compareExchange(header, 0, 0, 1) !== 0) {
    try {
      if (Atomics.wait(header, 0, 1, 1000) === 'timed-out') {
        throw new $$rookError('shared structure is busy')
      }
    } catch {
      throw new $$rookError('shared structure is busy; synchronize access with its rwMutex')
    }
  }

  try {
    return operation()
  } finally {
    Atomics.store(header, 0, 0)
    Atomics.notify(header, 0, 1)
  }
}

export function $$structStore(handle, layout) {
  const { buffer, pool } = handle
  const header = new Int32Array(buffer, 0, $$rootHeader / 4)
  const payload = pool ? new Uint8Array(pool) : new Uint8Array(buffer, $$sharedHeader)
  const bytes = () => {
    const start = pool ? header[2] : 0

    return payload.subarray(start, start + header[1])
  }
  const append = (fragment, slot, target) => {
    const start = Math.ceil(header[1] / 8) * 8
    const end = start + fragment.length
    const capacity = pool ? header[3] : payload.length

    if (end > capacity) {
      if (end > Math.max($$maxStructBytes, capacity))
        throw new $$rookRangeError('shared structure exceeded its byte capacity')
      if (pool) {
        const size = Math.max(end, Math.min($$maxStructBytes, capacity * 2))
        const offset = $$poolAllocate(pool, size)
        const previous = header[2]

        payload.copyWithin(offset, previous, previous + header[1])
        header[2] = offset
        header[3] = size
        $$inspectionEvent('structure relocated', 'struct:' + handle.id, {
          allocated: size,
          offset,
          movedBytes: header[1],
        })
        $$poolRelease(pool, previous, capacity)
      } else {
        if (!buffer.growable || end + $$sharedHeader > buffer.maxByteLength)
          throw new $$rookRangeError('shared structure exceeded its byte capacity')
        buffer.grow(Math.min(buffer.maxByteLength, $$sharedHeader + Math.max(end, capacity * 2)))
        $$inspectionEvent('backing buffer grown', 'struct:' + handle.id, {
          capacity: buffer.byteLength,
          allocated: buffer.byteLength - $$sharedHeader,
          movedBytes: 0,
        })
      }
    }

    payload.set(fragment, (pool ? header[2] : 0) + start)
    new DataView(payload.buffer).setUint32(
      payload.byteOffset + (pool ? header[2] : 0) + slot,
      start + target - slot,
      true,
    )
    header[5] += fragment.length
    header[1] = end

    return start
  }
  const store = {
    read(path = []) {
      return $$underGuard(header, () => $$flatReadPath(bytes(), layout, path))
    },
    exists(path) {
      return $$underGuard(header, () => $$flatLocation(bytes(), layout, path).at !== undefined)
    },
    update(path, value) {
      return $$underGuard(header, () => {
        // Periodic compaction bounds retired subtrees. Scalar writes otherwise touch only their slot.
        if (header[5] > Math.max(1024, header[1] / 2)) {
          const data = $$flatReadRoot(bytes(), layout)

          $$withPackedStruct(data, layout, (packed) => {
            payload.set(packed, pool ? header[2] : 0)
            header[1] = packed.length
            header[5] = 0
          })
        }

        const options = $$inspectionOptions()
        const exact = options?.values && options.compact
        const location = exact && $$flatLocation(bytes(), layout, path)
        const updated =
          location && (location.at === undefined || location.shape === 'length')
            ? path.slice(0, -1)
            : path

        $$flatWritePath(bytes(), layout, path, value, append)
        $$inspectionEvent('structure updated', 'struct:' + handle.id, {
          bytes: header[1],
          path,
          ...(exact
            ? {
                ...$$captureData(() => $$flatReadPath(bytes(), layout, updated)),
                valuePath: updated,
              }
            : $$captureData(() => $$flatReadRoot(bytes(), layout))),
        })
      })
    },
    lock(pathName) {
      const key = new globalThis.TextEncoder().encode(pathName)

      if (key.length > $$lockSize - 8) throw new $$rookRangeError('shared mutex path is too long')

      return $$underGuard(header, () => {
        for (let i = 0; i < $$lockSlots; i++) {
          const at = $$rootHeader + i * $$lockSize
          const state = new Int32Array(buffer, at, 2)
          const bytes = new Uint8Array(buffer, at + 8, key.length)

          if (state[1] === 0) {
            bytes.set(key)
            state[1] = key.length

            return state.subarray(0, 1)
          }

          if (state[1] === key.length && key.every((byte, k) => bytes[k] === byte)) {
            return state.subarray(0, 1)
          }
        }

        throw new $$rookRangeError('shared structure exceeded its mutex capacity')
      })
    },
  }

  $$keepStructStore(store, handle)
  $$inspectPreview('struct:' + handle.id, store, structurePreview)

  return store
}

function structurePreview(store) {
  return $$captureData(() => store.read())
}
