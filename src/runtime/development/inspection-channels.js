import { $$captureList, $$captureScalar } from './inspection-values.js'
import { $$inspectionEvent, $$inspectPreview } from './inspection.js'
import { $$registry } from './threads.js'

const timers = new Set()

export function $$inspectTimer(id) {
  timers.add(id)
  $$inspectChannel(id, 'timer created')
}

export function $$inspectWaitReason(id, operation) {
  return operation === 'receive' && timers.has(id) ? 'timer' : operation
}

export function $$inspectChannel(id, kind, extra = {}) {
  const registry = $$registry()
  const state = registry.states.get(id)

  if (!state) return

  const waits = (queue) =>
    Array.from(state[queue], (entry) => ({
      thread: entry.select?.key ?? entry.from ?? registry.key,
      goroutine: entry.at?.inspector ?? entry.inspector,
      wait: entry.select && `${entry.select.key}:${entry.select.sid}`,
      alternative: entry.case,
    }))

  if (kind === 'channel created') $$inspectPreview('channel:' + id, state, preview)

  const count = state.buffer.length
  const senders = waits('senders')
  const receivers = waits('receivers')

  $$inspectionEvent(kind, 'channel:' + id, {
    category: 'channel',
    name: state.inspectorName,
    owner: registry.key,
    capacity: state.size,
    state: state.closed ? 'closed' : 'open',
    count,
    senders,
    receivers,
    timer: timers.has(id),
    ...extra,
    ...preview(state),
  })
  if (extra.released) timers.delete(id)
}

function preview(state) {
  const count = state.buffer.length

  return $$captureList(count + state.senders.length, (i) =>
    $$captureScalar(i < count ? state.buffer.at(i) : state.senders.at(i - count).value),
  )
}
