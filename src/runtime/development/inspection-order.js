// Allocate an ordinal before publishing an event. Workers can deliver their messages in a
// different order from the runtime transitions, including messages that arrive between polls.
export function $$inspectionOrder(accept, gap) {
  const view =
    typeof SharedArrayBuffer === 'undefined' ? null : new Int32Array(new SharedArrayBuffer(4))
  const pending = new Map()
  let expected = 0
  let waitingSince = 0

  const drain = () => {
    while (pending.has(expected)) {
      const row = pending.get(expected)

      pending.delete(expected++)
      waitingSince = 0
      accept(row)
    }
  }

  return {
    view,
    push(event) {
      if (event.order === undefined) return accept(event)
      if (event.order < expected) return
      pending.set(event.order, event)
      drain()
      if (pending.size && !waitingSince) waitingSince = Date.now()
      if (pending.size > 4000) this.flush(true)
    },
    flush(force = false) {
      if (!waitingSince || (!force && Date.now() - waitingSince < 500)) return

      let first = Infinity

      for (const index of pending.keys()) first = Math.min(first, index)

      gap(first - expected)
      expected = first
      waitingSince = 0
      drain()
      if (pending.size) waitingSince = Date.now()
    },
  }
}
