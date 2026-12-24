const { performance, navigator, Worker, setTimeout, clearTimeout } = globalThis
// Measure occupancy at the message boundary, including transport and async waits.
const counters = {
  starts: 0,
  assists: 0,
  links: 0,
  parks: undefined,
  channelOps: 0,
  posts: 0,
  calls: 0,
  busy: 0,
  peak: 0,
  area: 0,
}
let last = 0
const ready = []
const used = new Set()

function activity(delta) {
  const now = performance.now()

  counters.area += (now - last) * counters.busy
  last = now
  counters.busy += delta
  counters.peak = Math.max(counters.peak, counters.busy)
}

const sum = (n) => (n * (n - 1)) / 2
const work = (n) => Math.floor(n / 17) * 136 + sum(n % 17)

export async function measure(spawn = 1000) {
  const results = {}
  let completed
  // The Rook programs discard these promises. Observe completion at the
  // worker boundary so the timed interval still includes every reply.
  const detached = (launch, count, expected) =>
    new Promise((resolve, reject) => {
      let remaining = expected

      completed = (n, data) => {
        if (data.errors || 'error' in data) reject(Error('detached task failed'))
        remaining -= n
        if (remaining === 0) {
          completed = undefined
          resolve(expected)
        }
      }

      launch(count)
    })
  const workers = navigator.hardwareConcurrency
  const browser = navigator.userAgent

  globalThis.Worker = class extends Worker {
    active = 0
    completion = undefined

    constructor(...args) {
      super(...args)
      counters.starts++
      this.addEventListener('message', ({ data }) => {
        if (data.parks !== undefined) counters.parks = (counters.parks ?? 0) + data.parks
        if (data.op === 'send' || data.op === 'receive' || data.op === 'close')
          counters.channelOps++
        if (data.hello) ready.push(performance.now())

        const count =
          data.span ??
          data.results?.length ??
          Number(typeof data === 'number' || 'returned' in data)

        if (count && !(this.active -= count)) activity(-1)
        // Promise reactions between listeners can start the next sample.
        // Capture the observer belonging to this reply before that happens.
        this.completion = completed
        // Register after the scheduler so a detached sample cannot
        // finish before the pool has processed its final reply.
        if (data.hello)
          this.addEventListener('message', ({ data }) => {
            if (!this.completion) return

            const replies =
              data.span ??
              data.results?.length ??
              Number(typeof data === 'number' || 'returned' in data)

            if (replies) this.completion(replies, data)
          })
      })
    }

    postMessage(data, ...args) {
      const count = data.span ?? data.slots?.length ?? data.batch?.length ?? Number('call' in data)

      if (data.assist) {
        used.add(this)
        counters.assists++
      }

      if (data.port) counters.links++
      if (count) {
        used.add(this)
        counters.posts++
        counters.calls += count
        if (!this.active) activity(1)
        this.active += count
      }

      super.postMessage(data, ...args)
    }
  }

  const rook = await import('./workloads.js')
  const cells = [0, 0, 0, 0]
  let scratch = 0

  for (let i = 0; i < 2000000; i++) scratch += cells[i % 4] += i % 17

  let branch = 0,
    dynamic = 0
  const bins = new Float64Array(257)

  for (let i = 0; i < 2000000; i++) {
    if (i % 3 === 0) branch += i % 17
    else if (i % 5 === 0) branch -= i % 13
    else branch += 1
    dynamic += bins[i % 257] += i % 17
  }

  let dependent = 1

  for (let i = 0; i < 2000000; i++) dependent = (dependent * 3 + i) % 65536

  const cases = [
    ['cold', 1, 0],
    ['sequential', 120, sum(120)],
    ['sequentialPair', 120, sum(120) + 120],
    ['ramp', 128, 128 * work(100000)],
    ['parallel', 128, 128 * work(100000)],
    ['uneven', 128, 16 * work(500000) + 112 * work(1000)],
    ['mixed', 512, sum(512) + 256],
    ['grouped', spawn / 4, 4 * sum(spawn / 4) + 6 * (spawn / 4)],
    ['detached', spawn / 4, spawn],
    ['ranged', spawn, spawn],
    ['nested', 1000, sum(1000)],
    ['async', 256, sum(256)],
    ['pipeline', 256, sum(256)],
    ['payload', 32, 96],
    ['spawn', spawn, sum(spawn)],
    ['mainChannel', 256, sum(256)],
    ['singleLong', 4096, sum(4096)],
    ['singleFlags', 2049, 1025],
    ['bufferedChannel', 4096, sum(4096)],
    ['flagChannel', 2049, 1025],
    ['doubleChannel', 4096, sum(4096)],
    ['wideChannel', 16384, sum(16384)],
    ['nestedCPU', 12, 12 * work(2000000)],
    ['resumedCPU', 12, 12 * work(2000000)],
    ['loopsCPU', 12, 12 * work(2000000)],
    ['arrayCPU', 12, 12 * scratch],
    ['stagesCPU', 12, 12 * (work(2000000) * 2 + 2000001)],
    ['branchesCPU', 12, 12 * branch],
    ['dynamicCPU', 12, 12 * dynamic],
    ['dependentCPU', 12, 12 * dependent],
    ['sumsCPU', 12, 12 * (work(2000000) + 2 * work(2000000) + 2000000)],
  ]

  for (const [name, count, expected] of cases) {
    const samples = []
    let began
    const ramp = name === 'ramp'
    const once = ramp || name === 'cold'
    const starts = counters.starts
    const links = counters.links

    for (let i = 0; i < (once ? 1 : 6); i++) {
      used.clear()
      Object.assign(counters, {
        peak: 0,
        assists: 0,
        area: 0,
        calls: 0,
        parks: undefined,
        channelOps: 0,
        posts: 0,
      })

      const start = performance.now()

      if (ramp) began = start

      const run = name === 'cold' ? rook.sequential : rook[name]
      let timer
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error(name + ' stalled: ' + JSON.stringify(counters))),
          name === 'spawn' ? 120000 : 5000,
        )
      })
      const value = await Promise.race([
        name === 'detached' || name === 'ranged'
          ? detached(run, count, expected)
          : run
            ? run(count)
            : rook.burst(ramp ? 'parallel' : name, count),
        deadline,
      ])

      clearTimeout(timer)

      const ms = performance.now() - start

      if (value !== expected || counters.busy) throw Error(name + ' unexpected result ' + value)
      if (i || once)
        samples.push({
          ms,
          used: used.size,
          assists: counters.assists,
          ready: ready.length,
          ...(name === 'cold' ? { helloMs: ready[0] - start, replyMs: start + ms - ready[0] } : {}),
          ...(ramp ? { helloMs: ready.slice(starts).map((time) => time - start) } : {}),
          peak: counters.peak,
          calls: counters.calls,
          posts: counters.posts,
          channelOps: counters.channelOps,
          parks: counters.parks,
          occupancy: counters.area / ms / workers,
        })
    }

    // Wait outside the timed interval so warm samples never include pool expansion.
    if (ramp) {
      const deadline = performance.now() + 5000

      while (ready.length < counters.starts) {
        if (performance.now() > deadline) throw Error('worker startup timed out')
        await new Promise((resolve) => setTimeout(resolve, 1))
      }

      const sample = samples[0]

      sample.allReadyMs = Math.max(0, ready.at(-1) - began)
    }

    const median = samples.sort((a, b) => a.ms - b.ms)[Math.floor(samples.length / 2)]

    results[name] = {
      count,
      ...median,
      starts: counters.starts - starts,
      links: (counters.links - links) / 2,
    }
  }

  return { browser, workers, results }
}
