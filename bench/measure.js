import * as handwritten from './handwritten.js'
import * as rook from './workloads.js'

const cases = {
  channels: 100_000,
  selectReady: 30_000,
  goroutines: 120,
  parallel: 1_000_000,
  markup: 12_000,
}

async function timed(run, count) {
  const start = globalThis.performance.now()
  const value = await run(count)

  return { value, elapsed: globalThis.performance.now() - start }
}

function median(samples) {
  return samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)]
}

export async function measure() {
  const results = {}

  for (const [name, count] of Object.entries(cases)) {
    const rookTimes = []
    const jsTimes = []

    for (let i = 0; i < 11; i++) {
      // Both implementations warm up twice. Alternate the order to reduce scheduling bias.
      const [first, second] = i % 2 === 0 ? [rook, handwritten] : [handwritten, rook]
      const a = await timed(first[name], count)
      const b = await timed(second[name], count)

      if (a.value !== b.value)
        throw new Error(`${name}: Rook and JS disagree (${a.value}, ${b.value})`)
      if (i >= 2) {
        rookTimes.push((first === rook ? a : b).elapsed)
        jsTimes.push((first === rook ? b : a).elapsed)
      }
    }

    results[name] = { count, rook: median(rookTimes), js: median(jsTimes) }
  }

  return {
    browser: globalThis.navigator.userAgent,
    workers: globalThis.navigator.hardwareConcurrency,
    results,
  }
}
