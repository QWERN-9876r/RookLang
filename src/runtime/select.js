// `select`. Its cases may wait in channels of several threads; a channel that can go on with a case
// asks the thread of the select to lock it first, so that only one case goes on, as Go locks the
// channels of a select.

import { $$rookError } from './errors.js'
import { $$channelPack, $$channelUnpack, $$dropChannelValue } from './channel-values.js'
import { $$finish, $$pump, $$zero } from './chan.js'
import { $$ask, $$isEmpty, $$ownerOf, $$pin, $$post, $$registry, $$stopped } from './threads.js'
import { $$tracer, $$traceWait } from './trace.js'

// `select`: the index of the case that went on, and what it received. A case is { channel } to
// receive or { channel, value } to send, with the zero value that Channel.EMPTY gives, if it is
// not null; from another thread, { channel, send, value }. One that can go on at once wins, a
// random one as in Go; else `default`, -1, if there is one; else the first that can go on later.
// A case with a null channel never goes on, and one with Channel.EMPTY always can.
export function $$select(cases, hasDefault, at) {
  const selected = selectValues(cases, hasDefault, at)

  return at ? $$traceWait(selected, at.line, 'select') : selected
}

// The compiler encodes receive/send once. The only operands are a channel followed by its
// receive zero or its send value, in source order.
export function $$selectPlan(plan, operands, hasDefault, at) {
  const selected = selectValues(operands, hasDefault, at, plan)

  return at ? $$traceWait(selected, at.line, 'select') : selected
}

async function selectValues(cases, hasDefault, at, plan) {
  let packed
  let winner = -1

  try {
    let remote = cases
    const count = plan === undefined ? cases.length : plan.includes('s') ? plan.length : 0

    for (let i = 0; i < count; i++) {
      const entry = plan === undefined ? cases[i] : null
      const channel = entry ? entry.channel : cases[i * 2]
      const value = entry ? entry.value : cases[i * 2 + 1]

      if (typeof channel !== 'object' || !channel) continue
      if (entry ? !('value' in entry) : plan[i] !== 's') continue
      if ($$ownerOf(channel.$$chan) === $$registry().key) continue

      const packet = $$channelPack(channel, value)

      if (packet === value) continue
      ;(packed ??= []).push([i, packet])
      if (remote === cases) remote = cases.slice()
      if (entry) remote[i] = { ...entry, value: packet }
      else remote[i * 2 + 1] = packet
    }

    // A ready local case commits synchronously. Only a pending selection
    // needs an internal await before the caller's own continuation.
    const selected = selectCases(remote, hasDefault, at, plan)
    const result = Array.isArray(selected) ? selected : await selected
    const i = result[0]
    const channel = plan === undefined ? cases[i]?.channel : cases[i * 2]

    winner = i

    return typeof channel === 'object' ? $$channelUnpack(channel, result, 1) : result
  } finally {
    if (packed) for (const [i, packet] of packed) if (i !== winner) $$dropChannelValue(packet)
  }
}

function selectCases(cases, hasDefault, at, plan) {
  if (at) {
    const trace = $$tracer()

    trace?.emit({
      kind: 'select',
      actor: trace?.actor(),
      line: at.line,
      lines: at.lines,
    })
  }

  const registry = $$registry()

  // The common two-case local select can probe the same queues without allocating a dispatch
  // plan. If neither case can proceed, the general path registers both waiters.
  const count = plan?.length ?? cases.length

  if ((!at || $$tracer()?.diagnostic) && count === 2) {
    const fast = localPair(registry, cases, plan)

    if (fast) return fast
    if (fast === null && hasDefault) return [-1]
  }

  const all = Array.from({ length: count }, (_, i) => {
    const entry = plan === undefined ? cases[i] : null
    const channel = entry ? entry.channel : cases[i * 2]
    const send = entry ? (entry.send ?? 'value' in entry) : plan[i] === 's'

    return {
      i,
      id: typeof channel === 'string' ? channel : (channel?.$$chan ?? null),
      send,
      value: entry ? entry.value : send ? cases[i * 2 + 1] : undefined,
      zero: entry ? (entry.zero ?? null) : send ? null : (cases[i * 2 + 1] ?? null),
    }
  })
  const live = all.filter(({ id }) => id !== null)
  const owners = new Set(live.filter(({ id }) => !$$isEmpty(id)).map(({ id }) => $$ownerOf(id)))

  // The channels of one other thread: the select runs there.
  if (owners.size === 1 && !owners.has(registry.key) && live.every(({ id }) => !$$isEmpty(id))) {
    const [owner] = owners

    return selectOnOwner(owner, {
      op: 'select',
      cases: all.map(({ id: channel, send, value }) => ({ channel, send, value })),
      hasDefault,
    })
  }

  const order = live.map(({ i }) => i).sort(() => Math.random() - 0.5)

  const probe = (i) => {
    const { id, send, value, zero } = all[i]
    const owner = $$ownerOf(id)
    const place = at && {
      actor: $$tracer()?.actor(),
      line: at.cases[i] || at.line,
    }

    if ($$isEmpty(id)) return send ? [] : [zero, false]
    if (owner === registry.key) return $$try(id, send, value, place)

    return $$ask(owner, { op: 'try', channel: id, send, value })
  }

  for (let n = 0; n < order.length; n++) {
    const i = order[n]
    const ready = probe(i)

    if (!ready) continue
    if (Array.isArray(ready)) return [i, ...ready]

    return resume(n, ready)
  }

  return hasDefault ? [-1] : resume(order.length)

  // After the first remote probe, keep the same draw and never retry a case.
  async function resume(n, pending) {
    for (; n < order.length; n++) {
      const i = order[n]
      const ready = pending && !Array.isArray(pending) ? await pending : pending

      if (ready) return [i, ...ready]
      if (n + 1 < order.length) pending = probe(order[n + 1])
    }

    return hasDefault ? [-1] : waitForCases(registry, live)
  }
}

// Keep the existing promise boundary for selects delegated to another thread.
async function selectOnOwner(owner, message) {
  return $$ask(owner, message)
}

function waitForCases(registry, live) {
  return new Promise((resolve, reject) => {
    const sid = registry.asks++
    const channels = new Map()

    registry.selects.set(sid, { locked: false, resolve, reject, channels })
    live.forEach(({ i, id, send, value }) => {
      const owner = $$ownerOf(id)

      if (!channels.has(owner)) channels.set(owner, [])
      channels.get(owner).push(id)
      if (owner === registry.key) {
        const entry = { select: { key: owner, sid }, case: i, value }

        registry.states.get(id)[send ? 'senders' : 'receivers'].push(entry)
      } else {
        $$post(owner, { op: 'wait', sid, case: i, channel: id, send, value })
      }
    })
    for (const owner of channels.keys()) if (owner !== registry.key) $$pin(owner, 1)
    for (const id of channels.get(registry.key) ?? []) $$pump(id)
  })
}

function localPair(registry, cases, plan) {
  const left = (plan === undefined ? cases[0].channel : cases[0])?.$$chan
  const right = (plan === undefined ? cases[1].channel : cases[2])?.$$chan

  if (!registry.states.has(left) || !registry.states.has(right)) return undefined

  const first = Math.random() < 0.5 ? 0 : 1

  for (let n = 0; n < 2; n++) {
    const i = first ^ n
    const item = plan === undefined ? cases[i] : null
    const send = item ? (item.send ?? 'value' in item) : plan[i] === 's'
    const value = item ? item.value : send ? cases[i * 2 + 1] : undefined
    const ready = $$try(item ? item.channel.$$chan : i === 0 ? left : right, send, value)

    if (ready) return send ? [i] : [i, ready[0], ready[1]]
  }

  return null
}

// What a case of a select gets at once, if it can go on: [] for a send, [value, ok] for a receive.
// A receiver or sender that a select of another thread waits with is left to $$pump.
export function $$try(id, send, value, at) {
  const state = $$registry().states.get(id)

  if (!state) throw $$stopped()
  if (state.busy) return null
  if (send && state.closed) throw new $$rookError('send on a closed channel')
  if (!send && state.buffer.length > 0) {
    const received = state.buffer.shift()

    if (at) {
      $$tracer()?.emit({
        kind: 'pass',
        actor: at.actor,
        channel: id,
        from: null,
        to: at.actor,
        value: received,
        line: at.line,
      })
    }

    if (state.senders.length || state.receivers.length) $$pump(id)

    return [received, true]
  }

  const queue = send ? state.receivers : state.senders

  while (queue.length > 0) {
    const entry = queue.at(0)

    if (entry.select && entry.select.key !== $$registry().key) break

    const lock = entry.select ? $$lock(entry.select.sid) : 'locked'

    if (lock === 'busy') break
    queue.shift()
    if (lock === 'done') {
      $$dropChannelValue(entry.value)
      continue
    }

    if (!send) {
      $$finish(entry)
      if (at) {
        $$tracer()?.emit({
          kind: 'pass',
          actor: at.actor,
          channel: id,
          from: entry.at?.actor ?? null,
          to: at.actor,
          value: entry.value,
          line: at.line,
        })
      }

      return [entry.value, true]
    }

    $$finish(entry, [value, true])
    if (at) {
      $$tracer()?.emit({
        kind: 'pass',
        actor: at.actor,
        channel: id,
        from: at.actor,
        to: entry.at?.actor ?? null,
        value,
        line: at.line,
      })
    }

    return []
  }

  if (send && state.buffer.length < state.size) {
    state.buffer.push(value)
    if (at) {
      $$tracer()?.emit({
        kind: 'pass',
        actor: at.actor,
        channel: id,
        from: at.actor,
        to: null,
        value,
        line: at.line,
      })
    }

    if (state.senders.length || state.receivers.length) $$pump(id)

    return []
  }

  return !send && state.closed ? [$$zero(state), false] : null
}

// The thread of a select decides which of its cases goes on: a channel locks the select, then
// commits a case or unlocks it.
export function $$lock(sid) {
  const select = $$registry().selects.get(sid)

  if (!select) return 'done'
  if (select.locked) return 'busy'
  select.locked = true

  return 'locked'
}

export function $$unlock(sid) {
  const select = $$registry().selects.get(sid)

  if (select) select.locked = false
}

export function $$commit(sid, i, result, error) {
  const registry = $$registry()
  const select = registry.selects.get(sid)

  if (!select) return
  registry.selects.delete(sid)
  // The other cases leave the queues of their channels.
  for (const [owner, channels] of select.channels) {
    if (owner === registry.key) {
      $$unwait({ key: owner, sid }, channels)
    } else {
      $$post(owner, { op: 'cancel', sid, channels })
      $$pin(owner, -1)
    }
  }

  if (error) select.reject(error)
  else select.resolve([i, ...(result ?? [])])
}

export function $$unwait(select, channels) {
  const { states } = $$registry()
  const other = (entry) => entry.select?.key !== select.key || entry.select.sid !== select.sid

  for (const id of channels) {
    const state = states.get(id)

    if (!state) continue
    state.receivers.$$keep(other)
    state.senders.$$keep((entry) => {
      if (other(entry)) return true
      $$dropChannelValue(entry.value)

      return false
    })
  }
}
