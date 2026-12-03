import { shardCells } from './exchange.js'

export function sharedRoot(size, population) {
  const capacity = 7 * (size / 2) ** 2 + 10 * population

  return {
    versions: new Int32Array(new SharedArrayBuffer(7 * Int32Array.BYTES_PER_ELEMENT)),
    values: new Float64Array(new SharedArrayBuffer(capacity * Float64Array.BYTES_PER_ELEMENT)),
  }
}

export function store(root, world, lane, message) {
  const { values, versions } = root
  const reset = !versions[0] || versions[3] !== message.version || versions[2] > message.sequence
  const size = (world.size / 2) ** 2

  // An odd version is a write in progress. Readers only enter after the commit acknowledgement.
  Atomics.add(versions, 0, 1)
  if (reset) values.set(shardCells(world.cells, world.size, lane))
  values.set(message.homes, size)
  values.set(message.units, size + message.homes.length)
  versions.set(
    [
      message.tick,
      message.sequence,
      message.version,
      size,
      message.homes.length,
      message.units.length,
    ],
    1,
  )
  Atomics.add(versions, 0, 1)
}

export function load({ values, versions }, previousVersion) {
  const serial = Atomics.load(versions, 0)
  const [, tick, sequence, version, terrain, homes, units] = versions
  const message = {
    tick,
    sequence,
    version,
    cells: version === previousVersion ? [] : values.slice(0, terrain),
    homes: values.slice(terrain, terrain + homes),
    units: values.slice(terrain + homes, terrain + homes + units),
  }

  if (serial % 2 || Atomics.load(versions, 0) !== serial)
    throw new Error('incomplete shared publication')

  return message
}
