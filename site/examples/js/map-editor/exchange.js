import { region } from './world.js'

export const FULL = 0
export const CHANGES = 1
export const SHARED = 2

const homeFields = ['type', 'pos', 'wood', 'stone']
const unitFields = ['pos', 'job', 'cargo', 'state', 'delay', 'next', 'route', 'trips']

export function shardCells(cells, size, lane) {
  const values = []
  const half = size / 2
  const x = (lane % 2) * half
  const z = Math.floor(lane / 2) * half

  for (let row = z; row < z + half; row++) {
    for (let col = x; col < x + half; col++) values.push(cells[row * size + col])
  }

  return values
}

export function shard(initial, lane) {
  const { size } = initial

  return {
    ...initial,
    cells: initial.cells.slice(),
    homes: initial.homes.map((home) => ({ ...home })),
    units: initial.units
      .filter((unit) => region(unit.pos, size) === lane)
      .map((unit) => ({ ...unit })),
    areas: initial.areas.slice(),
  }
}

function encode(rows, previous, fields) {
  const data = []

  for (const row of rows) {
    const old = previous.get(row.id)
    let mask = 0
    const values = []

    for (let i = 0; i < fields.length; i++) {
      const field = fields[i]

      if (old && old[field] === row[field]) continue
      mask |= 1 << i
      values.push(row[field])
    }

    if (mask) data.push(row.id, mask, ...values)
  }

  previous.clear()
  for (const row of rows) previous.set(row.id, { ...row })

  return data
}

function decode(data, rows, fields) {
  for (let i = 0; i < data.length;) {
    const id = data[i++]
    const mask = data[i++]
    const row = rows.get(id) ?? { id }

    for (let field = 0; field < fields.length; field++) {
      if (mask & (1 << field)) row[fields[field]] = data[i++]
    }

    rows.set(id, row)
  }
}

export function packet(world, lane, mode, oldHomes, oldUnits, changed) {
  const homes = world.homes.filter((home) => region(home.pos, world.size) === lane)
  const empty = mode !== CHANGES

  return {
    tick: world.tick,
    sequence: world.sequence,
    version: world.areas[lane],
    cells: mode === FULL ? shardCells(world.cells, world.size, lane) : changed,
    homes: encode(homes, empty ? new Map() : oldHomes, homeFields),
    units: encode(world.units, empty ? new Map() : oldUnits, unitFields),
  }
}

export function publish(world, view, lane, message, fullCells) {
  if (fullCells) {
    const half = world.size / 2
    const x = (lane % 2) * half
    const z = Math.floor(lane / 2) * half
    let index = 0

    for (let row = z; row < z + half; row++) {
      for (let col = x; col < x + half; col++)
        world.cells[row * world.size + col] = message.cells[index++]
    }
  } else {
    for (let i = 0; i < message.cells.length; i += 2)
      world.cells[message.cells[i]] = message.cells[i + 1]
  }

  decode(message.homes, view.homes, homeFields)
  decode(message.units, view.units, unitFields)
  world.areas[lane] = message.version
}

export function viewOf(world) {
  return {
    homes: new Map(world.homes.map((home) => [home.id, home])),
    units: new Map(world.units.map((unit) => [unit.id, unit])),
  }
}

export function complete(world, view, patch, tick, sequence) {
  if (patch.remove >= 0) view.homes.delete(patch.remove)
  world.homes = [...view.homes.values()].sort((a, b) => a.id - b.id)
  world.units = [...view.units.values()].sort((a, b) => a.id - b.id)
  world.tick = tick
  world.sequence = sequence
}
