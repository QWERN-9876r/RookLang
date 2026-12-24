// Run with Node 24. The gate isolates placement from worker startup. The
// same module runs in the child to exercise the actual Rook port protocol.
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import process from 'node:process'
import console from 'node:console'
import { performance } from 'node:perf_hooks'
import { URL, pathToFileURL } from 'node:url'
import { Worker, isMainThread, workerData, threadId } from 'node:worker_threads'

const root = process.env.ROOK_BENCH_ROOT
const runtime = root
  ? pathToFileURL(resolve(root, 'src/runtime/index.js'))
  : new URL('../src/runtime/index.js', import.meta.url)
const { $$pool, $$serve, $$rwMutex } = await import(runtime.href)
const count = 12

async function waitFor(check) {
  const deadline = performance.now() + 5000

  while (!check()) {
    if (performance.now() > deadline) throw Error('Worker startup or lock wait stalled')
    await sleep(1)
  }
}

async function sample(cap, skew, stagger) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { hardwareConcurrency: cap },
  })

  const pool = $$pool()
  const workers = []
  const jobs = []
  let ready = 0
  let waiting = 0
  const start = Object.assign(
    async () => {
      const thread = new Worker(new URL(import.meta.url), { workerData: workers.length ? skew : 0 })

      workers.push(thread)
      thread.on('message', (data) => {
        if (data.free !== undefined) waiting++
        if (data.hello) ready++
      })

      return thread
    },
    { schedule: { job: { ports: 'none' } } },
  )
  const state = new Int32Array(new SharedArrayBuffer(4))
  const lock = new $$rwMutex()

  lock.$$attach(state)
  lock.mute()

  const begin = performance.now()

  try {
    for (let i = 0; i < count; i++) {
      jobs.push(pool.call(start, 'job', [state]))
      if (stagger) await waitFor(() => waiting === i + 1)
    }

    await waitFor(() => waiting === count && ready === workers.length)

    const released = performance.now()

    lock.unmute()

    const ids = await Promise.all(jobs)
    const end = performance.now()
    const loads = Object.values(Object.groupBy(ids, (id) => id)).map((group) => group.length)

    return {
      cap,
      skew,
      stagger,
      started: workers.length,
      used: loads.length,
      max: Math.max(...loads),
      loads,
      ms: end - released,
      total: end - begin,
    }
  } finally {
    await Promise.all(workers.map((w) => w.terminate()))
  }
}

if (!isMainThread) {
  if (workerData) await sleep(workerData)
  await $$serve(
    {
      async job(state) {
        const gate = new $$rwMutex()

        gate.$$attach(state)
        await gate.muteAsync()
        gate.unmute()

        // A synthetic 12 ms busy interval outside the exclusive section.
        const end = performance.now() + 12

        while (performance.now() < end) {
          /* busy */
        }

        return threadId
      },
    },
    [],
  )
} else {
  const results = []

  for (const args of [
    [14, 0, true],
    [12, 0, false],
    [12, 120, false],
    [4, 0, true],
  ])
    results.push(await sample(...args))
  console.log(JSON.stringify(results, null, 2))
}
