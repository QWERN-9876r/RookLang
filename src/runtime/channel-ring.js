import { $$chan, $$send, $$close } from './chan.js'
import { $$scalarRange } from './chan-remote.js'
import { $$tracer } from './trace.js'

// Only occupancy, closure and wait flags are shared control state. Structured
// cloning gives each endpoint its own cursor over the same backing store.
const $$ringClosed = 1 << 30
const $$ringSpins = 768

export function $$ringChannel(size, zero) {
  if (
    globalThis.crossOriginIsolated !== false &&
    typeof SharedArrayBuffer === 'function' &&
    typeof Atomics.waitAsync === 'function' &&
    !$$tracer()
  ) {
    try {
      const View = zero === false ? Uint8Array : Float64Array
      const buffer = new SharedArrayBuffer(8 + size * View.BYTES_PER_ELEMENT)

      return {
        $$single: size === 1,
        $$ring: new Int32Array(buffer, 0, 2),
        values: new View(buffer, 8),
        cursor: 0,
        spins: $$ringSpins,
        misses: 0,
      }
    } catch {
      // Shared memory may be unavailable under the host's isolation policy.
    }
  }

  return $$chan(size, zero)
}

// Each endpoint learns independently from the number of polls before the
// peer changes occupancy. No clock calls on ready operations. Repeated
// misses indicate a descheduled or co-located peer: back off and periodically
// probe again so a slow startup cannot pin both sides to asynchronous waits.
function $$ringBlocked(channel, blocked) {
  const state = channel.$$ring

  // Keep the common short handoff to a single load per poll. Only
  // update the estimate when a sample crosses a threshold.
  const limit = channel.spins

  for (let i = 0; i < limit; i++) {
    if (Atomics.load(state, 0) !== blocked) {
      if (i > limit / 2 || (i > 0 && (limit !== $$ringSpins || channel.misses)))
        $$ringSample(channel, i)

      return false
    }
  }

  channel.misses = (channel.misses + 1) & 7
  if (channel.misses === 7) channel.spins = 2 * $$ringSpins
  else if (!channel.misses) channel.spins = 16
  else if (channel.misses >= 3) channel.spins = Math.max(16, limit >>> 1)

  return true
}

function $$ringSample(channel, polls) {
  const limit = channel.spins

  if (polls > limit / 2) channel.spins = Math.min(2048, Math.max($$ringSpins, limit * 2))
  else if (polls < limit / 8) channel.spins = Math.max($$ringSpins, limit >>> 1)
  else if (limit < $$ringSpins) channel.spins = $$ringSpins
  channel.misses = 0
}

// For one slot bit 0 is occupancy, bit 1 registers a sleeper. Only one
// endpoint can be waiting: the other can always change the occupancy.
// The expected state includes the sleeper bit so a racing handoff either
// wakes us or makes waitAsync return immediately. Once ready, the peer
// cannot undo readiness before we consume it (one producer, one reader).
export function $$ringWait(channel, blocked) {
  if (!$$ringBlocked(channel, blocked)) return

  const state = channel.$$ring

  if (!channel.$$single) return $$ringPark(channel, blocked)

  const parked = blocked | 2

  if (Atomics.compareExchange(state, 0, blocked, parked) !== blocked) return

  const wait = Atomics.waitAsync(state, 0, parked)

  if (wait.async) return $$ringWake(state, parked, wait.value)
}

// A delayed notify can arrive after the previous value has already been
// consumed. The marked state persists until the peer actually acts.
async function $$ringWake(state, parked, pending) {
  await pending
  while (Atomics.load(state, 0) === parked) {
    const wait = Atomics.waitAsync(state, 0, parked)

    if (wait.async) await wait.value
  }
}

// The second word fits in the padding before the values. Publish the
// wait bit before waitAsync rechecks occupancy. A delayed notification
// can race with a later wait, so check the condition again on wake.
async function $$ringPark(channel, blocked) {
  const state = channel.$$ring
  const bit = blocked === 0 ? 1 : 2

  Atomics.or(state, 1, bit)
  do {
    const wait = Atomics.waitAsync(state, 0, blocked)

    if (wait.async) await wait.value
  } while ($$ringBlocked(channel, blocked))

  Atomics.and(state, 1, ~bit)
}

export function $$singlePut(state, values, value) {
  values[0] = value
  if (Atomics.exchange(state, 0, 1) & 2) Atomics.notify(state, 0, 1)
}

export function $$singleTake(state, values) {
  const value = values[0]
  const previous = Atomics.and(state, 0, $$ringClosed)

  if (!(previous & 1)) return undefined
  if (previous & 2) Atomics.notify(state, 0, 1)

  return value
}

// Only the writer consumes free slots, and only the reader consumes
// values. The previous occupancy returned by the atomic update gives
// a lower bound on what that same endpoint can do next without polling.
// Publish and release every slot individually, including the last one.
export function $$ringPublish(state, size) {
  const previous = Atomics.add(state, 0, 1)

  if (previous === 0 && Atomics.load(state, 1) & 1) Atomics.notify(state, 0)

  return size - previous - 1
}

export function $$ringRelease(state, size) {
  const previous = Atomics.sub(state, 0, 1)

  if (previous === size && Atomics.load(state, 1) & 2) Atomics.notify(state, 0)

  return (previous & ~$$ringClosed) - 1
}

export function $$ringDrained(state) {
  return Atomics.load(state, 0) === $$ringClosed
}

export function $$ringPut(channel, value) {
  const { $$ring: state, values, cursor } = channel

  if (channel.$$single) return $$singlePut(state, values, value)
  values[cursor] = value
  channel.cursor = cursor + 1 === values.length ? 0 : cursor + 1
  $$ringPublish(state, values.length)
}

export function $$ringTake(channel) {
  const { $$ring: state, values, cursor } = channel
  let value

  if (channel.$$single) {
    value = $$singleTake(state, values)
    if (value === undefined) return
  } else {
    if ($$ringDrained(state)) return
    value = values[cursor]
    channel.cursor = cursor + 1 === values.length ? 0 : cursor + 1
    $$ringRelease(state, values.length)
  }

  return values.BYTES_PER_ELEMENT === 1 ? Boolean(value) : value
}

// Standalone sends and direct iteration use the same protocol as emitted loops.
async function $$ringWrite(channel, value) {
  const wait = $$ringWait(channel, channel.values.length)

  if (wait) await wait
  $$ringPut(channel, value)
}

async function* $$ringRead(channel) {
  for (;;) {
    const wait = $$ringWait(channel, 0)

    if (wait) await wait

    const value = $$ringTake(channel)

    if (value === undefined) return
    yield value
  }
}

export function $$ringSend(channel, value) {
  return channel.$$ring ? $$ringWrite(channel, value) : $$send(channel, value)
}

export function $$ringClose(channel) {
  if (!channel.$$ring) return $$close(channel)

  const previous = Atomics.or(channel.$$ring, 0, $$ringClosed)

  if (channel.$$single ? previous & 2 : Atomics.load(channel.$$ring, 1) & 1)
    Atomics.notify(channel.$$ring, 0)
}

export function $$ringRange(channel) {
  return channel.$$ring ? $$ringRead(channel) : $$scalarRange(channel)
}
