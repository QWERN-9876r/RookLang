import { FULL, SHARED, complete, publish, viewOf } from './exchange.js'
import { jobsFor, RUN, RESET } from './region.js'
import { load, sharedRoot } from './shared.js'
import { workerLane } from './worker.js'
import { createWorld, plan } from './world.js'

const LANES = [0, 1, 2, 3]
const empty = () => ({ reason: '', cells: [], add: null, remove: -1 })

function endpoint(id) {
  const worker = new Worker(new URL('./worker.js', import.meta.url), {
    type: 'module',
    name: `island-${id}`,
  })
  let active
  let failure

  worker.onmessage = ({ data }) => {
    const reply = active

    active = null
    if (data.error) reply?.reject(new Error(data.error))
    else reply?.resolve(data.result)
  }

  worker.onerror = (error) => {
    failure = new Error(error.message)
    active?.reject(failure)
    active = null
  }

  return {
    request: (job) =>
      new Promise((resolve, reject) => {
        if (failure) return reject(failure)
        active = { resolve, reject }
        worker.postMessage(job)
      }),
    close: () => worker.terminate(),
  }
}

// Each engine owns its owner-thread endpoints too, so live and measurement worlds can coexist.
function ownerEndpoint() {
  const handle = workerLane()

  return {
    request: async (job) =>
      handle(job.phase === 'start' ? { ...job, initial: structuredClone(job.initial) } : job),
    close: () => {},
  }
}

export async function createEngine(size, population, mode, parallel) {
  if (mode === SHARED && !parallel) throw new Error('shared workers unavailable')

  let world = createWorld(size, population)
  let view = viewOf(world)
  const start = performance.now()
  const roots = mode === SHARED ? LANES.map(() => sharedRoot(size, population)) : []
  const sharedInitialization = mode === SHARED ? performance.now() - start : 0
  const endpoints = LANES.map((lane) => (parallel ? endpoint(lane) : ownerEndpoint()))
  const request = (jobs) => Promise.all(endpoints.map((link, lane) => link.request(jobs[lane])))
  let threads

  try {
    threads = await request(
      LANES.map((lane) => ({
        phase: 'start',
        initial: world,
        lane,
        mode,
        root: roots[lane],
      })),
    )
  } catch (error) {
    endpoints.forEach((link) => link.close())
    throw error
  }

  return {
    getWorld: () => world,
    workers: parallel ? new Set(threads).size : 0,
    initialization: performance.now() - start,
    sharedInitialization,
    async reset() {
      await request(LANES.map(() => ({ phase: RESET })))
      world = createWorld(size, population)
      view = viewOf(world)
    },
    async step(advance, command) {
      const start = performance.now()
      const tick = world.tick + Number(advance)
      const sequence = world.sequence + Number(Boolean(command))
      const patch = command ? plan(world, { ...command, id: 100 + sequence }) : empty()
      const reports = await request(
        LANES.map(() => ({ phase: RUN, advance, tick, sequence, patch })),
      )
      const coordinating = performance.now()
      const jobs = jobsFor(world, patch, reports)
      const simulation =
        Math.max(...reports.map((report) => report.elapsed)) + performance.now() - coordinating
      const acks = await request(jobs)

      if (acks.reduce((total, ack) => total + ack.residents, 0) !== population)
        throw new Error('region populations do not reconcile')

      let bytes = 0

      for (const [lane, ack] of acks.entries()) {
        if (ack.received.join() !== jobs[lane].moves.map((move) => move.id).join())
          throw new Error('unacknowledged transfer')

        const message = mode === SHARED ? load(roots[lane], world.areas[lane]) : ack.message

        if (message.tick !== tick || message.sequence !== sequence)
          throw new Error('out of order publication')

        const changed = world.areas[lane] !== message.version

        publish(
          world,
          view,
          lane,
          mode === SHARED && !changed ? { ...message, cells: [] } : message,
          mode === FULL || (mode === SHARED && changed),
        )
        bytes +=
          8 * (ack.message.cells.length + ack.message.homes.length + ack.message.units.length + 3)
      }

      complete(world, view, patch, tick, sequence)

      const elapsed = performance.now() - start

      return {
        world,
        patch,
        elapsed,
        simulation,
        exchange: Math.max(0, elapsed - simulation),
        bytes,
      }
    },
    async close() {
      endpoints.forEach((link) => link.close())
    },
  }
}

export const liveMode = SHARED
