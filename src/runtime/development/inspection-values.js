import { $$inspectionOptions } from './inspection.js'

// Only flat-buffer decoders and structured-cloned messages supply objects here. Ordinary
// application objects may have getters or proxies, so the scalar capture never traverses them.
export function $$captureData(read) {
  const options = $$inspectionOptions()

  if (!options?.values) return {}

  let budget = options.long ? 512 : 65536
  let stringBudget = 2 * 1024 * 1024
  let truncated = false
  const visit = (value) => {
    if (--budget < 0) {
      truncated = true

      return null
    }

    if (typeof value === 'string') {
      const limit = options.long ? Math.min(256, budget) : stringBudget

      if (options.long) budget -= Math.min(limit, value.length)
      else stringBudget -= Math.min(limit, value.length)
      if (value.length > limit) {
        truncated = true

        return value.slice(0, limit)
      }
    }

    if (value === null || typeof value !== 'object') return $$captureScalar(value)
    if (Array.isArray(value) || ArrayBuffer.isView(value)) {
      const count = Math.min(value.length, Math.max(0, budget))

      if (count < value.length) truncated = true

      return Array.from({ length: count }, (_, i) => visit(value[i]))
    }

    const fields = []

    for (const [name, field] of Object.entries(value)) {
      if (budget <= 0) {
        truncated = true
        break
      }

      fields.push([name, visit(field)])
    }

    return Object.fromEntries(fields)
  }

  try {
    const value = visit(read())

    return { value, truncated, limit: truncated && !options.long }
  } catch {
    return { valueUnavailable: true }
  }
}

export function $$captureList(length, item, exactLimit = 16384) {
  const settings = $$inspectionOptions()

  if (!settings?.values) return {}

  const count = settings.long ? Math.min(length, 128) : Math.min(length, exactLimit)

  return {
    value: Array.from({ length: count }, (_, index) => item(index)),
    truncated: count !== length,
    limit: count !== length && !settings.long,
  }
}

export function $$captureScalar(value) {
  if (typeof value === 'string') {
    if (value.length > 1024 && $$inspectionOptions()?.long) return value.slice(0, 1024) + '…'

    return value
  }

  if (typeof value === 'number' && !Number.isFinite(value)) return String(value)
  if (typeof value === 'bigint') return String(value) + 'n'
  if (value == null || ['boolean', 'number'].includes(typeof value)) return value ?? null

  return { unavailable: true }
}
