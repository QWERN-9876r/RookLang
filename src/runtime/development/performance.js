// User Timing entries are visible to Chrome Performance, even after clearing the JS timeline.
export function $$profileNow(location) {
  if (location !== undefined) return globalThis.performance?.now?.()
}

export function $$profileSpan(location, name, phase, start, properties = []) {
  if (start === undefined) return

  const timing = globalThis.performance
  const label = `${phase} · ${name}`

  try {
    timing.measure(label, {
      start,
      detail: {
        devtools: {
          dataType: 'track-entry',
          trackGroup: 'Rook',
          track: phase,
          properties: [['Source', location], ...properties],
        },
      },
    })
    timing.clearMeasures(label)
  } catch {
    // Recording is optional and must never affect the program.
  }
}

export function $$profileQueue(call, owner, outcome) {
  if (call.queuedAt !== undefined)
    $$profileSpan(
      call.profile,
      call.name,
      'Queue',
      call.queuedAt,
      callProperties(call, owner, outcome),
    )
}

export function $$profileInterrupted(call, owner, outcome) {
  if (call.dispatchedAt !== undefined)
    $$profileSpan(
      call.profile,
      call.name,
      'Interrupted',
      call.dispatchedAt,
      callProperties(call, owner, outcome),
    )
}

function callProperties(call, owner, outcome) {
  return [
    ['Task', `${owner}:${call.id}`],
    ...(call.worker ? [['Worker', call.worker.key]] : []),
    ['Outcome', outcome],
  ]
}

export function $$profileTask(location, name, phase, start, task, properties = []) {
  if (start === undefined) return task

  return task.then(
    (value) => {
      $$profileSpan(location, name, phase, start, [...properties, ['Outcome', 'Returned']])

      return value
    },
    (error) => {
      $$profileSpan(location, name, phase, start, [...properties, ['Outcome', 'Failed']])
      throw error
    },
  )
}
