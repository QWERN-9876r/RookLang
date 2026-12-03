import { PATH_BUDGET, Flow } from './navigation.js'
import { adjacent, apply, cost, region } from './world.js'
import { packet, shard } from './exchange.js'

export const RUN = 'run'
export const COMMIT = 'commit'
export const RESET = 'reset'

function choose(homes, unit, destination) {
  const candidates = homes.filter((home) =>
    destination ? home.type < 2 : home.type === 2 + ((unit.id + unit.trips) % 2),
  )

  return candidates.length ? candidates[(unit.id + unit.trips) % candidates.length].id : -1
}

// Keep cargo handoff visible until the next simulated tick.
function finished(unit) {
  return (unit.state === 2 && unit.cargo !== 0) || (unit.state === 4 && unit.cargo === 0)
}

export class Lane {
  constructor(initial, lane, mode) {
    this.initial = initial
    this.lane = lane
    this.mode = mode
    this.world = shard(initial, lane)
    this.flows = new Map()
    this.oldHomes = new Map()
    this.oldUnits = new Map()
    this.changed = []
    this.sent = []
    this.flowsAt = 0
  }

  run(job) {
    const started = performance.now()
    const { world, lane } = this
    const { patch, tick, sequence } = job
    const modified = patch.cells.length > 0 || patch.add !== null || patch.remove >= 0

    if (modified) {
      this.changed = []
      for (let i = 0; i < patch.cells.length; i += 2) {
        const pos = patch.cells[i]

        if (region(pos, world.size) === lane) this.changed.push(pos, patch.cells[i + 1])
      }

      const affected = patch.add ?? world.homes.find((home) => home.id === patch.remove)

      if (this.changed.length || (affected && region(affected.pos, world.size) === lane))
        world.areas[lane]++
      for (const [target, flow] of this.flows) {
        let relevant = target === patch.remove

        for (let i = 0; !relevant && i < patch.cells.length; i += 2) {
          const pos = patch.cells[i]

          relevant =
            flow.pending > 0 ||
            flow.settled[pos] !== 0 ||
            adjacent(pos, world.size).some((neighbor) => flow.settled[neighbor] !== 0)
        }

        if (relevant) this.flows.delete(target)
      }

      apply(world, patch)
      this.flowsAt++
    } else {
      this.changed = []
    }

    world.tick = tick
    world.sequence = sequence

    const intents = []
    const moves = []
    const production = []

    if (job.advance || modified) {
      const targets = new Map(world.homes.map((home) => [home.id, home]))

      for (const unit of world.units) {
        if (!targets.has(unit.job) || (job.advance && finished(unit))) {
          unit.job = choose(world.homes, unit, unit.cargo !== 0)
          unit.state = unit.job < 0 ? 5 : unit.cargo ? 3 : 1
          unit.delay = 0
        }

        const home = targets.get(unit.job)

        if (home && !this.flows.has(home.id))
          this.flows.set(home.id, new Flow(home.pos, world.cells, world.size))
      }

      const flows = [...this.flows.values()].filter((flow) => flow.pending)
      const quota = Math.floor(PATH_BUDGET / Math.max(1, flows.length))

      for (const flow of flows) flow.work(quota)
      for (const unit of world.units) {
        const home = targets.get(unit.job)

        unit.route = this.flowsAt
        unit.next = -1
        if (!job.advance && finished(unit)) continue
        if (!home) continue

        if (unit.pos === home.pos) {
          unit.state = unit.cargo ? 4 : 2
          if (job.advance) intents.push({ id: unit.id, home: home.id, cargo: unit.cargo })
          continue
        }

        const flow = this.flows.get(home.id)
        const next = flow.step(unit.pos)

        if (next < 0) {
          unit.next = next
          unit.state = 5
          continue
        }

        unit.next = next
        unit.state = unit.cargo ? 3 : 1

        if (!job.advance) continue
        if (unit.delay > 0) {
          unit.delay--
          continue
        }

        unit.delay = Math.max(1, cost(world.cells[unit.pos], world.cells[next])) - 1
        unit.pos = next
        unit.next = flow.step(next)

        const destination = region(next, world.size)

        if (destination !== lane)
          moves.push({ id: tick * world.population + unit.id, lane: destination, unit })
      }

      if (job.advance && tick % 4 === 0) {
        for (const home of world.homes) {
          if (home.type < 2 || region(home.pos, world.size) !== lane) continue
          production.push({
            id: home.id,
            wood: home.type === 2 ? 3 : 0,
            stone: home.type === 3 ? 3 : 0,
          })
        }
      }
    }

    this.sent = moves

    return { tick, sequence, intents, moves, production, elapsed: performance.now() - started }
  }

  commit(job) {
    const { world } = this
    const dropped = new Set(job.sent)
    const accepted = new Map(job.accepted.map((item) => [item.id, item.cargo]))
    const stocks = new Map(job.stocks.map((stock) => [stock.id, stock]))

    if (this.sent.some((move) => !dropped.has(move.id)))
      throw new Error('transfer missing acknowledgement')

    const departing = new Set(this.sent.map((move) => move.unit.id))

    world.units = world.units.filter((unit) => !departing.has(unit.id))

    const residents = new Set(world.units.map((unit) => unit.id))
    const received = []

    for (const move of job.moves) {
      if (
        residents.has(move.unit.id) ||
        region(move.unit.pos, world.size) !== this.lane ||
        move.id !== world.tick * world.population + move.unit.id
      )
        throw new Error('duplicate or invalid transfer')

      residents.add(move.unit.id)
      received.push(move.id)
      world.units.push(move.unit)
    }

    for (const unit of world.units) {
      const cargo = accepted.get(unit.id)

      if (cargo === undefined) continue
      unit.cargo = cargo
      if (!cargo) unit.trips++
      unit.next = -1
    }

    for (const home of world.homes) {
      const stock = stocks.get(home.id)

      if (stock) {
        home.wood = stock.wood
        home.stone = stock.stone
      }
    }

    if (world.units.some((unit) => region(unit.pos, world.size) !== this.lane))
      throw new Error('invalid region ownership')
    this.sent = []

    const message = packet(world, this.lane, this.mode, this.oldHomes, this.oldUnits, this.changed)

    return { message, received, residents: world.units.length }
  }

  reset() {
    this.world = shard(this.initial, this.lane)
    this.flows.clear()
    this.oldHomes.clear()
    this.oldUnits.clear()
    this.flowsAt = 0
    this.changed = []
    this.sent = []
  }
}

export function jobsFor(world, patch, reports) {
  const stocks = new Map(
    world.homes.filter((home) => home.id !== patch.remove).map((home) => [home.id, { ...home }]),
  )

  if (patch.add) stocks.set(patch.add.id, { ...patch.add })

  const units = world.units
  const changes = new Map()
  const accepted = [[], [], [], []]
  const moves = [[], [], [], []]
  const sent = reports.map((report) => report.moves.map((move) => move.id))

  for (const report of reports) {
    for (const move of report.moves) moves[move.lane].push(move)
    for (const item of report.production) {
      const home = stocks.get(item.id)

      home.wood += item.wood
      home.stone += item.stone
      changes.set(home.id, home)
    }
  }

  const intents = reports.flatMap((report) => report.intents).sort((a, b) => a.id - b.id)

  for (const intent of intents) {
    const home = stocks.get(intent.home)
    const cargo = intent.cargo || home.type - 1
    const key = cargo === 1 ? 'wood' : 'stone'

    if (!intent.cargo && home[key] <= 0) continue
    home[key] += intent.cargo ? 1 : -1
    changes.set(home.id, home)
    accepted[region(units[intent.id].pos, world.size)].push({
      id: intent.id,
      cargo: intent.cargo ? 0 : cargo,
    })
  }

  return reports.map((_, lane) => ({
    phase: COMMIT,
    sent: sent[lane],
    moves: moves[lane],
    accepted: accepted[lane],
    stocks: [...changes.values()],
  }))
}

// The Three.js host consumes a detached, acknowledged publication in all three modes.
export function sharedPacket(message) {
  return { ...message, cells: [], homes: [], units: [] }
}
