import { $$inspectActor, $$inspectionEvent } from './inspection.js'

let next = 0

export function $$inspectMutexIdentity() {
  return 'mutex:' + Math.random().toString(36).slice(2)
}

export function $$mutexRequest(write) {
  return {
    key: Math.random().toString(36).slice(2) + ':' + next++,
    mode: write ? 'write' : 'read',
    goroutine: $$inspectActor() ?? 'unknown',
    since: performance.timeOrigin + performance.now(),
  }
}

export function $$mutexTransition(id, phase, request) {
  $$inspectionEvent('mutex ' + phase, id, { category: 'mutex', phase, request })
}
