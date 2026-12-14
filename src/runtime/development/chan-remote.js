import { $$closeHere, $$wait } from './chan.js'
import { $$deliverChannelResult, $$dropChannelValue } from './channel-values.js'
import { $$commit, $$lock, $$select, $$try, $$unlock, $$unwait } from './select.js'
import { $$post } from './threads.js'

// The operations of other threads on the channels of this one.
export function $$message(from, data) {
  const answer = (value) => $$post(from, { answer: data.ask, value })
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
        inspector: data.inspector,
      })

    case 'receive':
      return $$wait(data.channel, 'receivers', {
        from,
        done: receive,
        fail,
        at: data.at,
        inspector: data.inspector,
      })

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
      return $$select(data.cases, data.hasDefault, undefined, data.inspector)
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
        inspector: data.inspector,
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
