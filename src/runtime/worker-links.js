import { $$ownerOf } from './threads.js'

// Inspect the channel handles already collected by $$post, including replies
// delivering channels created after the receiving goroutine was dispatched.
export function $$workerLinks(registry, workers) {
  const link = (a, b) => {
    if (a === b || a.peers.has(b)) return

    const { port1, port2 } = new MessageChannel()

    a.thread.postMessage({ port: b.key, through: port1 }, [port1])
    b.thread.postMessage({ port: a.key, through: port2 }, [port2])
    a.peers.add(b)
    b.peers.add(a)
  }
  // An endpoint received through a channel can have an owner absent from the
  // arguments. Keep these relays connected even if the main thread blocks.
  const relay = (worker) => {
    if (worker.relay) return
    worker.relay = true
    for (const peer of workers) if (peer.relay) link(worker, peer)
  }

  registry.link = (key, channels) => {
    const target = workers.find((peer) => peer.key === key)

    if (!target) return
    // A conservative plan alone is insufficient reason to allocate ports.
    // Wait until the worker actually receives a channel.
    if (target.mayRelay) relay(target)
    for (const channel of channels) {
      const owner = workers.find((peer) => peer.key === $$ownerOf(channel.$$chan))

      if (!owner) continue
      link(target, owner)
      if (target.relay) relay(owner)
    }
  }
}
