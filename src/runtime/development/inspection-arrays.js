import { $$captureList, $$captureScalar } from './inspection-values.js'
import {
  $$inspectCollect,
  $$inspectionEvent,
  $$inspectionOptions,
  $$inspectPreview,
} from './inspection.js'

const ids = new WeakMap()

export function $$inspectArray(array, type) {
  const id = 'array:' + crypto.randomUUID()

  ids.set(array.buffer, { id, type, length: array.length })
  $$inspectCollect(array.buffer, id, true)
  $$inspectPreview(id, array, preview)
  $$inspectionEvent('array allocated', id, {
    category: 'array',
    type,
    length: array.length,
    bytes: array.byteLength,
    allocated: array.byteLength,
    capacity: array.buffer.byteLength,
    uncertain: true,
    externalWrites: true,
    ...preview(array),
  })

  return array
}

function preview(array) {
  return $$captureList(array.length, (index) => $$captureScalar(array[index]), 262144)
}

export function $$inspectArrayTarget(array, index) {
  return {
    get value() {
      return array[index]
    },
    set value(value) {
      array[index] = value

      const info = ArrayBuffer.isView(array) && ids.get(array.buffer)

      if (!info) return

      if (typeof index !== 'number' && typeof index !== 'string') return

      const position = Number(index)

      if (typeof index === 'string' && String(position) !== index) return

      const at = position + array.byteOffset / array.BYTES_PER_ELEMENT

      if (!Number.isInteger(at) || position < 0 || position >= array.length || at >= info.length)
        return

      const settings = $$inspectionOptions()
      const visible = !settings?.long || at < 128

      $$inspectionEvent('array updated', info.id, {
        index: at,
        ...(settings?.values && visible
          ? { value: $$captureScalar(array[index]), delta: true }
          : {}),
        ...(settings?.values && !visible ? { truncated: true } : {}),
      })
    },
  }
}

export function $$inspectArrayCopy(buffer) {
  const info = ids.get(buffer)

  return info && [buffer, info]
}

export function $$inspectArrays(copies) {
  for (const [buffer, info] of copies ?? []) {
    if (ids.has(buffer)) continue
    ids.set(buffer, info)
    $$inspectionEvent('array seen on thread', info.id, { category: 'array' })
  }
}
