// A yield frees the event loop, not the computations still attached to it.
// Keep this score separate from the measured cost of completed packets.
export function $$placement(workers, start, traced) {
  let free = null
  let starting = 0
  let count = 0
  let score = Infinity

  for (const worker of workers) {
    if (!worker.traced) count++
    if (worker.start !== start || worker.traced !== traced) continue
    if (!worker.key) {
      if (!worker.single) starting++
      continue
    }

    if (worker.busy || (traced && worker.calls)) continue

    const load = worker.calls + worker.reserved

    if (!free || load < score || (load === score && worker.cost < free.cost)) {
      free = worker
      score = load
    }
  }

  return { free, starting, count }
}

export function $$reserve(worker, call) {
  const segments = call.segments

  if (!segments) return

  const index = segments.argument
  const n = index === undefined ? segments.iterations : call.args[index]
  // Bounds supplied by JS must never trigger user coercions.
  const weight =
    typeof n === 'number' && Number.isFinite(n)
      ? Math.min(64, Math.max(1, Math.ceil(n / 65536)))
      : 4

  call.weight = weight
  worker.reserved += weight
}

// Two consecutive suspended calls and a third request indicate staggered
// fan-out. Overlap one more startup, without warming an entire large pool.
export function $$lookAhead(workers, start, size, queue) {
  if (workers.length !== 3 || size < 4 || queue.length !== 1 || queue.at(0).slot !== undefined)
    return false
  for (let i = 0; i < 2; i++) {
    const peer = workers[i]

    if (peer.start !== start || peer.traced || peer.busy || !peer.calls) return false
  }

  return true
}
