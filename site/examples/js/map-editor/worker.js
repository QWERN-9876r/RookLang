import { Lane, RUN, RESET, sharedPacket } from './region.js'
import { store } from './shared.js'

export function workerLane() {
  let lane
  let root

  return (job) => {
    if (job.phase === 'start') {
      lane = new Lane(job.initial, job.lane, job.mode)
      root = job.root

      return typeof document === 'undefined' ? String(globalThis.name ?? '') : 'owner'
    }

    if (job.phase === RESET) return lane.reset()
    if (job.phase === RUN) return lane.run(job)

    const ack = lane.commit(job)

    if (root) {
      store(root, lane.world, lane.lane, ack.message)
      ack.message = sharedPacket(ack.message)
    }

    return ack
  }
}

if (typeof self !== 'undefined' && typeof document === 'undefined') {
  const handle = workerLane()

  self.onmessage = ({ data }) => {
    try {
      self.postMessage({ result: handle(data) })
    } catch (error) {
      self.postMessage({ error: String(error) })
    }
  }
}
