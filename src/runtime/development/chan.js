import { $$inspectActor, $$inspectAwait } from './inspection.js'
import { $$inspectChannel, $$inspectWaitReason } from './inspection-channels.js'
// Channels: sending, receiving and closing, here or in the thread that made the channel
// (threads.js), and the queues of a channel. Receiving from a closed channel gives
// the zero value of its type, as in Go. Channel.EMPTY is closed and belongs to no thread: a send to
// it goes nowhere, and receiving gives the zero value that the code that receives passes.

import { $$rookError } from './errors.js'
import {
  $$channelPack,
  $$channelUnpack,
  $$deliverChannelResult,
  $$dropChannelValue,
} from './channel-values.js'
import { $$deque } from './queue.js'
import { $$message } from './chan-remote.js'
import { $$commit, $$lock, $$unlock } from './select.js'
import { $$adopt, $$ask, $$isEmpty, $$ownerOf, $$post, $$registry, $$stopped } from './threads.js'
import { $$place, $$tracer, $$traceWait } from './trace.js'

$$registry().handle ??= { message: $$message, pump: $$pump }

// `name` and `line` are the variable the channel is made for and its line, from code compiled with
// the option `trace`: a listener is told about the channel (trace.js).
export function $$chan(size, zero, name, line) {
  const registry = $$registry()
  const id = `${registry.key}:${registry.channels++}`
  const channel = { $$chan: id, size, zero }

  registry.states.set(id, {
    size,
    zero,
    buffer: new $$deque(),
    receivers: new $$deque(),
    senders: new $$deque(),
    closed: false,
    holders: 1,
    busy: false,
    inspectorName: name,
  })
  $$adopt(channel)
  $$inspectChannel(id, 'channel created')
  $$tracer()?.emit({ kind: 'chan', channel: id, name: name ?? '', size, line })

  return channel
}

// A local operation waits in the queue of its channel; one of another thread asks the thread
// that made the channel.
export function $$send(channel, value, line) {
  const id = channel.$$chan

  if ($$isEmpty(id)) return Promise.resolve()

  const registry = $$registry()
  const owner = $$ownerOf(id)
  const at = $$place(registry, line)
  const inspector = $$inspectActor()

  if (owner !== registry.key) {
    const packet = $$channelPack(channel, value)
    const sent = $$ask(owner, { op: 'send', channel: id, value: packet, at, inspector }).catch(
      (error) => {
        $$dropChannelValue(packet)
        throw error
      },
    )

    return $$inspectAwait($$traceWait(sent, line, 'send', id), 'send', 'channel:' + id)
  }

  const state = registry.states.get(id)

  // A ready local buffer needs no queue entry or rendezvous.
  if (
    !at &&
    state &&
    !state.busy &&
    !state.closed &&
    state.senders.length === 0 &&
    state.receivers.length === 0 &&
    state.buffer.length < state.size
  ) {
    state.buffer.push(value)
    $$inspectChannel(id, 'channel buffered send')

    return Promise.resolve()
  }

  const sent = new Promise((resolve, reject) =>
    $$wait(id, 'senders', { value, done: resolve, fail: reject, at, inspector }),
  )

  return $$inspectAwait(line ? $$traceWait(sent, line, 'send', id) : sent, 'send', 'channel:' + id)
}

export function $$receive(channel, withOk = false, zero = null, line) {
  const id = channel.$$chan
  const registry = $$registry()
  const owner = $$ownerOf(id)
  const at = $$isEmpty(id) ? undefined : $$place(registry, line)
  const inspector = $$inspectActor()
  const state = owner === registry.key ? registry.states.get(id) : undefined

  if (
    !at &&
    state &&
    !state.busy &&
    state.receivers.length === 0 &&
    state.senders.length === 0 &&
    state.buffer.length > 0
  ) {
    const value = state.buffer.shift()

    $$inspectChannel(id, 'channel receive')

    const result = $$channelUnpack(channel, [value, true])

    return Promise.resolve(withOk ? result : result[0])
  }

  let received = $$isEmpty(id)
    ? Promise.resolve([zero, false])
    : owner !== registry.key
      ? $$ask(owner, { op: 'receive', channel: id, at, inspector }).then((result) =>
          $$channelUnpack(channel, result),
        )
      : new Promise((resolve, reject) => {
          const done = (result) => {
            try {
              resolve($$channelUnpack(channel, result))
            } catch (error) {
              reject(error)
            }
          }

          $$wait(id, 'receivers', { done, fail: reject, at, inspector })
        })

  received = $$inspectAwait(received, $$inspectWaitReason(id, 'receive'), 'channel:' + id)
  if (line) $$traceWait(received, line, 'receive', id)

  return withOk ? received : received.then(([value]) => value)
}

// Closing a channel of another thread fails this one if it was closed already, as a panic would.
export function $$close(channel, line) {
  const id = channel.$$chan

  if ($$isEmpty(id)) return

  const registry = $$registry()
  const owner = $$ownerOf(id)
  const at = $$place(registry, line)

  if (owner === registry.key) return $$closeHere(id, at)
  $$ask(owner, { op: 'close', channel: id, at }).catch((error) => {
    setTimeout(() => {
      throw error
    })
  })
}

export function $$closeHere(id, at) {
  const state = $$registry().states.get(id)

  if (state.closed) throw new $$rookError('close of a closed channel')
  state.closed = true
  $$inspectChannel(id, 'channel closed')
  if (at) $$tracer()?.emit({ kind: 'close', actor: at.actor, channel: id, line: at.line })
  // What made the channel stops with it, as signal() does (signals.js).
  state.onClose?.()
  $$pump(id)
}

// What a closed channel gives: a value of its own for each receiver, if it is an array or a queue.
export function $$zero({ zero }) {
  return Array.isArray(zero) ? [] : zero instanceof $$deque ? new $$deque() : zero
}

export async function* $$range(channel, line) {
  while (true) {
    const [value, ok] = await $$receive(channel, true, null, line)

    if (!ok) return
    yield value
  }
}

export function $$wait(id, queue, entry) {
  const state = $$registry().states.get(id)

  if (!state) return entry.fail?.($$stopped())
  state[queue].push(entry)
  $$inspectChannel(id, queue === 'senders' ? 'channel sender queued' : 'channel receiver queued')
  $$pump(id)
  // A traced operation that is still in the queue waits.
  if (entry.at && !entry.at.passed) {
    const op = queue === 'senders' ? 'send' : 'receive'

    $$tracer()?.emit({ kind: 'wait', actor: entry.at.actor, op, channel: id, line: entry.at.line })
  }
}

// Matches what waits in a channel: a receiver with a value of the buffer, a sender or the zero value
// after close; a sender with room in the buffer. A case of a select goes on only if its select
// has not gone on with another case, which the thread of the select tells.
export function $$pump(id) {
  const state = $$registry().states.get(id)

  while (state && !state.busy) {
    const receiver = state.receivers.at(0)
    const sender = state.senders.at(0)

    if (receiver && (state.buffer.length > 0 || state.closed)) {
      if (!$$pair(id, state, receiver, null)) return
    } else if (receiver && sender) {
      if (!$$pair(id, state, receiver, sender)) return
    } else if (sender && (state.closed || state.buffer.length < state.size)) {
      if (!$$pair(id, state, null, sender)) return
    } else {
      return
    }
  }
}

// Whether the pump can go on at once: a pair whose selects are all in this thread is decided here.
export function $$pair(id, state, receiver, sender) {
  const entries = [receiver, sender].filter((entry) => entry !== null)
  const key = $$registry().key

  if (entries.some((entry) => entry.select && entry.select.key !== key)) {
    $$pairLater(id, state, receiver, sender)

    return false
  }

  const locks = entries.map((entry) => (entry.select ? $$lock(entry.select.sid) : 'locked'))

  if (locks.every((lock) => lock === 'locked')) {
    $$complete(state, receiver, sender, id)

    return true
  }

  entries.forEach((entry, i) => locks[i] === 'locked' && $$unlockAt(entry.select))

  return $$settle(id, state, entries, locks)
}

// A pair with a select of another thread: the channel waits for the answers of that thread.
export async function $$pairLater(id, state, receiver, sender) {
  state.busy = true

  const entries = [receiver, sender].filter((entry) => entry !== null)
  const locks = []

  for (const { select } of entries) {
    const lock = !select
      ? 'locked'
      : select.key === $$registry().key
        ? $$lock(select.sid)
        : await $$ask(select.key, { op: 'lock', sid: select.sid }).catch(() => 'done')

    locks.push(lock)
    if (lock !== 'locked') break
  }

  // A thread can stop or withdraw its case while the owner waits for a remote lock.
  const queued =
    $$registry().states.get(id) === state &&
    (!receiver || state.receivers.at(0) === receiver) &&
    (!sender || state.senders.at(0) === sender)

  state.busy = false
  if (queued && locks.length === entries.length && locks.every((lock) => lock === 'locked')) {
    $$complete(state, receiver, sender, id)
  } else {
    entries.forEach((entry, i) => locks[i] === 'locked' && $$unlockAt(entry.select))
    if (queued && !$$settle(id, state, entries, locks)) return
  }

  $$pump(id)
}

// After a pair that could not go on: a select that has gone on leaves the queue; one that another
// channel is deciding is tried again a little later.
export function $$settle(id, state, entries, locks) {
  entries.forEach((entry, i) => {
    if (locks[i] !== 'done') return
    $$remove(state, entry)
    $$dropChannelValue(entry.value)
  })
  if (locks.includes('done')) {
    $$inspectChannel(id, 'channel wait removed')

    return true
  }

  setTimeout(() => $$pump(id), 1 + Math.random() * 4)

  return false
}

export function $$remove(state, entry) {
  state.receivers.$$delete(entry)
  state.senders.$$delete(entry)
}

// Takes the pair off the queues and passes the value.
export function $$complete(state, receiver, sender, id) {
  if (receiver) state.receivers.$$delete(receiver)
  if (sender) state.senders.$$delete(sender)
  if (receiver?.at) receiver.at.passed = true
  if (sender?.at) sender.at.passed = true
  if (receiver) {
    const result =
      state.buffer.length > 0
        ? [state.buffer.shift(), true]
        : sender
          ? [sender.value, true]
          : [$$zero(state), false]

    if (result[1]) $$passed(id, receiver, sender, result[0])
    $$inspectChannel(id, 'channel receive')
    $$finish(receiver, result)
    if (sender) $$finish(sender)
  } else if (state.closed) {
    $$inspectChannel(id, 'channel send failed')
    $$dropChannelValue(sender.value)
    $$finish(sender, undefined, new $$rookError('send on a closed channel'))
  } else {
    state.buffer.push(sender.value)
    $$inspectChannel(id, 'channel buffered send')
    $$passed(id, null, sender, sender.value)
    $$finish(sender)
  }
}

// Tells the listener of a value that went through a channel (trace.js): from the sender or the
// buffer to the receiver or the buffer. Who came to the channel later made the move.
export function $$passed(id, receiver, sender, value) {
  const places = [receiver?.at, sender?.at].filter(Boolean)

  if (places.length === 0) return

  const mover = places.reduce((a, b) => (a.order > b.order ? a : b))

  $$tracer()?.emit({
    kind: 'pass',
    actor: mover.actor,
    channel: id,
    from: sender?.at?.actor ?? null,
    to: receiver?.at?.actor ?? null,
    value,
    line: mover.line,
  })
}

export function $$finish(entry, result, error) {
  const { select } = entry

  if (!select) return error ? entry.fail(error) : entry.done(result)
  if (select.key === $$registry().key) return $$commit(select.sid, entry.case, result, error)
  try {
    result = $$deliverChannelResult(select.key, entry.channel, result)
  } catch (failure) {
    $$dropChannelValue(result?.[0])
    error = failure
    result = undefined
  }

  $$post(select.key, { op: 'commit', sid: select.sid, case: entry.case, result, error })
}

export function $$unlockAt(select) {
  if (!select) return
  if (select.key === $$registry().key) $$unlock(select.sid)
  else $$post(select.key, { op: 'unlock', sid: select.sid })
}
