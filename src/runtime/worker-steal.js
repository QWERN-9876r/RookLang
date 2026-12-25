import { $$deque } from './queue.js'

// One deque per origin. Only queued work moves: the owner takes from the
// front and idle peers take from the back. No cloned JS stack or locks.
export function $$stealing(workers, size, add, unref) {
  const queues = new Map()
  const same = (a, b) => (a.start.moduleStart ?? a.start) === (b.start.moduleStart ?? b.start)

  function finish(owner, result) {
    if (!workers.includes(owner)) return
    owner.thread.postMessage({ resumed: result })
    owner.loans--
    unref(owner)
  }

  function pump() {
    // Idle channel owners can compute without moving their ports. Named
    // workers can exceed the CPU limit, so bound simultaneous assists.
    let slots = size

    for (const peer of workers) if (peer.assist) slots--

    for (const [owner, queue] of queues) {
      let starting = 0

      for (const peer of workers) {
        if (same(owner, peer) && !peer.key) starting++
      }

      for (const peer of workers) {
        if (!queue.length || !slots) break
        if (peer.traced || !same(owner, peer)) continue
        if (!peer.key || queue.length <= starting) continue

        if (peer.busy || ((peer.calls || peer.loans) && peer !== owner)) continue

        const job = peer === owner ? queue.shift() : queue.pop()

        slots--
        peer.assist = { owner, id: job.id }
        peer.busy = true
        peer.thread.ref?.()
        peer.thread.postMessage({ assist: job })
      }

      if (!queue.length) queues.delete(owner)
      else if (!owner.noGrow) {
        const grow = Math.min(size - workers.length, queue.length - starting)

        for (let i = 0; i < grow; i++) add(owner.start, false, queue.at(i).name)
      }
    }
  }

  return {
    queues,
    pump,
    receive(worker, data) {
      if (data.offer) {
        const queue = queues.get(worker) ?? new $$deque()

        for (const job of data.offer) queue.push(job)
        queues.set(worker, queue)
        worker.loans += data.offer.length
        worker.thread.ref?.()
      } else {
        const task = worker.assist

        if (!task || task.id !== data.assisted.id) return
        worker.assist = null
        worker.busy = false
        finish(task.owner, data.assisted)
        unref(worker)
      }
    },
    remove(worker, error) {
      queues.delete(worker)
      if (worker.assist) finish(worker.assist.owner, { id: worker.assist.id, error })
      if (!worker.key)
        for (const owner of queues.keys()) if (same(owner, worker)) owner.noGrow = true
    },
  }
}
