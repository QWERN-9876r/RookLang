import { $$closeHere, $$wait, $$receive } from './chan.js'
import { $$channelUnpack, $$deliverChannelResult, $$dropChannelValue } from './channel-values.js'
import { $$commit, $$lock, $$select, $$try, $$unlock, $$unwait } from './select.js'
import { $$tracer } from './trace.js'
import {
  $$ask,
  $$isEmpty,
  $$ownerOf,
  $$post,
  $$directPort,
  $$primitive,
  $$registry,
} from './threads.js'

// The operations of other threads on the channels of this one.
export function $$message(from, data) {
  const answer = (value) => {
    if (!data.at && (data.op === 'send' || (data.op === 'receive' && $$primitive(value[0])))) {
      const port = $$directPort(from)

      if (port && data.scalar && data.op === 'receive')
        return port.postMessage({ answer: data.ask, item: value[0], ok: value[1] })
      if (port) return port.postMessage({ answer: data.ask, value })
    }

    return $$post(from, { answer: data.ask, value })
  }
  const fail = (error) => $$post(from, { answer: data.ask, error })
  const select = { key: from, sid: data.sid }
  const receive = (result) => {
    try {
      return answer($$deliverChannelResult(from, data.channel, result))
    } catch (error) {
      $$dropChannelValue(result?.[0])

      return fail(error)
    }
  }

  switch (data.op) {
    case 'send':
      return $$wait(data.channel, 'senders', {
        from,
        value: data.value,
        done: answer,
        fail,
        at: data.at,
      })

    case 'receive': {
      const state = $$registry().states.get(data.channel)

      // No waiter may be overtaken. With senders pending, draining a
      // buffer also needs to wake the next sender through the pump.
      if (
        state &&
        !state.busy &&
        !state.codec &&
        !data.at &&
        !state.receivers.length &&
        !state.senders.length &&
        state.buffer.length &&
        $$primitive(state.buffer.at ? state.buffer.at(0) : state.buffer.value)
      )
        return receive([state.buffer.shift(), true])

      return $$wait(data.channel, 'receivers', { from, done: receive, fail, at: data.at })
    }

    case 'close':
      try {
        $$closeHere(data.channel, data.at)

        return answer()
      } catch (error) {
        return fail(error)
      }

    case 'try':
      try {
        return receive($$try(data.channel, data.send, data.value))
      } catch (error) {
        return fail(error)
      }

    case 'select':
      return $$select(data.cases, data.hasDefault)
        .then(([i, ...result]) => {
          return answer([
            i,
            ...($$deliverChannelResult(from, data.cases[i]?.channel, result) ?? []),
          ])
        })
        .catch(fail)

    case 'wait':
      return $$wait(data.channel, data.send ? 'senders' : 'receivers', {
        select,
        case: data.case,
        channel: data.channel,
        value: data.value,
      })

    case 'cancel':
      return $$unwait(select, data.channels)

    case 'lock':
      return answer($$lock(data.sid))

    case 'unlock':
      return $$unlock(data.sid)

    case 'commit':
      return $$commit(data.sid, data.case, data.result, data.error)
  }
}

// A worker iterating a scalar channel can reuse its request descriptor.
// Keep one request per iteration: a break must not consume a second item.
// The unpack reaction preserves the ordinary receive's microtask boundary.
export async function* $$scalarRange(channel) {
  const id = channel.$$chan
  const owner = $$ownerOf(id)
  const remote = !$$isEmpty(id) && owner !== $$registry().key
  const request = { op: 'receive', channel: id, scalar: true }
  const unpack = (result) => $$channelUnpack(channel, result)

  while (true) {
    const [value, ok] = await (remote && channel.$$chan === id && !$$tracer()
      ? $$ask(owner, request).then(unpack)
      : $$receive(channel, true))

    if (!ok) return
    yield value
  }
}
