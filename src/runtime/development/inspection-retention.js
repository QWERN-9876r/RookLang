const lifecycle = new Set([
  'pool allocated',
  'block allocated',
  'block released',
  'structure allocated',
  'structure relocated',
  'array allocated',
  'backing buffer grown',
])

// Keep the start and allocation/release evidence when a burst fills the transport queue.
export function $$retainInspectionMemory(session, row) {
  const beginning = session.events[0]
  const last = { ...row, seq: session.next++ }
  const retained = []
  const candidates = session.events.filter((entry) => lifecycle.has(entry.kind))
  let bytes = 0

  if (lifecycle.has(row.kind)) candidates.push(last)
  if (candidates.length && beginning?.kind === 'snapshot') candidates.unshift(beginning)

  for (const entry of candidates) {
    if (retained.length >= 512) break

    const size = JSON.stringify(entry).length * 2

    if (bytes + size > 512 * 1024) continue
    retained.push(entry)
    bytes += size
  }

  const omitted = retained.length ? last.seq - retained.at(-1).seq : session.events.length + 1

  session.events = retained
  session.bytes = bytes

  return omitted
}
