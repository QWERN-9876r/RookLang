import assert from 'node:assert/strict'
import process from 'node:process'
import { URL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { createEngine as rook } from '../../site/examples/map-editor.rk'
import { CHANGES, FULL, SHARED, shardCells } from '../../site/examples/map-editor/exchange.rk'
import { emptyPatch, newJob } from '../../site/examples/map-editor/model.rk'
import { COMMIT, Lane, RUN } from '../../site/examples/map-editor/region.rk'
import { createWorld } from '../../site/examples/map-editor/world.rk'
import { createEngine as javascript } from '../../site/examples/js/map-editor/map-editor.js'
import {
  BRIDGE,
  ROAD,
  adjacent,
  brush,
  cost,
  height,
  region,
  walkable,
} from '../../site/examples/js/map-editor/world.js'
import { canonical, recordedScenario, TICKS } from '../../site/src/map-editor/measure.js'

// Run the handwritten browser worker protocol on actual Node threads.
class BrowserWorker {
  constructor(url, { name }) {
    const bootstrap = `
      import { parentPort, workerData } from 'node:worker_threads';
      globalThis.name = workerData.name;
      globalThis.self = { postMessage: (value) => parentPort.postMessage(value) };
      await import(workerData.url);
      parentPort.on('message', (data) => self.onmessage({ data }));
    `

    this.worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(bootstrap)), {
      execArgv: [],
      workerData: { name, url: url.href },
    })
    this.worker.on('message', (data) => this.onmessage({ data }))
    this.worker.on('error', (error) => this.onerror(error))
  }

  postMessage(data) {
    this.worker.postMessage(data)
  }

  terminate() {
    this.worker.terminate()
  }
}

async function scenario(create, size, population, mode, parallel) {
  const engine = await create(size, population, mode, parallel)

  try {
    assert.equal(engine.getWorld().cells.length, size * size)
    assert.equal(engine.getWorld().units.length, population)
    assert.equal(engine.workers === 0, !parallel)

    const initial = canonical(engine.getWorld())
    const occupied = engine.getWorld().homes[0].pos
    const occupiedHeight = engine.getWorld().cells[occupied]
    const rejected = await engine.step(false, { tool: 'raise', positions: [occupied], type: 0 })

    assert.equal(rejected.patch.reason, 'underBuilding')
    assert.equal(rejected.world.cells[occupied], occupiedHeight)
    assert.equal(rejected.world.tick, 0)

    const row = size / 2 + 20
    const at = row * size + size / 2 - 14
    const old = height(engine.getWorld().cells[at])

    for (let edit = 0; edit < 3; edit++) {
      const confirmed = await engine.step(false, {
        tool: 'raise',
        positions: [at, at, at],
        type: 0,
      })

      assert.equal(confirmed.patch.reason, '')
      assert.equal(confirmed.world.tick, 0)
      assert.equal(height(confirmed.world.cells[at]), old + edit + 1)
    }

    await engine.reset()
    assert.equal(canonical(engine.getWorld()), initial)

    const commands = recordedScenario(engine.getWorld())
    const crossing = commands.get(16).positions[0]
    const moved = new Map(engine.getWorld().units.map((unit) => [unit.id, region(unit.pos, size)]))
    let migrations = 0
    let usedBridge = false
    const states = new Set(engine.getWorld().units.map((unit) => unit.state))

    for (let tick = 1; tick <= TICKS; tick++) {
      const { world, patch, bytes } = await engine.step(true, commands.get(tick) ?? null)

      assert.equal(patch.reason, '')
      assert.equal(world.tick, tick)
      assert.equal(world.units.length, population)
      if (mode === FULL) assert.ok(bytes >= size * size * 8)
      if (tick === 16) {
        assert.equal(walkable(world.cells[crossing]), false)
        assert.equal(world.cells[crossing] & ROAD, 0)
      }

      if (tick === 32) {
        assert.ok(world.cells[crossing] & BRIDGE)
        assert.ok(
          adjacent(crossing, size).some((other) => cost(world.cells[crossing], world.cells[other])),
        )
      }

      world.units.forEach((unit, id) => {
        assert.equal(unit.id, id)
        states.add(unit.state)

        const area = region(unit.pos, size)

        if (moved.get(id) !== area) migrations++
        if (tick >= 32 && unit.pos === crossing) usedBridge = true
        moved.set(id, area)
      })
    }

    const world = engine.getWorld()

    assert.ok(migrations > 0)
    assert.ok(usedBridge)
    assert.deepEqual([...states].sort(), [0, 1, 2, 3, 4, 5])
    assert.ok(world.units.some((unit) => unit.trips > 0))
    assert.ok(world.homes.some((home) => home.type < 2 && home.wood + home.stone > 0))
    assert.ok(world.areas.every((version) => version > 0))

    return canonical(world)
  } finally {
    await engine.close()
  }
}

async function waitForConnection(create) {
  const size = 128
  const engine = await create(size, 256, 1, false)

  try {
    const start = engine.getWorld()
    const unit = start.units.find(({ pos }) => {
      const area = brush(size, pos, 2)

      return !area.some(
        (tile) => start.cells[tile] & BRIDGE || start.homes.some((home) => home.pos === tile),
      )
    })
    const initialPosition = unit.pos
    const area = brush(size, initialPosition, 2)
    const raise = { tool: 'raise', positions: area, type: 0 }

    await engine.step(false, { tool: 'water', positions: area, type: 0 })
    for (let i = 0; i < 24; i++) await engine.step(true, null)

    const waiting = engine.getWorld().units[unit.id]

    assert.equal(waiting.pos, initialPosition)
    assert.equal(waiting.state, 5)
    assert.equal(waiting.next, -1)

    const stoppedAt = waiting.pos

    await engine.step(false, raise)
    await engine.step(false, raise)
    for (let i = 0; i < 24; i++) await engine.step(true, null)
    assert.notEqual(engine.getWorld().units[unit.id].pos, stoppedAt)
  } finally {
    await engine.close()
  }
}

function checkTerrainPackets() {
  const size = 128
  const initial = createWorld(size, 0)
  const worker = new Lane(initial, 0, SHARED)
  const copies = new Lane(initial, 0, FULL)
  const terrain = shardCells(initial.cells, size, 0)

  copies.run(newJob(RUN))

  const packet = copies.commit(newJob(COMMIT)).message

  assert.deepEqual(packet.cells, [])
  assert.ok(packet.denseCells instanceof Float64Array)
  assert.deepEqual([...packet.denseCells], terrain)

  const publish = (patch = emptyPatch()) => {
    worker.run({ ...newJob(RUN), patch })

    return worker.commit(newJob(COMMIT)).message.cells
  }

  assert.deepEqual(publish(), terrain)
  assert.equal(publish().length, 0, 'unchanged terrain must not be copied into a shared packet')

  const changed = terrain[0] + 8

  assert.deepEqual(publish({ ...emptyPatch(), cells: [0, changed] }), [
    changed,
    ...terrain.slice(1),
  ])
  assert.equal(publish().length, 0)
  worker.reset()
  assert.deepEqual(publish(), terrain)
}

const size = Number(process.argv[2])
const population = Number(process.argv[3])

if (size === 128) checkTerrainPackets()

// Cover every exchange mode at the small size; keep only shared-memory parity at the large size.
const modes = size === 128 ? [FULL, CHANGES, SHARED] : [SHARED]
const expected = await scenario(rook, size, population, modes[0], true)

for (const mode of modes.slice(1)) {
  assert.ok(
    (await scenario(rook, size, population, mode, true)) === expected,
    `Rook mode ${mode} diverged`,
  )
}

if (size === 128) {
  assert.ok(
    (await scenario(rook, size, population, CHANGES, false)) === expected,
    `Rook page thread diverged`,
  )
  await assert.rejects(rook(size, population, SHARED, false), /shared workers unavailable/)
}

globalThis.Worker = BrowserWorker
for (const mode of modes) {
  assert.ok(
    (await scenario(javascript, size, population, mode, true)) === expected,
    `JavaScript mode ${mode} diverged`,
  )
}

if (size === 128) {
  assert.ok(
    (await scenario(javascript, size, population, CHANGES, false)) === expected,
    `JavaScript page thread diverged`,
  )
  await assert.rejects(javascript(size, population, SHARED, false), /shared workers unavailable/)
  await waitForConnection(rook)
  await waitForConnection(javascript)
}

process.stdout.write('same canonical state\n')
