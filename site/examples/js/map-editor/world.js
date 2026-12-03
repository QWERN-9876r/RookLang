export const WATER = 0
export const ROAD = 1
export const FOREST = 2
export const BRIDGE = 4
export const SEED = 41729
export const MAX_SPAN = 8
export const MAX_SLOPE = 2

export const height = (value) => Math.floor(value / 8)
export const flags = (value) => value & 7
export const cell = (level, features) => level * 8 + features
export const walkable = (value) => height(value) > WATER || (value & BRIDGE) !== 0
export const level = (value) => (value & BRIDGE ? 2 : height(value))

export function hash(x, z, seed) {
  const mixed = Math.imul(x + seed, 374761393) + Math.imul(z + seed, 668265263)

  return ((Math.imul(mixed ^ (mixed >>> 13), 1274126177) ^ (mixed >>> 16)) >>> 0) / 4294967296
}

export function region(id, size) {
  return Number(id % size >= size / 2) + 2 * Number(Math.floor(id / size) >= size / 2)
}

export function adjacent(id, size) {
  const x = id % size
  const result = []

  if (id >= size) result.push(id - size)
  if (x > 0) result.push(id - 1)
  if (x < size - 1) result.push(id + 1)
  if (id < size * (size - 1)) result.push(id + size)

  return result
}

export function cost(from, to) {
  const slope = Math.abs(level(from) - level(to))

  if (!walkable(to) || !walkable(from) || slope > MAX_SLOPE) return 0

  return (to & (ROAD | BRIDGE) ? 1 : to & FOREST ? 4 : 2) + slope
}

export function createWorld(size, population, seed = SEED) {
  const cells = []
  const homes = []
  const units = []
  const roads = []
  const center = size / 2
  const scale = size / 128
  const at = (x, z) => (center + z * scale) * size + center + x * scale

  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const px = (x - center) / scale
      const pz = (z - center) / scale
      const outline = Math.hypot((px + 1) / 51, (pz - 1) / 45)
      const coast = 1 + Math.sin(px * 0.17) * 0.047 + Math.cos(pz * 0.23) * 0.055
      const hills =
        11 * Math.exp(-((px + 25) ** 2 + (pz + 23) ** 2) / 280) +
        8 * Math.exp(-((px - 31) ** 2 + (pz - 21) ** 2) / 290) +
        6 * Math.exp(-((px - 30) ** 2 + (pz + 24) ** 2) / 220)
      const ground = Math.floor(Math.min(2 + hills, (coast - outline) * 32))
      const river = Math.abs(x - center - Math.round(Math.sin(pz / 8) * 2)) <= 2 && pz < 15
      const h = river ? -1 : Math.max(-4, ground)
      const grove = Math.sin(px * 0.17 + pz * 0.1) + Math.cos(pz * 0.28 - px * 0.08)

      cells.push(cell(h, h > 1 && h < 10 && grove > 0.38 && hash(x, z, seed) > 0.24 ? FOREST : 0))
    }
  }

  function road(start, end) {
    const step = Math.sign(end - start) * (start % size === end % size ? size : 1)

    for (let pos = start; ; pos += step) {
      const wet = height(cells[pos]) <= WATER

      cells[pos] = wet ? cell(height(cells[pos]), BRIDGE) : cell(2, ROAD)
      roads.push(pos)
      if (pos === end) break
    }
  }

  road(at(-32, -12), at(32, -12))
  road(at(-32, 18), at(32, 18))
  road(at(32, -5), at(44, -5))
  for (const x of [-32, -16, 16, 32]) road(at(x, -12), at(x, 18))

  const sites = [
    [0, -16, 4],
    [1, 44, -5],
    [2, -32, 4],
    [3, 16, 4],
    [0, 16, 12],
    [2, -16, 14],
    [3, 32, 9],
    [0, -32, -8],
    [0, -16, -5],
    [2, -32, 12],
    [3, 16, -7],
    [1, 32, 16],
  ]
  const limit = size === 128 ? 8 : sites.length

  for (let id = 0; id < limit; id++) {
    const [type, x, z] = sites[id]

    homes.push({ id, type, pos: at(x, z), wood: type === 2 ? 80 : 0, stone: type === 3 ? 80 : 0 })
  }

  for (let id = 0; id < population; id++) {
    const pos = roads[Math.floor(hash(id, 17, seed) * roads.length)]

    units.push({
      id,
      pos,
      job: -1,
      cargo: 0,
      state: 0,
      delay: id % 4,
      next: -1,
      route: 0,
      trips: 0,
    })
  }

  return { size, population, seed, cells, homes, units, areas: [0, 0, 0, 0], tick: 0, sequence: 0 }
}

export function brush(size, center, radius) {
  const picks = []

  for (let z = -radius; z <= radius; z++) {
    for (let x = -radius; x <= radius; x++) {
      const target = (center % size) + x
      const row = Math.floor(center / size) + z

      if (
        x * x + z * z <= radius * radius &&
        target >= 0 &&
        target < size &&
        row >= 0 &&
        row < size
      ) {
        picks.push(row * size + target)
      }
    }
  }

  return picks
}

export function span(size, start, end) {
  if (
    start === end ||
    (start % size !== end % size && Math.floor(start / size) !== Math.floor(end / size))
  ) {
    return []
  }

  const stride = start % size === end % size ? size : 1
  const distance = Math.abs(end - start) / stride

  if (distance < 2 || distance - 1 > MAX_SPAN) return []

  return Array.from(
    { length: distance + 1 },
    (_, index) => start + index * stride * Math.sign(end - start),
  )
}

export function plan(world, command) {
  const { cells, homes, size } = world
  const positions = [...new Set(command.positions)]
  const patch = { reason: '', cells: [], add: null, remove: -1 }
  const reject = (reason) => ({ ...patch, reason, cells: [] })

  if (!positions.length || positions.some((pos) => pos < 0 || pos >= cells.length))
    return reject('outside')

  const occupied = new Map(homes.map((home) => [home.pos, home]))
  const first = positions[0]
  const tool = command.tool

  if (tool === 'remove') {
    const home = occupied.get(first)

    if (!home) return reject('missingBuilding')
    patch.remove = home.id

    return patch
  }

  if (tool === 'building') {
    const value = cells[first]

    if (occupied.has(first)) return reject('occupied')
    if (height(value) <= WATER || value & BRIDGE) return reject('dryLand')
    if (
      !adjacent(first, size).some((pos) => cells[pos] & ROAD && cost(value, cells[pos])) &&
      !(value & ROAD)
    ) {
      return reject('roadAccess')
    }

    const type = command.type

    patch.add = { id: command.id, pos: first, type, wood: 0, stone: 0 }

    return patch
  }

  if (tool === 'bridge') {
    const line = span(size, first, positions.at(-1))

    if (!line.length) return reject('bridgeLength')
    for (const pos of [line[0], line.at(-1)]) {
      const h = height(cells[pos])

      if (h <= WATER || Math.abs(h - 2) > MAX_SLOPE) return reject('bridgeShore')
    }

    for (const pos of line.slice(1, -1)) {
      const value = cells[pos]

      if (height(value) > WATER) return reject('bridgeWater')
      if (!(value & BRIDGE)) patch.cells.push(pos, cell(height(value), BRIDGE))
    }

    return patch
  }

  for (const pos of positions) {
    const old = cells[pos]
    const h = height(old)
    let next = old

    if (tool === 'raise' || tool === 'lower' || tool === 'water') {
      if (occupied.has(pos)) return reject('underBuilding')

      const elevation = tool === 'water' ? WATER : h + (tool === 'raise' ? 1 : -1)
      const features = elevation > WATER ? flags(old) & ~BRIDGE : flags(old) & BRIDGE

      next = cell(elevation, features)
    } else if (tool === 'forest') {
      if (h <= WATER || old & (ROAD | BRIDGE) || occupied.has(pos)) return reject('forestLand')
      next = old ^ FOREST
    } else if (tool === 'road') {
      if (!walkable(old) || old & BRIDGE) return reject('roadLand')
      next = cell(h, ROAD)
    }

    if (next !== old) patch.cells.push(pos, next)
  }

  return patch
}

export function apply(world, patch) {
  for (let i = 0; i < patch.cells.length; i += 2) world.cells[patch.cells[i]] = patch.cells[i + 1]
  if (patch.remove >= 0) world.homes = world.homes.filter((home) => home.id !== patch.remove)
  if (patch.add) world.homes.push({ ...patch.add })
}
