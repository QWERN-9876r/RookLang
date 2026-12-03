// Named struct channels opt into this wire format when their endpoint crosses a go boundary.
// The queue owns one lease per message; a successful receive exchanges it for a live view.
import { $$rookError } from './errors.js'
import { $$cancelStructLease } from './shared-lease.js'
import { $$post, $$registry } from './threads.js'

export function $$bindChannelValues(channel, pack, unpack) {
  const codec = { pack, unpack }
  const { states, channelCodecs } = $$registry()
  const state = states.get(channel.$$chan)

  channelCodecs.set(channel, codec)
  if (state) state.codec = codec

  return channel
}

function codecFor(channel) {
  const { states, channelCodecs } = $$registry()

  return channelCodecs.get(channel) ?? states.get(channel?.$$chan)?.codec
}

export function $$channelPack(channel, value) {
  const codec = codecFor(channel)

  return codec && value != null ? { $$channelStruct: codec.pack(value) } : value
}

export function $$channelUnpack(channel, result, offset = 0) {
  const packet = result?.[offset + 1] && result[offset]
  const handle = packet?.$$channelStruct

  if (!handle) return result

  const codec = codecFor(channel)

  try {
    if (!codec) throw new $$rookError('shared structure channel has no receiver codec')

    const value = codec.unpack(handle)

    return offset === 0 ? [value, true] : [result[0], value, true]
  } finally {
    $$cancelStructLease(handle)
    if (packet.delivery !== undefined)
      $$post(packet.sender, { op: 'channel-received', delivery: packet.delivery })
  }
}

function wireResult(id, result) {
  if (!result?.[1] || result[0] == null || result[0].$$channelStruct) return result

  const codec = $$registry().states.get(id)?.codec

  return codec ? [{ $$channelStruct: codec.pack(result[0]) }, true] : result
}

export function $$dropChannelValue(value) {
  if (value?.$$channelStruct) $$cancelStructLease(value.$$channelStruct)
}

// The owner keeps custody until the destination attaches the result or stops.
export function $$deliverChannelResult(to, id, result) {
  const wire = wireResult(id, result)
  const packet = wire?.[1] && wire[0]

  if (!packet?.$$channelStruct) return wire

  const registry = $$registry()

  if (registry.gone.has(to)) {
    $$dropChannelValue(packet)

    return wire
  }

  const delivery = registry.asks++

  registry.deliveries.set(delivery, { to, packet })

  return [{ ...packet, delivery, sender: registry.key }, true]
}

export function $$forgetChannelDelivery(from, delivery) {
  const { deliveries } = $$registry()
  const entry = deliveries.get(delivery)

  if (entry?.to !== from) return
  deliveries.delete(delivery)
  $$dropChannelValue(entry.packet)
}
