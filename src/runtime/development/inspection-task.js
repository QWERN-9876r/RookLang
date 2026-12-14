import { $$inspectionEvent } from './inspection.js'

export function $$inspectTask(call, owner, phase) {
  const states = {
    queued: 'waiting for a worker',
    dispatched: 'waiting for a worker',
    'worker stopped': 'failed',
    'worker failed to start': 'failed',
  }
  const state = states[phase] ?? phase

  $$inspectionEvent('goroutine ' + phase, `task:${owner}:${call.id}`, {
    category: 'goroutine',
    name: call.name,
    source: call.profile ?? call.line,
    worker: call.worker?.key,
    parent: call.parent,
    state,
    finished: ['failed', 'returned', 'cancelled'].includes(state),
  })
}
