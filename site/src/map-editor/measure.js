import { BRIDGE, height, region } from '../../examples/js/map-editor/world.js'

export const TICKS = 256
export const TRIALS = 5
export const WARM_TICKS = 12
export const ENGINE_KEYS = ['rook', 'javascript']

const byId = (a, b) => a.id - b.id

export function canonical(world) {
  return JSON.stringify([
    world.seed,
    world.size,
    world.population,
    world.tick,
    world.sequence,
    world.cells,
    world.areas,
    [...world.homes]
      .sort(byId)
      .map(({ id, type, pos, wood, stone }) => [id, type, pos, wood, stone]),
    [...world.units]
      .sort(byId)
      .map(({ id, pos, job, cargo, state, delay, next, route, trips }) => [
        id,
        region(pos, world.size),
        pos,
        job,
        cargo,
        state,
        delay,
        next,
        route,
        trips,
      ]),
  ])
}

export function fingerprint(text) {
  let bits = 2166136261

  for (let i = 0; i < text.length; i++) bits = Math.imul(bits ^ text.charCodeAt(i), 16777619)

  return (bits >>> 0).toString(16).padStart(8, '0')
}

export function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b)

  return sorted[Math.ceil(sorted.length * fraction) - 1] ?? 0
}

export function recordedScenario(world) {
  const { size, cells } = world
  const scale = size / 128
  const at = (x, z) => (size / 2 + z * scale) * size + size / 2 + x * scale
  const road = at(-8, -12)
  const production = at(-32, 4)
  const bank = at(0, -3)
  let west = bank
  let east = bank

  while (height(cells[west]) <= 0 || cells[west] & BRIDGE) west--
  while (height(cells[east]) <= 0 || cells[east] & BRIDGE) east++

  const commands = [
    [16, 'water', [road], 0],
    [32, 'bridge', [road - 1, road + 1], 0],
    [60, 'bridge', [west, east], 0],
    [80, 'remove', [production], 0],
    [100, 'building', [production], 2],
    [144, 'raise', [at(24, 21)], 0],
    [176, 'lower', [at(24, 21)], 0],
  ]

  return new Map(commands.map(([tick, tool, positions, type]) => [tick, { tool, positions, type }]))
}

function nextTask() {
  if (globalThis.scheduler?.yield) return globalThis.scheduler.yield()

  return new Promise((resolve) => {
    const channel = new MessageChannel()

    channel.port1.onmessage = () => {
      channel.port1.close()
      channel.port2.close()
      resolve()
    }

    channel.port2.postMessage(null)
  })
}

async function visible(signal) {
  signal.throwIfAborted()
  if (!document.hidden) return
  await new Promise((resolve) => {
    function resume() {
      if (document.hidden && !signal.aborted) return
      document.removeEventListener('visibilitychange', resume)
      signal.removeEventListener('abort', resume)
      resolve()
    }

    document.addEventListener('visibilitychange', resume)
    signal.addEventListener('abort', resume, { once: true })
  })
  signal.throwIfAborted()
}

export async function compare(engines, parameters, callbacks, signal) {
  const { size, population, parallel, quality } = parameters
  const runs = Object.fromEntries(ENGINE_KEYS.map((engine) => [engine, [[], [], []]]))
  const result = { quality, runs, digest: '', canonicalBytes: 0 }
  const count = parallel ? 3 : 2
  let baseline

  for (let trial = 0; trial < TRIALS; trial++) {
    for (let position = 0; position < count * ENGINE_KEYS.length; position++) {
      await visible(signal)

      const mode = (trial + Math.floor(position / ENGINE_KEYS.length)) % count
      const language = ENGINE_KEYS[(trial + position) % ENGINE_KEYS.length]

      callbacks.status(mode, trial, language)

      const engine = await engines[language](size, population, mode, parallel)

      try {
        const commands = recordedScenario(engine.getWorld())
        const warmStarted = performance.now()

        signal.throwIfAborted()
        callbacks.initial(engine.getWorld())
        for (let tick = 0; tick < WARM_TICKS; tick++) {
          await visible(signal)

          const sample = await engine.step(true, null)

          signal.throwIfAborted()
          callbacks.publish(sample)
        }

        const warmup = performance.now() - warmStarted

        await engine.reset()
        signal.throwIfAborted()
        callbacks.initial(engine.getWorld())

        const startedAt = performance.now()
        const times = []
        const simulation = []
        const exchange = []
        const commandsMs = []
        const frames = []
        let frameAt = startedAt
        let suspended = 0
        let bytes = 0

        for (let tick = 1; tick <= TICKS; tick++) {
          if (document.hidden) {
            const hiddenAt = performance.now()

            await visible(signal)
            suspended += performance.now() - hiddenAt
            frameAt = performance.now()
          }

          signal.throwIfAborted()

          const command = commands.get(tick) ?? null
          const sample = await engine.step(true, command)

          if (sample.patch.reason) throw new Error(sample.patch.reason)
          times.push(sample.elapsed)
          simulation.push(sample.simulation)
          exchange.push(sample.exchange)
          if (command) commandsMs.push(sample.elapsed)
          bytes += sample.bytes
          signal.throwIfAborted()
          callbacks.publish(sample)

          const now = performance.now()

          frames.push(now - frameAt)
          frameAt = now
          if (tick % 8 === 0) await nextTask()
        }

        const total = performance.now() - startedAt - suspended
        const state = canonical(engine.getWorld())

        if (baseline == null) {
          baseline = state
          result.digest = fingerprint(state)
          result.canonicalBytes = new TextEncoder().encode(state).length
        }

        if (state !== baseline) throw new Error('canonicalMismatch')
        runs[language][mode].push({
          total,
          times,
          simulation,
          exchange,
          commandsMs,
          frames,
          bytes,
          warmup,
          initialization: engine.initialization,
          sharedInitialization: engine.sharedInitialization,
          workers: engine.workers,
        })
        callbacks.result(result)
      } finally {
        await engine.close()
      }
    }
  }

  return result
}
