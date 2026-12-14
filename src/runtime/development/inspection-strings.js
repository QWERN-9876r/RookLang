// Exact recordings can refer back to a large string written earlier in the same capture.
const threshold = 4096
const budget = 16 * 1024 * 1024

export function $$inspectionStrings() {
  const ids = new Map()
  let bytes = 0

  const encode = (value, added) => {
    if (typeof value === 'string') {
      if (value.length < threshold) return value

      let id = ids.get(value)

      if (id === undefined) {
        const size = value.length * 2

        if (bytes + size > budget) return value
        id = ids.size
        ids.set(value, id)
        added.push([id, value])
        bytes += size
      }

      return { $$rookString: id }
    }

    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map((item) => encode(item, added))

    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, encode(item, added)]),
    )
  }

  return {
    entry(entry, added) {
      return Object.hasOwn(entry, 'value') ? { ...entry, value: encode(entry.value, added) } : entry
    },
    discard(added) {
      for (const [, value] of added) {
        ids.delete(value)
        bytes -= value.length * 2
      }
    },
  }
}

export function $$withoutInspectionValue(data) {
  const metadata = { ...data }

  delete metadata.value
  delete metadata.delta
  delete metadata.valuePath
  delete metadata.strings
  delete metadata.limit

  return metadata
}

export function $$valueForPanel(data, dictionary) {
  if (!dictionary) return data

  const strings = []
  const encoded = dictionary.entry(data, strings)

  return strings.length ? { ...encoded, strings } : encoded
}
