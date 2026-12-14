import { $$withoutInspectionValue } from './inspection-strings.js'

export function $$inspectionSnapshot(entities, dictionary, budget, long, missing) {
  const snapshot = []
  const strings = []
  let remaining = budget
  let incomplete = missing
  let stopped = ''

  for (const entity of entities.values()) {
    const added = []
    let item = dictionary?.entry(entity, added) ?? entity
    let size = JSON.stringify(item).length * 2 + JSON.stringify(added).length * 2

    if (size > remaining && Object.hasOwn(item, 'value')) {
      dictionary?.discard(added)
      added.length = 0
      item = { ...$$withoutInspectionValue(item), valueUnavailable: true, truncated: true }
      size = JSON.stringify(item).length * 2
      if (!long) stopped = 'Exact snapshot value limit reached'
    }

    if (size > remaining) {
      incomplete = true
      if (!long) stopped = 'Exact snapshot entity limit reached'
      continue
    }

    remaining -= size + 2
    strings.push(...added)
    snapshot.push(
      item.category === 'array' && Array.isArray(item.value)
        ? { ...item, value: item.value.slice() }
        : item,
    )
  }

  return {
    data: { entities: snapshot, incomplete, ...(strings.length ? { strings } : {}) },
    stopped,
  }
}
